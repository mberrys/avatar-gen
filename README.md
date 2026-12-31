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
| 3 | Claymation parts kit + renderer (Three.js → glTF), fed by a JSON avatar spec | **first set of parts done**, more parts to bake |
| 4 | Internal web UI to check a page, make a set, see the avatars, revise and compare versions | **done** |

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
  site-wide pricing/about pages. On a shop's
  front page, which features other products on every visit, it reads the best-seller
  page and the first three products there instead. Pages that only render with JavaScript are
  flagged; `--render` loads them in headless Chromium (Playwright, a dev
  dependency: run `npx playwright install chromium` once).
- **`--meta`**: a JSON object. Keys are forgiving (`targetAudience`, `icp`,
  `pain_points`, `brand_colors`, `tone`… all map to the right field). See
  `test/fixtures/devtool-meta.json`.
  Add `customerEvidence` (a list of short notes, such as typical order value,
  repeat rate or what customers switched from) if you have it: it is the one
  input that can turn the persona's spending assumptions into supported claims.
  It is sent to the model, so leave out names and other personal details.
- **`--doc`**: `.md`, `.txt`, `.html`, `.pdf`, or `.json` metadata.

Mix them freely. Facts are merged across sources with provenance (which source
said it) and a confidence: 1.0 for metadata a person wrote, ~0.85 for
structured data (JSON-LD, og tags), ~0.7 for prominent page copy, ~0.5 for
regex hits in body text. Facts found in two sources get a small boost.

A fact also keeps what it belongs to. A feature listed under a price plan
carries that plan, and a fact from one product's page carries that product when
the run covers several. The model sees it in brackets, `Audit log [Enterprise
plan]`, so that a persona doesn't expect a $20 plan's feature for $10 or use a
thermometer to weigh flour. In metadata, give the plans their features:
`"pricing": [{"name": "Pro", "price": "$12", "features": ["Audit log"]}]`.

### What preflight checks

Each output has weighted checks. **Required** checks must pass, and the
weighted score must reach `--min-score` (default 0.6). Low-confidence facts
count half. A missing price is reported but neither blocks the run nor lowers
the score: the persona's budget is then `unknown`.

