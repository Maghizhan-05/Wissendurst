import "server-only";
import { createClient } from "@/lib/supabase/server";
import { createAdminClient } from "@/lib/supabase/admin";
import { queryError } from "@/lib/supabase/query-error";
import { fetchAllRows } from "@/lib/data/paged";
import { countRegistrationUnits, type UnitRow } from "@/lib/registration-groups";
import type { PriceWindow } from "@/lib/events/price-windows";
import type {
  EventOfferRow,
  EventRow,
  ProfileBanEventRow,
  ProfileBanRow,
  ProfileRow,
  RegistrationRow,
  RegistrationWithEventAndProfile,
} from "@/types/database";

async function countProfiles(): Promise<number> {
  const supabase = await createClient();
  const { count: c } = await supabase
    .from("profiles")
    .select("*", { count: "exact", head: true });
  return c ?? 0;
}

export interface AdminStats {
  users: number;
  /** Confirmed registration units (solo = 1, whole team = 1; D-022). */
  registrations: number;
  /** Registration units whose payment is verified. */
  verified: number;
  /** Registration units whose payment is under review. */
  underReview: number;
  /** Registration units flagged as duplicate transactions. */
  duplicates: number;
  /** Event revenue: verified event-registration payments only. */
  revenuePaise: number;
  /**
   * General Registration collected (D-036): verified General Registration
   * payments only — an eligibility fee, never part of event revenue.
   */
  generalRegistrationCollectedPaise: number;
  /** Confirmed registration units per event. */
  perEvent: { title: string; count: number }[];
}

type StatRow = UnitRow & {
  registration_status: string;
  payment_status: string;
  event: { title: string } | { title: string }[] | null;
};

/**
 * Overview figures. Registration figures count registration units with the
 * shared helper (countRegistrationUnits — same team classification as
 * groupRegistrations). Read with the service role after the caller checked a
 * global admin: team sizes are needed to classify units, and content- or
 * signups-only admins can't read teams under RLS. Only counts leave here.
 */
export async function getAdminStats(): Promise<AdminStats> {
  const supabase = await createClient();
  const admin = createAdminClient();

  const [users, rows, grRows] = await Promise.all([
    countProfiles(),
    fetchAllRows<StatRow>("admin stats registrations", (from, to) =>
      admin
        .from("registrations")
        .select(
          "id, team_id, registration_status, payment_status, team:teams!team_id(member_count), event:events!registrations_event_id_fkey(title)",
        )
        .order("id", { ascending: true })
        .range(from, to),
    ),
    fetchAllRows<{ amount: number }>("admin stats general registrations", (from, to) =>
      admin
        .from("general_registrations")
        .select("amount")
        .eq("status", "verified")
        .order("id", { ascending: true })
        .range(from, to),
    ),
  ]);

  // Confirmed registrations only — pending payment intents aren't totals.
  const confirmed = rows.filter((r) => r.registration_status === "confirmed");
  const byPayment = (status: string) =>
    countRegistrationUnits(rows.filter((r) => r.payment_status === status));

  const { data: verifiedRows } = await supabase
    .from("registrations")
    .select("amount")
    .eq("payment_status", "verified");
  const revenuePaise = (verifiedRows ?? []).reduce(
    (s, r) => s + ((r as { amount: number }).amount ?? 0),
    0,
  );
  const generalRegistrationCollectedPaise = grRows.reduce((s, r) => s + (r.amount ?? 0), 0);

  const byTitle = new Map<string, StatRow[]>();
  for (const r of confirmed) {
    const ev = Array.isArray(r.event) ? r.event[0] : r.event;
    const title = ev?.title ?? "Unknown";
    const list = byTitle.get(title) ?? [];
    list.push(r);
    byTitle.set(title, list);
  }
  const perEvent = [...byTitle.entries()]
    .map(([title, list]) => ({ title, count: countRegistrationUnits(list) }))
    .sort((a, b) => b.count - a.count);

  return {
    users,
    registrations: countRegistrationUnits(confirmed),
    verified: byPayment("verified"),
    underReview: byPayment("under_review"),
    duplicates: byPayment("duplicate"),
    revenuePaise,
    generalRegistrationCollectedPaise,
    perEvent,
  };
}

