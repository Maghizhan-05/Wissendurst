#!/usr/bin/env bash
# Database behaviour test — run with `npm run test:db` (scripts/test-db.sh).
# 0039 concurrency (per-event lock): rejected teams compete for the last seats.
#   A. two rejected teams re-open at once for 2 free seats -> exactly one wins
#   B. a re-open and a new team registration race for the last 2 seats -> one wins
#   C. a re-open racing an admin re-review of the same team -> one consistent state
set -euo pipefail
: "${PSQL_CMD:?PSQL_CMD must be set by scripts/test-db.sh}"
run() { $PSQL_CMD -t -A -v ON_ERROR_STOP=1 "$@"; }
pass() { echo "PASS $1"; }
fail() { echo "FAIL: $(tr '\n' ' ' <<<"$1")"; exit 1; }
u() { printf '00000000-0000-0000-0000-0000000039%02d' "$1"; }

run >/dev/null -c "grant all on all tables in schema public to anon, authenticated, service_role"
run >/dev/null <<SQL
insert into auth.users (id, email) select ('00000000-0000-0000-0000-0000000039' || lpad(n::text, 2, '0'))::uuid, 'q'||n||'@x.test' from generate_series(0, 19) n;
update public.profiles set approval_status = 'approved';
update public.profiles set role = 'admin', admin_scopes = array['events','payments'] where id = '$(u 0)';
insert into public.events (slug, title, registration_fee, team_fee, registration_open, is_live, team_enabled, team_max, max_participants)
values ('ca', 'A', 10000, 20000, true, true, true, 3, 2), ('cb', 'B', 10000, 20000, true, true, true, 3, 2),
       ('cc', 'C', 10000, 20000, true, true, true, 3, null);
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
ev() { run -c "select id from public.events where slug = '$1'"; }
reg() { run -c "select id from public.registrations where profile_id = '$1' and event_id = (select id from public.events where slug = '$2')"; }
q() { run -c "$1"; }
rejected_team() { # $1 head, $2 mate, $3 slug, $4 utr
  as_tx "$(u "$1")" "select public.register_team('$(ev "$3")', array['$(u "$2")']::uuid[], 'T$1')" 0 >/dev/null
  local R; R=$(reg "$(u "$1")" "$3")
  as_tx "$(u "$1")" "select public.submit_payment('$R', '$4', 'p/$4.png')" 0 >/dev/null
  as_tx "$(u 0)" "select public.admin_set_payment_status('$R', 'rejected', 'x')" 0 >/dev/null
  echo "$R"
}

# A: two rejected teams, two seats
R1=$(rejected_team 1 2 ca UTR39100001 | tail -1)
# second team registers while the first is rejected (seats free), then is rejected too
R2=$(rejected_team 3 4 ca UTR39100003 | tail -1)
( as_tx "$(u 1)" "select public.edit_team_roster('$R1', array['$(u 2)']::uuid[], 'T1 new')" 1.5 >/dev/null 2>&1 || true ) & p1=$!
sleep 0.4
out=$(as_tx "$(u 3)" "select public.edit_team_roster('$R2', array['$(u 4)']::uuid[], 'T3 new')" 0 || true)
wait $p1
seats=$(q "select public.event_seats_taken('$(ev ca)')")
s1=$(q "select registration_status from public.registrations where id = '$R1'")
s2=$(q "select registration_status from public.registrations where id = '$R2'")
grep -q EVENT_FULL <<<"$out" && [ "$seats" = "2" ] && [ "$s1" = "pending" ] && [ "$s2" = "rejected" ] \
  && pass "A: the first re-open wins both seats; the waiting re-open is refused (EVENT_FULL) and stays rejected" \
  || fail "A: out=$out seats=$seats s1=$s1 s2=$s2"

# B: re-open vs a brand-new team for the last two seats
R5=$(rejected_team 5 6 cb UTR39100005 | tail -1)
( as_tx "$(u 7)" "select public.register_team('$(ev cb)', array['$(u 8)']::uuid[], 'New')" 1.5 >/dev/null 2>&1 || true ) & p1=$!
sleep 0.4
out=$(as_tx "$(u 5)" "select public.edit_team_roster('$R5', array['$(u 6)']::uuid[], 'T5 new')" 0 || true)
wait $p1
seats=$(q "select public.event_seats_taken('$(ev cb)')")
s5=$(q "select string_agg(registration_status::text, ',' order by profile_id) from public.registrations where team_id = (select team_id from public.registrations where id = '$R5')")
grep -q EVENT_FULL <<<"$out" && [ "$seats" = "2" ] && [ "$s5" = "rejected,rejected" ] \
  && pass "B: the new team committed first; the waiting re-open is refused and leaves every row rejected" \
  || fail "B: out=$out seats=$seats s5=$s5"

# C: admin re-review (verify) first, re-open waits -> ROSTER_LOCKED
R9=$(rejected_team 9 10 cc UTR39100009 | tail -1)
( as_tx "$(u 0)" "select public.admin_set_payment_status('$R9', 'verified', null)" 1.5 >/dev/null 2>&1 || true ) & p1=$!
sleep 0.4
out=$(as_tx "$(u 9)" "select public.edit_team_roster('$R9', array['$(u 10)', '$(u 11)']::uuid[], 'T9')" 0 || true)
wait $p1
st=$(q "select string_agg(registration_status || ':' || payment_status, ',' order by profile_id) from public.registrations where team_id = (select team_id from public.registrations where id = '$R9')")
grep -q ROSTER_LOCKED <<<"$out" && [ "$st" = "confirmed:verified,confirmed:verified" ] \
  && pass "C: the verification committed first; the waiting re-open is refused (ROSTER_LOCKED), nobody added" \
  || fail "C: out=$out st=$st"
