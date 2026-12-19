import type { AvatarSpec } from "../persona/schema.js";
import { LIBRARY } from "./library.js";
import { partsFor, tagsOf } from "./parts.js";
import { mirrorChannels, mirrorIk } from "./mirror.js";
import { between, hash32, rng } from "./rng.js";
import type { Behaviour, Channel, IdleProgram, PartManifest, PlannedEvent, PlannedLoop } from "./types.js";

/** Preferred energy (1 calm .. 3 lively) for each expression. */
const MOOD_ENERGY: Record<AvatarSpec["expression"], number> = {
  calm: 1,
  focused: 1.5,
  smile: 2,
  curious: 2,
  determined: 2.5,
  grin: 3,
  surprised: 3,
};

/** How much a clip's amplitude is scaled by the material: clay squashes, vinyl barely does. */
const SQUASH: Record<AvatarSpec["material"], number> = { clay: 1, plasticine: 0.85, "soft-vinyl": 0.65 };

/** A superseded event keeps this share of its score, so the plain version still turns up now and then. */
const SHADOWED = 0.35;

export interface ResolveOptions {
  /** Stable persona id; the seed comes from it so revisions of a persona keep their rhythm. */
  personaId?: string;
  library?: readonly Behaviour[];
  /**
   * Per-behaviour score multipliers from a pluggable selector (see selector.ts), applied
   * once per persona version. Missing ids count as 1; 0 removes a behaviour.
   */
  bias?: Readonly<Record<string, number>>;
}

/**
 * Turn an avatar spec into an idle program. Pure and deterministic: same spec and
 * persona id give the same program on the server and in the browser.
 *
 * 1. Collect tags from every part (traits included).
 * 2. Keep behaviours whose required tags are all present and excluded tags absent.
 * 3. Drop behaviours that need a hand a part is holding, unless the behaviour is about
 *    that part, or the part can rest for a moment (then the hand is borrowed).
 * 4. Score: weight x specificity (more required tags = more bespoke) x energy match.
 * 5. Combos shadow the behaviours they supersede.
 * 6. Pick one base loop, then additive loops with at most weight 1 per channel.
 * 7. Everything left that is an event becomes the scheduler's pool.
 */
export function eligibleBehaviours(spec: AvatarSpec, library: readonly Behaviour[] = LIBRARY): Behaviour[] {
  const parts = partsFor(spec);
  const tagSet = new Set(tagsOf(parts));
  return library.filter(
    (b) =>
      b.requires.every((t) => tagSet.has(t)) &&
      !b.excludes?.some((t) => tagSet.has(t)) &&
      channelAccess(b, parts).ok,
  );
}

