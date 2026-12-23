import { createRequire } from "node:module";
import type { SourceDoc } from "../types.js";
import { all, attr, parseHtml, textOf } from "../extract/dom.js";
import { htmlToText } from "../extract/html.js";

export type FetchLike = (input: string, init?: RequestInit) => Promise<Response>;

export interface UrlIntakeOptions {
  fetchImpl?: FetchLike;
  /** Follow up to this many same-site links that look like pricing/features/about pages. */
  maxExtraPages?: number;
  timeoutMs?: number;
  maxBytes?: number;
  /** Render with headless Chromium (Playwright) for client-rendered sites. */
  render?: boolean;
  /** For crawled subpages: reject a page that redirects to another host. */
  sameHostAs?: string;
}

const USER_AGENT = "avatar-gen-preflight/0.1 (+internal product persona tool)";

/** Same-site pages worth reading for persona facts, best first. */
const SUBPAGE_PATTERNS: [RegExp, number][] = [
  [/pric|plans?\b/i, 5],
  [/feature|product|how-it-works|tour/i, 4],
  [/about|story|mission/i, 3],
  [/customer|case-stud|testimonial|use-case|solution|who-it|for-/i, 3],
];

/**
 * A shop's home page features a few products and changes them on every visit, so product
 * pages alone give different facts each time. Its listings stay put, and their cards say
 * what each product is for.
 */
const LOCALE = "(?:/[a-z]{2}(?:[-_][a-z]{2})?)?";
const LISTING = new RegExp(`^${LOCALE}/(?:shop|collections?|categor(?:y|ies)|catalog(?:ue)?)(?:/|$)`, "i");
const PRODUCT = /\/products?\/[^/]+/i;
/** Shelves that say little about who the range is for. */
const SIDE_SHELF = /classics|last-season|sale|outlet|clearance|gift|accessor|limited|new-arrivals|\bnew\b|kids|index|guide|finder|-x-/i;
const BEST_SELLERS = /best-?sell/i;
const ABOUT = /\/(?:about|our-story|mission)[^/]*\/?$/i;

/** What to read first on a shop: its broadest shelves, who it is, then one product. */
function shopPages(paths: string[]): string[] {
  const listings = paths.filter((p) => LISTING.test(p));
  const products = paths.filter((p) => PRODUCT.test(p) && !LISTING.test(p) && !/gift/i.test(p));
  if (listings.length < 2 || products.length < 3) return [];
  const depth = (p: string) => p.split("/").filter(Boolean).length;
  const broadest = (ps: string[]) => ps.sort((a, b) => depth(a) - depth(b));
  const best = broadest(listings.filter((p) => BEST_SELLERS.test(p))).slice(0, 1);
  const rest = broadest(listings.filter((p) => !BEST_SELLERS.test(p) && !SIDE_SHELF.test(p)));
  const shelves = [...best, ...rest].slice(0, 2);
  return [...paths.filter((p) => PLANS.test(p)).slice(0, 1), ...shelves, ...paths.filter((p) => ABOUT.test(p)).slice(0, 1), products[0]!];
}
const PLANS = new RegExp(`^${LOCALE}/(?:pricing|plans)/?$`, "i");

export async function intakeUrl(url: string, opts: UrlIntakeOptions = {}): Promise<SourceDoc[]> {
  const first = { ...(await fetchPage(url, opts)), primary: true };
  const docs: SourceDoc[] = [first];
  const max = opts.maxExtraPages ?? 4;
  if (max > 0 && first.html) {
    const links = discoverSubpages(first.html, first.origin).slice(0, max);
    const extra = await Promise.all(
      links.map((l) =>
        fetchPage(l, { ...opts, sameHostAs: new URL(first.origin).host }).catch(
          (e: unknown): SourceDoc => ({
            id: `url:${l}`,
            kind: "url",
            origin: l,
            text: "",
            warnings: [`could not fetch ${l}: ${errMsg(e)}`],
          }),
        ),
      ),
    );
    docs.push(...extra);
  }
  return docs;
}

