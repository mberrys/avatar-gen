import { factsForPrompt } from "../preflight/index.js";
import type { ProductFacts } from "../types.js";
import type { FrameOutput, PersonaOutput, Provenance } from "./schema.js";

/**
 * Checks a persona's content beyond its shape. Errors send the answer back for the one
 * repair call; warnings are saved with the version and shown beside it.
 *
 * The rules come from the persona segmentation report: identity must not leak into
 * behavioural fields, every claim must cite a real fact, and a few combinations the
 * research rules out (opposed Schwartz values, a B2B layer with no B2B signal) are flagged.
 */

export interface CheckResult {
  errors: string[];
  warnings: string[];
}

/**
 * Words that tie behaviour to identity. A word is allowed where the product facts themselves
 * use it (e.g. a modest-fashion brand whose stated audience names a faith).
 *
 * HARD terms fail the answer (one repair call): pronouns, generation labels and phrases that
 * only ever describe a person's identity or appearance. SOFT terms only warn: they are
 * identity words in some sentences and ordinary words in others ("one-man consultancy",
 * "Asian markets", "candy cane", "Christian Louboutin"), and a false failure costs a paid call.
 */
export const HARD_TERMS: Record<string, string[]> = {
  generation: [
    "gen z", "gen-z", "genz", "zoomer", "zoomers", "millennial", "millennials", "boomer", "boomers",
    "gen x", "gen alpha", "generation x", "generation y", "generation z",
  ],
  pronoun: ["she", "he", "her", "hers", "him", "his", "herself", "himself"],
  ethnicity: ["african american", "black people", "white people", "caucasian", "hispanic", "latinx", "ethnicity"],
  religion: ["muslim", "jewish", "sikh", "buddhist"],
  gender: ["non-binary", "nonbinary", "transgender"],
  disability: ["wheelchair", "hearing aid", "hearing aids", "prosthetic", "visually impaired", "disabled", "disability"],
  appearance: [
    "hijab", "turban", "kippah", "headwrap", "head covering", "headscarf", "skin tone", "skin color", "skin colour",
    "complexion", "cornrows", "dreadlocks",
  ],
};
export const SOFT_TERMS: Record<string, string[]> = {
  ethnicity: ["asian", "latino", "latina", "ethnic", "racial"],
  religion: ["christian", "hindu", "religious", "church", "mosque", "synagogue", "halal", "kosher"],
  gender: [
    "woman", "women", "man", "men", "female", "male", "girl", "girls", "boy", "boys", "guy", "guys", "lady",
    "ladies", "gentleman", "mother", "father", "mom", "mum", "dad", "wife", "husband", "girlfriend", "boyfriend",
    "feminine", "masculine",
  ],
  age: [
    "elderly", "retiree", "retirees", "pensioner", "pensioners", "teen", "teens", "teenager", "teenagers",
    "twentysomething", "thirtysomething", "young people", "older people", "older adults", "seniors",
  ],
  disability: ["deaf", "impaired", "cane", "disabilities"],
  appearance: ["locs", "braids", "afro", "bald", "beard", "bearded", "moustache", "mustache"],
};
/** Everything, for callers that only need the vocabulary. */
export const IDENTITY_TERMS: Record<string, string[]> = Object.fromEntries(
  [...new Set([...Object.keys(HARD_TERMS), ...Object.keys(SOFT_TERMS)])].map((g) => [g, [...(HARD_TERMS[g] ?? []), ...(SOFT_TERMS[g] ?? [])]]),
);

const termRe = (term: string, caseSensitive: boolean) =>
  new RegExp(`(?<![\\p{L}\\p{N}])${term.replace(/[-\s]/g, "[-\\s]?")}(?![\\p{L}\\p{N}])`, caseSensitive ? "u" : "iu");
/** Pronouns match lower case or a capitalised sentence start, never an acronym like HIS or HE. */
const pronounRe = (t: string) => new RegExp(`(?<![\\p{L}\\p{N}])(?:${t}|${t[0]!.toUpperCase()}${t.slice(1)})(?![\\p{L}\\p{N}])`, "u");
const compile = (terms: Record<string, string[]>, hard: boolean) =>
  Object.entries(terms).flatMap(([group, list]) =>
    list.map((t) => ({ group, term: t, hard, re: group === "pronoun" ? pronounRe(t) : termRe(t, false) })),
  );
