import { z } from "zod";
import type { PromptSpec } from "../llm/opencode.js";
import { FrameOutput, IDENTITY_PARTS, PersonaOutput, PersonalityReading, type ContrastCell, type PersonaVersion } from "./schema.js";
import { LENGTHS } from "./validate.js";

/**
 * Persona prompts, as product-agnostic instructions. GuardedLlm appends the
 * product facts it checked; nothing here carries facts about the product.
 *
 * Nothing about who the persona looks like (name, skin, hair, head covering,
 * mobility) is ever put in these prompts: identity is drawn in code afterwards
 * (identity.ts), so it cannot steer interests or beliefs. A test holds that the
 * prompts are byte-identical whatever identity is drawn.
 *
 * The rules follow the persona segmentation report: describe a buying situation and
 * the person in it, label how each claim is supported, and leave out what a landing
 * page cannot support (generations, invented prices). The one exception is the 16-type
 * personality, which the team asked for: it is read off the finished persona, last, and
 * always stored as a hypothesis.
 */

/** Bump when the rules change, so saved versions say which rules made them. */
export const PROMPT_VERSION = "persona-2.18";

/** JSON Schema of the model's persona output, shown so its answer parses first time. */
export const PERSONA_JSON_SCHEMA = JSON.stringify(z.toJSONSchema(PersonaOutput));
export const FRAME_JSON_SCHEMA = JSON.stringify(z.toJSONSchema(FrameOutput));

const PROVENANCE_RULES = `- Every claim has a provenance and evidence. Each evidence item is "<fact key>: <the fact>", using the keys of the product facts you are given (e.g. "useCases: Debug a slow endpoint", "pricingModel: freemium"), or "request: ..." for the team's request, or "category: <category>" for a category norm.
    "stated" = a product fact or the team's request says it.
    "inferred" = follows from the cited facts in one short step.
    "category-norm" = true of buyers in this category generally, not of this brand; cite "category: ...".
    "hypothesis" = a plausible guess the team should test with real customers; still cite the nearest fact.
  Use the weakest label that is honest. Never label a guess "stated".`;

const USAGE_RULES = `Category usage is how much someone uses products of this category today: "light" now and then or not at all, "medium" regularly, "heavy" most days or as part of their work. It must fit the situation. Someone who meets the need every day with a product of this kind is not light; someone who makes do without such a product, or meets the need a few times a year, is not heavy.`;

const BELONGS_TO_RULES = `- A fact may end in square brackets that say what it belongs to. "[Business plan]" means that plan and the plans above it have it; the plans below it do not. "[Trail Shoe]" means it was said about that product only, not about the others. A fact without brackets is not tied to a plan or product by the page; when it describes the same thing as a fact with brackets, it needs that plan too.
- One persona is choosing one product. Do not give one product the uses, features or price of another, unless the persona is buying both and the text says so. Keep the brackets when you cite a fact in "evidence" and leave them out everywhere else.`;

const IDENTITY_RULES = `- You are not told what the persona looks like and must not guess. Never mention or imply ethnicity, nationality, religion, skin, hair, head coverings, disability, mobility aids, gender or age group anywhere except where a product fact itself names it. Refer to the persona as "they", never by a name or a gendered word. If the team's request asks for an identity trait, do not change the behavioural fields for it and do not repeat the trait anywhere; end "summary" with exactly "An appearance request was left to the avatar." Their appearance is drawn separately.
- Never use generation labels (Gen Z, millennial, boomer, Gen X).`;

