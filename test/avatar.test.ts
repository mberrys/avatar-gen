import { readFileSync } from "node:fs";
import { beforeAll, describe, expect, it } from "vitest";
import { NodeIO } from "@gltf-transform/core";
import { KHRMeshQuantization } from "@gltf-transform/extensions";
import { Vector3 } from "three";
import { assembleAvatar, kippahLift, reachable, type AssembledAvatar } from "../src/avatar/assemble.js";
import { CLIPS } from "../src/avatar/clips.js";
import { claySkin, faceColors, luminance, skinGlow, slotColors } from "../src/avatar/colors.js";
import { MissingPartsError, loadManifest, missingParts, type KitManifest } from "../src/avatar/kit.js";
import { AvatarMotion, LOOPS, MAX_REACH, PROCEDURAL, canPlay, solveArm } from "../src/avatar/motion.js";
import { avatarPage, renderStills } from "../src/avatar/page.js";
import { FOREARM, PARENTS, UPPER_ARM } from "../src/avatar/rig.js";
import { depth, solidOf, wayOut } from "../src/avatar/solid.js";
import { LIBRARY, eligibleBehaviours } from "../src/motion/index.js";
import { rng } from "../src/motion/rng.js";
import * as S from "../src/persona/schema.js";
import type { AvatarSpec } from "../src/persona/schema.js";
import { fixture } from "./helpers.js";

const PRIYA = S.PersonaVersion.parse(JSON.parse(readFileSync("examples/tracewell-priya-raman/v002.json", "utf8")));
const SPEC = PRIYA.persona.avatar;
const io = new NodeIO().registerExtensions([KHRMeshQuantization]);

let kit: KitManifest;
beforeAll(async () => {
  kit = await loadManifest();
});

/** Random avatars from the options the kit has built, seeded. */
function buildable(n: number): AvatarSpec[] {
  const r = rng(11);
  const pick = <T,>(a: readonly T[]) => a[Math.floor(r() * a.length)]!;
  const built = <T extends string>(slot: string, xs: readonly T[]) => xs.filter((x) => `${slot}/${x}` in kit.parts);
  return Array.from({ length: n }, () => ({
    ...SPEC,
    bodyShape: pick(S.BODY_SHAPES),
    headShape: pick(S.HEAD_SHAPES),
    skinTone: pick(S.SKIN_TONES),
    hair: { style: pick(built("hair", S.HAIR_STYLES)), color: "#4a3223" },
    eyes: pick(built("eyes", S.EYE_STYLES)),
    expression: pick(S.EXPRESSIONS),
    outfit: { top: pick(built("outfit", S.TOPS)), color: "#3860be", pattern: r() < 0.3 ? ("stripes" as const) : ("plain" as const) },
    accessories: built("accessory", S.ACCESSORIES).filter(() => r() < 0.4).slice(0, 3),
    prop: { kind: pick(["none" as const, ...built("prop", S.PROPS)]), color: "#2d2d3a" },
    pose: pick(S.POSES),
    headCovering: r() < 0.3 ? pick(built("covering", S.HEAD_COVERINGS)) : ("none" as const),
    facialHair: r() < 0.4 ? pick(built("facial-hair", S.FACIAL_HAIR)) : ("none" as const),
    mobility: r() < 0.3 ? ("wheelchair" as const) : ("standing" as const),
    assistive: S.ASSISTIVE.filter(() => r() < 0.3).slice(0, 2),
  }));
}

describe("colours", () => {
  it("matches the approved face colour rule (style-reference/face_colors.py) on every Monk tone", () => {
    const golden = JSON.parse(readFileSync(fixture("face-colors.json"), "utf8")) as { skin: string; hair: string; colors: object }[];
    for (const g of golden) expect(faceColors(g.skin, g.hair, { secondary: "#00c2a8", accent: "#ffcf6e" }), `${g.skin} ${g.hair}`).toEqual(g.colors);
  });

  it("keeps brows natural under dyed hair, and leaves off what other parts would collide with", () => {
    const wear = (color: string, accessories: AvatarSpec["accessories"], skinTone: string = "#f7ead0") =>
      slotColors({ ...SPEC, skinTone, hair: { style: "short", color }, accessories });
    expect(luminance(wear("#3d5afe", []).brow!)).toBeLessThan(0.03);
    expect(wear("#8a5a36", []).brow).toBe("#8a5a36");
    expect(wear("#8a5a36", ["headphones", "lanyard"])).toMatchObject({ ear: null, ear_in: null, cord: null });
    expect(wear("#8a5a36", []).ear).toBe(claySkin("#f7ead0"));
    expect([skinGlow("skin", "#3a312a") > 0.3, skinGlow("skin", "#a07e56"), skinGlow("top", "#101010")]).toEqual([true, 0, 0]);
  });

  it("draws no skin close to white, and keeps every tone distinct", () => {
    const drawn = S.SKIN_TONES.map(claySkin);
    for (const c of drawn) {
      const [r, g, b] = S.hexToRgb(c);
      if (luminance(c) > 0.5) expect(r! - b!, c).toBeGreaterThan(40);
      expect(g, c).toBeLessThan(222);
    }
    expect(new Set(drawn).size).toBe(drawn.length);
    expect(drawn.slice(8)).toEqual(S.SKIN_TONES.slice(8));
  });

  it("knows every colour slot the kit uses", () => {
    const known = Object.keys(slotColors(SPEC));
    for (const [id, part] of Object.entries(kit.parts)) for (const s of part.slots) expect(known, id).toContain(s);
  });
});

