import type { Fact, PriceTier, PricingModel, ProductFacts, ProductMetadata, SourceDoc } from "../types.js";
import { PricingModel as PricingModelSchema } from "../types.js";
import { extractHtmlSignals, clean, wordCount, type HtmlSignals, type Section } from "./html.js";
import {
  ROLE_WORDS,
  USE_LABEL,
  findActivities,
  findAudience,
  findCatalogUses,
  findBenefits,
  findBrandVoice,
  findCompetitors,
  findPlatforms,
  findPriceTiers,
  findProblems,
  findSocialProof,
  findUseCases,
  inferCategory,
  inferPricingModel,
} from "./text.js";

/** Confidence by how a fact was obtained. Metadata is a person telling us directly. */
export const CONFIDENCE = {
  metadata: 1,
  structured: 0.85, // JSON-LD, og: tags
  prominent: 0.7, // h1, meta description, section items under a matching heading
  heuristic: 0.5, // regex over body text
  weak: 0.35, // fallbacks
} as const;

const LIST_CAPS: Partial<Record<keyof ProductFacts, number>> = {
  audience: 8,
  problems: 8,
  features: 15,
  benefits: 10,
  useCases: 10,
  priceTiers: 8,
  socialProof: 6,
  competitors: 6,
  platforms: 10,
  brandColors: 5,
  brandVoice: 4,
};

type ListKey =
  | "audience"
  | "problems"
  | "features"
  | "benefits"
  | "useCases"
  | "socialProof"
  | "competitors"
  | "platforms"
  | "brandColors"
  | "brandVoice";
type ScalarKey = "name" | "tagline" | "description" | "category";

class FactBuilder {
  facts: ProductFacts = {
    audience: [],
    problems: [],
    features: [],
    benefits: [],
    useCases: [],
    priceTiers: [],
    socialProof: [],
    competitors: [],
    platforms: [],
    brandColors: [],
    brandVoice: [],
    corpus: [],
    warnings: [],
  };
  private pricingVotes: Fact<PricingModel>[] = [];
  /** The product whose page is being read, on a site that sells several. */
  product: string | undefined;
  /** How many products got a page of their own. */
  productCount = 0;

  scalar(key: ScalarKey, value: string | undefined, source: string, confidence: number) {
    const v = value && clean(value);
    if (!v) return;
    const cur = this.facts[key];
    if (cur && norm(cur.value) === norm(v)) {
      // Same value: keep every source that said it, and the best confidence.
      if (!cur.sources.includes(source)) cur.sources.push(source);
      cur.confidence = Math.max(cur.confidence, confidence);
    } else if (!cur || confidence > cur.confidence) this.facts[key] = { value: v, sources: [source], confidence };
  }

  list(key: ListKey, values: Iterable<string>, source: string, confidence: number, plan?: string) {
    const product = SITE_WIDE.has(key) ? undefined : this.product;
    const arr = this.facts[key];
    for (const raw of values) {
      const v = clean(raw);
      if (!v || v.length > 300) continue;
      const k = norm(v);
      const hit = arr.find((f) => {
        const e = norm(f.value);
        // Same fact phrased longer elsewhere ("Query fingerprinting groups similar queries").
        return e === k || (k.length > 12 && e.includes(k)) || (e.length > 12 && k.startsWith(e));
      });
      if (hit) {
        const newSource = !hit.sources.includes(source);
        if (newSource) hit.sources.push(source);
        // Corroboration by a distinct source raises trust a little, once per source.
        hit.confidence = Math.min(1, Math.max(hit.confidence, confidence) + (newSource ? 0.1 : 0));
        // A feature needs its plan wherever else it is praised; plans are read cheapest first.
        if (plan && !hit.plan) hit.plan = plan;
        // Said about a second product too, or about the shop as a whole.
        if (hit.products && product) hit.products = [...new Set([...hit.products, product])];
        else delete hit.products;
      } else arr.push({ value: v, sources: [source], confidence, ...(plan ? { plan } : {}), ...(product ? { products: [product] } : {}) });
    }
  }

