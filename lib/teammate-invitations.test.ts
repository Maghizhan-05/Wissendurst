// Unit tests — run with `npm run test:unit` (node --test, no build step).
// D-032 B: online-event teammate invitations. One tested provisioning path
// and ONE link-generation/delivery path shared by the initial invite and
// every resend. No real email: delivery is injected.
import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync, readdirSync, statSync } from "node:fs";
import {
  invitationLink,
  parseInviteFragment,
  provisionTeammate,
  sendTeammateInvitation,
  inviteSendMessage,
  type InviteSendDeps,
  type ProvisionDeps,
} from "./teammates/invitation.ts";
import { classifyTeammateAuthError } from "./teammates/auth-error.ts";

const ROOT = new URL("../", import.meta.url).pathname;
const read = (f: string) => readFileSync(ROOT + f, "utf8");
const TOKEN = "a".repeat(56);
const HEAD = "11111111-1111-4111-8111-111111111111";
const MATE = "22222222-2222-4222-8222-222222222222";
const EVENT = "33333333-3333-4333-8333-333333333333";
const REG = "44444444-4444-4444-8444-444444444444";

function sendHarness(over: Partial<InviteSendDeps> = {}, claim: Record<string, unknown> = { status: "claimed", registration_id: REG }) {
  const calls = { claim: [] as unknown[], token: [] as string[], deliver: [] as { ctx: unknown; mail: { to: string; html: string } }[], audit: [] as unknown[], logs: [] as unknown[] };
  const deps: InviteSendDeps = {
    claim: async (...a) => { calls.claim.push(a); return claim; },
    recipient: async () => ({ email: "mate@example.test", fullName: "Mate", participantId: "W27/E/0100", eventTitle: "Quiz", headName: "Head" }),
    generateToken: async (email) => { calls.token.push(email); return TOKEN; },
    compose: (r, link) => ({ subject: "Join", html: `<a href="${link}">${r.fullName}</a>` }),
    deliver: async (ctx, mail) => { calls.deliver.push({ ctx, mail }); return { status: "sent", providerMessageId: null }; },
    auditFailure: async (ctx) => { calls.audit.push(ctx); },
    origin: () => "https://app.example.test",
    log: (e) => { calls.logs.push(e); },
    ...over,
  };
  return { deps, calls };
}

test("invitation link is same-origin and carries the token only in the fragment", () => {
  const link = invitationLink("https://app.example.test", TOKEN);
  assert.equal(link, `https://app.example.test/invite#token=${TOKEN}`);
  assert.equal(new URL(link).search, "", "never in the query string (server/access logs)");
  assert.throws(() => invitationLink("https://app.example.test", "bad token!"));
  assert.equal(parseInviteFragment(`#token=${TOKEN}`), TOKEN);
  assert.equal(parseInviteFragment("#token=x"), null);
  assert.equal(parseInviteFragment(`#token=${TOKEN}&next=https://evil.test`), TOKEN, "extra params ignored");
  assert.equal(parseInviteFragment(""), null);
});

test("initial send and resend share the path; the SAME identity's email gets a fresh token", async () => {
  for (const initial of [true, false]) {
    const { deps, calls } = sendHarness();
    const r = await sendTeammateInvitation(deps, { profileId: MATE, actorId: HEAD, initial, requestId: "r1" });
    assert.deepEqual(r, { status: "sent" });
    assert.deepEqual(calls.claim[0], [MATE, "r1", initial]);
    assert.deepEqual(calls.token, ["mate@example.test"]);
    assert.equal(calls.deliver.length, 1);
    assert.equal(calls.deliver[0].mail.to, "mate@example.test");
    assert.match(calls.deliver[0].mail.html, new RegExp(`/invite#token=${TOKEN}`));
    assert.deepEqual(calls.deliver[0].ctx, initial
      ? { kind: "teammate_invitation", source: "automatic", registrationId: REG, actorId: null }
      : { kind: "teammate_invitation", source: "manual", registrationId: REG, actorId: HEAD });
    assert.ok(!JSON.stringify(r).includes(TOKEN) && !JSON.stringify(calls.logs).includes(TOKEN), "token never returned or logged");
  }
});

