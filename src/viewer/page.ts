import { AvatarViewer } from "./viewer.js";

/** Entry of the standalone avatar page (src/avatar/page.ts inlines this bundle and the .glb). */
declare global {
  interface Window {
    avatar?: AvatarViewer;
    avatarError?: string;
  }
}

const $ = <T extends HTMLElement>(id: string) => document.getElementById(id) as T;
const label = (id: string) => id.replace(/_/g, " ");

async function main() {
  const still = new URLSearchParams(location.search).has("still");
  const bytes = Uint8Array.from(atob($("glb").textContent!.trim()), (c) => c.charCodeAt(0));
  const viewer = await AvatarViewer.mount($<HTMLCanvasElement>("stage"), bytes.buffer, { salt: still ? 0 : Math.floor(Math.random() * 2 ** 31) });
  if (still) {
    document.body.classList.add("still");
    window.avatar = viewer;
    return;
  }
  const pause = $<HTMLButtonElement>("pause");
  const setPaused = (p: boolean) => {
    viewer.paused = p;
    pause.textContent = p ? "Play" : "Pause";
  };
  pause.onclick = () => setPaused(!viewer.paused);
  setPaused(matchMedia("(prefers-reduced-motion: reduce)").matches);

  const list = $("clips");
  for (const e of viewer.extras.program.events) {
    const b = document.createElement("button");
    b.textContent = label(e.id);
    b.onclick = () => {
      setPaused(false);
      viewer.motion.play(e.id, viewer.time);
    };
    list.append(b);
  }
  $("count").textContent = String(viewer.extras.program.events.length);
  const now = $("now");
  setInterval(() => {
    const ids = viewer.motion.playing(viewer.time).map((e) => label(e.id));
    now.textContent = ids.length ? ids.join(" + ") : "breathing";
  }, 150);
  viewer.start();
  window.avatar = viewer;
}

main().catch((e: unknown) => {
  window.avatarError = String(e);
  $("now").textContent = `Could not show this avatar: ${e instanceof Error ? e.message : e}`;
});
