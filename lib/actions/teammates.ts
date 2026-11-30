"use server";

import { randomUUID } from "node:crypto";
import { revalidatePath } from "next/cache";
import { createClient } from "@/lib/supabase/server";
import { ID_CARD_ACCEPTED_TYPES, ID_CARD_MAX_BYTES } from "@/lib/constants";
import { signupSchema } from "@/lib/validation/auth";
import { lookupTeamMember, type MemberLookup } from "@/lib/actions/registration";
import { deliverTeammateInvitation, provisionNewTeammate } from "@/lib/teammates/server";
import { inviteSendMessage, type InviteSendResult } from "@/lib/teammates/invitation";

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const teammateSchema = signupSchema.omit({ password: true });

/**
 * Online + team events (0040): the signed-in head enters a teammate who has
 * no account yet with the SAME details sign-up requires (including the
 * college ID card) and confirms the teammate agreed. The server creates the
 * real identity without choosing a password for them, activates it and hands
 * back a team member;
 * the head then submits the team as usual. An existing email is never
 * duplicated — the head is told to add them by participant ID.
 */
export async function inviteNewTeammate(formData: FormData): Promise<MemberLookup & { retryable?: boolean }> {
  const supabase = await createClient();
  const {
    data: { user },
  } = await supabase.auth.getUser();
  if (!user) return { ok: false, error: "Please sign in." };

  const eventId = String(formData.get("event_id") ?? "");
  const headRegistrationId = String(formData.get("head_registration_id") ?? "") || undefined;
  if (!UUID.test(eventId)) return { ok: false, error: "Missing event." };
  const { data: ev } = await supabase
    .from("events")
    .select("is_online, team_enabled")
    .eq("id", eventId)
    .maybeSingle();
  const event = ev as { is_online: boolean; team_enabled: boolean } | null;
  if (!event?.is_online || !event.team_enabled) {
    return { ok: false, error: "New teammates can only be invited for online team events." };
  }

  const parsed = teammateSchema.safeParse({
    full_name: formData.get("full_name"),
    email: formData.get("email"),
    phone: formData.get("phone"),
    college: formData.get("college"),
    course: formData.get("course"),
    year: formData.get("year"),
  });
  if (!parsed.success) {
    const first = Object.values(parsed.error.flatten().fieldErrors).flat()[0];
    return { ok: false, error: first ?? "Check your teammate's details." };
  }
  if (formData.get("teammate_consent") !== "on") {
    return { ok: false, error: "Confirm that your teammate agreed and their details are accurate." };
  }
  const idCard = formData.get("id_card");
  if (!(idCard instanceof File) || idCard.size === 0) {
    return { ok: false, error: "Upload a photo of your teammate's college ID card." };
  }
  if (!ID_CARD_ACCEPTED_TYPES.includes(idCard.type as never)) {
    return { ok: false, error: "ID card must be a PNG, JPG or WebP image." };
  }
  if (idCard.size > ID_CARD_MAX_BYTES) return { ok: false, error: "ID card image is too large (max 5 MB)." };

  const { email, ...details } = parsed.data;
  const result = await provisionNewTeammate({ headId: user.id, eventId, consent: true, email, details, idCard });
  if (!result.ok) return { ok: false, error: result.error, retryable: result.retryable };

  // Same team-add checks as adding an existing participant.
  return lookupTeamMember(result.participantId, eventId, headRegistrationId);
}

export type ResendResult = { ok: boolean; status: InviteSendResult["status"]; message: string };

/** Head of the teammate's current team, or a Users-scope admin (the database decides). */
export async function resendTeammateInvitation(profileId: string): Promise<ResendResult> {
  const supabase = await createClient();
  const {
    data: { user },
  } = await supabase.auth.getUser();
  if (!user) return { ok: false, status: "forbidden", message: inviteSendMessage({ status: "forbidden" }) };
  if (!UUID.test(profileId)) return { ok: false, status: "forbidden", message: inviteSendMessage({ status: "forbidden" }) };

  const result = await deliverTeammateInvitation({ profileId, actorId: user.id, initial: false, requestId: randomUUID() });
  revalidatePath("/dashboard/payment/[id]", "page");
  revalidatePath(`/admin/users/${profileId}`);
  return { ok: result.status === "sent", status: result.status, message: inviteSendMessage(result) };
}
