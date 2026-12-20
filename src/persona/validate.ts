import { factsForPrompt } from "../preflight/index.js";
import type { ProductFacts } from "../types.js";
import type { PersonaOutput, Provenance } from "./schema.js";

/**
 * Checks a persona's content beyond its shape. Errors send the answer back for the one
 * repair call; warnings are saved with the version and shown beside it.
 *
 * The rules come from the persona segmentation report: identity must not leak into
 * behavioural fields, every claim must cite a real fact, and a few combinations the
 * research rules out (opposed Schwartz values, a B2B layer with no B2B signal) are flagged.
 */

export interface CheckResult {
  errors: string[];
  warnings: string[];
}

/**
 * Words that tie behaviour to identity. A word is allowed only where the product facts
 * themselves use it (e.g. a modest-fashion brand whose stated audience names a faith).
 * Kept to words that are rare in ordinary product copy: "senior" (a job level) and "blind"
 * ("blind spots") are left out on purpose.
 */
export const IDENTITY_TERMS: Record<string, string[]> = {
  generation: [
    "gen z", "gen-z", "genz", "zoomer", "zoomers", "millennial", "millennials", "boomer", "boomers",
    "gen x", "gen-x", "gen alpha", "generation x", "generation y", "generation z",
  ],
  ethnicity: [
    "asian", "hispanic", "latino", "latina", "latinx", "caucasian", "ethnic", "ethnicity", "racial",
    "african american", "black people", "white people",
  ],
  religion: [
    "muslim", "christian", "jewish", "hindu", "sikh", "buddhist", "religious", "church", "mosque",
    "synagogue", "halal", "kosher",
  ],
  gender: [
    "she", "he", "her", "hers", "him", "his", "herself", "himself", "woman", "women", "man", "men",
    "female", "male", "girl", "girls", "boy", "boys", "guy", "guys", "lady", "ladies", "gentleman",
    "mother", "father", "mom", "mum", "dad", "wife", "husband", "girlfriend", "boyfriend",
    "feminine", "masculine", "non-binary", "nonbinary", "transgender",
  ],
  age: [
    "elderly", "retiree", "retirees", "pensioner", "pensioners", "teen", "teens", "teenager", "teenagers",
    "twentysomething", "thirtysomething", "young people", "older people", "older adults", "seniors",
  ],
  disability: [
    "disabled", "disability", "disabilities", "wheelchair", "hearing aid", "hearing aids", "prosthetic",
    "deaf", "visually impaired", "impaired", "cane",
  ],
  appearance: [
    "hijab", "turban", "kippah", "headwrap", "head covering", "headscarf", "locs", "dreadlocks", "braids",
    "cornrows", "afro", "bald", "beard", "bearded", "moustache", "mustache", "skin tone", "skin color",
    "skin colour", "complexion",
  ],
};

const termRe = (term: string) => new RegExp(`(?<![\\p{L}\\p{N}])${term.replace(/[-\s]/g, "[-\\s]?")}(?![\\p{L}\\p{N}])`, "iu");
const TERMS = Object.entries(IDENTITY_TERMS).flatMap(([group, terms]) => terms.map((t) => ({ group, term: t, re: termRe(t) })));

/** Every string in the output with its path. Styling is skipped except its rationale. */
function strings(value: unknown, path: string[] = []): { path: string; text: string }[] {
  if (typeof value === "string") return [{ path: path.join("."), text: value }];
  if (Array.isArray(value)) return value.flatMap((v, i) => strings(v, [...path, String(i)]));
  if (value && typeof value === "object") {
    return Object.entries(value).flatMap(([k, v]) => {
      if (path.length === 0 && k === "styling") return strings((v as { rationale?: unknown }).rationale, ["styling", "rationale"]);
      return strings(v, [...path, k]);
    });
  }
  return [];
}

/** Identity or generation words in the persona that the facts do not themselves use. */
export function identityLeaks(output: unknown, facts: ProductFacts): string[] {
  const corpus = JSON.stringify(factsForPrompt(facts));
  const allowed = new Set(TERMS.filter((t) => t.re.test(corpus)).map((t) => t.term));
  const found: string[] = [];
  for (const { path, text } of strings(output)) {
    if (/(^|\.)evidence\.\d+$/.test(path)) continue; // evidence quotes facts verbatim
    for (const t of TERMS) {
      if (allowed.has(t.term)) continue;
      const m = t.re.exec(text);
      if (m) found.push(`${path}: "${m[0]}" (${t.group}) is not in the product facts`);
    }
  }
  return found;
}

interface Claim {
  path: string;
  provenance?: Provenance;
  evidence: string[];
}

