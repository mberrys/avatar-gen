import { createHash } from "node:crypto";
import type { Fact, ProductFacts } from "../types.js";
import { OUTPUT_LABELS, REQUIREMENTS, type OutputKey } from "./requirements.js";

export interface CheckReport {
  id: string;
  label: string;
  required: boolean;
  met: boolean;
  score: number;
  found: string;
  hint?: string;
}

export interface OutputReport {
  output: OutputKey;
  label: string;
  ready: boolean;
  /** Weighted 0..1 over this output's checks, less any missing neutral one. */
  score: number;
  checks: CheckReport[];
}

export interface PreflightReport {
  /** True only when every output is ready and nothing global blocks the run. */
  ready: boolean;
  outputs: OutputReport[];
  /** Plain-language reasons the run is blocked. Empty when ready. */
  blockers: string[];
  /** What to add, most valuable first. Includes non-blocking suggestions. */
  missing: { output: OutputKey | "input"; item: string; hint: string; required: boolean }[];
  warnings: string[];
  totalWords: number;
  /** Rough prompt size if the run went ahead (chars/4 of the facts we'd send). */
  estimatedInputTokens: number;
  /** Ties this report to the exact facts it judged; the LLM guard checks it. */
  factsHash: string;
  thresholds: PreflightOptions;
}

export interface PreflightOptions {
  /** Minimum weighted score per output, on top of all required checks passing. */
  minScore: number;
  /** Minimum usable words across all sources. Metadata counts per filled field. */
  minWords: number;
}

export const DEFAULT_PREFLIGHT: PreflightOptions = { minScore: 0.6, minWords: 60 };

export function preflight(
  facts: ProductFacts,
  opts: Partial<PreflightOptions> & { intakeErrors?: { input: string; error: string }[] } = {},
): PreflightReport {
  const th: PreflightOptions = {
    minScore: opts.minScore ?? DEFAULT_PREFLIGHT.minScore,
    minWords: opts.minWords ?? DEFAULT_PREFLIGHT.minWords,
  };
  const blockers: string[] = [];
  const missing: PreflightReport["missing"] = [];
  const warnings = [...facts.warnings, ...(opts.intakeErrors ?? []).map((e) => `input failed: ${e.input}: ${e.error}`)];

  const totalWords = facts.corpus.reduce((n, c) => n + c.words, 0);
  if (facts.corpus.length === 0) {
    blockers.push("No usable input. Give at least one landing page URL, metadata file or document.");
    missing.push({ output: "input", item: "Any input", hint: "Pass --url, --meta or --doc.", required: true });
  } else if (totalWords < th.minWords) {
    blockers.push(`Only ${totalWords} words of usable text across all inputs (need ${th.minWords}).`);
    missing.push({
      output: "input",
      item: "More source text",
      hint: "Add a docs page, a pitch/one-pager, or richer metadata. If the page is a JS app, re-run with --render.",
      required: true,
    });
  }

  const outputs: OutputReport[] = (Object.keys(REQUIREMENTS) as OutputKey[]).map((key) => {
    const checks: CheckReport[] = REQUIREMENTS[key].map((r) => {
      const { score, found } = r.check(facts);
      const met = score >= r.pass;
      const c: CheckReport = { id: r.id, label: r.label, required: r.required, met, score: round(score), found };
      if (!met) c.hint = r.hint;
      return c;
    });
    const counted = REQUIREMENTS[key]
      .map((r, i) => ({ r, c: checks[i]! }))
      .filter(({ r, c }) => c.met || !r.neutralWhenMissing);
    const totalW = counted.reduce((n, { r }) => n + r.weight, 0);
    const score = round(counted.reduce((n, { r, c }) => n + r.weight * c.score, 0) / totalW);
    const requiredOk = checks.every((c) => !c.required || c.met);
    const ready = requiredOk && score >= th.minScore;

    for (const c of checks.filter((c) => !c.met)) {
      missing.push({ output: key, item: c.label, hint: c.hint!, required: c.required });
    }
    if (!requiredOk) {
      const failed = checks.filter((c) => c.required && !c.met).map((c) => c.label.toLowerCase());
      blockers.push(`${OUTPUT_LABELS[key]}: missing ${failed.join(", ")}.`);
    } else if (!ready) {
      blockers.push(`${OUTPUT_LABELS[key]}: evidence too thin (score ${score} < ${th.minScore}).`);
    }
    return { output: key, label: OUTPUT_LABELS[key], ready, score, checks };
  });

  // Same requirement can fail for several outputs; report it once, required first.
  const seen = new Set<string>();
  const dedupedMissing = missing
    .sort((a, b) => Number(b.required) - Number(a.required))
    .filter((m) => {
      const k = `${m.item}|${m.hint}`;
      if (seen.has(k)) return false;
      seen.add(k);
      return true;
    });

  const hash = factsHash(facts);
  return {
    ready: blockers.length === 0,
    outputs,
    blockers,
    missing: dedupedMissing,
    warnings: [...new Set(warnings)],
    totalWords,
    estimatedInputTokens: Math.ceil(JSON.stringify(factsForPrompt(facts)).length / 4) + 600,
    factsHash: hash,
    thresholds: th,
  };
}

/** " [Business plan]" for a fact that only some plans or products have, "" for one that holds for all. */
function ownerMark(f: Pick<Fact<unknown>, "plan" | "products">): string {
  const of = [f.plan && `${f.plan} plan`, f.products?.join("; ")].filter(Boolean).join(", ");
  return of ? ` [${of}]` : "";
}

/** Every mark factsForPrompt puts after a fact, longest first. */
export function ownerMarks(f: ProductFacts): string[] {
  const all = Object.values(f).flatMap((v) => (Array.isArray(v) ? v : []) as Partial<Fact<unknown>>[]).map(ownerMark);
  return [...new Set(all.filter(Boolean))].sort((a, b) => b.length - a.length);
}

/** The slice of facts a persona prompt would carry (no provenance noise). */
export function factsForPrompt(f: ProductFacts) {
  // The mark after a fact says which plan has it or which product it is about; a bare fact holds for all.
  const v = <T>(x: Fact<T>[]) =>
    x.map((i) => (typeof i.value === "string" ? `${i.value}${ownerMark(i)}` : i.value));
  return {
    name: f.name?.value,
    tagline: f.tagline?.value,
    description: f.description?.value,
    category: f.category?.value,
    audience: v(f.audience),
    problems: v(f.problems),
    features: v(f.features),
    benefits: v(f.benefits),
    useCases: v(f.useCases),
    pricingModel: f.pricingModel?.value,
    priceTiers: v(f.priceTiers),
    socialProof: v(f.socialProof),
    competitors: v(f.competitors),
    platforms: v(f.platforms),
    brandColors: v(f.brandColors),
    brandVoice: v(f.brandVoice),
    // Left out when absent, so the model is not shown an empty key it might cite.
    ...(f.customerEvidence?.length ? { customerEvidence: v(f.customerEvidence) } : {}),
  };
}

/**
 * Fingerprint of everything preflight judged: values, confidence, provenance
 * and corpus size. Warnings are left out because they don't change readiness.
 */
export function factsHash(f: ProductFacts): string {
  const { warnings: _w, ...judged } = f;
  return createHash("sha256").update(JSON.stringify(judged)).digest("hex").slice(0, 16);
}

function round(n: number): number {
  return Math.round(n * 100) / 100;
}

export { REQUIREMENTS, OUTPUT_LABELS } from "./requirements.js";
export type { OutputKey, Requirement } from "./requirements.js";
