import { hexToRgb, type AvatarSpec, type AvatarStyling } from "./schema.js";
import { identitySeed } from "./identity.js";

/**
 * Keeps the personas of a product from dressing alike.
 *
 * Each persona is a separate call, so the model cannot see what the others wear, and it gives
 * nearly everyone the same garment in the brand's first colour: in the 100 audit personas every
 * ThermoWorks buyer wore a plain apron and every Away buyer slate blue. Code can see the others.
 * The model's choice fits the situation, so it stays unless others already wear it, and a garment
 * only gives way to one that would do in the same situation.
 */

export type Outfit = AvatarSpec["outfit"];
type Top = Outfit["top"];

export interface Worn {
  /** Outfits of the same set so far. */
  set?: Outfit[];
  /** Outfits of the product's other saved personas. They count, but less. */
  saved?: Outfit[];
}

/** What could be worn instead, best first; only garments the parts kit can draw. */
const INSTEAD: Partial<Record<Top, Top[]>> = {
  jacket: ["hoodie", "sweater"],
  blazer: ["shirt", "sweater"],
  apron: ["shirt", "tee", "sweater"],
  hoodie: ["sweater", "tee", "shirt"],
  sweater: ["hoodie", "shirt", "tee"],
  tee: ["shirt", "hoodie", "sweater"],
  shirt: ["sweater", "tee", "hoodie"],
};
const STRIPED: readonly Top[] = ["tee", "sweater", "shirt", "hoodie"];

/** Everyday cloth colours for when the brand's own run out: cream, navy, charcoal, rust, pale blue. */
const CLOTH = ["#eee4d0", "#39415c", "#4b4c54", "#b5654a", "#9db4c6"];

const CLOTHES = /\b(?:outfits?|cloth(?:es|ing)|wear(?:s|ing)?|dress(?:ed)?|garments?|stripes?|striped|tees?|t-?shirts?|hoodies?|sweaters?|jumpers?|shirts?|blazers?|aprons?|lab[- ]coats?|coats?|jackets?|overalls)\b/i;
/** True when the text is about clothes, so a team's request keeps what the model made of it. */
export const namesClothes = (text: string) => CLOTHES.test(text);

const mix = (a: string, b: string, t: number) => {
  const [p, q] = [hexToRgb(a), hexToRgb(b)];
  return "#" + p.map((c, i) => Math.round(c + (q[i]! - c) * t).toString(16).padStart(2, "0")).join("");
};

function oklab(hex: string): number[] {
  const [r, g, b] = hexToRgb(hex).map((c) => (c / 255 <= 0.04045 ? c / 255 / 12.92 : ((c / 255 + 0.055) / 1.055) ** 2.4)) as [number, number, number];
  const l = Math.cbrt(0.4122214708 * r + 0.5363325363 * g + 0.0514459929 * b);
  const m = Math.cbrt(0.2119034982 * r + 0.6806995451 * g + 0.1073969566 * b);
  const s = Math.cbrt(0.0883024619 * r + 0.2817188376 * g + 0.6299787005 * b);
  return [
    0.2104542553 * l + 0.793617785 * m - 0.0040720468 * s,
    1.9779984951 * l - 2.428592205 * m + 0.4505937099 * s,
    0.0259040371 * l + 0.7827717662 * m - 0.8086757660 * s,
  ];
}

/** 1 for the same colour, 0 for colours nobody would mix up. */
export function likeness(a: string, b: string): number {
  const [p, q] = [oklab(a), oklab(b)];
  return Math.max(0, 1 - Math.hypot(...p.map((x, i) => x - q[i]!)) / 0.22);
}

export interface DressOptions {
  worn: Worn;
  /** Same seed, same choice. */
  seed: number;
  /** Clothes in the colour of the skin look like none. */
  skinTone: string;
}

/** The outfit for one persona: the cheapest of the garments, colours and patterns that would do. */
export function chooseOutfit(styling: Pick<AvatarStyling, "outfit" | "palette" | "prop">, { worn, seed, skinTone }: DressOptions): Outfit {
  const { outfit: own, palette, prop } = styling;
  const others = [...(worn.set ?? []).map((o) => ({ o, weight: 1 })), ...(worn.saved ?? []).map((o) => ({ o, weight: 0.8 / worn.saved!.length }))];
  if (!others.length) return own;

  const tops = [own.top, ...(INSTEAD[own.top] ?? [])];
  // The brand's colours first, then paler and deeper ones of its main colour, then everyday cloth.
  const colors = new Map<string, number>();
  const offer = (cost: number, ...list: string[]) => list.forEach((c) => colors.has(c.toLowerCase()) || colors.set(c.toLowerCase(), cost));
  offer(0, own.color);
  offer(0.2, palette.primary, palette.secondary, palette.accent);
  offer(0.4, mix(palette.primary, "#ffffff", 0.5), mix(palette.primary, "#000000", 0.45));
  offer(1.2, ...CLOTH);
  // Stripes suit about one persona in a set; two would look like a team.
  const striped = 3 * others.reduce((sum, { o, weight }) => sum + (o.pattern === "stripes" ? weight : 0), 0) + (identitySeed(`${seed}:stripes`, 0) / 2 ** 32 < 0.4 ? -0.2 : 0.8);
  const total = (score: (o: Outfit) => number) => others.reduce((sum, { o, weight }) => sum + weight * score(o), 0);

  let best = own;
  let lowest = Infinity;
  let n = 0;
  for (const [t, top] of tops.entries()) {
    // Two of a set may share a garment; a third looks like a uniform.
    const sameTop = total((o) => (o.top === top ? 1 : 0));
    const topCost = 1.2 * sameTop + (t ? 1.4 + 0.2 * t : 0);
    for (const [color, extra] of colors) {
      const colorCost =
        3 * total((o) => likeness(o.color, color)) +
        extra +
        2 * likeness(color, palette.background) +
        2 * likeness(color, skinTone) +
        (prop.kind === "none" ? 0 : 2 * likeness(color, prop.color));
      for (const pattern of own.pattern === "plain" && STRIPED.includes(top) ? (["plain", "stripes"] as const) : [own.pattern]) {
        const cost = topCost + colorCost + (pattern === own.pattern ? 0 : striped) + 0.6 * (identitySeed(`${seed}:outfit`, n++) / 2 ** 32);
        if (cost < lowest) [best, lowest] = [{ top, color: color === own.color.toLowerCase() ? own.color : color, pattern }, cost];
      }
    }
  }
  return best;
}

/** The styling in its final clothes, with a rationale that does not describe the ones it had. */
export function dress(styling: AvatarStyling, opts: DressOptions): AvatarStyling {
  const outfit = chooseOutfit(styling, opts);
  const { outfit: own, rationale } = styling;
  if (outfit.top === own.top && outfit.color === own.color && outfit.pattern === own.pattern) return styling;
  const kept = rationale.split(/(?<=[.!?])\s+/).filter((s) => !namesClothes(s));
  return { ...styling, outfit, rationale: [...kept, "The clothes were chosen to look different from the other personas of this product."].join(" ") };
}
