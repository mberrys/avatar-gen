import { Quaternion, Vector3 } from "three";
import { IdleScheduler } from "../motion/schedule.js";
import { between, hash32, rng } from "../motion/rng.js";
import type { Channel, IdleProgram, PlannedLoop, ScheduledEvent } from "../motion/types.js";
import { CLIPS, curve } from "./clips.js";
import { depth, wayOut } from "./solid.js";
import { FOREARM, UPPER_ARM, WHEEL_RADIUS, type RigData, type RigNode } from "./rig.js";

/**
 * Turns an idle program into node transforms at any time `t`. No scene, no renderer: the
 * browser player applies the result each frame and the exporter samples it into a clip.
 */

export interface NodePose {
  p: Vector3;
  q: Quaternion;
  s: Vector3;
}
export type Pose = Partial<Record<RigNode, NodePose>>;

/** Summed channel offsets for one instant, keyed like clip curves: `head.rx`. */
type Offsets = Record<string, number>;

const RAD = Math.PI / 180;
/** How far an arm may stretch past its length, and how far the shoulder slides after it. */
const MAX_STRETCH = 1.6;
const SHOULDER_SLIDE = 0.1;
export const MAX_REACH = (UPPER_ARM + FOREARM) * MAX_STRETCH + SHOULDER_SLIDE;
/** Room kept around the middle of a hand and of an arm: a touch less than they measure, so they rest on clay and do not hover. */
const HAND_PAD = 0.1;
const ARM_PAD = 0.105;
/** Radius of the round end of an arm segment. */
const ARM_END = 0.12;
const UP = new Vector3(0, 1, 0);
const DOWN = new Vector3(0, -1, 0);
const X = new Vector3(1, 0, 0);

const ease = (x: number) => {
  const c = Math.min(1, Math.max(0, x));
  return c * c * (3 - 2 * c);
};
const swapSide = (name: string) => name.replace(/_([LR])\b/, (_, s) => (s === "L" ? "_R" : "_L"));
const NEGATED = /\.(px|ry|rz)$/;

/** A curve name as it plays in the mirror image, and the sign of its value. */
function mirrored(name: string): [string, number] {
  const side = /^(brows|eyes)\.(open)?([LR])$/.exec(name);
  if (side) return [`${side[1]}.${side[2] ?? ""}${side[3] === "L" ? "R" : "L"}`, 1];
  return [swapSide(name), NEGATED.test(name) ? -1 : 1];
}

const add = (o: Offsets, k: string, v: number) => {
  o[k] = (o[k] ?? 0) + v;
};

type LoopFn = (o: Offsets, phase: number, w: number) => void;
const breathe = (depth: number): LoopFn => (o, ph) => {
  const b = (1 - Math.cos(ph)) / 2;
  add(o, "torso.sx", 0.55 * depth * b);
  add(o, "torso.sy", depth * b);
  add(o, "torso.shoulders", 0.3 * depth * b);
};
/** Ambient loops. `phase` runs 0..2π per cycle; `w` is the planned weight after ducking. */
export const LOOPS: Readonly<Record<string, LoopFn>> = {
  breathe_slow: breathe(0.024),
  breathe_soft: breathe(0.022),
  breathe_bouncy: breathe(0.03),
  sway_idle: (o, ph, w) => {
    add(o, "root.rz", 0.9 * w * Math.sin(ph));
    add(o, "root.ry", 1.6 * w * Math.sin(ph + 1.3));
  },
  head_drift: (o, ph, w) => {
    add(o, "head.rx", 2 * w * Math.sin(ph + 0.4));
    add(o, "head.ry", 5.2 * w * Math.sin(ph + 1.1));
    add(o, "head.rz", 3.4 * w * Math.sin(ph));
  },
  music_bob: (o, ph, w) => add(o, "head.rx", 4.5 * w * (0.5 - 0.5 * Math.cos(ph)) ** 2),
  type_on_beat: (o, ph, w) => {
    add(o, "hand_L.py", 0.035 * w * Math.max(0, Math.sin(ph)));
    add(o, "hand_R.py", 0.035 * w * Math.max(0, -Math.sin(ph)));
    add(o, "head.rx", 4 * w * (0.5 - 0.5 * Math.cos(2 * ph)) ** 2);
  },
};
/** Runtime behaviours with no clip. */
export const PROCEDURAL = ["blink", "saccade", "dangle_spring"] as const;

