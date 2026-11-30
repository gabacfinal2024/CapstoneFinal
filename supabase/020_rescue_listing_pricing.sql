begin;

create table if not exists public.price_benchmarks (
  id bigint generated always as identity primary key,
  crop_type text not null check (crop_type in ('EGGPLANT', 'CUCUMBER', 'CARROT')),
  market text not null check (length(btrim(market)) between 1 and 100),
  city text not null default 'Cagayan de Oro' check (city = 'Cagayan de Oro'),
  frequency text not null check (frequency in ('DAILY', 'WEEKLY')),
  period_start date not null,
  period_end date not null,
  low_price_per_kg numeric(10,2) not null,
  high_price_per_kg numeric(10,2) not null,
  source_url text not null check (source_url ~ '^https://cagayandeoro[.]da[.]gov[.]ph/[^[:space:]]+$'),
  updated_by uuid default auth.uid() references public.profiles(id) on delete set null,
  check (low_price_per_kg > 0 and high_price_per_kg >= low_price_per_kg
    and high_price_per_kg < 'NaN'::numeric),
  check (period_end - period_start between 0 and case frequency when 'DAILY' then 0 else 6 end),
  unique (crop_type, market, frequency, period_start)
);
alter table public.price_benchmarks enable row level security;
grant select, insert, update, delete on public.price_benchmarks to authenticated;
drop policy if exists price_benchmarks_read on public.price_benchmarks;
create policy price_benchmarks_read on public.price_benchmarks for select to authenticated
using (public.is_active_user());
drop policy if exists price_benchmarks_admin on public.price_benchmarks;
create policy price_benchmarks_admin on public.price_benchmarks for all to authenticated
using (public.is_admin()) with check (public.is_admin() and updated_by = auth.uid());

-- The date is evaluated in Cagayan de Oro rather than in the browser's time zone.
create or replace function public.active_price_benchmark(p_crop text)
returns setof public.price_benchmarks
language sql stable security invoker set search_path = '' as $$
  select * from public.price_benchmarks
  where crop_type = p_crop
    and (now() at time zone 'Asia/Manila')::date between period_start and period_end
  order by period_start desc, (frequency = 'DAILY') desc, id desc
  limit 1;
$$;
revoke execute on function public.active_price_benchmark(text) from public, anon;
grant execute on function public.active_price_benchmark(text) to authenticated;

alter table public.marketplace_listings
  add column if not exists current_price numeric(12,2),
  add column if not exists discount_enabled boolean not null default false,
  add column if not exists discount_percentage numeric(5,2) generated always as (discount_percent) stored;

-- Preserve historical totals and display their existing discount where applicable.
update public.marketplace_listings l
set current_price = greatest(l.original_price, l.listed_price),
    discount_enabled = coalesce(l.discount_percent > 0 and l.listed_price < l.original_price, false)
where l.current_price is null;
alter table public.marketplace_listings alter column current_price set not null;

-- All publishing and repricing paths, including service roles, share these invariants.
create or replace function public.validate_marketplace_price() returns trigger
language plpgsql security definer set search_path = '' as $$
declare
  batch public.products;
