-- Database behaviour test — run with `npm run test:db` (scripts/test-db.sh).
-- 0039 (D-032 A): a team head may edit the name/full roster of a team whose
-- payment was REJECTED. Rejected teams hold no seats, so every reopening edit
-- re-acquires capacity for the whole proposed team (same size included),
-- re-prices at the current team-size price, resets every row to a fresh
-- pending/unpaid 72 h intent without active evidence, keeps the append-only
-- rejection history and logs roster_reopened. Evidence locks it again.
\set ON_ERROR_STOP 1
grant all on all tables in schema public to anon, authenticated;
grant all on all sequences in schema public to anon, authenticated;

create or replace function pg_temp.expect_error(p_sql text, p_needle text) returns text
language plpgsql as $$
declare v_detail text;
begin
  execute p_sql;
  raise exception 'EXPECTED_ERROR_NOT_RAISED: % (wanted %)', p_sql, p_needle;
exception when others then
  get stacked diagnostics v_detail = pg_exception_detail;
  if sqlerrm like 'EXPECTED_ERROR_NOT_RAISED%' or position(p_needle in sqlerrm || ' ' || coalesce(v_detail, '')) = 0 then
    raise exception 'WRONG_ERROR for %: got "%" (%) wanted "%"', p_sql, sqlerrm, v_detail, p_needle;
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
  select ('00000000-0000-0000-0000-0000000039' || lpad(p_n::text, 2, '0'))::uuid $$;
create or replace function pg_temp.ev(p_slug text) returns uuid language sql stable security definer as $$
  select id from public.events where slug = p_slug $$;
create or replace function pg_temp.reg(p_n int, p_slug text) returns public.registrations language sql stable security definer as $$
  select * from public.registrations where profile_id = pg_temp.u(p_n) and event_id = pg_temp.ev(p_slug) $$;
create or replace function pg_temp.seats(p_slug text) returns int language sql stable security definer as $$
  select public.event_seats_taken(pg_temp.ev(p_slug)) $$;
create or replace function pg_temp.team_state(p_n int, p_slug text) returns text language sql stable security definer as $$
  select string_agg(right(profile_id::text, 2) || ':' || registration_status || ':' || payment_status, ',' order by profile_id)
  from public.registrations where team_id = (pg_temp.reg(p_n, p_slug)).team_id $$;
create or replace function pg_temp.snap(p_n int, p_slug text) returns text language sql stable security definer as $$
  select coalesce(string_agg(row_to_json(r)::text, '|' order by r.id), '') || '#' ||
         coalesce((select row_to_json(t)::text from public.teams t where t.id = (pg_temp.reg(p_n, p_slug)).team_id), '')
  from public.registrations r where r.team_id = (pg_temp.reg(p_n, p_slug)).team_id $$;
create or replace function pg_temp.as_user(p_n int) returns void language sql as $$
  select set_config('request.jwt.claim.sub', pg_temp.u(p_n)::text, false) $$;
create temp table saved (k text primary key, v text);
grant all on saved to authenticated, anon;
create or replace function pg_temp.save(p_k text, p_v text) returns void language sql as $$
  insert into saved values (p_k, p_v) on conflict (k) do update set v = excluded.v $$;
create or replace function pg_temp.saved(p_k text) returns text language sql as $$ select v from saved where k = p_k $$;
-- Head pays, then the organizer rejects the payment (whole team rejected).
create or replace function pg_temp.pay_and_reject(p_head int, p_slug text, p_utr text) returns void language plpgsql as $$
begin
  perform pg_temp.as_user(p_head);
  perform public.submit_payment((pg_temp.reg(p_head, p_slug)).id, p_utr, 'p/' || p_utr || '.png');
  perform pg_temp.as_user(0);
  perform public.admin_set_payment_status((pg_temp.reg(p_head, p_slug)).id, 'rejected', 'blurry');
end $$;

