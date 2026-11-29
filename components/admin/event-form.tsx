"use client";

import { useActionState, useState } from "react";
import { Button } from "@/components/ui/button";
import { Field, Input, Select, Textarea } from "@/components/ui/field";
import { slugify } from "@/lib/utils";
import { rulesToEditorText } from "@/lib/events/rules";
import { RULES_HINT, RULES_PLACEHOLDER } from "@/components/admin/rules-guidance";
import { CoordinatorsEditor } from "@/components/admin/coordinators-editor";
import { coordinatorsToDrafts } from "@/lib/events/coordinators";
import { activeCategories, type EventCategoryInfo } from "@/lib/events/categories";
import type { AdminActionState } from "@/lib/actions/admin";
import type { OfferTargetOption } from "@/lib/data/admin";
import { EventOffersEditor, type OfferDraft } from "@/components/admin/event-offers-editor";
import { TeamPricingEditor } from "@/components/admin/team-pricing-editor";
import { PriceWindowsEditor } from "@/components/admin/price-windows-editor";
import type { PriceWindow } from "@/lib/events/price-windows";
import type { EventRow } from "@/types/database";

type Action = (
  prev: AdminActionState,
  formData: FormData,
) => Promise<AdminActionState>;

export function EventForm({
  action,
  event,
  parents = [],
  defaultParentId = "",
  offers = [],
  offerTargets = [],
  lockedParent,
  categories,
  teamPrices = [],
  priceWindows = [],
}: {
  /** Saved early bird / late bird / on spot settings (0032). */
  priceWindows?: PriceWindow[];
  /** Saved per-size team prices (paise, index 0 = size 1). */
  teamPrices?: number[];
  /**
   * All event categories. Active ones are offered; an archived category is
   * shown only when it is this event's current one (it may keep it).
   */
  categories: EventCategoryInfo[];
  /**
   * Archived event: its broader event is frozen. The current parent is shown
   * read-only and submitted unchanged (archived parents aren't in `parents`).
   */
  lockedParent?: { id: string | null; title: string | null };
  action: Action;
  event?: EventRow;
  /** Events this one may be nested under (depth 0 = event, 1 = sub-event). */
  parents?: { id: string; title: string; depth: number }[];
  /** Preselected parent (e.g. when adding a sub-event from a parent row). */
  defaultParentId?: string;
  /** Existing outgoing Event Offers of this event. */
  offers?: OfferDraft[];
  /** Events an offer may target. */
  offerTargets?: OfferTargetOption[];
}) {
  const [state, formAction, pending] = useActionState<AdminActionState, FormData>(
    action,
    null,
  );
  const [slug, setSlug] = useState(event?.slug ?? "");
  const current = categories.find((c) => c.slug === event?.category);
  const categoryOptions = activeCategories(categories);
  if (current?.archived_at) categoryOptions.unshift(current);

  return (
    <form action={formAction} className="space-y-6">
      {event && <input type="hidden" name="id" value={event.id} />}

      <div className="grid gap-5 md:grid-cols-2">
        <Field label="Title" htmlFor="title" required>
          <Input
            id="title"
            name="title"
            defaultValue={event?.title}
            required
            onBlur={(e) => {
              if (!slug) setSlug(slugify(e.target.value));
            }}
          />
        </Field>
        <Field label="Slug" htmlFor="slug" hint="Used in the URL: /events/your-slug" required>
          <Input
            id="slug"
            name="slug"
            value={slug}
            onChange={(e) => setSlug(slugify(e.target.value))}
            required
          />
        </Field>
      </div>

      <div className="grid gap-5 md:grid-cols-2">
        <Field label="Category" htmlFor="category" required>
          <Select id="category" name="category" defaultValue={event?.category ?? categoryOptions[0]?.slug ?? "other"}>
            {categoryOptions.map((c) => (
              <option key={c.slug} value={c.slug}>
                {c.label}
                {c.archived_at ? " (archived — kept for this event)" : ""}
              </option>
            ))}
          </Select>
        </Field>
        <Field label="Registration fee (₹)" htmlFor="fee" hint="Per-person fee (0 = free). For team events the prices under Team registration apply instead." required>
          <Input
            id="fee"
            name="registration_fee_rupees"
            type="number"
            min={0}
            defaultValue={event ? event.registration_fee / 100 : 0}
            required
          />
        </Field>
      </div>

      <Field
        label="Belongs to (broader event)"
        htmlFor="parent_event_id"
        hint="Leave as “None” for a top-level event. Pick a broader event to nest this under it — up to three levels (event → sub-event → sub-sub-event)."
      >
        {lockedParent ? (
          <>
            <input type="hidden" name="parent_event_id" value={lockedParent.id ?? ""} />
            <Select id="parent_event_id" value={lockedParent.id ?? ""} disabled aria-describedby="parent-locked-hint">
              <option value={lockedParent.id ?? ""}>
                {lockedParent.id ? lockedParent.title ?? "Archived broader event" : "None — top-level event"}
              </option>
            </Select>
            <p id="parent-locked-hint" className="mt-1 text-xs text-muted">
              This event is archived, so it stays where it is. Restore it to move it.
            </p>
          </>
        ) : (
          <Select
            id="parent_event_id"
            name="parent_event_id"
            defaultValue={event?.parent_event_id ?? defaultParentId ?? ""}
          >
            <option value="">None — top-level event</option>
            {parents.map((p) => (
              <option key={p.id} value={p.id}>
                {p.depth > 0 ? `${" ".repeat(p.depth * 2)}↳ ` : ""}
                {p.title}
              </option>
            ))}
          </Select>
        )}
      </Field>

      <Field
        label="Payment UPI ID"
        htmlFor="upi_id"
        hint="Shown as the payment QR for this event. Leave blank to inherit the broader event's UPI (and finally the site default)."
      >
        <Input
          id="upi_id"
          name="upi_id"
          defaultValue={event?.upi_id ?? ""}
          placeholder="name@bank"
          maxLength={120}
        />
      </Field>

      <Field label="Short description" htmlFor="short_description" hint="One line, shown on cards" required>
        <Input
          id="short_description"
          name="short_description"
          defaultValue={event?.short_description}
          maxLength={180}
          required
        />
      </Field>

      <Field label="Description" htmlFor="description" hint="Full overview shown on the event page">
        <Textarea id="description" name="description" defaultValue={event?.description} rows={5} />
      </Field>

      <Field label="Rules" htmlFor="rules" hint={RULES_HINT}>
        <Textarea
          id="rules"
          name="rules"
          defaultValue={rulesToEditorText(event?.rules)}
          rows={8}
          placeholder={RULES_PLACEHOLDER}
        />
      </Field>

      <div className="grid gap-5 md:grid-cols-2">
        <Field label="Eligibility" htmlFor="eligibility">
          <Input id="eligibility" name="eligibility" defaultValue={event?.eligibility ?? ""} />
        </Field>
        <Field label="Venue" htmlFor="venue">
          <Input id="venue" name="venue" defaultValue={event?.venue ?? ""} />
        </Field>
      </div>

      <div className="grid gap-5 md:grid-cols-4">
        <Field label="Date" htmlFor="event_date">
          <Input id="event_date" name="event_date" type="date" defaultValue={event?.event_date ?? ""} />
        </Field>
        <Field label="Start time" htmlFor="start_time">
          <Input id="start_time" name="start_time" type="time" defaultValue={event?.start_time?.slice(0, 5) ?? ""} />
        </Field>
        <Field label="End time" htmlFor="end_time">
          <Input id="end_time" name="end_time" type="time" defaultValue={event?.end_time?.slice(0, 5) ?? ""} />
        </Field>
        <Field label="Capacity" htmlFor="max_participants" hint="Blank = unlimited">
          <Input
            id="max_participants"
            name="max_participants"
            type="number"
            min={0}
            defaultValue={event?.max_participants ?? ""}
          />
        </Field>
      </div>

      <div className="grid gap-5 md:grid-cols-2">
        <Field label="Hero image URL" htmlFor="hero_image" hint="Optional; upload to storage and paste URL">
          <Input id="hero_image" name="hero_image" type="url" defaultValue={event?.hero_image ?? ""} />
        </Field>
        <Field label="Thumbnail image URL" htmlFor="thumbnail_image" hint="Optional">
          <Input id="thumbnail_image" name="thumbnail_image" type="url" defaultValue={event?.thumbnail_image ?? ""} />
        </Field>
      </div>

      <div className="flex flex-wrap gap-6">
        <label className="flex items-center gap-2 text-sm text-foreground">
          <input
            type="checkbox"
            name="is_live"
            defaultChecked={event?.is_live ?? false}
            className="size-4 accent-[var(--brand)]"
          />
          Live
          <span className="text-xs text-muted">(off = &ldquo;Coming soon&rdquo;)</span>
        </label>
        <label className="flex items-center gap-2 text-sm text-foreground">
          <input
            type="checkbox"
            name="is_online"
            defaultChecked={event?.is_online ?? false}
            className="size-4 accent-[var(--brand)]"
          />
          Online event
          <span className="text-xs text-muted">(team heads can add teammates without an account)</span>
        </label>
        <label className="flex items-center gap-2 text-sm text-foreground">
          <input
            type="checkbox"
            name="registration_open"
            defaultChecked={event ? event.registration_open : true}
            className="size-4 accent-[var(--brand)]"
          />
          Registration open
        </label>
        <label className="flex items-center gap-2 text-sm text-foreground">
          <input
            type="checkbox"
            name="featured"
            defaultChecked={event?.featured ?? false}
            className="size-4 accent-[var(--brand)]"
          />
          Featured on landing page
        </label>
      </div>

      <TeamPricingEditor
        enabled={event?.team_enabled ?? false}
        teamMin={event?.team_min ?? 1}
        teamMax={event?.team_max ?? 4}
        prices={teamPrices}
        soloFeeRupees={event ? String(event.registration_fee / 100) : "0"}
      />

      <PriceWindowsEditor initial={priceWindows} />

      <CoordinatorsEditor initial={coordinatorsToDrafts(event?.coordinators)} />

      <EventOffersEditor initialOffers={offers} targets={offerTargets} />

      {state && !state.ok && (
        <p className="rounded-lg border border-alert/30 bg-alert/10 px-3 py-2 text-sm text-alert">
          {state.error}
        </p>
      )}

      <div className="flex gap-3 border-t border-border pt-6">
        <Button type="submit" loading={pending}>
          {event ? "Save changes" : "Create event"}
        </Button>
      </div>
    </form>
  );
}
