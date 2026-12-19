/**
 * Types for the part-driven idle animation system.
 *
 * Parts never name clips and clips never name parts. Parts provide tags, behaviours
 * require tags, and a resolver joins them per avatar. That is what lets one clip be
 * shared by every part that carries a matching tag.
 */

/**
 * Body channels a behaviour can move. Mirrors the rig contract's canonical nodes, plus
 * `legs`: weight on the legs (hops, bounces, kicks), which a seated avatar holds.
 */
export type Channel =
  | "root" | "torso" | "head" | "eyes" | "brows" | "mouth"
  | "hand_L" | "hand_R" | "foot_L" | "foot_R" | "legs";

/**
 * - loop: an ambient layer that plays continuously (breathing, a head bob to music)
 * - event: a punctuation the scheduler fires now and then (sip, stretch, check watch)
 * - procedural: runtime code, no clip (blink, saccades, springs, look-at)
 */
export type BehaviourKind = "loop" | "event" | "procedural";
/** base: one per avatar, the breathing body. additive: stacks. override: owns its channels while it runs. */
export type Layer = "base" | "additive" | "override";

export interface Range {
  readonly min: number;
  readonly max: number;
}

/** Clip names are behaviour ids: every non-procedural behaviour plays the clip of the same name. */
export interface Behaviour {
  readonly id: string;
  readonly kind: BehaviourKind;
  readonly layer: Layer;
  /** Every tag must be present. Two or more tags make it more specific (combos). */
  readonly requires: readonly string[];
  /** Any of these tags blocks the behaviour. */
  readonly excludes?: readonly string[];
  readonly channels: readonly Channel[];
  /** Authored length in seconds at speed 1 (events only; resolve.ts defaults it). */
  readonly durationSec?: number;
  /** 1 calm .. 3 lively. Matched against the persona's energy. */
  readonly energy: 1 | 2 | 3;
  readonly weight: number;
  /** Minimum seconds between two plays (events only; resolve.ts defaults it). */
  readonly cooldownSec?: number;
  /** Behaviours this one replaces when both are eligible (a combo shadows its parts). */
  readonly supersedes?: readonly string[];
  /** A left/right symmetric clip may be mirrored per play. */
  readonly mirrorable?: boolean;
  /** Hand IK targets: channel -> anchor name on a part. */
  readonly ik?: Partial<Record<Channel, string>>;
  /** Loops only: one cycle every this many beats (default 8). */
  readonly beats?: number;
}

/** A channel a part occupies. `rest` means the part can sit unattended for a moment (laptop on a lap). */
export interface Hold {
  readonly channel: Channel;
  readonly rest: boolean;
}

/** What a part contributes to resolution. Derived from the AvatarSpec today; a baked manifest later. */
export interface PartManifest {
  readonly part: string;
  readonly tags: readonly string[];
  readonly holds?: readonly Hold[];
  /** IK anchors this part sits over (a cap covers `crown`): no clip may reach for them. */
  readonly covers?: readonly string[];
}

export interface PlannedLoop {
  readonly id: string;
  readonly layer: Layer;
  readonly channels: readonly Channel[];
  readonly weight: number;
  /** Loops lock to the tempo: one cycle every `beats` beats. */
  readonly beats: number;
  /** Phase offset in beats, from the seed, so two avatars never breathe in sync. */
  readonly phase: number;
}

export interface PlannedEvent {
  readonly id: string;
  readonly channels: readonly Channel[];
  readonly durationSec: number;
  readonly score: number;
  readonly cooldownSec: number;
  readonly ik?: Partial<Record<Channel, string>>;
  /** Channels it borrows from a resting part; the hand eases off its rest pose for the event. */
  readonly borrows: readonly Channel[];
  /**
   * The mirrored variant, when the clip is mirrorable and its mirror is legal for this
   * avatar (it never lands on a hand that holds something, and never moves an interaction
   * with a held part to the other hand). Null when it may only play as authored.
   */
  readonly mirror: { channels: readonly Channel[]; ik?: Partial<Record<Channel, string>>; borrows: readonly Channel[] } | null;
}

/** The per-avatar result. Small, deterministic, and all the browser needs to play an endless idle. */
export interface IdleProgram {
  readonly version: 1;
  readonly seed: number;
  readonly tags: readonly string[];
  readonly bpm: number;
  readonly energy: number;
  /** Amplitude scale for every clip (clay squashes more than vinyl). */
  readonly squash: number;
  readonly loops: readonly PlannedLoop[];
  readonly events: readonly PlannedEvent[];
  readonly procedural: readonly string[];
  /** Mean seconds of rest between events, before tempo jitter. */
  readonly gapSec: Range;
}

export interface ScheduledEvent {
  readonly id: string;
  readonly startSec: number;
  readonly durationSec: number;
  /** The channels this play actually moves (already swapped when mirrored). */
  readonly channels: readonly Channel[];
  readonly ik?: Partial<Record<Channel, string>>;
  readonly borrows: readonly Channel[];
  readonly speed: number;
  readonly amp: number;
  readonly mirror: boolean;
}