| Output | Required | Also scored |
|---|---|---|
| Interests | who it's for; what it is; 3+ features | use cases, problems |
| Consumption beliefs & preferences | who it's for; value proposition | pricing or business model, problems, competitors, social proof, channels |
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
npm run cli -- persona --meta product.json --doc onepager.md [--count 3] [--request "they now sell to agencies"]
npm run cli -- revise personas/<id> --request "they now sell to platform teams"
npm run cli -- show personas/<id>        # latest; or personas/<id>@1, or a vNNN.json
```

Personas are grounded in marketing segmentation research
([docs/persona-segmentation.md](docs/persona-segmentation.md)). In short: a
landing page carries real signal about **buying situations, jobs and category
norms**, and almost none about a person's psychology or identity; LLM personas
reproduce averages but flatten segments and stereotype identity. So:

- **A persona is a buying situation with a person in it.** Its core is a typed
  `segmentation` block: situation (trigger, when, where, with whom, current
  alternative), job statement, desired outcomes (no scores), the seller's
  forces (push, pull, anxiety, habit), involvement, perceived risk, price
  orientation, adoption stage, category usage, at most two Schwartz values
  reached through an attribute → consequence ladder, and a B2B layer
  (buying-centre role, buy class, existing vendor, systems it must work with,
  company size) only when the facts show a B2B motion.
- **What they can spend and have bought before.** Income and a person's own
  purchase history predict spending best, and a product page shows neither. The
  `spending` block holds them as assumptions to check: purchase history, budget
  relative to the stated price, buying rhythm, spending style (tightwad to
  spendthrift) and what would change the decision. Code keeps history, budget
  and style at `hypothesis` unless a named competitor (history only), customer
  evidence or the team's request backs them. The rules and the reasons are in
  [docs/persona-plan.md](docs/persona-plan.md).
- **Every claim says how it is supported**: `stated`, `inferred`,
  `category-norm` or `hypothesis`, with evidence that must cite a product fact
  key. That includes each goal, frustration and preference (schema 5). `show`
  prints the mix and labels the persona an AI-generated hypothesis.
- **Levels and lengths are set for reading.** The prompt says what each step
  from 1 to 5 means and asks for the range, and gives every text a target length
  (`LENGTHS` in `src/persona/validate.ts`). A text more than a quarter over its target, or
  levels that all sit side by side, is noted with the version and never cut or
  sent back.
- **Identity never reaches the text model.** Name, skin tone, hair, head
  covering, facial hair, body, mobility and assistive devices are drawn in
  code from a seed (`src/persona/identity.ts`) and merged in after the call.
  The model chooses only styling (outfit, prop, pose, palette). A test holds
  that the prompt is byte-identical whatever identity is drawn, and a check
  sends gendered, generational, religious, ethnic, disability and appearance
  words in the text back for repair unless the product facts use them.
- **An inferred 16-personality type**, such as INTJ (Architect), with a reason
  and a slight or clear lean per axis. The model picks one letter per axis after
  it has written the behavioural fields; code derives the type and name
  (`src/persona/personality.ts`). It is always labelled `hypothesis`: a landing
  page holds no personality data and personality predicts buying weakly, so use
  it for tone and empathy, not targeting. An answer that mentions a type in any
  other field is sent back for repair.
- **A set, not one "most likely buyer".** `persona` makes `--count`
  contrasting personas (default 3): one call lists the product's buying
  situations, then code gives each persona a different situation, adoption
  stage, price orientation, usage level and spending style (the usage level is one the situation allows, with a light buyer whenever a situation does), and
  makes one call per persona. The trait pairings change from set to set and skip
  buyers who would contradict themselves. When the persona folder already holds
  personas for the product, the first call is told their situations and looks for
  others, and pairings they already have come last. That is 4 calls for 3 personas, each with at most
  one repair. `--count 1` is a single persona in one call.
- **Clothes that differ.** Separate calls cannot see each other, so the model puts
  nearly every buyer of a brand in the same garment and colour. Code
  (`src/persona/wardrobe.ts`) keeps the model's outfit for the first persona and
  varies the garment, colour or pattern of the others: a garment only gives way
  to one that would do in the same situation, brand colours come first, and
  saved personas of the product count too. A request that mentions clothes is
  left as the model answered it, and a revision keeps the model's outfit.
- Left out on purpose: Big Five, VALS, generation labels, numeric willingness
  to pay and opportunity scores. The evidence does not support filling them
  from a landing page.

`persona` runs preflight first and stops with the missing-inputs report (no
paid call) if it fails. Otherwise it calls DeepSeek in JSON mode, validates
the output with zod and the content checks (`src/persona/validate.ts`), and
saves each persona as `personas/<product>-<name>/v001.json`. If an answer
fails, it makes **one** repair call that lists the errors, then gives up.
Warnings (a stated claim the facts don't back, a persona that drifted from its
cell) are saved with the version and shown, not fatal.

`revise` re-reads the inputs saved with the persona (or new ones you pass),
re-runs preflight, and asks the model to keep the character but change what
the new facts or `--request` call for. The name and look carry over; the model
never sees them. It writes the next file (`v002.json`) with `parentVersion`,
the model's change note, the facts hash, the model, prompt version and token
usage. Earlier versions are never overwritten. Versions saved before schema 2
still load; their claims show as `[unlabelled]`, and revising one fills in
segmentation and provenance. Versions before schema 3 have no personality type;
revising one infers it. Versions before schema 4 have no `spending` block;
revising one fills it. Versions before schema 5 have no labels on goals,
frustrations and preferences; they show "No label" until revised.

See `examples/tracewell-priya-raman/` for a real v1 and v2 from schema 1. Each
took one call, about 2–4k input and 5k output tokens (list price ≈
$0.003–0.004, paid from the Go allowance) and about a minute.

### OpenCode Go

Go rejects chat calls without an `x-opencode-session` header, and asks clients
to send their own user agent. `GuardedLlm` sends `avatar-gen/0.1` and one
session id per instance; each persona run uses a new one, and its repair call reuses it.

## Step 3: 3D avatars

```
npm run cli -- avatar personas/<id>      # writes avatars/<id>-vNNN.html, .glb and .png
```

Free: no model call, and no Blender. The `.html` is one self-contained file (about
1.3 MB) that opens from disk and shows the avatar idling; drag to turn it, or pick
an animation to play. The `.glb` (about 0.5 MB) also carries a 10 s `idle` clip at
30 fps for viewers that only play glTF animations.

How it fits together:

1. **Bake, offline** (`kit/bake.py`, then `kit/pack.ts`): Blender models each part
   once per body or head shape and exports it with anchors (where hands can reach)
   and sockets (where the next part goes). Materials are named colour *slots*
   (`skin`, `top`, `accent`), not colours. The result, `assets/kit/` (45 MB), is committed.
2. **Assemble, on the server** (`src/avatar/assemble.ts`): picks the parts a persona's
   spec names, hangs them on the rig, fills the slots, and embeds the idle program.
   Takes well under a second.
3. **Play, in the browser** (`src/viewer/`, `src/avatar/motion.ts`): Three.js draws it;
   the scheduler from `src/motion/` picks clips, and arms reach by inverse kinematics.

**Parts built so far:** all body shapes, head shapes, expressions and poses; hoodie, tee,
jacket, sweater, apron, shirt and blazer; stripes on any of them; every hairstyle, head covering and kind of facial hair in the schema, so every
identity the program draws has a model; dots, round, sparkle, sleepy eyes and glasses; headphones, cap, lanyard, watch, backpack, scarf and tote bag; laptop,
phone, tablet, shopping bag, notebook, chart board, magnifier, coffee mug, camera and wrench; wheelchair, cane, hearing aids and prosthetic arm.

**No model yet:** lab coat and overalls; earrings; the other 8 props; and dots and logo patterns. If a persona needs one of these, `avatar` stops with exit code 2 and
lists it. It never draws a different part instead, because a wrong hairstyle or a missing
head covering would misrepresent the persona.

**What is worn together** is made to fit: a bun or ponytail sits low under a cap or kippah,
a kippah rises to lie on the hair (a mohawk leaves a gap for it), headphones press an afro down along the band, and a hijab
covers the ears and any hearing aids on them. A cap is left off over a turban or headwrap.

A tote bag or backpack hangs from the push handles of a wheelchair.

**Stripes** are not a model: assembly cuts them into the garment's own surface (`src/avatar/stripes.ts`),
round the body on knits and tees, upright on a shirt and an apron, and as pinstripes on a blazer.

**Light skin** is drawn a little warmer than its swatch (`claySkin` in `src/avatar/colors.ts`):
the palest Monk tones look white on a whole clay head. The persona keeps the original tone.

**The rig** (`src/avatar/rig.ts`): node names match the motion system's channels. Each
arm is two rigid segments that meet at a round elbow. Arms stretch a little for far
reaches, as clay does. A seated avatar rolls its chair and turns the wheels where a standing
one would step or bounce.

**Keeping parts out of each other.** Assembly measures the outline of the finished body
and of the head with its hair (`src/avatar/solid.ts`), and hands, elbows and forearms go around
both in every clip. Parts can also carry pieces that depend on what else is worn: a node called
`torso~bag` is kept only with a backpack and `torso~!bag` only without one (the list of
conditions is in `src/avatar/assemble.ts`). Whoever holds something in the right hand skips clips
that would bring it to their head.

**Clips** (`src/avatar/clips.ts`) are keyed curves, not baked Blender transforms: a hand
pushing up glasses has to land in a different place on every body and head. There are
78 event clips so far out of the library's 173; `assembleAvatar` offers the resolver only what exists.

### Adding a part

Add a builder and a line in `JOBS` in `kit/bake.py`, then:

```
pip install "bpy==5.2.*"                                 # needs Python 3.13
python kit/bake.py out/kit-raw hair-twists               # just the new file (all: ~30 s)
npm run kit:pack
```

Look at a new part next to Priya's avatar, on several heads and bodies and from all sides,
before committing it: a part that is fine alone can still poke through a cap or hide the brows.
`out/kit-raw` is not committed, so run the full bake once before packing. The part's
name is `<slot>-<option>` with the option spelled as in `src/persona/schema.ts`; nothing
else needs registering.

## Step 4: web UI

```
npm run web                        # http://localhost:4173
npm run web -- --root personas-on --port 5000
```

1. **Check a product page.** Free. It says what it found and asks first for the facts a run needs,
   each marked "Needed"; the ones that only sharpen the personas are folded away. If a plain read says too little, it reads the page again in headless Chromium
   (Playwright), and remembers that for later revisions. Documents and customer notes can be added.
2. **Make a set.** The only buttons that spend money are "Make 3 personas", "Make the missing
   personas" and "Make version 2". They say how many model calls they take, with a cost estimate from your saved runs. If the
   model fails on one persona the others are still made, and a button makes only what is missing
   (until the server is restarted). A run can
   only start from a check that passed, and a double click joins the run under way. A run of several
   personas shows the model calls used so far and has "Stop after this persona": the one being
   written is finished and saved, and the rest can be made later with the same button.
3. **See them side by side**, with avatars idling, then open one for every field. Each claim shows
   its label (stated, inferred, category norm, hypothesis) and opens to its evidence. "How to read
   a report" shows every graphic in every state. Every persona of a set fits the page with the
   names pinned above; on a phone two stand side by side and a picker swaps them. Rows where every persona
   on screen says the same are named once above the table and left out of it; "Only what differs"
   brings them back. A persona's
   report keeps its ten sections in a bar at the top. Where most claims of a section carry one
   label, the heading says it once and those rows show the dot alone; the buying situation always
   spells its labels out.
4. **Revise and compare.** A revision re-reads the inputs for free, then writes the next version.
   The comparison matches list items by what they say and marks the words that changed.
5. **Share a report.** "Save as a file" on a persona, a set or a comparison saves what is on screen
   as one .html file with its pictures and fonts inside. It opens without the app, holds no script,
   and prints to PDF. Printing from the app works too: each live avatar stands as a picture while
   the page prints.

It uses the same `personas/` folder and the same code as the command line, so the two mix freely.
Uploads and typed facts are kept in `personas/_inputs/`, because a revision reads them again.
An avatar whose parts are not modelled yet shows what is missing instead of a picture.

It listens on this computer only and refuses requests from other sites, because it has no sign-in
and can spend money. Sharing it with a team needs hosting with a sign-in in front, which is not built.

### One report format

`src/report/model.ts` lists what a report says: ten sections, always in the same order. The persona,
set and comparison pages, the saved file and the terminal all read it, so a new persona field needs
one line there. The kind of value picks the graphic (level, scale, balance or choice), and
`src/web/client/graphics.ts` draws each graphic once. What an older persona lacks, or the inputs did
not say, is named and not left out.

Reports on one product share one backdrop, the one its earliest saved persona was given. It is
applied when shown: the saved files keep the colour the model picked. A request to change the
backdrop in a revision therefore does not show.

## Layout

```
src/
  intake/      url.ts (fetch, crawl, render), files.ts (metadata, md/txt/html/pdf)
  extract/     html.ts (page signals), text.ts (heuristics), plans.ts (price plans and what each adds), facts.ts (merge → ProductFacts)
  preflight/   requirements.ts (rules), index.ts (scoring, report, factsHash), format.ts
  llm/         opencode.ts (OpenAI-compatible client + GuardedLlm)
  persona/     schema.ts (persona, segmentation, avatar spec), prompt.ts, generate.ts (generate/revise), set.ts (contrasting sets), identity.ts (seeded look + name), wardrobe.ts (clothes that differ), validate.ts (content checks), store.ts (versions on disk), format.ts
  motion/      which idle clips play and when
  avatar/      kit.ts (parts index), colors.ts, assemble.ts (persona → .glb), rig.ts, clips.ts, motion.ts (pose at time t), page.ts (standalone page, stills)
  viewer/      Three.js player
  report/      model.ts (what every report says, and in what order)
  web/         server.ts, runs.ts (checks and paid runs), library.ts, diff.ts, client/ (the pages)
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
- Price plans are read from cards and lists ("Everything in Pro, plus:"). The tick marks
  of a comparison table are not read, and a feature praised on another page in other words
  carries no plan.
