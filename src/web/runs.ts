import { createHash, randomUUID } from "node:crypto";
import { mkdir, writeFile } from "node:fs/promises";
import { extname, join, resolve } from "node:path";
import type { FetchLike } from "../intake/url.js";
import { GuardedLlm, loadLlmConfig } from "../llm/opencode.js";
import { ApiFailedError, PersonaOutputError, revisePersona } from "../persona/generate.js";
import { PersonaSetError, generatePersonaSet, type SetPlan } from "../persona/set.js";
import type { PersonaVersion } from "../persona/schema.js";
import { newPersonaId, saveVersion, savedSoFar, slugify } from "../persona/store.js";
import { prepareSavedInputs, type PreparedRun, type SavedInputs } from "../pipeline.js";
import type { CheckRequest, CheckResult, Job, JobStep, ReviseRequest, RunRequest, Saved } from "./api.js";
import { loadPersona } from "./library.js";

/** A request that cannot be done as asked; the server sends `status` and the message. */
export class RequestError extends Error {
  constructor(public status: number, message: string) {
    super(message);
  }
}

export interface RunsOptions {
  root: string;
  /** Tests pass fakes for these; nothing else should. */
  llm?: () => GuardedLlm;
  fetchImpl?: FetchLike;
  /** Read a page in a browser when a plain read is not enough. */
  browser?: boolean;
}

const KEEP_CHECKS = 30;
const KEEP_JOBS = 100;
const DOCUMENT_TYPES = [".md", ".markdown", ".txt", ".html", ".htm", ".pdf", ".json"];

type Draft = Omit<PersonaVersion, "personaId">;
type Held = { run: PreparedRun; inputs: SavedInputs; jobId?: string };
type Outcome<T extends Job = Job> = T extends Job ? Omit<T, "id" | "kind" | "startedAt" | "steps" | "of" | "used"> : never;
type Llm = Pick<GuardedLlm, "run">;

/** Thrown in place of a model call once the person has asked a run to stop. Nothing is sent or paid for. */
class Stopped extends Error {}

/**
 * The work behind the pages: free checks, and paid runs that can only start from a check that
 * passed. A browser holds a check id, never facts or file paths, so what is paid for is exactly
 * what was shown. GuardedLlm still has the last word.
 */
export class Runs {
  private checks = new Map<string, Held>();
  private jobs = new Map<string, Job>();
  /** Sets that lack some personas, by the job that failed; `jobId` is the run making the rest. */
  private unmade = new Map<string, { held: Held; request: string | undefined; plan: SetPlan; jobId?: string }>();
  /** Personas with a revision under way: two at once would pay twice for the same version number. */
  private revising = new Set<string>();
  /** Runs asked to stop before their next persona. */
  private stopping = new Set<string>();

  constructor(private opts: RunsOptions) {}

  job(id: string): Job | undefined {
    return this.jobs.get(id);
  }

  running(): Job[] {
    return [...this.jobs.values()].filter((j) => j.state === "running" && j.kind !== "check");
  }

  async startCheck(req: CheckRequest): Promise<Job> {
    const inputs: SavedInputs = {
      urls: req.urls.map(normalizeUrl),
      metadata: Object.keys(req.facts).length ? [await this.keep("facts.json", JSON.stringify(req.facts, null, 2))] : [],
      documents: await Promise.all(req.files.map((f) => this.keep(f.name, Buffer.from(f.base64, "base64")))),
    };
    if (!inputs.urls.length && !inputs.metadata.length && !inputs.documents.length) {
      throw new RequestError(400, "Give a product page, a document or some facts to check.");
    }
    return this.start("check", 0, async (tell) => {
      const { check } = await this.check(inputs, tell);
      return { state: "checked", check };
    });
  }

  startRun(req: RunRequest): Job {
    const held = this.checks.get(req.checkId);
    if (!held) throw new RequestError(410, "This check is no longer in memory. Check the page again, it is free.");
    if (!held.run.report.ready) throw new RequestError(409, "The inputs did not pass the check, so nothing was run.");
    // A second click must join the run under way, not pay for another.
    const current = held.jobId ? this.jobs.get(held.jobId) : undefined;
    if (current?.state === "running") return current;

    const job = this.generate(held, req.request, req.count);
    held.jobId = job.id;
    return job;
  }