insert into auth.users (id, email, raw_user_meta_data)
select pg_temp.u(n), 'r'||n||'@x.test', json_build_object('full_name','R'||n)::jsonb from generate_series(0, 30) n;
update public.profiles set approval_status = 'approved';
update public.profiles set role = 'admin', admin_scopes = array['events','payments'] where id = pg_temp.u(0);

insert into public.events (slug, title, registration_fee, team_fee, registration_open, is_live, team_enabled, team_max, max_participants) values
  ('t',   'Team',     10000, 20000, true, true, true,  4, null),
  ('cap', 'Capacity', 10000, 20000, true, true, true,  3, 3),
  ('s',   'Solo',     10000,     0, true, true, false, 4, null);

-- ── A. reject → reopen with an added teammate ──────────────────────────────
set role authenticated;
select pg_temp.as_user(1);
select pg_temp.check((public.register_team(pg_temp.ev('t'), array[pg_temp.u(2)], 'Alpha')).amount = 20000, 'A: team of two priced at the size-2 tier');
select pg_temp.pay_and_reject(1, 't', 'UTR39000001');
reset role;
select pg_temp.check(pg_temp.team_state(1, 't') = '01:rejected:rejected,02:rejected:rejected', 'A: whole team rejected');
select pg_temp.check(pg_temp.seats('t') = 0, 'A: a rejected team holds no seats');
select pg_temp.check((select count(*) = 1 from public.payment_rejections where registration_id = (pg_temp.reg(1,'t')).id), 'A: one rejection recorded');
select pg_temp.save('a_reject', (select row_to_json(x)::text from public.payment_rejections x where registration_id = (pg_temp.reg(1,'t')).id));
-- size-3 price changes while rejected: the reopen uses the CURRENT price
set role authenticated;
select pg_temp.as_user(0);
select public.admin_set_event_pricing(pg_temp.ev('t'), null, true, 1, 4, '[10000,20000,33000,40000]');
select pg_temp.as_user(2);
select pg_temp.expect_error(format($q$select public.edit_team_roster(%L, array[%L]::uuid[], 'Alpha')$q$, (pg_temp.reg(2,'t')).id, pg_temp.u(1)), 'REGISTRATION_NOT_FOUND');
select pg_temp.as_user(1);
select pg_temp.check((public.edit_team_roster((pg_temp.reg(1,'t')).id, array[pg_temp.u(2), pg_temp.u(3)], 'Alpha Reborn')).registration_status = 'pending',
  'A: head reopens a rejected team with a new teammate');
reset role;
select pg_temp.check(pg_temp.team_state(1, 't') = '01:pending:unpaid,02:pending:unpaid,03:pending:unpaid', 'A: every team row reset to pending/unpaid');
select pg_temp.check((select bool_and(hold_expires_at between now() + interval '71 hours 59 minutes' and now() + interval '72 hours 1 minute'
                                      and transaction_id is null and payment_screenshot is null and ocr_raw_text is null
                                      and ocr_confidence is null and duplicate_of is null and verified_at is null)
                      from public.registrations where team_id = (pg_temp.reg(1,'t')).team_id),
  'A: fresh 72 h hold and no active evidence on any row');
select pg_temp.check((select amount = 33000 and list_price = 33000 from pg_temp.reg(1,'t')), 'A: head re-priced at the current size-3 tier');
select pg_temp.check((select bool_and(amount = 0) from public.registrations where team_id = (pg_temp.reg(1,'t')).team_id and not is_team_head), 'A: teammates owe nothing');
select pg_temp.check((select name = 'Alpha Reborn' from public.teams where id = (pg_temp.reg(1,'t')).team_id), 'A: name changed');
select pg_temp.check(pg_temp.seats('t') = 3, 'A: the reopened team re-acquired all three seats');
select pg_temp.check((select row_to_json(x)::text from public.payment_rejections x where registration_id = (pg_temp.reg(1,'t')).id) = pg_temp.saved('a_reject'),
  'A: rejection history preserved unchanged');