/** Whether a behaviour from the library can play on this runtime. */
export const canPlay = (id: string) => id in CLIPS || id in LOOPS || (PROCEDURAL as readonly string[]).includes(id);

export class AvatarMotion {
  private scheduler: IdleScheduler;
  private events: ScheduledEvent[] = [];
  private planned = 0;
  private lastT = 0;
  /** Events that ended before this are forgotten. */
  private keptFrom = -Infinity;

  constructor(
    readonly rig: RigData,
    readonly program: IdleProgram,
    private readonly salt = 0,
  ) {
    this.scheduler = new IdleScheduler(program, { salt });
  }

  /** Events running at `t`, for captions and debugging. */
  playing(t: number): ScheduledEvent[] {
    this.plan(t);
    return this.events.filter((e) => t >= e.startSec && t < e.startSec + e.durationSec);
  }

  /** Every node transform at `t` seconds. Going backwards restarts the same schedule. */
  sample(t: number): Pose {
    this.plan(t);
    return this.pose(t);
  }

  /** Plays one clip now, clearing whatever else is using its channels. Returns its length in seconds. */
  play(id: string, t: number): number {
    const e = this.program.events.find((x) => x.id === id);
    if (!e) throw new Error(`"${id}" is not in this avatar's idle program`);
    this.plan(t);
    const end = t + e.durationSec;
    const used = new Set([...e.channels, ...e.borrows]);
    const clashes = (x: ScheduledEvent) => [...x.channels, ...x.borrows].some((c) => used.has(c));
    this.events = this.events.filter((x) => x.startSec >= end + 0.5 || x.startSec + x.durationSec <= t || !clashes(x));
    this.events.push({
      id, startSec: t, durationSec: e.durationSec, channels: e.channels, borrows: e.borrows, speed: 1,
      amp: this.program.squash, mirror: false, ...(e.ik ? { ik: e.ik } : {}),
    });
    return e.durationSec;
  }

  private plan(t: number) {
    if (t < this.lastT - 1 || t < this.keptFrom) {
      this.scheduler = new IdleScheduler(this.program, { salt: this.salt });
      this.events = [];
      this.planned = 0;
      this.keptFrom = -Infinity;
    }
    this.lastT = t;
    if (t + 5 > this.planned) {
      this.planned = t + 15;
      this.keptFrom = Math.max(0, t - 2);
      this.events = this.events.filter((e) => e.startSec + e.durationSec > this.keptFrom);
      this.events.push(...this.scheduler.next(this.planned));
    }
  }

  private offsets(t: number): { o: Offsets; reach: Partial<Record<"L" | "R", { anchor: string; w: number }>> } {
    const o: Offsets = {};
    const reach: Partial<Record<"L" | "R", { anchor: string; w: number }>> = {};
    const duck = new Map<Channel, number>();

    for (const e of this.events) {
      const u = (t - e.startSec) / e.durationSec;
      const c = CLIPS[e.id];
      if (u <= 0 || u >= 1 || !c) continue;
      const env = Math.min(ease((u * e.durationSec) / 0.3), ease(((1 - u) * e.durationSec) / 0.3));
      for (const ch of e.channels) duck.set(ch, Math.max(duck.get(ch) ?? 0, env));
      for (const [name, keys] of Object.entries(c.tracks)) {
        const [target, sign] = e.mirror ? mirrored(name) : [name, 1];
        const v = curve(keys, u) * sign;
        const hand = /^hand_([LR])\.reach$/.exec(target)?.[1] as "L" | "R" | undefined;
        if (hand) {
          // `ik` is already swapped for a mirrored play; a clip's own `to` is as authored.
          const own = c.to?.[(e.mirror ? swapSide(`hand_${hand}`) : `hand_${hand}`) as "hand_L" | "hand_R"];
          const anchor = this.anchor(e.ik?.[`hand_${hand}`] ?? (own && e.mirror ? swapSide(own) : own), hand);
          if (anchor) reach[hand] = { anchor, w: v };
        } else add(o, target, target.startsWith("eyes.open") ? v : v * e.amp);
      }
    }
    for (const l of this.program.loops) this.loop(o, l, t, duck);
    if (this.program.procedural.includes("blink")) add(o, "eyes.open", -this.blink(t));
    if (this.program.procedural.includes("saccade")) this.saccade(o, t, 1 - (duck.get("eyes") ?? 0));
    return { o, reach };
  }

