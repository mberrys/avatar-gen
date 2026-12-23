import type { PersonaVersion } from "../../persona/schema.js";
import type { Status } from "../api.js";
import { personaSections, provenanceCounts } from "../fields.js";
import { api } from "./api.js";
import { stage } from "./avatar.js";
import { legend, section } from "./claims.js";
import { alert, day, field, h, plural, usd } from "./dom.js";
import { costLine } from "./home.js";
import type { Page } from "./main.js";

export const persona: Page = async (_alive, id, wanted) => {
  const [versions, status] = await Promise.all([api.persona(id!), api.status()]);
  const latest = versions.at(-1)!;
  const v = wanted ? versions.find((x) => x.version === Number(wanted)) : latest;
  if (!v) throw new Error("There is no such version.");
  const p = v.persona;
  const dialog = reviseDialog(latest, status);
  return h(
    "div",
    { class: "persona" },
    h(
      "aside",
      {},
      stage(v),
      h("h2", {}, "Versions"),
      h(
        "ol",
        { class: "versions" },
        [...versions].reverse().map((x) =>
          h(
            "li",
            {},
            h("a", { href: `#/persona/${id}/${x.version}`, "aria-current": x === v ? "page" : undefined }, `Version ${x.version}`),
            h("small", {}, day(x.createdAt)),
            x.request && h("p", {}, x.request),
          ),
        ),
      ),
      versions.length > 1 && h("p", {}, h("a", { href: `#/compare/${id}/${v.version === 1 ? 1 : v.version - 1}/${v.version === 1 ? 2 : v.version}` }, "Compare versions")),
      h("p", {}, h("a", { href: api.avatarUrl(v.personaId, v.version), download: `${v.personaId}-v${v.version}.glb` }, "Download the 3D model")),
    ),
    h(
      "div",
      { class: "profile" },
      v.set && h("p", { class: "from" }, h("a", { href: `#/set/${v.set.setId}` }, `${v.product.name ?? "Product"}: all ${v.set.of} side by side`)),
      h("h1", {}, p.name),
      h("p", { class: "archetype" }, p.archetype),
      h("p", { class: "lede" }, p.tagline),
      h("p", { class: "summary" }, p.summary),
      v !== latest && h("p", { class: "old" }, `This is version ${v.version}. `, h("a", { href: `#/persona/${id}` }, `See the latest, version ${latest.version}`)),
      h("p", {}, h("button", { class: "primary", type: "button", onclick: () => dialog.showModal() }, "Revise")),
      h("div", { class: "trust" }, h("p", {}, "An AI-generated hypothesis. Each claim says what is behind it, and opens to show the evidence."), legend(provenanceCounts(p))),
      personaSections(p).map((s) => section({ ...s, rows: s.rows.filter((r) => r.key !== "about.summary") })),
      checks(v),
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