select pg_temp.check((select count(*) = 1 from public.payment_events where registration_id = (pg_temp.reg(1,'t')).id
                        and action = 'roster_reopened' and from_status = 'rejected' and to_status = 'unpaid'
                        and note not like '%@%' and note not like '%' || pg_temp.u(3)::text || '%'),
  'A: one distinct PII-free roster_reopened event');
select pg_temp.check(not exists (select 1 from public.payment_utr_claims where registration_id = (pg_temp.reg(1,'t')).id), 'A: no active UTR claim after reopening');
set role authenticated;
select pg_temp.as_user(1);
select pg_temp.expect_error(format($q$select public.submit_payment(%L, 'UTR39000001', 'p/again.png')$q$, (pg_temp.reg(1,'t')).id), 'UTR_PREVIOUSLY_REJECTED');
-- ordinary pending editing still works on the reopened intent
select pg_temp.check((public.edit_team_roster((pg_temp.reg(1,'t')).id, array[pg_temp.u(2), pg_temp.u(3)], 'Alpha Again')).id is not null, 'A: reopened team is a normal editable intent');
-- replacement evidence locks the roster again
select pg_temp.check((public.submit_payment((pg_temp.reg(1,'t')).id, 'UTR39000002', 'p/2.png')).payment_status = 'under_review', 'A: replacement payment submitted');
select pg_temp.expect_error(format($q$select public.edit_team_roster(%L, array[%L]::uuid[], 'Alpha')$q$, (pg_temp.reg(1,'t')).id, pg_temp.u(2)), 'ROSTER_LOCKED');
reset role;

-- ── B. removal keeps history: removed teammates are released, not deleted ─
set role authenticated;
select pg_temp.as_user(0);
select pg_temp.check((public.admin_set_payment_status((pg_temp.reg(1,'t')).id, 'rejected', 'wrong amount')).registration_status = 'rejected', 'B: rejected again');
reset role;
select pg_temp.save('b_u3', (pg_temp.reg(3,'t')).id::text);
insert into public.payment_events (registration_id, actor_id, action, note) values (pg_temp.saved('b_u3')::uuid, pg_temp.u(0), 'test_marker', 'history');
set role authenticated;
select pg_temp.as_user(1);
select pg_temp.check((public.edit_team_roster((pg_temp.reg(1,'t')).id, array[pg_temp.u(2)], 'Alpha')).amount = 20000, 'B: shrinking a rejected team re-prices at size 2');
reset role;
select pg_temp.check(pg_temp.team_state(1, 't') = '01:pending:unpaid,02:pending:unpaid', 'B: remaining team reopened');
select pg_temp.check((select id = pg_temp.saved('b_u3')::uuid and team_id is null and not is_team_head and registration_status = 'cancelled'
                        and transaction_id is null and payment_screenshot is null from pg_temp.reg(3,'t')),
  'B: removed teammate row kept, detached and cancelled');
select pg_temp.check((select count(*) = 1 from public.payment_events where registration_id = pg_temp.saved('b_u3')::uuid and action = 'test_marker'), 'B: removed teammate history kept');
select pg_temp.check((select count(*) = 2 from public.payment_rejections where registration_id = (pg_temp.reg(1,'t')).id), 'B: both rejections kept');
select pg_temp.check(pg_temp.seats('t') = 2, 'B: two seats held after reopening');
set role authenticated;
select pg_temp.as_user(4);
select pg_temp.check((public.register_team(pg_temp.ev('t'), array[pg_temp.u(3)], 'Freed')).id is not null, 'B: the released teammate can join another team');
reset role;

