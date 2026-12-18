#!/usr/bin/env bash
# Database behaviour test — run with `npm run test:db` (scripts/test-db.sh).
# 0044 legacy guard (D-036): no non-cancelled ₹0 registration may survive on a
# General Registration-selected event whose current ordinary price (Event
# Master tier/fee + active window − best Event Offer) is above ₹0.
#   * the read-only preflight reports exact solo/team/status counts;
#   * the migration aborts before changing anything — with or without
#     --single-transaction — and never reprices a registration;
#   * genuinely free events, offer- or window-free rows, cancelled rows and
#     unselected events are not violations;
#   * once the legacy rows are resolved the migration applies cleanly.
set -euo pipefail
: "${PSQL_CMD:?PSQL_CMD must be set by scripts/test-db.sh}"
ROOT="$(cd "$(dirname "$0")/.." && pwd)"
MIG="$ROOT/migrations/0044_general_registration_eligibility_paid_events.sql"
PREFLIGHT="$ROOT/preflight/0044_general_registration_legacy_zero_rows.sql"
OLD_PRICING="$ROOT/migrations/0032_team_codes_price_windows.sql"
run() { $PSQL_CMD -t -A -v ON_ERROR_STOP=1 "$@"; }
pass() { echo "PASS $1"; }
fail() { echo "FAIL: $(tr '\n' ' ' <<<"$1")"; exit 1; }
u() { printf '00000000-0000-0000-0000-0000000046%02d' "$1"; }

run >/dev/null <<SQL
insert into auth.users (id, email, raw_user_meta_data)
select ('00000000-0000-0000-0000-0000000046' || lpad(n::text, 2, '0'))::uuid, 'l' || n || '@x.test',
       json_build_object('full_name', 'L' || n)::jsonb
from generate_series(0, 12) n;
update public.profiles set approval_status = 'approved';
update public.profiles set role = 'admin', admin_scopes = array['events'] where id = '$(u 0)';
insert into public.events (slug, title, registration_fee, team_fee, registration_open, is_live, team_enabled, team_min, team_max) values
  ('lp', 'Legacy paid',      50000, 0, true, true, false, 1, 1),
  ('lt', 'Legacy team',      20000, 0, true, true, false, 1, 1),
  ('lf', 'Legacy free',      0,     0, true, true, false, 1, 1),
  ('lo', 'Legacy offer',     30000, 0, true, true, false, 1, 1),
  ('ls', 'Offer source',     10000, 0, true, true, false, 1, 1),
  ('lu', 'Legacy unselected', 20000, 0, true, true, false, 1, 1),
  ('lw', 'Legacy window',    10000, 0, true, true, false, 1, 1);
select id as lt_id from public.events where slug = 'lt' \gset
begin;
set local role authenticated;
select set_config('request.jwt.claim.sub', '$(u 0)', true);
select public.admin_set_event_pricing(:'lt_id', null, true, 1, 3, '[20000, 50000, 70000]');
commit;
update public.events set general_registration_covered = slug in ('lp', 'lt', 'lf', 'lo', 'lw');
-- an active early-bird window currently takes 'lw' to ₹0
insert into public.event_pricing_windows (event_id, kind, starts_at, ends_at, adjustment)
select id, 'early_bird', now() - interval '1 day', now() + interval '1 day', -10000 from public.events where slug = 'lw';
insert into public.event_offers (source_event_id, target_event_id, discount_amount, enabled)
select (select id from public.events where slug = 'ls'), (select id from public.events where slug = 'lo'), 30000, true;
insert into public.teams (event_id, head_profile_id, name)
select id, '$(u 2)', 'Legacy duo' from public.events where slug = 'lt';
insert into public.registrations (profile_id, event_id, amount, registration_status, payment_status, team_id, is_team_head)
select p::uuid, (select id from public.events where slug = e), amt, rs::registration_status, ps::payment_status,
       case when e = 'lt' then (select id from public.teams where name = 'Legacy duo') end, p = '$(u 2)'
from (values
  ('$(u 1)', 'lp', 0,     'confirmed', 'verified'),   -- violation: solo, paid event
  ('$(u 2)', 'lt', 0,     'confirmed', 'verified'),   -- violation: team head (2-person tier 50000)
  ('$(u 3)', 'lt', 0,     'confirmed', 'verified'),   --   its member (counted with the team)
  ('$(u 4)', 'lp', 0,     'cancelled', 'verified'),   -- cancelled: ignored
  ('$(u 5)', 'lf', 0,     'confirmed', 'verified'),   -- genuinely free event
  ('$(u 6)', 'ls', 10000, 'confirmed', 'verified'),   -- offer source, paid
  ('$(u 6)', 'lo', 0,     'confirmed', 'verified'),   -- offer makes the ordinary price 0
  ('$(u 7)', 'lu', 0,     'confirmed', 'verified'),   -- event not selected
  ('$(u 8)', 'lp', 0,     'pending',   'unpaid'),     -- violation: pending ₹0 intent
  ('$(u 9)', 'lp', 50000, 'confirmed', 'verified'),   -- paid normally
  ('$(u 10)', 'lw', 0,    'confirmed', 'verified')    -- active window makes the ordinary price 0
) v(p, e, amt, rs, ps);
SQL

