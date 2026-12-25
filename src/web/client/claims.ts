import type { Provenance } from "../../persona/schema.js";
import { ABSENT, usual, type Row, type Section } from "../../report/model.js";
import { h } from "./dom.js";
import { forces, graphic, mark } from "./graphics.js";

/** The label opens the evidence behind the claim. Rows that only add detail to a claim have none. */
export function backing(r: Row, quiet = false): HTMLElement | null {
  if (!r.claim) return null;
  if (!r.evidence?.length) return mark(r.provenance, quiet);
  return h("details", { class: "evidence" }, h("summary", {}, mark(r.provenance, quiet)), h("ul", {}, r.evidence.map((e) => h("li", {}, e.replace(/^\s*cell\s*:\s*/i, "Planned for this set: ")))));
}

/** A choice that is the whole value is not written out beside itself. */
export const value = (r: Row): HTMLElement | null => (r.graphic?.kind === "choice" && r.text.startsWith(r.graphic.main) ? null : h("p", { class: "value" }, r.text));

const heading = (s: Section, most: ReturnType<typeof usual>) => [
  h("h2", {}, s.title),
  s.note && !s.absent && h("p", { class: "note" }, s.note),
  most && h("p", { class: "mostly" }, mark(most.provenance), most.n === most.of ? ` All ${most.of} claims here.` : ` ${most.n} of the ${most.of} claims here. The others say what they are.`),
];

export function section(s: Section): HTMLElement {
  const most = usual(s);
  return h(
    "section",
    { id: s.id, class: "sheet", tabindex: "-1" },
    heading(s, most),
    s.absent ? h("p", { class: "absent" }, ABSENT) : s.id === "glance" ? glance(s.rows) : s.id === "forces" ? forces(s.rows) : table(s.rows, most?.provenance),
    s.unknown.length > 0 && h("p", { class: "unknowns" }, `Not known from the inputs: ${s.unknown.join(", ")}.`),
  );
}

const glance = (rows: Row[]) =>
  h("div", { class: "glance" }, rows.map((r) => h("div", {}, h("h3", {}, r.label), value(r), r.graphic && graphic(r.graphic), backing(r), r.detail && h("details", { class: "why" }, h("summary", {}, "Why"), h("p", { class: "note" }, r.detail)))));

/** One grid for every section: what it is, what it says, its graphic, what backs it. */
function table(rows: Row[], most?: Provenance): HTMLElement {
  const cells = (r: Row) => cellsOf(r, most);
  if (rows.every((r) => !r.label)) return h("ul", { class: "rows" }, rows.map((r) => h("li", {}, cells(r))));
  const out: HTMLElement[] = [];
  for (let i = 0; i < rows.length; ) {
    const r = rows[i]!;
    const from = i++;
    while (r.list && rows[i]?.list === r.list) i++;
    const items = rows.slice(from, i);
    // Plain list items are one row of bullets. Items with a label or graphic of their own keep a row each.
    const plain = r.list && items.every((x) => !x.graphic && !x.provenance && !x.detail);
    if (r.group && r.group !== rows[from - 1]?.group) out.push(h("div", { class: "group" }, h("dt", {}, r.group)));
    if (plain) out.push(h("div", {}, h("dt", {}, r.label), h("dd", {}, h("div", { class: "said" }, h("ul", { class: "bullets" }, items.map((x) => h("li", {}, x.text)))), h("div"), h("div", {}, backing(r, r.provenance === most)))));
    else items.forEach((x, n) => out.push(h("div", { class: n ? "more" : "" }, h("dt", { class: n ? "sr" : "" }, x.label), h("dd", {}, cells(x)))));
  }
  return h("dl", { class: "rows labelled" }, out);
}

const cellsOf = (r: Row, most?: Provenance) => [
  h("div", { class: "said" }, h("p", {}, r.text), r.detail && h("p", { class: "detail" }, r.detail)),
  h("div", { class: "drawn" }, r.graphic && graphic(r.graphic)),
  h("div", {}, backing(r, !!most && r.provenance === most)),
];