  tiers(values: PriceTier[], source: string, confidence: number) {
    for (const t of values) {
      const k = `${t.name ?? ""}|${t.price}|${t.period ?? ""}`.toLowerCase();
      const hit = this.facts.priceTiers.find(
        (f) => `${f.value.name ?? ""}|${f.value.price}|${f.value.period ?? ""}`.toLowerCase() === k,
      );
      if (hit) {
        if (!hit.sources.includes(source)) hit.sources.push(source);
        if (t.includes) hit.value.includes = t.includes;
      } else this.facts.priceTiers.push({ value: t, sources: [source], confidence });
    }
  }

  pricing(model: PricingModel, source: string, confidence: number) {
    if (model !== "unknown") this.pricingVotes.push({ value: model, sources: [source], confidence });
  }

  finish(): ProductFacts {
    if (this.pricingVotes.length) {
      // Highest-confidence vote wins; freemium beats subscription/free when both are seen.
      const votes = [...this.pricingVotes].sort((a, b) => b.confidence - a.confidence);
      const top = votes[0]!;
      const seen = new Set(votes.map((v) => v.value));
      let value = top.value;
      if (top.confidence < CONFIDENCE.metadata && seen.has("free") && (seen.has("subscription") || seen.has("freemium")))
        value = "freemium";
      this.facts.pricingModel = {
        value,
        sources: [...new Set(votes.filter((v) => v.value === value || value === "freemium").flatMap((v) => v.sources))],
        confidence: top.confidence,
      };
    }
    this.facts.priceTiers = oncePerPrice(this.facts.priceTiers);
    for (const [k, cap] of Object.entries(LIST_CAPS) as [keyof ProductFacts, number][]) {
      const arr = this.facts[k];
      if (Array.isArray(arr)) {
        const facts = arr as Fact<unknown>[];
        facts.sort((a, b) => b.confidence - a.confidence || b.sources.length - a.sources.length);
        for (const f of facts) if (f.products && f.products.length >= this.productCount) delete f.products;
        const plans = new Set(facts.map((f) => f.plan).filter(Boolean)).size;
        facts.splice(0, facts.length, ...fairShare(facts, cap + plans * PER_PLAN));
      }
    }
    return this.facts;
  }
}

/** Facts about the brand or the shop, whichever product's page shows them. */
const SITE_WIDE = new Set<ListKey>(["platforms", "brandColors", "brandVoice"]);
/** Extra room for what each price plan adds, so a long plan does not push out the product's own features. */
const PER_PLAN = 6;
/** At this level a page said it under a matching heading; below it, a pattern or a fallback found it. */
const SURE = 0.55;

/** The first `cap` facts, taken in turn from each plan and product so that none crowds out the rest. */
function fairShare<T>(facts: Fact<T>[], cap: number): Fact<T>[] {
  const groups = new Map<string, Fact<T>[]>();
  for (const f of facts) {
    const k = f.plan ?? f.products?.join() ?? "";
    groups.set(k, [...(groups.get(k) ?? []), f]);
  }
  if (facts.length <= cap || groups.size === 1) return facts.slice(0, cap);
  const kept = new Set<Fact<T>>();
  // A turn never puts a stray card title ahead of what a page says under its own headings.
  for (const sure of [true, false]) {
    const turns = [...groups.values()].map((g) => g.filter((f) => f.confidence >= SURE === sure));
    for (let i = 0; kept.size < cap && turns.some((g) => g[i]); i++) {
      for (const g of turns) if (g[i] && kept.size < cap) kept.add(g[i]!);
    }
  }
  return [...groups.values()].flatMap((g) => g.filter((f) => kept.has(f)));
}

const cents = (price: string) => price.replace(/[\s,]/g, "").replace(/k$/i, "000").replace(/\.0+$/, "").replace(/(\.\d)$/, "$10");

const priceRange = (tiers: PriceTier[]): string => {
  const sorted = tiers.map((t) => t.price).sort((a, b) => Number(cents(a).replace(/[^\d.]/g, "")) - Number(cents(b).replace(/[^\d.]/g, "")));
  const [low, high] = [sorted[0]!, sorted.at(-1)!];
  return cents(low) === cents(high) ? low : `${low} to ${high}`;
};

