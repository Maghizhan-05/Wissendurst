"use client";

import { useId, useRef, useState, useTransition } from "react";
import { toast } from "sonner";
import { IdCard, UploadCloud, UserPlus, X } from "lucide-react";
import { Button } from "@/components/ui/button";
import { Field, Input, Label, Select } from "@/components/ui/field";
import { YEARS } from "@/components/auth/signup-form";
import { inviteNewTeammate } from "@/lib/actions/teammates";
import type { TeamMember } from "@/lib/actions/registration";
import { NO_CAPTURE_CLASS } from "@/lib/analytics/privacy";

/**
 * Online team events (0040): the head enters a teammate who has no account
 * yet — the same details sign-up requires, including the college ID card —
 * and confirms the teammate agreed. The teammate is emailed a link to choose
 * their own password once the team is saved.
 */
export function NewTeammateForm({
  eventId,
  headRegistrationId,
  disabled,
  onAdd,
}: {
  eventId: string;
  headRegistrationId?: string;
  disabled: boolean;
  onAdd: (m: TeamMember) => void;
}) {
  const [open, setOpen] = useState(false);
  const [idCardName, setIdCardName] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [pending, start] = useTransition();
  const formRef = useRef<HTMLFormElement>(null);
  const uid = useId();
  const f = (name: string) => `${uid}-${name}`;

  if (!open) {
    return (
      <button
        type="button"
        onClick={() => setOpen(true)}
        disabled={disabled}
        className="mt-2 inline-flex min-h-11 items-center gap-1.5 text-sm font-medium text-brand underline-offset-4 hover:underline disabled:opacity-50"
      >
        <UserPlus className="size-4" aria-hidden /> Teammate doesn&apos;t have an account yet?
      </button>
    );
  }

  return (
    <form
      ref={formRef}
      className={`mt-3 space-y-4 rounded-xl border border-border bg-surface-2/40 p-4 ${NO_CAPTURE_CLASS}`}
      aria-labelledby={f("title")}
      onSubmit={(e) => {
        e.preventDefault();
        const data = new FormData(e.currentTarget);
        setError(null);
        start(async () => {
          const res = await inviteNewTeammate(data);
          if (!res.ok) {
            setError(res.error);
            return;
          }
          onAdd(res.member);
          toast.success(`${res.member.full_name} added (${res.member.participant_id}). They'll get an email to set a password once you save the team.`);
          formRef.current?.reset();
          setIdCardName(null);
          setOpen(false);
        });
      }}
    >
      <div className="flex items-start justify-between gap-3">
        <div>
          <p id={f("title")} className="text-sm font-semibold text-foreground">New teammate</p>
          <p className="mt-0.5 text-xs text-muted">
            For online events only. We create their account (they choose their own password later) and give them a
            participant ID straight away.
          </p>
        </div>
        <button
          type="button"
          onClick={() => setOpen(false)}
          aria-label="Close new teammate form"
          className="inline-flex size-11 shrink-0 items-center justify-center rounded-md text-muted hover:bg-surface-2 sm:size-9"
        >
          <X className="size-4" aria-hidden />
        </button>
      </div>
      <input type="hidden" name="event_id" value={eventId} />
      {headRegistrationId && <input type="hidden" name="head_registration_id" value={headRegistrationId} />}
      <Field label="Full name" htmlFor={f("full_name")} required>
        <Input id={f("full_name")} name="full_name" autoComplete="off" required />
      </Field>
      <Field label="Email" htmlFor={f("email")} hint="Their invitation is sent here" required>
        <Input id={f("email")} name="email" type="email" autoComplete="off" required />
      </Field>
      <Field label="Phone (WhatsApp)" htmlFor={f("phone")} required>
        <Input id={f("phone")} name="phone" type="tel" autoComplete="off" required />
      </Field>
      <Field label="College" htmlFor={f("college")} required>
        <Input id={f("college")} name="college" required />
      </Field>
      <div className="grid grid-cols-2 gap-4">
        <Field label="Course" htmlFor={f("course")} required>
          <Input id={f("course")} name="course" placeholder="MBBS" required />
        </Field>
        <Field label="Year" htmlFor={f("year")} required>
          <Select id={f("year")} name="year" defaultValue="" required>
            <option value="" disabled>
              Select
            </option>
            {YEARS.map((y) => (
              <option key={y} value={y}>
                {y}
              </option>
            ))}
          </Select>
        </Field>
      </div>
      <div>
        <Label htmlFor={f("id_card")}>
          Their college ID card <span className="ml-0.5 text-alert">*</span>
        </Label>
        <label
          htmlFor={f("id_card")}
          className="flex cursor-pointer items-center gap-3 rounded-xl border border-dashed border-border bg-surface px-4 py-3 transition-colors hover:border-brand/50"
        >
          {idCardName ? <IdCard className="size-5 shrink-0 text-brand" aria-hidden /> : <UploadCloud className="size-5 shrink-0 text-brand" aria-hidden />}
          <span className="min-w-0 flex-1 truncate text-sm text-foreground">{idCardName ?? "Upload a photo of their ID card"}</span>
          <span className="text-xs text-muted">PNG/JPG · 5 MB</span>
          <input
            id={f("id_card")}
            name="id_card"
            type="file"
            accept="image/png,image/jpeg,image/webp"
            required
            className="sr-only"
            onChange={(e) => setIdCardName(e.target.files?.[0]?.name ?? null)}
          />
        </label>
        <p className="mt-1 text-xs text-muted">Kept private for event verification.</p>
      </div>
      <label className="flex items-start gap-2 text-sm text-foreground">
        <input type="checkbox" name="teammate_consent" required className="mt-0.5 size-4 accent-[var(--brand)]" />
        <span>
          My teammate agreed to join this team and to have an account created with these details, and the details and
          ID card are accurate.
        </span>
      </label>
      {error && (
        <p className="rounded-lg border border-alert/30 bg-alert/10 px-3 py-2 text-sm text-alert" role="alert">
          {error}
        </p>
      )}
      <Button type="submit" variant="secondary" loading={pending} className="w-full sm:w-auto">
        <UserPlus className="size-4" aria-hidden /> Add new teammate
      </Button>
    </form>
  );
}