begin
  if new.listing_status is distinct from 'ACTIVE' then return new; end if;
  if tg_op = 'UPDATE' and old.listing_status = 'ACTIVE' and old.expires_at > clock_timestamp()
      and new.current_price is not distinct from old.current_price
      and new.listed_price is not distinct from old.listed_price
      and new.discount_enabled is not distinct from old.discount_enabled
      and new.discount_percent is not distinct from old.discount_percent
      and new.expires_at is not distinct from old.expires_at then
    return new;
  end if;
  if not public.is_verified_operator(new.operator_id) then
    raise exception 'An active, verified stall operator is required to publish or update a listing.';
  end if;
  select * into batch from public.products where id = new.product_id and operator_id = new.operator_id;
  if not found or batch.freshness_status not in ('GREEN', 'AMBER') or batch.freshness_status is null
      or batch.quantity_kg <= 0 then
    raise exception 'Choose an eligible batch with stock remaining.';
  end if;
  if new.current_price is null or new.current_price < 0 or new.current_price = 'NaN'::numeric
      or new.listed_price is null or new.listed_price < 0 or new.listed_price = 'NaN'::numeric then
    raise exception 'Enter valid prices for the batch.';
  end if;
  if new.discount_enabled then
    if batch.freshness_status <> 'AMBER' or new.listed_price >= new.current_price then
      raise exception 'Rescue discounts require an At-Risk batch and a price below the regular price.';
    end if;
    new.discount_percent := round(100 * (new.current_price - new.listed_price) / new.current_price, 2);
  else
    if new.listed_price <> new.current_price then raise exception 'Use the regular price when the discount is off.'; end if;
    new.discount_percent := 0;
  end if;
  new.original_price := new.current_price;
  return new;
end $$;

drop trigger if exists validate_marketplace_price on public.marketplace_listings;
create trigger validate_marketplace_price before insert or update on public.marketplace_listings
for each row execute function public.validate_marketplace_price();

-- Take down and sold actions can still update the status; publishing uses the atomic RPC.
revoke insert, update on public.marketplace_listings from anon, authenticated;
grant update (listing_status) on public.marketplace_listings to authenticated;
revoke execute on function public.admin_list_batch(bigint,int) from public, anon, authenticated;

create or replace function public.require_listing_publish_rpc() returns trigger
language plpgsql set search_path = '' as $$
begin
  if current_user = 'authenticated' and new.listing_status = 'ACTIVE'
      and old.listing_status is distinct from 'ACTIVE' then
    raise exception 'Use the publish listing action to open a listing.';
  end if;
  return new;
end $$;
drop trigger if exists require_listing_publish_rpc on public.marketplace_listings;
create trigger require_listing_publish_rpc before update of listing_status on public.marketplace_listings
for each row execute function public.require_listing_publish_rpc();

create or replace function public.save_operator_listing(
  p_product bigint, p_current_price numeric, p_discount_enabled boolean, p_listed_price numeric default null
) returns public.marketplace_listings
language plpgsql security definer set search_path = '' as $$
declare
  batch public.products;
  listing public.marketplace_listings;
  regular_price numeric(12,2) := p_current_price;
  sale_price numeric(12,2) := case when p_discount_enabled then p_listed_price else p_current_price end;
begin
  if auth.uid() is null or not public.is_verified_operator(auth.uid()) then
    raise exception 'Only verified stall operators can publish or change prices.';
  end if;
  select * into batch from public.products where id = p_product and operator_id = auth.uid() for update;
  if not found then raise exception 'Batch not found.'; end if;
  select * into listing from public.marketplace_listings where product_id = p_product for update;
  if listing.listing_status = 'SOLD' then raise exception 'A sold listing cannot be reopened.'; end if;
  if listing.listing_status = 'ACTIVE' and listing.expires_at > clock_timestamp() then
    update public.marketplace_listings set current_price = regular_price, listed_price = sale_price,
      discount_enabled = coalesce(p_discount_enabled, false)
    where id = listing.id returning * into listing;
  else
    insert into public.marketplace_listings (
      product_id, operator_id, current_price, listed_price, discount_enabled, listing_status, expires_at
    ) values (batch.id, batch.operator_id, regular_price, sale_price, coalesce(p_discount_enabled, false),
      'ACTIVE', now() + interval '2 days')
    on conflict (product_id) do update set current_price = excluded.current_price,
      listed_price = excluded.listed_price, discount_enabled = excluded.discount_enabled,
      listing_status = 'ACTIVE', expires_at = excluded.expires_at
    returning * into listing;
  end if;
  update public.products set is_listed = true where id = batch.id and is_listed is distinct from true;
  return listing;
