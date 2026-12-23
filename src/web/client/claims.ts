import type { Provenance } from "../../persona/schema.js";
import { PROVENANCE_WORDS, type Row, type Section } from "../fields.js";
import { h } from "./dom.js";

/** How well a claim is backed: the fuller the dot, the firmer the ground. Always with the word. */
export const mark = (p: Provenance) => h("span", { class: `mark ${p}` }, PROVENANCE_WORDS[p].word);

export const legend = (counts: { provenance: Provenance; n: number }[]) =>
  h("ul", { class: "legend" }, counts.map(({ provenance, n }) => h("li", {}, mark(provenance), ` ${n}`, h("small", {}, PROVENANCE_WORDS[provenance].meaning))));

export const strength = (n: number) => h("span", { class: "strength", role: "img", "aria-label": `Strength ${n} of 5`, title: `Strength ${n} of 5` }, [1, 2, 3, 4, 5].map((i) => h("i", { class: i <= n ? "on" : "" })));

/** The label opens the evidence behind the claim. */
export function backing(r: Row): HTMLElement | null {
  if (!r.provenance) return null;
  if (!r.evidence?.length) return mark(r.provenance);
  return h("details", { class: "evidence" }, h("summary", {}, mark(r.provenance)), h("ul", {}, r.evidence.map((e) => h("li", {}, e.replace(/^\s*cell\s*:\s*/i, "Planned for this set: ")))));
}

export function section(s: Section): HTMLElement {
  const listed = s.rows.every((r) => !r.label);
  const line = (r: Row) => [h("div", { class: "said" }, h("p", {}, r.text), r.detail && h("p", { class: "detail" }, r.detail), r.level && strength(r.level)), backing(r)];
  return h(
    "section",
    { id: s.id, class: "sheet" },
    h("h2", {}, s.title),
    s.note && h("p", { class: "note" }, s.note),
    listed
      ? h("ul", { class: "rows" }, s.rows.map((r) => h("li", {}, line(r))))
      : h(
          "dl",
          { class: "rows labelled" },
          s.rows.map((r, i) => {
            const first = r.label !== s.rows[i - 1]?.label;
            return h("div", { class: first ? "" : "more" }, h("dt", { class: first ? "" : "sr" }, r.label), h("dd", {}, line(r)));
          }),
        ),
  );
}
