import { readFile } from "node:fs/promises";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import type { AvatarSpec } from "../persona/schema.js";

/** Index of the baked parts library, written by kit/pack.ts. */
export interface KitManifest {
  version: 1;
  parts: Record<string, { file: string; fits: string[]; triangles: number; slots: string[] }>;
}

export const KIT_DIR = fileURLToPath(new URL("../../assets/kit/", import.meta.url));

export async function loadManifest(dir = KIT_DIR): Promise<KitManifest> {
  return JSON.parse(await readFile(join(dir, "manifest.json"), "utf8")) as KitManifest;
}

export interface PartRef {
  /** `hair/short`, a key of the manifest. */
  id: string;
  /** The body shape, head shape or `any` the part must be shaped for. */
  fit: string;
}

/** Everything the spec asks to see, whether or not it is built yet. */
export function partsNeeded(spec: AvatarSpec): PartRef[] {
  const body = (id: string): PartRef => ({ id, fit: spec.bodyShape });
  const head = (id: string): PartRef => ({ id, fit: spec.headShape });
  const any = (id: string): PartRef => ({ id, fit: "any" });
  const hidesHair = !["none", "kippah"].includes(spec.headCovering);
  const parts: PartRef[] = [
    body(`outfit/${spec.outfit.top}`),
    head("head/base"),
    head(`eyes/${spec.eyes}`),
    head(`expression/${spec.expression}`),
  ];
  if (!hidesHair) parts.push(head(`hair/${spec.hair.style}`));
  if (spec.headCovering !== "none") parts.push(head(`covering/${spec.headCovering}`));
  if (spec.facialHair !== "none") parts.push(head(`facial-hair/${spec.facialHair}`));
  // Stripes are cut into the garment itself (stripes.ts), so they need no model.
  if (!["plain", "stripes"].includes(spec.outfit.pattern)) parts.push(body(`pattern/${spec.outfit.pattern}`));
  if (spec.mobility !== "standing") parts.push(body(`mobility/${spec.mobility}`));
  for (const a of new Set(spec.assistive)) {
    const id = `assistive/${a}`;
    parts.push(a === "hearing-aids" ? head(id) : a === "prosthetic-arm" ? body(id) : any(id));
  }
  for (const a of new Set(spec.accessories)) {
    if (a === "none") continue;
    // Nobody wears a cap over a turban or a tied headwrap; a hijab or a kippah goes under it.
    if (a === "cap" && ["turban", "headwrap"].includes(spec.headCovering)) continue;
    const id = `accessory/${a}`;
    parts.push(a === "headphones" || a === "cap" || a === "earrings" ? head(id) : a === "watch" ? any(id) : body(id));
  }
  if (spec.prop.kind !== "none") parts.push(any(`prop/${spec.prop.kind}`));
  // The round clay hands have no thumb of their own.
  if (spec.pose === "thumbs-up") parts.push(any("pose/thumbs-up"));
  return parts;
}

export function missingParts(spec: AvatarSpec, kit: KitManifest): string[] {
  return partsNeeded(spec)
    .filter((p) => !kit.parts[p.id]?.fits.includes(p.fit))
    .map((p) => p.id);
}

/** The kit has no model for something the persona has. Never drawn as something else. */
export class MissingPartsError extends Error {
  constructor(readonly missing: string[]) {
    super(`The parts library has no model yet for: ${missing.join(", ")}`);
    this.name = "MissingPartsError";
  }
}
