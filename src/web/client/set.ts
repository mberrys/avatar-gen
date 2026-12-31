import { ABSENT, SET_ROWS, personaSections, type Row, type SectionId } from "../../report/model.js";
import { api } from "./api.js";
import { stage } from "./avatar.js";
import { backing, value } from "./claims.js";
import { day, h, plural } from "./dom.js";
import { graphic, mark } from "./graphics.js";
import type { Page } from "./main.js";
import { shareButton } from "./share.js";

/** One row of one persona: the value, its graphic, what backs it. The same three as on its own page. Short values stand out; sentences read as text. */
/** The label is its dot alone here: the key above the table gives the words once, and the evidence still opens from it. */
const item = (r: Row, short: boolean) => [short ? value(r) : h("p", {}, r.text), r.graphic && graphic(r.graphic), r.provenance && backing(r, true)];

/** Under this width five columns are too narrow to read, so two stand side by side and the reader picks which. */
const NARROW = "(max-width: 760px)";

/** A set side by side: the avatars in one lineup, and under each what sets it apart. */
export const set: Page = async (_alive, setId) => {
  const library = await api.library();
  const people = library.personas.filter((p) => p.latest.set?.setId === setId).map((p) => p.latest).sort((a, b) => a.set!.index - b.set!.index);
  const first = people[0];
  if (!first) throw new Error("There is no such set.");
  const planned = first.set!.of;
  const rest = library.unfinished.find((u) => u.setId === setId);
  const reports = people.map((v) => personaSections(v.persona));
  const n = people.length;
  const across = (cls: string, scope: string, ...content: (HTMLElement | string | false | undefined)[]) => h("tr", { class: cls }, h("th", { colspan: String(n), "data-across": n, scope }, h("span", {}, content)));
  const cell = (sections: typeof reports[number], want: (typeof SET_ROWS)[number]) => {
    const s = sections.find((x) => x.id === want.section)!;
    if (s.absent) return h("p", { class: "note" }, ABSENT);
    const all = s.rows.filter((r) => (want.list ? r.list === want.list : want.keys!.includes(r.key)));
    if (!all.length) return h("p", { class: "note" }, want.section === "forces" ? "Nothing on the page" : "Unknown");
    const shown = all.slice(0, want.max);
    const rest = all.length - shown.length;
    // A list with no labels says so once, as on the persona page.
    const bare = shown[0]!.claim && !shown.some((r) => r.provenance);
    return h("div", {}, h("ul", { class: "cells" }, shown.map((r) => h("li", {}, item(r, want.section === "glance" || want.section === "personality")))), bare && backing(shown[0]!), want.max !== undefined && rest > 0 && h("p", { class: "note" }, `and ${rest} more`));
  };
  /** What one persona says in one row, as text: two personas with the same text say the same thing. */
  const said = (sections: typeof reports[number], want: (typeof SET_ROWS)[number]) => {
    const s = sections.find((x) => x.id === want.section)!;
    if (s.absent) return ABSENT;
    const all = s.rows.filter((r) => (want.list ? r.list === want.list : want.keys!.includes(r.key))).slice(0, want.max);
    return { text: all.length ? all.map((r) => r.text).join(", ") : "Unknown", drawn: JSON.stringify(all.map((r) => r.graphic)) };
  };
  const told = SET_ROWS.map((want) => reports.map((r) => said(r, want)));
  // Two say the same when the words and what is drawn beside them both match.
  const says = told.map((row) => row.map((c) => (typeof c === "string" ? c : c.text + c.drawn)));
  const words = told.map((row) => row.map((c) => (typeof c === "string" ? c : c.text)));
  let last: SectionId | undefined;
  const body = SET_ROWS.flatMap((want, k) => {
    const s = reports[0]!.find((x) => x.id === want.section)!;
    const note = reports.map((r) => r.find((x) => x.id === want.section)!.note).find(Boolean);
    // Real headings, so a screen reader can jump from section to section of a long table.
    const head = want.section === last ? [] : [across(`section of-${want.section}`, "rowgroup", h("strong", { role: "heading", "aria-level": "2" }, s.title), note && h("small", {}, note))];
    last = want.section;
    const label = across("label", "rowgroup", want.label);
    label.dataset.row = String(k);
    return [...head, label, h("tr", { "data-row": k }, reports.map((r, i) => h("td", { "data-col": i }, cell(r, want))))];
  });
  // Which personas are side by side. All of them where they fit; on a narrow screen the two picked last.
  const narrow = matchMedia(NARROW);
  let shown = people.map((_, i) => i);
  const picks = people.map((v, i) =>
    h("button", { type: "button", onclick: () => {
      if (shown.includes(i)) { if (shown.length > 1) shown = shown.filter((x) => x !== i); }
      else shown = [...shown, i].slice(narrow.matches ? -2 : 0);
      apply();
    } }, v.persona.name));
  // Rows where everyone on screen says the same thing teach nothing side by side, so they are named once above the table.
  let differing = n > 1;
  const only = h("button", { type: "button", onclick: () => ((differing = !differing), apply()) }, "Only what differs");
  const shared = h("div", { class: "shared", "aria-live": "polite" });
  const picker = h("div", { class: "picker app-only", role: "group", "aria-label": "Personas to compare" }, h("span", {}, "Compare"), picks);
  const table = h(
    "table",
    {},
    h(
      "thead",
      {},
      h("tr", { class: "faces" }, people.map((v, i) => h("td", { "data-col": i }, stage(v)))),
      // Its own row, so the names can stay in view while the avatars scroll away.
      h("tr", { class: "names" }, people.map((v, i) => h("th", { scope: "col", "data-col": i }, h("a", { href: `#/persona/${v.personaId}` }, v.persona.name), h("span", {}, v.persona.archetype), v.version > 1 && h("small", {}, `Version ${v.version}`)))),
    ),
    h("tbody", {}, body),
  );
  const page = h(
    "div",
    { class: "set report" },
    h("h1", {}, `${first.product.name ?? "This product"}: ${plural(n, "buyer")}${n > 1 ? " compared" : ""}`),
    h("p", { class: "lede" }, `AI-generated hypotheses from ${day(first.createdAt)}${n > 1 ? ", planned to differ from each other" : ""}. Check them with real customers before acting on them.`),
    h("div", { class: "actions app-only" }, shareButton(`${first.set!.setId}-side-by-side`), h("a", { href: "#/graphics" }, "How to read a report")),
    n < planned &&
      h("p", { class: "old" }, `This set was planned for ${planned}. ${n} of them ${n === 1 ? "was" : "were"} made. `, rest && h("a", { href: `#/run/${rest.jobId}` }, "Make the rest")),
    h("p", { class: "legend" }, h("strong", {}, "What backs each claim"), (["stated", "inferred", "category-norm", "hypothesis"] as const).map((p) => mark(p)), h("span", {}, "Press a dot for its evidence.")),
    n > 1 && picker,
    n > 1 && h("div", { class: "picker app-only" }, only),
    n > 1 && shared,
    h("div", { class: "scroller" }, table),
  );
  function apply() {
    page.style.setProperty("--n", String(shown.length));
    picks.forEach((b, i) => b.setAttribute("aria-pressed", String(shown.includes(i))));
    page.querySelectorAll<HTMLElement>("[data-col]").forEach((c) => (c.hidden = !shown.includes(Number(c.dataset.col))));
    page.querySelectorAll<HTMLTableCellElement>("[data-across]").forEach((c) => (c.colSpan = shown.length));
    const same = says.map((row) => shown.length > 1 && shown.every((i) => row[i] === row[shown[0]!]));
    only.setAttribute("aria-pressed", String(differing));
    page.querySelectorAll<HTMLElement>("[data-row]").forEach((r) => (r.hidden = differing && same[Number(r.dataset.row)]!));
    // In a row of short values, what most of them share steps back, so the one who differs stands out.
    page.querySelectorAll<HTMLElement>("tr[data-row] > td").forEach((c) => {
      const k = Number(c.parentElement!.dataset.row), row = says[k]!, i = Number(c.dataset.col);
      const short = SET_ROWS[k]!.section === "glance" || SET_ROWS[k]!.section === "personality";
      c.classList.toggle("common", differing && short && !same[k] && shown.filter((j) => row[j] === row[i]).length * 2 > shown.length);
    });
    // A section with nothing left to show goes with its rows.
    for (const id of new Set(SET_ROWS.map((w) => w.section))) {
      const head = page.querySelector<HTMLElement>(`.of-${id}`);
      if (head) head.hidden = differing && SET_ROWS.every((w, k) => w.section !== id || same[k]);
    }
    const agreed = SET_ROWS.flatMap((w, k) => (same[k] ? [{ label: w.section === "glance" ? w.label : `${reports[0]!.find((x) => x.id === w.section)!.title}, ${w.label.toLowerCase()}`, text: words[k]![shown[0]!]! }] : []));
    const who = shown.length === n ? (n === 2 ? "both" : `all ${n}`) : shown.length === 2 ? "these two" : `these ${shown.length}`;
    shared.hidden = !differing;
    shared.replaceChildren(
      ...(agreed.length
        ? [h("p", {}, h("strong", {}, `The same for ${who}`), " and left out of the table below."), h("ul", {}, agreed.map((a) => h("li", {}, h("span", {}, a.label), " ", h("strong", {}, a.text))))]
        : [h("p", {}, `Nothing is the same for ${who}: every row below differs.`)]),
    );
  }
  const fit = () => {
    shown = narrow.matches ? shown.slice(0, 2) : people.map((_, i) => i);
    picker.hidden = !narrow.matches;
    apply();
  };
  // Paper has room for everyone, whatever the screen showed.
  let before: number[] | null = null;
  const all = () => ((before = shown), (shown = people.map((_, i) => i)), apply());
  const back = () => before && ((shown = before), (before = null), apply());
  // A page that has left the screen takes its listeners along the next time one of them is called.
  const live = (run: () => unknown) => () => (shownOnce && !page.isConnected ? gone() : run());
  let shownOnce = false;
  const onFit = live(fit), onAll = live(all), onBack = live(back);
  const gone = () => (narrow.removeEventListener("change", onFit), removeEventListener("beforeprint", onAll), removeEventListener("afterprint", onBack));
  narrow.addEventListener("change", onFit);
  addEventListener("beforeprint", onAll);
  addEventListener("afterprint", onBack);
  queueMicrotask(() => requestAnimationFrame(() => (shownOnce = true)));
  fit();
  return page;
};
