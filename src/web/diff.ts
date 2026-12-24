import type { Persona } from "../persona/schema.js";
import { personaSections, type Row, type SectionId } from "../report/model.js";

export interface Change {
  kind: "same" | "changed" | "added" | "removed";
  before?: Row;
  after?: Row;
}
export interface SectionDiff {
  id: SectionId;
  title: string;
  /** Which versions were saved before this section existed. */
  absent: { before: boolean; after: boolean };
  changes: Change[];
}
export interface Piece {
  text: string;
  /** True when the other side does not have it. */
  mark: boolean;
}

/** Below this share of common words, two list items are different items, not one that changed. */
const SAME_ITEM = 0.4;

const tokens = (s: string) => s.toLowerCase().match(/[\p{L}\p{N}]+/gu) ?? [];

/** Share of words two texts have in common, 0 to 1. */
export function similarity(a: string, b: string): number {
  const x = new Set(tokens(a));
  const y = new Set(tokens(b));
  if (!x.size || !y.size) return a === b ? 1 : 0;
  let both = 0;
  for (const w of x) if (y.has(w)) both++;
  return (2 * both) / (x.size + y.size);
}

const same = (a: Row, b: Row) => a.text === b.text && a.detail === b.detail && JSON.stringify(a.graphic) === JSON.stringify(b.graphic) && a.provenance === b.provenance;
const pair = (before: Row, after: Row): Change => ({ kind: same(before, after) ? "same" : "changed", before, after });

const summary = (p: Persona): Row => ({ key: "about.summary", label: "Summary", text: p.summary });

/** What differs between two versions, in the order the profile shows it. */
export function diffPersonas(before: Persona, after: Persona): SectionDiff[] {
  const was = personaSections(before);
  return personaSections(after).map((now, i) => {
    const old = was[i]!;
    // A report opens with the summary, outside its sections. A comparison has no such place for it.
    const [a, b] = now.id === "about" ? [[summary(before), ...old.rows], [summary(after), ...now.rows]] : [old.rows, now.rows];
    return { id: now.id, title: now.title, absent: { before: !!old.absent, after: !!now.absent }, changes: diffRows(a!, b!) };
  });
}

export function diffRows(before: Row[], after: Row[]): Change[] {
  const matches = new Map<Row, Row>();
  const free = new Set(before);
  const take = (now: Row, old: Row | undefined) => {
    if (!old) return;
    matches.set(now, old);
    free.delete(old);
  };
  for (const r of after) if (!r.list) take(r, before.find((o) => !o.list && o.key === r.key));
  // List items carry no ids, so the closest pairs are matched first, wherever they moved to.
  const pairs = after
    .filter((r) => r.list)
    .flatMap((r) => before.filter((o) => o.list === r.list).map((o) => ({ r, o, score: similarity(o.text, r.text) })))
    .filter((x) => x.score >= SAME_ITEM)
    .sort((x, y) => y.score - x.score);
  for (const { r, o } of pairs) if (!matches.has(r) && free.has(o)) take(r, o);

  const out: Change[] = after.map((r) => (matches.has(r) ? pair(matches.get(r)!, r) : { kind: "added", after: r }));
  // A removed row goes back next to its old neighbours.
  for (const o of before.filter((x) => free.has(x))) {
    const prev = before.slice(0, before.indexOf(o)).reverse().find((x) => out.some((c) => c.before === x));
    out.splice(prev ? out.findIndex((c) => c.before === prev) + 1 : 0, 0, { kind: "removed", before: o });
  }
  return out;
}

/** Word-level marks for one changed text. Texts with little in common are left unmarked: marking all of it says nothing. */
export function diffWords(before: string, after: string): { before: Piece[]; after: Piece[] } {
  if (similarity(before, after) < SAME_ITEM) return { before: [{ text: before, mark: false }], after: [{ text: after, mark: false }] };
  const a = before.split(/(\s+)/).filter(Boolean);
  const b = after.split(/(\s+)/).filter(Boolean);
  // Longest common subsequence, from the end so the walk below reads forwards.
  const len = Array.from({ length: a.length + 1 }, () => new Uint16Array(b.length + 1));
  for (let i = a.length - 1; i >= 0; i--) {
    for (let j = b.length - 1; j >= 0; j--) {
      len[i]![j] = a[i] === b[j] ? len[i + 1]![j + 1]! + 1 : Math.max(len[i + 1]![j]!, len[i]![j + 1]!);
    }
  }
  const out = { before: [] as Piece[], after: [] as Piece[] };
  const push = (list: Piece[], text: string, mark: boolean) => {
    const last = list.at(-1);
    if (last && last.mark === mark) last.text += text;
    else list.push({ text, mark });
  };
  let i = 0;
  let j = 0;
  while (i < a.length || j < b.length) {
    if (i < a.length && j < b.length && a[i] === b[j]) {
      push(out.before, a[i++]!, false);
      push(out.after, b[j++]!, false);
    } else if (j >= b.length || (i < a.length && len[i + 1]![j]! >= len[i]![j + 1]!)) push(out.before, a[i++]!, true);
    else push(out.after, b[j++]!, true);
  }
  return out;
}
