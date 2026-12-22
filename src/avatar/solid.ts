import { Vector3 } from "three";
import type { Solid, Vec3 } from "./rig.js";

/** Rows and sectors of a Solid. Coarse on purpose: hands and arms are about as wide as a cell. */
export const ROWS = 18;
export const SECTORS = 24;

/** The outline of a cloud of surface points. */
export function solidOf(points: readonly Vec3[]): Solid {
  let [bottom, top] = [Infinity, -Infinity];
  for (const p of points) {
    bottom = Math.min(bottom, p[1]);
    top = Math.max(top, p[1]);
  }
  const r = new Array<number>(ROWS * SECTORS).fill(0);
  for (const [x, y, z] of points) {
    const row = Math.min(ROWS - 1, Math.floor(((y - bottom) / (top - bottom)) * ROWS));
    const i = row * SECTORS + (Math.floor((Math.atan2(x, z) / (2 * Math.PI) + 1) * SECTORS) % SECTORS);
    r[i] = Math.max(r[i]!, Math.hypot(x, z));
  }
  const round = (n: number) => Math.round(n * 1000) / 1000;
  return { bottom: round(bottom), top: round(top), r: r.map(round) };
}

/** How far a ball of radius `pad` at `p` is inside the outline, sideways; negative when clear. */
function inside(s: Solid, x: number, y: number, z: number, pad: number): number {
  const row = Math.min(ROWS - 1, Math.max(0, ((y - s.bottom) / (s.top - s.bottom)) * ROWS - 0.5));
  const a = (Math.atan2(x, z) / (2 * Math.PI) + 1) * SECTORS - 0.5;
  const [i, k] = [Math.floor(row), Math.floor(a)];
  const at = (q: number, c: number) => s.r[Math.min(ROWS - 1, q) * SECTORS + (c % SECTORS)]!;
  const mix = (u: number, v: number, t: number) => u + (v - u) * t;
  const radius = mix(mix(at(i, k), at(i, k + 1), a - k), mix(at(i + 1, k), at(i + 1, k + 1), a - k), row - i);
  // Past either end the outline closes over the distance of the ball's own radius.
  const past = Math.max(0, s.bottom - y, y - s.top) / pad;
  return (radius + pad) * Math.sqrt(Math.max(0, 1 - past * past)) - Math.hypot(x, z);
}

const E = 0.03;

/** The shortest way out for a ball of radius `pad` at `p`, or null when it is clear. */
export function wayOut(s: Solid, p: Vector3, pad: number): Vector3 | null {
  const f = inside(s, p.x, p.y, p.z, pad);
  if (f <= 0) return null;
  const g = new Vector3(
    inside(s, p.x + E, p.y, p.z, pad) - inside(s, p.x - E, p.y, p.z, pad),
    inside(s, p.x, p.y + E, p.z, pad) - inside(s, p.x, p.y - E, p.z, pad),
    inside(s, p.x, p.y, p.z + E, pad) - inside(s, p.x, p.y, p.z - E, pad),
  ).divideScalar(2 * E);
  return g.multiplyScalar(-f / Math.max(1, g.lengthSq()));
}

export function depth(s: Solid, p: Vector3, pad: number): number {
  return Math.max(0, inside(s, p.x, p.y, p.z, pad));
}
