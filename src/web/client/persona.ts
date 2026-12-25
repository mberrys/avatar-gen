import type { PersonaVersion } from "../../persona/schema.js";
import type { Status } from "../api.js";
import { backing, personaSections, type Section } from "../../report/model.js";
import { api } from "./api.js";
import { stage } from "./avatar.js";
import { section } from "./claims.js";
import { alert, day, field, h, plural, usd } from "./dom.js";
import { backingBar } from "./graphics.js";
import { costLine } from "./home.js";
import type { Page } from "./main.js";
import { shareButton } from "./share.js";

export const persona: Page = async (_alive, id, wanted) => {
  const [versions, status, library] = await Promise.all([api.persona(id!), api.status(), api.library()]);
  const latest = versions.at(-1)!;
  const v = wanted ? versions.find((x) => x.version === Number(wanted)) : latest;
  if (!v) throw new Error("There is no such version.");
  const p = v.persona;
  const dialog = reviseDialog(latest, status);
  const sections = personaSections(p);
  // The others of the set, in its order, so a reader can walk through them without going back.
  const mates = v.set ? library.personas.map((x) => x.latest).filter((x) => x.set?.setId === v.set!.setId).sort((a, b) => a.set!.index - b.set!.index) : [];
  const at = mates.findIndex((x) => x.personaId === v.personaId);
  const step = (x: PersonaVersion | undefined, word: string) => x && h("a", { href: `#/persona/${x.personaId}`, rel: word === "Next" ? "next" : "prev" }, `${word}: ${x.persona.name}`);
  return h(
    "div",
    { class: "persona report" },
    h(
      "header",
      { class: "top" },
      h("div", {}, stage(v), h("p", { class: "note drawn-note" }, "Name, skin, hair and body are drawn at random. They say nothing about who buys.")),
      h(
        "div",
        {},
        h(
          "nav",
          { class: "from", "aria-label": "Where this persona belongs" },
          h("span", {}, v.set ? h("a", { href: `#/set/${v.set.setId}` }, `${v.product.name ?? "Unnamed product"}, set of ${v.set.of}`) : v.product.name ?? "Unnamed product", [v.set && `persona ${v.set.index + 1} of ${v.set.of}`, `version ${v.version}`, day(v.createdAt)].filter(Boolean).map((x) => ` · ${x}`)),
          at >= 0 && mates.length > 1 && h("span", { class: "steps-nav app-only" }, step(mates[at - 1], "Previous"), step(mates[at + 1], "Next")),
        ),
        h("h1", {}, p.name),
        h("p", { class: "archetype" }, p.archetype),
        h("p", { class: "lede" }, p.tagline),
        h("p", { class: "summary" }, p.summary),
        v !== latest && h("p", { class: "old" }, `This is version ${v.version}. `, h("a", { href: `#/persona/${id}` }, `See the latest, version ${latest.version}`)),
        backingBar(backing(p)),
        h("p", { class: "note" }, "An AI-generated hypothesis. Check it with real customers before acting on it. ", h("a", { href: "#/graphics", class: "app-only" }, "How to read a report")),
        h(
          "div",
          { class: "actions app-only" },
          h("button", { class: "primary", type: "button", onclick: () => dialog.showModal() }, "Revise"),
          shareButton(`${v.personaId}-v${v.version}`),
          h("a", { href: api.avatarUrl(v.personaId, v.version), download: `${v.personaId}-v${v.version}.glb` }, "Download the 3D model"),
        ),
      ),
    ),
    jumpBar(sections),
    sections.map(section),
    checks(v),
    versions.length > 1 &&
      h(
        "section",
        { class: "sheet app-only" },
        h("h2", {}, "Versions"),
        h("ol", { class: "versions" }, [...versions].reverse().map((x) =>
          h("li", {}, h("a", { href: `#/persona/${id}/${x.version}`, "aria-current": x === v ? "page" : undefined }, `Version ${x.version}`), h("small", {}, day(x.createdAt)), x.request && h("p", {}, x.request)))),
        h("p", {}, h("a", { href: `#/compare/${id}/${v.version === 1 ? 1 : v.version - 1}/${v.version === 1 ? 2 : v.version}` }, "Compare versions")),
      ),
    dialog,
  );
};

