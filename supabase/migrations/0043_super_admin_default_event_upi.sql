-- WISSENDURST'27 — 0043_super_admin_default_event_upi (D-035)
--
-- The site-default event UPI is changed by super admins only: every current
-- or future account with profiles.is_super_admin (public.is_super_admin():
-- role 'admin' + is_super_admin + not banned), never a hard-coded participant
-- ID. Ordinary payments admins keep every General Registration control but
-- can no longer change the site default.
--
-- Only the authorization line differs from 0026: the format guard, trimming,
-- the dedicated General Registration UPI guard (trigger
-- trg_guard_payment_destination_settings), the signature, return type,
-- security definer and revoke/grant shape are unchanged. Re-runnable.

create or replace function public.admin_set_default_event_upi(p_upi_id text)
returns public.payment_destination_settings
language plpgsql security definer set search_path = public as $$
declare
  v_row public.payment_destination_settings;
  v_upi text := nullif(btrim(coalesce(p_upi_id, '')), '');
begin
  if not public.is_super_admin() then raise exception 'FORBIDDEN'; end if;
  if v_upi is null or v_upi !~ '^[A-Za-z0-9][A-Za-z0-9._-]{1,255}@[A-Za-z][A-Za-z0-9]{1,63}$' then
    raise exception 'INVALID_UPI_ID';
  end if;
  update public.payment_destination_settings
     set default_event_upi_id = v_upi, updated_at = now(), updated_by = auth.uid()
   where id = 1
  returning * into v_row;
  return v_row;
end $$;
revoke execute on function public.admin_set_default_event_upi(text) from public, anon;
grant execute on function public.admin_set_default_event_upi(text) to authenticated;
comment on function public.admin_set_default_event_upi(text) is
  'D-035: super admins (public.is_super_admin()) set the site-default event UPI; format and dedicated-GR-UPI guards unchanged.';
