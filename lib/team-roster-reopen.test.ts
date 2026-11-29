// Unit tests — run with `npm run test:unit` (node --test, no build step).
// D-032 A: a team head edits a REJECTED team (whole team rejected) to re-open
// it; the page mirrors team_roster_editable / team_roster_reopenable (0039).
import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { teamRosterMode } from "./team-roster-mode.ts";

const ROOT = new URL("../", import.meta.url).pathname;
const read = (f: string) => readFileSync(ROOT + f, "utf8");
const future = new Date(Date.now() + 3_600_000);
const head = {
  team_id: "t", is_team_head: true, registration_status: "pending", payment_status: "unpaid",
  payment_screenshot: null as string | null, transaction_id: null as string | null, duplicate_of: null as string | null,
};

test("pending unpaid head with a live hold edits normally", () => {
  assert.equal(teamRosterMode(head, future), "editable");
  assert.equal(teamRosterMode(head, null), "locked", "expired hold");
  assert.equal(teamRosterMode({ ...head, payment_screenshot: "p/x.png" }, future), "locked");
});

test("a rejected team head may re-open; other states stay locked", () => {
  const rejected = { ...head, registration_status: "rejected", payment_status: "rejected", transaction_id: "UTR1", payment_screenshot: "p/x.png" };
  assert.equal(teamRosterMode(rejected, null), "reopen", "rejected evidence does not lock a re-open");
  assert.equal(teamRosterMode({ ...rejected, payment_status: "under_review" }, null), "locked");
  assert.equal(teamRosterMode({ ...head, payment_status: "under_review", transaction_id: "U" }, future), "locked");
  assert.equal(teamRosterMode({ ...head, registration_status: "confirmed", payment_status: "verified" }, null), "locked");
  assert.equal(teamRosterMode({ ...rejected, is_team_head: false }, null), null, "non-head");
  assert.equal(teamRosterMode({ ...rejected, team_id: null }, null), null, "solo");
});

test("payment page wires the re-open mode into the team panel with clear consequences", () => {
  const page = read("app/dashboard/payment/[id]/page.tsx");
  assert.match(page, /const rosterMode = isTeamHead \? teamRosterMode\(registration, holdUntil\) : null;/);
  assert.match(page, /editable=\{rosterMode === "editable" \|\| rosterMode === "reopen"\}/);
  assert.match(page, /reopen=\{rosterMode === "reopen"\}/);
  const panel = read("components/payment/team-panel.tsx");
  assert.match(panel, /reopen = false,/);
  assert.match(panel, /needs a free seat for every member/);
  assert.match(panel, /new 72-hour hold/);
  assert.match(panel, /current team price/);
});
