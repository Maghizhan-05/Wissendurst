import type { Metadata } from "next";
import Link from "next/link";
import { notFound, redirect } from "next/navigation";
import {
  CalendarDays,
  Clock,
  MapPin,
  IndianRupee,
  Users,
  GraduationCap,
  ListChecks,
  Layers,
  ChevronRight,
} from "lucide-react";
import type { EventRow } from "@/types/database";
import { Container } from "@/components/ui/container";
import { Badge } from "@/components/ui/badge";
import { EventThumb } from "@/components/events/category-visual";
import { EventCard } from "@/components/events/event-card";
import { RegisterCta } from "@/components/events/register-cta";
import { EventCoordinators } from "@/components/events/event-coordinators";
import {
  getEventBySlug,
  getSubEvents,
  getSubEventCounts,
  getEventAncestors,
  getEventCapacityCounts,
  getActivePriceWindows,
  getMyOfferPrices,
  getTeamSizePrices,
  soloDiscounts,
} from "@/lib/data/events";
import { teamPriceSummary } from "@/lib/events/team-pricing";
import { normalizeStoredRules } from "@/lib/events/rules";
import { PRICE_WINDOW_LABELS, adjustedPrice } from "@/lib/events/price-windows";
import { formatHoldDeadline } from "@/lib/payment-intent";
import {
  getMyRegistrationForEvent,
  getMyRegisteredEventIds,
} from "@/lib/data/registrations";
import { getProfile } from "@/lib/auth";
import { isGeneralRegistrationId } from "@/lib/general-registration";
import { CategoryName } from "@/components/events/categories-context";
import { formatEventDate, formatINR, formatTime } from "@/lib/utils";
import { EventBackground } from "@/components/three/event-background";

export async function generateMetadata({
  params,
}: PageProps<"/events/[slug]">): Promise<Metadata> {
  const { slug } = await params;
  const event = await getEventBySlug(slug);
  if (!event) return { title: "Event not found" };
  return {
    title: event.title,
    description: event.short_description,
    openGraph: {
      title: event.title,
      description: event.short_description,
      images: event.hero_image ? [event.hero_image] : undefined,
    },
  };
}

