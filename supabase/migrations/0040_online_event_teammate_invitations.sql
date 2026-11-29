-- ============================================================================
-- WISSENDURST'27 — 0040_online_event_teammate_invitations (D-032 B)
--
-- Online, team-enabled events let a signed-in team head add a teammate who
-- has no account yet. The server creates the teammate's real Auth identity
-- (no password, app metadata wd_invited_by = head) through the Supabase Admin
-- API, uploads their college ID card, provisions an invitation here and
-- activates the profile with the existing approval-free allocator
-- (server_complete_signup). The head then registers / edits the team with the
-- normal RPCs, so bans, uniqueness, capacity and pricing stay authoritative.
--
-- The teammate claims the account through a one-time password-setup link.
-- Links are generated server-side per send and never stored. Every send is
-- claimed here first (one initial send, then deliberate resends after a 5
-- minute cooldown; request-id idempotent) and its typed outcome is written to
-- email_delivery_log (kind teammate_invitation). A claimed identity (claimed
-- in-app or any password set) is never sent another link.
-- Safe to re-run.
-- ============================================================================

alter table public.events add column if not exists is_online boolean not null default false;

create table if not exists public.teammate_invitations (
  profile_id           uuid primary key references public.profiles(id) on delete restrict,
  invited_by           uuid not null references public.profiles(id) on delete restrict,
  event_id             uuid not null references public.events(id) on delete restrict,
  consent_confirmed_at timestamptz not null,
  created_at           timestamptz not null default now(),
  claimed_at           timestamptz
);
create table if not exists public.teammate_invitation_sends (
  id              bigint generated always as identity primary key,
  profile_id      uuid not null references public.teammate_invitations(profile_id) on delete restrict,
  request_id      uuid not null unique,
  trigger         text not null check (trigger in ('initial', 'resend')),
  actor_id        uuid not null references public.profiles(id) on delete restrict,
  actor_kind      text not null check (actor_kind in ('head', 'admin')),
  registration_id uuid references public.registrations(id) on delete set null,
  created_at      timestamptz not null default now()
);
create index if not exists teammate_invitation_sends_profile_idx on public.teammate_invitation_sends (profile_id, created_at desc);

alter table public.teammate_invitations enable row level security;
alter table public.teammate_invitation_sends enable row level security;
revoke all on public.teammate_invitations, public.teammate_invitation_sends from public, anon, authenticated, service_role;
grant select on public.teammate_invitations, public.teammate_invitation_sends to service_role;

drop trigger if exists teammate_invitation_sends_append_only on public.teammate_invitation_sends;
create trigger teammate_invitation_sends_append_only
  before update or delete on public.teammate_invitation_sends
  for each row execute function public.guard_append_only();

-- Invitations are never deleted or re-pointed; the only change is the
-- one-way claim (null -> timestamp).
create or replace function public.guard_teammate_invitation() returns trigger
language plpgsql set search_path = public as $$
begin
  if tg_op = 'DELETE'
     or new.profile_id <> old.profile_id or new.invited_by <> old.invited_by or new.event_id <> old.event_id
     or new.consent_confirmed_at <> old.consent_confirmed_at or new.created_at <> old.created_at
     or (old.claimed_at is not null and new.claimed_at is distinct from old.claimed_at)
     or (old.claimed_at is null and new.claimed_at is null) then
    raise exception 'INVITATION_IMMUTABLE';
  end if;
  return new;
end $$;
revoke all on function public.guard_teammate_invitation() from public, anon, authenticated, service_role;
drop trigger if exists teammate_invitations_guard on public.teammate_invitations;
create trigger teammate_invitations_guard
  before update or delete on public.teammate_invitations
  for each row execute function public.guard_teammate_invitation();

-- The teammate has set a password (in-app claim or any other path).
create or replace function public.teammate_has_password(p_profile_id uuid)
returns boolean language sql stable security definer set search_path = public, auth as $$
  select exists (select 1 from auth.users u where u.id = p_profile_id and coalesce(u.encrypted_password, '') <> '');
$$;
revoke all on function public.teammate_has_password(uuid) from public, anon, authenticated, service_role;

-- Service role (the server action) after creating the Auth identity.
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
     or public.teammate_has_password(p_profile_id)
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

-- Records that an invitation email may be sent now (the caller then
-- generates a fresh link and delivers it). Statuses: claimed | replay |
-- already_sent | cooldown | already_claimed.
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

  if v_inv.claimed_at is null and public.teammate_has_password(p_profile_id) then
    update public.teammate_invitations set claimed_at = now() where profile_id = p_profile_id
    returning * into v_inv;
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

-- The signed-in teammate finished choosing a password.
create or replace function public.complete_my_teammate_invitation()
returns boolean
language plpgsql security definer set search_path = public as $$
declare v_n int;
begin
  if auth.uid() is null then raise exception 'AUTH_REQUIRED'; end if;
  update public.teammate_invitations set claimed_at = now()
   where profile_id = auth.uid() and claimed_at is null;
  get diagnostics v_n = row_count;
  return v_n > 0;
end $$;
revoke all on function public.complete_my_teammate_invitation() from public, anon, authenticated, service_role;
grant execute on function public.complete_my_teammate_invitation() to authenticated;

-- Invitation state for the given profiles that the caller may manage (the
-- head of the invitee's current team, or a Users-scope admin). No emails.
create or replace function public.teammate_invitation_status(p_profile_ids uuid[])
returns table (profile_id uuid, claimed boolean, last_sent_at timestamptz, next_allowed_at timestamptz)
language sql stable security definer set search_path = public as $$
  select i.profile_id,
         i.claimed_at is not null or public.teammate_has_password(i.profile_id),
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

-- email_delivery_log (0037): invitation outcomes. Initial sends are
-- 'automatic' (no actor); resends are 'manual' with the head/admin as actor.
do $$
declare r record;
begin
  for r in select conname from pg_constraint
            where conrelid = 'public.email_delivery_log'::regclass and contype = 'c'
              and (pg_get_constraintdef(oid) like '%kind = ANY%welcome%'
                   or pg_get_constraintdef(oid) like '%source <> ''manual''%')
  loop
    execute format('alter table public.email_delivery_log drop constraint %I', r.conname);
  end loop;
end $$;
alter table public.email_delivery_log add constraint email_delivery_log_kind_check
  check (kind in ('welcome', 'registration_confirmed', 'payment_status', 'smtp_check', 'teammate_invitation'));
alter table public.email_delivery_log add constraint email_delivery_log_manual_kind_check
  check (source <> 'manual' or kind in ('registration_confirmed', 'teammate_invitation'));
