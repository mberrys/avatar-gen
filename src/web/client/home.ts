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
  socialProof: { label: "Reviews and ratings", hint: "One per line.", lines: true },
  platforms: { label: "Where they buy or use it", hint: "One per line.", lines: true },
  brandVoice: { label: "How the brand sounds", hint: "For example: playful, direct." },
  brandColors: { label: "Brand colours", hint: "Hex codes, such as #1f7a5c, one per line.", lines: true },
  customerEvidence: {
    label: "What real customers do",
    hint: "Typical order, how often they buy, what they switched from. One note per line. This is the best evidence for spending. It goes to the model, so leave out names.",
    lines: true,
  },
};
/** The fields that answer each check of src/preflight/requirements.ts. */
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
  // The browser's own line beside the button is hidden in style.css: it forgets the files when the page
  // is left and names only one. This line is the one place the names show.
  const names = h("p", { class: "hint", role: "status" });
  const list = () => (names.textContent = form.files.length ? `Chosen: ${form.files.map((f) => f.name).join(", ")}` : "No files chosen.");
  const files = h("input", { type: "file", id: "documents", "aria-describedby": "documents-hint", accept: ".pdf,.md,.txt,.html,.htm,.json", onchange: () => ((form.files = [...files.files!]), list()) });
  files.multiple = true;
  list();
  return h(
    "details",
    { class: "extras", open: form.files.length > 0 || !!form.facts.get("customerEvidence") },
    h("summary", {}, "Add documents or customer notes"),
    h(
      "div",
      { class: "field" },
      h("label", { for: "documents" }, "Documents"),
      h("p", { class: "hint", id: "documents-hint" }, "PDF, Markdown, text, HTML or JSON. They are kept with the personas so a later revision can read them again."),
      h("div", { class: "picker" }, files, names),
    ),
    factField("customerEvidence"),
  );
}

function factField(key: string, needed = false): HTMLElement {
  const a = ASK[key]!;
  const control = a.lines ? h("textarea", { rows: 3 }) : h("input", { type: "text" });
  control.value = form.facts.get(key) ?? "";
  control.oninput = () => void form.facts.set(key, control.value);
  const f = field(a.label, a.hint || null, control);
  if (needed) f.querySelector("label")!.append(" ", h("span", { class: "must" }, "Needed"));
  return f;
}

