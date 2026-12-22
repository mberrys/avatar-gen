import type { Personality, PersonalityReading } from "./schema.js";

/**
 * An inferred 16-type personality (the four-letter types and names popularised by
 * 16personalities.com). The model only picks a letter per axis; the code and name are
 * derived here, so they can never disagree with the axes.
 *
 * Type descriptions are popular, but the evidence that personality predicts buying is weak
 * and a product page says nothing about it (docs/persona-segmentation.md). So the type is
 * always a "hypothesis", and it is read off the finished persona rather than shaping it.
 * The site's fifth letter (-A/-T, assertive or turbulent) is left out: nothing in a persona
 * bears on it.
 */
export const PERSONALITY_AXES = {
  mind: { I: "introverted", E: "extraverted" },
  energy: { N: "intuitive", S: "observant" },
  nature: { T: "thinking", F: "feeling" },
  tactics: { J: "judging", P: "prospecting" },
} as const;
export type PersonalityAxis = keyof typeof PERSONALITY_AXES;
export const AXIS_NAMES = Object.keys(PERSONALITY_AXES) as PersonalityAxis[];

export const PERSONALITY_TYPES = {
  INTJ: "Architect", INTP: "Logician", ENTJ: "Commander", ENTP: "Debater",
  INFJ: "Advocate", INFP: "Mediator", ENFJ: "Protagonist", ENFP: "Campaigner",
  ISTJ: "Logistician", ISFJ: "Defender", ESTJ: "Executive", ESFJ: "Consul",
  ISTP: "Virtuoso", ISFP: "Adventurer", ESTP: "Entrepreneur", ESFP: "Entertainer",
} as const;
export type PersonalityType = keyof typeof PERSONALITY_TYPES;

export const axisWord = (axis: PersonalityAxis, letter: string): string =>
  (PERSONALITY_AXES[axis] as Record<string, string>)[letter] ?? letter;

/** The model's axis letters as a stored type: code, name and the fixed "hypothesis" label. */
export function assignPersonality(reading: PersonalityReading): Personality {
  const type = AXIS_NAMES.map((a) => reading[a].letter).join("") as PersonalityType;
  // Derived fields last: a stored personality passed back in must not keep its old type.
  return { ...reading, type, name: PERSONALITY_TYPES[type], provenance: "hypothesis" };
}
