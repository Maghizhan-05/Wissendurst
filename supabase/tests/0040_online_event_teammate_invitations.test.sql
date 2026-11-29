-- Database behaviour test — run with `npm run test:db` (scripts/test-db.sh).
-- 0040 (D-032 B): online-event teammate invitations.
--  * events.is_online (not null, default false)
--  * server_provision_teammate_invitation: service role only; online +
--    team-enabled events; the Auth identity must have been provisioned for
--    THIS head (app metadata) and have no password; idempotent; consent.
--  * claim_teammate_invitation_send: the head of the invitee's current team
--    or a Users-scope admin; one initial send, then deliberate resends after a
--    cooldown; request-id idempotency; refuses claimed / banned identities.
--  * complete_my_teammate_invitation marks the claim; append-only audit;
--    private tables; email_delivery_log accepts teammate_invitation.
\set ON_ERROR_STOP 1
-- No blanket grants: the privilege assertions below read the migration's own grants.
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
  select ('00000000-0000-0000-0000-0000000040' || lpad(p_n::text, 2, '0'))::uuid $$;
create or replace function pg_temp.rq(p_n int) returns uuid language sql immutable as $$
  select ('00000000-0000-0000-0040-0000000000' || lpad(p_n::text, 2, '0'))::uuid $$;
create or replace function pg_temp.ev(p_slug text) returns uuid language sql stable security definer as $$
  select id from public.events where slug = p_slug $$;
create or replace function pg_temp.reg(p_n int, p_slug text) returns public.registrations language sql stable security definer as $$
  select * from public.registrations where profile_id = pg_temp.u(p_n) and event_id = pg_temp.ev(p_slug) $$;
create or replace function pg_temp.as_user(p_n int) returns void language sql as $$
  select set_config('request.jwt.claim.sub', case when p_n is null then '' else pg_temp.u(p_n)::text end, false) $$;
create or replace function pg_temp.sends(p_n int) returns int language sql stable security definer as $$
  select count(*)::int from public.teammate_invitation_sends where profile_id = pg_temp.u(p_n) $$;
-- Ages every send of an invitee past the cooldown (test-only bypass of the append-only trigger).
create or replace function pg_temp.age_sends(p_n int) returns void language plpgsql security definer as $$
begin
  alter table public.teammate_invitation_sends disable trigger user;
  update public.teammate_invitation_sends set created_at = created_at - interval '6 minutes' where profile_id = pg_temp.u(p_n);
  alter table public.teammate_invitation_sends enable trigger user;
end $$;
create or replace function pg_temp.claim(p_n int, p_req int, p_initial boolean default false) returns jsonb language sql as $$
  select public.claim_teammate_invitation_send(pg_temp.u(p_n), pg_temp.rq(p_req), p_initial) $$;
create or replace function pg_temp.provision(p_invitee int, p_head int, p_slug text, p_consent boolean default true)
returns public.teammate_invitations language sql as $$
  select public.server_provision_teammate_invitation(pg_temp.u(p_invitee), pg_temp.u(p_head), pg_temp.ev(p_slug), p_consent) $$;
create or replace function pg_temp.card(p_n int) returns text language sql security definer as $$
  insert into storage.objects (bucket_id, name, owner) values ('id-cards', pg_temp.u(p_n)::text || '/card.png', null) returning name $$;
create or replace function pg_temp.full_meta(p_n int) returns jsonb language sql immutable as $$
  select json_build_object('full_name', 'Invitee ' || p_n, 'phone', '98765 4321' || (p_n % 10), 'college', 'College', 'course', 'BSc', 'year', '2')::jsonb $$;

