import { AXIS_NAMES, axisWord } from "../persona/personality.js";
import type { Persona, Provenance } from "../persona/schema.js";

/**
 * One description of a persona for every page: the profile, the side-by-side set and the
 * version comparison all draw these sections, so a field added here shows up in all three.
 */
export interface Row {
  /** Unique in the persona. Items of a list share `list` instead and are matched by their text. */
  key: string;
  list?: string;
  label: string;
  text: string;
  detail?: string;
  /** 1 to 5. */
  level?: number;
  provenance?: Provenance;
  evidence?: string[];
}
export interface Section {
  id: string;
  title: string;
  note?: string;
  rows: Row[];
}

export const PROVENANCE_WORDS: Record<Provenance, { word: string; meaning: string }> = {
  stated: { word: "Stated", meaning: "The product inputs say it" },
  inferred: { word: "Inferred", meaning: "Follows from the product inputs" },
  "category-norm": { word: "Category norm", meaning: "Typical of this kind of product" },
  hypothesis: { word: "Hypothesis", meaning: "A guess to check with real customers" },
};

export const PERSONALITY_NOTE = "Inferred character detail. Not measured, and not a predictor of what this person buys.";

const words = (s: string) => s.replace(/-/g, " ");
/** "Unconflicted" is the research term for the middle; the page says it plainly. */
const STYLE = { tightwad: "Tightwad", unconflicted: "Neither tightwad nor spendthrift", spendthrift: "Spendthrift" };
const upper = (s: string) => s.charAt(0).toUpperCase() + s.slice(1);
type Grounding = { provenance?: Provenance; evidence?: string[] };
const ground = (g: Grounding): Pick<Row, "provenance" | "evidence"> => ({
  ...(g.provenance ? { provenance: g.provenance } : {}),
  ...(g.evidence?.length ? { evidence: g.evidence } : {}),
});

/** Rows for the fields that have a value; a null field is unknown and is left out. */
function rows(...input: (Row | false | null | undefined)[]): Row[] {
  return input.filter((r): r is Row => !!r && !!r.text);
}
const row = (key: string, label: string, text: string | null | undefined, g: Grounding = {}, extra: Partial<Row> = {}): Row => ({
  key, label, text: text ?? "", ...ground(g), ...extra,
});
const listRows = (list: string, label: string, items: readonly string[]): Row[] =>
  items.map((text, i) => ({ key: `${list}.${i}`, list, label, text }));

