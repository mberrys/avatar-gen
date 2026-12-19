#!/usr/bin/env node
import { parseArgs } from "node:util";
import { readFile, writeFile } from "node:fs/promises";
import { existsSync } from "node:fs";
import { prepareRun } from "./pipeline.js";
import { formatReport } from "./preflight/format.js";
import { ConfigError, OpencodeClient, loadLlmConfig } from "./llm/opencode.js";

const HELP = `avatar-gen — product persona + avatar generator (step 1: intake and preflight)

Usage:
  avatar-gen preflight [--url URL]... [--meta FILE.json]... [--doc FILE]... [options]
  avatar-gen check-api

preflight   Read inputs, extract product facts, and check there is enough to
            produce interests, consumption beliefs/preferences and a 3D avatar
            spec. Makes no paid call. Exits 0 when ready, 2 when not.
  --url URL         Landing page (also reads up to --pages same-site pricing/features/about pages)
  --meta FILE       Product metadata JSON (name, audience, pricing, brandColors…)
  --doc FILE        Document: .md .txt .html .pdf (or .json metadata)
  --pages N         Extra same-site pages to read per URL (default 4, 0 to disable)
  --render          Load URLs in headless Chromium (needs Playwright) for JS-only sites
  --min-score X     Per-output score threshold (default 0.6)
  --json            Print the full report and facts as JSON
  --out FILE        Also write the JSON (sources, facts, report) to FILE

check-api   Free call to the opencode API: confirms the key works and that
            OPENCODE_MODEL is in the model list.
`;

async function main(argv: string[]): Promise<number> {
  const [cmd, ...rest] = argv;
  if (!cmd || cmd === "-h" || cmd === "--help") {
    process.stdout.write(HELP);
    return 0;
  }
  if (cmd === "check-api") return checkApi();
  if (cmd !== "preflight") {
    process.stderr.write(`unknown command: ${cmd}\n\n${HELP}`);
    return 64;
  }

  const { values } = parseArgs({
    args: rest,
    options: {
      url: { type: "string", multiple: true },
      meta: { type: "string", multiple: true },
      doc: { type: "string", multiple: true },
      pages: { type: "string" },
      render: { type: "boolean" },
      "min-score": { type: "string" },
      json: { type: "boolean" },
      out: { type: "string" },
    },
  });

  const metadata = await Promise.all(
    (values.meta ?? []).map(async (p) => JSON.parse(await readFile(p, "utf8")) as Record<string, unknown>),
  );
  const urlOpts: { maxExtraPages?: number; render?: boolean } = {};
  if (values.pages !== undefined) urlOpts.maxExtraPages = Number(values.pages);
  if (values.render) urlOpts.render = true;
  const pfOpts: { minScore?: number } = {};
  if (values["min-score"] !== undefined) pfOpts.minScore = Number(values["min-score"]);

  const run = await prepareRun(
    { urls: values.url ?? [], metadata, documents: values.doc ?? [] },
    { url: urlOpts, preflight: pfOpts },
  );

  const json = JSON.stringify(
    { report: run.report, facts: run.facts, sources: run.sources.map(({ html: _h, ...s }) => s) },
    null,
    2,
  );
  if (values.out) await writeFile(values.out, json);
  process.stdout.write((values.json ? json : formatReport(run.report, run.facts)) + "\n");
  return run.report.ready ? 0 : 2;
}

async function checkApi(): Promise<number> {
  try {
    const cfg = loadLlmConfig();
    const models = await new OpencodeClient(cfg).listModels();
    const hit = models.includes(cfg.model);
    process.stdout.write(`API OK at ${cfg.baseUrl} · ${models.length} models\n`);
    process.stdout.write(hit ? `✔ ${cfg.model} is available\n` : `✘ ${cfg.model} not found. DeepSeek ids: ${models.filter((m) => /deepseek/i.test(m)).join(", ") || "none"}\n`);
    return hit ? 0 : 1;
  } catch (e) {
    process.stderr.write(`${e instanceof ConfigError ? "Config: " : ""}${e instanceof Error ? e.message : String(e)}\n`);
    return 1;
  }
}

// Load ./.env when present (Node >= 22.12 has process.loadEnvFile). Real env vars win.
if (existsSync(".env")) {
  const before = { ...process.env };
  process.loadEnvFile(".env");
  Object.assign(process.env, before);
}

main(process.argv.slice(2)).then(
  // exitCode, not exit(): exiting while fetch's sockets close trips a libuv assert on Windows.
  (code) => {
    process.exitCode = code;
  },
  (e: unknown) => {
    process.stderr.write(`error: ${e instanceof Error ? e.message : String(e)}\n`);
    process.exitCode = 1;
  },
);