describe("clips", () => {
  it("implements only library behaviours, each inside its own channels, starting and ending at rest", () => {
    for (const id of [...Object.keys(CLIPS), ...Object.keys(LOOPS), ...PROCEDURAL]) expect(LIBRARY.some((b) => b.id === id), id).toBe(true);
    for (const [id, clip] of Object.entries(CLIPS)) {
      const channels = LIBRARY.find((b) => b.id === id)!.channels as readonly string[];
      for (const [track, keys] of Object.entries(clip.tracks)) {
        const node = track.split(".")[0]!;
        if (node !== "badge") expect(channels, `${id} ${track}`).toContain(node);
        expect([keys[0], keys.at(-1)], `${id} ${track}`).toEqual([[0, 0], [1, 0]]);
        for (let i = 1; i < keys.length; i++) expect(keys[i]![0], `${id} ${track}`).toBeGreaterThan(keys[i - 1]![0]);
      }
    }
  });
});

describe("arms", () => {
  it("bends at the elbow, keeps segment lengths, and stretches only past full reach", () => {
    const shoulder = new Vector3(0.5, 1, 0);
    for (const [target, stretched] of [[[0.4, 0.6, 0.4], false], [[0.7, 0.32, 0.1], false], [[0.2, 1.6, 0.6], true]] as const) {
      const hand = new Vector3(...target);
      const { elbow, stretch } = solveArm(shoulder, hand, new Vector3(1, -0.75, -0.25));
      expect(stretch > 1).toBe(stretched);
      expect(shoulder.distanceTo(elbow)).toBeCloseTo(UPPER_ARM * stretch, 5);
      expect(elbow.distanceTo(hand)).toBeCloseTo(FOREARM * stretch, 5);
      expect(hand.distanceTo(new Vector3(...target))).toBeLessThan(1e-6);
    }
  });
});

