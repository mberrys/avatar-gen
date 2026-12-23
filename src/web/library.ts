import { readdir } from "node:fs/promises";
import { join } from "node:path";
import { listVersions, loadVersion } from "../persona/store.js";
import type { PersonaVersion } from "../persona/schema.js";
import type { Library } from "./api.js";

/** Folder names the persona schema allows; also keeps `..` and `_inputs` out of every path. */
const ID = /^[A-Za-z0-9][\w.-]*$/;
export const isPersonaId = (s: string) => ID.test(s);

/** Every saved version of one persona, oldest first, or null when there is no such persona. */
export async function loadPersona(root: string, id: string): Promise<PersonaVersion[] | null> {
  if (!isPersonaId(id)) return null;
  const dir = join(root, id);
  const numbers = await listVersions(dir).catch(() => []);
  if (!numbers.length) return null;
  // The folder is the address: a copied or renamed one keeps working under its new name.
  return Promise.all(numbers.map(async (n) => ({ ...(await loadVersion(`${dir}@${n}`)), personaId: id })));
}

/** All saved personas. A file that does not load is reported by name, and the rest still show. */
export async function loadLibrary(root: string): Promise<Library> {
  const entries = await readdir(root, { withFileTypes: true }).catch((e: NodeJS.ErrnoException) => {
    if (e.code === "ENOENT") return [];
    throw e;
  });
  const out: Library = { personas: [], unreadable: [] };
  await Promise.all(
    entries
      .filter((e) => e.isDirectory() && isPersonaId(e.name))
      .map(async (e) => {
        try {
          const versions = await loadPersona(root, e.name);
          if (!versions) return;
          out.personas.push({ latest: versions.at(-1)!, firstCreatedAt: versions[0]!.createdAt, versions: versions.length });
        } catch {
          out.unreadable.push(e.name);
        }
      }),
  );
  out.personas.sort((a, b) => b.firstCreatedAt.localeCompare(a.firstCreatedAt) || a.latest.personaId.localeCompare(b.latest.personaId));
  out.unreadable.sort();
  return out;
}

/** Median list cost of a model call over saved versions; null until something has been paid for. */
export function costPerCall(library: Library): number | null {
  const costs = library.personas
    .map((p) => p.latest.usage)
    .filter((u) => u.calls > 0 && u.listCostUsd !== undefined)
    .map((u) => u.listCostUsd! / u.calls)
    .sort((a, b) => a - b);
  return costs.length ? costs[Math.floor(costs.length / 2)]! : null;
}
