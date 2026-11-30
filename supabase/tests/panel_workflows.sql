-- Run as postgres against a test database with migrations 001–021 applied.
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

select set_config('request.jwt.claim.sub', '00000000-0000-0000-0000-000000007903', true);
insert into public.saved_listings (listing_id, user_id) values (:listing_id, auth.uid());
select public.register_android_push('00000000-0000-0000-0000-000000007913', 'test-saved-buyer-device-token');
select set_config('request.jwt.claim.sub', '00000000-0000-0000-0000-000000007904', true);
select public.register_android_push('00000000-0000-0000-0000-000000007914', 'test-unsaved-buyer-device-token');

reset role;
update public.products set freshness_status = 'AMBER' where id = :batch_id;
set local role authenticated;
select set_config('request.jwt.claim.sub', '00000000-0000-0000-0000-000000007902', true);
select id from public.save_operator_listing(:batch_id, 500, true, 375);
select id from public.save_operator_listing(:batch_id, 500, true, 375);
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
  if (select count(*) from public.claim_android_push()
      where user_id = '00000000-0000-0000-0000-000000007903' and notification_type = 'PRICE_DROP') <> 2 then
    raise exception 'Saved buyer Android push deliveries could not be claimed.';
  end if;
end $$;

rollback;