end $$;
revoke execute on function public.save_operator_listing(bigint,numeric,boolean,numeric) from public, anon;
grant execute on function public.save_operator_listing(bigint,numeric,boolean,numeric) to authenticated;

create or replace function public.notify_saved_buyers_price_drop() returns trigger
language plpgsql security definer set search_path = '' as $$
declare
  crop text;
  activated boolean := new.discount_enabled and not old.discount_enabled;
begin
  if new.listing_status is distinct from 'ACTIVE' or new.expires_at <= now()
      or (not activated and new.listed_price >= old.listed_price) then return new; end if;
  select initcap(lower(crop_type)) into crop from public.products where id = new.product_id;
  insert into public.notifications (user_id, product_id, notification_type, title, message)
  select saved.user_id, new.product_id, 'PRICE_DROP',
    case when activated then 'Rescue discount on ' else 'Price dropped on ' end || crop,
    crop || ' is now ₱' || to_char(new.listed_price, 'FM9999999990.00') || ' for the batch.'
  from public.saved_listings saved join public.profiles buyer on buyer.id = saved.user_id
  where saved.listing_id = new.id and buyer.role = 'RESCUE_BUYER' and buyer.is_active;
  return new;
end $$;
drop trigger if exists trg_notify_saved_buyers_price_drop on public.marketplace_listings;
create trigger trg_notify_saved_buyers_price_drop
after update of listed_price, discount_enabled on public.marketplace_listings
for each row execute function public.notify_saved_buyers_price_drop();

create or replace function public.queue_android_push()
returns trigger language plpgsql security definer set search_path = '' as $$
begin
  insert into public.android_push_deliveries (notification_id, installation_id)
  select new.id, d.installation_id
  from public.android_push_devices d join public.profiles p on p.id = d.user_id
  where d.user_id = new.user_id
    and p.is_active and (p.role = 'STALL_OPERATOR' or (p.role = 'RESCUE_BUYER' and new.notification_type in ('AT_RISK_LISTING', 'PRICE_DROP')));
  return new;
end;
$$;

drop trigger if exists trg_queue_android_push on public.notifications;
create trigger trg_queue_android_push after insert on public.notifications
for each row execute function public.queue_android_push();

create or replace function public.claim_android_push()
returns table (delivery_id bigint, attempt integer, installation_id uuid, token text, user_id uuid,
               notification_id bigint, notification_type text)
language plpgsql security definer set search_path = '' as $$
begin
  delete from public.android_push_deliveries q where q.expires_at <= now();
  return query
  with due as (
    select q.id
    from public.android_push_deliveries q
    join public.notifications n on n.id = q.notification_id
    join public.android_push_devices d on d.installation_id = q.installation_id and d.user_id = n.user_id
    join public.profiles p on p.id = n.user_id
    where q.available_at <= now() and not coalesce(n.is_read, false)
      and p.is_active and (p.role = 'STALL_OPERATOR' or (p.role = 'RESCUE_BUYER' and n.notification_type in ('AT_RISK_LISTING', 'PRICE_DROP')))
      and (n.notification_type <> 'AT_RISK_LISTING' or exists (
        select 1 from public.marketplace_listings l join public.products b on b.id = l.product_id
        where l.product_id = n.product_id and l.listing_status = 'ACTIVE'
          and l.expires_at > now() and b.freshness_status = 'AMBER' and b.quantity_kg > 0
      ))
    order by q.available_at, q.id
    limit 8 for update of q skip locked
  ), claimed as (
    update public.android_push_deliveries q
      set available_at = now() + interval '2 minutes', attempts = q.attempts + 1
      from due where q.id = due.id
      returning q.*
  )
  select c.id, c.attempts, d.installation_id, d.token, n.user_id, n.id, n.notification_type
    from claimed c join public.notifications n on n.id = c.notification_id
    join public.android_push_devices d on d.installation_id = c.installation_id and d.user_id = n.user_id;
end;
$$;

commit;
