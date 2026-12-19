import type { ProductFacts } from "../types.js";
import type { PreflightReport } from "./index.js";

const ok = (b: boolean) => (b ? "✔" : "✘");

/** Human-readable report for the CLI (the web UI in step 4 renders the JSON). */
export function formatReport(report: PreflightReport, facts: ProductFacts): string {
  const L: string[] = [];
  L.push(report.ready ? "PREFLIGHT PASSED — inputs are enough for a run." : "PREFLIGHT FAILED — no paid run will be made.");
  L.push(`Product: ${facts.name?.value ?? "(unnamed)"}${facts.category ? ` · ${facts.category.value}` : ""}`);
  L.push(`Sources: ${facts.corpus.map((c) => `${c.sourceId} (${c.words}w)`).join(", ") || "none"}`);
  L.push(`Estimated prompt size: ~${report.estimatedInputTokens} tokens · facts ${report.factsHash}`);
  L.push("");
  for (const o of report.outputs) {
    L.push(`${ok(o.ready)} ${o.label}  (score ${o.score})`);
    for (const c of o.checks) {
      L.push(`   ${ok(c.met)} ${c.label}${c.required ? " [required]" : ""}: ${truncate(c.found, 110)}`);
    }
  }
  if (report.blockers.length) {
    L.push("", "Blocking:");
    for (const b of report.blockers) L.push(`  • ${b}`);
  }
  if (report.missing.length) {
    L.push("", "To improve the inputs:");
    for (const m of report.missing) L.push(`  ${m.required ? "!" : "-"} ${m.item}: ${m.hint}`);
  }
  if (report.warnings.length) {
    L.push("", "Warnings:");
    for (const w of report.warnings) L.push(`  ⚠ ${w}`);
  }
  return L.join("\n");
}

function truncate(s: string, n: number): string {
  return s.length > n ? `${s.slice(0, n - 1)}…` : s;
}