-- ── C. capacity: rejected teams must win their seats back (same size too) ──
set role authenticated;
select pg_temp.as_user(5);
select (public.register_team(pg_temp.ev('cap'), array[pg_temp.u(6)], 'Cee')).id is not null as c_team;
select pg_temp.pay_and_reject(5, 'cap', 'UTR39000005');
select pg_temp.as_user(7);
select (public.register_team(pg_temp.ev('cap'), array[pg_temp.u(8)], 'Dee')).id is not null as c_other;
reset role;
select pg_temp.check(pg_temp.seats('cap') = 2, 'C: another team took 2 of 3 seats');
select pg_temp.save('c_snap', pg_temp.snap(5, 'cap'));
select pg_temp.save('c_events', (select count(*)::text from public.payment_events));
set role authenticated;
select pg_temp.as_user(5);
select pg_temp.expect_error(format($q$select public.edit_team_roster(%L, array[%L]::uuid[], 'Cee')$q$, (pg_temp.reg(5,'cap')).id, pg_temp.u(9)), 'EVENT_FULL');
select pg_temp.expect_error(format($q$select public.edit_team_roster(%L, array[%L]::uuid[], 'Cee renamed')$q$, (pg_temp.reg(5,'cap')).id, pg_temp.u(6)), 'EVENT_FULL');
select pg_temp.expect_error(format($q$select public.edit_team_roster(%L, array[%L, %L]::uuid[], 'Cee')$q$, (pg_temp.reg(5,'cap')).id, pg_temp.u(6), pg_temp.u(9)), 'EVENT_FULL');
reset role;
select pg_temp.check(pg_temp.snap(5, 'cap') = pg_temp.saved('c_snap') and (select count(*)::text from public.payment_events) = pg_temp.saved('c_events'),
  'C: refused reopen changed nothing (no rows, name or audit)');
set role authenticated;
select pg_temp.as_user(7);
select pg_temp.check((public.cancel_my_registration((pg_temp.reg(7,'cap')).id)).registration_status = 'cancelled', 'C: other team withdraws');
select pg_temp.as_user(5);
select pg_temp.check((public.edit_team_roster((pg_temp.reg(5,'cap')).id, array[pg_temp.u(9)], 'Cee')).registration_status = 'pending', 'C: same-size swap succeeds once seats exist');
reset role;
select pg_temp.check(pg_temp.seats('cap') = 2 and pg_temp.team_state(5, 'cap') = '05:pending:unpaid,09:pending:unpaid', 'C: exactly the new team holds seats');
select pg_temp.check((select team_id is null and registration_status = 'cancelled' from pg_temp.reg(6,'cap')), 'C: swapped-out teammate released');

