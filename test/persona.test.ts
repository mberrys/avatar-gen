import { readFileSync } from "node:fs";
import { mkdtemp, readFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, expect, it, vi } from "vitest";
import { prepareRun } from "../src/pipeline.js";
import { GuardedLlm, PreflightBlockedError, type ChatMessage } from "../src/llm/opencode.js";
import { PersonaOutputError, generatePersona, revisePersona } from "../src/persona/generate.js";
import { Persona, type PersonaVersion } from "../src/persona/schema.js";
import { loadVersion, newPersonaId, saveVersion } from "../src/persona/store.js";
import { formatPersona } from "../src/persona/format.js";
import { fixture } from "./helpers.js";

/** A persona DeepSeek actually returned for the Tracewell fixtures. */
const PERSONA = Persona.parse(JSON.parse(readFileSync(fixture("persona.json"), "utf8")));

const ready = () =>
  prepareRun({
    metadata: [JSON.parse(readFileSync(fixture("devtool-meta.json"), "utf8"))],
    documents: [fixture("onepager.md")],
  });

const CFG = { baseUrl: "https://api.example/v1", apiKey: "k", model: "deepseek-v4.1-flash", timeoutMs: 1000 };

/**
 * A real GuardedLlm over a fake HTTP endpoint, so every test also goes through
 * the guard. Replies come back in order; each request is recorded.
 */
function fakeChat(...replies: string[]) {
  const calls: ChatMessage[][] = [];
  const headers: Record<string, string>[] = [];
  const bodies: Record<string, unknown>[] = [];
  const fetchImpl = vi.fn(async (_url: string, init?: RequestInit) => {
    const body = JSON.parse(String(init!.body)) as { messages: ChatMessage[] };
    bodies.push(body);
    calls.push(body.messages);
    headers.push(init!.headers as Record<string, string>);
    const content = replies[calls.length - 1];
    if (content === undefined) throw new Error("unexpected extra call");
    return new Response(
      JSON.stringify({
        model: "deepseek-v4.1-flash",
        choices: [{ message: { content }, finish_reason: "stop" }],
        usage: { prompt_tokens: 100, completion_tokens: 50, opencode: { billing_source: "go", list_cost: 0.001 } },
      }),
      { status: 200 },
    );
  });
  const llm = new GuardedLlm(CFG, fetchImpl);
  return { llm, fetchImpl, calls, headers, bodies };
}

describe("persona generation", () => {
  it("makes no call when preflight fails", async () => {
    const run = await prepareRun({ metadata: [JSON.parse(readFileSync(fixture("thin-meta.json"), "utf8"))] });
    expect(run.report.ready).toBe(false);
    const client = fakeChat(JSON.stringify(PERSONA));
    await expect(generatePersona(client.llm, run)).rejects.toBeInstanceOf(PreflightBlockedError);
    expect(client.fetchImpl).not.toHaveBeenCalled();
  });

  it("creates version 1 from one call, in JSON mode, with only the hashed facts in the prompt", async () => {
    const run = await ready();
    const client = fakeChat(JSON.stringify(PERSONA));
    const v = await generatePersona(client.llm, run, { request: "skew senior" });
    expect(v).toMatchObject({ version: 1, parentVersion: null, kind: "generate", request: "skew senior" });
    expect(v.product).toEqual({ name: "Tracewell", factsHash: run.report.factsHash });
    expect(v.usage).toEqual({ promptTokens: 100, completionTokens: 50, calls: 1, listCostUsd: 0.001, billing: "go" });
    expect(v.persona.avatar.bodyShape).toBe(PERSONA.avatar.bodyShape);
    expect(client.bodies[0]).toMatchObject({ response_format: { type: "json_object" } });
    const user = client.calls[0]![1]!.content;
    expect(user).toContain("Tracewell");
    expect(user).toContain("skew senior");
    expect(user).not.toContain("confidence"); // provenance stays out of the prompt
  });

  it("repairs invalid output with one extra call that names the errors", async () => {
    const bad = { ...PERSONA, avatar: { ...PERSONA.avatar, bodyShape: "cube" } };
    const client = fakeChat(JSON.stringify(bad), JSON.stringify(PERSONA));
    const v = await generatePersona(client.llm, await ready());
    expect(v.usage.calls).toBe(2);
    expect(client.headers[1]!["x-opencode-session"]).toBe(client.headers[0]!["x-opencode-session"]);
    expect(v.usage.listCostUsd).toBe(0.002);
    // A repair is a fresh system + user pair, with the rejected answer and errors in the task.
    expect(client.calls[1]!.map((m) => m.role)).toEqual(["system", "user"]);
    const repair = client.calls[1]![1]!.content;
    expect(repair).toContain("avatar.bodyShape");
    expect(repair).toContain('"cube"');
    expect(repair).toContain("Product facts (JSON, verified by preflight)");
  });

  it("gives up after two calls rather than spending more", async () => {
    const client = fakeChat("not json", '{"name":"x"}');
    await expect(generatePersona(client.llm, await ready())).rejects.toBeInstanceOf(PersonaOutputError);
    expect(client.fetchImpl).toHaveBeenCalledTimes(2);
  });

  it("revises into the next version, keeping the model's change note", async () => {
    const run = await ready();
    const previous: PersonaVersion = { personaId: "tracewell-priya", ...(await generatePersona(fakeChat(JSON.stringify(PERSONA)).llm, run)) };
    const revised = { ...PERSONA, archetype: "The Platform Lead", changeNote: "Moved to platform teams." };
    const client = fakeChat(JSON.stringify(revised));
    const v = await revisePersona(client.llm, run, previous, { request: "target platform teams" });
    expect(v).toMatchObject({ personaId: "tracewell-priya", version: 2, parentVersion: 1, kind: "revise", changeNote: "Moved to platform teams." });
    expect(v.persona.archetype).toBe("The Platform Lead");
    expect("changeNote" in v.persona).toBe(false);
    const user = client.calls[0]![1]!.content;
    expect(user).toContain(PERSONA.name);
    expect(user).toContain("target platform teams");
  });
});

