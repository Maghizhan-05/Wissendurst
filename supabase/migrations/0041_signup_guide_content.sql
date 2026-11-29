-- ============================================================================
-- WISSENDURST'27 — 0041_signup_guide_content (D-032 C)
--
-- site_settings.guide: the public "How to sign up" guide (/guide), edited by
-- content admins. Structured, plain-text sections only — never HTML:
--   { heading?, intro?, sections?: [{ id, heading, body, image, imageAlt,
--     linkLabel, linkHref, visible }] }   (at most 12 sections)
-- Links are a site path (/…) or an https:// URL without credentials. Images
-- are objects in the public site-images bucket under guide/ and must exist
-- when saved. Writes use the existing content-scope site_settings policy;
-- the app validates the same rules and falls back to built-in defaults.
-- Safe to re-run.
-- ============================================================================

alter table public.site_settings add column if not exists guide jsonb not null default '{}'::jsonb;

create or replace function public.site_guide_text_ok(p jsonb, p_min int, p_max int, p_multiline boolean)
returns boolean language sql immutable set search_path = public as $$
  select p is not null and jsonb_typeof(p) = 'string'
     and char_length(p #>> '{}') between p_min and p_max
     and (p #>> '{}') = btrim(p #>> '{}')
     and (p #>> '{}') !~ case when p_multiline then '[\x01-\x09\x0b-\x1f\x7f]' else '[\x01-\x1f\x7f]' end;
$$;

create or replace function public.site_guide_href_ok(p text)
returns boolean language sql immutable set search_path = public as $$
  select p is not null and char_length(p) between 1 and 300 and p !~ '[\s\\\x01-\x1f\x7f<>"''`]'
     and (p ~ '^/([^/].*)?$'
          or p ~ '^https://[A-Za-z0-9-]+(\.[A-Za-z0-9-]+)+(:[0-9]{1,5})?([/?#].*)?$');
$$;

create or replace function public.site_guide_error(p jsonb)
returns text language plpgsql immutable set search_path = public as $$
declare
  k text;
  s jsonb;
  v_ids text[] := '{}';
begin
  if p is null or jsonb_typeof(p) <> 'object' then return 'NOT_OBJECT'; end if;
  for k in select jsonb_object_keys(p) loop
    if k not in ('heading', 'intro', 'sections') then return 'UNKNOWN_KEY'; end if;
  end loop;
  if p ? 'heading' and not public.site_guide_text_ok(p->'heading', 1, 80, false) then return 'INVALID_HEADING'; end if;
  if p ? 'intro' and not public.site_guide_text_ok(p->'intro', 0, 400, true) then return 'INVALID_INTRO'; end if;
  if not p ? 'sections' then return null; end if;
  if jsonb_typeof(p->'sections') <> 'array' then return 'INVALID_SECTIONS'; end if;
  if jsonb_array_length(p->'sections') > 12 then return 'TOO_MANY_SECTIONS'; end if;
  for s in select value from jsonb_array_elements(p->'sections') loop
    if jsonb_typeof(s) <> 'object'
       or exists (select 1 from jsonb_object_keys(s) x
                   where x not in ('id', 'heading', 'body', 'image', 'imageAlt', 'linkLabel', 'linkHref', 'visible'))
       or jsonb_typeof(s->'id') is distinct from 'string' or (s->>'id') !~ '^[a-z0-9][a-z0-9-]{0,39}$'
       or not public.site_guide_text_ok(s->'heading', 1, 80, false)
       or not public.site_guide_text_ok(coalesce(s->'body', '""'), 0, 2000, true)
       or not public.site_guide_text_ok(coalesce(s->'imageAlt', '""'), 0, 160, false)
       or not public.site_guide_text_ok(coalesce(s->'linkLabel', '""'), 0, 60, false)
       or jsonb_typeof(s->'visible') is distinct from 'boolean'
       or (coalesce(s->'image', 'null') <> 'null'
           and (jsonb_typeof(s->'image') <> 'string' or (s->>'image') !~ '^guide/[A-Za-z0-9._-]{1,100}$'))
       or (coalesce(s->'linkHref', 'null') <> 'null'
           and (jsonb_typeof(s->'linkHref') <> 'string' or not public.site_guide_href_ok(s->>'linkHref')))
    then
      return 'INVALID_SECTION';
    end if;
    if (s->>'id') = any (v_ids) then return 'DUPLICATE_SECTION_ID'; end if;
    v_ids := v_ids || (s->>'id');
  end loop;
  return null;
end $$;

do $$
begin
  if not exists (select 1 from pg_constraint where conname = 'site_settings_guide_valid') then
    alter table public.site_settings add constraint site_settings_guide_valid
      check (public.site_guide_error(guide) is null and pg_column_size(guide) <= 65536);
  end if;
end $$;

-- Referenced images must exist in the public bucket (checked on write).
create or replace function public.guard_site_guide()
returns trigger language plpgsql security definer set search_path = public, storage as $$
declare v_img text;
begin
  if tg_op = 'UPDATE' and new.guide is not distinct from old.guide then return new; end if;
  if public.site_guide_error(new.guide) is not null then return new; end if;   -- the check reports it
  for v_img in select s->>'image' from jsonb_array_elements(coalesce(new.guide->'sections', '[]')) s
                where coalesce(s->>'image', '') <> '' loop
    if not exists (select 1 from storage.objects o where o.bucket_id = 'site-images' and o.name = v_img) then
      raise exception 'GUIDE_IMAGE_NOT_FOUND';
    end if;
  end loop;
  return new;
end $$;
revoke all on function public.guard_site_guide() from public, anon, authenticated;
drop trigger if exists site_settings_guard_guide on public.site_settings;
create trigger site_settings_guard_guide
  before insert or update of guide on public.site_settings
  for each row execute function public.guard_site_guide();
