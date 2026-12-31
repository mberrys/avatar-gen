import { cpSync, existsSync, mkdtempSync, readFileSync, readdirSync, rmSync, writeFileSync } from "node:fs";
import { createServer, type Server } from "node:http";
import type { AddressInfo } from "node:net";
import { request } from "node:http";
import { tmpdir } from "node:os";
import { pathToFileURL } from "node:url";
import { join } from "node:path";
import { chromium, type Browser } from "playwright";
import { afterAll, afterEach, beforeAll, describe, expect, it } from "vitest";
import { GuardedLlm } from "../src/llm/opencode.js";
import { Persona, type PersonaVersion } from "../src/persona/schema.js";
import type { CheckRequest, Job } from "../src/web/api.js";
import { diffPersonas, diffRows, diffWords } from "../src/web/diff.js";
import { PERSONALITY_NOTE, SECTION_IDS, SECTION_TITLES, allRows } from "../src/report/model.js";
import { normalizeUrl } from "../src/web/runs.js";
import { startWeb } from "../src/web/server.js";
import { fixture, pebbleSite } from "./helpers.js";

const read = (name: string) => readFileSync(fixture(name), "utf8");
const META = JSON.parse(read("devtool-meta.json")) as Record<string, unknown>;
const LATEST = JSON.parse(read("persona-output.json")) as Persona;
const EXAMPLE = join(import.meta.dirname, "..", "examples", "tracewell-priya-raman");
const example = (n: number) => JSON.parse(readFileSync(join(EXAMPLE, `v00${n}.json`), "utf8")) as PersonaVersion;

/** Answers like the model would, from the saved fixtures. `hold` keeps calls waiting until released; `gate` can hold one call by its number. */
function cannedLlm(opts: { hold?: Promise<void>; gate?: (n: number) => Promise<void> | void; failAt?: number; emptyAt?: number[] } = {}) {
  const calls: string[] = [];
  const fetchImpl = async (_url: string, init?: RequestInit) => {
    const { messages } = JSON.parse(String(init!.body)) as { messages: { content: string }[] };
    calls.push(messages.map((m) => m.content).join("\n"));
    const n = calls.length;
    await opts.hold;
    await opts.gate?.(n);
    if (n === opts.failAt) return new Response("overloaded", { status: 503 });
    if (opts.emptyAt?.includes(n)) return new Response(JSON.stringify({ choices: [{ message: { content: "" }, finish_reason: "length" }], usage: { prompt_tokens: 1, completion_tokens: 32000 } }));
    const frame = !messages[0]!.content.includes('"styling"');
    const content = frame ? read("frame-output.json") : JSON.stringify({ ...JSON.parse(read("persona-output.json")), changeNote: "Checked again." });
    return new Response(JSON.stringify({ model: "canned", choices: [{ message: { content }, finish_reason: "stop" }], usage: { prompt_tokens: 1, completion_tokens: 1, opencode: { list_cost: 0.01 } } }));
  };
  const cfg = { baseUrl: "https://api.example/v1", apiKey: "k", model: "canned", timeoutMs: 1000 };
  return { llm: () => new GuardedLlm(cfg, fetchImpl), calls };
}

const cleanup: (() => unknown)[] = [];
afterEach(async () => {
  for (const f of cleanup.splice(0).reverse()) await f();
});

async function web(canned = cannedLlm(), opts: { browser?: boolean; realFetch?: boolean } = {}) {
  const root = mkdtempSync(join(tmpdir(), "avatar-web-"));
  const app = await startWeb({ root, port: 0, llm: canned.llm, browser: opts.browser ?? false, ...(opts.realFetch ? {} : { fetchImpl: pebbleSite().fetchImpl }) });
  cleanup.push(() => rmSync(root, { recursive: true, force: true }), app.close);
  const get = async (path: string) => {
    const res = await fetch(app.url + path);
    return { status: res.status, body: (await res.json()) as any };
  };
  const post = async (path: string, body: unknown, headers: Record<string, string> = {}) => {
    const res = await fetch(app.url + path, { method: "POST", headers: { "content-type": "application/json", ...headers }, body: JSON.stringify(body) });
    return { status: res.status, body: (await res.json()) as any };
  };
  const finish = async (job: Job): Promise<Job> => {
    while (job.state === "running") {
      await new Promise((ok) => setTimeout(ok, 20));
      job = (await get(`/api/jobs/${job.id}`)).body;
    }
    return job;
  };
  const check = async (req: Partial<CheckRequest>) => {
    const end = await finish((await post("/api/checks", { urls: [], facts: {}, files: [], ...req })).body);
    if (end.state !== "checked") throw new Error(JSON.stringify(end));
    return end.check;
  };
  return { root, app, get, post, finish, check, canned };
}
/** The Tracewell facts as someone would hand them over: one metadata file. */
const metaFile = { name: "Product facts.json", base64: Buffer.from(JSON.stringify(META)).toString("base64") };

