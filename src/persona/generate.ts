import { randomBytes } from "node:crypto";
import type { z } from "zod";
import { EmptyAnswerError, type ChatResult, type GuardedLlm, type PromptSpec } from "../llm/opencode.js";
import type { PreparedRun } from "../pipeline.js";
import { ownerMarks } from "../preflight/index.js";
import { drawIdentity, identityOf, situationOnFoot, type IdentityDraw } from "./identity.js";
import { assignPersonality } from "./personality.js";
import { PROMPT_VERSION, framePrompt, generatePrompt, repairPrompt, revisePrompt } from "./prompt.js";
import {
  FrameOutput, Persona, PersonaOutput, SCHEMA_VERSION,
  type ContrastCell, type PersonaVersion,
} from "./schema.js";
import type { ProductFacts } from "../types.js";
import { dress, namesClothes, type Worn } from "./wardrobe.js";
import { checkFrame, checkPersona, citesAny, statesAmount, type CheckOptions } from "./validate.js";

/** The guarded path to the model; nothing here can reach the chat endpoint another way. */
type Llm = Pick<GuardedLlm, "run">;
type Run = Pick<PreparedRun, "facts" | "report">;
type Usage = PersonaVersion["usage"];

export interface PersonaRunOptions {
  /** Free-text steer from the team, e.g. "they now sell to agencies". */
  request?: string;
  /** DeepSeek reasons before it answers; too low a limit leaves no room for the json. */
  maxTokens?: number;
  temperature?: number;
  now?: () => Date;
  /** Seed for the identity draw; random when absent. Never reaches the model. */
  identitySeed?: number;
  /** The contrast cell this persona is built for (set.ts). */
  cell?: ContrastCell;
  /** Revising a persona that was built for a cell: its "cell:" evidence stays valid. */
  keepCell?: boolean;
  /** What the product's other personas wear, so this one dresses differently (wardrobe.ts). */
  worn?: Worn;
  /** Set membership to record on the version. */
  set?: { setId: string; index: number; of: number };
}

export class PersonaOutputError extends Error {
  constructor(message: string, public raw: string, public usage: Usage = emptyUsage()) {
    super(message);
  }
}

/** The API failed after an earlier call of the same step was paid for; `usage` is that spending. */
export class ApiFailedError extends Error {
  constructor(cause: unknown, public usage: Usage) {
    super(cause instanceof Error ? cause.message : String(cause), { cause });
  }
}

/** Errors listed in a repair prompt; grouped evidence errors keep this short in practice. */
const MAX_REPAIR_ERRORS = 20;
/** At most one more call when an answer is empty or does not validate: retries cost money. */
const MAX_CALLS = 2;
const DEFAULT_TEMPERATURE = 0.7;
/**
 * DeepSeek reasons before it answers, and the reasoning counts against max_tokens. With the
 * schema-2 rules it used all of 8,000 on a live run (on.com) before writing any json, so the
 * default leaves room for long reasoning. Schema 5 answers took about 25,000 on a good run and two of
 * three Notion personas hit 32,000, so it is twice that; you pay only for tokens actually generated.
 */
export const DEFAULT_MAX_TOKENS = 64000;

export const emptyUsage = (): Usage => ({ promptTokens: 0, completionTokens: 0, calls: 0 });

interface Called<T> {
  value: T;
  /** Top-level keys the schema does not know, e.g. a revise's changeNote. */
  extra: Record<string, unknown>;
  warnings: string[];
  model: string;
  usage: Usage;
}

/**
 * One model answer that must parse against `schema` and pass `check`. A failure gets one
 * repair call with the errors named; after that we stop rather than spend more. An empty answer
 * is asked for once more unchanged: now and then the model reasons without end (a live run spent
 * all 32,000 tokens that way), and the next try is a fresh one.
 */
