import type { Metadata } from "next";
import { ContentNav } from "@/components/admin/content-nav";
import { GuideEditor } from "@/components/admin/guide-editor";
import { getGuideContent } from "@/lib/data/settings";
import { requireScope } from "@/lib/auth";

export const metadata: Metadata = { title: "Admin · Sign-up guide" };

export default async function AdminGuidePage() {
  await requireScope("content");
  const guide = await getGuideContent();
  return (
    <div className="mx-auto max-w-3xl space-y-6">
      <ContentNav
        active="/admin/content/guide"
        title="Site content"
        description="The public “How to sign up” page linked from the home page. Plain text sections, shown in this order."
      />
      <GuideEditor initial={guide} supabaseUrl={process.env.NEXT_PUBLIC_SUPABASE_URL} />
    </div>
  );
}
