import type { ChatResult, GuardedLlm, PromptSpec } from "../llm/opencode.js";
import type { PreparedRun } from "../pipeline.js";
import { generatePrompt, repairPrompt, revisePrompt } from "./prompt.js";
import { Persona, type PersonaVersion } from "./schema.js";

/** The guarded path to the model; nothing here can reach the chat endpoint another way. */
type Llm = Pick<GuardedLlm, "run">;

export interface PersonaRunOptions {
  /** Free-text steer from the team, e.g. "skew younger" or "they now sell to agencies". */
  request?: string;
  /** DeepSeek reasons before it answers; too low a limit leaves no room for the json. */
  maxTokens?: number;
  temperature?: number;
  now?: () => Date;
}

export class PersonaOutputError extends Error {
  constructor(message: string, public raw: string) {
    super(message);
  }
}

/** At most one repair call when the json does not validate: retries cost money. */
const MAX_CALLS = 2;

interface ModelOutput {
  persona: Persona;
  changeNote?: string;
  model: string;
  usage: PersonaVersion["usage"];
}

async function callForPersona(
  llm: Llm,
  run: Pick<PreparedRun, "facts" | "report">,
  base: PromptSpec,
  opts: PersonaRunOptions,
): Promise<ModelOutput> {
  const usage: PersonaVersion["usage"] = { promptTokens: 0, completionTokens: 0, calls: 0 };
  let prompt = base;
  let lastError = "";
  let lastRaw = "";
  let model = "";

  for (let i = 0; i < MAX_CALLS; i++) {
    const res: ChatResult = await llm.run(run.report, run.facts, prompt, {
      json: true,
      temperature: opts.temperature ?? 0.7,
      maxTokens: opts.maxTokens ?? 8000,
    });
    addUsage(usage, res);
    model = res.model;
    lastRaw = res.content;

    const parsed = parseJson(res.content);
    if (!parsed.ok) {
      lastError = parsed.error;
    } else {
      const { changeNote, ...rest } = parsed.value as Record<string, unknown>;
      const check = Persona.safeParse(rest);
      if (check.success) {
        const out: ModelOutput = { persona: check.data, model, usage };
        if (typeof changeNote === "string" && changeNote.trim()) out.changeNote = changeNote.trim();
        return out;
      }
      lastError = check.error.issues
        .slice(0, 12)
        .map((iss) => `- ${iss.path.join(".") || "(root)"}: ${iss.message}`)
        .join("\n");
    }
    prompt = repairPrompt(base, res.content, lastError);
  }
  throw new PersonaOutputError(`Model output did not match the persona schema after ${MAX_CALLS} calls:\n${lastError}`, lastRaw);
}

/** First version of a persona for a product. The preflight report must be passing. */
export async function generatePersona(
  llm: Llm,
  run: Pick<PreparedRun, "facts" | "report">,
  opts: PersonaRunOptions = {},
): Promise<Omit<PersonaVersion, "personaId">> {
  const out = await callForPersona(llm, run, generatePrompt(opts.request), opts);
  return {
    version: 1,
    parentVersion: null,
    createdAt: (opts.now?.() ?? new Date()).toISOString(),
    kind: "generate",
    changeNote: "First version.",
    ...(opts.request ? { request: opts.request } : {}),
    product: productRef(run),
    model: out.model,
    usage: out.usage,
    persona: out.persona,
  };
}

/**
 * Next version of an existing persona, from fresh facts (re-run preflight on
 * the product's current inputs first) and an optional request from the team.
 */
export async function revisePersona(
  llm: Llm,
  run: Pick<PreparedRun, "facts" | "report">,
  previous: PersonaVersion,
  opts: PersonaRunOptions = {},
): Promise<PersonaVersion> {
  const out = await callForPersona(llm, run, revisePrompt(previous, opts.request), opts);
  return {
    personaId: previous.personaId,
    version: previous.version + 1,
    parentVersion: previous.version,
    createdAt: (opts.now?.() ?? new Date()).toISOString(),
    kind: "revise",
    changeNote: out.changeNote ?? "Revised (the model gave no change note).",
    ...(opts.request ? { request: opts.request } : {}),
    product: productRef(run),
    model: out.model,
    usage: out.usage,
    persona: out.persona,
  };
}

function productRef(run: Pick<PreparedRun, "facts" | "report">): PersonaVersion["product"] {
  const ref: PersonaVersion["product"] = { factsHash: run.report.factsHash };
  if (run.facts.name?.value) ref.name = run.facts.name.value;
  return ref;
}

function addUsage(u: PersonaVersion["usage"], res: ChatResult) {
  u.calls += 1;
  u.promptTokens += res.usage?.prompt_tokens ?? 0;
  u.completionTokens += res.usage?.completion_tokens ?? 0;
  const oc = res.usage?.opencode;
  if (typeof oc?.list_cost === "number") u.listCostUsd = round6((u.listCostUsd ?? 0) + oc.list_cost);
  if (oc?.billing_source) u.billing = oc.billing_source;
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
