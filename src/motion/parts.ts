import type { AvatarSpec } from "../persona/schema.js";
import type { Hold, PartManifest } from "./types.js";

/**
 * What each part provides. These tables stand in for the per-part manifests the
 * Blender bake will write next to each .glb; the resolver only ever sees manifests.
 *
 * Tags describe what a part affords (`handheld`, `hair-dangle`, `eyewear`), not what it
 * is, so a behaviour written for one part is shared by every part with the tag. Some
 * tags are descriptive only for now (`formal`, `volume`); clips can start using them
 * without touching this file.
 */
type Entry = Omit<PartManifest, "part">;
const tags = (...t: string[]): Entry => ({ tags: t });

/** A rest hold: the part can stay put for a moment while an event borrows the channel. */
const rest = (...channels: Hold["channel"][]): Hold[] => channels.map((channel) => ({ channel, rest: true }));
const fixed = (...channels: Hold["channel"][]): Hold[] => channels.map((channel) => ({ channel, rest: false }));

const HAIR: Record<AvatarSpec["hair"]["style"], Entry> = {
  bald: tags("bald"),
  buzz: tags("short-hair"),
  short: tags("short-hair"),
  curly: tags("short-hair", "bouncy"),
  bob: tags("medium-hair", "hair-dangle"),
  long: tags("long-hair", "hair-dangle"),
  bun: tags("bun", "bouncy"),
  ponytail: tags("long-hair", "hair-dangle", "ponytail"),
  mohawk: tags("short-hair", "bouncy"),
  beanie: { tags: ["headwear"], covers: ["crown"] },
  coily: tags("textured", "volume"),
  locs: tags("textured", "long-hair", "hair-dangle", "locs"),
  "box-braids": tags("textured", "long-hair", "hair-dangle", "braids"),
  cornrows: tags("textured", "short-hair"),
  twists: tags("textured", "hair-dangle"),
  puffs: tags("textured", "puffs", "bouncy"),
  "high-top-fade": tags("textured", "short-hair", "volume"),
};

/** Hijab, turban and headwrap hide the hair (its tags drop out) and cover the crown; a kippah covers only the crown. */
const HEAD_COVERINGS: Record<AvatarSpec["headCovering"], Entry & { hidesHair?: true }> = {
  none: tags(),
  hijab: { tags: ["head-covering"], covers: ["crown"], hidesHair: true },
  turban: { tags: ["head-covering"], covers: ["crown"], hidesHair: true },
  headwrap: { tags: ["head-covering"], covers: ["crown"], hidesHair: true },
  kippah: { tags: ["kippah"], covers: ["crown"] },
};

const FACIAL_HAIR: Record<AvatarSpec["facialHair"], Entry> = {
  none: tags(),
  stubble: tags("stubble"),
  beard: tags("beard"),
  moustache: tags("moustache"),
};

const EYES: Record<AvatarSpec["eyes"], Entry> = {
  dots: tags("plain-eyes"),
  round: tags("plain-eyes"),
  sleepy: tags("sleepy"),
  sparkle: tags("sparkle"),
  glasses: tags("eyewear"),
};

const TOPS: Record<AvatarSpec["outfit"]["top"], Entry> = {
  tee: tags("short-sleeves"),
  hoodie: tags("hood", "pockets", "sleeves"),
  sweater: tags("sleeves", "soft-collar"),
  shirt: tags("collar", "sleeves"),
  blazer: tags("collar", "lapels", "sleeves", "formal"),
  apron: tags("apron", "pockets"),
  "lab-coat": tags("collar", "pockets", "coat", "sleeves"),
  jacket: tags("collar", "zip", "pockets", "sleeves"),
  overalls: tags("straps", "pockets"),
};

/** Poses are static arm positions under everything else; an event can borrow a posed hand. */
const POSES: Record<AvatarSpec["pose"], Hold[]> = {
  wave: rest("hand_R"),
  "thumbs-up": rest("hand_R"),
  "hands-on-hips": rest("hand_L", "hand_R"),
  thinking: rest("hand_R"),
  "holding-prop": [],
  jump: [],
};

/** Seated: legs and feet stay on the chair, so no hop, step or kick can play. */
const MOBILITY: Record<AvatarSpec["mobility"], Entry> = {
  standing: tags(),
  wheelchair: { tags: ["seated", "wheelchair"], holds: fixed("legs", "foot_L", "foot_R") },
};

const ASSISTIVE: Record<AvatarSpec["assistive"][number], Entry> = {
  cane: { tags: ["cane"], holds: rest("hand_L") }, // leans on the body for a moment
  "hearing-aids": tags("hearing-aid"),
  "prosthetic-arm": tags("prosthetic-arm"),
};

