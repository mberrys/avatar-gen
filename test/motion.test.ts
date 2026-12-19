import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import { Persona, type AvatarSpec } from "../src/persona/schema.js";
import {
  FAMILIES,
  LIBRARY,
  eligibleBehaviours,
  repeatStats,
  resolveIdleProgram,
  sanitizeBias,
  scheduleIdle,
} from "../src/motion/index.js";
import { fixture } from "./helpers.js";

const PERSONA = Persona.parse(JSON.parse(readFileSync(fixture("persona.json"), "utf8")));
const BASE: AvatarSpec = PERSONA.avatar;

const spec = (over: Partial<AvatarSpec>): AvatarSpec => ({ ...BASE, ...over });
const DEV = spec({
  hair: { style: "short", color: "#2b1b12" },
  eyes: "glasses",
  expression: "curious",
  accessories: ["headphones", "lanyard", "watch"],
  prop: { kind: "laptop", color: "#2d2d3a" },
  pose: "holding-prop",
});
const MUG = spec({ accessories: ["watch"], prop: { kind: "coffee-mug", color: "#ffffff" }, pose: "holding-prop" });

describe("behaviour library", () => {
  it("holds about 100 behaviours with unique ids", () => {
    expect(LIBRARY.length).toBeGreaterThanOrEqual(100);
    expect(new Set(LIBRARY.map((b) => b.id)).size).toBe(LIBRARY.length);
  });

  it("names a clip for every non-procedural behaviour and a duration for every event", () => {
    for (const b of LIBRARY) {
      if (b.kind !== "procedural") expect(b.clip, b.id).toBeTruthy();
      if (b.kind === "event") expect(b.durationSec, b.id).toBeGreaterThan(0);
    }
  });

  it("only supersedes behaviours that exist", () => {
    const ids = new Set(LIBRARY.map((b) => b.id));
    for (const b of LIBRARY) for (const s of b.supersedes ?? []) expect(ids.has(s), `${b.id} -> ${s}`).toBe(true);
  });

  it("makes every combo need tags from two different parts", () => {
    for (const b of FAMILIES.combos) expect(b.requires.length).toBeGreaterThanOrEqual(2);
  });
});

describe("resolveIdleProgram", () => {
  it("is deterministic for the same spec and persona id", () => {
    const a = resolveIdleProgram(DEV, { personaId: "p1" });
    const b = resolveIdleProgram(DEV, { personaId: "p1" });
    expect(a).toEqual(b);
    expect(resolveIdleProgram(DEV, { personaId: "p2" }).seed).not.toBe(a.seed);
  });

  it("lets parts share clips through tags (every pair of glasses gets push-glasses-up)", () => {
    const ids = resolveIdleProgram(DEV).events.map((e) => e.id);
    expect(ids).toContain("push_glasses_up");
    expect(ids).toContain("check_watch");
    expect(resolveIdleProgram(spec({ eyes: "dots" })).events.map((e) => e.id)).not.toContain("push_glasses_up");
  });

  it("turns two parts into a combo and shadows what the combo replaces", () => {
    const p = resolveIdleProgram(DEV);
    const loops = p.loops.map((l) => l.id);
    expect(loops).toContain("type_on_beat");
    expect(loops).not.toContain("music_bob");
    const alone = resolveIdleProgram(spec({ ...DEV, prop: { kind: "none", color: "#000000" } }));
    expect(alone.loops.map((l) => l.id)).toContain("music_bob");
  });

  it("never gives a hand that holds a mug a clip about something else", () => {
    const p = resolveIdleProgram(MUG);
    for (const e of p.events) {
      if (!e.channels.includes("hand_R")) continue;
      const b = LIBRARY.find((x) => x.id === e.id)!;
      expect(b.requires.some((t) => ["handheld", "drink"].includes(t)), e.id).toBe(true);
    }
    expect(p.events.map((e) => e.id)).toContain("sip");
    expect(p.events.map((e) => e.id)).not.toContain("stretch_arms");
  });

  it("borrows a hand from a prop that can rest (a laptop) and says so", () => {
    const watch = resolveIdleProgram(DEV).events.find((e) => e.id === "check_watch")!;
    expect(watch.borrows).toEqual(["hand_L"]);
  });

  it("keeps additive loop weight at most 1 per channel", () => {
    const p = resolveIdleProgram(DEV);
    const per = new Map<string, number>();
    for (const l of p.loops.filter((x) => x.layer === "additive"))
      for (const c of l.channels) per.set(c, (per.get(c) ?? 0) + l.weight);
    for (const [c, w] of per) expect(w, c).toBeLessThanOrEqual(1.0001);
  });

  it("maps mood to tempo and energy", () => {
    const calm = resolveIdleProgram(spec({ expression: "calm" }), { personaId: "x" });
    const grin = resolveIdleProgram(spec({ expression: "grin" }), { personaId: "x" });
    expect(grin.bpm).toBeGreaterThan(calm.bpm);
    expect(grin.gapSec.max).toBeLessThan(calm.gapSec.max);
  });

  it("applies a selector's bias and drops behaviours weighed 0", () => {
    const eligible = eligibleBehaviours(DEV);
    const bias = sanitizeBias({ sip: 2, push_glasses_up: 0, check_watch: 2.5, made_up: 3, type_burst: "x" }, eligible);
    expect(bias).toEqual({ push_glasses_up: 0, check_watch: 2.5 });
    const plain = resolveIdleProgram(DEV);
    const biased = resolveIdleProgram(DEV, { bias });
    expect(biased.events.map((e) => e.id)).not.toContain("push_glasses_up");
    const score = (p: typeof plain) => p.events.find((e) => e.id === "check_watch")!.score;
    expect(score(biased)).toBeCloseTo(score(plain) * 2.5, 2);
  });
});

describe("scheduleIdle", () => {
  const program = resolveIdleProgram(DEV, { personaId: "dev" });
  const events = scheduleIdle(program, 1800);

  it("is reproducible", () => {
    expect(scheduleIdle(program, 600)).toEqual(scheduleIdle(program, 600));
    expect(scheduleIdle(program, 600, { salt: 1 })).not.toEqual(scheduleIdle(program, 600));
  });

  it("never plays the same clip back to back and respects cooldowns", () => {
    const stats = repeatStats(events);
    expect(stats.backToBack).toBe(0);
    const last = new Map<string, number>();
    for (const e of events) {
      const p = last.get(e.id);
      const cd = program.events.find((x) => x.id === e.id)!.cooldownSec;
      if (p !== undefined) expect(e.startSec - p).toBeGreaterThanOrEqual(cd - 1e-6);
      last.set(e.id, e.startSec);
    }
  });

  it("never runs two events on the same channel at once", () => {
    for (let i = 0; i < events.length; i++) {
      for (let j = i + 1; j < events.length; j++) {
        const a = events[i]!;
        const b = events[j]!;
        if (b.startSec >= a.startSec + a.durationSec) continue;
        if (a.startSec >= b.startSec + b.durationSec) continue;
        expect(a.channels.some((c) => b.channels.includes(c)), `${a.id} vs ${b.id}`).toBe(false);
      }
    }
  });

  it("snaps starts to the beat", () => {
    const beat = 60 / program.bpm;
    for (const e of events) {
      const k = e.startSec / beat;
      expect(Math.abs(k - Math.round(k))).toBeLessThan(0.01);
    }
  });

  it("makes repeats rare over half an hour", () => {
    const stats = repeatStats(events);
    expect(stats.distinctClips).toBeGreaterThanOrEqual(35);
    expect(stats.medianRepeatGapSec).toBeGreaterThan(90);
  });
});