const SYSTEM = `You build customer personas for a product team. A persona here is a buying situation with a person in it, not an identity: the research behind this tool finds that buyers differ by situation, job, product variant and price tier, while personality, lifestyle and demographics predict little.

Rules:
- Build the persona in this order: segmentation (situation, job, outcomes, forces, involvement, risk, price orientation, adoption, category usage), then spending, then the text fields, then personality, then styling.
${PROVENANCE_RULES}
${BELONGS_TO_RULES}
- Forces are the seller's claims: read push from problem copy, pull from benefit copy, anxiety from FAQs, guarantees and trials, habit from the alternative being replaced. Cite them in forces.evidence.
- Desired outcomes read "minimize|increase + metric + object". Give no importance, satisfaction or other numeric scores.
- Most buyers of any brand are light buyers who also buy its competitors. Do not give this product's buyers a psychology, lifestyle or values that set them apart from buyers of its competitors.
- Involvement, risk, price orientation, adoption and category usage are category-level priors: label them "category-norm" or "hypothesis" unless a fact states them.
- ${USAGE_RULES}
- Spending holds what predicts buying best: what this person bought before and what they can spend. The product facts rarely show either, so treat them as assumptions the team will check.
    purchaseHistory: what they paid for this job before, consistent with the situation's current alternative. Label it "hypothesis" unless competitors, customerEvidence or the team's request says it. Use null for anything you would only be making up.
    budget: tight, comfortable or ample relative to the stated price, or "unknown" when the facts state no price. Label it "hypothesis" unless customerEvidence or the request says it. Never infer it from a job title, age or life stage alone, nor from the spending style: a tightwad can have ample money and a spendthrift very little. When nothing but the style points either way, use "unknown".
    rhythm: how buyers in this category usually buy; "category-norm" or "hypothesis". For a routine purchase, let habit lead the summary; for a one-off, let the trigger and intention lead.
    style: tightwad (paying hurts, so they underspend by their own standards), unconflicted, or spendthrift (paying hurts too little). It is about how paying feels, not about income or price orientation. Let it show in preferences and beliefs: a tightwad puts off or talks themselves out of a purchase they can afford; a spendthrift buys sooner or more than they planned, and may regret it. "hypothesis" unless customerEvidence or the request says it.
    whatWouldChangeIt: changes in price, availability, proof, compatibility or the product that could alter this decision, drawn from the facts. These are causes, not traits: do not restate who the persona is.
- customerEvidence, when given, is what the team knows about real customers. Prefer it over any guess. Never carry a name or identity detail from it into the persona.
- valueEmphasis is optional: at most two Schwartz values, always "hypothesis", and only through a ladder: a product attribute, what it does for the person, the value it serves.
- Add "b2b" only if the facts show a team, seat, enterprise, compliance or sales-led motion. Derive the role's criteria from the role and the buying situation, not from personality. existingVendor and mustWorkWith come from competitors, platforms and features; companySize only from the facts. Use null or an empty list when they do not say.
- Demographics: fill a field only from audience facts or a life situation the product itself addresses (e.g. "first-time home buyer"); otherwise null. Do not default to a tech or management job.
- Interests are the persona's own interests (topics, communities, media), not product features. Each "why" says how the interest connects to the job or situation. An interest the facts do not support is "hypothesis".
- Consumption beliefs are what the persona believes about buying and using this category or a close alternative. Leave out general life values: they predict buying weakly. Willingness to pay is relative to the stated price tiers (e.g. "starts on the free tier; pays for Team once a second person needs access"). Do not invent prices: when the facts state none, describe willingness to pay against what they use today and say the price is not known.
- What the persona wants and what they would pay must fit together. Before you write willingness to pay, look up the plan or product of every feature they count on. Either they would pay the price of the plan that has it, or they settle for a cheaper plan and go without: then say which feature they give up, and put it under anxiety or whatWouldChangeIt, not among their decision drivers. Never let them expect a feature of a dearer plan at the price of a cheaper one.
${IDENTITY_RULES}
- Personality is a guess at the persona's 16-type personality, one letter per axis: mind I (introverted) or E (extraverted), energy N (intuitive: ideas, possibilities) or S (observant: concrete, practical), nature T (decides by logic) or F (decides by people and values), tactics J (plans, wants closure) or P (keeps options open, improvises). Read it off what is particular to this persona in what you already wrote. These are true of almost every shopper, so they are evidence for no letter: researching or reading reviews alone, comparing features or prices, wanting concrete benefits, having a budget, criteria, a routine or a deadline. Look instead at: mind, whether the activity and the decision are shared with others or solitary (situation.withWhom, a social job, community interests); energy, whether they are drawn to what is new and possible or to what is proven and familiar (adoption, current alternative); nature, whether the job is about performance or about feelings and other people (job.dimension, dominant risk); tactics, whether the trigger is planned ahead or of the moment, and whether they settle on one choice or like to switch and try. Weigh each axis on its own and do not default to one letter. Never change another field to fit it, and never mention a type or its letters in, or cite it as evidence for, any other field, and do not pick it from a stereotype of the occupation or product category. Each "reason" names the detail of this persona that points to the letter, one that would not hold for a typical buyer in the category. Use lean "slight" whenever the persona barely points either way; expect that often. "evidence" cites the nearest facts in the format above.
- Styling (eyes, expression, outfit, accessories, prop, pose, palette, material) follows the situation and the brand: a toy-like claymation figure, playful and friendly. Pick only the allowed options. Use the brand colours where given. Colours are #rrggbb. styling.rationale explains the styling and brand fit only; put the clothes in a sentence of their own, because they may be changed later so that personas do not dress alike.
- Goals, frustrations and every preference are claims too: "text" says it, with its own provenance and one evidence item (two only when both are needed). Label each item by itself; items of one list often differ. The label is about the whole claim, and a page states what the product has, not what this person cares about: a decision driver, trust signal or goal built on a listed feature is "inferred", and "stated" only when the page, customerEvidence or the request says that buyers want, choose or trust it. A frustration the problem copy names is "stated"; a deal-breaker or research habit nobody mentions is "hypothesis". The facts state prices, never what this person would pay, so willingnessToPay is "stated" only from customerEvidence or the request. brandValues describe the brand as its copy sounds, so cite that copy.
- "intensity" and "strength" run from 1 to 5 and show the reader what matters most to this persona. 5: decides what they buy, or stops the purchase. 4: comes up nearly every time they choose. 3: matters in some choices. 2: a mild leaning that gives way easily. 1: barely there. Compare the items with each other before you rate them and use the range the persona calls for; most sets of interests and beliefs hold at least one 5 and one 2 or 1. Do not put everything at 3 or 4. A strong rating does not need a strong label: a hypothesis can be a 5.
- Length, in words at most: summary ${LENGTHS.summary}, a belief ${LENGTHS.belief}, a goal or frustration ${LENGTHS["goal or frustration"]}, pricing, willingnessToPay and researchStyle ${LENGTHS["single preference"]} each, an item in any preference list ${LENGTHS["listed preference"]}. One idea per item. Drop filler, never a fact.
- claimedAudience is the seller's stated target audience in a few words, or null.
- Write in plain, specific language. No marketing fluff.
- Write every text field about the person and their situation, for a reader who has seen neither these rules nor the product facts. Outside "evidence", never mention the cell, set or plan, the product facts or what they do or do not support, how a claim is labelled, or how you built the persona, even if a version you are revising does. State a trait directly ("They wait until a shoe is proven"), not as a label ("the late-majority label fits"). The appearance sentence above is the one exception.
- Reply with one json object that matches this JSON Schema exactly, with no extra keys:
${PERSONA_JSON_SCHEMA}`;