- Brand colours come from `theme-color` and inline styles only; external CSS
  isn't fetched.
- Scanned PDFs (images only) yield no text and are flagged.

## Idle animation (design prototype)

`src/motion/` turns an avatar spec into an **idle program**: which shared clips play, on which body channels, how often and at what tempo. Parts provide tags (`handheld`, `eyewear`, `dangle`), behaviours require tags, so one clip is shared by every part with the tag, and two parts that meet can unlock a combo (headphones + laptop = typing on the beat). The library lists 177 behaviours (173 clips); the clips themselves are in `src/avatar/clips.ts`. The scheduler deals clips from a shuffle bag, so a typical avatar (54 playable clips) goes about 4 minutes before its first repeat.

```ts
import { resolveIdleProgram, scheduleIdle, IdleScheduler } from "avatar-gen";
const program = resolveIdleProgram(persona.avatar, { personaId });  // < 0.1 ms, ~5-8 KB JSON
const events = scheduleIdle(program, 600);                         // what plays in the first 10 minutes
const live = new IdleScheduler(program, { salt: Math.random() * 2 ** 32 }); // in the player: live.next(t + 10) as playback runs
```

A `ClipSelector` (`src/motion/selector.ts`) can re-weigh the eligible clips once per persona version, so rules, DeepSeek or another model can be compared without touching playback.
