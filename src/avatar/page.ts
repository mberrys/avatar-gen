import { existsSync } from "node:fs";
import { createRequire } from "node:module";
import { fileURLToPath } from "node:url";
import { build } from "esbuild";
import { luminance } from "./colors.js";

const escapeHtml = (s: string) => s.replace(/[&<>"']/g, (c) => `&#${c.charCodeAt(0)};`);

let bundled: Promise<string> | undefined;
/** The viewer as one script. Built once per process, from source or from dist. */
export function viewerBundle(): Promise<string> {
  const ts = fileURLToPath(new URL("../viewer/page.ts", import.meta.url));
  bundled ??= build({
    entryPoints: [existsSync(ts) ? ts : ts.replace(/\.ts$/, ".js")],
    bundle: true,
    minify: true,
    format: "iife",
    target: "es2022",
    write: false,
    logLevel: "silent",
  }).then((r) => r.outputFiles[0]!.text.replace(/<\/script/gi, "<\\/script"));
  return bundled;
}

/** One self-contained HTML file: viewer, meshes and idle program. Opens from disk, no server. */
export async function avatarPage(glb: Uint8Array, opts: { title: string; subtitle?: string; background: string }): Promise<string> {
  const dark = luminance(opts.background) < 0.18;
  return `<!DOCTYPE html>
<html lang="en">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<title>${escapeHtml(opts.title)}</title>
<style>
:root { --bg: ${opts.background}; --ink: ${dark ? "#f6f3f0" : "#26222b"}; --line: ${dark ? "#ffffff38" : "#26222b2e"}; --panel: ${dark ? "#00000052" : "#ffffffb8"}; }
* { box-sizing: border-box; }
html, body { margin: 0; height: 100%; background: var(--bg); color: var(--ink); font: 15px/1.45 system-ui, sans-serif; overflow: hidden; }
#stage { position: fixed; inset: 0; width: 100%; height: 100%; display: block; touch-action: none; cursor: grab; }
#stage:active { cursor: grabbing; }
header { position: fixed; left: 20px; top: 16px; max-width: min(420px, calc(100% - 40px)); pointer-events: none; }
h1 { margin: 0; font-size: 20px; line-height: 1.25; }
p { margin: 2px 0 0; }
footer { position: fixed; left: 20px; right: 20px; bottom: 16px; display: flex; gap: 12px; align-items: flex-end; justify-content: space-between; pointer-events: none; }
footer > * { pointer-events: auto; }
button { font: inherit; color: inherit; background: var(--panel); border: 1px solid var(--line); border-radius: 8px; padding: 6px 12px; cursor: pointer; }
button:focus-visible, summary:focus-visible { outline: 2px solid var(--ink); outline-offset: 2px; }
details { background: var(--panel); border: 1px solid var(--line); border-radius: 8px; max-width: 270px; }
summary { padding: 6px 12px; cursor: pointer; }
#clips { display: flex; flex-wrap: wrap; gap: 6px; padding: 4px 12px 12px; max-height: 60vh; overflow: auto; }
#clips button { padding: 3px 9px; font-size: 13px; }
@media (max-width: 700px) { #clips { max-height: 20vh; } #now { display: block; } }
.still header, .still footer { display: none; }
</style>
</head>
<body>
<canvas id="stage" aria-label="3D avatar. Drag to turn it."></canvas>
<header><h1>${escapeHtml(opts.title)}</h1>${opts.subtitle ? `<p>${escapeHtml(opts.subtitle)}</p>` : ""}</header>
<footer>
<details><summary>Animations (<span id="count">0</span>)</summary><div id="clips"></div></details>
<div><span id="now"></span> <button id="pause">Pause</button></div>
</footer>
<script id="glb" type="application/octet-stream">${Buffer.from(glb).toString("base64")}</script>
<script>${await viewerBundle()}</script>
</body>
</html>
`;
}

export interface StillOptions {
  size?: number;
  /** Moments of the idle to photograph, in seconds. */
  times?: number[];
  scale?: number;
}

/** Photographs an avatar page in headless Chromium. Needs Playwright, like --render. */
export async function renderStills(html: string, opts: StillOptions = {}): Promise<Buffer[]> {
  let pw: typeof import("playwright");
  try {
    pw = createRequire(import.meta.url)("playwright") as typeof pw;
  } catch {
    throw new Error("Thumbnails need Playwright: npm i -D playwright && npx playwright install chromium");
  }
  const browser = await pw.chromium.launch({ args: ["--use-angle=swiftshader", "--enable-unsafe-swiftshader"] });
  try {
    const size = opts.size ?? 600;
    const page = await browser.newPage({ viewport: { width: size, height: size }, deviceScaleFactor: opts.scale ?? 1 });
    await page.route("**/*", (route) => (route.request().url().startsWith("http://avatar.local/") ? route.fulfill({ contentType: "text/html", body: html }) : route.abort()));
    await page.goto("http://avatar.local/?still");
    await page.waitForFunction("window.avatar || window.avatarError", undefined, { timeout: 60000 });
    const error = await page.evaluate<string | undefined>("window.avatarError");
    if (error) throw new Error(error);
    const shots: Buffer[] = [];
    for (const t of opts.times ?? [0]) {
      // Read back in the same task as the draw, before the browser clears the canvas.
      const url = await page.evaluate<string>(`(avatar.seek(${Number(t)}), document.getElementById("stage").toDataURL("image/png"))`);
      shots.push(Buffer.from(url.slice(url.indexOf(",") + 1), "base64"));
    }
    return shots;
  } finally {
    await browser.close();
  }
}
