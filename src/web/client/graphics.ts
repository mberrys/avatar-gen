import type { Provenance } from "../../persona/schema.js";
import { FORCES, NOTHING_ON_PAGE, NO_LABEL, PROVENANCE_WORDS, type Backing, type Graphic, type Row } from "../../report/model.js";
import { h } from "./dom.js";

/**
 * The seven graphics of a report. Each is drawn here once and the kind of value picks it,
 * so the same value looks the same in every report. The word stands beside every
 * graphic but the level, whose bars can be counted, and screen readers get it in words too. #/graphics shows every state.
 */

const drawn = (cls: string, label: string, ...children: Parameters<typeof h>[2][]) => h("span", { class: `graphic ${cls}`, role: "img", "aria-label": label }, children);
const ends = ([low, high]: [string, string]) => h("span", { class: "ends" }, h("span", {}, low), h("span", {}, high));
const nth = (at: number | null, of: number) => (at === null ? "unknown" : `step ${at + 1} of ${of}`);

/** `was` is the same value in an earlier version: what moved is marked, and said. */
export function graphic(g: Graphic, was?: Graphic): HTMLElement {
  if (g.kind === "level") {
    const old = was?.kind === "level" ? was.value : g.value;
    return drawn(
      "level",
      `${g.value} of 5${old === g.value ? "" : `, was ${old}`}`,
      [1, 2, 3, 4, 5].map((i) => h("i", { class: i <= g.value ? (i > old ? "on new" : "on") : i <= old ? "gone" : "" })),
    );
  }
  if (g.kind === "choice") {
    return h("span", { class: "graphic choice" }, h("b", {}, g.main), g.also.map((x) => h("span", {}, x)));
  }
  const steps = g.kind === "scale" ? g.steps : 5;
  const old = was && was.kind === g.kind && was.at !== g.at ? was.at : undefined;
  return drawn(
    `track${g.at === null ? " unknown" : ""}`,
    `${g.ends[0]} to ${g.ends[1]}: ${nth(g.at, steps)}${old === undefined ? "" : `, was ${nth(old, steps)}`}`,
    h("span", { class: "steps" }, Array.from({ length: steps }, (_, i) => h("i", { class: [i === g.at && "on", i === old && "was", g.kind === "balance" && i === 2 && "middle"].filter(Boolean).join(" ") }))),
    ends(g.ends),
  );
}

/** What stands behind a claim: the fuller the dot, the firmer the ground. */
export function mark(p: Provenance | undefined, quiet = false): HTMLElement {
  const word = p ? PROVENANCE_WORDS[p].word : NO_LABEL;
  // Quiet: the dot alone, where the heading or a key already gives the word. Screen readers still get it.
  return quiet && p ? h("span", { class: `mark ${p} quiet`, title: word }, h("span", { class: "sr" }, word)) : h("span", { class: `mark ${p ?? "none"}` }, word);
}

/** The share of claims under each label, firmest first. Once per report. */
export function backingBar(b: Backing): HTMLElement {
  const used = b.counts.filter((c) => c.n);
  const bar = h("div", { class: "shares", role: "img", "aria-label": used.map((c) => `${PROVENANCE_WORDS[c.provenance].word} ${c.n}`).join(", ") }, used.map((c) => {
    const part = h("i", { class: c.provenance });
    // From script: the page's security policy blocks a style attribute.
    part.style.flexGrow = String(c.n);
    return part;
  }));
  return h(
    "div",
    { class: "backing" },
    h("p", {}, h("strong", {}, "What backs this report"), h("small", {}, b.total ? ` ${b.total} labelled claims, each open to its evidence` : " Saved before claims were labelled")),
    b.total > 0 && bar,
    b.total > 0 && h("ul", {}, used.map((c) => h("li", {}, h("b", {}, c.n), " ", mark(c.provenance), h("small", {}, PROVENANCE_WORDS[c.provenance].meaning)))),
    b.unlabelled.length > 0 && h("p", { class: "note" }, `${NO_LABEL}: ${b.unlabelled.join(", ")}.`),
  );
}

/** What moves them, in four fixed corners. An empty one says so. */
export const forces = (rows: Row[]) =>
  h("div", { class: "forces" }, FORCES.map((f) => {
    const items = rows.filter((r) => r.list === f.list);
    return h("div", {}, h("h3", {}, f.label), items.length ? h("ul", {}, items.map((r) => h("li", {}, r.text))) : h("p", { class: "note" }, NOTHING_ON_PAGE));
  }));
