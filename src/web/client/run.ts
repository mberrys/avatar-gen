import type { Job } from "../api.js";
import { api, follow } from "./api.js";
import { alert, h, plural } from "./dom.js";
import { costLine } from "./home.js";
import type { Page } from "./main.js";

/** A paid run under way. Its address can be reloaded: the work goes on in the server. */
export const run: Page = async (alive, id) => {
  const box = h("section", { class: "run" });
  let job = await api.job(id!);
  const places = (j: Job) => {
    const done = new Map(j.steps.flatMap((s) => (s.step === "done" ? [[s.index, s] as const] : [])));
    const last = j.steps.at(-1);
    return h(
      "ol",
      { class: "places" },
      Array.from({ length: j.of }, (_, i) => {
        const d = done.get(i);
        const now = j.state === "running" && last?.step === "persona" && last.index === i;
        return h("li", { class: d ? "done" : now ? "now" : "" }, h("strong", {}, d ? d.name : `Persona ${i + 1}`), h("span", {}, d ? d.archetype : now ? "Being written" : "Waiting"));
      }),
    );
  };
  const draw = (j: Job) => {
    const last = j.steps.at(-1);
    const mins = Math.floor((Date.now() - Date.parse(j.startedAt)) / 60000);
    const now =
      last?.step === "reading" ? "Reading the product page again, which is free"
      : last?.step === "revising" ? "Writing the new version"
      : last?.step === "situations" || !last ? "Finding the situations people buy this in"
      : `Writing ${plural(j.of, "persona")}`;
    box.replaceChildren(
      h("h1", {}, j.kind === "revise" ? "Revising the persona" : "Making the personas"),
      h("p", { class: "progress", role: "status" }, now),
      h("p", { class: "hint" }, `Each one takes a minute or two. ${mins ? `${plural(mins, "minute")} so far. ` : ""}You can leave this page, the work goes on.`),
      ...(j.kind === "generate" ? [places(j)] : []),
    );
  };

  void (async () => {
    try {
      const end = await follow(job, alive, draw);
      if (!end) return;
      job = end;
      if (end.state === "saved") {
        const first = end.saved[0]!;
        location.replace(end.setId ? `#/set/${end.setId}` : first.version > 1 ? `#/compare/${first.personaId}/${first.version - 1}/${first.version}` : `#/persona/${first.personaId}`);
      } else if (end.state === "blocked") {
        const needed = end.check.report.missing.filter((m) => m.required);
        box.replaceChildren(
          h("h1", {}, "The product page no longer says enough"),
          h("p", {}, "Nothing was spent and the persona is unchanged. Check the page from the start to see what is missing."),
          h("ul", {}, (needed.length ? needed : end.check.report.missing).map((m) => h("li", {}, m.item)), end.check.report.warnings.map((w) => h("li", { class: "warn" }, w))),
          h("p", {}, h("a", { href: "#/" }, "Check a page")),
        );
      } else if (end.state === "failed") {
        const status = end.missing ? await api.status() : null;
        const problem = h("div");
        const finish = h("button", { class: "primary", type: "button" }, `Make the missing ${plural(end.missing, "persona")}`);
        finish.onclick = async () => {
          finish.disabled = true;
          problem.replaceChildren();
          try {
            location.hash = `#/run/${(await api.finish(end.id)).id}`;
          } catch (e) {
            finish.disabled = false;
            problem.replaceChildren(alert(e instanceof Error ? e.message : String(e)));
          }
        };
        if (!alive()) return;
        box.replaceChildren(
          h("h1", {}, end.missing ? `${plural(end.missing, "persona")} could not be made` : "The run stopped"),
          alert(end.error),
          h("p", {}, end.calls ? `${plural(end.calls, "model call")} used.` : "If a model call was under way, it may still have been charged."),
          ...(end.saved.length ? [h("p", {}, "Finished and saved:"), h("ul", {}, end.saved.map((s) => h("li", {}, h("a", { href: `#/persona/${s.personaId}` }, s.name))))] : []),
          ...(status ? [h("p", {}, finish), h("p", { class: "hint" }, costLine(end.missing, status)), problem] : []),
          ...(end.setId ? [h("p", {}, h("a", { href: `#/set/${end.setId}` }, "See the set so far"))] : []),
          h("p", {}, h("a", { href: "#/" }, "Back to the start")),
        );
      }
    } catch (e) {
      if (alive()) box.append(alert(e instanceof Error ? e.message : String(e)));
    }
  })();
  return box;
};
