import { join } from "node:path";
import { Document, Logger, NodeIO, type Accessor, type Material, type Node } from "@gltf-transform/core";
import { KHRMeshQuantization } from "@gltf-transform/extensions";
import { copyToDocument, prune, unpartition } from "@gltf-transform/functions";
import { LIBRARY } from "../motion/library.js";
import { resolveIdleProgram } from "../motion/resolve.js";
import type { Behaviour, IdleProgram } from "../motion/types.js";
import type { AvatarSpec, PersonaVersion } from "../persona/schema.js";
import { CLIPS } from "./clips.js";
import { claySkin, linearRgb, roughness, skinGlow, slotColors } from "./colors.js";
import { KIT_DIR, MissingPartsError, loadManifest, missingParts, partsNeeded } from "./kit.js";
import { AvatarMotion, canPlay, type Pose } from "./motion.js";
import { solidOf } from "./solid.js";
import { cutStripes } from "./stripes.js";
import { PARENTS, RIG_NODES, type RigData, type RigNode, type Vec3 } from "./rig.js";

/** Stored in the .glb's scene extras: all the browser needs besides the meshes. */
export interface AvatarExtras {
  version: 1;
  personaId: string;
  background: string;
  rig: RigData;
  program: IdleProgram;
}

export interface AssembleOptions {
  /** Seeds the idle, so a persona keeps its rhythm across revisions. */
  personaId: string;
  /** Clip weights saved with the persona version. */
  bias?: Readonly<Record<string, number>>;
  /** Also write an `idle` clip this long, for viewers that only play glTF animations. 0 for none. */
  idleClipSec?: number;
  /** Frame rate of that clip; at least 30. */
  fps?: number;
  kitDir?: string;
}

export interface AssembledAvatar {
  glb: Uint8Array;
  extras: AvatarExtras;
  triangles: number;
}

/** Radius kit/bake.py wraps the watch around. */
const WATCH_RADIUS = 0.125;
const ANCHOR = "anchor_";
const SOCKET = "socket_";

export function assemblePersonaAvatar(v: PersonaVersion, opts: Omit<AssembleOptions, "personaId" | "bias"> = {}) {
  return assembleAvatar(v.persona.avatar, { ...opts, personaId: v.personaId, ...(v.motion ? { bias: v.motion.bias } : {}) });
}

/**
 * Builds one avatar from baked parts: picks the parts the spec names, hangs them on the
 * rig, fills the colour slots, and adds its idle program. Throws MissingPartsError when
 * the kit lacks a part; it never swaps in a different one.
 */
