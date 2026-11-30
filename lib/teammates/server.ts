import "server-only";
import { randomUUID } from "node:crypto";
import { createAdminClient } from "@/lib/supabase/admin";
import { createClient } from "@/lib/supabase/server";
import { BUCKETS } from "@/lib/constants";
import { siteUrl } from "@/lib/utils";
import { deliverLogged, auditNotificationFailure } from "@/lib/email/audit";
import { teammateInvitationEmail } from "@/lib/email/templates";
import { classifyTeammateAuthError } from "./auth-error";
import {
  provisionTeammate,
  sendTeammateInvitation,
  type InviteSendResult,
  type ProvisionResult,
  type TeammateDetails,
} from "./invitation";

/**
 * Server bindings for online-event teammate invitations (0040). Supabase
 * Admin API calls use the service role and never leave the server. The
 * official SDK behaviour this relies on (auth-js 2.x): `admin.createUser`
 * never sends email; `admin.inviteUserByEmail` refuses an existing user, so
 * it cannot resend; `admin.generateLink({ type: "recovery" })` returns a
 * fresh one-time hashed token for an EXISTING identity without sending
 * anything. The token is verified by /invite with `verifyOtp`.
 */

const ID_CARD_EXT: Record<string, string> = { "image/png": "png", "image/jpeg": "jpg", "image/webp": "webp" };

export async function provisionNewTeammate(args: {
  headId: string;
  eventId: string;
  consent: boolean;
  email: string;
  details: TeammateDetails;
  idCard: File;
}): Promise<ProvisionResult> {
  const admin = createAdminClient();
  return provisionTeammate(
    {
      findProfileByEmail: async (email) => {
        const { data, error } = await admin.from("profiles").select("id").eq("email", email).maybeSingle();
        if (error) throw new Error("LOOKUP_FAILED");
        return (data as { id: string } | null) ?? null;
      },
      invitedBy: async (profileId) => {
        const { data, error } = await admin.auth.admin.getUserById(profileId);
        if (error || !data.user) return null;
        const v = (data.user.app_metadata as Record<string, unknown> | undefined)?.wd_invited_by;
        return typeof v === "string" ? v : null;
      },
      createUser: async ({ email, details, headId }) => {
        // No caller-supplied password: the teammate chooses their own via the invitation.
        // Supabase may store an internal generated password; claimed_at, not that
        // Auth column, records whether the teammate completed account setup.
        const { data, error } = await admin.auth.admin.createUser({
          email,
          email_confirm: true,
          user_metadata: details,
          app_metadata: { wd_invited_by: headId },
        });
        if (error) {
          const classified = classifyTeammateAuthError(error);
          if (classified.exists) return { exists: true };
          console.info("teammate_invitation", classified.diagnostic);
          throw new Error("AUTH_FAILED");
        }
        return { id: data.user.id };
      },
      provision: async (profileId, headId, eventId, consent) => {
        const { error } = await admin.rpc("server_provision_teammate_invitation", {
          p_profile_id: profileId,
          p_head_id: headId,
          p_event_id: eventId,
          p_consent: consent,
        });
        if (error) throw new Error(error.message);
      },
      profileState: async (profileId) => {
        const { data, error } = await admin
          .from("profiles")
          .select("approval_status, id_card_path, participant_id")
          .eq("id", profileId)
          .maybeSingle();
        if (error || !data) throw new Error("PROFILE_NOT_FOUND");
        const p = data as { approval_status: string; id_card_path: string | null; participant_id: string | null };
        return { approved: p.approval_status === "approved", hasIdCard: Boolean(p.id_card_path), participantId: p.participant_id };
      },
      uploadIdCard: async (profileId) => {
        const path = `${profileId}/${Date.now()}.${ID_CARD_EXT[args.idCard.type] ?? "png"}`;
        const { error } = await admin.storage
          .from(BUCKETS.idCards)
          .upload(path, Buffer.from(await args.idCard.arrayBuffer()), { contentType: args.idCard.type, upsert: false });
        if (error) throw new Error("STORAGE_FAILED");
        return path;
      },
      activate: async (profileId, idCardPath) => {
        const { data, error } = await admin.rpc("server_complete_signup", {
          p_profile_id: profileId,
          p_id_card_path: idCardPath,
        });
        if (error) throw new Error("ACTIVATION_FAILED");
        return (data as { participant_id: string | null } | null)?.participant_id ?? null;
      },
      log: (entry) => console.info("teammate_invitation", entry),
    },
    { headId: args.headId, eventId: args.eventId, consent: args.consent, email: args.email, details: args.details },
  );
}