  private loop(o: Offsets, l: PlannedLoop, t: number, duck: Map<Channel, number>) {
    const phase = (((t * this.program.bpm) / 60 + l.phase) / l.beats) * 2 * Math.PI;
    // Breathing never stops; other layers step back while an event owns their channel.
    const w = l.layer === "base" ? 1 : l.weight * (1 - 0.8 * Math.max(0, ...l.channels.map((c) => duck.get(c) ?? 0)));
    LOOPS[l.id]?.(o, phase, w);
  }

  /** A name as authored, or its variant for the reaching hand (`crown` -> `crown_R`). */
  private anchor(name: string | undefined, hand: "L" | "R"): string | null {
    if (!name) return null;
    return [name, `${name}_${hand}`].find((n) => n in this.rig.anchors) ?? null;
  }

  /** 0 open .. 1 shut. One blink per slot of about four seconds, sometimes a double. */
  private blink(t: number): number {
    const SLOT = 3.6;
    let shut = 0;
    for (const slot of [Math.floor(t / SLOT) - 1, Math.floor(t / SLOT)]) {
      const r = rng(hash32(`${this.program.seed}:${this.salt}:blink:${slot}`));
      const at = (slot + between(r, 0.1, 0.9)) * SLOT;
      for (const start of r() < 0.18 ? [at, at + 0.26] : [at]) {
        const x = (t - start) / 0.2;
        if (x > 0 && x < 1) shut = Math.max(shut, Math.sin(Math.PI * x) ** 0.7);
      }
    }
    return shut * 0.92;
  }

  private saccade(o: Offsets, t: number, w: number) {
    const SLOT = 1.7;
    const gaze = (slot: number) => {
      const r = rng(hash32(`${this.program.seed}:${this.salt}:gaze:${slot}`));
      return r() < 0.45 ? [0, 0] : [between(r, -2.2, 2.2), between(r, -4, 4)];
    };
    const slot = Math.floor(t / SLOT);
    const [a, b] = [gaze(slot - 1), gaze(slot)];
    const k = ease((t - slot * SLOT) / 0.09);
    add(o, "eyes.rx", w * (a[0]! + (b[0]! - a[0]!) * k));
    add(o, "eyes.ry", w * (a[1]! + (b[1]! - a[1]!) * k));
  }

