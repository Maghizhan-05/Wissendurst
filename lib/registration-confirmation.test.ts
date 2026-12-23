// Unit tests — run with `npm run test:unit` (node --test, no build step).
// D-037: authoritative database-backed Registration confirmation on
// /admin/analytics — Asia/Kolkata calendar-day range bounds, explicit live
// state classification, registration-unit (team) dedupe, zero denominators,
// rates and verified collection sums; plus source guards for the minimal
// server-side query, the unchanged analytics-admin gate and the relabelled
// anonymous PostHog free-flow funnel.
import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import {
  REGISTRATION_TIMEZONE,
  classifyEventRegistrationState,
  classifyGeneralRegistrationState,
  confirmationRate,
  istRangeBounds,
  summarizeEventRegistrations,
  summarizeGeneralRegistrations,
} from "./registration-confirmation.ts";

const ROOT = new URL("../", import.meta.url).pathname;
const read = (f: string) => readFileSync(ROOT + f, "utf8");

// ── range bounds ─────────────────────────────────────────────────────────────
test("range bounds are Asia/Kolkata calendar days, today inclusive", () => {
  assert.equal(REGISTRATION_TIMEZONE, "Asia/Kolkata");
  // 2026-12-23 10:00 IST
  const now = new Date("2026-12-23T04:30:00Z");
  const b7 = istRangeBounds(7, now);
  assert.equal(b7.start, "2026-12-16T18:30:00.000Z", "IST midnight of 2026-12-17");
  assert.equal(b7.end, "2026-12-23T18:30:00.000Z", "IST midnight of 2026-12-24 (exclusive)");
  assert.equal(b7.startDate, "2026-12-17");
  assert.equal(b7.endDate, "2026-12-23");
  assert.equal(istRangeBounds(30, now).startDate, "2026-11-24");
  assert.equal(istRangeBounds(90, now).startDate, "2026-09-25");
  assert.equal(istRangeBounds(90, now).start, "2026-09-24T18:30:00.000Z");
});

test("range bounds follow the IST date, not the UTC date, near midnight", () => {
  // 2026-12-23 23:59 UTC is already 2026-12-24 05:29 IST
  const lateUtc = istRangeBounds(7, new Date("2026-12-23T23:59:00Z"));
  assert.equal(lateUtc.endDate, "2026-12-24");
  assert.equal(lateUtc.start, "2026-12-17T18:30:00.000Z");
  assert.equal(lateUtc.end, "2026-12-24T18:30:00.000Z");
  // 2026-12-23 18:29:59 UTC is 23:59:59 IST on the 23rd; one second later is the 24th
  assert.equal(istRangeBounds(7, new Date("2026-12-23T18:29:59Z")).endDate, "2026-12-23");
  assert.equal(istRangeBounds(7, new Date("2026-12-23T18:30:00Z")).endDate, "2026-12-24");
});

test("range bounds cross month and year boundaries", () => {
  const b = istRangeBounds(7, new Date("2027-01-02T06:00:00Z")); // 2027-01-02 IST
  assert.equal(b.startDate, "2026-12-27");
  assert.equal(b.start, "2026-12-26T18:30:00.000Z");
  assert.equal(b.end, "2027-01-02T18:30:00.000Z");
  const leap = istRangeBounds(30, new Date("2028-03-01T06:00:00Z"));
  assert.equal(leap.startDate, "2028-02-01", "2028 is a leap year: 29 + 1 days back");
});

test("range bounds span exactly N whole days", () => {
  for (const days of [7, 30, 90] as const) {
    const b = istRangeBounds(days, new Date("2026-06-15T12:00:00Z"));
    assert.equal(Date.parse(b.end) - Date.parse(b.start), days * 86_400_000, `${days}d`);
  }
});

