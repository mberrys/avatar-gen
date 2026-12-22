import type { PersonaVersion, Provenance } from "./schema.js";
import { AXIS_NAMES, axisWord } from "./personality.js";
import { provenanceMix } from "./validate.js";

const trimDot = (s: string) => s.replace(/\.$/, "");
const dots = (n: number) => "●".repeat(n) + "○".repeat(5 - n);
const TAG: Record<Provenance, string> = { stated: "stated", inferred: "inferred", "category-norm": "norm", hypothesis: "HYPOTHESIS" };
/** Versions from before provenance existed say so, rather than borrowing support they never had. */
const tag = (p?: Provenance) => `[${p ? TAG[p] : "unlabelled"}]`;
const orDash = (s: string | null | undefined) => s ?? "—";

/** Plain-text view of one persona version for the terminal. */
export function formatPersona(v: PersonaVersion): string {
  const p = v.persona;
  const a = p.avatar;
  const c = p.consumption;
  const s = p.segmentation;
  const d = p.demographics;
  const m = p.spending;
  const t = p.personality;
  const claims = [...p.interests, ...c.beliefs, ...(s ? [s.situation, s.job, ...s.outcomes, s.involvement, s.risk, s.priceOrientation, s.adoption, s.categoryUsage] : []), ...(m ? [m.purchaseHistory, m.rhythm, m.budget, m.style, ...m.whatWouldChangeIt] : []), ...(t ? [t] : [])];
  const mix = provenanceMix(claims);
  const mixLine = Object.entries(mix).filter(([, n]) => n).map(([k, n]) => `${n} ${k}`).join(", ");

  const lines = [
    `${p.name} · ${p.archetype}  (v${v.version}${v.parentVersion ? ` from v${v.parentVersion}` : ""}, ${v.personaId})`,
    ...(v.set ? [`Persona ${v.set.index + 1} of ${v.set.of} in ${v.set.setId}`] : []),
    `AI-generated hypothesis: validate before acting. Claims: ${mixLine}.`,
    `“${p.tagline}”`,
    "",
    p.summary,
    `${orDash(d.ageRange)} · ${orDash(d.occupation)} · ${orDash(d.lifeStage)} · ${orDash(d.setting)} ${tag(d.provenance)}`,
    ...(p.claimedAudience ? [`Seller's target audience (a claim): ${p.claimedAudience}`] : []),
  ];

  if (s) {
    lines.push(
      "",
      "BUYING SITUATION",
      `  ${tag(s.situation.provenance)} ${s.situation.trigger}`,
      ...[["when", s.situation.when], ["where", s.situation.where], ["with", s.situation.withWhom]]
        .filter(([, x]) => x)
        .map(([k, x]) => `    ${k}: ${x}`),
      `    today: ${s.situation.currentAlternative}`,
      `  Job ${tag(s.job.provenance)}: ${s.job.verb} ${s.job.object} ${s.job.context} (${s.job.dimension})`,
      ...s.outcomes.map((o) => `  Outcome ${tag(o.provenance)}: ${o.direction} ${o.metric} ${o.object}${o.addressedBy ? `  ← ${o.addressedBy}` : ""}`),
      `  Forces (seller's claims): push ${s.forces.push.join("; ") || "—"} | pull ${s.forces.pull.join("; ") || "—"} | anxiety ${s.forces.anxiety.join("; ") || "—"} | habit ${s.forces.habit.join("; ") || "—"}`,
      `  Involvement ${s.involvement.value} ${tag(s.involvement.provenance)} · risk ${s.risk.value.dominant}${s.risk.value.also.length ? ` (+${s.risk.value.also.join(", ")})` : ""} ${tag(s.risk.provenance)}`,
      `  Price ${s.priceOrientation.value} ${tag(s.priceOrientation.provenance)} · adoption ${s.adoption.value} ${tag(s.adoption.provenance)} · usage ${s.categoryUsage.value} ${tag(s.categoryUsage.provenance)}`,
      ...(s.valueEmphasis ?? []).map((x) => `  Value ${tag(x.provenance)}: ${x.value} ← ${x.consequence} ← ${x.attribute}`),
      ...(s.b2b
        ? [`  B2B ${tag(s.b2b.provenance)}: ${s.b2b.role}, ${s.b2b.buyClass}, ${s.b2b.buyingGroup}, career risk ${s.b2b.careerRisk}; criteria ${s.b2b.decisionCriteria.join(", ")}`,
          ...(s.b2b.existingVendor || s.b2b.mustWorkWith?.length || s.b2b.companySize
            ? [`    vendor today: ${orDash(s.b2b.existingVendor)}; must work with: ${s.b2b.mustWorkWith?.join(", ") || "—"}; company: ${orDash(s.b2b.companySize)}`]
            : [])]
        : []),
    );
  }

  if (m) {
    const h = m.purchaseHistory;
    lines.push(
      "",
      "SPENDING (assumptions to check with real customers)",
      `  Bought before ${tag(h.provenance)}: ${h.boughtBefore}`,
      ...[["usual price", h.usualPrice], ["how often", h.howOften], ["last bought", h.lastBought]].filter(([, x]) => x).map(([k, x]) => `    ${k}: ${x}`),
      `  Rhythm ${m.rhythm.value} ${tag(m.rhythm.provenance)} · style ${m.style.value} ${tag(m.style.provenance)}`,
      `  Budget ${m.budget.level} ${tag(m.budget.provenance)}, ${m.budget.cost === "unknown" ? "cost pattern unknown" : `${m.budget.cost} cost`}: ${m.budget.note}`,
      ...m.whatWouldChangeIt.map((x) => `  Would change it ${tag(x.provenance)}: ${x.lever}: ${x.change}`),
    );
  } else {
    lines.push("", "SPENDING: none (saved before it was added; revise the persona to fill it)");
  }

  lines.push(
    "",
    "Goals: " + p.goals.map(trimDot).join("; "),
    "Frustrations: " + p.frustrations.map(trimDot).join("; "),
    "",
    "INTERESTS",
    ...p.interests.map((i) => `  ${dots(i.intensity)} ${tag(i.provenance)} ${i.topic}: ${i.why}`),
    "",
    "CONSUMPTION BELIEFS",
    ...c.beliefs.map((b) => `  ${dots(b.strength)} ${tag(b.provenance)} ${b.statement}`),
    "",
    "PREFERENCES",
    `  Pricing: ${c.preferences.pricing}`,
    `  Will pay: ${c.preferences.willingnessToPay}`,
    `  Channels: ${c.preferences.channels.join(", ")}`,
    `  Decides on: ${c.preferences.decisionDrivers.join(", ")}`,
    `  Deal-breakers: ${c.preferences.dealBreakers.join(", ")}`,
    `  Trusts: ${c.preferences.trustSignals.join(", ")}`,
    `  Research: ${c.preferences.researchStyle}`,
    `  Brand values: ${c.preferences.brandValues.join(", ")}`,
    "",
    ...(t
      ? [
          `PERSONALITY TYPE ${tag(t.provenance)}: ${t.type} (${t.name})`,
          "  Inferred character detail. Not measured, and not a predictor of what this person buys.",
          ...AXIS_NAMES.map((a) => `  ${t[a].letter} ${axisWord(a, t[a].letter)}, ${t[a].lean} lean: ${t[a].reason}`),
        ]
      : ["PERSONALITY TYPE: none (saved before types were added; revise the persona to infer one)"]),
    "",
    "AVATAR (claymation spec; identity drawn in code, styling by the model)",
    `  ${a.material} ${a.bodyShape} body, ${a.headShape} head, skin ${a.skinTone}, ${a.hair.style} hair ${a.hair.color}, ${a.eyes} eyes, ${a.expression}`,
    ...(a.headCovering !== "none" || a.facialHair !== "none" || a.mobility !== "standing" || a.assistive.length
      ? [`  head covering: ${a.headCovering}; facial hair: ${a.facialHair}; mobility: ${a.mobility}; assistive: ${a.assistive.join(", ") || "none"}`]
      : []),
    `  ${a.outfit.pattern} ${a.outfit.top} ${a.outfit.color}; accessories: ${a.accessories.join(", ") || "none"}; prop: ${a.prop.kind} ${a.prop.color}; pose: ${a.pose}`,
    `  palette ${a.palette.primary} ${a.palette.secondary} ${a.palette.accent} on ${a.palette.background}`,
    `  ${a.rationale}`,
    "",
    ...(v.warnings?.length ? ["CHECKS", ...v.warnings.map((w) => `  ! ${w}`), ""] : []),
    `Change: ${v.changeNote}`,
    `Model ${v.model}${v.generation ? ` · prompt ${v.generation.promptVersion}` : ""} · facts ${v.product.factsHash} · ${v.usage.calls} call(s) · ${v.usage.promptTokens} in / ${v.usage.completionTokens} out tokens` +
      (v.usage.listCostUsd !== undefined ? ` · list $${v.usage.listCostUsd.toFixed(5)}` : "") +
      (v.usage.billing ? ` (${v.usage.billing})` : ""),
  );
  return lines.join("\n");
}