export async function getAllEventsAdmin(): Promise<EventRow[]> {
  const supabase = await createClient();
  const { data } = await supabase
    .from("events")
    .select("*")
    .order("created_at", { ascending: false });
  return (data as EventRow[]) ?? [];
}

export interface ParentOption {
  id: string;
  title: string;
  depth: number; // 0 = top-level event, 1 = sub-event
}

/**
 * Events that can be chosen as a "broader event" parent: depth 0 or 1 (so a
 * child lands at depth 1 or 2 — three tiers max), excluding `excludeId` and
 * everything under it (can't nest an event inside its own subtree).
 */
export async function getParentEventOptions(
  excludeId?: string,
): Promise<ParentOption[]> {
  const supabase = await createClient();
  const { data } = await supabase
    .from("events")
    .select("id, title, parent_event_id, archived_at");
  const allRows =
    (data as {
      id: string;
      title: string;
      parent_event_id: string | null;
      archived_at: string | null;
    }[]) ?? [];
  // Archived events can't take new sub-events.
  const rows = allRows.filter((r) => !r.archived_at);

  const parentOf = new Map(rows.map((r) => [r.id, r.parent_event_id]));
  const childrenOf = new Map<string, string[]>();
  for (const r of rows) {
    if (r.parent_event_id) {
      const arr = childrenOf.get(r.parent_event_id) ?? [];
      arr.push(r.id);
      childrenOf.set(r.parent_event_id, arr);
    }
  }

  const depthOf = (id: string): number => {
    let d = 0;
    let cur = parentOf.get(id) ?? null;
    const seen = new Set<string>([id]);
    while (cur && !seen.has(cur)) {
      seen.add(cur);
      d++;
      cur = parentOf.get(cur) ?? null;
    }
    return d;
  };

  // Ids inside excludeId's subtree (excludeId included) are not valid parents.
  const excluded = new Set<string>();
  if (excludeId) {
    const stack = [excludeId];
    while (stack.length) {
      const id = stack.pop() as string;
      if (excluded.has(id)) continue;
      excluded.add(id);
      for (const k of childrenOf.get(id) ?? []) stack.push(k);
    }
  }

  return rows
    .map((r) => ({ id: r.id, title: r.title, depth: depthOf(r.id) }))
    .filter((o) => o.depth < 2 && !excluded.has(o.id))
    .sort((a, b) => a.depth - b.depth || a.title.localeCompare(b.title));
}

/**
 * Ids of events that carry registration or team history themselves. Callers
 * roll this up the tree: an event whose subtree has history must be archived,
 * never deleted (the database enforces the same rule).
 */
export async function getEventIdsWithHistory(): Promise<Set<string>> {
  const supabase = await createClient();
  const { data, error } = await supabase.rpc("admin_event_ids_with_history");
  if (error) {
    console.error("admin_event_ids_with_history failed:", error);
    // Unknown usage: treat every event as used so the UI never offers a
    // permanent delete it can't justify (the database still enforces it).
    return new Set(["*"]);
  }
  const rows = (data ?? []) as unknown[];
  return new Set(
    rows.map((r) =>
      typeof r === "string"
        ? r
        : String(Object.values(r as Record<string, unknown>)[0]),
    ),
  );
}

export interface OfferTargetOption {
  id: string;
  title: string;
  /** Price a solo participant pays (paise). */
  registration_fee: number;
  team_enabled: boolean;
  /** Not selectable for NEW offers (archived or has sub-events). */
  unavailable: boolean;
}

/**
 * Events an Event Offer may target: every event except `excludeId`. Archived
 * events and broader events (with sub-events) are marked unavailable so they
 * can only appear when an existing offer already points at them.
 */
