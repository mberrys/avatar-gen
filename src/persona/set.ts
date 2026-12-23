import { randomBytes } from "node:crypto";
import type { PersonaVersion } from "./schema.js";
import {
  PersonaOutputError, emptyUsage, frameSituations, generatePersona, mergeUsage,
  type PersonaRunOptions,
} from "./generate.js";
import type { GuardedLlm } from "../llm/opencode.js";
import type { PreparedRun } from "../pipeline.js";
import { drawIdentity, identitySeed } from "./identity.js";
import { ADOPTION, CATEGORY_USAGE, PRICE_ORIENTATION, SPENDING_STYLE, type ContrastCell, type FrameOutput } from "./schema.js";

/**
 * A set of contrasting personas instead of one "most likely buyer".
 *
 * One frame call lists the product's distinct buying situations; code then assigns each
 * persona a different situation and a different adoption stage, price orientation,
 * category usage and spending style, and makes one persona call per cell. Diversity comes from explicit
 * behavioural axes, which the research favours over temperature or identity (one call
 * asked for several personas flattens them toward a stereotype).
 */

type Llm = Pick<GuardedLlm, "run">;
type Run = Pick<PreparedRun, "facts" | "report">;
type Draft = Omit<PersonaVersion, "personaId">;

export const DEFAULT_SET_SIZE = 3;
export const MAX_SET_SIZE = 6;

/** Orders chosen so the first three cells differ on every axis and include a light buyer. */
const ADOPTION_ORDER: (typeof ADOPTION)[number][] = ["early-adopter", "early-majority", "late-majority", "innovator", "laggard"];
const PRICE_ORDER: (typeof PRICE_ORIENTATION)[number][] = ["value-conscious", "price-conscious", "quality-signal", "deal-prone"];
const USAGE_ORDER: (typeof CATEGORY_USAGE)[number][] = ["heavy", "light", "medium"];
const STYLE_ORDER: (typeof SPENDING_STYLE)[number][] = ["unconflicted", "tightwad", "spendthrift"];

export interface SetOptions extends Omit<PersonaRunOptions, "cell" | "set" | "identitySeed"> {
  count?: number;
  /** Fixes the set id (and so every identity draw); random when absent. */
  setId?: string;
  /** Told as each step starts and each persona is done, for a progress display. */
  onProgress?: (step: SetStep) => void;
}

export type SetStep =
  | { step: "situations" }
  | { step: "persona"; index: number; of: number }
  | { step: "done"; index: number; of: number; name: string; archetype: string };

/**
 * A set that failed part-way. The drafts finished before the failure are kept (their calls are
 * paid for), with the usage of everything spent, including the failed call.
 */
export class PersonaSetError extends Error {
  constructor(message: string, public drafts: Draft[], public usage: PersonaVersion["usage"], public cause?: unknown) {
    super(message);
  }
}

/** Contrast cells for `count` personas over the framed situations. */
export function contrastCells(frame: FrameOutput, count: number): ContrastCell[] {
  return Array.from({ length: count }, (_, i) => {
    const s = frame.situations[i % frame.situations.length]!;
    return {
      situation: `${s.label}: ${s.trigger} (today: ${s.currentAlternative})`,
      adoption: ADOPTION_ORDER[i % ADOPTION_ORDER.length]!,
      priceOrientation: PRICE_ORDER[i % PRICE_ORDER.length]!,
      categoryUsage: USAGE_ORDER[i % USAGE_ORDER.length]!,
      spendingStyle: STYLE_ORDER[i % STYLE_ORDER.length]!,
    };
  });
}

/** Set-level findings: personas that did not keep their cell, or collapsed onto each other. */
export function checkSet(drafts: Draft[]): { perPersona: string[][]; set: string[] } {
  const axes = (d: Draft) => {
    const s = d.persona.segmentation!;
    return { adoption: s.adoption.value, priceOrientation: s.priceOrientation.value, categoryUsage: s.categoryUsage.value };
  };
  const perPersona = drafts.map((d) => {
    const cell = d.set?.cell;
    if (!cell || !d.persona.segmentation) return [];
    const got = axes(d);
    const all = { ...got, spendingStyle: d.persona.spending?.style.value };
    return (["adoption", "priceOrientation", "categoryUsage", "spendingStyle"] as const)
      .filter((k) => cell[k] && all[k] !== cell[k])
      .map((k) => `set: built for ${k} "${cell[k]}" but came out "${all[k]}"`);
  });
  const set: string[] = [];
  const key = (d: Draft) => JSON.stringify(axes(d));
  for (let i = 0; i < drafts.length; i++) {
    for (let j = i + 1; j < drafts.length; j++) {
      if (key(drafts[i]!) === key(drafts[j]!)) set.push(`set: personas ${i + 1} and ${j + 1} share adoption, price orientation and usage`);
    }
  }
  const types = new Set(drafts.map((d) => d.persona.personality?.type));
  if (drafts.length > 2 && types.size === 1 && !types.has(undefined)) {
    set.push(`set: every persona came out ${[...types][0]}; the type may describe shoppers in general, not these personas`);
  }
  if (drafts.length > 1 && !drafts.some((d) => axes(d).categoryUsage === "light")) {
    set.push("set: no light category buyer, though most buyers of any brand are light buyers");
  }
  return { perPersona, set };
}

