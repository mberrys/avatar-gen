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

export async function intakeUrl(url: string, opts: UrlIntakeOptions = {}): Promise<SourceDoc[]> {
  const first = { ...(await fetchPage(url, opts)), primary: true };
  const docs: SourceDoc[] = [first];
  const max = opts.maxExtraPages ?? 4;
  if (max > 0 && first.html) {
    const read = (l: string) =>
      fetchPage(l, { ...opts, sameHostAs: new URL(first.origin).host }).catch(
        (e: unknown): SourceDoc => ({
          id: `url:${l}`,
          kind: "url",
          origin: l,
          text: "",
          warnings: [`could not fetch ${l}: ${errMsg(e)}`],
        }),
      );
    const shelfUrl = shopShelf(first.html, first.origin);
    let shelf = shelfUrl ? await read(shelfUrl) : undefined;
    let range = shelf?.html ? productPages(shelf.html, shelf.origin) : [];
    if (shelfUrl && shelf?.html !== undefined && range.length < 2) {
      // Listings sometimes answer before their products have loaded.
      const again = await read(shelfUrl);
      const found = again.html ? productPages(again.html, again.origin) : [];
      if (found.length > range.length) [shelf, range] = [again, found];
    }
    const links = range.length >= 2 ? range : discoverSubpages(first.html, first.origin).filter((l) => l !== shelfUrl);
    // A shelf that failed or came back empty gives the reader nothing, so it takes no page's place.
    docs.push(...(await Promise.all(links.slice(0, shelf?.text.trim() ? max - 1 : max).map(read))));
    // Last, so that the shelf's menus never crowd out what the product pages say.
    if (shelf) docs.push(shelf);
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

/** Same-site links in page order, without the page itself, the home page and files. */
function siteLinks(html: string, baseUrl: URL): { url: URL; label: string }[] {
  const out: { url: URL; label: string }[] = [];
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
    if (/quick-?view|gift-?cards?\b|donation|\/(?:account|login|sign-?in|cart|checkout|wishlist)(?:\/|$)/i.test(u.pathname)) continue;
    if (/\.(png|jpe?g|gif|svg|pdf|zip|mp4|webp)$/i.test(u.pathname)) continue;
    out.push({ url: u, label: textOf(el) });
  }
  return out;
}

const LISTING = /^(?:\/[a-z]{2}(?:[-_][a-z]{2})?)?\/(?:shop|collections?|categor(?:y|ies)|catalog(?:ue)?)(?:\/|$)/i;
const PRODUCT = /\/products?\/(?!(?:categor(?:y|ies)|collections?)(?:\/|$))([^/]+)/i;
const productName = (u: URL) => (/gift/i.test(u.pathname) ? undefined : PRODUCT.exec(u.pathname)?.[1]);
const depth = (u: URL) => u.pathname.split("/").filter(Boolean).length;

/**
 * The page listing a shop's range, when `html` is a shop's front page: its best sellers, or
 * else its broadest shelf. A front page features other products on every visit, so reading
 * those gives the same shop different facts each time.
 */
export function shopShelf(html: string, base: string): string | undefined {
  const baseUrl = new URL(base);
  if (depth(baseUrl) > 1) return undefined;
  const links = siteLinks(html, baseUrl).map((l) => l.url);
  const shelves = links.filter((u) => LISTING.test(u.pathname) && !PRODUCT.test(u.pathname)).sort((a, b) => depth(a) - depth(b));
  const products = new Set(links.map(productName).filter(Boolean));
  const bestSellers = shelves.find((u) => /best-?sell/i.test(u.pathname));
  // A front page may show no products at all (on.com, December 2026), but a best-seller shelf still says it is a shop.
  if (new Set(shelves.map(String)).size < 2 || (products.size < 3 && !bestSellers)) return undefined;
  const plain = shelves.filter((u) => !/classics|last-season|sale|outlet|clearance|gift|accessor|limited|marketplace|\bnew\b|kids/i.test(u.pathname));
  return (bestSellers ?? plain[0] ?? shelves[0])!.toString();
}

/** One page per product on a shelf, in its order; colours and men's or women's cuts count once. */
export function productPages(html: string, base: string): string[] {
  const pages = new Map<string, string>();
  for (const { url } of siteLinks(html, new URL(base))) {
    const name = productName(url)
      ?.replace(/-(?=[a-z]*\d)[a-z\d]{5,}$/i, "") // a stock code
      .replace(/-(?:w|m|u|womens?|mens?|unisex)(?:-.*)?$|^(?:womens?|mens?)-/gi, "");
    if (name && !pages.has(name)) pages.set(name, url.toString());
  }
  return [...pages.values()];
}

export function discoverSubpages(html: string, base: string): string[] {
  const baseUrl = new URL(base);
  const scored = new Map<string, number>();
  for (const { url: u, label } of siteLinks(html, baseUrl)) {
    // On a deep product page (e.g. /features/copilot), stay under that path so we
    // don't read sibling products; site-wide pricing/about pages are still allowed.
    const scope = baseUrl.pathname.replace(/\/+$/, "");
    const siteWide = /^\/(?:[a-z]{2}(?:-[a-z]{2})?\/)?(?:pricing|plans|about)(?:\/|$)/i.test(u.pathname);
    if (scope.split("/").length > 2 && !u.pathname.startsWith(scope + "/") && !siteWide) continue;
    const hay = `${u.pathname} ${label}`;
    let score = 0;
    for (const [re, s] of SUBPAGE_PATTERNS) if (re.test(hay)) score = Math.max(score, s);
    if (score > 0) {
      const key = u.toString();
      scored.set(key, Math.max(scored.get(key) ?? 0, score));
    }
  }
  return [...scored.entries()].sort((a, b) => b[1] - a[1]).map(([u]) => u);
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