// ── state classification ─────────────────────────────────────────────────────
test("event registration states: all four live states are classified explicitly", () => {
  assert.equal(classifyEventRegistrationState("confirmed"), "confirmed");
  assert.equal(classifyEventRegistrationState("pending"), "pending");
  assert.equal(classifyEventRegistrationState("rejected"), "rejected");
  assert.equal(classifyEventRegistrationState("cancelled"), "cancelled");
  assert.equal(classifyEventRegistrationState("archived"), "other", "unknown states are never confirmed");
  assert.equal(classifyEventRegistrationState(""), "other");
});

test("General Registration states: every payment_status value is classified", () => {
  assert.equal(classifyGeneralRegistrationState("verified"), "verified");
  assert.equal(classifyGeneralRegistrationState("unpaid"), "awaitingPayment");
  assert.equal(classifyGeneralRegistrationState("under_review"), "underReview");
  assert.equal(classifyGeneralRegistrationState("uploaded"), "underReview");
  assert.equal(classifyGeneralRegistrationState("duplicate"), "underReview");
  assert.equal(classifyGeneralRegistrationState("rejected"), "rejected");
  assert.equal(classifyGeneralRegistrationState("refunded"), "other", "unknown states are never verified");
});

// ── rates ────────────────────────────────────────────────────────────────────
test("rates: zero denominator is unavailable (null), never 0%", () => {
  assert.equal(confirmationRate(0, 0), null);
  assert.equal(confirmationRate(0, 4), 0);
  assert.equal(confirmationRate(1, 4), 0.25);
  assert.equal(confirmationRate(4, 4), 1);
  assert.equal(confirmationRate(5, 4), 1, "clamped");
});

// ── event summary ────────────────────────────────────────────────────────────
type Ev = Parameters<typeof summarizeEventRegistrations>[0][number];
const ev = (
  id: string,
  registration_status: string,
  payment_status: string,
  amount: number | null,
  team?: { id: string; size: number },
): Ev => ({
  id,
  team_id: team?.id ?? null,
  team: team ? { member_count: team.size } : null,
  registration_status,
  payment_status,
  amount,
});

test("event summary: empty range has no rate and no collections", () => {
  assert.deepEqual(summarizeEventRegistrations([]), {
    registeredUnits: 0,
    confirmedUnits: 0,
    confirmationRate: null,
    verifiedCollectionsPaise: 0,
    unitsByState: { confirmed: 0, pending: 0, rejected: 0, cancelled: 0, other: 0 },
  });
});

test("event summary: a whole team counts once; one-person teams count as solo", () => {
  const t = { id: "t1", size: 3 };
  const s = summarizeEventRegistrations([
    ev("a", "confirmed", "verified", 30000, t),
    ev("b", "confirmed", "verified", 0, t),
    ev("c", "confirmed", "verified", 0, t),
    ev("d", "pending", "unpaid", 15000, { id: "t2", size: 1 }),
    ev("e", "pending", "unpaid", 15000, { id: "t2", size: 1 }),
  ]);
  assert.equal(s.registeredUnits, 3, "team t1 = 1; d and e are separate solo units");
  assert.equal(s.confirmedUnits, 1);
  assert.equal(s.confirmationRate, 1 / 3);
  assert.deepEqual(s.unitsByState, { confirmed: 1, pending: 2, rejected: 0, cancelled: 0, other: 0 });
});

test("event summary: every state stays in the denominator; only confirmed is confirmed", () => {
  const s = summarizeEventRegistrations([
    ev("a", "confirmed", "verified", 10000),
    ev("b", "pending", "under_review", 10000),
    ev("c", "rejected", "rejected", 10000),
    ev("d", "cancelled", "unpaid", 10000),
    ev("e", "mystery", "unpaid", 10000),
  ]);
  assert.equal(s.registeredUnits, 5);
  assert.equal(s.confirmedUnits, 1);
  assert.equal(s.confirmationRate, 0.2);
  assert.deepEqual(s.unitsByState, { confirmed: 1, pending: 1, rejected: 1, cancelled: 1, other: 1 });
});

