import { AXIS_NAMES, PERSONALITY_AXES, axisWord } from "../persona/personality.js";
import { ADOPTION, BUDGET_LEVEL, CATEGORY_USAGE, PURCHASE_RHYTHM } from "../persona/scales.js";
import type { Persona, Provenance } from "../persona/schema.js";

/**
 * What a persona report says, in the one order every report uses: the profile, the
 * side-by-side set, the version comparison, the terminal and the saved file all read
 * this. A field added here shows up in all of them. Nothing here knows how it is drawn.
 */
export interface Row {
  /** Unique in the persona. Items of a list share `list` instead and are matched by their text. */
  key: string;
  list?: string;
  label: string;
  text: string;
  detail?: string;
  graphic?: Graphic;
  /** The row makes a claim, so it must show a label or say that it has none. */
  claim?: true;
  provenance?: Provenance;
  evidence?: string[];
  /** Rows that belong to a part of the section share its heading. */
  group?: string;
}

/** The kind of value picks the graphic; no page chooses its own. */
export type Graphic =
  /** 1 to 5: how strong. */
  | { kind: "level"; value: number }
  /** Ordered steps, low end first. `at` is null when the value is unknown. */
  | { kind: "scale"; steps: number; at: number | null; ends: [string, string] }
  /** Two opposite ends with a middle: 0 and 4 are clear, 1 and 3 slight, 2 the middle. */
  | { kind: "balance"; at: 0 | 1 | 2 | 3 | 4; ends: [string, string] }
  /** No order: the main one, and any others that also apply. */
  | { kind: "choice"; main: string; also: string[] };

export const SECTION_TITLES = {
  glance: "At a glance",
  interests: "Interests",
  beliefs: "Consumption beliefs",
  preferences: "Consumption preferences",
  situation: "Buying situation",
  forces: "What moves them",
  spending: "Spending",
  personality: "Personality type",
  about: "About them",
  look: "Look",
} as const;
export type SectionId = keyof typeof SECTION_TITLES;
export const SECTION_IDS = Object.keys(SECTION_TITLES) as SectionId[];

export interface Section {
  id: SectionId;
  title: string;
  note?: string;
  rows: Row[];
  /** Optional facts the inputs did not give, by name. */
  unknown: string[];
  /** The persona was saved before this section existed. */
  absent?: true;
}

export const PROVENANCE_WORDS: Record<Provenance, { word: string; meaning: string }> = {
  stated: { word: "Stated", meaning: "The product inputs say it" },
  inferred: { word: "Inferred", meaning: "Follows from the product inputs" },
  "category-norm": { word: "Category norm", meaning: "Typical of this kind of product" },
  hypothesis: { word: "Hypothesis", meaning: "A guess to check with real customers" },
};
export const NO_LABEL = "No label";
export const ABSENT = "Saved before this section existed. Revise the persona to fill it.";
const NOT_SAVED = "Not saved in this version";
export const NOTHING_ON_PAGE = "Nothing on the page";

export const PERSONALITY_NOTE = "Inferred character detail. Not measured, and not a predictor of what this person buys.";

/** The four forces in their fixed places: toward a purchase first, against it second. */
export const FORCES = [
  { list: "push", label: "Pushes away from today" },
  { list: "pull", label: "Draws to the product" },
  { list: "habit", label: "Holds back: habit" },
  { list: "anxiety", label: "Holds back: worry" },
] as const;

const words = (s: string) => s.replace(/-/g, " ");
const upper = (s: string) => s.charAt(0).toUpperCase() + s.slice(1);
/** "Unconflicted" is the research term for the middle; the report says it plainly. */
const STYLE = {
  tightwad: { word: "Tightwad", at: 0 },
  unconflicted: { word: "Neither tightwad nor spendthrift", at: 2 },
  spendthrift: { word: "Spendthrift", at: 4 },
} as const;

type Grounding = { provenance?: Provenance; evidence?: string[] };
const ground = (g: Grounding): Pick<Row, "claim" | "provenance" | "evidence"> => ({
  claim: true,
  ...(g.provenance ? { provenance: g.provenance } : {}),
  ...(g.evidence?.length ? { evidence: g.evidence } : {}),
});

/** Rows for the fields that have a value. */
const rows = (...input: (Row | false | null | undefined)[]): Row[] => input.filter((r): r is Row => !!r && !!r.text);
/** Without a grounding the row is a detail of the claim above it, not a claim of its own. */
const row = (key: string, label: string, text: string | null | undefined, g?: Grounding, extra: Partial<Row> = {}): Row => ({
  key, label, text: text ?? "", ...(g ? ground(g) : {}), ...extra,
});
const listRows = (list: string, label: string, items: readonly string[]): Row[] =>
  items.map((text, i) => row(`${list}.${i}`, label, text, undefined, { list }));
