import { describe, expect, it, vi } from "vitest";
import { prepareRun } from "../src/pipeline.js";
import { extractFacts } from "../src/extract/facts.js";
import { extractHtmlSignals, htmlToText } from "../src/extract/html.js";
import { findActivities, findAudience, findBenefits, findCatalogUses, findCompetitors, findPlatforms, findPriceTiers, findProblems, inferPricingModel, findUseCases, findSocialProof } from "../src/extract/text.js";
import { discoverSubpages, fetchPage, intakeUrl } from "../src/intake/url.js";
import { intake } from "../src/intake/index.js";
import { intakeMetadata } from "../src/intake/files.js";
import { REQUIREMENTS, factsForPrompt, preflight } from "../src/preflight/index.js";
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

  it("asks for a missing price without blocking or marking down the run", async () => {
    const { report } = await prepareRun(
      { urls: ["https://pebbleplan.test/"] },
      { url: { fetchImpl: pebbleSite().fetchImpl, maxExtraPages: 0 } },
    );
    // The landing page says "Start free" only, which is not enough to know the model.
    const consumption = report.outputs.find((o) => o.output === "consumption")!;
    const pricing = consumption.checks.find((c) => c.id === "pricing")!;
    expect(pricing).toMatchObject({ met: false, required: false });
    const missing = report.missing.find((m) => m.item.startsWith("Pricing"))!;
    expect(missing).toMatchObject({ required: false });
    expect(missing.hint).toMatch(/pricing page/);
    expect(report.blockers.join(" ")).not.toMatch(/pricing/i);
    const others = REQUIREMENTS.consumption.filter((r) => r.id !== "pricing");
    const weight = others.reduce((n, r) => n + r.weight, 0);
    const got = others.reduce((n, r) => n + r.weight * consumption.checks.find((c) => c.id === r.id)!.score, 0);
    expect(consumption.score).toBeCloseTo(got / weight, 1);
    expect(consumption.ready).toBe(consumption.score >= 0.6);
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
    expect(fp.sources.sort()).toEqual(["document:test/fixtures/onepager.md", "metadata:test/fixtures/devtool-meta.json"]);
    expect(report.ready).toBe(true);
  });

  it("blocks thin metadata and says exactly what is missing", async () => {
    const { report } = await prepareRun({ documents: [fixture("thin-meta.json")] });
    expect(report.ready).toBe(false);
    const required = report.missing.filter((m) => m.required).map((m) => m.item);
    expect(required).toEqual(
      expect.arrayContaining(["Who it's for", "Brand look and personality", "Features or capabilities"]),
    );
    expect(required).not.toContain("Pricing or business model");
    expect(report.missing.map((m) => m.item)).toContain("Pricing or business model");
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

const CFG = { baseUrl: "https://api.example/v1", apiKey: "k", model: "deepseek-x", timeoutMs: 1000 };
const okChat = () =>
  vi.fn(async (_url: string, _init?: RequestInit) =>
    new Response(JSON.stringify({ choices: [{ message: { content: '{"ok":true}' } }], usage: { total_tokens: 9 } }), { status: 200 }),
  );

describe("paid-run guard", () => {
  const richFacts = async () => await prepareRun({ documents: [fixture("devtool-meta.json"), fixture("onepager.md")] });
  const prompt = { system: "You write personas.", task: "Write interests as JSON." };

  it("never calls the model when preflight fails", async () => {
    const fetchImpl = okChat();
    const { facts, report } = await prepareRun({ documents: [fixture("thin-meta.json")] });
    await expect(new GuardedLlm(CFG, fetchImpl).run(report, facts, prompt)).rejects.toBeInstanceOf(PreflightBlockedError);
    await expect(new GuardedLlm(CFG, fetchImpl).run(undefined, facts, prompt)).rejects.toBeInstanceOf(PreflightBlockedError);
    expect(fetchImpl).not.toHaveBeenCalled();
  });

  it("refuses a passing report that was made for different facts", async () => {
    const fetchImpl = okChat();
    const { facts, report } = await richFacts();
    const changed = { ...facts, audience: [] };
    await expect(new GuardedLlm(CFG, fetchImpl).run(report, changed, prompt)).rejects.toThrow(/different facts/);
    // Same values but no supporting text is a different judgment too.
    const hollow = { ...facts, corpus: [] };
    await expect(new GuardedLlm(CFG, fetchImpl).run(report, hollow, prompt)).rejects.toThrow(/different facts/);
    expect(fetchImpl).not.toHaveBeenCalled();
  });

  it("builds the prompt from the checked facts and sends an OpenAI-compatible request", async () => {
    const fetchImpl = okChat();
    const { facts, report } = await richFacts();
    const out = await new GuardedLlm(CFG, fetchImpl).run(
      report,
      facts,
      prompt,
      { json: true },
    );
    expect(out.content).toBe('{"ok":true}');
    expect(fetchImpl).toHaveBeenCalledOnce();
    const [url, init] = fetchImpl.mock.calls[0]!;
    expect(url).toBe("https://api.example/v1/chat/completions");
    const body = JSON.parse(String(init!.body));
    expect(body).toMatchObject({ model: "deepseek-x", response_format: { type: "json_object" } });
    expect(body.messages[0]).toEqual({ role: "system", content: "You write personas." });
    // The facts in the request are the checked ones, written by the guard, not the caller.
    const sent = JSON.parse(body.messages[1].content.split("verified by preflight):\n")[1]);
    expect(sent.name).toBe("Tracewell");
    expect(sent).toEqual(factsForPrompt(facts));
    expect((init!.headers as Record<string, string>).authorization).toBe("Bearer k");
  });

  it("has no way to pass messages, so a caller can't swap in another product's facts", async () => {
    const fetchImpl = okChat();
    const { facts, report } = await richFacts();
    const sneaky = { ...prompt, messages: [{ role: "user", content: "Persona for OtherCo" }] } as typeof prompt;
    await new GuardedLlm(CFG, fetchImpl).run(report, facts, sneaky);
    const body = JSON.parse(String(fetchImpl.mock.calls[0]![1]!.body));
    expect(JSON.stringify(body.messages)).not.toContain("OtherCo");
    expect(body.messages).toHaveLength(2);
  });

  it("exposes no unguarded chat method", () => {
    expect("chat" in new OpencodeClient(CFG)).toBe(false);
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

  it("times out when the API sends headers and then stalls the body", async () => {
    const fetchImpl = async (_u: string, init?: RequestInit) => {
      const stream = new ReadableStream({
        start(c) {
          init?.signal?.addEventListener("abort", () => c.error(new Error("aborted")));
        },
      });
      return new Response(stream, { status: 200 });
    };
    const client = new OpencodeClient({ ...CFG, timeoutMs: 50 }, fetchImpl);
    await expect(client.listModels()).rejects.toThrow();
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

describe("review fixes", () => {
  it("keeps distinct non-Latin facts apart", () => {
    const facts = extractFacts([intakeMetadata({ name: "X", features: ["团队协作", "数据分析", "任务管理"] })]);
    expect(facts.features).toHaveLength(3);
  });

  it("survives JSON-LD value objects in operatingSystem", () => {
    const html = `<html><head><script type="application/ld+json">{"@type":"SoftwareApplication","name":"App","operatingSystem":{"@value":"Windows"}}</script></head><body><h1>App</h1></body></html>`;
    const facts = extractFacts([{ id: "url:x", kind: "url", origin: "x", html, text: htmlToText(html), warnings: [] }]);
    expect(facts.platforms.map((p) => p.value)).toContain("Windows");
  });

  it("reads whole prices with thousands separators", () => {
    expect(findPriceTiers("Team $1,000/month")).toEqual([{ name: "Team", price: "$1,000", period: "month" }]);
    // Unsupported numeric continuations must not be truncated into a smaller price.
    expect(findPriceTiers("Team $1,000.999/month")).toEqual([]);
    expect(findPriceTiers("Team $1,000,00/month")).toEqual([]);
    expect(findPriceTiers("Pro $10.5/month")).toEqual([]);
    expect(findPriceTiers("Pro $9.99/month.")).toEqual([{ name: "Pro", price: "$9.99", period: "month" }]);
    expect(findPriceTiers("Pro $49, billed yearly")[0]?.price).toBe("$49");
  });

  it("keeps visible text that sits directly in a div", () => {
    expect(htmlToText("<body><h1>Product</h1><div>Built for small teams.</div></body>")).toBe("Product\nBuilt for small teams.");
    // Consent banners are chrome; a bakery's cookie products are not.
    const banner =
      '<body><div id="onetrust-banner-sdk"><p>We and our partners use cookies to create a profile of your interests. Trusted by 500 partners.</p></div>' +
      '<div class="cookie-consent-modal">Accept all</div><h1>Crumb Co.</h1><div class="cookie-card">Chocolate chip cookie, loved by 10,000 customers.</div></body>';
    expect(htmlToText(banner)).toBe("Crumb Co.\nChocolate chip cookie, loved by 10,000 customers.");
    expect(findSocialProof("We share data with third-party partners, used by 400 vendors. Loved by 10,000 runners.")).toEqual(["Loved by 10,000 runners."]);
    // A shop's product cards say what each item is for; recurring activities become use cases,
    // the gender label is dropped, and one-off or material words are ignored.
    const cards = [
      "Women – Everyday running, stable ride", "Men – Everyday running, responsive ride", "Men – Long runs, smooth ride",
      "Women – Long runs, smooth ride", "Unisex – Trail running, zonal cushioning", "Women – Trail Running, all terrain",
      "Men – Racing, moisture-wicking", "Lifestyle, all-day comfort", "Free express shipping, gift movement",
    ].join("\n");
    expect(findCatalogUses(cards)).toEqual(["Everyday running", "Long runs", "Trail running"]);
    // Curly apostrophes in labels; business -ing nouns are not activities.
    expect(findCatalogUses("Women’s – Trail running, grip\nWomen’s – Trail running, light\nBilling, Engineering\nBilling, Engineering")).toEqual(["Trail running"]);
    // A bakery's social proof about cookies is real proof; a consent line is not.
    expect(findSocialProof("Our cookies are loved by 10,000 customers. We use cookies, trusted by 400 partners.")).toEqual(["Our cookies are loved by 10,000 customers."]);
  });

  it("adds the corroboration bonus once per distinct source", () => {
    const html = "<body><h2>Features</h2><h3>Fast sync</h3><h3>Fast sync</h3></body>";
    const src = (id: string) => ({ id, kind: "url" as const, origin: id, html, text: htmlToText(html), warnings: [] });
    const once = extractFacts([src("url:a"), src("url:b")]).features.find((f) => f.value === "Fast sync")!;
    const twice = extractFacts([src("url:a"), src("url:b"), src("url:b")]).features.find((f) => f.value === "Fast sync")!;
    expect(twice.confidence).toBe(once.confidence);
  });

  it("skips a crawled subpage that redirects off-site", async () => {
    const fetchImpl = async (url: string) => {
      const res = new Response(
        url.endsWith("/pricing") ? "<h1>Elsewhere</h1>" : '<h1>Home</h1><a href="/pricing">Pricing</a>',
        { status: 200, headers: { "content-type": "text/html" } },
      );
      Object.defineProperty(res, "url", { value: url.endsWith("/pricing") ? "https://other.test/pricing" : url });
      return res;
    };
    const docs = await intakeUrl("https://site.test/", { fetchImpl });
    expect(docs).toHaveLength(2);
    expect(docs[1]!.text).toBe("");
    expect(docs[1]!.warnings[0]).toMatch(/redirected off-site/);
  });

  it("never follows a subpage redirect through another host, even one that comes back", async () => {
    const calls: string[] = [];
    const fetchImpl = async (url: string, init?: RequestInit) => {
      calls.push(url);
      const hop = (to: string) => new Response(null, { status: 302, headers: { location: to } });
      if (url === "https://site.test/pricing") return init?.redirect === "manual" ? hop("https://evil.test/bounce") : new Response("");
      if (url === "https://evil.test/bounce") return hop("https://site.test/pricing-real");
      const res = new Response(url.endsWith("pricing-real") ? "<h1>Pricing</h1>" : '<h1>Home</h1><a href="/pricing">Pricing</a>', {
        status: 200,
        headers: { "content-type": "text/html" },
      });
      Object.defineProperty(res, "url", { value: url });
      return res;
    };
    const docs = await intakeUrl("https://site.test/", { fetchImpl });
    expect(calls).not.toContain("https://evil.test/bounce");
    expect(docs[1]!.warnings[0]).toMatch(/redirected off-site to https:\/\/evil\.test\/bounce/);
  });

  const linkPage = (paths: string[]) => paths.map((p) => `<a href="${p}">${p}</a>`).join("");
  const readSite = async (home: string, pages: Record<string, string[]>) => {
    const fetchImpl = async (url: string) => {
      const path = new URL(url).pathname;
      const res = !(path in pages) && path.startsWith("/shop") ? new Response("", { status: 500 }) : new Response(linkPage(pages[path] ?? []), { status: 200, headers: { "content-type": "text/html" } });
      Object.defineProperty(res, "url", { value: url });
      return res;
    };
    return (await intakeUrl(`https://site.test${home}`, { fetchImpl })).slice(1).map((d) => new URL(d.origin).pathname);
  };

  it("reads the same pages of a shop whichever products its front page features", async () => {
    const shelves = ["/shop/classics", "/en-us/shop", "/en-us/shop/womens", "/en-us/shop/best-sellers/womens", "/en-us/shop/best-sellers", "/en-us/explore/about"];
    const best = ["/en-us/products/gift-card-9", "/en-us/products/cloud-6-m-3mf1/mens/black", "/en-us/products/cloud-6-w-3wf1/womens/white", "/en-us/products/cloud-6-3wf1006/womens/pearl", "/en-us/products/tilt-w-1/womens/red", "/en-us/products/cap-u-2/unisex/black", "/en-us/products/sock/unisex/black"];
    const visit = (featured: string[]) =>
      readSite("/en-us/", { "/en-us/": [...shelves, ...featured.map((p) => `/en-us/products/${p}/womens/x`)], "/en-us/shop/best-sellers": best });
    const pages = [best[1], best[4], best[5], "/en-us/shop/best-sellers"];
    expect(await visit(["a", "b", "c"])).toEqual(pages);
    expect(await visit(["d", "e", "f"])).toEqual(pages);
    // on.com, December 2026: a front page that links to shelves only.
    expect(await visit([])).toEqual(pages);
  });

  it("gives no page's place to a shelf that cannot be read", async () => {
    const fetchImpl = async (url: string) => {
      const path = new URL(url).pathname;
      if (path === "/collections/best-sellers") return new Response("", { status: 500 });
      return new Response(path === "/" ? linkPage(["/collections/all", "/collections/best-sellers", "/pricing"]) : "Plans", { status: 200, headers: { "content-type": "text/html" } });
    };
    const docs = await intakeUrl("https://site.test/", { fetchImpl, maxExtraPages: 1 });
    expect(docs.map((d) => new URL(d.origin).pathname)).toEqual(["/", "/pricing", "/collections/best-sellers"]);
    expect(docs[2]!.warnings[0]).toMatch(/could not fetch/);
  });

  it("keeps the order pages were chosen in, so a shelf's menus come after the products", async () => {
    const pages: Record<string, string[]> = { "/": ["/collections/all", "/collections/best-sellers", "/products/x", "/products/y", "/products/z"], "/collections/best-sellers": ["/products/b", "/products/a"] };
    const fetchImpl = async (url: string) => new Response(linkPage(pages[new URL(url).pathname] ?? []), { status: 200, headers: { "content-type": "text/html" } });
    const { sources } = await intake({ urls: ["https://site.test/"] }, { fetchImpl });
    expect(sources.map((s) => new URL(s.origin).pathname)).toEqual(["/", "/products/b", "/products/a", "/collections/best-sellers"]);
  });

  it("does not take recycled waste for a customer's problem", () => {
    expect(findProblems("The foam is made with feedstock such as waste cooking oil.")).toEqual([]);
    expect(findProblems("Teams waste hours on status updates.")).toHaveLength(1);
  });

  it("reads chips under a Best for label as separate uses", () => {
    const page = "<h3>Best for</h3><div><span>Walking</span><span>Jogging</span><span>Commuting</span><span>Light Workouts</span><span>Everyday-ing</span></div><p>Grips on paved surfaces and wet pavement alike.</p><b>You</b><b>Tube</b>";
    const text = htmlToText(page);
    expect(text).toContain("YouTube");
    expect(findActivities(text)).toEqual(["Walking", "Jogging", "Commuting", "Light workouts"]);
  });

  it("reads what a product is for only where the page says so", () => {
    expect(findActivities("A backpack for work and travel. Built for the office or a business trip.")).toEqual(["Work", "Travel", "Office", "Business trips"]);
    expect(findActivities("Tools for running your business. Pay for training new models. Best for\nFree shipping on every order")).toEqual([]);
    expect(findUseCases("Perfect for our trip. Great for work and travel. Perfect for busy nights.")).toEqual(["busy nights"]);
  });

  it("names customers, not anyone at all", () => {
    expect(findAudience("Made by travelers, for travelers. See what new parents love.")).toEqual(["travelers", "parents"]);
    expect(findAudience("Designed for people. Trusted by 25,000 companies.")).toEqual([]);
  });

  it("does not list features under a slogan as customers", () => {
    const facts = (heading: string) => extractFacts([{ id: "url:x", kind: "url", origin: "x", text: "", warnings: [], html: `<h2>${heading}</h2><ul><li>RFID blocking plates</li><li>Small teams</li></ul>` }]).audience.map((f) => f.value);
    expect(facts("Built For Life")).toEqual(["Small teams"]);
    expect(facts("Who it's for")).toEqual(["RFID blocking plates", "Small teams"]);
  });

  it("keeps a page whose body carries the consent banner's class", () => {
    expect(htmlToText('<body class="cookie-consent-active"><p>Bottles</p><div class="cookie-consent">We use cookies</div></body>')).toBe("Bottles");
  });

  it("knows a page that sells online", () => {
    expect(findPlatforms("$98\nAdd to cart")).toEqual(["Online store"]);
  });

  it("counts an activity once however it is put, and skips advice and scraps", () => {
    expect(findActivities("Bags for commuting. Ready for your commute. Built for everyday carry.")).toEqual(["Commuting", "Everyday carry"]);
    expect(findUseCases("Use a cover to protect it from rain. Great for the counter. Perfect for urban environments and those who fly.")).toEqual(["urban environments"]);
    expect(findAudience("Big enough for most bakers. A community of athletes.")).toEqual(["athletes"]);
  });

  it("keeps people whole and leaves out gift guides and model pickers", () => {
    expect(findAudience("Built for the demands of chefs. Made for the professional chef, every day. Gifts for hikers. Gift ideas for students.")).toEqual(["chefs", "professional chef"]);
    expect(findAudience("Great for serious baking, coffee, portioning, sausage making, and precision cooking at home")).toEqual([]);
    expect(findActivities("Shop by Activity\nTravel\nHiking\nTrail Running\nCamping\nAll")).toEqual(["Travel", "Hiking", "Trail running", "Camping"]);
    const page = (h: string) => extractFacts([{ id: "file:p", kind: "html", origin: "p", text: "", warnings: [], html: `<h2>${h}</h2><ul><li>Classic model</li><li>Nano model</li></ul>` }]);
    expect(page("Which one is right for you?").useCases).toEqual([]);
  });

  it("keeps stated customers, uses and names that look like page furniture", () => {
    const page = (html: string, origin = "p") => extractFacts([{ id: "url:p", kind: "url", origin, text: "", warnings: [], html, primary: true }]);
    const values = (l?: { value: string }[]) => l?.map((v) => v.value);
    expect(values(page("<h2>Built for</h2><ul><li>Independent consultants</li><li>Financial advisers</li></ul>").audience)).toEqual(["Independent consultants", "Financial advisers"]);
    expect(values(page("<h2>Built for life</h2><ul><li>RFID blocking</li><li>Lifetime warranty</li></ul>").audience)).toEqual([]);
    expect(values(page("<h2>Use cases</h2><ul><li>Copy editing</li><li>Filter coffee</li><li>Copy link</li><li>Filter by size</li></ul>").useCases)).toEqual(["Copy editing", "Filter coffee"]);
    expect(page('<title>GitHub Copilot · GitHub</title><meta property="og:site_name" content="GitHub">', "https://github.com/copilot").name?.value).toBe("GitHub Copilot");
    expect(findAudience("Designed for designers, developers and marketers.")).toEqual(["designers, developers and marketers"]);
    expect(findUseCases("Ideal for meditation. Great for the counter.")).toEqual(["meditation"]);
    expect(findActivities("Use it to commute and travel.")).toEqual(["Commuting", "Travel"]);
  });

  it("does not let one activity in two forms carry a thin page", () => {
    const text = "Made for athletes. Bags for commuting.\nMen – Commute, padded straps\nWomen – Commute, lightweight shell";
    const facts = extractFacts([{ id: "file:p", kind: "text", origin: "p", text, warnings: [] }]);
    expect(facts.useCases.map((u) => u.value)).toEqual(["Commuting"]);
  });

  it("does not read a shop's cart, forms and sale banners as facts", () => {
    const cart = "Add to cart\nSubtotal: $0.00 View Cart (0) Checkout\nAmericans eat 2.4 pounds per year\nProbe $107.00";
    const tiers = findPriceTiers(cart);
    expect(tiers.map((t) => t.price)).toEqual(["$107.00"]);
    expect(inferPricingModel(cart, tiers)).toBe("unknown");
    expect(findPriceTiers("0 Items\n$0.00\nCheck Out")).toEqual([]);
    expect(inferPricingModel("Free $0 per month. Pro $10 per month.", findPriceTiers("Free $0 per month. Pro $10 per month."))).toBe("freemium");
    expect(findCompetitors("Does Thermo NANO replace Thermo ONE?\nWorth it Compared to Cheaper Thermometers?\nWhich one for Baking vs BBQ?\nAn alternative to Jira.")).toEqual(["Jira"]);
    expect(findSocialProof("Total space used by your workspace.\nFor example, customers can get a refund.\nTrusted by teams at\nLoved by 4,000 teams.")).toEqual(["Loved by 4,000 teams."]);
    expect(findBenefits("Save up to 20% with yearly\nFor a limited time, save even more on select styles.\nSave hours every week, automatically.")).toEqual(["Save hours every week, automatically."]);
    expect(findProblems("Why is the probe more expensive than others?\nIt can easily survive messy kitchens.\nFor a scale, is it expensive, yes.\nThis expensive hunk of plastic is especially disappointing.\nTired of messy spreadsheets?")).toEqual(["Tired of messy spreadsheets?"]);
    expect(findUseCases("Ideal for wielding in a variety of tasks. Great for organizing.")).toEqual(["organizing"]);
  });

  it("keeps real facts that look like shop furniture", () => {
    const html = `<h2>Search features</h2><ul><li>Typo tolerance</li><li>Compare datasets</li><li>Join tables</li></ul><h2>Currency and language support</h2><ul><li>Pay in 30 currencies</li></ul>`;
    const f = extractFacts([{ id: "file:p", kind: "document", origin: "p", text: "", warnings: [], html }]);
    expect(f.features.map((x) => x.value)).toEqual(expect.arrayContaining(["Typo tolerance", "Compare datasets", "Join tables"]));
    expect(findProblems("Why is invoicing so tedious?\nBuilt for teams tired of messy spreadsheets.")).toHaveLength(2);
    expect(findBenefits("Automatically create your invoices.\nProcess refunds faster.")).toHaveLength(2);
    expect(findUseCases("Ideal for meditation in small spaces. Ideal for charging phones. Ideal for storing Thermapen.")).toEqual(["meditation", "charging phones"]);
    const free = "Starter plan\nTotal: $0/month\nPro $10/month";
    expect(inferPricingModel(free, findPriceTiers(free))).toBe("freemium");
    const zeroCents = "Starter plan\nSubtotal: $0.00/month\nPro $10/month";
    expect(inferPricingModel(zeroCents, findPriceTiers(zeroCents))).toBe("freemium");
    expect(findPriceTiers("Per item $0.50").map((t) => t.price)).toEqual(["$0.50"]);
    const fees = "$5.00 flat rate shipping\nStandard shipping: $7.95\nFree shipping $98\n$20/month delivery box";
    expect(findPriceTiers(fees).map((t) => t.price)).toEqual(["$98", "$20"]);
    expect(findPriceTiers("Shipping\n$5.00\nSubtotal\n$100").map((t) => t.price)).toEqual(["$100"]);
    expect(findCompetitors("Based on measured results with Koda 12 compared to Koda 2.")).toEqual([]);
    expect(findCompetitors("Faster than Jira, compared to I.\nMeasure")).not.toContain("I");
    const box = "Coffee box $20\nDelivered monthly\nAdd to cart";
    expect(inferPricingModel(box, findPriceTiers(box))).toBe("subscription");
    expect(findCompetitors("Built for teams switching from Jira.\nTrello users switch from Trello to Acme.")).toEqual(["Jira", "Trello"]);
    expect(findSocialProof("Trusted by Microsoft\nTrusted by engineers at\nTrusted by top teams")).toEqual(["Trusted by Microsoft"]);
  });

  it("takes features from the product, not from the cart drawer or a long sentence", () => {
    const html = `<h2>Your Cart</h2><ul><li>Shop For Home</li><li>Commercial Food</li></ul><h2>Cart (0)</h2><ul><li>Shop Socks</li></ul><h2>Added to Cart</h2><ul><li>Season of Giving</li></ul><h2>Country/Region</h2><ul><li>USD $</li></ul>
      <h2>The pack that has everything you need for the journey, from the gate to the hotel</h2><ul><li>Active Backpack Regular price From $78</li><li>Compare backpacks</li></ul>
      <h1>Dasher</h1><ul><li>Oops! Something went wrong.</li><li>Best for</li><li>Select a size</li><li>In Stock, Ready to Ship</li><li>THE DETAILS</li><li>Plush memory foam insole for extra comfort and bounce</li><li>Integrated magnets</li></ul>`;
    const f = extractFacts([{ id: "file:p", kind: "document", origin: "p", text: "", warnings: [], html }]);
    expect(f.features.map((x) => x.value)).toEqual(["Plush memory foam insole for extra comfort and bounce", "Integrated magnets"]);
  });

  it("names a shop after itself, not after a product on its shelf", () => {
    const doc = (origin: string, html: string, primary?: boolean) => ({ id: `url:${origin}`, kind: "url" as const, origin, text: "", warnings: [], html, ...(primary ? { primary } : {}) });
    const shoe = '<script type="application/ld+json">{"@type":"Product","name":"Cloud 6","description":"One shoe","category":"Gift Cards"}</script>';
    const home = '<title>On | Swiss Running Shoes</title><meta property="og:site_name" content="On Shop"><meta name="description" content="Shoes for all">';
    const facts = extractFacts([doc("https://www.on.test/en-us/", home, true), doc("https://www.on.test/en-us/products/cloud-6", shoe)]);
    expect([facts.name?.value, facts.description?.value]).toEqual(["On", "Shoes for all"]);
  });

  it("asks once more when a shelf comes back without its products", async () => {
    let asked = 0;
    const fetchImpl = async (url: string) => {
      const path = new URL(url).pathname;
      const links = path === "/" ? ["/shop/all", "/shop/best-sellers", "/products/x", "/products/y", "/products/z"] : path === "/shop/best-sellers" && ++asked > 1 ? ["/products/b", "/products/a"] : [];
      return new Response(linkPage(links), { status: 200, headers: { "content-type": "text/html" } });
    };
    const docs = await intakeUrl("https://site.test/", { fetchImpl });
    expect(docs.map((d) => new URL(d.origin).pathname)).toEqual(["/", "/products/b", "/products/a", "/shop/best-sellers"]);
  });

  it("falls back to the featured products when a shop's shelf cannot be read", async () => {
    const home = ["/shop/a", "/shop/b", "/products/p", "/products/q", "/products/r", "/products/s"];
    expect(await readSite("/", { "/": home })).toEqual(["/products/p", "/products/q", "/products/r", "/products/s", "/shop/a"]);
  });

  it("leaves a software site's product pages as they were", async () => {
    const home = ["/products/a", "/products/b", "/products/c", "/shop", "/pricing"];
    expect(await readSite("/", { "/": home })).toEqual(["/pricing", "/products/a", "/products/b", "/products/c"]);
  });

  it("follows same-site redirects for subpages", async () => {
    const fetchImpl = async (url: string) => {
      if (url === "https://site.test/pricing") return new Response(null, { status: 301, headers: { location: "/plans" } });
      const res = new Response(url.endsWith("/plans") ? "<h1>Plans</h1><p>Pro $9/month</p>" : '<h1>Home</h1><a href="/pricing">Pricing</a>', {
        status: 200,
        headers: { "content-type": "text/html" },
      });
      Object.defineProperty(res, "url", { value: url });
      return res;
    };
    const docs = await intakeUrl("https://site.test/", { fetchImpl });
    expect(docs[1]!.origin).toBe("https://site.test/plans");
    expect(docs[1]!.text).toContain("$9/month");
  });

  it("applies the page timeout to a stalled body", async () => {
    const fetchImpl = async (_u: string, init?: RequestInit) => {
      const stream = new ReadableStream({
        start(c) {
          c.enqueue(new TextEncoder().encode("<html>"));
          init?.signal?.addEventListener("abort", () => c.error(new Error("aborted")));
        },
      });
      return new Response(stream, { status: 200, headers: { "content-type": "text/html" } });
    };
    await expect(fetchPage("https://slow.test/", { fetchImpl, timeoutMs: 50 })).rejects.toThrow();
  });
});

describe("facts keep their price plan and product", () => {
  const page = (id: string, html: string, primary = false) => ({ id: `url:${id}`, kind: "url" as const, origin: id, html, text: htmlToText(html), warnings: [], primary });
  const tip = (name: string, what: string) => `<li><div><div role="tooltip"><p>${what}</p></div><span>${name}</span></div></li>`;
  const plansOf = (html: string) => extractHtmlSignals(html).plans.map((p) => [p.name, p.price, p.period, p.includes, p.features.length]);

  it("gives each plan its own list when the lists stand in the cards", () => {
    const card = (name: string, price: string, items: string[]) => `<section><h3>${name}</h3><div>${price}</div><ul>${items.map((i) => `<li>${i}</li>`).join("")}</ul></section>`;
    const html = `<h1>Pricing</h1>${card("Free", "$0", ["2 teams", "250 issues"])}${card("Basic", "$10 per user/month", ["All Free features +", "Admin roles"])}
      ${card("Enterprise", "Custom", ["All Basic features +", "SAML and SCIM", "Audit log"])}<h2>Questions</h2><ul><li>How do refunds work here</li></ul>`;
    expect(plansOf(html)).toEqual([
      ["Free", "$0", undefined, undefined, 2],
      ["Basic", "$10", "user/month", "everything in Free", 1],
      ["Enterprise", "custom", undefined, "everything in Basic", 2],
    ]);
  });

  it("follows \"Everything in ...\" when the lists stand below the cards", () => {
    const html = `<h1>One tool</h1>
      <article><h3>Free</h3><span>$0</span><span>per seat / month</span></article><article><h3>Plus</h3><span>$10</span><span>per seat / month</span></article>
      <div><p>Includes:</p><ul>${tip("Basic forms", "Capture and act on responses right inside the app")}</ul></div>
      <div><p>Everything in Free, and:</p><ul><li>Custom forms</li></ul></div>
      <article><h3>Business<span>Recommended</span></h3><span>$20</span><span>per seat / month</span></article><article><h3>Enterprise</h3><span>Custom pricing</span></article>
      <div><p>Everything in Plus, and:</p><ul>${tip("Enterprise Search", "Search across connected apps like Slack and more")}</ul></div>
      <div><p>Everything in Business, and:</p><ul><li>Audit log</li></ul></div>`;
    const f = factsForPrompt(extractFacts([page("https://a.example/pricing", html, true)]));
    expect(f.features).toEqual(expect.arrayContaining([
      "Basic forms: Capture and act on responses right inside the app [Free plan]",
      "Custom forms [Plus plan]",
      "Enterprise Search: Search across connected apps like Slack and more [Business plan]",
      "Audit log [Enterprise plan]",
    ]));
    expect(f.priceTiers).toContainEqual({ name: "Business", price: "$20", period: "seat/month", includes: "everything in Plus" });
    // Each price once, not again without its plan.
    expect(f.priceTiers.map((t) => (t as { price: string }).price).sort()).toEqual(["$0", "$10", "$20", "custom"]);
  });

  it("leaves out what a plan says it does not include", () => {
    const html = `<h3>Solo</h3><p>$8/month</p><ul><li>One calendar</li></ul><h3>Team</h3><p>$16/month</p><p>Everything in Solo, plus:</p><ul><li>Shared calendars</li></ul><h4>Notes</h4><p>Not included</p><ul><li>Meeting recaps</li></ul>`;
    expect(extractHtmlSignals(html).plans.map((p) => p.features)).toEqual([["One calendar"], ["Shared calendars"]]);
  });

  it("does not take a shop's shelf or cart for price plans", () => {
    const html = `<h2>Your Cart</h2><p>$0.00</p><ul><li>Shop For Home</li></ul><h2>Trail Shoe</h2><p>$120</p><ul><li>Grippy outsole for mud</li></ul><h2>Road Shoe</h2><p>$110</p>`;
    expect(extractHtmlSignals(html).plans).toEqual([]);
  });

  it("reads each plan's features from metadata", () => {
    const { source } = { source: { id: "meta:x", kind: "metadata" as const, origin: "inline", text: "", warnings: [], data: { name: "X", pricing: [{ name: "Pro", price: 12, features: ["Shared boards", "Export to PDF"] }] } } };
    expect(factsForPrompt(extractFacts([source])).features).toEqual(["Shared boards [Pro plan]", "Export to PDF [Pro plan]"]);
  });

  const product = (name: string, price: string, items: string[]) =>
    `<script type="application/ld+json">${JSON.stringify({ "@type": "Product", name, offers: [{ price, priceCurrency: "USD" }] })}</script>
     <h1>${name}</h1><h2>Features</h2><ul>${items.map((i) => `<li>${i}</li>`).join("")}</ul>`;
  const shop = page("https://shop.example/", "<h1>Precise kitchen tools</h1><p>Tools for cooks.</p>", true);
  const thermometer = page("https://shop.example/products/t", product("QuickTemp", "119.0", ["Half-second temperature readings", "Five-year warranty included"]));
  const scale = page("https://shop.example/products/s", product("GramScale", "107.1", ["Weighs to a tenth of a gram", "Five-year warranty included"]));

  it("ties facts from a product's page to that product, and shared ones to none", () => {
    const f = factsForPrompt(extractFacts([shop, thermometer, scale]));
    expect(f.features).toEqual(expect.arrayContaining(["Half-second temperature readings [QuickTemp]", "Weighs to a tenth of a gram [GramScale]", "Five-year warranty included"]));
    expect(f.priceTiers).toEqual([{ name: "QuickTemp", price: "$119.00" }, { name: "GramScale", price: "$107.10" }]);
  });

  it("adds no marks when the run is about one product", () => {
    expect(factsForPrompt(extractFacts([{ ...thermometer, primary: true }])).features).toEqual(["Half-second temperature readings", "Five-year warranty included"]);
  });

  it("keeps room for every product when one page has much more to say", () => {
    const wordy = page("https://shop.example/products/w", product("WordyPan", "80", Array.from({ length: 20 }, (_, i) => `Pan detail number ${"abcdefghijklmnopqrst"[i]} explained`)));
    const f = factsForPrompt(extractFacts([shop, wordy, scale])).features as string[];
    expect(f).toHaveLength(15);
    expect(f).toContain("Weighs to a tenth of a gram [GramScale]");
  });

  it("reads the colours and sizes of a product as one price range", () => {
    const ld = { "@type": "ProductGroup", name: "Men's Sling", hasVariant: [{ offers: { price: "55" } }, { offers: { price: "99.0" } }, { offers: { price: "55" } }] };
    const sling = page("https://shop.example/products/sling", `<script type="application/ld+json">${JSON.stringify(ld)}</script><h1>Sling</h1>`);
    expect(factsForPrompt(extractFacts([shop, sling, scale])).priceTiers).toContainEqual({ name: "Sling", price: "$55 to $99.00" });
  });
});

describe("hostile and odd pages", () => {
  it("reads a page nested thousands of tags deep", () => {
    const deep = "<div>".repeat(5000) + '<h1>Deep</h1><a href="/pricing">Pricing</a>';
    expect(htmlToText(deep)).toBe("Deep\nPricing");
    expect(extractHtmlSignals(deep).h1).toBe("Deep");
    expect(discoverSubpages(deep, "https://a.test/")).toEqual(["https://a.test/pricing"]);
  });

  it("finds links inside a template but leaves its text out", () => {
    const page = '<p>Shown</p><template shadowrootmode="open"><a href="/pricing">Pricing</a></template>';
    expect(discoverSubpages(page, "https://a.test/")).toEqual(["https://a.test/pricing"]);
    expect(htmlToText(page)).toBe("Shown");
  });
});