/** "$20" beside "Business $20" is the same price seen twice; the one that says what it buys stays. */
function oncePerPrice(tiers: Fact<PriceTier>[]): Fact<PriceTier>[] {
  const best = [...tiers].sort((a, b) => b.confidence - a.confidence);
  const name = (t: Fact<PriceTier>) => t.value.name?.toLowerCase();
  return best.flatMap((t) => {
    const same = best.filter((o) => o.value.price.split(" to ").some((p) => cents(p) === cents(t.value.price)) || o === t);
    if (!name(t)) return same.some(name) ? [] : [t];
    const twins = same.filter((o) => name(o) === name(t));
    if (twins[0] !== t) return [];
    const { period } = twins.find((o) => o.value.period?.includes("/"))?.value ?? twins.find((o) => o.value.period)?.value ?? {};
    const { includes } = twins.find((o) => o.value.includes)?.value ?? {};
    return [{ ...t, value: { ...t.value, ...(period ? { period } : {}), ...(includes ? { includes } : {}) }, sources: [...new Set(twins.flatMap((o) => o.sources))] }];
  });
}

const COLOUR_TAIL =
  /\s+(?:[-–]|in)\s+(?:[\w-]+ ){0,2}(?:black|white|gr[ae]y|navy|blue|red|green|olive|brown|tan|beige|cream|pink|purple|orange|yellow|gold|silver|gunmetal|charcoal)$/i;