test("event summary: a team with mixed member states takes its strongest state once", () => {
  const t = { id: "t9", size: 2 };
  const confirmedTeam = summarizeEventRegistrations([ev("a", "confirmed", "verified", 20000, t), ev("b", "cancelled", "unpaid", 0, t)]);
  assert.equal(confirmedTeam.registeredUnits, 1);
  assert.equal(confirmedTeam.confirmedUnits, 1);
  assert.deepEqual(confirmedTeam.unitsByState, { confirmed: 1, pending: 0, rejected: 0, cancelled: 0, other: 0 });
  const pendingTeam = summarizeEventRegistrations([ev("a", "rejected", "rejected", 0, t), ev("b", "pending", "unpaid", 0, t)]);
  assert.deepEqual(pendingTeam.unitsByState, { confirmed: 0, pending: 1, rejected: 0, cancelled: 0, other: 0 });
  const rejectedTeam = summarizeEventRegistrations([ev("a", "cancelled", "unpaid", 0, t), ev("b", "rejected", "rejected", 0, t)]);
  assert.deepEqual(rejectedTeam.unitsByState, { confirmed: 0, pending: 0, rejected: 1, cancelled: 0, other: 0 });
  assert.equal(rejectedTeam.confirmationRate, 0);
});

test("event summary: collections sum verified payments per row (paise), nulls as 0", () => {
  const s = summarizeEventRegistrations([
    ev("a", "confirmed", "verified", 30000, { id: "t1", size: 2 }),
    ev("b", "confirmed", "verified", 5000, { id: "t1", size: 2 }),
    ev("c", "confirmed", "verified", null),
    ev("d", "pending", "under_review", 99999),
    ev("e", "pending", "uploaded", 99999),
    ev("f", "rejected", "rejected", 99999),
    ev("g", "confirmed", "verified", 12345),
    ev("h", "confirmed", "under_review", 7777), // confirmed but not yet verified: not collected
    ev("i", "cancelled", "verified", 2000), // verified money stays collected, as in the Collections tracker
  ]);
  assert.equal(s.verifiedCollectionsPaise, 30000 + 5000 + 12345 + 2000);
});

// ── General Registration summary ─────────────────────────────────────────────
test("GR summary: empty range has no rate and no collections", () => {
  assert.deepEqual(summarizeGeneralRegistrations([]), {
    applicationsStarted: 0,
    paymentsVerified: 0,
    verificationRate: null,
    verifiedCollectionsPaise: 0,
    byState: { verified: 0, awaitingPayment: 0, underReview: 0, rejected: 0, other: 0 },
  });
});

test("GR summary: applications, verified payments, rate and verified sums", () => {
  const s = summarizeGeneralRegistrations([
    { status: "verified", amount: 50000 },
    { status: "verified", amount: 50000 },
    { status: "unpaid", amount: 50000 },
    { status: "under_review", amount: 50000 },
    { status: "uploaded", amount: 50000 },
    { status: "duplicate", amount: 50000 },
    { status: "rejected", amount: 50000 },
    { status: "weird", amount: 50000 },
  ]);
  assert.equal(s.applicationsStarted, 8);
  assert.equal(s.paymentsVerified, 2);
  assert.equal(s.verificationRate, 0.25);
  assert.equal(s.verifiedCollectionsPaise, 100000);
  assert.deepEqual(s.byState, { verified: 2, awaitingPayment: 1, underReview: 3, rejected: 1, other: 1 });
});

test("GR summary: started but none verified is a real 0%", () => {
  const s = summarizeGeneralRegistrations([{ status: "unpaid", amount: 50000 }]);
  assert.equal(s.verificationRate, 0);
  assert.equal(s.verifiedCollectionsPaise, 0);
});

