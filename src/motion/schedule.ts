import { between, rng } from "./rng.js";
import type { Channel, IdleProgram, PlannedEvent, ScheduledEvent } from "./types.js";

export interface ScheduleOptions {
  /** Chance of starting a second, channel-disjoint event a beat after the first. */
  overlapChance?: number;
  /**
   * Per-load variation. The player passes a fresh random value on each page load, so the
   * same persona plays a different order every visit; tests and exports pass a fixed one.
   */
  salt?: number;
}

interface Option {
  event: PlannedEvent;
  mirror: boolean;
  channels: readonly Channel[];
}

/**
 * Lay out events for the first `seconds` of an idle. Runs in the browser a little ahead
 * of playback; also used offline for previews, exports and tests.
 *
 * It deals from a shuffle bag: every playable clip plays once, in a score-weighted
 * random order, before any clip plays twice. When the bag empties it refills, and the
 * last few clips played stay out of reach, so the seam never repeats either. Cooldowns
 * and channel conflicts are checked at each event's real start time. A clip plays
 * mirrored only where the resolver found the mirror legal (never onto a hand that holds
 * something). Starts snap to the beat; each play gets its own speed and amplitude.
 */
export function scheduleIdle(program: IdleProgram, seconds: number, opts: ScheduleOptions = {}): ScheduledEvent[] {
  const overlap = opts.overlapChance ?? 0.2;
  const r = rng((program.seed ^ Math.imul(opts.salt ?? 0, 0x9e3779b1)) >>> 0);
  const beat = 60 / program.bpm;
  const events = program.events;
  const recentSize = Math.max(1, Math.min(8, Math.floor(events.length / 4)));
  const last = new Map<string, number>();
  const recent: string[] = [];
  const busy: { until: number; channels: readonly Channel[] }[] = [];
  const out: ScheduledEvent[] = [];
  const speedSpread = 0.1 + 0.05 * program.energy;
  let bag = new Set(events.map((e) => e.id));

  const play = (o: Option, start: number): ScheduledEvent => {
    const placed = place(o, start, r, speedSpread, program.squash);
    out.push(placed);
    last.set(o.event.id, start);
    recent.push(o.event.id);
    if (recent.length > recentSize) recent.shift();
    bag.delete(o.event.id);
    if (bag.size === 0) bag = new Set(events.map((e) => e.id));
    busy.push({ until: start + placed.durationSec, channels: o.channels });
    return placed;
  };

  const choose = (at: number): Option | undefined => {
    const taken = new Set(busy.filter((b) => b.until > at).flatMap((b) => b.channels));
    const ok = (e: PlannedEvent) => {
      const prev = last.get(e.id);
      return !recent.includes(e.id) && (prev === undefined || at - prev >= e.cooldownSec);
    };
    // Prefer the bag; fall back to anything allowed so the avatar is never stuck idle.
    for (const pool of [events.filter((e) => bag.has(e.id)), events]) {
      const opts: { o: Option; w: number }[] = [];
      for (const e of pool) {
        if (!ok(e)) continue;
        const forms: Option[] = [{ event: e, mirror: false, channels: e.channels }];
        if (e.mirror) forms.push({ event: e, mirror: true, channels: e.mirror.channels });
        const free = forms.filter((f) => !f.channels.some((c) => taken.has(c)));
        if (free.length) opts.push({ o: free[Math.floor(r() * free.length)]!, w: e.score });
      }
      const total = opts.reduce((s, x) => s + x.w, 0);
      if (total <= 0) continue;
      let x = r() * total;
      for (const c of opts) {
        x -= c.w;
        if (x <= 0) return c.o;
      }
      return opts[opts.length - 1]!.o;
    }
    return undefined;
  };

  let t = between(r, program.gapSec.min, program.gapSec.max);
  while (t < seconds) {
    const start = Math.ceil(t / beat - 1e-9) * beat;
    const first = choose(start);
    if (!first) {
      t = start + beat * 2;
      continue;
    }
    const placed = play(first, start);
    if (r() < overlap) {
      const at = start + beat;
      const second = choose(at);
      if (second) play(second, at);
    }
    t = start + placed.durationSec + between(r, program.gapSec.min, program.gapSec.max);
  }
  return out.sort((a, b) => a.startSec - b.startSec);
}

function place(o: Option, start: number, r: () => number, spread: number, squash: number): ScheduledEvent {
  const e = o.event;
  const speed = round(between(r, 1 - spread, 1 + spread));
  const ik = o.mirror ? e.mirror?.ik : e.ik;
  return {
    id: e.id,
    ...(e.clip ? { clip: e.clip } : {}),
    startSec: round(start),
    durationSec: round(e.durationSec / speed),
    channels: o.channels,
    ...(ik ? { ik } : {}),
    borrows: o.mirror ? e.mirror!.borrows : e.borrows,
    speed,
    amp: round(squash * between(r, 0.8, 1.1)),
    mirror: o.mirror,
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
  let firstRepeatSec = Infinity;
  let early = 0;
  let earlyRepeats = 0;
  for (const e of events) {
    const p = lastAt.get(e.id);
    if (p !== undefined) {
      gaps.push(e.startSec - p);
      if (firstRepeatSec === Infinity) firstRepeatSec = e.startSec;
    }
    if (e.startSec < 300) {
      early++;
      if (p !== undefined) earlyRepeats++;
    }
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
    /** Seconds until the viewer first sees any clip a second time. */
    firstRepeatSec: round(firstRepeatSec),
    /** Share of events in the first five minutes that are repeats. */
    repeatShareFirst5Min: early ? round(earlyRepeats / early) : 0,
    medianRepeatGapSec: round(median),
    minRepeatGapSec: gaps.length ? round(gaps[0]!) : Infinity,
    distinctVariants: exact.size,
  };
}
