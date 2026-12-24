import { findPlans, type Plan } from "./plans.js";
import { all, attr, first, nextOf, pad, parseHtml, removeAll, textOf, type Document, type Element } from "./dom.js";

const NOISE = "script,style,noscript,template,svg,iframe,canvas";
/**
 * Consent banners (OneTrust, Cookiebot, TrustArc, Didomi, Usercentrics and generic
 * cookie-banner/consent ids and classes) are chrome too: their text is about tracking, not
 * the product. Matched narrowly, so a bakery's "cookie" product cards survive.
 */
const CONSENT =
  "#onetrust-consent-sdk,#onetrust-banner-sdk,#CybotCookiebotDialog,#truste-consent-track,#didomi-host,#usercentrics-root," +
  "[id*=cookie-banner i],[class*=cookie-banner i],[id*=cookie-consent i],[class*=cookie-consent i],[class*=cookieconsent i]," +
  "[id*=consent-banner i],[class*=consent-banner i],[role=dialog][aria-label*=cookie i],[role=dialog][aria-label*=consent i]";
// A page that marks its own <body> while the banner shows ("cookie-consent-active") is not a banner.
const CHROME = `nav,footer,header nav,[role=navigation],[aria-hidden=true],${CONSENT.split(",").map((s) => `${s}:not(html):not(body)`).join()}`;

const BLOCKS =
  "address,article,aside,blockquote,br,dd,div,dl,dt,figcaption,figure,footer,form,h1,h2,h3,h4,h5,h6,header,hr,li,main,ol,p,pre,section,summary,table,td,th,tr,ul";

/**
 * Visible text of a page, one block per line, nav/footer chrome removed.
 * Every text node is kept (including text sitting directly in a <div>);
 * block elements only decide where the line breaks go.
 */
export function htmlToText(html: string): string {
  const doc = parseHtml(html);
  removeAll(NOISE, doc);
  removeAll(CHROME, doc);
  for (const el of all(BLOCKS, doc)) pad(el, "\n");
  splitChips(doc);
  const raw = textOf(first("body", doc) ?? doc);
  return dedupeLines(raw.split(/\n+/).map(clean).filter(Boolean)).join("\n");
}

/**
 * Tags drawn as separate chips but written with nothing between them
 * (`<span>Walking</span><span>Commuting</span>`) each get their own line. It takes three
 * in a row that read as separate labels, so a word styled in two halves stays whole.
 */
function splitChips(doc: Document) {
  for (const el of all("span+span+span,a+a+a,button+button+button,label+label+label", doc)) {
    const row = [el];
    for (let p = el.prev; p && "name" in p && p.name === el.name && row.length < 3; p = p.prev) row.unshift(p as Element);
    if (row.length < 3) continue;
    if (row.every((chip) => /^[A-Z0-9][^]{2,}$/.test(clean(textOf(chip))))) for (const chip of row) pad(chip, "\n");
  }
}

export interface Section {
  heading: string;
  level: number;
  /** Short items under this heading: list items, sub-headings, card titles. */
  items: string[];
  /** Paragraph text under this heading. */
  paragraphs: string[];
}

export interface HtmlSignals {
  title?: string;
  metaDescription?: string;
  ogTitle?: string;
  ogDescription?: string;
  ogSiteName?: string;
  themeColor?: string;
  h1?: string;
  heroText?: string;
  jsonLd: Record<string, unknown>[];
  sections: Section[];
  quotes: string[];
  cssColors: string[];
  plans: Plan[];
}

