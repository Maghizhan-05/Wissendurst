import { cache } from "react";
import { createClient as createAnonClient } from "@supabase/supabase-js";
import { createClient } from "@/lib/supabase/server";
import { DEFAULT_LANDING, mergeLanding, type LandingContent } from "@/lib/content/landing";
import { DEFAULT_ABOUT, mergeAbout, type AboutContent } from "@/lib/content/about";
import { EMPTY_APPEARANCE, mergeAppearance, type Appearance } from "@/lib/content/appearance";
import { EMPTY_SOCIAL, mergeSocial, type SocialSettings } from "@/lib/content/social";
import { DEFAULT_BACKGROUNDS, mergeBackgrounds, type SiteBackgrounds } from "@/lib/content/backgrounds";
import { DEFAULT_SCHEDULE, mergeSchedule, type ScheduleContent } from "@/lib/content/schedule";
import { DEFAULT_GUIDE, mergeGuide, type GuideContent } from "@/lib/content/guide";

/**
 * Reads the editable landing content, merged over built-in defaults. Resilient:
 * if the table isn't there yet or the query fails, returns the defaults so the
 * public site always renders.
 */
export async function getLandingContent(): Promise<LandingContent> {
  try {
    const supabase = await createClient();
    const { data } = await supabase
      .from("site_settings")
      .select("content")
      .eq("id", 1)
      .maybeSingle();
    return mergeLanding(data?.content ?? null);
  } catch {
    return DEFAULT_LANDING;
  }
}

/** Editable About-page content merged over defaults (defaults on any error). */
export async function getAboutContent(): Promise<AboutContent> {
  try {
    const supabase = await createClient();
    const { data, error } = await supabase
      .from("site_settings")
      .select("about")
      .eq("id", 1)
      .maybeSingle();
    if (error) return DEFAULT_ABOUT;
    return mergeAbout((data as { about?: unknown } | null)?.about ?? null);
  } catch {
    return DEFAULT_ABOUT;
  }
}

/**
 * Site colour overrides for the root layout. Uses a cookie-less public client
 * (site_settings is publicly readable) so it works for every route, and is
 * de-duplicated per request. Any failure → no overrides (design defaults).
 */
export const getAppearance = cache(async (): Promise<Appearance> => {
  try {
    const url = process.env.NEXT_PUBLIC_SUPABASE_URL;
    const key = process.env.NEXT_PUBLIC_SUPABASE_PUBLISHABLE_KEY;
    if (!url || !key) return EMPTY_APPEARANCE;
    const supabase = createAnonClient(url.trim(), key.trim(), {
      auth: { persistSession: false },
    });
    const { data, error } = await supabase
      .from("site_settings")
      .select("appearance")
      .eq("id", 1)
      .maybeSingle();
    if (error) return EMPTY_APPEARANCE;
    return mergeAppearance((data as { appearance?: unknown } | null)?.appearance ?? null);
  } catch {
    return EMPTY_APPEARANCE;
  }
});

/** Site background images (0033); defaults (no image) on any failure. */
export const getSiteBackgrounds = cache(async (): Promise<SiteBackgrounds> => {
  try {
    const url = process.env.NEXT_PUBLIC_SUPABASE_URL;
    const key = process.env.NEXT_PUBLIC_SUPABASE_PUBLISHABLE_KEY;
    if (!url || !key) return DEFAULT_BACKGROUNDS;
    const supabase = createAnonClient(url.trim(), key.trim(), {
      auth: { persistSession: false },
    });
    const { data, error } = await supabase
      .from("site_settings")
      .select("backgrounds")
      .eq("id", 1)
      .maybeSingle();
    if (error) return DEFAULT_BACKGROUNDS;
    return mergeBackgrounds((data as { backgrounds?: unknown } | null)?.backgrounds ?? null);
  } catch {
    return DEFAULT_BACKGROUNDS;
  }
});

/** Social links (0030) for the navbar; empty on any failure (menu hidden). */
export const getSocialSettings = cache(async (): Promise<SocialSettings> => {
  try {
    const url = process.env.NEXT_PUBLIC_SUPABASE_URL;
    const key = process.env.NEXT_PUBLIC_SUPABASE_PUBLISHABLE_KEY;
    if (!url || !key) return EMPTY_SOCIAL;
    const supabase = createAnonClient(url.trim(), key.trim(), {
      auth: { persistSession: false },
    });
    const { data, error } = await supabase
      .from("site_settings")
      .select("social")
      .eq("id", 1)
      .maybeSingle();
    if (error) return EMPTY_SOCIAL;
    return mergeSocial((data as { social?: unknown } | null)?.social ?? null);
  } catch {
    return EMPTY_SOCIAL;
  }
});

/** Schedule page wording (0031) merged over defaults; defaults on any error. */
export const getScheduleContent = cache(async (): Promise<ScheduleContent> => {
  try {
    const url = process.env.NEXT_PUBLIC_SUPABASE_URL;
    const key = process.env.NEXT_PUBLIC_SUPABASE_PUBLISHABLE_KEY;
    if (!url || !key) return DEFAULT_SCHEDULE;
    const supabase = createAnonClient(url.trim(), key.trim(), {
      auth: { persistSession: false },
    });
    const { data, error } = await supabase
      .from("site_settings")
      .select("schedule")
      .eq("id", 1)
      .maybeSingle();
    if (error) return DEFAULT_SCHEDULE;
    return mergeSchedule((data as { schedule?: unknown } | null)?.schedule ?? null);
  } catch {
    return DEFAULT_SCHEDULE;
  }
});

/**
 * "How to sign up" guide (0041) merged over defaults; defaults on any error.
 * Anonymous read of site_settings.guide only — no user, registration or
 * payment data.
 */
export const getGuideContent = cache(async (): Promise<GuideContent> => {
  try {
    const url = process.env.NEXT_PUBLIC_SUPABASE_URL;
    const key = process.env.NEXT_PUBLIC_SUPABASE_PUBLISHABLE_KEY;
    if (!url || !key) return DEFAULT_GUIDE;
    const supabase = createAnonClient(url.trim(), key.trim(), {
      auth: { persistSession: false },
    });
    const { data, error } = await supabase
      .from("site_settings")
      .select("guide")
      .eq("id", 1)
      .maybeSingle();
    if (error) return DEFAULT_GUIDE;
    return mergeGuide((data as { guide?: unknown } | null)?.guide ?? null);
  } catch {
    return DEFAULT_GUIDE;
  }
});