-- ── D. still blocked: confirmed, under review, solo, banned, conflicts ─────
set role authenticated;
select pg_temp.as_user(10);
select (public.register_team(pg_temp.ev('t'), array[pg_temp.u(11)], 'Eps')).id is not null as d_team;
select (public.submit_payment((pg_temp.reg(10,'t')).id, 'UTR39000010', 'p/10.png')).payment_status = 'under_review' as d_review;
select pg_temp.expect_error(format($q$select public.edit_team_roster(%L, array[%L]::uuid[], 'Eps')$q$, (pg_temp.reg(10,'t')).id, pg_temp.u(12)), 'ROSTER_LOCKED');
select pg_temp.as_user(0);
select (public.admin_set_payment_status((pg_temp.reg(10,'t')).id, 'verified', null)).registration_status = 'confirmed' as d_confirmed;
select pg_temp.as_user(10);
select pg_temp.expect_error(format($q$select public.edit_team_roster(%L, array[%L]::uuid[], 'Eps')$q$, (pg_temp.reg(10,'t')).id, pg_temp.u(12)), 'ROSTER_LOCKED');
-- solo (non-team) registrations have no roster
select pg_temp.as_user(13);
select (public.register_for_event(pg_temp.ev('s'))).id is not null as d_solo;
reset role;
update public.registrations set payment_status = 'rejected', registration_status = 'rejected', hold_expires_at = null where id = (pg_temp.reg(13,'s')).id;
set role authenticated;
select pg_temp.as_user(13);
select pg_temp.expect_error(format($q$select public.edit_team_roster(%L, array[]::uuid[], null)$q$, (pg_temp.reg(13,'s')).id), 'REGISTRATION_NOT_FOUND');
-- a conflicting teammate rolls the whole reopen back
select pg_temp.as_user(14);
select (public.register_team(pg_temp.ev('t'), array[pg_temp.u(15)], 'Zeta')).id is not null as d_zeta;
select pg_temp.pay_and_reject(14, 't', 'UTR39000014');
reset role;
select pg_temp.save('d_snap', pg_temp.snap(14, 't'));
set role authenticated;
select pg_temp.as_user(14);
select pg_temp.expect_error(format($q$select public.edit_team_roster(%L, array[%L, %L]::uuid[], 'Zeta')$q$, (pg_temp.reg(14,'t')).id, pg_temp.u(15), pg_temp.u(11)), 'MEMBER_ALREADY_REGISTERED');
reset role;
select pg_temp.check(pg_temp.snap(14, 't') = pg_temp.saved('d_snap'), 'D: refused reopen left the rejected team untouched');
-- banned head / banned new teammate
insert into public.profile_bans (profile_id, reason) values (pg_temp.u(16), 'test');
set role authenticated;
select pg_temp.as_user(14);
select pg_temp.expect_error(format($q$select public.edit_team_roster(%L, array[%L, %L]::uuid[], 'Zeta')$q$, (pg_temp.reg(14,'t')).id, pg_temp.u(15), pg_temp.u(16)), 'MEMBER_BANNED');
reset role;
insert into public.profile_bans (profile_id, reason) values (pg_temp.u(14), 'test');
set role authenticated;
select pg_temp.as_user(14);
select pg_temp.expect_error(format($q$select public.edit_team_roster(%L, array[%L]::uuid[], 'Zeta two')$q$, (pg_temp.reg(14,'t')).id, pg_temp.u(15)), 'ACCOUNT_BANNED');
reset role;
select pg_temp.check(pg_temp.snap(14, 't') = pg_temp.saved('d_snap'), 'D: banned attempts changed nothing');
-- an unchanged edit of a rejected team does not reopen it
delete from public.profile_bans where profile_id = pg_temp.u(14);
set role authenticated;
select pg_temp.as_user(14);
select pg_temp.check((public.edit_team_roster((pg_temp.reg(14,'t')).id, array[pg_temp.u(15)], 'Zeta')).registration_status = 'rejected', 'D: no-op edit returns the rejected team unchanged');
reset role;
select pg_temp.check(pg_temp.snap(14, 't') = pg_temp.saved('d_snap'), 'D: no-op left no trace');
-- pending (D-029/0030) editing is unchanged: hold never extended
set role authenticated;
select pg_temp.as_user(17);
select (public.register_team(pg_temp.ev('t'), array[pg_temp.u(18)], 'Eta')).id is not null as e_team;
reset role;
update public.registrations set hold_expires_at = now() + interval '1 hour' where team_id = (pg_temp.reg(17,'t')).team_id;
set role authenticated;
select pg_temp.as_user(17);
select (public.edit_team_roster((pg_temp.reg(17,'t')).id, array[pg_temp.u(18), pg_temp.u(19)], 'Eta')).id is not null as e_edit;
reset role;
select pg_temp.check((select hold_expires_at < now() + interval '2 hours' from pg_temp.reg(17,'t')), 'E: pending edits still never extend the hold');
select pg_temp.check(not exists (select 1 from public.payment_events where registration_id = (pg_temp.reg(17,'t')).id and action = 'roster_reopened'), 'E: pending edits are not reopenings');
select pg_temp.check(has_function_privilege('authenticated', 'public.edit_team_roster(uuid, uuid[], text)', 'execute')
                 and not has_function_privilege('anon', 'public.edit_team_roster(uuid, uuid[], text)', 'execute')
                 and not has_function_privilege('authenticated', 'public.team_roster_reopenable(public.registrations)', 'execute'),
  'F: privileges unchanged; reopen predicate internal');
