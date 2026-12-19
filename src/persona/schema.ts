import { z } from "zod";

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

export const Interest = z.object({
  topic: z.string().min(2),
  why: z.string().min(5),
  intensity: Level,
  evidence: Evidence,
});

export const Belief = z.object({
  statement: z.string().min(5),
  strength: Level,
  evidence: Evidence,
});

export const ConsumptionProfile = z.object({
  beliefs: z.array(Belief).min(3).max(8),
  preferences: z.object({
    pricing: z.string().min(3),
    willingnessToPay: z.string().min(3),
    channels: z.array(z.string()).min(1).max(6),
    decisionDrivers: z.array(z.string()).min(2).max(6),
    dealBreakers: z.array(z.string()).min(1).max(5),
    trustSignals: z.array(z.string()).min(1).max(5),
    researchStyle: z.string().min(3),
    brandValues: z.array(z.string()).min(1).max(5),
  }),
});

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
  /** One line on why these choices fit the persona and brand. */
  rationale: z.string().min(10),
});

export const Persona = z.object({
  name: z.string().min(2),
  archetype: z.string().min(3),
  tagline: z.string().min(5),
  summary: z.string().min(30),
  demographics: z.object({
    ageRange: z.string(),
    occupation: z.string(),
    lifeStage: z.string(),
    setting: z.string(),
  }),
  goals: z.array(z.string()).min(2).max(6),
  frustrations: z.array(z.string()).min(2).max(6),
  interests: z.array(Interest).min(4).max(10),
  consumption: ConsumptionProfile,
  avatar: AvatarSpec,
});
export type Persona = z.infer<typeof Persona>;
export type AvatarSpec = z.infer<typeof AvatarSpec>;

/** A saved version of a persona, with everything needed to trace and reproduce it. */
export const PersonaVersion = z.object({
  personaId: z.string(),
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
    .object({ urls: z.array(z.string()), metadata: z.array(z.string()), documents: z.array(z.string()) })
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
  /**
   * Clip weights a ClipSelector chose for this version (src/motion/selector.ts), stored so
   * the idle program can be rebuilt without calling the selector again.
   */
  motion: z
    .object({ selector: z.string(), bias: z.record(z.string(), z.number().min(0).max(3)) })
    .optional(),
});
export type PersonaVersion = z.infer<typeof PersonaVersion>;