describe("assembly", () => {
  it("builds a real persona, coloured from its spec, with a clip of at least 30 fps that loops", async () => {
    const a = await assembleAvatar(SPEC, { personaId: PRIYA.personaId, idleClipSec: 4 });
    const doc = await io.readBinary(a.glb);
    expect(a.triangles).toBeLessThan(40000);
    const names = doc.getRoot().listNodes().map((n) => n.getName());
    for (const n of ["root", "torso", "head", "eyes", "brows", "mouth", "upperarm_L", "forearm_L", "hand_L", "hand_R", "foot_L", "badge", "watch"]) expect(names).toContain(n);
    const materials = doc.getRoot().listMaterials().map((m) => m.getName());
    expect(new Set(materials).size).toBe(materials.length);
    expect(doc.getRoot().listScenes()[0]!.getExtras().avatar).toMatchObject({ personaId: PRIYA.personaId });

    const [clip] = doc.getRoot().listAnimations();
    expect(clip!.getName()).toBe("idle");
    for (const s of clip!.listSamplers()) {
      const [times, values] = [s.getInput()!, s.getOutput()!];
      expect(times.getCount() - 1).toBeGreaterThanOrEqual(4 * 30);
      const [first, last] = [values.getElement(0, []), values.getElement(values.getCount() - 1, [])];
      first.forEach((v, i) => expect(last[i]).toBeCloseTo(v, 4));
    }
    await expect(assembleAvatar(SPEC, { personaId: "x", fps: 24 })).rejects.toThrow(/30 fps/);
  });

  it("is deterministic and leaves the eye ring to deep skin", async () => {
    const build = (skinTone: string) => assembleAvatar({ ...SPEC, skinTone }, { personaId: "p" });
    const [a, b, deep] = await Promise.all([build("#f6ede4"), build("#f6ede4"), build("#3a312a")]);
    expect(Buffer.from(a.glb).equals(Buffer.from(b.glb))).toBe(true);
    const slots = async (x: AssembledAvatar) => (await io.readBinary(x.glb)).getRoot().listMaterials().map((m) => m.getName());
    expect(await slots(a)).not.toContain("eye_ring");
    expect(await slots(deep)).toContain("eye_ring");
  });

  it("names every part it lacks instead of drawing something else", async () => {
    const spec: AvatarSpec = { ...SPEC, accessories: ["earrings"], outfit: { ...SPEC.outfit, top: "overalls", pattern: "dots" }, prop: { kind: "rocket", color: "#e4572e" } };
    expect(missingParts(spec, kit)).toEqual(["outfit/overalls", "pattern/dots", "accessory/earrings", "prop/rocket"]);
    await expect(assembleAvatar(spec, { personaId: "x" })).rejects.toThrow(MissingPartsError);
    // A covering hides the hair, so its absence from the kit no longer matters.
    const { "hair/bun": _bun, ...parts } = kit.parts;
    const bun: AvatarSpec = { ...SPEC, hair: { style: "bun", color: "#1c1714" } };
    expect(missingParts(bun, { ...kit, parts })).toEqual(["hair/bun"]);
    expect(missingParts({ ...bun, headCovering: "hijab" }, { ...kit, parts })).toEqual([]);
  });

  it("has a model, on every head shape, for every look a persona can be drawn with", () => {
    const looks = [
      ...S.HAIR_STYLES.map((x) => `hair/${x}`),
      ...S.HEAD_COVERINGS.filter((x) => x !== "none").map((x) => `covering/${x}`),
      ...S.FACIAL_HAIR.filter((x) => x !== "none").map((x) => `facial-hair/${x}`),
    ];
    for (const id of looks) expect(kit.parts[id]?.fits.slice().sort(), id).toEqual([...S.HEAD_SHAPES].sort());
  });

  it("cuts stripes into any top without changing its shape", async () => {
    const areas = async (over: Partial<AvatarSpec["outfit"]>) => {
      const { glb } = await assembleAvatar({ ...SPEC, accessories: [], outfit: { ...SPEC.outfit, ...over } }, { personaId: "x" });
      const area: Record<string, number> = {};
      for (const node of (await io.readBinary(glb)).getRoot().listNodes()) {
        for (const prim of node.getMesh()?.listPrimitives() ?? []) {
          const slot = prim.getMaterial()!.getName();
          const [at, index] = [prim.getAttribute("POSITION")!, prim.getIndices()!];
          const s = new Vector3(...node.getScale());
          for (let i = 0; i < index.getCount(); i += 3) {
            const [a, b, c] = [0, 1, 2].map((k) => new Vector3(...(at.getElement(index.getScalar(i + k), []) as [number, number, number])).multiply(s)) as [Vector3, Vector3, Vector3];
            area[slot] = (area[slot] ?? 0) + b.sub(a).cross(c.sub(a)).length() / 2;
          }
        }
      }
      return area;
    };
    for (const top of S.TOPS.filter((t) => `outfit/${t}` in kit.parts)) {
      const [plain, striped] = [await areas({ top, pattern: "plain" }), await areas({ top, pattern: "stripes" })];
      expect(plain.stripe, top).toBeUndefined();
      expect(striped.top! + striped.stripe!, top).toBeCloseTo(plain.top!, 2);
      const share = striped.stripe! / plain.top!;
      expect(share, top).toBeGreaterThan(top === "blazer" ? 0.05 : 0.2);
      expect(share, top).toBeLessThan(0.5);
    }
  });

  it("fits head coverings and hair to what else is worn", async () => {
    const plain: AvatarSpec = { ...SPEC, accessories: [], hair: { style: "bun", color: "#1c1714" } };
    const worn = async (over: Partial<AvatarSpec>) => {
      const { glb } = await assembleAvatar({ ...plain, ...over }, { personaId: "x" });
      return (await io.readBinary(glb)).getRoot().listNodes().filter((n) => n.getMesh()).map((n) => ({ part: n.getName(), on: n.getParentNode()!.getName(), y: n.getTranslation()[1] }));
    };
    const parts = async (over: Partial<AvatarSpec>) => new Set((await worn(over)).map((n) => n.part));
    // A turban is never hidden under a cap; a hijab and a kippah are worn with one.
    expect(await parts({ headCovering: "turban", accessories: ["cap"] })).not.toContain("accessory/cap");
    expect(await parts({ headCovering: "hijab", accessories: ["cap"] })).toContain("accessory/cap");
    // Ears, and hearing aids on them, are under a hijab.
    const hijab = await worn({ headCovering: "hijab", assistive: ["hearing-aids"] });
    expect(hijab.some((n) => /^ear_/.test(n.on))).toBe(false);
    // The kippah stays in view, and rises with the hair under it.
    const lift = async (style: AvatarSpec["hair"]["style"]) => (await worn({ headCovering: "kippah", hair: { style, color: "#1c1714" } })).find((n) => n.part === "covering/kippah")!.y;
    const [bald, buzz, coily] = [await lift("bald"), await lift("buzz"), await lift("coily")];
    expect(buzz).toBeGreaterThan(bald);
    expect(coily).toBeGreaterThan(buzz + 0.1);
    // A mohawk leaves a gap for it instead of carrying it on top of the crest.
    expect(await lift("mohawk")).toBeLessThan(coily);
  });

  it("lifts a kippah clear of the highest hair under it only", () => {
    const disc = [0, 0.05, 0.1, 0.2].map((x): [number, number, number] => [x, 1, 0]);
    expect(kippahLift(disc, [])).toBe(0);
    expect(kippahLift(disc, [[0.08, 1.3, 0]])).toBeGreaterThan(0.2);
    expect(kippahLift(disc, [[0.9, 1.3, 0]])).toBe(0);
  });

  it("seats a wheelchair user in the chair, which rolls but never tilts", async () => {
    const spec: AvatarSpec = { ...SPEC, mobility: "wheelchair", assistive: ["cane"] };
    const { glb, extras } = await assembleAvatar(spec, { personaId: "seated" });
    const nodes = (await io.readBinary(glb)).getRoot().listNodes();
    const legs = nodes.filter((n) => /^(leg|foot)_/.test(n.getName())).flatMap((n) => n.listChildren()).filter((n) => n.getMesh());
    expect(new Set(legs.map((n) => n.getName()))).toEqual(new Set(["mobility/wheelchair"]));
    expect(extras.program.events.map((e) => e.id)).toContain("wheel_nudge");
    expect(extras.program.events.map((e) => e.id)).not.toContain("cane_tap");
    const motion = new AvatarMotion(extras.rig, extras.program);
    const length = motion.play("wheel_nudge", 1);
    let far = 0;
    for (let t = 0; t < 60; t += 0.1) {
      const { root, wheel_L } = motion.sample(t);
      expect([root!.q.w, root!.p.x, root!.p.y, root!.s.y]).toEqual([1, 0, 0, 1]);
      if (t > 1 && t < 1 + length) far = Math.max(far, Math.min(root!.p.z, wheel_L!.q.x));
    }
    expect(far).toBeGreaterThan(0.1);
  });

  it("gives a cane to the left hand and swaps only the forearm and hand for a prosthetic", async () => {
    const spec: AvatarSpec = { ...SPEC, outfit: { ...SPEC.outfit, top: "tee" }, prop: { kind: "phone", color: "#2d2d3a" }, assistive: ["cane", "prosthetic-arm"] };
    const { glb, extras } = await assembleAvatar(spec, { personaId: "x" });
    expect(extras.rig.hands).toEqual({ L: "cane_L", R: "front_R" });
    const nodes = (await io.readBinary(glb)).getRoot().listNodes();
    const slots = (name: string) =>
      nodes.find((n) => n.getName() === name)!.listChildren().flatMap((n) => n.getMesh()?.listPrimitives() ?? []).map((p) => p.getMaterial()!.getName());
    for (const n of ["forearm_R", "hand_R"]) expect(slots(n), n).not.toContain("skin");
    expect(slots("hand_R")).toContain("limb");
    expect(slots("upperarm_R")).toContain("skin");
    expect(slots("hand_L")).toContain("skin");
    expect(slotColors(spec).grip).toBe(slotColors(spec).limb);
  });

  it("moves any buildable avatar smoothly, with every reach landing on a real anchor", async () => {
    for (const spec of buildable(24)) {
      const { extras } = await assembleAvatar(spec, { personaId: JSON.stringify(spec) });
      const label = `${spec.bodyShape} ${spec.headShape} ${spec.hair.style} ${spec.prop.kind} ${spec.pose}`;
      for (const b of eligibleBehaviours(spec)) if (canPlay(b.id)) expect(reachable(b, extras.rig.anchors), `${label}: ${b.id}`).toBe(true);
      for (const e of extras.program.events) {
        for (const [ch, a] of Object.entries(CLIPS[e.id]!.to ?? {}).concat(Object.entries(e.ik ?? {}))) {
          const at = extras.rig.anchors[a!] ?? extras.rig.anchors[`${a}_${ch.slice(-1)}`]!;
          const p = new Vector3(...at.at);
          if (at.node !== "torso") p.add(new Vector3(...extras.rig.rest[at.node]!));
          const far = p.distanceTo(new Vector3(...extras.rig.rest[`upperarm_${ch.slice(-1) as "L" | "R"}`]!));
          expect(far, `${label}: ${e.id} reaching ${a}`).toBeLessThan(MAX_REACH);
        }
      }
      const motion = new AvatarMotion(extras.rig, extras.program, 3);
      let prev = motion.sample(0);
      for (let f = 1; f <= 40 * 30; f++) {
        const pose = motion.sample(f / 30);
        for (const [name, n] of Object.entries(pose)) {
          expect(name in PARENTS).toBe(true);
          const before = prev[name as keyof typeof prev]!;
          const step = n.p.distanceTo(before.p);
          if (!(step < 0.2)) throw new Error(`${label}: ${name} jumped ${step} at ${f / 30}s during ${motion.playing(f / 30).map((e) => e.id)}`);
          if (/arm/.test(name) && n.q.angleTo(before.q) > 0.95) {
            throw new Error(`${label}: ${name} spun ${n.q.angleTo(before.q)} at ${f / 30}s during ${motion.playing(f / 30).map((e) => e.id)}`);
          }
        }
        prev = pose;
      }
    }
  }, 60000);
});

