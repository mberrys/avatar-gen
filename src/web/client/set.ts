import { ABSENT, SET_ROWS, personaSections, type Row, type SectionId } from "../../report/model.js";
import { api } from "./api.js";
import { stage } from "./avatar.js";
import { backing, value } from "./claims.js";
import { day, h, plural } from "./dom.js";
import { graphic } from "./graphics.js";
import type { Page } from "./main.js";
import { shareButton } from "./share.js";

/** One row of one persona: the value, its graphic, what backs it. The same three as on its own page. Short values stand out; sentences read as text. */
const item = (r: Row, short: boolean) => [short ? value(r) : h("p", {}, r.text), r.graphic && graphic(r.graphic), r.provenance && backing(r)];

/** A set side by side: the avatars in one lineup, and under each what sets it apart. */
export const set: Page = async (_alive, setId) => {
  const library = await api.library();
  const people = library.personas.filter((p) => p.latest.set?.setId === setId).map((p) => p.latest).sort((a, b) => a.set!.index - b.set!.index);
  const first = people[0];
  if (!first) throw new Error("There is no such set.");
  const planned = first.set!.of;
  const rest = library.unfinished.find((u) => u.setId === setId);
  const reports = people.map((v) => personaSections(v.persona));
  const across = (cls: string, scope: string, ...content: (HTMLElement | string | false | undefined)[]) => h("tr", { class: cls }, h("th", { colspan: String(people.length), scope }, h("span", {}, content)));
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
  let last: SectionId | undefined;
  const body = SET_ROWS.flatMap((want) => {
    const s = reports[0]!.find((x) => x.id === want.section)!;
    const note = reports.map((r) => r.find((x) => x.id === want.section)!.note).find(Boolean);
    const head = want.section === last ? [] : [across("section", "rowgroup", h("strong", {}, s.title), note && h("small", {}, note))];
    last = want.section;
    return [...head, across("label", "rowgroup", want.label), h("tr", {}, reports.map((r) => h("td", {}, cell(r, want))))];
  });
  const page = h(
    "div",
    { class: "set report" },
    h("h1", {}, `${first.product.name ?? "This product"}: ${plural(people.length, "buyer")}${people.length > 1 ? " compared" : ""}`),
    h("p", { class: "lede" }, `AI-generated hypotheses from ${day(first.createdAt)}${people.length > 1 ? ", planned to differ from each other" : ""}. Check them with real customers before acting on them.`),
    h("div", { class: "actions app-only" }, shareButton(`${first.set!.setId}-side-by-side`), h("a", { href: "#/graphics" }, "How to read a report")),
    people.length < planned &&
      h("p", { class: "old" }, `This set was planned for ${planned}. ${people.length} of them ${people.length === 1 ? "was" : "were"} made. `, rest && h("a", { href: `#/run/${rest.jobId}` }, "Make the rest")),
    h(
      "div",
      { class: "scroller", tabindex: "0", role: "region", "aria-label": "Personas side by side" },
      h(
        "table",
        {},
        h("thead", {}, h("tr", {}, people.map((v) => h("th", { scope: "col" }, stage(v), h("a", { href: `#/persona/${v.personaId}` }, v.persona.name), h("span", {}, v.persona.archetype), v.version > 1 && h("small", {}, `Version ${v.version}`))))),
        h("tbody", {}, body),
      ),
    ),
  );
  // From script: the page's security policy blocks a style attribute.
  page.style.setProperty("--n", String(people.length));
  return page;
};
