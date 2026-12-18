-- Database behaviour test — run with `npm run test:db` (scripts/test-db.sh).
-- 0043_super_admin_default_event_upi (D-035): the site-default event UPI may
-- be changed by every current or future super admin (profiles.is_super_admin,
-- never a participant ID) and by nobody else — an ordinary payments admin is
-- refused. Format and dedicated General Registration UPI guards, the
-- signature and the revoke/grant shape are unchanged, and the General
-- Registration settings RPC stays payments-scoped.
-- Fixture UPI ids are assembled at run time from obviously fake parts so no
-- UPI-shaped literal appears in the repository.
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
create or replace function pg_temp.as_user(p_n text) returns void language sql as $$
  select set_config('request.jwt.claim.sub', p_n, false) $$;
-- Synthetic, obviously fake UPI-format fixture: '<name>' || '@' || 'testbank'.
create or replace function pg_temp.upi(p_name text) returns text language sql immutable as $$
  select p_name || chr(64) || 'testbank' $$;
create or replace function pg_temp.stored() returns text language sql stable security definer as $$
  select default_event_upi_id from public.payment_destination_settings where id = 1 $$;
-- Calls the RPC as the current request user; returns the stored value after.
create or replace function pg_temp.set_default(p_upi text) returns text language plpgsql as $$
begin
  perform public.admin_set_default_event_upi(p_upi);
  return pg_temp.stored();
end $$;

insert into auth.users (id, email) values
  ('00000000-0000-0000-0000-000000004301', 'super-a@x.test'),
  ('00000000-0000-0000-0000-000000004302', 'super-b@x.test'),
  ('00000000-0000-0000-0000-000000004303', 'pay@x.test'),
  ('00000000-0000-0000-0000-000000004304', 'ev@x.test'),
  ('00000000-0000-0000-0000-000000004305', 'part@x.test'),
  ('00000000-0000-0000-0000-000000004306', 'future@x.test');
update public.profiles set approval_status = 'approved'
 where id::text like '00000000-0000-0000-0000-00000000430%';
-- Two super admins with NO payments scope: authority comes from is_super_admin only.
update public.profiles set role = 'admin', is_super_admin = true, admin_scopes = '{}'
 where id in ('00000000-0000-0000-0000-000000004301', '00000000-0000-0000-0000-000000004302');
update public.profiles set role = 'admin', admin_scopes = array['payments'] where id = '00000000-0000-0000-0000-000000004303';
update public.profiles set role = 'admin', admin_scopes = array['events']   where id = '00000000-0000-0000-0000-000000004304';
update public.profiles set role = 'admin', admin_scopes = array['events', 'payments', 'users'] where id = '00000000-0000-0000-0000-000000004306';

-- ── 1. contract: signature, return type, privileges, guard source ──────────
select pg_temp.check(
  (select count(*) = 1 from pg_proc where proname = 'admin_set_default_event_upi' and pronamespace = 'public'::regnamespace),
  '1: exactly one admin_set_default_event_upi overload');
select pg_temp.check(
  pg_get_function_identity_arguments('public.admin_set_default_event_upi(text)'::regprocedure) = 'p_upi_id text'
  and (select prorettype = 'public.payment_destination_settings'::regtype and prosecdef
         from pg_proc where oid = 'public.admin_set_default_event_upi(text)'::regprocedure),
  '1: signature (p_upi_id text) returns payment_destination_settings, security definer');
-- Even if anon had been granted execute (Supabase default privileges), re-running 0043 revokes it.
grant execute on function public.admin_set_default_event_upi(text) to anon;
\ir ../migrations/0043_super_admin_default_event_upi.sql
select pg_temp.check(
  has_function_privilege('authenticated', 'public.admin_set_default_event_upi(text)', 'execute')
  and not has_function_privilege('anon', 'public.admin_set_default_event_upi(text)', 'execute'),
  '1: execute granted to authenticated, revoked from anon');
select pg_temp.check(
  (select prosrc like '%is_super_admin()%' and prosrc not like '%has_admin_scope%'
     from pg_proc where oid = 'public.admin_set_default_event_upi(text)'::regprocedure),
  '1: authorization is the super-admin predicate, not a payments scope');
select pg_temp.check(
  (select prosrc not like '%participant_id%' and prosrc not ilike '%supadmin%'
     from pg_proc where oid = 'public.admin_set_default_event_upi(text)'::regprocedure),
  '1: no participant-ID based authorization');

-- ── 2. ordinary admins and participants are refused ───────────────────────
select pg_temp.check(pg_temp.stored() is null, '2: default starts unset');
set role authenticated;
select pg_temp.as_user('00000000-0000-0000-0000-000000004303');
select pg_temp.expect_error(format('select public.admin_set_default_event_upi(%L)', pg_temp.upi('pay.admin')), 'FORBIDDEN');
select pg_temp.as_user('00000000-0000-0000-0000-000000004306');
select pg_temp.expect_error(format('select public.admin_set_default_event_upi(%L)', pg_temp.upi('all.scopes')), 'FORBIDDEN');
select pg_temp.as_user('00000000-0000-0000-0000-000000004304');
select pg_temp.expect_error(format('select public.admin_set_default_event_upi(%L)', pg_temp.upi('events.admin')), 'FORBIDDEN');
select pg_temp.as_user('00000000-0000-0000-0000-000000004305');
select pg_temp.expect_error(format('select public.admin_set_default_event_upi(%L)', pg_temp.upi('participant')), 'FORBIDDEN');
reset role;
select pg_temp.check(pg_temp.stored() is null, '2: payments/events/all-scope admins and participants changed nothing');