export function resolveIdleProgram(spec: AvatarSpec, opts: ResolveOptions = {}): IdleProgram {
  const library = opts.library ?? LIBRARY;
  const parts = partsFor(spec);
  const tags = tagsOf(parts);
  const tagSet = new Set(tags);
  const seed = hash32(opts.personaId ?? JSON.stringify(spec));
  const r = rng(seed);
  const energy = MOOD_ENERGY[spec.expression];

  const eligible: { b: Behaviour; score: number; borrows: Channel[]; mirror: PlannedEvent["mirror"] }[] = [];
  for (const b of library) {
    if (!b.requires.every((t) => tagSet.has(t))) continue;
    if (b.excludes?.some((t) => tagSet.has(t))) continue;
    const access = channelAccess(b, parts);
    if (!access.ok) continue;
    // A selector may re-weigh or drop events only: breathing, loops and blinks always stay.
    const bias = b.kind === "event" ? (opts.bias?.[b.id] ?? 1) : 1;
    if (!(bias > 0)) continue;
    eligible.push({ b, score: score(b, energy) * Math.min(bias, 3), borrows: access.borrows, mirror: mirrorOf(b, parts) });
  }

  const ids = new Set(eligible.map((e) => e.b.id));
  const shadowed = new Set(eligible.flatMap((e) => e.b.supersedes ?? []).filter((id) => ids.has(id)));

  const bpm = Math.round(60 + 15 * energy + between(r, -4, 4));

  // Base loop: the breathing variant closest to the persona's energy.
  const bases = eligible.filter((e) => e.b.layer === "base").sort((a, b) => b.score - a.score || a.b.id.localeCompare(b.b.id));
  const loops: PlannedLoop[] = [];
  const baseLoop = bases[0];
  if (baseLoop) loops.push(planLoop(baseLoop.b, 1, r));

  // Additive loops: a combo loop replaces what it supersedes; each channel carries at most
  // weight 1. Part-specific loops claim their share first, generic drift fills what is left.
  const budget = new Map<Channel, number>();
  const additive = eligible
    .filter((e) => e.b.kind === "loop" && e.b.layer === "additive" && !shadowed.has(e.b.id))
    .sort(
      (a, b) =>
        b.b.requires.length - a.b.requires.length || b.score - a.score || a.b.id.localeCompare(b.b.id),
    );
  for (const e of additive) {
    const room = Math.min(...e.b.channels.map((c) => 1 - (budget.get(c) ?? 0)));
    const w = Math.min(e.b.weight, room);
    if (w <= 0.05) continue;
    for (const c of e.b.channels) budget.set(c, (budget.get(c) ?? 0) + w);
    loops.push(planLoop(e.b, w, r));
  }

  const events: PlannedEvent[] = eligible
    .filter((e) => e.b.kind === "event")
    .map((e) => ({
      id: e.b.id,
      clip: e.b.clip,
      channels: e.b.channels,
      durationSec: e.b.durationSec ?? 2,
      score: round(e.score * (shadowed.has(e.b.id) ? SHADOWED : 1)),
      cooldownSec: e.b.cooldownSec ?? 20,
      ...(e.b.ik ? { ik: e.b.ik } : {}),
      borrows: e.borrows,
      mirror: e.mirror,
    }))
    .sort((a, b) => a.id.localeCompare(b.id));

  const procedural = eligible.filter((e) => e.b.kind === "procedural").map((e) => e.b.id).sort();

  return {
    version: 1,
    seed,
    tags,
    bpm,
    energy,
    squash: SQUASH[spec.material],
    loops,
    events,
    procedural,
    gapSec: { min: round(3 / energy), max: round(10 / energy) },
  };
}

function score(b: Behaviour, energy: number): number {
  // Persona-trait tags (mood:, pose:) count toward specificity like any other tag.
  const specificity = 1 + 0.5 * Math.max(0, b.requires.length - 1) + (b.requires.length > 0 ? 0.25 : 0);
  const fit = Math.exp(-0.8 * Math.abs(b.energy - energy));
  return b.weight * specificity * fit;
}

function channelAccess(b: Behaviour, parts: readonly PartManifest[]): { ok: boolean; borrows: Channel[] } {
  const borrows: Channel[] = [];
  for (const part of parts) {
    for (const hold of part.holds ?? []) {
      if (!b.channels.includes(hold.channel)) continue;
      const about = b.requires.some((t) => part.tags.includes(t));
      if (about) continue;
      if (!hold.rest) return { ok: false, borrows: [] };
      borrows.push(hold.channel);
    }
  }
  return { ok: true, borrows };
}

/** The legal mirrored variant of a behaviour for these parts, or null. */
function mirrorOf(b: Behaviour, parts: readonly PartManifest[]): PlannedEvent["mirror"] {
  if (!b.mirrorable) return null;
  // An interaction with a held part (sip from the mug) stays on the hand that holds it.
  const aboutHolder = parts.some((p) => (p.holds?.length ?? 0) > 0 && b.requires.some((t) => p.tags.includes(t)));
  if (aboutHolder) return null;
  const channels = mirrorChannels(b.channels);
  const ik = b.ik ? mirrorIk(b.ik) : undefined;
  const access = channelAccess({ ...b, channels }, parts);
  if (!access.ok) return null;
  return { channels, ...(ik ? { ik } : {}), borrows: access.borrows };
}

function planLoop(b: Behaviour, weight: number, r: () => number): PlannedLoop {
  const beats = b.beats ?? 8;
  return {
    id: b.id,
    clip: b.clip,
    layer: b.layer,
    channels: b.channels,
    weight: round(weight),
    beats,
    phase: round(between(r, 0, beats)),
  };
}

function round(n: number): number {
  return Math.round(n * 1000) / 1000;
}