export async function assembleAvatar(spec: AvatarSpec, opts: AssembleOptions): Promise<AssembledAvatar> {
  const kitDir = opts.kitDir ?? KIT_DIR;
  const fps = opts.fps ?? 30;
  if (!(fps >= 30)) throw new Error("avatar clips are exported at 30 fps or more");
  const kit = await loadManifest(kitDir);
  const missing = missingParts(spec, kit);
  if (missing.length) throw new MissingPartsError(missing);

  const quiet = new Logger(Logger.Verbosity.WARN);
  const io = new NodeIO().setLogger(quiet).registerExtensions([KHRMeshQuantization]);
  const doc = new Document().setLogger(quiet);
  doc.createExtension(KHRMeshQuantization).setRequired(true);
  const scene = doc.createScene("avatar");
  doc.getRoot().setDefaultScene(scene);

  // Copy the chosen parts and sort their children: meshes per rig node, sockets, anchors.
  const meshes = new Map<RigNode, Node[]>();
  const rest: RigData["rest"] = { root: [0, 0, 0], hair_top: [0, 0, 0], dangle_hand_R: [0, 0, 0] };
  const anchors: RigData["anchors"] = {};
  const anchorScale: Record<string, number> = {};
  // Headwear sits where the top of the hair would be.
  const crownCovered = spec.accessories.includes("cap");
  const seated = spec.mobility === "wheelchair";
  const prosthetic = spec.assistive.includes("prosthetic-arm");
  const refs = partsNeeded(spec);
  const hairDrawn = refs.some((ref) => ref.id.startsWith("hair/"));
  const hairOverEars = LONG_SIDES.has(spec.hair.style) && hairDrawn;
  const clothOverEars = spec.headCovering === "hijab";
  // Pieces that change shape to make room for another part: `torso~bag`, `torso~!seated`.
  const when: Record<string, boolean> = { bag: spec.accessories.includes("backpack") && !seated, seated, hood: spec.outfit.top === "hoodie", overhair: hairOverEars || clothOverEars, headphones: spec.accessories.includes("headphones"), cap: crownCovered, crown: crownCovered || spec.headCovering === "kippah", kippah: spec.headCovering === "kippah", thickhair: hairDrawn && THICK_HAIR.has(spec.hair.style) };
  const tucked = hairOverEars && spec.assistive.includes("hearing-aids");
  const sources = await Promise.all(refs.map((ref) => io.read(join(kitDir, kit.parts[ref.id]!.file))));
  refs.forEach((ref, i) => {
    const source = sources[i]!;
    const part = source.getRoot().listScenes()[0]!.listChildren().find((n) => n.getName() === `${ref.id}@${ref.fit}`)!;
    const copies = copyToDocument(doc, source, part.listChildren());
    for (const child of part.listChildren()) {
      const node = copies.get(child) as Node;
      const [name, condition] = node.getName().split("~") as [string, string?];
      if (condition && when[condition.replace("!", "")] === condition.startsWith("!")) {
        for (const leaf of node.listChildren()) leaf.dispose();
        node.dispose();
        continue;
      }
      if (name.startsWith(SOCKET)) {
        rest[name.slice(SOCKET.length) as RigNode] = node.getTranslation() as Vec3;
        node.dispose();
        continue;
      }
      if (!(name in PARENTS)) throw new Error(`${ref.id}: "${name}" is not a rig node`);
      const rigNode = name as RigNode;
      for (const leaf of node.listChildren()) {
        if (leaf.getName().startsWith(ANCHOR)) {
          const id = leaf.getName().slice(ANCHOR.length);
          anchors[id] = { node: rigNode, at: leaf.getTranslation() as Vec3 };
          anchorScale[id] = leaf.getScale()[0]!;
          leaf.dispose();
        } else if (rigNode === "hair_top" && crownCovered) leaf.dispose();
        // A wheelchair brings its own seated legs.
        else if (seated && ref.id.startsWith("outfit/") && /^(leg|foot)_/.test(rigNode)) leaf.dispose();
        // A hijab lies over the ears and whatever is worn on them.
        else if (/^ear_/.test(rigNode) && clothOverEars) leaf.dispose();
        // Hair hangs over the ears, unless it is tucked behind them to clear hearing aids.
        else if (/^ear_/.test(rigNode) && hairOverEars && !tucked) leaf.dispose();
        // Under a long sleeve only the hand of a prosthetic shows.
        else if (ref.id === "assistive/prosthetic-arm" && rigNode === "forearm_R" && !SHORT_SLEEVES.has(spec.outfit.top)) leaf.dispose();
        else meshes.set(rigNode, [...(meshes.get(rigNode) ?? []), leaf.setName(ref.id)]);
        if (prosthetic && ref.id.startsWith("outfit/") && /^(forearm|hand)_R$/.test(rigNode)) dropSlot(leaf, "skin");
      }
      node.dispose();
    }
  });
  if (spec.headCovering === "kippah") {
    // On the hair, however high it stands there; under a beanie it is out of sight, like under a cap.
    const top = meshes.get("hair_top") ?? [];
    const cloth = top.filter((n) => n.getName() === "covering/kippah");
    if (hairDrawn && spec.hair.style === "beanie") {
      for (const leaf of cloth) leaf.dispose();
      meshes.set("hair_top", top.filter((n) => !cloth.includes(n)));
    } else {
      const hair = [...(meshes.get("head") ?? []), ...top].filter((n) => n.getName().startsWith("hair/")).flatMap(surface);
      const lift = kippahLift(cloth.flatMap(surface), hair);
      for (const leaf of cloth) leaf.setTranslation(leaf.getTranslation().map((x, k) => x + KIPPAH_AXIS[k]! * lift) as Vec3);
    }
  }
  if (tucked) for (const [ear, out] of [["ear_L", 1], ["ear_R", -1]] as const) rest[ear]![0] += out * TUCK(spec.hair.style);
  // A knit's cable, an apron's bib, lapels and a button band stand proud of the chest, so a badge hangs in front of them.
  if (rest.badge && THICK_FRONT.has(spec.outfit.top)) rest.badge = [rest.badge[0], rest.badge[1], rest.badge[2] + 0.05];
  // A scarf fills the room under the chin: a hand rests a little higher and further out.
  if (spec.accessories.includes("scarf")) {
    for (const name of ["chin_L", "chin_R"]) anchors[name]!.at = anchors[name]!.at.map((x, k) => x + [0, 0.05, 0.08][k]!) as Vec3;
  }
  // Looking at a watch or a held thing means bringing that hand up into view.
  anchors.wrist_face = anchors.view_L!;
  anchors.grip = anchors.view_R!;
  const wrist = anchors.wrist_L!;
  rest.watch = wrist.at;

  const laptopOnFloor = spec.prop.kind === "laptop" && spec.pose !== "holding-prop";
  if (laptopOnFloor) rest.prop_lap = [-1, 0.03, 0.5];

  // Nobody scratches their head with a shopping bag in that hand.
  const holding = !["none", "laptop"].includes(spec.prop.kind);
  const rig: RigData = { rest, anchors, hands: restingHands(spec), solids: solids(meshes, rest.hair_dangle), ...(seated ? { seated } : {}) };
  const resolved = resolveIdleProgram(spec, {
    personaId: opts.personaId,
    library: LIBRARY.filter((b) => canPlay(b.id) && reachable(b, anchors) && !(ON_THE_PROP.has(b.id) && !/^(book|board)_/.test(rig.hands.L)) && !(holding && reachesHead(b, "hand_R", anchors))),
    ...(opts.bias ? { bias: opts.bias } : {}),
  });
  const program = !holding ? resolved : {
    ...resolved,
    events: resolved.events.map((e) => (e.mirror && reachesHead({ id: e.id, ik: e.mirror.ik }, "hand_R", anchors) ? { ...e, mirror: null } : e)),
  };
  const motion = new AvatarMotion(rig, program);
  const first = motion.sample(0);

  // The rig: nodes with nothing on them and no children to carry are left out.
  const nodes = new Map<RigNode, Node>();
  const used = new Set<RigNode>();
  for (const n of meshes.keys()) for (let p: RigNode | null = n; p; p = PARENTS[p]) used.add(p);
  for (const name of RIG_NODES) {
    if (!used.has(name)) continue;
    const node = doc.createNode(name);
    nodes.set(name, node);
    const parent = name === "prop_lap" && laptopOnFloor ? "root" : PARENTS[name];
    if (parent) nodes.get(parent)!.addChild(node);
    else scene.addChild(node);
    node.setTranslation(rest[name] ?? [0, 0, 0]);
    for (const m of meshes.get(name) ?? []) node.addChild(m);
  }
  nodes.get("watch")?.setScale(Array(3).fill(anchorScale.wrist_L! / WATCH_RADIUS) as Vec3).setRotation(aboutY(40));
  if (laptopOnFloor) nodes.get("prop_lap")!.setRotation(aboutY(-25));
  place(nodes, first);

  if (spec.outfit.pattern === "stripes") cutStripes(doc, meshes, spec.outfit.top);
  paint(doc, spec);
  const extras: AvatarExtras = { version: 1, personaId: opts.personaId, background: spec.palette.background, rig, program };
  scene.setExtras({ avatar: extras });
  if (opts.idleClipSec) bakeClip(doc, nodes, motion, opts.idleClipSec, fps);

  await doc.transform(prune({ keepExtras: true, keepLeaves: false }), unpartition());
  let triangles = 0;
  for (const mesh of doc.getRoot().listMeshes()) for (const p of mesh.listPrimitives()) triangles += p.getIndices()!.getCount() / 3;
  return { glb: await io.writeBinary(doc), extras, triangles };
}

