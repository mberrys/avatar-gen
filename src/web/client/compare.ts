import type { PersonaVersion } from "../../persona/schema.js";
import { diffPersonas, diffWords, type Change, type Piece } from "../diff.js";
import { api } from "./api.js";
import { stage } from "./avatar.js";
import { day, h, plural } from "./dom.js";
import { graphic, mark } from "./graphics.js";
import type { Page } from "./main.js";
import { shareButton } from "./share.js";
import { ABSENT, type Row } from "../../report/model.js";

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
  const short = (iso: string) => new Date(iso).toLocaleDateString(undefined, { day: "numeric", month: "short" });
  const name = (v: PersonaVersion) => h("span", {}, `Version ${v.version} · ${short(v.createdAt)}`);
  const box = h("div", { class: showSame ? "diff all" : "diff" });
  const toggle = h("input", { type: "checkbox", onchange: () => ((showSame = toggle.checked), box.classList.toggle("all", showSame)) });
  toggle.checked = showSame;
  box.append(
    // Stays at the top of the window while the changes scroll under it. Not in a saved file or on paper.
    h("div", { class: "cols app-only" }, name(before), name(after)),
    ...sections.map((s) =>
      h(
        "section",
        { class: "sheet" },
        h("h2", {}, s.title),
        s.absent.before && s.absent.after ? h("p", { class: "absent" }, ABSENT)
        : s.absent.before ? h("p", { class: "note" }, "New: the earlier version was saved before this section existed.")
        : s.absent.after ? h("p", { class: "note" }, "The later version was saved without this section.")
        : s.changes.every((c) => c.kind === "same") && h("p", { class: "note" }, "No change"),
        s.changes.map(changeRow),
      ),
    ),
  );
  return h(
    "div",
    { class: "compare report" },
    h("p", { class: "from" }, h("a", { href: `#/persona/${id}/${after.version}` }, `${after.persona.name}, version ${after.version}`)),
    h("h1", {}, `What changed in ${after.persona.name}`),
    after.parentVersion === before.version && h("div", { class: "why" }, after.request && h("p", {}, h("strong", {}, "You asked: "), after.request), h("p", {}, h("strong", {}, "The model says: "), after.changeNote)),
    h("div", { class: "actions app-only" }, shareButton(`${id}-v${before.version}-to-v${after.version}`), h("a", { href: "#/graphics" }, "How to read a report")),
    h("div", { class: "pair" }, [[before, "from"] as const, [after, "to"] as const].map(([v, side]) => h("div", {}, stage(v), h("div", {}, pick(v, side), h("p", {}, v.persona.archetype))))),
    h("p", { class: "count" }, h("strong", {}, changed ? plural(changed, "difference") : "No differences"), h("label", { class: "app-only" }, toggle, " Show what stayed the same")),
    box,
  );
};

function changeRow(c: Change): HTMLElement {
  const { before: b, after: a } = c;
  const words = a && b ? diffWords(b.text, a.text) : null;
  const detail = a?.detail && b?.detail ? diffWords(b.detail, a.detail) : null;
  // "No label" on both sides is no news. On one side it is.
  const labelled = !!(a?.provenance || b?.provenance);
  const side = (r: Row | undefined, text: Piece[] | undefined, more: Piece[] | undefined, none: string) =>
    r
      ? h("div", {}, h("p", {}, text ? pieces(text) : r.text), r.detail && h("p", { class: "detail" }, more ? pieces(more) : r.detail), labelled && r.claim && mark(r.provenance))
      : h("div", { class: "none" }, h("p", {}, none));
  const label = (a ?? b)!.label;
  return h(
    "div",
    { class: `change ${c.kind}` },
    label && h("h3", {}, label),
    side(b, words?.before, detail?.before, "Not there before"),
    side(a, words?.after, detail?.after, "Dropped"),
    // A dropped row says so once, in its empty cell, and draws nothing: there is no value left to draw.
    h("div", { class: "drawn" }, a && [a.graphic && graphic(a.graphic, b?.graphic), h("small", {}, outcome(c))]),
  );
}

const WORDS = { same: "Same", changed: "Changed", added: "Added", removed: "" };
function outcome({ kind, before, after }: Change): string {
  const [was, now] = [before?.graphic, after?.graphic];
  if (was?.kind === "level" && now?.kind === "level" && was.value !== now.value) return `${now.value > was.value ? "Up" : "Down"} from ${was.value}`;
  return WORDS[kind];
}

const pieces = (list: Piece[]) => list.map((p) => (p.mark ? h("mark", {}, p.text) : p.text));
