// Unit tests — run with `npm run test:unit` (node --test, no build step).
// D-035: the site-default event UPI on /admin/general-registration is editable
// by every current or future super admin (profiles.is_super_admin via
// requireSuperAdmin / getAdminAccess().isSuper — never a participant ID) and
// shown read-only to ordinary payments admins. The General Registration
// fee/UPI/open-close/covered-event controls stay payments-scoped.
import { test } from "node:test";
import assert from "node:assert/strict";
import { existsSync, readFileSync } from "node:fs";
import { join } from "node:path";
import {
  DEFAULT_UPI_ERRORS,
  DEFAULT_UPI_READ_ONLY_COPY,
  defaultUpiControl,
  mapDefaultUpiError,
} from "./default-event-upi.ts";

const ROOT = new URL("../", import.meta.url).pathname;
const read = (f: string) => readFileSync(join(ROOT, f), "utf8");

const ACTION = "lib/actions/payment-settings.ts";
const DATA = "lib/data/payment-settings.ts";
const PAGE = "app/admin/general-registration/page.tsx";
const FORM = "components/admin/default-event-upi-form.tsx";
const HELPER = "lib/default-event-upi.ts";
const MIGRATION = "supabase/migrations/0043_super_admin_default_event_upi.sql";
const DB_TEST = "supabase/tests/0043_super_admin_default_event_upi.test.sql";

/** Body of `export async function <name>` up to the next top-level export. */
function fnBody(src: string, name: string): string {
  const start = src.indexOf(`export async function ${name}(`);
  assert.ok(start >= 0, `${name} is exported`);
  const next = src.indexOf("\nexport ", start + 1);
  return src.slice(start, next < 0 ? undefined : next);
}

test("RPC errors map to safe admin copy; raw database text never leaks", () => {
  assert.equal(mapDefaultUpiError("INVALID_UPI_ID"), DEFAULT_UPI_ERRORS.INVALID_UPI_ID);
  assert.equal(mapDefaultUpiError('ERROR: FORBIDDEN (P0001)'), DEFAULT_UPI_ERRORS.FORBIDDEN);
  assert.equal(
    mapDefaultUpiError("DEFAULT_UPI_MATCHES_GENERAL_REGISTRATION_UPI"),
    DEFAULT_UPI_ERRORS.DEFAULT_UPI_MATCHES_GENERAL_REGISTRATION_UPI,
  );
  const leaked = 'duplicate key value violates unique constraint "secret_internal_name"';
  const generic = mapDefaultUpiError(leaked);
  assert.ok(!generic.includes("secret_internal_name"));
  assert.equal(generic, mapDefaultUpiError(undefined));
  assert.match(DEFAULT_UPI_ERRORS.FORBIDDEN, /super admin/i);
});

test("edit control only for a super admin; everyone else sees it read-only", () => {
  assert.equal(DEFAULT_UPI_READ_ONLY_COPY, "Only a super admin can change this");
  const stored = "stored-value";
  assert.deepEqual(defaultUpiControl({ isSuper: true, stored }), { editable: true, value: stored });
  assert.deepEqual(defaultUpiControl({ isSuper: false, stored }), { editable: false, value: stored });
  assert.deepEqual(defaultUpiControl({ isSuper: false, stored: null }), { editable: false, value: null });
  for (const v of ["true", 1, null, undefined] as unknown[])
    assert.equal(defaultUpiControl({ isSuper: v as boolean, stored }).editable, false, String(v));
  // A blank stored row stays "not configured"; no fallback pretends it is set.
  assert.equal(defaultUpiControl({ isSuper: true, stored: "   " }).value, null);
});

