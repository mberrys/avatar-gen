import type { PersonaVersion } from "../../persona/schema.js";
import { diffPersonas, diffWords, type Change, type Piece } from "../diff.js";
import { api } from "./api.js";
import { stage } from "./avatar.js";
import { mark, strength } from "./claims.js";
import { day, h, plural } from "./dom.js";
import type { Page } from "./main.js";
import type { Row } from "../fields.js";

let showSame = false;

export const compare: Page = async (_alive, id, from, to) => {
  const versions = await api.persona(id!);
  const before = versions.find((v) => v.version === Number(from));
  const after = versions.find((v) => v.version === Number(to));
  if (!before || !after) throw new Error("There is no such version.");
  const sections = diffPersonas(before.persona, after.persona);
  const changed = sections.flatMap((s) => s.changes).filter((c) => c.kind !== "same").length;
  const pick = (v: PersonaVersion, side: "from" | "to") => {
    const s = h("select", { "aria-label": side === "from" ? "Earlier version" : "Later version" }, versions.map((x) => h("option", { value: String(x.version) }, `Version ${x.version}, ${day(x.createdAt)}`)));
    s.value = String(v.version);
    s.onchange = () => (location.hash = side === "from" ? `#/compare/${id}/${s.value}/${after.version}` : `#/compare/${id}/${before.version}/${s.value}`);
    return s;
  };
  const box = h("div", { class: showSame ? "diff all" : "diff" });
  const toggle = h("input", { type: "checkbox", onchange: () => ((showSame = toggle.checked), box.classList.toggle("all", showSame)) });
  toggle.checked = showSame;
  box.append(
    ...sections.map((s) =>
      h(
        "section",
        { class: s.changes.every((c) => c.kind === "same") ? "same" : "" },
        h("h2", {}, s.title),
        s.changes.map(changeRow),
      ),
    ),
  );
  return h(
    "div",
    { class: "compare" },
    h("p", { class: "from" }, h("a", { href: `#/persona/${id}/${after.version}` }, `${after.persona.name}, version ${after.version}`)),
    h("h1", {}, `What changed in ${after.persona.name}`),
    after.parentVersion === before.version && h("div", { class: "why" }, after.request && h("p", {}, h("strong", {}, "You asked: "), after.request), h("p", {}, h("strong", {}, "The model says: "), after.changeNote)),
    h("div", { class: "pair" }, h("div", {}, pick(before, "from"), stage(before), h("p", {}, before.persona.archetype)), h("div", {}, pick(after, "to"), stage(after), h("p", {}, after.persona.archetype))),
    h("p", { class: "count" }, h("strong", {}, changed ? plural(changed, "difference") : "No differences"), h("label", {}, toggle, " Show what stayed the same")),
    box,
  );
};

function changeRow(c: Change): HTMLElement {
  const { before: b, after: a } = c;
  const words = a && b ? diffWords(b.text, a.text) : null;
  const detail = a?.detail && b?.detail ? diffWords(b.detail, a.detail) : null;
  const side = (r: Row | undefined, text: Piece[] | undefined, more: Piece[] | undefined, none: string) =>
    r
      ? h("div", {}, h("p", {}, text ? pieces(text) : r.text), r.detail && h("p", { class: "detail" }, more ? pieces(more) : r.detail), r.level && strength(r.level), r.provenance && mark(r.provenance))
      : h("div", { class: "none" }, h("p", {}, none));
  const label = (a ?? b)!.label;
  return h(
    "div",
    { class: `change ${c.kind}` },
    label && h("h3", {}, label),
    side(b, words?.before, detail?.before, "Not there before"),
    side(a, words?.after, detail?.after, "Dropped"),
  );
}

const pieces = (list: Piece[]) => list.map((p) => (p.mark ? h("mark", {}, p.text) : p.text));
