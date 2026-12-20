import { hash32, rng } from "../motion/rng.js";
import {
  ASSISTIVE, BODY_SHAPES, FACIAL_HAIR, HAIR_STYLES, HEAD_COVERINGS, HEAD_SHAPES, SKIN_TONES,
  type AvatarIdentity,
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

export function drawIdentity(seed: number): IdentityDraw {
  const r = rng(seed);
  const pick = <T>(xs: readonly T[]): T => xs[Math.floor(r() * xs.length)]!;
  const chance = (p: number) => r() < p;

  const coverings = HEAD_COVERINGS.filter((c) => c !== "none");
  const headCovering = chance(0.2) ? pick(coverings) : "none";
  const facialHair = chance(0.35) ? pick(FACIAL_HAIR.filter((f) => f !== "none")) : "none";
  const mobility = chance(0.08) ? "wheelchair" : "standing";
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
