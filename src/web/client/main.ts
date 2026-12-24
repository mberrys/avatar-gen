import { api } from "./api.js";
import { clearStages } from "./avatar.js";
import { compare } from "./compare.js";
import { alert, h } from "./dom.js";
import { home } from "./home.js";
import { key } from "./key.js";
import { persona } from "./persona.js";
import { run } from "./run.js";
import { set } from "./set.js";

/** Builds a page. `alive` turns false once the person has gone elsewhere. */
export type Page = (alive: () => boolean, ...args: (string | undefined)[]) => Promise<HTMLElement>;

const PAGES: Record<string, Page> = { "": home, set, persona, compare, run, graphics: key };
let visit = 0;

async function show(first = false) {
  const mine = ++visit;
  const alive = () => mine === visit;
  const [name = "", ...args] = location.hash.replace(/^#\/?/, "").split("/").map(decodeURIComponent);
  const page = PAGES[name] ?? home;
  const main = document.getElementById("main")!;
  clearStages();
  let content: HTMLElement;
  try {
    content = await page(alive, ...args);
  } catch (e) {
    content = h("div", {}, alert(e instanceof Error ? e.message : String(e)), h("p", {}, h("a", { href: "#/" }, "Back to the start")));
  }
  if (!alive()) return;
  main.replaceChildren(content);
  document.title = `${content.querySelector("h1")?.textContent ?? "avatar gen"} | avatar gen`;
  if (first) return;
  scrollTo(0, 0);
  main.focus({ preventScroll: true });
}

addEventListener("hashchange", (e) => {
  // The skip link is an address of its own, not a page.
  if (location.hash === "#main") return void history.replaceState(null, "", e.oldURL);
  void show();
});
void show(true);
void api.status().then(
  (s) => (document.getElementById("status")!.textContent = s.model ? `Model: ${s.model}` : "No API key: you can check pages and look at saved personas"),
  () => {},
);
