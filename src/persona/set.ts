import { randomBytes } from "node:crypto";
import type { PersonaVersion } from "./schema.js";
import {
  ApiFailedError, PersonaOutputError, emptyUsage, frameSituations, generatePersona, mergeUsage,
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
 * persona a different situation and a different adoption stage, price orientation and
 * spending style, and a category usage level that the situation allows, and makes one persona call per cell. Diversity comes from explicit
 * behavioural axes, which the research favours over temperature or identity (one call
 * asked for several personas flattens them toward a stereotype).
 */

type Llm = Pick<GuardedLlm, "run">;
type Run = Pick<PreparedRun, "facts" | "report">;
type Draft = Omit<PersonaVersion, "personaId">;

export const DEFAULT_SET_SIZE = 3;
export const MAX_SET_SIZE = 6;

/**
 * Orders chosen so the first three cells differ on every axis and include a light buyer. Spendthrift
 * goes with early adopters: paired with the late majority it asked for a person who holds off and
 * buys on impulse, and live personas contradicted themselves.
 */
const ADOPTION_ORDER: (typeof ADOPTION)[number][] = ["early-adopter", "early-majority", "late-majority", "innovator", "laggard"];
const PRICE_ORDER: (typeof PRICE_ORIENTATION)[number][] = ["value-conscious", "price-conscious", "quality-signal", "deal-prone"];
const USAGE_ORDER: (typeof CATEGORY_USAGE)[number][] = ["heavy", "light", "medium"];
const STYLE_ORDER: (typeof SPENDING_STYLE)[number][] = ["spendthrift", "tightwad", "unconflicted"];

export interface SetOptions extends Omit<PersonaRunOptions, "cell" | "set" | "identitySeed"> {
  count?: number;
  /** Fixes the set id (and so every identity draw); random when absent. */
  setId?: string;
  /** Makes only what is missing from an earlier set, with that set's own plan. */
  finish?: SetPlan;
  /** Told as each step starts and each persona is done, for a progress display. */
  onProgress?: (step: SetStep) => void;
}

export type SetStep =
  | { step: "situations" }
  | { step: "persona"; index: number; of: number }
  | { step: "done"; index: number; of: number; name: string; archetype: string };

/** What is needed to make the rest of a set later without paying for its frame call again. */
export interface SetPlan {
  setId: string;
  count: number;
  cells: ContrastCell[];
  made: Draft[];
  /** Places in the set still to be made. */
  missing: number[];
  /** Findings about the plan and spending outside any persona, held until a draft can carry them. */
  notes: string[];
  spent: PersonaVersion["usage"];
}

/**
 * A set that is not complete. The finished drafts are kept (their calls are paid for), with the
 * usage of everything this run spent, failed calls included, and the plan to make the rest.
 */
export class PersonaSetError extends Error {
  constructor(message: string, public drafts: Draft[], public usage: PersonaVersion["usage"], public plan: SetPlan, public cause?: unknown) {
    super(message);
  }
}

/**
 * One usage level per situation. A level the situation rules out comes last (a live "light" user
 * checked temperatures all through service), then a set needs a light buyer, then levels that
 * differ, then the usual order. Tries every combination: at most 3^6.
 */
function assignUsage(fits: (typeof CATEGORY_USAGE)[number][][]): (typeof CATEGORY_USAGE)[number][] {
  const n = USAGE_ORDER.length;
  let best: (typeof CATEGORY_USAGE)[number][] = [];
  let lowest = Infinity;
  for (let c = 0; c < n ** fits.length; c++) {
    const pick = fits.map((_, i) => USAGE_ORDER[Math.floor(c / n ** i) % n]!);
    const cost =
      1000 * pick.filter((u, i) => !fits[i]!.includes(u)).length +
      100 * (pick.includes("light") ? 0 : 1) +
      10 * (n - new Set(pick).size) +
      pick.filter((u, i) => u !== USAGE_ORDER[i % n]).length;
    if (cost < lowest) [best, lowest] = [pick, cost];
  }
  return best;
}

/** Contrast cells for `count` personas over the framed situations. */
export function contrastCells(frame: FrameOutput, count: number): ContrastCell[] {
  const usage = assignUsage(Array.from({ length: count }, (_, i) => frame.situations[i % frame.situations.length]!.usage));
  return Array.from({ length: count }, (_, i) => {
    const s = frame.situations[i % frame.situations.length]!;
    return {
      situation: `${s.label}: ${s.trigger} (today: ${s.currentAlternative})`,
      adoption: ADOPTION_ORDER[i % ADOPTION_ORDER.length]!,
      priceOrientation: PRICE_ORDER[i % PRICE_ORDER.length]!,
      categoryUsage: usage[i]!,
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
 * (plus at most one more each). A count of 1 is a single persona with no frame call.
 * One persona the model cannot get right does not stop the others; a failure of the API does.
 */
export async function generatePersonaSet(llm: Llm, run: Run, opts: SetOptions = {}): Promise<Draft[]> {
  const { count: wanted, setId: givenId, finish, onProgress: tell = () => {}, ...base } = opts;
  const asked = Math.floor(wanted ?? DEFAULT_SET_SIZE);
  const count = finish?.count ?? (Number.isFinite(asked) ? Math.max(1, Math.min(MAX_SET_SIZE, asked)) : DEFAULT_SET_SIZE);
  const setId = finish?.setId ?? givenId ?? `set_${randomBytes(4).toString("hex")}`;
  const done = (d: Draft, index: number) => tell({ step: "done", index, of: count, name: d.persona.name, archetype: d.persona.archetype });

  if (count === 1) {
    tell({ step: "persona", index: 0, of: 1 });
    const only = await generatePersona(llm, run, { ...base, identitySeed: identitySeed(setId, 0) });
    done(only, 0);
    return [only];
  }

  let used = emptyUsage();
  let plan = finish;
  if (!plan) {
    tell({ step: "situations" });
    const frame = await frameSituations(llm, run, count, base);
    used = frame.usage;
    const notes = [...frame.warnings];
    const found = frame.value.situations.length;
    if (found < count) notes.push(`set: only ${found} distinct situations for ${count} personas`);
    plan = { setId, count, cells: contrastCells(frame.value, count), made: [], missing: Array.from({ length: count }, (_, i) => i), notes, spent: frame.usage };
  }
  const { cells } = plan;
  const seeds = uniqueNameSeeds(setId, count);
  plan.made.forEach((d) => done(d, d.set!.index));

  const drafts: Draft[] = [];
  const failed: { index: number; error: unknown }[] = [];
  let spent = plan.spent;
  for (const index of plan.missing) {
    tell({ step: "persona", index, of: count });
    try {
      const d = await generatePersona(llm, run, { ...base, cell: cells[index]!, identitySeed: seeds[index]!, set: { setId, index, of: count } });
      used = mergeUsage(used, d.usage);
      drafts.push(d);
      done(d, index);
    } catch (error) {
      failed.push({ index, error });
      if (error instanceof PersonaOutputError || error instanceof ApiFailedError) {
        used = mergeUsage(used, error.usage);
        spent = mergeUsage(spent, error.usage);
      }
      if (!(error instanceof PersonaOutputError)) break;
    }
  }

  const all = [...plan.made, ...drafts].sort((a, b) => a.set!.index - b.set!.index);
  const missing = plan.missing.filter((i) => !drafts.some((d) => d.set!.index === i));
  const own = checkSet(drafts).perPersona;
  drafts.forEach((d, i) => {
    d.changeNote = `First version, persona ${d.set!.index + 1} of a set of ${count}${i === 0 && spent.calls ? " (usage includes the set's calls that made no persona)" : ""}.`;
    const w = [...(d.warnings ?? []), ...own[i]!, ...(i === 0 ? plan.notes : []), ...(i === 0 && !missing.length ? checkSet(all).set : [])];
    if (w.length) d.warnings = w;
  });
  if (drafts[0]) drafts[0].usage = mergeUsage(drafts[0].usage, spent);
  if (!failed.length) return drafts;

  const carried = drafts.length ? { notes: [], spent: emptyUsage() } : { notes: plan.notes, spent };
  const why = failed.map(({ index, error }) => `Persona ${index + 1} of ${count} failed: ${error instanceof Error ? error.message : String(error)}`).join("\n");
  throw new PersonaSetError(why, drafts, used, { setId, count, cells, made: all, missing, ...carried }, failed.at(-1)!.error);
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
