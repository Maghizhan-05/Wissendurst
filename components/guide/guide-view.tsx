import Link from "next/link";
import Image from "next/image";
import { ArrowRight, ArrowUpRight } from "lucide-react";
import { Container } from "@/components/ui/container";
import { SectionHeading } from "@/components/ui/section-heading";
import { EmptyState } from "@/components/ui/misc";
import { guideImageUrl, visibleGuideSections, type GuideContent } from "@/lib/content/guide";
import { isExternalHref } from "@/lib/content/validation";

/** Public "How to sign up" guide (0041). Plain text only — never HTML. */
export function GuideView({ guide, supabaseUrl }: { guide: GuideContent; supabaseUrl: string | undefined }) {
  const sections = visibleGuideSections(guide);
  return (
    // Public CMS copy: visible in masked session replay (D-024).
    <div className="py-14 md:py-20" data-ph-unmask>
      <Container>
        <SectionHeading eyebrow="Getting started" title={guide.heading} description={guide.intro || undefined} />
        {sections.length === 0 ? (
          <div className="mt-12">
            <EmptyState title="Guide coming soon" description="Sign-up instructions will appear here." />
          </div>
        ) : (
          <ol className="mx-auto mt-12 max-w-3xl space-y-6">
            {sections.map((s, i) => {
              const img = guideImageUrl(supabaseUrl, s.image);
              const label = s.linkLabel || "Open";
              return (
                <li key={s.id} className="rounded-2xl border border-border bg-surface p-6">
                  <div className="flex items-start gap-4">
                    <span
                      aria-hidden
                      className="flex size-9 shrink-0 items-center justify-center rounded-full bg-brand/12 font-mono text-sm font-semibold text-brand"
                    >
                      {i + 1}
                    </span>
                    <div className="min-w-0 flex-1">
                      <h2 className="font-display text-xl font-semibold text-foreground">{s.heading}</h2>
                      {s.body && <p className="mt-2 whitespace-pre-line break-words leading-relaxed text-muted">{s.body}</p>}
                      {img && (
                        <Image
                          src={img}
                          alt={s.imageAlt}
                          width={960}
                          height={540}
                          sizes="(min-width: 768px) 720px, 100vw"
                          className="mt-4 h-auto w-full rounded-xl border border-border"
                        />
                      )}
                      {s.linkHref &&
                        (isExternalHref(s.linkHref) ? (
                          <a
                            href={s.linkHref}
                            target="_blank"
                            rel="noopener noreferrer"
                            className="mt-4 inline-flex min-h-11 items-center gap-1 font-medium text-brand underline-offset-4 hover:underline"
                          >
                            {label} <ArrowUpRight className="size-4" aria-hidden />
                            <span className="sr-only">(opens in a new tab)</span>
                          </a>
                        ) : (
                          <Link
                            href={s.linkHref}
                            className="mt-4 inline-flex min-h-11 items-center gap-1 font-medium text-brand underline-offset-4 hover:underline"
                          >
                            {label} <ArrowRight className="size-4" aria-hidden />
                          </Link>
                        ))}
                    </div>
                  </div>
                </li>
              );
            })}
          </ol>
        )}
      </Container>
    </div>
  );
}
