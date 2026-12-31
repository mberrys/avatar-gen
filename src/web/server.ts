import { existsSync } from "node:fs";
import { readFile } from "node:fs/promises";
import { createServer, type IncomingMessage, type ServerResponse } from "node:http";
import type { AddressInfo } from "node:net";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { build } from "esbuild";
import { z } from "zod";
import { assemblePersonaAvatar } from "../avatar/assemble.js";
import { MissingPartsError } from "../avatar/kit.js";
import { ConfigError, loadLlmConfig } from "../llm/opencode.js";
import type { PersonaVersion } from "../persona/schema.js";
import { MAX_SET_SIZE } from "../persona/set.js";
import { ProductMetadata } from "../types.js";
import type { Status } from "./api.js";
import { costPerCall, loadLibrary, loadPersona, withProductBackdrop } from "./library.js";
import { RequestError, Runs, type RunsOptions } from "./runs.js";

export const DEFAULT_PORT = 4173;
const ASSETS = fileURLToPath(new URL("../../assets/web/", import.meta.url));
const MAX_BODY = 30_000_000;
const KEEP_AVATARS = 60;

const Text = z.string().trim().max(20_000);
const CheckBody = z.object({
  urls: z.array(Text.min(1)).max(8),
  facts: z.partialRecord(z.enum(Object.keys(ProductMetadata.shape) as [string, ...string[]]), z.union([Text, z.array(Text)])),
  files: z.array(z.object({ name: z.string().min(1).max(200), base64: z.string() })).max(10),
});
const RunBody = z.object({ checkId: z.string(), count: z.number().int().min(1).max(MAX_SET_SIZE), request: Text.optional() });
const ReviseBody = z.object({ request: Text.optional(), customerEvidence: z.array(Text.min(1)).max(30).optional() });

export interface WebOptions extends RunsOptions {
  /** 0 picks a free port. */
  port?: number;
}

/**
 * The web UI, for the person at this computer. It can spend money and read any address it is
 * given, and it has no sign-in, so it listens on the loopback address only and refuses requests
 * that other web pages send to it (guard).
 */
export async function startWeb(opts: WebOptions): Promise<{ url: string; close: () => Promise<void> }> {
  const runs = new Runs(opts);
  const script = await clientBundle();
  const page = await readFile(join(ASSETS, "index.html"));
  const avatars = new Map<string, Promise<Uint8Array>>();

  const avatar = async (id: string, version: number) => {
    const saved = (await loadPersona(opts.root, id))?.find((x) => x.version === version);
    if (!saved) throw new RequestError(404, "There is no such version.");
    const [v] = (await withProductBackdrop(opts.root, [saved])) as [PersonaVersion];
    const key = `${id}@${version}${v.persona.avatar.palette.background}`;
    let glb = avatars.get(key);
    if (!glb) {
      glb = assemblePersonaAvatar(v, { idleClipSec: 10 }).then((a) => a.glb);
      avatars.set(key, glb);
      glb.catch(() => avatars.delete(key));
      if (avatars.size > KEEP_AVATARS) avatars.delete(avatars.keys().next().value!);
    }
    return glb;
  };

  const status = async (): Promise<Status> => {
    let model: string | null = null;
    try {
      model = opts.llm ? "test model" : loadLlmConfig().model;
    } catch (e) {
      if (!(e instanceof ConfigError)) throw e;
    }
    return { model, costPerCall: costPerCall(await loadLibrary(opts.root)) };
  };

  const handle = async (req: IncomingMessage, res: ServerResponse) => {
    guard(req);
    const path = decodeURIComponent(new URL(req.url ?? "/", "http://localhost").pathname);
    const route = `${req.method} ${path}`;
    let m: RegExpExecArray | null;

    if (route === "GET /") return send(res, 200, "text/html; charset=utf-8", page);
    if (route === "GET /app.js") return send(res, 200, "text/javascript; charset=utf-8", script);
    if (route === "GET /style.css") return send(res, 200, "text/css; charset=utf-8", await readFile(join(ASSETS, "style.css")));
    if ((m = /^GET \/fonts\/([a-z-]+\.woff2)$/.exec(route)) && existsSync(join(ASSETS, "fonts", m[1]!))) {
      return send(res, 200, "font/woff2", await readFile(join(ASSETS, "fonts", m[1]!)));
    }

    if (route === "GET /api/status") return json(res, 200, await status());
    if (route === "GET /api/library") return json(res, 200, { ...(await loadLibrary(opts.root)), running: runs.running(), unfinished: runs.unfinished() });
    if ((m = /^GET \/api\/personas\/([^/]+)$/.exec(route))) {
      const versions = await loadPersona(opts.root, m[1]!);
      if (!versions) throw new RequestError(404, "There is no such persona.");
      return json(res, 200, await withProductBackdrop(opts.root, versions));
    }
    if ((m = /^GET \/api\/personas\/([^/]+)\/(\d+)\.glb$/.exec(route))) {
      return send(res, 200, "model/gltf-binary", await avatar(m[1]!, Number(m[2])));
    }
    if ((m = /^GET \/api\/jobs\/([^/]+)$/.exec(route))) {
      const job = runs.job(m[1]!);
      if (!job) throw new RequestError(404, "This run is no longer in memory. Anything it finished is with the saved personas.");
      return json(res, 200, job);
    }

    if (route === "POST /api/checks") return json(res, 202, await runs.startCheck(await body(req, CheckBody)));
    if (route === "POST /api/runs") return json(res, 202, runs.startRun(await body(req, RunBody)));
    if ((m = /^POST \/api\/jobs\/([^/]+)\/finish$/.exec(route))) return json(res, 202, runs.finish(m[1]!));
    if ((m = /^POST \/api\/jobs\/([^/]+)\/stop$/.exec(route))) return json(res, 202, runs.stop(m[1]!));
    if ((m = /^POST \/api\/personas\/([^/]+)\/versions$/.exec(route))) {
      return json(res, 202, await runs.startRevise(m[1]!, await body(req, ReviseBody)));
    }
    throw new RequestError(404, "Not found.");
  };

  const server = createServer((req, res) => {
    handle(req, res).catch((e: unknown) => {
      if (res.headersSent) return void res.destroy();
      if (e instanceof MissingPartsError) return json(res, 422, { error: e.message, missing: e.missing });
      const code = e instanceof RequestError ? e.status : e instanceof ConfigError ? 409 : e instanceof URIError ? 400 : 500;
      json(res, code, { error: e instanceof Error ? e.message : String(e) });
    });
  });
  await new Promise<void>((ok, fail) => {
    server.once("error", (e: NodeJS.ErrnoException) =>
      fail(e.code === "EADDRINUSE" ? new Error(`port ${opts.port} is in use; stop the other program or pass --port`) : e),
    );
    server.listen(opts.port ?? DEFAULT_PORT, "127.0.0.1", ok);
  });
  return {
    url: `http://localhost:${(server.address() as AddressInfo).port}`,
    close: () => new Promise((ok) => (server.close(() => ok()), server.closeAllConnections())),
  };
}

