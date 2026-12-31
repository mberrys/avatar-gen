import type { PersonaVersion } from "../../persona/schema.js";
import { AvatarViewer } from "../../viewer/viewer.js";
import { ApiError, api } from "./api.js";
import { h } from "./dom.js";

/** Viewers on the page now. Browsers allow about 16 at once, so leaving a page must free them. */
const live = new Map<HTMLCanvasElement, AvatarViewer>();
let page = 0;
export function clearStages() {
  page++;
  for (const v of live.values()) v.dispose();
  live.clear();
}

const partWords = (id: string) => {
  const [slot = "", name = ""] = id.split("/");
  const what: Record<string, string> = { hair: "hairstyle", "facial-hair": "", covering: "", eyes: "eyes", outfit: "", accessory: "", prop: "", pattern: "pattern", expression: "expression" };
  return `${name.replace(/-/g, " ")} ${what[slot] ?? ""}`.trim();
};

/** Says why there is no picture. The kit never swaps in another part, so neither does this. */
function noPicture(e: unknown): HTMLElement {
  if (e instanceof ApiError && e.missing) {
    return h("p", { class: "nopic" }, "No 3D picture yet", h("small", {}, `The parts kit still lacks: ${e.missing.map(partWords).join(", ")}`));
  }
  return h("p", { class: "nopic" }, "Could not show this avatar", h("small", {}, e instanceof Error ? e.message : String(e)));
}

/** The avatar, idling. Drag turns it; scrolling still scrolls the page. */
export function stage(v: PersonaVersion): HTMLElement {
  const mine = page;
  const canvas = h("canvas", { role: "img", "aria-label": `3D avatar of ${v.persona.name}` });
  const box = h("div", { class: "stage", "aria-busy": "true" }, canvas);
  box.style.setProperty("--bg", v.persona.avatar.palette.background);
  void (async () => {
    try {
      const glb = await api.avatar(v.personaId, v.version);
      if (mine !== page) return;
      const viewer = await AvatarViewer.mount(canvas, glb, { salt: Math.floor(Math.random() * 2 ** 31) });
      if (mine !== page) return viewer.dispose();
      live.set(canvas, viewer);
      viewer.controls.enableZoom = false;
      canvas.style.touchAction = "pan-y";
      viewer.paused = matchMedia("(prefers-reduced-motion: reduce)").matches;
      const toggle = h("button", { class: "play", type: "button" });
      const label = () => {
        toggle.textContent = viewer.paused ? "Play" : "Pause";
        toggle.setAttribute("aria-label", `${toggle.textContent} the animation of ${v.persona.name}`);
      };
      toggle.onclick = () => ((viewer.paused = !viewer.paused), label());
      label();
      box.append(toggle);
      viewer.start();
    } catch (e) {
      if (mine === page) box.replaceChildren(noPicture(e));
    } finally {
      box.removeAttribute("aria-busy");
    }
  })();
  return box;
}

/** A picture of each canvas on the page in its opening pose; none for one that shows no avatar. */
export const photographs = (canvases: HTMLCanvasElement[]): (string | undefined)[] =>
  canvases.map((c) => {
    const viewer = live.get(c);
    if (!viewer) return undefined;
    const t = viewer.time;
    viewer.seek(0);
    // Read back in the same task as the draw, before the browser clears the canvas.
    const src = c.toDataURL("image/webp", 0.9);
    viewer.seek(t);
    return src;
  });

/**
 * A live avatar is drawn by WebGL, and a browser prints such a canvas as an empty frame. So each
 * one stands as a picture while the page prints, and comes back to life afterwards.
 */
const printed: HTMLImageElement[] = [];
addEventListener("beforeprint", () => {
  if (printed.length) return;
  const canvases = [...live.keys()];
  photographs(canvases).forEach((src, i) => {
    const canvas = canvases[i]!;
    if (!src) return;
    const picture = h("img", { src, alt: canvas.getAttribute("aria-label") ?? "" });
    canvas.before(picture);
    canvas.hidden = true;
    printed.push(picture);
  });
});
addEventListener("afterprint", () => {
  for (const picture of printed.splice(0)) {
    const canvas = picture.nextElementSibling;
    if (canvas instanceof HTMLCanvasElement) canvas.hidden = false;
    picture.remove();
  }
});

const stills = new Map<string, Promise<string>>();
let queue: Promise<unknown> = Promise.resolve();

/** One frame of the avatar as a picture. Drawn one at a time off screen, and only when scrolled to. */
export function still(v: PersonaVersion): HTMLElement {
  const box = h("div", { class: "still" });
  box.style.setProperty("--bg", v.persona.avatar.palette.background);
  const seen = new IntersectionObserver((entries) => {
    if (!entries.some((e) => e.isIntersecting)) return;
    seen.disconnect();
    const key = `${v.personaId}@${v.version}${v.persona.avatar.palette.background}`;
    let url = stills.get(key);
    if (!url) {
      url = queue.then(() => photograph(v));
      queue = url.catch(() => {});
      stills.set(key, url);
      url.catch((e: unknown) => e instanceof ApiError && e.missing ? undefined : stills.delete(key));
    }
    url.then(
      (src) => box.replaceChildren(h("img", { src, alt: "" })),
      (e: unknown) => box.replaceChildren(noPicture(e)),
    );
  }, { rootMargin: "300px" });
  seen.observe(box);
  return box;
}

async function photograph(v: PersonaVersion): Promise<string> {
  const glb = await api.avatar(v.personaId, v.version);
  const canvas = h("canvas", { class: "darkroom" });
  document.body.append(canvas);
  try {
    const viewer = await AvatarViewer.mount(canvas, glb);
    try {
      viewer.seek(0);
      // Read back in the same task as the draw, before the browser clears the canvas.
      return canvas.toDataURL("image/webp", 0.9);
    } finally {
      viewer.dispose();
    }
  } finally {
    canvas.remove();
  }
}