-- 0 users-scope admin, 1 head, 2 existing participant, 3 & 6 & 8 provisioned
-- invitees (of 1, 4, 1), 4 another head, 5 payments-only admin, 7 ordinary
-- pending signup, 9 invitee that already set a password.
insert into auth.users (id, email, raw_user_meta_data) select pg_temp.u(n), 'i'||n||'@x.test', pg_temp.full_meta(n) from generate_series(0, 9) n;
update auth.users set raw_app_meta_data = jsonb_build_object('wd_invited_by', pg_temp.u(1)) where id in (pg_temp.u(3), pg_temp.u(8), pg_temp.u(9));
update auth.users set raw_app_meta_data = jsonb_build_object('wd_invited_by', pg_temp.u(4)) where id = pg_temp.u(6);
update auth.users set encrypted_password = '$2a$10$hash' where id not in (pg_temp.u(3), pg_temp.u(6), pg_temp.u(7), pg_temp.u(8));
update public.profiles set approval_status = 'approved' where id in (pg_temp.u(0), pg_temp.u(1), pg_temp.u(2), pg_temp.u(4), pg_temp.u(5));
update public.profiles set role = 'admin', admin_scopes = array['signups'] where id = pg_temp.u(0);
update public.profiles set role = 'admin', admin_scopes = array['payments'] where id = pg_temp.u(5);

insert into public.events (slug, title, registration_fee, team_fee, registration_open, is_live, team_enabled, team_max, is_online) values
  ('on',  'Online team',  10000, 20000, true, true, true,  4, true),
  ('off', 'Offline team', 10000, 20000, true, true, true,  4, false),
  ('os',  'Online solo',  10000,     0, true, true, false, 4, true);

-- ── 1. schema ───────────────────────────────────────────────────────────────
select pg_temp.check((select is_nullable = 'NO' and column_default = 'false' from information_schema.columns
                      where table_schema = 'public' and table_name = 'events' and column_name = 'is_online'),
  '1: events.is_online is not null default false');
insert into public.events (slug, title) values ('plain', 'Plain');
select pg_temp.check((select not is_online from public.events where slug = 'plain'), '1: new events are offline by default');

-- ── 2. privileges ──────────────────────────────────────────────────────────
select pg_temp.check(has_function_privilege('service_role', 'public.server_provision_teammate_invitation(uuid, uuid, uuid, boolean)', 'execute')
  and not has_function_privilege('authenticated', 'public.server_provision_teammate_invitation(uuid, uuid, uuid, boolean)', 'execute')
  and not has_function_privilege('anon', 'public.server_provision_teammate_invitation(uuid, uuid, uuid, boolean)', 'execute'),
  '2: provisioning is service-role only');
select pg_temp.check(has_function_privilege('authenticated', 'public.claim_teammate_invitation_send(uuid, uuid, boolean)', 'execute')
  and not has_function_privilege('anon', 'public.claim_teammate_invitation_send(uuid, uuid, boolean)', 'execute')
  and not has_function_privilege('service_role', 'public.claim_teammate_invitation_send(uuid, uuid, boolean)', 'execute')
  and has_function_privilege('authenticated', 'public.complete_my_teammate_invitation()', 'execute')
  and not has_function_privilege('anon', 'public.complete_my_teammate_invitation()', 'execute')
  and has_function_privilege('authenticated', 'public.teammate_invitation_status(uuid[])', 'execute')
  and not has_function_privilege('anon', 'public.teammate_invitation_status(uuid[])', 'execute'),
  '2: claim/complete/status are authenticated only');
select pg_temp.check(not has_table_privilege('authenticated', 'public.teammate_invitations', 'select')
  and not has_table_privilege('anon', 'public.teammate_invitations', 'select')
  and not has_table_privilege('authenticated', 'public.teammate_invitation_sends', 'select')
  and not has_table_privilege('service_role', 'public.teammate_invitation_sends', 'insert'),
  '2: invitation tables are private');

