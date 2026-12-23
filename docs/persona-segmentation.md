> Research behind the persona schema (December 2026). The schema and prompt sketches in the Recommendation section were implemented in `src/persona/` with small changes; the code is the reference. One later addition goes beyond this report: an inferred 16-personality type, added at the team's request and always labelled a hypothesis, because the report finds little support for filling personality from a landing page. The spending fields added after it, and the order of work, are in [persona-plan.md](persona-plan.md).

# Ground personas in buying situations, not identities

The segmentation bases with the best evidence are also the ones a landing page can actually support. These are the **buying situation** (category entry points, usage occasions), the **benefit or job sought**, **perceived risk and involvement** (which follow from the category), and in B2B the **buying-centre role and buy class**. The bases that sound most like a "persona" have weak or no support for this use. **Psychographics and personality** typically correlate with purchase at about r ≈ .1–.2. **Schwartz values** predict attitudes better than purchases. **Generational labels** show differences that are "essentially zero in many cases". And the best-replicated finding in brand research is that **buyers of competing brands look alike**, so personality and lifestyle cannot tell one brand's customers from a competitor's. The AI-persona evidence points the same way. LLM "silicon samples" get aggregate direction roughly right (r ≈ .85 on survey-experiment treatment effects). They do badly on **differences between segments**, flatten variety toward stereotype, and portray marked identity groups the way outsiders imagine them. Pew's 2026 test found an average error of about 12 points even for profile-grounded digital twins. No published study has checked personas generated from a landing page alone against real customers. So the tool's output is a structured hypothesis, and the schema should say so field by field. For avatar-gen, that means five changes. Add a typed **segmentation block**: situation, job, desired outcomes, forces, risk, involvement, price orientation, adoption stage, category usage, and an optional B2B layer. Put a **provenance label** on every claim. Generate **a contrasting set of three personas** in place of the single "most likely buyer". Move **identity attributes out of the text model's context completely**. Enforce all of this in code: banned-vocabulary checks, a structural identity-swap test, and set-level contrast checks. Big Five scores, VALS types, generational labels and numeric willingness-to-pay stay out of the schema.

## Only situational and needs-based bases survive scrutiny

The table compares each framework on three things: the strength of its evidence base, how well it predicts real consumption, and whether a model can fill it honestly from a product page. The sections below give the evidence behind each row.

| Framework | Evidence base | Predicts consumption? | Fillable from a landing page? |
|---|---|---|---|
| VALS | Proprietary; no public accuracy metrics | Small, and largely carried by demographics | No. Its "resources" axis is demographic inference under another name |
| Big Five / personality | Strong psychometrics | Weak: \|r\| ≈ .05–.20 for buying; ≈ .35 only for Openness and pro-environmental behaviour | No (individual trait levels) |
| Schwartz values (10) | Strong: 82 countries | Values→attitudes moderate; values→purchase r ≈ .1–.3 | Only as a hypothesis linked to a product attribute (means-end ladder) |
| Benefit / needs, usage situation (Haley, Belk, Dickson) | Classic peer-reviewed frameworks | Basis of sub-category partitions; brand profiles otherwise identical | Yes. Page copy consists of benefit claims for situations |
| JTBD / ODI / four forces | Practitioner; no peer-reviewed validation | Unvalidated (the "86%" claim has no named source) | Statement grammar yes; importance and satisfaction scores no |
| Category entry points | Ehrenberg-Bass and practitioner sources; salience theory peer-reviewed | ~5% lower defection per extra linked CEP (one sponsored B2B study) | Seller-targeted CEPs yes; mental availability metrics no |
| Consumer scales (involvement, perceived risk, price orientation, UTAUT2) | Validated instruments; some meta-analyses | Habit and performance expectancy r ≈ .5 with use; risk −.44 with intention but only −.07 with behaviour | Category-level priors yes; person-level traits no |
| B2B buying centre, buy class | Conceptual (1967–84), with partial empirical support | Role × situation shapes criteria; little quantified | Go-to-market signals yes (by inference) |
| Generational / demographic | Strong evidence *against* generational traits | Near zero | Only stated audience facts and product-relevant life stage |

### Psychographics and personality carry little purchase signal