export async function getOfferTargetOptions(
  excludeId?: string,
): Promise<OfferTargetOption[]> {
  const supabase = await createClient();
  const { data } = await supabase
    .from("events")
    .select("id, title, parent_event_id, registration_fee, team_enabled, archived_at")
    .order("title", { ascending: true });
  const rows = (data ?? []) as {
    id: string;
    title: string;
    parent_event_id: string | null;
    registration_fee: number;
    team_enabled: boolean;
    archived_at: string | null;
  }[];
  const parents = new Set(
    rows.map((r) => r.parent_event_id).filter((p): p is string => Boolean(p)),
  );
  return rows
    .filter((r) => r.id !== excludeId)
    .map((r) => ({
      id: r.id,
      title: r.title,
      registration_fee: r.registration_fee,
      team_enabled: r.team_enabled,
      unavailable: Boolean(r.archived_at) || parents.has(r.id),
    }));
}

/** Offers whose source is this event (a verified payment here unlocks them). */
export async function getEventOffersForSource(
  sourceId: string,
): Promise<EventOfferRow[]> {
  const supabase = await createClient();
  const { data } = await supabase
    .from("event_offers")
    .select("*")
    .eq("source_event_id", sourceId)
    .order("created_at", { ascending: true });
  return (data as EventOfferRow[]) ?? [];
}

/** Early bird / late bird / on spot settings of one event (0032). */
export async function getEventPriceWindows(eventId: string): Promise<PriceWindow[]> {
  const supabase = await createClient();
  const { data, error } = await supabase
    .from("event_pricing_windows")
    .select("kind, starts_at, ends_at, adjustment")
    .eq("event_id", eventId);
  if (error) throw queryError("event_pricing_windows", error);
  return (data ?? []) as PriceWindow[];
}

/** Saved per-size team prices (paise, index 0 = size 1) of one event. */
export async function getEventTeamPrices(eventId: string): Promise<number[]> {
  const supabase = await createClient();
  const { data, error } = await supabase
    .from("event_team_price_tiers")
    .select("team_size, fee")
    .eq("event_id", eventId)
    .order("team_size", { ascending: true });
  if (error) throw queryError("event_team_price_tiers", error);
  return ((data ?? []) as { team_size: number; fee: number }[]).map((t) => t.fee);
}

export async function getEventByIdAdmin(id: string): Promise<EventRow | null> {
  const supabase = await createClient();
  const { data } = await supabase
    .from("events")
    .select("*")
    .eq("id", id)
    .maybeSingle();
  return (data as EventRow) ?? null;
}

export interface RegistrationFilters {
  event?: string;
}

export async function getRegistrationsAdmin(
  filters: RegistrationFilters = {},
): Promise<RegistrationWithEventAndProfile[]> {
  const supabase = await createClient();
  let query = supabase
    .from("registrations")
    .select(
      "*, event:events!registrations_event_id_fkey(id,slug,title,registration_fee), profile:profiles!profile_id(id,participant_id,full_name,email,phone), team:teams!team_id(name,member_count,code)",
    )
    // Confirmed registrations only (free, or payment verified). Intents,
    // submissions and rejections live in the Payments queue.
    .eq("registration_status", "confirmed")
    .order("registered_at", { ascending: false });

  if (filters.event) query = query.eq("event_id", filters.event);

  const { data, error } = await query;
  if (error) throw queryError("getRegistrationsAdmin", error);
  return (data as RegistrationWithEventAndProfile[]) ?? [];
}

export async function getRegistrationAdmin(
  id: string,
): Promise<RegistrationWithEventAndProfile | null> {
  const supabase = await createClient();
  const { data, error } = await supabase
    .from("registrations")
    .select(
      "*, event:events!registrations_event_id_fkey(id,slug,title,registration_fee), profile:profiles!profile_id(id,participant_id,full_name,email,phone), team:teams!team_id(name,member_count,code)",
    )
    .eq("id", id)
    .maybeSingle();
  if (error) throw queryError("getRegistrationAdmin", error);
  return (data as RegistrationWithEventAndProfile) ?? null;
}