-- ── 3. provisioning rules ──────────────────────────────────────────────────
set role service_role;
select pg_temp.expect_error($q$select pg_temp.provision(3, 1, 'off')$q$, 'EVENT_NOT_ONLINE_TEAM');
select pg_temp.expect_error($q$select pg_temp.provision(3, 1, 'os')$q$, 'EVENT_NOT_ONLINE_TEAM');
select pg_temp.expect_error($q$select pg_temp.provision(3, 1, 'on', false)$q$, 'CONSENT_REQUIRED');
select pg_temp.expect_error($q$select pg_temp.provision(7, 1, 'on')$q$, 'NOT_INVITABLE');
select pg_temp.expect_error($q$select pg_temp.provision(9, 1, 'on')$q$, 'NOT_INVITABLE');
select pg_temp.expect_error($q$select pg_temp.provision(3, 4, 'on')$q$, 'NOT_INVITABLE');
select pg_temp.expect_error($q$select pg_temp.provision(2, 1, 'on')$q$, 'NOT_INVITABLE');
select pg_temp.expect_error($q$select pg_temp.provision(1, 1, 'on')$q$, 'NOT_INVITABLE');
reset role;
insert into public.profile_bans (profile_id, reason) values (pg_temp.u(1), 'test');
set role service_role;
select pg_temp.expect_error($q$select pg_temp.provision(3, 1, 'on')$q$, 'ACCOUNT_BANNED');
reset role;
delete from public.profile_bans where profile_id = pg_temp.u(1);
update public.profiles set approval_status = 'pending' where id = pg_temp.u(1);
set role service_role;
select pg_temp.expect_error($q$select pg_temp.provision(3, 1, 'on')$q$, 'HEAD_NOT_ACTIVE');
reset role;
update public.profiles set approval_status = 'approved' where id = pg_temp.u(1);
select pg_temp.check(not exists (select 1 from public.teammate_invitations), '3: refusals created nothing');
set role service_role;
select pg_temp.check((pg_temp.provision(3, 1, 'on')).invited_by = pg_temp.u(1), '3: head provisions the invitation');
select pg_temp.check((pg_temp.provision(3, 1, 'on')).profile_id = pg_temp.u(3), '3: provisioning again resumes the same invitation');
select pg_temp.check((public.server_complete_signup(pg_temp.u(3), pg_temp.card(3))).participant_id is not null, '3: existing activation allocates the participant ID');
select pg_temp.check((pg_temp.provision(3, 1, 'on')).profile_id = pg_temp.u(3), '3: resume still works after activation (unclaimed)');
select (pg_temp.provision(6, 4, 'on')).profile_id is not null as p6;
select (public.server_complete_signup(pg_temp.u(6), pg_temp.card(6))).participant_id is not null as a6;
select (pg_temp.provision(8, 1, 'on')).profile_id is not null as p8;
select (public.server_complete_signup(pg_temp.u(8), pg_temp.card(8))).participant_id is not null as a8;
reset role;
select pg_temp.check((select count(*) = 3 and bool_and(consent_confirmed_at is not null and claimed_at is null) from public.teammate_invitations),
  '3: one invitation per identity, consent recorded, unclaimed');

-- ── 4. team registration with the invitee ──────────────────────────────────
set role authenticated;
select pg_temp.as_user(1);
select pg_temp.check((public.register_team(pg_temp.ev('on'), array[pg_temp.u(2), pg_temp.u(3), pg_temp.u(8)], 'Net')).id is not null,
  '4: head registers the online team including invitees');
select pg_temp.as_user(4);
select (public.register_team(pg_temp.ev('on'), array[pg_temp.u(6)], 'Other')).id is not null as t4;
reset role;
select pg_temp.check((select team_id = (pg_temp.reg(1,'on')).team_id from pg_temp.reg(3,'on')), '4: invitee is on the head''s team');