function checks(v: PersonaVersion): HTMLElement {
  const u = v.usage;
  return h(
    "details",
    { class: "sheet made" },
    h("summary", {}, `How this version was made${v.warnings?.length ? `, with ${plural(v.warnings.length, "note")} from the checks` : ""}`),
    h("p", {}, v.changeNote),
    v.warnings && h("ul", {}, v.warnings.map((w) => h("li", {}, w))),
    v.inputs && h("p", {}, `Read from ${[...v.inputs.urls, ...v.inputs.metadata, ...v.inputs.documents].join(", ")}`),
    h("p", {}, `${v.model}${v.generation ? `, prompt ${v.generation.promptVersion}` : ""}, ${plural(u.calls, "call")}${u.listCostUsd !== undefined ? `, ${usd(u.listCostUsd)} at list price` : ""}`),
  );
}

/** Always revises the latest version, whichever is on screen: versions are one line, not a tree. */
function reviseDialog(latest: PersonaVersion, status: Status): HTMLDialogElement {
  const request = h("textarea", { rows: 4 });
  const notes = h("textarea", { rows: 3 });
  const problem = h("div");
  const button = h("button", { class: "primary" }, `Make version ${latest.version + 1}`);
  const readable = !!latest.inputs;
  if (!status.model || !readable) button.disabled = true;
  const dialog = h(
    "dialog",
    { "aria-labelledby": "revise-title" },
    h(
      "form",
      {
        onsubmit: async (e: Event) => {
          e.preventDefault();
          button.disabled = true;
          problem.replaceChildren();
          const evidence = notes.value.split("\n").map((x) => x.trim()).filter(Boolean);
          try {
            const job = await api.revise(latest.personaId, { ...(request.value.trim() ? { request: request.value.trim() } : {}), ...(evidence.length ? { customerEvidence: evidence } : {}) });
            dialog.close();
            location.hash = `#/run/${job.id}`;
          } catch (err) {
            button.disabled = false;
            problem.replaceChildren(alert(err instanceof Error ? err.message : String(err)));
          }
        },
      },
      h("h2", { id: "revise-title" }, `Revise ${latest.persona.name}`),
      h("p", {}, `The product inputs are read again first, for free. ${latest.persona.name} keeps the same name and body, and version ${latest.version} stays as it is.`),
      field("What has changed? (optional)", "For example: the product now sells to agencies. Leave it empty to only pick up changes on the product page.", request),
      field("What real customers do (optional)", "One note per line. It goes to the model, so leave out names.", notes),
      !readable && alert("This persona was saved without its inputs, so it can only be revised from the command line."),
      problem,
      h("p", { class: "hint" }, costLine(1, status)),
      h("div", { class: "actions" }, button, h("button", { type: "button", onclick: () => dialog.close() }, "Cancel")),
    ),
  );
  return dialog;
}

/**
 * The sections of the report, pinned to the top while it scrolls. The page's address is its
 * route, so a jump scrolls instead of changing it; the saved file turns these into plain anchors.
 */
export function jumpBar(sections: Section[]): HTMLElement {
  const links = sections.map((s) =>
    h("a", { href: location.hash, "data-jump": s.id, onclick: (e: Event) => {
      e.preventDefault();
      const to = document.getElementById(s.id);
      to?.scrollIntoView({ behavior: matchMedia("(prefers-reduced-motion: reduce)").matches ? "auto" : "smooth", block: "start" });
      to?.focus({ preventScroll: true });
    } }, s.title));
  const bar = h("nav", { class: "jump", "aria-label": "Sections of this report" }, h("ul", {}, links.map((a) => h("li", {}, a))));
  // Marks the section being read. Off screen and on paper nothing observes, and nothing is marked.
  const seen = new IntersectionObserver((entries) => {
    for (const e of entries) if (e.isIntersecting) links.forEach((a) => (a.dataset.jump === e.target.id ? a.setAttribute("aria-current", "true") : a.removeAttribute("aria-current")));
  }, { rootMargin: "-20% 0px -70% 0px" });
  queueMicrotask(() => requestAnimationFrame(() => sections.forEach((s) => { const el = document.getElementById(s.id); if (el) seen.observe(el); })));
  return bar;
}