export function personaSections(p: Persona): Section[] {
  const s = p.segmentation;
  const m = p.spending;
  const t = p.personality;
  const pref = p.consumption.preferences;
  const d = p.demographics;

  const out: Section[] = [
    {
      id: "interests",
      title: "Interests",
      rows: p.interests.map((i, n) => ({ key: `interests.${n}`, list: "interests", label: "", text: i.topic, detail: i.why, level: i.intensity, ...ground(i) })),
    },
    {
      id: "beliefs",
      title: "Consumption beliefs",
      rows: p.consumption.beliefs.map((b, n) => ({ key: `beliefs.${n}`, list: "beliefs", label: "", text: b.statement, level: b.strength, ...ground(b) })),
    },
    {
      id: "preferences",
      title: "Consumption preferences",
      rows: rows(
        row("pref.pricing", "Pricing", pref.pricing),
        row("pref.pay", "Will pay", pref.willingnessToPay),
        row("pref.channels", "Channels", pref.channels.join(", ")),
        row("pref.drivers", "Decides on", pref.decisionDrivers.join(", ")),
        row("pref.breakers", "Deal-breakers", pref.dealBreakers.join(", ")),
        row("pref.trust", "Trusts", pref.trustSignals.join(", ")),
        row("pref.research", "Research", pref.researchStyle),
        row("pref.brand", "Brand values", pref.brandValues.join(", ")),
      ),
    },
  ];

  if (s) {
    out.push({
      id: "situation",
      title: "Buying situation",
      rows: rows(
        row("sit.trigger", "Why now", s.situation.trigger, s.situation),
        row("sit.when", "When", s.situation.when),
        row("sit.where", "Where", s.situation.where),
        row("sit.with", "With whom", s.situation.withWhom),
        row("sit.today", "Uses today", s.situation.currentAlternative),
        row("sit.job", "Job", upper(`${s.job.verb} ${s.job.object} ${s.job.context}`), s.job, { detail: `${upper(s.job.dimension)} job` }),
        ...s.outcomes.map((o, n) => row(`outcomes.${n}`, "Wants", upper(`${o.direction} ${o.metric} ${o.object}`), o, { list: "outcomes", ...(o.addressedBy ? { detail: `Answered by ${o.addressedBy}` } : {}) })),
        row("seg.price", "Price outlook", upper(words(s.priceOrientation.value)), s.priceOrientation),
        row("seg.adoption", "Adoption", upper(words(s.adoption.value)), s.adoption),
        row("seg.usage", "Category use", upper(s.categoryUsage.value), s.categoryUsage),
        row("seg.involvement", "Involvement", upper(s.involvement.value), s.involvement),
        row("seg.risk", "Main risk", upper([s.risk.value.dominant, ...s.risk.value.also].join(", ")), s.risk),
        ...(s.valueEmphasis ?? []).map((v, n) => row(`values.${n}`, "Value", upper(words(v.value)), v, { list: "values", detail: `${v.attribute}: ${v.consequence}` })),
      ),
    });
    const f = s.forces;
    out.push({
      id: "forces",
      title: "What the seller says moves them",
      note: "Read from the product's own copy, so these are the seller's claims.",
      rows: [
        ...listRows("push", "Pushes away", f.push),
        ...listRows("pull", "Draws in", f.pull),
        ...listRows("anxiety", "Worries", f.anxiety),
        ...listRows("habit", "Holds back", f.habit),
      ],
    });
    const b = s.b2b;
    if (b) {
      out.push({
        id: "b2b",
        title: "Buying at work",
        rows: rows(
          row("b2b.role", "Role", upper(b.role), b),
          row("b2b.class", "Purchase", upper(words(b.buyClass))),
          row("b2b.group", "Who decides", upper(words(b.buyingGroup))),
          row("b2b.criteria", "Criteria", b.decisionCriteria.join(", ")),
          row("b2b.career", "Career risk", upper(b.careerRisk)),
          row("b2b.vendor", "Vendor today", b.existingVendor),
          row("b2b.systems", "Must work with", b.mustWorkWith?.join(", ")),
          row("b2b.size", "Company size", b.companySize),
        ),
      });
    }
  }

  if (m) {
    const h = m.purchaseHistory;
    out.push({
      id: "spending",
      title: "Spending",
      note: "Assumptions to check with real customers. A product page shows neither income nor past purchases.",
      rows: rows(
        row("spend.before", "Bought before", h.boughtBefore, h),
        row("spend.usual", "Usual price", h.usualPrice),
        row("spend.often", "How often", h.howOften),
        row("spend.last", "Last bought", h.lastBought),
        row("spend.budget", "Budget", upper(m.budget.level), m.budget, { detail: m.budget.note }),
        row("spend.cost", "Cost", m.budget.cost === "unknown" ? "Unknown" : upper(m.budget.cost)),
        row("spend.rhythm", "Buying rhythm", upper(m.rhythm.value), m.rhythm),
        row("spend.style", "Spending style", STYLE[m.style.value], m.style),
        ...m.whatWouldChangeIt.map((c, n) => row(`changes.${n}`, "Would change it", c.change, c, { list: "changes", detail: upper(c.lever) })),
      ),
    });
  }

  if (t) {
    out.push({
      id: "personality",
      title: "Personality type",
      note: PERSONALITY_NOTE,
      rows: rows(
        row("type", "Type", `${t.type} (${t.name})`, t),
        ...AXIS_NAMES.map((a) => row(`type.${a}`, upper(a), `${upper(axisWord(a, t[a].letter))}, ${t[a].lean} lean`, {}, { detail: t[a].reason })),
      ),
    });
  }

  out.push({
    id: "about",
    title: "About them",
    rows: rows(
      row("about.summary", "Summary", p.summary),
      row("about.age", "Age", d.ageRange, d),
      row("about.job", "Occupation", d.occupation, d),
      row("about.stage", "Life stage", d.lifeStage, d),
      row("about.setting", "Setting", d.setting, d),
      row("about.claimed", "Seller's audience", p.claimedAudience),
      ...listRows("goals", "Goal", p.goals),
      ...listRows("frustrations", "Frustration", p.frustrations),
    ),
  });

  const a = p.avatar;
  const on = [...a.accessories.filter((x) => x !== "none"), ...(a.prop.kind === "none" ? [] : [a.prop.kind])];
  out.push({
    id: "look",
    title: "Look",
    note: "The clothes, pose and colours follow the situation and the brand. Name, skin, hair, body and any assistive device are drawn at random and say nothing about who buys.",
    rows: rows(
      row("look.why", "Why this look", a.rationale),
      row("look.top", "Wears", upper(`${a.outfit.pattern === "plain" ? "" : `${a.outfit.pattern} `}${words(a.outfit.top)}`)),
      row("look.with", "With", upper(on.map(words).join(", "))),
      row("look.pose", "Pose", upper(`${words(a.pose)}, ${a.expression}`)),
    ),
  });
  return out.filter((x) => x.rows.length);
}

/** Headline fields for the side-by-side view of a set: where personas are meant to differ. */
export const SET_KEYS = [
  "sit.trigger", "sit.today", "seg.price", "seg.adoption", "seg.usage", "spend.before", "spend.budget", "spend.rhythm", "spend.style", "type",
];

export const allRows = (p: Persona): Row[] => personaSections(p).flatMap((s) => s.rows);

/** How well a persona is backed: claims per label. */
export function provenanceCounts(p: Persona): { provenance: Provenance; n: number }[] {
  const seen = allRows(p).filter((r) => r.provenance && !r.key.startsWith("about."));
  return (Object.keys(PROVENANCE_WORDS) as Provenance[]).map((provenance) => ({ provenance, n: seen.filter((r) => r.provenance === provenance).length }));
}
