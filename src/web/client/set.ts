import { PERSONALITY_NOTE, SET_KEYS, allRows } from "../fields.js";
import { api } from "./api.js";
import { stage } from "./avatar.js";
import { backing, strength } from "./claims.js";
import { day, h, plural } from "./dom.js";
import type { Page } from "./main.js";

/** A set side by side: the avatars in one lineup, and under each what sets it apart. */
export const set: Page = async (_alive, setId) => {
  const people = (await api.library()).personas.filter((p) => p.latest.set?.setId === setId).map((p) => p.latest).sort((a, b) => a.set!.index - b.set!.index);
  const first = people[0];
  if (!first) throw new Error("There is no such set.");
  const rows = people.map((v) => allRows(v.persona));
  const labels = SET_KEYS.map((key) => ({ key, label: rows.flat().find((r) => r.key === key)?.label })).filter((x) => x.label);
  const line = (label: string, cells: (HTMLElement | string)[], note?: string) => [
    h("tr", { class: "label" }, h("th", { colspan: String(people.length), scope: "rowgroup" }, h("span", {}, label, note && h("small", {}, note)))),
    h("tr", {}, cells.map((c) => h("td", {}, c))),
  ];
  return h(
    "div",
    { class: "set" },
    h("h1", {}, `${first.product.name ?? "This product"}: ${plural(people.length, "buyer")} compared`),
    h("p", { class: "lede" }, `AI-generated hypotheses from ${day(first.createdAt)}, planned to differ from each other. Check them with real customers before acting on them.`),
    h(
      "div",
      { class: "scroller", tabindex: "0", role: "region", "aria-label": "Personas side by side" },
      h(
        "table",
        {},
        h("thead", {}, h("tr", {}, people.map((v) => h("th", { scope: "col" }, stage(v), h("a", { href: `#/persona/${v.personaId}` }, v.persona.name), h("span", {}, v.persona.archetype), v.version > 1 && h("small", {}, `Version ${v.version}`))))),
        h(
          "tbody",
          {},
          line("In short", people.map((v) => h("p", {}, v.persona.tagline))),
          line("Interests", people.map((v) => h("ul", { class: "levels" }, [...v.persona.interests].sort((a, b) => b.intensity - a.intensity).slice(0, 4).map((i) => h("li", {}, h("span", {}, i.topic), strength(i.intensity)))))),
          line("Strongest beliefs", people.map((v) => h("ul", { class: "levels" }, [...v.persona.consumption.beliefs].sort((a, b) => b.strength - a.strength).slice(0, 2).map((b) => h("li", {}, h("span", {}, b.statement), strength(b.strength)))))),
          labels.map(({ key, label }) =>
            line(
              key === "type" ? "Personality type" : label!,
              rows.map((rs) => {
                const r = rs.find((x) => x.key === key);
                return r ? h("div", {}, h("p", {}, r.text), backing(r)) : "Unknown";
              }),
              key === "type" ? PERSONALITY_NOTE : undefined,
            ),
          ),
        ),
      ),
    ),
  );
};