/** The one delivery path for the initial invitation and every resend. */
export async function deliverTeammateInvitation(args: {
  profileId: string;
  actorId: string;
  initial: boolean;
  requestId?: string;
}): Promise<InviteSendResult> {
  const supabase = await createClient();
  const admin = createAdminClient();
  return sendTeammateInvitation(
    {
      claim: async (profileId, requestId, initial) => {
        const { data, error } = await supabase.rpc("claim_teammate_invitation_send", {
          p_profile_id: profileId,
          p_request_id: requestId,
          p_initial: initial,
        });
        if (error) throw new Error(error.message);
        return (data ?? {}) as Record<string, unknown>;
      },
      recipient: async (profileId) => {
        const { data: p } = await admin
          .from("profiles")
          .select("email, full_name, participant_id")
          .eq("id", profileId)
          .maybeSingle();
        const profile = p as { email: string | null; full_name: string | null; participant_id: string | null } | null;
        if (!profile?.email) return null;
        const { data: inv } = await admin
          .from("teammate_invitations")
          .select("event_id, invited_by")
          .eq("profile_id", profileId)
          .maybeSingle();
        const i = inv as { event_id: string; invited_by: string } | null;
        const [{ data: ev }, { data: head }] = await Promise.all([
          admin.from("events").select("title").eq("id", i?.event_id ?? "").maybeSingle(),
          admin.from("profiles").select("full_name").eq("id", i?.invited_by ?? "").maybeSingle(),
        ]);
        return {
          email: profile.email,
          fullName: profile.full_name ?? "",
          participantId: profile.participant_id,
          eventTitle: (ev as { title: string } | null)?.title ?? null,
          headName: (head as { full_name: string } | null)?.full_name ?? null,
        };
      },
      generateToken: async (email) => {
        const { data, error } = await admin.auth.admin.generateLink({ type: "recovery", email });
        if (error) return null;
        return data.properties?.hashed_token ?? null;
      },
      compose: (r, link) => teammateInvitationEmail(r, link),
      deliver: (context, mail) => deliverLogged(context, mail),
      auditFailure: (context) => auditNotificationFailure(context),
      origin: () => siteUrl("/"),
      log: (entry) => console.info("teammate_invitation", entry),
    },
    { profileId: args.profileId, actorId: args.actorId, initial: args.initial, requestId: args.requestId ?? randomUUID() },
  );
}

/**
 * After a team RPC succeeds: send the first invitation to every member the
 * caller may manage who has never been sent one. Best effort, never throws.
 */
export async function sendInitialInvitations(memberIds: string[], actorId: string): Promise<void> {
  if (memberIds.length === 0) return;
  try {
    const supabase = await createClient();
    const { data } = await supabase.rpc("teammate_invitation_status", { p_profile_ids: memberIds });
    const pending = ((data ?? []) as { profile_id: string; claimed: boolean; last_sent_at: string | null }[]).filter(
      (r) => !r.claimed && !r.last_sent_at,
    );
    for (const r of pending) {
      await deliverTeammateInvitation({ profileId: r.profile_id, actorId, initial: true });
    }
  } catch {
    console.info("teammate_invitation", { event: "initial_send", outcome: "error" });
  }
}