describe("playback", () => {
  it("lets moves on other channels finish when a clip is played, and rewinds in small steps", async () => {
    const { extras } = await assembleAvatar(SPEC, { personaId: "p" });
    const m = new AvatarMotion(extras.rig, extras.program);
    const free = extras.program.events.find((e) => e.channels.join() === "brows" && !e.borrows.length)!;
    let t = 0;
    while (!m.playing(t).some((e) => ![...e.channels, ...e.borrows].includes("brows"))) t += 0.1;
    const running = m.playing(t).find((e) => ![...e.channels, ...e.borrows].includes("brows"))!;
    m.play(free.id, t);
    expect(m.playing(t + 0.01).map((e) => e.id)).toEqual(expect.arrayContaining([free.id, running.id]));

    const back = new AvatarMotion(extras.rig, extras.program);
    for (let q = 0; q < 60; q += 0.25) back.sample(q);
    for (let q = 60; q > 0; q -= 0.5) {
      expect(back.playing(q).map((e) => e.id).sort(), `at ${q}`).toEqual(new AvatarMotion(extras.rig, extras.program).playing(q).map((e) => e.id).sort());
    }
  });

  it("refuses a persona id that would leave the output folder", () => {
    for (const personaId of ["../outside", "a/b", "a\\b", "..", ""]) expect(S.PersonaVersion.safeParse({ ...PRIYA, personaId }).success, personaId).toBe(false);
    expect(S.PersonaVersion.safeParse(PRIYA).success).toBe(true);
  });
});