  /** Makes what a failed set still lacks, from the same check and plan. */
  finish(jobId: string): Job {
    const rest = this.unmade.get(jobId);
    if (!rest) throw new RequestError(410, "The plan for this set is no longer in memory. Check the page again to make a new set.");
    // However often it is pressed, the rest is paid for once; if that fails too, its own page offers the next try.
    if (rest.jobId) {
      const next = this.jobs.get(rest.jobId);
      if (next) return next;
      throw new RequestError(410, "The rest of this set was already run. What it made is with the saved personas.");
    }
    const job = this.generate(rest.held, rest.request, rest.plan.count, rest.plan);
    rest.jobId = job.id;
    return job;
  }

  unfinished(): { setId: string; jobId: string }[] {
    return [...this.unmade].filter(([, r]) => !r.jobId && r.plan.made.length).map(([jobId, r]) => ({ setId: r.plan.setId, jobId }));
  }

  /**
   * Ends a run of several personas before its next one. The persona being written is finished and
   * saved first, so no call that was paid for is thrown away, and the rest can be made later.
   */
  stop(jobId: string): Job {
    const job = this.jobs.get(jobId);
    if (!job) throw new RequestError(404, "This run is no longer in memory. Anything it finished is with the saved personas.");
    if (job.state !== "running") return job;
    if (job.kind !== "generate" || job.of < 2) throw new RequestError(409, "Only a run of several personas can be stopped part way.");
    this.stopping.add(jobId);
    job.stopping = true;
    return job;
  }

  private generate(held: Held, request: string | undefined, count: number, finish?: SetPlan): Job {
    const paid = this.llm();
    const job = this.start("generate", count, async (report, metered) => {
      // The set is told to stop where it would start a persona: its next call fails without being sent.
      let halt = false;
      const llm: Llm = { run: (...args) => (halt ? Promise.reject(new Stopped("stopped")) : metered(paid).run(...args)) };
      const tell = (s: JobStep) => {
        if (s.step === "persona" && this.stopping.has(job.id)) halt = true;
        else report(s);
      };
      const save = async (drafts: Draft[]) => {
        const saved: Saved[] = [];
        for (const d of drafts) {
          const v: PersonaVersion = { personaId: newPersonaId(this.opts.root, d.product.name, d.persona.name), ...d, inputs: held.inputs };
          await saveVersion(this.opts.root, v);
          saved.push({ personaId: v.personaId, version: v.version, name: v.persona.name });
        }
        return saved;
      };
      try {
        const before = await savedSoFar(this.opts.root, held.run.facts.name?.value);
        const drafts = await generatePersonaSet(llm, held.run, { count, ...before, ...(request ? { request } : {}), ...(finish ? { finish } : {}), onProgress: tell });
        return { state: "saved", saved: await save(drafts), setId: drafts[0]?.set?.setId ?? null };
      } catch (e) {
        if (!(e instanceof PersonaSetError)) throw e;
        // The finished ones are paid for, so they are kept.
        const saved = await save(e.drafts);
        this.unmade.set(job.id, { held, request, plan: e.plan });
        trim(this.unmade, KEEP_CHECKS);
        const stopped = e.cause instanceof Stopped;
        return {
          state: "failed", error: stopped ? "You stopped this run." : e.message, saved, calls: e.usage.calls,
          setId: e.plan.made.length ? e.plan.setId : null, missing: e.plan.missing.length, ...(stopped ? { stopped } : {}),
        };
      } finally {
        this.stopping.delete(job.id);
      }
    });
    return job;
  }

  /** Re-reads the persona's inputs for free, then makes the next version if they still pass. */
  async startRevise(personaId: string, req: ReviseRequest): Promise<Job> {
    const previous = (await loadPersona(this.opts.root, personaId))?.at(-1);
    if (!previous) throw new RequestError(404, "There is no such persona.");
    if (!previous.inputs) throw new RequestError(409, "This persona was saved without its inputs. Revise it from the command line with --url, --meta or --doc.");
    if (this.revising.has(personaId)) throw new RequestError(409, "A revision of this persona is already under way.");
    this.revising.add(personaId);
    try {
      const llm = this.llm();
      const inputs = { ...previous.inputs };
      if (req.customerEvidence?.length) {
        const notes = await this.keep("customer-notes.json", JSON.stringify({ customerEvidence: req.customerEvidence }, null, 2));
        inputs.metadata = [...new Set([...inputs.metadata, notes])];
      }
      return this.start("revise", 1, async (tell, metered) => {
        try {
          const { check, run, inputs: read } = await this.check(inputs, tell);
          if (!run.report.ready) return { state: "blocked", check };
          tell({ step: "revising" });
          const v: PersonaVersion = { ...(await revisePersona(metered(llm), run, previous, req.request ? { request: req.request } : {})), inputs: read };
          await saveVersion(this.opts.root, v);
          return { state: "saved", saved: [{ personaId, version: v.version, name: v.persona.name }], setId: null };
        } finally {
          this.revising.delete(personaId);
        }
      });
    } catch (e) {
      this.revising.delete(personaId);
      throw e;
    }
  }