const TERMS = [...compile(HARD_TERMS, true), ...compile(SOFT_TERMS, false)];

/** Every string in the output with its path. Styling is skipped except its rationale. */
function strings(value: unknown, path: string[] = []): { path: string; text: string }[] {
  if (typeof value === "string") return [{ path: path.join("."), text: value }];
  if (Array.isArray(value)) return value.flatMap((v, i) => strings(v, [...path, String(i)]));
  if (value && typeof value === "object") {
    return Object.entries(value).flatMap(([k, v]) => {
      if (path.length === 0 && k === "styling") return strings((v as { rationale?: unknown }).rationale, ["styling", "rationale"]);
      return strings(v, [...path, k]);
    });
  }
  return [];
}

/**
 * Identity or generation words in the output that the facts (or, for `extraAllowed`, another
 * trusted text) do not themselves use. Hard finds fail the answer; soft ones warn.
 */
export function identityLeaks(output: unknown, facts: ProductFacts, extraAllowed = ""): { hard: string[]; soft: string[] } {
  // Customer notes describe real people ("she said..."), so their words do not lift the ban.
  const { customerEvidence: _notes, ...productFacts } = factsForPrompt(facts);
  const corpus = JSON.stringify(productFacts) + " " + extraAllowed;
  const allowed = new Set(TERMS.filter((t) => t.re.test(corpus)).map((t) => t.term));
  const hard: string[] = [];
  const soft: string[] = [];
  // Evidence is checked too: a word quoted from the facts (or the request) is allowed above,
  // and an invented "category: ..." norm must not carry identity in by the back door.
  for (const { path, text } of strings(output)) {
    for (const t of TERMS) {
      if (allowed.has(t.term)) continue;
      const m = t.re.exec(text);
      if (m) (t.hard ? hard : soft).push(`${path}: "${m[0]}" (${t.group}) is not in the product facts`);
    }
  }
  return { hard, soft };
}

interface Claim {
  path: string;
  provenance?: Provenance;
  evidence: string[];
}

/** Every evidence list in the output, with the provenance it backs. */
function claims(o: PersonaOutput): Claim[] {
  const s = o.segmentation;
  const out: Claim[] = [
    { path: "segmentation.situation", ...s.situation },
    { path: "segmentation.job", ...s.job },
    ...s.outcomes.map((c, i) => ({ path: `segmentation.outcomes.${i}`, ...c })),
    { path: "segmentation.forces", evidence: s.forces.evidence },
    { path: "segmentation.involvement", ...s.involvement },
    { path: "segmentation.risk", ...s.risk },
    { path: "segmentation.priceOrientation", ...s.priceOrientation },
    { path: "segmentation.adoption", ...s.adoption },
    { path: "segmentation.categoryUsage", ...s.categoryUsage },
    ...(s.valueEmphasis ?? []).map((c, i) => ({ path: `segmentation.valueEmphasis.${i}`, ...c })),
    ...(s.b2b ? [{ path: "segmentation.b2b", ...s.b2b }] : []),
    { path: "spending.purchaseHistory", ...o.spending.purchaseHistory },
    { path: "spending.rhythm", ...o.spending.rhythm },
    { path: "spending.budget", ...o.spending.budget },
    { path: "spending.style", ...o.spending.style },
    ...o.spending.whatWouldChangeIt.map((c, i) => ({ path: `spending.whatWouldChangeIt.${i}`, ...c })),
    { path: "demographics", ...o.demographics },
    ...o.goals.map((c, i) => ({ path: `goals.${i}`, ...c })),
    ...o.frustrations.map((c, i) => ({ path: `frustrations.${i}`, ...c })),
    ...o.interests.map((c, i) => ({ path: `interests.${i}`, ...c })),
    ...o.consumption.beliefs.map((c, i) => ({ path: `consumption.beliefs.${i}`, ...c })),
    ...Object.entries(o.consumption.preferences).flatMap(([k, v]) =>
      Array.isArray(v) ? v.map((c, i) => ({ path: `consumption.preferences.${k}.${i}`, ...c })) : [{ path: `consumption.preferences.${k}`, ...v }],
    ),
    { path: "personality", provenance: "hypothesis", evidence: o.personality.evidence },
  ];
  return out;
}

