import { join } from "node:path";
import { Document, Logger, NodeIO, type Accessor, type Material, type Node } from "@gltf-transform/core";
import { KHRMeshQuantization } from "@gltf-transform/extensions";
import { copyToDocument, prune, unpartition } from "@gltf-transform/functions";
import { LIBRARY } from "../motion/library.js";
import { resolveIdleProgram } from "../motion/resolve.js";
import type { Behaviour, IdleProgram } from "../motion/types.js";
import type { AvatarSpec, PersonaVersion } from "../persona/schema.js";
import { claySkin, linearRgb, roughness, skinGlow, slotColors } from "./colors.js";
import { KIT_DIR, MissingPartsError, loadManifest, missingParts, partsNeeded } from "./kit.js";
import { AvatarMotion, canPlay, type Pose } from "./motion.js";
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

export function assemblePersona(v: PersonaVersion, opts: Omit<AssembleOptions, "personaId" | "bias"> = {}) {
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
  const sources = await Promise.all(refs.map((ref) => io.read(join(kitDir, kit.parts[ref.id]!.file))));
  refs.forEach((ref, i) => {
    const source = sources[i]!;
    const part = source.getRoot().listScenes()[0]!.listChildren().find((n) => n.getName() === `${ref.id}@${ref.fit}`)!;
    const copies = copyToDocument(doc, source, part.listChildren());
    for (const child of part.listChildren()) {
      const node = copies.get(child) as Node;
      const name = node.getName();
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
        // Under a long sleeve only the hand of a prosthetic shows.
        else if (ref.id === "assistive/prosthetic-arm" && rigNode === "forearm_R" && !SHORT_SLEEVES.has(spec.outfit.top)) leaf.dispose();
        else meshes.set(rigNode, [...(meshes.get(rigNode) ?? []), leaf.setName(ref.id)]);
        if (prosthetic && ref.id.startsWith("outfit/") && /^(forearm|hand)_R$/.test(rigNode)) dropSlot(leaf, "skin");
      }
      node.dispose();
    }
  });
  // Looking at a watch or a held thing means bringing that hand up into view.
  anchors.wrist_face = anchors.view_L!;
  anchors.grip = anchors.view_R!;
  const wrist = anchors.wrist_L!;
  rest.watch = wrist.at;

  const laptopOnFloor = spec.prop.kind === "laptop" && spec.pose !== "holding-prop";
  if (laptopOnFloor) rest.prop_lap = [-1, 0.03, 0.5];

  const rig: RigData = { rest, anchors, hands: restingHands(spec), ...(seated ? { seated } : {}) };
  const program = resolveIdleProgram(spec, {
    personaId: opts.personaId,
    library: LIBRARY.filter((b) => canPlay(b.id) && reachable(b, anchors)),
    ...(opts.bias ? { bias: opts.bias } : {}),
  });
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

  paint(doc, spec);
  const extras: AvatarExtras = { version: 1, personaId: opts.personaId, background: spec.palette.background, rig, program };
  scene.setExtras({ avatar: extras });
  if (opts.idleClipSec) bakeClip(doc, nodes, motion, opts.idleClipSec, fps);

  await doc.transform(prune({ keepExtras: true, keepLeaves: false }), unpartition());
  let triangles = 0;
  for (const mesh of doc.getRoot().listMeshes()) for (const p of mesh.listPrimitives()) triangles += p.getIndices()!.getCount() / 3;
  return { glb: await io.writeBinary(doc), extras, triangles };
}

const SHORT_SLEEVES: ReadonlySet<string> = new Set(["tee"]);

function dropSlot(node: Node, slot: string) {
  const mesh = node.getMesh();
  for (const prim of mesh?.listPrimitives() ?? []) {
    if (prim.getMaterial()?.getName() !== slot) continue;
    mesh!.removePrimitive(prim);
    prim.dispose();
  }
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
      if (kind === "notebook") return { L: "book_L", R: "book_R" };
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
