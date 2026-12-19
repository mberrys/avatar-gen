import { describe, expect, it, vi } from "vitest";
import { prepareRun } from "../src/pipeline.js";
import { extractFacts } from "../src/extract/facts.js";
import { intakeMetadata } from "../src/intake/files.js";
import { preflight } from "../src/preflight/index.js";
import { GuardedLlm, PreflightBlockedError, OpencodeClient, loadLlmConfig, ConfigError } from "../src/llm/opencode.js";
import { fakeSite, fixture, pebbleSite } from "./helpers.js";

describe("landing page intake", () => {
  it("reads the page plus pricing/about subpages, but not off-site or unrelated links", async () => {
    const site = pebbleSite();
    await prepareRun({ urls: ["https://pebbleplan.test/"] }, { url: { fetchImpl: site.fetchImpl } });
    expect(site.calls).toEqual([
      "https://pebbleplan.test/",
      "https://pebbleplan.test/pricing",
      "https://pebbleplan.test/about",
    ]);
  });

  it("extracts the facts a persona needs, with provenance", async () => {
    const { facts } = await prepareRun({ urls: ["https://pebbleplan.test/"] }, { url: { fetchImpl: pebbleSite().fetchImpl } });
    expect(facts.name?.value).toBe("Pebble Plan");
    expect(facts.tagline?.value).toBe("Dinner, decided.");
    expect(facts.category?.value).toBe("Food & Drink");
    expect(facts.audience.map((a) => a.value)).toContain("busy parents");
    expect(facts.features.map((f) => f.value)).toEqual(
      expect.arrayContaining(["Kid-approved recipes", "One-tap grocery lists", "Leftover planner"]),
    );
    expect(facts.pricingModel?.value).toBe("freemium");
    expect(facts.priceTiers.map((t) => t.value)).toEqual(
      expect.arrayContaining([{ name: "Family", price: "$7.99", period: "month" }]),
    );
    // A "$60 a week" saving inside a testimonial is not a price.
    expect(facts.priceTiers.some((t) => t.value.price === "$60")).toBe(false);
    expect(facts.priceTiers.find((t) => t.value.price === "$7.99")?.sources).toEqual(["url:https://pebbleplan.test/pricing"]);
    expect(facts.competitors.map((c) => c.value)).toEqual(expect.arrayContaining(["Mealime", "Pinterest"]));
    expect(facts.platforms.map((p) => p.value)).toEqual(expect.arrayContaining(["iOS", "Android"]));
    expect(facts.brandColors.map((c) => c.value)).toEqual(["#ff7a59", "#2bb3a3"]);
    expect(facts.brandVoice.map((v) => v.value)).toContain("playful");
  });

  it("passes preflight for a rich landing page", async () => {
    const { report } = await prepareRun({ urls: ["https://pebbleplan.test/"] }, { url: { fetchImpl: pebbleSite().fetchImpl } });
    expect(report.ready).toBe(true);
    expect(report.outputs.map((o) => [o.output, o.ready])).toEqual([
      ["interests", true],
      ["consumption", true],
      ["avatar", true],
    ]);
  });

  it("fails the consumption output when the pricing page is not read", async () => {
    const { report } = await prepareRun(
      { urls: ["https://pebbleplan.test/"] },
      { url: { fetchImpl: pebbleSite().fetchImpl, maxExtraPages: 0 } },
    );
    // The landing page says "Start free" only, which is not enough to know the model.
    const consumption = report.outputs.find((o) => o.output === "consumption")!;
    const pricing = consumption.checks.find((c) => c.id === "pricing")!;
    expect(pricing.met).toBe(false);
    expect(report.ready).toBe(false);
    expect(report.missing.find((m) => m.item.startsWith("Pricing"))?.hint).toMatch(/pricing page/);
  });

  it("flags a client-rendered page and blocks the run", async () => {
    const site = fakeSite({ "https://zapflow.test/": "spa.html" });
    const { report } = await prepareRun({ urls: ["https://zapflow.test/"] }, { url: { fetchImpl: site.fetchImpl } });
    expect(report.ready).toBe(false);
    expect(report.warnings.join(" ")).toMatch(/--render/);
    expect(report.blockers[0]).toMatch(/words of usable text/);
  });

  it("reports a URL that fails to load instead of crashing", async () => {
    const site = fakeSite({});
    const { report } = await prepareRun({ urls: ["https://gone.test/"] }, { url: { fetchImpl: site.fetchImpl } });
    expect(report.ready).toBe(false);
    expect(report.warnings.join(" ")).toMatch(/HTTP 404/);
    expect(report.blockers[0]).toMatch(/No usable input/);
  });
});