/** A list whose items each carry their own label. */
const claimRows = (list: string, label: string, items: readonly (Grounding & { text: string })[]): Row[] =>
  items.map((c, i) => row(`${list}.${i}`, label, c.text, c, { list }));
/** Names of the facts that are null. */
const missing = (facts: Record<string, unknown>) => Object.keys(facts).filter((k) => facts[k] === null || facts[k] === undefined || facts[k] === "");
/** Strongest first; equals keep the order they were written in. */
const strongest = <T>(items: readonly T[], level: (x: T) => number) => items.map((x, n) => ({ x, n })).sort((a, b) => level(b.x) - level(a.x) || a.n - b.n);

const scale = (steps: readonly string[], value: string, ends: [string, string]): Graphic => {
  const at = steps.indexOf(value);
  return { kind: "scale", steps: steps.length, at: at < 0 ? null : at, ends };
};
const TRI = ["low", "medium", "high"];
/** Schema lists run from the most to the least of a thing in places; a scale always starts low. */
const ADOPTION_UP = [...ADOPTION].reverse();
const RHYTHM_UP = [...PURCHASE_RHYTHM].reverse();
const BUDGET_KNOWN = BUDGET_LEVEL.filter((b) => b !== "unknown");

/** The eight traits. All eight always show, so two reports can be read against each other. */
function glance(p: Persona): Row[] {
  const s = p.segmentation;
  const m = p.spending;
  const none = (key: string, label: string): Row => ({ key, label, text: NOT_SAVED });
  return [
    s ? row("seg.price", "Price outlook", upper(words(s.priceOrientation.value)), s.priceOrientation, { graphic: { kind: "choice", main: upper(words(s.priceOrientation.value)), also: [] } }) : none("seg.price", "Price outlook"),
    m ? row("spend.style", "Spending style", STYLE[m.style.value].word, m.style, { graphic: { kind: "balance", at: STYLE[m.style.value].at, ends: ["Tightwad", "Spendthrift"] } }) : none("spend.style", "Spending style"),
    m ? row("spend.budget", "Budget", upper(m.budget.level), m.budget, { detail: m.budget.note, graphic: scale(BUDGET_KNOWN, m.budget.level, ["Tight", "Ample"]) }) : none("spend.budget", "Budget"),
    m ? row("spend.rhythm", "Buying rhythm", upper(m.rhythm.value), m.rhythm, { graphic: scale(RHYTHM_UP, m.rhythm.value, ["One-off", "Routine"]) }) : none("spend.rhythm", "Buying rhythm"),
    s ? row("seg.usage", "Category use", upper(s.categoryUsage.value), s.categoryUsage, { graphic: scale(CATEGORY_USAGE, s.categoryUsage.value, ["Light", "Heavy"]) }) : none("seg.usage", "Category use"),
    s ? row("seg.adoption", "Adoption", upper(words(s.adoption.value)), s.adoption, { graphic: scale(ADOPTION_UP, s.adoption.value, ["Laggard", "Innovator"]) }) : none("seg.adoption", "Adoption"),
    s ? row("seg.involvement", "Involvement", upper(s.involvement.value), s.involvement, { graphic: scale(TRI, s.involvement.value, ["Low", "High"]) }) : none("seg.involvement", "Involvement"),
    s ? row("seg.risk", "Main risk", upper([s.risk.value.dominant, ...s.risk.value.also].join(", ")), s.risk, { graphic: { kind: "choice", main: upper(s.risk.value.dominant), also: s.risk.value.also.map(upper) } }) : none("seg.risk", "Main risk"),
  ];
}