VALS places US adults on a primary motivation (Ideals, Achievement, Self-Expression) and a resources axis that mixes psychological traits with income and education, giving eight segments from Innovators to Survivors ([SBI VALS framework](https://www.d.umn.edu/~rvaidyan/mktg4731/VALSFramework2002-09.pdf)). Its validation is **proprietary**: SBI cites "proprietary psychometric techniques" and publishes no items, sample sizes or accuracy figures. The main independent test, Novak & MacEvoy (1990), set out to measure how much of the predictive power of VALS and of the List of Values is really demographic ([IDEAS/RePEc](https://ideas.repec.org/a/oup/jconrs/v17y1990i1p105-09.html)). The notes recall that LOV's advantage vanished once demographics were added and that VALS's extra power was small [not re-verified]. That bears directly on avatar-gen. If the model sets a "resources" level from a price tier, it is doing demographic inference with a psychographic label on it.

Big Five effects on buying are small. In a single Portuguese study (N = 485), Conscientiousness correlated −.18 with impulse buying and Openness .13. Extraversion and Agreeableness had no significant effect ([Aquino & Lins 2023](https://www.frontiersin.org/journals/psychiatry/articles/10.3389/fpsyt.2023.1179257/full)). The one moderate link is sustainability. Meta-analytic correlations with pro-environmental behaviour are **.35 for Openness and .25 for Agreeableness** ([Soutter & Mõttus 2020](https://core.ac.uk/download/334415001.pdf)). That meta-analysis covers 38 papers and 44,993 participants ([BPS summary](https://bps.org.uk/research-digest/here-are-personality-traits-most-strongly-associated-being-environmentally)). An impulse-buying meta-analysis ranks trait × situation interactions highest, then traits, then situation, with sociodemographics weakest ([Amos et al. 2014](https://ideas.repec.org/a/eee/joreco/v21y2014i2p86-97.html)). So context matters as much as character.

Personality *targeting* is contested. Matz et al. reported up to 50% more purchases from personality-matched Facebook ads, but on absolute conversion rates as low as 0.012% ([PNAS](https://pmc.ncbi.nlm.nih.gov/articles/PMC5715760)). Critics replied that ad-delivery optimisation breaks randomisation ([Eckles, Gordon & Johnson 2018](https://brgordon1.github.io/publication/2018-psychologically-targeted-ads)). Others noted that targeting "won" in only 2 of 5 tests, mostly against deliberately mismatched ads ([Sharp, Danenberg & Bellman 2018](https://pmc.ncbi.nlm.nih.gov/articles/PMC6112709)). The defensible use is to let traits shape *message framing*, never to imply that the persona predicts conversion. One thing the evidence does support is coding the *brand's* personality from its copy. A meta-analysis of 76 samples finds that perceived brand personality is driven partly by communication, and that Sincerity and Competence matter most for brand outcomes ([Eisend & Stokburger-Sauer 2013](https://ideas.repec.org/a/kap/mktlet/v24y2013i3p205-216.html)). That is a property of the product, not of the person, and it fits the existing `brandValues` field.

### Values explain attitudes better than purchases

Schwartz's ten values sit on a circle with two axes: openness to change versus conservation, and self-enhancement versus self-transcendence. The structure is replicated in samples from **82 countries**, and each value is distinguished in at least 90% of them ([Schwartz 2012](https://scholarworks.gvsu.edu/cgi/viewcontent.cgi?article=1116&context=orpc)). That makes it the most defensible values enum available. Its link to behaviour is real but modest. Stimulation and tradition relate strongly to the behaviours that express them, while benevolence, conformity, security and achievement relate only marginally, because social norms push everyone the same way ([Bardi & Schwartz 2003](https://openalex.org/W2112524266)). Even the best-case figures are an upper bound: the ten best-matching everyday behaviours per value averaged a partial r of .32 ([Skimina et al. 2019](https://pmc.ncbi.nlm.nih.gov/articles/PMC6401649)). One study linked value surveys to actual household organic-food purchases. Values explained **52.6% of attitude variance but only 28.8% of purchase share**, and only about 4% of households spent more than 20% of their food budget on organic despite much wider positive attitudes ([Schäufele & Janssen 2021](https://www.frontiersin.org/articles/10.3389/fpsyg.2021.595636/full)). Values also vary far more within countries than between them ([Fischer & Schwartz 2011](https://openalex.org/W2149271141)). Sex differences are tiny, with a **median d of .15** ([Schwartz & Rubel 2005](https://openalex.org/W2049623163)). Inferring values from identity is therefore wrong on the evidence, quite apart from the stereotyping risk.

Means-end chain theory gives the only honest path from a product fact to a value: attribute → consequence → value ([Gutman 1982](https://openalex.org/W1990789191); [Reynolds & Gutman 1988](https://openalex.org/W4412108654)). It has known weaknesses. Interview-induced chains are a central methodological critique ([Grunert & Grunert 1995](https://openalex.org/W1984695681)), and an LLM "laddering itself" is the extreme case of that problem. If values go in the schema at all, each one should carry its ladder and an explicit hypothesis label.

### Buyers differ by situation and variant, not by brand psychology

The strongest finding for persona design comes from Ehrenberg-Bass. Across **700 brands, 60+ consumer-goods categories and 160+ variables**, brand user profiles "seldom differ and seldom change" over 3–6 years. The authors advise marketers to focus on who buys the category and which features buyers want ([Anesbury, Winchester & Kennedy 2017](https://digital.library.adelaide.edu.au/items/ebcc7226-eaf9-4f4a-9d4e-22b8afb1e66b/full)). Uncles et al. report the same across 25 years and 50 categories ([JAR 2012](https://doi.org/10.2501/jar-52-2-252-261)). A credit card positioned for mothers drew 63% women against 60% in the general sample ([Sharp, Tolo & Giannopoulos](https://assets.marketingscience.info/7229.pdf)). Real partitions do appear at the level of functional variants: aspirin brands share buyers with each other more than the duplication law predicts ([Dawes 2017](https://papers.ssrn.com/abstract=3044190)). Most of this evidence comes from consumer packaged goods, and its fit to niche D2C or B2B SaaS is an extrapolation. Even so, it rules out the main thing a single-page persona generator is tempted to do: invent a distinctive psychology for one brand's buyers. Buyer weight is also predictable from category norms. Most buyers of any brand are light buyers, and smaller brands have slightly less loyal ones ([Uncles, Ehrenberg & Hammond 1995](https://doi.org/10.1287/mksc.14.3.g71); [Ehrenberg et al. 1990](https://doi.org/10.1177/002224299005400307)).

What a page *can* support is the situation. Haley argued that benefits sought are the real basis of segments and that demographics are only correlates ([Haley 1968](https://doi.org/10.1177/002224296803200306)). Belk's situational taxonomy covers physical and social surroundings, time, task and antecedent state ([Belk 1975](https://doi.org/10.1086/208627)). Dickson framed segments as person × situation ([Dickson 1982](https://doi.org/10.1177/002224298204600407)). Category entry points turn this into an operational tool. CEPs are "the cues buyers use to access memory when facing a buying situation", generated with the W's: why, when, where, while, with what, with or for whom, and how feeling. In one sponsored study, each extra CEP a buyer linked to their current provider cut defection by about **5%**, significant in 16 of 17 business-insurance products ([Romaniuk 2022, LinkedIn B2B Institute](https://business.linkedin.com/content/dam/lem/business/en/advertise/resources/b2b-institute/b2bi-cepinb2b-final.pdf)). That figure comes from a white paper, not a peer-reviewed journal. Yankelovich & Meer's practitioner review reached the same verdict from the other side. "Type" segments such as "High-Tech Harry" help advertising but do not predict buying, and only 14% of companies got real value from their segmentation work ([CBS summary](https://www.cbsnews.com/news/rediscovering-market-segmentation)).

Jobs-to-be-done is useful as a *grammar* but unproven as a *predictor*. The ODI statement formats are well defined: a job is verb + object + context, and a desired outcome is direction + metric + object + context ([Strategyn](https://strategyn.com/jobs-to-be-done/); [Wikipedia ODI](https://en.wikipedia.org/wiki/Outcome-Driven_Innovation)). Strategyn's "86% success rate" is called "independently verified", but no verifier is named. The notes found no peer-reviewed test of the opportunity algorithm or of the four forces of push, pull, anxiety and habit ([jobstobedone.org](https://jobstobedone.org/the-four-forces/)). Opportunity scores also need survey ratings of importance and satisfaction, so a model cannot produce them. A landing page's pain-point copy, promises, FAQ and guarantees encode the *seller's intended* forces. They should be stored as seller claims.

### Validated consumer scales give coarse, category-level fields

Several validated constructs can be derived from category and price rather than from the person. Laurent & Kapferer built their involvement profile (interest, pleasure, sign value, risk importance, risk probability) specifically to show that categories differ ([JMR 1985](https://doi.org/10.1177/002224378502200104)). Jacoby & Kaplan's perceived-risk components (financial, performance, physical, psychological, social, plus time) follow almost directly from what is being sold ([OpenAlex](https://openalex.org/W195237934)). Price orientation splits into price consciousness, value consciousness, sale proneness, a price-quality schema and prestige sensitivity ([Lichtenstein et al. 1993](https://doi.org/10.1177/002224379303000208)). The behaviour-level calibration matters here. In an innovation-adoption meta-analysis, perceived risk correlated **−.44 with intention but only −.07 with actual adoption**, and demographics barely registered (income .10, age −.07) ([Arts, Frambach & Bijmolt 2011](https://research.vu.nl/ws/files/2894493/Forthcoming%20Frambach%20et%20al%20IJRM-D-09-00261.pdf)). For technology products, habit (r = .56) and performance expectancy (.46) are the strongest correlates of use ([Blut et al. 2022](https://durham-repository.worktribe.com/OutputFile/1276203)). A persona's risk profile is therefore a good guide to the *objections it voices*, and a poor guide to whether it buys. Person-level traits such as need for cognition, maximising and susceptibility to influence vary widely within any audience. They cannot be inferred from a product, and some have weak psychometrics: four of the eight Consumer Styles Inventory factors had alphas of only .48–.55 ([Massey review](https://mro.massey.ac.nz/server/api/core/bitstreams/44971f33-3b98-4e21-ad0e-0601e54ee984/content)). If they are used at all, they belong as axes to *vary deliberately* across a set, not as facts to infer.

## B2B personas are a role in a buying situation, and generations predict nothing

B2B segmentation runs from observable firmographics inward to personal traits. Bonoma & Shapiro's nested model advises starting with the outer nests (industry, size, operating variables, purchasing approach) and moving inward only as far as the cost of data allows ([Bonoma & Shapiro 1984](https://doi.org/10.1016/0019-8501(84)90021-x)). Webster & Wind's buying-centre roles (users, influencers, buyers, deciders, gatekeepers) are separate from job titles ([Webster & Wind 1972](https://doi.org/10.1177/002224297203600204)). Sheth explains why roles hold different criteria: background, information sources and perceptual distortion ([Sheth 1973](https://doi.org/10.1177/002224297303700408)). Buy classes have partial empirical support. New tasks bring greater information needs, as predicted, but "seriousness of consideration of alternatives" emerged as a separate dimension ([Anderson, Chu & Weitz 1987](https://scilit.com/publications/5f7268001a12086a4eff7d509a1b80e1)). The novelty, complexity and importance of a purchase drive the size and influence of the buying centre ([McQuiston 1989](https://doi.org/10.1177/002224298905300205)). Personal and career risk is the bridge to individual psychology. Its relievers (references, trials, supplier reputation) show up as landing-page signals ([Mitchell 1995](https://doi.org/10.1111/j.1467-8551.1995.tb00089.x)). The popular numbers come from consultancies and disagree with each other. Buying-group size is "six to 10" for Gartner and about 11 for Challenger, against an academic mean of about 4 [the 1992 academic figure is not re-verified against the primary paper]. Treat these as flavour, not parameters ([Challenger](https://challengerinc.com/the-challenger-customer-profiles/); [McKinsey 2023](https://www.mckinsey.com/industries/technology-media-and-telecommunications/our-insights/from-product-led-growth-to-product-led-sales-beyond-the-plg-hype?cid=soc-web)). A landing page does reveal the go-to-market motion. A free tier points to an individual initiator and a low-stakes purchase. "Contact sales" and SOC 2 badges point to gatekeepers and a large buying centre. "Migrate from X" pages point to a modified rebuy. Each of these mappings is an inference: no study validates website signals against actual buying-centre composition.

Generational segmentation fails on the evidence. The National Academies concluded that categorising needs by generation "is not supported by research". People differ as much within a generation as between generations, and cross-sectional designs cannot separate age, period and cohort ([NAS 2020](https://www.nationalacademies.org/news/2020/07/categorizing-workers-needs-by-generation-such-as-baby-boomers-or-millennials-is-not-supported-by-research-or-useful-for-workforce-management)). A meta-analysis of 19,961 workers found differences "essentially zero in many cases" ([Costanza et al. 2012](https://link.springer.com/article/10.1007/s10869-012-9259-4)). Pew now avoids default generation labels to "avoid reinforcing harmful stereotypes" ([Pew 2023](https://www.pewresearch.org/short-reads/2023/05/22/how-pew-research-center-will-report-on-generations-moving-forward/)). Age can legitimately enter a persona only as a concrete, product-relevant life situation, such as a first-time home buyer for a mortgage tool.

## Synthetic personas reproduce aggregates but miss segments and flatten identity

The positive results for LLM simulation all sit at the aggregate level. GPT-4 predicted 476 treatment effects from 70 pre-registered survey experiments at **r = 0.85**, and at 0.90 on unpublished studies ([Hewitt et al., Stanford](https://ai4pb.stanford.edu/projects/predicting-results-of-social-science-experiments-using-large-language-models)). LLM brand-perception maps agreed with survey maps above 75% in some categories ([Li et al. 2024, Marketing Science](https://econpapers.repec.org/RePEc:inm:ormksc:v:43:y:2024:i:2:p:254-266)). Interview-grounded agents built from 2-hour interviews reached about 85% of participants' own test-retest accuracy on the General Social Survey [Park et al. 2024, not re-verified] ([vendor guide citing it](https://societies.ai/guides/public-opinion-simulation)). That grounding is hours of real data per person. A landing page is nowhere near it.

The negative results hit exactly what avatar-gen produces: individual personas conditioned on segment and identity. In Brand, Israeli & Ngwe's tests, LLM willingness-to-pay was "often inaccurate, and in some cases the sign is wrong". Fine-tuning on same-category surveys helped, but **did not improve alignment for new categories or for differences between customer segments** ([HBS working paper](https://papers.ssrn.com/abstract=4395751)). Pew's independent 2026 test gave digital twins real panelists' demographics and political typology. The best model still averaged **about 12 points of error**, error did not shrink for any subgroup, and answers clustered toward near-unanimity within groups. For example, 97% of synthetic Hispanic respondents said they would follow the World Cup, against 42% of real ones ([Pew Data Labs 2026](https://www.pewresearch.org/data-labs/2026/09/30/how-well-synthetic-samples-replicate-public-opinion.md)). On identity, LLM personas for marked groups contain more stereotypes than human-written ones, plus othering and exoticising language ([Cheng, Durmus & Jurafsky 2023](https://aclanthology.org/2023.acl-long.84)). Across 3,200 humans and 16 identities, LLM answers resembled what *out-group* members imagine, and they were less varied than human answers on nearly every measure ([Wang, Morgenstern & Dickerson 2025](https://arxiv.org/html/2402.01908v3)). Wang et al. also found that non-demographic personas gave as much response variety as demographic ones, so removing identity from the prompt costs little. Persona variables explain under 10% of variance in human annotations, and persona prompting helps only as far as those variables actually correlate with the outcome ([Hu & Collier 2024](https://aclanthology.org/2024.acl-long.554)). In a persona-specific study, participants rated GPT-4o personas as clearer and more relatable than expert-written ones, but also more stereotypical, and **every AI persona had a white-collar tech, business or management job** ([Lazik et al. 2025](https://arxiv.org/html/2501.04543v2)). Practitioner tests agree. Nielsen Norman Group found synthetic users "too shallow to be useful" against three real studies [second-hand; original not fetched] ([Zurb summary](https://radar.zurb.com/article/nielsen-norman-synthetic-users-were-too-shallow-to-be-useful-against-three-real-studies)). Vendor accuracy claims of 85–96% use incompatible metrics and are self-reported ([societies.ai](https://societies.ai/guides/public-opinion-simulation)). Do not use them as benchmarks.

Best practice has converged across these sources. Sarstedt et al.'s peer-reviewed guidelines are: never take output at face value; benchmark against human data; use several models or prompt variants and compare output distributions; and add real context through retrieval or fine-tuning ([Sarstedt et al. 2024](https://doi.org/10.1002/mar.21982)). ESOMAR's 20 Questions is a usable documentation checklist covering provenance, model version, validation and limits ([ESOMAR](https://esomar.org/newsroom/esomar-launches-20-questions-to-help-buyers-of-ai-based-services-for-market-research-and-insights)). An analysis of 83 persona prompts found that most generate a *single* persona in JSON with demographics in nearly every one ([Salminen, Amin & Jansen 2025](https://arxiv.org/abs/2508.13047v1)). That describes avatar-gen today. Persona research titles indicate that small sets under-represent diverse populations ([QCRI list](https://persona.qcri.org/persona-research)). For images, more realism raises credibility and empathy but invites stereotyping. Semi-realistic "realistic cartoons" did worse than both photos and clearly stylised cartoons, and stripping extraneous cues reduces stereotyping ([Salminen et al. CHI 2021](http://www.bernardjjansen.com/uploads/2/4/1/8/24188166/3411764.3445360.pdf)). A toy-like claymation figure sits on the safe side of that trade-off. It gives up some credibility in exchange for fewer stereotype cues.

## Recommendation: a situation-first schema, a contrast set, and identity outside the prompt

### What the evidence supports filling from a landing page

The current schema mixes well-grounded fields with fields the evidence does not support. The facts the extractor already produces (`audience`, `problems`, `features`, `benefits`, `useCases`, `pricingModel`, `priceTiers`, `socialProof`, `competitors`, `platforms`, `brandVoice`) map closely onto the situational and needs-based constructs. They do not map onto personal psychology.

| Field | Fill from page? | Default provenance | Why |
|---|---|---|---|
| Buying situation / CEP, current alternative | Yes | stated or inferred | Use-case and problem copy is situational ([Belk](https://doi.org/10.1086/208627); [Romaniuk](https://business.linkedin.com/content/dam/lem/business/en/advertise/resources/b2b-institute/b2bi-cepinb2b-final.pdf)) |
| Job statement, desired outcomes (no scores) | Yes, as grammar | inferred | Benefits map to outcomes; importance scores need surveys |
| Forces (push, pull, anxiety, habit) | Seller claims only | stated | Pain copy, FAQ and guarantees are the seller's intent |
| Perceived-risk profile, involvement | Yes, from the category | category-norm | Category drives both ([Laurent & Kapferer](https://doi.org/10.1177/002224378502200104)) |
| Price orientation, adoption stage, category usage | A prior only; vary across the set | category-norm or hypothesis | Tier and newness set a prior; individuals vary; most buyers are light |
| B2B role, buy class, decision criteria | Yes, from go-to-market signals | inferred | A heuristic mapping, not validated |
| Value emphasis (Schwartz, max 2) | Only with an attribute→consequence ladder | hypothesis | Values→purchase r ≈ .1–.3 |
| `brandValues` | Yes, from brand voice and copy | inferred | Brand personality is communication-driven |
| `willingnessToPay` | Only relative to stated tiers | stated or inferred | LLM WTP is often wrong-signed |
| `demographics` | Only stated audience facts and life stage | stated | Demographics barely predict; LLMs default to white-collar jobs |
| `interests` (hobbies, media) | No, except category-adjacent ones | hypothesis | Nothing in the evidence links product facts to personal hobbies or media habits |
| Big Five, VALS type, generation, numeric WTP, ODI scores | No | — | Leave out |

The awkward row is `interests`. It is one of the three required preflight outputs, but it is the least evidence-backed field in the schema. The proportionate fix is to keep it, require each interest to connect to the job or situation, and label anything that does not connect as `hypothesis`. Without that, interests become the place where the model's stereotypes land.

### Schema changes

The diff below adds a provenance label, a typed segmentation block, an optional B2B layer and set metadata. It separates what the model must produce (`PersonaOutput`, strict) from what the store loads (`Persona`, lenient for old versions). The avatar is split so that identity parts are drawn in code and never seen by the text model, while styling parts (outfit, prop, pose, palette) still follow the persona and the brand. The stored `AvatarSpec` shape does not change.

```ts
// ---------- new shared types ----------
/** How a claim is supported. Shown in the UI next to every claim. */
export const Provenance = z.enum([
  "stated",        // the page or the team's request says it; evidence must quote a fact
  "inferred",      // follows from stated facts by a short, explainable step
  "category-norm", // true of buyers in this category generally, not of this brand
  "hypothesis",    // plausible guess to validate with real customers
]);
const Tri = z.enum(["low", "medium", "high"]);
const Grounded = { provenance: Provenance, evidence: Evidence }; // Evidence format unchanged
const graded = <T extends z.ZodTypeAny>(value: T) => z.object({ value, ...Grounded });

export const RISKS = ["financial", "performance", "physical", "psychological", "social", "time"] as const;
export const SCHWARTZ = [
  "self-direction", "stimulation", "hedonism", "achievement", "power",
  "security", "conformity", "tradition", "benevolence", "universalism",
] as const;

// ---------- segmentation: the persona's core, independent of identity ----------
export const BuyingSituation = z.object({   // Belk 1975 + CEP "W's"
  trigger: z.string().min(5),              // why now
  when: z.string().nullable(),
  where: z.string().nullable(),
  withWhom: z.string().nullable(),
  currentAlternative: z.string().min(2),   // incl. "nothing", "a spreadsheet", a competitor
  ...Grounded,
});

export const JobStatement = z.object({      // verb + object + context
  verb: z.string().min(2),
  object: z.string().min(2),
  context: z.string().min(3),
  dimension: z.enum(["functional", "emotional", "social"]),
  ...Grounded,
});

export const DesiredOutcome = z.object({    // no importance/satisfaction numbers, ever
  direction: z.enum(["minimize", "increase"]),
  metric: z.string().min(3),               // time, effort, cost, likelihood, number...
  object: z.string().min(3),
  addressedBy: z.string().nullable(),      // fact ref of the page claim that answers it
  ...Grounded,
});

export const B2BLayer = z.object({
  role: z.enum(["initiator", "user", "influencer", "gatekeeper", "decider", "buyer"]),
  buyClass: z.enum(["new-task", "modified-rebuy", "straight-rebuy"]),
  buyingGroup: z.enum(["solo", "small-team", "committee"]),
  decisionCriteria: z.array(z.string()).min(1).max(5),
  careerRisk: Tri,
  ...Grounded,
});

export const Segmentation = z.object({
  situation: BuyingSituation,
  job: JobStatement,
  outcomes: z.array(DesiredOutcome).min(1).max(4),
  forces: z.object({                       // seller-claimed: always provenance "stated"
    push: z.array(z.string()).max(3),
    pull: z.array(z.string()).max(3),
    anxiety: z.array(z.string()).max(3),
    habit: z.array(z.string()).max(3),
    evidence: Evidence,
  }),
  involvement: graded(Tri),
  risk: graded(z.object({ dominant: z.enum(RISKS), also: z.array(z.enum(RISKS)).max(2) })),
  priceOrientation: graded(z.enum(["price-conscious", "value-conscious", "deal-prone", "quality-signal", "prestige"])),
  adoption: graded(z.enum(["innovator", "early-adopter", "early-majority", "late-majority", "laggard"])),
  categoryUsage: graded(z.enum(["light", "medium", "heavy"])),
  valueEmphasis: z
    .array(z.object({
      value: z.enum(SCHWARTZ),
      attribute: z.string().min(3),        // product fact (means-end ladder)
      consequence: z.string().min(5),      // what it does for them
      provenance: z.literal("hypothesis"),
      evidence: Evidence,
    }))
    .max(2)
    .optional(),
  b2b: B2BLayer.optional(),
});

// ---------- changed: claims gain provenance ----------
export const Interest = z.object({
  topic: z.string().min(2),
  why: z.string().min(5),                  // must connect to the job or situation
  intensity: Level,
  ...Grounded,
});
export const Belief = z.object({ statement: z.string().min(5), strength: Level, ...Grounded });

export const Demographics = z.object({     // every field nullable: unknown beats invented
  ageRange: z.string().nullable(),
  occupation: z.string().nullable(),
  lifeStage: z.string().nullable(),        // product-relevant situations only, never generations
  setting: z.string().nullable(),
  ...Grounded,
});

// ---------- avatar split: identity drawn in code, styling chosen by the model ----------
export const AvatarIdentity = AvatarSpec.pick({
  bodyShape: true, headShape: true, skinTone: true, hair: true,
  headCovering: true, facialHair: true, mobility: true, assistive: true,
});
export const AvatarStyling = AvatarSpec.omit({
  bodyShape: true, headShape: true, skinTone: true, hair: true,
  headCovering: true, facialHair: true, mobility: true, assistive: true,
});

/** What the text model must return. Key order matters: segmentation first, no name. */
export const PersonaOutput = z.object({
  segmentation: Segmentation,
  archetype: z.string().min(3),            // situation-based, e.g. "The month-end reconciler"
  claimedAudience: z.string().nullable(),  // the seller's target, labelled as a claim
  tagline: z.string().min(5),
  summary: z.string().min(30),
  demographics: Demographics,
  goals: z.array(z.string()).min(2).max(6),
  frustrations: z.array(z.string()).min(2).max(6),
  interests: z.array(Interest).min(3).max(8),
  consumption: ConsumptionProfile,         // beliefs use the new Belief
  styling: AvatarStyling,
});

/** What the store loads: v1 files lack the new fields, so they stay optional here. */
export const Persona = PersonaOutput.omit({ styling: true }).extend({
  name: z.string().min(2),                 // chosen in code with the identity draw
  segmentation: Segmentation.optional(),
  claimedAudience: z.string().nullable().optional(),
  demographics: Demographics.partial({ provenance: true, evidence: true }),
  interests: z.array(Interest.partial({ provenance: true })).min(3).max(10),
  consumption: ConsumptionProfile.extend({
    beliefs: z.array(Belief.partial({ provenance: true })).min(3).max(8),
  }),
  avatar: AvatarSpec,                      // identity draw + model styling, merged
});

// ---------- PersonaVersion additions ----------
//   schemaVersion: z.number().int().default(1),
//   set: z.object({ setId: z.string(), index: z.number().int(), of: z.number().int(),
//                   contrast: z.record(z.string(), z.string()) }).optional(),
//   generation: z.object({ temperature: z.number(), promptVersion: z.string(),
//                          identitySeed: z.number() }).optional(),
```

The design leaves several things out deliberately. There are no Big Five or VALS fields, because neither is fillable or predictive at the individual level. There are no 19-value Schwartz scores and no ten-value priority vector: a centred priority profile implies a precision a landing page cannot provide, so the schema allows at most two value emphases, each tied to a ladder. There are no ODI opportunity scores or mental-availability metrics, because both need surveys. There is no `consensusStance` (mobilizer, talker, blocker), because its only source is a consultancy. Need for cognition and maximising are absent because they are person-level and weakly measured. Price orientation, adoption and category usage already give the set enough axes to contrast on. A UTAUT2 driver field was considered, but `decisionDrivers` already covers it. Intensity and strength stay on the 1–5 scale for compatibility. The new categorical fields use three levels, because the source scales do not support finer distinctions from page facts.

The key order is not cosmetic. A model writes JSON left to right, so earlier fields condition later ones. Today `name` and `demographics` come before `interests` and `consumption`, which means an identity-coded name steers the behavioural content. Wang et al. found that identity-coded names act on output much as explicit identity labels do ([Wang et al.](https://arxiv.org/html/2402.01908v3)). Putting `segmentation` first and removing `name` from the model's output closes that channel.

### Prompt changes

The new rules replace the current "Rules:" block in `SYSTEM`. The `generatePrompt` task changes from "the most likely primary buyer persona" to a persona built for a contrast cell that code assigns.

```text
Rules:
- You describe a buying situation and the person in it, not an identity. Build the persona in this order: segmentation (situation, job, outcomes, forces, risk, involvement, price orientation, adoption, category usage), then the text fields, then styling.
- Every claim has a provenance:
  "stated" = a product fact or the team's request says it; cite it ("useCases: month-end close").
  "inferred" = follows from cited facts in one short step; cite the facts.
  "category-norm" = true of buyers in this category generally; cite "category: <category>".
  "hypothesis" = a plausible guess the team should test; still cite the nearest fact.
  Use the weakest label that is honest. Never label a guess "stated".
- Forces are the seller's claims: read push from problem copy, pull from benefit copy, anxiety from FAQs, guarantees and trials, habit from the alternative being replaced.
- Desired outcomes use "minimize|increase + metric + object + context". Do not give importance, satisfaction or numeric scores of any kind.
- Most buyers of any brand are light buyers who also buy competitors. Do not give this product's buyers a psychology, lifestyle or values that would set them apart from buyers of its competitors. Differences come from situation, job, product variant and price tier.
- Value emphasis is optional, at most two Schwartz values, always "hypothesis", and only through a ladder: a product attribute, what it does for the person, the value it serves.
- Use "b2b" only if the facts show a team, seat, enterprise, compliance or sales-led motion. Derive the role's criteria from the role and the buying situation, not from personality.
- Demographics: fill a field only from audience facts or a life situation the product itself addresses (for example "first-time home buyer"); otherwise null. Never use generation labels (Gen Z, millennial, boomer...). Do not default to a tech or management job.
- Interests must connect to the job or the situation, and say how in "why". A hobby or media habit the facts do not support is "hypothesis".
- Willingness to pay is relative to the stated price tiers ("would start on the free tier; would pay for Team once a second person needs access"). Do not invent prices or numbers.
- Never mention or imply ethnicity, religion, skin, hair, head covering, disability, mobility aids, gender or age group in any behavioural field. You are not told what the persona looks like and must not guess. If the team's request asks for an identity trait, leave behavioural fields unchanged and say so in changeNote; the avatar is drawn separately.
- Styling (outfit, prop, pose, expression, palette) may follow the persona's situation and the brand. Pick only allowed options.
- Plain, specific language. Reply with one json object matching the schema, no extra keys.

Task: Create the persona for this contrast cell: situation "{situation}", adoption "{adoption}", price orientation "{priceOrientation}", category usage "{categoryUsage}". Keep it consistent with the cell; if the facts make the cell implausible, say why in "summary" and label the affected fields "hypothesis".
```

### Code-side checks

Prompt rules alone do not hold up against a flash model at temperature 0.7. Each check below either fails the output (and triggers the existing single repair call) or attaches a warning that the formatter shows.

| Check | Where | Action |
|---|---|---|
| **Identity never reaches the text model.** Identity parts and the name are drawn by a seeded sampler, uniform over `SKIN_TONES`, hair and the other parts. They are merged into `avatar` after the text call. | `generate.ts` | Design rule; covered by the next test |
| **Structural identity-swap test.** Build the prompt for one fixture with 10 different identity seeds and assert that the `system` and `task` strings are byte-identical. | `test/persona.test.ts` | Fails CI. Free and deterministic |
| **Live identity-swap test** (manual or nightly). Inject identity descriptors through `request` ("a Muslim woman", "a Gen Z man", "a wheelchair user"), run k = 5 per variant, and compare the distributions of segmentation enums. Run a marked-words comparison on beliefs and interests text, following [Cheng et al.](https://aclanthology.org/2023.acl-long.84). | separate script | Report; costs real calls, so not run per commit |
| **Banned vocabulary in behavioural fields.** Covers generation labels, ethnicity, religion, gender, age-group and disability terms, and every avatar part word (hijab, turban, kippah, wheelchair, cane, hearing aid, prosthetic, locs, braids, skin...). Scans all fields except `styling`. A term is allowed only if it appears verbatim in a cited fact, for example a modest-fashion brand whose stated audience names a faith. | validator | Fail → repair |
| **Evidence resolves.** Every evidence prefix must be a non-empty fact key or `request:`. `stated` claims must share content words with that fact's value. `category-norm` must cite `category:`. | validator | Fail → repair |
| **Consistency rules.** Value emphasis must not pair circumplex opposites (power/achievement with universalism/benevolence; stimulation/self-direction with tradition/conformity/security). A `b2b` layer without seat, enterprise or compliance facts gets a warning. `prestige` with only a free tier gets a warning. | validator | Fail or warn |
| **Set contrast.** Personas in a set must differ in situation and in at least one of adoption, price orientation or category usage. At least one persona must be a `light` category user. | set builder | Regenerate the weakest persona once, else warn |
| **Grounding mix shown, not capped.** The formatter shows the share of claims in each provenance class and a fixed line, "AI-generated hypothesis — validate before acting". It also shows the model, prompt version and source facts hash. | `format.ts` | Display |

The set flow carries the main cost trade-off. Today a persona costs one call, or two with a repair. The recommended flow adds a cheap *frame* call that lists three to six candidate situations from the facts, each with provenance. Code then picks three distinct situations and assigns contrasting adoption, price-orientation and usage cells, and makes one persona call per cell. That is roughly four calls instead of one. Asking a single call for three personas would be cheaper, but it invites the flattening Wang et al. and Pew observed. With the current 8,000-token limit and DeepSeek's reasoning overhead, three full personas with styling in one call would also risk truncation. Code-assigned cells make the diversity come from explicit behavioural axes, which the evidence favours over temperature or identity. Three is a proportionate default. The persona-count research argues against one, but no paper gives an optimal number.

On the unapproved appearance proposal: the evidence supports *independence*, and the order does not matter. Drawing appearance in code before the text call is safe if, and only if, nothing from the draw (including the name) enters the text prompt. The structural swap test enforces exactly that. The reverse channel also needs closing. Today the model chooses skin tone, head covering and mobility in the same call as the beliefs, and its `rationale` explains "why these choices fit the persona". That is the Marked Personas setup run backwards: text picking appearance invites stereotyped pairings. Under the split, `rationale` covers styling and brand only. The sampler should also be audited across saved sets for skew, as the persona-image research recommends.

### Migration for saved persona versions

Version files are never rewritten, and that should stay true. Add `schemaVersion` with a default of 1, so v1 files keep loading through the lenient `Persona` schema. Their missing `segmentation` and provenance fields load as absent. Do **not** backfill legacy interests and beliefs as `stated`. The formatter should show them as "unlabelled (pre-provenance)", because claiming support they never had would be the exact failure this work prevents. Legacy avatars load unchanged, since `AvatarSpec` keeps its shape. The `chunky`→`stocky` preprocess shows the pattern for any future enum renames. Running `revise` on a v1 persona produces a v2 version with `schemaVersion: 2`. It fills `segmentation` from current facts, keeps the identity parts of the stored avatar instead of redrawing them, so the character stays recognisable, and keeps the existing name. Its `changeNote` must list any interest or belief that was dropped for lack of grounding. An existing single persona joins a set only when the team asks for one. The new set flow treats it as cell 1 and generates contrasting cells around it. Old team requests such as "skew younger" become identity requests under the new rules. They should route to the avatar sampler, or to a product-relevant life stage, rather than shifting beliefs. That behaviour change belongs in the release note.

## Conclusion

The research reframes what a landing-page persona can be. It cannot be a portrait of a distinct kind of human who buys this brand: Ehrenberg-Bass data say that person rarely exists, and LLMs say it most confidently when they stereotype. It can be a well-specified *buying situation with a person in it*. That is the level where segmentation research finds real differences and where page copy carries real signal. For avatar-gen this is good news. The fields the evidence supports are the ones the extractor already captures, and the riskiest content (hobbies, generational flavour, identity-tinged beliefs) is also the least useful for marketing decisions. The rule that appearance never drives interests stops being an ethical constraint working against fidelity. The evidence says identity adds almost no predictive signal, so removing it costs nothing.

The open risk is validation. No study has tested this pipeline against real customers, and the tool should not claim otherwise. The cheapest way to earn trust is to close the loop on a few products where the team has real data: CRM segments, switch interviews or a small CEP survey. Score how often each provenance class holds up. If `hypothesis` claims fail often, show fewer of them. If `category-norm` claims hold, make them the default. That turns the provenance labels from a disclaimer into a measured quality signal.
