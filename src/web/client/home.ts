import type { PersonaVersion } from "../../persona/schema.js";
import type { CheckReport } from "../../preflight/index.js";
import type { CheckResult, Library, Status } from "../api.js";
import { api, follow } from "./api.js";
import { still } from "./avatar.js";
import { alert, day, field, h, plural, say, usd } from "./dom.js";
import type { Page } from "./main.js";

/** Kept between visits to the page, so looking at a persona does not lose a check. */
const form = { url: "", facts: new Map<string, string>(), files: [] as File[], count: 3, request: "" };
let checked: CheckResult | null = null;

/** What to ask for when a preflight check finds too little, as metadata keys the intake knows. */
const ASK: Record<string, { label: string; hint: string; lines?: boolean }> = {
  name: { label: "Product name", hint: "" },
  description: { label: "What it is", hint: "One or two sentences." },
  category: { label: "Kind of product", hint: "For example: running shoes, accounting software." },
  audience: { label: "Who buys it", hint: "One group per line.", lines: true },
  features: { label: "What it does", hint: "At least three features, one per line.", lines: true },
  useCases: { label: "What people use it for", hint: "One per line.", lines: true },
  problems: { label: "Problems it solves", hint: "One per line.", lines: true },
  benefits: { label: "What the buyer gains", hint: "One per line.", lines: true },
  pricing: { label: "Price", hint: "For example: $12 a month. Without one, every budget stays unknown." },
  competitors: { label: "What they would use instead", hint: "One per line.", lines: true },
  socialProof: { label: "Reviews or ratings", hint: "One per line.", lines: true },
  platforms: { label: "Where they buy or use it", hint: "One per line.", lines: true },
  brandVoice: { label: "How the brand sounds", hint: "For example: playful, direct." },
  brandColors: { label: "Brand colours", hint: "Hex codes, such as #1f7a5c, one per line.", lines: true },
  customerEvidence: {
    label: "What real customers do",
    hint: "Typical order, how often they buy, what they switched from. One note per line. This is the best evidence for spending. It goes to the model, so leave out names.",
    lines: true,
  },
};
const FILLS: Record<string, string[]> = {
  "who-its-for": ["audience"], "what-it-is": ["name", "description", "category"], features: ["features"], "use-cases": ["useCases"],
  problems: ["problems"], pricing: ["pricing"], value: ["benefits"], alternatives: ["competitors"], trust: ["socialProof"],
  channels: ["platforms"], "brand-style": ["brandVoice", "brandColors"], category: ["category"], palette: ["brandColors"], context: ["useCases", "platforms"],
};

export const home: Page = async (alive) => {
  const [library, status] = await Promise.all([api.library(), api.status()]);
  const result = h("div", { class: "result" });
  const show = () => result.replaceChildren(...(checked ? [checkView(checked, status, check)] : []));

  const button = h("button", { class: "primary" }, "Check page");
  const url = h("input", { type: "text", inputmode: "url", autocomplete: "url", placeholder: "yourproduct.com", "aria-label": "Product page address", oninput: () => (form.url = url.value) });
  url.value = form.url;

  async function check() {
    button.disabled = true;
    button.textContent = "Checking…";
    const progress = h("p", { class: "progress", role: "status" }, "Reading the page");
    result.replaceChildren(progress);
    try {
      const files = await Promise.all(form.files.map(async (f) => ({ name: f.name, base64: await base64(f) })));
      const facts = Object.fromEntries([...form.facts].filter(([, v]) => v.trim()).map(([k, v]) => [k, ASK[k]?.lines ? v.split("\n").map((x) => x.trim()).filter(Boolean) : v.trim()]));
      const job = await follow(await api.check({ urls: form.url.trim() ? [form.url] : [], facts, files }), alive, (j) => {
        const last = j.steps.at(-1);
        if (last?.step === "reading" && last.browser) progress.textContent = "The page says little on its own. Opening it in a browser";
      });
      if (!job) return;
      if (job.state === "failed") throw new Error(job.error);
      checked = job.state === "checked" ? job.check : null;
      show();
      say(checked?.report.ready ? "There is enough to make personas." : "There is not enough to make personas yet.");
    } catch (e) {
      checked = null;
      result.replaceChildren(alert(e instanceof Error ? e.message : String(e)));
    } finally {
      button.disabled = false;
      button.textContent = "Check page";
    }
  }

  show();
  return h(
    "div",
    {},
    h(
      "section",
      { class: "ask" },
      h("h1", {}, "Who would buy this?"),
      h("p", { class: "lede" }, "Give a product page. You get a set of contrasting personas, each with its interests, buying beliefs and a clay avatar. Checking the page is free."),
      h("form", { class: "urlform", onsubmit: (e: Event) => (e.preventDefault(), void check()) }, url, button, extras()),
      result,
    ),
    library.running.map((j) => h("p", { class: "running" }, h("a", { href: `#/run/${j.id}` }, j.kind === "revise" ? "A revision is under way" : `${plural(j.of, "persona")} under way`))),
    shelf(library),
  );
};

