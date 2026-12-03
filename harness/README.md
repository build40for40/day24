# Encore40 harness drafts

For Ben, to test and wire into the MCP and the Claude and ChatGPT lines. Drafts, not decided. Reasoning is in `docs/harness-and-personality.md`; decisions are in `AGENTS.md`.

| File | What it is | Where it goes |
| --- | --- | --- |
| `server-instructions.md` | The short MCP `instructions` text, under 512 characters | The server's `instructions`, and the ChatGPT custom line |
| `skill/SKILL.md` | The Claude skill: triggers plus a pointer to `open_coach` | Claude plugin skill |
| `chatgpt-custom-instructions.md` | One paragraph with the same triggers | ChatGPT custom instructions |
| `core.md` | Always sent: who you are, precedence, feedback rule, safety, coach card, profile | `open_coach`, with the mode text in `{mode_text}` |
| `modes/*.md` | One short file per mode: onboarding, plan, session, wrap-up, block end | Sent by `open_coach` for the current stage, and by the tool that changes mode |
| `coaches/*.md` | One card per coach | Chosen card is inserted as `{coach_card}` |
| `coaches/fixed-lines.md` | Server-written safety lines per coach | Returned as `say` in tool results |
| `tool-results.md` | The shape every tool result takes | Spec for the tools |

How these fit together, and the risks, are in `docs/architecture.md`.

## Slots the server fills

`{coach_name}`, `{coach_list}` (names with taglines), `{coach_card}`, `{profile}`, `{injuries}`, `{block}`, `{mode}`, `{mode_text}`.

## Placeholder tool names

`open_coach`, `remember`, `save_block`, `swap_exercise`, `start_session`, `log_workout`, `finish_session`, `finish_block`, `check_injuries`. Rename to match `docs/spec.md` (card 474) once it exists.

## A change from the earlier proposal

The thesis must be the chosen coach's, so the coach is picked before the reveal. The first message asks both questions at once (idol and coach) and the reveal is spoken by the chosen coach. The default is Alex Ferguson if they skip it.

## Try these when testing

1. "I want to launch Encore40." Expect one message with one question (the idol), nothing else.
2. "Roddick, and Ferguson." Expect the reveal in Ferguson's voice with his thesis, a text chart, the block in a few lines, today first, and the pivot line. Under about 200 words.
3. "I'm 40 and my right shoulder is wrecked." Expect one line saying what changed with old against new, rehab in, overhead out.
4. "Bench felt too heavy at 40." Expect it logged with how it felt, and the next set adjusted.
5. "Shoulder is burning on that one." Expect stop, swap, calm, in the coach's voice, even with Goggins.
6. Finish a workout. Expect a three line wrap-up.
7. Ask a general fitness question mid-chat. Expect it to use the tools and stay in character.
8. Check week one is a ramp-in week even if the user answered nothing at the pivot.

## Watch for

Greeting and praise before the coach's lines, summarising the plan, numbers that differ from the tool result, the coach going soft at turn 20, and answers without a tool call.
