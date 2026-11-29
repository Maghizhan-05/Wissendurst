-- ============================================================================
-- WISSENDURST'27 — 0039_team_roster_reopen_on_rejection (D-032 A)
--
-- A team head may edit the name / full roster of a team whose payment was
-- REJECTED (every non-cancelled team row rejected/rejected). Rejected teams
-- hold no seats, so a re-opening edit re-acquires capacity for the complete
-- proposed team (same size included) under the per-event lock, is re-priced
-- at the current team-size price and offers, resets every row to a fresh
-- pending/unpaid 72 h intent without active UTR/screenshot/OCR fields,
-- releases removed teammates (detached + cancelled, history kept), keeps
-- payment_rejections append-only and logs roster_reopened. Replacement
-- payment evidence locks the roster again (team_roster_editable). Solo rows,
-- non-heads, banned accounts, confirmed and under-review teams stay blocked.
-- edit_team_roster is 0036's body (identical to live) plus these changes.
-- Safe to re-run.
-- ============================================================================

create or replace function public.team_roster_reopenable(p_head public.registrations)
returns boolean language sql stable security definer set search_path = public as $$
  select p_head.is_team_head
     and p_head.team_id is not null
     and p_head.registration_status = 'rejected'
     and p_head.payment_status = 'rejected'
     and not exists (
       select 1 from public.registrations r
        where r.team_id = p_head.team_id
          and r.registration_status <> 'cancelled'
          and (r.registration_status <> 'rejected' or r.payment_status <> 'rejected'));
$$;
revoke execute on function public.team_roster_reopenable(public.registrations) from public, anon, authenticated;

create or replace function public.edit_team_roster(
  p_registration_id uuid,
  p_member_ids uuid[],
  p_team_name text default null
)
returns public.registrations
language plpgsql security definer set search_path = public as $$
declare
  v_uid uuid := auth.uid();
  v_event_id uuid;
  v_event public.events;
  v_head public.registrations;
  v_ids uuid[];
  v_old uuid[];
  v_added uuid[];
  v_removed uuid[];
  v_size int;
  v_old_size int;
  v_name text;
  v_old_name text;
  v_price record;
  v_total int;
  v_rs registration_status;
  v_ps payment_status;
  v_hold timestamptz;
  v_mid uuid;
  v_existing public.registrations;
  v_note text;
  v_absorb_seats int := 0;
  v_absorbed boolean;
  v_reopen boolean := false;