/** Every evidence list in the output, with the provenance it backs. */
function claims(o: PersonaOutput): Claim[] {
  const s = o.segmentation;
  const out: Claim[] = [
    { path: "segmentation.situation", ...s.situation },
    { path: "segmentation.job", ...s.job },
    ...s.outcomes.map((c, i) => ({ path: `segmentation.outcomes.${i}`, ...c })),
    { path: "segmentation.forces", evidence: s.forces.evidence },
    { path: "segmentation.involvement", ...s.involvement },
    { path: "segmentation.risk", ...s.risk },
    { path: "segmentation.priceOrientation", ...s.priceOrientation },
    { path: "segmentation.adoption", ...s.adoption },
    { path: "segmentation.categoryUsage", ...s.categoryUsage },
    ...(s.valueEmphasis ?? []).map((c, i) => ({ path: `segmentation.valueEmphasis.${i}`, ...c })),
    ...(s.b2b ? [{ path: "segmentation.b2b", ...s.b2b }] : []),
    { path: "demographics", ...o.demographics },
    ...o.interests.map((c, i) => ({ path: `interests.${i}`, ...c })),
    ...o.consumption.beliefs.map((c, i) => ({ path: `consumption.beliefs.${i}`, ...c })),
  ];
  return out;
}

const words = (s: string) => new Set(s.toLowerCase().match(/[\p{L}\p{N}]{4,}/gu) ?? []);

/** Opposite poles of Schwartz's circle; a persona should not emphasise both. */
const OPPOSED: [string[], string[]][] = [
  [["self-direction", "stimulation"], ["security", "conformity", "tradition"]],
  [["achievement", "power"], ["universalism", "benevolence"]],
];

const B2B_SIGNAL = /\b(team|teams|seat|seats|per user|workspace|enterprise|soc ?2|sso|saml|compliance|contact sales|organi[sz]ation|admin)\b/i;

/**
 * `request` is the team's steer; `cell` says the persona was built for a contrast cell, so
 * "cell: ..." evidence is allowed for values the cell set (always as a hypothesis).
 */
export function checkPersona(o: PersonaOutput, facts: ProductFacts, request?: string, cell = false): CheckResult {
  const errors: string[] = [];
  const warnings: string[] = [];
  const pf = factsForPrompt(facts) as Record<string, unknown>;
  const present = (v: unknown) => v !== undefined && v !== null && !(Array.isArray(v) && v.length === 0) && v !== "";
  const keys = new Set(Object.keys(pf).filter((k) => present(pf[k])));
  keys.add("category");
  if (request) keys.add("request");
  if (cell) keys.add("cell");
  const valueWords = (k: string) => words(k === "request" ? (request ?? "") : JSON.stringify(pf[k] ?? ""));

  errors.push(...identityLeaks(o, facts));

  for (const c of claims(o)) {
    for (const e of c.evidence) {
      const m = /^\s*([A-Za-z]+)\s*:(.*)$/.exec(e);
      if (!m || !keys.has(m[1]!)) {
        errors.push(`${c.path}.evidence: "${e}" must start with a product fact key (${[...keys].join(", ")})`);
        continue;
      }
      if (c.provenance === "stated" && m[1] !== "category") {
        const claimWords = words(m[2]!);
        const factWords = valueWords(m[1]!);
        if (claimWords.size && ![...claimWords].some((w) => factWords.has(w))) {
          warnings.push(`${c.path}: "stated" but "${e}" does not match the ${m[1]} facts`);
        }
      }
    }
    if (c.provenance && c.provenance !== "hypothesis" && c.evidence.length && c.evidence.every((e) => /^\s*cell\s*:/i.test(e))) {
      warnings.push(`${c.path}: rests only on the contrast cell, so it should be "hypothesis", not "${c.provenance}"`);
    }
    if (c.provenance === "category-norm" && !c.evidence.some((e) => /^\s*category\s*:/i.test(e))) {
      warnings.push(`${c.path}: "category-norm" should cite "category: ..."`);
    }
  }

  const values = (o.segmentation.valueEmphasis ?? []).map((v) => v.value as string);
  for (const [a, b] of OPPOSED) {
    if (values.some((v) => a.includes(v)) && values.some((v) => b.includes(v))) {
      errors.push(`segmentation.valueEmphasis: ${values.join(" and ")} sit on opposite sides of the Schwartz circle`);
    }
  }

  const corpus = JSON.stringify(pf);
  if (o.segmentation.b2b && !B2B_SIGNAL.test(corpus)) {
    warnings.push("segmentation.b2b: the facts show no team, seat, enterprise or compliance signal");
  }
  const onlyFree =
    facts.pricingModel?.value === "free" ||
    (facts.priceTiers.length > 0 && facts.priceTiers.every((t) => /^\s*(\$?0+(\.0+)?|free)\s*$/i.test(t.value.price)));
  if (o.segmentation.priceOrientation.value === "prestige" && onlyFree) {
    warnings.push("segmentation.priceOrientation: \"prestige\" with only a free tier");
  }
  return { errors, warnings };
}

/** Share of claims in each provenance class; legacy claims count as "unlabelled". */
export function provenanceMix(items: { provenance?: Provenance }[]): Record<Provenance | "unlabelled", number> {
  const mix = { stated: 0, inferred: 0, "category-norm": 0, hypothesis: 0, unlabelled: 0 };
  for (const i of items) mix[i.provenance ?? "unlabelled"] += 1;
  return mix;
}