/** Hairstyles that cover the ears, and how far an ear comes out over hair tucked behind it. */
const LONG_SIDES: ReadonlySet<string> = new Set(["bob", "long", "locs", "box-braids", "twists"]);
const TUCK = (hair: string) => (hair === "box-braids" || hair === "twists" ? 0.09 : 0.05);
/** Hairstyles that lift the band of headphones. Coily hair is pressed down under it instead. */
const THICK_HAIR: ReadonlySet<string> = new Set(["curly", "twists"]);

/** Which way a kippah faces: up and a little back, as baked (KIPPAH in kit/bake.py). */
const KIPPAH_AXIS: Vec3 = [0, 1 / Math.hypot(1, 0.42), -0.42 / Math.hypot(1, 0.42)];

/** How far a kippah baked for the bare head must rise to lie on this hair. */
export function kippahLift(cloth: Vec3[], hair: Vec3[]): number {
  if (!cloth.length || !hair.length) return 0;
  const n = KIPPAH_AXIS;
  const up = (p: Vec3) => p[0] * n[0] + p[1] * n[1] + p[2] * n[2];
  const middle = [0, 1, 2].map((k) => cloth.reduce((s, p) => s + p[k]!, 0) / cloth.length) as Vec3;
  const off = (p: Vec3) => {
    const d = [0, 1, 2].map((k) => p[k]! - middle[k]!) as Vec3;
    const h = up(d);
    return Math.hypot(...d.map((x, k) => x - n[k]! * h));
  };
  // Ring by ring out to the rim, so that no edge sinks in. Curls press in a little under it.
  const heights = (ps: Vec3[], ring: number) => ps.filter((p) => Math.floor(off(p) / 0.06) === ring).map(up).sort((a, b) => a - b);
  return [0, 1, 2, 3].reduce((lift, ring) => {
    const [under, own] = [heights(hair, ring), heights(cloth, ring)];
    return under.length && own.length ? Math.max(lift, under.at(-1)! - own[own.length >> 1]! - 0.005) : lift;
  }, 0);
}

