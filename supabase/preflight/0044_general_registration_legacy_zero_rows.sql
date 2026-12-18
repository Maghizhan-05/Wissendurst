-- ============================================================================
-- WISSENDURST'27 — preflight for 0044_general_registration_eligibility_paid_events
--
-- READ-ONLY. Run against production BEFORE applying migration 0044:
--   psql -X -q -t -A -F '|' -v ON_ERROR_STOP=1 -f supabase/preflight/0044_general_registration_legacy_zero_rows.sql
--
-- Lists non-cancelled ₹0 registrations on General Registration-selected events
-- whose CURRENT ordinary price (Event Master solo fee / team tier + active
-- price window − best Event Offer the participant qualifies for) is above ₹0,
-- as exact counts per solo/team × registration status × payment status.
-- Team rows are counted once per team (the head row carries the price).
-- Genuinely free events and offer-free rows are not listed.
--
--   * No output → clear: migration 0044 may be applied.
--   * Any output → STOP the rollout and report these counts. Do not reprice,
--     cancel or keep free access without an explicit communication/hold
--     decision. Migration 0044 runs the same check and aborts on any row.
-- ============================================================================
begin transaction read only;
with unit as (
  -- Solo rows and team heads (a team's price lives on its head row).
  select r.profile_id, r.event_id,
         r.registration_status::text as registration_status,
         r.payment_status::text as payment_status,
         case when r.team_id is null then 'solo' else 'team' end as kind,
         case when r.team_id is null then 1
              else (select count(*)::int from public.registrations m
                     where m.team_id = r.team_id and m.registration_status <> 'cancelled') end as size
  from public.registrations r
  join public.events e on e.id = r.event_id
  where e.general_registration_covered
    and r.registration_status <> 'cancelled'
    and r.amount = 0
    and (r.team_id is null or r.is_team_head)
), base as (
  -- Current ordinary price: Event Master tier/fee + active window (0032).
  select u.*,
         case when e.team_enabled
              then (select t.fee from public.event_team_price_tiers t
                     where t.event_id = e.id and t.team_size = greatest(u.size, 1))
              else e.registration_fee end as fee,
         coalesce((select w.adjustment from public.event_price_window(e.id) w), 0)
           * case when e.team_enabled then greatest(u.size, 1) else 1 end as adjustment,
         -- Best Event Offer this participant currently qualifies for (0019).
         coalesce((select max(o.discount_amount) from public.event_offers o
                    where o.target_event_id = e.id and o.enabled and o.source_event_id <> e.id
                      and exists (select 1 from public.registrations s
                                   where s.profile_id = u.profile_id and s.event_id = o.source_event_id
                                     and s.registration_status = 'confirmed' and s.payment_status = 'verified')),
                  0) as best_offer
  from unit u
  join public.events e on e.id = u.event_id
), priced as (
  select b.*, case when b.fee is null then null else greatest(b.fee + b.adjustment, 0) end as list_price
  from base b
)
select kind, registration_status, payment_status, count(*)::int as rows
from priced
-- A missing team tier is unknown pricing: reported, never assumed free.
where list_price is null or list_price - least(best_offer, list_price) > 0
group by kind, registration_status, payment_status
order by kind, registration_status, payment_status;
rollback;
