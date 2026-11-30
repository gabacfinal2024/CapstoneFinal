begin;

alter table public.profiles alter column role set default 'RESCUE_BUYER';
update public.profiles set is_verified = false where is_verified is null;
alter table public.profiles alter column is_verified set default false, alter column is_verified set not null;

create or replace function public.is_admin() returns boolean
language sql stable security definer set search_path = '' as $$
  select exists (select 1 from public.profiles where id = auth.uid() and role = 'ADMIN' and is_active);
$$;

create or replace function public.is_verified_operator(operator uuid) returns boolean
language sql stable security definer set search_path = '' as $$
  select exists (
    select 1 from public.profiles
    where id = operator and role = 'STALL_OPERATOR' and is_verified and is_active
  );
$$;

revoke execute on function public.is_verified_operator(uuid) from public, anon;
grant execute on function public.is_verified_operator(uuid) to authenticated, service_role;

-- Documents are stored as binary data, outside profile and request list queries.
alter table public.role_requests add column if not exists documents_submitted boolean not null default false;
create table if not exists public.role_request_documents (
  request_id bigint not null references public.role_requests(id) on delete cascade,
  kind text not null check (kind in ('government_id', 'stall_document')),
  content_type text not null check (content_type in ('application/pdf', 'image/jpeg', 'image/png')),
  contents bytea not null check (octet_length(contents) between 8 and 3145728),
  primary key (request_id, kind)
);
alter table public.role_request_documents enable row level security;
revoke all on public.role_request_documents from public, anon, authenticated;
revoke insert, update, delete on public.role_requests from anon, authenticated;
drop function if exists public.request_operator_role(text, text);

create or replace function public.document_content_type(contents bytea) returns text
language sql immutable set search_path = '' as $$
  select case
    when substring(contents for 5) = decode('255044462d', 'hex') then 'application/pdf'
    when substring(contents for 3) = decode('ffd8ff', 'hex') then 'image/jpeg'
    when substring(contents for 8) = decode('89504e470d0a1a0a', 'hex') then 'image/png'
  end;
$$;

create or replace function public.request_operator_role(
  stall text, note text, government_id text, stall_document text
) returns bigint language plpgsql security definer set search_path = '' as $$
declare
  request_id bigint;
  identity_file bytea;
  stall_file bytea;
  identity_type text;
  stall_type text;
begin
  if not exists (select 1 from public.profiles where id = auth.uid() and role = 'RESCUE_BUYER' and is_active for update) then
    raise exception 'Only active rescue buyers can apply.';
  end if;
  if stall is null or length(btrim(stall)) not between 1 and 100 or length(note) > 1000 then
    raise exception 'Enter a stall number and keep the note within 1,000 characters.';
  end if;
  if exists (select 1 from public.role_requests where user_id = auth.uid() and status = 'PENDING' and documents_submitted) then
    raise exception 'You already have an application awaiting review.';
  end if;
  if government_id is null or stall_document is null
      or length(government_id) > 4194304 or length(stall_document) > 4194304 then
    raise exception 'Attach both documents, each no larger than 3 MB.';
  end if;
  identity_file := decode(government_id, 'base64');
  stall_file := decode(stall_document, 'base64');
  identity_type := public.document_content_type(identity_file);
  stall_type := public.document_content_type(stall_file);
  if identity_type is null or stall_type is null
      or least(octet_length(identity_file), octet_length(stall_file)) < 8 then
    raise exception 'Attach a PDF, JPG, or PNG for each document.';
  end if;
  if identity_file = stall_file then
    raise exception 'Attach a separate government ID and stall document.';
  end if;

  -- Replace legacy pending requests that predate document collection.
  insert into public.role_requests (user_id, requested_stall_number, note, documents_submitted)
  values (auth.uid(), btrim(stall), nullif(btrim(note), ''), true)
  on conflict (user_id) where status = 'PENDING' do update
    set requested_stall_number = excluded.requested_stall_number, note = excluded.note,
        documents_submitted = true, created_at = now()
  returning id into request_id;
  insert into public.role_request_documents values
    (request_id, 'government_id', identity_type, identity_file),
    (request_id, 'stall_document', stall_type, stall_file);
  return request_id;
end $$;

create or replace function public.admin_role_request_document(p_request bigint, p_kind text)
returns table(content_type text, base64 text)
language plpgsql security definer set search_path = '' as $$
begin
  if not public.is_admin() then raise exception 'Administrators only.'; end if;
  return query select d.content_type, encode(d.contents, 'base64')
  from public.role_request_documents d where d.request_id = p_request and d.kind = p_kind;
end $$;

create or replace function public.admin_decide_role_request(
  p_request bigint, p_approve boolean, p_stall text default null, p_reason text default null
) returns void language plpgsql security definer set search_path = '' as $$
declare
  application public.role_requests;
  applicant uuid;