describe("metadata and documents", () => {
  it("accepts loose metadata keys and a markdown one-pager", async () => {
    const { facts, report } = await prepareRun({ documents: [fixture("devtool-meta.json"), fixture("onepager.md")] });
    expect(facts.name?.value).toBe("Tracewell");
    expect(facts.audience[0]?.confidence).toBe(1);
    expect(facts.pricingModel?.value).toBe("freemium");
    expect(facts.brandVoice.map((v) => v.value)).toEqual(["technical", "friendly", "a little nerdy"]);
    // Facts stated in both sources are merged, not duplicated.
    const fp = facts.features.find((f) => f.value === "Query fingerprinting")!;
    expect(fp.sources.sort()).toEqual(["document:onepager.md", "metadata:devtool-meta.json"]);
    expect(report.ready).toBe(true);
  });

  it("blocks thin metadata and says exactly what is missing", async () => {
    const { report } = await prepareRun({ documents: [fixture("thin-meta.json")] });
    expect(report.ready).toBe(false);
    const required = report.missing.filter((m) => m.required).map((m) => m.item);
    expect(required).toEqual(
      expect.arrayContaining(["Who it's for", "Pricing or business model", "Brand look and personality", "Features or capabilities"]),
    );
  });

  it("lets a person state the pricing model in words", () => {
    const facts = extractFacts([intakeMetadata({ name: "X", pricing: "free" })]);
    expect(facts.pricingModel?.value).toBe("free");
  });

  it("blocks when there is no input at all", () => {
    const report = preflight(extractFacts([]));
    expect(report.ready).toBe(false);
    expect(report.blockers[0]).toMatch(/No usable input/);
  });
});

describe("paid-run guard", () => {
  const richFacts = async () => (await prepareRun({ documents: [fixture("devtool-meta.json"), fixture("onepager.md")] }));

  it("never calls the model when preflight fails", async () => {
    const chat = vi.fn();
    const { facts, report } = await prepareRun({ documents: [fixture("thin-meta.json")] });
    await expect(new GuardedLlm({ chat }).run(report, facts, [])).rejects.toBeInstanceOf(PreflightBlockedError);
    await expect(new GuardedLlm({ chat }).run(undefined, facts, [])).rejects.toBeInstanceOf(PreflightBlockedError);
    expect(chat).not.toHaveBeenCalled();
  });

  it("refuses a passing report that was made for different facts", async () => {
    const chat = vi.fn();
    const { facts, report } = await richFacts();
    const changed = { ...facts, audience: [] };
    await expect(new GuardedLlm({ chat }).run(report, changed, [])).rejects.toThrow(/different facts/);
    expect(chat).not.toHaveBeenCalled();
  });

  it("calls the model once preflight passes", async () => {
    const chat = vi.fn().mockResolvedValue({ content: "{}", model: "m" });
    const { facts, report } = await richFacts();
    await new GuardedLlm({ chat }).run(report, facts, [{ role: "user", content: "hi" }], { json: true });
    expect(chat).toHaveBeenCalledOnce();
  });
});

describe("opencode client", () => {
  it("requires a key and lets the environment override base URL and model", () => {
    expect(() => loadLlmConfig({})).toThrow(ConfigError);
    const cfg = loadLlmConfig({ OPENCODE_API_KEY: "k", OPENCODE_MODEL: "deepseek-x", OPENCODE_BASE_URL: "https://api.example/v1/" });
    expect(cfg.baseUrl).toBe("https://api.example/v1");
    expect(cfg.model).toBe("deepseek-x");
  });

  it("falls back to RA_OPENCODE_API_KEY and the Go defaults", () => {
    const cfg = loadLlmConfig({ RA_OPENCODE_API_KEY: "ra" });
    expect(cfg.apiKey).toBe("ra");
    expect(cfg.baseUrl).toBe("https://opencode.ai/zen/go/v1");
    expect(cfg.model).toBe("deepseek-v4.1-flash");
  });

  it("sends an OpenAI-compatible chat request with JSON mode", async () => {
    const fetchImpl = vi.fn(async (_url: string, _init?: RequestInit) =>
      new Response(JSON.stringify({ choices: [{ message: { content: '{"ok":true}' } }], usage: { total_tokens: 9 } }), { status: 200 }),
    );
    const client = new OpencodeClient({ baseUrl: "https://api.example/v1", apiKey: "k", model: "deepseek-x", timeoutMs: 1000 }, fetchImpl);
    const out = await client.chat([{ role: "user", content: "hi" }], { json: true });
    expect(out.content).toBe('{"ok":true}');
    const [url, init] = fetchImpl.mock.calls[0]!;
    expect(url).toBe("https://api.example/v1/chat/completions");
    const body = JSON.parse(String(init!.body));
    expect(body).toMatchObject({ model: "deepseek-x", response_format: { type: "json_object" } });
    expect((init!.headers as Record<string, string>).authorization).toBe("Bearer k");
  });
});

describe("pdf documents", () => {
  it("extracts text and sections from a PDF one-pager", async () => {
    const { facts } = await prepareRun({ documents: [fixture("onepager.pdf")] });
    expect(facts.corpus[0]!.words).toBeGreaterThan(40);
    expect(facts.pricingModel?.value).toBe("freemium");
    expect(facts.priceTiers.map((t) => t.value.price)).toContain("$49");
  });
});

describe("line endings", () => {
  it("parses a markdown doc with Windows CRLF line endings", async () => {
    const { readFile, writeFile, mkdtemp } = await import("node:fs/promises");
    const { join } = await import("node:path");
    const { tmpdir } = await import("node:os");
    const dir = await mkdtemp(join(tmpdir(), "avatar-gen-"));
    const crlf = join(dir, "onepager-crlf.md");
    await writeFile(crlf, (await readFile(fixture("onepager.md"), "utf8")).replace(/\r?\n/g, "\r\n"));
    const { facts } = await prepareRun({ documents: [crlf] });
    expect(facts.features.map((f) => f.value)).toContain("Query fingerprinting groups similar queries");
    expect(facts.audience.map((a) => a.value)).toContain("Backend engineers at Series A–C startups");
  });
});
