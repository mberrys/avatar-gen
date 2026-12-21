import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { createServer, type Server } from "node:http";
import type { AddressInfo } from "node:net";
import { intakeUrl } from "../src/intake/url.js";

// Real headless Chromium against two local hosts (127.0.0.1 = the site, localhost = off-site).
describe("render mode crawl scope", () => {
  let site: Server;
  let other: Server;
  let otherHits = 0;
  const base = () => `http://127.0.0.1:${(site.address() as AddressInfo).port}`;

  beforeAll(async () => {
    other = createServer((_q, r) => {
      otherHits++;
      r.writeHead(302, { location: `${base()}/real` }).end();
    });
    site = createServer((q, r) => {
      const otherUrl = `http://localhost:${(other.address() as AddressInfo).port}`;
      if (q.url === "/pricing") return void r.writeHead(302, { location: `${otherUrl}/bounce` }).end();
      if (q.url === "/features") return void r.writeHead(301, { location: "/features-v2" }).end();
      r.writeHead(200, { "content-type": "text/html" });
      if (q.url === "/poll") return void setTimeout(() => r.end("{}"), 400);
      if (q.url === "/busy") {
        // A shop-like page: script renders the content, then keeps the network busy forever.
        return void r.end(
          `<div id="app"></div><script>document.getElementById("app").innerHTML = "<h1>Trail shoes</h1><p>Grippy outsole for wet rock.</p>";
           setInterval(() => fetch("/poll"), 300);</script>`,
        );
      }
      if (q.url === "/") return void r.end('<h1>Home</h1><a href="/pricing">Pricing</a><a href="/features">Features</a>');
      r.end(`<h1>Page ${q.url}</h1><p>Plans from $9/month.</p>`);
    });
    await Promise.all([new Promise<void>((ok) => site.listen(0, "127.0.0.1", ok)), new Promise<void>((ok) => other.listen(0, "127.0.0.1", ok))]);
  });
  afterAll(() => {
    site.close();
    other.close();
  });

  it("blocks an off-site redirect hop before Chromium requests it, and still follows same-site redirects", async () => {
    const docs = await intakeUrl(`${base()}/`, { render: true, timeoutMs: 15000 });
    const pricing = docs.find((d) => d.origin.includes("/pricing"));
    const features = docs.find((d) => d.origin.endsWith("/features-v2"));
    expect(otherHits).toBe(0);
    expect(pricing?.text).toBe("");
    expect(pricing?.warnings[0]).toMatch(/redirected off-site to http:\/\/localhost:\d+\/bounce/);
    expect(features?.text).toContain("$9/month");
  }, 60000);

  it("reads a page whose network never goes quiet instead of timing out", async () => {
    const started = Date.now();
    const [doc] = await intakeUrl(`${base()}/busy`, { render: true, timeoutMs: 15000, maxExtraPages: 0 });
    expect(doc?.warnings.join(" ")).not.toMatch(/timeout|Timeout/);
    expect(doc?.text).toContain("Grippy outsole for wet rock.");
    expect(Date.now() - started).toBeLessThan(14000);
  }, 60000);
});