export function extractHtmlSignals(html: string): HtmlSignals {
  const doc = parseHtml(html);
  const meta = (sel: string) => clean(attr(first(sel, doc), "content") ?? "") || undefined;

  const jsonLd: Record<string, unknown>[] = [];
  for (const el of all('script[type="application/ld+json"]', doc)) {
    try {
      const parsed = JSON.parse(textOf(el));
      const items = Array.isArray(parsed) ? parsed : parsed["@graph"] ? parsed["@graph"] : [parsed];
      for (const it of items) if (it && typeof it === "object") jsonLd.push(it);
    } catch {
      /* ignore malformed JSON-LD */
    }
  }

  const cssColors = collectCssColors(doc);
  const themeColor = meta('meta[name="theme-color"]');

  removeAll(NOISE, doc);
  removeAll(CHROME, doc);

  const h1El = first("h1", doc);
  const h1 = clean(textOf(h1El)) || undefined;
  let heroText: string | undefined;
  if (h1El) {
    const near = textOf(nextOf(h1El, "p")) || textOf(first("p", h1El.parent as Element));
    heroText = clean(near) || undefined;
  }

  const { plans, items: planItems } = findPlans(doc);

  // Walk headings in document order and attach following content to each.
  const sections: Section[] = [];
  let current: Section | undefined;
  for (const el of all("h1,h2,h3,h4,p,li,dt", doc)) {
    const tag = el.name;
    const t = clean(textOf(el));
    if (!t || planItems.has(t)) continue;
    if (/^h[1-4]$/.test(tag)) {
      const level = Number(tag[1]);
      if (level <= 2 || !current) {
        current = { heading: t, level, items: [], paragraphs: [] };
        sections.push(current);
      } else {
        current.items.push(t); // h3/h4 inside a section reads like a card title
      }
    } else if (current) {
      if ((tag === "li" || tag === "dt") && wordCount(t) <= 30) current.items.push(t);
      else if (tag === "p") current.paragraphs.push(t);
    }
  }

  const quotes: string[] = [];
  for (const el of all('blockquote, [class*="testimonial"] p, [class*="review"] p, [class*="quote"] p', doc)) {
    const t = clean(textOf(el));
    if (t && wordCount(t) >= 5 && wordCount(t) <= 80) quotes.push(t);
  }

  return {
    title: clean(textOf(first("title", doc))) || undefined,
    metaDescription: meta('meta[name="description"]'),
    ogTitle: meta('meta[property="og:title"]'),
    ogDescription: meta('meta[property="og:description"]'),
    ogSiteName: meta('meta[property="og:site_name"]'),
    themeColor,
    h1,
    heroText,
    jsonLd,
    sections,
    quotes: dedupeLines(quotes),
    cssColors,
    plans,
  };
}

const HEX = /#(?:[0-9a-f]{6}|[0-9a-f]{3})\b/gi;
const NEUTRAL = /^#(?:fff(?:fff)?|000(?:000)?|([0-9a-f])\1\1|([0-9a-f]{2})\2\2)$/i;

/** Most-used non-grey hex colours in inline <style> and style="" attributes. */
function collectCssColors(doc: Document): string[] {
  const counts = new Map<string, number>();
  const css = [all("style", doc).map(textOf).join(""), ...all("[style]", doc).map((el) => attr(el, "style") ?? "")].join("\n");
  for (const m of css.matchAll(HEX)) {
    let c = m[0].toLowerCase();
    if (c.length === 4) c = `#${c[1]}${c[1]}${c[2]}${c[2]}${c[3]}${c[3]}`;
    if (NEUTRAL.test(c) || isGreyish(c)) continue;
    counts.set(c, (counts.get(c) ?? 0) + 1);
  }
  return [...counts.entries()]
    .sort((a, b) => b[1] - a[1])
    .slice(0, 5)
    .map(([c]) => c);
}

/** Greys, near-whites (page backgrounds) and near-blacks (body text) aren't brand colours. */
function isGreyish(hex: string): boolean {
  const n = [1, 3, 5].map((i) => parseInt(hex.slice(i, i + 2), 16));
  const max = Math.max(...n);
  const min = Math.min(...n);
  const lightness = (max + min) / 2 / 255;
  return max - min < 16 || lightness > 0.93 || lightness < 0.08;
}

export function clean(s: string): string {
  return s.replace(/\s+/g, " ").trim();
}

function dedupeLines(lines: string[]): string[] {
  const seen = new Set<string>();
  return lines.filter((l) => {
    const k = l.toLowerCase();
    if (seen.has(k)) return false;
    seen.add(k);
    return true;
  });
}

export function wordCount(s: string): number {
  return s.split(/\s+/).filter(Boolean).length;
}