describe("clearance", () => {
  it("measures and leaves a solid by the short way", () => {
    const ball = Array.from({ length: 4000 }, (_, i): [number, number, number] => {
      const [y, a] = [1 - (2 * (i + 0.5)) / 4000, i * 2.39996];
      return [Math.sqrt(1 - y * y) * Math.sin(a), y, Math.sqrt(1 - y * y) * Math.cos(a)];
    });
    const s = solidOf(ball);
    expect(wayOut(s, new Vector3(1.4, 0, 0), 0.1)).toBeNull();
    const p = new Vector3(0.5, 0.1, 0.6);
    p.add(wayOut(s, p, 0.1)!);
    expect(depth(s, p, 0.1)).toBeLessThan(0.06);
    expect(p.length()).toBeGreaterThan(1);
  });

  it("keeps hands and forearms out of the body and the head in every idle move", async () => {
    for (const [i, spec] of [SPEC, ...buildable(12)].entries()) {
      const { extras } = await assembleAvatar(spec, { personaId: `clear-${i}` });
      const { torso, head } = extras.rig.solids;
      for (const e of extras.program.events) {
        const m = new AvatarMotion(extras.rig, extras.program);
        const len = m.play(e.id, 1);
        for (let k = 0; k <= 10; k++) {
          const pose = m.sample(1 + (len * k) / 10);
          const back = pose.head!.q.clone().invert();
          for (const side of ["L", "R"] as const) {
            const [elbow, hand] = [pose[`forearm_${side}`]!.p, pose[`hand_${side}`]!.p];
            for (const t of [0.4, 0.7, 1]) {
              const p = elbow.clone().lerp(hand, t);
              // the middle of the limb, so a sleeve may still press into clay by half its width
              const deep = Math.max(depth(torso, p, 0.05), depth(head, p.clone().sub(pose.head!.p).applyQuaternion(back), 0.05));
              if (deep > 0.02) expect.fail(`${e.id} ${k}/10, ${side} at ${t}: ${deep.toFixed(3)} inside, on ${JSON.stringify(spec)}`);
            }
          }
        }
      }
    }
  }, 60_000);

  it("shapes parts around each other and keeps held things away from the head", async () => {
    const names = async (spec: AvatarSpec) => {
      const { glb, extras } = await assembleAvatar(spec, { personaId: "p" });
      const leaves = (await io.readBinary(glb)).getRoot().listNodes().filter((n) => n.getMesh()).map((n) => `${n.getParentNode()!.getName()}:${n.getName()}`);
      return { leaves, extras };
    };
    const plain: AvatarSpec = { ...SPEC, accessories: [], assistive: [], hair: { ...SPEC.hair, style: "long" }, pose: "holding-prop", prop: { kind: "notebook", color: "#2d2d3a" } };
    const long = await names(plain);
    expect(long.leaves.filter((n) => /^ear_/.test(n))).toEqual([]);
    expect((await names({ ...plain, assistive: ["hearing-aids"] })).leaves.some((n) => n.startsWith("ear_L:"))).toBe(true);
    expect((await names({ ...plain, hair: { ...plain.hair, style: "short" } })).leaves.some((n) => n.startsWith("ear_L:"))).toBe(true);
    const worn = { ...plain, accessories: ["backpack" as const] };
    expect((await names(worn)).leaves).toContain("torso:accessory/backpack");
    expect((await names({ ...worn, mobility: "wheelchair" })).leaves).toContain("root:accessory/backpack");

    // A thinking hand rests at the chin, but a lens there would press on the glasses.
    const thinking = { ...plain, pose: "thinking" as const };
    expect((await names(thinking)).extras.rig.hands.R).toBe("chin_R");
    const lens = await names({ ...thinking, prop: { kind: "magnifier", color: "#d9812e" } });
    expect(lens.leaves).toContain("hand_R:prop/magnifier");
    expect(lens.extras.rig.hands.R).toBe("view_R");

    // Bigger things stay down in front, and the free hand does the thinking.
    const mug = await names({ ...thinking, prop: { kind: "coffee-mug", color: "#d9812e" } });
    expect(mug.extras.rig.hands).toEqual({ L: "chin_L", R: "front_R" });
    expect((await names({ ...plain, prop: { kind: "tablet", color: "#2d2d3a" } })).extras.rig.hands).toEqual({ L: "book_L", R: "book_R" });
    // A tote hangs from the shoulder, or from the handle of a wheelchair.
    const tote = { ...plain, accessories: ["tote-bag" as const] };
    expect((await names(tote)).leaves).toContain("torso:accessory/tote-bag");
    expect((await names({ ...tote, mobility: "wheelchair" })).leaves).toContain("root:accessory/tote-bag");

    const ids = long.extras.program.events.map((e) => e.id);
    expect(ids).toContain("hair_tuck"); // with the free hand
    expect(ids).not.toContain("scratch_head");
    expect(long.extras.program.events.find((e) => e.id === "hair_tuck")!.mirror).toBeNull();
  });
});

describe("avatar page", () => {
  it("draws and moves in a real browser, from one file with no network", async () => {
    const a = await assembleAvatar(SPEC, { personaId: PRIYA.personaId });
    const html = await avatarPage(a.glb, { title: "<Priya>", background: a.extras.background });
    expect(html).toContain("&#60;Priya&#62;");
    const [first, again, later] = await renderStills(html, { size: 160, times: [0, 0, 1.3] });
    expect(first!.length).toBeGreaterThan(8000); // an empty stage compresses to far less
    expect(first!.equals(again!)).toBe(true);
    expect(first!.equals(later!)).toBe(false);
  }, 90000);
});
