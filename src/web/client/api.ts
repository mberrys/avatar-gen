import type { PersonaVersion } from "../../persona/schema.js";
import type { CheckRequest, Job, Library, ReviseRequest, RunRequest, Status } from "../api.js";

export class ApiError extends Error {
  constructor(message: string, readonly status: number, readonly missing?: string[]) {
    super(message);
  }
}

async function call(path: string, post?: unknown): Promise<Response> {
  let res: Response;
  try {
    res = await fetch(path, post === undefined ? {} : { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify(post) });
  } catch {
    throw new ApiError("The avatar-gen server is not answering. Start it again with: npm run web", 0);
  }
  if (res.ok) return res;
  const body = (await res.json().catch(() => ({}))) as { error?: string; missing?: string[] };
  throw new ApiError(body.error ?? `The server answered ${res.status}.`, res.status, body.missing);
}
const get = async <T>(path: string, post?: unknown) => (await call(path, post)).json() as Promise<T>;

export const api = {
  status: () => get<Status>("/api/status"),
  library: () => get<Library & { running: Job[]; unfinished: { setId: string; jobId: string }[] }>("/api/library"),
  persona: (id: string) => get<PersonaVersion[]>(`/api/personas/${encodeURIComponent(id)}`),
  job: (id: string) => get<Job>(`/api/jobs/${encodeURIComponent(id)}`),
  check: (r: CheckRequest) => get<Job>("/api/checks", r),
  run: (r: RunRequest) => get<Job>("/api/runs", r),
  finish: (jobId: string) => get<Job>(`/api/jobs/${encodeURIComponent(jobId)}/finish`, {}),
  stop: (jobId: string) => get<Job>(`/api/jobs/${encodeURIComponent(jobId)}/stop`, {}),
  revise: (id: string, r: ReviseRequest) => get<Job>(`/api/personas/${encodeURIComponent(id)}/versions`, r),
  avatarUrl: (id: string, version: number) => `/api/personas/${encodeURIComponent(id)}/${version}.glb`,
  avatar: async (id: string, version: number) => (await call(api.avatarUrl(id, version))).arrayBuffer(),
};

/** Asks for a job until it ends, telling `onStep` each time. Stops quietly when the page is left. */
export async function follow(job: Job, alive: () => boolean, onStep: (j: Job) => void = () => {}): Promise<Job | null> {
  while (job.state === "running") {
    onStep(job);
    await new Promise((ok) => setTimeout(ok, 700));
    if (!alive()) return null;
    job = await api.job(job.id);
  }
  return alive() ? job : null;
}