  private pose(t: number): Pose {
    const { o, reach } = this.offsets(t);
    if (this.rig.seated) plant(o);
    const v = (k: string) => o[k] ?? 0;
    const pose: Pose = {};
    const { rest } = this.rig;
    const euler = (n: string) => {
      // y, then x, then z: turn the head, then nod it, then tilt it
      const q = new Quaternion().setFromAxisAngle(UP, v(`${n}.ry`) * RAD);
      q.multiply(new Quaternion().setFromAxisAngle(X, v(`${n}.rx`) * RAD));
      return q.multiply(new Quaternion().setFromAxisAngle(new Vector3(0, 0, 1), v(`${n}.rz`) * RAD));
    };
    const put = (n: RigNode, q = euler(n), s = new Vector3(1, 1, 1), dp = new Vector3(v(`${n}.px`), v(`${n}.py`), v(`${n}.pz`))) => {
      const at = rest[n];
      if (at) pose[n] = { p: new Vector3(...at).add(dp), q, s };
    };

    const squash = v("root.sy");
    put("root", undefined, new Vector3(1 - squash * 0.5, 1 + squash, 1 - squash * 0.5));
    put("torso", undefined, new Vector3(1 + v("torso.sx"), 1 + v("torso.sy"), 1 + v("torso.sx")));
    put("head");
    put("eyes");
    for (const s of ["L", "R"] as const) {
      const open = Math.max(0.08, 1 + v("eyes.open") + v(`eyes.open${s}`));
      put(`eye_${s}`, new Quaternion(), new Vector3(1, open, 1));
      const sign = s === "L" ? 1 : -1;
      put(`brow_${s}`, new Quaternion().setFromAxisAngle(new Vector3(0, 0, 1), -sign * v("brows.tilt") * RAD), undefined, new Vector3(0, v(`brows.${s}`), 0));
      put(`leg_${s}`);
      put(`foot_${s}`);
    }
    put("brows");
    put("mouth", new Quaternion(), new Vector3(1 + v("mouth.sx"), 1 + v("mouth.sy"), 1));
    const swing = this.swing(t, o);
    put("badge", euler("badge").multiply(swing));
    for (const s of ["L", "R"] as const) this.arm(pose, s, v, reach[s]);
    put("dangle_hand_R", swing);
    if (rest.hair_dangle) put("hair_dangle", this.hairSwing(t, o));
    for (const s of ["L", "R"] as const) put(`wheel_${s}`, new Quaternion().setFromAxisAngle(X, v("root.pz") / WHEEL_RADIUS));
    if (this.rig.hands.L === "cane_L") {
      // It moves with the hand that holds it, and stands by while that hand is busy elsewhere.
      const held = 1 - Math.min(1, Math.max(0, reach.L?.w ?? 0));
      put("cane", new Quaternion(), undefined, new Vector3(v("hand_L.px") * held, Math.max(0, v("hand_L.py")) * held, v("hand_L.pz") * held));
    } else put("cane", new Quaternion().setFromAxisAngle(new Vector3(0, 0, 1), (this.rig.seated ? 0 : 9) * RAD));
    return pose;
  }

  /** Long hair trails the head by a moment, gently enough to stay off the face. */
  private hairSwing(t: number, now: Offsets): Quaternion {
    const then = this.offsets(Math.max(0, t - 0.14)).o;
    if (this.rig.seated) plant(then);
    const lag = (axis: string) => {
      const d = ["head", "torso", "root"].reduce((n, part) => n + (then[`${part}.${axis}`] ?? 0) - (now[`${part}.${axis}`] ?? 0), 0);
      return 6 * Math.tanh((d * 0.8) / 6) * RAD;
    };
    return new Quaternion().setFromAxisAngle(X, lag("rx")).multiply(new Quaternion().setFromAxisAngle(new Vector3(0, 0, 1), lag("rz")));
  }

  /** Things that hang lag behind the body: they lean by what the body did a moment ago. */
  private swing(t: number, now: Offsets): Quaternion {
    if (!this.rig.rest.badge && !this.rig.rest.dangle_hand_R) return new Quaternion();
    const then = this.offsets(Math.max(0, t - 0.16)).o;
    const d = (k: string) => (then[k] ?? 0) - (now[k] ?? 0);
    const rx = d("torso.rx") * 1.6 + d("root.rx") * 1.6 + d("hand_R.pz") * 60;
    const rz = (d("torso.rz") + d("root.rz")) * 1.6 + d("hand_R.px") * 60 + 0.8 * Math.sin(t * 1.9);
    const cap = (x: number) => 24 * Math.tanh(x / 24) * RAD;
    return new Quaternion().setFromAxisAngle(X, cap(rx)).multiply(new Quaternion().setFromAxisAngle(new Vector3(0, 0, 1), cap(rz)));
  }

