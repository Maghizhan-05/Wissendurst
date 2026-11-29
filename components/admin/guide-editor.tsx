"use client";

import { useActionState, useEffect, useState, useTransition } from "react";
import Image from "next/image";
import { toast } from "sonner";
import { ArrowDown, ArrowUp, Eye, EyeOff, ImagePlus, Plus, RotateCcw, Trash2 } from "lucide-react";
import { Button } from "@/components/ui/button";
import { Card } from "@/components/ui/card";
import { Input, Label, Textarea } from "@/components/ui/field";
import { updateGuideContent, uploadGuideImage, type ContentState } from "@/lib/actions/content";
import {
  DEFAULT_GUIDE,
  GUIDE_MAX_SECTIONS,
  guideImageUrl,
  guideSchema,
  type GuideContent,
  type GuideSection,
} from "@/lib/content/guide";
import { newStableId } from "@/lib/content/validation";

/** Editor for the public "How to sign up" guide (0041). Plain text only. */
export function GuideEditor({ initial, supabaseUrl }: { initial: GuideContent; supabaseUrl: string | undefined }) {
  const [guide, setGuide] = useState<GuideContent>(initial);
  const [state, formAction, pending] = useActionState<ContentState, FormData>(updateGuideContent, null);
  const [uploading, startUpload] = useTransition();

  useEffect(() => {
    if (!state) return;
    if (state.ok) toast.success(state.message);
    else toast.error(state.error);
  }, [state]);

  const parsed = guideSchema.safeParse(guide);
  const firstError = parsed.success ? null : parsed.error.issues[0];
  const errorText = firstError
    ? `${firstError.path.map((p) => (typeof p === "number" ? `Section ${p + 1}` : String(p))).join(" › ")}: ${firstError.message}`
    : null;

  const setSection = (i: number, patch: Partial<GuideSection>) =>
    setGuide((g) => ({ ...g, sections: g.sections.map((s, k) => (k === i ? { ...s, ...patch } : s)) }));
  const move = (i: number, d: -1 | 1) =>
    setGuide((g) => {
      const next = [...g.sections];
      const j = i + d;
      if (j < 0 || j >= next.length) return g;
      [next[i], next[j]] = [next[j], next[i]];
      return { ...g, sections: next };
    });

  function upload(i: number, file: File | undefined) {
    if (!file) return;
    const fd = new FormData();
    fd.set("file", file);
    startUpload(async () => {
      const r = await uploadGuideImage(fd);
      if (!r.ok) {
        toast.error(r.error);
        return;
      }
      setSection(i, { image: r.path });
      toast.success("Image uploaded — save the guide to publish it.");
    });
  }

  return (
    <form action={formAction} className="space-y-6">
      <input type="hidden" name="guide" value={JSON.stringify(guide)} />
      <Card className="space-y-4">
        <div className="flex items-center justify-between gap-3">
          <h2 className="font-display text-lg font-semibold text-foreground">Page</h2>
          <button
            type="button"
            onClick={() => setGuide(DEFAULT_GUIDE)}
            className="inline-flex min-h-11 items-center gap-1 text-sm text-muted hover:text-foreground"
          >
            <RotateCcw className="size-4" aria-hidden /> Restore default guide
          </button>
        </div>
        <div>
          <Label htmlFor="guide-heading">Heading</Label>
          <Input id="guide-heading" value={guide.heading} maxLength={80} onChange={(e) => setGuide({ ...guide, heading: e.target.value })} />
        </div>
        <div>
          <Label htmlFor="guide-intro">Introduction</Label>
          <Textarea id="guide-intro" value={guide.intro} maxLength={400} rows={3} onChange={(e) => setGuide({ ...guide, intro: e.target.value })} />
        </div>
      </Card>

      {guide.sections.map((s, i) => {
        const id = `guide-${s.id}`;
        const preview = guideImageUrl(supabaseUrl, s.image);
        return (
          <Card key={s.id} className="space-y-4">
            <div className="flex flex-wrap items-center justify-between gap-2">
              <h2 className="font-display text-lg font-semibold text-foreground">
                Section {i + 1}
                {!s.visible && <span className="ml-2 text-sm font-normal text-muted">(hidden)</span>}
              </h2>
              <div className="flex items-center gap-1">
                <Button type="button" size="sm" variant="ghost" onClick={() => move(i, -1)} disabled={i === 0} aria-label={`Move section ${i + 1} up`}>
                  <ArrowUp className="size-4" aria-hidden />
                </Button>
                <Button
                  type="button"
                  size="sm"
                  variant="ghost"
                  onClick={() => move(i, 1)}
                  disabled={i === guide.sections.length - 1}
                  aria-label={`Move section ${i + 1} down`}
                >
                  <ArrowDown className="size-4" aria-hidden />
                </Button>
                <Button
                  type="button"
                  size="sm"
                  variant="ghost"
                  onClick={() => setSection(i, { visible: !s.visible })}
                  aria-pressed={!s.visible}
                  aria-label={s.visible ? `Hide section ${i + 1}` : `Show section ${i + 1}`}
                >
                  {s.visible ? <Eye className="size-4" aria-hidden /> : <EyeOff className="size-4" aria-hidden />}
                </Button>
                <Button
                  type="button"
                  size="sm"
                  variant="ghost"
                  onClick={() => setGuide((g) => ({ ...g, sections: g.sections.filter((_, k) => k !== i) }))}
                  aria-label={`Remove section ${i + 1}`}
                >
                  <Trash2 className="size-4" aria-hidden />
                </Button>
              </div>
            </div>
            <div>
              <Label htmlFor={`${id}-heading`}>Heading</Label>
              <Input id={`${id}-heading`} value={s.heading} maxLength={80} onChange={(e) => setSection(i, { heading: e.target.value })} />
            </div>
            <div>
              <Label htmlFor={`${id}-body`}>Text</Label>
              <Textarea id={`${id}-body`} value={s.body} maxLength={2000} rows={4} onChange={(e) => setSection(i, { body: e.target.value })} />
              <p className="mt-1 text-xs text-muted">Plain text. Line breaks are kept.</p>
            </div>
            <div className="grid gap-4 sm:grid-cols-2">
              <div>
                <Label htmlFor={`${id}-label`}>Link label (optional)</Label>
                <Input id={`${id}-label`} value={s.linkLabel} maxLength={60} onChange={(e) => setSection(i, { linkLabel: e.target.value })} />
              </div>
              <div>
                <Label htmlFor={`${id}-href`}>Link (optional)</Label>
                <Input
                  id={`${id}-href`}
                  value={s.linkHref ?? ""}
                  placeholder="/signup or https://…"
                  maxLength={300}
                  onChange={(e) => setSection(i, { linkHref: e.target.value === "" ? null : e.target.value })}
                />
              </div>
            </div>
            <div className="space-y-2">
              <Label htmlFor={`${id}-image`}>Image (optional)</Label>
              {preview && (
                <Image src={preview} alt="" width={480} height={270} className="h-auto w-full max-w-sm rounded-lg border border-border" />
              )}
              <div className="flex flex-wrap items-center gap-2">
                <label className="inline-flex min-h-11 cursor-pointer items-center gap-2 rounded-md border border-border px-3 text-sm text-foreground hover:border-brand/50">
                  <ImagePlus className="size-4 text-brand" aria-hidden /> {s.image ? "Replace image" : "Upload image"}
                  <input
                    id={`${id}-image`}
                    type="file"
                    accept="image/png,image/jpeg,image/webp"
                    className="sr-only"
                    disabled={uploading}
                    onChange={(e) => upload(i, e.target.files?.[0])}
                  />
                </label>
                {s.image && (
                  <Button type="button" size="sm" variant="ghost" onClick={() => setSection(i, { image: null, imageAlt: "" })}>
                    Remove image
                  </Button>
                )}
              </div>
              {s.image && (
                <div>
                  <Label htmlFor={`${id}-alt`}>Image description</Label>
                  <Input id={`${id}-alt`} value={s.imageAlt} maxLength={160} onChange={(e) => setSection(i, { imageAlt: e.target.value })} />
                </div>
              )}
            </div>
          </Card>
        );
      })}

      <div className="flex flex-wrap items-center justify-between gap-3">
        <Button
          type="button"
          variant="secondary"
          disabled={guide.sections.length >= GUIDE_MAX_SECTIONS}
          onClick={() =>
            setGuide((g) => ({
              ...g,
              sections: [
                ...g.sections,
                { id: newStableId("step"), heading: "New step", body: "", image: null, imageAlt: "", linkLabel: "", linkHref: null, visible: true },
              ],
            }))
          }
        >
          <Plus className="size-4" aria-hidden /> Add section
        </Button>
        <div className="flex items-center gap-3">
          {errorText && (
            <p className="text-sm text-alert" role="alert">
              {errorText}
            </p>
          )}
          <Button type="submit" loading={pending} disabled={!parsed.success || uploading}>
            Save guide
          </Button>
        </div>
      </div>
    </form>
  );
}
