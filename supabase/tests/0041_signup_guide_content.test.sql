-- Database behaviour test — run with `npm run test:db` (scripts/test-db.sh).
-- 0041 (D-032 C): site_settings.guide — the public "How to sign up" guide.
-- Structured plain-text sections only (no HTML), bounded sizes, safe links,
-- images that must exist in site-images/guide/, saved only by content admins.
\set ON_ERROR_STOP 1
grant all on storage.objects to service_role, authenticated;
-- As on Supabase: table privileges are granted; RLS policies decide.
grant select, insert, update on public.site_settings to anon, authenticated;

create or replace function pg_temp.expect_error(p_sql text, p_needle text) returns text
language plpgsql as $$
declare v_detail text;
begin
  execute p_sql;
  raise exception 'EXPECTED_ERROR_NOT_RAISED: % (wanted %)', p_sql, p_needle;
exception when others then
  get stacked diagnostics v_detail = pg_exception_detail;
  if sqlerrm like 'EXPECTED_ERROR_NOT_RAISED%' or position(p_needle in sqlerrm || ' ' || coalesce(v_detail, '')) = 0 then
    raise exception 'WRONG_ERROR for %: got "%" (%) wanted "%"', p_sql, sqlerrm, v_detail, p_needle;
  end if;
  return 'PASS error ' || p_needle;
end $$;
create or replace function pg_temp.check(p_ok boolean, p_label text) returns text
language plpgsql as $$
begin
  if not coalesce(p_ok, false) then raise exception 'FAIL: %', p_label; end if;
  return 'PASS ' || p_label;
end $$;
create or replace function pg_temp.sec(p jsonb default '{}') returns jsonb language sql immutable as $$
  select jsonb_build_object('id', 'step-1', 'heading', 'Create your account', 'body', E'Open Sign up.\nFill every field.',
                            'image', null, 'imageAlt', '', 'linkLabel', 'Sign up', 'linkHref', '/signup', 'visible', true) || p $$;
create or replace function pg_temp.g(p_sections jsonb, p_extra jsonb default '{}') returns jsonb language sql immutable as $$
  select jsonb_build_object('heading', 'How to sign up', 'intro', 'Four short steps.', 'sections', p_sections) || p_extra $$;
create or replace function pg_temp.err(p jsonb) returns text language sql immutable as $$ select public.site_guide_error(p) $$;

insert into auth.users (id, email) values
  ('00000000-0000-0000-0000-000000004100', 'content@x.test'),
  ('00000000-0000-0000-0000-000000004101', 'user@x.test'),
  ('00000000-0000-0000-0000-000000004102', 'events@x.test');
update public.profiles set role = 'admin', admin_scopes = array['content'] where id = '00000000-0000-0000-0000-000000004100';
update public.profiles set role = 'admin', admin_scopes = array['events'] where id = '00000000-0000-0000-0000-000000004102';
insert into public.site_settings (id) values (1) on conflict (id) do nothing;

-- ── 1. column + validator ──────────────────────────────────────────────────
select pg_temp.check((select is_nullable = 'NO' from information_schema.columns
                      where table_schema = 'public' and table_name = 'site_settings' and column_name = 'guide'), '1: guide column exists, not null');
select pg_temp.check((select guide = '{}'::jsonb from public.site_settings where id = 1), '1: defaults to {} (app shows the built-in guide)');
select pg_temp.check(pg_temp.err('{}') is null, '1: empty object is valid');
select pg_temp.check(pg_temp.err(pg_temp.g(jsonb_build_array(pg_temp.sec()))) is null, '1: a well-formed guide is valid');
select pg_temp.check(pg_temp.err(pg_temp.g(jsonb_build_array(pg_temp.sec(jsonb_build_object('linkHref', 'https://example.org/help', 'image', 'guide/step-1.png'))))) is null,
  '1: https link and guide image path are valid');
select pg_temp.check(pg_temp.err(pg_temp.g('[]')) is null, '1: no sections is valid');

