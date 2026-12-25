import { readFileSync } from "node:fs";
import { mkdir, mkdtemp, readFile, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, expect, it, vi } from "vitest";
import { prepareRun } from "../src/pipeline.js";
import { preflight } from "../src/preflight/index.js";
import { GuardedLlm, PreflightBlockedError, chatTimeoutMs, type ChatMessage } from "../src/llm/opencode.js";
import { PersonaOutputError, dropOwnerMarks, generatePersona, revisePersona, settleSpending, settleWillingness } from "../src/persona/generate.js";
import { PROMPT_VERSION, framePrompt } from "../src/persona/prompt.js";
import { FrameOutput, Persona, PersonaOutput, PersonaVersion as PersonaVersionSchema, SKIN_TONES, TOPS, type AvatarStyling, type ContrastCell, type PersonaVersion } from "../src/persona/schema.js";
import { drawIdentity, situationOnFoot } from "../src/persona/identity.js";
import { checkFrame, checkPersona } from "../src/persona/validate.js";
import { PersonaSetError, contrastCells, generatePersonaSet } from "../src/persona/set.js";
import { loadVersion, newPersonaId, personaFolder, saveVersion, savedSoFar } from "../src/persona/store.js";
import { ABSENT } from "../src/report/model.js";
import { formatPersona } from "../src/persona/format.js";
import { PERSONALITY_TYPES, assignPersonality } from "../src/persona/personality.js";
import { dress, type Worn } from "../src/persona/wardrobe.js";
import { fixture } from "./helpers.js";

/** A persona saved before schema 2 (DeepSeek's answer for the Tracewell fixtures): no segmentation or provenance. */
const LEGACY = Persona.parse(JSON.parse(readFileSync(fixture("persona.json"), "utf8")));
/** A schema-2 model answer for the same fixtures. */
const OUTPUT = PersonaOutput.parse(JSON.parse(readFileSync(fixture("persona-output.json"), "utf8")));
const FRAME = FrameOutput.parse(JSON.parse(readFileSync(fixture("frame-output.json"), "utf8")));
const PERSONA = OUTPUT;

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
    const finish_reason = content === "" ? "length" : "stop";
    if (content === undefined) throw new Error("unexpected extra call");
    return new Response(
      JSON.stringify({
        model: "deepseek-v4.1-flash",
        choices: [{ message: { content }, finish_reason }],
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
    const v = await generatePersona(client.llm, run, { request: "skew senior", identitySeed: 7 });
    expect(v).toMatchObject({ schemaVersion: 5, version: 1, parentVersion: null, kind: "generate", request: "skew senior" });
    expect(v.generation).toMatchObject({ promptVersion: PROMPT_VERSION, identitySeed: 7 });
    // Identity comes from the seeded draw, styling from the model.
    const draw = drawIdentity(7);
    expect(v.persona.name).toBe(draw.name);
    expect(v.persona.avatar).toMatchObject({ ...draw.identity, outfit: OUTPUT.styling.outfit, pose: OUTPUT.styling.pose });
    expect(v.persona.segmentation?.job.verb).toBe("find");
    expect(v.product).toEqual({ name: "Tracewell", factsHash: run.report.factsHash });
    expect(v.usage).toEqual({ promptTokens: 100, completionTokens: 50, calls: 1, listCostUsd: 0.001, billing: "go" });
    // Room for DeepSeek's reasoning: 8,000 ran out before any json on a live run.
    expect(client.bodies[0]).toMatchObject({ response_format: { type: "json_object" }, max_tokens: 64000 });
    const user = client.calls[0]![1]!.content;
    expect(user).toContain("Tracewell");
    expect(user).toContain("skew senior");
    expect(user).not.toContain("confidence"); // provenance stays out of the prompt
  });

  it("repairs invalid output with one extra call that names the errors", async () => {
    const bad = { ...PERSONA, styling: { ...PERSONA.styling, pose: "cube" } };
    const client = fakeChat(JSON.stringify(bad), JSON.stringify(PERSONA));
    const v = await generatePersona(client.llm, await ready());
    expect(v.usage.calls).toBe(2);
    expect(client.headers[1]!["x-opencode-session"]).toBe(client.headers[0]!["x-opencode-session"]);
    expect(v.usage.listCostUsd).toBe(0.002);
    // A repair is a fresh system + user pair, with the rejected answer and errors in the task.
    expect(client.calls[1]!.map((m) => m.role)).toEqual(["system", "user"]);
    const repair = client.calls[1]![1]!.content;
    expect(repair).toContain("styling.pose");
    expect(repair).toContain('"cube"');
    expect(repair).toContain("Product facts (JSON, verified by preflight)");
    // The saved version says why it needed the repair.
    expect(v.warnings?.join("\n")).toMatch(/repaired after: styling\.pose/);
  });

  it("does not pay for a repair when the answer was cut off at max_tokens", async () => {
    const run = await ready();
    const fetchImpl = vi.fn(async () =>
      new Response(JSON.stringify({ choices: [{ message: { content: '{"segmentation": {' }, finish_reason: "length" }], usage: { prompt_tokens: 5, completion_tokens: 9 } }), { status: 200 }),
    );
    const err = await generatePersona(new GuardedLlm(CFG, fetchImpl), run).catch((e: unknown) => e);
    expect(err).toBeInstanceOf(PersonaOutputError);
    expect((err as PersonaOutputError).message).toMatch(/max_tokens/);
    expect((err as PersonaOutputError).usage.calls).toBe(1);
    expect(fetchImpl).toHaveBeenCalledTimes(1);
  });

  it("asks once more when the model reasoned without writing an answer, and counts both calls", async () => {
    const v = await generatePersona(fakeChat("", JSON.stringify(PERSONA)).llm, await ready());
    expect(v.usage).toMatchObject({ calls: 2, completionTokens: 100, listCostUsd: 0.002 });
    expect(v.warnings?.join()).toMatch(/64000 tokens/);
    const err = await generatePersona(fakeChat("", "").llm, await ready()).catch((e: unknown) => e);
    expect(err).toBeInstanceOf(PersonaOutputError);
    expect((err as PersonaOutputError).usage.calls).toBe(2);
  });

  it("gives up after two calls rather than spending more", async () => {
    const client = fakeChat("not json", '{"name":"x"}');
    await expect(generatePersona(client.llm, await ready())).rejects.toBeInstanceOf(PersonaOutputError);
    expect(client.fetchImpl).toHaveBeenCalledTimes(2);
  });

  it("revises into the next version, keeping the model's change note, the name and the identity", async () => {
    const run = await ready();
    const previous: PersonaVersion = { personaId: "tracewell-x", ...(await generatePersona(fakeChat(JSON.stringify(PERSONA)).llm, run, { identitySeed: 3 })) };
    const revised = { ...PERSONA, archetype: "The Platform Lead", changeNote: "Moved to platform teams." };
    const client = fakeChat(JSON.stringify(revised));
    const v = await revisePersona(client.llm, run, previous, { request: "target platform teams" });
    expect(v).toMatchObject({ personaId: "tracewell-x", version: 2, parentVersion: 1, kind: "revise", changeNote: "Moved to platform teams." });
    expect(v.persona.archetype).toBe("The Platform Lead");
    expect(v.persona.name).toBe(previous.persona.name);
    expect(v.persona.avatar.skinTone).toBe(previous.persona.avatar.skinTone);
    expect(v.generation?.identitySeed).toBe(3);
    expect("changeNote" in v.persona).toBe(false);
    const user = client.calls[0]![1]!.content;
    expect(user).toContain("The slow-endpoint debugger");
    expect(user).toContain("target platform teams");
    expect(user).not.toContain(previous.persona.name);
    expect(user).not.toContain(previous.persona.avatar.skinTone);
  });

  it("revises a schema-1 persona into the current schema, keeping its name and look", async () => {
    const run = await ready();
    const legacy = PersonaVersionSchema.parse({
      personaId: "tracewell-priya", version: 1, parentVersion: null, createdAt: "2026-12-18T00:00:00.000Z", kind: "generate",
      changeNote: "First version.", product: { factsHash: "x" }, model: "m", usage: { promptTokens: 1, completionTokens: 1, calls: 1 },
      persona: { ...LEGACY, avatar: { ...LEGACY.avatar, headCovering: "hijab" } },
    });
    expect(legacy.schemaVersion).toBe(1);
    const client = fakeChat(JSON.stringify({ ...PERSONA, changeNote: "Added segmentation." }));
    const v = await revisePersona(client.llm, run, legacy);
    expect(v.schemaVersion).toBe(5);
    expect(v.persona.personality?.type).toBe("ISTP");
    expect(v.persona.name).toBe("Priya Raman");
    expect(v.persona.avatar.headCovering).toBe("hijab");
    expect(v.generation?.identitySeed).toBeNull();
    const user = client.calls[0]![1]!.content;
    for (const leak of ["Priya", "Raman", "hijab", LEGACY.avatar.skinTone, "bodyShape", "mobility", '"rationale"']) expect(user).not.toContain(leak);
    // The legacy text said "She"; the model sees "they", so it does not copy a pronoun back.
    const shown = user.slice(user.indexOf("Revise this persona"), user.indexOf("The team gave"));
    expect(shown).not.toMatch(/\b(She|she|her|Her)\b/);
    expect(shown).toMatch(/\bThey debugs slow endpoints\b|\bThey\b/);
  });

  it("keeps request: evidence from the version being revised valid, and rejects the stored name", async () => {
    const run = await ready();
    const previous: PersonaVersion = {
      personaId: "tracewell-x",
      ...(await generatePersona(fakeChat(JSON.stringify(PERSONA)).llm, run, { identitySeed: 3, request: "focus on agencies" })),
    };
    const withRequest = {
      ...PERSONA,
      interests: [{ ...PERSONA.interests[0]!, evidence: ["request: focus on agencies"] }, ...PERSONA.interests.slice(1)],
      changeNote: "n",
    };
    const named = { ...withRequest, summary: `${PERSONA.summary} ${previous.persona.name} likes dashboards.` };
    // Revised with no new request: the old request evidence passes; the name is sent back once.
    const client = fakeChat(JSON.stringify(named), JSON.stringify(withRequest));
    const v = await revisePersona(client.llm, run, previous);
    expect(v.usage.calls).toBe(2);
    expect(client.calls[1]![1]!.content).toContain(`mentions the name "${previous.persona.name}"`);
  });

  it("applies the on-foot rule on revise: a revised running job drops the wheelchair, nothing else", async () => {
    const run = await ready();
    const previous: PersonaVersion = { personaId: "x", ...(await generatePersona(fakeChat(JSON.stringify(PERSONA)).llm, run, { identitySeed: 3 })) };
    previous.persona.avatar = { ...previous.persona.avatar, mobility: "wheelchair", assistive: ["cane", "hearing-aids"] };
    const seg = PERSONA.segmentation;
    const running = { ...seg, job: { ...seg.job, verb: "train", object: "for a first half marathon", context: "on road runs" } };
    const v = await revisePersona(fakeChat(JSON.stringify({ ...PERSONA, segmentation: running, changeNote: "n" })).llm, run, previous);
    expect(v.persona.avatar.mobility).toBe("standing");
    expect(v.persona.avatar.assistive).toEqual(["cane", "hearing-aids"]);
  });
});