fingerprint() {
  run -c "select md5(coalesce((select json_agg(r order by r.id)::text from public.registrations r), ''))"
}
pricing_src() {
  run -c "select md5(prosrc) || ':' || (prosrc like '%is_general_registered%')
          from pg_proc where oid = 'public.event_offer_price(uuid, uuid, integer)'::regprocedure"
}

# Pre-0044 pricing (with the forced-free branch) to prove nothing is replaced on abort.
$PSQL_CMD -X -q -v ON_ERROR_STOP=1 -f "$OLD_PRICING" >/dev/null 2>&1 || fail "could not restore pre-0044 pricing"
[[ "$(pricing_src)" == *":true" ]] || fail "setup: pre-0044 pricing not restored"

# ── preflight: read-only, exact solo/team/status counts ─────────────────────
fp0=$(fingerprint)
pre=$($PSQL_CMD -X -q -t -A -F '|' -v ON_ERROR_STOP=1 -f "$PREFLIGHT" 2>&1) || fail "preflight errored: $pre"
expected=$'solo|confirmed|verified|1\nsolo|pending|unpaid|1\nteam|confirmed|verified|1'
[ "$pre" = "$expected" ] || fail "preflight counts: got [$pre] wanted [$expected]"
pass "preflight reports exact solo/team/status counts (free, offer/window-free, cancelled and unselected rows excluded)"
[ "$(fingerprint)" = "$fp0" ] || fail "preflight changed data"
pass "preflight is read-only"
grep -qiE '^\s*(insert|update|delete|alter|create|drop|truncate)\b' "$PREFLIGHT" && fail "preflight contains a write statement"
pass "preflight file contains no write statement"

# ── migration aborts before changing anything ───────────────────────────────
src0=$(pricing_src)
for mode in "--single-transaction" ""; do
  label=${mode:-"statement-by-statement"}
  if out=$($PSQL_CMD -X -q -v ON_ERROR_STOP=1 $mode -f "$MIG" 2>&1); then
    fail "$label: migration applied over legacy ₹0 rows"
  fi
  grep -q "GENERAL_REGISTRATION_LEGACY_ZERO_ROWS" <<<"$out" || fail "$label: wrong error: $(grep ERROR <<<"$out" | head -1)"
  grep -q "solo confirmed/verified=1; solo pending/unpaid=1; team confirmed/verified=1" <<<"$out" \
    || fail "$label: detail lacks exact counts: $out"
  pass "$label: migration aborts with GENERAL_REGISTRATION_LEGACY_ZERO_ROWS and exact counts"
  [ "$(pricing_src)" = "$src0" ] || fail "$label: pricing function replaced despite abort"
  [ "$(fingerprint)" = "$fp0" ] || fail "$label: registrations changed despite abort"
  pass "$label: nothing changed (pricing function and registrations identical)"
done

# ── after an explicit decision resolves the rows, the migration applies ─────
run >/dev/null -c "update public.registrations set registration_status = 'cancelled'
                   where profile_id in ('$(u 1)', '$(u 2)', '$(u 3)', '$(u 8)')"
pre=$($PSQL_CMD -X -q -t -A -F '|' -v ON_ERROR_STOP=1 -f "$PREFLIGHT" 2>&1) || fail "preflight errored: $pre"
[ -z "$pre" ] || fail "preflight not clear after resolution: [$pre]"
pass "preflight is clear once the legacy rows are resolved"
fp1=$(fingerprint)
out=$($PSQL_CMD -X -q -v ON_ERROR_STOP=1 --single-transaction -f "$MIG" 2>&1) || fail "migration failed on clear data: $out"
[[ "$(pricing_src)" == *":false" ]] || fail "pricing function not replaced"
[ "$(fingerprint)" = "$fp1" ] || fail "migration changed registrations"
pass "migration applies on clear data, replaces pricing and reprices nobody"
out=$($PSQL_CMD -X -q -v ON_ERROR_STOP=1 --single-transaction -f "$MIG" 2>&1) || fail "re-run failed: $out"
[ "$(fingerprint)" = "$fp1" ] || fail "re-run changed registrations"
pass "migration re-runs cleanly"
echo "ALL 0044 LEGACY GUARD TESTS PASSED"
