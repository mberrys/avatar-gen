/**
 * Second half of the bake: quantizes the .glb files Blender wrote and indexes them.
 *
 *   tsx kit/pack.ts [raw dir = out/kit-raw] [kit dir = assets/kit]
 */
import { mkdir, readdir, rename, rm, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { Logger, NodeIO, PropertyType, type Node } from "@gltf-transform/core";
import { KHRMeshQuantization } from "@gltf-transform/extensions";
import { dedup, prune, quantize, weld } from "@gltf-transform/functions";
import type { KitManifest } from "../src/avatar/kit.js";

const [raw = "out/kit-raw", kit = "assets/kit"] = process.argv.slice(2);
const io = new NodeIO().setLogger(new Logger(Logger.Verbosity.WARN)).registerExtensions([KHRMeshQuantization]);
const triangles = (n: Node): number =>
  (n.getMesh()?.listPrimitives() ?? []).reduce((s, p) => s + (p.getIndices()?.getCount() ?? 0) / 3, 0) +
  n.listChildren().reduce((s, c) => s + triangles(c), 0);

// The kit in use stays until its replacement is complete.
const fresh = `${kit}.new`;
await rm(fresh, { recursive: true, force: true });
await mkdir(fresh, { recursive: true });
const manifest: KitManifest = { version: 1, parts: {} };
let bytes = 0;
for (const file of (await readdir(raw)).filter((f) => f.endsWith(".glb")).sort()) {
  const doc = await io.read(join(raw, file));
  // Names carry the contract from here on; Blender's own names may have been de-duplicated.
  for (const node of doc.getRoot().listNodes()) {
    const x = node.getExtras() as { id?: string; node?: string; point?: string };
    const name = x.id ?? x.node ?? x.point;
    if (name) node.setName(name);
    node.setExtras({});
  }
  // Never merge materials: slots look identical here and differ only by name.
  await doc.transform(dedup({ propertyTypes: [PropertyType.ACCESSOR] }), weld(), quantize({ quantizePosition: 14, quantizeNormal: 8, quantizationVolume: "mesh" }), prune({ keepLeaves: true }));
  const slots = new Set<string>();
  for (const m of doc.getRoot().listMaterials()) slots.add(m.getName());
  for (const top of doc.getRoot().listScenes()[0]!.listChildren()) {
    const [id, fit] = top.getName().split("@") as [string, string];
    const entry = (manifest.parts[id] ??= { file, fits: [], triangles: 0, slots: [...slots].sort() });
    entry.fits.push(fit);
    entry.triangles = Math.max(entry.triangles, triangles(top));
  }
  const out = await io.writeBinary(doc);
  bytes += out.byteLength;
  await writeFile(join(fresh, file), out);
}
await writeFile(join(fresh, "manifest.json"), JSON.stringify(manifest, null, 2) + "\n");
await rm(kit, { recursive: true, force: true });
await rename(fresh, kit);
console.log(`packed ${Object.keys(manifest.parts).length} parts, ${(bytes / 1e6).toFixed(2)} MB`);
