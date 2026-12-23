import { readFile } from "node:fs/promises";
import { intake, type IntakeInput } from "./intake/index.js";
import type { UrlIntakeOptions } from "./intake/url.js";
import { extractFacts } from "./extract/facts.js";
import { preflight, type PreflightOptions, type PreflightReport } from "./preflight/index.js";
import type { PersonaVersion } from "./persona/schema.js";
import type { ProductFacts, SourceDoc } from "./types.js";

export interface PreparedRun {
  sources: SourceDoc[];
  facts: ProductFacts;
  report: PreflightReport;
}

/**
 * Step 1 of the pipeline: read inputs, extract facts, decide whether a paid
 * run is justified. Costs nothing: no LLM call happens here.
 *
 * Step 2 (persona generation) takes a PreparedRun and calls GuardedLlm.run,
 * which re-checks `report.ready` and the facts hash before spending anything.
 */
export async function prepareRun(
  input: IntakeInput,
  opts: { url?: UrlIntakeOptions; preflight?: Partial<PreflightOptions> } = {},
): Promise<PreparedRun> {
  const { sources, errors } = await intake(input, opts.url);
  const facts = extractFacts(sources);
  const report = preflight(facts, { ...opts.preflight, intakeErrors: errors });
  return { sources, facts, report };
}

/** Where a run's inputs live, as saved with each persona version so a revise can read them again. */
export type SavedInputs = NonNullable<PersonaVersion["inputs"]>;

/** prepareRun for inputs kept as URLs and file paths. */
export async function prepareSavedInputs(
  inputs: SavedInputs,
  opts: { url?: UrlIntakeOptions; preflight?: Partial<PreflightOptions> } = {},
): Promise<PreparedRun> {
  const metadata = await Promise.all(
    inputs.metadata.map(async (p) => JSON.parse(await readFile(p, "utf8")) as Record<string, unknown>),
  );
  return prepareRun(
    { urls: inputs.urls, metadata, documents: inputs.documents },
    { ...opts, url: { ...(inputs.render ? { render: true } : {}), ...opts.url } },
  );
}
