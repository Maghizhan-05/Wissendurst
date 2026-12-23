/**
 * Database-backed Registration confirmation (D-037). Pure, so the range
 * bounds, state classification and aggregates are unit-tested directly; the
 * server loader is lib/data/business-conversion.ts.
 *
 * These are CURRENT, range-bounded figures: a row is in range by when it was
 * created (event registration `registered_at`, General Registration
 * `created_at`) and is classified by its state now. Rows can be cancelled,
 * rejected and retried in place, so this is a current confirmation /
 * verification rate, not a reconstruction of a historical behavioural funnel.
 */
import { registrationUnitKey, type UnitRow } from "./registration-groups.ts";

/** Calendar-day boundaries for the dashboard range are Indian Standard Time. */
export const REGISTRATION_TIMEZONE = "Asia/Kolkata";

const DAY_MS = 86_400_000;
const istDateFormat = new Intl.DateTimeFormat("en-CA", {
  timeZone: REGISTRATION_TIMEZONE,
  year: "numeric",
  month: "2-digit",
  day: "2-digit",
});

const isoDate = (utcMidnightMs: number) => new Date(utcMidnightMs).toISOString().slice(0, 10);
/** Start of the given IST calendar date (Asia/Kolkata is UTC+05:30, no DST). */
const istMidnight = (date: string) => new Date(`${date}T00:00:00+05:30`).toISOString();

export interface RangeBounds {
  /** Inclusive start instant (UTC ISO): IST midnight of the first day. */
  start: string;
  /** Exclusive end instant (UTC ISO): IST midnight after today. */
  end: string;
  /** First IST calendar day in range (YYYY-MM-DD). */
  startDate: string;
  /** Last IST calendar day in range — today in IST (YYYY-MM-DD). */
  endDate: string;
}

/**
 * The last `days` Asia/Kolkata calendar days, today included, as a half-open
 * [start, end) instant window — the same "today and the N-1 days before"
 * shape as the PostHog range.
 */
export function istRangeBounds(days: number, now: Date = new Date()): RangeBounds {
  const today = istDateFormat.format(now); // en-CA → YYYY-MM-DD
  const todayMs = Date.parse(`${today}T00:00:00Z`);
  const startDate = isoDate(todayMs - (days - 1) * DAY_MS);
  return {
    start: istMidnight(startDate),
    end: istMidnight(isoDate(todayMs + DAY_MS)),
    startDate,
    endDate: today,
  };
}

/** Rate with an honest empty case: no denominator → null ("unavailable"). */
export function confirmationRate(numerator: number, denominator: number): number | null {
  if (denominator <= 0) return null;
  return Math.min(numerator / denominator, 1);
}

// ── Event Registration ───────────────────────────────────────────────────────
export type EventRegistrationState = "confirmed" | "pending" | "rejected" | "cancelled" | "other";

/**
 * Live `registration_status` values: pending, confirmed, rejected, cancelled.
 * Anything unrecognised is "other" — counted as registered, never confirmed.
 */
export function classifyEventRegistrationState(status: string): EventRegistrationState {
  switch (status) {
    case "confirmed":
      return "confirmed";
    case "pending":
      return "pending";
    case "rejected":
      return "rejected";
    case "cancelled":
      return "cancelled";
    default:
      return "other";
  }
}

/** A team's unit state is its strongest member state (confirmed first). */
const EVENT_STATE_RANK: Record<EventRegistrationState, number> = {
  confirmed: 0,
  pending: 1,
  rejected: 2,
  cancelled: 3,
  other: 4,
};

export type EventRegistrationAggregateRow = UnitRow & {
  registration_status: string;
  payment_status: string;
  amount: number | null;
};

export interface EventConfirmationSummary {
  /** Registration units created in range, in any state (solo = 1, whole team = 1). */
  registeredUnits: number;
  /** Of those, units currently confirmed. */
  confirmedUnits: number;
  /** confirmed / registered; null when nothing registered in range. */
  confirmationRate: number | null;
  /** Sum (paise) of verified payments on rows registered in range. */
  verifiedCollectionsPaise: number;
  /** Units by current state; sums to registeredUnits. */
  unitsByState: Record<EventRegistrationState, number>;
}

export function summarizeEventRegistrations(
  rows: readonly EventRegistrationAggregateRow[],
): EventConfirmationSummary {
  const unitState = new Map<string, EventRegistrationState>();
  let verifiedCollectionsPaise = 0;
  for (const r of rows) {
    const key = registrationUnitKey(r);
    const state = classifyEventRegistrationState(r.registration_status);
    const prev = unitState.get(key);
    if (prev === undefined || EVENT_STATE_RANK[state] < EVENT_STATE_RANK[prev]) unitState.set(key, state);
    if (r.payment_status === "verified") verifiedCollectionsPaise += r.amount ?? 0;
  }
  const unitsByState: Record<EventRegistrationState, number> = {
    confirmed: 0,
    pending: 0,
    rejected: 0,
    cancelled: 0,
    other: 0,
  };
  for (const s of unitState.values()) unitsByState[s] += 1;
  return {
    registeredUnits: unitState.size,
    confirmedUnits: unitsByState.confirmed,
    confirmationRate: confirmationRate(unitsByState.confirmed, unitState.size),
    verifiedCollectionsPaise,
    unitsByState,
  };
}

// ── General Registration ─────────────────────────────────────────────────────
export type GeneralRegistrationState = "verified" | "awaitingPayment" | "underReview" | "rejected" | "other";

/**
 * General Registration `status` (payment_status enum). Live states are
 * unpaid, under_review, verified and rejected; the enum's uploaded and
 * duplicate are pre-verification review states. Anything unrecognised is
 * "other" — counted as started, never verified.
 */
export function classifyGeneralRegistrationState(status: string): GeneralRegistrationState {
  switch (status) {
    case "verified":
      return "verified";
    case "unpaid":
      return "awaitingPayment";
    case "under_review":
    case "uploaded":
    case "duplicate":
      return "underReview";
    case "rejected":
      return "rejected";
    default:
      return "other";
  }
}

export interface GeneralRegistrationAggregateRow {
  status: string;
  amount: number | null;
}

export interface GeneralRegistrationSummary {
  /** Applications created in range (one per participant). */
  applicationsStarted: number;
  /** Of those, currently verified. */
  paymentsVerified: number;
  /** verified / started; null when nothing started in range. */
  verificationRate: number | null;
  /** Sum (paise) of verified General Registration payments started in range. */
  verifiedCollectionsPaise: number;
  /** Applications by current state; sums to applicationsStarted. */
  byState: Record<GeneralRegistrationState, number>;
}

export function summarizeGeneralRegistrations(
  rows: readonly GeneralRegistrationAggregateRow[],
): GeneralRegistrationSummary {
  const byState: Record<GeneralRegistrationState, number> = {
    verified: 0,
    awaitingPayment: 0,
    underReview: 0,
    rejected: 0,
    other: 0,
  };
  let verifiedCollectionsPaise = 0;
  for (const r of rows) {
    const state = classifyGeneralRegistrationState(r.status);
    byState[state] += 1;
    if (state === "verified") verifiedCollectionsPaise += r.amount ?? 0;
  }
  return {
    applicationsStarted: rows.length,
    paymentsVerified: byState.verified,
    verificationRate: confirmationRate(byState.verified, rows.length),
    verifiedCollectionsPaise,
    byState,
  };
}