test("typed delivery outcomes pass through; not-configured and failed are visible", async () => {
  for (const outcome of [{ status: "not_configured" }, { status: "failed", errorClass: "authentication", errorCode: "EAUTH" }] as const) {
    const { deps } = sendHarness({ deliver: async () => outcome });
    const r = await sendTeammateInvitation(deps, { profileId: MATE, actorId: HEAD, initial: false, requestId: "r" });
    assert.deepEqual(r, { status: outcome.status });
  }
  assert.match(inviteSendMessage({ status: "not_configured" }), /isn't set up/);
  assert.match(inviteSendMessage({ status: "failed" }), /couldn't send/i);
});

test("refusals never generate a link or send", async () => {
  const cases: [Record<string, unknown>, string][] = [
    [{ status: "cooldown", retry_after_seconds: 120 }, "cooldown"],
    [{ status: "already_claimed" }, "already_claimed"],
    [{ status: "already_sent" }, "already_sent"],
    [{ status: "replay" }, "replay"],
  ];
  for (const [claim, status] of cases) {
    const { deps, calls } = sendHarness({}, claim);
    const r = await sendTeammateInvitation(deps, { profileId: MATE, actorId: HEAD, initial: false, requestId: "r" });
    assert.equal(r.status, status);
    assert.equal(calls.token.length + calls.deliver.length, 0, status);
  }
  const { deps, calls } = sendHarness({ claim: async () => { throw new Error("FORBIDDEN"); } });
  assert.deepEqual(await sendTeammateInvitation(deps, { profileId: MATE, actorId: HEAD, initial: false, requestId: "r" }), { status: "forbidden" });
  assert.equal(calls.token.length, 0);
  assert.match(inviteSendMessage({ status: "cooldown", retryAfterSeconds: 120 }), /2 min/);
  assert.match(inviteSendMessage({ status: "already_claimed" }), /already set up/);
});

test("link-generation failure is audited as a failed send without a raw provider error", async () => {
  const { deps, calls } = sendHarness({ generateToken: async () => { throw new Error("raw provider text mate@example.test"); } });
  const r = await sendTeammateInvitation(deps, { profileId: MATE, actorId: HEAD, initial: false, requestId: "r" });
  assert.deepEqual(r, { status: "failed" });
  assert.equal(calls.deliver.length, 0);
  assert.deepEqual(calls.audit, [{ kind: "teammate_invitation", source: "manual", registrationId: REG, actorId: HEAD }]);
  assert.ok(!JSON.stringify(calls.logs).includes("mate@example.test"));
});

function provisionHarness(over: Partial<ProvisionDeps> = {}) {
  const calls = { create: 0, state: 0, upload: 0, activate: [] as unknown[], provision: [] as unknown[] };
  let state = { approved: false, hasIdCard: false, participantId: null as string | null };
  const deps: ProvisionDeps = {
    findProfileByEmail: async () => null,
    invitedBy: async () => HEAD,
    createUser: async () => { calls.create++; return { id: MATE }; },
    provision: async (...a) => { calls.provision.push(a); },
    profileState: async () => { calls.state++; return state; },
    uploadIdCard: async () => { calls.upload++; return `${MATE}/card.png`; },
    activate: async (id, path) => { calls.activate.push([id, path]); state = { approved: true, hasIdCard: true, participantId: "W27/E/0100" }; return "W27/E/0100"; },
    log: () => {},
    ...over,
  };
  return { deps, calls, setState: (s: typeof state) => { state = s; } };
}
const input = { headId: HEAD, eventId: EVENT, consent: true, email: "mate@example.test",
  details: { full_name: "Mate", phone: "9876543210", college: "College", course: "BSc", year: "2" } };

test("explicit email_exists is the only duplicate Auth error", () => {
  assert.deepEqual(classifyTeammateAuthError({ code: "email_exists", status: 422 }), { exists: true });
});

test("non-duplicate 422 Auth errors are sanitized failures, never existing accounts", () => {
  const cases = [
    [{ code: "validation_failed", status: 422 }, { status: 422, code: "validation_failed" }],
    [{ status: 422 }, { status: 422 }],
    [{ code: "user_banned", status: 422 }, { status: 422, code: "user_banned" }],
  ] as const;
  for (const [error, diagnostic] of cases) {
    assert.deepEqual(classifyTeammateAuthError(error), {
      exists: false,
      diagnostic: { event: "teammate_auth_create", outcome: "failed", ...diagnostic },
    });
  }
});

test("Auth diagnostics allowlist fields and reject unbounded provider data", () => {
  const classified = classifyTeammateAuthError({
    code: `validation_failed_${"x".repeat(80)}_mate@example.test`,
    status: "422",
    message: "raw provider message for mate@example.test",
    metadata: { email: "mate@example.test", token: "secret" },
    stack: "private stack",
  });
  assert.deepEqual(classified, {
    exists: false,
    diagnostic: { event: "teammate_auth_create", outcome: "failed" },
  });
  assert.deepEqual(Object.keys(classified.diagnostic).sort(), ["event", "outcome"]);
  assert.doesNotMatch(JSON.stringify(classified), /mate@example\.test|raw provider|metadata|private stack|secret/);
});

test("server Auth wiring uses the classifier and has no broad 422 duplicate fallback", () => {
  const src = read("lib/teammates/server.ts");
  assert.match(src, /classifyTeammateAuthError\(error\)/);
  assert.match(src, /console\.info\("teammate_invitation", classified\.diagnostic\)/);
  assert.doesNotMatch(src, /status\s*===\s*422/);
  assert.doesNotMatch(src, /message[^\n]*(email_exists|already|exist)/i);
});

test("new email: real identity, invitation, ID card and existing activation", async () => {
  const { deps, calls } = provisionHarness();
  const r = await provisionTeammate(deps, input);
  assert.deepEqual(r, { ok: true, profileId: MATE, participantId: "W27/E/0100" });
  assert.equal(calls.create, 1);
  assert.deepEqual(calls.provision, [[MATE, HEAD, EVENT, true]]);
  assert.deepEqual(calls.activate, [[MATE, `${MATE}/card.png`]]);
  const src = read("lib/teammates/server.ts");
  assert.match(src, /auth\.admin\.createUser\(\{/);
  assert.match(src, /email_confirm: true/);
  assert.match(src, /app_metadata: \{ wd_invited_by: headId \}/);
  assert.doesNotMatch(src, /createUser\(\{[\s\S]*?\n\s+password\s*[:,]/, "the app never chooses or shares the teammate's password");
  assert.doesNotMatch(src, /\.inviteUserByEmail\(/, "invite API cannot resend an existing user");
  assert.match(src, /generateLink\(\{ type: "recovery", email \}\)/);
  assert.match(src, /hashed_token/);
  assert.doesNotMatch(src, /action_link|email_otp/, "Supabase-hosted link/OTP never used or stored");
});

test("Auth creation failure is generic, retryable, and stops every downstream mutation", async () => {
  const h = provisionHarness({ createUser: async () => { h.calls.create++; throw new Error("raw provider mate@example.test"); } });
  const result = await provisionTeammate(h.deps, input);
  assert.deepEqual(result, {
    ok: false,
    code: "AUTH_FAILED",
    retryable: true,
    error: "We couldn't create your teammate's account. Try again.",
  });
  assert.deepEqual(h.calls, { create: 1, state: 0, upload: 0, activate: [], provision: [] });
  assert.doesNotMatch(JSON.stringify(result), /mate@example\.test|raw provider/);
});

test("existing account is never duplicated: refuse with participant-ID guidance", async () => {
  const { deps, calls } = provisionHarness({ findProfileByEmail: async () => ({ id: MATE }), invitedBy: async () => null });
  const r = await provisionTeammate(deps, input);
  assert.equal(r.ok, false);
  assert.equal(!r.ok && r.code, "EXISTING_ACCOUNT");
  assert.match(!r.ok ? r.error : "", /participant ID/);
  assert.equal(calls.create + calls.upload + calls.provision.length, 0);
  // created concurrently by someone else: Auth refuses the duplicate
  const race = provisionHarness({ createUser: async () => ({ exists: true }) });
  const rr = await provisionTeammate(race.deps, input);
  assert.equal(!rr.ok && rr.code, "EXISTING_ACCOUNT");
  // invited by ANOTHER head: same refusal (no enumeration of who invited)
  const other = provisionHarness({ findProfileByEmail: async () => ({ id: MATE }), invitedBy: async () => "someone-else" });
  const ro = await provisionTeammate(other.deps, input);
  assert.equal(!ro.ok && ro.code, "EXISTING_ACCOUNT");
  assert.equal(!ro.ok && !r.ok && ro.error, !r.ok && r.error);
});

test("partial failures are explicit and a retry resumes the same identity", async () => {
  // storage fails after the identity + invitation exist
  let failUpload = true;
  const h = provisionHarness({ uploadIdCard: async () => { if (failUpload) throw new Error("storage"); return `${MATE}/card.png`; } });
  const first = await provisionTeammate(h.deps, input);
  assert.equal(!first.ok && first.code, "STORAGE_FAILED");
  assert.equal(!first.ok && first.retryable, true);
  failUpload = false;
  h.deps.findProfileByEmail = async () => ({ id: MATE });
  const second = await provisionTeammate(h.deps, input);
  assert.deepEqual(second, { ok: true, profileId: MATE, participantId: "W27/E/0100" });
  assert.equal(h.calls.create, 1, "no second Auth user");
  // activation (DB) failure, card already attached -> retry activates without re-upload
  const a = provisionHarness({ activate: async () => { throw new Error("db"); } });
  assert.equal((await provisionTeammate(a.deps, input) as { code?: string }).code, "ACTIVATION_FAILED");
  // invitation RPC failure is retryable; DB refusals are not
  const p = provisionHarness({ provision: async () => { throw new Error("connection reset"); } });
  assert.deepEqual(await provisionTeammate(p.deps, input), { ok: false, code: "DB_FAILED", retryable: true, error: "We couldn't finish adding your teammate. Try again — their details are kept." });
  const banned = provisionHarness({ provision: async () => { throw new Error("ACCOUNT_BANNED"); } });
  assert.equal((await provisionTeammate(banned.deps, input) as { code?: string }).code, "ACCOUNT_BANNED");
  const offline = provisionHarness({ provision: async () => { throw new Error("EVENT_NOT_ONLINE_TEAM"); } });
  assert.equal((await provisionTeammate(offline.deps, input) as { code?: string }).code, "EVENT_NOT_ONLINE_TEAM");
  const auth = provisionHarness({ createUser: async () => { throw new Error("raw auth"); } });
  assert.deepEqual(await provisionTeammate(auth.deps, input), { ok: false, code: "AUTH_FAILED", retryable: true, error: "We couldn't create your teammate's account. Try again." });
  // already active (resumed) -> nothing re-uploaded or re-activated
  const done = provisionHarness({ findProfileByEmail: async () => ({ id: MATE }) });
  done.setState({ approved: true, hasIdCard: true, participantId: "W27/E/0100" });
  assert.deepEqual(await provisionTeammate(done.deps, input), { ok: true, profileId: MATE, participantId: "W27/E/0100" });
  assert.equal(done.calls.upload + done.calls.activate.length + done.calls.create, 0);
  assert.equal(done.calls.provision.length, 1, "the database re-checks ownership/claim on resume");
});

test("same-head orphan resumes without a second createUser; a different head is refused", async () => {
  const sameHead = provisionHarness({
    findProfileByEmail: async () => ({ id: MATE }),
    invitedBy: async () => HEAD,
  });
  assert.deepEqual(await provisionTeammate(sameHead.deps, input), {
    ok: true,
    profileId: MATE,
    participantId: "W27/E/0100",
  });
  assert.equal(sameHead.calls.create, 0, "resume reuses the existing Auth identity");
  assert.deepEqual(sameHead.calls.provision, [[MATE, HEAD, EVENT, true]], "the database validates and creates/resumes the invitation");

  const differentHead = provisionHarness({
    findProfileByEmail: async () => ({ id: MATE }),
    invitedBy: async () => "99999999-9999-4999-8999-999999999999",
  });
  const result = await provisionTeammate(differentHead.deps, input);
  assert.equal(!result.ok && result.code, "EXISTING_ACCOUNT");
  assert.equal(differentHead.calls.create + differentHead.calls.provision.length, 0);
});

test("runtime invitation code has no teammate_has_password dependency", () => {
  for (const file of [
    "lib/teammates/invitation.ts",
    "lib/teammates/server.ts",
    "lib/actions/teammate-invite.ts",
    "lib/actions/auth.ts",
  ]) {
    assert.doesNotMatch(read(file), /teammate_has_password/, file);
  }
});

test("server wiring: online gate, consent, card checks, initial invite after the team RPC, visible resend", () => {
  const action = read("lib/actions/teammates.ts");
  assert.match(action, /^"use server";/);
  assert.match(action, /teammate_consent/);
  assert.match(action, /ID_CARD_ACCEPTED_TYPES/);
  assert.match(action, /ID_CARD_MAX_BYTES/);
  assert.match(action, /is_online/);
  assert.match(action, /randomUUID\(\)/);
  assert.doesNotMatch(action, /console\.(log|info|error)\([^)]*(token|link|email)/i);
  const reg = read("lib/actions/registration.ts");
  assert.equal((reg.match(/await sendInitialInvitations\(/g) ?? []).length, 2, "register + edit both send initial invites");
  const panel = read("components/payment/team-panel.tsx");
  assert.match(panel, /ResendInvitationButton/);
  const adminUser = read("app/admin/users/[id]/page.tsx");
  assert.match(adminUser, /ResendInvitationButton/);
  const builder = read("components/events/team-builder.tsx");
  assert.match(builder, /NewTeammateForm/);
  assert.match(read("components/events/new-teammate-form.tsx"), /name="teammate_consent"/);
  assert.match(read("components/events/new-teammate-form.tsx"), /name="id_card"/);
});

test("acceptance flow: fragment token, one-time verify, session rotation, chosen password", () => {
  const accept = read("lib/actions/teammate-invite.ts");
  assert.match(accept, /signOut\(\{ scope: "local" \}\)[\s\S]*verifyOtp\(\{ type: "recovery", token_hash: token \}\)/, "drop any old session before verifying");
  assert.match(accept, /updateUser\(\{ password/);
  assert.match(accept, /complete_my_teammate_invitation/);
  assert.match(accept, /signOut\(\{ scope: "others" \}\)/);
  assert.match(accept, /redirect\("\/dashboard\?welcome=1"\)/);
  assert.doesNotMatch(accept, /searchParams|next=|redirectTo/, "no caller-controlled redirect");
  const page = read("components/auth/invite-accept.tsx");
  assert.match(page, /window\.location\.hash/);
  assert.match(page, /history\.replaceState/);
  assert.match(page, /expired or was already used/);
});

test("all three successful password paths record the invitation claim", () => {
  const accept = read("lib/actions/teammate-invite.ts");
  assert.match(
    accept,
    /updateUser\(\{ password[\s\S]*complete_my_teammate_invitation/,
    "invitation password setup records claimed_at",
  );
  const auth = read("lib/actions/auth.ts");
  assert.match(
    auth,
    /signInWithPassword\(parsed\.data\)[\s\S]*complete_my_teammate_invitation/,
    "ordinary password sign-in records claimed_at",
  );
  assert.match(
    auth,
    /updateUser\(\{[\s\S]*password: parsed\.data\.password[\s\S]*complete_my_teammate_invitation/,
    "password reset/update records claimed_at",
  );
});

test("no raw token or action link is persisted or logged anywhere in app source", () => {
  const files: string[] = [];
  const walk = (d: string) => {
    for (const f of readdirSync(ROOT + d)) {
      const p = `${d}/${f}`;
      if (statSync(ROOT + p).isDirectory()) { if (!/node_modules|\.next/.test(p)) walk(p); }
      else if (/\.(ts|tsx)$/.test(f) && !f.endsWith(".test.ts")) files.push(p);
    }
  };
  for (const d of ["app", "lib", "components"]) walk(d);
  for (const f of files) {
    const s = read(f);
    assert.doesNotMatch(s, /action_link/, f);
    if (/hashed_token|token_hash/.test(s)) {
      assert.doesNotMatch(s, /\.(insert|upsert|update)\([^)]*token/i, `${f} stores a token`);
      assert.doesNotMatch(s, /console\.\w+\([^)]*token/i, `${f} logs a token`);
    }
  }
});
