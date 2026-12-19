import type { PersonaVersion } from "./schema.js";

const trimDot = (s: string) => s.replace(/\.$/, "");
const dots = (n: number) => "●".repeat(n) + "○".repeat(5 - n);

/** Plain-text view of one persona version for the terminal. */
export function formatPersona(v: PersonaVersion): string {
  const p = v.persona;
  const a = p.avatar;
  const c = p.consumption;
  const lines = [
    `${p.name} · ${p.archetype}  (v${v.version}${v.parentVersion ? ` from v${v.parentVersion}` : ""}, ${v.personaId})`,
    `“${p.tagline}”`,
    "",
    p.summary,
    `${p.demographics.ageRange} · ${p.demographics.occupation} · ${p.demographics.lifeStage} · ${p.demographics.setting}`,
    "",
    "Goals: " + p.goals.map(trimDot).join("; "),
    "Frustrations: " + p.frustrations.map(trimDot).join("; "),
    "",
    "INTERESTS",
    ...p.interests.map((i) => `  ${dots(i.intensity)} ${i.topic}: ${i.why}`),
    "",
    "CONSUMPTION BELIEFS",
    ...c.beliefs.map((b) => `  ${dots(b.strength)} ${b.statement}`),
    "",
    "PREFERENCES",
    `  Pricing: ${c.preferences.pricing}`,
    `  Will pay: ${c.preferences.willingnessToPay}`,
    `  Channels: ${c.preferences.channels.join(", ")}`,
    `  Decides on: ${c.preferences.decisionDrivers.join(", ")}`,
    `  Deal-breakers: ${c.preferences.dealBreakers.join(", ")}`,
    `  Trusts: ${c.preferences.trustSignals.join(", ")}`,
    `  Research: ${c.preferences.researchStyle}`,
    `  Values: ${c.preferences.brandValues.join(", ")}`,
    "",
    "AVATAR (claymation spec)",
    `  ${a.material} ${a.bodyShape} body, ${a.headShape} head, skin ${a.skinTone}, ${a.hair.style} hair ${a.hair.color}, ${a.eyes} eyes, ${a.expression}`,
    ...(a.headCovering !== "none" || a.facialHair !== "none" || a.mobility !== "standing" || a.assistive.length
      ? [`  head covering: ${a.headCovering}; facial hair: ${a.facialHair}; mobility: ${a.mobility}; assistive: ${a.assistive.join(", ") || "none"}`]
      : []),
    `  ${a.outfit.pattern} ${a.outfit.top} ${a.outfit.color}; accessories: ${a.accessories.join(", ") || "none"}; prop: ${a.prop.kind} ${a.prop.color}; pose: ${a.pose}`,
    `  palette ${a.palette.primary} ${a.palette.secondary} ${a.palette.accent} on ${a.palette.background}`,
    `  ${a.rationale}`,
    "",
    `Change: ${v.changeNote}`,
    `Model ${v.model} · ${v.usage.calls} call(s) · ${v.usage.promptTokens} in / ${v.usage.completionTokens} out tokens` +
      (v.usage.listCostUsd !== undefined ? ` · list $${v.usage.listCostUsd.toFixed(5)}` : "") +
      (v.usage.billing ? ` (${v.usage.billing})` : ""),
  ];
  return lines.join("\n");
}