-- ── 3. both current super admins may set it; format still enforced ────────
set role authenticated;
select pg_temp.as_user('00000000-0000-0000-0000-000000004301');
select pg_temp.expect_error($q$select public.admin_set_default_event_upi('not a upi')$q$, 'INVALID_UPI_ID');
select pg_temp.expect_error($q$select public.admin_set_default_event_upi(null)$q$, 'INVALID_UPI_ID');
select pg_temp.expect_error($q$select public.admin_set_default_event_upi('   ')$q$, 'INVALID_UPI_ID');
select pg_temp.check(pg_temp.set_default('  ' || pg_temp.upi('site.a') || ' ') = pg_temp.upi('site.a'), '3: super admin A sets the (trimmed) default');
select pg_temp.as_user('00000000-0000-0000-0000-000000004302');
select pg_temp.check(pg_temp.set_default(pg_temp.upi('site.b')) = pg_temp.upi('site.b'), '3: super admin B sets the default');
reset role;
select pg_temp.check((select updated_by = '00000000-0000-0000-0000-000000004302' from public.payment_destination_settings),
  '3: updated_by records the super admin');

-- ── 4. a FUTURE super admin is allowed the moment the flag is granted ─────
set role authenticated;
select pg_temp.as_user('00000000-0000-0000-0000-000000004303');
select pg_temp.expect_error(format('select public.admin_set_default_event_upi(%L)', pg_temp.upi('site.c')), 'FORBIDDEN');
reset role;
update public.profiles set is_super_admin = true where id = '00000000-0000-0000-0000-000000004303';
set role authenticated;
select pg_temp.as_user('00000000-0000-0000-0000-000000004303');
select pg_temp.check(pg_temp.set_default(pg_temp.upi('site.c')) = pg_temp.upi('site.c'), '4: newly promoted super admin may set the default');
reset role;

-- ── 5. demoted or banned super admins lose the power ───────────────────────
update public.profiles set is_super_admin = false where id = '00000000-0000-0000-0000-000000004303';
insert into public.profile_bans (profile_id, reason) values ('00000000-0000-0000-0000-000000004302', 'test ban');
set role authenticated;
select pg_temp.as_user('00000000-0000-0000-0000-000000004303');
select pg_temp.expect_error(format('select public.admin_set_default_event_upi(%L)', pg_temp.upi('demoted')), 'FORBIDDEN');
select pg_temp.as_user('00000000-0000-0000-0000-000000004302');
select pg_temp.expect_error(format('select public.admin_set_default_event_upi(%L)', pg_temp.upi('banned')), 'FORBIDDEN');
reset role;
select pg_temp.check(pg_temp.stored() = pg_temp.upi('site.c'), '5: demoted/banned attempts changed nothing');

-- ── 6. General Registration settings stay payments-scoped; UPIs stay apart ─
set role authenticated;
select pg_temp.as_user('00000000-0000-0000-0000-000000004306');   -- payments scope, not super
select public.admin_set_general_registration_settings(true, 1000, pg_temp.upi('gr.dedicated'), 'GR', '', '');
select pg_temp.as_user('00000000-0000-0000-0000-000000004304');   -- events only
select pg_temp.expect_error(
  format('select public.admin_set_general_registration_settings(false, 1000, %L, %L, %L, %L)', pg_temp.upi('gr.other'), 'GR', '', ''),
  'FORBIDDEN');
select pg_temp.as_user('00000000-0000-0000-0000-000000004301');   -- super admin: dedicated-UPI guard still applies
select pg_temp.expect_error(format('select public.admin_set_default_event_upi(%L)', upper(pg_temp.upi('gr.dedicated'))),
  'DEFAULT_UPI_MATCHES_GENERAL_REGISTRATION_UPI');
reset role;
select pg_temp.check((select enabled and upi_id = pg_temp.upi('gr.dedicated') from public.general_registration_settings)
                 and pg_temp.stored() = pg_temp.upi('site.c'), '6: GR settings payments-scoped; destinations distinct');

-- ── 7. anon and direct writes stay closed ─────────────────────────────────
set role authenticated;
select pg_temp.as_user('00000000-0000-0000-0000-000000004301');
select pg_temp.expect_error(format('update public.payment_destination_settings set default_event_upi_id = %L', pg_temp.upi('direct')), 'permission denied');
reset role;
set role anon;
select pg_temp.expect_error(format('select public.admin_set_default_event_upi(%L)', pg_temp.upi('anon')), 'permission denied');
reset role;
select pg_temp.check(pg_temp.stored() = pg_temp.upi('site.c'), '7: final default unchanged by refused writes');
select 'ALL 0043 TESTS PASSED';