/** The ten sections, always all ten and always in this order. */
export function personaSections(p: Persona): Section[] {
  const s = p.segmentation;
  const m = p.spending;
  const t = p.personality;
  const pref = p.consumption.preferences;
  const d = p.demographics;
  const a = p.avatar;
  const section = (id: SectionId, r: Row[], extra: Partial<Section> = {}): Section => ({ id, title: SECTION_TITLES[id], rows: r, unknown: [], ...extra });
  const absent = (id: SectionId) => section(id, [], { absent: true });

  const b = s?.b2b;
  const work = { group: "Buying at work" };
  const at = s?.situation;
  const h = m?.purchaseHistory;
  const on = [...a.accessories.filter((x) => x !== "none"), ...(a.prop.kind === "none" ? [] : [a.prop.kind])];

  return [
    s || m ? section("glance", glance(p)) : absent("glance"),

    section("interests", strongest(p.interests, (i) => i.intensity).map(({ x: i, n }) =>
      row(`interests.${n}`, "", i.topic, i, { list: "interests", detail: i.why, graphic: { kind: "level", value: i.intensity } }))),

    section("beliefs", strongest(p.consumption.beliefs, (x) => x.strength).map(({ x, n }) =>
      row(`beliefs.${n}`, "", x.statement, x, { list: "beliefs", graphic: { kind: "level", value: x.strength } }))),

    section("preferences", rows(
      row("pref.pricing", "Pricing", pref.pricing.text, pref.pricing),
      row("pref.pay", "Will pay", pref.willingnessToPay.text, pref.willingnessToPay),
      ...claimRows("drivers", "Decides on", pref.decisionDrivers),
      ...claimRows("breakers", "Deal-breakers", pref.dealBreakers),
      ...claimRows("trust", "Trusts", pref.trustSignals),
      ...claimRows("channels", "Channels", pref.channels),
      row("pref.research", "Research", pref.researchStyle.text, pref.researchStyle),
      ...claimRows("brand", "Brand values", pref.brandValues),
    )),

    s && at
      ? section("situation", rows(
          row("sit.trigger", "Why now", at.trigger, at),
          row("sit.when", "When", at.when),
          row("sit.where", "Where", at.where),
          row("sit.with", "With whom", at.withWhom),
          row("sit.today", "Uses today", at.currentAlternative),
          row("sit.job", "Job", upper(`${s.job.verb} ${s.job.object} ${s.job.context}`), s.job, { graphic: { kind: "choice", main: upper(s.job.dimension), also: [] } }),
          ...s.outcomes.map((o, n) => row(`outcomes.${n}`, "Wants", upper(`${o.direction} ${o.metric} ${o.object}`), o, { list: "outcomes", ...(o.addressedBy ? { detail: `Answered by ${o.addressedBy}` } : {}) })),
          ...(s.valueEmphasis ?? []).map((v, n) => row(`values.${n}`, "Value", upper(words(v.value)), v, { list: "values", detail: `${v.attribute}: ${v.consequence}` })),
          ...(b
            ? [
                row("b2b.role", "Role", upper(b.role), b, work),
                row("b2b.class", "Purchase", upper(words(b.buyClass)), undefined, work),
                row("b2b.group", "Who decides", upper(words(b.buyingGroup)), undefined, work),
                ...listRows("criteria", "Criteria", b.decisionCriteria).map((r) => ({ ...r, ...work })),
                row("b2b.career", "Career risk", upper(b.careerRisk), undefined, { ...work, graphic: scale(TRI, b.careerRisk, ["Low", "High"]) }),
                row("b2b.vendor", "Vendor today", b.existingVendor, undefined, work),
                ...listRows("systems", "Must work with", b.mustWorkWith ?? []).map((r) => ({ ...r, ...work })),
                row("b2b.size", "Company size", b.companySize, undefined, work),
              ]
            : []),
        ), {
          unknown: missing({ when: at.when, where: at.where, "with whom": at.withWhom, ...(b ? { "vendor today": b.existingVendor, "company size": b.companySize } : {}) }),
        })
      : absent("situation"),

    s
      ? section("forces", FORCES.flatMap((f) => listRows(f.list, f.label, s.forces[f.list])), { note: "Read from the product's own copy, so these are the seller's claims." })
      : absent("forces"),

    m && h
      ? section("spending", rows(
          row("spend.before", "Bought before", h.boughtBefore, h),
          row("spend.usual", "Usual price", h.usualPrice),
          row("spend.often", "How often", h.howOften),
          row("spend.last", "Last bought", h.lastBought),
          row("spend.cost", "Cost", upper(m.budget.cost)),
          ...m.whatWouldChangeIt.map((c, n) => row(`changes.${n}`, "Would change it", c.change, c, { list: "changes", graphic: { kind: "choice", main: upper(c.lever), also: [] } })),
        ), {
          note: "Assumptions to check with real customers. A product page shows neither income nor past purchases.",
          unknown: missing({ "usual price": h.usualPrice, "how often": h.howOften, "last bought": h.lastBought }),
        })
      : absent("spending"),

    t
      ? section("personality", rows(
          row("type", "Type", `${t.type} (${t.name})`, t),
          ...AXIS_NAMES.map((x) => {
            const [left, right] = Object.keys(PERSONALITY_AXES[x]) as [string, string];
            const clear = t[x].lean === "clear";
            return row(`type.${x}`, upper(x), `${upper(axisWord(x, t[x].letter))}, ${t[x].lean} lean`, undefined, {
              detail: t[x].reason,
              graphic: { kind: "balance", at: t[x].letter === left ? (clear ? 0 : 1) : clear ? 4 : 3, ends: [upper(axisWord(x, left)), upper(axisWord(x, right))] },
            });
          }),
        ), { note: PERSONALITY_NOTE })
      : absent("personality"),

    section("about", rows(
      row("about.age", "Age", d.ageRange, d),
      row("about.job", "Occupation", d.occupation, d),
      row("about.stage", "Life stage", d.lifeStage, d),
      row("about.setting", "Setting", d.setting, d),
      row("about.claimed", "Seller's audience", p.claimedAudience),
      ...claimRows("goals", "Goals", p.goals),
      ...claimRows("frustrations", "Frustrations", p.frustrations),
    ), { unknown: missing({ age: d.ageRange, occupation: d.occupation, "life stage": d.lifeStage, setting: d.setting }) }),

    section("look", rows(
      row("look.why", "Why this look", a.rationale),
      row("look.top", "Wears", upper(`${a.outfit.pattern === "plain" ? "" : `${a.outfit.pattern} `}${words(a.outfit.top)}`)),
      row("look.with", "With", upper(on.map(words).join(", "))),
      row("look.pose", "Pose", upper(`${words(a.pose)}, ${a.expression}`)),
    ), { note: "The clothes, pose and colours follow the situation and the brand. Name, skin, hair, body and any assistive device are drawn at random and say nothing about who buys." }),
  ];
}

