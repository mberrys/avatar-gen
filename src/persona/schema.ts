import { z } from "zod";
import { PERSONALITY_TYPES, type PersonalityType } from "./personality.js";
import { ADOPTION, BUDGET_LEVEL, CATEGORY_USAGE, PURCHASE_RHYTHM } from "./scales.js";

export { ADOPTION, BUDGET_LEVEL, CATEGORY_USAGE, PURCHASE_RHYTHM };

/**
 * The persona a run produces. Its three parts match the three preflight
 * outputs: interests, consumption beliefs and preferences, and the avatar spec.
 *
 * The avatar spec uses closed lists on purpose: step 3 builds a claymation
 * parts kit from exactly these options, so the model picks parts, it does not
 * invent them.
 */

const Hex = z.string().regex(/^#[0-9a-fA-F]{6}$/, "a #rrggbb colour");
const Level = z.number().int().min(1).max(5);
/** Short pointers to the product facts behind a claim ("audience: solo founders"). */
const Evidence = z.array(z.string().min(1)).min(1).max(4);

/**
 * How a claim is supported. Segmentation research (see the persona segmentation report)
 * shows a landing page carries real signal about buying situations and category norms,
 * and almost none about a person's psychology, so every claim says which it is.
 */
export const PROVENANCE = ["stated", "inferred", "category-norm", "hypothesis"] as const;
export const Provenance = z.enum(PROVENANCE);
export type Provenance = z.infer<typeof Provenance>;
const Tri = z.enum(["low", "medium", "high"]);
const Grounded = { provenance: Provenance, evidence: Evidence };
const graded = <T extends z.ZodType>(value: T) => z.object({ value, ...Grounded });

/** One labelled statement: a goal, a frustration or a preference. */
export const Claim = z.object({ text: z.string().min(2), ...Grounded });
export type Claim = z.infer<typeof Claim>;
/** A claim as stored. Versions before schema 5 saved plain text, which loads without a label: none is made up for it. */
const StoredClaim = z.preprocess(
  (v) => (typeof v === "string" ? { text: v } : v),
  z.object({ text: z.string(), provenance: Provenance.optional(), evidence: Evidence.optional() }),
);

export const Interest = z.object({
  topic: z.string().min(2),
  /** Must say how the interest connects to the job or the buying situation. */
  why: z.string().min(5),
  intensity: Level,
  ...Grounded,
});

export const Belief = z.object({
  statement: z.string().min(5),
  strength: Level,
  ...Grounded,
});

const preferences = <T extends z.ZodType>(claim: T) =>
  z.object({
    pricing: claim,
    /** Relative to the stated price tiers; never an invented number. */
    willingnessToPay: claim,
    channels: z.array(claim).min(1).max(6),
    decisionDrivers: z.array(claim).min(2).max(6),
    dealBreakers: z.array(claim).min(1).max(5),
    trustSignals: z.array(claim).min(1).max(5),
    researchStyle: claim,
    /** The brand's personality as its copy signals it: a property of the product, not the person. */
    brandValues: z.array(claim).min(1).max(5),
  });

export const ConsumptionProfile = z.object({
  beliefs: z.array(Belief).min(3).max(8),
  preferences: preferences(Claim),
});

/* ---------- segmentation: the persona's core, independent of identity ---------- */

/** Perceived-risk components (Jacoby & Kaplan 1972, plus time). */
export const RISKS = ["financial", "performance", "physical", "psychological", "social", "time"] as const;
/** Schwartz's ten basic values. */
export const SCHWARTZ_VALUES = [
  "self-direction", "stimulation", "hedonism", "achievement", "power",
  "security", "conformity", "tradition", "benevolence", "universalism",
] as const;
export const PRICE_ORIENTATION = ["price-conscious", "value-conscious", "deal-prone", "quality-signal", "prestige"] as const;

/** The buying situation (Belk 1975; category entry point "W's"). */
export const BuyingSituation = z.object({
  /** Why now: the moment that sends them looking. */
  trigger: z.string().min(5),
  when: z.string().nullable(),
  where: z.string().nullable(),
  withWhom: z.string().nullable(),
  /** What they use today: "nothing", "a spreadsheet", a competitor. */
  currentAlternative: z.string().min(2),
  ...Grounded,
});

/** Job statement grammar: verb + object + context. */
export const JobStatement = z.object({
  verb: z.string().min(2),
  object: z.string().min(2),
  context: z.string().min(3),
  dimension: z.enum(["functional", "emotional", "social"]),
  ...Grounded,
});

/** Desired outcome: direction + metric + object. Never importance or satisfaction numbers. */
export const DesiredOutcome = z.object({
  direction: z.enum(["minimize", "increase"]),
  metric: z.string().min(3),
  object: z.string().min(3),
  /** The product claim that answers it, as "<fact key>: <claim>", or null. */
  addressedBy: z.string().nullable(),
  ...Grounded,
});

/** Organisational buying: buying-centre role (Webster & Wind 1972) and buy class (Robinson et al. 1967). */
export const B2BLayer = z.object({
  role: z.enum(["initiator", "user", "influencer", "gatekeeper", "decider", "buyer"]),
  buyClass: z.enum(["new-task", "modified-rebuy", "straight-rebuy"]),
  buyingGroup: z.enum(["solo", "small-team", "committee"]),
  decisionCriteria: z.array(z.string()).min(1).max(5),
  careerRisk: Tri,
  /** The vendor they pay today; incumbents tend to keep the business. Null when unknown. */
  existingVendor: z.string().nullable(),
  /** Systems the product must work with to be considered. */
  mustWorkWith: z.array(z.string()).max(5),
  /** As the facts put it, e.g. "Series A-C startup"; null when they do not say. */
  companySize: z.string().nullable(),
  ...Grounded,
});

/** A Schwartz value reached through a means-end ladder: attribute -> consequence -> value. */
export const ValueEmphasis = z.object({
  value: z.enum(SCHWARTZ_VALUES),
  attribute: z.string().min(3),
  consequence: z.string().min(5),
  provenance: z.literal("hypothesis"),
  evidence: Evidence,
});

export const Segmentation = z.object({
  situation: BuyingSituation,
  job: JobStatement,
  outcomes: z.array(DesiredOutcome).min(1).max(4),
  /** The seller's intended forces of progress, read from the copy; always seller claims. */
  forces: z.object({
    push: z.array(z.string()).max(3),
    pull: z.array(z.string()).max(3),
    anxiety: z.array(z.string()).max(3),
    habit: z.array(z.string()).max(3),
    evidence: Evidence,
  }),
  involvement: graded(Tri),
  risk: graded(z.object({ dominant: z.enum(RISKS), also: z.array(z.enum(RISKS)).max(2) })),
  priceOrientation: graded(z.enum(PRICE_ORIENTATION)),
  adoption: graded(z.enum(ADOPTION)),
  categoryUsage: graded(z.enum(CATEGORY_USAGE)),
  valueEmphasis: z.array(ValueEmphasis).max(2).optional(),
  b2b: B2BLayer.optional(),
});
export type Segmentation = z.infer<typeof Segmentation>;

/** Segmentation as stored: versions before schema 4 lack the vendor, systems and company size. */
const StoredSegmentation = Segmentation.extend({
  b2b: B2BLayer.partial({ existingVendor: true, mustWorkWith: true, companySize: true }).optional(),
});

/* ---------- spending: the strongest predictors, held as assumptions ---------- */

/** How much paying itself hurts (Rick, Cryder & Loewenstein 2008); "unconflicted" is the middle. */
export const SPENDING_STYLE = ["tightwad", "unconflicted", "spendthrift"] as const;
export const CHANGE_LEVERS = ["price", "availability", "proof", "compatibility", "product"] as const;

/**
 * Income and a person's own purchase history predict spending best, and a product page shows
 * neither (docs/persona-plan.md). They are kept here as assumptions the team can check:
 * code holds history, budget and style to "hypothesis" unless real evidence backs them
 * (settleSpending in generate.ts).
 */
export const SpendingProfile = z.object({
  purchaseHistory: z.object({
    /** The product or vendor they paid for this job before, or "nothing bought before". */
    boughtBefore: z.string().min(3),
    /** What they usually pay, relative to the stated prices; never an invented number. */
    usualPrice: z.string().nullable(),
    howOften: z.string().nullable(),
    lastBought: z.string().nullable(),
    ...Grounded,
  }),
  rhythm: graded(z.enum(PURCHASE_RHYTHM)),
  budget: z.object({
    /** Relative to the stated price; "unknown" when the facts state no price. */
    level: z.enum(BUDGET_LEVEL),
    cost: z.enum(["one-off", "recurring", "both", "unknown"]),
    note: z.string().min(5),
    ...Grounded,
  }),
  style: graded(z.enum(SPENDING_STYLE)),
  /** What could change the decision: a cause, kept apart from who the persona is. */
  whatWouldChangeIt: z
    .array(z.object({ lever: z.enum(CHANGE_LEVERS), change: z.string().min(5), ...Grounded }))
    .min(1)
    .max(4),
});
export type SpendingProfile = z.infer<typeof SpendingProfile>;

/**
 * Every field nullable: unknown beats invented. Life stage only as a product-relevant situation.
 * Evidence may be empty when every field is null (nothing to cite); validate.ts requires it
 * once any field is filled.
 */
export const Demographics = z.object({
  ageRange: z.string().nullable(),
  occupation: z.string().nullable(),
  lifeStage: z.string().nullable(),
  setting: z.string().nullable(),
  provenance: Provenance,
  evidence: z.array(z.string().min(1)).max(4),
});

const axis = <T extends [string, string]>(letters: T) =>
  z.object({
    letter: z.enum(letters),
    /** "slight" when the persona barely points either way. */
    lean: z.enum(["slight", "clear"]),
    /** What in this persona points to the letter. */
    reason: z.string().min(5),
  });

/** What the model returns: one letter per axis. Code derives the type (personality.ts). */
export const PersonalityReading = z.object({
  mind: axis(["I", "E"]),
  energy: axis(["N", "S"]),
  nature: axis(["T", "F"]),
  tactics: axis(["J", "P"]),
  evidence: Evidence,
});
export type PersonalityReading = z.infer<typeof PersonalityReading>;

/** The inferred 16-type personality as stored. Always a hypothesis. */
export const Personality = PersonalityReading.extend({
  type: z.enum(Object.keys(PERSONALITY_TYPES) as [PersonalityType, ...PersonalityType[]]),
  name: z.string(),
  provenance: z.literal("hypothesis"),
});
export type Personality = z.infer<typeof Personality>;

export const BODY_SHAPES = ["bean", "round", "pear", "tall", "stocky", "broad", "fat"] as const;
export const HEAD_SHAPES = ["round", "oval", "square", "egg"] as const;
export const HAIR_STYLES = [
  "bald", "buzz", "short", "curly", "bob", "long", "bun", "ponytail", "mohawk", "beanie",
  "coily", "locs", "box-braids", "cornrows", "twists", "puffs", "high-top-fade",
] as const;
export const HEAD_COVERINGS = ["none", "hijab", "turban", "headwrap", "kippah"] as const;
export const FACIAL_HAIR = ["none", "stubble", "beard", "moustache"] as const;
export const MOBILITY = ["standing", "wheelchair"] as const;
export const ASSISTIVE = ["cane", "hearing-aids", "prosthetic-arm"] as const;

/**
 * The skin scale: the 10 Monk Skin Tone (MST) reference colours and a midpoint between
 * each neighbouring pair, light to dark. A skin tone is always one of these; any other
 * hex (an older persona, or a model's guess) snaps to the nearest, so skin can never
 * come out grey, green, pure black or a brand colour.
 */
/** "#rrggbb" to [r, g, b]. */
export const hexToRgb = (hex: string): [number, number, number] => [1, 3, 5].map((i) => parseInt(hex.slice(i, i + 2), 16)) as [number, number, number];

const MST = ["#f6ede4", "#f3e7db", "#f7ead0", "#eadaba", "#d7bd96", "#a07e56", "#825c43", "#604134", "#3a312a", "#292420"];
const midpoint = (a: string, b: string) => {
  const [x, y] = [hexToRgb(a), hexToRgb(b)];
  return "#" + x.map((v, i) => Math.round((v + y[i]!) / 2).toString(16).padStart(2, "0")).join("");
};
export const SKIN_TONES: readonly string[] = MST.flatMap((t, i) => (i < MST.length - 1 ? [t, midpoint(t, MST[i + 1]!)] : [t]));

export function nearestSkinTone(hex: string): string {
  const [r, g, b] = hexToRgb(hex);
  let best = SKIN_TONES[0]!;
  let bestD = Infinity;
  for (const t of SKIN_TONES) {
    const [r2, g2, b2] = hexToRgb(t);
    const d = 2 * (r - r2) ** 2 + 4 * (g - g2) ** 2 + 3 * (b - b2) ** 2;
    if (d < bestD) [best, bestD] = [t, d];
  }
  return best;
}
export const EYE_STYLES = ["dots", "round", "sleepy", "sparkle", "glasses"] as const;
export const EXPRESSIONS = ["smile", "grin", "focused", "curious", "calm", "determined", "surprised"] as const;
export const TOPS = ["tee", "hoodie", "sweater", "shirt", "blazer", "apron", "lab-coat", "jacket", "overalls"] as const;
export const ACCESSORIES = ["none", "headphones", "scarf", "backpack", "watch", "lanyard", "earrings", "cap", "tote-bag"] as const;
export const PROPS = [
  "none", "laptop", "phone", "tablet", "coffee-mug", "notebook", "chart-board", "toolbox", "paintbrush",
  "shopping-bag", "dumbbell", "plant", "camera", "book", "headset", "rocket", "magnifier", "wrench", "gamepad",
] as const;
export const POSES = ["wave", "thumbs-up", "hands-on-hips", "holding-prop", "thinking", "jump"] as const;
export const MATERIALS = ["clay", "plasticine", "soft-vinyl"] as const;

export const AvatarSpec = z.object({
  /** "chunky" was renamed "stocky"; older versions still load. */
  bodyShape: z.preprocess((v) => (v === "chunky" ? "stocky" : v), z.enum(BODY_SHAPES)),
  headShape: z.enum(HEAD_SHAPES),
  /** One of SKIN_TONES; any other #rrggbb snaps to the nearest. */
  skinTone: z.preprocess(
    (v) => (Hex.safeParse(v).success ? nearestSkinTone((v as string).toLowerCase()) : v),
    z.enum(SKIN_TONES as [string, ...string[]]),
  ),
  hair: z.object({ style: z.enum(HAIR_STYLES), color: Hex }),
  headCovering: z.enum(HEAD_COVERINGS).default("none"),
  facialHair: z.enum(FACIAL_HAIR).default("none"),
  mobility: z.enum(MOBILITY).default("standing"),
  /** Part of who the persona is, never a joke. */
  assistive: z.array(z.enum(ASSISTIVE)).max(2).default([]),
  eyes: z.enum(EYE_STYLES),
  expression: z.enum(EXPRESSIONS),
  outfit: z.object({ top: z.enum(TOPS), color: Hex, pattern: z.enum(["plain", "stripes", "dots", "logo"]) }),
  accessories: z.array(z.enum(ACCESSORIES)).max(3),
  prop: z.object({ kind: z.enum(PROPS), color: Hex }),
  pose: z.enum(POSES),
  palette: z.object({ primary: Hex, secondary: Hex, accent: Hex, background: Hex }),
  material: z.enum(MATERIALS),
  /** One line on why the styling (outfit, prop, pose, palette) fits the situation and brand. Never about identity. */
  rationale: z.string().min(10),
});

/** Avatar parts that show who the persona is. Drawn in code (identity.ts), never by the text model. */
const IDENTITY_KEYS = {
  bodyShape: true, headShape: true, skinTone: true, hair: true,
  headCovering: true, facialHair: true, mobility: true, assistive: true,
} as const;
export const AvatarIdentity = AvatarSpec.pick(IDENTITY_KEYS);
export type AvatarIdentity = z.infer<typeof AvatarIdentity>;
/** Avatar parts that may follow the persona's situation and the brand: chosen by the model. */
export const AvatarStyling = AvatarSpec.omit(IDENTITY_KEYS);
export type AvatarStyling = z.infer<typeof AvatarStyling>;
export const IDENTITY_PARTS = Object.keys(IDENTITY_KEYS) as (keyof typeof IDENTITY_KEYS)[];

/**
 * What the text model returns. Key order matters: a model writes json left to right, so
 * segmentation comes first and there is no name, so nothing identity-coded can steer
 * the behavioural fields.
 */
export const PersonaOutput = z.object({
  segmentation: Segmentation,
  spending: SpendingProfile,
  /** Situation-based, e.g. "The month-end reconciler". */
  archetype: z.string().min(3),
  /** The seller's stated target audience, kept as a claim. */
  claimedAudience: z.string().nullable(),
  tagline: z.string().min(5),
  summary: z.string().min(30),
  demographics: Demographics,
  goals: z.array(Claim).min(2).max(6),
  frustrations: z.array(Claim).min(2).max(6),
  interests: z.array(Interest).min(3).max(8),
  consumption: ConsumptionProfile,
  /** After every behavioural field, so it is read off them and cannot steer them. */
  personality: PersonalityReading,
  styling: AvatarStyling,
});
export type PersonaOutput = z.infer<typeof PersonaOutput>;

/**
 * A stored persona. Versions saved before schema 2 lack segmentation and provenance,
 * those before schema 3 lack a personality type, those before schema 4 lack spending, and
 * those before schema 5 lack labels on goals, frustrations and preferences, so these load as absent here; new versions always carry them (PersonaOutput checks).
 */
export const Persona = z.object({
  /** Chosen in code together with the identity parts. */
  name: z.string().min(2),
  segmentation: StoredSegmentation.optional(),
  spending: SpendingProfile.optional(),
  archetype: z.string().min(3),
  claimedAudience: z.string().nullable().optional(),
  tagline: z.string().min(5),
  summary: z.string().min(30),
  demographics: Demographics.partial({ provenance: true, evidence: true }),
  goals: z.array(StoredClaim).min(2).max(6),
  frustrations: z.array(StoredClaim).min(2).max(6),
  interests: z.array(Interest.partial({ provenance: true })).min(3).max(10),
  consumption: ConsumptionProfile.extend({
    beliefs: z.array(Belief.partial({ provenance: true })).min(3).max(8),
    preferences: preferences(StoredClaim),
  }),
  personality: Personality.optional(),
  /** Identity draw merged with the model's styling. */
  avatar: AvatarSpec,
});
export type Persona = z.infer<typeof Persona>;
export type AvatarSpec = z.infer<typeof AvatarSpec>;

/** The contrast cell a persona was built for (code assigns it; see set.ts). */
export const ContrastCell = z.object({
  situation: z.string().nullable(),
  adoption: z.enum(ADOPTION).nullable(),
  priceOrientation: z.enum(PRICE_ORIENTATION).nullable(),
  categoryUsage: z.enum(CATEGORY_USAGE).nullable(),
  /** Absent before schema 4. */
  spendingStyle: z.enum(SPENDING_STYLE).nullable().default(null),
});
export type ContrastCell = z.infer<typeof ContrastCell>;

/** Current persona schema version; files without one are 1. */
export const SCHEMA_VERSION = 5;

/** A saved version of a persona, with everything needed to trace and reproduce it. */
export const PersonaVersion = z.object({
  /** Names files, so it may not hold a path. */
  personaId: z.string().regex(/^[A-Za-z0-9][\w.-]*$/),
  schemaVersion: z.number().int().min(1).default(1),
  version: z.number().int().min(1),
  parentVersion: z.number().int().min(1).nullable(),
  createdAt: z.string(),
  kind: z.enum(["generate", "revise"]),
  /** What changed and why: the model's own note on a revise, plus the person's request. */
  changeNote: z.string(),
  request: z.string().optional(),
  product: z.object({ name: z.string().optional(), factsHash: z.string() }),
  /** The inputs this version was built from, so `revise` can re-read them by default. */
  inputs: z
    .object({
      urls: z.array(z.string()),
      metadata: z.array(z.string()),
      documents: z.array(z.string()),
      /** The pages needed a browser to be read, so a revise must use one too. */
      render: z.boolean().optional(),
    })
    .optional(),
  model: z.string(),
  usage: z.object({
    promptTokens: z.number(),
    completionTokens: z.number(),
    calls: z.number(),
    listCostUsd: z.number().optional(),
    billing: z.string().optional(),
  }),
  persona: Persona,
  /** Set membership, when the persona was made as one of a contrasting set. */
  set: z
    .object({ setId: z.string(), index: z.number().int().min(0), of: z.number().int().min(1), cell: ContrastCell })
    .optional(),
  /** How it was made, so a run can be compared and reproduced. */
  generation: z
    .object({ promptVersion: z.string(), temperature: z.number(), identitySeed: z.number().int().nullable() })
    .optional(),
  /** Non-fatal check findings shown with the persona (validate.ts). */
  warnings: z.array(z.string()).optional(),
  /**
   * Clip weights a ClipSelector chose for this version (src/motion/selector.ts), stored so
   * the idle program can be rebuilt without calling the selector again.
   */
  motion: z
    .object({ selector: z.string(), bias: z.record(z.string(), z.number().min(0).max(3)) })
    .optional(),
});
export type PersonaVersion = z.infer<typeof PersonaVersion>;

/** The frame call's answer: candidate buying situations a set of personas is built around. */
export const FrameOutput = z.object({
  /** The product category in buyers' words, cited by category-norm claims. */
  category: z.string().min(2),
  situations: z
    .array(
      z.object({
        /** Short, distinct name for the situation, e.g. "first slow-query incident". */
        label: z.string().min(3),
        trigger: z.string().min(5),
        currentAlternative: z.string().min(2),
        /** The category usage levels that make sense here; all of them when the model leaves it out. */
        usage: z.array(z.enum(CATEGORY_USAGE)).min(1).max(3).default([...CATEGORY_USAGE]),
        provenance: Provenance,
        evidence: Evidence,
      }),
    )
    .min(2)
    .max(6),
});
export type FrameOutput = z.infer<typeof FrameOutput>;