/** Documents and facts the page does not carry. Open from the start when something is already in them. */
function extras(): HTMLElement {
  const names = h("p", { class: "hint", role: "status" });
  const list = () => (names.textContent = form.files.map((f) => f.name).join(", "));
  const files = h("input", { type: "file", accept: ".pdf,.md,.txt,.html,.htm,.json", onchange: () => ((form.files = [...files.files!]), list()) });
  files.multiple = true;
  list();
  return h(
    "details",
    { class: "extras", open: form.files.length > 0 || !!form.facts.get("customerEvidence") },
    h("summary", {}, "Add documents or customer notes"),
    field("Documents", "PDF, Markdown, text, HTML or JSON. They are kept with the personas so a later revision can read them again.", files),
    names,
    factField("customerEvidence"),
  );
}

function factField(key: string): HTMLElement {
  const a = ASK[key]!;
  const control = a.lines ? h("textarea", { rows: 3 }) : h("input", { type: "text" });
  control.value = form.facts.get(key) ?? "";
  control.oninput = () => void form.facts.set(key, control.value);
  return field(a.label, a.hint || null, control);
}

function checkView(c: CheckResult, status: Status, recheck: () => Promise<void>): HTMLElement {
  const { report } = c;
  const byId = new Map<string, CheckReport>();
  for (const o of report.outputs) for (const k of o.checks) if (!byId.has(k.id)) byId.set(k.id, k);
  const checks = [...byId.values()];
  const gaps = checks.filter((k) => !k.met).sort((a, b) => Number(b.required) - Number(a.required));
  // A fact typed in earlier keeps its field, so it can be corrected.
  const keys = [...new Set([...gaps.flatMap((k) => FILLS[k.id] ?? []), ...form.facts.keys()])].filter((k) => k !== "customerEvidence" && ASK[k]);
  const words = c.sources.map((s) => `${s.origin} (${plural(s.words, "word")})`);

  return h(
    "div",
    { class: "check" },
    h("h2", {}, report.ready ? `There is enough about ${c.product ?? "this product"} to make personas` : "Not enough to go on yet"),
    !report.ready && h("p", {}, "Nothing has been spent. Fill in the missing facts below, then check again."),
    report.ready && makeForm(c, status),
    h(
      "div",
      { class: "found" },
      gaps.length < checks.length && h("section", {}, h("h3", {}, "What it found"), h("dl", {}, checks.filter((k) => k.met).map((k) => h("div", {}, h("dt", {}, k.label), h("dd", {}, k.found))))),
      keys.length > 0 &&
        h(
          "form",
          { onsubmit: (e: Event) => (e.preventDefault(), void recheck()) },
          h("h3", {}, report.ready ? "What would sharpen it" : "What is missing"),
          gaps.some((k) => k.required) && h("p", { class: "needed" }, `Needed: ${gaps.filter((k) => k.required).map((k) => k.label.toLowerCase()).join(", ")}.`),
          keys.map(factField),
          h("button", {}, "Check again"),
        ),
    ),
    h("details", {}, h("summary", {}, `Read ${plural(c.sources.length, "source")}`), h("ul", {}, words.map((w) => h("li", {}, w)), report.warnings.map((w) => h("li", { class: "warn" }, w)))),
  );
}