async function callChecked<S extends z.ZodObject>(
  llm: Llm,
  run: Run,
  base: PromptSpec,
  schema: S,
  check: (value: z.infer<S>) => { errors: string[]; warnings: string[] },
  opts: PersonaRunOptions,
): Promise<Called<z.infer<S>>> {
  const usage = emptyUsage();
  let prompt = base;
  let lastError = "";
  let lastRaw = "";
  let empty = false;
  let model = "";

  for (let i = 0; i < MAX_CALLS; i++) {
    let res: ChatResult;
    empty = false;
    try {
      res = await llm.run(run.report, run.facts, prompt, {
        json: true,
        temperature: opts.temperature ?? DEFAULT_TEMPERATURE,
        maxTokens: opts.maxTokens ?? DEFAULT_MAX_TOKENS,
      });
    } catch (e) {
      if (!(e instanceof EmptyAnswerError)) throw usage.calls ? new ApiFailedError(e, usage) : e;
      addUsage(usage, e);
      model = e.model;
      empty = true;
      lastError = e.finishReason === "length"
        ? `- the model spent its whole limit of ${opts.maxTokens ?? DEFAULT_MAX_TOKENS} tokens (max_tokens) thinking and wrote no answer`
        : "- the model gave an empty answer";
      continue;
    }
    addUsage(usage, res);
    model = res.model;
    lastRaw = res.content;
    // A cut-off answer is not a mistake a repair can fix: the same limit would cut it again.
    if (res.finishReason === "length") {
      throw new PersonaOutputError(
        `The model hit max_tokens (${opts.maxTokens ?? DEFAULT_MAX_TOKENS}) before finishing its answer; raise --max-tokens and run again.`,
        lastRaw,
        usage,
      );
    }

    const parsed = parseJson(res.content);
    if (!parsed.ok) {
      lastError = parsed.error;
    } else {
      const raw = parsed.value as Record<string, unknown>;
      const known = new Set(Object.keys(schema.shape));
      const extra = Object.fromEntries(Object.entries(raw).filter(([k]) => !known.has(k)));
      const body = Object.fromEntries(Object.entries(raw).filter(([k]) => known.has(k)));
      const shape = schema.safeParse(body);
      if (shape.success) {
        const { errors, warnings } = check(shape.data);
        if (!errors.length) {
          // Say why a second call was needed, so repeated causes show up in saved versions.
          const repaired = i > 0 ? [`repaired after: ${lastError.split("\n").slice(0, 3).map((l) => l.replace(/^- /, "")).join(" | ")}`] : [];
          return { value: shape.data, extra, warnings: [...warnings, ...repaired], model, usage };
        }
        lastError = errors.slice(0, MAX_REPAIR_ERRORS).map((e) => `- ${e}`).join("\n");
      } else {
        lastError = shape.error.issues
          .slice(0, MAX_REPAIR_ERRORS)
          .map((iss) => `- ${iss.path.join(".") || "(root)"}: ${iss.message}`)
          .join("\n");
      }
    }
    prompt = repairPrompt(base, res.content, lastError);
  }
  if (empty) throw new PersonaOutputError(`${MAX_CALLS} calls gave nothing usable; on the last, ${lastError.slice(2)}.`, lastRaw, usage);
  throw new PersonaOutputError(`Model output did not pass the persona checks after ${MAX_CALLS} calls:\n${lastError}`, lastRaw, usage);
}

const CELL_AXES = ["adoption", "priceOrientation", "categoryUsage"] as const;

/**
 * An axis the set plan assigned is a planning choice, not something the facts or the category
 * showed, so it is labelled "hypothesis" whatever the model wrote (live set 2 came back with
 * assigned axes labelled "category-norm" on invented norms). Done in code: free and certain,
 * where a repair call would cost money and might not take.
 */