begin
  if not public.is_admin() then raise exception 'Administrators only.'; end if;
  if p_approve is null then raise exception 'Choose a decision.'; end if;
  select user_id into applicant from public.role_requests where id = p_request;
  perform 1 from public.profiles where id = applicant
    and (not p_approve or (is_active and role = 'RESCUE_BUYER')) for update;
  if not found then raise exception 'Approval requires an active rescue buyer application.'; end if;
  select * into application from public.role_requests where id = p_request and status = 'PENDING' for update;
  if not found then raise exception 'This application is no longer pending.'; end if;
  if p_approve then
    if (select count(*) from public.role_request_documents where request_id = p_request) <> 2 then
      raise exception 'Both documents are required before approval.';
    end if;
    if length(btrim(p_stall)) > 100 then raise exception 'The stall number is too long.'; end if;
    update public.profiles set role = 'STALL_OPERATOR', is_verified = true, buyer_type = null,
      stall_number = coalesce(nullif(btrim(p_stall), ''), application.requested_stall_number)
    where id = applicant;
  end if;
  update public.role_requests set status = case when p_approve then 'APPROVED' else 'REJECTED' end,
    decided_by = auth.uid(), decided_at = now() where id = p_request;
  insert into public.notifications (user_id, notification_type, title, message)
  values (applicant, 'ORDER_UPDATE',
    case when p_approve then 'Stall operator application approved' else 'Stall operator application declined' end,
    case when p_approve then 'Sign in again to access your stall tools.'
         else coalesce(nullif(left(btrim(p_reason), 500), ''), 'Review your documents and apply again.') end);
end $$;

create or replace function public.admin_reject_role_request(request_id bigint, reason text default null)
returns void language sql security invoker set search_path = '' as $$
  select public.admin_decide_role_request(request_id, false, null, reason);
$$;

-- Keep stall corrections and demotions, but require a reviewed application for promotion.
create or replace function public.admin_set_role(target uuid, new_role text, new_stall text default null)
returns void language plpgsql security definer set search_path = '' as $$
begin
  if not public.is_admin() then raise exception 'Administrators only.'; end if;
  perform 1 from public.profiles where id = target and role <> 'ADMIN' for update;
  if not found then raise exception 'Account not found.'; end if;
  if new_role = 'STALL_OPERATOR' then
    if not public.is_verified_operator(target) or new_stall is null or length(btrim(new_stall)) not between 1 and 100 then
      raise exception 'Approve a documented application before granting operator access.';
    end if;
    update public.profiles set stall_number = btrim(new_stall) where id = target;
  elsif new_role = 'RESCUE_BUYER' then
    update public.profiles set role = new_role, is_verified = false, stall_number = null,
      buyer_type = coalesce(buyer_type, 'RETAILER') where id = target;
    insert into public.notifications (user_id, notification_type, title, message)
    values (target, 'ORDER_UPDATE', 'Account type updated', 'Your account is now a rescue buyer account.');
  else
    raise exception 'Unsupported account type.';
  end if;
end $$;

revoke execute on function public.request_operator_role(text,text,text,text),
  public.admin_role_request_document(bigint,text), public.admin_decide_role_request(bigint,boolean,text,text),
  public.admin_reject_role_request(bigint,text), public.admin_set_role(uuid,text,text) from public, anon;
grant execute on function public.request_operator_role(text,text,text,text),
  public.admin_role_request_document(bigint,text), public.admin_decide_role_request(bigint,boolean,text,text),
  public.admin_reject_role_request(bigint,text), public.admin_set_role(uuid,text,text) to authenticated;

drop policy if exists products_operator_all on public.products;
create policy products_operator_all on public.products for all to authenticated
using (operator_id = auth.uid() and public.is_verified_operator(auth.uid()));
drop policy if exists listings_operator on public.marketplace_listings;
create policy listings_operator on public.marketplace_listings for all to authenticated
using (operator_id = auth.uid() and public.is_verified_operator(auth.uid()));
drop policy if exists iot_operator on public.iot_nodes;
create policy iot_operator on public.iot_nodes for all to authenticated
using (operator_id = auth.uid() and public.is_verified_operator(auth.uid()));

-- The hub writes through a service account, which bypasses RLS.
create or replace function public.require_verified_operator_owner()
returns trigger language plpgsql security definer set search_path = '' as $$
begin
  if not public.is_verified_operator(new.operator_id) then
    raise exception 'An active, verified stall operator is required.';
  end if;
  return new;
end $$;

drop trigger if exists require_verified_operator_owner on public.products;
create trigger require_verified_operator_owner before insert or update of operator_id, iot_node_id on public.products
for each row execute function public.require_verified_operator_owner();
drop trigger if exists require_verified_operator_owner on public.iot_nodes;
create trigger require_verified_operator_owner before insert or update of operator_id on public.iot_nodes
for each row execute function public.require_verified_operator_owner();

create or replace function public.require_owned_batch_node()
returns trigger language plpgsql security definer set search_path = '' as $$
begin
  if new.iot_node_id is not null and not exists (
    select 1 from public.iot_nodes where id = new.iot_node_id and operator_id = new.operator_id
  ) then
    raise exception 'Choose an IoT node registered to this operator.';
  end if;
  return new;
end $$;
drop trigger if exists require_owned_batch_node on public.products;
create trigger require_owned_batch_node before insert or update of iot_node_id, operator_id on public.products
for each row execute function public.require_owned_batch_node();

commit;
