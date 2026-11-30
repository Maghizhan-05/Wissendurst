-- Database behaviour test — run with `npm run test:db` (scripts/test-db.sh).
-- 0042: claimed_at is the sole invitation-claim authority. Supabase-generated
-- internal passwords must not block same-head provisioning, sends or status.
\set ON_ERROR_STOP 1
grant all on storage.objects to service_role, authenticated;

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
  select ('00000000-0000-0000-0000-0000000042' || lpad(p_n::text, 2, '0'))::uuid $$;
create or replace function pg_temp.rq(p_n int) returns uuid language sql immutable as $$
  select ('00000000-0000-0000-0042-0000000000' || lpad(p_n::text, 2, '0'))::uuid $$;
create or replace function pg_temp.ev(p_slug text) returns uuid language sql stable security definer as $$
  select id from public.events where slug = p_slug $$;
create or replace function pg_temp.as_user(p_n int) returns void language sql as $$
  select set_config('request.jwt.claim.sub', case when p_n is null then '' else pg_temp.u(p_n)::text end, false) $$;
create or replace function pg_temp.provision(p_invitee int, p_head int, p_slug text, p_consent boolean default true)
returns public.teammate_invitations language sql as $$
  select public.server_provision_teammate_invitation(pg_temp.u(p_invitee), pg_temp.u(p_head), pg_temp.ev(p_slug), p_consent) $$;
create or replace function pg_temp.claim(p_n int, p_req int, p_initial boolean default false) returns jsonb language sql as $$
  select public.claim_teammate_invitation_send(pg_temp.u(p_n), pg_temp.rq(p_req), p_initial) $$;
create or replace function pg_temp.card(p_n int) returns text language sql security definer as $$
  insert into storage.objects (bucket_id, name, owner) values ('id-cards', pg_temp.u(p_n)::text || '/card.png', null) returning name $$;
create or replace function pg_temp.full_meta(p_n int) returns jsonb language sql immutable as $$
  select jsonb_build_object('full_name', 'Claim ' || p_n, 'phone', '98765432' || lpad((p_n % 100)::text, 2, '0'),
                            'college', 'College', 'course', 'BSc', 'year', '2') $$;

-- 0 Users admin, 1 same head, 2 generated-password orphan, 3 other-head
-- identity, 4 missing invitation metadata, 5 banned invitee, 6 ordinary member,
-- 7 inactive head, 8 other approved head.
insert into auth.users (id, email, raw_user_meta_data, encrypted_password)
select pg_temp.u(n), 'claim'||n||'@x.test', pg_temp.full_meta(n), '$2a$10$generated-internal-password'
from generate_series(0, 8) n;
update auth.users set raw_app_meta_data = jsonb_build_object('wd_invited_by', pg_temp.u(1))
 where id in (pg_temp.u(2), pg_temp.u(5));
update auth.users set raw_app_meta_data = jsonb_build_object('wd_invited_by', pg_temp.u(8)) where id = pg_temp.u(3);
update public.profiles set approval_status = 'approved'
 where id in (pg_temp.u(0), pg_temp.u(1), pg_temp.u(6), pg_temp.u(8));
update public.profiles set role = 'admin', admin_scopes = array['signups'] where id = pg_temp.u(0);
insert into public.events (slug, title, registration_fee, team_fee, registration_open, is_live, team_enabled, team_max, is_online) values
  ('claim-on', 'Claim online', 10000, 20000, true, true, true, 4, true),
  ('claim-off', 'Claim offline', 10000, 20000, true, true, true, 4, false),
  ('claim-solo', 'Claim solo', 10000, 0, true, true, false, 4, true);

-- Root regression: every identity has a non-empty encrypted_password, but only
-- invitation.claimed_at may represent a teammate claim.
select pg_temp.check(to_regprocedure('public.teammate_has_password(uuid)') is null,
  '1: obsolete password helper is removed');
select pg_temp.check(position('teammate_has_password' in pg_get_functiondef('public.server_provision_teammate_invitation(uuid,uuid,uuid,boolean)'::regprocedure)) = 0
  and position('teammate_has_password' in pg_get_functiondef('public.claim_teammate_invitation_send(uuid,uuid,boolean)'::regprocedure)) = 0
  and position('teammate_has_password' in pg_get_functiondef('public.teammate_invitation_status(uuid[])'::regprocedure)) = 0,
  '1: no invitation RPC depends on Auth password state');

