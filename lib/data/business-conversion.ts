import "server-only";
import { createClient } from "@/lib/supabase/server";
import { fetchAllRows } from "@/lib/data/paged";
import type { RangeDays } from "@/lib/analytics/dashboard";
import {
  istRangeBounds,
  summarizeEventRegistrations,
  summarizeGeneralRegistrations,
  type EventConfirmationSummary,
  type EventRegistrationAggregateRow,
  type GeneralRegistrationAggregateRow,
  type GeneralRegistrationSummary,
  type RangeBounds,
} from "@/lib/registration-confirmation";

/** One independently loaded half of the panel; a failure never fakes zeros. */
export type ConfirmationSection<T> = { ok: true; data: T } | { ok: false };

export interface RegistrationConfirmation {
  range: RangeDays;
  bounds: RangeBounds;
  events: ConfirmationSection<EventConfirmationSummary>;
  general: ConfirmationSection<GeneralRegistrationSummary>;
}

async function section<T>(what: string, load: () => Promise<T>): Promise<ConfirmationSection<T>> {
  try {
    return { ok: true, data: await load() };
  } catch (err) {
    console.error(`registration confirmation (${what}) failed:`, err);
    return { ok: false };
  }
}

/**
 * Authoritative Registration confirmation for /admin/analytics (D-037).
 * Reads, server-side and under the caller's RLS (the page has already passed
 * requireAnalyticsAdmin), only the state/amount/unit fields the aggregates
 * need, for rows created inside the Asia/Kolkata range. Only the summaries
 * leave this module — no rows, participants, payments or transactions reach
 * the client, and nothing is sent to PostHog.
 */
export async function getRegistrationConfirmation(range: RangeDays): Promise<RegistrationConfirmation> {
  const supabase = await createClient();
  const bounds = istRangeBounds(range);

  const [events, general] = await Promise.all([
    section("event registrations", async () =>
      summarizeEventRegistrations(
        await fetchAllRows<EventRegistrationAggregateRow>("registration confirmation events", (from, to) =>
          supabase
            .from("registrations")
            .select("id, team_id, registration_status, payment_status, amount, team:teams!team_id(member_count)")
            .gte("registered_at", bounds.start)
            .lt("registered_at", bounds.end)
            .order("id", { ascending: true })
            .range(from, to),
        ),
      ),
    ),
    section("general registration", async () =>
      summarizeGeneralRegistrations(
        await fetchAllRows<GeneralRegistrationAggregateRow>("registration confirmation general", (from, to) =>
          supabase
            .from("general_registrations")
            .select("id, status, amount")
            .gte("created_at", bounds.start)
            .lt("created_at", bounds.end)
            .order("id", { ascending: true })
            .range(from, to),
        ),
      ),
    ),
  ]);

  return { range, bounds, events, general };
}
