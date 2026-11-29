import type { Metadata } from "next";
import { redirect } from "next/navigation";
import { createClient } from "@/lib/supabase/server";
import { InvitePasswordForm } from "@/components/auth/invite-accept";

export const metadata: Metadata = { title: "Choose your password", robots: { index: false, follow: false } };

export default async function InvitePasswordPage() {
  const supabase = await createClient();
  const {
    data: { user },
  } = await supabase.auth.getUser();
  // Only reachable with the fresh session from a verified invitation.
  if (!user) redirect("/invite");
  return <InvitePasswordForm />;
}
