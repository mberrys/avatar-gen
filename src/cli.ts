#!/usr/bin/env node
import { parseArgs } from "node:util";
import { mkdir, writeFile } from "node:fs/promises";
import { existsSync } from "node:fs";
import { dirname, join, resolve } from "node:path";
import { prepareSavedInputs, type PreparedRun, type SavedInputs } from "./pipeline.js";
import { formatReport } from "./preflight/format.js";
import { ConfigError, GuardedLlm, OpencodeClient, PreflightBlockedError, loadLlmConfig } from "./llm/opencode.js";
import { DEFAULT_MAX_TOKENS, PersonaOutputError, revisePersona, type PersonaRunOptions } from "./persona/generate.js";
import { DEFAULT_SET_SIZE, MAX_SET_SIZE, PersonaSetError, generatePersonaSet } from "./persona/set.js";
import { DEFAULT_PERSONA_ROOT, loadVersion, newPersonaId, personaFolder, saveVersion, savedCells } from "./persona/store.js";
import { formatPersona } from "./persona/format.js";
import { assemblePersonaAvatar } from "./avatar/assemble.js";
import { MissingPartsError } from "./avatar/kit.js";
import { avatarPage, renderStills } from "./avatar/page.js";
import type { PersonaVersion } from "./persona/schema.js";
import { withProductBackdrop } from "./web/library.js";
import { DEFAULT_PORT, startWeb } from "./web/server.js";

const HELP = `avatar-gen — product personas and claymation avatar specs

Usage:
  avatar-gen preflight [inputs] [--json] [--out FILE]
  avatar-gen persona   [inputs] [--count N] [--request TEXT] [--max-tokens N] [--root DIR] [--json]
  avatar-gen revise    PERSONA [inputs] [--request TEXT] [--max-tokens N] [--json]
  avatar-gen show      PERSONA [--json]
  avatar-gen avatar    PERSONA [--out DIR] [--no-png]
  avatar-gen web       [--port N] [--root DIR]
  avatar-gen check-api

Inputs:
  --url URL         Landing page (also reads up to --pages same-site pricing/features/about pages)
  --meta FILE       Product metadata JSON (name, audience, pricing, brandColors…)
  --doc FILE        Document: .md .txt .html .pdf (or .json metadata)
  --pages N         Extra same-site pages to read per URL (default 4, 0 to disable)
  --render          Load URLs in headless Chromium (needs Playwright) for JS-only sites
  --min-score X     Per-output score threshold (default 0.6)
  --max-tokens N    Output cap per model call, reasoning included (default ${DEFAULT_MAX_TOKENS})

preflight   Read inputs, extract product facts, and check there is enough to
            produce interests, consumption beliefs/preferences and a 3D avatar
            spec. Makes no paid call. Exits 0 when ready, 2 when not.
persona     Preflight, then (only if it passes) create version 1 of a set of
            --count contrasting personas (default ${DEFAULT_SET_SIZE}, max ${MAX_SET_SIZE}) under --root
            (default ./personas). Costs 1 call to frame the buying situations
            plus 1 call per persona (each may need 1 repair). --count 1 makes a
            single persona in 1 call. Appearance is drawn in code, never by the model.
revise      Make the next version of PERSONA (a persona folder). Re-reads the
            inputs saved with it unless you pass new ones, re-runs preflight,
            and applies --request, e.g. --request "they now sell to agencies".
show        Print a persona. PERSONA is a folder (latest), folder@N, or a vNNN.json file.
avatar      Build PERSONA's 3D avatar from the baked parts library. Writes to --out
            (default ./avatars): an .html page that shows it idling (open it in
            any browser), a .glb with a 10 s idle clip at 30 fps, and a .png
            still (needs Playwright; --no-png skips it). Makes no model call.
            Exits 2 and lists what is missing if the library lacks a part.
web         The same steps in a browser, on this computer only: check a product page,
            make a set of personas, see their avatars, revise and compare versions.
            Opens on http://localhost:4173 unless --port says otherwise.
check-api   Free call to the opencode API: confirms the key works and that
            OPENCODE_MODEL is in the model list.
`;

const INPUT_OPTIONS = {
  url: { type: "string", multiple: true },
  meta: { type: "string", multiple: true },
  doc: { type: "string", multiple: true },
  pages: { type: "string" },
  render: { type: "boolean" },
  "min-score": { type: "string" },
  json: { type: "boolean" },
  out: { type: "string" },
  request: { type: "string" },
  root: { type: "string" },
  count: { type: "string" },
  "max-tokens": { type: "string" },
  "no-png": { type: "boolean" },
  port: { type: "string" },
} as const;

type Values = ReturnType<typeof parseCli>["values"];

function parseCli(args: string[]) {
  return parseArgs({ args, options: INPUT_OPTIONS, allowPositionals: true });
}

