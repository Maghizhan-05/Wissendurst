-- ============================================================================
-- WISSENDURST'27 — 0042_teammate_invitation_claim_state
--
-- Supabase Admin createUser may store an internal generated password even when
-- the application does not supply one. Auth password storage therefore cannot
-- prove that an invited teammate claimed the account. The invitation's
-- one-way claimed_at transition is the sole claim authority.
-- Safe to re-run.
-- ============================================================================

-- Preserve every provisioning check from 0040 except the invalid Auth password
-- check. This permits a same-head orphan to resume without weakening metadata
-- ownership, claim, ban, event, consent, self-invite or active-head checks.
create or replace function public.server_provision_teammate_invitation(
  p_profile_id uuid, p_head_id uuid, p_event_id uuid, p_consent boolean)
returns public.teammate_invitations
language plpgsql security definer set search_path = public, auth as $$
declare
  v_event public.events;
  v_head public.profiles;
  v_inv public.teammate_invitations;
begin
  select * into v_event from public.events where id = p_event_id;
  if not found or not v_event.is_online or not v_event.team_enabled then
    raise exception 'EVENT_NOT_ONLINE_TEAM';
  end if;
  if not coalesce(p_consent, false) then raise exception 'CONSENT_REQUIRED'; end if;
  select * into v_head from public.profiles where id = p_head_id;
  if not found then raise exception 'HEAD_NOT_ACTIVE'; end if;
  if public.is_user_banned(p_head_id) then raise exception 'ACCOUNT_BANNED'; end if;
  if v_head.approval_status <> 'approved' then
    raise exception 'HEAD_NOT_ACTIVE';
  end if;

  -- Only an identity this head provisioned, that nobody has claimed yet.
  perform 1 from public.profiles where id = p_profile_id for update;
  if p_profile_id = p_head_id
     or public.is_user_banned(p_profile_id)
     or not exists (select 1 from auth.users u where u.id = p_profile_id
                     and u.raw_app_meta_data->>'wd_invited_by' = p_head_id::text) then
    raise exception 'NOT_INVITABLE';
  end if;
  select * into v_inv from public.teammate_invitations where profile_id = p_profile_id;
  if found then
    if v_inv.invited_by <> p_head_id or v_inv.claimed_at is not null then raise exception 'NOT_INVITABLE'; end if;
    return v_inv;                                     -- resume after a partial failure
  end if;
  insert into public.teammate_invitations (profile_id, invited_by, event_id, consent_confirmed_at)
  values (p_profile_id, p_head_id, p_event_id, now())
  returning * into v_inv;
  return v_inv;
end $$;
revoke all on function public.server_provision_teammate_invitation(uuid, uuid, uuid, boolean) from public, anon, authenticated, service_role;
grant execute on function public.server_provision_teammate_invitation(uuid, uuid, uuid, boolean) to service_role;

-- Record an authorized send only while claimed_at remains null. Preserve the
-- 0040 authorization, request replay, initial-send and cooldown behavior.
create or replace function public.claim_teammate_invitation_send(
  p_profile_id uuid, p_request_id uuid, p_initial boolean)
returns jsonb
language plpgsql security definer set search_path = public as $$
declare
  v_uid uuid := auth.uid();
  v_inv public.teammate_invitations;
  v_reg public.registrations;
  v_kind text;
  v_prev public.teammate_invitation_sends;
  v_last timestamptz;
  v_wait int;
  c_cooldown constant interval := interval '5 minutes';
begin
  if v_uid is null then raise exception 'AUTH_REQUIRED'; end if;
  if p_request_id is null then raise exception 'REQUEST_REQUIRED'; end if;
  if public.is_user_banned(v_uid) then raise exception 'ACCOUNT_BANNED'; end if;
  select * into v_inv from public.teammate_invitations where profile_id = p_profile_id for update;
  if not found then raise exception 'INVITATION_NOT_FOUND'; end if;

  select * into v_reg from public.registrations r
   where r.profile_id = p_profile_id and r.event_id = v_inv.event_id
     and r.team_id is not null and r.registration_status <> 'cancelled';
  if found and exists (select 1 from public.registrations h
                        where h.team_id = v_reg.team_id and h.is_team_head and h.profile_id = v_uid) then
    v_kind := 'head';
  elsif public.has_admin_scope('signups') then
    v_kind := 'admin';
  else
    raise exception 'FORBIDDEN';
  end if;

  select * into v_prev from public.teammate_invitation_sends where request_id = p_request_id;
  if found then
    if v_prev.profile_id <> p_profile_id or v_prev.actor_id <> v_uid then raise exception 'REQUEST_CONFLICT'; end if;
    return jsonb_build_object('status', 'replay', 'request_id', p_request_id, 'registration_id', v_prev.registration_id,
                              'trigger', v_prev.trigger);
  end if;

  if v_inv.claimed_at is not null then return jsonb_build_object('status', 'already_claimed'); end if;
  if public.is_user_banned(p_profile_id) then raise exception 'NOT_AVAILABLE'; end if;

  select max(created_at) into v_last from public.teammate_invitation_sends where profile_id = p_profile_id;
  if p_initial and v_last is not null then return jsonb_build_object('status', 'already_sent'); end if;
  if v_last is not null and v_last + c_cooldown > now() then
    v_wait := greatest(1, ceil(extract(epoch from (v_last + c_cooldown - now())))::int);
    return jsonb_build_object('status', 'cooldown', 'retry_after_seconds', v_wait);
  end if;

  insert into public.teammate_invitation_sends (profile_id, request_id, trigger, actor_id, actor_kind, registration_id)
  values (p_profile_id, p_request_id, case when p_initial then 'initial' else 'resend' end, v_uid, v_kind, v_reg.id);
  return jsonb_build_object('status', 'claimed', 'request_id', p_request_id, 'registration_id', v_reg.id,
                            'trigger', case when p_initial then 'initial' else 'resend' end);
end $$;
revoke all on function public.claim_teammate_invitation_send(uuid, uuid, boolean) from public, anon, authenticated, service_role;
grant execute on function public.claim_teammate_invitation_send(uuid, uuid, boolean) to authenticated;

-- Report claim state only from the invitation's explicit one-way transition.
create or replace function public.teammate_invitation_status(p_profile_ids uuid[])
returns table (profile_id uuid, claimed boolean, last_sent_at timestamptz, next_allowed_at timestamptz)
language sql stable security definer set search_path = public as $$
  select i.profile_id,
         i.claimed_at is not null,
         s.last_sent_at,
         case when s.last_sent_at is null then now() else s.last_sent_at + interval '5 minutes' end
    from public.teammate_invitations i
    left join lateral (select max(created_at) as last_sent_at from public.teammate_invitation_sends x
                        where x.profile_id = i.profile_id) s on true
   where auth.uid() is not null
     and not public.is_user_banned(auth.uid())
     and i.profile_id = any (coalesce(p_profile_ids, '{}'))
     and (public.has_admin_scope('signups')
          or exists (select 1 from public.registrations r
                       join public.registrations h on h.team_id = r.team_id and h.is_team_head
                      where r.profile_id = i.profile_id and r.event_id = i.event_id
                        and r.registration_status <> 'cancelled' and h.profile_id = auth.uid()));
$$;
revoke all on function public.teammate_invitation_status(uuid[]) from public, anon, authenticated, service_role;
grant execute on function public.teammate_invitation_status(uuid[]) to authenticated;

-- All dependents now use claimed_at, so the invalid helper can be removed.
drop function if exists public.teammate_has_password(uuid);
