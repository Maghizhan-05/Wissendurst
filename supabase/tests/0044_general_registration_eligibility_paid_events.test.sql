-- Database behaviour test — run with `npm run test:db` (scripts/test-db.sh).
-- 0044_general_registration_eligibility_paid_events (D-036): General
-- Registration is eligibility only. Selected events stay blocked until a
-- verified General Registration; verified holders register through the
-- ordinary flow and pay the current Event Master solo/team price with the
-- active price window and best Event Offer, frozen at intent creation. No
-- automatic enrolment, no waived price; every team member needs verified
-- General Registration and the head pays. Capacity and duplicate rules are
-- unchanged, and a genuinely free event stays free.
\set ON_ERROR_STOP 1

create or replace function pg_temp.expect_error(p_sql text, p_needle text) returns text
language plpgsql as $$
begin
  execute p_sql;
  raise exception 'EXPECTED_ERROR_NOT_RAISED: % (wanted %)', p_sql, p_needle;
exception when others then
  if sqlerrm like 'EXPECTED_ERROR_NOT_RAISED%' or position(p_needle in sqlerrm) = 0 then
    raise exception 'WRONG_ERROR for %: got "%" wanted "%"', p_sql, sqlerrm, p_needle;
  end if;
  return 'PASS error ' || p_needle;
end $$;
create or replace function pg_temp.check(p_ok boolean, p_label text) returns text
language plpgsql as $$
begin
  if not coalesce(p_ok, false) then raise exception 'FAIL: %', p_label; end if;
  return 'PASS ' || p_label;
end $$;
create or replace function pg_temp.u(p_n int) returns uuid language sql immutable as $$
  select ('00000000-0000-0000-0000-0000000044' || lpad(p_n::text, 2, '0'))::uuid $$;
create or replace function pg_temp.as_user(p_n int) returns void language sql as $$
  select set_config('request.jwt.claim.sub', pg_temp.u(p_n)::text, false) $$;
create or replace function pg_temp.ev(p_slug text) returns uuid language sql stable security definer as $$
  select id from public.events where slug = p_slug $$;
create or replace function pg_temp.reg(p_n int, p_slug text) returns public.registrations language sql stable security definer as $$
  select * from public.registrations where profile_id = pg_temp.u(p_n) and event_id = pg_temp.ev(p_slug) $$;
create or replace function pg_temp.gr(p_n int) returns public.general_registrations language sql stable security definer as $$
  select * from public.general_registrations where profile_id = pg_temp.u(p_n) $$;
create or replace function pg_temp.regs_of(p_n int) returns bigint language sql stable security definer as $$
  select count(*) from public.registrations where profile_id = pg_temp.u(p_n) $$;
-- Fixture: a verified General Registration without the id conversion.
create or replace function pg_temp.fixture_gr(p_n int) returns void language sql as $$
  insert into public.general_registrations (profile_id, status, amount, upi_id, payee_name, transaction_id, verified_at)
  values (pg_temp.u(p_n), 'verified', 100000, 'x@bank', 'x', 'UTRGR44' || lpad(p_n::text, 4, '0'), now()) $$;

-- Users: 0 events+payments admin, 1 payments admin, 3 signups admin,
-- 10..19 participants (approved through the RPC so they hold E ids).
insert into auth.users (id, email, raw_user_meta_data)
select pg_temp.u(n), 'd' || n || '@x.test', json_build_object('full_name', 'D' || n)::jsonb
from generate_series(0, 19) n;
update public.profiles set approval_status = 'approved', role = 'admin' where id in (pg_temp.u(0), pg_temp.u(1), pg_temp.u(3));
update public.profiles set admin_scopes = array['events', 'payments'] where id = pg_temp.u(0);
update public.profiles set admin_scopes = array['payments'] where id = pg_temp.u(1);
update public.profiles set admin_scopes = array['signups'] where id = pg_temp.u(3);
update public.profiles set approval_status = 'approved' where id in (select pg_temp.u(n) from generate_series(10, 19) n);
select public.activate_profile(pg_temp.u(n), null, 'test') from generate_series(10, 19) n;
select pg_temp.check((select count(*) = 10 from public.profiles where participant_id like 'W27/E/%'),
  'setup: participants hold E ids');
update public.payment_destination_settings set default_event_upi_id = 'site.default@okbank';

insert into public.events (slug, title, registration_fee, team_fee, registration_open, is_live, team_enabled, team_min, team_max, max_participants) values
 ('gs',   'GR solo',        50000, 0, true, true, false, 1, 1, 2),
 ('gt',   'GR team',        20000, 0, true, true, false, 1, 1, null),
 ('gf',   'GR free',        0,     0, true, true, false, 1, 1, null),
 ('src',  'Offer source',   10000, 0, true, true, false, 1, 1, null),
 ('open', 'Not selected',   30000, 0, true, true, false, 1, 1, null);