export function relabelCellAxes(out: PersonaOutput, cell: ContrastCell | undefined): { value: PersonaOutput; warnings: string[] } {
  if (!cell) return { value: out, warnings: [] };
  const seg = { ...out.segmentation };
  const warnings: string[] = [];
  for (const axis of CELL_AXES) {
    const assigned = cell[axis];
    const got = seg[axis];
    if (!assigned || got.value !== assigned || got.provenance === "hypothesis") continue;
    const cite = `cell: ${axis} ${assigned}`;
    const evidence = got.evidence.some((e) => /^\s*cell\s*:/i.test(e)) ? got.evidence : [cite, ...got.evidence].slice(0, 4);
    (seg as Record<string, unknown>)[axis] = { ...got, provenance: "hypothesis", evidence };
    warnings.push(`segmentation.${axis}: assigned by the set plan, relabelled "hypothesis" (the model said "${got.provenance}")`);
  }
  // The situation also comes from the set plan (the frame call): the facts show the product suits
  // it, not that buyers in it exist, so it is a hypothesis too (Michael, 2026-12-21).
  if (cell.situation && seg.situation.provenance !== "hypothesis") {
    const was = seg.situation.provenance;
    const ev = seg.situation.evidence;
    const evidence = ev.some((e) => /^\s*cell\s*:/i.test(e)) ? ev : [`cell: ${cell.situation}`.slice(0, 300), ...ev].slice(0, 4);
    seg.situation = { ...seg.situation, provenance: "hypothesis", evidence };
    warnings.push(`segmentation.situation: planned by the set, relabelled "hypothesis" (the model said "${was}")`);
  }
  return { value: { ...out, segmentation: seg }, warnings };
}

/** What can lift each spending assumption above "hypothesis": someone actually said it. */
const SPENDING_BACKING = {
  purchaseHistory: ["competitors", "customerEvidence", "request"],
  budget: ["customerEvidence", "request"],
  style: ["customerEvidence", "request"],
};

/**
 * Purchase history, budget and spending style predict buying best but are not on a product
 * page, so they stay "hypothesis" unless the evidence is real. A budget is relative to a
 * price, so with no price it is "unknown". In code for the same reason as relabelCellAxes.
 */
export function settleSpending(out: PersonaOutput, facts: ProductFacts, hasRequest: boolean, cell?: ContrastCell): { value: PersonaOutput; warnings: string[] } {
  const spending = { ...out.spending };
  const warnings: string[] = [];
  for (const field of Object.keys(SPENDING_BACKING) as (keyof typeof SPENDING_BACKING)[]) {
    const got = spending[field];
    // A style the set plan assigned is a planning choice, whatever it cites.
    const planned = field === "style" && !!cell?.spendingStyle && spending.style.value === cell.spendingStyle;
    if (got.provenance === "hypothesis" || (!planned && citesAny(got.evidence, SPENDING_BACKING[field], facts, hasRequest))) continue;
    (spending as Record<string, unknown>)[field] = { ...got, provenance: "hypothesis" };
    warnings.push(`spending.${field}: ${planned ? "assigned by the set plan" : "no real evidence behind it"}, relabelled "hypothesis" (the model said "${got.provenance}")`);
  }
  const free = facts.pricingModel?.value === "free" || facts.priceTiers.some((t) => /\bfree\b/i.test(t.value.price));
  const priced = statesAmount(facts) || free;
  if (!priced && spending.budget.level !== "unknown") {
    warnings.push(`spending.budget: the facts state no price, so "${spending.budget.level}" was set to "unknown"`);
    spending.budget = { ...spending.budget, level: "unknown" };
  }
  return { value: { ...out, spending }, warnings };
}

/**
 * A page states prices, never what this person would pay, so that is read from the prices at best.
 * Applied before the checks too: they would otherwise spend a repair call on a label code can settle.
 */
export function settleWillingness(out: PersonaOutput, facts: ProductFacts, hasRequest: boolean): { value: PersonaOutput; warnings: string[] } {
  const pay = out.consumption.preferences.willingnessToPay;
  if (pay.provenance !== "stated" || citesAny(pay.evidence, SPENDING_BACKING.budget, facts, hasRequest)) return { value: out, warnings: [] };
  const preferences = { ...out.consumption.preferences, willingnessToPay: { ...pay, provenance: "inferred" as const } };
  return {
    value: { ...out, consumption: { ...out.consumption, preferences } },
    warnings: [`consumption.preferences.willingnessToPay: no one said what they would pay, relabelled "inferred" (the model said "stated")`],
  };
}

/** The labels code decides, applied to an answer that passed the checks. */
/**
 * The brackets on a fact ("Audit log [Enterprise plan]") are for the model to read and for the evidence to
 * cite. The prompt says so, but the model still copies them into text people read, so they come off here.
 */
