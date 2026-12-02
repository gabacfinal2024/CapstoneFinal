-- Run as postgres against a test database with migrations 001–022 applied.
begin;

insert into auth.users (id, email, raw_user_meta_data) values
  ('00000000-0000-0000-0000-000000007901', 'panel-admin@example.test', '{}'),
  ('00000000-0000-0000-0000-000000007902', 'panel-operator@example.test', '{"role":"ADMIN","is_verified":true}'),
  ('00000000-0000-0000-0000-000000007903', 'panel-saved@example.test', '{}'),
  ('00000000-0000-0000-0000-000000007904', 'panel-unsaved@example.test', '{}');
update public.profiles set role = 'ADMIN' where id = '00000000-0000-0000-0000-000000007901';

do $$
begin
  if not exists (select 1 from public.profiles where id = '00000000-0000-0000-0000-000000007902'
                 and role = 'RESCUE_BUYER' and not is_verified) then
    raise exception 'An account bypassed the default buyer profile.';
  end if;
end $$;

set local role authenticated;
select set_config('request.jwt.claim.sub', '00000000-0000-0000-0000-000000007902', true);
do $$
begin
  begin
    perform public.request_operator_role('23', null, 'JVBERi0xLjQK', null, '2026-11-30');
    raise exception 'An application without both documents was accepted.';
  exception when raise_exception then
    if sqlerrm <> 'Attach both documents, each no larger than 3 MB.' then raise; end if;
  end;
  begin
    perform public.request_operator_role('23', null, 'JVBERi0xLjQK', 'iVBORw0KGgoA');
    raise exception 'A legacy client submitted an application without accepting the terms.';
  exception when raise_exception then
    if sqlerrm <> 'Update AgriResQ to review and accept the application terms before submitting.' then raise; end if;
  end;
  begin
    perform public.request_operator_role('23', null, 'JVBERi0xLjQK', 'iVBORw0KGgoA', '2026-01-01');
    raise exception 'An application used superseded terms.';
  exception when raise_exception then
    if sqlerrm <> 'Accept the current application terms before submitting.' then raise; end if;
  end;
  begin
    insert into public.iot_nodes (operator_id, device_token, stall_location)
    values (auth.uid(), 'panel-test-unverified', 'Stall 23');
    raise exception 'An unverified buyer bound an IoT node.';
  exception when raise_exception then
    if sqlerrm <> 'An active, verified stall operator is required.' then raise; end if;
  end;
  begin
    perform public.save_operator_listing(1, 100, false);
    raise exception 'A rescue buyer published a listing.';
  exception when raise_exception then
    if sqlerrm <> 'Only verified stall operators can publish or change prices.' then raise; end if;
  end;
end $$;

select public.request_operator_role('23', 'Test application', 'JVBERi0xLjQK', 'iVBORw0KGgoA', '2026-11-30') as application_id \gset
select set_config('test.application_id', :'application_id', true);
do $$
begin
  begin
    perform public.admin_role_request_document(current_setting('test.application_id')::bigint, 'government_id');
    raise exception 'A non-administrator could retrieve a private document.';
  exception when raise_exception then
    if sqlerrm <> 'Administrators only.' then raise; end if;
  end;
end $$;

select set_config('request.jwt.claim.sub', '00000000-0000-0000-0000-000000007901', true);
do $$
begin
  if (select count(*) from public.admin_role_request_document(current_setting('test.application_id')::bigint, 'government_id')
      where content_type = 'application/pdf') <> 1 then raise exception 'Government ID was not retrievable.'; end if;
  if (select count(*) from public.admin_role_request_document(current_setting('test.application_id')::bigint, 'stall_document')
      where content_type = 'image/png') <> 1 then raise exception 'Stall document was not retrievable.'; end if;
end $$;
select public.admin_decide_role_request(:application_id, true);

select set_config('request.jwt.claim.sub', '00000000-0000-0000-0000-000000007904', true);
select public.request_operator_role('25', null, 'JVBERi0xLjQK', 'iVBORw0KGgoA', '2026-11-30') as declined_id \gset
select set_config('test.declined_id', :'declined_id', true);
select set_config('request.jwt.claim.sub', '00000000-0000-0000-0000-000000007901', true);
select public.admin_reject_role_request(:declined_id, 'Permit needs renewal.');

