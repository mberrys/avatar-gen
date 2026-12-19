import { readFileSync } from "node:fs";
import { join } from "node:path";
import type { FetchLike } from "../src/intake/url.js";

export const fixture = (name: string) => join(import.meta.dirname, "fixtures", name);
const read = (name: string) => readFileSync(fixture(name), "utf8");

/** Fake site: maps URLs to fixture files and records every request. */
export function fakeSite(pages: Record<string, string>) {
  const calls: string[] = [];
  const fetchImpl: FetchLike = async (url) => {
    calls.push(url);
    const file = pages[url];
    if (!file) return new Response("not found", { status: 404, headers: { "content-type": "text/html" } });
    const res = new Response(read(file), { status: 200, headers: { "content-type": "text/html; charset=utf-8" } });
    Object.defineProperty(res, "url", { value: url });
    return res;
  };
  return { fetchImpl, calls };
}

export const pebbleSite = () =>
  fakeSite({
    "https://pebbleplan.test/": "landing.html",
    "https://pebbleplan.test/pricing": "pricing.html",
    "https://pebbleplan.test/about": "about.html",
  });
