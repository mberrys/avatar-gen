import type { Fact, PriceTier, ProductFacts } from "../types.js";

/** The three things a run must produce. Matches the "done" definition. */
export type OutputKey = "interests" | "consumption" | "avatar";

export const OUTPUT_LABELS: Record<OutputKey, string> = {
  interests: "Interests",
  consumption: "Consumption beliefs and preferences",
  avatar: "3D avatar spec",
};

export interface CheckResult {
  /** 0..1, partial credit allowed. */
  score: number;
  /** What we found, for the report. */
  found: string;
}

export interface Requirement {
  id: string;
  label: string;
  /** A required check that scores below `pass` blocks the output outright. */
  required: boolean;
  /** Asked for, but its absence neither blocks the run nor lowers the score. */
  neutralWhenMissing?: boolean;
  weight: number;
  /** Score at or above which this check counts as met. */
  pass: number;
  check: (f: ProductFacts) => CheckResult;
  /** Tells the person exactly what to add when the check fails. */
  hint: string;
}

/** Weighted evidence: a strong fact counts 1, a weak (low-confidence) one counts 0.5. */
export function evidence<T>(facts: Fact<T>[] | Fact<T> | undefined, strongAt = 0.5): number {
  if (!facts) return 0;
  const list = Array.isArray(facts) ? facts : [facts];
  return list.reduce((n, f) => n + (f.confidence >= strongAt ? 1 : 0.5), 0);
}

const ratio = (have: number, need: number) => Math.min(1, have / need);
const tierText = (t: PriceTier) => [t.name, t.price, t.period && `a ${t.period}`].filter(Boolean).join(" ");
/** The first few facts as a phrase, or nothing at all when there are none. */
const preview = (facts: Fact<string | PriceTier>[], n = 3): string | undefined => {
  if (!facts.length) return undefined;
  const shown = facts.slice(0, n).map((f) => (typeof f.value === "string" ? f.value : tierText(f.value)));
  // Commas read best, unless an item has one of its own.
  return shown.join(shown.some((v) => v.includes(",")) ? "; " : ", ") + (facts.length > n ? ` and ${facts.length - n} more` : "");
};
/**
 * What a check found, as sentences someone outside the team can read: the web UI shows it as it is.
 * A part that was not found is left out, so a found fact never says "missing".
 */
const said = (...parts: (string | undefined)[]) =>
  parts.filter((p): p is string => !!p?.trim()).map((p) => (/[.!?]$/.test(p.trim()) ? p.trim() : `${p.trim()}.`)).join(" ") || "Nothing found.";
const HOW_SOLD: Record<string, string> = {
  free: "Free", freemium: "Free to start, with paid plans", subscription: "A subscription", "one-time": "A one-time purchase",
  usage: "Priced by use", enterprise: "Priced on request for companies",
};
const lead = (label: string, text: string | undefined) => text && `${label} ${text}`;

// ---------- shared checks ----------

const whatItIs: Requirement = {
  id: "what-it-is",
  label: "What the product is",
  required: true,
  weight: 3,
  pass: 1,
  check: (f) => {
    const name = f.name ? 0.25 : 0;
    const pitch = f.description || f.tagline ? 0.5 : 0;
    const shape = f.category || f.features.length >= 2 ? 0.25 : 0;
    return {
      score: name + pitch + shape,
      found: said(f.name && f.category ? `${f.name.value} (${f.category.value})` : (f.name ?? f.category)?.value, f.description?.value ?? f.tagline?.value),
    };
  },
  hint: "Give a name and a one-line description (metadata `name`, `description`), or a landing page with a title, headline and meta description.",
};

const whoItsFor: Requirement = {
  id: "who-its-for",
  label: "Who it's for",
  required: true,
  weight: 3,
  pass: 1,
  check: (f) => {
    // Audience is the anchor of every persona. Use cases can stand in partially.
    const s = ratio(evidence(f.audience) + 0.5 * evidence(f.useCases), 2);
    return { score: s, found: said(preview(f.audience), lead("They use it for:", preview(f.useCases, 2))) };
  },
  hint: 'Say who the customer is, e.g. metadata `audience: ["solo founders", "small agencies"]`, or a "Built for…"/"Who it\'s for" section.',
};

// ---------- per output ----------