export async function fetchPage(url: string, opts: UrlIntakeOptions = {}): Promise<SourceDoc> {
  const parsed = new URL(url);
  if (!/^https?:$/.test(parsed.protocol)) throw new Error(`only http(s) URLs are supported: ${url}`);

  let html: string;
  let finalUrl = url;
  if (opts.render) {
    ({ html, finalUrl } = await renderWithPlaywright(url, opts.timeoutMs ?? 20000, opts.sameHostAs));
  } else {
    const f = opts.fetchImpl ?? (globalThis.fetch as FetchLike);
    const ctrl = new AbortController();
    const t = setTimeout(() => ctrl.abort(), opts.timeoutMs ?? 15000);
    // The deadline covers the whole exchange, body included, not just the headers.
    try {
      const res = await fetchFollowing(f, url, ctrl.signal, opts.sameHostAs);
      if (!res.ok) throw new Error(`HTTP ${res.status} for ${url}`);
      const type = res.headers.get("content-type") ?? "";
      if (type && !/html|xml|text\/plain/i.test(type)) throw new Error(`not an HTML page (${type}): ${url}`);
      finalUrl = res.url || url;
      html = await readCapped(res, opts.maxBytes ?? 3_000_000);
    } finally {
      clearTimeout(t);
    }
  }
  if (opts.sameHostAs && new URL(finalUrl).host !== opts.sameHostAs) {
    throw new Error(`${url} redirected off-site to ${finalUrl}; skipped`);
  }

  const text = htmlToText(html);
  const warnings: string[] = [];
  const words = countWords(text);
  if (words < 120 && opts.render) {
    warnings.push(`${url} has only ${words} words of text even when rendered; add a docs page or metadata`);
  } else if (words < 120 && looksClientRendered(html)) {
    warnings.push(
      `${url} returned only ${words} words of text and looks client-rendered; re-run with --render to load it in a headless browser`,
    );
  }
  return { id: `url:${finalUrl}`, kind: "url", origin: finalUrl, html, text, warnings };
}

export function discoverSubpages(html: string, base: string): string[] {
  const baseUrl = new URL(base);
  const scored = new Map<string, number>();
  const paths = new Set<string>();
  for (const el of all("a[href]", parseHtml(html))) {
    const href = attr(el, "href") ?? "";
    let u: URL;
    try {
      u = new URL(href, baseUrl);
    } catch {
      continue;
    }
    if (u.host !== baseUrl.host || !/^https?:$/.test(u.protocol)) continue;
    u.hash = "";
    u.search = "";
    if (u.pathname === baseUrl.pathname || u.pathname === "/") continue;
    // On a deep product page (e.g. /features/copilot), stay under that path so we
    // don't read sibling products; site-wide pricing/about pages are still allowed.
    const scope = baseUrl.pathname.replace(/\/+$/, "");
    const siteWide = /^\/(?:[a-z]{2}(?:-[a-z]{2})?\/)?(?:pricing|plans|about)(?:\/|$)/i.test(u.pathname);
    if (scope.split("/").length > 2 && !u.pathname.startsWith(scope + "/") && !siteWide) continue;
    if (/\.(png|jpe?g|gif|svg|pdf|zip|mp4|webp)$/i.test(u.pathname)) continue;
    paths.add(u.pathname);
    const hay = `${u.pathname} ${textOf(el)}`;
    let score = 0;
    for (const [re, s] of SUBPAGE_PATTERNS) if (re.test(hay)) score = Math.max(score, s);
    if (score > 0) {
      const key = u.toString();
      scored.set(key, Math.max(scored.get(key) ?? 0, score));
    }
  }
  const first = shopPages([...paths]).map((p) => new URL(p, baseUrl.origin).toString());
  return [...new Set([...first, ...[...scored.entries()].sort((a, b) => b[1] - a[1]).map(([u]) => u)])];
}