const THICK_FRONT: ReadonlySet<string> = new Set(["sweater", "apron", "blazer", "shirt"]);
const SHORT_SLEEVES: ReadonlySet<string> = new Set(["tee", "apron"]);

/** Clips in which the left hand works on what both hands hold; from anywhere else it would cut through the body. */
const ON_THE_PROP: ReadonlySet<string> = new Set(["jot_note", "flip_page", "point_chart"]);
const BULKY: ReadonlySet<string> = new Set(["coffee-mug", "tablet", "camera", "wrench"]);

function dropSlot(node: Node, slot: string) {
  const mesh = node.getMesh();
  for (const prim of mesh?.listPrimitives() ?? []) {
    if (prim.getMaterial()?.getName() !== slot) continue;
    mesh!.removePrimitive(prim);
    prim.dispose();
  }
}

/** Up to the head or above it. */
function reachesHead(b: Pick<Behaviour, "id" | "ik">, hand: "hand_L" | "hand_R", anchors: RigData["anchors"]): boolean {
  const to = b.ik?.[hand] ?? CLIPS[b.id]?.to?.[hand];
  return !!to && (to.startsWith("up_") || (anchors[to] ?? anchors[`${to}_${hand.slice(-1)}`])?.node === "head");
}

/** The body and the head with everything worn on them, as seen by the arms. */
function solids(meshes: ReadonlyMap<RigNode, Node[]>, hair: Vec3 = [0, 0, 0]): RigData["solids"] {
  // The bill of a cap would keep hands away from its own brim, and the crown lies close to the head.
  const points = (names: RigNode[]) => names.flatMap((n) => (meshes.get(n) ?? []).filter((m) => m.getName() !== "accessory/cap").flatMap(surface));
  const hanging = points(["hair_dangle"]).map((p): Vec3 => [p[0] + hair[0], p[1] + hair[1], p[2] + hair[2]]);
  return { torso: solidOf(points(["torso"])), head: solidOf([...points(["head", "hair_top"]), ...hanging]) };
}