set role authenticated;
select pg_temp.as_user(0);
select public.admin_set_event_pricing(pg_temp.ev('gt'), null, true, 1, 3, '[20000, 50000, 70000]');
select public.admin_set_general_registration_events(array[pg_temp.ev('gs'), pg_temp.ev('gt'), pg_temp.ev('gf')]);
select public.admin_set_general_registration_settings(true, 100000, 'wd27.general@okbank', 'Wissendurst GR', '', '');
reset role;
select pg_temp.check((select string_agg(slug, ',' order by slug) from public.events where general_registration_covered) = 'gf,gs,gt',
  'setup: gs, gt and gf are selected for General Registration');

-- Verified General Registration for 10, 11, 12, 16 (fixture); 13 goes through
-- the real verify flow; 14 and 15 never take General Registration.
select pg_temp.fixture_gr(n) from unnest(array[10, 11, 12, 16]) n;

-- ── 1. contract ────────────────────────────────────────────────────────────
select pg_temp.check((select prosrc not like '%is_general_registered%' from pg_proc where oid = 'public.event_offer_price(uuid, uuid, integer)'::regprocedure),
  '1: event_offer_price no longer forces selected events to 0');
select pg_temp.check((select prosrc like '%is_general_registered%' and prosrc like '%GENERAL_REGISTRATION_REQUIRED%'
                      from pg_proc where oid = 'public.submit_payment(uuid, text, text, text, numeric)'::regprocedure),
  '1: submit_payment gates selected events on verified General Registration');
select pg_temp.check(has_function_privilege('authenticated', 'public.submit_payment(uuid, text, text, text, numeric)', 'execute'),
  '1: participants can still call submit_payment');

-- ── 2. verification never auto-enrols and never waives the price ──────────
set role authenticated;
select pg_temp.as_user(13);
select public.start_general_registration();
select pg_temp.check((public.submit_general_registration_payment('UTR4400013', null)).status = 'under_review',
  '2: General Registration payment submitted for review');
select pg_temp.as_user(1);
select pg_temp.check((public.admin_review_general_registration((pg_temp.gr(13)).id, 'verified')).status = 'verified',
  '2: General Registration verified through the real flow');
select pg_temp.as_user(13);
select pg_temp.check((select solo_amount = 50000 and solo_list = 50000 from public.my_offer_prices(array[pg_temp.ev('gs')])),
  '2: a verified holder previews the full selected-event price');
reset role;
select pg_temp.check(pg_temp.regs_of(13) = 0, '2: verification creates no event registration');
select pg_temp.check((select amount = 50000 and discount = 0 from public.event_offer_price(pg_temp.u(13), pg_temp.ev('gs'), 1)),
  '2: authoritative price for a verified holder is the Event Master price');
select pg_temp.check((select amount = 50000 from public.event_offer_price(pg_temp.u(14), pg_temp.ev('gs'), 1)),
  '2: unverified participants see the same price');

-- ── 3. unverified participants stay blocked ───────────────────────────────
set role authenticated;
select pg_temp.as_user(14);
select pg_temp.expect_error($q$select public.register_for_event(pg_temp.ev('gs'))$q$, 'GENERAL_REGISTRATION_REQUIRED');
select pg_temp.expect_error($q$select public.register_team(pg_temp.ev('gt'), array[]::uuid[], null)$q$, 'GENERAL_REGISTRATION_REQUIRED');
select pg_temp.expect_error($q$select public.register_for_event(pg_temp.ev('gf'))$q$, 'GENERAL_REGISTRATION_REQUIRED');
select pg_temp.as_user(10);
select pg_temp.expect_error($q$select public.register_team(pg_temp.ev('gt'), array[pg_temp.u(14)], 'Mixed')$q$, 'GENERAL_REGISTRATION_REQUIRED');
reset role;
select pg_temp.check(pg_temp.regs_of(14) = 0 and pg_temp.regs_of(10) = 0, '3: refused registrations leave no rows');
-- an unverified participant's pre-selection intent can't be paid
insert into public.registrations (profile_id, event_id, amount, registration_status, payment_status, hold_expires_at, list_price)
values (pg_temp.u(14), pg_temp.ev('gt'), 20000, 'pending', 'unpaid', now() + interval '72 hours', 20000);
set role authenticated;
select pg_temp.as_user(14);
select pg_temp.expect_error($q$select public.submit_payment((pg_temp.reg(14, 'gt')).id, 'UTR4400140', null)$q$, 'GENERAL_REGISTRATION_REQUIRED');
reset role;
select pg_temp.check((select payment_status = 'unpaid' and transaction_id is null from pg_temp.reg(14, 'gt')),
  '3: refused payment leaves the intent untouched');