test("server action gates with requireSuperAdmin before the RPC and revalidates on success", () => {
  assert.ok(existsSync(join(ROOT, ACTION)), `${ACTION} exists`);
  const src = read(ACTION);
  assert.match(src, /^"use server";/);
  const body = fnBody(src, "saveDefaultEventUpi");
  const gate = body.indexOf("await requireSuperAdmin()");
  const rpc = body.indexOf('.rpc("admin_set_default_event_upi"');
  const reval = body.indexOf('revalidatePath("/admin/general-registration")');
  assert.ok(gate > 0, "requireSuperAdmin() is awaited");
  assert.ok(rpc > gate, "the RPC runs only after the super-admin gate");
  assert.ok(reval > rpc, "revalidates the page after the RPC");
  assert.ok(!/requireScope\(/.test(body), "not a payments-scope gate");
  assert.match(body, /mapDefaultUpiError\(/);
  // Logs carry error codes only — never the submitted value.
  for (const line of body.split("\n").filter((l) => /console\./.test(l)))
    assert.ok(!/\bupi\b|formData/.test(line), `log line is value-free: ${line.trim()}`);
});

test("data loader returns the stored nullable value, distinct from the env fallback", () => {
  const src = read(DATA);
  const body = fnBody(src, "getStoredDefaultEventUpiId");
  assert.match(body, /Promise<string \| null>/);
  assert.match(body, /payment_destination_settings/);
  assert.ok(!/defaultUpiId\(/.test(body), "no environment fallback");
  assert.match(body, /if \(error\) throw/, "a failed query is an error, not 'not set'");
  assert.match(fnBody(src, "getDefaultEventUpiId"), /defaultUpiId\(\)/, "payment pages keep their fallback");
});

test("page keeps its payments gate and derives isSuper from getAdminAccess", () => {
  const src = read(PAGE);
  assert.match(src, /await requireScope\("payments"\)/);
  assert.match(src, /getAdminAccess\(\)/);
  assert.match(src, /getStoredDefaultEventUpiId\(\)/);
  assert.match(src, /<DefaultEventUpiForm[\s\S]*?canEdit=\{isSuper\}/);
  assert.match(src, /<GeneralRegistrationSettingsForm settings=\{settings\} eventUpiIds=\{eventUpiIds\} \/>/);
  assert.match(src, /<GeneralRegistrationEventsForm options=\{options\} \/>/);
});

test("form renders the editable control only for canEdit; read-only copy otherwise", () => {
  const src = read(FORM);
  assert.match(src, /^"use client";/);
  assert.match(src, /saveDefaultEventUpi/);
  assert.match(src, /defaultUpiControl\(/);
  assert.match(src, /DEFAULT_UPI_READ_ONLY_COPY/);
  // The <form> (and its action) exists only on the editable branch.
  const branch = src.indexOf("control.editable ?");
  assert.ok(branch > 0 && src.indexOf("<form", branch) > branch, "form only under control.editable");
  assert.equal((src.match(/<form/g) ?? []).length, 1);
});

test("General Registration settings stay payments-scoped (unchanged)", () => {
  const src = read("lib/actions/general-registration.ts");
  for (const fn of ["saveGeneralRegistrationSettings", "saveGeneralRegistrationEvents"]) {
    const body = fnBody(src, fn);
    assert.match(body, /await requireScope\("payments"\)/, fn);
    assert.ok(!/requireSuperAdmin/.test(body), fn);
  }
});

test("migration 0043 swaps only the authorization to the super-admin predicate", () => {
  const sql = read(MIGRATION);
  assert.match(sql, /create or replace function public\.admin_set_default_event_upi\(p_upi_id text\)/);
  assert.match(sql, /returns public\.payment_destination_settings/);
  assert.match(sql, /if not public\.is_super_admin\(\) then raise exception 'FORBIDDEN'/);
  assert.ok(!/has_admin_scope/.test(sql));
  assert.ok(sql.includes("'^[A-Za-z0-9][A-Za-z0-9._-]{1,255}@[A-Za-z][A-Za-z0-9]{1,63}$'"), "format guard kept");
  assert.match(sql, /raise exception 'INVALID_UPI_ID'/);
  assert.match(sql, /revoke execute on function public\.admin_set_default_event_upi\(text\) from public, anon;/);
  assert.match(sql, /grant execute on function public\.admin_set_default_event_upi\(text\) to authenticated;/);
});

test("the new feature hard-codes no participant IDs and no UPI values", () => {
  const upiLiteral = /[A-Za-z0-9._-]{2,}@[A-Za-z][A-Za-z0-9]{1,63}(?![A-Za-z0-9.])/; // UPI-shaped; email fixtures (a@x.test) excluded
  for (const f of [ACTION, HELPER, FORM, MIGRATION, DB_TEST]) {
    const src = read(f);
    if (f !== DB_TEST) {
      // (the DB test names these only to assert the function source lacks them)
      assert.ok(!/supadmin/i.test(src), `${f}: no supadmin id`);
      assert.ok(!/participant_id|W27\//.test(src), `${f}: no participant-ID authorization`);
    }
    const code = f.endsWith(".sql") ? src : src.replace(/^\s*(import|\/\/).*$/gm, "");
    assert.ok(!upiLiteral.test(code), `${f}: no UPI-shaped literal`);
  }
});
