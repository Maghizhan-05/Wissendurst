import type { Metadata } from "next";
import { GuideView } from "@/components/guide/guide-view";
import { getGuideContent } from "@/lib/data/settings";

export async function generateMetadata(): Promise<Metadata> {
  const guide = await getGuideContent();
  return { title: guide.heading, description: guide.intro || "How to sign up for Wissendurst'27." };
}

export default async function GuidePage() {
  const guide = await getGuideContent();
  return <GuideView guide={guide} supabaseUrl={process.env.NEXT_PUBLIC_SUPABASE_URL} />;
}