delete from public.registrations where profile_id = pg_temp.u(14) and event_id = pg_temp.ev('gt');

-- ── 4. solo: normal paid intent → under review → confirmed ────────────────
set role authenticated;
select pg_temp.as_user(10);
select pg_temp.check((public.register_for_event(pg_temp.ev('gs'))).amount = 50000, '4: verified holder registers at the Event Master price');
reset role;
select pg_temp.check((select registration_status = 'pending' and payment_status = 'unpaid' and amount = 50000
                      and list_price = 50000 and offer_discount = 0 and hold_expires_at is not null
                      from pg_temp.reg(10, 'gs')), '4: solo intent is pending/unpaid with a timed hold');
set role authenticated;
select pg_temp.as_user(10);
select pg_temp.expect_error($q$select public.register_for_event(pg_temp.ev('gs'))$q$, 'ALREADY_REGISTERED');
select pg_temp.check((public.submit_payment((pg_temp.reg(10, 'gs')).id, 'UTR4400100', null)).payment_status = 'under_review',
  '4: verified holder submits payment evidence');
select pg_temp.as_user(1);
select pg_temp.check((public.admin_set_payment_status((pg_temp.reg(10, 'gs')).id, 'verified')).registration_status = 'confirmed',
  '4: admin verification confirms the registration');
reset role;
select pg_temp.check((select amount = 50000 and payment_status = 'verified' from pg_temp.reg(10, 'gs')), '4: confirmed at the paid amount');
set role authenticated;
select pg_temp.as_user(10);
select pg_temp.expect_error($q$select public.submit_payment((pg_temp.reg(10, 'gs')).id, 'UTR4400101', null)$q$, 'ALREADY_PAID');
reset role;

-- ── 5. price window frozen at intent creation; capacity unchanged ─────────
set role authenticated;
select pg_temp.as_user(0);
select public.admin_set_event_price_windows(pg_temp.ev('gs'),
  jsonb_build_array(jsonb_build_object('kind', 'early_bird', 'starts_at', now() - interval '1 day',
                                       'ends_at', now() + interval '1 day', 'adjustment', -10000)));
select pg_temp.as_user(11);
select pg_temp.check((public.register_for_event(pg_temp.ev('gs'))).amount = 40000, '5: early-bird window applies to a verified holder');
reset role;
select pg_temp.check((select list_price = 40000 and registration_status = 'pending' from pg_temp.reg(11, 'gs')), '5: window price frozen on the intent');
update public.event_pricing_windows set adjustment = -20000 where event_id = pg_temp.ev('gs');
select pg_temp.check((pg_temp.reg(11, 'gs')).amount = 40000, '5: later window changes never reprice the intent');
set role authenticated;
select pg_temp.as_user(12);
select pg_temp.expect_error($q$select public.register_for_event(pg_temp.ev('gs'))$q$, 'EVENT_FULL');
reset role;
select pg_temp.check(pg_temp.regs_of(12) = 0, '5: a pending intent holds its seat (capacity 2 reached)');

-- ── 6. team: tier + window + best offer, every member verified, head pays ─
-- 12 holds a confirmed, verified registration for the offer source event.
set role authenticated;
select pg_temp.as_user(12);
select public.register_for_event(pg_temp.ev('src'));
select public.submit_payment((pg_temp.reg(12, 'src')).id, 'UTR4400120', null);
select pg_temp.as_user(1);
select public.admin_set_payment_status((pg_temp.reg(12, 'src')).id, 'verified');
reset role;
insert into public.event_offers (source_event_id, target_event_id, discount_amount, enabled) values
  (pg_temp.ev('src'), pg_temp.ev('gt'), 15000, true),
  (pg_temp.ev('open'), pg_temp.ev('gt'), 25000, true);   -- 12 doesn't qualify for this one
set role authenticated;
select pg_temp.as_user(0);
select public.admin_set_event_price_windows(pg_temp.ev('gt'),
  jsonb_build_array(jsonb_build_object('kind', 'late_bird', 'starts_at', now() - interval '1 day',
                                       'ends_at', now() + interval '1 day', 'adjustment', 5000)));
