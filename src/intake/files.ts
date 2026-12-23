import { readFile } from "node:fs/promises";
import { extname, relative, resolve, sep } from "node:path";
import { ProductMetadata, type SourceDoc } from "../types.js";
import { htmlToText } from "../extract/html.js";

/** Synonyms people actually use in product metadata, mapped to our keys. */
const KEY_ALIASES: Record<string, string> = {
  productname: "name",
  product: "name",
  title: "name",
  slogan: "tagline",
  headline: "tagline",
  summary: "description",
  about: "description",
  vertical: "category",
  industry: "category",
  targetaudience: "audience",
  customers: "audience",
  icp: "audience",
  users: "audience",
  segments: "audience",
  painpoints: "problems",
  pains: "problems",
  jobs: "useCases",
  usecases: "useCases",
  valueprops: "benefits",
  valueproposition: "benefits",
  price: "pricing",
  plans: "pricing",
  pricingmodel: "pricingModel",
  businessmodel: "pricingModel",
  alternatives: "competitors",
  competition: "competitors",
  channels: "platforms",
  colors: "brandColors",
  brandcolours: "brandColors",
  brandcolors: "brandColors",
  tone: "brandVoice",
  voice: "brandVoice",
  personality: "brandVoice",
  brandvoice: "brandVoice",
  testimonials: "socialProof",
  reviews: "socialProof",
  customerdata: "customerEvidence",
  customernotes: "customerEvidence",
  interviewnotes: "customerEvidence",
};

export function normalizeMetadata(raw: Record<string, unknown>): ProductMetadata {
  const out: Record<string, unknown> = {};
  for (const [k, v] of Object.entries(raw)) {
    const norm = k.replace(/[\s_-]/g, "").toLowerCase();
    const key = KEY_ALIASES[norm] ?? lowerShape[norm] ?? k;
    if (v === null || v === undefined || v === "") continue;
    out[key] = v;
  }
  if (typeof out.pricingModel === "string") out.pricingModel = out.pricingModel.toLowerCase();
  const parsed = ProductMetadata.safeParse(out);
  if (parsed.success) return parsed.data;
  // Keep what parses; drop invalid fields rather than reject the whole object.
  const bad = new Set(parsed.error.issues.map((i) => String(i.path[0])));
  for (const k of bad) delete out[k];
  return ProductMetadata.parse(out);
}

const lowerShape: Record<string, string> = Object.fromEntries(
  Object.keys(ProductMetadata.shape).map((k) => [k.toLowerCase(), k]),
);

export function intakeMetadata(raw: unknown, origin = "inline"): SourceDoc {
  if (!raw || typeof raw !== "object" || Array.isArray(raw)) {
    throw new Error(`metadata from ${origin} must be a JSON object`);
  }
  const data = normalizeMetadata(raw as Record<string, unknown>);
  return {
    id: `metadata:${origin}`,
    kind: "metadata",
    origin,
    data,
    text: metadataToText(data),
    warnings: [],
  };
}

function metadataToText(data: Record<string, unknown>): string {
  return Object.entries(data)
    .map(([k, v]) => `${k}: ${typeof v === "string" ? v : JSON.stringify(v)}`)
    .join("\n");
}

const TEXT_EXT = new Set([".md", ".markdown", ".txt", ".text", ".mdx", ".rst"]);
const HTML_EXT = new Set([".html", ".htm"]);

/** Read a document from disk: markdown, text, HTML, PDF or a JSON metadata file. */
export async function intakeDocument(path: string): Promise<SourceDoc> {
  const ext = extname(path).toLowerCase();
  const id = `document:${docKey(path)}`;
  if (ext === ".json") {
    const raw = JSON.parse(await readFile(path, "utf8"));
    return { ...intakeMetadata(raw, path), id: `metadata:${docKey(path)}` };
  }
  if (ext === ".pdf") {
    const { extractText, getDocumentProxy } = await import("unpdf");
    const pdf = await getDocumentProxy(new Uint8Array(await readFile(path)));
    const text = toLf((await extractText(pdf, { mergePages: true })).text);
    const warnings = text.trim().length < 200 ? [`${path}: very little text extracted; it may be a scanned PDF`] : [];
    return { id, kind: "document", origin: path, text, warnings };
  }
  if (HTML_EXT.has(ext)) {
    const html = await readFile(path, "utf8");
    return { id, kind: "document", origin: path, html, text: htmlToText(html), warnings: [] };
  }
  if (TEXT_EXT.has(ext) || ext === "") {
    // Normalise CRLF (Windows checkouts, Word exports) so line-based parsing works.
    return { id, kind: "document", origin: path, text: toLf(await readFile(path, "utf8")), warnings: [] };
  }
  throw new Error(`unsupported document type ${ext} (${path}); use .md, .txt, .html, .pdf or .json`);
}

function toLf(s: string): string {
  return s.replace(/\r\n?/g, "\n");
}

/** Path relative to the working directory, with / separators, so two files with the same name stay distinct. */
function docKey(path: string): string {
  const rel = relative(process.cwd(), resolve(path));
  return (rel && !rel.startsWith("..") ? rel : resolve(path)).split(sep).join("/");
}
