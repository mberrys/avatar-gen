import type { Document, Material, Node, Primitive } from "@gltf-transform/core";
import { weldPrimitive } from "@gltf-transform/functions";
import type { AvatarSpec } from "../persona/schema.js";
import { UPPER_ARM, type RigNode } from "./rig.js";

/**
 * Striped clothes. Stripes are cut into the garment at assembly, like coloured clay rolled
 * flat into it, so every top has them without a model of its own and nothing can poke through.
 */

type Top = AvatarSpec["outfit"]["top"];
interface Vertex {
  /** Where the vertex falls across the stripes: a whole number is the start of a stripe. */
  f: number;
  /** Its height in the rig node's space. */
  h: number;
  /** Position and normal, in the mesh's own space. */
  at: number[];
}

/** Woven cloth is striped from top to bottom, knits and tees run round the body. */
const UPRIGHT: Partial<Record<Top, { body: number; arm: number; width: number }>> = {
  shirt: { body: 34, arm: 10, width: 0.4 },
  apron: { body: 30, arm: 10, width: 0.45 },
  blazer: { body: 44, arm: 12, width: 0.13 },
};
const ROUND = { every: 0.115, width: 0.4 };
/** Two rounded ends meet in an elbow and turn in each other: stripes there would break up. */
const ELBOW = 0.1;

/** Recolours every other band of the garment's main colour to the `stripe` slot. */
export function cutStripes(doc: Document, meshes: ReadonlyMap<RigNode, Node[]>, top: Top): void {
  const upright = UPRIGHT[top];
  const width = upright?.width ?? ROUND.width;
  const paint = doc.createMaterial("stripe");
  for (const [rigNode, leaves] of meshes) {
    const upper = rigNode.startsWith("upperarm");
    const turns = upright && (rigNode === "torso" ? upright.body : upright.arm);
    for (const leaf of leaves) {
      const mesh = leaf.getMesh();
      if (!mesh || leaf.getName() !== `outfit/${top}`) continue;
      const m = leaf.getMatrix();
      const across = (x: number, y: number, z: number) => {
        const [px, py, pz] = [0, 1, 2].map((k) => m[k]! * x + m[4 + k]! * y + m[8 + k]! * z + m[12 + k]!) as [number, number, number];
        if (turns) return (Math.atan2(px, pz) / (2 * Math.PI)) * turns - width / 2;
        return (py - (rigNode === "torso" ? 0 : upper ? ELBOW - UPPER_ARM : -ELBOW)) / ROUND.every; // sleeves start with a whole band
      };
      for (const prim of mesh.listPrimitives()) {
        if (prim.getMaterial()?.getName() !== "top") continue;
        const height = (x: number, y: number, z: number) => m[1]! * x + m[5]! * y + m[9]! * z + m[13]!;
        // Upright stripes would run together into a star on top of the arm.
        const range: [number, number] = rigNode === "torso" ? [-Infinity, Infinity] : upper ? [ELBOW - UPPER_ARM, turns ? 0 : Infinity] : [-Infinity, -ELBOW];
        const [plain, striped] = split(prim, across, turns ?? 0, width, height, range);
        mesh.removePrimitive(prim);
        if (plain.length) mesh.addPrimitive(primitive(doc, plain, prim.getMaterial()!));
        if (striped.length) mesh.addPrimitive(primitive(doc, striped, paint));
        prim.dispose();
      }
    }
  }
}

type Field = (x: number, y: number, z: number) => number;

/**
 * Cuts every triangle along the edges of the stripes. `turns` is how many stripes close a circle,
 * 0 if they are level; what lies outside the heights in `range` stays plain.
 */
function split(prim: Primitive, across: Field, turns: number, width: number, height: Field, range: [number, number]): [number[][], number[][]] {
  const [position, normal, index] = [prim.getAttribute("POSITION")!, prim.getAttribute("NORMAL")!, prim.getIndices()!];
  const vertices = Array.from({ length: position.getCount() }, (_, i): Vertex => {
    const p = position.getElement(i, []);
    return { f: across(p[0]!, p[1]!, p[2]!), h: height(p[0]!, p[1]!, p[2]!), at: [...p, ...normal.getElement(i, [])] };
  });
  const out: [number[][], number[][]] = [[], []];
  const emit = (k: 0 | 1, piece: Vertex[]) => {
    for (let j = 2; j < piece.length; j++) out[k].push(piece[0]!.at, piece[j - 1]!.at, piece[j]!.at);
  };
  for (let i = 0; i < index.getCount(); i += 3) {
    let tri = [0, 1, 2].map((k) => vertices[index.getScalar(i + k)]!);
    emit(0, clip(tri, "h", range[0], -1));
    emit(0, clip(tri, "h", range[1], 1));
    tri = clip(clip(tri, "h", range[0], 1), "h", range[1], -1);
    if (!tri.length) continue;
    // A triangle behind the back spans the place where the angle starts again.
    if (turns) tri = tri.map((v) => ({ ...v, f: v.f + turns * Math.round((tri[0]!.f - v.f) / turns) }));
    const low = Math.min(...tri.map((v) => v.f));
    const high = Math.max(...tri.map((v) => v.f));
    for (let n = Math.floor(low); n <= high; n++) {
      for (const [k, from, to] of [[1, n, n + width], [0, n + width, n + 1]] as const) {
        emit(k, clip(clip(tri, "f", from, 1), "f", to, -1));
      }
    }
  }
  return out;
}

/** The part of a polygon where `side * (value - edge)` is positive. */
function clip(polygon: Vertex[], by: "f" | "h", edge: number, side: 1 | -1): Vertex[] {
  const out: Vertex[] = [];
  polygon.forEach((b, i) => {
    const a = polygon.at(i - 1)!;
    const [da, db] = [side * (a[by] - edge), side * (b[by] - edge)];
    if ((da > 0 && db < 0) || (da < 0 && db > 0)) {
      const t = da / (da - db);
      const mix = (p: number, q: number) => p + (q - p) * t;
      out.push({ f: mix(a.f, b.f), h: mix(a.h, b.h), at: a.at.map((x, k) => mix(x, b.at[k]!)), [by]: edge });
    }
    if (db >= 0) out.push(b);
  });
  // Touching the edge with one side only leaves nothing to draw.
  return out.some((v) => side * (v[by] - edge) > 0) ? out : [];
}

function primitive(doc: Document, corners: number[][], material: Material): Primitive {
  const buffer = doc.getRoot().listBuffers()[0] ?? doc.createBuffer();
  const attribute = (from: number) =>
    doc.createAccessor().setType("VEC3").setBuffer(buffer).setArray(new Float32Array(corners.flatMap((c) => c.slice(from, from + 3))));
  const prim = doc.createPrimitive().setMaterial(material).setAttribute("POSITION", attribute(0)).setAttribute("NORMAL", attribute(3));
  weldPrimitive(prim);
  return prim;
}