/**
 * The rows a set shows per section, so every comparison lines up. `max` keeps the first
 * few of a list and the page says how many more there are.
 */
export const SET_ROWS: { section: SectionId; label: string; keys?: string[]; list?: string; max?: number }[] = [
  ...["seg.price:Price outlook", "spend.style:Spending style", "spend.budget:Budget", "spend.rhythm:Buying rhythm", "seg.usage:Category use", "seg.adoption:Adoption", "seg.involvement:Involvement", "seg.risk:Main risk"].map((x) => {
    const [key, label] = x.split(":") as [string, string];
    return { section: "glance" as const, label, keys: [key] };
  }),
  { section: "interests", label: "Strongest", list: "interests", max: 3 },
  { section: "beliefs", label: "Strongest", list: "beliefs", max: 3 },
  { section: "preferences", label: "Decides on", list: "drivers", max: 3 },
  { section: "preferences", label: "Deal-breakers", list: "breakers", max: 3 },
  { section: "situation", label: "Why now", keys: ["sit.trigger"] },
  { section: "situation", label: "Uses today", keys: ["sit.today"] },
  { section: "forces", label: "First draw", list: "pull", max: 1 },
  { section: "forces", label: "First worry", list: "anxiety", max: 1 },
  { section: "spending", label: "Bought before", keys: ["spend.before"] },
  { section: "personality", label: "Type", keys: ["type"] },
  { section: "personality", label: "Leans", keys: AXIS_NAMES.map((a) => `type.${a}`) },
  { section: "about", label: "Goals", list: "goals", max: 3 },
];

export const allRows = (p: Persona): Row[] => personaSections(p).flatMap((s) => s.rows);

export interface Backing {
  counts: { provenance: Provenance; n: number }[];
  total: number;
  /** Names of the claims that carry no label. */
  unlabelled: string[];
}

/** How well a persona is backed. Every report shows these numbers, so no view counts for itself. */
export function backing(p: Persona): Backing {
  // Age, occupation and the rest share one label that says little about the persona, so they stay out.
  const claims = personaSections(p).flatMap((s) => s.rows.filter((r) => r.claim && !r.key.startsWith("about.")).map((r) => ({ r, name: r.label || s.title })));
  const counts = (Object.keys(PROVENANCE_WORDS) as Provenance[]).map((provenance) => ({ provenance, n: claims.filter((c) => c.r.provenance === provenance).length }));
  return {
    counts,
    total: counts.reduce((sum, c) => sum + c.n, 0),
    unlabelled: [...new Set(claims.filter((c) => !c.r.provenance).map((c) => c.name))],
  };
}

/**
 * The label most claims of a section carry, when there is a clear one. The heading then says it
 * once and those rows show the dot alone, so the rows that differ stand out. The buying
 * situation always spells its labels out: it is the part most easily taken for fact.
 */
export function usual(s: Section): { provenance: Provenance; n: number; of: number } | null {
  if (s.absent || s.id === "glance" || s.id === "forces" || s.id === "situation") return null;
  const counts = new Map<Provenance, number>();
  for (const r of s.rows) if (r.claim && r.provenance) counts.set(r.provenance, (counts.get(r.provenance) ?? 0) + 1);
  const of = [...counts.values()].reduce((a, b) => a + b, 0);
  const [provenance, n] = [...counts].sort((a, b) => b[1] - a[1])[0] ?? [];
  return provenance && n !== undefined && of >= 3 && n * 2 > of ? { provenance, n, of } : null;
}
