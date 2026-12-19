import { between, rng, round3 } from "./rng.js";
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

/** One way to play an event: as authored, or mirrored where the resolver allowed it. */
interface Form {
  readonly event: PlannedEvent;
  readonly mirror: boolean;
  readonly channels: readonly Channel[];
}

/**
 * Lays out an idle, a window at a time. The player keeps one per avatar and calls
 * `next(t)` a little ahead of playback; nothing is replanned and memory stays flat.
 *
 * It deals from a shuffle bag: every playable clip plays once, in a score-weighted
 * random order, before any clip plays twice. When the bag empties it refills, and the
 * last few clips played stay out of reach, so the seam never repeats either. Cooldowns
 * and channel conflicts are checked at each event's real start time. A clip plays
 * mirrored only where the resolver found the mirror legal (never onto a hand that holds
 * something). Starts snap to the beat; each play gets its own speed and amplitude.
 */
export class IdleScheduler {
  private readonly r: () => number;
  private readonly beat: number;
  private readonly forms: readonly (readonly Form[])[];
  private readonly recentSize: number;
  private readonly overlap: number;
  private readonly speedSpread: number;
  private readonly last = new Map<string, number>();
  private readonly recent: string[] = [];
  /** When each channel frees up. */
  private readonly busyUntil = new Map<Channel, number>();
  private bag: Set<string>;
  private t: number;

  constructor(private readonly program: IdleProgram, opts: ScheduleOptions = {}) {
    this.r = rng((program.seed ^ Math.imul(opts.salt ?? 0, 0x9e3779b1)) >>> 0);
    this.beat = 60 / program.bpm;
    this.overlap = opts.overlapChance ?? 0.2;
    this.speedSpread = 0.1 + 0.05 * program.energy;
    this.recentSize = Math.max(1, Math.min(8, Math.floor(program.events.length / 4)));
    this.forms = program.events.map((event) => [
      { event, mirror: false, channels: event.channels },
      ...(event.mirror ? [{ event, mirror: true, channels: event.mirror.channels }] : []),
    ]);
    this.bag = new Set(program.events.map((e) => e.id));
    this.t = between(this.r, program.gapSec.min, program.gapSec.max);
  }

  /** Events that start before `untilSec`, continuing from the previous call. */
  next(untilSec: number): ScheduledEvent[] {
    const out: ScheduledEvent[] = [];
    const { gapSec } = this.program;
    while (this.t < untilSec) {
      const start = Math.ceil(this.t / this.beat - 1e-9) * this.beat;
      const first = this.choose(start);
      if (!first) {
        this.t = start + this.beat * 2;
        continue;
      }
      const placed = this.play(first, start);
      out.push(placed);
      if (this.r() < this.overlap) {
        const at = start + this.beat;
        const second = this.choose(at);
        if (second) out.push(this.play(second, at));
      }
      this.t = start + placed.durationSec + between(this.r, gapSec.min, gapSec.max);
    }
    return out.sort((a, b) => a.startSec - b.startSec);
  }

  private choose(at: number): Form | undefined {
    const allowed = (e: PlannedEvent) => {
      const prev = this.last.get(e.id);
      return !this.recent.includes(e.id) && (prev === undefined || at - prev >= e.cooldownSec);
    };
    const free = (f: Form) => f.channels.every((c) => (this.busyUntil.get(c) ?? 0) <= at);
    // Prefer the bag; fall back to anything allowed so the avatar is never stuck idle.
    for (const fromBag of [true, false]) {
      const options: Form[] = [];
      let total = 0;
      for (const forms of this.forms) {
        const e = forms[0]!.event;
        if ((fromBag && !this.bag.has(e.id)) || !allowed(e)) continue;
        const usable = forms.filter(free);
        if (!usable.length) continue;
        options.push(usable[Math.floor(this.r() * usable.length)]!);
        total += e.score;
      }
      if (total <= 0) continue;
      let x = this.r() * total;
      for (const o of options) {
        x -= o.event.score;
        if (x <= 0) return o;
      }
      return options[options.length - 1];
    }
    return undefined;
  }

  private play(f: Form, start: number): ScheduledEvent {
    const e = f.event;
    const speed = round3(between(this.r, 1 - this.speedSpread, 1 + this.speedSpread));
    const placed: ScheduledEvent = {
      id: e.id,
      startSec: round3(start),
      durationSec: round3(e.durationSec / speed),
      channels: f.channels,
      ...((f.mirror ? e.mirror?.ik : e.ik) ? { ik: f.mirror ? e.mirror!.ik! : e.ik! } : {}),
      borrows: f.mirror ? e.mirror!.borrows : e.borrows,
      speed,
      amp: round3(this.program.squash * between(this.r, 0.8, 1.1)),
      mirror: f.mirror,
    };
    this.last.set(e.id, start);
    this.recent.push(e.id);
    if (this.recent.length > this.recentSize) this.recent.shift();
    this.bag.delete(e.id);
    if (this.bag.size === 0) this.bag = new Set(this.program.events.map((x) => x.id));
    for (const c of f.channels) this.busyUntil.set(c, start + placed.durationSec);
    return placed;
  }
}

/** The first `seconds` of an idle in one call: previews, exports and tests. */
export function scheduleIdle(program: IdleProgram, seconds: number, opts: ScheduleOptions = {}): ScheduledEvent[] {
  return new IdleScheduler(program, opts).next(seconds);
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
  const exact = new Set(events.map((e) => `${e.id}|${e.mirror}|${Math.round(e.speed * 20)}`));
  return {
    events: events.length,
    distinctClips: lastAt.size,
    backToBack,
    /** Seconds until the viewer first sees any clip a second time. */
    firstRepeatSec: round3(firstRepeatSec),
    /** Share of events in the first five minutes that are repeats. */
    repeatShareFirst5Min: early ? round3(earlyRepeats / early) : 0,
    medianRepeatGapSec: gaps.length ? round3(gaps[Math.floor(gaps.length / 2)]!) : Infinity,
    minRepeatGapSec: gaps.length ? round3(gaps[0]!) : Infinity,
    distinctVariants: exact.size,
  };
}
