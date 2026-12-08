"use client";

import { useActionState, useEffect, useId } from "react";
import { toast } from "sonner";
import { Button } from "@/components/ui/button";
import { Card } from "@/components/ui/card";
import { Input, Label } from "@/components/ui/field";
import { saveDefaultEventUpi } from "@/lib/actions/payment-settings";
import type { GrActionState } from "@/lib/actions/general-registration";
import { DEFAULT_UPI_READ_ONLY_COPY, defaultUpiControl } from "@/lib/default-event-upi";

/**
 * Site-default event UPI (D-035). Super admins get an inline editor; any
 * other admin on this page sees the stored value read-only.
 */
export function DefaultEventUpiForm({ stored, canEdit }: { stored: string | null; canEdit: boolean }) {
  const id = useId();
  const control = defaultUpiControl({ isSuper: canEdit, stored });
  const [state, action, pending] = useActionState<GrActionState, FormData>(saveDefaultEventUpi, null);
  useEffect(() => {
    if (state?.ok) toast.success(state.message);
    else if (state && !state.ok) toast.error(state.error);
  }, [state]);

  return (
    <Card className="space-y-4">
      <div>
        <h2 className="font-display text-lg font-semibold text-foreground">Site default event UPI</h2>
        <p className="mt-0.5 text-sm text-muted">
          Used for event payments that don&rsquo;t have their own UPI ID. It must differ from General
          Registration&rsquo;s dedicated UPI ID.
        </p>
      </div>
      {control.editable ? (
        <form action={action} className="flex flex-col gap-3 sm:flex-row sm:items-end">
          <div className="min-w-0 flex-1">
            <Label htmlFor={`${id}-default-upi`}>Default UPI ID</Label>
            <Input
              id={`${id}-default-upi`}
              name="default_upi_id"
              maxLength={320}
              spellCheck={false}
              autoComplete="off"
              required
              defaultValue={control.value ?? ""}
              className="font-mono"
            />
          </div>
          <Button type="submit" loading={pending}>
            Save default
          </Button>
        </form>
      ) : (
        <div>
          <p className="text-xs font-medium uppercase tracking-wide text-muted">Default UPI ID</p>
          <p className="mt-1 font-mono text-sm text-foreground">{control.value ?? "Not set"}</p>
          <p className="mt-2 text-xs text-muted">{DEFAULT_UPI_READ_ONLY_COPY}.</p>
        </div>
      )}
    </Card>
  );
}