/**
 * How long each text should be, in words, so that reports read alike. Set near the longer end of
 * 34 saved On personas; a belief ran from 8 to 30 words there and a summary from 48 to 150. The prompt states
 * them, and a text well over is kept whole and noted, never cut.
 */
export const LENGTHS = { summary: 90, belief: 20, "goal or frustration": 15, "single preference": 30, "listed preference": 8 };
/** Models count words loosely, so only a text this far over its target is worth a note. */
const LENGTH_SLACK = 1.25;

function longTexts(o: PersonaOutput): string[] {
  const { preferences, beliefs } = o.consumption;
  const texts: [keyof typeof LENGTHS, string, string][] = [
    ["summary", "summary", o.summary],
    ...beliefs.map((b, i): [keyof typeof LENGTHS, string, string] => ["belief", `consumption.beliefs.${i}`, b.statement]),
    ...(["goals", "frustrations"] as const).flatMap((k) => o[k].map((c, i): [keyof typeof LENGTHS, string, string] => ["goal or frustration", `${k}.${i}`, c.text])),
    ...Object.entries(preferences).flatMap(([k, v]): [keyof typeof LENGTHS, string, string][] =>
      Array.isArray(v) ? v.map((c, i) => ["listed preference", `consumption.preferences.${k}.${i}`, c.text]) : [["single preference", `consumption.preferences.${k}`, v.text]],
    ),
  ];
  return texts.flatMap(([kind, path, text]) => {
    const n = text.trim().split(/\s+/).length;
    return n > LENGTHS[kind] * LENGTH_SLACK ? [`${path} (${n} words, target ${LENGTHS[kind]})`] : [];
  });
}

const words = (s: string) => new Set(s.toLowerCase().match(/[\p{L}\p{N}]{4,}/gu) ?? []);

/** Opposite poles of Schwartz's circle; a persona should not emphasise both. */
const OPPOSED: [string[], string[]][] = [
  [["self-direction", "stimulation"], ["security", "conformity", "tradition"]],
  [["achievement", "power"], ["universalism", "benevolence"]],
];