/** Corners, edge middles and centre of every triangle, in the rig node's space. */
function surface(leaf: Node): Vec3[] {
  const m = leaf.getMatrix();
  const out: Vec3[] = [];
  for (const prim of leaf.getMesh()?.listPrimitives() ?? []) {
    const at = prim.getAttribute("POSITION")!;
    const index = prim.getIndices()!;
    const v = Array.from({ length: at.getCount() }, (_, i): Vec3 => {
      const [x, y, z] = at.getElement(i, [0, 0, 0]) as Vec3;
      return [m[0]! * x + m[4]! * y + m[8]! * z + m[12]!, m[1]! * x + m[5]! * y + m[9]! * z + m[13]!, m[2]! * x + m[6]! * y + m[10]! * z + m[14]!];
    });
    out.push(...v);
    const mean = (...p: Vec3[]): Vec3 => [0, 1, 2].map((k) => p.reduce((n, q) => n + q[k]!, 0) / p.length) as Vec3;
    for (let i = 0; i < index.getCount(); i += 3) {
      const [a, b, c] = [0, 1, 2].map((k) => v[index.getScalar(i + k)]!) as [Vec3, Vec3, Vec3];
      out.push(mean(a, b), mean(b, c), mean(c, a), mean(a, b, c));
    }
  }
  return out;
}

/** Every anchor the behaviour reaches for exists on this avatar, on the hand that reaches. */
export function reachable(b: Behaviour, anchors: RigData["anchors"]): boolean {
  return Object.entries(b.ik ?? {}).every(([ch, a]) => a! in anchors || `${a}_${ch.slice(-1)}` in anchors);
}

/** Where each hand rests, from the pose and what is held. */
export function restingHands(spec: AvatarSpec): RigData["hands"] {
  const hands = posedHands(spec);
  if (!spec.assistive.includes("cane") || spec.mobility === "wheelchair") return hands;
  // The left hand keeps the cane, and a two-handed prop moves to the right hand alone.
  if (spec.prop.kind === "laptop" && spec.pose === "holding-prop") return hands;
  return { L: "cane_L", R: /^(text|book|board)_/.test(hands.R) ? "front_R" : hands.R };
}

function posedHands(spec: AvatarSpec): RigData["hands"] {
  const hang = { L: "hang_L", R: "hang_R" };
  const kind = spec.prop.kind;
  switch (spec.pose) {
    case "holding-prop":
      if (kind === "laptop") return { L: "hold_L", R: "hold_R" };
      if (kind === "none") return hang;
      if (kind === "phone") return { L: "text_L", R: "text_R" };
      if (kind === "notebook" || kind === "tablet" || kind === "camera") return { L: "book_L", R: "book_R" };
      if (kind === "chart-board") return { L: "board_L", R: "board_R" };
      if (kind === "shopping-bag") return { L: "hips_L", R: "carry_R" };
      return { L: "hang_L", R: "front_R" };
    case "wave":
      return { ...hang, R: "up_R" };
    case "thumbs-up":
      return { ...hang, R: "front_R" };
    case "hands-on-hips":
      return { L: "hips_L", R: "hips_R" };
    case "thinking":
      // At the chin a lens would press on the glasses; hold it up to look at instead.
      if (kind === "magnifier") return { ...hang, R: "view_R" };
      // These are too big to hold against a face: the free hand goes to the chin.
      if (BULKY.has(kind)) return { L: "chin_L", R: "front_R" };
      return { ...hang, R: "chin_R" };
    case "jump":
      return { L: "up_L", R: "up_R" };
  }
}

