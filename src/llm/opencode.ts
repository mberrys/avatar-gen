/**
 * Client for Michael's opencode API (OpenAI-compatible /chat/completions).
 *
 * Every paid call goes through `GuardedLlm` (the chat transport is not
 * exported), which refuses to run unless it is handed a passing preflight
 * report for the exact facts being sent. That is
 * the "check inputs before spending the run" rule, enforced in code rather
 * than by convention.
 */
import type { ProductFacts } from "../types.js";
import { factsForPrompt, factsHash, type PreflightReport } from "../preflight/index.js";

import type { FetchLike } from "../intake/url.js";

export interface LlmConfig {
  baseUrl: string;
  apiKey: string;
  model: string;
  timeoutMs: number;
}

export class ConfigError extends Error {}

export class PreflightBlockedError extends Error {
  constructor(public report: PreflightReport | undefined, reason: string) {
    super(`Paid run refused: ${reason}`);
  }
}

/** OpenCode Go (subscription) endpoint and DeepSeek V4.1 Flash id, both confirmed with `check-api`. */
export const DEFAULT_BASE_URL = "https://opencode.ai/zen/go/v1";
export const DEFAULT_MODEL = "deepseek-v4.1-flash";

export function loadLlmConfig(env: NodeJS.ProcessEnv = process.env): LlmConfig {
  // RA_OPENCODE_API_KEY is the name already set on Michael's machine.
  const apiKey = env.OPENCODE_API_KEY || env.RA_OPENCODE_API_KEY;
  if (!apiKey) {
    throw new ConfigError("Set OPENCODE_API_KEY or RA_OPENCODE_API_KEY (see .env.example).");
  }
  return {
    baseUrl: (env.OPENCODE_BASE_URL || DEFAULT_BASE_URL).replace(/\/+$/, ""),
    apiKey,
    model: env.OPENCODE_MODEL || DEFAULT_MODEL,
    timeoutMs: Number(env.OPENCODE_TIMEOUT_MS || 120000),
  };
}

export interface ChatMessage {
  role: "system" | "user" | "assistant";
  content: string;
}

export interface ChatResult {
  content: string;
  usage?: { prompt_tokens?: number; completion_tokens?: number; total_tokens?: number };
  model: string;
}

type ChatOpts = { json?: boolean; temperature?: number; maxTokens?: number };

/** Free endpoints only. Paid chat calls are reachable solely through GuardedLlm. */
export class OpencodeClient {
  constructor(private cfg: LlmConfig, private fetchImpl: FetchLike = globalThis.fetch as FetchLike) {}

  get model(): string {
    return this.cfg.model;
  }

  /** Free call: lists models so the configured id can be checked before any paid run. */
  async listModels(): Promise<string[]> {
    const body = (await requestJson(this.cfg, this.fetchImpl, "GET", "/models")) as { data?: { id: string }[] };
    return (body.data ?? []).map((m) => m.id).sort();
  }
}

/**
 * Product-agnostic instructions for one run. The product facts are never
 * passed in here: GuardedLlm adds them itself from the facts it checked.
 */
export interface PromptSpec {
  /** System prompt: role, output schema, style rules. */
  system: string;
  /** What to produce from the facts, e.g. "Write the persona's interests as JSON". */
  task: string;
}

/**
 * The only way to reach the paid chat endpoint. It checks the report passed
 * and was produced for these exact facts, then writes those checked facts into
 * the prompt itself, so a caller can't send a prompt about a different product.
 */
export class GuardedLlm {
  constructor(private cfg: LlmConfig, private fetchImpl: FetchLike = globalThis.fetch as FetchLike) {}

  async run(report: PreflightReport | undefined, facts: ProductFacts, prompt: PromptSpec, opts: ChatOpts = {}): Promise<ChatResult> {
    assertRunnable(report, facts);
    return chatRequest(this.cfg, this.fetchImpl, buildMessages(prompt, facts), opts);
  }
}

/** The exact messages GuardedLlm sends: instructions, then the checked facts as JSON. */
export function buildMessages(prompt: PromptSpec, facts: ProductFacts): ChatMessage[] {
  return [
    { role: "system", content: prompt.system },
    {
      role: "user",
      content: `${prompt.task}\n\nProduct facts (JSON, verified by preflight):\n${JSON.stringify(factsForPrompt(facts), null, 2)}`,
    },
  ];
}

export function assertRunnable(report: PreflightReport | undefined, facts: ProductFacts): asserts report is PreflightReport {
  if (!report) throw new PreflightBlockedError(undefined, "no preflight report");
  if (!report.ready) throw new PreflightBlockedError(report, report.blockers.join(" "));
  if (report.factsHash !== factsHash(facts)) {
    throw new PreflightBlockedError(report, "preflight report was made for different facts; re-run preflight");
  }
}

// ---------- transport (module-private) ----------

async function chatRequest(cfg: LlmConfig, fetchImpl: FetchLike, messages: ChatMessage[], opts: ChatOpts): Promise<ChatResult> {
  const body: Record<string, unknown> = { model: cfg.model, messages, temperature: opts.temperature ?? 0.7 };
  if (opts.maxTokens) body.max_tokens = opts.maxTokens;
  if (opts.json) body.response_format = { type: "json_object" };
  const data = (await requestJson(cfg, fetchImpl, "POST", "/chat/completions", body)) as {
    choices?: { message?: { content?: string } }[];
    usage?: ChatResult["usage"];
    model?: string;
  };
  const content = data.choices?.[0]?.message?.content;
  if (typeof content !== "string") throw new Error("opencode API returned no message content");
  const out: ChatResult = { content, model: data.model ?? cfg.model };
  if (data.usage) out.usage = data.usage;
  return out;
}

/** One HTTP exchange under one deadline, response body included. */
async function requestJson(cfg: LlmConfig, fetchImpl: FetchLike, method: string, path: string, body?: unknown): Promise<unknown> {
  const ctrl = new AbortController();
  const t = setTimeout(() => ctrl.abort(), cfg.timeoutMs);
  try {
    const init: RequestInit = {
      method,
      headers: { authorization: `Bearer ${cfg.apiKey}`, "content-type": "application/json" },
      signal: ctrl.signal,
    };
    if (body !== undefined) init.body = JSON.stringify(body);
    const res = await fetchImpl(`${cfg.baseUrl}${path}`, init);
    if (!res.ok) {
      const text = (await res.text().catch(() => "")).slice(0, 500);
      throw new Error(`opencode API ${method} ${path} failed: HTTP ${res.status} ${text}`);
    }
    return await res.json();
  } finally {
    clearTimeout(t);
  }
}
