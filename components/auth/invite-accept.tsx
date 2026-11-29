"use client";

import { useActionState, useEffect, useState, useTransition } from "react";
import Link from "next/link";
import { Button } from "@/components/ui/button";
import { Field, Input } from "@/components/ui/field";
import { parseInviteFragment } from "@/lib/teammates/invitation";
import {
  acceptTeammateInvitation,
  setTeammatePassword,
  type InviteAcceptState,
} from "@/lib/actions/teammate-invite";

function ExpiredHelp({ message }: { message: string }) {
  return (
    <div className="mt-6 space-y-3 rounded-lg border border-alert/30 bg-alert/10 p-4 text-sm text-foreground" role="alert">
      <p className="font-medium text-alert">{message}</p>
      <p>
        Invitation links work once and expire after a short time. Ask your team head to use{" "}
        <strong>Resend invitation</strong> on their registration, or reset your password with the email the
        invitation was sent to.
      </p>
      <p className="flex flex-wrap gap-4">
        <Link href="/forgot-password" className="font-medium text-brand underline-offset-4 hover:underline">
          Reset password
        </Link>
        <Link href="/login" className="font-medium text-brand underline-offset-4 hover:underline">
          Sign in
        </Link>
      </p>
    </div>
  );
}

/**
 * Reads the one-time token from the URL fragment (never sent to a server),
 * removes it from the address bar, and verifies it only when the teammate
 * presses the button — link scanners that prefetch the page can't use it.
 */
export function InviteAccept() {
  const [token, setToken] = useState<string | null | undefined>(undefined);
  const [state, setState] = useState<InviteAcceptState>(null);
  const [pending, start] = useTransition();

  useEffect(() => {
    const found = parseInviteFragment(window.location.hash);
    if (window.location.hash) window.history.replaceState(null, "", window.location.pathname);
    // Reading the fragment is only possible after mount.
    // eslint-disable-next-line react-hooks/set-state-in-effect
    setToken(found);
  }, []);

  return (
    <div>
      <h1 className="font-display text-3xl font-semibold text-foreground">Join your team</h1>
      <p className="mt-2 text-sm text-muted">
        Your team head added you to an online event on Wissendurst&apos;27. Set up your account by choosing your own
        password.
      </p>
      {token === null || state?.expired ? (
        <ExpiredHelp message={state?.error ?? "This invitation link has expired or was already used."} />
      ) : (
        <Button
          type="button"
          className="mt-8 w-full"
          withArrow
          loading={pending || token === undefined}
          disabled={!token}
          onClick={() => token && start(async () => setState(await acceptTeammateInvitation(token)))}
        >
          Set up my account
        </Button>
      )}
    </div>
  );
}

export function InvitePasswordForm() {
  const [state, action, pending] = useActionState<InviteAcceptState, FormData>(setTeammatePassword, null);
  if (state?.expired) return <ExpiredHelp message={state.error} />;
  return (
    <div>
      <h1 className="font-display text-3xl font-semibold text-foreground">Choose your password</h1>
      <p className="mt-2 text-sm text-muted">You&apos;ll use your email and this password to sign in from now on.</p>
      <form action={action} className="mt-8 space-y-4">
        <Field label="Password" htmlFor="password" hint="At least 8 characters" required>
          <Input id="password" name="password" type="password" autoComplete="new-password" required />
        </Field>
        <Field label="Confirm password" htmlFor="confirm" required>
          <Input id="confirm" name="confirm" type="password" autoComplete="new-password" required />
        </Field>
        {state && !state.ok && (
          <p className="rounded-lg border border-alert/30 bg-alert/10 px-3 py-2 text-sm text-alert" role="alert">
            {state.error}
          </p>
        )}
        <Button type="submit" className="w-full" loading={pending} withArrow>
          Save password
        </Button>
      </form>
    </div>
  );
}