const ACCESSORIES: Record<AvatarSpec["accessories"][number], Entry> = {
  none: tags(),
  headphones: tags("audio", "ears-covered"),
  scarf: tags("scarf", "acc-dangle"),
  backpack: tags("bag", "straps"),
  watch: tags("wrist"),
  lanyard: tags("badge", "acc-dangle"),
  earrings: tags("earrings", "acc-dangle"),
  cap: { tags: ["headwear", "brim"], covers: ["crown"] },
  "tote-bag": tags("bag", "shoulder-bag"),
};

/**
 * Props. A prop with `heldInPose` is in hand only in that pose; otherwise it sits
 * nearby and provides its `idle` entry instead (a laptop is typed on only when held).
 */
interface PropEntry {
  held: Entry;
  heldInPose?: AvatarSpec["pose"];
  idle?: Entry;
}
/** A one-handed prop in the right hand; `restable` props can be set down for a moment. */
const inHand = (restable: boolean, ...t: string[]): PropEntry => ({
  held: { tags: ["handheld", ...t], holds: restable ? rest("hand_R") : fixed("hand_R") },
});
const PROPS: Record<AvatarSpec["prop"]["kind"], PropEntry> = {
  none: { held: tags() },
  laptop: {
    held: { tags: ["screen", "typing", "two-hand"], holds: rest("hand_L", "hand_R") },
    heldInPose: "holding-prop",
    idle: tags("screen", "desk"),
  },
  phone: inHand(false, "screen", "scroll"),
  tablet: inHand(false, "screen", "scroll"),
  "coffee-mug": inHand(false, "drink"),
  notebook: inHand(true, "read", "write"),
  "chart-board": inHand(false, "present"),
  toolbox: inHand(true, "heavy", "tool"),
  paintbrush: inHand(false, "tool", "artsy"),
  "shopping-bag": inHand(true, "bag"),
  dumbbell: inHand(false, "heavy", "fitness"),
  plant: inHand(true, "nurture"),
  camera: inHand(false, "camera"),
  book: inHand(true, "read"),
  headset: { held: tags("audio", "ears-covered", "mic") }, // worn, not held
  rocket: inHand(false, "toy"),
  magnifier: inHand(false, "inspect"),
  wrench: inHand(false, "tool"),
  gamepad: { held: { tags: ["handheld", "gaming", "two-hand"], holds: fixed("hand_L", "hand_R") } },
};

export function partsFor(spec: AvatarSpec): PartManifest[] {
  const covering = HEAD_COVERINGS[spec.headCovering];
  const prop = PROPS[spec.prop.kind];
  // A cap is not worn over a turban or headwrap (partsNeeded in src/avatar/kit.ts), so nobody reaches for its brim.
  const worn = [...new Set(spec.accessories)].filter((a) => a !== "cap" || !["turban", "headwrap"].includes(spec.headCovering));
  const propEntry = prop.heldInPose && spec.pose !== prop.heldInPose ? prop.idle! : prop.held;
  return [
    { part: `body/${spec.bodyShape}`, tags: [`body:${spec.bodyShape}`] },
    { part: `head/${spec.headShape}`, tags: [`head:${spec.headShape}`] },
    { part: `hair/${spec.hair.style}`, ...(covering.hidesHair ? tags() : HAIR[spec.hair.style]) },
    { part: `covering/${spec.headCovering}`, tags: covering.tags, ...(covering.covers ? { covers: covering.covers } : {}) },
    { part: `facial-hair/${spec.facialHair}`, ...FACIAL_HAIR[spec.facialHair] },
    { part: `eyes/${spec.eyes}`, ...EYES[spec.eyes] },
    { part: `top/${spec.outfit.top}`, ...TOPS[spec.outfit.top] },
    // Persona traits are parts too: expression and pose select behaviours the same way.
    { part: `expression/${spec.expression}`, tags: [`mood:${spec.expression}`] },
    { part: `pose/${spec.pose}`, tags: [`pose:${spec.pose}`], holds: POSES[spec.pose] },
    { part: `mobility/${spec.mobility}`, ...MOBILITY[spec.mobility] },
    ...[...new Set(spec.assistive)].map((a) => ({ part: `assistive/${a}`, ...ASSISTIVE[a] })),
    ...worn.map((a) => ({ part: `accessory/${a}`, ...ACCESSORIES[a] })),
    { part: `prop/${spec.prop.kind}`, ...propEntry },
  ];
}

export function tagsOf(parts: readonly PartManifest[]): string[] {
  return [...new Set(parts.flatMap((p) => p.tags))].sort();
}
