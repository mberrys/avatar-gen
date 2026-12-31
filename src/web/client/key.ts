import type { Graphic } from "../../report/model.js";
import { h } from "./dom.js";
import { backingBar, forces, graphic, mark } from "./graphics.js";
import type { Page } from "./main.js";

const row = (list: string, text: string) => ({ key: list, list, label: "", text });
const track = (at: number | null): Graphic => ({ kind: "scale", steps: 5, at, ends: ["Laggard", "Innovator"] });
const lean = (at: 0 | 1 | 2 | 3 | 4): Graphic => ({ kind: "balance", at, ends: ["Introverted", "Extraverted"] });
const level = (value: number): Graphic => ({ kind: "level", value });

/** Every graphic in every state: a key for readers, and one place to check them all by eye. */
export const key: Page = async () => {
  const state = (label: string, ...shown: (HTMLElement | HTMLElement[])[]) => h("div", { class: "state" }, shown, h("small", {}, label));
  const kind = (name: string, use: string, ...states: HTMLElement[]) => h("section", { class: "kind" }, h("div", {}, h("h2", {}, name), h("p", {}, use)), h("div", { class: "states" }, states));
  return h(
    "div",
    { class: "key" },
    h("h1", {}, "How to read a report"),
    h("p", { class: "lede" }, "Each kind of value has one graphic, and it looks the same in every report."),
    kind("Level", "How strong an interest or belief is, from 1 to 5. Strongest first.", ...[1, 2, 3, 4, 5].map((n) => state(`${n} of 5`, graphic(level(n)))), state("Up from 3 to 4", graphic(level(4), level(3))), state("Down from 4 to 2", graphic(level(2), level(4)))),
    kind("Scale", "A value with an order, such as budget or adoption. Every possible step is drawn, low end on the left.", ...[0, 1, 2, 3, 4].map((n) => state(`Step ${n + 1} of 5`, graphic(track(n)))), state("Unknown", graphic(track(null))), state("Moved from step 2 to 4", graphic(track(3), track(1)))),
    kind("Balance", "Two opposite ends with a middle: spending style and the four personality axes. Each end keeps its side.", state("Clear", graphic(lean(0))), state("Slight", graphic(lean(1))), state("In the middle", graphic(lean(2))), state("Slight", graphic(lean(3))), state("Clear", graphic(lean(4))), state("Moved from clear to slight", graphic(lean(3), lean(0)))),
    kind("Choice", "A value with no order, such as price outlook or main risk.", state("One", graphic({ kind: "choice", main: "Value conscious", also: [] })), state("The main one, then others that apply", graphic({ kind: "choice", main: "Performance", also: ["Financial", "Time"] }))),
    kind("Label", "What stands behind a claim. A fuller dot is firmer ground. Press it to see the evidence.", ...(["stated", "inferred", "category-norm", "hypothesis", undefined] as const).map((p) => state(p ? "" : "Saved without one", mark(p))), state("The dot alone, where a heading or key gives the word", mark("hypothesis", true))),
    kind("Backing", "The share of claims under each label, once per report.", state("Example", backingBar({ total: 20, counts: [{ provenance: "stated", n: 3 }, { provenance: "inferred", n: 6 }, { provenance: "category-norm", n: 4 }, { provenance: "hypothesis", n: 7 }], unlabelled: [] }))),
    kind("Forces", "What moves them. The top row pulls toward a purchase, the bottom row holds it back.", state("Example", forces([row("push", "What bothers them today"), row("pull", "What the product offers"), row("anxiety", "What could go wrong")]))),
  );
};
