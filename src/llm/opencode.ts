/**
 * Client for Michael's opencode API (OpenAI-compatible /chat/completions).
 *
 * Every paid call goes through `GuardedLlm`, which refuses to run unless it is
 * handed a passing preflight report for the exact facts being sent. That is
 * the "check inputs before spending the run" rule, enforced in code rather
 * than by convention.
 */
import type { ProductFacts } from "../types.js";
import { factsHash, type PreflightReport } from "../preflight/index.js";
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

export class OpencodeClient {
  constructor(private cfg: LlmConfig, private fetchImpl: FetchLike = globalThis.fetch as FetchLike) {}

  get model(): string {
    return this.cfg.model;
  }

  /** Free call: lists models so the configured id can be checked before any paid run. */
  async listModels(): Promise<string[]> {
    const res = await this.request("GET", "/models");
    const body = (await res.json()) as { data?: { id: string }[] };
    return (body.data ?? []).map((m) => m.id).sort();
  }

  /** Low-level chat call. Do not call directly for persona runs; use GuardedLlm. */
  async chat(messages: ChatMessage[], opts: { json?: boolean; temperature?: number; maxTokens?: number } = {}): Promise<ChatResult> {
    const body: Record<string, unknown> = {
      model: this.cfg.model,
      messages,
      temperature: opts.temperature ?? 0.7,
    };
    if (opts.maxTokens) body.max_tokens = opts.maxTokens;
    if (opts.json) body.response_format = { type: "json_object" };
    const res = await this.request("POST", "/chat/completions", body);
    const data = (await res.json()) as {
      choices?: { message?: { content?: string } }[];
      usage?: ChatResult["usage"];
      model?: string;
    };
    const content = data.choices?.[0]?.message?.content;
    if (typeof content !== "string") throw new Error("opencode API returned no message content");
    const out: ChatResult = { content, model: data.model ?? this.cfg.model };
    if (data.usage) out.usage = data.usage;
    return out;
  }

  private async request(method: string, path: string, body?: unknown): Promise<Response> {
    const ctrl = new AbortController();
    const t = setTimeout(() => ctrl.abort(), this.cfg.timeoutMs);
    try {
      const init: RequestInit = {
        method,
        headers: { authorization: `Bearer ${this.cfg.apiKey}`, "content-type": "application/json" },
        signal: ctrl.signal,
      };
      if (body !== undefined) init.body = JSON.stringify(body);
      const res = await this.fetchImpl(`${this.cfg.baseUrl}${path}`, init);
      if (!res.ok) {
        const text = (await res.text().catch(() => "")).slice(0, 500);
        throw new Error(`opencode API ${method} ${path} failed: HTTP ${res.status} ${text}`);
      }
      return res;
    } finally {
      clearTimeout(t);
    }
  }
}

/**
 * The only way persona generation (step 2) should reach the model.
 * It checks the report is passing AND was produced for these exact facts.
 */
export class GuardedLlm {
  constructor(private client: Pick<OpencodeClient, "chat">) {}

  async run(
    report: PreflightReport | undefined,
    facts: ProductFacts,
    messages: ChatMessage[],
    opts: { json?: boolean; temperature?: number; maxTokens?: number } = {},
  ): Promise<ChatResult> {
    assertRunnable(report, facts);
    return this.client.chat(messages, opts);
  }
}

export function assertRunnable(report: PreflightReport | undefined, facts: ProductFacts): asserts report is PreflightReport {
  if (!report) throw new PreflightBlockedError(undefined, "no preflight report");
  if (!report.ready) throw new PreflightBlockedError(report, report.blockers.join(" "));
  if (report.factsHash !== factsHash(facts)) {
    throw new PreflightBlockedError(report, "preflight report was made for different facts; re-run preflight");
  }
}
