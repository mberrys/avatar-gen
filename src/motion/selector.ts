import type { Persona } from "../persona/schema.js";
import { eligibleBehaviours, resolveIdleProgram } from "./resolve.js";
import type { Behaviour, IdleProgram } from "./types.js";

/**
 * A pluggable way to weigh the eligible clips for one persona, so the rules, DeepSeek
 * and a typed-decision service (Jev was suggested) can be compared on the same input.
 *
 * It runs once per persona version, never per event: the result is folded into the
 * idle program as `bias`, and playback stays local and free. A selector can only
 * re-weigh or drop behaviours the rules already allow, so it cannot break the rig
 * (a hand holding a mug never gets a two-handed clip).
 */
export interface ClipSelector {
  readonly name: string;
  /** Multipliers by behaviour id, 0 to 3. Missing ids mean 1. */
  weigh(persona: Persona, eligible: readonly Behaviour[]): Promise<Record<string, number>>;
}

/** The baseline: no opinion beyond the tag rules and energy match in resolve.ts. */
export const rulesSelector: ClipSelector = {
  name: "rules",
  async weigh() {
    return {};
  },
};

/** Keeps a model's answer inside the contract: known ids only, finite, clamped to 0..3. */
export function sanitizeBias(raw: unknown, eligible: readonly Behaviour[]): Record<string, number> {
  const ids = new Set(eligible.map((b) => b.id));
  const out: Record<string, number> = {};
  if (!raw || typeof raw !== "object") return out;
  for (const [id, v] of Object.entries(raw as Record<string, unknown>)) {
    if (!ids.has(id) || typeof v !== "number" || !Number.isFinite(v)) continue;
    out[id] = Math.max(0, Math.min(3, v));
  }
  return out;
}

/**
 * Run a selector once for a persona version and build its idle program. Store the
 * returned `motion` on the PersonaVersion; later loads call resolveIdleProgram with
 * `bias: motion.bias` and never call the selector again.
 */
export async function resolveWithSelector(
  persona: Persona,
  selector: ClipSelector,
  personaId?: string,
): Promise<{ program: IdleProgram; motion: { selector: string; bias: Record<string, number> } }> {
  const eligible = eligibleBehaviours(persona.avatar).filter((b) => b.kind === "event");
  const bias = sanitizeBias(await selector.weigh(persona, eligible), eligible);
  const program = resolveIdleProgram(persona.avatar, { ...(personaId ? { personaId } : {}), bias });
  return { program, motion: { selector: selector.name, bias } };
}