/** The one product a page is about, by its own structured data. A shelf of several names none. */
function productOf(src: SourceDoc, s: HtmlSignals | undefined, site: string | undefined): string | undefined {
  if (src.kind !== "url" || !s) return undefined;
  const named = (type: RegExp) => [...new Set(s.jsonLd.filter((l) => type.test(String(l["@type"] ?? ""))).map((l) => clean(str(l.name) ?? "")).filter(Boolean))];
  const groups = named(/^ProductGroup$/i);
  const names = groups.length ? groups : named(/^Product$/i);
  if (names.length !== 1 || /\bgift ?cards?\b|\bdonation\b/i.test(names[0]!)) return undefined;
  if ([site, s.ogSiteName].some((n) => n && norm(n) === norm(names[0]!))) return undefined;
  // The cut and the colour do not make another product.
  return names[0]!.replace(/^(?:wo)?men['\u2019]?s\s+/i, "").replace(COLOUR_TAIL, "");
}

/** Turn intake sources into one set of product facts. No network, no LLM. */
export function extractFacts(sources: SourceDoc[]): ProductFacts {
  const b = new FactBuilder();
  const site = sources.map((s) => (s.data as ProductMetadata | undefined)?.name).find(Boolean);
  const signals = new Map(sources.map((s) => [s.id, s.html ? extractHtmlSignals(s.html) : undefined]));
  const productBySource = new Map(sources.map((s) => [s.id, productOf(s, signals.get(s.id), site)]));
  const products = new Set([...productBySource.values()].filter(Boolean));
  // A run about one product needs no telling apart: it starts on that product's page.
  const several = products.size > 1 || (products.size === 1 && sources.some((s) => s.primary && !productBySource.get(s.id)));
  b.productCount = products.size > 1 ? products.size : Infinity;
  for (const src of sources) {
    b.product = several ? productBySource.get(src.id) : undefined;
    b.facts.warnings.push(...src.warnings);
    b.facts.corpus.push({ sourceId: src.id, words: wordCount(src.text) });
    if (src.kind === "metadata" && src.data) fromMetadata(b, src.data as ProductMetadata, src.id);
    // Crawled subpages describe the product less directly than the page given to us.
    const s = signals.get(src.id);
    if (s) fromHtml(b, s, src, src.kind === "url" && !src.primary ? 0.85 : 1);
    else if (src.kind === "document") fromSections(b, markdownSections(src.text), src.id);
    fromText(b, src.text, src.id, src.kind === "metadata");
  }
  const allText = sources.map((s) => s.text).join("\n");
  if (!b.facts.category) {
    const cat = inferCategory(allText);
    if (cat) b.scalar("category", cat.category, "inferred:all-sources", Math.max(CONFIDENCE.weak, cat.score * CONFIDENCE.prominent));
  }
  return b.finish();
}

const NOTES_CAP = 10;
const NOTE_MAX = 500;

function fromMetadata(b: FactBuilder, m: ProductMetadata, id: string) {
  const c = CONFIDENCE.metadata;
  b.scalar("name", m.name, id, c);
  b.scalar("tagline", m.tagline, id, c);
  b.scalar("description", m.description, id, c);
  b.scalar("category", m.category, id, c);
  b.list("audience", arr(m.audience), id, c);
  b.list("problems", arr(m.problems), id, c);
  b.list("features", arr(m.features), id, c);
  b.list("benefits", arr(m.benefits), id, c);
  b.list("useCases", arr(m.useCases), id, c);
  b.list("competitors", arr(m.competitors), id, c);
  b.list("platforms", arr(m.platforms), id, c);
  b.list("brandColors", arr(m.brandColors).map((s) => s.toLowerCase()), id, c);
  b.list("brandVoice", arr(m.brandVoice).map((s) => s.toLowerCase()), id, c);
  b.list("socialProof", arr(m.socialProof), id, c);
  if (m.customerEvidence) {
    // One note per line or array item; commas stay, unlike other lists.
    const notes = (Array.isArray(m.customerEvidence) ? m.customerEvidence : m.customerEvidence.split(/\r?\n/)).map(clean).filter(Boolean);
    const long = notes.filter((n) => n.length > NOTE_MAX).length;
    if (long || (b.facts.customerEvidence?.length ?? 0) + notes.length > NOTES_CAP) {
      b.facts.warnings.push(`${id}: customerEvidence keeps ${NOTES_CAP} notes of up to ${NOTE_MAX} characters; the rest was cut`);
    }
    b.facts.customerEvidence = [
      ...(b.facts.customerEvidence ?? []),
      ...notes.map((n) => ({ value: n.slice(0, NOTE_MAX), sources: [id], confidence: c })),
    ].slice(0, NOTES_CAP);
    if (!b.facts.customerEvidence.length) delete b.facts.customerEvidence;
  }
  if (m.pricingModel) b.pricing(m.pricingModel, id, c);
  if (m.pricing !== undefined) {
    const tiers = pricingFromMetadata(m.pricing);
    b.tiers(tiers, id, c);
    // `pricing: [{ name: "Team", price: "$12", features: [...] }]` says what each plan has.
    for (const p of Array.isArray(m.pricing) ? (m.pricing as Record<string, unknown>[]) : []) {
      const plan = p && typeof p === "object" ? str(p.name ?? p.tier ?? p.plan) : undefined;
      if (plan) b.list("features", strList(p.features), id, c, plan);
    }
    const asText = typeof m.pricing === "string" ? m.pricing : JSON.stringify(m.pricing);
    const model = inferPricingModel(asText, tiers);
    b.pricing(model, id, c * 0.9);
    // A person stating pricing at all ("free", "contact us") is a pricing signal.
    if (model === "unknown" && !tiers.length && typeof m.pricing === "string") {
      const direct = PricingModelSchema.safeParse(m.pricing.toLowerCase().trim());
      if (direct.success) b.pricing(direct.data, id, c);
    }
  }
}

function pricingFromMetadata(p: unknown): PriceTier[] {
  if (typeof p === "string") return findPriceTiers(p);
  if (typeof p === "number") return [{ price: `$${p}` }];
  const items = Array.isArray(p) ? p : p && typeof p === "object" ? Object.entries(p).map(([name, v]) => (typeof v === "object" ? { name, ...v } : { name, price: v })) : [];
  const out: PriceTier[] = [];
  for (const it of items) {
    if (typeof it === "string") out.push(...findPriceTiers(it));
    else if (it && typeof it === "object") {
      const o = it as Record<string, unknown>;
      const price = o.price ?? o.amount ?? o.cost;
      if (price === undefined || price === null) continue;
      const tier: PriceTier = { price: typeof price === "number" ? `$${price}` : String(price) };
      if (o.name ?? o.tier ?? o.plan) tier.name = String(o.name ?? o.tier ?? o.plan);
      if (o.period ?? o.interval ?? o.billing) tier.period = String(o.period ?? o.interval ?? o.billing);
      if (typeof o.includes === "string") tier.includes = o.includes;
      out.push(tier);
    }
  }
  return out;
}

const FEATURE_HEADING = /\bfeatures?\b|what you get|everything you need|capabilit|how it works|why |tools|what (?:it|we) do|benefits|toolkit|includes/i;
const USECASE_HEADING = /use cases?|solutions|perfect for|great for|(?<!\b(?:right|best) )for (?:teams|you)\b|ways to use|what (?:people|teams) use it for/i;
const AUDIENCE_HEADING = /who (?:it'?s|this is|we'?re) for|built for|made for|designed for/i;
const PAGE_CHROME =
  /^(?:table of contents|reading time|read more|learn more|sign (?:in|up)|log ?in|get started|contact(?: us)?|privacy|terms|cookies?|blog|careers|resources|documentation|related|share this|on this page|skip to|open in |copy (?:link|url|code|page|text|markdown|svg|logo|to|as)\b|shop (?:all|now|by|men|women|kids|the)|you may also like|recently viewed|most relevant|filters?(?:$|:| by| and sort| & sort)|sort(?:$|:| by)|quick (?:view|add|shop)|add to |size guide|(?:customer|community|success) stories)/i;
/** Cart drawers, country pickers and sign-up forms hold short items too. */
const CHROME_HEADING = /\b(?:(?:your|shopping|my) (?:cart|bag|basket)|bag is empty|shipping to|newsletter|main menu|search (?:bar|box|results))\b|\badded to (?:your )?(?:cart|bag|basket)\b|^(?:cart|bag|basket)(?:\s*\(\d+\))?$|^(?:menu|search|subscribe|sign up)$|^(?:(?:select|choose|change) )?(?:your )?(?:country|region|currency|language)(?:\W+(?:country|region|currency|language))*$/i;
const NOT_A_FEATURE =
  /[{}]|[$€£¥]\s?\d|^[A-Z]{3} [$€£¥]|\bshop (?:men|women|kids|all|now|for)\b|^(?:notify me|oops|it['\u2019]?s official|where are we|you['\u2019]re now|country of origin|free (?:shipping|returns)|compare (?:products|models|sizes|styles|colou?rs|bags|backpacks)$|all \w+$|weight:|join(?: (?:now|us|the|our)\b|\s*\/|$)|select (?:a|your) |choosing a selection|the details$|thoughtfully designed$|specs\b|how to |quick links|(?:in|out of) stock|.*excluded from promotion|visit us|gift cards?$|welcome offer|limited storage)|\b(?:now in stock|highly recommended|club rewards|\d+% off)\b|\blog ?in\b|\?$/i;
const isFeature = (i: string) => !PAGE_CHROME.test(i) && !NOT_A_FEATURE.test(i) && !USE_LABEL.test(i);
const PROBLEM_HEADING = /problem|struggle|pain|sound familiar|the old way|tired of/i;

function fromHtml(b: FactBuilder, s: HtmlSignals, src: SourceDoc, scale = 1) {
  const id = src.id;
  const [S, P, W] = [CONFIDENCE.structured, CONFIDENCE.prominent, CONFIDENCE.weak].map((c) => c * scale) as [number, number, number];

  for (const ld of s.jsonLd) {
    const type = String(ld["@type"] ?? "");
    if (/Product|SoftwareApplication|WebApplication|MobileApplication|Organization|Brand|Service/i.test(type)) {
      // One product on a shop's shelf must not name or describe the whole shop.
      const own = scale < 1 && /Product/i.test(type) ? W : S;
      b.scalar("name", str(ld.name), id, own);
      b.scalar("description", str(ld.description), id, own);
      b.scalar("category", str(ld.applicationCategory) ?? str(ld.category), id, own);
      b.list("platforms", strList(ld.operatingSystem), id, S);
      // A product group keeps its prices with each colour and size.
      const offers = [...arrObj(ld.offers), ...(b.product ? arrObj(ld.hasVariant).flatMap((x) => arrObj(x.offers)) : [])];
      const tiers = offers
        .filter((o) => o.price !== undefined)
        .map((o) => {
          const currency = o.priceCurrency === "USD" || !o.priceCurrency ? "$" : `${String(o.priceCurrency)} `;
          const t: PriceTier = { price: `${currency}${String(o.price).replace(/(\.\d)$/, "$10")}` };
          if (o.name) t.name = String(o.name);
          return t;
        });
      // Colours and sizes of one product are one price, or one range of prices.
      b.tiers(b.product && tiers.length ? [{ name: b.product, price: priceRange(tiers) }] : tiers, id, S);
      const rating = ld.aggregateRating as Record<string, unknown> | undefined;
      if (rating?.ratingValue)
        b.list("socialProof", [`Rated ${String(rating.ratingValue)}${rating.reviewCount ? ` from ${String(rating.reviewCount)} reviews` : ""}`], id, S);
    }
  }

  // On a product page of a bigger site the title names the product ("GitHub Copilot · …")
  // while og:site_name names the company ("GitHub"); prefer the product.
  const titleHead = s.title?.split(/\s[|–—\-:·]\s/)[0]?.trim();
  if (titleHead && s.ogSiteName && titleHead !== s.ogSiteName && titleHead.includes(s.ogSiteName) && wordCount(titleHead) <= 5)
    b.scalar("name", titleHead, id, S + 0.01);
  // A front page's title usually holds the brand as its address spells it ("On | Swiss Performance…" at on.com).
  if (scale === 1 && src.kind === "url") b.scalar("name", brandInTitle(s.title, src.origin), id, S + 0.02);
  b.scalar("name", s.ogSiteName, id, S);
  b.scalar("name", titleHead, id, W);
  b.scalar("tagline", s.h1, id, P);
  b.scalar("tagline", s.ogTitle, id, W);
  b.scalar("description", s.metaDescription ?? s.ogDescription, id, P);
  b.scalar("description", s.heroText, id, W);

  b.tiers(s.plans.map(({ features: _, ...tier }) => tier), id, P);
  for (const plan of s.plans) b.list("features", plan.features, id, P, plan.name);

  if (s.themeColor) b.list("brandColors", [s.themeColor.toLowerCase()], id, P);
  b.list("brandColors", s.cssColors, id, W);
  b.list("socialProof", s.quotes.map((q) => `“${q}”`), id, P);
  b.list("brandVoice", findBrandVoice([s.h1, s.heroText, ...s.sections.map((x) => x.heading)].join(" "), `${s.h1 ?? ""} ${s.heroText ?? ""}`), id, P);

  fromSections(b, s.sections, id);
}

function brandInTitle(title: string | undefined, origin: string): string | undefined {
  if (!URL.canParse(origin)) return undefined;
  const { host, pathname } = new URL(origin);
  if (!/^\/(?:[a-z]{2}(?:[-_][a-z]{2})?\/?)?$/i.test(pathname)) return undefined;
  const plain = (t: string) => t.toLowerCase().replace(/[^a-z0-9]/g, "");
  const labels = host.split(".").slice(0, -1).map(plain);
  return title?.split(/\s*[|–—:·]\s*|\s-\s/).map((t) => t.trim()).find((t) => plain(t).length > 1 && labels.includes(plain(t)));
}

function fromSections(b: FactBuilder, sections: Section[], id: string) {
  const { prominent: P, weak: W } = CONFIDENCE;
  let sawFeatureSection = false;
  for (const sec of sections) {
    if (CHROME_HEADING.test(sec.heading) && wordCount(sec.heading) <= 6) continue;
    const items = sec.items.filter((i) => wordCount(i) >= 2 && wordCount(i) <= 20);
    // A long sentence that happens to say "everything you need" heads whatever comes next.
    if (FEATURE_HEADING.test(sec.heading) && wordCount(sec.heading) <= 12) {
      const features = items.filter(isFeature);
      if (features.length) sawFeatureSection = true;
      b.list("features", features, id, P);
    }
    if (USECASE_HEADING.test(sec.heading)) b.list("useCases", items.filter((i) => !PAGE_CHROME.test(i)), id, P);
    if (AUDIENCE_HEADING.test(sec.heading)) {
      // Under "Built for life" the items are features; only a list under "Who it's for" or a bare "Built for" is taken at its word.
      const stated = /^who |\bfor\s*(?::|…|\.{3})?$/i.test(sec.heading.trim());
      b.list("audience", items.filter((i) => wordCount(i) <= 8 && (stated || ROLE_WORDS.test(i))), id, P);
    }
    if (PROBLEM_HEADING.test(sec.heading)) b.list("problems", [...items, ...sec.paragraphs.filter((p) => wordCount(p) <= 30)], id, P);
  }
  if (!sawFeatureSection) {
    // Fallback: short card titles anywhere on the page usually name features.
    const cards = sections
      .filter((s) => !/pric|plans?\b|faq|question/i.test(s.heading) && !CHROME_HEADING.test(s.heading))
      .flatMap((s) => s.items)
      .filter((i) => wordCount(i) >= 2 && wordCount(i) <= 12 && isFeature(i));
    b.list("features", [...new Set(cards)].slice(0, 12), id, W);
  }
}

function fromText(b: FactBuilder, text: string, id: string, isMetadata: boolean) {
  // Metadata text was already mapped field by field; only pricing/platform cues are still useful.
  const H = CONFIDENCE.heuristic;
  if (!isMetadata) {
    b.list("audience", findAudience(text), id, H);
    b.list("problems", findProblems(text), id, H);
    b.list("benefits", findBenefits(text), id, H);
    b.list("useCases", findUseCases(text), id, H);
    b.list("useCases", findActivities(text), id, H);
    b.list("useCases", findCatalogUses(text), id, H);
    b.list("socialProof", findSocialProof(text), id, H);
    b.list("competitors", findCompetitors(text), id, H);
    b.list("brandVoice", findBrandVoice(text), id, CONFIDENCE.weak);
    const tiers = findPriceTiers(text);
    b.tiers(tiers, id, H);
    b.pricing(inferPricingModel(text, tiers), id, H);
  }
  b.list("platforms", findPlatforms(text), id, isMetadata ? CONFIDENCE.prominent : H);
}

/** Markdown/plain-text documents: treat `#` lines and `Title:` lines as headings. */
export function markdownSections(text: string): Section[] {
  const out: Section[] = [];
  let cur: Section | undefined;
  for (const line of text.split(/\r?\n/)) {
    const h = line.match(/^(#{1,4})\s+(.+)$/) ?? line.match(/^()([A-Z][\w '’&/-]{2,40}):\s*$/);
    if (h) {
      cur = { heading: clean(h[2]!), level: h[1]?.length || 2, items: [], paragraphs: [] };
      out.push(cur);
      continue;
    }
    const li = line.match(/^\s*(?:[-*+•]|\d+[.)])\s+(.+)$/);
    if (cur && li) cur.items.push(clean(li[1]!.replace(/\*\*/g, "")));
    else if (cur && line.trim()) cur.paragraphs.push(clean(line));
  }
  return out;
}

function arr(v: string | string[] | undefined): string[] {
  if (!v) return [];
  if (Array.isArray(v)) return v.map(String);
  return v.split(/\s*[;\n]\s*|\s*,\s*(?=[A-Za-z#])/).filter(Boolean);
}

function arrObj(v: unknown): Record<string, unknown>[] {
  if (!v) return [];
  return (Array.isArray(v) ? v : [v]).filter((x): x is Record<string, unknown> => !!x && typeof x === "object");
}

/** JSON-LD text that may be a string, an array, or {"@value": …} objects. */
function strList(v: unknown): string[] {
  const one = (x: unknown): string | undefined =>
    typeof x === "string" ? x : x && typeof x === "object" ? str((x as Record<string, unknown>)["@value"]) : undefined;
  const items = Array.isArray(v) ? v.map(one) : [one(v)];
  return items.filter((x): x is string => !!x).flatMap((x) => arr(x));
}

function str(v: unknown): string | undefined {
  return typeof v === "string" ? v : undefined;
}

function norm(s: string): string {
  return s.toLowerCase().replace(/[^\p{L}\p{N}#]+/gu, " ").trim();
}
