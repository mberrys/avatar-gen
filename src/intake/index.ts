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
  const sources: SourceDoc[] = [];
  const errors: IntakeResult["errors"] = [];
  const tasks: Promise<void>[] = [];

  for (const url of input.urls ?? []) {
    tasks.push(
      intakeUrl(url, urlOpts).then(
        (docs) => void sources.push(...docs),
        (e) => void errors.push({ input: url, error: msg(e) }),
      ),
    );
  }
  for (const [i, m] of (input.metadata ?? []).entries()) {
    try {
      sources.push(intakeMetadata(m, `inline#${i}`));
    } catch (e) {
      errors.push({ input: `metadata #${i}`, error: msg(e) });
    }
  }
  for (const path of input.documents ?? []) {
    tasks.push(
      intakeDocument(path).then(
        (d) => void sources.push(d),
        (e) => void errors.push({ input: path, error: msg(e) }),
      ),
    );
  }
  await Promise.all(tasks);
  // Deterministic order: metadata first (most trusted), then urls, then documents.
  const rank = { metadata: 0, url: 1, document: 2 } as const;
  sources.sort((a, b) => rank[a.kind] - rank[b.kind] || a.id.localeCompare(b.id));
  return { sources, errors };
}

function msg(e: unknown): string {
  return e instanceof Error ? e.message : String(e);
}

export { intakeUrl, fetchPage, discoverSubpages } from "./url.js";
export { intakeDocument, intakeMetadata, normalizeMetadata } from "./files.js";
