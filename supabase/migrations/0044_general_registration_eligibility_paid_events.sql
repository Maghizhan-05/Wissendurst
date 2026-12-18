-- ============================================================================
-- WISSENDURST'27 — 0044_general_registration_eligibility_paid_events (D-036)
--
-- General Registration is an eligibility unlock, not a free event pass.
--
--   * Selected events (events.general_registration_covered) stay blocked
--     until the participant holds a verified General Registration — the
--     register_for_event / register_team / edit_team_roster gates are kept
--     unchanged.
--   * event_offer_price: the forced-₹0 branch for verified holders is
--     removed. Selected events charge the Event Master solo fee / team tier,
--     the active price window and the best Event Offer, frozen on the intent
--     at creation — the ordinary pending/unpaid → under review → confirmed
--     lifecycle with holds, capacity and duplicate rules.
--   * submit_payment: a selected event may now be paid, but only by a
--     verified General Registration holder, and a team only while every
--     active member holds one (the head pays). Others still get
--     GENERAL_REGISTRATION_REQUIRED.
--   * Nothing is enrolled automatically and no registration is repriced.
--
-- Legacy guard (fail closed): before anything else, the migration aborts with
-- GENERAL_REGISTRATION_LEGACY_ZERO_ROWS if any non-cancelled ₹0 registration
-- on a selected event has a current ordinary price above ₹0 (the same check
-- as supabase/preflight/0044_general_registration_legacy_zero_rows.sql).
-- Genuinely free pricing (₹0 fee, or a 100% offer) is not an error. Apply
-- with --single-transaction; the guard is the first statement, so an abort
-- changes nothing in either mode.
--
-- Safe to re-run.
-- ============================================================================

do $guard$
declare
  v_detail text;
begin
  -- Hold registration writes until the migration commits (single-transaction
  -- apply) so no new ₹0 row can appear between this check and the pricing change.
  lock table public.registrations in share mode;
  select string_agg(x.kind || ' ' || x.registration_status || '/' || x.payment_status || '=' || x.rows, '; '
                    order by x.kind, x.registration_status, x.payment_status)
    into v_detail
  from (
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
  ) x;
  if v_detail is not null then
    raise exception 'GENERAL_REGISTRATION_LEGACY_ZERO_ROWS'
      using detail = v_detail,
            hint = 'Selected-event registrations at ₹0 would survive with a paid ordinary price. Stop the rollout and report these counts; nothing was changed.';
  end if;
end $guard$;

-- ── pricing: 0032 without the General Registration forced-₹0 branch ────────
create or replace function public.event_offer_price(p_profile uuid, p_event_id uuid, p_team_size integer default 1)
returns table(list_price integer, discount integer, amount integer, source_event_id uuid)
language plpgsql stable security definer set search_path = public as $$
declare
  v_event public.events;
  v_list int;
  v_best int := 0;
  v_src uuid;
  v_size int := greatest(coalesce(p_team_size, 1), 1);
  v_adj int;
begin
  select * into v_event from public.events where id = p_event_id;
  if not found then
    return;
  end if;
  if v_event.team_enabled then
    select t.fee into v_list from public.event_team_price_tiers t
     where t.event_id = p_event_id and t.team_size = v_size;
    if v_list is null then
      raise exception 'TEAM_PRICE_MISSING';
    end if;
  else
    v_list := v_event.registration_fee;
    v_size := 1;
  end if;

  -- 0032: early bird / late bird / on spot.
  select w.adjustment into v_adj from public.event_price_window(p_event_id) w;
  v_list := greatest(v_list + coalesce(v_adj, 0) * v_size, 0);

  if v_list > 0 and p_profile is not null then
    select o.discount_amount, o.source_event_id into v_best, v_src
    from public.event_offers o
    where o.target_event_id = p_event_id
      and o.enabled
      and o.source_event_id <> p_event_id
      and exists (
        select 1 from public.registrations r
        where r.profile_id = p_profile
          and r.event_id = o.source_event_id
          and r.registration_status = 'confirmed'
          and r.payment_status = 'verified'
      )
    order by o.discount_amount desc, o.source_event_id
    limit 1;
    v_best := coalesce(v_best, 0);
  end if;

  -- 0044 (D-036): General Registration is eligibility only. A selected event
  -- keeps its Event Master price, window and best offer for every participant.

  list_price := v_list;
  discount := least(v_best, v_list);
  amount := v_list - least(v_best, v_list);
  source_event_id := case when least(v_best, v_list) > 0 then v_src else null end;
  return next;
