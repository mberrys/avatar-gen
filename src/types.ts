import { z } from "zod";

/**
 * One piece of raw input after intake: a fetched page, a metadata object or a
 * document. Everything downstream works from these, so a run can always be
 * traced back to where each fact came from.
 */
export const SourceKind = z.enum(["url", "metadata", "document"]);
export type SourceKind = z.infer<typeof SourceKind>;

export interface SourceDoc {
  /** Stable id used in fact provenance, e.g. "url:https://x.com/pricing". */
  id: string;
  kind: SourceKind;
  /** URL, file path or "inline". */
  origin: string;
  /** Raw HTML when the source was HTML (pages and .html documents). */
  html?: string;
  /** Plain text, for text heuristics and later for the LLM prompt. */
  text: string;
  /** Parsed object when the source was structured metadata. */
  data?: Record<string, unknown>;
  /** The page the person pointed us at, as opposed to a crawled subpage. */
  primary?: boolean;
  /** Problems met while reading this source (non-fatal). */
  warnings: string[];
}

/** A fact with provenance: which sources said it, and how much we trust it. */
export interface Fact<T> {
  value: T;
  sources: string[];
  /** 1 = stated in metadata by a person; lower = inferred from page or doc text. */
  confidence: number;
  /** The cheapest price plan that has it. Absent when no page ties it to a plan. */
  plan?: string;
  /** The products it was said about, on a site that sells several. Absent when it holds for all of them. */
  products?: string[];
}

export const PricingModel = z.enum([
  "free",
  "freemium",
  "subscription",
  "one-time",
  "usage",
  "enterprise",
  "unknown",
]);
export type PricingModel = z.infer<typeof PricingModel>;

export interface PriceTier {
  name?: string;
  price: string;
  period?: string;
  /** What a plan builds on, e.g. "everything in Plus". */
  includes?: string;
}

/**
 * Everything we know about the product, extracted without any paid call.
 * Lists hold deduplicated items, each with its own provenance.
 */
export interface ProductFacts {
  name?: Fact<string>;
  tagline?: Fact<string>;
  description?: Fact<string>;
  category?: Fact<string>;
  audience: Fact<string>[];
  problems: Fact<string>[];
  features: Fact<string>[];
  benefits: Fact<string>[];
  useCases: Fact<string>[];
  pricingModel?: Fact<PricingModel>;
  priceTiers: Fact<PriceTier>[];
  socialProof: Fact<string>[];
  competitors: Fact<string>[];
  platforms: Fact<string>[];
  brandColors: Fact<string>[];
  brandVoice: Fact<string>[];
  /** Only from metadata a person wrote, and absent when none was given. */
  customerEvidence?: Fact<string>[];
  /** Words of usable text per source, for the thin-input check. */
  corpus: { sourceId: string; words: number }[];
  warnings: string[];
}

/**
 * Loose metadata a person can hand us instead of (or on top of) a page.
 * Unknown keys are kept and passed through to the persona prompt in step 2.
 */
export const ProductMetadata = z
  .object({
    name: z.string(),
    tagline: z.string(),
    description: z.string(),
    category: z.string(),
    audience: z.union([z.string(), z.array(z.string())]),
    problems: z.union([z.string(), z.array(z.string())]),
    features: z.union([z.string(), z.array(z.string())]),
    benefits: z.union([z.string(), z.array(z.string())]),
    useCases: z.union([z.string(), z.array(z.string())]),
    pricing: z.unknown(),
    pricingModel: PricingModel,
    competitors: z.union([z.string(), z.array(z.string())]),
    platforms: z.union([z.string(), z.array(z.string())]),
    brandColors: z.union([z.string(), z.array(z.string())]),
    brandVoice: z.union([z.string(), z.array(z.string())]),
    socialProof: z.union([z.string(), z.array(z.string())]),
    /** What the team knows about real customers: order value, repeat rate, what they switched from. */
    customerEvidence: z.union([z.string(), z.array(z.string())]),
  })
  .partial()
  .passthrough();
export type ProductMetadata = z.infer<typeof ProductMetadata>;