describe("web server", () => {
  it("checks a page for free and does not run when the inputs are too thin", async () => {
    const w = await web();
    const thin = await w.check({ facts: { name: "Blip", description: "An app." } });
    expect(thin.report.ready).toBe(false);
    expect((await w.post("/api/runs", { checkId: thin.checkId, count: 3 })).status).toBe(409);
    expect((await w.check({ urls: ["pebbleplan.test"] })).report.ready).toBe(true);
    expect(w.canned.calls).toHaveLength(0);
  });

  it("makes a set from a passed check, keeps its inputs, and joins a second click to the same run", async () => {
    let release!: () => void;
    const w = await web(cannedLlm({ hold: new Promise<void>((ok) => (release = ok)) }));
    const { checkId } = await w.check({ files: [metaFile] });
    const a = (await w.post("/api/runs", { checkId, count: 3 })).body as Job;
    const b = (await w.post("/api/runs", { checkId, count: 3 })).body as Job;
    expect(b.id).toBe(a.id);
    release();
    const end = await w.finish(a);
    expect(end).toMatchObject({ state: "saved", saved: [{ version: 1 }, { version: 1 }, { version: 1 }] });
    expect(w.canned.calls).toHaveLength(4);
    expect(end.steps.filter((s) => s.step === "done")).toHaveLength(3);
    const library = (await w.get("/api/library")).body;
    expect(library.personas).toHaveLength(3);
    const [input] = library.personas[0].latest.inputs.documents;
    expect(JSON.parse(readFileSync(input, "utf8"))).toEqual(META);
  });

  it("keeps the personas finished before a failure and says what was used", async () => {
    const w = await web(cannedLlm({ failAt: 3 }));
    const { checkId } = await w.check({ files: [metaFile] });
    const end = await w.finish((await w.post("/api/runs", { checkId, count: 3 })).body);
    expect(end.state).toBe("failed");
    if (end.state === "failed") expect(end.saved).toHaveLength(1);
    const library = (await w.get("/api/library")).body;
    expect(library.personas).toHaveLength(1);
    expect(library.unfinished).toEqual([{ setId: library.personas[0].latest.set.setId, jobId: end.id }]);
    // Pressed twice, the rest is still paid for once, and the plan is not paid for again.
    const [a, b] = [await w.post(`/api/jobs/${end.id}/finish`, {}), await w.post(`/api/jobs/${end.id}/finish`, {})];
    expect(b.body.id).toBe(a.body.id);
    expect(await w.finish(a.body)).toMatchObject({ state: "saved", saved: [{ version: 1 }, { version: 1 }], setId: library.personas[0].latest.set.setId });
    expect(w.canned.calls).toHaveLength(5);
    expect((await w.get("/api/library")).body.unfinished).toEqual([]);
  });

  it("keeps an unfinished set reachable however many checks follow, and never pays for its rest twice", async () => {
    const w = await web(cannedLlm({ failAt: 3 }));
    const { checkId } = await w.check({ files: [metaFile] });
    const id = (await w.finish((await w.post("/api/runs", { checkId, count: 3 })).body)).id;
    const many = () => Promise.all(Array.from({ length: 105 }, () => w.check({ facts: { name: "Blip" } })));
    await many();
    expect((await w.get(`/api/jobs/${id}`)).body.missing).toBe(2);
    await w.finish((await w.post(`/api/jobs/${id}/finish`, {})).body);
    await many();
    expect((await w.post(`/api/jobs/${id}/finish`, {})).status).toBe(410);
    expect(w.canned.calls).toHaveLength(5);
  });

  it("stops before the next persona, keeps what is finished and can make the rest later", async () => {
    let release!: () => void;
    const held = new Promise<void>((ok) => (release = ok));
    // Call 1 plans the set, call 2 writes the first persona, call 3 the second.
    const w = await web(cannedLlm({ gate: (n) => (n === 3 ? held : undefined) }));
    const { checkId } = await w.check({ files: [metaFile] });
    const job = (await w.post("/api/runs", { checkId, count: 3 })).body as Job;
    while (w.canned.calls.length < 3) await new Promise((ok) => setTimeout(ok, 10));
    expect((await w.get(`/api/jobs/${job.id}`)).body).toMatchObject({ state: "running", used: 3 });
    expect((await w.post(`/api/jobs/${job.id}/stop`, {})).body).toMatchObject({ state: "running", stopping: true });
    release();
    const end = await w.finish(job);
    // The persona under way was finished and saved; the third was never asked for.
    expect(end).toMatchObject({ state: "failed", stopped: true, error: "You stopped this run.", calls: 3, used: 3, missing: 1, saved: [{ version: 1 }, { version: 1 }] });
    expect(w.canned.calls).toHaveLength(3);
    expect((await w.get("/api/library")).body.personas).toHaveLength(2);
    expect(await w.finish((await w.post(`/api/jobs/${job.id}/finish`, {})).body)).toMatchObject({ state: "saved", saved: [{ version: 1 }] });
    expect(w.canned.calls).toHaveLength(4);
    // One persona has no place to stop at, and a run that has ended is left as it is.
    const one = (await w.post("/api/runs", { checkId: (await w.check({ files: [metaFile] })).checkId, count: 1 })).body as Job;
    expect([409, 202]).toContain((await w.post(`/api/jobs/${one.id}/stop`, {})).status);
    expect((await w.post(`/api/jobs/${job.id}/stop`, {})).body.state).toBe("failed");
  });

  it("revises into the next version, with customer notes added to the inputs, one at a time", async () => {
    let release!: () => void;
    const hold = new Promise<void>((ok) => (release = ok));
    const w = await web(cannedLlm({ hold }));
    const inputs = { urls: [], metadata: [fixture("devtool-meta.json")], documents: [] };
    cpSync(EXAMPLE, join(w.root, "priya"), { recursive: true });
    for (const n of [1, 2]) writeFileSync(join(w.root, "priya", `v00${n}.json`), JSON.stringify({ ...example(n), personaId: "priya", inputs }));
    const path = "/api/personas/priya/versions";
    const job = (await w.post(path, { request: "They sell to agencies", customerEvidence: ["Most renew yearly"] })).body as Job;
    expect((await w.post(path, {})).status).toBe(409);
    release();
    expect(await w.finish(job)).toMatchObject({ state: "saved", saved: [{ personaId: "priya", version: 3 }] });
    expect(w.canned.calls[0]).toContain("Most renew yearly");
    const versions = (await w.get("/api/personas/priya")).body as PersonaVersion[];
    expect(versions.map((v) => v.version)).toEqual([1, 2, 3]);
    expect(versions[2]).toMatchObject({ parentVersion: 2, request: "They sell to agencies" });
    expect(versions[2]!.inputs!.metadata).toHaveLength(2);
  });

  it("spends nothing on a revise whose inputs no longer pass", async () => {
    const w = await web();
    cpSync(EXAMPLE, join(w.root, "priya"), { recursive: true });
    writeFileSync(join(w.root, "priya", "v003.json"), JSON.stringify({ ...example(2), personaId: "priya", version: 3, inputs: { urls: ["https://gone.test/"], metadata: [], documents: [] } }));
    const end = await w.finish((await w.post("/api/personas/priya/versions", {})).body);
    expect(end.state).toBe("blocked");
    expect(w.canned.calls).toHaveLength(0);
    expect(readdirSync(join(w.root, "priya"))).toHaveLength(3);
  });

  it("refuses other sites, other host names and paths outside the persona folder", async () => {
    const w = await web();
    expect((await w.post("/api/checks", { urls: ["a.test"], facts: {}, files: [] }, { origin: "https://evil.test" })).status).toBe(403);
    expect((await w.post("/api/checks", {}, { "content-type": "text/plain" })).status).toBe(415);
    const rebound = await new Promise((ok) => request(`${w.app.url}/api/library`, { headers: { host: "evil.test" } }, (r) => (r.resume(), ok(r.statusCode))).end());
    expect(rebound).toBe(403);
    expect((await w.get("/api/personas/..%5c..")).status).toBe(404);
    const up = await w.post("/api/checks", { urls: [], facts: {}, files: [{ name: "../../evil.md", base64: "aGk=" }] });
    expect(up.status).toBe(202);
    expect(existsSync(join(w.root, "..", "evil.md"))).toBe(false);
    expect(readdirSync(join(w.root, "_inputs"))).toEqual([expect.stringMatching(/^evil-[0-9a-f]{10}\.md$/)]);
    expect((await w.post("/api/checks", { urls: ["file:///etc/passwd"], facts: {}, files: [] })).status).toBe(400);
  });

  it("serves an avatar, and names the parts it lacks instead of drawing others", async () => {
    const w = await web();
    cpSync(EXAMPLE, join(w.root, "priya"), { recursive: true });
    const v = example(2);
    v.persona.avatar.outfit.top = "overalls";
    writeFileSync(join(w.root, "priya", "v003.json"), JSON.stringify({ ...v, version: 3 }));
    const glb = await fetch(`${w.app.url}/api/personas/priya/2.glb`);
    expect(Buffer.from(await glb.arrayBuffer()).subarray(0, 4).toString()).toBe("glTF");
    expect(await w.get("/api/personas/priya/3.glb")).toMatchObject({ status: 422, body: { missing: ["outfit/overalls"] } });
  });

  it("gives personas of one product one backdrop on screen, and leaves the saved files alone", async () => {
    const w = await web();
    const put = (id: string, day: number, background: string, product: string) => {
      const v = structuredClone(example(1));
      Object.assign(v, { personaId: id, createdAt: `2026-12-0${day}T00:00:00.000Z` });
      v.product.name = product;
      v.persona.avatar.palette.background = background;
      cpSync(EXAMPLE, join(w.root, id), { recursive: true });
      rmSync(join(w.root, id, "v002.json"));
      writeFileSync(join(w.root, id, "v001.json"), JSON.stringify(v));
    };
    put("late", 3, "#111111", "On");
    put("early", 1, "#eeeeee", "On");
    put("other", 2, "#777777", "Tracewell");
    // A product first named by a revision takes the backdrop of that version.
    const later = (version: number, background: string) => {
      const v = structuredClone(example(1));
      Object.assign(v, { version, parentVersion: version === 1 ? null : version - 1, createdAt: `2026-12-1${version}T00:00:00.000Z` });
      v.product.name = version === 1 ? undefined : "Named later";
      v.persona.avatar.palette.background = background;
      return JSON.stringify(v);
    };
    cpSync(join(w.root, "other"), join(w.root, "named-later"), { recursive: true });
    ["#aaaaaa", "#bbbbbb", "#cccccc"].forEach((c, i) => writeFileSync(join(w.root, "named-later", `v00${i + 1}.json`), later(i + 1, c)));
    const revised = (await w.get("/api/personas/named-later")).body;
    expect(revised.map((v: any) => v.persona.avatar.palette.background)).toEqual(["#aaaaaa", "#bbbbbb", "#bbbbbb"]);
    rmSync(join(w.root, "named-later"), { recursive: true });
    const library = (await w.get("/api/library")).body;
    const shown = Object.fromEntries(library.personas.map((p: any) => [p.latest.personaId, p.latest.persona.avatar.palette.background]));
    expect(shown).toEqual({ late: "#eeeeee", early: "#eeeeee", other: "#777777" });
    expect((await w.get("/api/personas/late")).body[0].persona.avatar.palette.background).toBe("#eeeeee");
    expect(JSON.parse(readFileSync(join(w.root, "late", "v001.json"), "utf8")).persona.avatar.palette.background).toBe("#111111");
  });

  it("reads web addresses the way people type them", () => {
    expect(normalizeUrl(" acme.com/pricing ")).toBe("https://acme.com/pricing");
    expect(() => normalizeUrl("just words")).toThrow(/not a web address/);
  });
});

