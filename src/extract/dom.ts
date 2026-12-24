import { compile } from "css-select";
import { isTag, isText, Text, type AnyNode, type Document, type Element } from "domhandler";
import { appendChild, find, prependChild, removeElement, textContent } from "domutils";
import { parse } from "parse5";
import { adapter } from "parse5-htmlparser2-tree-adapter";

/**
 * The few page-reading steps this project needs, straight on the parser and selector packages.
 * They are the ones cheerio is built from, but cheerio 1.2 only works with versions that a deeply
 * nested page can crash or stall.
 */
export type { AnyNode, Document, Element };

export const parseHtml = (html: string): Document => parse(html, { treeAdapter: adapter });

/** css-select's own search skips what is inside a <template>; pages keep real links and data there. */
const search = (selector: string, root: Document | Element, limit?: number): Element[] => {
  const matches = compile<AnyNode, Element>(selector);
  return find((n) => isTag(n) && matches(n), root.children, true, limit ?? Infinity) as Element[];
};

/** Matches in document order. */
export const all = (selector: string, root: Document | Element): Element[] => search(selector, root);
export const first = (selector: string, root: Document | Element): Element | undefined => search(selector, root, 1)[0];

export const isElement = (n: AnyNode): n is Element => isTag(n);
export const isTextNode = (n: AnyNode): n is Text => isText(n);
export const textOf = (node: Document | Element | undefined): string => (node ? textContent(node) : "");
export const attr = (el: Element | undefined, name: string): string | undefined => el?.attribs[name];

export function removeAll(selector: string, root: Document): void {
  for (const el of all(selector, root)) removeElement(el);
}

/** Puts text just inside both ends of an element. */
export function pad(el: Element, text: string): void {
  prependChild(el, new Text(text));
  appendChild(el, new Text(text));
}

/** The first sibling after `el` with this tag. */
export function nextOf(el: Element, tag: string): Element | undefined {
  for (let n = el.next; n; n = n.next) if (n.type === "tag" && (n as Element).name === tag) return n as Element;
  return undefined;
}
