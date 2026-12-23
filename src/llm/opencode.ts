/**
 * Client for Michael's opencode API (OpenAI-compatible /chat/completions).
 *
 * Every paid call goes through `GuardedLlm` (the chat transport is not
 * exported), which refuses to run unless it is handed a passing preflight
 * report for the exact facts being sent. That is
 * the "check inputs before spending the run" rule, enforced in code rather
 * than by convention.
 */
import { randomUUID } from "node:crypto";
import type { ProductFacts } from "../types.js";
import { factsForPrompt, factsHash, type PreflightReport } from "../preflight/index.js";

import { Agent, fetch as undiciFetch } from "undici";
import type { FetchLike } from "../intake/url.js";

/**
 * Node's built-in fetch gives up when response headers take over 300 s (undici's default
 * headersTimeout), whatever our own deadline says; a long reasoning call can hold headers
 * that long. This dispatcher turns undici's own header and body timers off, so the
 * AbortController deadline in requestJson (chatTimeoutMs) is the only limit.
 */
const LONG_CALLS = new Agent({ headersTimeout: 0, bodyTimeout: 0 });
export const longFetch: FetchLike = ((url: string, init?: RequestInit) =>
  undiciFetch(url, { ...(init as object), dispatcher: LONG_CALLS } as Parameters<typeof undiciFetch>[1])) as unknown as FetchLike;

/** OpenCode Go asks clients to name themselves rather than send a generic HTTP-library agent. */
export const USER_AGENT = "avatar-gen/0.1";

/** A stable id per conversation; Go refuses chat calls without it (`x-opencode-session`). */
export function newSessionId(): string {
  return `ses_${randomUUID().replace(/-/g, "")}`;
}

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

export interface ChatUsage {
  prompt_tokens?: number;
  completion_tokens?: number;
  total_tokens?: number;
  /** opencode's own billing detail, e.g. list cost in USD and whether Go allowance paid. */
  opencode?: { billing_source?: string; list_cost?: number };
}

export interface ChatResult {
  content: string;
  usage?: ChatUsage;
  model: string;
  finishReason?: string;
}

/** The model was paid but wrote no answer; the usage says what that cost. */
export class EmptyAnswerError extends Error {
  constructor(public finishReason: string | undefined, public usage: ChatUsage | undefined, public model: string) {
    // DeepSeek reasons first; a tight max_tokens can be spent before any answer is written.
    super(`opencode API returned no message content${finishReason === "length" ? " (hit max_tokens: raise the limit)" : ""}`);
  }
}

export type ChatOpts = { json?: boolean; temperature?: number; maxTokens?: number };

/** Free endpoints only. Paid chat calls are reachable solely through GuardedLlm. */
export class OpencodeClient {
  constructor(private cfg: LlmConfig, private fetchImpl: FetchLike = longFetch) {}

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
  /**
   * Sent as `x-opencode-session`, which OpenCode Go requires on chat calls.
   * One GuardedLlm per conversation (a run and its repair call share it);
   * call newSession() to start another.
   */
  sessionId: string = newSessionId();

  constructor(private cfg: LlmConfig, private fetchImpl: FetchLike = longFetch) {}

  newSession(): string {
    this.sessionId = newSessionId();
    return this.sessionId;
  }

  async run(report: PreflightReport | undefined, facts: ProductFacts, prompt: PromptSpec, opts: ChatOpts = {}): Promise<ChatResult> {
    assertRunnable(report, facts);
    return chatRequest(this.cfg, this.fetchImpl, this.sessionId, buildMessages(prompt, facts), opts);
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

async function chatRequest(
  cfg: LlmConfig,
  fetchImpl: FetchLike,
  sessionId: string,
  messages: ChatMessage[],
  opts: ChatOpts,
): Promise<ChatResult> {
  const body: Record<string, unknown> = { model: cfg.model, messages, temperature: opts.temperature ?? 0.7 };
  if (opts.maxTokens) body.max_tokens = opts.maxTokens;
  if (opts.json) body.response_format = { type: "json_object" };
  const data = (await requestJson(cfg, fetchImpl, "POST", "/chat/completions", body, sessionId, chatTimeoutMs(cfg, opts))) as {
    choices?: { message?: { content?: string }; finish_reason?: string }[];
    usage?: ChatUsage;
    model?: string;
  };
  const choice = data.choices?.[0];
  const content = choice?.message?.content;
  if (typeof content !== "string" || !content.trim()) {
    throw new EmptyAnswerError(choice?.finish_reason, data.usage, data.model ?? cfg.model);
  }
  const out: ChatResult = { content, model: data.model ?? cfg.model };
  if (data.usage) out.usage = data.usage;
  if (choice?.finish_reason) out.finishReason = choice.finish_reason;
  return out;
}

/**
 * DeepSeek reasons before answering, so a call's time grows with max_tokens: a 32k-token
 * persona call ran past 120s on a live run. The deadline scales at 20 ms per allowed token
 * (about 50 tokens/s, slower than observed) plus a minute, and never drops below the
 * configured timeout.
 */
export function chatTimeoutMs(cfg: Pick<LlmConfig, "timeoutMs">, opts: Pick<ChatOpts, "maxTokens">): number {
  return Math.max(cfg.timeoutMs, opts.maxTokens ? 60000 + opts.maxTokens * 20 : 0);
}

/** One HTTP exchange under one deadline, response body included. */
async function requestJson(
  cfg: LlmConfig,
  fetchImpl: FetchLike,
  method: string,
  path: string,
  body?: unknown,
  sessionId?: string,
  timeoutMs = cfg.timeoutMs,
): Promise<unknown> {
  const ctrl = new AbortController();
  const t = setTimeout(() => ctrl.abort(), timeoutMs);
  try {
    const init: RequestInit = {
      method,
      headers: {
        authorization: `Bearer ${cfg.apiKey}`,
        "content-type": "application/json",
        // OpenCode Go: name the client, and route each conversation by its session id.
        "user-agent": USER_AGENT,
        ...(sessionId ? { "x-opencode-session": sessionId } : {}),
      },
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