async function main(argv: string[]): Promise<number> {
  const [cmd, ...rest] = argv;
  if (!cmd || cmd === "-h" || cmd === "--help") {
    process.stdout.write(HELP);
    return 0;
  }
  if (cmd === "check-api") return checkApi();
  if (!["preflight", "persona", "revise", "show", "avatar", "web"].includes(cmd)) {
    process.stderr.write(`unknown command: ${cmd}\n\n${HELP}`);
    return 64;
  }
  const { values, positionals } = parseCli(rest);
  if (cmd === "web") return web(values);
  if (cmd === "show") return show(positionals[0], values);
  if (cmd === "avatar") return avatar(positionals[0], values);
  if (cmd === "revise") return revise(positionals[0], values);

  const inputs = inputsFrom(values);
  const run = await prepare(inputs, values);
  if (cmd === "preflight") {
    const json = JSON.stringify(
      { report: run.report, facts: run.facts, sources: run.sources.map(({ html: _h, ...s }) => s) },
      null,
      2,
    );
    if (values.out) await writeFile(values.out, json);
    process.stdout.write((values.json ? json : formatReport(run.report, run.facts)) + "\n");
    return run.report.ready ? 0 : 2;
  }
  return persona(run, inputs, values);
}

function inputsFrom(values: Values): SavedInputs {
  return {
    urls: values.url ?? [],
    metadata: (values.meta ?? []).map((p) => resolve(p)),
    documents: (values.doc ?? []).map((p) => resolve(p)),
    ...(values.render ? { render: true } : {}),
  };
}

async function prepare(inputs: SavedInputs, values: Values): Promise<PreparedRun> {
  const urlOpts: { maxExtraPages?: number; render?: boolean } = {};
  if (values.pages !== undefined) urlOpts.maxExtraPages = Number(values.pages);
  if (values.render) urlOpts.render = true;
  const pfOpts: { minScore?: number } = {};
  if (values["min-score"] !== undefined) pfOpts.minScore = Number(values["min-score"]);
  return prepareSavedInputs(inputs, { url: urlOpts, preflight: pfOpts });
}

/** Stops before any paid call when preflight fails, and says what to add. */
function gate(run: PreparedRun): boolean {
  if (run.report.ready) {
    process.stderr.write(`Preflight passed (~${run.report.estimatedInputTokens} input tokens of facts). Calling the model…\n`);
    return true;
  }
  process.stdout.write(formatReport(run.report, run.facts) + "\n\nNo paid call made.\n");
  return false;
}

async function persona(run: PreparedRun, inputs: SavedInputs, values: Values): Promise<number> {
  const count = values.count === undefined ? DEFAULT_SET_SIZE : Number(values.count);
  if (!Number.isInteger(count) || count < 1 || count > MAX_SET_SIZE) {
    process.stderr.write(`--count must be a whole number from 1 to ${MAX_SET_SIZE}\n`);
    return 64;
  }
  if (!gate(run)) return 2;
  const llm = new GuardedLlm(loadLlmConfig());
  const root = values.root ?? DEFAULT_PERSONA_ROOT;
  const save = async (drafts: Omit<PersonaVersion, "personaId">[]) => {
    const saved: { v: PersonaVersion; path: string }[] = [];
    for (const draft of drafts) {
      const v: PersonaVersion = { personaId: newPersonaId(root, draft.product.name, draft.persona.name), ...draft, inputs };
      saved.push({ v, path: await saveVersion(root, v) });
    }
    if (values.json) {
      // One json document on stdout: an array for a set, the version alone for a single persona.
      const docs = saved.map((x) => x.v);
      process.stdout.write(JSON.stringify(count === 1 ? docs[0] : docs, null, 2) + "\n");
      for (const x of saved) process.stderr.write(`Saved ${x.path}\n`);
    } else {
      saved.forEach((x, i) => process.stdout.write((i ? "\n" : "") + formatPersona(x.v) + `\n\nSaved ${x.path}\n`));
    }
  };
  try {
    await save(await generatePersonaSet(llm, run, { count, existing: await savedCells(root, run.facts.name?.value), ...runOptions(values) }));
    return 0;
  } catch (e) {
    if (!(e instanceof PersonaSetError)) throw e;
    // Keep what was paid for; the error below says which persona failed.
    if (e.drafts.length) await save(e.drafts);
    const cost = e.usage.listCostUsd !== undefined ? `, ~$${e.usage.listCostUsd.toFixed(4)} list` : "";
    process.stderr.write(`Spent ${e.usage.calls} call(s)${cost} on this set.\n`);
    if (e.cause instanceof PersonaOutputError) process.stderr.write(`last model output:\n${e.cause.raw.slice(0, 2000)}\n`);
    process.stderr.write(`error: ${e.message}\n`);
    return 1;
  }
}

