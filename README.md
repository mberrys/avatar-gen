# avatar-gen

Internal tool for building product personas from a product's landing page,
metadata or documents, and iterating on them as the product changes. Each run
produces:

1. **Interests**
2. **Consumption beliefs and preferences**
3. **A cute, claymation-style 3D avatar** (a JSON spec rendered by our own Three.js parts kit)

Inference uses the opencode API with DeepSeek 4.1 flash.

## Status

| Step | What | State |
|---|---|---|
| 1 | Input intake + preflight check | **this repo, done** |
| 2 | Versioned persona generation (DeepSeek via `GuardedLlm`) | next |
| 3 | Claymation parts kit + renderer (Three.js → glTF), fed by a JSON avatar spec | planned |
| 4 | Internal web UI to run, view, edit and re-run personas | planned |

## Step 1: intake and preflight

```
npm install
npm run cli -- preflight --url https://example.com
npm run cli -- preflight --meta product.json --doc one-pager.pdf
npm run cli -- preflight --url https://example.com --json --out run.json
```

`preflight` costs nothing. It never calls the model. It exits `0` when the
inputs are enough for all three outputs, `2` when they aren't, and prints what
to add.

### Inputs

- **`--url`**: a landing page. It also reads up to 4 same-site pages that look
  like pricing, features, about or customer pages (`--pages N`). On a deep
  product page such as `/features/x` it stays under that path, apart from
  site-wide pricing/about pages. Pages that only render with JavaScript are
  flagged; `--render` loads them in headless Chromium (Playwright, a dev
  dependency: run `npx playwright install chromium` once).
- **`--meta`**: a JSON object. Keys are forgiving (`targetAudience`, `icp`,
  `pain_points`, `brand_colors`, `tone`… all map to the right field). See
  `test/fixtures/devtool-meta.json`.
- **`--doc`**: `.md`, `.txt`, `.html`, `.pdf`, or `.json` metadata.

Mix them freely. Facts are merged across sources with provenance (which source
said it) and a confidence: 1.0 for metadata a person wrote, ~0.85 for
structured data (JSON-LD, og tags), ~0.7 for prominent page copy, ~0.5 for
regex hits in body text. Facts found in two sources get a small boost.

### What preflight checks

Each output has weighted checks. **Required** checks must pass, and the
weighted score must reach `--min-score` (default 0.6). Low-confidence facts
count half.

| Output | Required | Also scored |
|---|---|---|
| Interests | who it's for; what it is; 3+ features | use cases, problems |
| Consumption beliefs & preferences | who it's for; pricing or business model; value proposition | problems, competitors, social proof, channels |
| 3D avatar spec | who it's for; brand voice and/or colours | category, 2+ colours, use context |

There's also a global check of at least 60 words of usable text.
Rules live in `src/preflight/requirements.ts`.

### Spending guard

`GuardedLlm.run(report, facts, { system, task })` is the only path to a paid
call; the chat transport isn't exported. It throws `PreflightBlockedError`
unless the report passed **and** its `factsHash` (values, confidence,
provenance and corpus size) matches the facts given. Callers supply only
product-agnostic instructions; `GuardedLlm` writes the checked facts into the
prompt itself, so a passing report can't be reused for different inputs.
Step 2 builds on this.

### opencode API

```
cp .env.example .env   # optional: the CLI loads ./.env; OPENCODE_API_KEY or RA_OPENCODE_API_KEY from the environment also works
npm run cli -- check-api   # free: lists models, confirms OPENCODE_MODEL exists
```

## Layout

```
src/
  intake/      url.ts (fetch, crawl, render), files.ts (metadata, md/txt/html/pdf)
  extract/     html.ts (page signals), text.ts (heuristics), facts.ts (merge → ProductFacts)
  preflight/   requirements.ts (rules), index.ts (scoring, report, factsHash), format.ts
  llm/         opencode.ts (OpenAI-compatible client + GuardedLlm)
  pipeline.ts  prepareRun(): intake → facts → preflight
  cli.ts
test/          vitest suites + fixtures (fake site, metadata, md, pdf)
```

## Known limits

- Extraction is heuristic by design, so it is free and can run before any
  spend. On big corporate sites it picks up some noise (nav-like cards, generic
  sentences). The preflight still blocks correctly when a key fact is missing.
  Step 2 hands the source text to DeepSeek, which does the real reading.
- Brand colours come from `theme-color` and inline styles only; external CSS
  isn't fetched.
- Scanned PDFs (images only) yield no text and are flagged.
