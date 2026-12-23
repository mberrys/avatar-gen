type Child = Node | string | number | false | null | undefined | Child[];
type Props = Record<string, unknown>;

/** Creates an element. Text always goes in as text nodes: persona text comes from a model that read someone's page. */
export function h<K extends keyof HTMLElementTagNameMap>(tag: K, props: Props = {}, ...children: Child[]): HTMLElementTagNameMap[K] {
  const el = document.createElement(tag);
  for (const [k, v] of Object.entries(props)) {
    if (v === undefined || v === null || v === false) continue;
    if (k.startsWith("on")) el.addEventListener(k.slice(2), v as EventListener);
    else if (k in el && typeof v !== "string") (el as unknown as Props)[k] = v;
    else el.setAttribute(k, v === true ? "" : String(v));
  }
  add(el, children);
  return el;
}

function add(el: Element, children: Child[]) {
  for (const c of children) {
    if (Array.isArray(c)) add(el, c);
    else if (c !== false && c !== null && c !== undefined) el.append(c instanceof Node ? c : String(c));
  }
}

/** A field with its label and an optional hint underneath the label. */
export function field(label: string, hint: string | null, control: HTMLElement): HTMLElement {
  control.id ||= `f${++ids}`;
  if (hint) control.setAttribute("aria-describedby", `${control.id}-hint`);
  return h("div", { class: "field" }, h("label", { for: control.id }, label), hint && h("p", { class: "hint", id: `${control.id}-hint` }, hint), control);
}
let ids = 0;

export const alert = (text: string) => h("p", { class: "alert", role: "alert" }, text);
export const say = (text: string) => void (document.getElementById("say")!.textContent = text);

export const day = (iso: string) => new Date(iso).toLocaleDateString(undefined, { day: "numeric", month: "short", year: "numeric" });
export const plural = (n: number, one: string) => `${n} ${one}${n === 1 ? "" : "s"}`;
export const usd = (n: number) => (n < 0.01 ? `$${n.toFixed(3)}` : `$${n.toFixed(2)}`);