  /** An anchor in torso space, following the head when it sits on it. */
  private locate(name: string, pose: Pose): Vector3 {
    const a = this.rig.anchors[name]!;
    const p = new Vector3(...a.at);
    if (a.node === "torso") return p;
    if (a.node === "root") {
      // A point on the chair stays there while the body sways.
      const body = pose.torso!;
      return p.sub(body.p).applyQuaternion(body.q.clone().invert()).divide(body.s);
    }
    const n = pose[a.node];
    if (n) return p.applyQuaternion(n.q).add(n.p);
    return p.add(new Vector3(...(this.rig.rest[a.node] ?? [0, 0, 0])));
  }

  private arm(pose: Pose, side: "L" | "R", v: (k: string) => number, reach?: { anchor: string; w: number }) {
    const out = side === "L" ? 1 : -1;
    const shoulder = new Vector3(...this.rig.rest[`upperarm_${side}`]!);
    shoulder.y += v("torso.shoulders");
    const hand = this.locate(this.rig.hands[side], pose);
    if (reach && reach.w > 0) {
      // Swing out and forward on the way, so the hand goes round the belly and the chin.
      const arc = Math.sin(Math.PI * Math.min(1, reach.w));
      hand.lerp(this.locate(reach.anchor, pose), reach.w).add(new Vector3(out * 0.12 * arc, 0, 0.14 * arc));
    }
    hand.add(new Vector3(v(`hand_${side}.px`), v(`hand_${side}.py`), v(`hand_${side}.pz`)));

    this.clear(hand, pose, HAND_PAD);
    const elbow = this.elbow(shoulder, hand, new Vector3(out, -0.75, -0.25), pose);
    // Roll is carried along, never recomputed: from the baked hanging arm to a relaxed bend,
    // on to the upper arm, then through the elbow. Each turn is far from 180 degrees, where
    // the shortest rotation would flip.
    const turn = (from: Vector3, to: Vector3) => new Quaternion().setFromUnitVectors(from, to);
    const relaxed = new Vector3(out * 0.5, -0.7, 0.5).normalize();
    const upper = elbow.clone().sub(shoulder);
    const fore = hand.clone().sub(elbow);
    // Both segments thin alike, and their rounded ends keep to the joint: stretched as they are,
    // they would poke out past the elbow on both sides.
    const [lu, lf] = [upper.length(), fore.length()];
    const thin = 1 / Math.sqrt(Math.max(1, (Math.max(lu, UPPER_ARM) + Math.max(lf, FOREARM)) / (UPPER_ARM + FOREARM)));
    const fit = (length: number, full: number) => new Vector3(thin, Math.max(1, (length + ARM_END * thin) / (full + ARM_END)), thin);
    const [su, sf] = [fit(lu, UPPER_ARM), fit(lf, FOREARM)];
    const qUpper = turn(relaxed, upper.normalize()).multiply(turn(DOWN, relaxed));
    pose[`upperarm_${side}`] = { p: shoulder, q: qUpper, s: su };
    pose[`forearm_${side}`] = { p: elbow.addScaledVector(fore.normalize(), ARM_END * (sf.y - thin)), q: turn(upper, fore).multiply(qUpper), s: sf };
    const spin = new Quaternion().setFromAxisAngle(new Vector3(0, 0, 1), v(`hand_${side}.rz`) * RAD);
    pose[`hand_${side}`] = { p: hand.clone(), q: spin, s: new Vector3(1, 1, 1) };
  }

  /** Moves a point of the arm out of the body and the head. */
  private clear(p: Vector3, pose: Pose, pad: number): void {
    const { torso, head } = this.rig.solids;
    const body = wayOut(torso, p, pad);
    if (body) p.add(body);
    const { p: at, q } = pose.head!;
    const local = p.clone().sub(at).applyQuaternion(q.clone().invert());
    const face = wayOut(head, local, pad);
    if (face) p.add(face.applyQuaternion(q));
  }