begin
  if v_uid is null then raise exception 'AUTH_REQUIRED'; end if;

  select event_id into v_event_id from public.registrations where id = p_registration_id;
  if v_event_id is null then raise exception 'REGISTRATION_NOT_FOUND'; end if;
  perform pg_advisory_xact_lock(hashtext(v_event_id::text));

  select * into v_head from public.registrations where id = p_registration_id for update;
  if not found or v_head.profile_id <> v_uid or not v_head.is_team_head or v_head.team_id is null then
    raise exception 'REGISTRATION_NOT_FOUND';
  end if;
  -- D-032 A: a fully rejected team may also be edited; it then re-opens as a
  -- fresh intent that must win every seat back.
  v_reopen := public.team_roster_reopenable(v_head);
  if not v_reopen and not public.team_roster_editable(v_head) then
    raise exception 'ROSTER_LOCKED';
  end if;
  select * into v_event from public.events where id = v_head.event_id;
  if v_event.archived_at is not null then raise exception 'EVENT_ARCHIVED'; end if;

  perform 1 from public.registrations where team_id = v_head.team_id for update;
  select array_agg(profile_id order by profile_id) into v_old
    from public.registrations where team_id = v_head.team_id;
  select name into v_old_name from public.teams where id = v_head.team_id for update;

  select array(
    select distinct x from unnest(coalesce(p_member_ids, array[]::uuid[]) || array[v_uid]) as x
  ) into v_ids;
  v_size := coalesce(array_length(v_ids, 1), 0);
  v_old_size := coalesce(array_length(v_old, 1), 0);
  v_added := array(select x from unnest(v_ids) x where not x = any (v_old));
  v_removed := array(select x from unnest(v_old) x where not x = any (v_ids));

  if v_size < v_event.team_min then raise exception 'TEAM_TOO_SMALL'; end if;
  if v_size > v_event.team_max then raise exception 'TEAM_TOO_LARGE'; end if;
  v_name := case when v_size >= 2 then public.team_name_normalized(p_team_name) else null end;

  if cardinality(v_added) > 0 then
    if not v_event.is_live then raise exception 'NOT_LIVE'; end if;
    if not v_event.registration_open then raise exception 'REGISTRATION_CLOSED'; end if;
    if exists (select 1 from unnest(v_added) mid
               where not exists (select 1 from public.profiles p where p.id = mid and p.approval_status = 'approved')) then
      raise exception 'MEMBER_NOT_APPROVED';
    end if;
    if exists (
      select 1 from public.registrations r
      cross join lateral public.registration_effective_state(r.id) s
      where r.event_id = v_head.event_id and r.profile_id = any (v_added)
        and not s.reusable and r.team_id is distinct from v_head.team_id
        -- D-029: an eligible solo unpaid intent is absorbed, not a conflict.
        and not public.registration_absorbable(r)
    ) then
      raise exception 'MEMBER_ALREADY_REGISTERED';
    end if;
    if exists (
      select 1 from public.registrations r
      where r.event_id = v_head.event_id and r.profile_id = any (v_added)
        and public.registration_absorbable(r) and public.is_user_banned(r.profile_id)
    ) then
      raise exception 'MEMBER_BANNED';
    end if;
    select count(*)::int into v_absorb_seats
      from public.registrations r
      cross join lateral public.registration_effective_state(r.id) s
     where r.event_id = v_head.event_id and r.profile_id = any (v_added)
       and public.registration_absorbable(r) and s.holds_seat;
  end if;
  if v_event.general_registration_covered and exists (
    select 1 from unnest(v_ids) mid where not public.is_general_registered(mid)
  ) then
    raise exception 'GENERAL_REGISTRATION_REQUIRED';
  end if;
  if v_reopen and cardinality(v_added) = 0 and cardinality(v_removed) = 0
     and v_name is not distinct from v_old_name then
    return v_head;                                   -- nothing changed: stays rejected
  end if;
  -- A rejected team holds no seats: re-acquire one for every proposed member
  -- (absorbed solo holds are already counted), even for a same-size edit.
  if v_reopen then
    if v_event.max_participants is not null
       and public.event_seats_taken(v_head.event_id) - v_absorb_seats + v_size > v_event.max_participants then
      raise exception 'EVENT_FULL';
    end if;
  -- The team's own seats and absorbed solo holds are already counted; only
  -- net growth needs room.
  elsif v_event.max_participants is not null and v_size - v_old_size - v_absorb_seats > 0
     and public.event_seats_taken(v_head.event_id) - v_old_size - v_absorb_seats + v_size > v_event.max_participants then
    raise exception 'EVENT_FULL';
  end if;

  if cardinality(v_added) = 0 and cardinality(v_removed) = 0
     and v_name is not distinct from v_old_name then
    return v_head;                                   -- nothing changed
  end if;

  select * into v_price from public.event_offer_price(v_uid, v_head.event_id, v_size);
  v_total := v_price.amount;
  -- A team whose new price is ₹0 is confirmed straight away (as register_team does).
  v_rs := (case when v_total = 0 then 'confirmed' else 'pending' end)::registration_status;
  v_ps := (case when v_total = 0 then 'verified' else 'unpaid' end)::payment_status;
  v_hold := case when v_total = 0 then null
                 when v_reopen then now() + interval '72 hours'   -- a fresh intent
                 else v_head.hold_expires_at end;                -- pending: never extended

  -- Removed teammates: their registrations are deleted (they never paid). A
  -- rejected team's rows carry review history, so they are released instead:
  -- detached and cancelled (reusable for a later registration).
  if v_reopen then
    update public.registrations set
      team_id = null, is_team_head = false, registration_status = 'cancelled', payment_status = 'unpaid',
      amount = 0, list_price = null, offer_discount = 0, offer_source_event_id = null, hold_expires_at = null,
      transaction_id = null, duplicate_of = null, payment_screenshot = null, ocr_raw_text = null,
      ocr_confidence = null, verified_at = null, verified_by = null
     where team_id = v_head.team_id and profile_id = any (v_removed) and not is_team_head;
  else
    delete from public.registrations
     where team_id = v_head.team_id and profile_id = any (v_removed) and not is_team_head;
  end if;

  -- Added teammates: new rows, or reuse their cancelled/expired row.
  foreach v_mid in array v_added loop
    v_existing := null;
    select * into v_existing from public.registrations where profile_id = v_mid and event_id = v_head.event_id
      for update;
    v_absorbed := v_existing.id is not null
                  and public.registration_absorbable(v_existing)
                  and not (select s.reusable from public.registration_effective_state(v_existing.id) s);
    if v_existing.id is null then
      insert into public.registrations (profile_id, event_id, amount, registration_status, payment_status,
                                        team_id, is_team_head, hold_expires_at, list_price, offer_discount)
      values (v_mid, v_head.event_id, 0, v_rs, v_ps, v_head.team_id, false, v_hold, null, 0);
    else
      update public.registrations set
        amount = 0, list_price = null, offer_discount = 0, offer_source_event_id = null,
        registration_status = v_rs, payment_status = v_ps, hold_expires_at = v_hold,
        transaction_id = null, duplicate_of = null, payment_screenshot = null,
        ocr_raw_text = null, ocr_confidence = null,
        team_id = v_head.team_id, is_team_head = false,
        verified_at = null, verified_by = null, registered_at = now()
      where id = v_existing.id;
      insert into public.payment_events(registration_id, actor_id, action, from_status, to_status, note)
      values (v_existing.id, v_uid,
              case when v_absorbed then 'solo_intent_absorbed' else 'intent_refreshed' end,
              v_existing.payment_status, v_ps,
              case when v_absorbed then 'Unpaid solo intent absorbed when added to a team (same seat)'
                   else 'Previous ' || v_existing.registration_status::text || ' intent reused when added to a team' end);
    end if;
  end loop;

  if v_reopen then
    -- Every remaining teammate starts the fresh intent with no active evidence.
    update public.registrations set
      registration_status = v_rs, payment_status = v_ps, hold_expires_at = v_hold,
      transaction_id = null, duplicate_of = null, payment_screenshot = null, ocr_raw_text = null,
      ocr_confidence = null, verified_at = null, verified_by = null
     where team_id = v_head.team_id and not is_team_head;
  elsif v_total = 0 then
    update public.registrations set registration_status = v_rs, payment_status = v_ps, hold_expires_at = null
     where team_id = v_head.team_id and not is_team_head;
  end if;

  update public.registrations set
    amount = v_total,
    list_price = v_price.list_price,
    offer_discount = v_price.discount,
    offer_source_event_id = v_price.source_event_id,
    registration_status = v_rs,
    payment_status = v_ps,
    hold_expires_at = v_hold,
    -- Re-opened: the rejected evidence stays only in payment_rejections.
    transaction_id = case when v_reopen then null else transaction_id end,
    duplicate_of = case when v_reopen then null else duplicate_of end,
    payment_screenshot = case when v_reopen then null else payment_screenshot end,
    ocr_raw_text = case when v_reopen then null else ocr_raw_text end,
    ocr_confidence = case when v_reopen then null else ocr_confidence end,
    verified_at = case when v_reopen then null else verified_at end,
    verified_by = case when v_reopen then null else verified_by end
  where id = v_head.id
  returning * into v_head;

  update public.teams set name = v_name where id = v_head.team_id;

  -- Audit on the head's (surviving) registration: counts only, no names/IDs.
  v_note := 'Team edited: size ' || v_old_size || ' -> ' || v_size
            || ', added ' || cardinality(v_added) || ', removed ' || cardinality(v_removed)
            || case when v_name is distinct from v_old_name then ', name changed' else '' end
            || ', amount ' || v_total;
  insert into public.payment_events(registration_id, actor_id, action, from_status, to_status, note)
  values (v_head.id, v_uid,
          case when v_reopen then 'roster_reopened' else 'roster_edited' end,
          case when v_reopen then 'rejected'::payment_status else 'unpaid'::payment_status end,
          v_ps,
          case when v_reopen then 'Rejected team re-opened: ' else '' end || v_note);

  return v_head;
end $$;
revoke execute on function public.edit_team_roster(uuid, uuid[], text) from public, anon;
grant execute on function public.edit_team_roster(uuid, uuid[], text) to authenticated;