-- ── 2. rejections ─────────────────────────────────────────────────────────
select pg_temp.check(pg_temp.err('[]') = 'NOT_OBJECT', '2: not an object');
select pg_temp.check(pg_temp.err(pg_temp.g('[]', '{"html":"<b>x</b>"}')) = 'UNKNOWN_KEY', '2: unknown top-level key');
select pg_temp.check(pg_temp.err(pg_temp.g(jsonb_build_array(pg_temp.sec('{"html":"<b>x</b>"}')))) = 'INVALID_SECTION', '2: unknown section key');
select pg_temp.check(pg_temp.err(pg_temp.g(jsonb_build_array(pg_temp.sec(jsonb_build_object('heading', ''))))) = 'INVALID_SECTION', '2: empty heading');
select pg_temp.check(pg_temp.err(pg_temp.g(jsonb_build_array(pg_temp.sec(jsonb_build_object('heading', repeat('h', 81)))))) = 'INVALID_SECTION', '2: heading over 80');
select pg_temp.check(pg_temp.err(pg_temp.g(jsonb_build_array(pg_temp.sec(jsonb_build_object('body', repeat('b', 2001)))))) = 'INVALID_SECTION', '2: body over 2000');
select pg_temp.check(pg_temp.err(pg_temp.g(jsonb_build_array(pg_temp.sec(jsonb_build_object('body', E'tab\there'))))) = 'INVALID_SECTION', '2: control characters');
select pg_temp.check(pg_temp.err(pg_temp.g(jsonb_build_array(pg_temp.sec(jsonb_build_object('linkHref', 'javascript:alert(1)'))))) = 'INVALID_SECTION', '2: javascript: link');
select pg_temp.check(pg_temp.err(pg_temp.g(jsonb_build_array(pg_temp.sec(jsonb_build_object('linkHref', 'http://example.org'))))) = 'INVALID_SECTION', '2: plain http link');
select pg_temp.check(pg_temp.err(pg_temp.g(jsonb_build_array(pg_temp.sec(jsonb_build_object('linkHref', '//evil.test/x'))))) = 'INVALID_SECTION', '2: protocol-relative link');
select pg_temp.check(pg_temp.err(pg_temp.g(jsonb_build_array(pg_temp.sec(jsonb_build_object('linkHref', 'https://user:pw@example.org'))))) = 'INVALID_SECTION', '2: credentials in link');
select pg_temp.check(pg_temp.err(pg_temp.g(jsonb_build_array(pg_temp.sec(jsonb_build_object('image', 'backgrounds/x.png'))))) = 'INVALID_SECTION', '2: image outside guide/');
select pg_temp.check(pg_temp.err(pg_temp.g(jsonb_build_array(pg_temp.sec(jsonb_build_object('image', 'https://evil.test/x.png'))))) = 'INVALID_SECTION', '2: remote image URL');
select pg_temp.check(pg_temp.err(pg_temp.g(jsonb_build_array(pg_temp.sec(jsonb_build_object('visible', 'yes'))))) = 'INVALID_SECTION', '2: visibility must be boolean');
select pg_temp.check(pg_temp.err(pg_temp.g(jsonb_build_array(pg_temp.sec(jsonb_build_object('id', 'Bad Id'))))) = 'INVALID_SECTION', '2: section id format');
select pg_temp.check(pg_temp.err(pg_temp.g(jsonb_build_array(pg_temp.sec(), pg_temp.sec()))) = 'DUPLICATE_SECTION_ID', '2: duplicate section ids');
select pg_temp.check(pg_temp.err(pg_temp.g((select jsonb_agg(pg_temp.sec(jsonb_build_object('id', 's-' || n))) from generate_series(1, 13) n))) = 'TOO_MANY_SECTIONS', '2: at most 12 sections');
select pg_temp.check(pg_temp.err(pg_temp.g('[]', jsonb_build_object('intro', repeat('i', 401)))) = 'INVALID_INTRO', '2: intro over 400');
select pg_temp.check(pg_temp.err(pg_temp.g('[]', jsonb_build_object('heading', ''))) = 'INVALID_HEADING', '2: empty page heading');
select pg_temp.expect_error($q$update public.site_settings set guide = '[]' where id = 1$q$, 'site_settings_guide_valid');

-- ── 3. images must exist in site-images/guide/ ─────────────────────────────
select pg_temp.expect_error(format($q$update public.site_settings set guide = %L where id = 1$q$,
  pg_temp.g(jsonb_build_array(pg_temp.sec('{"image":"guide/missing.png"}')))), 'GUIDE_IMAGE_NOT_FOUND');
insert into storage.objects (bucket_id, name) values ('site-images', 'guide/step-1.png');
update public.site_settings set guide = pg_temp.g(jsonb_build_array(pg_temp.sec('{"image":"guide/step-1.png"}'))) where id = 1;
select pg_temp.check((select guide->'sections'->0->>'image' = 'guide/step-1.png' from public.site_settings where id = 1), '3: existing image accepted');

-- ── 4. only content admins may save ────────────────────────────────────────
set role authenticated;
select set_config('request.jwt.claim.sub', '00000000-0000-0000-0000-000000004101', false);
update public.site_settings set guide = '{}' where id = 1;
select set_config('request.jwt.claim.sub', '00000000-0000-0000-0000-000000004102', false);
update public.site_settings set guide = '{}' where id = 1;
reset role;
select pg_temp.check((select guide <> '{}'::jsonb from public.site_settings where id = 1), '4: participants and other admins cannot change the guide');
set role authenticated;
select set_config('request.jwt.claim.sub', '00000000-0000-0000-0000-000000004100', false);
update public.site_settings set guide = pg_temp.g(jsonb_build_array(pg_temp.sec(jsonb_build_object('heading', 'Edited')))) where id = 1;
reset role;
select pg_temp.check((select guide->'sections'->0->>'heading' = 'Edited' from public.site_settings where id = 1), '4: content admin saves the guide');
set role anon;
select pg_temp.check((select guide->>'heading' = 'How to sign up' from public.site_settings where id = 1), '4: the guide is publicly readable');
reset role;
