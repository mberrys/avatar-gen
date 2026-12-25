import { hexToRgb, type AvatarSpec } from "../persona/schema.js";

/**
 * Colour slots of the baked parts, filled from a persona.
 *
 * `faceColors` is a port of style-reference/face_colors.py (the approved rule): features
 * follow the skin tone so they stay readable on every skin. A test holds the two equal.
 */

/** Halves go to the even neighbour, as in Python, so the port is exact. */
const round = (x: number) => (x % 1 === 0.5 ? 2 * Math.round(x / 2) : Math.round(x));
const toHex = (rgb: readonly number[]) =>
  "#" + rgb.map((c) => Math.max(0, Math.min(255, round(c))).toString(16).padStart(2, "0")).join("");
const linear = (c: number) => (c / 255 <= 0.04045 ? c / 255 / 12.92 : ((c / 255 + 0.055) / 1.055) ** 2.4);

export const linearRgb = (hex: string) => hexToRgb(hex).map(linear) as [number, number, number];

export function luminance(hex: string): number {
  const [r, g, b] = linearRgb(hex);
  return 0.2126 * r + 0.7152 * g + 0.0722 * b;
}

export function contrast(a: string, b: string): number {
  const [x, y] = [luminance(a), luminance(b)].sort((p, q) => q - p) as [number, number];
  return (x + 0.05) / (y + 0.05);
}

const mix = (a: string, b: string, t: number) => {
  const [p, q] = [hexToRgb(a), hexToRgb(b)];
  return toHex(p.map((c, i) => c + (q[i]! - c) * t));
};
const shade = (hex: string, f: number) => toHex(hexToRgb(hex).map((c) => c * f));

/** Moves `color` toward `toward` until it reads against the skin. */
function push(color: string, skin: string, floor: number, toward: string): string {
  for (let i = 0; i <= 20; i++) {
    const c = mix(color, toward, i / 20);
    if (contrast(c, skin) >= floor) return c;
  }
  return toward;
}

const EYE = "#1b1420";
const LIGHT = "#f4ece2";
const DARK = "#1e1a1c";
const WARM_BROW = "#d2a67c";

export interface FaceColors {
  eye: string;
  glint: string;
  /** Deep skin only: a light ring behind the eye. */
  eye_ring: string | null;
  brow: string;
  mouth: string;
  cheek: string;
  nose: string;
  glasses: string;
}

export function faceColors(skin: string, hair: string, palette: { secondary: string; accent: string }): FaceColors {
  const deep = luminance(skin) < 0.18;
  return {
    eye: EYE,
    glint: "#ffffff",
    eye_ring: deep ? push(mix(skin, LIGHT, 0.45), EYE, 3, LIGHT) : null,
    brow: push(hair, skin, 2, deep ? WARM_BROW : DARK),
    mouth: deep ? push(mix(skin, "#d88a78", 0.5), skin, 2, "#f0b4a4") : push(mix(skin, "#6a2a28", 0.7), skin, 3, "#4a1e1e"),
    cheek: mix(skin, deep ? "#c9523f" : "#e8604f", deep ? 0.42 : 0.5),
    nose: push(skin, skin, 1.16, deep ? LIGHT : "#8a4a3a"),
    glasses: ["#242430", palette.secondary, palette.accent, "#d9d2c8"].find((c) => contrast(c, skin) >= 2.5) ?? (deep ? LIGHT : DARK),
  };
}

const LIMB = "#dfe2e8";
const NAVY = "#39415c";
const KHAKI = "#b59e7d";
const CANVAS = "#eadfc8";

/** Blue, green, pink or purple hair. Its brows are drawn near-black, as dyed hair rarely has dyed brows. */
function isDyed(hair: string): boolean {
  const rgb = hexToRgb(hair);
  const [r, g, b] = rgb as [number, number, number];
  const spread = Math.max(...rgb) - Math.min(...rgb);
  return spread > 60 && !(r >= g && g >= b);
}

/**
 * The clay colour for a skin tone. The lightest Monk swatches are close to white, and a whole
 * head lit in them reads as albinism nobody asked for, so they are warmed with peach: most at
 * the top of the scale, none from #d7bd96 down. Every tone stays distinct.
 */
export function claySkin(tone: string): string {
  return mix(tone, "#e5a47a", 0.33 * Math.max(0, Math.min(1, (luminance(tone) - 0.55) / 0.3)));
}