-- ── 5. initial send, idempotency, cooldown ─────────────────────────────────
set role authenticated;
select pg_temp.as_user(1);
select pg_temp.check((pg_temp.claim(3, 1, true))->>'status' = 'claimed', '5: initial send claimed by the head');
select pg_temp.check((pg_temp.claim(3, 1, true))->>'status' = 'replay', '5: same request id replays');
select pg_temp.check((pg_temp.claim(3, 1, true))->>'registration_id' = (pg_temp.reg(3,'on')).id::text, '5: claim names the invitee''s registration');
select pg_temp.check((pg_temp.claim(3, 2, true))->>'status' = 'already_sent', '5: a second initial send is not automatic');
select pg_temp.check((pg_temp.claim(3, 3))->>'status' = 'cooldown' and ((pg_temp.claim(3, 3))->>'retry_after_seconds')::int between 1 and 300, '5: deliberate resend waits for the cooldown');
select pg_temp.expect_error($q$select pg_temp.claim(8, 1)$q$, 'REQUEST_CONFLICT');
reset role;
select pg_temp.check(pg_temp.sends(3) = 1, '5: exactly one send recorded');
select pg_temp.age_sends(3);
set role authenticated;
select pg_temp.as_user(1);
select pg_temp.check((pg_temp.claim(3, 4))->>'status' = 'claimed', '5: resend after cooldown');
select pg_temp.check((pg_temp.claim(3, 5))->>'status' = 'cooldown', '5: cooldown restarts after each resend');
reset role;
select pg_temp.check((select array_agg(trigger order by id) = array['initial','resend'] and bool_and(actor_id = pg_temp.u(1) and actor_kind = 'head')
                      from public.teammate_invitation_sends where profile_id = pg_temp.u(3)), '5: audit records initial + resend by the head');

-- ── 6. authorization ───────────────────────────────────────────────────────
select pg_temp.age_sends(3);
set role authenticated;
select pg_temp.as_user(4);
select pg_temp.expect_error($q$select pg_temp.claim(3, 10)$q$, 'FORBIDDEN');
select pg_temp.as_user(2);
select pg_temp.expect_error($q$select pg_temp.claim(3, 11)$q$, 'FORBIDDEN');
select pg_temp.as_user(3);
select pg_temp.expect_error($q$select pg_temp.claim(3, 12)$q$, 'FORBIDDEN');
select pg_temp.as_user(5);
select pg_temp.expect_error($q$select pg_temp.claim(3, 13)$q$, 'FORBIDDEN');
select pg_temp.as_user(null);
select pg_temp.expect_error($q$select pg_temp.claim(3, 14)$q$, 'AUTH_REQUIRED');
select pg_temp.as_user(1);
select pg_temp.expect_error($q$select public.claim_teammate_invitation_send(pg_temp.u(2), pg_temp.rq(15), false)$q$, 'INVITATION_NOT_FOUND');
select pg_temp.as_user(0);
select pg_temp.check((pg_temp.claim(3, 16))->>'status' = 'claimed', '6: Users-scope admin can resend');
reset role;
select pg_temp.check((select actor_kind = 'admin' and actor_id = pg_temp.u(0) from public.teammate_invitation_sends where request_id = pg_temp.rq(16)), '6: admin resend audited as admin');
reset role;
set role anon;
select pg_temp.expect_error($q$select public.claim_teammate_invitation_send(pg_temp.u(3), pg_temp.rq(17), false)$q$, 'permission denied');
reset role;
-- a banned head cannot send; a banned invitee gets nothing
insert into public.profile_bans (profile_id, reason) values (pg_temp.u(4), 'test');
set role authenticated;
select pg_temp.as_user(4);
select pg_temp.expect_error($q$select pg_temp.claim(6, 18, true)$q$, 'ACCOUNT_BANNED');
reset role;
delete from public.profile_bans where profile_id = pg_temp.u(4);
insert into public.profile_bans (profile_id, reason) values (pg_temp.u(6), 'test');
set role authenticated;
select pg_temp.as_user(4);
select pg_temp.expect_error($q$select pg_temp.claim(6, 19, true)$q$, 'NOT_AVAILABLE');
reset role;
delete from public.profile_bans where profile_id = pg_temp.u(6);
-- a removed teammate is no longer the head's to invite (admins still can)
set role authenticated;
select pg_temp.as_user(1);
select (public.edit_team_roster((pg_temp.reg(1,'on')).id, array[pg_temp.u(2), pg_temp.u(3)], 'Net')).id is not null as removed8;
select pg_temp.expect_error($q$select pg_temp.claim(8, 20, true)$q$, 'FORBIDDEN');
select pg_temp.as_user(0);
select pg_temp.check((pg_temp.claim(8, 21))->>'status' = 'claimed', '6: admin can still help a removed invitee');