/** Payment review queue: uploaded/under_review/duplicate first. */
export async function getPaymentQueue(): Promise<
  RegistrationWithEventAndProfile[]
> {
  const supabase = await createClient();
  const { data, error } = await supabase
    .from("registrations")
    .select(
      "*, event:events!registrations_event_id_fkey(id,slug,title,registration_fee), profile:profiles!profile_id(id,participant_id,full_name,email,phone), team:teams!team_id(name,member_count,code)",
    )
    .in("payment_status", ["uploaded", "under_review", "duplicate"])
    .order("registered_at", { ascending: true });
  if (error) throw queryError("getPaymentQueue", error);
  return (data as RegistrationWithEventAndProfile[]) ?? [];
}

export async function getProfileAdmin(id: string): Promise<ProfileRow | null> {
  const supabase = await createClient();
  const { data } = await supabase
    .from("profiles")
    .select("*")
    .eq("id", id)
    .maybeSingle();
  return (data as ProfileRow) ?? null;
}

export async function getUsersAdmin(search?: string): Promise<ProfileRow[]> {
  const supabase = await createClient();
  let query = supabase
    .from("profiles")
    .select("*")
    .order("created_at", { ascending: false })
    .limit(200);
  if (search && search.trim()) {
    const s = `%${search.trim()}%`;
    query = query.or(
      `full_name.ilike.${s},email.ilike.${s},participant_id.ilike.${s}`,
    );
  }
  const { data } = await query;
  return (data as ProfileRow[]) ?? [];
}

export async function getUserWithRegistrations(id: string): Promise<{
  profile: ProfileRow;
  registrations: (RegistrationRow & { event: Pick<EventRow, "title" | "slug"> })[];
} | null> {
  const supabase = await createClient();
  const { data: profile } = await supabase
    .from("profiles")
    .select("*")
    .eq("id", id)
    .maybeSingle();
  if (!profile) return null;

  const { data: registrations, error: regError } = await supabase
    .from("registrations")
    .select("*, event:events!registrations_event_id_fkey(title,slug)")
    .eq("profile_id", id)
    .eq("registration_status", "confirmed")
    .order("registered_at", { ascending: false });
  if (regError) throw queryError("user registrations", regError);

  return {
    profile: profile as ProfileRow,
    registrations: (registrations as never) ?? [],
  };
}

/**
 * Ban state and append-only history of one account (0035). Readable by
 * Users-scope admins (RLS); only super admins can change it.
 */
export async function getUserBanState(profileId: string): Promise<{
  current: ProfileBanRow | null;
  history: ProfileBanEventRow[];
}> {
  const supabase = await createClient();
  const [cur, hist] = await Promise.all([
    supabase.from("profile_bans").select("*").eq("profile_id", profileId).maybeSingle(),
    supabase
      .from("profile_ban_events")
      .select("*")
      .eq("profile_id", profileId)
      .order("created_at", { ascending: false })
      .order("id", { ascending: false })
      .limit(50),
  ]);
  if (cur.error) throw queryError("profile_bans", cur.error);
  if (hist.error) throw queryError("profile_ban_events", hist.error);
  return {
    current: (cur.data as ProfileBanRow | null) ?? null,
    history: (hist.data as ProfileBanEventRow[] | null) ?? [],
  };
}

/** Display names of a few accounts (e.g. who suspended someone). */
export async function getProfileNames(ids: string[]): Promise<Map<string, string>> {
  const supabase = await createClient();
  const { data, error } = await supabase.from("profiles").select("id, full_name, participant_id").in("id", ids);
  if (error) throw queryError("profile names", error);
  return new Map(
    ((data as Pick<ProfileRow, "id" | "full_name" | "participant_id">[] | null) ?? []).map((p) => [
      p.id,
      p.full_name || p.participant_id || "Admin",
    ]),
  );
}
