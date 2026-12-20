import { hash32, rng } from "../motion/rng.js";
import {
  ASSISTIVE, BODY_SHAPES, FACIAL_HAIR, HAIR_STYLES, HEAD_COVERINGS, HEAD_SHAPES, SKIN_TONES,
  type AvatarIdentity, type Segmentation,
} from "./schema.js";

/**
 * Who the persona looks like, drawn in code from a seed and never shown to the text model.
 *
 * Segmentation research finds identity predicts almost nothing about buying, and LLMs
 * stereotype when they are given it (Cheng et al. 2023; Wang et al. 2025). So the
 * draw is independent of the product and of the persona's text: same seed, same
 * person, whatever the product. Over many personas it is spread evenly, so a skew in
 * a team's saved sets comes from someone choosing, not from the generator.
 */

/** Given names from many languages; no surname, so a name implies as little as possible. */
export const GIVEN_NAMES = [
  "Ada", "Amara", "Anika", "Ari", "Aroha", "Beatriz", "Chidi", "Dara", "Eitan", "Elif",
  "Emeka", "Farah", "Hana", "Ines", "Ivo", "Jae", "Jonas", "Kai", "Kalani", "Kemal",
  "Lena", "Leilani", "Luca", "Mahala", "Malik", "Mei", "Mira", "Nadia", "Nikhil", "Noa",
  "Olu", "Omar", "Pilar", "Priya", "Quinn", "Rafael", "Rania", "Ravi", "Rosa", "Sami",
  "Sanna", "Sefa", "Soren", "Tala", "Tomas", "Wren", "Yara", "Yusuf", "Zainab", "Zhen",
] as const;

/** Natural hair colours, plus a couple of dyed ones. */
export const HAIR_COLORS = [
  "#1c1714", "#2e211b", "#4a3223", "#6b4a2f", "#8a5a36", "#a0522d", "#c28e52", "#d9b877",
  "#e8d5a3", "#9a9a9a", "#d8d8d8", "#3d5afe", "#e0569b",
] as const;

export interface IdentityDraw {
  seed: number;
  name: string;
  identity: AvatarIdentity;
}

/** Seed for persona `index` of a set, stable for a given set id. */
export function identitySeed(setId: string, index: number): number {
  return hash32(`${setId}#${index}`);
}

/**
 * Words in a buying situation or job that mean the body itself does the activity. When the
 * persona's situation needs that, the draw skips the wheelchair (Michael's call, 2026-12-19):
 * a check of relevance to the product's job, never of who buys it. Everything else in the
 * draw stays independent.
 */
const ON_FOOT = new RegExp(
  [
    // "run" alone is ambiguous in product copy ("runs a query", "running Postgres"), so only running as exercise
    "(?:road|trail|long|daily|everyday|morning|easy|tempo|recovery|weekend|training)\\s+runs?",
    "running\\s+(?:shoes?|gear|routine|club|training|plan|season)",
    "(?:road|everyday|daily|distance|long-distance|performance|cool[- ]weather|recreational)\\s+running",
    "(?:go(?:es|ing)?|went)\\s+(?:for\\s+a\\s+)?(?:run|jog|walk|hike)",
    "trail\\s+(?:running|runs?|shoes?)",
    "runners?", "jog\\w*", "(?:half[- ])?marathons?", "hik(?:e|es|ed|er|ers|ing)", "walking", "climbing",
    "danc(?:e|es|er|ers|ing)", "ski(?:ing|er|ers)?", "tennis", "football", "soccer", "basketball", "pickleball",
  ]
    .map((p) => `\\b${p}\\b`)
    .join("|"),
  "i",
);

/** Whether the persona's situation or job is done on foot. Reads only the model's segmentation. */
export function situationOnFoot(seg: Pick<Segmentation, "situation" | "job">): boolean {
  const { trigger, when, where, currentAlternative } = seg.situation;
  const { verb, object, context } = seg.job;
  return ON_FOOT.test([trigger, when, where, currentAlternative, verb, object, context].filter(Boolean).join(" "));
}

export interface DrawOptions {
  /** The persona's job is done on foot: no wheelchair. */
  onFoot?: boolean;
}

export function drawIdentity(seed: number, opts: DrawOptions = {}): IdentityDraw {
  const r = rng(seed);
  const pick = <T>(xs: readonly T[]): T => xs[Math.floor(r() * xs.length)]!;
  const chance = (p: number) => r() < p;

  const coverings = HEAD_COVERINGS.filter((c) => c !== "none");
  const headCovering = chance(0.2) ? pick(coverings) : "none";
  const facialHair = chance(0.35) ? pick(FACIAL_HAIR.filter((f) => f !== "none")) : "none";
  // Always roll, so the option changes only mobility and every other part stays the same.
  const mobility = chance(0.08) && !opts.onFoot ? "wheelchair" : "standing";
  // A cane goes with standing; a wheelchair user does not also get one.
  const assistive = ASSISTIVE.filter((a) => chance(0.05) && !(a === "cane" && mobility === "wheelchair")).slice(0, 2);

  return {
    seed,
    name: pick(GIVEN_NAMES),
    identity: {
      bodyShape: pick(BODY_SHAPES),
      headShape: pick(HEAD_SHAPES),
      skinTone: pick(SKIN_TONES),
      hair: { style: pick(HAIR_STYLES), color: pick(HAIR_COLORS) },
      headCovering,
      facialHair,
      mobility,
      assistive: [...assistive],
    },
  };
}

/** The identity parts of a stored avatar, so a revision keeps the same character. */
export function identityOf(avatar: AvatarIdentity): AvatarIdentity {
  const { bodyShape, headShape, skinTone, hair, headCovering, facialHair, mobility, assistive } = avatar;
  return { bodyShape, headShape, skinTone, hair, headCovering, facialHair, mobility, assistive };
}
