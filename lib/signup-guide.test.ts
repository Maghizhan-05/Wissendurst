// Unit tests — run with `npm run test:unit` (node --test, no build step).
// D-032 C: public "How to sign up" guide (/guide), admin-editable structured
// plain-text sections (0041, site_settings.guide). No raw HTML, safe links and
// images, malformed-value fallback, ordering/visibility, content-scope saves,
// and the public page never reads registrations or payments.
import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import {
  DEFAULT_GUIDE,
  GUIDE_MAX_SECTIONS,
  guideSchema,
  mergeGuide,
  visibleGuideSections,
  guideImageUrl,
} from "./content/guide.ts";

const ROOT = new URL("../", import.meta.url).pathname;
const read = (f: string) => readFileSync(ROOT + f, "utf8");
const sec = (over: Record<string, unknown> = {}) => ({
  id: "step-1", heading: "Create your account", body: "Open Sign up.\nFill every field.", image: null,
  imageAlt: "", linkLabel: "Sign up", linkHref: "/signup", visible: true, ...over,
});

test("defaults are a complete, valid guide pointing at real routes", () => {
  assert.ok(guideSchema.safeParse(DEFAULT_GUIDE).success);
  assert.ok(DEFAULT_GUIDE.sections.length >= 3);
  assert.ok(DEFAULT_GUIDE.sections.every((s) => s.visible));
  assert.ok(DEFAULT_GUIDE.sections.some((s) => s.linkHref === "/signup"));
});

test("malformed or missing stored values fall back without breaking the page", () => {
  for (const bad of [null, undefined, "x", 7, [], { sections: "nope" }, { heading: 5 }]) {
    const g = mergeGuide(bad);
    assert.equal(g.heading, DEFAULT_GUIDE.heading);
    assert.deepEqual(g.sections, DEFAULT_GUIDE.sections);
  }
  const g = mergeGuide({ heading: "Join us", sections: [sec(), sec({ id: "bad id" }), sec({ id: "s2", linkHref: "javascript:alert(1)" }), sec({ id: "s3" })] });
  assert.equal(g.heading, "Join us");
  assert.equal(g.intro, DEFAULT_GUIDE.intro, "missing intro keeps the default");
  assert.deepEqual(g.sections.map((s) => s.id), ["step-1", "s3"], "invalid sections dropped, order kept");
  assert.deepEqual(mergeGuide({ sections: [] }).sections, [], "an explicitly empty guide stays empty");
});

test("limits, plain text and duplicates are enforced on save", () => {
  assert.ok(guideSchema.safeParse({ heading: "H", intro: "", sections: [sec()] }).success);
  const bad: unknown[] = [
    { heading: "", intro: "", sections: [] },
    { heading: "H", intro: "x".repeat(401), sections: [] },
    { heading: "H", intro: "", sections: Array.from({ length: GUIDE_MAX_SECTIONS + 1 }, (_, i) => sec({ id: `s-${i}` })) },
    { heading: "H", intro: "", sections: [sec({ heading: "h".repeat(81) })] },
    { heading: "H", intro: "", sections: [sec({ body: "b".repeat(2001) })] },
    { heading: "H", intro: "", sections: [sec({ body: "tab\there" })] },
    { heading: "H", intro: "", sections: [sec(), sec()] },
    { heading: "H", intro: "", sections: [sec({ html: "<b>x</b>" })] },
    { heading: "H", intro: "", sections: [sec()], html: "<b>x</b>" },
  ];
  for (const b of bad) assert.equal(guideSchema.safeParse(b).success, false, JSON.stringify(b).slice(0, 80));
});

test("only safe links and bucket images are accepted", () => {
  const ok = (o: Record<string, unknown>) => guideSchema.safeParse({ heading: "H", intro: "", sections: [sec(o)] }).success;
  assert.ok(ok({ linkHref: "/events?category=quiz" }));
  assert.ok(ok({ linkHref: "https://example.org/help" }));
  assert.ok(ok({ linkHref: null, linkLabel: "" }));
  for (const href of ["javascript:alert(1)", "http://example.org", "//evil.test", "https://u:p@example.org", "/\\evil", " /signup", "data:text/html,x"]) {
    assert.equal(ok({ linkHref: href }), false, href);
  }
  assert.ok(ok({ image: "guide/step-1.png" }));
  for (const img of ["https://evil.test/x.png", "backgrounds/x.png", "guide/../x.png", "guide/a b.png"]) {
    assert.equal(ok({ image: img }), false, img);
  }
  assert.equal(guideImageUrl("https://abc.supabase.co", "guide/step-1.png"), "https://abc.supabase.co/storage/v1/object/public/site-images/guide/step-1.png");
  assert.equal(guideImageUrl("https://abc.supabase.co", "backgrounds/x.png"), null);
  assert.equal(guideImageUrl(undefined, "guide/step-1.png"), null);
});

test("visible sections keep the admin's order", () => {
  const g = mergeGuide({ heading: "H", intro: "", sections: [sec({ id: "a" }), sec({ id: "b", visible: false }), sec({ id: "c" })] });
  assert.deepEqual(visibleGuideSections(g).map((s) => s.id), ["a", "c"]);
});

test("save is content-scope only and validated; image uploads are sniffed into guide/", () => {
  const src = read("lib/actions/content.ts");
  const save = src.slice(src.indexOf("export async function updateGuideContent"));
  assert.match(save.slice(0, 600), /await requireScope\("content"\);[\s\S]*guideSchema\.safeParse/);
  const up = src.slice(src.indexOf("export async function uploadGuideImage"));
  assert.match(up.slice(0, 1400), /await requireScope\("content"\);[\s\S]*sniffImageType[\s\S]*`guide\//);
  assert.match(read("app/admin/content/guide/page.tsx"), /await requireScope\("content"\)/);
});

test("public guide renders plain text only and reads nothing but the guide", () => {
  const page = read("app/(public)/guide/page.tsx");
  const view = read("components/guide/guide-view.tsx");
  for (const s of [page, view]) {
    assert.doesNotMatch(s, /dangerouslySetInnerHTML/);
    assert.doesNotMatch(s, /registrations|payment|profiles|getUser|requireProfile/);
  }
  assert.match(page, /getGuideContent\(\)/);
  assert.match(view, /whitespace-pre-line/);
  assert.match(view, /rel="noopener noreferrer"/);
  const data = read("lib/data/settings.ts");
  const fn = data.slice(data.indexOf("export const getGuideContent"));
  assert.match(fn.slice(0, 500), /\.select\("guide"\)/);
  // Not added to the consent-gated analytics route allowlist (no new tracking).
  assert.doesNotMatch(read("lib/analytics/routes.ts"), /\/guide/);
});

test("homepage links to the guide", () => {
  assert.match(read("components/landing/hero.tsx"), /href="\/guide"[\s\S]{0,200}How to sign up/);
  assert.match(read("components/admin/content-nav.tsx"), /\/admin\/content\/guide/);
});
