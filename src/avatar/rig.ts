/**
 * The rig contract between the baked parts, the assembler and the motion runtime.
 *
 * Node names match the motion system's channels (src/motion/types.ts), plus the joints
 * they need. Arms are two rigid segments: `upperarm_*` and `forearm_*` both sit directly
 * under `torso`, like the hands, and the runtime places all three from one hand position.
 * Nesting them would shear when an arm stretches to reach a face.
 */
export const PARENTS = {
  root: null,
  torso: "root",
  head: "torso",
  hair_top: "head",
  /** Long hair below the ears; swings after the head. */
  hair_dangle: "head",
  eyes: "head",
  ear_L: "head",
  ear_R: "head",
  eye_L: "eyes",
  eye_R: "eyes",
  brows: "head",
  brow_L: "brows",
  brow_R: "brows",
  mouth: "head",
  badge: "torso",
  prop_lap: "torso",
  upperarm_L: "torso",
  upperarm_R: "torso",
  forearm_L: "torso",
  forearm_R: "torso",
  hand_L: "torso",
  hand_R: "torso",
  watch: "forearm_L",
  dangle_hand_R: "hand_R",
  leg_L: "root",
  leg_R: "root",
  foot_L: "leg_L",
  foot_R: "leg_R",
  /** Stands beside a walking avatar, moving with the left hand; clipped to a wheelchair's back. */
  cane: "root",
  wheel_L: "root",
  wheel_R: "root",
} as const satisfies Record<string, string | null>;

export type RigNode = keyof typeof PARENTS;
export const RIG_NODES = Object.keys(PARENTS) as RigNode[];

/** Lengths baked into kit/bake.py: shoulder to elbow, elbow to the centre of the hand. */
export const UPPER_ARM = 0.36;
export const FOREARM = 0.38;

/** Radius of a wheelchair's big wheels in kit/bake.py. */
export const WHEEL_RADIUS = 0.42;

/**
 * A shape as its distance from a vertical axis, by height and direction: `r[row * SECTORS + sector]`,
 * rows from `bottom` to `top`, sectors counted from +z towards +x.
 */
export interface Solid {
  bottom: number;
  top: number;
  r: number[];
}

export type Vec3 = [number, number, number];

/** What the runtime needs to know about one assembled avatar; travels inside its .glb. */
export interface RigData {
  /** Rest position of each node, relative to its parent. */
  rest: Partial<Record<RigNode, Vec3>>;
  /** Points a hand can reach, relative to the node they sit on. */
  anchors: Record<string, { node: RigNode; at: Vec3 }>;
  /** Anchor each hand rests at in this persona's pose. */
  hands: { L: string; R: string };
  /** What arms must go around, in the space of the node of that name. */
  solids: { torso: Solid; head: Solid };
  /** In a wheelchair: the chair stays planted and the body above it does the swaying. */
  seated?: true;
}
