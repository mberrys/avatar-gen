import { ABSENT, FORCES, NOTHING_ON_PAGE, NO_LABEL, PROVENANCE_WORDS, backing, personaSections, type Graphic, type Row, type Section } from "../report/model.js";
import type { PersonaVersion } from "./schema.js";

const steps = (n: number, at: number | null) => Array.from({ length: n }, (_, i) => (i === at ? "●" : "○")).join("─");

/** The graphics of the web pages, in one line of text. The value itself is always beside them. */
export function graphicText(g: Graphic): string {
  if (g.kind === "level") return "●".repeat(g.value) + "○".repeat(5 - g.value);
  if (g.kind === "scale") return `${g.ends[0]} ${steps(g.steps, g.at)} ${g.ends[1]}`;
  if (g.kind === "balance") return `${g.ends[0]} ${steps(5, g.at)} ${g.ends[1]}`;
  return `(${[g.main, ...g.also].join(", ")})`;
}

const tag = (r: Row) => (r.claim ? ` [${r.provenance ? PROVENANCE_WORDS[r.provenance].word : NO_LABEL}]` : "");

function sectionLines(s: Section): string[] {
  const out = ["", s.title.toUpperCase()];
  if (s.note) out.push(`  ${s.note}`);
  if (s.absent) return [...out, `  ${ABSENT}`];
  if (s.id === "forces") {
    for (const f of FORCES) {
      const items = s.rows.filter((r) => r.list === f.list);
      out.push(`  ${f.label}:`, ...(items.length ? items.map((r) => `    - ${r.text}`) : [`    ${NOTHING_ON_PAGE}`]));
    }
    return out;
  }
  let group: string | undefined;
  s.rows.forEach((r, i) => {
    if (r.group && r.group !== group) out.push(`  ${r.group}:`);
    group = r.group;
    // A choice shows the value itself where the value is the choice.
    const drawn = r.graphic && !(r.graphic.kind === "choice" && r.text.startsWith(r.graphic.main)) ? `  ${graphicText(r.graphic)}` : "";
    if (!r.label) out.push(`  ${graphicText(r.graphic!)}${tag(r)} ${r.text}`);
    else if (r.list) {
      // A list with no labels says so once, not on every line.
      const bare = r.claim && !r.provenance;
      if (r.label !== s.rows[i - 1]?.label) out.push(`  ${r.label}${bare ? tag(r) : ""}:`);
      out.push(`    -${bare ? "" : tag(r)} ${r.text}${drawn}`);
    } else out.push(`  ${r.label}${tag(r)}: ${r.text}${drawn}`);
    if (r.detail) out.push(`      ${r.detail}`);
  });
  if (s.unknown.length) out.push(`  Not known from the inputs: ${s.unknown.join(", ")}.`);
  return out;
}

/** Plain-text report of one persona version for the terminal. */
export function formatPersona(v: PersonaVersion): string {
  const p = v.persona;
  const a = p.avatar;
  const b = backing(p);
  return [
    `${p.name} · ${p.archetype}  (v${v.version}${v.parentVersion ? ` from v${v.parentVersion}` : ""}, ${v.personaId})`,
    ...(v.set ? [`Persona ${v.set.index + 1} of ${v.set.of} in ${v.set.setId}`] : []),
    `“${p.tagline}”`,
    "",
    p.summary,
    "",
    "AI-generated hypothesis: validate before acting.",
    b.total ? `What backs it: ${b.counts.filter((c) => c.n).map((c) => `${c.n} ${PROVENANCE_WORDS[c.provenance].word.toLowerCase()}`).join(", ")}.` : "What backs it: saved before claims were labelled.",
    ...(b.unlabelled.length ? [`${NO_LABEL}: ${b.unlabelled.join(", ")}.`] : []),
    ...personaSections(p).flatMap(sectionLines),
    "",
    "AVATAR SPEC (identity drawn in code, styling by the model)",
    `  ${a.material} ${a.bodyShape} body, ${a.headShape} head, skin ${a.skinTone}, ${a.hair.style} hair ${a.hair.color}, ${a.eyes} eyes, ${a.expression}`,
    ...(a.headCovering !== "none" || a.facialHair !== "none" || a.mobility !== "standing" || a.assistive.length
      ? [`  head covering: ${a.headCovering}; facial hair: ${a.facialHair}; mobility: ${a.mobility}; assistive: ${a.assistive.join(", ") || "none"}`]
      : []),
    `  ${a.outfit.pattern} ${a.outfit.top} ${a.outfit.color}; accessories: ${a.accessories.join(", ") || "none"}; prop: ${a.prop.kind} ${a.prop.color}; pose: ${a.pose}`,
    `  palette ${a.palette.primary} ${a.palette.secondary} ${a.palette.accent} on ${a.palette.background}`,
    "",
    ...(v.warnings?.length ? ["CHECKS", ...v.warnings.map((w) => `  ! ${w}`), ""] : []),
    `Change: ${v.changeNote}`,
    `Model ${v.model}${v.generation ? ` · prompt ${v.generation.promptVersion}` : ""} · facts ${v.product.factsHash} · ${v.usage.calls} call(s) · ${v.usage.promptTokens} in / ${v.usage.completionTokens} out tokens` +
      (v.usage.listCostUsd !== undefined ? ` · list $${v.usage.listCostUsd.toFixed(5)}` : "") +
      (v.usage.billing ? ` (${v.usage.billing})` : ""),
  ].join("\n");
}
