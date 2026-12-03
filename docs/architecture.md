# How the coach's personality works (for Ben)

Draft, written 3 December. It explains the one architecture problem we hit before and what we're doing about it. Design reasoning and sources are in `docs/harness-and-personality.md`. The prompts are in `harness/`.

## The problem

When a coach lives inside someone else's AI (Claude or ChatGPT), there are two personalities in the conversation: the host's own (friendly, cautious, summarising) and the one we want (Goggins, Ferguson). The host writes the words the user reads, so it tends to win. It softens a tough coach, paraphrases our tool output, adds its own "Great question!", or answers from its own knowledge and skips our tools.

## What Day 15 (A-Line) did

On Day 15 the coach was a separate model running on our server. Claude or ChatGPT was told "you are the relay, not the coach: pass the person's words in and show the reply exactly as written". The server instructions in `day15/workers/api/src/mcp/text.ts` are that fix. I haven't found a written account of exactly how it failed before, only that the relay design was built to prevent the host's voice taking over.

That doesn't fit Day 24. Here the host model builds the programme and talks to the user (the brief says the model does most of the work), so it has to be the coach.

## What we're doing now

**One voice, the host's, steered hard.** There is no second model and no relay. The host model is the coach, and everything it reads says so, in layers:

| Layer | What it is | Why it's there |
| --- | --- | --- |
| Server `instructions` | 365 characters: call `open_coach`, speak as the coach, pain means stop | Short, because ChatGPT wants the key points in the first 512 characters and claude.ai drops this field |
| `open_coach` result | The guide: flow, formats, safety rules, plus the chosen coach's card | The one channel long rules reach both hosts. Called first in every chat |
| Claude skill and ChatGPT custom lines | Triggers plus a pointer to `open_coach`, nothing more (`harness/skill/SKILL.md`) | The skill's description is what makes Claude pick Encore40 over a generic workout. Skill plus custom lines was the best variant in the Dumpling evals |
| Every tool result | A one-line `voice` reminder, plus any fixed `say` line | Refreshes the persona each turn so it drifts less |
| Server-written lines | Fixed text per coach for the moments that matter: pain, injury warning, medical stop | The host can't soften a line it only has to show |

Order of precedence: safety rules, then the plan and numbers from the tools, then the coach's voice, then the host's habits. A tough coach never overrides safety.

This is not a fix yet. It's a design to test. The risks are listed below.

## What to build

1. `open_coach` returns `harness/core.md` and `harness/modes/` with the slots filled from memory (coach card, profile, injuries, block).
2. A `set_coach` (or part of the profile) stores which coach the user picked. Default is the neutral coach.
3. Every tool result has the shape in `harness/tool-results.md`: `voice`, optional `say`, `data`, `stage`.
4. The server picks the `say` line from `harness/coaches/fixed-lines.md` when it sees a pain report, an injury conflict or a medical flag. The host shows it exactly, then carries on in voice.
5. Safety checks run in tool code (injury conflicts, pain, ramp-in week one), not in prose.
6. The Claude skill and ChatGPT line stay short (triggers and a pointer) and are kept in `harness/skill/` and `harness/chatgpt-custom-instructions.md`. The long harness lives only on the server, so nothing gets out of sync (card 479).
7. Voice evals, Day 15 style: simulated users and a judge, across variants (bare descriptions, our descriptions, skill, skill plus custom lines).

## Known risks

- **claude.ai drops `instructions`.** The guide and skill carry the load there.
- **Deferred tool loading** in the Claude apps cut Dumpling's tool use to 48% to 71%. The skill helps.
- **Tool results may be treated as data, not orders** (inferred, untested). That's why safety lines are server written and the persona lives in the guide too.
- **Drift over long chats** is documented for system-prompt personas. The per-result `voice` line is our counter and is untested.
- **Real-name coaches** may be diluted or refused by a host. Test it. The fallback is the same card framed "in the spirit of".
- **ChatGPT plan limits.** Custom MCP servers with write tools were documented for Business and Enterprise only (Dumpling research, 18 November). That decides the demo host.

## Test it

The eight scripts in `harness/README.md`, with the checks "greeting before the coach's lines", "numbers differ from the tool result" and "soft by turn 20".

## Getting picked over a generic workout

The risk is that "time to work out" gets a generic plan from the host. What decides it:

- **The name.** The connector is called Encore40. Dumpling's research found Claude called a custom connector unprompted in 31% of relevant chats, 66% with a descriptive name and 80% with a plugin whose skill says when to use it.
- **The skill's `description`**, which is what triggers it. It lists the phrases ("encore", "it's time to encore", "launch Encore40") and the plain asks (work out, train, log a set, an injury).
- **The tool descriptions and server instructions** repeat the same phrases.
- **ChatGPT:** the custom instruction line, and picking the connector with `@` in a new chat when it isn't used.

These phrases are my first guess. Which ones the hosts match is untested. Try "time to work out", "encore", "it's time to encore", "log my bench" and "my shoulder hurts" on a fresh chat in each host.

## Is it too complicated?

Less than it sounds. The build is one guide, five coach cards and one result envelope. The rest is the same few lines in different places, kept short on purpose. If testing shows the skill and tool descriptions are enough, drop the per-result `voice` reminder. Keep the server-written safety lines either way, since those are the part where softening could hurt someone.

## One skill, several modes

Earlier systems split behaviour into separate skills. Seamless had `seamstress-onboard` and `seamstress-run`, and the run skill read the stored state first. For Encore40 the modes live on the server instead, for two reasons: ChatGPT has no skills, and a server state can't be skipped or misrouted by the host.

- **One skill, `encore40`**, which only triggers and says "call `open_coach`".
- **`open_coach` returns the core text plus the text for the current stage.** The stage is stored server side: `new` or `onboarding` (until the first block is saved), `active` (a normal day), `in_session` (mid-workout), `block_end`.
- **Tools that change the stage return the next mode's text** (`start_session`, `finish_session`, `finish_block`), so the host switches mid-chat without another call.
- **The modes are short files in `harness/modes/`:** onboarding, plan, session, wrap-up, block end. Session mode is deliberately terse: one or two lines, no charts.
- The user never picks a mode. The first message in a chat gets whatever the stage says, and "starting my workout" or "I'm done" moves it.
