import type { PersonaVersion } from "../persona/schema.js";
import type { SetStep } from "../persona/set.js";
import type { PreflightReport } from "../preflight/index.js";

/** What the server and the pages say to each other. Types only: both sides import it. */

export interface Status {
  /** Null when no API key is set: everything works except making and revising personas. */
  model: string | null;
  /** Median list cost of a call so far, in USD; null when nothing has been paid for yet. */
  costPerCall: number | null;
}

export interface Library {
  personas: { latest: PersonaVersion; firstCreatedAt: string; versions: number }[];
  /** Folders whose files could not be read. */
  unreadable: string[];
}

export interface Saved {
  personaId: string;
  version: number;
  name: string;
}

export interface CheckRequest {
  urls: string[];
  /** Facts typed in by hand, with the metadata keys of types.ts. */
  facts: Partial<Record<string, string | string[]>>;
  files: { name: string; base64: string }[];
}

/** A free check of the inputs. Its id is what a paid run is started from. */
export interface CheckResult {
  checkId: string;
  product: string | null;
  report: PreflightReport;
  sources: { origin: string; words: number }[];
}

export interface RunRequest {
  checkId: string;
  count: number;
  request?: string;
}

export interface ReviseRequest {
  request?: string;
  /** Short notes about real customers, one per item; saved with the persona's inputs. */
  customerEvidence?: string[];
}

export type JobStep = { step: "reading"; browser: boolean } | { step: "revising" } | SetStep;

interface JobBase {
  id: string;
  kind: "check" | "generate" | "revise";
  startedAt: string;
  /** Everything that has happened, in order; the last one is under way while state is "running". */
  steps: JobStep[];
  /** How many personas the job makes. */
  of: number;
  /** Model calls sent so far, the failed ones too. */
  used: number;
}
export type Job = JobBase &
  (
    /** `stopping`: asked to stop, and writing the persona under way to its end first. */
    | { state: "running"; stopping?: boolean }
    | { state: "checked"; check: CheckResult }
    /** The inputs were not enough, so nothing was spent. */
    | { state: "blocked"; check: CheckResult }
    | { state: "saved"; saved: Saved[]; setId: string | null }
    /** `saved` is what the run finished, `calls` what it used, `missing` how many a "finish" can still make. `stopped`: the person ended it. */
    | { state: "failed"; error: string; saved: Saved[]; calls: number; setId: string | null; missing: number; stopped?: boolean }
  );
