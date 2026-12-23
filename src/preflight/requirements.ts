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
const preview = (facts: Fact<string | PriceTier>[], n = 3) =>
  facts.length
    ? facts
        .slice(0, n)
        .map((f) => (typeof f.value === "string" ? f.value : tierText(f.value)))
        .join("; ") + (facts.length > n ? ` (+${facts.length - n} more)` : "")
    : "nothing";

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
      found: `name: ${f.name?.value ?? "missing"}; pitch: ${f.description?.value ?? f.tagline?.value ?? "missing"}; category: ${f.category?.value ?? "unknown"}`,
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
    return { score: s, found: `audience: ${preview(f.audience)}; use cases: ${preview(f.useCases, 2)}` };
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
      check: (f) => ({ score: ratio(evidence(f.features), 5), found: preview(f.features) }),
      hint: "List at least 3 features (metadata `features`), or point at a features page.",
    },
    {
      id: "use-cases",
      label: "Use cases / jobs to be done",
      required: false,
      weight: 2,
      pass: 0.5,
      check: (f) => ({ score: ratio(evidence(f.useCases), 3), found: preview(f.useCases) }),
      hint: "Add `useCases` (what people use it for) to sharpen interests.",
    },
    {
      id: "problems",
      label: "Problems it solves",
      required: false,
      weight: 1,
      pass: 0.5,
      check: (f) => ({ score: ratio(evidence(f.problems), 2), found: preview(f.problems, 2) }),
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
          found: `model: ${f.pricingModel?.value ?? "unknown"}; tiers: ${preview(f.priceTiers)}`,
        };
      },
      hint: 'Add pricing (metadata `pricing: [{"name":"Pro","price":"$12","period":"month"}]` or `pricingModel: "freemium"`), or include the pricing page URL.',
    },
    {
      id: "value",
      label: "Value proposition / benefits",
      required: true,
      weight: 2,
      pass: 0.5,
      check: (f) => ({
        score: ratio(evidence(f.benefits) + (f.tagline ? 1 : 0) + (f.description ? 0.5 : 0), 3),
        found: `tagline: ${f.tagline?.value ?? "missing"}; benefits: ${preview(f.benefits, 2)}`,
      }),
      hint: "Add `benefits` (what the buyer gains) or a landing page with a clear headline.",
    },
    {
      id: "problems",
      label: "Problems / motivations to buy",
      required: false,
      weight: 2,
      pass: 0.5,
      check: (f) => ({ score: ratio(evidence(f.problems), 2), found: preview(f.problems, 2) }),
      hint: "Add `problems` so beliefs about why they buy are grounded, not invented.",
    },
    {
      id: "alternatives",
      label: "Alternatives / competitors",
      required: false,
      weight: 1,
      pass: 0.5,
      check: (f) => ({ score: ratio(evidence(f.competitors), 2), found: preview(f.competitors) }),
      hint: "Add `competitors` (what they'd use instead) to ground switching beliefs.",
    },
    {
      id: "trust",
      label: "Trust signals / social proof",
      required: false,
      weight: 1,
      pass: 0.5,
      check: (f) => ({ score: ratio(evidence(f.socialProof), 2), found: preview(f.socialProof, 2) }),
      hint: "Add testimonials or ratings (`socialProof`) to inform what reassures this buyer.",
    },
    {
      id: "channels",
      label: "Where they buy / use it",
      required: false,
      weight: 1,
      pass: 0.5,
      check: (f) => ({ score: ratio(evidence(f.platforms), 1), found: preview(f.platforms) }),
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
        return { score: s, found: `voice: ${preview(f.brandVoice)}; colours: ${preview(f.brandColors)}` };
      },
      hint: 'Add `brandVoice` (e.g. "playful, friendly") and `brandColors` (hex codes), or a landing page with a theme colour and some copy.',
    },
    {
      id: "category",
      label: "Product category (drives props and outfit)",
      required: false,
      weight: 2,
      pass: 1,
      check: (f) => ({ score: f.category ? 1 : 0, found: f.category?.value ?? "unknown" }),
      hint: 'Add `category` (e.g. "fitness app", "developer tool").',
    },
    {
      id: "palette",
      label: "Colour palette (2+ colours)",
      required: false,
      weight: 1,
      pass: 1,
      check: (f) => ({ score: ratio(f.brandColors.length, 2), found: preview(f.brandColors) }),
      hint: "Add at least two `brandColors` hex codes so the avatar is on-brand.",
    },
    {
      id: "context",
      label: "Use context (where they'd use it)",
      required: false,
      weight: 1,
      pass: 0.5,
      check: (f) => ({ score: ratio(evidence(f.useCases) + evidence(f.platforms), 2), found: preview([...f.useCases, ...f.platforms], 2) }),
      hint: "Use cases and platforms pick the avatar's props; add `useCases` or `platforms`.",
    },
  ],
};
