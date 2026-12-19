import type { AvatarSpec } from "../persona/schema.js";
import { LIBRARY } from "./library.js";
import { partsFor, tagsOf } from "./parts.js";
import { mirrorChannels, mirrorIk } from "./mirror.js";
import { between, hash32, rng, round3 } from "./rng.js";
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

/** Event defaults, applied in one place. */
const DEFAULT_COOLDOWN_SEC = 20;
const DEFAULT_DURATION_SEC = 2;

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
 * 3. Drop behaviours that need a channel a part is holding, unless the behaviour is about
 *    that part, or the part can rest for a moment (then the channel is borrowed), and
 *    behaviours that reach for an anchor a part covers (no scratching under a cap).
 * 4. Score: weight x specificity (more required tags = more bespoke) x energy match.
 * 5. Combos shadow the behaviours they supersede.
 * 6. Pick one base loop, then additive loops with at most weight 1 per channel.
 * 7. Everything left that is an event becomes the scheduler's pool.
 */
export function resolveIdleProgram(spec: AvatarSpec, opts: ResolveOptions = {}): IdleProgram {
  const parts = partsFor(spec);
  const tags = tagsOf(parts);
  const seed = hash32(opts.personaId ?? JSON.stringify(spec));
  const r = rng(seed);
  const energy = MOOD_ENERGY[spec.expression];

  const eligible = assess(parts, opts.library ?? LIBRARY).flatMap(({ b, borrows }) => {
    // A selector may re-weigh or drop events only: breathing, loops and blinks always stay.
    const bias = b.kind === "event" ? (opts.bias?.[b.id] ?? 1) : 1;
    if (!(bias > 0)) return [];
    return [{ b, borrows, score: score(b, energy) * Math.min(bias, 3), mirror: mirrorOf(b, parts) }];
  });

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
      channels: e.b.channels,
      durationSec: e.b.durationSec ?? DEFAULT_DURATION_SEC,
      score: round3(e.score * (shadowed.has(e.b.id) ? SHADOWED : 1)),
      cooldownSec: e.b.cooldownSec ?? DEFAULT_COOLDOWN_SEC,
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
    gapSec: { min: round3(3 / energy), max: round3(10 / energy) },
  };
}

function score(b: Behaviour, energy: number): number {
  // Persona-trait tags (mood:, pose:) count toward specificity like any other tag.
  const specificity = 1 + 0.5 * Math.max(0, b.requires.length - 1) + (b.requires.length > 0 ? 0.25 : 0);
  const fit = Math.exp(-0.8 * Math.abs(b.energy - energy));
  return b.weight * specificity * fit;
}

/** Behaviours the rules allow for this avatar, before scoring. What a selector is shown. */
export function eligibleBehaviours(spec: AvatarSpec, library: readonly Behaviour[] = LIBRARY): Behaviour[] {
  return assess(partsFor(spec), library).map((e) => e.b);
}

/** Steps 2 and 3 for every behaviour: the one eligibility rule the resolver and selectors share. */
function assess(parts: readonly PartManifest[], library: readonly Behaviour[]): { b: Behaviour; borrows: Channel[] }[] {
  const tagSet = new Set(parts.flatMap((p) => p.tags));
  const covered = new Set(parts.flatMap((p) => p.covers ?? []));
  const out: { b: Behaviour; borrows: Channel[] }[] = [];
  for (const b of library) {
    if (!b.requires.every((t) => tagSet.has(t))) continue;
    if (b.excludes?.some((t) => tagSet.has(t))) continue;
    if (b.ik && Object.values(b.ik).some((a) => covered.has(a!))) continue;
    const borrows = channelAccess(b.requires, b.channels, parts);
    if (borrows) out.push({ b, borrows });
  }
  return out;
}

const isAbout = (requires: readonly string[], part: PartManifest) => requires.some((t) => part.tags.includes(t));

/** Channels to borrow from resting parts, or null if a part holds a channel the behaviour needs. */
function channelAccess(requires: readonly string[], channels: readonly Channel[], parts: readonly PartManifest[]): Channel[] | null {
  const borrows: Channel[] = [];
  for (const part of parts) {
    for (const hold of part.holds ?? []) {
      if (!channels.includes(hold.channel) || isAbout(requires, part)) continue;
      if (!hold.rest) return null;
      borrows.push(hold.channel);
    }
  }
  return borrows;
}

/** The legal mirrored variant of a behaviour for these parts, or null. */
function mirrorOf(b: Behaviour, parts: readonly PartManifest[]): PlannedEvent["mirror"] {
  if (!b.mirrorable) return null;
  // An interaction with a held part (sip from the mug) stays on the hand that holds it.
  if (parts.some((p) => p.holds?.length && isAbout(b.requires, p))) return null;
  const channels = mirrorChannels(b.channels);
  const borrows = channelAccess(b.requires, channels, parts);
  if (!borrows) return null;
  return { channels, ...(b.ik ? { ik: mirrorIk(b.ik) } : {}), borrows };
}

function planLoop(b: Behaviour, weight: number, r: () => number): PlannedLoop {
  const beats = b.beats ?? 8;
  return {
    id: b.id,
    layer: b.layer,
    channels: b.channels,
    weight: round3(weight),
    beats,
    phase: round3(between(r, 0, beats)),
  };
}
