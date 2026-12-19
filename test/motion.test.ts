import { readFileSync } from "node:fs";
import { beforeAll, describe, expect, it } from "vitest";
import * as S from "../src/persona/schema.js";
import { Persona, type AvatarSpec } from "../src/persona/schema.js";
import { rng } from "../src/motion/rng.js";
import { partsFor } from "../src/motion/parts.js";
import {
  FAMILIES,
  LIBRARY,
  eligibleBehaviours,
  repeatStats,
  resolveIdleProgram,
  sanitizeBias,
  resolveWithSelector,
  type ClipSelector,
  type IdleProgram,
  type ScheduledEvent,
  IdleScheduler,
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
/** Uniformly random avatars from the closed lists, seeded so the suite is reproducible. */
function randomSpecs(n: number, seed = 7): AvatarSpec[] {
  const r = rng(seed);
  const pick = <T,>(a: readonly T[]) => a[Math.floor(r() * a.length)]!;
  return Array.from({ length: n }, () => {
    const acc = new Set<AvatarSpec["accessories"][number]>();
    const k = Math.floor(r() * 4);
    while (acc.size < k) acc.add(pick(S.ACCESSORIES.filter((a) => a !== "none")));
    return spec({
      bodyShape: pick(S.BODY_SHAPES),
      headShape: pick(S.HEAD_SHAPES),
      hair: { style: pick(S.HAIR_STYLES), color: "#000000" },
      eyes: pick(S.EYE_STYLES),
      expression: pick(S.EXPRESSIONS),
      outfit: { top: pick(S.TOPS), color: "#000000", pattern: "plain" },
      accessories: [...acc],
      prop: { kind: pick(S.PROPS), color: "#000000" },
      pose: pick(S.POSES),
      material: pick(S.MATERIALS),
      headCovering: r() < 0.15 ? pick(S.HEAD_COVERINGS) : "none",
      facialHair: r() < 0.3 ? pick(S.FACIAL_HAIR) : "none",
      mobility: r() < 0.1 ? "wheelchair" : "standing",
      assistive: r() < 0.1 ? [pick(S.ASSISTIVE)] : [],
    });
  });
}
const POPULATION = randomSpecs(300);
const BY_ID = new Map(LIBRARY.map((b) => [b.id, b]));
const median = (a: number[]) => [...a].sort((x, y) => x - y)[Math.floor(a.length / 2)]!;
const pct = (a: number[], p: number) => [...a].sort((x, y) => x - y)[Math.floor(a.length * p)]!;

const MUG = spec({ accessories: ["watch"], prop: { kind: "coffee-mug", color: "#ffffff" }, pose: "holding-prop" });

describe("behaviour library", () => {
  it("holds 150+ behaviours with unique ids", () => {
    expect(LIBRARY.length).toBeGreaterThanOrEqual(150);
    expect(new Set(LIBRARY.map((b) => b.id)).size).toBe(LIBRARY.length);
  });

  it("gives every event a duration", () => {
    for (const b of LIBRARY) if (b.kind === "event") expect(b.durationSec, b.id).toBeGreaterThan(0);
  });

  it("only supersedes behaviours that exist", () => {
    const ids = new Set(LIBRARY.map((b) => b.id));
    for (const b of LIBRARY) for (const s of b.supersedes ?? []) expect(ids.has(s), `${b.id} -> ${s}`).toBe(true);
  });

  it("makes every combo need tags from two different parts", () => {
    for (const b of FAMILIES.combos) expect(b.requires.length).toBeGreaterThanOrEqual(2);
  });

  it("can reach every behaviour from some avatar", () => {
    const specs = randomSpecs(4000, 11);
    const tagsProvided = new Set(specs.flatMap((s) => partsFor(s).flatMap((p) => p.tags)));
    const reached = new Set(specs.flatMap((s) => eligibleBehaviours(s).map((b) => b.id)));
    const unreachable = LIBRARY.filter((b) => !reached.has(b.id)).map((b) => b.id);
    expect(unreachable).toEqual([]);
    // Every required tag must come from some part.
    const orphan = LIBRARY.flatMap((b) => b.requires).filter((t) => !tagsProvided.has(t));
    expect(orphan).toEqual([]);
  });

  it("never lets identity tags choose behaviour (body, head shape)", () => {
    for (const b of LIBRARY)
      for (const t of [...b.requires, ...(b.excludes ?? [])]) expect(t, b.id).not.toMatch(/^(body|head):/);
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

  it("keeps hair clips off bald avatars with dangling accessories", () => {
    const bald = spec({ hair: { style: "bald", color: "#000000" }, accessories: ["lanyard", "earrings"] });
    const p = resolveIdleProgram(bald);
    expect(p.events.map((e) => e.id)).not.toContain("hair_tuck");
    expect(p.procedural).toContain("dangle_spring");
    expect(p.procedural).not.toContain("hair_spring");
  });

  it("keeps hair-touch clips off a hijab, turban or headwrap, and gives the covering its own", () => {
    for (const headCovering of ["hijab", "turban", "headwrap"] as const) {
      const p = resolveIdleProgram(spec({ hair: { style: "long", color: "#000000" }, headCovering }));
      const ids = p.events.map((e) => e.id);
      for (const id of ["hair_tuck", "hair_flip", "scratch_head", "pat_hair", "twirl_loc"]) expect(ids, `${headCovering} ${id}`).not.toContain(id);
      expect(ids).toContain("adjust_covering");
      expect(p.procedural).not.toContain("hair_spring");
    }
  });

  it("never moves the feet of a wheelchair user, and keeps the pool full with seated clips", () => {
    const p = resolveIdleProgram(spec({ mobility: "wheelchair" }));
    for (const e of p.events) {
      expect(e.channels.some((c) => c.startsWith("foot_")), e.id).toBe(false);
      if (e.mirror) expect(e.mirror.channels.some((c) => c.startsWith("foot_")), e.id).toBe(false);
    }
    const ids = p.events.map((e) => e.id);
    expect(ids).toEqual(expect.arrayContaining(["wheel_nudge", "seated_lean_back"]));
    expect(ids).not.toContain("small_hop");
  });

  it("never reaches for an anchor a part covers (no patting hair under a cap or kippah)", () => {
    for (const over of [{ accessories: ["cap"] }, { headCovering: "kippah" }] as Partial<AvatarSpec>[]) {
      const ids = resolveIdleProgram(spec({ hair: { style: "short", color: "#000000" }, ...over })).events.map((e) => e.id);
      expect(ids).not.toContain("pat_hair");
      expect(ids).not.toContain("scratch_head");
    }
  });

  it("gives textured hair and facial hair their own care clips", () => {
    expect(resolveIdleProgram(spec({ hair: { style: "locs", color: "#000000" } })).events.map((e) => e.id)).toContain("twirl_loc");
    expect(resolveIdleProgram(spec({ facialHair: "beard" })).events.map((e) => e.id)).toContain("stroke_beard");
  });

  it("only types on a laptop in the holding pose", () => {
    const waving = resolveIdleProgram(spec({ ...DEV, pose: "wave" }));
    expect(waving.loops.map((l) => l.id)).not.toContain("type_on_beat");
    expect(waving.events.map((e) => e.id)).not.toContain("type_burst");
  });

  it("never mirrors a clip onto a hand that holds something", () => {
    const p = resolveIdleProgram(MUG);
    for (const e of p.events) {
      if (!e.mirror) continue;
      expect(e.mirror.channels, e.id).not.toContain("hand_R");
    }
    expect(p.events.find((e) => e.id === "sip")!.mirror).toBeNull();
    const tuck = resolveIdleProgram(spec({ hair: { style: "long", color: "#000000" }, prop: { kind: "none", color: "#000000" } }))
      .events.find((e) => e.id === "hair_tuck")!;
    expect(tuck.mirror?.ik).toEqual({ hand_R: "ear_R" });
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
      const b = BY_ID.get(e.id)!;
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
    const bias = sanitizeBias(
      { sip: 2, push_glasses_up: 0, check_watch: 2.5, made_up: 3, type_burst: "x", breathe_soft: 0, blink: 0 },
      eligible,
    );
    expect(bias).toEqual({ push_glasses_up: 0, check_watch: 2.5, breathe_soft: 0, blink: 0 });
    const plain = resolveIdleProgram(DEV);
    const biased = resolveIdleProgram(DEV, { bias });
    expect(biased.events.map((e) => e.id)).not.toContain("push_glasses_up");
    const score = (p: typeof plain) => p.events.find((e) => e.id === "check_watch")!.score;
    expect(score(biased)).toBeCloseTo(score(plain) * 2.5, 2);
    // Breathing and blinking survive any bias.
    expect(biased.loops.map((l) => l.id)).toContain("breathe_soft");
    expect(biased.procedural).toContain("blink");
  });
});

describe("resolveWithSelector", () => {
  it("calls the selector once, keeps its answer in bounds, and returns what to store", async () => {
    let calls = 0;
    const fake: ClipSelector = {
      name: "fake",
      async weigh() {
        calls++;
        return { check_watch: 9, nonsense: 2, breathe_soft: 0 };
      },
    };
    const persona = { ...PERSONA, avatar: DEV };
    const { program, motion } = await resolveWithSelector(persona, fake, "p1");
    expect(calls).toBe(1);
    expect(motion).toEqual({ selector: "fake", bias: { check_watch: 3 } });
    expect(program).toEqual(resolveIdleProgram(DEV, { personaId: "p1", bias: motion.bias }));
  });
});

describe("scheduleIdle", () => {
  const program = resolveIdleProgram(DEV, { personaId: "dev" });
  let schedules: { p: IdleProgram; events: ScheduledEvent[]; stats: ReturnType<typeof repeatStats> }[] = [];
  beforeAll(() => {
    schedules = POPULATION.map((sp, i) => {
      const p = resolveIdleProgram(sp, { personaId: `p${i}` });
      const events = scheduleIdle(p, 600);
      return { p, events, stats: repeatStats(events) };
    });
  });

  it("plans incrementally: windows of next() add up to the one-shot schedule", () => {
    const s = new IdleScheduler(program);
    const windows = [30, 60, 90, 300, 600].flatMap((t) => s.next(t));
    expect(windows).toEqual(scheduleIdle(program, 600));
  });

  it("is reproducible, and a different salt (a new page load) changes the order", () => {
    expect(scheduleIdle(program, 600)).toEqual(scheduleIdle(program, 600));
    const a = scheduleIdle(program, 120, { salt: 1 }).map((e) => e.id);
    const b = scheduleIdle(program, 120, { salt: 2 }).map((e) => e.id);
    expect(a).not.toEqual(b);
  });

  it("never repeats back to back and never breaks a cooldown, across 300 random avatars", () => {
    for (const { p, events, stats } of schedules) {
      expect(stats.backToBack).toBe(0);
      const cooldown = new Map(p.events.map((e) => [e.id, e.cooldownSec]));
      const last = new Map<string, number>();
      for (const e of events) {
        const prev = last.get(e.id);
        const cd = cooldown.get(e.id)!;
        if (prev !== undefined) expect(e.startSec - prev, e.id).toBeGreaterThanOrEqual(cd - 1e-6);
        last.set(e.id, e.startSec);
      }
    }
  });

  it("never runs two events on the same channel at once, mirrored plays included", () => {
    for (const { events } of schedules) {
      for (let i = 0; i < events.length; i++) {
        for (let j = i + 1; j < events.length && j < i + 6; j++) {
          const a = events[i]!;
          const b = events[j]!;
          if (b.startSec >= a.startSec + a.durationSec - 1e-6) continue;
          expect(a.channels.some((c) => b.channels.includes(c)), `${a.id} vs ${b.id}`).toBe(false);
        }
      }
    }
  });

  it("never plays on a hand a part holds unless the clip is about that part or the part can rest", () => {
    POPULATION.forEach((sp, i) => {
      const parts = partsFor(sp);
      for (const e of schedules[i]!.events) {
        const b = BY_ID.get(e.id)!;
        for (const part of parts)
          for (const h of part.holds ?? []) {
            if (h.rest || !e.channels.includes(h.channel)) continue;
            expect(b.requires.some((t) => part.tags.includes(t)), `${e.id} on ${h.channel} of ${part.part}`).toBe(true);
          }
      }
    });
  });

  it("snaps starts to the beat", () => {
    const beat = 60 / program.bpm;
    for (const e of scheduleIdle(program, 600)) {
      const k = e.startSec / beat;
      expect(Math.abs(k - Math.round(k))).toBeLessThan(0.01);
    }
  });

  it("meets the repeat budget: pool of 50+, first repeat after 3+ minutes (medians over 300 avatars)", () => {
    const pools = schedules.map((s) => s.p.events.length);
    const first = schedules.map((s) => s.stats.firstRepeatSec);
    const share = schedules.map((s) => s.stats.repeatShareFirst5Min);
    expect(median(pools)).toBeGreaterThanOrEqual(50);
    expect(pct(pools, 0.05)).toBeGreaterThanOrEqual(40);
    expect(median(first)).toBeGreaterThanOrEqual(180);
    expect(pct(first, 0.05)).toBeGreaterThanOrEqual(120);
    expect(median(share)).toBeLessThanOrEqual(0.2);
  });
});

describe("appearance schema", () => {
  it("snaps any skin hex to the curated scale and loads the old body name", () => {
    const a = S.AvatarSpec.parse({ ...BASE, skinTone: "#00ff00", bodyShape: "chunky" });
    expect(S.SKIN_TONES).toContain(a.skinTone);
    expect(a.bodyShape).toBe("stocky");
    expect(S.SKIN_TONES).toHaveLength(19);
    expect(S.AvatarSpec.parse({ ...BASE, skinTone: "#292420" }).skinTone).toBe("#292420");
  });

  it("defaults the new fields so older persona versions still load", () => {
    const a = S.AvatarSpec.parse(BASE);
    expect(a).toMatchObject({ headCovering: "none", facialHair: "none", mobility: "standing", assistive: [] });
  });
});
