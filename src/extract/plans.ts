import type { PriceTier } from "../types.js";
import { first, isElement, isTextNode, textOf, type AnyNode, type Document, type Element } from "./dom.js";
import { clean, wordCount } from "./html.js";

/** A price plan read off a pricing page, with only what that plan adds. */
export interface Plan extends PriceTier {
  name: string;
  features: string[];
}

type Token = { kind: "heading"; level: number; text: string } | { kind: "item" | "text"; text: string; parts: string[] };

/** "Everything in Plus, and:", "All Basic features +", "Teams plan scheduling features, and:": what a plan builds on. */
const BUILDS_ON =
  /^(?:everything (?:in|from)\s+(?:the\s+)?(.{2,30}?)(?:\s+(?:plan|tier))?|all\s+(?:the\s+)?(.{2,30}?)(?:\s+(?:plan|tier))?\s+features|(.{2,30}?)\s+(?:plan|tier)\s+(?:\w+\s+)?features)\s*(?:,?\s*(?:and|plus)\b(?: more)?|\+)?\s*[:+.]?$/i;
const LEAD_IN = /^(?:(?:what['\u2019]s )?includ(?:es|ed|ing)|features)\s*:?$/i;
const NOT_INCLUDED = /^(?:not included|not available|optional|add-?ons?)$/i;
const AMOUNT = /^(?:(?:starts? (?:at|from)|from)\s*)?((?:US)?[$€£¥]\s?\d[\d,]*(?:\.\d{1,2})?k?)(?![\d.,])\s*(.*)$/i;
const FREE = /^(?:always |forever )?free(?: forever)?$/i;
const BADGE = /^(?:beta|new|coming soon|add-?on)$/i;
const NO_AMOUNT = /^(?:custom(?: pricing| quote)?|let['\u2019]s talk|contact (?:us|sales)|talk to sales)$/i;
const PERIOD = /^(?:\/|per\b)\s*(user|seat|member|editor|person)?\s*(?:(?:\/|per\b|,)\s*)?(month|mo|year|yr)?(?![a-z])/i;
/** How far below a plan's name its price may stand. */
const PRICE_WITHIN = 8;

/** Text runs of an element in order. Without recursion, since a hostile page can nest thousands deep. */
function runs(el: Element): string[] {
  const out: string[] = [];
  const todo: AnyNode[] = [el];
  for (let n = todo.pop(); n; n = todo.pop()) {
    if (isTextNode(n)) {
      if (clean(n.data)) out.push(clean(n.data));
    } else if (isElement(n)) todo.push(...[...n.children].reverse());
  }
  return out;
}

function tokens(doc: Document): Token[] {
  const out: Token[] = [];
  const todo: AnyNode[] = [...doc.children].reverse();
  for (let n = todo.pop(); n; n = todo.pop()) {
    if (isTextNode(n)) {
      const text = clean(n.data);
      if (text) out.push({ kind: "text", text, parts: [text] });
    } else if (!isElement(n)) continue;
    else if (/^h[1-6]$/.test(n.name)) {
      // "Business<span>Recommended</span>": a badge sits in the heading, so its first words are the name.
      const text = runs(n)[0];
      if (text) out.push({ kind: "heading", level: Number(n.name[1]), text });
    } else if (n.name === "li" && !first("li", n)) {
      const text = clean(textOf(n));
      if (text) out.push({ kind: "item", text, parts: runs(n) });
    } else todo.push(...[...n.children].reverse());
  }
  return out;
}

/** The price under a heading, when the heading names a plan. */
function planAt(all: Token[], i: number): Plan | undefined {
  const head = all[i]!;
  if (head.kind !== "heading" || wordCount(head.text) > 4 || AMOUNT.test(head.text)) return undefined;
  for (let j = i + 1; j <= i + PRICE_WITHIN && j < all.length; j++) {
    const t = all[j]!;
    if (t.kind !== "text") return undefined;
    const m = AMOUNT.exec(t.text);
    if (m) {
      const plan: Plan = { name: head.text, price: m[1]!.replace(/\s/g, ""), features: [] };
      const next = all[j + 1];
      const p = PERIOD.exec(m[2] || (next?.kind === "text" ? next.text : ""));
      const period = p && [p[1], p[2] && (/^m/i.test(p[2]) ? "month" : "year")].filter(Boolean).join("/").toLowerCase();
      if (period) plan.period = period;
      return plan;
    }
    if (FREE.test(t.text)) return { name: head.text, price: "$0", features: [] };
    if (NO_AMOUNT.test(t.text)) return { name: head.text, price: "custom", features: [] };
  }
  return undefined;
}

const key = (s: string) => s.toLowerCase().replace(/[^\p{L}\p{N}]+/gu, " ").trim();

/** A tooltip and the feature it explains read as "Feature: what it does". */
function itemText(all: string[]): string {
  const parts = all.filter((p) => !BADGE.test(p));
  const long = parts.reduce((a, b) => (wordCount(b) > wordCount(a) ? b : a), "");
  const label = parts.filter((p) => p !== long).join(" ").replace(/\s*:$/, "");
  return wordCount(long) < 5 || !label || wordCount(label) >= wordCount(long) ? parts.join(" ") : `${label}: ${long}`;
}

/**
 * The price plans of a page and what each one adds. `items` holds the list entries used, as the
 * page's own text, so they are not read a second time as features of the whole product.
 *
 * A list belongs to the plan whose card it stands in. Some pages draw the cards first and the
 * lists below them; there "Everything in Plus, and:" says the list is that of the plan after Plus.
 */
export function findPlans(doc: Document): { plans: Plan[]; items: Set<string> } {
  const all = tokens(doc);
  const plans: Plan[] = [];
  const at = new Map<number, Plan>();
  all.forEach((_, i) => {
    const plan = planAt(all, i);
    if (!plan) return;
    const known = plans.find((p) => key(p.name) === key(plan.name));
    if (!known) plans.push(plan);
    at.set(i, known ?? plan);
  });
  const items = new Set<string>();
  // One priced heading is a product with a price, not a choice of plans.
  if (plans.length < 2) return { plans: [], items };

  const done = new Set<Plan>();
  let cards: Plan[] = [];
  let level = 0;
  let owner: Plan | undefined;
  const give = (plan: Plan | undefined) => {
    owner = plan && !done.has(plan) ? plan : undefined;
    if (owner) done.add(owner);
    cards = [];
  };
  all.forEach((t, i) => {
    const plan = at.get(i);
    if (plan) {
      cards.push(plan);
      level = (t as { level: number }).level;
      owner = undefined;
      return;
    }
    if (t.kind === "heading") {
      // A deeper heading is part of the card; any other ends the plans.
      if (t.level <= level) {
        cards = [];
        owner = undefined;
      }
      return;
    }
    const m = BUILDS_ON.exec(t.text);
    const base = m && plans.findIndex((p) => key(p.name) === key(m[1] ?? m[2] ?? m[3] ?? ""));
    if (m && base !== null && base >= 0) {
      const next = cards.length === 1 ? cards[0] : plans[base + 1];
      if (next && next !== plans[base]) {
        if (!done.has(next)) next.includes = `everything in ${plans[base]!.name}`;
        give(next);
      }
      return;
    }
    if (NOT_INCLUDED.test(t.text)) {
      owner = undefined;
      return;
    }
    if (t.kind !== "item" || LEAD_IN.test(t.text)) return;
    if (cards.length) give(cards[0]);
    if (!owner) return;
    items.add(t.text);
    const text = itemText(t.parts);
    if (wordCount(text) <= 40) owner.features.push(text);
  });
  // Shops put prices under headings too. Plans build on each other, or are paid for again and again.
  const real = plans.filter((p) => p.includes || p.features.length);
  if (real.length < 2 || (!real.some((p) => p.includes) && real.filter((p) => p.period).length < 2)) return { plans: [], items: new Set() };
  return { plans: real, items };
}