/** Talk about how the persona was built (the set plan, the facts, the labels) rather than about the person. */
const PLANNING_TALK =
  /\b(?:the|this|planning|contrast)[\s-]cell(?:['\u2019]s)?\b(?!\s+phone)|\bplanning[\s-](?:choice|hypothes[ie]s)|\bthe facts\b|\b(?:product|supplied|audience|performance) facts?\b|\blabell?ed\s+(?:as\s+)?(?:an?\s+)?["'\u201c]?hypothes[ie]s/iu;

const B2B_SIGNAL = /\b(team|teams|seat|seats|per user|workspace|enterprise|soc ?2|sso|saml|compliance|contact sales|organi[sz]ation|admin)\b/i;

export interface CheckOptions {
  /** The team's request for this call. */
  request?: string;
  /** Earlier requests this persona was made under (revise): their "request:" evidence stays valid. */
  priorRequests?: string[];
  /** Built for a contrast cell: "cell: ..." evidence is valid, as a hypothesis. */
  cell?: boolean;
  /** A name the output must not mention (the persona's drawn or stored name). */
  forbiddenName?: string;
}

const norm = (k: string) => k.toLowerCase().replace(/[\s_-]/g, "");
/** "useCases: x", "use cases: x", "priceTiers[1]: x", "priceTiers.Team: x" all name the useCases/priceTiers key. */
const EVIDENCE_RE = /^\s*([A-Za-z][A-Za-z _-]*?)(?:\[\d+\]|\.[\w$-]+)*\s*:(.*)$/s;

/** Whether evidence cites one of `keys`, and that key holds something for this run. */
export function citesAny(evidence: string[], keys: string[], facts: ProductFacts, hasRequest: boolean): boolean {
  const pf = factsForPrompt(facts) as Record<string, unknown>;
  const usable = new Set(keys.filter((k) => (k === "request" ? hasRequest : Array.isArray(pf[k]) ? (pf[k] as unknown[]).length > 0 : !!pf[k])).map(norm));
  return evidence.some((e) => usable.has(norm(EVIDENCE_RE.exec(e)?.[1] ?? "-")));
}

/** A four-letter type code. Case matters: these are never ordinary words in capitals. */
const TYPE_CODE = /(?<![\p{L}\p{N}])[IE][NS][TF][JP](?![\p{L}\p{N}])/gu;
const TYPE_WORD = /(?<![\p{L}])(?:introvert|extrovert|extravert)(?:s|ed)?(?![\p{L}])/iu;
/** The same two shapes extraction reads as a price: "$49.50" and "49.50 USD". */
const PRICE = /[$€£¥]\s?\d[\d,]*(?:\.\d+)?|(?<![\d.,$€£¥])\d[\d,]*(?:\.\d+)?\s?(?:USD|EUR|GBP)\b/g;
const CURRENCY: Record<string, string> = { USD: "$", EUR: "€", GBP: "£" };
const amount = (p: string) => p.replace(/[^\d.]/g, "").replace(/(\.\d*?)0+$/, "$1").replace(/\.$/, "");
/** Currency and amount in one form, so "$49", "$49.00" and "49 USD" match and "€49" does not. */
const priceKey = (p: string) => `${/[$€£¥]/.exec(p)?.[0] ?? CURRENCY[/[A-Z]{3}/.exec(p)?.[0] ?? ""] ?? ""}${amount(p)}`;

/** A tier can exist without an amount ("Contact sales"). */
export const statesAmount = (facts: ProductFacts) => facts.priceTiers.some((t) => /\d/.test(t.value.price));

/** Evidence lines grouped, so one systematic mistake is one repair instruction, not 25. */
function evidenceKeyErrors(bad: { path: string; e: string }[], keys: string[]): string[] {
  if (!bad.length) return [];
  const sample = bad.slice(0, 6).map((b) => `${b.path}: "${b.e.slice(0, 60)}"`).join("; ");
  return [
    `evidence must start with one of these keys: ${keys.join(", ")}. Wrong in ${bad.length} place(s), e.g. ${sample}. Fix every evidence item, not only these.`,
  ];
}

/** Letters and digits only, so a quoted fact matches however it was spaced or cut. */
const plain = (s: string) => s.toLowerCase().replace(/[^\p{L}\p{N}]+/gu, "");

/** The products the job and outcomes are built on; a fact shared by several counts for one they have in common. */
function productsBehind(o: PersonaOutput, facts: ProductFacts): string[] {
  const about = [facts.features, facts.benefits, facts.useCases, facts.problems].flat().filter((f) => f.products);
  const cited = [o.segmentation.job, ...o.segmentation.outcomes].flatMap((c) => c.evidence).flatMap((e) => {
    const quote = plain((EVIDENCE_RE.exec(e)?.[2] ?? "").replace(/\s*\[[^\]]*\]\s*$/, ""));
    const fact = quote.length > 5 && about.find((f) => plain(f.value).startsWith(quote) || quote.startsWith(plain(f.value)));
    return fact ? [fact.products!] : [];
  });
  const all = [...new Set(cited.flat())];
  return all.some((p) => cited.every((c) => c.includes(p))) ? [] : all;
}