function checkView(c: CheckResult, status: Status, recheck: () => Promise<void>): HTMLElement {
  const { report } = c;
  const byId = new Map<string, CheckReport>();
  for (const o of report.outputs) for (const k of o.checks) if (!byId.has(k.id)) byId.set(k.id, k);
  const checks = [...byId.values()];
  const gaps = checks.filter((k) => !k.met);
  const typed = (k: string) => !!form.facts.get(k)?.trim();
  const fields = (list: CheckReport[]) => [...new Set(list.flatMap((k) => FILLS[k.id] ?? []))].filter((k) => ASK[k]);
  // The name is known when the check could read one, and the kind of product alone never unblocks a run.
  const needed = fields(gaps.filter((k) => k.required)).filter((k) => k !== "category" && !(k === "name" && c.product));
  // A fact typed in earlier keeps its field in view, so it can be corrected.
  const kept = [...form.facts.keys()].filter((k) => k !== "customerEvidence" && ASK[k] && typed(k) && !needed.includes(k));
  const more = fields(gaps).filter((k) => !needed.includes(k) && !kept.includes(k));
  const words = c.sources.map((s) => `${s.origin} (${plural(s.words, "word")})`);
  const again = () => h("button", {}, "Check again");

  return h(
    "div",
    { class: "check" },
    h("h2", {}, report.ready ? `There is enough about ${c.product ?? "this product"} to make personas` : "Not enough to go on yet"),
    !report.ready && h("p", {}, needed.length ? "Nothing has been spent. Fill in what is needed below, then check again." : "Nothing has been spent. What was read says too little about the product. Add more below, then check again."),
    report.ready && makeForm(c, status),
    h(
      "div",
      { class: "found" },
      gaps.length < checks.length && h("section", {}, h("h3", {}, "What it found"), h("dl", {}, checks.filter((k) => k.met).map((k) => h("div", {}, h("dt", {}, k.label), h("dd", {}, k.found))))),
      needed.length + kept.length + more.length > 0 &&
        h(
          "form",
          { onsubmit: (e: Event) => (e.preventDefault(), void recheck()) },
          needed.length > 0 && [h("h3", {}, "Needed"), needed.map((k) => factField(k, true))],
          kept.length > 0 && [h("h3", {}, "What you added"), kept.map((k) => factField(k))],
          needed.length + kept.length > 0 && again(),
          // Closed, so the few fields that unblock a run are not lost among a dozen that only sharpen it.
          more.length > 0 && h("details", { class: "more", open: !report.ready && !needed.length }, h("summary", {}, needed.length + kept.length ? "More that would sharpen it" : "Add facts that would sharpen it"), more.map((k) => factField(k)), again()),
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
  // With no key the reason stands beside the button, in ink: small grey text under a greyed button was missed.
  const cost = h("p", { class: status.model ? "hint" : "nokey" });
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
    status.model ? [button, cost] : h("div", { class: "go" }, button, cost),
    problem,
  );
}

export function costLine(calls: number, status: Status): string {
  if (!status.model) return "This needs an API key, and none is set. Add OPENCODE_API_KEY to the .env file, then start the server again.";
  const range = `Takes ${calls} to ${calls * 2} model calls`;
  return status.costPerCall === null ? `${range}, paid from your opencode account.` : `${range}, about ${usd(calls * status.costPerCall)} at list price going by your saved runs.`;
}

const time = (iso: string) => new Date(iso).toLocaleTimeString(undefined, { hour: "numeric", minute: "2-digit" });

/** Saved personas: one heading per product, and under it one lineup per set, newest first. */
function shelf(library: Library): HTMLElement {
  // The library comes newest first, and a Map keeps that order for products and for their sets.
  const products = new Map<string, { name: string; sets: Map<string, { when: string; people: PersonaVersion[] }> }>();
  for (const p of library.personas) {
    const name = p.latest.product.name?.trim() || "Unnamed product";
    const product = products.get(name.toLowerCase()) ?? { name, sets: new Map() };
    products.set(name.toLowerCase(), product);
    const key = p.latest.set?.setId ?? p.latest.personaId;
    const set = product.sets.get(key) ?? { when: p.firstCreatedAt, people: [] };
    product.sets.set(key, set);
    set.people.push(p.latest);
  }
  return h(
    "section",
    { class: "shelf" },
    h("h2", {}, "Saved personas"),
    !products.size && h("p", {}, "None yet. Check a product page above to make the first set."),
    library.unreadable.length > 0 && alert(`Could not read: ${library.unreadable.join(", ")}`),
    [...products.values()].map((product) =>
      h(
        "article",
        {},
        h("h3", {}, product.name),
        [...product.sets].map(([key, { when, people }]) => {
          people.sort((a, b) => (a.set?.index ?? 0) - (b.set?.index ?? 0));
          // Two sets of one product made on one day differ by the hour, and by what they were steered by.
          const title = `${plural(people.length, "persona")}, ${day(when)} at ${time(when)}`;
          // A first version carries the request its set was made with; a later one carries its revision's.
          const steer = people.find((v) => v.parentVersion === null && v.request)?.request;
          return h(
            "div",
            { class: "saved" },
            h("h4", {}, people[0]!.set ? h("a", { href: `#/set/${key}` }, title) : title),
            steer && h("p", { class: "steer" }, "Steered by: ", steer),
            h(
              "ul",
              { class: "lineup" },
              people.map((v) => h("li", {}, h("a", { href: `#/persona/${v.personaId}` }, still(v), h("strong", {}, v.persona.name), h("span", {}, v.persona.archetype)))),
            ),
          );
        }),
      ),
    ),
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
