begin;

create table if not exists public.ratings (
  id bigserial primary key,
  thread_id bigint not null unique references public.chat_threads(id) on delete cascade,
  operator_id uuid not null references public.profiles(id) on delete cascade,
  buyer_id uuid not null references public.profiles(id) on delete cascade,
  stars smallint not null check (stars between 1 and 5),
  comment text,
  created_at timestamptz not null default now()
);
create index if not exists ratings_operator_idx on public.ratings (operator_id);

alter table public.ratings enable row level security;

drop policy if exists "ratings are public" on public.ratings;
create policy "ratings are public" on public.ratings for select using (true);

drop policy if exists "buyer rates a completed deal" on public.ratings;
create policy "buyer rates a completed deal" on public.ratings for insert to authenticated
  with check (
    buyer_id = auth.uid()
    and exists (
      select 1 from public.chat_threads t
      where t.id = thread_id and t.buyer_id = auth.uid() and t.operator_id = ratings.operator_id
        and t.transaction_completed = true
    )
  );

grant select on public.ratings to anon, authenticated;
grant insert on public.ratings to authenticated;
grant usage on sequence public.ratings_id_seq to authenticated;

create or replace function public.rescue_discount_amount(regular numeric, days_remaining numeric)
returns numeric language sql immutable set search_path = '' as $$
  select least(regular - 0.01, round(regular *
    case when days_remaining <= 1 then 0.70
         when days_remaining <= 2 then 0.80 else 0.90 end, 2))
  where regular >= 0.02 and regular <> 'NaN'::numeric
$$;

create or replace function public.rescue_discount_proposal(p_product bigint)
returns jsonb language plpgsql security definer set search_path = '' as $$
declare
  batch public.products;
  listing public.marketplace_listings;
  regular numeric(12,2);
  discounted numeric(12,2);
  active boolean;
begin
  if auth.uid() is null or not public.is_verified_operator(auth.uid()) then
    raise exception 'Only verified stall operators can review rescue discounts.';
  end if;
  select * into batch from public.products where id = p_product and operator_id = auth.uid();
  if not found or batch.freshness_status is distinct from 'AMBER'
    or coalesce(batch.quantity_kg, 0) <= 0 then return null; end if;

  select * into listing from public.marketplace_listings where product_id = p_product;
  active := coalesce(listing.listing_status = 'ACTIVE' and listing.expires_at > clock_timestamp(), false);
  if listing.listing_status = 'SOLD' or (active and listing.discount_enabled)
    or (not active and (batch.source_scan_id is null or batch.scan_listing_deadline is null
      or batch.scan_listing_deadline <= clock_timestamp())) then return null; end if;

  regular := coalesce(listing.current_price, round(batch.base_price_per_kg * batch.quantity_kg, 2));
  discounted := public.rescue_discount_amount(regular, batch.predicted_shelf_life);
  if discounted is null then return null; end if;
  return jsonb_build_object(
    'regular_price', regular, 'discounted_price', discounted,
    'percentage', round(100 * (regular - discounted) / regular, 2),
    'active_listing', active
  );
end $$;

create or replace function public.confirm_rescue_discount(
  p_product bigint, p_regular numeric, p_discounted numeric, p_active_listing boolean
) returns public.marketplace_listings
language plpgsql security definer set search_path = '' as $$
declare
  proposal jsonb;
begin
  if auth.uid() is null or not public.is_verified_operator(auth.uid()) then
    raise exception 'Only verified stall operators can confirm rescue discounts.';
  end if;
  perform 1 from public.products where id = p_product and operator_id = auth.uid() for update;
  if not found then raise exception 'Batch not found.'; end if;
  perform 1 from public.marketplace_listings where product_id = p_product for update;

  proposal := public.rescue_discount_proposal(p_product);
  if proposal is null or p_regular is distinct from (proposal->>'regular_price')::numeric
    or p_discounted is distinct from (proposal->>'discounted_price')::numeric
    or p_active_listing is distinct from (proposal->>'active_listing')::boolean then
    raise exception 'This discount proposal changed. Review the latest price before confirming.';
  end if;

  return public.save_operator_listing(p_product, p_regular, true, p_discounted);
end $$;

create or replace function public.notify_at_risk_batch()
returns trigger language plpgsql security definer set search_path = '' as $$
declare
  listing public.marketplace_listings;
  active boolean;
  discounted numeric;
begin
  if new.freshness_status is distinct from 'AMBER' then return new; end if;
  if tg_op = 'UPDATE' and old.freshness_status = 'AMBER' then return new; end if;

  select * into listing from public.marketplace_listings where product_id = new.id;
  active := coalesce(listing.listing_status = 'ACTIVE' and listing.expires_at > clock_timestamp(), false);
  if new.quantity_kg > 0 and listing.listing_status is distinct from 'SOLD'
    and ((active and not listing.discount_enabled) or (not active and new.source_scan_id is not null
      and new.scan_listing_deadline > clock_timestamp())) then
    discounted := public.rescue_discount_amount(
      coalesce(listing.current_price, round(new.base_price_per_kg * new.quantity_kg, 2)), new.predicted_shelf_life);
  end if;

  insert into public.notifications (user_id, product_id, notification_type, title, message)
  values (new.operator_id, new.id, 'AT_RISK_BATCH', 'Batch is at risk',
          'Your ' || lower(new.crop_type) || ' batch #' || new.id || ' is at risk.'
          || case when discounted is not null
                  then ' Proposed rescue price: ₱' || discounted::text || '. Review and confirm in Batch Details.'
                  else '' end);

  if new.quantity_kg > 0 and active then
    perform public.notify_at_risk_listing(new.id, new.operator_id, new.crop_type);
  end if;
  return new;
end $$;

create or replace function public.rate_completed_deal(p_thread bigint, p_stars integer, p_comment text default null)
returns smallint language plpgsql set search_path = '' as $$
declare
  seller uuid;
begin
  select operator_id into seller from public.chat_threads
  where id = p_thread and buyer_id = auth.uid() and transaction_completed = true;
  if not found then raise exception 'Only the buyer can rate a completed transaction.'; end if;
  if p_stars is null or p_stars not between 1 and 5 then raise exception 'Choose a rating from 1 to 5 stars.'; end if;
  if char_length(btrim(p_comment)) > 300 then raise exception 'Keep your review to 300 characters.'; end if;

  insert into public.ratings (thread_id, operator_id, buyer_id, stars, comment)
  values (p_thread, seller, auth.uid(), p_stars, nullif(btrim(p_comment), ''));
  return p_stars::smallint;
exception when unique_violation then
  raise exception 'You already rated this transaction.';
end $$;

revoke all on function public.rescue_discount_amount(numeric,numeric) from public, anon, authenticated;
revoke execute on function public.rescue_discount_proposal(bigint),
  public.confirm_rescue_discount(bigint,numeric,numeric,boolean),
  public.rate_completed_deal(bigint,integer,text) from public, anon;
grant execute on function public.rescue_discount_proposal(bigint),
  public.confirm_rescue_discount(bigint,numeric,numeric,boolean),
  public.rate_completed_deal(bigint,integer,text) to authenticated;

notify pgrst, 'reload schema';
commit;
