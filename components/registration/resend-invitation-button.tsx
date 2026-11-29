"use client";

import { useState, useTransition } from "react";
import { toast } from "sonner";
import { Mail } from "lucide-react";
import { Button } from "@/components/ui/button";
import { resendTeammateInvitation } from "@/lib/actions/teammates";

/**
 * Resend a teammate's account-setup invitation (0040). Visible only while
 * the invitation is unclaimed; the server enforces authorization, the
 * cooldown and claim state, and reports a typed outcome.
 */
export function ResendInvitationButton({
  profileId,
  coolingDown,
  label = "Resend invitation",
}: {
  profileId: string;
  /** Sent within the cooldown (computed on the server). */
  coolingDown: boolean;
  label?: string;
}) {
  const [pending, start] = useTransition();
  const [done, setDone] = useState<string | null>(null);

  return (
    <div className="flex flex-wrap items-center gap-2">
      <Button
        type="button"
        size="sm"
        variant="secondary"
        loading={pending}
        disabled={done === "already_claimed"}
        onClick={() =>
          start(async () => {
            const r = await resendTeammateInvitation(profileId);
            setDone(r.status);
            if (r.ok) toast.success(r.message);
            else toast.error(r.message);
          })
        }
      >
        <Mail className="size-4" aria-hidden /> {label}
      </Button>
      <span className="text-xs text-muted">
        {coolingDown && !done ? "Sent recently — you can resend after a few minutes." : "Account not set up yet."}
      </span>
    </div>
  );
}