function looksClientRendered(html: string): boolean {
  return /<div[^>]+id=["'](root|app|__next|__nuxt)["']/i.test(html) || (html.match(/<script/gi)?.length ?? 0) > 5;
}

async function readCapped(res: Response, max: number): Promise<string> {
  if (!res.body) return await res.text();
  const reader = res.body.getReader();
  const chunks: Uint8Array[] = [];
  let total = 0;
  for (;;) {
    const { done, value } = await reader.read();
    if (done) break;
    total += value.byteLength;
    if (total > max) {
      await reader.cancel();
      break;
    }
    chunks.push(value);
  }
  return Buffer.concat(chunks).toString("utf8");
}

const MAX_REDIRECTS = 5;

/**
 * GET with redirects. For crawled subpages (sameHostAs set) every hop is
 * checked before it is followed, so a subpage can't bounce through another
 * host, even one that redirects back. The landing page follows redirects freely.
 */
async function fetchFollowing(f: FetchLike, url: string, signal: AbortSignal, sameHostAs?: string): Promise<Response> {
  const init = { headers: { "user-agent": USER_AGENT, accept: "text/html,application/xhtml+xml" }, signal };
  if (!sameHostAs) return f(url, { ...init, redirect: "follow" });
  let current = url;
  for (let hop = 0; hop <= MAX_REDIRECTS; hop++) {
    const res = await f(current, { ...init, redirect: "manual" });
    const location = res.status >= 300 && res.status < 400 ? res.headers.get("location") : null;
    if (!location) {
      if (!res.url) Object.defineProperty(res, "url", { value: current });
      return res;
    }
    await res.body?.cancel();
    const next = new URL(location, current);
    if (next.host !== sameHostAs) throw new Error(`${url} redirected off-site to ${next.href}; skipped`);
    current = next.href;
  }
  throw new Error(`${url}: more than ${MAX_REDIRECTS} redirects`);
}

/** How long render mode waits for the network to go quiet before reading the page anyway. */
export const RENDER_SETTLE_MS = 5000;

async function renderWithPlaywright(url: string, timeoutMs: number, sameHostAs?: string): Promise<{ html: string; finalUrl: string }> {
  let pw: { chromium: { launch: (o?: object) => Promise<any> } };
  try {
    pw = (await import("playwright" as string)) as typeof pw;
  } catch {
    try {
      // CommonJS resolution also honours NODE_PATH (globally installed Playwright).
      pw = createRequire(import.meta.url)("playwright") as typeof pw;
    } catch {
      throw new Error("--render needs Playwright: npm i -D playwright && npx playwright install chromium");
    }
  }
  const browser = await pw.chromium.launch();
  try {
    const page = await browser.newPage({ userAgent: USER_AGENT });
    let offSite: string | undefined;
    if (sameHostAs) {
      // Chromium follows HTTP redirects inside the network stack, past page.route.
      // So fetch each main-frame navigation ourselves without following redirects,
      // refuse an off-site Location before any request goes there, and hand the
      // browser the 3xx to follow, which comes back through this handler.
      await page.route("**/*", async (route: any) => {
        const req = route.request();
        if (!req.isNavigationRequest() || req.frame() !== page.mainFrame()) return route.continue();
        if (new URL(req.url()).host !== sameHostAs) return route.abort("blockedbyclient");
        const resp = await route.fetch({ maxRedirects: 0 });
        const location = resp.status() >= 300 && resp.status() < 400 ? resp.headers()["location"] : undefined;
        if (location && new URL(location, req.url()).host !== sameHostAs) {
          offSite = new URL(location, req.url()).href;
          return route.abort("blockedbyclient");
        }
        return route.fulfill({ response: resp });
      });
    }
    let res: any;
    try {
      // Shop sites keep analytics and chat sockets busy, so "networkidle" may never come.
      // Wait for the document, then give scripts a bounded moment to render.
      res = await page.goto(url, { waitUntil: "domcontentloaded", timeout: timeoutMs });
      await page.waitForLoadState("networkidle", { timeout: Math.min(RENDER_SETTLE_MS, timeoutMs) }).catch(() => {});
    } catch (e) {
      if (offSite) throw new Error(`${url} redirected off-site to ${offSite}; skipped`);
      throw e;
    }
    // goto() resolves on 404/500 too; treat those like the fetch path does.
    if (res && !res.ok()) throw new Error(`HTTP ${res.status()} for ${url}`);
    return { html: (await page.content()) as string, finalUrl: page.url() as string };
  } finally {
    await browser.close();
  }
}

export function countWords(text: string): number {
  return text.split(/\s+/).filter((w) => /[a-z0-9]/i.test(w)).length;
}

function errMsg(e: unknown): string {
  return e instanceof Error ? e.message : String(e);
}