describe("persona store", () => {
  it("saves versions as separate files, never overwrites, and loads latest or a given version", async () => {
    const root = await mkdtemp(join(tmpdir(), "avatar-gen-personas-"));
    const run = await ready();
    const id = newPersonaId(root, "Tracewell", PERSONA.name);
    const v1: PersonaVersion = { personaId: id, ...(await generatePersona(fakeChat(JSON.stringify(PERSONA)).llm, run)) };
    const p1 = await saveVersion(root, v1);
    expect(p1.endsWith(join(id, "v001.json"))).toBe(true);
    await expect(saveVersion(root, v1)).rejects.toThrow();

    const v2 = await revisePersona(fakeChat(JSON.stringify({ ...PERSONA, changeNote: "n" })).llm, run, v1);
    await saveVersion(root, v2);
    expect((await loadVersion(join(root, id))).version).toBe(2);
    expect((await loadVersion(`${join(root, id)}@1`)).version).toBe(1);
    expect((await loadVersion(p1)).version).toBe(1);
    expect(newPersonaId(root, "Tracewell", PERSONA.name)).toBe(`${id}-2`);
    expect(JSON.parse(await readFile(p1, "utf8")).persona.name).toBe(PERSONA.name);
    expect(formatPersona(v2)).toContain("v2 from v1");
  });
});

describe("opencode Go headers", () => {
  it("sends a stable session id and its own user agent", async () => {
    const run = await ready();
    const client = fakeChat("{}", "{}");
    await client.llm.run(run.report, run.facts, { system: "s", task: "a" });
    await client.llm.run(run.report, run.facts, { system: "s", task: "b" });
    expect(client.headers[0]!["x-opencode-session"]).toMatch(/^ses_[0-9a-f]{32}$/);
    expect(client.headers[1]!["x-opencode-session"]).toBe(client.headers[0]!["x-opencode-session"]);
    expect(client.headers[0]!["user-agent"]).toBe("avatar-gen/0.1");
    const first = client.llm.sessionId;
    expect(client.llm.newSession()).not.toBe(first);
  });

  it("explains an empty answer when reasoning used up max_tokens", async () => {
    const run = await ready();
    const fetchImpl = async () =>
      new Response(JSON.stringify({ choices: [{ message: { content: "" }, finish_reason: "length" }] }), { status: 200 });
    const llm = new GuardedLlm(CFG, fetchImpl);
    await expect(llm.run(run.report, run.facts, { system: "s", task: "a" })).rejects.toThrow(/max_tokens/);
  });
});
