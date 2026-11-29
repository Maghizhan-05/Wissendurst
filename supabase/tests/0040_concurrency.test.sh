#!/usr/bin/env bash
# Database behaviour test — run with `npm run test:db` (scripts/test-db.sh).
# 0040 concurrency: invitation send claims serialize on the invitation row.
#   A. head and admin send the initial invitation at once -> exactly one send
#   B. two deliberate resends after the cooldown -> one claimed, one cooldown
#   C. concurrent provisioning of the same identity -> one invitation row
set -euo pipefail
: "${PSQL_CMD:?PSQL_CMD must be set by scripts/test-db.sh}"
run() { $PSQL_CMD -t -A -v ON_ERROR_STOP=1 "$@"; }
pass() { echo "PASS $1"; }
fail() { echo "FAIL: $(tr '\n' ' ' <<<"$1")"; exit 1; }
u() { printf '00000000-0000-0000-0000-0000000041%02d' "$1"; }
rq() { printf '00000000-0000-0000-0041-0000000000%02d' "$1"; }

run >/dev/null <<SQL
grant all on storage.objects to service_role;
insert into auth.users (id, email, raw_user_meta_data) select ('00000000-0000-0000-0000-0000000041' || lpad(n::text, 2, '0'))::uuid, 'c'||n||'@x.test',
  json_build_object('full_name','C'||n,'phone','9876543210','college','College','course','BSc','year','2')::jsonb from generate_series(0, 4) n;
update auth.users set encrypted_password = 'x' where id in ('$(u 0)', '$(u 1)');
update auth.users set raw_app_meta_data = jsonb_build_object('wd_invited_by', '$(u 1)') where id in ('$(u 2)', '$(u 3)');
update public.profiles set approval_status = 'approved' where id in ('$(u 0)', '$(u 1)');
update public.profiles set role = 'admin', admin_scopes = array['signups'] where id = '$(u 0)';
insert into public.events (slug, title, registration_fee, team_fee, registration_open, is_live, team_enabled, team_max, is_online)
values ('on', 'Online', 10000, 20000, true, true, true, 4, true);
insert into storage.objects (bucket_id, name) values ('id-cards', '$(u 2)/c.png');
select public.server_provision_teammate_invitation('$(u 2)', '$(u 1)', (select id from public.events where slug = 'on'), true);
select public.server_complete_signup('$(u 2)', '$(u 2)/c.png');
SQL
as_tx() { # $1 user, $2 sql, $3 sleep before commit
  run 2>&1 <<SQL
begin;
set local role authenticated;
select set_config('request.jwt.claim.sub', '$1', true);
$2;
select pg_sleep($3);
commit;
SQL
}
EV=$(run -c "select id from public.events where slug = 'on'")
setup=$(as_tx "$(u 1)" "select public.register_team('$EV', array['$(u 2)']::uuid[], 'Duo')" 0)
if grep -q ERROR <<<"$setup"; then fail "setup: $setup"; fi
sends() { run -c "select count(*) from public.teammate_invitation_sends where profile_id = '$(u 2)'"; }

# A
( as_tx "$(u 1)" "select public.claim_teammate_invitation_send('$(u 2)', '$(rq 1)', true)" 1.5 > "$TMPDIR/c40a1" 2>&1 || true ) & p=$!
sleep 0.4
second=$(as_tx "$(u 0)" "select public.claim_teammate_invitation_send('$(u 2)', '$(rq 2)', true)" 0 || true)
wait $p
grep -q '"claimed"' "$TMPDIR/c40a1" && grep -q '"already_sent"' <<<"$second" && [ "$(sends)" = "1" ] \
  && pass "A: concurrent initial sends -> one claimed, the waiting one sees already_sent" \
  || fail "A: first=$(cat "$TMPDIR/c40a1") second=$second sends=$(sends)"

# B
run >/dev/null -c "alter table public.teammate_invitation_sends disable trigger user; update public.teammate_invitation_sends set created_at = created_at - interval '6 minutes'; alter table public.teammate_invitation_sends enable trigger user;"
( as_tx "$(u 1)" "select public.claim_teammate_invitation_send('$(u 2)', '$(rq 3)', false)" 1.5 > "$TMPDIR/c40b1" 2>&1 || true ) & p=$!
sleep 0.4
second=$(as_tx "$(u 0)" "select public.claim_teammate_invitation_send('$(u 2)', '$(rq 4)', false)" 0 || true)
wait $p
grep -q '"claimed"' "$TMPDIR/c40b1" && grep -q '"cooldown"' <<<"$second" && [ "$(sends)" = "2" ] \
  && pass "B: concurrent resends after cooldown -> one claimed, the other must wait" \
  || fail "B: first=$(cat "$TMPDIR/c40b1") second=$second sends=$(sends)"

# C
prov() { run 2>&1 <<SQL
begin;
set local role service_role;
select (public.server_provision_teammate_invitation('$(u 3)', '$(u 1)', '$EV', true)).profile_id;
select pg_sleep($1);
commit;
SQL
}
( prov 1.5 > "$TMPDIR/c40c1" 2>&1 || true ) & p=$!
sleep 0.4
second=$(prov 0 || true)
wait $p
n=$(run -c "select count(*) from public.teammate_invitations where profile_id = '$(u 3)'")
grep -q "$(u 3)" "$TMPDIR/c40c1" && grep -q "$(u 3)" <<<"$second" && [ "$n" = "1" ] \
  && pass "C: concurrent provisioning of one identity -> one invitation, both callers resume it" \
  || fail "C: first=$(cat "$TMPDIR/c40c1") second=$second n=$n"
