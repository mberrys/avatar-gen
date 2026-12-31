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
  // Built once and then updated, so the stop button keeps its focus from one look at the job to the next.
  const status = h("p", { class: "progress", role: "status" });
  const hint = h("p", { class: "hint" });
  const used = h("p", { class: "hint" });
  const problem = h("div");
  const stop = h("button", { type: "button" });
  stop.onclick = async () => {
    stop.disabled = true;
    problem.replaceChildren();
    try {
      draw(await api.stop(id!));
    } catch (e) {
      problem.replaceChildren(alert(e instanceof Error ? e.message : String(e)));
    }
  };
  const board = h("div");
  const halt = h("div", { class: "halt" }, stop, h("p", { class: "hint" }, "What is finished is kept. The rest can be made later, as long as the server keeps running."));
  // A text is set only when it differs: a status that is written again is read out again.
  const put = (el: HTMLElement, text: string) => void (el.textContent !== text && (el.textContent = text));
  if (job.state === "running") box.append(h("h1", {}, job.kind === "revise" ? "Revising the persona" : "Making the personas"), status, hint, used, board, halt, problem);
  const draw = (j: Job) => {
    const last = j.steps.at(-1);
    const mins = Math.floor((Date.now() - Date.parse(j.startedAt)) / 60000);
    const stopping = j.state === "running" && !!j.stopping;
    put(
      status,
      stopping ? "Finishing the persona under way, then stopping"
      : last?.step === "reading" ? "Reading the product page again, which is free"
      : last?.step === "revising" ? "Writing the new version"
      : last?.step === "situations" || !last ? "Finding the situations people buy this in"
      : `Writing ${plural(j.of, "persona")}`,
    );
    put(hint, `Each one takes a minute or two. ${mins ? `${plural(mins, "minute")} so far. ` : ""}You can leave this page, the work goes on.`);
    put(used, j.used ? `${plural(j.used, "model call")} used so far.` : "");
    if (j.kind === "generate") board.replaceChildren(places(j));
    // One persona cannot be stopped part way: its call is already paid for.
    halt.hidden = j.kind !== "generate" || j.of < 2;
    stop.disabled = stopping;
    put(stop, stopping ? "Stopping after this persona" : "Stop after this persona");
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
        const cost = h("p", { class: "hint" });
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
        box.replaceChildren(
          h("h1", {}, end.stopped ? "You stopped the run" : end.missing ? `${plural(end.missing, "persona")} could not be made` : end.kind === "revise" ? "The new version could not be made" : "The run stopped"),
          h("p", {}, whatHappened(end)),
          ...(end.stopped ? [] : [h("p", { class: "hint" }, "What the run reported:"), alert(end.error)]),
          h("p", {}, end.calls ? `${plural(end.calls, "model call")} used.` : "If a model call was under way, it may still have been charged."),
          ...(end.saved.length ? [h("p", {}, "Finished and saved:"), h("ul", {}, end.saved.map((s) => h("li", {}, h("a", { href: `#/persona/${s.personaId}` }, s.name))))] : []),
          ...(end.missing ? [h("p", {}, finish), cost, problem] : []),
          ...(end.setId ? [h("p", {}, h("a", { href: `#/set/${end.setId}` }, "See the set so far"))] : []),
          h("p", {}, h("a", { href: "#/" }, "Back to the start")),
        );
        if (end.missing) cost.textContent = costLine(end.missing, await api.status());
      }
    } catch (e) {
      if (alive()) box.append(alert(e instanceof Error ? e.message : String(e)));
    }
  })();
  return box;
};

type Failed = Extract<Job, { state: "failed" }>;

/** A failed run in plain words: what went wrong, what is kept, and what trying again costs. The raw error follows it. */
function whatHappened(j: Failed): string {
  const kept = j.saved.length ? `The ${j.saved.length === 1 ? "one that was" : `${j.saved.length} that were`} finished ${j.saved.length === 1 ? "is" : "are"} saved.` : "Nothing was saved.";
  const again = "The button below makes only the missing ones. It pays for new model calls, and what is finished is not paid for again.";
  if (j.stopped) return `${kept} ${j.missing ? again : ""}`.trim();
  if (j.kind === "revise") return "The persona is unchanged. To try again, open it and press Revise, which pays for a new model call.";
  if (!j.missing) return `${kept} To try again, check the page from the start. The check is free, and making personas pays for new model calls.`;
  return `${why(j.error)} ${kept} ${again}`;
}

function why(error: string): string {
  if (/no message content|nothing usable|max_tokens|no answer|empty answer/i.test(error)) return "The model ran out of room or gave an empty answer before a persona was finished.";
  if (/did not pass the persona checks/i.test(error)) return "The model wrote a persona that broke the rules for evidence, and its second try did too.";
  if (/HTTP \d|timed? ?out|fetch failed|network/i.test(error)) return "The model service did not answer.";
  return "The model did not give a usable answer.";
}