  private llm(): GuardedLlm {
    return this.opts.llm ? this.opts.llm() : new GuardedLlm(loadLlmConfig());
  }

  /** Reads and judges the inputs. Pages that say too little to a plain read get a second one in a browser. */
  private async check(inputs: SavedInputs, tell: (s: JobStep) => void) {
    const url = this.opts.fetchImpl ? { fetchImpl: this.opts.fetchImpl } : {};
    tell({ step: "reading", browser: !!inputs.render });
    let run = await prepareSavedInputs(inputs, { url });
    if (!run.report.ready && inputs.urls.length && !inputs.render && this.opts.browser !== false) {
      tell({ step: "reading", browser: true });
      const again = await prepareSavedInputs({ ...inputs, render: true }, { url });
      if (again.report.ready || again.report.totalWords > run.report.totalWords) {
        run = again;
        inputs = { ...inputs, render: true };
      }
    }
    const checkId = randomUUID();
    this.checks.set(checkId, { run, inputs });
    trim(this.checks, KEEP_CHECKS);
    const check: CheckResult = {
      checkId,
      product: run.facts.name?.value ?? null,
      report: run.report,
      sources: run.sources.map((s) => ({ origin: s.origin, words: run.facts.corpus.find((c) => c.sourceId === s.id)?.words ?? 0 })),
    };
    return { check, run, inputs };
  }

  /** `metered` gives the work a model whose calls the job counts as they are sent. */
  private start(kind: Job["kind"], of: number, work: (tell: (s: JobStep) => void, metered: (llm: Llm) => Llm) => Promise<Outcome>): Job {
    const base = { id: randomUUID(), kind, of, startedAt: new Date().toISOString(), steps: [] as JobStep[], used: 0 };
    const job: Job = { ...base, state: "running" };
    this.jobs.set(job.id, job);
    trim(this.jobs, KEEP_JOBS, (j) => j.state !== "running" && !this.unmade.has(j.id));
    const metered = (llm: Llm): Llm => ({ run: (...args) => ((job.used = ++base.used), llm.run(...args)) });
    work((s) => void base.steps.push(s), metered).then(
      (outcome) => this.jobs.set(job.id, { ...base, ...outcome } as Job),
      (e: unknown) =>
        this.jobs.set(job.id, {
          ...base,
          state: "failed",
          error: e instanceof Error ? e.message : String(e),
          saved: [],
          calls: e instanceof PersonaOutputError || e instanceof ApiFailedError ? e.usage.calls : 0,
          setId: null,
          missing: 0,
        }),
    );
    return job;
  }

  /**
   * Keeps an upload or typed facts beside the personas, so a later revise can read them again.
   * Named by content: the same file twice is one file, and nothing is ever overwritten.
   */
  private async keep(name: string, content: string | Buffer): Promise<string> {
    const ext = extname(name).toLowerCase();
    if (!DOCUMENT_TYPES.includes(ext)) throw new RequestError(400, `${name}: use a PDF, Markdown, text, HTML or JSON file.`);
    const dir = join(this.opts.root, "_inputs");
    await mkdir(dir, { recursive: true });
    const hash = createHash("sha256").update(content).digest("hex").slice(0, 10);
    const path = resolve(dir, `${slugify(name.slice(0, -ext.length))}-${hash}${ext}`);
    await writeFile(path, content, { flag: "wx" }).catch((e: NodeJS.ErrnoException) => {
      if (e.code !== "EEXIST") throw e;
    });
    return path;
  }
}

/** Accepts an address the way people type it: "acme.com/pricing". */
export function normalizeUrl(raw: string): string {
  const s = raw.trim();
  const bad = () => new RequestError(400, `"${s}" is not a web address.`);
  let u: URL;
  try {
    u = new URL(/^[a-z][a-z\d+.-]*:\/\//i.test(s) ? s : `https://${s}`);
  } catch {
    throw bad();
  }
  if (!/^https?:$/.test(u.protocol) || !(u.hostname.includes(".") || u.hostname === "localhost")) throw bad();
  return u.href;
}

function trim<T>(map: Map<string, T>, keep: number, canDrop: (v: T) => boolean = () => true) {
  for (const [k, v] of map) {
    if (map.size <= keep) return;
    if (canDrop(v)) map.delete(k);
  }
}