describe("identity stays out of the text model", () => {
  it("sends byte-identical prompts whatever identity is drawn", async () => {
    const run = await ready();
    const prompts = new Set<string>();
    const avatars = new Set<string>();
    for (let seed = 1; seed <= 10; seed++) {
      const client = fakeChat(JSON.stringify(PERSONA));
      const v = await generatePersona(client.llm, run, { identitySeed: seed * 7919, request: "skew senior" });
      prompts.add(JSON.stringify(client.calls[0]));
      avatars.add(JSON.stringify([v.persona.name, v.persona.avatar.skinTone, v.persona.avatar.hair]));
    }
    expect(prompts.size).toBe(1);
    expect(avatars.size).toBeGreaterThan(5);
  });

  it("draws identity deterministically and spreads it over every skin tone", () => {
    expect(drawIdentity(42)).toEqual(drawIdentity(42));
    const draws = Array.from({ length: 5000 }, (_, i) => drawIdentity(i).identity);
    expect(draws.some((d) => d.mobility === "wheelchair")).toBe(true);
    expect(draws.some((d) => d.mobility === "wheelchair" && d.assistive.includes("cane"))).toBe(false);
    const tones = new Set(Array.from({ length: 2000 }, (_, i) => drawIdentity(i).identity.skinTone));
    expect(tones).toEqual(new Set(SKIN_TONES));
  });

  it("skips the wheelchair when the persona's job is done on foot, and changes nothing else", async () => {
    const seed = Array.from({ length: 5000 }, (_, i) => i).find((i) => drawIdentity(i).identity.mobility === "wheelchair")!;
    const onFoot = drawIdentity(seed, { onFoot: true });
    expect(onFoot.identity.mobility).toBe("standing");
    expect({ ...onFoot.identity, mobility: "wheelchair" }).toEqual(drawIdentity(seed).identity);
    expect(onFoot.name).toBe(drawIdentity(seed).name);

    const seg = PERSONA.segmentation;
    expect(situationOnFoot(seg)).toBe(false); // finding a slow query is not done on foot
    const running = { ...seg, job: { ...seg.job, verb: "train", object: "for a first half marathon", context: "on road runs" } };
    expect(situationOnFoot(running)).toBe(true);
    const run = await ready();
    const v = await generatePersona(fakeChat(JSON.stringify({ ...PERSONA, segmentation: running })).llm, run, { identitySeed: seed });
    expect(v.persona.avatar.mobility).toBe("standing");
  });

  it("sends identity words back for repair unless the facts use them", async () => {
    const run = await ready();
    const leaky = { ...PERSONA, summary: `${PERSONA.summary} She is a millennial.` };
    const { errors } = checkPersona(PersonaOutput.parse(leaky), run.facts);
    expect(errors.join("\n")).toMatch(/summary: "She" \(pronoun\)/);
    expect(errors.join("\n")).toMatch(/"millennial" \(generation\)/);
    // "senior" (a job level) and "blind spots" are not identity words.
    const ok = { ...PERSONA, summary: `${PERSONA.summary} A senior engineer with blind spots in monitoring.` };
    expect(checkPersona(PersonaOutput.parse(ok), run.facts).errors).toEqual([]);

    const client = fakeChat(JSON.stringify(leaky), JSON.stringify(PERSONA));
    const v = await generatePersona(client.llm, run);
    expect(v.usage.calls).toBe(2);
    expect(client.calls[1]![1]!.content).toContain('"She" (pronoun)');
  });

  it("allows an identity word the product facts themselves use", async () => {
    const run = await prepareRun({
      metadata: [{ ...JSON.parse(readFileSync(fixture("devtool-meta.json"), "utf8")), targetAudience: ["Muslim founders seeking halal financing"] }],
    });
    const withFaith = { ...PERSONA, summary: `${PERSONA.summary} They want halal options.` };
    expect(checkPersona(PersonaOutput.parse(withFaith), run.facts).errors).toEqual([]);
  });
});