const REVISE_SYSTEM = `${SYSTEM}

You are revising an existing persona. Keep what still fits so the persona stays recognisable; change only what the current facts or the request call for. Fill any field the old version lacks (older versions have no segmentation, provenance, spending or personality, or no labels on goals, frustrations and preferences). Drop an interest or belief the facts cannot support. A request about the personality type changes only personality: leave spending, beliefs and interests as they are. Add a short note of what you changed and why, naming anything you dropped, as a top-level "changeNote" string, alongside the persona fields: "changeNote" is the one key allowed beyond the JSON Schema. Refer to the persona as "they" even where the old version did not.`;

const FRAME_SYSTEM = `You help a product team plan a small set of contrasting customer personas. List the distinct buying situations in which someone would look for a product like the one described: the trigger that sends them looking and what they use today. Situations must differ in trigger or current alternative, not in who the buyer is.

Rules:
- Name the product category in buyers' words.
- Spread the situations across the product's different use cases, product lines and price tiers in the facts. Buyers really differ by use and product variant; two situations about the same use and the same product are one situation. Do not build every situation from one product page.
- Order situations from best to least supported by the facts.
- "usage" lists every category usage level that fits the situation, judged from the trigger and what they use today. ${USAGE_RULES} List all that fit, often two; leave out a level only when it would contradict the situation.
${PROVENANCE_RULES}
${BELONGS_TO_RULES}
- Each situation is about one product. When it comes from a fact with brackets, name that product or plan in the label or the trigger.
${IDENTITY_RULES}
- Reply with one json object that matches this JSON Schema exactly, with no extra keys:
${FRAME_JSON_SCHEMA}`;

const asRequest = (request?: string) => (request ? `\n\nThe team's request for this persona: ${request}` : "");

function describeCell(cell: ContrastCell): string {
  const parts = [
    cell.situation && `buying situation "${cell.situation}"`,
    cell.adoption && `adoption "${cell.adoption}"`,
    cell.priceOrientation && `price orientation "${cell.priceOrientation}"`,
    cell.categoryUsage && `category usage "${cell.categoryUsage}"`,
    cell.spendingStyle && `spending style "${cell.spendingStyle}"`,
  ].filter(Boolean);
  return parts.join(", ");
}

/** The candidate buying situations a set is built around. */
/** Newest situations listed to the model; more would crowd out the facts. */
const MAX_COVERED = 30;

/** `covered` holds the situations of the product's saved personas, so a new set looks for others. */
export function framePrompt(count: number, request?: string, covered: string[] = []): PromptSpec {
  const done = [...new Set(covered.slice(-MAX_COVERED))];
  const others = done.length
    ? `\n\nThe team already has personas for the situations below. They are planning notes, not product facts: never cite them as evidence. List situations that are not on this list; the same use of the same product in other words is the same situation. Look at uses, products, plans and features in the facts that the list leaves out. Only when the facts support too few others, fill up with situations from the list, placed last.\n${done.map((s) => `- ${s}`).join("\n")}`
    : "";
  return {
    system: FRAME_SYSTEM,
    task: `List ${Math.min(count + 1, 6)} to 6 distinct buying situations for the product described below.${others}${request ? `\n\nThe team's request: ${request}` : ""}\n\nReply with the json object only.`,
  };
}