export const REQUIREMENTS: Record<OutputKey, Requirement[]> = {
  interests: [
    whoItsFor,
    whatItIs,
    {
      id: "features",
      label: "Features or capabilities",
      required: true,
      weight: 2,
      pass: 0.6,
      check: (f) => ({ score: ratio(evidence(f.features), 5), found: said(preview(f.features)) }),
      hint: "List at least 3 features (metadata `features`), or point at a features page.",
    },
    {
      id: "use-cases",
      label: "What people use it for",
      required: false,
      weight: 2,
      pass: 0.5,
      check: (f) => ({ score: ratio(evidence(f.useCases), 3), found: said(preview(f.useCases)) }),
      hint: "Add `useCases` (what people use it for) to sharpen interests.",
    },
    {
      id: "problems",
      label: "Problems it solves",
      required: false,
      weight: 1,
      pass: 0.5,
      check: (f) => ({ score: ratio(evidence(f.problems), 2), found: said(preview(f.problems, 2)) }),
      hint: "Add `problems` (pain points) so interests reflect what the person cares about.",
    },
  ],

  consumption: [
    whoItsFor,
    {
      id: "pricing",
      label: "Pricing or business model",
      // Many products state no price; the persona then leaves its budget "unknown".
      required: false,
      neutralWhenMissing: true,
      weight: 3,
      pass: 1,
      check: (f) => {
        const hasModel = !!f.pricingModel && f.pricingModel.value !== "unknown";
        // Either a stated model (e.g. "free") or concrete price points is enough.
        const s = hasModel || f.priceTiers.length ? 1 : 0;
        return {
          score: s,
          found: said(hasModel ? HOW_SOLD[f.pricingModel!.value] : undefined, preview(f.priceTiers)),
        };
      },
      hint: 'Add pricing (metadata `pricing: [{"name":"Pro","price":"$12","period":"month"}]` or `pricingModel: "freemium"`), or include the pricing page URL.',
    },
    {
      id: "value",
      label: "What the buyer gains",
      required: true,
      weight: 2,
      pass: 0.5,
      check: (f) => ({
        score: ratio(evidence(f.benefits) + (f.tagline ? 1 : 0) + (f.description ? 0.5 : 0), 3),
        found: said(f.tagline?.value, preview(f.benefits, 2)),
      }),
      hint: "Add `benefits` (what the buyer gains) or a landing page with a clear headline.",
    },
    {
      id: "problems",
      label: "Why people buy it",
      required: false,
      weight: 2,
      pass: 0.5,
      check: (f) => ({ score: ratio(evidence(f.problems), 2), found: said(preview(f.problems, 2)) }),
      hint: "Add `problems` so beliefs about why they buy are grounded, not invented.",
    },
    {
      id: "alternatives",
      label: "What they would use instead",
      required: false,
      weight: 1,
      pass: 0.5,
      check: (f) => ({ score: ratio(evidence(f.competitors), 2), found: said(preview(f.competitors)) }),
      hint: "Add `competitors` (what they'd use instead) to ground switching beliefs.",
    },
    {
      id: "trust",
      label: "Reviews and ratings",
      required: false,
      weight: 1,
      pass: 0.5,
      check: (f) => ({ score: ratio(evidence(f.socialProof), 2), found: said(preview(f.socialProof, 2)) }),
      hint: "Add testimonials or ratings (`socialProof`) to inform what reassures this buyer.",
    },
    {
      id: "channels",
      label: "Where they buy or use it",
      required: false,
      weight: 1,
      pass: 0.5,
      check: (f) => ({ score: ratio(evidence(f.platforms), 1), found: said(preview(f.platforms)) }),
      hint: "Add `platforms` (iOS, web, retail…) to ground channel preferences.",
    },
  ],

  avatar: [
    whoItsFor,
    {
      id: "brand-style",
      label: "Brand look and personality",
      required: true,
      weight: 3,
      pass: 0.5,
      check: (f) => {
        const s = ratio(evidence(f.brandVoice) + evidence(f.brandColors, 0.6), 3);
        return { score: s, found: said(lead("Sounds", preview(f.brandVoice)), lead("Colours:", preview(f.brandColors))) };
      },
      hint: 'Add `brandVoice` (e.g. "playful, friendly") and `brandColors` (hex codes), or a landing page with a theme colour and some copy.',
    },
    {
      id: "category",
      label: "Kind of product",
      required: false,
      weight: 2,
      pass: 1,
      check: (f) => ({ score: f.category ? 1 : 0, found: said(f.category?.value) }),
      hint: 'Add `category` (e.g. "fitness app", "developer tool").',
    },
    {
      id: "palette",
      label: "Brand colours",
      required: false,
      weight: 1,
      pass: 1,
      check: (f) => ({ score: ratio(f.brandColors.length, 2), found: said(preview(f.brandColors)) }),
      hint: "Add at least two `brandColors` hex codes so the avatar is on-brand.",
    },
    {
      id: "context",
      label: "Where they would use it",
      required: false,
      weight: 1,
      pass: 0.5,
      check: (f) => ({ score: ratio(evidence(f.useCases) + evidence(f.platforms), 2), found: said(preview([...f.useCases, ...f.platforms], 2)) }),
      hint: "Use cases and platforms pick the avatar's props; add `useCases` or `platforms`.",
    },
  ],
};
