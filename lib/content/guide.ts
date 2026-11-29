import { z } from "zod";
import { isSafeHref } from "./validation.ts";

/**
 * Public "How to sign up" guide (0041, site_settings.guide). Structured,
 * plain-text sections only — rendered as text, never HTML. Mirrors
 * public.site_guide_error: ≤ 12 sections, bounded text, safe links (site
 * path or https:// without credentials) and images stored in the public
 * site-images bucket under guide/.
 */

export const GUIDE_MAX_SECTIONS = 12;
export const GUIDE_IMAGE_PATH = /^guide\/[A-Za-z0-9._-]{1,100}$/;

const singleLine = /^[^\u0000-\u001f\u007f]*$/;
const multiLine = /^[^\u0000-\u0009\u000b-\u001f\u007f]*$/;
const line = (label: string, min: number, max: number) =>
  z
    .string()
    .trim()
    .min(min, `${label} can't be empty`)
    .max(max, `${label} can be at most ${max} characters`)
    .regex(singleLine, `${label} can't contain control characters`);
const para = (label: string, max: number) =>
  z
    .string()
    .trim()
    .max(max, `${label} can be at most ${max} characters`)
    .regex(multiLine, `${label} can't contain control characters`);

export const guideSectionSchema = z
  .object({
    id: z.string().regex(/^[a-z0-9][a-z0-9-]{0,39}$/, "Invalid section id"),
    heading: line("Section heading", 1, 80),
    body: para("Section text", 2000),
    image: z.string().regex(GUIDE_IMAGE_PATH, "Upload the image again").nullable(),
    imageAlt: line("Image description", 0, 160),
    linkLabel: line("Link label", 0, 60),
    linkHref: z
      .string()
      .refine(isSafeHref, "Use a site path starting with / or an https:// link")
      .nullable(),
    visible: z.boolean(),
  })
  .strict();
export type GuideSection = z.infer<typeof guideSectionSchema>;

export const guideSchema = z
  .object({
    heading: line("Page heading", 1, 80),
    intro: para("Introduction", 400),
    sections: z
      .array(guideSectionSchema)
      .max(GUIDE_MAX_SECTIONS, `At most ${GUIDE_MAX_SECTIONS} sections`)
      .refine((s) => new Set(s.map((x) => x.id)).size === s.length, "Each section needs its own id"),
  })
  .strict();
export type GuideContent = z.infer<typeof guideSchema>;

const step = (id: string, heading: string, body: string, linkLabel = "", linkHref: string | null = null): GuideSection => ({
  id,
  heading,
  body,
  image: null,
  imageAlt: "",
  linkLabel,
  linkHref,
  visible: true,
});

export const DEFAULT_GUIDE: GuideContent = {
  heading: "How to sign up",
  intro: "One account and one participant ID cover every Wissendurst'27 event. It takes a few minutes.",
  sections: [
    step(
      "create-account",
      "Create your account",
      "Open Sign up and enter your name, email, phone (WhatsApp), college, course and year, and choose a password.",
      "Sign up",
      "/signup",
    ),
    step(
      "id-card",
      "Upload your college ID card",
      "Add a clear photo of your college ID card (PNG, JPG or WebP, up to 5 MB). It stays private and is only used for event verification.",
    ),
    step(
      "participant-id",
      "Get your participant ID",
      "Your participant ID is issued as soon as you sign up. Keep it handy — teammates use it to add you to a team.",
    ),
    step(
      "register",
      "Register for events",
      "Browse the events, register solo or as a team head, and complete the payment shown on your registration.",
      "Browse events",
      "/events",
    ),
  ],
};

/**
 * Stored value → guide. Heading/intro fall back on their own; invalid
 * sections are dropped (order kept). No or malformed sections → defaults.
 */
export function mergeGuide(stored: unknown): GuideContent {
  if (typeof stored !== "object" || stored === null || Array.isArray(stored)) return DEFAULT_GUIDE;
  const s = stored as Record<string, unknown>;
  const heading = guideSchema.shape.heading.safeParse(s.heading);
  const intro = guideSchema.shape.intro.safeParse(s.intro);
  let sections = DEFAULT_GUIDE.sections;
  if (Array.isArray(s.sections)) {
    const seen = new Set<string>();
    sections = [];
    for (const raw of s.sections.slice(0, GUIDE_MAX_SECTIONS)) {
      const p = guideSectionSchema.safeParse(raw);
      if (p.success && !seen.has(p.data.id)) {
        seen.add(p.data.id);
        sections.push(p.data);
      }
    }
  }
  return {
    heading: heading.success ? heading.data : DEFAULT_GUIDE.heading,
    intro: intro.success ? intro.data : DEFAULT_GUIDE.intro,
    sections,
  };
}

export function visibleGuideSections(g: GuideContent): GuideSection[] {
  return g.sections.filter((s) => s.visible);
}

/** Public URL of a guide image, or null if the path/base isn't safe. */
export function guideImageUrl(supabaseUrl: string | undefined, path: string | null): string | null {
  if (!supabaseUrl || !path || !GUIDE_IMAGE_PATH.test(path) || path.includes("..")) return null;
  const base = supabaseUrl.trim().replace(/\/+$/, "");
  if (!/^https:\/\/[A-Za-z0-9.-]+(:\d+)?$/.test(base)) return null;
  return `${base}/storage/v1/object/public/site-images/${path}`;
}
