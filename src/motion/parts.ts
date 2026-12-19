import type { AvatarSpec } from "../persona/schema.js";
import type { Channel, PartManifest } from "./types.js";

/**
 * Tags each part provides. This table stands in for the per-part manifests the
 * Blender bake will write next to each .glb; the resolver only ever sees tags.
 *
 * Tags describe what a part affords (`handheld`, `dangle`, `eyewear`), not what it
 * is, so a behaviour written for one part is shared by every part with the tag.
 */
const HAIR: Record<AvatarSpec["hair"]["style"], string[]> = {
  bald: ["bald"],
  buzz: ["short-hair"],
  short: ["short-hair"],
  curly: ["short-hair", "bouncy"],
  bob: ["medium-hair", "hair-dangle"],
  long: ["long-hair", "hair-dangle"],
  bun: ["bun", "bouncy"],
  ponytail: ["long-hair", "hair-dangle", "ponytail"],
  mohawk: ["short-hair", "bouncy"],
  beanie: ["headwear"],
};

const EYES: Record<AvatarSpec["eyes"], string[]> = {
  dots: ["plain-eyes"],
  round: ["plain-eyes"],
  sleepy: ["sleepy"],
  sparkle: ["sparkle"],
  glasses: ["eyewear"],
};

const TOPS: Record<AvatarSpec["outfit"]["top"], string[]> = {
  tee: ["short-sleeves"],
  hoodie: ["hood", "pockets", "sleeves"],
  sweater: ["sleeves", "soft-collar"],
  shirt: ["collar", "sleeves"],
  blazer: ["collar", "lapels", "sleeves", "formal"],
  apron: ["apron", "pockets"],
  "lab-coat": ["collar", "pockets", "coat", "sleeves"],
  jacket: ["collar", "zip", "pockets", "sleeves"],
  overalls: ["straps", "pockets"],
};

const ACCESSORIES: Record<AvatarSpec["accessories"][number], string[]> = {
  none: [],
  headphones: ["audio", "ears-covered"],
  scarf: ["scarf", "acc-dangle"],
  backpack: ["bag", "straps"],
  watch: ["wrist"],
  lanyard: ["badge", "acc-dangle"],
  earrings: ["earrings", "acc-dangle"],
  cap: ["headwear", "brim"],
  "tote-bag": ["bag", "shoulder-bag"],
};

const PROPS: Record<AvatarSpec["prop"]["kind"], string[]> = {
  none: [],
  laptop: ["screen", "typing", "two-hand"],
  phone: ["handheld", "screen", "scroll"],
  tablet: ["handheld", "screen", "scroll"],
  "coffee-mug": ["handheld", "drink"],
  notebook: ["handheld", "read", "write"],
  "chart-board": ["handheld", "present"],
  toolbox: ["handheld", "heavy", "tool"],
  paintbrush: ["handheld", "tool", "artsy"],
  "shopping-bag": ["handheld", "bag"],
  dumbbell: ["handheld", "heavy", "fitness"],
  plant: ["handheld", "nurture"],
  camera: ["handheld", "camera"],
  book: ["handheld", "read"],
  headset: ["audio", "ears-covered", "mic"],
  rocket: ["handheld", "toy"],
  magnifier: ["handheld", "inspect"],
  wrench: ["handheld", "tool"],
  gamepad: ["handheld", "gaming", "two-hand"],
};

/** Props that can sit unattended on a lap or desk while a hand does something else. */
const RESTS = new Set(["laptop", "notebook", "book", "toolbox", "plant", "shopping-bag"]);

/**
 * Poses are static arm positions under everything else. A posed hand can be borrowed
 * by an event (it blends out of the pose and back), so these holds rest.
 */
const POSE_HOLDS: Record<AvatarSpec["pose"], { channel: Channel; rest: boolean }[]> = {
  wave: [{ channel: "hand_R", rest: true }],
  "thumbs-up": [{ channel: "hand_R", rest: true }],
  "hands-on-hips": [
    { channel: "hand_L", rest: true },
    { channel: "hand_R", rest: true },
  ],
  thinking: [{ channel: "hand_R", rest: true }],
  "holding-prop": [],
  jump: [],
};

export function partsFor(spec: AvatarSpec): PartManifest[] {
  const parts: PartManifest[] = [
    { part: `body/${spec.bodyShape}`, tags: [`body:${spec.bodyShape}`] },
    { part: `head/${spec.headShape}`, tags: [`head:${spec.headShape}`] },
    { part: `hair/${spec.hair.style}`, tags: HAIR[spec.hair.style] },
    { part: `eyes/${spec.eyes}`, tags: EYES[spec.eyes] },
    { part: `top/${spec.outfit.top}`, tags: TOPS[spec.outfit.top] },
    // Persona traits are parts too: expression and pose select behaviours the same way.
    { part: `expression/${spec.expression}`, tags: [`mood:${spec.expression}`] },
    { part: `pose/${spec.pose}`, tags: [`pose:${spec.pose}`], holds: POSE_HOLDS[spec.pose] },
  ];
  for (const acc of new Set(spec.accessories)) {
    if (acc !== "none") parts.push({ part: `accessory/${acc}`, tags: ACCESSORIES[acc] });
  }
  const kind = spec.prop.kind;
  if (kind !== "none") {
    // A laptop is only typed on in the holding pose; otherwise it sits nearby as a screen.
    const tags = kind === "laptop" && spec.pose !== "holding-prop" ? ["screen", "desk"] : PROPS[kind];
    const rest = RESTS.has(kind);
    let holds: { channel: Channel; rest: boolean }[] = [];
    if (tags.includes("two-hand")) {
      // A laptop is held only in the holding-prop pose; otherwise it sits in front, untouched.
      if (kind !== "laptop" || spec.pose === "holding-prop") {
        holds = [
          { channel: "hand_L", rest: kind === "laptop" },
          { channel: "hand_R", rest: kind === "laptop" },
        ];
      }
    } else if (tags.includes("handheld")) {
      holds = [{ channel: "hand_R", rest }];
    }
    parts.push({ part: `prop/${kind}`, tags, holds });
  }
  return parts;
}

export function tagsOf(parts: readonly PartManifest[]): string[] {
  return [...new Set(parts.flatMap((p) => p.tags))].sort();
}