export function dropOwnerMarks(out: PersonaOutput, facts: ProductFacts): PersonaOutput {
  const marks = ownerMarks(facts);
  if (!marks.length) return out;
  const clean = (v: unknown): unknown => {
    if (typeof v === "string") return marks.reduce((t, m) => t.replaceAll(m, ""), v);
    if (Array.isArray(v)) return v.map(clean);
    if (v && typeof v === "object") return Object.fromEntries(Object.entries(v).map(([k, x]) => [k, k === "evidence" ? x : clean(x)]));
    return v;
  };
  return clean(out) as PersonaOutput;
}

function settle(called: Called<PersonaOutput>, cell: ContrastCell | undefined, facts: ProductFacts, hasRequest: boolean): Called<PersonaOutput> {
  const axes = relabelCellAxes(dropOwnerMarks(called.value, facts), cell);
  const spending = settleSpending(axes.value, facts, hasRequest, cell);
  const pay = settleWillingness(spending.value, facts, hasRequest);
  return { ...called, value: pay.value, warnings: [...called.warnings, ...axes.warnings, ...spending.warnings, ...pay.warnings] };
}

/** The model's persona plus the identity drawn in code: the only place the two meet. */
export function assemblePersona(out: PersonaOutput, draw: Pick<IdentityDraw, "name" | "identity">): Persona {
  const { styling, personality, ...text } = out;
  return Persona.parse({ name: draw.name, ...text, personality: assignPersonality(personality), avatar: { ...draw.identity, ...styling } });
}

function personaCall(llm: Llm, run: Run, prompt: PromptSpec, opts: PersonaRunOptions, check: Omit<CheckOptions, "request" | "cell"> = {}) {
  const checkOpts: CheckOptions = { ...check, request: opts.request, cell: !!opts.cell || !!opts.keepCell };
  const hasRequest = !!opts.request || !!check.priorRequests?.length;
  return callChecked(llm, run, prompt, PersonaOutput, (o) => checkPersona(settleWillingness(o, run.facts, hasRequest).value, run.facts, checkOpts), opts);
}

/** Candidate buying situations for a set: one call, checked for identity words and evidence keys. */
export async function frameSituations(llm: Llm, run: Run, count: number, opts: PersonaRunOptions & { covered?: string[] } = {}) {
  return callChecked(llm, run, framePrompt(count, opts.request, opts.covered), FrameOutput, (f) => checkFrame(f, run.facts, opts.request), opts);
}

export const randomSeed = () => randomBytes(4).readUInt32BE(0);

/** First version of a persona for a product. The preflight report must be passing. */
export async function generatePersona(
  llm: Llm,
  run: Run,
  opts: PersonaRunOptions = {},
): Promise<Omit<PersonaVersion, "personaId">> {
  // The prompt is built before, and without, the identity draw.
  const called = await personaCall(llm, run, generatePrompt(opts.request, opts.cell), opts);
  const out = settle(called, opts.cell, run.facts, !!opts.request);
  const seed = opts.identitySeed ?? randomSeed();
  // Drawn after the call, from the seed alone; only mobility checks the job (identity.ts).
  const draw = drawIdentity(seed, { onFoot: situationOnFoot(out.value.segmentation) });
  // A team that asks about clothes gets what the model made of the request.
  if (opts.worn && !namesClothes(opts.request ?? "")) {
    out.value = { ...out.value, styling: dress(out.value.styling, { worn: opts.worn, seed, skinTone: draw.identity.skinTone }) };
  }
  // Where the plan and the facts disagree is for the team, so it sits with the checks, not in the summary.
  const planningNote = out.extra.planningNote;
  if (typeof planningNote === "string" && planningNote.trim()) out.warnings.push(`set plan: ${planningNote.trim()}`);
  return {
    schemaVersion: SCHEMA_VERSION,
    version: 1,
    parentVersion: null,
    createdAt: (opts.now?.() ?? new Date()).toISOString(),
    kind: "generate",
    changeNote: "First version.",
    ...(opts.request ? { request: opts.request } : {}),
    product: productRef(run),
    model: out.model,
    usage: out.usage,
    persona: assemblePersona(out.value, draw),
    ...(opts.set && opts.cell ? { set: { ...opts.set, cell: opts.cell } } : {}),
    generation: { promptVersion: PROMPT_VERSION, temperature: opts.temperature ?? DEFAULT_TEMPERATURE, identitySeed: seed },
    ...(out.warnings.length ? { warnings: out.warnings } : {}),
  };
}