insert into public.price_benchmarks
  (crop_type, market, frequency, period_start, period_end, low_price_per_kg, high_price_per_kg, source_url)
values ('EGGPLANT', 'Bulua', 'DAILY', (now() at time zone 'Asia/Manila')::date,
        (now() at time zone 'Asia/Manila')::date, 30, 40, 'https://cagayandeoro.da.gov.ph/test-report');

reset role;
do $$
begin
  if not exists (select 1 from public.role_requests where id = current_setting('test.application_id')::bigint
      and status = 'APPROVED' and decided_by = '00000000-0000-0000-0000-000000007901') then
    raise exception 'Missing approval audit.';
  end if;
  if not exists (select 1 from public.role_requests where id = current_setting('test.application_id')::bigint
      and terms_version = '2026-11-30' and terms_accepted_at is not null) then
    raise exception 'Missing terms acceptance audit.';
  end if;
  if not exists (select 1 from public.role_requests r join public.profiles p on p.id = r.user_id
      where r.id = current_setting('test.declined_id')::bigint and r.status = 'REJECTED'
      and r.decided_by = '00000000-0000-0000-0000-000000007901'
      and p.role = 'RESCUE_BUYER' and not p.is_verified) then
    raise exception 'The rejection was not audited or granted operator access.';
  end if;
end $$;
insert into public.products (operator_id, crop_type, freshness_status, quantity_kg, base_price_per_kg,
                             current_price_per_kg, source_scan_id, scan_listing_deadline)
values ('00000000-0000-0000-0000-000000007902', 'EGGPLANT', 'GREEN', 5, 100, 100, 79000002, now() + interval '1 hour')
returning id as batch_id \gset
select set_config('test.batch_id', :'batch_id', true);

set local role authenticated;
select set_config('request.jwt.claim.sub', '00000000-0000-0000-0000-000000007902', true);
do $$
begin
  if not public.is_verified_operator(auth.uid()) then raise exception 'Approved buyer is still unverified.'; end if;
  if public.rescue_discount_proposal(current_setting('test.batch_id')::bigint) is not null then
    raise exception 'Fresh batch has a discount proposal.';
  end if;
  if (select high_price_per_kg from public.active_price_benchmark('EGGPLANT')) is distinct from 40 then
    raise exception 'The current Cagayan de Oro price benchmark was not loaded.';
  end if;
  begin
    perform public.save_operator_listing(current_setting('test.batch_id')::bigint, 500, true, 350);
    raise exception 'A Fresh batch was given a rescue discount.';
  exception when raise_exception then
    if sqlerrm <> 'Rescue discounts require an At-Risk batch and a price below the regular price.' then raise; end if;
  end;
end $$;
select id as listing_id from public.save_operator_listing(:batch_id, 500, false) \gset
select public.register_android_push('00000000-0000-0000-0000-000000007912', 'test-operator-device-token');

select set_config('request.jwt.claim.sub', '00000000-0000-0000-0000-000000007903', true);
insert into public.saved_listings (listing_id, user_id) values (:listing_id, auth.uid());
select public.register_android_push('00000000-0000-0000-0000-000000007913', 'test-saved-buyer-device-token');
select set_config('request.jwt.claim.sub', '00000000-0000-0000-0000-000000007904', true);
select public.register_android_push('00000000-0000-0000-0000-000000007914', 'test-unsaved-buyer-device-token');

reset role;
update public.products set freshness_status = 'AMBER', predicted_shelf_life = 1.5 where id = :batch_id;
update public.products set freshness_status = 'AMBER' where id = :batch_id;
set local role authenticated;
select set_config('request.jwt.claim.sub', '00000000-0000-0000-0000-000000007902', true);
do $$
declare
  batch bigint := current_setting('test.batch_id')::bigint;
  proposal jsonb := public.rescue_discount_proposal(batch);
