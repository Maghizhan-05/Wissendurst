/**
 * Which roster control a team head sees on the payment page. Pure; mirrors
 * public.team_roster_editable (0030) and team_roster_reopenable (0039). The
 * database re-checks both under the event lock (including UTR claims and
 * every teammate's state).
 */
export type TeamRosterMode = "editable" | "reopen" | "locked";

export interface RosterCandidate {
  team_id: string | null;
  is_team_head: boolean;
  registration_status: string;
  payment_status: string;
  payment_screenshot: string | null;
  transaction_id: string | null;
  duplicate_of: string | null;
}

export function teamRosterMode(r: RosterCandidate, holdUntil: Date | null): TeamRosterMode | null {
  if (!r.team_id || !r.is_team_head) return null;
  // A rejected team holds no seat; its rejected evidence is history only.
  if (r.registration_status === "rejected" && r.payment_status === "rejected") return "reopen";
  const hasEvidence = Boolean(r.payment_screenshot || r.transaction_id || r.duplicate_of);
  if (r.registration_status === "pending" && r.payment_status === "unpaid" && !hasEvidence && holdUntil) {
    return "editable";
  }
  return "locked";
}
