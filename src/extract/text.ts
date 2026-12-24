/**
 * Text heuristics that work on any source (page text, markdown, PDF text).
 * They are deliberately conservative: a missed fact makes preflight ask for
 * more input, while a wrong fact would silently steer the paid persona run.
 */
import type { PricingModel, PriceTier } from "../types.js";
import { clean, wordCount } from "./html.js";

export function sentences(text: string): string[] {
  return text
    .split(/(?:\r?\n)+|(?<=[.!?])\s+(?=[A-Z0-9"“])/)
    .map(clean)
    .filter((s) => wordCount(s) >= 3 && wordCount(s) <= 45);
}

// ---------- audience ----------

export const ROLE_WORDS =
  /\b(teams?|developers?|engineers?|designers?|marketers?|founders?|startups?|businesses|smbs?|enterprises?|agencies|freelancers?|creators?|students?|teachers?|educators?|parents?|families|kids|children|gamers?|players?|writers?|artists?|musicians?|researchers?|analysts?|managers?|leaders|executives|sales(?:people| teams)?|recruiters?|nurses?|doctors?|clinicians?|patients?|athletes?|runners?|travell?ers?|shoppers?|homeowners?|landlords?|investors?|traders?|owners?|professionals?|beginners?|everyone|people|users|humans|individuals|companies|organi[sz]ations|nonprofits|retailers?|restaurants?|chefs?|cooks?|pet owners?|seniors?|millennials|gen z)\b/i;

const AUDIENCE_PATTERNS = [
  /\b(?:built|designed|made|crafted|perfect|ideal|great|tailored)\s+for\s+([^.!?\n]{3,70})/gi,
  /\b(?:helps?|empowers?|lets|enables)\s+([^.!?\n]{3,50}?)\s+(?:to|ship|build|create|manage|track|find|save|get|grow|stay)\b/gi,
  /\btrusted by\s+(?:over\s+|more than\s+)?[\d,.]+\s*[km+]*\s+([^.!?\n]{3,50})/gi,
  /\bfor\s+((?:busy|modern|small|growing|independent|remote|solo|new|first-time|professional|creative)\s[^.!?\n,]{3,50})/gi,
  /\bwho (?:it'?s|this is) for:?\s*([^.!?\n]{3,80})/gi,
];

/** Customers named by what they do. A brand that says "for travelers" has said who it is for. */
const CUSTOMERS =
  "travell?ers|commuters|runners|joggers|walkers|hikers|campers|climbers|cyclists|golfers|swimmers|surfers|skiers|athletes|adventurers|" +
  "parents|families|students|teachers|nurses|gamers|bakers|gardeners|photographers|musicians|artists|(?:pet|dog|cat|home) ?owners|" +
  "[a-z]+ (?:enthusiasts|lovers)";
const CUSTOMER_PATTERNS = [
  // "Gifts for hikers" says who the gift is for, not who shops here.
  new RegExp(`(?<!\\bgifts?(?: [a-z]+)? )\\b(?:for|community of)\\s+((?:(?!(?:the|our|your|my|their|all|most|many|some|and|or|with|to)\\b)[a-z-]+\\s+){0,2}(?:${CUSTOMERS}))\\b`, "gi"),
  new RegExp(`\\b(${CUSTOMERS})\\s+(?:love|trust|choose|rely on|swear by)\\b`, "gi"),
];
/** Says nothing about who the customer is. */
const ANYONE = /^(?:people|everyone|users|humans|individuals|companies|organi[sz]ations)$/i;

export function findAudience(text: string): string[] {
  const out: string[] = [];
  for (const re of AUDIENCE_PATTERNS) {
    for (const m of text.matchAll(re)) {
      let phrase = trimPhrase(whole(text, m)).replace(/^(?:demands|needs|likes) of\s+/i, "");
      // "chef, every day": the person comes before the comma.
      const first = phrase.split(",")[0]!;
      const rest = phrase.slice(first.length);
      if (ROLE_WORDS.test(first) && !ROLE_WORDS.test(rest) && !/,\s*(?:and|or)\b/i.test(rest)) phrase = first;
      if (phrase && ROLE_WORDS.test(phrase) && wordCount(phrase) <= 10 && !ANYONE.test(phrase)) out.push(phrase);
    }
  }
  for (const re of CUSTOMER_PATTERNS) for (const m of text.matchAll(re)) out.push(clean(m[1]!).toLowerCase());
  return out;
}

/** The captured phrase, without its last word when the length limit cut that word in two. */
function whole(text: string, m: RegExpMatchArray): string {
  const end = m.index! + m[0].length;
  const cut = /\w/.test(text[end - 1] ?? "") && /\w/.test(text[end] ?? "");
  return cut ? m[1]!.replace(/\s*\S+$/, "") : m[1]!;
}

function trimPhrase(p: string): string {
  return clean(p)
    .replace(/\s+(?:to|who|that|and get|with|by|in|at)\s.*$/i, "")
    .replace(/^(?:the|all|every|any|most|many|some)\s+/i, "")
    .replace(/(?:,\s*(?:where|which|who|when|so)\b|\s+(?:where|which|when|and those|or those)\b).*$/i, "")
    .replace(/[,;:\-–—]+$/, "")
    .trim();
}

// ---------- problems, benefits, use cases ----------

const PROBLEM_RE =
  /\b(tired of|sick of|struggl\w*|frustrat\w*|hard to|difficult to|waste[sd]? (?!cooking|oil|water|materials?|plastics?|products?)|wasting|no more|stop (?:wasting|losing|guessing|juggling)|without the (?:hassle|headache|pain)|pain(?:ful)?\b|hassle|headache|overwhelm\w*|messy|chaos|juggl\w*|losing track|falls? through the cracks|expensive|time-consuming|tedious)\b/i;
const BENEFIT_RE =
  /\b(save[sd]?|faster|easier|effortless\w*|boost\w*|grow\w*|increase[sd]?|reduce[sd]?|cut\b|in (?:minutes|seconds)|instantly|automatically|peace of mind|never (?:miss|lose|forget)|stay (?:on top|organi[sz]ed|in sync)|so you can|more time|less time|10x|2x)\b/i;
const USE_CASE_RE = /\b(?:use (?:it|\w+) (?:to|for)|perfect for|great for|ideal for|works for)\s+([^.!?\n]{4,80})/gi;

/** Questions about the product, reviews of its price, and toughness claims use the same words as a buyer's problem. */
const NOT_A_PROBLEM =
  /^(?:why|is|which|how|what|does|can|will)\b.*\b(?:expensive|price|cost)\b.*\?$|\b(?:(?:less|more) expensive (?:options?|than)|isn['\u2019]t expensive|get what you pay|annoyance|is it expensive|disappoint\w*|(?:easily|can) (?:\w+ )?(?:handles?|survives?|withstands?)|built for (?:messy|tough|harsh|busy)|rated to)\b/i;
/** Sale banners and billing rules say "save" and "increase" without naming a benefit. */
const NOT_A_BENEFIT =
  /\b(?:inexcusable|unacceptable|\d+x AAA?)\b|\bsave (?:up to )?\d+% (?:on|off|with)\b|\bsave up to \d+%$|\b\d+% off\b|\bsave (?:even more )?on\b|\blimited time\b|\bbundle (?:&|and) save\b|\b(?:billing cycle|paid (?:seats?|subscription)|renews? automatically|amount due|refund policy|(?:receive|request|get|eligible for) (?:a )?(?:full |partial )?refund)\b/i;

export function findProblems(text: string): string[] {
  return sentences(text).filter((s) => PROBLEM_RE.test(s) && !NOT_A_PROBLEM.test(s) && wordCount(s) <= 30);
}

export function findBenefits(text: string): string[] {
  return sentences(text).filter((s) => BENEFIT_RE.test(s) && !NOT_A_BENEFIT.test(s) && wordCount(s) <= 25);
}

export function findUseCases(text: string): string[] {
  const out: string[] = [];
  for (const m of text.matchAll(USE_CASE_RE)) {
    const p = trimPhrase(whole(text, m));
    // "for our trip" and "for the person on the list" are pieces of a sentence.
    if (/^(?:of|my|our|me|us|this|that|it|its|person|someone|anyone|those)\b/i.test(p)) continue;
    if (p && asActivities(p).length) continue; // findActivities lists these one by one
    // "The counter" is a place or a part, while "meditation" is a use. "It" means advice about the product.
    // "Ideal for wielding" and "for storing Thermapen" are about the item, not a use of it. "For charging phones" is a use.
    if (/^(?:wielding|using|holding)$/i.test(p) || /^(?:storing|hanging|mounting|cleaning|charging) (?:your\b|[A-Z])/.test(p)) continue;
    if ((wordCount(p) < 2 && /^(?:the|an?|your)\s/i.test(m[1]!)) || /\bit\b/i.test(p)) continue;
    if (p && wordCount(p) <= 12 && !ROLE_WORDS.test(p.split(" ")[0] ?? "")) out.push(p);
  }
  return out;
}

const DOING =
  "(?:trail |road |hybrid |strength |long |easy |light |winter |indoor |outdoor |open water |nordic |daily |everyday )?" +
  "(?:walk(?:s|ing)|jogg?(?:s|ing)|runs?|running|hik(?:es?|ing)|commut(?:es?|ing)|cycling|biking|climbing|camping|backpacking|swimming|surfing|skiing|snowboarding|" +
  "fishing|golf(?:ing)?|tennis|yoga|pilates|(?:weight ?)?lifting|training|workouts?|everyday carry|gardening|cooking|baking|gaming|travel(?:l?ing)?|(?:business |road |day |weekend |work |short |long |extended )trips?|" +
  "work|(?:the )?office|school|(?:the )?gym|(?:the )?beach|festivals|weekends|vacations?|errands|picnics)";
const ACTIVITY_ONLY = new RegExp(`^(?:the |a |an |your |any |every )?${DOING}$`, "i");

/** One name per activity, so saying it two ways is not two uses. */
const SAME: [RegExp, string][] = [
  [/\btravell?ing$/, "travel"], [/\bwalks$/, "walking"], [/\bjogs$/, "jogging"], [/^(trail |road )?runs?$/, "$1running"], [/\bhikes?$/, "hiking"],
  [/\bcommutes?$/, "commuting"], [/\bworkout$/, "workouts"], [/\btrip$/, "trips"], [/\bvacation$/, "vacations"],
];

const oneName = (activity: string) => SAME.reduce((s, [re, one]) => s.replace(re, one), activity.toLowerCase());

/** `phrase` as a list of plain activities ("work and travel"), or nothing if any part is something else. */
function asActivities(phrase: string): string[] {
  const parts = phrase.split(/\s*(?:,|&|\band\b|\bor\b)\s*/i).map(clean).filter(Boolean);
  if (!parts.length || !parts.every((p) => ACTIVITY_ONLY.test(p))) return [];
  return parts.map((p) => {
    const plain = oneName(p.toLowerCase().replace(/^(?:the|an?|your|any|every)\s+/, ""));
    return plain.charAt(0).toUpperCase() + plain.slice(1);
  });
}

export const USE_LABEL = /^(?:(?:best|great|perfect|ideal|good|made|designed|recommended) for|(?:shop by )?(?:activit(?:y|ies)|occasions?|sports?))\s*:?$/i;

/** What a product is for, where the page says so outright: "for work and travel", or a "Best for" label over a list. */
export function findActivities(text: string): string[] {
  const out: string[] = [];
  for (const m of text.matchAll(/\b(?:for:?|use \w+ to)\s+([^.!?;:\n]{3,80})/gi)) out.push(...asActivities(trimPhrase(m[1]!)));
  const lines = text.split("\n");
  lines.forEach((line, i) => {
    if (!USE_LABEL.test(line.trim())) return;
    for (const item of lines.slice(i + 1, i + 9)) {
      if (wordCount(item) > 3) break;
      out.push(...asActivities(item));
    }
  });
  return [...new Set(out)];
}

// ---------- pricing ----------

const PRICE_RE =
  /(?:([A-Z][\w+ ]{1,20}?)\s*[:\-–]?\s*)?((?:US)?[$€£¥]\s?\d{1,3}(?:,\d{3})+(?:\.\d{2})?(?![.,]?\d)|(?:US)?[$€£¥]\s?\d{1,6}(?:[.,]\d{2})?(?![.,]?\d)|\d{1,3}(?:,\d{3})+(?:\.\d{2})?\s?(?:USD|EUR|GBP)|\d{1,6}(?:[.,]\d{2})?\s?(?:USD|EUR|GBP))\s*(?:\/|per\s+|a\s+)?\s*(mo(?:nth)?|yr|year|annum|week|user(?:\/mo(?:nth)?)?|seat(?:\/mo(?:nth)?)?|member|one[- ]time|lifetime)?\b/g;

/** An empty cart's "Subtotal: $0.00" is not a free plan. */
const EMPTY_CART =
  /\b(?:subtotal|(?:cart|estimated|order) total|cart|items?)\W{0,12}(?:US)?[$€£¥]\s?0(?:[.,]00)?(?![.,]?\d|\s*(?:\/|per\b|a month))|(?:US)?[$€£¥]\s?0[.,]00\W{0,12}(?=(?:view (?:cart|bag)|check ?out)\b)/gi;

const DELIVERY_LINE = /^\s*(?:(?:standard|express|estimated|flat[- ]rate|ground) )?(?:shipping|delivery)(?: fee| cost| rate)?\s*:?\s*$/i;

export function findPriceTiers(source: string): PriceTier[] {
  const text = source.replace(EMPTY_CART, " ");
  const tiers: PriceTier[] = [];
  const lines = text.split(/\r?\n/).filter((l) => l.trim());
  for (const [i, line] of lines.entries()) {
    // A cart lists "Shipping" on one line and its fee alone on the next.
    if (DELIVERY_LINE.test(lines[i - 1] ?? "") && /^\s*(?:US)?[$€£¥]\s?[\d.,]+\s*$/.test(line)) continue;
    for (const m of line.matchAll(PRICE_RE)) {
      const price = clean(m[2] ?? "");
      if (!price) continue;
      // Skip things like "$2M raised" or "saved $10,000".
      const start = (m.index ?? 0) + (m[0].indexOf(m[2] ?? "") || 0);
      const after = line.slice((m.index ?? 0) + m[0].length, (m.index ?? 0) + m[0].length + 12);
      const before = line.slice(Math.max(0, start - 25), start);
      if (/^\s*(?:[kmb]\b|million|billion|raised|saved|in savings|off\b)/i.test(after)) continue;
      if (/\b(?:save[sd]?|saving|about|worth|raised|spent|over|up to|earn(?:ed)?|lost)\s*$/i.test(before)) continue;
      // A delivery fee is not a price of the product, unlike "Free shipping $98" or "$20/month delivery box".
      const rest = line.slice((m.index ?? 0) + m[0].length);
      if (!m[3] && /^\s*(?:flat[- ]rate |standard |express |ground )?(?:shipping|delivery)\b/i.test(rest)) continue;
      if (/(?<!free )\b(?:shipping|delivery)(?: fee| cost| rate)?(?: is|:| for| from)?\s*$/i.test(before)) continue;
      const name = m[1] && !/\b(only|just|from|starts?|at|for|price)\b/i.test(m[1]) ? clean(m[1]) : undefined;
      const tier: PriceTier = { price };
      if (name) tier.name = name;
      if (m[3]) tier.period = normalizePeriod(m[3]);
      tiers.push(tier);
    }
  }
  return tiers;
}

function normalizePeriod(p: string): string {
  const s = p.toLowerCase();
  if (s.startsWith("mo")) return "month";
  if (s === "yr" || s === "year" || s === "annum") return "year";
  if (s.includes("one") || s === "lifetime") return "one-time";
  return s;
}

export function inferPricingModel(text: string, tiers: PriceTier[]): PricingModel {
  const t = text.replace(EMPTY_CART, " ").toLowerCase();
  // A shop page talks of "2.4 pounds per year"; there a period only counts beside a price or a subscription.
  const shop = /\badd to (?:cart|bag|basket)\b|\bview cart\b|\bcheck ?out\b/.test(t);
  const zeroTier = tiers.some((x) => /^\D*0(?:[.,]00)?\D*$/.test(x.price));
  const hasFree = zeroTier ||
    /\bfree (?:\w+ )?(?:forever|plan|tier|version)\b|\$0\b|\bfree to (?:use|download|play)\b|\b(?:100%|completely|totally) free\b/.test(t);
  // "Start free" / "free trial" is a funnel cue, not a pricing model on its own.
  const usage = /\bpay[- ]as[- ]you[- ]go\b|\bper (?:request|call|token|gb|api call|1,?000)\b|\busage[- ]based\b|\bmetered\b/.test(t);
  const oneTime = /\bone[- ]time (?:payment|purchase|fee)\b|\blifetime (?:access|deal|license)\b|\bpay once\b/.test(t) ||
    tiers.some((x) => x.period === "one-time");
  const recurring = (shop ? /\bsubscription\b|\b(?:deliver(?:ed|y|s)|ship(?:s|ped)|renews?|charged) (?:every month|monthly|weekly|annually)\b|\bbilled (?:monthly|yearly|annually)\b/ : /\b(?:per|a|\/)\s?(?:month|mo|year|yr)\b|\bmonthly\b|\bannually\b|\bsubscription\b|\bbilled (?:monthly|yearly|annually)\b/).test(t) ||
    tiers.some((x) => x.period === "month" || x.period === "year");
  const enterprise = /\bcontact (?:sales|us for pricing)\b|\bcustom pricing\b|\brequest a (?:quote|demo)\b/.test(t);
  const paid = tiers.some((x) => !/^\D*0(?:[.,]00)?\D*$/.test(x.price));

  if (hasFree && (recurring || paid)) return "freemium";
  if (usage) return "usage";
  if (oneTime) return "one-time";
  if (recurring) return "subscription";
  if (hasFree && !paid) return "free";
  if (enterprise) return "enterprise";
  return "unknown";
}

/**
 * Use cases from a shop's product cards. Retail sites rarely say "built for X"; they label
 * every card with what it is for ("Women – Everyday running, stable ride"). A phrase that
 * names an activity and recurs on two or more cards is a real use case of the range.
 * The gender or age label in front is dropped: it is a catalogue section, not an audience.
 */
const CARD_LABEL = /^(?:(?:men|women|unisex|kids|boys|girls|adults?)(?:['\u2019]s)?\s*[–—-]\s*)?(.+)$/i;
const ACTIVITY = /\b(\w+ing|runs?|workouts?|hikes?|rides?|sports?|commutes?|trips?|travel|gym|yoga|tennis|golf|outdoors?)\b/i;
const NOT_AN_ACTIVITY =
  /\b(wicking|cushion\w*|breathab\w*|support|stretch|lightweight|lining|padding|pockets?|brief|shipping|clothing|everything|nothing|something|spring|ring|king|ride|thing|string|morning|evening|sterling|lightning|engineering|marketing|billing|pricing|accounting|banking|hosting|building|wedding|bedding|flooring|roofing|plumbing|packaging|listing|setting|booking|ceiling|pudding|stuffing|saving|savings|financing|offering|pending|matching)\b/i;

export function findCatalogUses(text: string): string[] {
  const counts = new Map<string, { label: string; n: number }>();
  for (const line of text.split("\n")) {
    if (wordCount(line) > 12 || !line.includes(",") && !/[–—-]\s/.test(line)) continue;
    const body = CARD_LABEL.exec(line.trim())?.[1] ?? "";
    const parts = body.split(/\s*,\s*/).map((p) => clean(p)).filter(Boolean);
    if (parts.length < 1 || parts.some((p) => wordCount(p) > 4)) continue;
    for (const part of parts) {
      if (!ACTIVITY.test(part) || NOT_AN_ACTIVITY.test(part)) continue;
      const key = oneName(part);
      const label = key.charAt(0).toUpperCase() + key.slice(1);
      const c = counts.get(key) ?? { label, n: 0 };
      c.n += 1;
      counts.set(key, c);
    }
  }
  return [...counts.values()].filter((c) => c.n >= 2).sort((a, b) => b.n - a.n).map((c) => c.label);
}

// ---------- platforms, competitors, social proof ----------

const PLATFORMS: [RegExp, string][] = [
  [/\biOS\b|\biPhone\b|\bApp Store\b/, "iOS"],
  [/\bAndroid\b|\bGoogle Play\b/, "Android"],
  [/\bmacOS\b|\bMac app\b|\bfor Mac\b/, "macOS"],
  [/\bWindows\b/, "Windows"],
  [/\bLinux\b/, "Linux"],
  [/\bChrome extension\b|\bbrowser extension\b|\bChrome Web Store\b/i, "Browser extension"],
  [/\bweb app\b|\bin your browser\b|\bbrowser-based\b/i, "Web"],
  [/\bAPI\b|\bSDK\b/, "API/SDK"],
  [/\bSlack\b/, "Slack"],
  [/\bShopify\b/, "Shopify"],
  [/\bApple Watch\b|\bWear OS\b/, "Wearable"],
  [/\badd to (?:cart|bag|basket)\b/i, "Online store"],
  [/\bin[- ]store\b|\bretail locations?\b/i, "Physical retail"],
];

export function findPlatforms(text: string): string[] {
  return PLATFORMS.filter(([re]) => re.test(text)).map(([, name]) => name);
}

// Keyword is case-insensitive; the captured names must be Capitalised (brand names).
const COMPETITOR_RE =
  /\b(?:[Aa]lternatives? to|[Vv]s\.?|[Vv]ersus|[Cc]ompared (?:to|with)|[Uu]nlike|[Ss]witch(?:ing)? from|[Rr]eplaces?|[Mm]igrat(?:e|ing) from)\s+((?:[A-Z][\w.&'-]*(?:\s+[A-Z][\w.&'-]*){0,2})(?:(?:,\s*|\s+(?:or|and)\s+)[A-Z][\w.&'-]*(?:\s+[A-Z][\w.&'-]*){0,2})*)/g;
const NOT_A_BRAND = /^(The|Other|Traditional|Legacy|Spreadsheets?|Excel sheets|Manual|Old|Your|Our|We|You|It|This|That)$/i;

export function findCompetitors(text: string): string[] {
  const out: string[] = [];
  for (const m of text.matchAll(COMPETITOR_RE)) {
    for (const part of (m[1] ?? "").split(/,\s*|\s+(?:or|and)\s+/)) {
      const name = clean(part.split("\n")[0]!).replace(/\.$/, "");
      const before = text.slice(Math.max(0, m.index - 60), m.index).split(/[.!?\n]/).pop()!;
      // "Does Thermapen NANO replace Thermapen ONE?" and "for Baking vs BBQ" compare a brand's own things.
      const question = /^\s*(?:does|do|is|will|can|which|should|how)\b/i.test(before);
      const compares = question || /^(?:compared|vs?\b|versus)/i.test(m[0]);
      if (compares && before.split(/\s+/).includes(name.split(" ")[0]!)) continue;
      if (question && /^v/i.test(m[0]) && /\bfor \w+\s*$/.test(before)) continue;
      if (/^(?:cheaper|other|regular|standard|ordinary|conventional|typical)\b/i.test(name)) continue;
      if (name.length > 1 && !NOT_A_BRAND.test(name) && !/\.\s/.test(name)) out.push(name);
    }
  }
  return out;
}

const SOCIAL_RE =
  /\b(trusted by|used by (?!your\b|our\b|this\b)|loved by|join(?:ed)?\s+[\d,.]+[km+]*|\d[\d,.]*[km+]*\s+(?:users|customers|teams|downloads|reviews)|rated\s+[\d.]+|[\d.]+\s*(?:\/\s*5|stars?)|as seen (?:in|on)|featured (?:in|on))\b/i;

/** Consent and privacy wording that slips past the HTML stripping (text documents, inline banners). */
// "cookies" alone is not a consent banner: a bakery's reviews talk about cookies too.
const CONSENT_RE = /\b((?:we|this (?:site|website)|our (?:site|website|partners)) uses? cookies|(?:accept|reject|allow|manage|necessary|essential) (?:all )?cookies|cookies? (?:policy|settings|preferences|notice)|consent|privacy (?:policy|settings|choices)|opt[- ]out|personali[sz]ed ads|third[- ]party partners|profile of your interests)\b/i;

export function findSocialProof(text: string): string[] {
  return sentences(text).filter((s) => SOCIAL_RE.test(s) && !/^(?:trusted|used|loved) by (?:(?:\w+ ){0,3}at|(?:(?:the best|top|leading|great) )?(?:teams|companies|people|customers|users))$/i.test(s) && !CONSENT_RE.test(s) && wordCount(s) <= 25);
}

// ---------- brand voice and category ----------

const VOICE_LEXICON: Record<string, RegExp> = {
  playful: /\b(fun|playful|delight\w*|joy\w*|magic(?:al)?|whimsical|cute|silly|yay|🎉|✨)\b/gi,
  friendly: /\b(friendly|welcom\w*|hey|hi there|together|community|we'?re here)\b/gi,
  simple: /\b(simple|easy|effortless|no[- ]code|one[- ]click|intuitive|clutter[- ]free)\b/gi,
  bold: /\b(bold|powerful|supercharge\w*|unleash|blazing|ultimate|revolutionary|game[- ]chang\w*)\b/gi,
  premium: /\b(premium|luxury|crafted|artisan\w*|exclusive|elegant|refined)\b/gi,
  calm: /\b(calm|mindful\w*|peace\w*|gentle|relax\w*|balance[d]?|wellbeing|well-being)\b/gi,
  trustworthy: /\b(secure|security|privacy|private|trusted|reliable|compliant|SOC ?2|GDPR|HIPAA|encrypted)\b/gi,
  technical: /\b(API|SDK|CLI|latency|throughput|open[- ]source|self[- ]host\w*|kubernetes|webhook\w*)\b/g,
  professional: /\b(enterprise|workflow\w*|ROI|productivity|scal(?:e|able)|stakeholders?|compliance)\b/gi,
  eco: /\b(sustainab\w*|eco[- ]friendly|carbon|recycl\w*|planet|organic|plant[- ]based)\b/gi,
};

/** Voice adjectives that appear at least twice (or once in the hero copy). */
export function findBrandVoice(text: string, hero = ""): string[] {
  const out: [string, number][] = [];
  for (const [voice, re] of Object.entries(VOICE_LEXICON)) {
    const n = (text.match(re)?.length ?? 0) + 2 * (hero.match(re)?.length ?? 0);
    if (n >= 2) out.push([voice, n]);
  }
  return out.sort((a, b) => b[1] - a[1]).slice(0, 4).map(([v]) => v);
}

const CATEGORY_LEXICON: Record<string, RegExp> = {
  "developer tools": /\b(developers?|API|SDK|CLI|code|deploy\w*|debug\w*|git(?:hub)?|devops|repos?)\b/gi,
  "productivity & collaboration": /\b(productivity|tasks?|projects?|notes?|calendar|workflow\w*|collaborat\w*|docs|meetings?)\b/gi,
  "finance & fintech": /\b(budget\w*|invest\w*|bank\w*|payments?|invoic\w*|expenses?|tax(?:es)?|savings?|crypto|accounting)\b/gi,
  "health & fitness": /\b(health\w*|fitness|workouts?|sleep|nutrition|diet|wellness|meditat\w*|therapy|symptoms?)\b/gi,
  education: /\b(learn\w*|courses?|students?|teachers?|lessons?|classroom|tutor\w*|study|quiz\w*)\b/gi,
  "e-commerce & retail": /\b(shop\w*|store|cart|checkout|orders?|products?|retail|merchants?|inventory)\b/gi,
  "marketing & sales": /\b(marketing|campaigns?|leads?|SEO|ads|conversion\w*|CRM|outreach|newsletter\w*|sales)\b/gi,
  "design & creative": /\b(design\w*|creative|photos?|video\w*|editing|templates?|illustrat\w*|brand(?:ing)?)\b/gi,
  "communication & social": /\b(chat|messag\w*|social|friends|community|share|posts?|followers?)\b/gi,
  "security & privacy": /\b(security|secure|privacy|password\w*|encrypt\w*|threats?|compliance|vpn)\b/gi,
  gaming: /\b(games?|gaming|players?|levels?|multiplayer|quests?)\b/gi,
  "food & drink": /\b(recipes?|meals?|cook\w*|restaurants?|food|coffee|kitchen|grocer\w*)\b/gi,
  "travel & hospitality": /\b(travel\w*|trips?|flights?|hotels?|bookings?|destinations?|itinerar\w*)\b/gi,
  "AI & data": /\b(AI|machine learning|LLMs?|models?|data|analytics|dashboards?|insights?)\b/g,
  "home & lifestyle": /\b(home|family|pets?|garden\w*|furniture|cleaning|baby|parent\w*)\b/gi,
};

/** Best-matching category, or undefined when no category clearly wins. */
export function inferCategory(text: string): { category: string; score: number } | undefined {
  const words = Math.max(1, wordCount(text));
  const scores = Object.entries(CATEGORY_LEXICON)
    .map(([cat, re]) => [cat, text.match(re)?.length ?? 0] as const)
    .sort((a, b) => b[1] - a[1]);
  const [top, second] = scores;
  if (!top || top[1] < 3) return undefined;
  // Require a clear lead so a generic page doesn't get a confident label.
  if (second && top[1] < second[1] * 1.3) return undefined;
  return { category: top[0], score: Math.min(1, top[1] / Math.max(5, words / 60)) };
}