end $$;

-- ── payment: 0031 with the General Registration eligibility gate ───────────
create or replace function public.submit_payment(p_registration_id uuid, p_transaction_id text, p_screenshot text, p_ocr_raw text DEFAULT NULL::text, p_ocr_conf numeric DEFAULT NULL::numeric)
returns public.registrations
language plpgsql security definer set search_path = public as $$
declare
  v_uid uuid := auth.uid();
  v_reg public.registrations;
  v_event public.events;
  v_txn text;
  v_existing uuid;
  v_existing_gr uuid;
  v_claimed boolean;
  v_needed int;
  v_new_window boolean;
  v_new_hold timestamptz;
begin
  if v_uid is null then raise exception 'AUTH_REQUIRED'; end if;

  select * into v_reg from public.registrations where id = p_registration_id;
  if not found then raise exception 'REGISTRATION_NOT_FOUND'; end if;
  if v_reg.profile_id <> v_uid then raise exception 'FORBIDDEN'; end if;
  if v_reg.team_id is not null and not v_reg.is_team_head then
    raise exception 'TEAM_HEAD_PAYS';
  end if;

  -- Serialise with registration/capacity changes on this event.
  perform pg_advisory_xact_lock(hashtext(v_reg.event_id::text));
  select * into v_reg from public.registrations where id = p_registration_id for update;
  select * into v_event from public.events where id = v_reg.event_id;

  if v_event.archived_at is not null then
    raise exception 'EVENT_ARCHIVED';
  end if;
  -- 0044 (D-036): a selected event is paid like any other event, but only by
  -- a verified General Registration holder — and, for a team, only while
  -- every active member holds one too.
  if v_event.general_registration_covered and (
       not public.is_general_registered(v_uid)
       or (v_reg.team_id is not null and exists (
             select 1 from public.registrations m
             where m.team_id = v_reg.team_id
               and m.registration_status <> 'cancelled'
               and not public.is_general_registered(m.profile_id)))) then
    raise exception 'GENERAL_REGISTRATION_REQUIRED';
  end if;
  if v_reg.registration_status = 'cancelled' then
    raise exception 'REGISTRATION_CANCELLED';
  end if;
  if v_reg.registration_status = 'confirmed' or v_reg.payment_status = 'verified' then
    raise exception 'ALREADY_PAID';
  end if;
  if public.reg_state_expired(v_reg.registration_status, v_reg.payment_status, v_reg.hold_expires_at) then
    raise exception 'HOLD_EXPIRED';
  end if;

  v_txn := nullif(upper(trim(coalesce(p_transaction_id, ''))), '');
  -- 0031: a retry can't re-submit a transaction id that was already rejected.
  if v_txn is not null and exists (
    select 1 from public.payment_rejections pr
    where pr.registration_id = p_registration_id and pr.transaction_id = v_txn
  ) then
    raise exception 'UTR_PREVIOUSLY_REJECTED';
  end if;

  -- A rejected payment holds no seat: re-submitting must win a seat again.
  if v_reg.registration_status = 'rejected' then
    if v_reg.team_id is not null then
      select count(*) into v_needed from public.registrations
      where team_id = v_reg.team_id and registration_status <> 'cancelled';
    else
      v_needed := 1;
    end if;
    if v_event.max_participants is not null
       and public.event_seats_taken(v_reg.event_id) + v_needed > v_event.max_participants then
      raise exception 'EVENT_FULL';
    end if;
    update public.registrations
       set registration_status = 'pending'
     where (id = v_reg.id
            or (v_reg.team_id is not null and team_id = v_reg.team_id))
       and registration_status = 'rejected';
    v_new_window := true;
  else
    -- Correcting a submission that was under review opens one fresh window.
    v_new_window := v_reg.payment_status = 'under_review';
  end if;
  v_new_hold := case when v_new_window then now() + interval '72 hours'
                     else v_reg.hold_expires_at end;

  -- No usable transaction id yet: just store the screenshot for review.
  if v_txn is null then
    update public.registrations set
      payment_screenshot = coalesce(p_screenshot, payment_screenshot),
      ocr_raw_text = coalesce(p_ocr_raw, ocr_raw_text),
      ocr_confidence = coalesce(p_ocr_conf, ocr_confidence),
      payment_status = 'uploaded',
      transaction_id = null,
      duplicate_of = null,
      hold_expires_at = v_new_hold
    where id = p_registration_id
    returning * into v_reg;

    insert into public.payment_events(registration_id, actor_id, action, to_status, note)
    values (p_registration_id, v_uid, 'screenshot_uploaded', 'uploaded',
            'No transaction id extracted');
    return v_reg;
  end if;

  -- Is this transaction id already claimed by a DIFFERENT payment — another
  -- registration or a General Registration (global claim table, 0023)?
  select c.registration_id, c.general_registration_id, true
    into v_existing, v_existing_gr, v_claimed
  from public.payment_utr_claims c
  where c.utr = v_txn and c.registration_id is distinct from p_registration_id;

  if coalesce(v_claimed, false) then
    update public.registrations set
      payment_screenshot = coalesce(p_screenshot, payment_screenshot),
      ocr_raw_text = coalesce(p_ocr_raw, ocr_raw_text),
      ocr_confidence = coalesce(p_ocr_conf, ocr_confidence),
      payment_status = 'duplicate',
      duplicate_of = v_existing,
      transaction_id = null,
      hold_expires_at = v_new_hold
    where id = p_registration_id
    returning * into v_reg;

    insert into public.payment_events(registration_id, actor_id, action, to_status, note)
    values (p_registration_id, v_uid, 'duplicate_detected', 'duplicate',
            case when v_existing is not null
                 then 'Transaction id already used by registration ' || v_existing::text
                 else 'Transaction id already used by general registration ' || v_existing_gr::text end);
    return v_reg;
  end if;

  -- Unique path. The partial unique index is the hard guarantee against races.
  begin
    update public.registrations set
      payment_screenshot = coalesce(p_screenshot, payment_screenshot),
      ocr_raw_text = coalesce(p_ocr_raw, ocr_raw_text),
      ocr_confidence = coalesce(p_ocr_conf, ocr_confidence),
      transaction_id = v_txn,
      duplicate_of = null,
      payment_status = 'under_review',
      hold_expires_at = v_new_hold
    where id = p_registration_id
    returning * into v_reg;
  exception when unique_violation then
    update public.registrations set
      payment_screenshot = coalesce(p_screenshot, payment_screenshot),
      ocr_raw_text = coalesce(p_ocr_raw, ocr_raw_text),
      ocr_confidence = coalesce(p_ocr_conf, ocr_confidence),
      payment_status = 'duplicate',
      transaction_id = null,
      hold_expires_at = v_new_hold
    where id = p_registration_id
    returning * into v_reg;

    insert into public.payment_events(registration_id, actor_id, action, to_status, note)
    values (p_registration_id, v_uid, 'duplicate_detected', 'duplicate',
            'Transaction id race lost');
    return v_reg;
  end;

  insert into public.payment_events(registration_id, actor_id, action, to_status, note)
  values (p_registration_id, v_uid, 'payment_submitted', 'under_review', null);
  return v_reg;
end $$;