/**
 * One persona. With a cell, it is built for that contrast cell; without one, it is the
 * best-supported buying situation.
 */
export function generatePrompt(request?: string, cell?: ContrastCell): PromptSpec {
  const target = cell && describeCell(cell)
    ? `Create the persona for this contrast cell: ${describeCell(cell)}. Keep segmentation and spending consistent with the cell; if the facts make part of it implausible, say why in a top-level "planningNote" string, the one key allowed beyond the JSON Schema and left out otherwise, never in "summary", and label the affected fields "hypothesis". The cell is a planning choice, not a product fact or a team request: where a value rests on the cell, cite it as "cell: <value>" (never "request:"). Only the buying situation and the adoption, price orientation, category usage and spending style values taken from the cell are "hypothesis" because of the cell. Label every other claim (job, outcomes, forces, interests, beliefs) by the product facts it cites, as usual: a claim a cited product fact says is "stated", one that follows from cited facts is "inferred", even when it also fits the cell. Do not label a claim "hypothesis" just to be safe.`
    : `Create the persona for the best-supported buying situation of the product described below.`;
  return { system: SYSTEM, task: `${target}${asRequest(request)}\n\nReply with the json object only.` };
}

/** Gendered pronouns in a legacy version, replaced so the model does not copy them back. */
const PRONOUNS: [RegExp, string][] = [
  [/\b(she|he)\b/g, "they"], [/\b(She|He)\b/g, "They"],
  [/\b(herself|himself)\b/g, "themselves"], [/\b(Herself|Himself)\b/g, "Themselves"],
  [/\b(him)\b/g, "them"], [/\b(Him)\b/g, "Them"],
  [/\b(his|hers)\b/g, "their"], [/\b(His|Hers)\b/g, "Their"],
  [/\b(her)\b/g, "their"], [/\b(Her)\b/g, "Their"],
];

/**
 * The saved persona as the model may see it: no name (in any field), no gendered pronouns,
 * no identity parts, no old styling rationale, which in v1 versions describes appearance, and only the model's own
 * part of the personality (the type and its name are derived in code).
 */
export function scrubForRevise(previous: PersonaVersion): unknown {
  const { name, avatar, personality, ...rest } = previous.persona;
  const reading = personality && PersonalityReading.parse(personality);
  const styling = Object.fromEntries(
    Object.entries(avatar).filter(([k]) => !(IDENTITY_PARTS as string[]).includes(k) && k !== "rationale"),
  );
  const nameParts = name.split(/\s+/).filter((p) => p.length >= 2).map((p) => p.replace(/[.*+?^${}()|[\]\\]/g, "\\$&"));
  const nameRe = nameParts.length ? new RegExp(`(?<![\\p{L}])(?:${nameParts.join("|")})(?:'s|\u2019s)?(?![\\p{L}])`, "gu") : null;
  const clean = (text: string) => {
    let t = nameRe ? text.replace(nameRe, (m) => (/s$/.test(m) && /['\u2019]/.test(m) ? "their" : "they")) : text;
    for (const [re, to] of PRONOUNS) t = t.replace(re, to);
    return t;
  };
  const walk = (v: unknown): unknown =>
    typeof v === "string" ? clean(v)
    : Array.isArray(v) ? v.map(walk)
    : v && typeof v === "object" ? Object.fromEntries(Object.entries(v).map(([k, x]) => [k, walk(x)]))
    : v;
  return walk({ ...rest, ...(reading ? { personality: reading } : {}), styling });
}

/**
 * The previous persona is the team's own saved output, not product facts, so it rides in
 * the task: scrubbed of its name and identity, which stay in code.
 */
export function revisePrompt(previous: PersonaVersion, request?: string): PromptSpec {
  const shown = scrubForRevise(previous);
  const ask = request ? asRequest(request) : "\n\nThe team gave no specific request: update the persona to fit the current product facts.";
  const cell = previous.set?.cell && describeCell(previous.set.cell);
  const keep = cell ? `\n\nIt was built for the contrast cell ${cell}; keep it in that cell unless the request says otherwise.` : "";
  return {
    system: REVISE_SYSTEM,
    task: `Revise this persona (version ${previous.version}, json):\n${JSON.stringify(shown, null, 2)}${keep}${ask}\n\nReply with the revised persona json object only, plus "changeNote".`,
  };
}

/**
 * A repair is a fresh call, not a follow-up turn: the same instructions, plus
 * the rejected answer and what was wrong with it.
 */
export function repairPrompt(base: PromptSpec, rejected: string, errors: string): PromptSpec {
  return {
    system: base.system,
    task: `${base.task}\n\nYour previous answer did not pass the checks:\n${errors}\n\nPrevious answer:\n${rejected.slice(0, 20000)}\n\nReply with the corrected json object only.`,
  };
}
