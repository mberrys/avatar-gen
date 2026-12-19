import { z } from "zod";
import type { PromptSpec } from "../llm/opencode.js";
import { Persona, type PersonaVersion } from "./schema.js";

/**
 * Persona prompts, as product-agnostic instructions. GuardedLlm appends the
 * product facts it checked; nothing here carries facts about the product.
 */

/** JSON Schema of the persona, shown to the model so its output parses first time. */
export const PERSONA_JSON_SCHEMA = JSON.stringify(z.toJSONSchema(Persona));

const SYSTEM = `You build customer personas for a product team, and a spec for a cute, stylised 3D claymation mascot of each persona.

Rules:
- Ground every interest and belief in the product facts you are given. Each "evidence" item names the fact it rests on, e.g. "audience: solo founders" or "pricingModel: freemium". Something the team asked for counts too: cite it as "request: ...". Do not cite anything else.
- Interests are the persona's own interests (topics, hobbies, communities, media), not product features.
- Consumption beliefs are what the persona believes about buying and using products like this one. Preferences say how they buy: price, channels, decision drivers, deal-breakers, trust signals.
- The avatar is a toy-like claymation figure, playful and friendly. Pick only from the allowed options. Use the brand colours where given; otherwise choose a palette that suits the brand voice. Colours are #rrggbb.
- Write in plain, specific language. No marketing fluff.
- Reply with one json object that matches this JSON Schema exactly, with no extra keys:
${PERSONA_JSON_SCHEMA}`;

const REVISE_SYSTEM = `${SYSTEM}

You are revising an existing persona. Keep what still fits so the persona stays recognisable (same name and character unless the request says otherwise); change only what the current facts or the request call for. Add a short note of what you changed and why as a top-level "changeNote" string, alongside the persona fields.`;

const asRequest = (request?: string) => (request ? `\n\nThe team's request for this persona: ${request}` : "");

export function generatePrompt(request?: string): PromptSpec {
  return {
    system: SYSTEM,
    task: `Create the most likely primary buyer persona for the product described below.${asRequest(request)}\n\nReply with the json object only.`,
  };
}

/** The previous persona is the team's own saved output, not product facts, so it rides in the task. */
export function revisePrompt(previous: PersonaVersion, request?: string): PromptSpec {
  const ask = request ? asRequest(request) : "\n\nThe team gave no specific request: update the persona to fit the current product facts.";
  return {
    system: REVISE_SYSTEM,
    task: `Revise this persona (version ${previous.version}, json):\n${JSON.stringify(previous.persona, null, 2)}${ask}\n\nReply with the revised persona json object only, plus "changeNote".`,
  };
}

/**
 * A repair is a fresh call, not a follow-up turn: the same instructions, plus
 * the rejected answer and what was wrong with it.
 */
export function repairPrompt(base: PromptSpec, rejected: string, errors: string): PromptSpec {
  return {
    system: base.system,
    task: `${base.task}\n\nYour previous answer did not match the schema:\n${errors}\n\nPrevious answer:\n${rejected.slice(0, 20000)}\n\nReply with the corrected json object only.`,
  };
}