/**
 * Next version of an existing persona, from fresh facts (re-run preflight on
 * the product's current inputs first) and an optional request from the team.
 * The name and identity parts carry over unchanged, so the character stays
 * recognisable; the model never sees them.
 */
export async function revisePersona(
  llm: Llm,
  run: Run,
  previous: PersonaVersion,
  opts: PersonaRunOptions = {},
): Promise<PersonaVersion> {
  const called = await personaCall(llm, run, revisePrompt(previous, opts.request), { ...opts, keepCell: !!previous.set }, {
    // "request:" evidence carried over from the version being revised stays citable.
    priorRequests: previous.request ? [previous.request] : [],
    forbiddenName: previous.persona.name,
  });
  const out = settle(called, previous.set?.cell, run.facts, !!(opts.request ?? previous.request));
  const note = typeof out.extra.changeNote === "string" && out.extra.changeNote.trim() ? out.extra.changeNote.trim() : undefined;
  const identity = identityOf(previous.persona.avatar);
  // The on-foot rule holds on revise too: a revised job done on foot drops the wheelchair only.
  if (situationOnFoot(out.value.segmentation)) identity.mobility = "standing";
  const draw = { name: previous.persona.name, identity };
  return {
    personaId: previous.personaId,
    schemaVersion: SCHEMA_VERSION,
    version: previous.version + 1,
    parentVersion: previous.version,
    createdAt: (opts.now?.() ?? new Date()).toISOString(),
    kind: "revise",
    changeNote: note ?? "Revised (the model gave no change note).",
    ...(opts.request ? { request: opts.request } : {}),
    product: productRef(run),
    model: out.model,
    usage: out.usage,
    persona: assemblePersona(out.value, draw),
    ...(previous.set ? { set: previous.set } : {}),
    generation: {
      promptVersion: PROMPT_VERSION,
      temperature: opts.temperature ?? DEFAULT_TEMPERATURE,
      identitySeed: previous.generation?.identitySeed ?? null,
    },
    ...(out.warnings.length ? { warnings: out.warnings } : {}),
  };
}

function productRef(run: Run): PersonaVersion["product"] {
  const ref: PersonaVersion["product"] = { factsHash: run.report.factsHash };
  if (run.facts.name?.value) ref.name = run.facts.name.value;
  return ref;
}

export function addUsage(u: Usage, res: { usage?: ChatResult["usage"] | undefined }) {
  u.calls += 1;
  u.promptTokens += res.usage?.prompt_tokens ?? 0;
  u.completionTokens += res.usage?.completion_tokens ?? 0;
  const oc = res.usage?.opencode;
  if (typeof oc?.list_cost === "number") u.listCostUsd = round6((u.listCostUsd ?? 0) + oc.list_cost);
  if (oc?.billing_source) u.billing = oc.billing_source;
}

/** Adds one usage record into another (a set's frame call into its first persona). */
export function mergeUsage(into: Usage, from: Usage): Usage {
  const out: Usage = {
    promptTokens: into.promptTokens + from.promptTokens,
    completionTokens: into.completionTokens + from.completionTokens,
    calls: into.calls + from.calls,
  };
  if (into.listCostUsd !== undefined || from.listCostUsd !== undefined) out.listCostUsd = round6((into.listCostUsd ?? 0) + (from.listCostUsd ?? 0));
  const billing = into.billing ?? from.billing;
  if (billing) out.billing = billing;
  return out;
}

function parseJson(text: string): { ok: true; value: unknown } | { ok: false; error: string } {
  // JSON mode should give bare json, but tolerate a fenced block.
  const body = text.trim().replace(/^```(?:json)?\s*/i, "").replace(/\s*```$/, "");
  try {
    const value = JSON.parse(body);
    if (!value || typeof value !== "object" || Array.isArray(value)) return { ok: false, error: "- (root): expected a json object" };
    return { ok: true, value };
  } catch (e) {
    return { ok: false, error: `- (root): not valid json (${e instanceof Error ? e.message : String(e)})` };
  }
}

const round6 = (n: number) => Math.round(n * 1e6) / 1e6;
