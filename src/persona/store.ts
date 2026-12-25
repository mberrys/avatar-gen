import { mkdir, readFile, readdir, writeFile } from "node:fs/promises";
import { existsSync } from "node:fs";
import { basename, dirname, join } from "node:path";
import { PersonaVersion, type ContrastCell } from "./schema.js";
import type { Outfit } from "./wardrobe.js";

/**
 * Personas live on disk, one folder per persona and one file per version:
 *
 *   personas/pebbleplan-maya-the-solo-founder/v001.json
 *   personas/pebbleplan-maya-the-solo-founder/v002.json
 *
 * Files are never rewritten, so every earlier version stays readable and diffable.
 */
export const DEFAULT_PERSONA_ROOT = "personas";

const FILE = /^v(\d{3,})\.json$/;

export function slugify(s: string): string {
  return (
    s
      .toLowerCase()
      .normalize("NFKD")
      .replace(/[̀-ͯ]/g, "")
      .replace(/[^a-z0-9]+/g, "-")
      .replace(/^-+|-+$/g, "")
      .slice(0, 48) || "persona"
  );
}

/** Picks a new, unused folder name for a first version. */
export function newPersonaId(root: string, productName: string | undefined, personaName: string): string {
  const base = [productName, personaName].filter(Boolean).map((s) => slugify(s!)).join("-");
  let id = base;
  for (let n = 2; existsSync(join(root, id)); n++) id = `${base}-${n}`;
  return id;
}

export function versionFile(version: number): string {
  return `v${String(version).padStart(3, "0")}.json`;
}

export async function saveVersion(root: string, v: PersonaVersion): Promise<string> {
  const checked = PersonaVersion.parse(v);
  const dir = join(root, checked.personaId);
  await mkdir(dir, { recursive: true });
  const path = join(dir, versionFile(v.version));
  // "wx": refuse to overwrite an existing version.
  await writeFile(path, JSON.stringify(checked, null, 2) + "\n", { flag: "wx" });
  return path;
}

export async function listVersions(dir: string): Promise<number[]> {
  const names = await readdir(dir);
  return names
    .map((n) => FILE.exec(n)?.[1])
    .filter((n): n is string => !!n)
    .map(Number)
    .sort((a, b) => a - b);
}

/** The persona folder that a `loadVersion` reference is in. */
export const personaFolder = (ref: string): string => (FILE.test(basename(ref)) ? dirname(ref) : ref.replace(/@\d+$/, ""));

/**
 * Loads a version. `ref` is a persona folder (latest version), a folder plus
 * `@N`, or a path to one version file.
 */
export async function loadVersion(ref: string): Promise<PersonaVersion> {
  let path = ref;
  const at = /^(.*)@(\d+)$/.exec(ref);
  if (at) {
    path = join(at[1]!, versionFile(Number(at[2])));
  } else if (!FILE.test(basename(ref))) {
    const versions = await listVersions(ref);
    if (!versions.length) throw new Error(`No persona versions in ${ref}`);
    path = join(ref, versionFile(versions.at(-1)!));
  }
  return PersonaVersion.parse(JSON.parse(await readFile(path, "utf8")));
}

/** The latest version of each saved persona of a product, oldest first. A folder that does not load is left out, as it must not stop a new set. */
async function savedPersonas(root: string, productName: string | undefined): Promise<PersonaVersion[]> {
  const product = (s: string | null | undefined) => s?.trim().toLowerCase();
  if (!product(productName)) return [];
  const entries = await readdir(root, { withFileTypes: true }).catch(() => []);
  const all = await Promise.all(entries.filter((e) => e.isDirectory()).map((e) => loadVersion(join(root, e.name)).catch(() => null)));
  return all
    .filter((v): v is PersonaVersion => !!v && product(v.product.name) === product(productName))
    .sort((a, b) => a.createdAt.localeCompare(b.createdAt) || a.personaId.localeCompare(b.personaId));
}

export interface SavedPersonas {
  /** What each was built for, read from its own segmentation so that a revision or a single persona counts too. */
  existing: ContrastCell[];
  /** What each wears. */
  saved: Outfit[];
}

/** What a new set must know about the product's saved personas, to cover and look like something else. */
export async function savedSoFar(root: string, productName: string | undefined): Promise<SavedPersonas> {
  const all = await savedPersonas(root, productName);
  return { existing: all.flatMap(cellOf), saved: all.map((v) => v.persona.avatar.outfit) };
}

const cellOf = ({ persona: { segmentation: s, spending }, set, version }: PersonaVersion): ContrastCell[] =>
  s
    ? [{
        // A revision can move the persona to another situation, but keeps the cell it was first built for.
        situation: (version === 1 && set?.cell.situation) || `${s.situation.trigger} (today: ${s.situation.currentAlternative})`,
        adoption: s.adoption.value,
        priceOrientation: s.priceOrientation.value,
        categoryUsage: s.categoryUsage.value,
        spendingStyle: spending?.style.value ?? null,
      }]
    : [];