export default async function EventPage({
  params,
}: PageProps<"/events/[slug]">) {
  const { slug } = await params;
  const event = await getEventBySlug(slug);
  if (!event) notFound();
  // Stored paragraphs; old one-rule-per-line arrays read the same way.
  const rules = normalizeStoredRules(event.rules);

  const subEvents = await getSubEvents(event.id);

  // A broader event with exactly one sub-event behaves as that sub-event.
  if (subEvents.length === 1) {
    redirect(`/events/${subEvents[0].slug}`);
  }

  // A broader event with several sub-events renders as a hub.
  if (subEvents.length > 1) {
    const [registeredIds, counts, ancestors] = await Promise.all([
      getMyRegisteredEventIds(),
      getSubEventCounts(),
      getEventAncestors(event),
    ]);
    const [subOfferPrices, subWindows] = await Promise.all([
      getMyOfferPrices(subEvents.map((s) => s.id)),
      getActivePriceWindows(subEvents.map((s) => s.id)),
    ]);
    const discounts = soloDiscounts(subOfferPrices);
    return (
      <article className="py-10 md:py-14">
        <EventBackground category={event.category} slug={event.slug} />
        <Container>
          <Breadcrumb ancestors={ancestors} />
          <div className="max-w-3xl">
            <div className="flex flex-wrap items-center gap-2">
              <Badge tone="brand">
                <CategoryName slug={event.category} />
              </Badge>
              <Badge tone="neutral">
                <Layers className="size-3" /> {subEvents.length} events
              </Badge>
              {!event.is_live && <Badge tone="warning">Coming soon</Badge>}
            </div>
            {/* Reviewed public copy: visible in masked session replay (D-024). */}
            <div data-ph-unmask>
              <h1 className="mt-4 font-display text-4xl font-semibold leading-tight text-foreground sm:text-5xl">
                {event.title}
              </h1>
              <p className="mt-4 text-lg text-muted">{event.short_description}</p>
            </div>
            {event.description && (
              <div className="mt-6 space-y-4 whitespace-pre-line text-base leading-relaxed text-muted">
                {event.description}
              </div>
            )}
          </div>

          <div className="mt-10 flex items-center gap-3">
            <h2 className="font-display text-2xl font-semibold text-foreground">
              Choose an event
            </h2>
            <span className="text-sm text-muted">
              {subEvents.length} to pick from
            </span>
          </div>

          <div className="mt-6 grid gap-6 sm:grid-cols-2 lg:grid-cols-3">
            {subEvents.map((sub) => (
              <EventCard
                key={sub.id}
                event={sub}
                registered={registeredIds.has(sub.id)}
                subEventCount={counts[sub.id] ?? 0}
                discountPaise={discounts[sub.id] ?? 0}
                priceWindow={subWindows[sub.id] ?? null}
              />
            ))}
          </div>
        </Container>
      </article>
    );
  }

  // Leaf: a standalone event or a single sub-event — the register page.
  const [profile, existing, counts, ancestors] = await Promise.all([
    getProfile(),
    getMyRegistrationForEvent(event.id),
    getEventCapacityCounts(),
    getEventAncestors(event),
  ]);

  // Event Offer the signed-in user qualifies for — same database rule the
  // registration RPCs use, so the preview matches the frozen price.
  const offerPrices = (await getMyOfferPrices([event.id]))[event.id];
  const discountPaise = offerPrices?.solo.discount ?? 0;
  // Team events: one price per team size (0030), offers applied when signed in.
  const teamPrices = event.team_enabled ? await getTeamSizePrices(event.id) : [];
  // Early bird / late bird / on spot in force now (0032), per person.
  const priceWindow = (await getActivePriceWindows([event.id]))[event.id] ?? null;
  const soloFee = adjustedPrice(event.registration_fee, priceWindow?.adjustment ?? 0, 1);
  const windowNote = priceWindow
    ? ` · ${PRICE_WINDOW_LABELS[priceWindow.kind]}${
        priceWindow.ends_at ? ` until ${formatHoldDeadline(new Date(priceWindow.ends_at))}` : ""
      }`
    : "";

  // Capacity use = confirmed registrations + live 72-hour payment-intent holds.
  const taken = counts[event.id]?.seatsTaken ?? 0;
  // Cancelled rows and expired intents don't block registering again.
  const activeRegistration =
    existing && !existing.state?.reusable ? existing : null;
  const expiredIntent = Boolean(existing?.state?.expired_intent);
  const isFull =
    event.max_participants != null && taken >= event.max_participants;
  const spotsLeft =
    event.max_participants != null
      ? Math.max(event.max_participants - taken, 0)
      : null;

  const details = [
    {
      icon: CalendarDays,
      label: "Date",
      value: formatEventDate(event.event_date),
    },
    {
      icon: Clock,
      label: "Time",
      value:
        event.start_time && event.end_time
          ? `${formatTime(event.start_time)} – ${formatTime(event.end_time)}`
          : "TBA",
    },
    { icon: MapPin, label: "Venue", value: event.venue ?? (event.is_online ? "Online" : "TBA") },
    {
      icon: IndianRupee,
      label: "Fee",
      value:
        (event.team_enabled && teamPrices.length > 0
          ? teamPrices.every((t) => t.list === 0)
            ? "Free"
            : teamPriceSummary(
                teamPrices.map((t) => t.list),
                event.team_min,
                formatINR,
              )
          : soloFee === 0
            ? "Free"
            : formatINR(soloFee)) + windowNote,
    },
    {
      icon: Users,
      label: "Capacity",
      value:
        event.max_participants != null
          ? `${taken} / ${event.max_participants} filled`
          : "Open",
    },
    {
      icon: GraduationCap,
      label: "Eligibility",
      value: event.eligibility ?? "Open to all students",
    },
  ];

  return (
    <article className="py-10 md:py-14">
      <EventBackground category={event.category} slug={event.slug} />
      <Container>
        <Breadcrumb ancestors={ancestors} />
        {/* Hero */}
        <div className="grid gap-8 lg:grid-cols-2 lg:gap-12">
          <div className="relative order-2 aspect-[16/11] overflow-hidden rounded-3xl border border-border lg:order-1">
            <EventThumb
              src={event.hero_image ?? event.thumbnail_image}
              alt={event.title}
              category={event.category}
              sizes="(max-width: 1024px) 100vw, 50vw"
              priority
            />
          </div>

          <div className="order-1 flex flex-col justify-center lg:order-2">
            <div className="flex flex-wrap items-center gap-2">
              <Badge tone="brand">
                <CategoryName slug={event.category} />
              </Badge>
              {event.is_online && <Badge tone="neutral">Online event</Badge>}
              {!event.is_live && <Badge tone="warning">Coming soon</Badge>}
              {event.is_live && !event.registration_open && (
                <Badge tone="alert">Closed</Badge>
              )}
              {event.general_registration_covered && (
                <Badge tone="brand">Needs General Registration</Badge>
              )}
              {spotsLeft != null && spotsLeft <= 5 && spotsLeft > 0 && (
                <Badge tone="warning">{spotsLeft} spots left</Badge>
              )}
            </div>
            {/* Reviewed public copy: visible in masked session replay (D-024). */}
            <div data-ph-unmask>
              <h1 className="mt-4 font-display text-4xl font-semibold leading-tight text-foreground sm:text-5xl">
                {event.title}
              </h1>
              <p className="mt-4 text-lg text-muted">{event.short_description}</p>
            </div>
            <div className="mt-8">
              <RegisterCta
                eventId={event.id}
                slug={event.slug}
                category={event.category}
                isLoggedIn={!!profile}
                isLive={event.is_live}
                registrationOpen={event.registration_open}
                isFull={isFull}
                fee={soloFee}
                discountPaise={discountPaise}
                existing={activeRegistration}
                expiredIntent={expiredIntent}
                teamEnabled={event.team_enabled}
                isOnline={event.is_online}
                teamMin={event.team_min}
                teamMax={event.team_max}
                teamPrices={teamPrices}
                generalRegistrationCovered={event.general_registration_covered}
                generallyRegistered={isGeneralRegistrationId(profile?.participant_id)}
                head={
                  profile
                    ? {
                        id: profile.id,
                        participant_id: profile.participant_id ?? "",
                        full_name: profile.full_name,
                        email: profile.email,
                        college: profile.college,
                      }
                    : null
                }
              />
            </div>
          </div>
        </div>

        {/* Body */}
        <div className="mt-16 grid gap-12 lg:grid-cols-[1.4fr_1fr]">
          <div className="space-y-12" data-ph-unmask>
            {event.description && (
              <section>
                <h2 className="font-display text-2xl font-semibold text-foreground">
                  Overview
                </h2>
                <div className="mt-4 space-y-4 whitespace-pre-line text-base leading-relaxed text-muted">
                  {event.description}
                </div>
              </section>
            )}

            {rules.length > 0 && (
              <section>
                <h2 className="flex items-center gap-2 font-display text-2xl font-semibold text-foreground">
                  <ListChecks className="size-5 text-brand" /> Rules
                </h2>
                {/* Admin-authored paragraphs as written: no generated numbering;
                    line breaks inside a paragraph stay visible (D-022). */}
                <div className="mt-5 space-y-4 text-base leading-relaxed text-muted">
                  {rules.map((paragraph, i) => (
                    <p key={i} className="whitespace-pre-line break-words">
                      {paragraph}
                    </p>
                  ))}
                </div>
              </section>
            )}

            <EventCoordinators coordinators={event.coordinators} />
          </div>

          {/* Details rail */}
          <aside className="lg:sticky lg:top-24 lg:self-start">
            <div className="rounded-2xl border border-border bg-surface p-6">
              <h2 className="font-display text-lg font-semibold text-foreground">
                Event details
              </h2>
              <dl className="mt-5 space-y-4">
                {details.map((d) => (
                  <div key={d.label} className="flex items-start gap-3">
                    <d.icon className="mt-0.5 size-[18px] shrink-0 text-brand" />
                    <div>
                      <dt className="text-xs font-medium uppercase tracking-wide text-muted">
                        {d.label}
                      </dt>
                      <dd className="text-sm font-medium text-foreground">
                        {d.value}
                      </dd>
                    </div>
                  </div>
                ))}
              </dl>
            </div>
          </aside>
        </div>
      </Container>
    </article>
  );
}

/** Root → … → immediate-parent trail above the hero. */
function Breadcrumb({ ancestors }: { ancestors: EventRow[] }) {
  return (
    <nav className="mb-6 flex flex-wrap items-center gap-1.5 text-sm text-muted">
      <Link href="/events" className="hover:text-foreground">
        All events
      </Link>
      {ancestors.map((a) => (
        <span key={a.id} className="flex items-center gap-1.5">
          <ChevronRight className="size-3.5 shrink-0" />
          <Link href={`/events/${a.slug}`} className="hover:text-foreground">
            {a.title}
          </Link>
        </span>
      ))}
    </nav>
  );
}
