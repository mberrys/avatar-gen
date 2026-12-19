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
| 1 | Input intake + preflight check | done |
| 2 | Versioned persona generation (DeepSeek via `GuardedLlm`) | **done** |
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

### opencode API

```
cp .env.example .env   # optional: the CLI loads ./.env; OPENCODE_API_KEY or RA_OPENCODE_API_KEY from the environment also works
npm run cli -- check-api   # free: lists models, confirms OPENCODE_MODEL exists
```

## Step 2: personas

```
npm run cli -- persona --meta product.json --doc onepager.md [--request "skew senior"]
npm run cli -- revise personas/<id> --request "they now sell to platform teams"
npm run cli -- show personas/<id>        # latest; or personas/<id>@1, or a vNNN.json
```

`persona` runs preflight first and stops with the missing-inputs report (no
paid call) if it fails. Otherwise it makes one DeepSeek call in JSON mode,
validates the output with zod, and saves `personas/<product>-<name>/v001.json`.
If the output doesn't validate, it makes **one** repair call that lists the
errors, then gives up.

Each persona has:

- **Interests**: topic, why, intensity 1–5, and the product facts it rests on.
- **Consumption beliefs and preferences**: beliefs with strength and evidence;
  pricing, willingness to pay, channels, decision drivers, deal-breakers, trust
  signals, research style, values.
- **Avatar spec** for step 3: closed lists (body, head, hair, eyes,
  expression, outfit, accessories, prop, pose, material) plus a #rrggbb
  palette, so the parts kit never has to guess.

`revise` re-reads the inputs saved with the persona (or new ones you pass),
re-runs preflight, and asks the model to keep the character but change what
the new facts or `--request` call for. It writes the next file (`v002.json`)
with `parentVersion`, the model's change note, the facts hash, the model that
served it and token usage. Earlier versions are never overwritten.

See `examples/tracewell-priya-raman/` for a real v1 and v2. Each took one
call, about 2–4k input and 5k output tokens (list price ≈ $0.003–0.004, paid
from the Go allowance) and about a minute.

### OpenCode Go

Go rejects chat calls without an `x-opencode-session` header, and asks clients
to send their own user agent. `GuardedLlm` sends `avatar-gen/0.1` and one
session id per instance; each persona run uses a new one, and its repair call reuses it.

## Layout

```
src/
  intake/      url.ts (fetch, crawl, render), files.ts (metadata, md/txt/html/pdf)
  extract/     html.ts (page signals), text.ts (heuristics), facts.ts (merge → ProductFacts)
  preflight/   requirements.ts (rules), index.ts (scoring, report, factsHash), format.ts
  llm/         opencode.ts (OpenAI-compatible client + GuardedLlm)
  persona/     schema.ts (persona + avatar spec), prompt.ts, generate.ts (generate/revise), store.ts (versions on disk), format.ts
  pipeline.ts  prepareRun(): intake → facts → preflight
  cli.ts
test/          vitest suites + fixtures (fake site, metadata, md, pdf, a real persona)
examples/      a real persona, v1 and a revised v2
```

## Known limits

- Extraction is heuristic by design, so it is free and can run before any
  spend. On big corporate sites it picks up some noise (nav-like cards, generic
  sentences). The preflight still blocks correctly when a key fact is missing.
  Step 2 sends DeepSeek the extracted facts, not the raw page text, so noise
  in the facts reaches the persona. Sending source text too would mean
  widening the facts hash so the guard still covers it.
- Brand colours come from `theme-color` and inline styles only; external CSS
  isn't fetched.
- Scanned PDFs (images only) yield no text and are flagged.

## Idle animation (design prototype)

`src/motion/` turns an avatar spec into an **idle program**: which shared clips play, on which body channels, how often and at what tempo. Parts provide tags (`handheld`, `eyewear`, `dangle`), behaviours require tags, so one clip is shared by every part with the tag, and two parts that meet can unlock a combo (headphones + laptop = typing on the beat). The library lists 177 behaviours (173 clips); the clips themselves come from the Blender bake. The scheduler deals clips from a shuffle bag, so a typical avatar (54 playable clips) goes about 4 minutes before its first repeat.

```ts
import { resolveIdleProgram, scheduleIdle, IdleScheduler } from "avatar-gen";
const program = resolveIdleProgram(persona.avatar, { personaId });  // < 0.1 ms, ~5-8 KB JSON
const events = scheduleIdle(program, 600);                         // what plays in the first 10 minutes
const live = new IdleScheduler(program, { salt: Math.random() * 2 ** 32 }); // in the player: live.next(t + 10) as playback runs
```

A `ClipSelector` (`src/motion/selector.ts`) can re-weigh the eligible clips once per persona version, so rules, DeepSeek or another model can be compared without touching playback.