/**
 * Makes a set of `count` contrasting personas: 1 frame call + `count` persona calls
 * (plus at most one repair each). A count of 1 is a single persona with no frame call.
 */
export async function generatePersonaSet(llm: Llm, run: Run, opts: SetOptions = {}): Promise<Draft[]> {
  const asked = Math.floor(opts.count ?? DEFAULT_SET_SIZE);
  const count = Number.isFinite(asked) ? Math.max(1, Math.min(MAX_SET_SIZE, asked)) : DEFAULT_SET_SIZE;
  const setId = opts.setId ?? `set_${randomBytes(4).toString("hex")}`;
  const base: PersonaRunOptions = { ...opts };
  delete (base as SetOptions).count;
  delete (base as SetOptions).setId;
  delete (base as SetOptions).onProgress;
  const tell = opts.onProgress ?? (() => {});
  const done = (d: Draft, index: number) => tell({ step: "done", index, of: count, name: d.persona.name, archetype: d.persona.archetype });

  if (count === 1) {
    tell({ step: "persona", index: 0, of: 1 });
    const only = await generatePersona(llm, run, { ...base, identitySeed: identitySeed(setId, 0) });
    done(only, 0);
    return [only];
  }

  tell({ step: "situations" });
  const frame = await frameSituations(llm, run, count, base);
  const cells = contrastCells(frame.value, count);
  const seeds = uniqueNameSeeds(setId, count);

  const drafts: Draft[] = [];
  for (const [index, cell] of cells.entries()) {
    tell({ step: "persona", index, of: count });
    try {
      drafts.push(
        await generatePersona(llm, run, { ...base, cell, identitySeed: seeds[index]!, set: { setId, index, of: count } }),
      );
      done(drafts.at(-1)!, index);
    } catch (e) {
      const spent = [frame.usage, ...drafts.map((d) => d.usage), e instanceof PersonaOutputError ? e.usage : emptyUsage()]
        .reduce((a, b) => mergeUsage(a, b), emptyUsage());
      if (drafts[0]) drafts[0].usage = mergeUsage(drafts[0].usage, frame.usage);
      const why = e instanceof Error ? e.message : String(e);
      throw new PersonaSetError(`Persona ${index + 1} of ${count} failed; ${drafts.length} finished draft(s) kept.\n${why}`, drafts, spent, e);
    }
  }

  const first = drafts[0]!;
  first.usage = mergeUsage(first.usage, frame.usage);
  first.changeNote = `First version, persona 1 of a set of ${count} (usage includes the set's frame call).`;
  for (const d of drafts.slice(1)) d.changeNote = `First version, persona ${d.set!.index + 1} of a set of ${count}.`;

  const notes = checkSet(drafts);
  if (frame.value.situations.length < count) notes.set.push(`set: only ${frame.value.situations.length} distinct situations for ${count} personas`);
  drafts.forEach((d, i) => {
    const w = [...(d.warnings ?? []), ...notes.perPersona[i]!, ...(i === 0 ? [...frame.warnings, ...notes.set] : [])];
    if (w.length) d.warnings = w;
  });
  return drafts;
}

/** Identity seeds for a set whose drawn names all differ. */
function uniqueNameSeeds(setId: string, count: number): number[] {
  const used = new Set<string>();
  return Array.from({ length: count }, (_, i) => {
    let seed = identitySeed(setId, i);
    for (let k = 1; used.has(drawIdentity(seed).name) && k < 20; k++) seed = identitySeed(setId, i + 1000 * k);
    used.add(drawIdentity(seed).name);
    return seed;
  });
}
