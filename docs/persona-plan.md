# Persona plan

What a persona holds, why, and what comes next. Updated December 2026 with the research on what best predicts spending ([report](https://claude.ai/artifact/8f7ct98NnHchK7d6TqQrhD)). The older research on segmentation is in [persona-segmentation.md](persona-segmentation.md).

## What the research changes

- **Income and a person's own purchase history predict spending best.** A product page shows neither, so the persona states them as assumptions that the team can check.
- **Which predictor wins depends on the question.** Long-run income leads for total spending, purchase history for repeat buying and response to offers, and a specific intention for one-off purchases. The persona therefore says which kind of purchase this is.
- **What predicts spending is not what changes it.** Price, availability and proof are causes. They sit in their own field, apart from who the persona is.
- **Personality predicts buying weakly.** The 16-type personality stays as character detail.

The ranking is a judgement across studies that use different measures. Nobody has tested these fields on personas generated from product pages.

## The fields

| Field | What it holds | Label |
|---|---|---|
| `spending.purchaseHistory` | What they paid for this job before, usual price, how often, how recently | `hypothesis`, unless a named competitor, customer evidence or the team's request backs it |
| `spending.budget` | Tight, comfortable or ample relative to the stated price; one-off or recurring cost | `hypothesis`, unless customer evidence or the request backs it. `unknown` when no price is stated |
| `spending.rhythm` | Routine, occasional or one-off | `category-norm` or `hypothesis` |
| `spending.style` | Tightwad, unconflicted or spendthrift | `hypothesis`, unless customer evidence or the request backs it. Varied across a set, where the assigned value is always `hypothesis` |
| `spending.whatWouldChangeIt` | Changes in price, availability, proof, compatibility or the product that could alter the decision | Usually `inferred` from page facts |
| `segmentation.b2b` | Adds existing vendor, systems it must work with, and company size | As the rest of `b2b` |
| `consumption.beliefs` | Unchanged in shape. Each belief is about this category or a close alternative, not life in general | As before |
| `goals`, `frustrations`, `consumption.preferences` | Each item now carries its own label and evidence (schema 5) | Any. `willingnessToPay` is `inferred` at best, unless customer evidence or the request says it |
| `personality` | The 16-type personality | Always `hypothesis` |

Code, not the model, has the last word on the labels for history, budget and style. It relabels them without a paid call and saves a note with the version.

## Rules for the personality type

1. It is written after every behavioural field.
2. No other field may mention or cite it. An answer that does is sent back for its one repair.
3. It shows a slight or clear lean per letter, and never a percentage.
4. Use it for voice, not for choosing segments, forecasting demand or setting prices.
5. It is shown with the line "Inferred character detail. Not measured, and not a predictor of what this person buys."

## Real customer evidence

Metadata can carry `customerEvidence`: short notes such as typical order value, repeat rate or what customers switched from. It is optional and never blocks a run. If the team can supply only one real fact per product, what customers bought before is the most useful.

## Order of work

1. **Done:** the fields, rules and optional customer evidence above (schema 4).
2. **Done: two live sets.** The first made three On personas (prompt `persona-2.10`, $0.04, no repairs). No price was invented and every guess was labelled as one. Two of three budgets were read off the spending style, and one spendthrift was written as a careful planner, so prompt `persona-2.11` separates budget from style and asks for the style to show. A second On set confirmed it: no budget cited the style as its reason, two of three came out `unknown`, and the tightwad and spendthrift both read that way ($0.10, at a higher reported rate per token). Purchase history mostly repeated the current alternative, because the page says nothing about past buying; customer evidence is what would fill it.
3. **Input check:** a product with no listed price can now run (Michael, December 2026). The check still asks for a price, and the budget stays `unknown` without one. The research also suggests requiring a product category; that is not done.
4. **Done:** labels on goals, frustrations and preferences, length targets, and meanings for levels 1 to 5 (schema 5, prompt `persona-2.13`). Nine live personas for Allbirds, Notion and ThermoWorks ($0.21): 60% of the interest and belief levels were a 3 or a 4, against 93% in 34 older On personas, and no text ran past its target. Prompt 2.12 marked a third of decision reasons "stated" because the page lists the feature; 2.13 marked none. Answers use more tokens than before, and two calls hit the old 32,000 limit, so the default is now 64,000. An assigned usage level could clash with the situation (a light user who checks temperatures all through service), so from prompt `persona-2.16` the call that lists the situations also says which levels fit each, and code assigns only from those. The audit of December 2026 ran it live: a reader found no usage level that clashed in 90 personas. The same audit found that a second set for a product repeated most of the first set's situations (14 of 20 with one model, 18 of 20 with another), so from prompt `persona-2.17` that call is told what the saved personas cover, and code varies the trait pairings. In a live test on two products that already had ten personas each, 2 of 10 new personas repeated a saved situation, against 9 of 10 before.
5. **Check against real customers:** compare a few personas with what the team knows, and record how often each label turns out right.