/**
 * Any page open in the same browser can send requests to localhost. The Host check stops a
 * hostile name that resolves here (DNS rebinding); the Origin and content-type checks stop
 * another site from starting a paid run.
 */
function guard(req: IncomingMessage) {
  const host = req.headers.host ?? "";
  if (!/^(localhost|127\.0\.0\.1)(:\d+)?$/.test(host)) throw new RequestError(403, "Open this tool at http://localhost.");
  if (req.method === "GET") return;
  if (req.headers.origin !== undefined && req.headers.origin !== `http://${host}`) throw new RequestError(403, "Requests from other sites are refused.");
  if (!/^application\/json\b/.test(req.headers["content-type"] ?? "")) throw new RequestError(415, "Send JSON.");
}

async function body<T extends z.ZodType>(req: IncomingMessage, schema: T): Promise<z.infer<T>> {
  const chunks: Buffer[] = [];
  let size = 0;
  for await (const c of req as AsyncIterable<Buffer>) {
    size += c.length;
    if (size > MAX_BODY) throw new RequestError(413, "The files are too large: 20 MB in all is the limit.");
    chunks.push(c);
  }
  let raw: unknown;
  try {
    raw = JSON.parse(Buffer.concat(chunks).toString("utf8"));
  } catch {
    throw new RequestError(400, "Send JSON.");
  }
  const parsed = schema.safeParse(raw);
  if (!parsed.success) throw new RequestError(400, parsed.error.issues.map((i) => `${i.path.join(".")}: ${i.message}`).join("; "));
  return parsed.data;
}

function send(res: ServerResponse, code: number, type: string, data: Uint8Array | string) {
  res.writeHead(code, {
    "content-type": type,
    "cache-control": "no-cache",
    "x-content-type-options": "nosniff",
    // Persona text comes from a model that read someone's web page: nothing in it may run or load.
    "content-security-policy": "default-src 'self'; img-src 'self' blob: data:; connect-src 'self' blob: data:; frame-ancestors 'none'; form-action 'none'; base-uri 'none'",
  });
  res.end(data);
}

const json = (res: ServerResponse, code: number, data: unknown) => send(res, code, "application/json; charset=utf-8", JSON.stringify(data));

/** The pages as one script, built when the server starts, from source or from dist. */
async function clientBundle(): Promise<string> {
  const ts = fileURLToPath(new URL("./client/main.ts", import.meta.url));
  const out = await build({
    entryPoints: [existsSync(ts) ? ts : ts.replace(/\.ts$/, ".js")],
    bundle: true,
    minify: true,
    format: "iife",
    target: "es2022",
    write: false,
    logLevel: "silent",
  });
  return out.outputFiles[0]!.text;
}
