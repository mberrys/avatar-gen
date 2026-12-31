import { photographs } from "./avatar.js";
import { h } from "./dom.js";

/**
 * Saves the report on screen as one file that opens without the app and prints to PDF.
 * It is a copy of the page itself, so the two can never disagree. It holds no script, and
 * its own security policy lets nothing run or load: persona text comes from a model.
 */
export function shareButton(name: string): HTMLElement {
  const button = h("button", { type: "button" }, "Save as a file");
  button.onclick = async () => {
    button.disabled = true;
    try {
      const url = URL.createObjectURL(new Blob([await reportFile(button.closest<HTMLElement>(".report")!)], { type: "text/html" }));
      h("a", { href: url, download: `${name}.html` }).click();
      setTimeout(() => URL.revokeObjectURL(url), 60_000);
      button.textContent = "Saved. Save again";
    } catch (e) {
      button.textContent = `Could not save: ${e instanceof Error ? e.message : String(e)}`;
    } finally {
      button.disabled = false;
    }
  };
  return button;
}

async function reportFile(report: HTMLElement): Promise<string> {
  for (let i = 0; i < 150 && report.querySelector(".stage[aria-busy]"); i++) await new Promise((r) => setTimeout(r, 200));
  const copy = report.cloneNode(true) as HTMLElement;
  // Same order in both, so the pictures can be matched by position before anything is removed.
  const pictures = photographs([...report.querySelectorAll("canvas")]);
  copy.querySelectorAll("canvas").forEach((c, i) => {
    const src = pictures[i];
    if (!src) throw new Error("an avatar is still loading. Try again in a moment.");
    c.replaceWith(h("img", { src, alt: c.getAttribute("aria-label") ?? "" }));
  });
  copy.querySelectorAll(".app-only, dialog, button, .diff:not(.all) .same").forEach((e) => e.remove());
  // A menu shows its choice as text, and a link into the app has nowhere to go.
  const chosen = [...report.querySelectorAll("select")].map((s) => s.selectedOptions[0]?.textContent ?? "");
  copy.querySelectorAll("select").forEach((s, i) => s.replaceWith(h("strong", {}, chosen[i])));
  // Every column of a set goes into the file, whichever were on screen.
  copy.querySelectorAll<HTMLElement>("[data-col], [data-row], .section").forEach((c) => c.removeAttribute("hidden"));
  // Every row too: what was the same for the personas on screen need not be for all of them.
  copy.querySelectorAll(".shared").forEach((e) => e.remove());
  copy.querySelectorAll<HTMLTableCellElement>("[data-across]").forEach((c) => (c.colSpan = Number(c.dataset.across)));
  // A jump inside the report still works in the file; a link into the app has nowhere to go.
  copy.querySelectorAll<HTMLAnchorElement>("a").forEach((a) => {
    if (a.dataset.jump) a.replaceWith(h("a", { href: `#${a.dataset.jump}` }, ...a.childNodes));
    else a.replaceWith(h("span", { class: "link" }, ...a.childNodes));
  });
  copy.querySelectorAll("[tabindex]:not(section)").forEach((e) => e.removeAttribute("tabindex"));

  const title = h("title", {}, report.querySelector("h1")?.textContent ?? "Persona report").outerHTML;
  const policy = "default-src 'none'; img-src data:; font-src data:; style-src 'unsafe-inline'";
  return `<!DOCTYPE html>\n<html lang="en">\n<head>\n<meta charset="utf-8">\n<meta http-equiv="Content-Security-Policy" content="${policy}">\n<meta name="viewport" content="width=device-width, initial-scale=1">\n${title}\n<style>${await inlineCss()}</style>\n</head>\n<body>\n<main>${copy.outerHTML}</main>\n</body>\n</html>\n`;
}

/** The page's own stylesheet with its fonts inside it. */
async function inlineCss(): Promise<string> {
  let css = await (await ok("/style.css")).text();
  for (const path of new Set([...css.matchAll(/url\((\/fonts\/[\w-]+\.woff2)\)/g)].map((m) => m[1]!))) {
    const bytes = new Uint8Array(await (await ok(path)).arrayBuffer());
    let binary = "";
    for (const b of bytes) binary += String.fromCharCode(b);
    css = css.replaceAll(path, `data:font/woff2;base64,${btoa(binary)}`);
  }
  return css;
}

async function ok(path: string): Promise<Response> {
  const res = await fetch(path);
  if (!res.ok) throw new Error(`${path} answered ${res.status}`);
  return res;
}
