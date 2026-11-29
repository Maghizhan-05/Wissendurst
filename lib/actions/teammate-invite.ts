"use server";

import { revalidatePath } from "next/cache";
import { redirect } from "next/navigation";
import { createClient } from "@/lib/supabase/server";
import { resetSchema } from "@/lib/validation/auth";
import { INVITE_TOKEN_PATTERN } from "@/lib/teammates/invitation";

export type InviteAcceptState = { ok: false; expired?: boolean; error: string } | null;

const EXPIRED = "This invitation link has expired or was already used.";

/**
 * Step 1 of the app-owned teammate acceptance flow (0040). The one-time
 * token arrives in the POST body (read client-side from the URL fragment).
 * Any existing session in this browser is dropped first, so the verified
 * identity always gets a brand-new session. Fixed internal redirects only.
 */
export async function acceptTeammateInvitation(token: string): Promise<InviteAcceptState> {
  if (typeof token !== "string" || !INVITE_TOKEN_PATTERN.test(token)) return { ok: false, expired: true, error: EXPIRED };
  const supabase = await createClient();
  await supabase.auth.signOut({ scope: "local" });
  const { data, error } = await supabase.auth.verifyOtp({ type: "recovery", token_hash: token });
  if (error || !data.user) return { ok: false, expired: true, error: EXPIRED };
  revalidatePath("/", "layout");
  redirect("/invite/password");
}

/** Step 2: the teammate chooses their own first password. */
export async function setTeammatePassword(_prev: InviteAcceptState, formData: FormData): Promise<InviteAcceptState> {
  const parsed = resetSchema.safeParse({ password: formData.get("password"), confirm: formData.get("confirm") });
  if (!parsed.success) {
    const first = Object.values(parsed.error.flatten().fieldErrors).flat()[0];
    return { ok: false, error: first ?? "Choose a password of at least 8 characters." };
  }
  const supabase = await createClient();
  const {
    data: { user },
  } = await supabase.auth.getUser();
  if (!user) return { ok: false, expired: true, error: EXPIRED };
  const { error } = await supabase.auth.updateUser({ password: parsed.data.password });
  if (error) return { ok: false, error: "We couldn't save that password. Choose a different one and try again." };
  // Claim recorded in app data: resend is refused from now on.
  const { error: claimErr } = await supabase.rpc("complete_my_teammate_invitation");
  if (claimErr) console.info("teammate_invitation", { event: "claim", outcome: "failed" });
  // Every other session for this identity ends; this one continues.
  await supabase.auth.signOut({ scope: "others" });
  revalidatePath("/", "layout");
  redirect("/dashboard?welcome=1");
}
