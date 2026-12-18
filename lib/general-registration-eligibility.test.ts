// Unit tests — run with `npm run test:unit` (node --test, no build step).
// D-036: General Registration is eligibility only. Selected events stay
// blocked until a verified General Registration, then are paid like any other
// event; no participant-facing copy may promise free or included enrolment,
// and Admin Overview shows General Registration collections separately from
// event revenue.
import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { paymentBlockReason } from "./payment-intent.ts";

const ROOT = new URL("../", import.meta.url).pathname;
const read = (f: string) => readFileSync(ROOT + f, "utf8");

const unpaid = {
  team_id: null,
  is_team_head: false,
  registration_status: "pending",
  payment_status: "unpaid",
} as const;
const live = { expired_intent: false };

test("selected events block payment until General Registration is verified", () => {
  assert.equal(paymentBlockReason(unpaid, live, false, true, false), "general_registration");
  assert.equal(paymentBlockReason(unpaid, live, false, true), "general_registration", "eligibility defaults to unverified");
});

test("a verified General Registration holder pays a selected event normally", () => {
  assert.equal(paymentBlockReason(unpaid, live, false, true, true), null);
  assert.equal(paymentBlockReason({ ...unpaid, payment_status: "rejected" }, live, false, true, true), null);
  const head = { ...unpaid, team_id: "t1", is_team_head: true };
  assert.equal(paymentBlockReason(head, live, false, true, true), null, "team head pays");
});

test("ordinary payment rules still apply to verified holders on selected events", () => {
  assert.equal(paymentBlockReason(unpaid, { expired_intent: true }, false, true, true), "expired");
  assert.equal(paymentBlockReason(unpaid, live, true, true, true), "archived");
  assert.equal(
    paymentBlockReason({ ...unpaid, team_id: "t1", is_team_head: false }, live, false, true, true),
    "team_member",
  );
  assert.equal(
    paymentBlockReason({ ...unpaid, registration_status: "confirmed", payment_status: "verified" }, live, false, true, true),
    "paid",
  );
  assert.equal(paymentBlockReason({ ...unpaid, registration_status: "cancelled" }, live, false, true, false), "cancelled");
});

test("events not selected for General Registration ignore eligibility", () => {
  assert.equal(paymentBlockReason(unpaid, live, false, false, false), null);
  assert.equal(paymentBlockReason(unpaid, live, false), null);
});

test("payment page and payment action pass the caller's General Registration eligibility", () => {
  for (const f of ["app/dashboard/payment/[id]/page.tsx", "lib/actions/payment.ts"]) {
    const src = read(f);
    const call = src.slice(src.indexOf("paymentBlockReason("), src.indexOf(");", src.indexOf("paymentBlockReason(")));
    assert.match(call, /general_registration_covered/, f);
    assert.match(call, /isGeneralRegistrationId\(/, f);
  }
});

test("Admin Overview reports General Registration collected separately from event revenue", () => {
  const src = read("lib/data/admin.ts");
  const start = src.indexOf("export async function getAdminStats(");
  const body = src.slice(start, src.indexOf("\nexport ", start + 1));
  // event revenue: verified event registrations only (unchanged)
  assert.match(body, /\.from\("registrations"\)\s*\.select\("amount"\)\s*\.eq\("payment_status", "verified"\)/);
  // General Registration: verified General Registration payments only, own total
  assert.match(body, /\.from\("general_registrations"\)\s*\.select\("amount"\)\s*\.eq\("status", "verified"\)/);
  assert.match(body, /generalRegistrationCollectedPaise/);
  assert.doesNotMatch(body, /revenuePaise\s*[+]|[+]\s*revenuePaise|revenuePaise:\s*[^,\n]*generalRegistration/, "never folded into revenue");
  const page = read("app/admin/page.tsx");
  assert.match(page, /label="Revenue" value=\{formatINR\(stats\.revenuePaise\)\}/);
  assert.match(page, /label="General Registration collected" value=\{formatINR\(stats\.generalRegistrationCollectedPaise\)\}/);
});

const GR_SURFACES = [
  "components/events/register-cta.tsx",
  "components/events/event-card.tsx",
  "app/(public)/events/[slug]/page.tsx",
  "app/(public)/general-registration/page.tsx",
  "components/general-registration/dashboard-card.tsx",
  "components/admin/general-registration-events-form.tsx",
  "app/dashboard/payment/[id]/page.tsx",
  "lib/actions/registration.ts",
  "lib/actions/payment.ts",
  "lib/actions/general-registration.ts",
  "lib/email/templates.ts",
  "components/payment/payment-flow.tsx",
];

test("no General Registration surface promises free or included event enrolment", () => {
  const forbidden = [
    /enrol(?:ment)?[^.<"]*\bfree\b/i,
    /\bfor free\b/i,
    /no extra cost/i,
    /isn(?:'|&rsquo;|’)t paid (?:for )?individually/i,
    /Enrol — included/,
    /Included in (?:your )?General Registration/,
    /covers every included event/i,
    /One payment (?:that )?(?:covers|includes)/i,
    /events? included\./,
  ];
  for (const f of GR_SURFACES) {
    const src = read(f);
    for (const re of forbidden) assert.doesNotMatch(src, re, `${f}: ${re}`);
  }
});

test("General Registration copy says event fees are paid separately", () => {
  const templates = read("lib/email/templates.ts");
  for (const fn of ["generalRegistrationSubmittedEmail", "generalRegistrationVerifiedEmail"]) {
    const start = templates.indexOf(`export function ${fn}(`);
    const body = templates.slice(start, templates.indexOf("\nexport ", start + 1));
    assert.match(body, /paid separately/, fn);
  }
  for (const f of [
    "components/events/register-cta.tsx",
    "app/(public)/general-registration/page.tsx",
    "components/general-registration/dashboard-card.tsx",
    "components/admin/general-registration-events-form.tsx",
  ]) {
    assert.match(read(f), /paid separately|pay(?:s)? (?:the|each|its) (?:event(?:&rsquo;|'|’)s )?(?:normal |ordinary )?(?:event )?(?:fee|price)/i, f);
  }
});