async function revise(ref: string | undefined, values: Values): Promise<number> {
  if (!ref) {
    process.stderr.write("revise needs a persona folder, e.g. avatar-gen revise personas/acme-maya\n");
    return 64;
  }
  const previous = await loadVersion(ref);
  const given = inputsFrom(values);
  const hasNew = given.urls.length + given.metadata.length + given.documents.length > 0;
  const saved = previous.inputs && { ...previous.inputs, ...(values.render ? { render: true } : {}) };
  const inputs = hasNew ? given : saved;
  if (!inputs) {
    process.stderr.write("This persona has no saved inputs; pass --url/--meta/--doc.\n");
    return 64;
  }
  const run = await prepare(inputs, values);
  if (!gate(run)) return 2;
  const llm = new GuardedLlm(loadLlmConfig());
  const v: PersonaVersion = { ...(await revisePersona(llm, run, previous, runOptions(values))), inputs };
  const root = personaRoot(ref);
  return report(v, await saveVersion(root, v), values);
}

/** Guards against a typo (an extra zero) turning into a long, costly call and timeout. */
const MAX_TOKENS_CAP = 128000;

function runOptions(values: Values): PersonaRunOptions {
  const opts: PersonaRunOptions = {};
  if (values.request) opts.request = values.request;
  if (values["max-tokens"] !== undefined) {
    const n = Number(values["max-tokens"]);
    if (!Number.isInteger(n) || n < 1000 || n > MAX_TOKENS_CAP) {
      throw new Error(`--max-tokens must be a whole number from 1000 to ${MAX_TOKENS_CAP}`);
    }
    opts.maxTokens = n;
  }
  return opts;
}

/** The folder that holds persona folders, from a folder, folder@N or version-file ref. */
function personaRoot(ref: string): string {
  const folder = /\.json$/i.test(ref) ? dirname(ref) : ref.replace(/@\d+$/, "");
  return dirname(resolve(folder));
}

async function show(ref: string | undefined, values: Values): Promise<number> {
  if (!ref) {
    process.stderr.write("show needs a persona folder or version file\n");
    return 64;
  }
  const v = await loadVersion(ref);
  process.stdout.write((values.json ? JSON.stringify(v, null, 2) : formatPersona(v)) + "\n");
  return 0;
}

async function avatar(ref: string | undefined, values: Values): Promise<number> {
  if (!ref) {
    process.stderr.write("avatar needs a persona folder or version file\n");
    return 64;
  }
  // A folder, a folder@version or a version file: the personas saved beside it set the backdrop.
  const folder = resolve(personaFolder(ref));
  const [v] = (await withProductBackdrop(dirname(folder), [await loadVersion(ref)])) as [PersonaVersion];
  try {
    const built = await assemblePersonaAvatar(v, { idleClipSec: 10 });
    const title = v.persona.name;
    const html = await avatarPage(built.glb, {
      title,
      ...(v.product.name ? { subtitle: `${v.product.name} persona, version ${v.version}` } : {}),
      background: built.extras.background,
    });
    const out = values.out ?? "avatars";
    await mkdir(out, { recursive: true });
    const base = join(out, `${v.personaId}-v${String(v.version).padStart(3, "0")}`);
    await writeFile(`${base}.glb`, built.glb);
    await writeFile(`${base}.html`, html);
    process.stdout.write(`${title}: ${built.triangles} triangles, ${built.extras.program.events.length} idle clips\nSaved ${base}.html\nSaved ${base}.glb\n`);
    if (!values["no-png"]) {
      const [png] = await renderStills(html, { size: 600, scale: 2 });
      await writeFile(`${base}.png`, png!);
      process.stdout.write(`Saved ${base}.png\n`);
    }
    return 0;
  } catch (e) {
    if (!(e instanceof MissingPartsError)) throw e;
    process.stderr.write(`${e.message}\n`);
    return 2;
  }
}

function report(v: PersonaVersion, path: string, values: Values): number {
  process.stdout.write((values.json ? JSON.stringify(v, null, 2) : formatPersona(v)) + `\n\nSaved ${path}\n`);
  return 0;
}

async function web(values: Values): Promise<number> {
  const port = values.port === undefined ? DEFAULT_PORT : Number(values.port);
  if (!Number.isInteger(port) || port < 0 || port > 65535) {
    process.stderr.write("--port must be a whole number from 0 to 65535\n");
    return 64;
  }
  const app = await startWeb({ root: values.root ?? DEFAULT_PERSONA_ROOT, port });
  process.stdout.write(`avatar-gen is running at ${app.url}\nPersonas are read from and saved to ${resolve(values.root ?? DEFAULT_PERSONA_ROOT)}\nPress Ctrl+C to stop.\n`);
  return 0;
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
    if (e instanceof PersonaOutputError) process.stderr.write(`last model output:\n${e.raw.slice(0, 2000)}\n`);
    const prefix = e instanceof ConfigError ? "config: " : e instanceof PreflightBlockedError ? "" : "error: ";
    process.stderr.write(`${prefix}${e instanceof Error ? e.message : String(e)}\n`);
    process.exitCode = 1;
  },
);
