import type { Metadata } from "next";
import { InviteAccept } from "@/components/auth/invite-accept";

export const metadata: Metadata = { title: "Join your team", robots: { index: false, follow: false } };

export default function InvitePage() {
  return <InviteAccept />;
}
