import { between, rng } from "./rng.js";
import type { Channel, IdleProgram, PlannedEvent, ScheduledEvent } from "./types.js";

export interface ScheduleOptions {
  /** Seconds after which a clip's recency penalty has mostly worn off. */
  recencyTauSec?: number;
  /** Chance of starting a second, channel-disjoint event alongside the first. */
  overlapChance?: number;
  /** Extra seed, e.g. a session counter, for a different but still reproducible run. */
  salt?: number;
}

/**
 * Lay out events for the first `seconds` of an idle. Runs in the browser a few events
 * ahead of playback; also used offline for previews, exports and tests.
 *
 * Choice is weighted by the program's scores, times a recency factor that is 0 right
 * after a clip plays and climbs back to 1, so a clip that just played is the least
 * likely pick. Hard cooldowns still apply. Starts snap to the beat so loops and
 * events feel like one performance. Each play gets its own speed, amplitude and
 * mirroring, so a repeat of a clip rarely looks identical.
 */
export function scheduleIdle(program: IdleProgram, seconds: number, opts: ScheduleOptions = {}): ScheduledEvent[] {
  const tau = opts.recencyTauSec ?? 90;
  const overlap = opts.overlapChance ?? 0.2;
  const r = rng((program.seed ^ Math.imul(opts.salt ?? 0, 0x9e3779b1)) >>> 0);
  const beat = 60 / program.bpm;
  const last = new Map<string, number>();
  const busy: { until: number; channels: readonly Channel[] }[] = [];
  const out: ScheduledEvent[] = [];
  const speedSpread = 0.1 + 0.05 * program.energy;

  let t = between(r, program.gapSec.min, program.gapSec.max);
  while (t < seconds) {
    const start = Math.ceil(t / beat) * beat;
    const first = pick(program.events, start, last, busy, tau, r);
    if (!first) {
      t = start + beat * 2;
      continue;
    }
    const placed = place(first, start, r, speedSpread, program.squash);
    out.push(placed);
    last.set(first.id, start);
    busy.push({ until: start + placed.durationSec, channels: first.channels });

    if (r() < overlap) {
      const second = pick(program.events, start, last, busy, tau, r);
      if (second) {
        const p2 = place(second, start + beat, r, speedSpread, program.squash);
        out.push(p2);
        last.set(second.id, start);
        busy.push({ until: start + beat + p2.durationSec, channels: second.channels });
      }
    }
    t = start + placed.durationSec + between(r, program.gapSec.min, program.gapSec.max);
  }
  return out;
}

function pick(
  events: readonly PlannedEvent[],
  at: number,
  last: Map<string, number>,
  busy: { until: number; channels: readonly Channel[] }[],
  tau: number,
  r: () => number,
): PlannedEvent | undefined {
  const taken = new Set(busy.filter((b) => b.until > at).flatMap((b) => b.channels));
  let total = 0;
  const weights = events.map((e) => {
    const prev = last.get(e.id);
    if (prev !== undefined && at - prev < e.cooldownSec) return 0;
    if (e.channels.some((c) => taken.has(c))) return 0;
    const recency = prev === undefined ? 1 : 1 - Math.exp(-(at - prev) / tau);
    const w = e.score * recency;
    total += w;
    return w;
  });
  if (total <= 0) return undefined;
  let x = r() * total;
  for (let i = 0; i < events.length; i++) {
    x -= weights[i]!;
    if (x <= 0) return events[i];
  }
  return events[events.length - 1];
}

function place(e: PlannedEvent, start: number, r: () => number, spread: number, squash: number): ScheduledEvent {
  const speed = round(between(r, 1 - spread, 1 + spread));
  return {
    id: e.id,
    ...(e.clip ? { clip: e.clip } : {}),
    startSec: round(start),
    durationSec: round(e.durationSec / speed),
    channels: e.channels,
    speed,
    amp: round(squash * between(r, 0.8, 1.1)),
    mirror: e.mirrorable && r() < 0.5,
  };
}

function round(n: number): number {
  return Math.round(n * 1000) / 1000;
}

/** Repeat statistics for a schedule: what "repeats feel rare" means in numbers. */
export function repeatStats(events: readonly ScheduledEvent[]) {
  const gaps: number[] = [];
  const lastAt = new Map<string, number>();
  let backToBack = 0;
  let prevId: string | undefined;
  for (const e of events) {
    const p = lastAt.get(e.id);
    if (p !== undefined) gaps.push(e.startSec - p);
    lastAt.set(e.id, e.startSec);
    if (e.id === prevId) backToBack++;
    prevId = e.id;
  }
  gaps.sort((a, b) => a - b);
  const median = gaps.length ? gaps[Math.floor(gaps.length / 2)]! : Infinity;
  const exact = new Set(events.map((e) => `${e.id}|${e.mirror}|${Math.round(e.speed * 20)}`));
  return {
    events: events.length,
    distinctClips: lastAt.size,
    backToBack,
    medianRepeatGapSec: round(median),
    minRepeatGapSec: gaps.length ? round(gaps[0]!) : Infinity,
    distinctVariants: exact.size,
  };
}
