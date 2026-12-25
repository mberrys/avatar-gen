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
    // Bare "run", "runner", "walking", "climbing" are common in product copy ("CI runners", "runs a
    // query", "walking a new hire through", "climbing AWS bills"), so only exercise phrasings count.
    "(?:road|trail|long|morning|easy|tempo|recovery|weekend|5k|10k)\\s+runs?",
    "running\\s+(?:shoes?|gear|routine|club|plan|season|shorts|tights|watch)",
    "(?:road|distance|long-distance|recreational|trail|barefoot|treadmill)\\s+running",
    "(?:new|beginner|recreational|trail|road|distance|marathon|casual|serious)\\s+runners?",
    "(?:go(?:es|ing)?|went)\\s+(?:out\\s+)?for\\s+a\\s+(?:run|jog|walk|hike)",
    "jogging", "(?:5k|10k)\\s+(?:race|races|training|plan)", "(?:first|a|their|next)\\s+(?:5k|10k)",
    "runs?\\s+(?:long|longer|farther|further)\\s+distances?", "run\\s+(?:a|their\\s+first|a\\s+first)\\s+(?:5k|10k|race)", "(?:half[- ])?marathons?", "hik(?:er|ers|ing)", "(?:brisk|city|power|dog)\\s+walk(?:s|ing)?",
    "(?:daily|regular|long|longer|evening|morning|weekend|neighbou?rhood)\\s+(?:walks|walk(?!\\s*-?\\s*through)|walking|jogs?|jogging)", "(?:casual|light|easy|short|weekly)\\s+jogs?",
    "walk(?:s|ing)?\\s+(?:(?:a|the|their)\\s+)?(?:daily|long|longer)\\s+(?:routes?|distances?|miles|walks?)", "walk(?:s|ing)?\\s+(?:to\\s+work|the\\s+dog|for\\s+(?:hours|miles|longer))",
    "walking\\s+(?:shoes?|boots?|routine|tour|days?)",
    "(?:days?|hours|miles)\\s+(?:of\\s+)?(?:(?:standing|sightseeing)\\s+(?:and|or)\\s+)?walking(?!\\s+(?:\\S+\\s+){0,3}through)",
    "walk(?:s|ed|ing)?\\s+(?:all|full|whole|most)\\s+days?", "more\\s+walking(?!\\s+(?:\\S+\\s+){0,3}through)", "walk(?:ing)?\\s+and\\s+stand(?:ing)?", "(?:day|trail|mountain|weekend)\\s+hikes?", "on\\s+foot",
    // Not "think on their feet" or "back on their feet".
    "(?:days?|hours|shifts?|time)\\s+(?:spent\\s+)?on\\s+(?:their|your)\\s+feet", "(?:rock|indoor)\\s+climbing", "bouldering",
    "dance\\s+(?:class|classes|lessons?)", "dancing", "skiing", "skiers?",
    "play(?:s|ing)?\\s+(?:tennis|football|soccer|basketball|pickleball|padel)",
  ]
    .map((p) => `\\b${p}\\b`)
    .join("|"),
  "i",
);

/** The job itself is to walk, hike or jog, however the rest is worded; "walk new hires through the tool" is not. */
const FOOT_VERB = /^(?:walk|hike|jog)\b/i;
const EXPLAINS = /^walk\s+(?:\S+\s+){0,4}?(?:hires?|customers?|clients?|users?|buyers?|teams?|teammates?|colleagues?|people|someone|stakeholders?|students?|others)\b.*\bthrough\b/i;

/** Whether the persona's situation or job is done on foot. Reads only the model's segmentation. */
export function situationOnFoot(seg: Pick<Segmentation, "situation" | "job">): boolean {
  const { trigger, when, where, currentAlternative } = seg.situation;
  const { verb, object, context } = seg.job;
  const task = `${verb} ${object}`;
  if (FOOT_VERB.test(task) && !EXPLAINS.test(`${task} ${context}`)) return true;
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
  // Always roll, so the option changes only the mobility aids and every other part stays the same.
  const rolledWheelchair = chance(0.08);
  const mobility = rolledWheelchair && !opts.onFoot ? "wheelchair" : "standing";
  // A wheelchair user does not also get a cane. The test uses the roll, not the result, so
  // onFoot changes only mobility: a cane stays (Michael, 2026-12-21: "only wheelchairs").
  const assistive = ASSISTIVE.filter((a) => chance(0.05) && !(a === "cane" && rolledWheelchair)).slice(0, 2);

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
