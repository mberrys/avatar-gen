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

/** Every readable persona in the folder with all its versions, oldest first. */
async function loadAll(root: string): Promise<{ personas: PersonaVersion[][]; unreadable: string[] }> {
  const entries = await readdir(root, { withFileTypes: true }).catch((e: NodeJS.ErrnoException) => {
    if (e.code === "ENOENT") return [];
    throw e;
  });
  const out = { personas: [] as PersonaVersion[][], unreadable: [] as string[] };
  await Promise.all(
    entries
      .filter((e) => e.isDirectory() && isPersonaId(e.name))
      .map(async (e) => {
        try {
          const versions = await loadPersona(root, e.name);
          if (versions) out.personas.push(versions);
        } catch {
          out.unreadable.push(e.name);
        }
      }),
  );
  return out;
}

/**
 * Reports on one product share one backdrop: the one its earliest saved persona was given.
 * It is put on only what is shown. The saved files keep what the model picked, and a
 * revision reads those, so call this on what leaves for a page and never on what is saved.
 */
export async function withProductBackdrop(root: string, versions: PersonaVersion[]): Promise<PersonaVersion[]> {
  return dress(versions, (await loadAll(root)).personas);
}

const product = (v: PersonaVersion) => v.product.name?.trim().toLowerCase();

function dress(versions: PersonaVersion[], all: PersonaVersion[][]): PersonaVersion[] {
  // Every version, because a revision can be the first to name the product.
  const firsts = all.flat().sort((a, b) => a.createdAt.localeCompare(b.createdAt) || a.personaId.localeCompare(b.personaId) || a.version - b.version);
  return versions.map((v) => {
    const background = product(v) && firsts.find((f) => product(f) === product(v))?.persona.avatar.palette.background;
    if (!background) return v;
    const { avatar } = v.persona;
    return { ...v, persona: { ...v.persona, avatar: { ...avatar, palette: { ...avatar.palette, background } } } };
  });
}

/** All saved personas. A file that does not load is reported by name, and the rest still show. */
export async function loadLibrary(root: string): Promise<Library> {
  const { personas, unreadable } = await loadAll(root);
  const latest = dress(personas.map((v) => v.at(-1)!), personas);
  return {
    personas: personas
      .map((versions, i) => ({ latest: latest[i]!, firstCreatedAt: versions[0]!.createdAt, versions: versions.length }))
      .sort((a, b) => b.firstCreatedAt.localeCompare(a.firstCreatedAt) || a.latest.personaId.localeCompare(b.latest.personaId)),
    unreadable: unreadable.sort(),
  };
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