// ── source guards ────────────────────────────────────────────────────────────
test("loader reads only minimal fields, range-bounded, server-only, no PostHog", () => {
  const src = read("lib/data/business-conversion.ts");
  assert.match(src, /^import "server-only";/m);
  assert.match(src, /\.select\("id, team_id, registration_status, payment_status, amount, team:teams!team_id\(member_count\)"\)/);
  assert.match(src, /\.select\("id, status, amount"\)/);
  assert.match(src, /\.gte\("registered_at", bounds\.start\)\s*\.lt\("registered_at", bounds\.end\)/);
  assert.match(src, /\.gte\("created_at", bounds\.start\)\s*\.lt\("created_at", bounds\.end\)/);
  assert.match(src, /fetchAllRows/);
  const selects = [...src.matchAll(/\.select\(("[^"]*")\)/g)].map((m) => m[1]);
  assert.equal(selects.length, 2, "exactly the two aggregate reads");
  for (const sel of selects) {
    assert.doesNotMatch(sel, /transaction_id|payment_screenshot|ocr_|profile|upi_id|payee_name|review_note|participant_id|\*/, sel);
  }
  assert.doesNotMatch(src, /from "[^"]*(posthog|analytics\/(events|config|consent))|\bcapture\(|\btrack\(/i, "nothing is sent to PostHog");
});

test("page keeps requireAnalyticsAdmin first and passes only aggregates to the view", () => {
  const page = read("app/admin/analytics/page.tsx");
  assert.match(page, /export default async function AdminAnalyticsPage[\s\S]*?\{\s*await requireAnalyticsAdmin\(\);/);
  assert.match(page, /getRegistrationConfirmation\(range\)/);
  assert.match(page, /confirmation=\{confirmation\}/);
  assert.match(read("lib/auth.ts"), /export async function requireAnalyticsAdmin\(\): Promise<ProfileRow> \{\s*const access = await requireAdminAccess\(\);\s*if \(!canViewAnalytics\(access\)\) redirect\("\/admin"\);\s*return access\.profile;\s*\}/);
});

test("view relabels the PostHog funnel as anonymous free flow and mounts the database panel", () => {
  const view = read("components/admin/analytics/analytics-view.tsx");
  assert.match(view, /label: "Free-flow conversion"/);
  assert.doesNotMatch(view, /label: "Conversion"/);
  assert.match(view, /eyebrow="Anonymous free flow · PostHog" title="Free-flow funnel"/);
  assert.match(view, /Paid and admin-verified registrations are not represented/);
  assert.match(view, /Paid and admin-verified registrations are excluded/);
  assert.match(view, /<RegistrationConfirmationPanel confirmation=\{confirmation\} \/>/);
  // The panel renders outside the PostHog result branches, so it shows even when PostHog is not configured.
  assert.ok(view.indexOf("<RegistrationConfirmationPanel") < view.indexOf('result.state === "not-configured"'));
});

test("database panel: separate Event / General Registration figures, honest rates, aggregates only", () => {
  const panel = read("components/admin/analytics/registration-confirmation.tsx");
  assert.match(panel, /title="Registration confirmation"/);
  for (const label of [
    "Registered units", "Confirmed units", "Confirmation rate", "Verified collections",
    "Applications started", "Payments verified", "Verification rate",
  ]) assert.match(panel, new RegExp(`label: "${label}"`), label);
  assert.match(panel, /<Group title="Event Registration"/);
  assert.match(panel, /<Group title="General Registration"/);
  assert.match(panel, /rate === null \? "Unavailable" : pct\(rate\)/);
  assert.match(panel, /Asia\/Kolkata calendar days/);
  assert.match(panel, /current confirmation and\s+verification rate, not a historical behavioural funnel/);
  assert.match(panel, /One solo registration or one whole team is one unit/);
  assert.doesNotMatch(panel, /"use client"|@\/lib\/supabase|from "[^"]*posthog|\bcapture\(|\btrack\(|transaction_id|payment_screenshot|participant_id/i);
  assert.match(panel, /^import type \{ ConfirmationSection, RegistrationConfirmation \} from "@\/lib\/data\/business-conversion";/m, "type-only import of the server loader");
});