/** Slot name -> colour. A slot mapped to null is not drawn. */
export function slotColors(spec: AvatarSpec): Record<string, string | null> {
  const top = spec.outfit.color;
  const skin = claySkin(spec.skinTone);
  // The tee under an apron: pale, unless the apron is.
  const shirt = contrast(top, "#f3efe8") < 1.6 ? "#5b6b8c" : "#f3efe8";
  const { primary, secondary, accent } = spec.palette;
  const scarf = [accent, secondary, primary, "#f3efe8"].find((c) => contrast(c, top) >= 1.4) ?? "#2d2d3a";
  const tote = contrast(top, CANVAS) < 1.2 ? secondary : CANVAS;
  const stripe = contrast(top, "#f3efe8") < 1.6 ? NAVY : "#f3efe8";
  const wears = (a: AvatarSpec["accessories"][number]) => spec.accessories.includes(a);
  return {
    ...faceColors(skin, isDyed(spec.hair.color) ? shade(spec.hair.color, 0.35) : spec.hair.color, spec.palette),
    grip: spec.assistive.includes("prosthetic-arm") ? LIMB : skin,
    limb: LIMB,
    limb_dark: "#3b404d",
    aid: [spec.palette.accent, spec.palette.secondary, "#f3efe8", "#2d2d3a"].find((c) => contrast(c, skin) >= 1.8)!,
    beard: isDyed(spec.hair.color) ? shade(spec.hair.color, 0.35) : spec.hair.color,
    stubble: push(mix(skin, isDyed(spec.hair.color) ? shade(spec.hair.color, 0.35) : spec.hair.color, 0.16), skin, 1.12, DARK),
    covering: spec.palette.secondary,
    covering85: shade(spec.palette.secondary, 0.85),
    ear: wears("headphones") ? null : skin,
    ear_in: wears("headphones") ? null : mix(skin, luminance(skin) < 0.18 ? "#c9523f" : "#c8604f", 0.22),
    skin,
    hair: spec.hair.color,
    hair_fade: mix(shade(spec.hair.color, 0.8), skin, 0.18),
    hair_buzz: mix(spec.hair.color, skin, 0.3),
    // Drawstrings would tangle with a lanyard or a scarf.
    cord: wears("lanyard") || wears("scarf") ? null : "#f3efe8",
    pants: contrast(top, NAVY) < 1.6 ? KHAKI : NAVY,
    legwear: spec.outfit.top === "hoodie" ? shade(top, 0.45) : contrast(top, NAVY) < 1.6 ? KHAKI : NAVY,
    sole: "#f3efe8",
    top,
    top85: shade(top, 0.85),
    top45: shade(top, 0.45),
    // A suit has pinstripes: thinner (stripes.ts) and quieter.
    stripe: spec.outfit.top === "blazer" ? mix(top, stripe, 0.6) : stripe,
    scarf,
    scarf85: shade(scarf, 0.82),
    tote,
    tote85: shade(tote, 0.8),
    coffee: "#5b3a26",
    lens: "#3f5a86",
    shirt,
    shirt85: shade(shirt, 0.85),
    primary: spec.palette.primary,
    secondary: spec.palette.secondary,
    secondary85: shade(spec.palette.secondary, 0.85),
    accent: spec.palette.accent,
    prop: spec.prop.color,
    prop85: shade(spec.prop.color, 0.85),
    print: [primary, secondary, "#ffffff", "#2d2d3a"].find((c) => contrast(c, spec.prop.color) >= 1.8)!,
    dark: "#2d2d3a",
    white: "#ffffff",
    screen: "#dfe9f5",
    zip: "#e6e3dc",
    pencil: "#f2b632",
    wood: "#8a5a36",
    metal: "#c3c9d2",
    tire: "#2b2d36",
    chair: spec.palette.secondary,
  };
}

const FINISH: Record<AvatarSpec["material"], number> = { clay: 0.88, plasticine: 0.7, "soft-vinyl": 0.45 };
/** Slots that are glossier than the clay whatever the finish. */
const GLOSSY: Record<string, number> = { eye: 0.35, glint: 0.3, glasses: 0.4, mouth: 0.5, prop: 0.55, screen: 0.4, limb: 0.5, limb_dark: 0.5, metal: 0.4, chair: 0.55, aid: 0.45, wood: 0.6, zip: 0.5, coffee: 0.35, lens: 0.25 };

export function roughness(slot: string, material: AvatarSpec["material"]): number {
  return Math.min(FINISH[material], GLOSSY[slot] ?? 1);
}

/**
 * Under one key light, deep skin renders far darker than its swatch and loses its shape.
 * Light a little of its own colour back, more the deeper it is; none from mid tones up.
 */
export function skinGlow(slot: string, color: string, skin = color): number {
  if (!["skin", "ear", "grip"].includes(slot) || color !== skin) return 0;
  return 0.6 * Math.max(0, Math.min(1, (0.12 - luminance(color)) / 0.09));
}
