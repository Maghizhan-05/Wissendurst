/**
 * Online-event teammate invitations (0040). Pure and dependency-injected so
 * the provisioning path and the ONE link-generation/delivery path used by the
 * initial invite and every resend are unit-tested without Supabase or SMTP.
 *
 * Security notes
 * - The one-time token is a Supabase Admin `generateLink({ type: "recovery" })`
 *   hashed token for the teammate's existing identity. It is generated per
 *   send, placed only in the URL fragment of an app-owned link (fragments are
 *   never sent to servers or written to access logs), emailed, and never
 *   stored, returned or logged.
 * - The database authorizes every send (head of the teammate's current team or
 *   a Users-scope admin), enforces the cooldown/idempotency and refuses
 *   claimed identities; this module only reacts to its answer.
 */
import type { DeliveryOutcome } from "../email/delivery.ts";

export const INVITE_TOKEN_PATTERN = /^[A-Za-z0-9_-]{32,256}$/;

/** App-owned acceptance link; the token travels only in the fragment. */
export function invitationLink(origin: string, token: string): string {
  if (!INVITE_TOKEN_PATTERN.test(token)) throw new Error("INVALID_TOKEN");
  return `${new URL(origin).origin}/invite#token=${token}`;
}

/** Reads the token from `location.hash`; anything else in the fragment is ignored. */
export function parseInviteFragment(hash: string): string | null {
  const params = new URLSearchParams(hash.replace(/^#/, ""));
  const token = params.get("token");
  return token && INVITE_TOKEN_PATTERN.test(token) ? token : null;
}

// ── delivery (initial + resend) ─────────────────────────────────────────────

export type InviteDeliveryContext = {
  kind: "teammate_invitation";
  source: "automatic" | "manual";
  registrationId: string | null;
  actorId: string | null;
};
export type InviteRecipient = {
  email: string;
  fullName: string;
  participantId: string | null;
  eventTitle: string | null;
  headName: string | null;
};
export type InviteSendResult =
  | { status: "sent" }
  | { status: "not_configured" }
  | { status: "failed" }
  | { status: "cooldown"; retryAfterSeconds: number }
  | { status: "already_sent" }
  | { status: "already_claimed" }
  | { status: "replay" }
  | { status: "forbidden" }
  | { status: "error" };

export interface InviteSendDeps {
  /** claim_teammate_invitation_send as the signed-in caller (throws on refusal). */
  claim(profileId: string, requestId: string, initial: boolean): Promise<Record<string, unknown>>;
  recipient(profileId: string): Promise<InviteRecipient | null>;
  /** Fresh one-time hashed token for the existing identity's email. */
  generateToken(email: string): Promise<string | null>;
  compose(recipient: InviteRecipient, link: string): { subject: string; html: string };
  deliver(context: InviteDeliveryContext, mail: { to: string; subject: string; html: string }): Promise<DeliveryOutcome>;
  auditFailure(context: InviteDeliveryContext): Promise<void>;
  origin(): string;
  log(entry: Record<string, unknown>): void;
}

const REFUSALS = ["FORBIDDEN", "INVITATION_NOT_FOUND", "NOT_AVAILABLE", "ACCOUNT_BANNED", "AUTH_REQUIRED", "REQUEST_CONFLICT"];

export async function sendTeammateInvitation(
  deps: InviteSendDeps,
  args: { profileId: string; actorId: string; initial: boolean; requestId: string },
): Promise<InviteSendResult> {
  let claim: Record<string, unknown>;
  try {
    claim = await deps.claim(args.profileId, args.requestId, args.initial);
  } catch (e) {
    const msg = e instanceof Error ? e.message : "";
    const code = REFUSALS.find((c) => msg.includes(c));
    deps.log({ event: "teammate_invitation_claim", outcome: code ?? "error" });
    return code ? { status: "forbidden" } : { status: "error" };
  }
  const status = String(claim.status ?? "");
  if (status === "cooldown") {
    return { status: "cooldown", retryAfterSeconds: Math.max(1, Number(claim.retry_after_seconds) || 1) };
  }
  if (status === "already_sent" || status === "already_claimed" || status === "replay") return { status };
  if (status !== "claimed") return { status: "error" };

  const context: InviteDeliveryContext = {
    kind: "teammate_invitation",
    source: args.initial ? "automatic" : "manual",
    registrationId: typeof claim.registration_id === "string" ? claim.registration_id : null,
    actorId: args.initial ? null : args.actorId,
  };
  const recipient = await deps.recipient(args.profileId).catch(() => null);
  let token: string | null = null;
  if (recipient) token = await deps.generateToken(recipient.email).catch(() => null);
  if (!recipient || !token || !INVITE_TOKEN_PATTERN.test(token)) {
    deps.log({ event: "teammate_invitation_link", outcome: "failed" });
    await deps.auditFailure(context).catch(() => {});
    return { status: "failed" };
  }
  const mail = deps.compose(recipient, invitationLink(deps.origin(), token));
  const outcome = await deps.deliver(context, { to: recipient.email, ...mail });
  return { status: outcome.status };
}

export function inviteSendMessage(r: InviteSendResult | { status: string; retryAfterSeconds?: number }): string {
  switch (r.status) {
    case "sent":
      return "Invitation sent. Ask your teammate to check their inbox (and spam folder).";
    case "not_configured":
      return "Email isn't set up on this site yet, so the invitation wasn't sent. Please contact the organizers.";
    case "failed":
      return "We couldn't send the invitation right now. Try again in a few minutes.";
    case "cooldown": {
      const mins = Math.max(1, Math.ceil(("retryAfterSeconds" in r ? r.retryAfterSeconds ?? 60 : 60) / 60));
      return `An invitation was sent recently. You can resend it in about ${mins} min.`;
    }
    case "already_sent":
      return "An invitation was already sent. Use Resend invitation if they didn't get it.";
    case "already_claimed":
      return "Your teammate has already set up their account.";
    case "replay":
      return "That invitation request was already handled.";
    case "forbidden":
      return "You can't send an invitation for this teammate.";
    default:
      return "Something went wrong. Please try again.";
  }
}

// ── provisioning (new email) ────────────────────────────────────────────────

export type TeammateDetails = { full_name: string; phone: string; college: string; course: string; year: string };
export interface ProvisionDeps {
  findProfileByEmail(email: string): Promise<{ id: string } | null>;
  /** Auth app_metadata.wd_invited_by of an identity (null if none). */
  invitedBy(profileId: string): Promise<string | null>;
  /** Admin createUser without a caller-supplied password; `{ exists: true }` if Auth already has the email. */
  createUser(args: { email: string; details: TeammateDetails; headId: string }): Promise<{ id: string } | { exists: true }>;
  /** server_provision_teammate_invitation (throws the database code). */
  provision(profileId: string, headId: string, eventId: string, consent: boolean): Promise<void>;
  profileState(profileId: string): Promise<{ approved: boolean; hasIdCard: boolean; participantId: string | null }>;
  uploadIdCard(profileId: string): Promise<string>;
  /** server_complete_signup → participant ID. */
  activate(profileId: string, idCardPath: string): Promise<string | null>;
  log(entry: Record<string, unknown>): void;
}
export type ProvisionResult =
  | { ok: true; profileId: string; participantId: string }
  | { ok: false; code: string; retryable: boolean; error: string };

const EXISTING =
  "This email can't be used for a new teammate account. If your teammate already has a Wissendurst account, add them with their participant ID.";
const FAIL = (code: string, retryable: boolean, error: string): ProvisionResult => ({ ok: false, code, retryable, error });
const DB_REFUSALS: Record<string, string> = {
  NOT_INVITABLE: EXISTING,
  EVENT_NOT_ONLINE_TEAM: "New teammates can only be invited for online team events.",
  CONSENT_REQUIRED: "Confirm that your teammate agreed and their details are accurate.",
  ACCOUNT_BANNED: "Your account is suspended. Contact the organizers.",
  HEAD_NOT_ACTIVE: "Finish your own profile before inviting teammates.",
};

export async function provisionTeammate(
  deps: ProvisionDeps,
  input: { headId: string; eventId: string; consent: boolean; email: string; details: TeammateDetails },
): Promise<ProvisionResult> {
  let profileId: string;
  try {
    const existing = await deps.findProfileByEmail(input.email);
    if (existing) {
      // Only this head's own unclaimed invitee is resumed (the DB re-checks).
      if ((await deps.invitedBy(existing.id)) !== input.headId) return FAIL("EXISTING_ACCOUNT", false, EXISTING);
      profileId = existing.id;
    } else {
      const created = await deps.createUser({ email: input.email, details: input.details, headId: input.headId });
      if ("exists" in created) return FAIL("EXISTING_ACCOUNT", false, EXISTING);
      profileId = created.id;
    }
  } catch {
    deps.log({ event: "teammate_provision", step: "auth", outcome: "failed" });
    return FAIL("AUTH_FAILED", true, "We couldn't create your teammate's account. Try again.");
  }

  try {
    await deps.provision(profileId, input.headId, input.eventId, input.consent);
  } catch (e) {
    const msg = e instanceof Error ? e.message : "";
    const code = Object.keys(DB_REFUSALS).find((c) => msg.includes(c));
    if (code) return FAIL(code === "NOT_INVITABLE" ? "EXISTING_ACCOUNT" : code, false, DB_REFUSALS[code]);
    deps.log({ event: "teammate_provision", step: "invitation", outcome: "failed" });
    return FAIL("DB_FAILED", true, "We couldn't finish adding your teammate. Try again — their details are kept.");
  }

  let state = await deps.profileState(profileId).catch(() => null);
  if (!state) return FAIL("DB_FAILED", true, "We couldn't finish adding your teammate. Try again — their details are kept.");
  if (!state.approved) {
    let path = "";
    if (!state.hasIdCard) {
      try {
        path = await deps.uploadIdCard(profileId);
      } catch {
        deps.log({ event: "teammate_provision", step: "id_card", outcome: "failed" });
        return FAIL("STORAGE_FAILED", true, "Your teammate's ID card didn't upload. Try again — their account is kept.");
      }
    }
    try {
      const participantId = await deps.activate(profileId, path);
      state = { approved: true, hasIdCard: true, participantId };
    } catch {
      deps.log({ event: "teammate_provision", step: "activation", outcome: "failed" });
      return FAIL("ACTIVATION_FAILED", true, "We couldn't activate your teammate's profile. Try again — nothing is lost.");
    }
  }
  if (!state.participantId) return FAIL("ACTIVATION_FAILED", true, "We couldn't activate your teammate's profile. Try again — nothing is lost.");
  return { ok: true, profileId, participantId: state.participantId };
}