set role service_role;
select pg_temp.expect_error($q$select pg_temp.provision(2, 1, 'claim-off')$q$, 'EVENT_NOT_ONLINE_TEAM');
select pg_temp.expect_error($q$select pg_temp.provision(2, 1, 'claim-solo')$q$, 'EVENT_NOT_ONLINE_TEAM');
select pg_temp.expect_error($q$select pg_temp.provision(2, 1, 'claim-on', false)$q$, 'CONSENT_REQUIRED');
select pg_temp.expect_error($q$select pg_temp.provision(3, 1, 'claim-on')$q$, 'NOT_INVITABLE');
select pg_temp.expect_error($q$select pg_temp.provision(4, 1, 'claim-on')$q$, 'NOT_INVITABLE');
select pg_temp.expect_error($q$select pg_temp.provision(1, 1, 'claim-on')$q$, 'NOT_INVITABLE');
select pg_temp.expect_error($q$select pg_temp.provision(2, 7, 'claim-on')$q$, 'HEAD_NOT_ACTIVE');
reset role;
insert into public.profile_bans (profile_id, reason) values (pg_temp.u(1), 'test');
set role service_role;
select pg_temp.expect_error($q$select pg_temp.provision(2, 1, 'claim-on')$q$, 'ACCOUNT_BANNED');
reset role;
delete from public.profile_bans where profile_id = pg_temp.u(1);
insert into public.profile_bans (profile_id, reason) values (pg_temp.u(5), 'test');
set role service_role;
select pg_temp.expect_error($q$select pg_temp.provision(5, 1, 'claim-on')$q$, 'NOT_INVITABLE');
select pg_temp.check((pg_temp.provision(2, 1, 'claim-on')).profile_id = pg_temp.u(2),
  '2: same-head generated-password orphan provisions');
select pg_temp.check((pg_temp.provision(2, 1, 'claim-on')).profile_id = pg_temp.u(2),
  '2: same-head repeat resumes one invitation');
select pg_temp.check((select count(*) = 1 and bool_and(claimed_at is null) from public.teammate_invitations where profile_id = pg_temp.u(2)),
  '2: retry is idempotent and remains unclaimed');
select pg_temp.check((public.server_complete_signup(pg_temp.u(2), pg_temp.card(2))).participant_id is not null,
  '2: orphan activation still uses the existing identity');
reset role;

set role authenticated;
select pg_temp.as_user(1);
select pg_temp.check((public.register_team(pg_temp.ev('claim-on'), array[pg_temp.u(6), pg_temp.u(2)], 'Claimers')).id is not null,
  '3: head registers the generated-password invitee');
select pg_temp.check((select count(*) = 1 and bool_and(not claimed)
                        from public.teammate_invitation_status(array[pg_temp.u(2)])),
  '3: status is unclaimed before complete RPC despite Auth password');
select pg_temp.check((pg_temp.claim(2, 1, true))->>'status' = 'claimed',
  '3: initial send is allowed before a real claim');
select pg_temp.check((pg_temp.claim(2, 1, true))->>'status' = 'replay',
  '3: request replay remains idempotent');
select pg_temp.check((pg_temp.claim(2, 2, true))->>'status' = 'already_sent',
  '3: second initial send remains suppressed');
select pg_temp.check((pg_temp.claim(2, 3, false))->>'status' = 'cooldown',
  '3: resend cooldown remains enforced');
reset role;
select pg_temp.check((select count(*) = 1 and bool_and(actor_id = pg_temp.u(1) and actor_kind = 'head' and trigger = 'initial')
                        from public.teammate_invitation_sends where profile_id = pg_temp.u(2)),
  '3: send audit remains append-only and attributed');

set role authenticated;
select pg_temp.as_user(2);
select pg_temp.check(public.complete_my_teammate_invitation(), '4: complete RPC records the real claim');
select pg_temp.check(not public.complete_my_teammate_invitation(), '4: complete RPC is one-time');
select pg_temp.as_user(1);
select pg_temp.check((pg_temp.claim(2, 4, false))->>'status' = 'already_claimed',
  '4: resend is refused after claimed_at');
select pg_temp.check((select count(*) = 1 and bool_and(claimed)
                        from public.teammate_invitation_status(array[pg_temp.u(2)])),
  '4: status is claimed after complete RPC');
reset role;
set role service_role;
select pg_temp.expect_error($q$select pg_temp.provision(2, 1, 'claim-on')$q$, 'NOT_INVITABLE');
reset role;