describe("web pages in a browser", () => {
  let browser: Browser;
  let shop: Server;
  beforeAll(async () => {
    browser = await chromium.launch({ args: ["--use-angle=swiftshader", "--enable-unsafe-swiftshader"] });
    // A product page that is empty until its script runs.
    const html = read("landing.html");
    shop = createServer((q, r) => {
      r.setHeader("content-type", "text/html");
      r.end(q.url === "/" ? `<div id="root"></div><script>document.documentElement.innerHTML = ${JSON.stringify(html).replace(/</g, "\\u003c")}</script>` : read("pricing.html"));
    });
    await new Promise<void>((ok) => shop.listen(0, "127.0.0.1", ok));
  });
  afterAll(async () => {
    await browser.close();
    shop.close();
  });

  it("goes from a script-only product page to a set, a persona, a revision and its comparison", async () => {
    const w = await web(cannedLlm(), { browser: true, realFetch: true });
    const page = await browser.newPage();
    const errors: string[] = [];
    page.on("pageerror", (e) => errors.push(e.message));
    await page.goto(w.app.url);
    await page.getByLabel("Product page address").fill(`http://localhost:${(shop.address() as AddressInfo).port}`);
    await page.getByRole("button", { name: "Check page" }).click();
    await page.getByRole("button", { name: "Make 3 personas" }).click();
    await page.getByRole("heading", { name: /3 buyers compared/ }).waitFor();
    // The canned personas agree on most rows, so the whole table is asked for.
    await page.getByRole("button", { name: "Only what differs" }).click();
    // The type and the spending assumptions are there, labelled for what they are.
    await page.getByText(PERSONALITY_NOTE).waitFor();
    expect(await page.locator("tr", { hasText: "Hypothesis" }).count()).toBeGreaterThan(3);
    expect((await w.get("/api/library")).body.personas[0].latest.inputs.render).toBe(true);

    await page.locator("thead a").first().click();
    await page.getByRole("button", { name: "Revise" }).click();
    await page.getByLabel("What has changed? (optional)").fill("They now sell to schools");
    await page.getByRole("button", { name: "Make version 2" }).click();
    await page.getByRole("heading", { name: /What changed in/ }).waitFor();
    await page.getByText("They now sell to schools").waitFor();
    expect(errors).toEqual([]);
    await page.close();
  }, 90000);

  it("offers to make the persona a set lacks, and fits a small set on a phone", async () => {
    const w = await web(cannedLlm({ emptyAt: [3, 4, 5, 6] }), { realFetch: true });
    const { checkId } = await w.check({ files: [metaFile] });
    const failed = await w.finish((await w.post("/api/runs", { checkId, count: 3 })).body);
    const page = await browser.newPage({ viewport: { width: 390, height: 844 } });
    const blocked: string[] = [];
    page.on("console", (m) => void (m.type() === "error" && blocked.push(m.text())));
    await page.goto(`${w.app.url}/#/run/${failed.id}`);
    // A plain sentence comes first; what the run reported is kept under it.
    await page.getByText(/^The model ran out of room or gave an empty answer before a persona was finished\. The one that was finished is saved\./).waitFor();
    await page.getByText(/2 calls gave nothing usable/).waitFor();
    await page.getByRole("link", { name: "See the set so far" }).click();
    await page.getByText("This set was planned for 3. 1 of them was made.").waitFor();
    const [inside, box] = await page.locator(".scroller").evaluate((e) => [e.scrollWidth, e.clientWidth]);
    expect(inside).toBeLessThanOrEqual(box!);
    await page.getByRole("link", { name: "Make the rest" }).click();
    await page.getByText("6 model calls used.").waitFor();
    await page.getByText(/^Takes 2 to 4 model calls/).waitFor();
    await page.getByRole("button", { name: "Make the missing 2 personas" }).click();
    await page.getByRole("heading", { name: /3 buyers compared/ }).waitFor();
    // Three do not fit a phone, so two stand side by side and the reader picks which. Nothing scrolls sideways.
    const names = () => page.locator(".names th:visible a").allTextContents();
    const all = await page.locator(".names th a").allTextContents();
    expect(await names()).toEqual(all.slice(0, 2));
    await page.getByRole("group", { name: "Personas to compare" }).getByRole("button", { name: all[2]! }).click();
    expect(await names()).toEqual(all.slice(1));
    expect(await page.evaluate("document.documentElement.scrollWidth")).toBeLessThanOrEqual(390);
    // The canned personas agree on most rows, so the whole table is asked for before it is scrolled.
    const only = page.getByRole("button", { name: "Only what differs" });
    expect(await only.getAttribute("aria-pressed")).toBe("true");
    await only.click();
    // The names stay in view at the bottom of the table, and the sections are headings to jump between.
    await page.evaluate("scrollTo(0, document.documentElement.scrollHeight)");
    expect(await page.locator(".names th:visible").first().evaluate((e) => Math.round(e.getBoundingClientRect().top))).toBe(0);
    expect(await page.getByRole("heading", { level: 2 }).allTextContents()).toEqual(expect.arrayContaining(["At a glance", "Interests", "Spending"]));
    // On a wide screen everyone fits, with no picker.
    await page.setViewportSize({ width: 1280, height: 800 });
    await expect.poll(names, { timeout: 15000 }).toEqual(all);
    expect(await page.getByRole("group", { name: "Personas to compare" }).isVisible()).toBe(false);
    expect(await page.evaluate("document.documentElement.scrollWidth")).toBeLessThanOrEqual(1280);
    // Rows where everyone says the same are named once above the table and left out of it, until asked for.
    const rows = () =>
      page.evaluate(() => {
        const data = [...document.querySelectorAll<HTMLElement>("tr[data-row]:not(.label)")];
        return { hidden: data.filter((r) => r.hidden).length, labels: document.querySelectorAll("tr.label[hidden]").length, listed: document.querySelectorAll(".shared:not([hidden]) li").length };
      });
    expect(await rows()).toMatchObject({ hidden: 0, listed: 0 });
    await only.click();
    const before = await rows();
    // The canned personas differ in little, so most rows go; each one that goes is named above, with its label row.
    expect(before.hidden).toBeGreaterThan(0);
    expect(before.listed).toBe(before.hidden);
    expect(before.labels).toBe(before.hidden);
    await only.click();
    expect(await rows()).toMatchObject({ hidden: 0, listed: 0 });
    await only.click();
    expect(await rows()).toEqual(before);
    expect(blocked).toEqual([]);
    expect(w.canned.calls).toHaveLength(8);
    await page.close();
  }, 60000);

  it("saves a report as one file that opens without the app, looks the same and runs nothing", async () => {
    const w = await web();
    cpSync(EXAMPLE, join(w.root, "priya"), { recursive: true });
    const v = example(2);
    const hostile = '<img src=x onerror="window.hacked=1"></style><script>window.hacked=1</script>';
    v.persona.tagline = hostile;
    writeFileSync(join(w.root, "priya", "v003.json"), JSON.stringify({ ...v, version: 3 }));
    const page = await browser.newPage();
    for (const [address, name] of [["persona/priya", "priya-v3"], ["compare/priya/1/2", "priya-v1-to-v2"]] as const) {
      await page.goto(`${w.app.url}/#/${address}`);
      const heading = address.startsWith("compare") ? "What changed in Priya Raman" : "Priya Raman";
      await page.getByRole("heading", { level: 1, name: heading, exact: true }).waitFor();
      const [saved] = await Promise.all([page.waitForEvent("download", { timeout: 60000 }), page.getByRole("button", { name: "Save as a file" }).click()]);
      expect(saved.suggestedFilename()).toBe(`${name}.html`);
      const path = join(w.root, `${name}.html`);
      await saved.saveAs(path);

      const alone = await browser.newPage();
      const asked: string[] = [];
      alone.on("request", (r) => void (/^(data|file):/.test(r.url()) || asked.push(r.url())));
      await alone.goto(pathToFileURL(path).href);
      expect(await alone.locator("h1").textContent()).toBe(heading);
      expect(await alone.locator("h2").allTextContents()).toEqual(expect.arrayContaining(Object.values(SECTION_TITLES)));
      expect(await alone.locator("script, button, select, canvas, dialog, a:not([href^='#'])").count()).toBe(0);
      if (name === "priya-v3") {
        // The section bar still jumps inside the file, since that needs no script.
        expect(await alone.locator("nav.jump a").evaluateAll((all) => all.map((a) => a.getAttribute("href")))).toEqual(Object.keys(SECTION_TITLES).map((id) => `#${id}`));
        await alone.getByRole("link", { name: "Spending" }).click();
        expect(await alone.locator("#spending").evaluate((e) => Math.abs(e.getBoundingClientRect().top) < 80)).toBe(true);
      }
      // Each avatar is a real picture, not a blank or a broken one.
      expect(await alone.locator(".stage img").evaluateAll((all) => all.every((i) => (i as HTMLImageElement).naturalWidth > 100))).toBe(true);
      expect(await alone.locator(".stage img").count()).toBe(name === "priya-v3" ? 1 : 2);
      if (name === "priya-v3") await alone.getByText(hostile).waitFor();
      expect(await alone.evaluate("document.fonts.ready.then(() => document.fonts.check('600 20px Fredoka'))")).toBe(true);
      expect(await alone.evaluate("window.hacked")).toBeUndefined();
      expect(asked).toEqual([]);
      await alone.close();
    }
    await page.close();
  }, 120000);

  it("shows every state of the graphics, on a phone too", async () => {
    const w = await web();
    const page = await browser.newPage({ viewport: { width: 390, height: 844 } });
    const blocked: string[] = [];
    page.on("console", (m) => void (m.type() === "error" && blocked.push(m.text())));
    await page.goto(`${w.app.url}/#/graphics`);
    await page.getByRole("heading", { name: "How to read a report" }).waitFor();
    expect(await page.locator(".key h2").allTextContents()).toEqual(["Level", "Scale", "Balance", "Choice", "Label", "Backing", "Forces"]);
    await page.getByRole("img", { name: "4 of 5, was 3" }).waitFor();
    await page.getByRole("img", { name: "Laggard to Innovator: unknown" }).waitFor();
    expect(await page.evaluate("document.documentElement.scrollWidth")).toBeLessThanOrEqual(390);
    expect(blocked).toEqual([]);
    await page.close();
  }, 60000);

  it("asks for what is needed first, says why it cannot run without a key, and tells saved sets apart", async () => {
    const w = await web();
    // Two sets of one product made on one day, and a persona of another product.
    const put = (id: string, createdAt: string, product: string, set?: { setId: string; index: number }, request?: string) => {
      const v = structuredClone(example(1));
      Object.assign(v, { personaId: id, createdAt, ...(request ? { request } : {}), ...(set ? { set: { ...set, of: 2, cell: { situation: null, adoption: null, priceOrientation: null, categoryUsage: null, spendingStyle: null } } } : {}) });
      v.product.name = product;
      cpSync(EXAMPLE, join(w.root, id), { recursive: true });
      rmSync(join(w.root, id, "v002.json"));
      writeFileSync(join(w.root, id, "v001.json"), JSON.stringify(v));
    };
    put("a1", "2026-12-25T09:05:00.000Z", "On", { setId: "set_a", index: 0 });
    put("a2", "2026-12-25T09:05:30.000Z", "On", { setId: "set_a", index: 1 });
    put("b1", "2026-12-25T14:40:00.000Z", "On", { setId: "set_b", index: 0 }, "They now sell to agencies");
    put("b2", "2026-12-25T14:40:30.000Z", "On", { setId: "set_b", index: 1 }, "They now sell to agencies");
    put("c1", "2026-12-20T10:00:00.000Z", "Tracewell");
    for (const width of [1440, 820, 390]) {
      const page = await browser.newPage({ viewport: { width, height: 900 } });
      const blocked: string[] = [];
      page.on("console", (m) => void (m.type() === "error" && blocked.push(m.text())));
      await page.route("**/api/status", (r) => r.fulfill({ json: { model: null, costPerCall: null } }));
      await page.goto(w.app.url);
      await expect.poll(() => page.locator(".shelf h3").allTextContents(), { timeout: 15000 }).toEqual(["On", "Tracewell"]);
      const titles = await page.locator(".shelf article").first().locator("h4").allTextContents();
      expect(titles).toHaveLength(2);
      expect(titles[0]).not.toBe(titles[1]);
      expect(titles[0]).toMatch(/^2 personas, .+ at \d/);
      await page.getByText("Steered by: They now sell to agencies").waitFor();
      // Every tile is rounded on all four corners, wherever its row wraps.
      const corners = await page.locator(".lineup .still").evaluateAll((all) => all.map((e) => getComputedStyle(e).borderRadius));
      expect(new Set(corners)).toEqual(new Set(["16px"]));
      expect(await page.evaluate("document.documentElement.scrollWidth")).toBeLessThanOrEqual(width);

      if (width === 1440) {
        // The chosen files are named once, by the page: the browser's own line takes no room.
        await page.getByText("Add documents or customer notes").click();
        await page.locator("#documents").setInputFiles([{ name: "notes.md", mimeType: "text/markdown", buffer: Buffer.from("Blip is an app.") }, { name: "more.txt", mimeType: "text/plain", buffer: Buffer.from("An app.") }]);
        await page.getByText("Chosen: notes.md, more.txt").waitFor();
        expect(await page.locator("#documents").evaluate((e) => getComputedStyle(e).fontSize)).toBe("0px");
        await page.getByRole("button", { name: "Check page" }).click();
        await page.getByRole("heading", { name: "Not enough to go on yet" }).waitFor();
        await page.getByRole("heading", { name: "Needed", exact: true }).waitFor();
        const needed = page.locator(".found form > .field");
        expect(await needed.count()).toBeGreaterThan(1);
        expect(await needed.locator(".must").count()).toBe(await needed.count());
        // The rest waits folded away, and a fact typed there stays in view after the next check.
        const more = page.locator("details.more");
        expect(await more.getAttribute("open")).toBeNull();
        await more.locator("summary").click();
        await more.getByLabel("Price").fill("$12 a month");
        await page.getByLabel(/^Who buys it/).fill("Solo founders\nSmall agencies");
        await page.getByLabel(/^What it does/).fill("Tracks time\nSends invoices\nChases late payers\nExports to accounting\nWorks offline");
        await page.getByLabel(/^Brand colours/).fill("#1f7a5c\n#ffcc00");
        await page.getByLabel(/^How the brand sounds/).fill("playful, direct");
        await page.getByLabel(/^What it is/).fill("Blip keeps time and sends invoices for people who work alone. It starts a timer from the menu bar, turns the hours of a week into an invoice in one step, and reminds a client who has not paid, so nobody has to write that awkward email.");
        await page.getByLabel(/^Problems it solves/).fill("Hours that never get billed\nClients who pay late");
        await page.getByLabel(/^What people use it for/).fill("Billing a client by the hour\nSeeing where a week went");
        await page.getByLabel(/^Product name/).fill("Blip");
        await page.getByLabel(/^What the buyer gains/).fill("Get paid sooner\nLess paperwork");
        await page.getByRole("button", { name: "Check again" }).first().click();
        await page.getByRole("heading", { name: "There is enough about Blip to make personas" }).waitFor();
        await page.getByRole("heading", { name: "What you added" }).waitFor();
        expect(await page.locator(".found form > .field").getByLabel("Price").inputValue()).toBe("$12 a month");
        // Nothing found reads like the report's own bookkeeping.
        expect((await page.locator(".found dd").allTextContents()).join(" ")).not.toMatch(/missing|unknown|audience:|tagline:|nothing/i);
        // Without a key the button is off, and the reason stands beside it.
        expect(await page.getByRole("button", { name: "Make 3 personas" }).isDisabled()).toBe(true);
        expect(await page.locator(".make .go .nokey").textContent()).toMatch(/^This needs an API key, and none is set\./);
      }
      expect(blocked).toEqual([]);
      await page.close();
    }
    expect(w.canned.calls).toHaveLength(0);
  }, 90000);

  it("compares with small avatars, names the columns while scrolling, and says a dropped row once", async () => {
    const w = await web();
    cpSync(EXAMPLE, join(w.root, "priya"), { recursive: true });
    const page = await browser.newPage({ viewport: { width: 1440, height: 900 } });
    await page.goto(`${w.app.url}/#/compare/priya/1/2`);
    await page.getByRole("button", { name: /^Pause the animation/ }).first().waitFor({ timeout: 30000 });
    expect(await page.locator(".pair .stage").evaluateAll((all) => all.map((e) => e.getBoundingClientRect().width))).toEqual([200, 200]);
    // The pair no longer fills the first screen: the count of differences under it is in view.
    expect((await page.locator(".count").boundingBox())!.y).toBeLessThan(900);
    const cols = page.locator(".cols span");
    expect((await cols.allTextContents()).map((t) => t.replace(/ · .*/, ""))).toEqual(["Version 1", "Version 2"]);
    await page.locator(".change:not(.same)").last().scrollIntoViewIfNeeded();
    expect(Math.round((await page.locator(".cols").boundingBox())!.y)).toBe(0);
    const dropped = page.locator(".change.removed");
    expect(await dropped.count()).toBeGreaterThan(0);
    expect(await dropped.evaluateAll((all) => all.every((e) => (e.textContent!.match(/Dropped/g) ?? []).length === 1 && !e.querySelector(".graphic")))).toBe(true);
    await page.emulateMedia({ media: "print" });
    expect(await page.locator(".cols").isVisible()).toBe(false);
    await page.close();
  }, 60000);

  it("prints live avatars as pictures and brings them back afterwards", async () => {
    const w = await web();
    cpSync(EXAMPLE, join(w.root, "priya"), { recursive: true });
    const page = await browser.newPage();
    for (const [address, count] of [["persona/priya", 1], ["compare/priya/1/2", 2]] as const) {
      await page.goto(`${w.app.url}/#/${address}`);
      await expect.poll(() => page.getByRole("button", { name: /^(Pause|Play) the animation/ }).count(), { timeout: 30000 }).toBe(count);
      await page.evaluate(() => dispatchEvent(new Event("beforeprint")));
      const stages = await page.locator(".stage").evaluateAll((all) =>
        all.map((s) => ({ pictures: [...s.querySelectorAll("img")].map((i) => i.src.slice(0, 5)), canvasShown: [...s.querySelectorAll("canvas")].some((c) => !c.hidden) })),
      );
      expect(stages).toEqual(Array.from({ length: count }, () => ({ pictures: ["data:"], canvasShown: false })));
      // Each is a real picture of the avatar, not a blank one.
      expect(await page.locator(".stage img").evaluateAll((all) => Promise.all(all.map((i) => (i as HTMLImageElement).decode().then(() => (i as HTMLImageElement).naturalWidth > 100))))).toEqual(Array.from({ length: count }, () => true));
      await page.evaluate(() => dispatchEvent(new Event("afterprint")));
      expect(await page.locator(".stage img").count()).toBe(0);
      expect(await page.locator(".stage canvas").evaluateAll((all) => all.every((c) => !(c as HTMLCanvasElement).hidden))).toBe(true);
    }
    await page.close();
  }, 90000);

  it("counts the model calls of a run under way and stops it when asked", async () => {
    let release!: () => void;
    const held = new Promise<void>((ok) => (release = ok));
    const w = await web(cannedLlm({ gate: (n) => (n === 3 ? held : undefined) }));
    const { checkId } = await w.check({ files: [metaFile] });
    const job = (await w.post("/api/runs", { checkId, count: 3 })).body as Job;
    const page = await browser.newPage();
    await page.goto(`${w.app.url}/#/run/${job.id}`);
    await page.getByText("3 model calls used so far.").waitFor();
    const stop = page.getByRole("button", { name: "Stop after this persona" });
    await stop.focus();
    // The page looks at the job again and again; the button must stay the same one.
    await page.waitForTimeout(1600);
    expect(await stop.evaluate((e) => e === document.activeElement)).toBe(true);
    await stop.click();
    await page.getByRole("button", { name: "Stopping after this persona" }).waitFor();
    release();
    await page.getByRole("heading", { name: "You stopped the run" }).waitFor();
    await page.getByText(/^The 2 that were finished are saved\./).waitFor();
    await page.getByText("3 model calls used.").waitFor();
    await page.getByRole("button", { name: "Make the missing 1 persona" }).waitFor();
    await page.close();
  }, 60000);

  it("animates an avatar and shows persona text as text", async () => {
    const w = await web();
    cpSync(EXAMPLE, join(w.root, "priya"), { recursive: true });
    const v = example(2);
    v.persona.tagline = '<img src=x onerror="window.hacked=1">';
    writeFileSync(join(w.root, "priya", "v003.json"), JSON.stringify({ ...v, version: 3 }));
    const page = await browser.newPage({ viewport: { width: 800, height: 600 } });
    await page.goto(`${w.app.url}/#/persona/priya`);
    await page.getByRole("button", { name: /^Pause the animation/ }).waitFor({ timeout: 30000 });
    await page.getByText(v.persona.tagline).waitFor();
    expect(await page.evaluate("window.hacked")).toBeUndefined();
    await page.close();
  }, 60000);

  it("jumps between the sections of a report without leaving its address", async () => {
    const w = await web();
    cpSync(EXAMPLE, join(w.root, "priya"), { recursive: true });
    const page = await browser.newPage({ viewport: { width: 390, height: 844 } });
    await page.goto(`${w.app.url}/#/persona/priya`);
    const bar = page.getByRole("navigation", { name: "Sections of this report" });
    expect(await bar.getByRole("link").allTextContents()).toEqual(Object.values(SECTION_TITLES));
    await bar.getByRole("link", { name: "Spending" }).click();
    await expect.poll(() => page.locator("#spending").evaluate((e) => Math.round(e.getBoundingClientRect().top)), { timeout: 15000 }).toBeLessThan(120);
    expect(await page.evaluate("location.hash")).toBe("#/persona/priya");
    expect(await page.evaluate("document.activeElement.id")).toBe("spending");
    // The bar itself stays at the top of the screen.
    expect(await bar.evaluate((e) => Math.round(e.getBoundingClientRect().top))).toBe(0);
    expect(await page.evaluate("document.documentElement.scrollWidth")).toBeLessThanOrEqual(390);
    await page.close();
  }, 60000);
});

