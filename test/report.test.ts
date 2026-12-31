import { readFileSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { formatPersona } from "../src/persona/format.js";
import { assignPersonality } from "../src/persona/personality.js";
import { PersonaVersion } from "../src/persona/schema.js";
import { NOTHING_ON_PAGE, PROVENANCE_WORDS, SECTION_IDS, SECTION_TITLES, SET_ROWS, allRows, backing, personaSections, usual, type Row, type Section } from "../src/report/model.js";
import { fixture } from "./helpers.js";

const answer = JSON.parse(readFileSync(fixture("persona-output.json"), "utf8"));
const saved = JSON.parse(readFileSync(join(import.meta.dirname, "..", "examples", "tracewell-priya-raman", "v001.json"), "utf8"));

/** The same persona as each schema version saved it. */
function savedAs(schemaVersion: 1 | 2 | 3 | 4 | 5): PersonaVersion {
  const v = structuredClone(saved);
  v.schemaVersion = schemaVersion;
  if (schemaVersion > 1) {
    const { interests, consumption, demographics, segmentation, goals, frustrations } = structuredClone(answer);
    Object.assign(v.persona, { interests, consumption, demographics, segmentation, goals, frustrations });
    if (schemaVersion < 5) {
      const plain = (v: unknown): unknown => (Array.isArray(v) ? v.map(plain) : (v as { text: string }).text);
      const { persona } = v;
      Object.assign(persona, { goals: plain(goals), frustrations: plain(frustrations) });
      for (const [k, x] of Object.entries(persona.consumption.preferences)) persona.consumption.preferences[k] = plain(x);
    }
    if (schemaVersion < 4) for (const k of ["existingVendor", "mustWorkWith", "companySize"]) delete v.persona.segmentation.b2b[k];
  }
  if (schemaVersion > 2) v.persona.personality = assignPersonality(answer.personality);
  if (schemaVersion > 3) v.persona.spending = answer.spending;
  return PersonaVersion.parse(v);
}
const all = ([1, 2, 3, 4, 5] as const).map(savedAs);

describe("report", () => {
  it("has the same ten sections and eight traits for every saved format", () => {
    for (const v of all) {
      const sections = personaSections(v.persona);
      expect(sections.map((s) => s.id)).toEqual(SECTION_IDS);
      if (v.schemaVersion > 1) expect(sections[0]!.rows).toHaveLength(8);
      for (const s of sections) expect(s.absent ? s.rows.length === 0 : s.rows.length > 0, `${s.id} v${v.schemaVersion}`).toBe(true);
      const keys = allRows(v.persona).map((r) => r.key);
      expect(new Set(keys).size).toBe(keys.length);
    }
    const absent = all.map((v) => personaSections(v.persona).filter((s) => s.absent).map((s) => s.id));
    expect(absent).toEqual([["glance", "situation", "forces", "spending", "personality"], ["spending", "personality"], ["spending"], [], []]);
  });

  it("says the same in the terminal: every section, row and claim count", () => {
    for (const v of all) {
      const text = formatPersona(v);
      const at = Object.values(SECTION_TITLES).map((t) => text.indexOf(`\n${t.toUpperCase()}\n`));
      expect(at.every((x, i) => x > 0 && (i === 0 || x > at[i - 1]!))).toBe(true);
      for (const r of allRows(v.persona)) expect(text).toContain(r.text);
      const b = backing(v.persona);
      // Labels printed beside claims, less the background facts, which the count leaves out.
      const about = allRows(v.persona).filter((r) => r.key.startsWith("about."));
      for (const { provenance, n } of b.counts) {
        const { word } = PROVENANCE_WORDS[provenance];
        expect(text.split(`[${word}]`).length - 1 - about.filter((r) => r.provenance === provenance).length, word).toBe(n);
        if (n) expect(text).toContain(`${n} ${word.toLowerCase()}`);
      }
    }
    expect(backing(all[0]!.persona).total).toBe(0);
    expect(backing(all[3]!.persona).unlabelled).toEqual(expect.arrayContaining(["Goals", "Frustrations", "Pricing", "Deal-breakers"]));
    // From schema 5 on every claim has a label; what was saved without one is never given one.
    expect(backing(all[4]!.persona).unlabelled).toEqual([]);
    const goals = (v: PersonaVersion) => allRows(v.persona).filter((x) => x.list === "goals");
    expect(goals(all[3]!).map((x) => x.text)).toEqual(goals(all[4]!).map((x) => x.text));
    expect(goals(all[3]!).every((x) => !x.provenance && !x.evidence)).toBe(true);
  });

  it("orders interests and beliefs strongest first and always starts a scale at its low end", () => {
    const p = structuredClone(all[3]!.persona);
    p.interests.forEach((x, i) => (x.intensity = (i % 5) + 1));
    p.segmentation!.adoption.value = "laggard";
    p.spending!.rhythm.value = "one-off";
    p.spending!.budget.level = "unknown";
    const [glance, interests] = personaSections(p);
    const levels = interests!.rows.map((r) => (r.graphic?.kind === "level" ? r.graphic.value : 0));
    expect(levels).toEqual([...levels].sort((a, b) => b - a));
    const at = (key: string) => glance!.rows.find((r) => r.key === key)!;
    expect(at("seg.adoption").graphic).toMatchObject({ steps: 5, at: 0 });
    expect(at("spend.rhythm").graphic).toMatchObject({ steps: 3, at: 0 });
    expect(at("spend.budget")).toMatchObject({ text: "Unknown", graphic: { steps: 3, at: null } });
  });

  it("names what the inputs did not say, and an empty force says so", () => {
    const v = structuredClone(all[3]!);
    v.persona.segmentation!.situation.where = null;
    v.persona.segmentation!.forces.habit = [];
    v.persona.demographics.ageRange = null;
    const by = Object.fromEntries(personaSections(v.persona).map((s) => [s.id, s]));
    expect(by.situation!.unknown).toContain("where");
    expect(by.about!.unknown).toContain("age");
    expect(formatPersona(v)).toContain(`Holds back: habit:\n    ${NOTHING_ON_PAGE}`);
  });

  it("compares a set on rows that exist", () => {
    const sections = personaSections(all[3]!.persona);
    for (const want of SET_ROWS) {
      const { rows } = sections.find((s) => s.id === want.section)!;
      for (const k of want.keys ?? []) expect(rows.some((r) => r.key === k), k).toBe(true);
      if (want.list) expect(rows.some((r) => r.list === want.list), want.list).toBe(true);
    }
  });

  it("says a section's usual label once, and never for the buying situation", () => {
    const claims = (id: Section["id"], ...labels: (Row["provenance"])[]): Section => ({
      id, title: id, unknown: [],
      rows: labels.map((provenance, i) => ({ key: `k${i}`, label: "", text: "x", claim: true as const, ...(provenance ? { provenance } : {}) })),
    });
    expect(usual(claims("interests", "hypothesis", "hypothesis", "inferred", "hypothesis"))).toEqual({ provenance: "hypothesis", n: 3, of: 4 });
    // Half is not most, two claims are too few to have a usual one, and rows without a label do not count.
    expect(usual(claims("preferences", "hypothesis", "hypothesis", "inferred", "stated"))).toBeNull();
    expect(usual(claims("beliefs", "stated", "stated"))).toBeNull();
    expect(usual(claims("about", "stated", "stated", "stated", undefined, undefined))).toEqual({ provenance: "stated", n: 3, of: 3 });
    expect(usual(claims("situation", "hypothesis", "hypothesis", "hypothesis"))).toBeNull();
  });
});