const aboutY = (deg: number): [number, number, number, number] => {
  const a = (deg * Math.PI) / 360;
  return [0, Math.sin(a), 0, Math.cos(a)];
};

function place(nodes: Map<RigNode, Node>, pose: Pose) {
  for (const [name, node] of nodes) {
    const p = pose[name];
    if (p) node.setTranslation(p.p.toArray()).setRotation(p.q.toArray() as [number, number, number, number]).setScale(p.s.toArray());
  }
}

/** One material per colour slot, shared by every part. */
function paint(doc: Document, spec: AvatarSpec) {
  const colors = slotColors(spec);
  const made = new Map<string, Material>();
  for (const mesh of doc.getRoot().listMeshes()) {
    for (const prim of mesh.listPrimitives()) {
      const slot = prim.getMaterial()?.getName() ?? "";
      const color = colors[slot];
      if (color === undefined) throw new Error(`no colour for slot "${slot}"`);
      if (color === null) {
        mesh.removePrimitive(prim);
        prim.dispose();
        continue;
      }
      if (!made.has(slot)) {
        const rgb = linearRgb(color);
        const glow = skinGlow(slot, color, claySkin(spec.skinTone));
        made.set(
          slot,
          doc
            .createMaterial(slot)
            .setBaseColorFactor([...rgb, 1])
            .setEmissiveFactor(rgb.map((c) => c * glow) as Vec3)
            .setMetallicFactor(0)
            .setRoughnessFactor(roughness(slot, spec.material)),
        );
      }
      prim.setMaterial(made.get(slot)!);
    }
  }
}

/** Samples the runtime into a plain glTF clip whose end eases back into its start. */
function bakeClip(doc: Document, nodes: Map<RigNode, Node>, motion: AvatarMotion, seconds: number, fps: number) {
  const frames = Math.round(seconds * fps);
  const blend = Math.min(frames, Math.round(0.6 * fps));
  const tracks = new Map<RigNode, { t: number[]; r: number[]; s: number[] }>();
  const start = motion.sample(0);
  for (let f = 0; f <= frames; f++) {
    const pose = motion.sample(f / fps);
    const x = Math.max(0, (f - (frames - blend)) / blend);
    const k = x * x * (3 - 2 * x);
    for (const name of nodes.keys()) {
      const n = pose[name];
      const home = start[name];
      if (!n || !home) continue;
      if (k > 0) {
        n.p.lerp(home.p, k);
        n.q.slerp(home.q, k);
        n.s.lerp(home.s, k);
      }
      const track = tracks.get(name) ?? { t: [], r: [], s: [] };
      tracks.set(name, track);
      track.t.push(...n.p.toArray());
      track.r.push(...n.q.toArray());
      track.s.push(...n.s.toArray());
    }
  }
  const buffer = doc.createBuffer();
  const accessor = (values: number[], type: "SCALAR" | "VEC3" | "VEC4"): Accessor =>
    doc.createAccessor().setType(type).setArray(new Float32Array(values)).setBuffer(buffer);
  const times = accessor(Array.from({ length: frames + 1 }, (_, f) => f / fps), "SCALAR");
  const clip = doc.createAnimation("idle");
  for (const [name, track] of tracks) {
    for (const [path, values, size] of [["translation", track.t, 3], ["rotation", track.r, 4], ["scale", track.s, 3]] as const) {
      if (values.every((v, i) => Math.abs(v - values[i % size]!) < 1e-5)) continue; // it never moves
      const sampler = doc.createAnimationSampler().setInput(times).setOutput(accessor(values, size === 4 ? "VEC4" : "VEC3")).setInterpolation("LINEAR");
      clip.addSampler(sampler).addChannel(doc.createAnimationChannel().setTargetNode(nodes.get(name)!).setTargetPath(path).setSampler(sampler));
    }
  }
}