describe("comparing versions", () => {
  const before = Persona.parse(example(1).persona);
  const after = Persona.parse(example(2).persona);

  it("finds nothing between a version and itself, and keeps every row between two", () => {
    expect(diffPersonas(after, after).flatMap((s) => s.changes).every((c) => c.kind === "same")).toBe(true);
    const changes = diffPersonas(before, after).flatMap((s) => s.changes);
    expect(changes.filter((c) => c.before)).toHaveLength(allRows(before).length + 1);
    expect(changes.filter((c) => c.after)).toHaveLength(allRows(after).length + 1);
  });

  it("reports a version that changed only the summary", () => {
    const changed = diffPersonas(after, { ...after, summary: "Someone else." }).flatMap((s) => s.changes).filter((c) => c.kind !== "same");
    expect(changed.map((c) => c.after!.text)).toEqual(["Someone else."]);
  });

  it("matches list items by what they say, not where they stand", () => {
    const item = (text: string, i: number) => ({ key: `goals.${i}`, list: "goals", label: "Goal", text });
    const out = diffRows(["Cut the bill in half", "Sleep through the night"].map(item), ["Pass a security review", "Cut the bill by a third"].map(item));
    expect(out.map((c) => [c.kind, c.before?.text, c.after?.text])).toEqual([
      ["added", undefined, "Pass a security review"],
      ["changed", "Cut the bill in half", "Cut the bill by a third"],
      ["removed", "Sleep through the night", undefined],
    ]);
  });

  it("marks changed words and gives both texts back whole", () => {
    const a = "Up to $49 a month for a small team";
    const b = "Up to $499 a month for a whole company team";
    const d = diffWords(a, b);
    expect(d.before.map((p) => p.text).join("")).toBe(a);
    expect(d.after.map((p) => p.text).join("")).toBe(b);
    expect(d.before.filter((p) => p.mark).map((p) => p.text.trim())).toEqual(["$49", "small"]);
  });

  it("keeps all ten sections, and says which version lacks one", () => {
    const now = structuredClone(before);
    now.segmentation = LATEST.segmentation;
    const d = diffPersonas(before, now);
    expect(d.map((s) => s.id)).toEqual(SECTION_IDS);
    expect(d.find((s) => s.id === "situation")!.absent).toEqual({ before: true, after: false });
    expect(d.find((s) => s.id === "spending")!.absent).toEqual({ before: true, after: true });
  });
});