begin
  if (proposal->>'discounted_price')::numeric is distinct from 400
     or (proposal->>'percentage')::numeric is distinct from 20 then
    raise exception 'Unexpected proposal.';
  end if;
  if not exists (select 1 from public.marketplace_listings
                 where product_id = batch and listed_price = 500 and not discount_enabled) then
    raise exception 'The proposal had already changed the price.';
  end if;
  if (select count(*) from public.notifications where product_id = batch and user_id = auth.uid()
      and notification_type = 'AT_RISK_BATCH' and message like '%confirm%') <> 1 then
    raise exception 'Expected exactly one operator confirmation alert.';
  end if;
  begin
    perform public.confirm_rescue_discount(batch, 500, 350, true);
    raise exception 'A stale proposal was confirmed.';
  exception when raise_exception then
    if sqlerrm not like 'This discount proposal changed%' then raise; end if;
  end;
end $$;
select id from public.confirm_rescue_discount(:batch_id, 500, 400, true);
select id from public.save_operator_listing(:batch_id, 500, true, 400);
select id from public.save_operator_listing(:batch_id, 500, true, 350);

reset role;
do $$
begin
  if not exists (select 1 from public.marketplace_listings where product_id = current_setting('test.batch_id')::bigint
      and current_price = 500 and listed_price = 350 and discount_percentage = 30 and discount_enabled) then
    raise exception 'Unexpected rescue price or percentage.';
  end if;
  if (select count(*) from public.notifications
      where product_id = current_setting('test.batch_id')::bigint and notification_type = 'PRICE_DROP'
      and user_id = '00000000-0000-0000-0000-000000007903') <> 2 then
    raise exception 'Expected one activation and one price-drop notification for the saved buyer.';
  end if;
  if exists (select 1 from public.notifications
      where product_id = current_setting('test.batch_id')::bigint and notification_type = 'PRICE_DROP'
      and user_id = '00000000-0000-0000-0000-000000007904') then
    raise exception 'An unsaved buyer received a price-drop notification.';
  end if;
  create temporary table push_claims on commit drop as select * from public.claim_android_push();
  if (select count(*) from push_claims
      where user_id = '00000000-0000-0000-0000-000000007902' and notification_type = 'AT_RISK_BATCH') <> 1 then
    raise exception 'Expected one Android push for the operator.';
  end if;
  if (select count(*) from push_claims
      where user_id = '00000000-0000-0000-0000-000000007903' and notification_type = 'PRICE_DROP') <> 2 then
    raise exception 'Saved buyer Android push deliveries could not be claimed.';
  end if;
end $$;

insert into public.chat_threads (listing_id, operator_id, buyer_id, transaction_completed, is_archived)
values (:listing_id, '00000000-0000-0000-0000-000000007902', '00000000-0000-0000-0000-000000007903', true, true),
       (:listing_id, '00000000-0000-0000-0000-000000007902', '00000000-0000-0000-0000-000000007904', false, false);
select set_config('test.thread_id', (select id::text from public.chat_threads
  where listing_id = :listing_id and transaction_completed), true);
select set_config('test.open_thread_id', (select id::text from public.chat_threads
  where listing_id = :listing_id and not transaction_completed), true);

set local role authenticated;
select set_config('request.jwt.claim.sub', '00000000-0000-0000-0000-000000007904', true);
do $$
begin
  begin
    perform public.rate_completed_deal(current_setting('test.thread_id')::bigint, 5);
    raise exception 'Another buyer rated the deal.';
  exception when raise_exception then
    if sqlerrm <> 'Only the buyer can rate a completed transaction.' then raise; end if;
  end;
  begin
    perform public.rate_completed_deal(current_setting('test.open_thread_id')::bigint, 5);
    raise exception 'The buyer rated an open deal.';
  exception when raise_exception then
    if sqlerrm <> 'Only the buyer can rate a completed transaction.' then raise; end if;
  end;
end $$;

select set_config('request.jwt.claim.sub', '00000000-0000-0000-0000-000000007903', true);
select public.rate_completed_deal(current_setting('test.thread_id')::bigint, 5, '  Smooth pickup  ');
do $$
begin
  if not exists (select 1 from public.ratings where thread_id = current_setting('test.thread_id')::bigint
                 and stars = 5 and buyer_id = auth.uid() and comment = 'Smooth pickup') then
    raise exception 'The rating was not saved.';
  end if;
  begin
    perform public.rate_completed_deal(current_setting('test.thread_id')::bigint, 4);
    raise exception 'The buyer rated twice.';
  exception when raise_exception then
    if sqlerrm <> 'You already rated this transaction.' then raise; end if;
  end;
end $$;

rollback;
