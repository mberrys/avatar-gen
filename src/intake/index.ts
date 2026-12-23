import type { SourceDoc } from "../types.js";
import { intakeUrl, type UrlIntakeOptions } from "./url.js";
import { intakeDocument, intakeMetadata } from "./files.js";

export interface IntakeInput {
  urls?: string[];
  /** Inline metadata objects (e.g. from the web UI in step 4). */
  metadata?: Record<string, unknown>[];
  /** Paths to .md/.txt/.html/.pdf documents or .json metadata files. */
  documents?: string[];
}

export interface IntakeResult {
  sources: SourceDoc[];
  /** Inputs that failed entirely (bad URL, unreadable file). */
  errors: { input: string; error: string }[];
}

export async function intake(input: IntakeInput, urlOpts: UrlIntakeOptions = {}): Promise<IntakeResult> {
  const errors: IntakeResult["errors"] = [];
  const attempt = async (name: string, load: () => SourceDoc[] | Promise<SourceDoc[]>): Promise<SourceDoc[]> => {
    try {
      return await load();
    } catch (e) {
      errors.push({ input: name, error: msg(e) });
      return [];
    }
  };
  // Order: metadata first (most trusted), then urls, then documents, each as given. A site's
  // pages keep the order they were chosen in, since lists of facts fill up from the first.
  const sources = (
    await Promise.all([
      ...(input.metadata ?? []).map((m, i) => attempt(`metadata #${i}`, () => [intakeMetadata(m, `inline#${i}`)])),
      ...(input.urls ?? []).map((url) => attempt(url, () => intakeUrl(url, urlOpts))),
      ...(input.documents ?? []).map((path) => attempt(path, async () => [await intakeDocument(path)])),
    ])
  ).flat();
  return { sources, errors };
}

function msg(e: unknown): string {
  return e instanceof Error ? e.message : String(e);
}

export { intakeUrl, fetchPage, discoverSubpages } from "./url.js";
export { intakeDocument, intakeMetadata, normalizeMetadata } from "./files.js";
