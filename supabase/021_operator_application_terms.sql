begin;

alter table public.role_requests
  add column if not exists terms_version text,
  add column if not exists terms_accepted_at timestamptz;

do $$
begin
  if to_regprocedure('public._submit_operator_application(text,text,text,text)') is null then
    alter function public.request_operator_role(text,text,text,text) rename to _submit_operator_application;
  end if;
end $$;

revoke all on function public._submit_operator_application(text,text,text,text)
from public, anon, authenticated, service_role;

create or replace function public.request_operator_role(
  stall text, note text, government_id text, stall_document text, p_terms_version text
) returns bigint language plpgsql security definer set search_path = '' as $$
declare
  application_id bigint;
begin
  if p_terms_version is distinct from '2026-11-30' then
    raise exception 'Accept the current application terms before submitting.';
  end if;

  application_id := public._submit_operator_application(stall, note, government_id, stall_document);
  update public.role_requests
  set terms_version = p_terms_version, terms_accepted_at = now()
  where id = application_id;
  return application_id;
end $$;

-- Return an actionable message to clients built before terms acceptance was added.
create or replace function public.request_operator_role(
  stall text, note text, government_id text, stall_document text
) returns bigint language plpgsql set search_path = '' as $$
begin
  raise exception 'Update AgriResQ to review and accept the application terms before submitting.';
end $$;

revoke execute on function public.request_operator_role(text,text,text,text,text),
  public.request_operator_role(text,text,text,text) from public, anon;
grant execute on function public.request_operator_role(text,text,text,text,text),
  public.request_operator_role(text,text,text,text) to authenticated;

notify pgrst, 'reload schema';
commit;
