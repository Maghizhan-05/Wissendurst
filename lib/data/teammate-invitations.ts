import "server-only";
import { createClient } from "@/lib/supabase/server";

export type InvitationState = { claimed: boolean; nextAllowedAt: string | null; coolingDown: boolean };

/**
 * Invitation state (0040) for the given profiles that the signed-in caller
 * may manage — the head of their current team or a Users-scope admin. The
 * database filters; no emails or links are returned.
 */
export async function getTeammateInvitations(profileIds: string[]): Promise<Record<string, InvitationState>> {
  if (profileIds.length === 0) return {};
  const supabase = await createClient();
  const { data, error } = await supabase.rpc("teammate_invitation_status", { p_profile_ids: profileIds });
  if (error) return {};
  const out: Record<string, InvitationState> = {};
  for (const r of (data ?? []) as { profile_id: string; claimed: boolean; next_allowed_at: string | null }[]) {
    out[r.profile_id] = {
      claimed: r.claimed,
      nextAllowedAt: r.next_allowed_at,
      coolingDown: r.next_allowed_at ? new Date(r.next_allowed_at).getTime() > Date.now() : false,
    };
  }
  return out;
}