reset role;
select pg_temp.check((select amount = 45000 and list_price = 60000 and discount = 15000
                      from public.event_offer_price(pg_temp.u(12), pg_temp.ev('gt'), 2)),
  '6: two-person tier 50000 + window 2×5000 − best offer 15000 = 45000');
set role authenticated;
select pg_temp.as_user(12);
select pg_temp.expect_error($q$select public.register_team(pg_temp.ev('gt'), array[pg_temp.u(15)], 'Gamma')$q$, 'GENERAL_REGISTRATION_REQUIRED');
select public.register_team(pg_temp.ev('gt'), array[pg_temp.u(13)], 'Gamma');
reset role;
select pg_temp.check((select amount = 45000 and list_price = 60000 and offer_discount = 15000
                      and offer_source_event_id = pg_temp.ev('src') and is_team_head
                      and registration_status = 'pending' and payment_status = 'unpaid' and hold_expires_at is not null
                      from pg_temp.reg(12, 'gt')), '6: head intent frozen at the team price with the best offer');
select pg_temp.check((select amount = 0 and not is_team_head and registration_status = 'pending' and payment_status = 'unpaid'
                      from pg_temp.reg(13, 'gt')), '6: member row is pending, the head pays for the team');
set role authenticated;
select pg_temp.as_user(13);
select pg_temp.expect_error($q$select public.submit_payment((pg_temp.reg(13, 'gt')).id, 'UTR4400130', null)$q$, 'TEAM_HEAD_PAYS');
select pg_temp.as_user(12);
select pg_temp.check((public.submit_payment((pg_temp.reg(12, 'gt')).id, 'UTR4400121', null)).payment_status = 'under_review',
  '6: team head submits the team payment');
select pg_temp.as_user(1);
select public.admin_set_payment_status((pg_temp.reg(12, 'gt')).id, 'verified');
reset role;
select pg_temp.check((select count(*) = 2 and bool_and(registration_status = 'confirmed' and payment_status = 'verified')
                      from public.registrations where team_id = (pg_temp.reg(12, 'gt')).team_id),
  '6: verification confirms the whole team');
select pg_temp.check((pg_temp.reg(12, 'gt')).amount = 45000, '6: team confirmed at the paid team price');

-- roster: a verified head may not add an unverified teammate
set role authenticated;
select pg_temp.as_user(16);
select public.register_team(pg_temp.ev('gt'), array[]::uuid[], null);
reset role;
select pg_temp.check((select amount = 25000 and list_price = 25000 and registration_status = 'pending' from pg_temp.reg(16, 'gt')),
  '6: one-person team pays tier 20000 + window 5000');
set role authenticated;
select pg_temp.as_user(16);
select pg_temp.expect_error($q$select public.edit_team_roster((pg_temp.reg(16, 'gt')).id, array[pg_temp.u(15)], 'Delta')$q$, 'GENERAL_REGISTRATION_REQUIRED');
reset role;

-- a team formed before the event was selected: the head can't pay while any
-- active member lacks verified General Registration
insert into public.teams (event_id, head_profile_id, name) values (pg_temp.ev('gt'), pg_temp.u(11), 'Legacy mixed');
insert into public.registrations (profile_id, event_id, amount, registration_status, payment_status, hold_expires_at, team_id, is_team_head, list_price)
select pg_temp.u(n), pg_temp.ev('gt'), case when n = 11 then 50000 else 0 end, 'pending', 'unpaid', now() + interval '72 hours',
       (select id from public.teams where name = 'Legacy mixed'), n = 11, case when n = 11 then 50000 end
from unnest(array[11, 15]) n;
set role authenticated;
select pg_temp.as_user(11);
select pg_temp.expect_error($q$select public.submit_payment((pg_temp.reg(11, 'gt')).id, 'UTR4400110', null)$q$, 'GENERAL_REGISTRATION_REQUIRED');
reset role;
select pg_temp.check((select payment_status = 'unpaid' and transaction_id is null from pg_temp.reg(11, 'gt')),
  '6: refused team payment leaves the head intent untouched');

-- ── 7. genuinely free selected event stays free; unselected events unchanged
set role authenticated;
select pg_temp.as_user(10);
select public.register_for_event(pg_temp.ev('gf'));
select pg_temp.as_user(15);
select pg_temp.check((public.register_for_event(pg_temp.ev('open'))).amount = 30000, '7: unselected events need no General Registration');
reset role;
select pg_temp.check((select amount = 0 and registration_status = 'confirmed' and payment_status = 'verified' and hold_expires_at is null
                      from pg_temp.reg(10, 'gf')), '7: a ₹0 Event Master price confirms straight away');

select 'ALL 0044 TESTS PASSED';