  /**
   * Where the elbow goes. It can swing around the line from shoulder to hand, so it swings to
   * where the arm clears the body and the head. The swing is a weighted mean and not the best
   * one, so it moves smoothly as the hand does. What is still inside after that is pushed out,
   * and the arm stretches to follow.
   */
  private elbow(shoulder: Vector3, hand: Vector3, pole: Vector3, pose: Pose): Vector3 {
    const { torso, head } = this.rig.solids;
    const { p: at, q } = pose.head!;
    const back = q.clone().invert();
    const natural = solveArm(shoulder, hand, pole).elbow;
    const axis = hand.clone().sub(shoulder).normalize();
    const arm = natural.sub(shoulder);
    const swung = (deg: number) => arm.clone().applyAxisAngle(axis, deg * RAD).add(shoulder);
    let [sum, total] = [0, 0];
    for (let deg = -100; deg <= 100; deg += 20) {
      const elbow = swung(deg);
      let blocked = 0;
      for (const [a, b, t] of [[shoulder, elbow, 0.5], [shoulder, elbow, 0.8], [elbow, hand, 0], [elbow, hand, 0.35], [elbow, hand, 0.7]] as const) {
        const p = a.clone().lerp(b, t);
        blocked += depth(torso, p, ARM_PAD) + depth(head, p.sub(at).applyQuaternion(back), ARM_PAD);
      }
      const w = Math.exp(-((deg / 70) ** 2) - 30 * blocked);
      sum += w * deg;
      total += w;
    }
    const elbow = swung(sum / total);
    for (const t of [0, 0.35, 0.65]) {
      const p = elbow.clone().lerp(hand, t);
      const from = p.clone();
      this.clear(p, pose, ARM_PAD);
      elbow.addScaledVector(p.sub(from), 1 / (1 - t * 0.6));
    }
    // Share the stretch: one long segment and one short one would make a spike of the elbow.
    const along = hand.clone().sub(shoulder).normalize();
    for (let i = 0; i < 4; i++) {
      const [lu, lf] = [Math.max(1, elbow.distanceTo(shoulder) / UPPER_ARM), Math.max(1, elbow.distanceTo(hand) / FOREARM)];
      elbow.addScaledVector(along, (lf - lu) * 0.5 * Math.min(UPPER_ARM, FOREARM));
    }
    return elbow;
  }
}

/** Seated: whatever would tilt or squash the whole avatar moves the body and leaves the chair. Rolling stays. */
function plant(o: Offsets) {
  for (const k of ["rx", "ry", "rz", "sy"]) {
    const v = o[`root.${k}`];
    if (!v) continue;
    add(o, `torso.${k}`, v);
    if (k === "sy") add(o, "torso.sx", -v * 0.5);
  }
  for (const k of ["rx", "ry", "rz", "sy", "px", "py"]) delete o[`root.${k}`];
}

/**
 * Two-bone reach. Moves `shoulder` a little after a far target. The elbow bends toward `pole`; past full length both segments stretch a
 * little (clay does), and `hand` is pulled in if even that is not enough.
 */
export function solveArm(shoulder: Vector3, hand: Vector3, pole: Vector3): { elbow: Vector3; stretch: number } {
  const to = hand.clone().sub(shoulder);
  const full = UPPER_ARM + FOREARM;
  const slide = Math.min(SHOULDER_SLIDE, Math.max(0, to.length() - full * 1.15) * 0.4);
  shoulder.addScaledVector(to.normalize(), slide);
  to.copy(hand).sub(shoulder);
  let dist = to.length();
  if (dist > full * MAX_STRETCH) {
    dist = full * MAX_STRETCH;
    hand.copy(shoulder).addScaledVector(to.normalize(), dist);
  }
  dist = Math.max(dist, 0.08);
  const dir = hand.clone().sub(shoulder).normalize();
  const stretch = Math.max(1, dist / (full * 0.995));
  const [a, b] = [UPPER_ARM * stretch, FOREARM * stretch];
  const cos = Math.min(1, Math.max(-1, (a * a + dist * dist - b * b) / (2 * a * dist)));
  const bend = pole.clone().addScaledVector(dir, -pole.dot(dir));
  if (bend.lengthSq() < 1e-6) bend.set(dir.y, -dir.x, 0);
  bend.normalize();
  const elbow = shoulder.clone().addScaledVector(dir, a * cos).addScaledVector(bend, a * Math.sqrt(1 - cos * cos));
  return { elbow, stretch };
}