-- ── 7. status view ─────────────────────────────────────────────────────────
select pg_temp.as_user(1);
select pg_temp.check((select count(*) = 1 and bool_and(profile_id = pg_temp.u(3) and not claimed and next_allowed_at > now())
                      from public.teammate_invitation_status(array[pg_temp.u(2), pg_temp.u(3), pg_temp.u(6), pg_temp.u(8)])),
  '7: head sees only their current invitee''s state');
select pg_temp.as_user(4);
select pg_temp.check((select count(*) = 1 from public.teammate_invitation_status(array[pg_temp.u(3), pg_temp.u(6)])), '7: other head sees only their own');
select pg_temp.as_user(0);
select pg_temp.check((select count(*) = 3 from public.teammate_invitation_status(array[pg_temp.u(3), pg_temp.u(6), pg_temp.u(8)])), '7: Users admin sees all');
select pg_temp.as_user(5);
select pg_temp.check((select count(*) = 0 from public.teammate_invitation_status(array[pg_temp.u(3), pg_temp.u(6), pg_temp.u(8)])), '7: other admins see none');

-- ── 8. claim completion ────────────────────────────────────────────────────
select pg_temp.as_user(2);
select pg_temp.check(not public.complete_my_teammate_invitation(), '8: non-invitee completion is a no-op');
select pg_temp.as_user(3);
select pg_temp.check(public.complete_my_teammate_invitation(), '8: invitee completes their claim');
select pg_temp.check(not public.complete_my_teammate_invitation(), '8: completion is one-time');
reset role;
select pg_temp.age_sends(3);
set role authenticated;
select pg_temp.as_user(1);
select pg_temp.check((pg_temp.claim(3, 30))->>'status' = 'already_claimed', '8: resend refused after claim');
select pg_temp.check((select bool_and(claimed) from public.teammate_invitation_status(array[pg_temp.u(3)])), '8: status shows claimed');
reset role;
-- password set through another path (e.g. forgot-password) also counts as claimed
update auth.users set encrypted_password = '$2a$10$other' where id = pg_temp.u(6);
select pg_temp.age_sends(6);
set role authenticated;
select pg_temp.as_user(4);
select pg_temp.check((pg_temp.claim(6, 31))->>'status' = 'already_claimed', '8: a password set elsewhere refuses resend');
reset role;
select pg_temp.check((select claimed_at is not null from public.teammate_invitations where profile_id = pg_temp.u(6)), '8: and is recorded as claimed');
select pg_temp.check(pg_temp.sends(6) = 0, '8: no send claimed for a claimed identity');

-- ── 9. append-only, delivery log ───────────────────────────────────────────
select pg_temp.expect_error($q$update public.teammate_invitation_sends set actor_kind = 'admin'$q$, 'APPEND_ONLY');
select pg_temp.expect_error($q$delete from public.teammate_invitation_sends$q$, 'APPEND_ONLY');
select pg_temp.expect_error($q$delete from public.teammate_invitations$q$, 'INVITATION_IMMUTABLE');
select pg_temp.expect_error(format($q$update public.teammate_invitations set invited_by = %L where profile_id = %L$q$, pg_temp.u(4), pg_temp.u(8)), 'INVITATION_IMMUTABLE');
select pg_temp.expect_error(format($q$update public.teammate_invitations set claimed_at = null where profile_id = %L$q$, pg_temp.u(3)), 'INVITATION_IMMUTABLE');
set role service_role;
insert into public.email_delivery_log (kind, outcome, registration_id, actor_id, source)
values ('teammate_invitation', 'sent', (pg_temp.reg(3,'on')).id, null, 'automatic'),
       ('teammate_invitation', 'failed', (pg_temp.reg(3,'on')).id, pg_temp.u(1), 'manual');
reset role;
select pg_temp.check((select count(*) = 2 from public.email_delivery_log where kind = 'teammate_invitation'), '9: delivery log accepts initial and manual invitation outcomes');
set role service_role;
select pg_temp.expect_error($q$insert into public.email_delivery_log (kind, outcome, source, actor_id) values ('welcome', 'sent', 'manual', '00000000-0000-0000-0000-000000004001')$q$, 'check');
reset role;