describe("persona content checks", () => {
  it("takes the plan and product marks out of the text but leaves them in the evidence", async () => {
    const run = await ready();
    const fact = (value: string, of: object) => ({ value, sources: ["url:x"], confidence: 0.7, ...of });
    const facts = { ...run.facts, features: [...run.facts.features, fact("Audit log", { plan: "Enterprise" }), fact("Half-second readings", { products: ["QuickTemp® ONE"] })] };
    const o = structuredClone(OUTPUT);
    const [first, second] = o.segmentation.outcomes;
    Object.assign(first!, { addressedBy: "Audit log [Enterprise plan]", evidence: ["features: Audit log [Enterprise plan]"] });
    Object.assign(second!, { addressedBy: "Half-second readings [QuickTemp® ONE]" });
    o.summary = `${o.summary} They keep [their own] notes.`;
    const r = dropOwnerMarks(o, facts);
    expect(r.segmentation.outcomes[0]).toMatchObject({ addressedBy: "Audit log", evidence: ["features: Audit log [Enterprise plan]"] });
    expect(r.segmentation.outcomes[1]!.addressedBy).toBe("Half-second readings");
    // Only the marks the prompt itself added come off.
    expect(r.summary).toBe(o.summary);
    expect(dropOwnerMarks(o, run.facts)).toEqual(o);

    const v = await generatePersona(fakeChat(JSON.stringify(o)).llm, { ...run, facts, report: preflight(facts, {}) }, { identitySeed: 1 });
    expect(v.persona.segmentation.outcomes[0]!.addressedBy).toBe("Audit log");
  });

  it("notes a job and outcomes that rest on facts about different products", async () => {
    const run = await ready();
    const fact = (value: string, ...products: string[]) => ({ value, sources: ["url:x"], confidence: 0.7, products });
    const facts = { ...run.facts, features: [fact("Half-second readings", "QuickTemp"), fact("Weighs to a tenth of a gram", "GramScale"), fact("Five-year warranty", "QuickTemp", "GramScale")] };
    const citing = (...features: string[]) => {
      const o = structuredClone(OUTPUT);
      o.segmentation.job.evidence = ["category: kitchen tools"];
      o.segmentation.outcomes = features.map((f) => ({ ...o.segmentation.outcomes[0]!, evidence: [`features: ${f}`] }));
      return checkPersona(o, facts).warnings.filter((w) => w.includes("different products"));
    };
    expect(citing("Half-second readings [QuickTemp]", "Weighs to a tenth of a gram")).toEqual([expect.stringContaining("QuickTemp, GramScale")]);
    expect(citing("Half-second readings [QuickTemp]", "Five-year warranty [QuickTemp; GramScale]")).toEqual([]);
  });

  it("rejects evidence that cites no product fact key, and opposed Schwartz values", async () => {
    const run = await ready();
    const seg = PERSONA.segmentation;
    const bad = {
      ...PERSONA,
      interests: [{ ...PERSONA.interests[0]!, evidence: ["vibes: devs love dashboards"] }, ...PERSONA.interests.slice(1)],
      segmentation: {
        ...seg,
        valueEmphasis: [seg.valueEmphasis![0]!, { ...seg.valueEmphasis![0]!, value: "tradition" as const }],
      },
    };
    const { errors } = checkPersona(PersonaOutput.parse(bad), run.facts);
    expect(errors.some((e) => /evidence must start with one of these keys.*interests\.0: "vibes:/.test(e))).toBe(true);
    expect(errors.some((e) => /opposite sides of the Schwartz circle/.test(e))).toBe(true);
  });

  it("warns, without failing, on a stated claim the facts do not back and on a B2B layer with no B2B signal", async () => {
    const run = await prepareRun({ metadata: [{ productName: "Solo", description: "A habit tracker for one person.", targetAudience: ["people building habits"], pain_points: ["forgetting habits"], features: ["streaks"], benefits: ["build habits"], use_cases: ["track a daily habit"], pricing: [{ name: "Free", price: 0 }], tone: "warm" }] });
    const o = {
      ...PERSONA,
      segmentation: { ...PERSONA.segmentation, situation: { ...PERSONA.segmentation.situation, evidence: ["features: quantum sync"] }, b2b: { ...PERSONA.segmentation.b2b!, evidence: ["features: streaks"] } },
    };
    const parsed = PersonaOutput.parse(o);
    const r = checkPersona(parsed, run.facts);
    expect(r.warnings.some((w) => /situation: "stated" but "features: quantum sync"/.test(w))).toBe(true);
    expect(r.warnings.some((w) => /b2b: the facts show no team/.test(w))).toBe(true);
  });

  it("accepts cell: evidence only for a persona built for a contrast cell, as a hypothesis", async () => {
    const run = await ready();
    const seg = PERSONA.segmentation;
    const o = PersonaOutput.parse({
      ...PERSONA,
      segmentation: { ...seg, adoption: { value: "late-majority", provenance: "category-norm", evidence: ["cell: adoption late-majority"] } },
    });
    expect(checkPersona(o, run.facts).errors.some((e) => e.includes('"cell: adoption late-majority"'))).toBe(true);
    const inCell = checkPersona(o, run.facts, { cell: true });
    expect(inCell.errors).toEqual([]);
    expect(inCell.warnings.some((w) => /rests only on the contrast cell, so it should be "hypothesis"/.test(w))).toBe(true);
  });

  it("will not build a schema-2 persona without segmentation", () => {
    const { segmentation: _s, ...noSeg } = PERSONA;
    expect(PersonaOutput.safeParse(noSeg).success).toBe(false);
  });
});

describe("planning notes stay out of the persona", () => {
  it("warns on planning talk in the text, using sentences from live runs", async () => {
    const run = await ready();
    const warned = (summary: string) => checkPersona(PersonaOutput.parse({ ...PERSONA, summary }), run.facts).warnings.filter((w) => w.startsWith("planning notes"));
    for (const s of [
      "The cell's cushioned long-run trainer around $150 fits the running use cases.",
      "The early-adopter label fits the new foam, but it is a planning choice rather than a product fact.",
      "This is a planning cell, not a stated audience; no audience facts were provided.",
      "The stability story holds up. But the facts' 'families' audience does not fit an everyday running shoe.",
      "Demographics are left null and the situation is labelled hypothesis for this buyer.",
    ]) expect(warned(s), s).toEqual([expect.stringContaining('summary ("')]);
    for (const s of [
      "They replace flat road shoes with one supported pair and count the cost per mile.",
      "They keep the cell phone in a pocket and plan each week of training around work.",
      "They check whether a fuel cell pack or a battery cell lasts before they buy one.",
    ]) expect(warned(s), s).toEqual([]);
  });

  it("allows it in evidence, and does not pay for a repair over it", async () => {
    const run = await ready();
    const seg = PERSONA.segmentation;
    const cited = PersonaOutput.parse({ ...PERSONA, segmentation: { ...seg, adoption: { ...seg.adoption, provenance: "hypothesis", evidence: ["cell: the cell sets early-adopter"] } } });
    expect(checkPersona(cited, run.facts, { cell: true }).warnings.some((w) => w.startsWith("planning notes"))).toBe(false);
    const v = await generatePersona(fakeChat(JSON.stringify({ ...PERSONA, summary: "The cell's trainer fits the use cases well enough." })).llm, run);
    expect(v.usage.calls).toBe(1);
    expect(v.warnings?.join("\n")).toMatch(/planning notes in the persona text: summary/);
  });

  it("keeps the model's planning note with the checks, not in the persona", async () => {
    const run = await ready();
    const cell = { situation: "x", adoption: "early-adopter" as const, priceOrientation: "value-conscious" as const, categoryUsage: "heavy" as const };
    const client = fakeChat(JSON.stringify({ ...PERSONA, planningNote: "Heavy use sits oddly with a free tier." }));
    const v = await generatePersona(client.llm, run, { cell });
    expect(client.calls[0]![1]!.content).toContain('"planningNote"');
    expect(v.warnings).toContain("set plan: Heavy use sits oddly with a free tier.");
    expect(JSON.stringify(v.persona)).not.toContain("sits oddly");
  });
});

describe("personality type", () => {
  it("derives the type and name in code and always labels it a hypothesis", async () => {
    // A type, name or label the model adds is ignored, without paying for a repair.
    const reply = { ...PERSONA, personality: { ...PERSONA.personality, type: "ENFJ", name: "Guru", provenance: "stated" } };
    const v = await generatePersona(fakeChat(JSON.stringify(reply)).llm, await ready(), { identitySeed: 1 });
    expect(v.usage.calls).toBe(1);
    expect(v.persona.personality).toEqual({ ...PERSONA.personality, type: "ISTP", name: "Virtuoso", provenance: "hypothesis" });
    const text = formatPersona({ personaId: "x", ...v });
    expect(text).toContain("Type [Hypothesis]: ISTP (Virtuoso)");
    expect(text).toContain("Mind: Introverted, slight lean  Introverted ○─●─○─○─○ Extraverted");
  });

  it("maps every combination of letters to one of 16 distinct types", () => {
    const r = PERSONA.personality;
    const got = (["I", "E"] as const).flatMap((mind) => (["N", "S"] as const).flatMap((energy) => (["T", "F"] as const).flatMap((nature) => (["J", "P"] as const).map((tactics) =>
      assignPersonality({ ...r, mind: { ...r.mind, letter: mind }, energy: { ...r.energy, letter: energy }, nature: { ...r.nature, letter: nature }, tactics: { ...r.tactics, letter: tactics } }),
    ))));
    expect(new Set(got.map((p) => p.type))).toEqual(new Set(Object.keys(PERSONALITY_TYPES)));
    expect(got.every((p) => p.name === PERSONALITY_TYPES[p.type])).toBe(true);
    expect(new Set(got.map((p) => p.name)).size).toBe(16);
    // A stored personality with an edited letter gets the matching type, not its old one.
    const stored = assignPersonality(r);
    expect(assignPersonality({ ...stored, mind: { ...stored.mind, letter: "E" } })).toMatchObject({ type: "ESTP", name: "Entrepreneur" });
  });

  it("is asked for after the behavioural fields, and is required", () => {
    const keys = Object.keys(PersonaOutput.shape);
    for (const k of ["segmentation", "summary", "goals", "interests", "consumption"]) expect(keys.indexOf(k), k).toBeLessThan(keys.indexOf("personality"));
    const { personality: _p, ...without } = PERSONA;
    expect(PersonaOutput.safeParse(without).success).toBe(false);
  });

  it("holds the reasons to the identity and evidence rules", async () => {
    const run = await ready();
    const p = PERSONA.personality;
    const bad = PersonaOutput.parse({ ...PERSONA, personality: { ...p, mind: { ...p.mind, reason: "She keeps to herself." }, evidence: ["vibes: quiet"] } });
    const errors = checkPersona(bad, run.facts).errors.join("\n");
    expect(errors).toMatch(/personality\.mind\.reason: "She" \(pronoun\)/);
    expect(errors).toMatch(/personality: "vibes: quiet"/);
  });

  it("shows a revise the letters and reasons but not the derived type", async () => {
    const run = await ready();
    const previous: PersonaVersion = { personaId: "x", ...(await generatePersona(fakeChat(JSON.stringify(PERSONA)).llm, run, { identitySeed: 3 })) };
    const client = fakeChat(JSON.stringify({ ...PERSONA, changeNote: "n" }));
    await revisePersona(client.llm, run, previous);
    const user = client.calls[0]![1]!.content;
    expect(user).toContain(PERSONA.personality.energy.reason);
    expect(user).not.toMatch(/ISTP|Virtuoso/);
  });
});

describe("spending profile", () => {
  const withSpending = (patch: object) => PersonaOutput.parse({ ...PERSONA, spending: { ...PERSONA.spending, ...patch } });

  it("comes right after segmentation, is required, and is shown as assumptions", async () => {
    const keys = Object.keys(PersonaOutput.shape);
    expect(keys.indexOf("spending")).toBe(keys.indexOf("segmentation") + 1);
    const { spending: _s, ...without } = PERSONA;
    expect(PersonaOutput.safeParse(without).success).toBe(false);
    const v = await generatePersona(fakeChat(JSON.stringify(PERSONA)).llm, await ready(), { identitySeed: 1 });
    expect(v.persona.spending).toEqual(PERSONA.spending);
    const text = formatPersona({ personaId: "x", ...v });
    expect(text).toContain("SPENDING\n  Assumptions to check with real customers.");
    expect(text).toContain("Bought before [Hypothesis]: A general APM tool such as Datadog");
    expect(text).toMatch(/Vendor today: Datadog\n  Must work with:\n    - Postgres\n    - Slack/);
    expect(text).toContain("not a predictor of what this person buys");
  });

  it("holds history, budget and style to hypothesis unless real evidence backs them, with no extra call", async () => {
    const claimed = withSpending({
      purchaseHistory: { ...PERSONA.spending.purchaseHistory, provenance: "inferred", evidence: ["features: Slack alerts"] },
      budget: { ...PERSONA.spending.budget, provenance: "stated" },
      style: { ...PERSONA.spending.style, provenance: "category-norm", evidence: ["category: database monitoring"] },
    });
    const v = await generatePersona(fakeChat(JSON.stringify(claimed)).llm, await ready());
    expect(v.usage.calls).toBe(1);
    const s = v.persona.spending!;
    expect([s.purchaseHistory.provenance, s.budget.provenance, s.style.provenance]).toEqual(["hypothesis", "hypothesis", "hypothesis"]);
    expect(v.warnings?.filter((w) => /relabelled "hypothesis"/.test(w))).toHaveLength(3);
  });

  it("lets a named competitor back the history, but not the budget", async () => {
    const run = await ready();
    const cited = { provenance: "inferred" as const, evidence: ["competitors: Datadog"] };
    const o = withSpending({ purchaseHistory: { ...PERSONA.spending.purchaseHistory, ...cited }, budget: { ...PERSONA.spending.budget, ...cited } });
    const { value } = settleSpending(o, run.facts, false);
    expect(value.spending.purchaseHistory.provenance).toBe("inferred");
    expect(value.spending.budget.provenance).toBe("hypothesis");
  });

  it("uses customerEvidence as real backing, without letting its words lift the identity ban", async () => {
    const meta = JSON.parse(readFileSync(fixture("devtool-meta.json"), "utf8"));
    const run = await prepareRun({ metadata: [{ ...meta, customer_evidence: ["Teams spend $200 a month on APM, on average", "She said budget is approved yearly"] }] });
    expect(run.facts.customerEvidence?.map((f) => f.value)).toEqual(["Teams spend $200 a month on APM, on average", "She said budget is approved yearly"]);
    const o = withSpending({
      budget: { ...PERSONA.spending.budget, note: "Teams already spend $200 a month on APM", provenance: "stated", evidence: ["customerEvidence: Teams spend $200 a month on APM"] },
    });
    const checked = checkPersona(o, run.facts);
    expect(checked.errors).toEqual([]);
    expect(checked.warnings.some((w) => w.includes("$200"))).toBe(false);
    expect(settleSpending(o, run.facts, false).value.spending.budget.provenance).toBe("stated");
    // A style the set plan chose stays a hypothesis even with a customer note beside it.
    const styled = withSpending({ style: { value: "tightwad", provenance: "stated", evidence: ["customerEvidence: Teams spend $200 a month on APM"] } });
    const cell = { situation: null, adoption: null, priceOrientation: null, categoryUsage: null, spendingStyle: "tightwad" as const };
    expect(settleSpending(styled, run.facts, false).value.spending.style.provenance).toBe("stated");
    expect(settleSpending(styled, run.facts, false, cell).value.spending.style.provenance).toBe("hypothesis");
    const leaky = PersonaOutput.parse({ ...o, summary: `${PERSONA.summary} She decides yearly.` });
    expect(checkPersona(leaky, run.facts).errors.join()).toMatch(/"She" \(pronoun\)/);
    // The cap is on the merged list, and the cut is reported.
    const six = (s: string) => ({ ...meta, customerEvidence: Array.from({ length: 6 }, (_, i) => `${s} note ${i}`) });
    const many = await prepareRun({ metadata: [six("a"), six("b")] });
    expect(many.facts.customerEvidence).toHaveLength(10);
    expect(many.facts.warnings.join()).toMatch(/customerEvidence keeps 10 notes/);
    // Without the notes, the key is not citable and the hash is what it was before the field existed.
    const plain = await prepareRun({ metadata: [meta] });
    expect("customerEvidence" in plain.facts).toBe(false);
    expect(checkPersona(o, plain.facts).errors.join()).toMatch(/evidence must start with/);
  });

  it("sets the budget to unknown when the facts state no price, and flags invented prices", async () => {
    const run = await ready();
    const unpriced = { ...run.facts, priceTiers: [], pricingModel: { value: "enterprise" as const, sources: ["x"], confidence: 1 } };
    const r = settleSpending(PERSONA, unpriced, false);
    expect(r.value.spending.budget.level).toBe("unknown");
    expect(r.warnings.join()).toMatch(/state no price/);
    const paid = structuredClone(PERSONA);
    paid.consumption.preferences.willingnessToPay.text = "Would pay $37 a month";
    expect(checkPersona(paid, unpriced).warnings.join("\n")).toMatch(/willingnessToPay: "\$37" is not a price in the facts/);
    // A tier without an amount is not a stated price either.
    const quote = { ...unpriced, priceTiers: [{ value: { name: "Enterprise", price: "Contact sales" }, sources: ["x"], confidence: 1 }] };
    expect(settleSpending(PERSONA, quote, false).value.spending.budget.level).toBe("unknown");
    paid.consumption.preferences.willingnessToPay.text = "Would pay 37 USD monthly";
    expect(checkPersona(paid, quote).warnings.join("\n")).toMatch(/willingnessToPay: "37 USD" is not a price/);
  });

  it("checks the label of every goal, frustration and preference", async () => {
    const run = await ready();
    expect(checkPersona(PERSONA, run.facts).errors).toEqual([]);
    const bad = structuredClone(PERSONA);
    bad.goals[1]!.evidence = ["website: says so"];
    Object.assign(bad.consumption.preferences.dealBreakers[0]!, { provenance: "stated", evidence: ["category: developer tools"] });
    const errors = checkPersona(bad, run.facts).errors.join("\n");
    expect(errors).toMatch(/goals\.1: "website: says so"/);
    expect(errors).toMatch(/preferences\.dealBreakers\.0: "stated" needs a product fact/);
    // Plain text, as saved before schema 5, is not a valid new answer.
    expect(PersonaOutput.safeParse({ ...PERSONA, goals: PERSONA.goals.map((g) => g.text) }).success).toBe(false);
  });

  it("never calls willingness to pay stated unless a customer or the request said it", async () => {
    const run = await ready();
    const p = structuredClone(PERSONA);
    Object.assign(p.consumption.preferences.willingnessToPay, { provenance: "stated", evidence: ["priceTiers: Team $49"] });
    const r = settleWillingness(p, run.facts, false);
    expect(r.value.consumption.preferences.willingnessToPay).toMatchObject({ provenance: "inferred", text: p.consumption.preferences.willingnessToPay.text });
    expect(r.warnings.join()).toMatch(/no one said what they would pay/);
    p.consumption.preferences.willingnessToPay.evidence = ["request: they pay $49 today"];
    expect(settleWillingness(p, run.facts, true).value.consumption.preferences.willingnessToPay.provenance).toBe("stated");
    // Settled before the checks, so a label code can correct never costs a repair call.
    p.consumption.preferences.willingnessToPay.evidence = ["category: developer tools"];
    const client = fakeChat(JSON.stringify(p));
    const v = await generatePersona(client.llm, run, { identitySeed: 1 });
    expect(client.fetchImpl).toHaveBeenCalledTimes(1);
    expect(v.persona.consumption.preferences.willingnessToPay.provenance).toBe("inferred");
    expect(v.warnings?.join()).toMatch(/no one said what they would pay/);
  });

  it("notes texts well over their target and levels that all look alike, without failing the answer", async () => {
    const run = await ready();
    const p = structuredClone(PERSONA);
    const notes = () => checkPersona(p, run.facts).warnings.join("\n");
    p.consumption.beliefs[1]!.strength = 2;
    p.consumption.beliefs[0]!.statement = Array(25).fill("word").join(" ");
    expect(notes()).not.toMatch(/consumption\.beliefs\.0 \(/);
    p.consumption.beliefs[0]!.statement += " more";
    expect(notes()).toMatch(/consumption\.beliefs\.0 \(26 words, target 20\)/);
    expect(notes()).not.toMatch(/what matters most/);
    p.interests.forEach((x, i) => (x.intensity = 3 + (i % 2)));
    expect(notes()).toMatch(/interest levels are all 3 or 4/);
    expect(notes()).not.toMatch(/belief levels/);
    expect(checkPersona(p, run.facts).errors).toEqual([]);
  });

  it("compares prices by currency and amount, whatever their format", async () => {
    const run = await ready();
    const at = (price: string) => ({ ...run.facts, priceTiers: [{ value: { price }, sources: ["x"], confidence: 1 }] });
    const flagged = (said: string, stated: string) =>
      /is not a price in the facts/.test(checkPersona(withSpending({ purchaseHistory: { ...PERSONA.spending.purchaseHistory, usualPrice: said } }), at(stated)).warnings.join());
    expect(flagged("About $61.5", "$61.50")).toBe(false);
    expect(flagged("About $61", "61 USD")).toBe(false);
    expect(flagged("About $61", "61")).toBe(false);
    expect(flagged("About €61", "$61")).toBe(true);
    expect(flagged("About $610", "$61")).toBe(true);
    const o = withSpending({ purchaseHistory: { ...PERSONA.spending.purchaseHistory, usualPrice: "About $310 a month, against $49 here" } });
    const w = checkPersona(o, run.facts).warnings.join("\n");
    expect(w).toMatch(/"\$310" is not a price in the facts/);
    expect(w).not.toMatch(/"\$49"/);
  });

  it("keeps the personality type out of every other field", async () => {
    const run = await ready();
    const o = withSpending({ budget: { ...PERSONA.spending.budget, note: "As an INTJ, they prefer annual plans" } });
    expect(checkPersona(o, run.facts).errors.join()).toMatch(/spending\.budget\.note: mentions the personality type "INTJ"/);
    // A code the facts use does not cover for a second one.
    const named = { ...run.facts, name: { value: "INTP", sources: ["x"], confidence: 1 } };
    const both = withSpending({ budget: { ...PERSONA.spending.budget, note: "INTP users buy yearly because they are INTJ" } });
    expect(checkPersona(both, named).errors.join()).toMatch(/personality type "INTJ"/);
    // Even when the team asked for the type.
    expect(checkPersona(o, run.facts, { request: "make them an INTJ" }).errors.join()).toMatch(/INTJ/);
    const soft = checkPersona(PersonaOutput.parse({ ...PERSONA, summary: `${PERSONA.summary} An introvert.` }), run.facts);
    expect(soft.errors).toEqual([]);
    expect(soft.warnings.join()).toMatch(/personality wording/);
  });

  it("varies spending style across a set and reports drift from it", async () => {
    const run = await ready();
    const client = fakeChat(JSON.stringify(FRAME), ...Array.from({ length: 3 }, () => JSON.stringify(PERSONA)));
    const drafts = await generatePersonaSet(client.llm, run, { setId: "set_test" });
    const styles = drafts.map((d) => d.set!.cell.spendingStyle);
    expect([...styles].sort()).toEqual(["spendthrift", "tightwad", "unconflicted"]);
    const [kept, tight] = [styles.indexOf("unconflicted"), styles.indexOf("tightwad")];
    expect(client.calls[tight + 1]![1]!.content).toContain('spending style "tightwad"');
    expect(drafts[kept]!.warnings?.join("\n") ?? "").not.toMatch(/built for spendingStyle/);
    expect(drafts[tight]!.warnings?.join("\n")).toMatch(/built for spendingStyle "tightwad" but came out "unconflicted"/);
  });

  it("warns when the budget is read off the spending style", async () => {
    const run = await ready();
    const budget = (level: "tight" | "unknown", cite: string) =>
      checkPersona(withSpending({ budget: { ...PERSONA.spending.budget, level, evidence: ["priceTiers: Team $49/month", cite] } }), run.facts, { cell: true }).warnings.join();
    expect(budget("tight", "cell: tightwad")).toMatch(/read off the spending style/);
    expect(budget("tight", "cell: light")).not.toMatch(/read off the spending style/);
    expect(budget("unknown", "cell: tightwad")).not.toMatch(/read off the spending style/);
  });

  it("loads a schema-3 version with no spending, b2b additions or cell style, and shows it", async () => {
    const v = { personaId: "x", ...(await generatePersona(fakeChat(JSON.stringify(PERSONA)).llm, await ready(), { identitySeed: 1 })) };
    const old = JSON.parse(JSON.stringify(v));
    old.schemaVersion = 3;
    delete old.persona.spending;
    for (const k of ["existingVendor", "mustWorkWith", "companySize"]) delete old.persona.segmentation.b2b[k];
    old.set = { setId: "s", index: 0, of: 1, cell: { situation: null, adoption: null, priceOrientation: null, categoryUsage: null } };
    const loaded = PersonaVersionSchema.parse(old);
    expect(loaded.set!.cell.spendingStyle).toBeNull();
    const text = formatPersona(loaded);
    expect(text).toContain(`SPENDING\n  ${ABSENT}`);
    expect(text).not.toContain("Vendor today:");
  });
});

describe("persona sets", () => {
  it("gives each situation a usage level it allows", () => {
    const levels = (...usage: ("light" | "medium" | "heavy")[][]) =>
      contrastCells({ ...FRAME, situations: usage.map((u, i) => ({ ...FRAME.situations[i % 4]!, usage: u })) }, usage.length).map((c) => c.categoryUsage);
    const any = ["light", "medium", "heavy"] as const;
    // Nothing ruled out: the usual order.
    expect(levels([...any], [...any], [...any])).toEqual(["heavy", "light", "medium"]);
    // The live clash: temperature checks all through service came out light, guessing doneness heavy.
    expect(levels(["light", "medium"], ["medium", "heavy"], ["light", "medium"])).toEqual(["light", "heavy", "medium"]);
    // A light buyer is kept when only one situation allows it, and fit wins when none does.
    expect(levels(["heavy"], ["heavy"], ["light", "medium"])).toEqual(["heavy", "heavy", "light"]);
    expect(levels(["heavy"], ["heavy"], ["medium", "heavy"])).toEqual(["heavy", "heavy", "medium"]);
    // An answer without the levels still works.
    const { usage: _, ...bare } = FRAME.situations[0]!;
    expect(FrameOutput.parse({ ...FRAME, situations: [bare, bare] }).situations[0]!.usage).toEqual(["light", "medium", "heavy"]);
  });

  it("frames situations once, then builds one persona per contrast cell", async () => {
    const run = await ready();
    const client = fakeChat(JSON.stringify(FRAME), JSON.stringify(PERSONA), JSON.stringify(PERSONA), JSON.stringify(PERSONA));
    const drafts = await generatePersonaSet(client.llm, run, { setId: "set_test" });
    expect(client.fetchImpl).toHaveBeenCalledTimes(4);
    expect(drafts).toHaveLength(3);
    // The frame call's usage rides on the first persona.
    expect(drafts.map((d) => d.usage.calls)).toEqual([2, 1, 1]);
    expect(drafts.map((d) => d.set?.index)).toEqual([0, 1, 2]);
    const cells = drafts.map((d) => d.set!.cell);
    expect(new Set(cells.map((c) => c.situation)).size).toBe(3);
    expect(new Set(cells.map((c) => c.adoption)).size).toBe(3);
    expect(cells.some((c) => c.categoryUsage === "light")).toBe(true);
    expect(new Set(drafts.map((d) => d.persona.name)).size).toBe(3);
    // Each persona call is told its cell.
    expect(client.calls[2]![1]!.content).toContain(cells[1]!.situation!);
    expect(client.calls[2]![1]!.content).toContain(`adoption "${cells[1]!.adoption}"`);
    expect(client.calls[2]![1]!.content).toContain('cite it as "cell: <value>" (never "request:")');
    // The fake model ignored its cells, so the set checks say so.
    const off = cells.findIndex((c) => c.adoption !== "early-adopter");
    expect(drafts[off]!.warnings?.join("\n")).toContain(`built for adoption "${cells[off]!.adoption}" but came out "early-adopter"`);
    expect(drafts[0]!.warnings?.join("\n")).toMatch(/personas 1 and 2 share adoption/);
    expect(drafts[0]!.warnings?.join("\n")).toMatch(/every persona came out ISTP/);
  });

  it("pairs buyer traits differently from set to set, and never into a contradiction", () => {
    const profile = (c: ContrastCell) => [c.adoption, c.priceOrientation, c.spendingStyle].join("/");
    const cells = (setId: string, count: number, existing: ContrastCell[] = []) => contrastCells(FRAME, count, { setId, existing });
    expect(cells("a", 5)).toEqual(cells("a", 5));
    const seen = new Set<string>();
    for (let i = 0; i < 100; i++) {
      const set = cells(`set_${i}`, 3);
      for (const k of ["adoption", "priceOrientation", "spendingStyle"] as const) expect(new Set(set.map((c) => c[k])).size).toBe(3);
      for (const p of set.map(profile)) seen.add(p);
    }
    expect(seen.size).toBeGreaterThan(20);
    for (const p of seen) expect(p).not.toMatch(/(late-majority|laggard).*spendthrift|(price-conscious|deal-prone)\/spendthrift|innovator.*tightwad/);

    // Four sets of five for one product: all five adoption stages each time, and no profile twice.
    let saved: ContrastCell[] = [];
    for (const id of ["a", "b", "c", "d"]) {
      const set = cells(id, 5, saved);
      expect(new Set(set.map((c) => c.adoption)).size).toBe(5);
      saved = [...saved, ...set];
    }
    expect(new Set(saved.map(profile)).size).toBe(20);
  });

  it("tells a new set what the product's saved personas already cover", async () => {
    const root = await mkdtemp(join(tmpdir(), "avatar-gen-personas-"));
    const run = await ready();
    const answers = () => [FRAME, PERSONA, PERSONA, PERSONA].map((x) => JSON.stringify(x));
    const first = fakeChat(...answers());
    const drafts = await generatePersonaSet(first.llm, run, { setId: "one", ...(await savedSoFar(root, "Tracewell")) });
    expect(first.calls[0]![1]!.content).not.toContain("already has personas");
    for (const d of drafts) await saveVersion(root, { personaId: newPersonaId(root, d.product.name, d.persona.name), ...d });
    await mkdir(join(root, "broken"));
    await writeFile(join(root, "broken", "v001.json"), "{");

    const { existing, saved } = await savedSoFar(root, " tracewell ");
    expect(saved).toHaveLength(3);
    expect(existing.map((c) => c.situation).sort()).toEqual(drafts.map((d) => d.set!.cell.situation).sort());
    expect(await savedSoFar(root, "Other")).toEqual({ existing: [], saved: [] });
    expect(await savedSoFar(root, undefined)).toEqual({ existing: [], saved: [] });
    expect(await savedSoFar(join(root, "none"), "Tracewell")).toEqual({ existing: [], saved: [] });

    // A revision that moved to another situation counts as that one.
    const moved = structuredClone(await loadVersion(join(root, newPersonaId(join(root, "none"), drafts[0]!.product.name, drafts[0]!.persona.name))));
    Object.assign(moved, { version: 2, parentVersion: 1, kind: "revise" });
    moved.persona.segmentation!.situation.trigger = "The yearly contract is up";
    await saveVersion(root, moved);
    const now = (await savedSoFar(root, "Tracewell")).existing.map((c) => c.situation).join();
    expect(now).toContain("The yearly contract is up");
    expect(now).not.toContain(moved.set!.cell.situation);
    // The newest 30 are listed, also when one of them repeats an older one.
    const long = framePrompt(3, undefined, ["A1", ...Array.from({ length: 30 }, (_, i) => `B${i}`), "A1"]).task;
    expect(long).toContain("- A1\n");
    expect(long).not.toContain("- B0\n");

    const second = fakeChat(...answers());
    await generatePersonaSet(second.llm, run, { setId: "two", existing });
    const task = second.calls[0]![1]!.content;
    expect(task).toContain("The team already has personas for the situations below");
    for (const c of existing) expect(task).toContain(`- ${c.situation}`);
    // Only the call that lists situations is told; a persona call sees its own cell.
    expect(second.calls[1]!.map((m) => m.content).join()).not.toContain("already has personas");
  });

  it("dresses the personas of a product differently", async () => {
    const styling = PERSONA.styling;
    const skinTone = "#a07e56";
    const wear = (over: Partial<AvatarStyling>, worn: Worn, seed: number) => dress({ ...styling, ...over }, { worn, seed, skinTone });
    // Alone, the model's choice stands; and the same seed always dresses the same.
    expect(wear({}, { set: [], saved: [] }, 1)).toEqual(styling);
    for (const top of TOPS) {
      const own = { outfit: { top, color: styling.palette.primary, pattern: "plain" as const } };
      for (let s = 0; s < 40; s++) {
        const set: AvatarStyling["outfit"][] = [];
        for (let i = 0; i < 5; i++) {
          const got = wear(own, { set }, 10 * s + i);
          expect(got).toEqual(wear(own, { set }, 10 * s + i));
          expect({ ...got, outfit: 0, rationale: 0 }).toEqual({ ...styling, outfit: 0, rationale: 0 });
          set.push(got.outfit);
        }
        expect(new Set(set.map((o) => o.color)).size, `${top} ${s}`).toBe(5);
        expect(set.filter((o) => o.pattern === "stripes").length).toBeLessThan(2);
        // A lab coat or overalls has no stand-in, so only its colour varies.
        const same = set.filter((o) => o.top === top).length;
        if (top === "lab-coat" || top === "overalls") expect(same).toBe(5);
        else expect(same, `${top} ${s}`).toBeLessThan(4);
      }
    }
    // Words about clothes that are no longer worn go; the rest of the reason stays.
    const told = wear({ rationale: "A plain hoodie suits a desk. The laptop shows the job." }, { set: [styling.outfit] }, 3).rationale;
    expect(told).toBe("The laptop shows the job. The clothes were chosen to look different from the other personas of this product.");
  });

  it("varies clothes within a set and against saved personas, unless the team asks about clothes", async () => {
    const run = await ready();
    const answers = [FRAME, PERSONA, PERSONA, PERSONA].map((x) => JSON.stringify(x));
    const outfits = async (opts: object) => (await generatePersonaSet(fakeChat(...answers).llm, run, { setId: "one", ...opts })).map((d) => d.persona.avatar.outfit);
    const own = PERSONA.styling.outfit;
    const set = await outfits({});
    expect(set[0]).toEqual(own);
    expect(new Set(set.map((o) => o.color)).size).toBe(3);
    expect((await outfits({ saved: [own] }))[0]).not.toEqual(own);
    expect(await outfits({ request: "Everyone wears the team hoodie" })).toEqual([own, own, own]);
  });

  it("makes a single persona in one call with --count 1", async () => {
    const client = fakeChat(JSON.stringify(PERSONA));
    const drafts = await generatePersonaSet(client.llm, await ready(), { count: 1 });
    expect(drafts).toHaveLength(1);
    expect(drafts[0]!.set).toBeUndefined();
    expect(client.fetchImpl).toHaveBeenCalledTimes(1);
  });

  it("reuses situations when there are fewer than personas", () => {
    const cells = contrastCells({ ...FRAME, situations: FRAME.situations.slice(0, 2) }, 3);
    expect(cells[2]!.situation).toBe(cells[0]!.situation);
    expect(cells[2]!.adoption).not.toBe(cells[0]!.adoption);
  });
});

describe("persona store", () => {
  it("saves versions as separate files, never overwrites, and loads latest or a given version", async () => {
    const root = await mkdtemp(join(tmpdir(), "avatar-gen-personas-"));
    const run = await ready();
    const first = await generatePersona(fakeChat(JSON.stringify(PERSONA)).llm, run, { identitySeed: 11 });
    const id = newPersonaId(root, "Tracewell", first.persona.name);
    const v1: PersonaVersion = { personaId: id, ...first };
    const p1 = await saveVersion(root, v1);
    expect(p1.endsWith(join(id, "v001.json"))).toBe(true);
    await expect(saveVersion(root, v1)).rejects.toThrow();

    const v2 = await revisePersona(fakeChat(JSON.stringify({ ...PERSONA, changeNote: "n" })).llm, run, v1);
    await saveVersion(root, v2);
    expect((await loadVersion(join(root, id))).version).toBe(2);
    expect((await loadVersion(`${join(root, id)}@1`)).version).toBe(1);
    expect((await loadVersion(p1)).version).toBe(1);
    for (const ref of ["a/late.json", "a/late.json@1", "a/late.json/v001.json"]) expect(personaFolder(ref)).toBe("a/late.json");
    expect(newPersonaId(root, "Tracewell", first.persona.name)).toBe(`${id}-2`);
    expect(JSON.parse(await readFile(p1, "utf8")).persona.name).toBe(first.persona.name);
    const text = formatPersona(v2);
    expect(text).toContain("v2 from v1");
    expect(text).toContain("AI-generated hypothesis");
    expect(text).toContain("BUYING SITUATION");
  });

  it("loads and shows schema-1 versions, labelling their claims as unlabelled", () => {
    const v = PersonaVersionSchema.parse({
      personaId: "tracewell-priya", version: 1, parentVersion: null, createdAt: "2026-12-18T00:00:00.000Z", kind: "generate",
      changeNote: "First version.", product: { factsHash: "x" }, model: "m", usage: { promptTokens: 1, completionTokens: 1, calls: 1 },
      persona: LEGACY,
    });
    expect(v.schemaVersion).toBe(1);
    expect(v.persona.segmentation).toBeUndefined();
    const text = formatPersona(v);
    expect(text).toContain("[No label]");
    for (const s of ["PERSONALITY TYPE", "SPENDING", "BUYING SITUATION"]) expect(text).toContain(`${s}\n  ${ABSENT}`);
  });
});

describe("review fixes", () => {
  it("groups wrong evidence keys into one repair line and accepts key spelling variants", async () => {
    const run = await ready();
    const seg = PERSONA.segmentation;
    const variants = PersonaOutput.parse({
      ...PERSONA,
      interests: PERSONA.interests.map((x, i) => ({ ...x, evidence: [["use cases: x", "useCases[0]: x", "Use_Cases: x"][i % 3]!] })),
    });
    expect(checkPersona(variants, run.facts).errors).toEqual([]);
    const bad = PersonaOutput.parse({
      ...PERSONA,
      segmentation: { ...seg, risk: { ...seg.risk, evidence: ["vibes: a"] }, involvement: { ...seg.involvement, evidence: ["vibes: b"] } },
      interests: PERSONA.interests.map((x) => ({ ...x, evidence: ["vibes: c"] })),
    });
    const keyErrors = checkPersona(bad, run.facts).errors.filter((e) => e.startsWith("evidence must start"));
    expect(keyErrors).toHaveLength(1);
    expect(keyErrors[0]).toMatch(new RegExp(`Wrong in ${2 + PERSONA.interests.length} place`));
  });

  it("treats ambiguous identity words as warnings and pronoun acronyms as nothing", async () => {
    const run = await ready();
    const o = PersonaOutput.parse({ ...PERSONA, summary: `${PERSONA.summary} Runs a one-man consultancy selling into Asian markets; tracks HIS and HE metrics.` });
    const r = checkPersona(o, run.facts);
    expect(r.errors).toEqual([]);
    expect(r.warnings.some((w) => /"man" \(gender\)/.test(w))).toBe(true);
    expect(r.warnings.some((w) => /"Asian" \(ethnicity\)/.test(w))).toBe(true);
  });

  it("fails demographics that are filled without evidence", async () => {
    const run = await ready();
    const o = PersonaOutput.parse({ ...PERSONA, demographics: { ...PERSONA.demographics, occupation: "backend engineer", evidence: [] } });
    expect(checkPersona(o, run.facts).errors).toContain("demographics.evidence: cite the facts behind the filled demographic fields");
  });

  it("checks the frame for identity words and evidence keys", async () => {
    const run = await ready();
    expect(checkFrame(FRAME, run.facts).errors).toEqual([]);
    const bad = { ...FRAME, situations: [{ ...FRAME.situations[0]!, trigger: "A millennial founder ships", evidence: ["vibes: x"] }, ...FRAME.situations.slice(1)] };
    const errors = checkFrame(bad, run.facts).errors.join("\n");
    expect(errors).toMatch(/millennial/);
    expect(errors).toMatch(/evidence must start/);
  });

  it("fails a stated claim backed only by a category norm, and checks inferred claims against the facts", async () => {
    const run = await ready();
    const seg = PERSONA.segmentation;
    const yachts = PersonaOutput.parse({ ...PERSONA, segmentation: { ...seg, risk: { ...seg.risk, provenance: "stated", evidence: ["category: buyers all own three yachts"] } } });
    expect(checkPersona(yachts, run.facts).errors.some((e) => /segmentation\.risk: "stated" needs a product fact/.test(e))).toBe(true);
    const teleport = PersonaOutput.parse({ ...PERSONA, segmentation: { ...seg, involvement: { ...seg.involvement, provenance: "inferred", evidence: ["features: teleportation"] } } });
    expect(checkPersona(teleport, run.facts).warnings.some((w) => /involvement: "inferred" but "features: teleportation"/.test(w))).toBe(true);
    // Identity words inside invented evidence are caught too.
    const sneaky = PersonaOutput.parse({ ...PERSONA, segmentation: { ...seg, risk: { ...seg.risk, provenance: "category-norm", evidence: ["category: millennial buyers distrust APM"] } } });
    expect(checkPersona(sneaky, run.facts).errors.join("\n")).toMatch(/millennial/);
  });

  it("labels the axes a set assigned as hypotheses, in code", async () => {
    const run = await ready();
    const seg = PERSONA.segmentation;
    const cell = { situation: "x", adoption: "late-majority" as const, priceOrientation: "deal-prone" as const, categoryUsage: "light" as const };
    const out = {
      ...PERSONA,
      segmentation: {
        ...seg,
        adoption: { value: "late-majority", provenance: "category-norm", evidence: ["category: most teams adopt late"] },
        categoryUsage: { value: "heavy", provenance: "category-norm", evidence: ["category: x"] },
      },
    };
    const v = await generatePersona(fakeChat(JSON.stringify(out)).llm, run, { cell, identitySeed: 1, set: { setId: "s", index: 0, of: 3 } });
    const s2 = v.persona.segmentation!;
    expect(s2.adoption.provenance).toBe("hypothesis");
    expect(s2.adoption.evidence[0]).toBe("cell: adoption late-majority");
    expect(s2.categoryUsage.provenance).toBe("category-norm"); // not the assigned value: left alone
    expect(s2.situation.provenance).toBe("hypothesis"); // the situation came from the set plan
    expect(s2.situation.evidence[0]).toBe("cell: x");
    expect(v.warnings?.some((w) => /adoption: assigned by the set plan/.test(w))).toBe(true);
  });

  it("keeps the frame ask within the six-situation cap", () => {
    expect(framePrompt(6).task).toContain("List 6 to 6");
    expect(framePrompt(3).task).toContain("List 4 to 6");
  });

  it("makes the rest of a set when one persona fails, counts all usage, and can finish it later", async () => {
    const run = await ready();
    const client = fakeChat(JSON.stringify(FRAME), JSON.stringify(PERSONA), "not json", "", JSON.stringify(PERSONA), JSON.stringify(PERSONA));
    const err = await generatePersonaSet(client.llm, run, { setId: "set_test" }).catch((e: unknown) => e);
    expect(err).toBeInstanceOf(PersonaSetError);
    const e = err as PersonaSetError;
    expect(e.drafts.map((d) => d.set!.index)).toEqual([0, 2]);
    expect(e.drafts[0]!.usage.calls).toBe(4); // its own, the frame call and the two that made no persona
    expect(e.usage).toMatchObject({ calls: 5, listCostUsd: 0.005 });
    expect(e.message).toMatch(/Persona 2 of 3 failed/);
    expect(e.plan.missing).toEqual([1]);

    const [last, ...none] = await generatePersonaSet(client.llm, run, { finish: e.plan });
    expect(none).toEqual([]);
    expect(client.fetchImpl).toHaveBeenCalledTimes(6); // one more call, no new frame
    expect(last!.set).toMatchObject({ setId: "set_test", index: 1, of: 3, cell: e.plan.cells[1] });
    expect(last!.usage.calls).toBe(1);
    expect(new Set([...e.drafts, last!].map((d) => d.persona.name)).size).toBe(3);
  });

  it("stops a set when the API itself fails, and carries unplaced spending into the next try", async () => {
    const run = await ready();
    const client = fakeChat(JSON.stringify(FRAME)); // the next call throws, as a refused request would
    const e = (await generatePersonaSet(client.llm, run, {}).catch((x: unknown) => x)) as PersonaSetError;
    expect(client.fetchImpl).toHaveBeenCalledTimes(2);
    expect(e.plan).toMatchObject({ missing: [0, 1, 2], spent: { calls: 1 } });
    const rest = await generatePersonaSet(fakeChat(...Array<string>(3).fill(JSON.stringify(PERSONA))).llm, run, { finish: e.plan });
    expect(rest.map((d) => d.usage.calls)).toEqual([2, 1, 1]);
  });

  it("counts an empty answer whose second try the API refused", async () => {
    const e = (await generatePersonaSet(fakeChat(JSON.stringify(FRAME), "").llm, await ready()).catch((x: unknown) => x)) as PersonaSetError;
    expect(e.usage.calls).toBe(2);
    expect(e.plan).toMatchObject({ missing: [0, 1, 2], spent: { calls: 2 } });
  });

  it("does not read software or business copy as on-foot activity", () => {
    const seg = PERSONA.segmentation;
    const at = (context: string) => situationOnFoot({ ...seg, job: { ...seg.job, context } });
    for (const text of [
      "on self-hosted CI runners", "after a price hike", "walking a new hire through the codebase", "as AWS bills keep climbing",
      "to jog their memory", "when training runs on GPUs fail", "during daily runs of the pipeline", "while watching football",
      "to play wheelchair basketball", "as cloud costs keep climbing", "before the daily walk-through with the team", "a weekend walkthrough",
      "when they must think on their feet", "to get the business back on its feet", "after two price hikes", "days of walking new hires through the codebase", "needs more walking through the onboarding process",
    ]) expect(at(text), text).toBe(false);
    for (const text of [
      "before a half marathon", "for new runners", "when they go for a run", "on trail runs", "while hiking",
      "on longer daily walks", "Walk daily routes", "for light workouts and casual jogs", "to run long distances", "to finish a first 5k",
      "through long days of walking and standing on a trip", "a trip with long walking days", "for long days on their feet", "a commute with more walking",
      "on single-day hikes over wet terrain", "for short jogs",
    ]) {
      expect(at(text), text).toBe(true);
    }
  });

  it("reads a job that is itself walking as on foot, whatever the wording", () => {
    const seg = PERSONA.segmentation;
    const job = (verb: string, object: string) => situationOnFoot({ ...seg, job: { ...seg.job, verb, object, context: "when needed" } });
    expect(job("walk", "longer paved routes in comfort")).toBe(true);
    expect(job("Walk", "through a wet city without slipping")).toBe(true);
    expect(job("hike", "over loose ground")).toBe(true);
    expect(job("walk", "new hires through the codebase")).toBe(false);
    expect(job("Walk", "a large customer through the audit log")).toBe(false);
    expect(job("run", "database migrations safely")).toBe(false);
  });

  it("changes only mobility for an on-foot job: canes stay", () => {
    for (let i = 0; i < 5000; i++) {
      const a = drawIdentity(i).identity, b = drawIdentity(i, { onFoot: true }).identity;
      expect({ ...b, mobility: a.mobility }).toEqual(a);
    }
    const caned = Array.from({ length: 20000 }, (_, i) => i).find((i) => drawIdentity(i).identity.assistive.includes("cane"))!;
    expect(drawIdentity(caned, { onFoot: true }).identity.assistive).toContain("cane");
  });

});

describe("chat timeout", () => {
  it("grows with max_tokens so long reasoning is not cut off, and never drops below the configured timeout", () => {
    expect(chatTimeoutMs({ timeoutMs: 120000 }, { maxTokens: 32000 })).toBe(700000);
    expect(chatTimeoutMs({ timeoutMs: 120000 }, {})).toBe(120000);
    expect(chatTimeoutMs({ timeoutMs: 900000 }, { maxTokens: 32000 })).toBe(900000);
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