/** The only place on this page that spends money, so it says how much. */
function makeForm(c: CheckResult, status: Status): HTMLElement {
  const count = h("select", {}, [1, 2, 3, 4, 5, 6].map((n) => h("option", { value: String(n) }, n)));
  count.value = String(form.count);
  const request = h("input", { type: "text", placeholder: "They now sell to agencies" });
  request.value = form.request;
  request.oninput = () => (form.request = request.value);
  const button = h("button", { class: "primary" });
  const cost = h("p", { class: "hint" });
  const problem = h("div");
  const label = () => {
    button.textContent = `Make ${plural(form.count, "persona")}`;
    const calls = form.count === 1 ? 1 : form.count + 1;
    cost.textContent = costLine(calls, status);
  };
  count.onchange = () => ((form.count = Number(count.value)), label());
  label();
  if (!status.model) button.disabled = true;
  return h(
    "form",
    {
      class: "make",
      onsubmit: async (e: Event) => {
        e.preventDefault();
        button.disabled = true;
        problem.replaceChildren();
        try {
          const job = await api.run({ checkId: c.checkId, count: form.count, ...(form.request.trim() ? { request: form.request.trim() } : {}) });
          location.hash = `#/run/${job.id}`;
        } catch (err) {
          button.disabled = false;
          problem.replaceChildren(alert(err instanceof Error ? err.message : String(err)));
        }
      },
    },
    field("How many", null, count),
    field("Anything to steer them by (optional)", null, request),
    button,
    cost,
    problem,
  );
}

export function costLine(calls: number, status: Status): string {
  if (!status.model) return "No API key is set. Add OPENCODE_API_KEY to .env, then restart the server.";
  const range = `Takes ${calls} to ${calls * 2} model calls`;
  return status.costPerCall === null ? `${range}, paid from your opencode account.` : `${range}, about ${usd(calls * status.costPerCall)} at list price going by your saved runs.`;
}

/** Saved personas, one lineup per set, newest first. */
function shelf(library: Library): HTMLElement {
  const sets = new Map<string, PersonaVersion[]>();
  const when = new Map<string, string>();
  for (const p of library.personas) {
    const key = p.latest.set?.setId ?? p.latest.personaId;
    sets.set(key, [...(sets.get(key) ?? []), p.latest]);
    if (!when.has(key)) when.set(key, p.firstCreatedAt);
  }
  return h(
    "section",
    { class: "shelf" },
    h("h2", {}, "Saved personas"),
    !sets.size && h("p", {}, "None yet. Check a product page above to make the first set."),
    library.unreadable.length > 0 && alert(`Could not read: ${library.unreadable.join(", ")}`),
    [...sets].map(([key, people]) => {
      people.sort((a, b) => (a.set?.index ?? 0) - (b.set?.index ?? 0));
      const product = people[0]!.product.name ?? "Unnamed product";
      const inSet = !!people[0]!.set;
      return h(
        "article",
        {},
        h("h3", {}, inSet ? h("a", { href: `#/set/${key}` }, `${product}, ${plural(people.length, "persona")}`) : product, h("small", {}, day(when.get(key)!))),
        h(
          "ul",
          { class: "lineup" },
          people.map((v) => h("li", {}, h("a", { href: `#/persona/${v.personaId}` }, still(v), h("strong", {}, v.persona.name), h("span", {}, v.persona.archetype)))),
        ),
      );
    }),
  );
}

async function base64(f: File): Promise<string> {
  const url = await new Promise<string>((ok, fail) => {
    const r = new FileReader();
    r.onload = () => ok(r.result as string);
    r.onerror = () => fail(new Error(`Could not read ${f.name}.`));
    r.readAsDataURL(f);
  });
  return url.slice(url.indexOf(",") + 1);
}
