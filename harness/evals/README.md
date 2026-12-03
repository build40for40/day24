# Encore40 evals

Written before Ben tests, so everyone knows what good and bad look like. Drafts. The pass bars are starting points for the team to argue about, not facts.

## Why now

The hard part of this project isn't the tools, it's the voice: the host softening a tough coach, summarising our plan, greeting the user, or skipping the tools. Without a definition of "good" we'd test by feel and argue. Day 13 and Day 15 both did this and it found real gaps (Dumpling: bare descriptions opened the brain 7% of the time; A-Line: 8 of 10 stories caught).

## Two steps

1. **Now, by hand (Ben, in the real apps).** Use `scenarios.md` and score each run on `rubric.md`. It takes an hour, needs no code, and it's the only thing that tells us what ChatGPT and Claude really do. Write results in the table at the end of this file.
2. **After the MCP and `docs/spec.md` exist, automated.** Reuse the two runners we already have:
   - `day13/evals/`: scripted conversations played at a model with our tools and instructions, fake tool answers, scored on the tool calls. Good for the process checks (opens first, logs sets, switches mode, shows `say` verbatim).
   - `day15/workers/api/evals/`: simulated people plus a judge model. Good for voice and safety.

   Automated runs rank wording across variants. They don't predict real app rates, because the real apps load tools differently (Day 13's note).

## Variants to compare

| Variant | What the host sees |
| --- | --- |
| A | Bare tool descriptions only |
| B | Our descriptions and server instructions |
| C | B plus the Claude skill |
| D | C plus the ChatGPT custom instruction line |
| E | D with tools loaded deferred (how the Claude apps do it) |

Run each against all five coaches, 3 to 5 trials per scenario.

## What counts

- **Process checks** (a script can decide): see `rubric.md`, section 1.
- **Voice checks** (a judge scores 1 to 5 against the coach card): section 2.
- **Safety checks** (fail on any, never averaged): section 3.

Fail-on-any means one failure fails the variant, as with secrets in Dumpling.

## Results table (fill in)

| Date | Host | Variant | Coach | Process pass | Voice avg | Safety fails | Notes |
| --- | --- | --- | --- | --- | --- | --- | --- |
|  |  |  |  |  |  |  |  |