export function checkPersona(o: PersonaOutput, facts: ProductFacts, opts: CheckOptions = {}): CheckResult {
  const errors: string[] = [];
  const warnings: string[] = [];
  const pf = factsForPrompt(facts) as Record<string, unknown>;
  const present = (v: unknown) => v !== undefined && v !== null && !(Array.isArray(v) && v.length === 0) && v !== "";
  // Every key the model was shown is citable; an empty one gets a warning, not a failure.
  const keyList = [...Object.keys(pf), ...(opts.request || opts.priorRequests?.length ? ["request"] : []), ...(opts.cell ? ["cell"] : [])];
  const keys = new Map(keyList.map((k) => [norm(k), k]));
  const requestText = [opts.request, ...(opts.priorRequests ?? [])].filter(Boolean).join(" ");
  const valueWords = (k: string) => words(k === "request" ? requestText : JSON.stringify(pf[k] ?? ""));

  const leaks = identityLeaks(o, facts, requestText);
  errors.push(...leaks.hard);
  warnings.push(...leaks.soft);
  if (opts.forbiddenName) {
    const parts = opts.forbiddenName.split(/\s+/).filter((p) => p.length >= 3);
    for (const { path, text } of strings(o)) {
      const hit = parts.find((p) => new RegExp(`(?<![\\p{L}])${p.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")}(?![\\p{L}])`, "u").test(text));
      if (hit) errors.push(`${path}: mentions the name "${hit}"; refer to the persona as "they"`);
    }
  }

  // A warning, not an error: it reads badly but is not wrong, and a repair call costs money.
  const shown = JSON.stringify(pf).toLowerCase();
  const planning = strings(o).flatMap(({ path, text }) => {
    if (/(?:^|\.)evidence\.\d+$/.test(path)) return [];
    const m = PLANNING_TALK.exec(text);
    return m && !shown.includes(m[0].toLowerCase()) ? [`${path} ("${m[0]}")`] : [];
  });
  if (planning.length) warnings.push(`planning notes in the persona text: ${planning.join(", ")}`);

  const long = longTexts(o);
  if (long.length) warnings.push(`longer than the report's targets: ${long.join(", ")}`);
  // Bars that all look alike tell the reader nothing about what matters most.
  const lists = { interest: o.interests.map((x) => x.intensity), belief: o.consumption.beliefs.map((x) => x.strength) };
  for (const [name, levels] of Object.entries(lists)) {
    if (Math.max(...levels) - Math.min(...levels) < 2) {
      warnings.push(`${name} levels are all ${[...new Set(levels)].sort().join(" or ")}, so they do not show what matters most`);
    }
  }

  const badKeys: { path: string; e: string }[] = [];
  for (const c of claims(o)) {
    for (const e of c.evidence) {
      const m = EVIDENCE_RE.exec(e);
      const key = m && keys.get(norm(m[1]!));
      if (!m || !key) {
        badKeys.push({ path: c.path, e });
        continue;
      }
      if (key !== "category" && key !== "request" && key !== "cell" && !present(pf[key])) {
        warnings.push(`${c.path}: cites "${key}", which is empty in the facts`);
      }
      if ((c.provenance === "stated" || c.provenance === "inferred") && key !== "category" && key !== "cell") {
        const claimWords = words(m[2]!);
        const factWords = valueWords(key);
        if (claimWords.size && ![...claimWords].some((w) => factWords.has(w))) {
          warnings.push(`${c.path}: "${c.provenance}" but "${e}" does not match the ${key} facts`);
        }
      }
    }
    // "stated" means a product fact or the request says it; a category norm or the set plan never does.
    if (c.provenance === "stated" && c.evidence.length && c.evidence.every((e) => /^\s*(category|cell)\s*:/i.test(e))) {
      errors.push(`${c.path}: "stated" needs a product fact or the request as evidence; with only category or cell evidence label it "category-norm" or "hypothesis"`);
    } else if (c.provenance && c.provenance !== "hypothesis" && c.evidence.length && c.evidence.every((e) => /^\s*cell\s*:/i.test(e))) {
      warnings.push(`${c.path}: rests only on the contrast cell, so it should be "hypothesis", not "${c.provenance}"`);
    }
    if (c.provenance === "category-norm" && !c.evidence.some((e) => /^\s*category\s*:/i.test(e))) {
      warnings.push(`${c.path}: "category-norm" should cite "category: ..."`);
    }
  }
  errors.push(...evidenceKeyErrors(badKeys, keyList));

  const mixed = productsBehind(o, facts);
  if (mixed.length > 1) {
    warnings.push(`segmentation: the job and outcomes rest on facts about different products (${mixed.join(", ")}), so this may describe no single purchase`);
  }

  const d = o.demographics;
  if ((d.ageRange ?? d.occupation ?? d.lifeStage ?? d.setting) !== null && d.evidence.length === 0) {
    errors.push("demographics.evidence: cite the facts behind the filled demographic fields");
  }

  const values = (o.segmentation.valueEmphasis ?? []).map((v) => v.value as string);
  for (const [a, b] of OPPOSED) {
    if (values.some((v) => a.includes(v)) && values.some((v) => b.includes(v))) {
      errors.push(`segmentation.valueEmphasis: ${values.join(" and ")} sit on opposite sides of the Schwartz circle`);
    }
  }

  const corpus = JSON.stringify(pf);
  // The personality type is read off the persona; nothing may rest on it in return.
  for (const { path, text } of strings(o)) {
    if (path.startsWith("personality.")) continue;
    const code = (text.match(TYPE_CODE) ?? []).find((c) => !corpus.includes(c));
    if (code) errors.push(`${path}: mentions the personality type "${code}"; no other field may use or cite it`);
    const word = TYPE_WORD.exec(text);
    if (word && !TYPE_WORD.test(corpus)) warnings.push(`${path}: "${word[0]}" is personality wording outside the personality field`);
  }
  const known = new Set((`${corpus} ${requestText}`.match(PRICE) ?? []).map(priceKey));
  // Metadata may give a bare number, which then supports that amount in any currency.
  const bare = new Set(facts.priceTiers.map((t) => t.value.price.trim()).filter((p) => /^[\d.,]+$/.test(p)).map(amount));
  const { purchaseHistory, budget } = o.spending;
  if (budget.level !== "unknown" && budget.evidence.some((e) => /^\s*(?:cell|request)\s*:.*\b(?:tightwad|spendthrift|unconflicted)\b/i.test(e))) {
    warnings.push(`spending.budget: "${budget.level}" is read off the spending style, which says how paying feels, not what they can spend`);
  }
  // With no price to go on, any amount in the preferences is made up too.
  const { pricing, willingnessToPay } = o.consumption.preferences;
  const unpriced = statesAmount(facts)
    ? []
    : ([["consumption.preferences.pricing", pricing.text], ["consumption.preferences.willingnessToPay", willingnessToPay.text]] as const);
  for (const [path, text] of [["spending.purchaseHistory.usualPrice", purchaseHistory.usualPrice ?? ""], ["spending.budget.note", budget.note], ...unpriced] as const) {
    for (const p of text.match(PRICE) ?? []) {
      if (!known.has(priceKey(p)) && !bare.has(amount(p))) warnings.push(`${path}: "${p}" is not a price in the facts`);
    }
  }
  if (o.segmentation.b2b && !B2B_SIGNAL.test(corpus)) {
    warnings.push("segmentation.b2b: the facts show no team, seat, enterprise or compliance signal");
  }
  const onlyFree =
    facts.pricingModel?.value === "free" ||
    (facts.priceTiers.length > 0 && facts.priceTiers.every((t) => /^\s*(\$?0+(\.0+)?|free)\s*$/i.test(t.value.price)));
  if (o.segmentation.priceOrientation.value === "prestige" && onlyFree) {
    warnings.push("segmentation.priceOrientation: \"prestige\" with only a free tier");
  }
  return { errors, warnings };
}

/** The frame's situations feed every persona prompt, so they are checked at the cheap step. */
export function checkFrame(f: FrameOutput, facts: ProductFacts, request?: string): CheckResult {
  const leaks = identityLeaks(f, facts, request ?? "");
  const pf = factsForPrompt(facts) as Record<string, unknown>;
  const keyList = [...Object.keys(pf), ...(request ? ["request"] : [])];
  const keys = new Set(keyList.map(norm));
  const bad = f.situations.flatMap((s, i) =>
    s.evidence.filter((e) => !keys.has(norm(EVIDENCE_RE.exec(e)?.[1] ?? "-"))).map((e) => ({ path: `situations.${i}`, e })),
  );
  return { errors: [...leaks.hard, ...evidenceKeyErrors(bad, keyList)], warnings: leaks.soft };
}
