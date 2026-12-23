import { CircleAlert, Database } from "lucide-react";
import { formatINR } from "@/lib/utils";
import type { ConfirmationSection, RegistrationConfirmation } from "@/lib/data/business-conversion";
import type { EventConfirmationSummary, GeneralRegistrationSummary } from "@/lib/registration-confirmation";
import { Panel, nf, pct } from "./panels";

/**
 * Authoritative, database-backed Registration confirmation (D-037). Server
 * component rendering final aggregates only — no rows, participants, payment
 * evidence or transactions reach it. Kept separate from the anonymous PostHog
 * free-flow funnel, which cannot see paid or admin-verified registrations.
 */
export function RegistrationConfirmationPanel({ confirmation }: { confirmation: RegistrationConfirmation }) {
  const { bounds, range } = confirmation;
  return (
    <Panel
      eyebrow="Authoritative · Database"
      title="Registration confirmation"
      aside={
        <span className="font-mono text-xs tabular-nums text-muted">
          {dayLabel(bounds.startDate)} – {dayLabel(bounds.endDate)} · IST
        </span>
      }
    >
      <div className="grid gap-4 lg:grid-cols-2">
        <Group title="Event Registration" section={confirmation.events} what="event registrations">
          {(d: EventConfirmationSummary) => (
            <>
              <Figures
                cells={[
                  { label: "Registered units", value: nf.format(d.registeredUnits) },
                  { label: "Confirmed units", value: nf.format(d.confirmedUnits) },
                  { label: "Confirmation rate", value: rateText(d.confirmationRate), tone: "success", unavailable: d.confirmationRate === null },
                  { label: "Verified collections", value: formatINR(d.verifiedCollectionsPaise) },
                ]}
              />
              <States
                label="Units by current state"
                items={[
                  ["Confirmed", d.unitsByState.confirmed],
                  ["Pending", d.unitsByState.pending],
                  ["Rejected", d.unitsByState.rejected],
                  ["Cancelled", d.unitsByState.cancelled],
                  ["Other", d.unitsByState.other],
                ]}
              />
            </>
          )}
        </Group>

        <Group title="General Registration" section={confirmation.general} what="General Registration">
          {(d: GeneralRegistrationSummary) => (
            <>
              <Figures
                cells={[
                  { label: "Applications started", value: nf.format(d.applicationsStarted) },
                  { label: "Payments verified", value: nf.format(d.paymentsVerified) },
                  { label: "Verification rate", value: rateText(d.verificationRate), tone: "success", unavailable: d.verificationRate === null },
                  { label: "Verified collections", value: formatINR(d.verifiedCollectionsPaise) },
                ]}
              />
              <States
                label="Applications by current state"
                items={[
                  ["Verified", d.byState.verified],
                  ["Awaiting payment", d.byState.awaitingPayment],
                  ["Under review", d.byState.underReview],
                  ["Rejected", d.byState.rejected],
                  ["Other", d.byState.other],
                ]}
              />
            </>
          )}
        </Group>
      </div>

      <p className="mt-4 text-xs leading-relaxed text-muted">
        Current, range-bounded rates: registrations created in the last {range} Asia/Kolkata calendar days, classified by
        their state now. Rows can be cancelled, rejected or retried in place, so this is a current confirmation and
        verification rate, not a historical behavioural funnel. One solo registration or one whole team is one unit.
        Collections are verified payments on those registrations. Event and General Registration are counted separately.
        A rate shows Unavailable when nothing was started in the range.
      </p>
    </Panel>
  );
}

const dayFormat = new Intl.DateTimeFormat("en-IN", { day: "numeric", month: "short", year: "numeric", timeZone: "UTC" });
/** YYYY-MM-DD (already an IST calendar day) → "17 Dec 2026". */
const dayLabel = (date: string) => dayFormat.format(new Date(`${date}T00:00:00Z`));

/** Zero denominator is not a 0% conversion. */
const rateText = (rate: number | null) => (rate === null ? "Unavailable" : pct(rate));

function Group<T>({
  title,
  section,
  what,
  children,
}: {
  title: string;
  section: ConfirmationSection<T>;
  what: string;
  children: (data: T) => React.ReactNode;
}) {
  return (
    <section aria-label={title} className="min-w-0 rounded-xl border border-border p-4">
      <h3 className="flex items-center gap-2 text-sm font-semibold text-foreground">
        <Database className="size-4 text-brand" aria-hidden /> {title}
      </h3>
      {section.ok ? (
        children(section.data)
      ) : (
        <div className="mt-3 flex items-center gap-3 rounded-lg border border-dashed border-border p-3 text-sm text-muted">
          <CircleAlert className="size-4 shrink-0 text-warning" aria-hidden />
          <span>Couldn&rsquo;t load {what} from the database right now. Reload to retry.</span>
        </div>
      )}
    </section>
  );
}

function Figures({
  cells,
}: {
  cells: { label: string; value: string; tone?: "success"; unavailable?: boolean }[];
}) {
  return (
    <dl className="mt-3 grid grid-cols-2 gap-px overflow-hidden rounded-lg border border-border bg-border">
      {cells.map((c) => (
        <div key={c.label} className="min-w-0 bg-surface p-3">
          <dt className="truncate text-[11px] uppercase tracking-[0.08em] text-muted">{c.label}</dt>
          <dd
            className={
              "mt-1 truncate font-display font-semibold tabular-nums " +
              (c.unavailable ? "text-base text-muted" : "text-xl " + (c.tone === "success" ? "text-success" : "text-foreground"))
            }
            title={c.unavailable ? "No registrations started in this range" : undefined}
          >
            {c.value}
          </dd>
        </div>
      ))}
    </dl>
  );
}

function States({ label, items }: { label: string; items: [string, number][] }) {
  const shown = items.filter(([name, n]) => name !== "Other" || n > 0);
  return (
    <div className="mt-3">
      <p className="text-[11px] font-medium uppercase tracking-[0.16em] text-muted">{label}</p>
      <ul className="mt-1.5 flex flex-wrap gap-x-4 gap-y-1 text-sm">
        {shown.map(([name, n]) => (
          <li key={name} className="flex items-baseline gap-1.5">
            <span className="text-muted">{name}</span>
            <span className="font-mono tabular-nums text-foreground">{nf.format(n)}</span>
          </li>
        ))}
      </ul>
    </div>
  );
}
