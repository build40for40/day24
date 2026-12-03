# Day 24 coach

The Worker behind Day 24: a workout coach that ChatGPT and Claude drive through MCP tools. The chat model is the coach. This Worker is its memory, its exercise library and its record of what was planned and what was done.

The contract (tables, endpoints, tools, signatures) is in [docs/spec.md](../../docs/spec.md), and the reasons behind it are in [docs/plan.md](../../docs/plan.md). This page is the short version.

## How a request flows

```
ChatGPT / Claude ─ OAuth token from this Worker ─▶ encorexl.build40for40.com/mcp ─▶ MCP tools ─┐
                                                                                             ▼
web or phone ─ WorkOS access token ─▶ build40for40.com/day24/api/* ─────────────────────▶ UserCoach
                                                                                  (one Durable Object per person,
                                                                                   its own SQLite)
UserCoach alarm ─▶ Opus reflection after a logged workout ─▶ USER.md, MEMORY.md, session notes
```

- **Sign-in:** the shared WorkOS AuthKit app. The Worker is its own OAuth server for MCP clients, and the token carries the WorkOS user id. AuthKit remembers whoever signed in last, so after WorkOS a page shows the account, with a button that signs out of AuthKit (back to `/switch-account`, a logout URI in WorkOS) and starts the sign-in again.
- **Storage:** one `UserCoach` Durable Object per person, named by WorkOS user id, so nothing is shared between people and deleting an account is one wipe.
- **Exercise catalogue:** read-only JSON bundled in the Worker, plus each person's own exercises.
- **Reflection:** optional. With no `ANTHROPIC_API_KEY` every tool still works.

## Tools

| Tool | Does |
| --- | --- |
| `open_coach` | Call first. Returns the guide, profile, lessons, active injuries, today and this week |
| `recall` | Searches memory, past sessions and injuries |
| `search_exercises` | Searches the catalogue and their own exercises, flagging anything an active injury rules out |
| `get_exercise` | One exercise in full |
| `get_week` | This week, or another |
| `show_workout` | Draws the workout screen for today, or another day |
| `get_history` | Past performance for an exercise or a date range |
| `execute` | Runs a short JavaScript function against the `coach.*` API. The only way the model saves anything |

The first seven are read-only, so ChatGPT doesn't ask before using them. All but `open_coach` also return their data as JSON in `structuredContent`, so a page that calls them, like a Claude artifact, can show the week without parsing text. `execute` lets the model chain several steps in one call, and only what the script returns comes back:

```js
async () => {
  const [hit] = await coach.searchExercises({ query: "spanish squat" });
  const { week, warnings } = await coach.planWeek({ program_title: "Back to tennis", workouts: [/* ... */] });
  return { workouts: week.workouts.map((w) => w.id), warnings: warnings.map((w) => w.text) };
}
```

| `coach.*` method | Does |
| --- | --- |
| `saveProfile` | Stores onboarding answers |
| `remember` | Saves one lasting fact about the person |
| `addExercise` | Adds one of their own |
| `logInjury`, `updateInjury` | Records an injury and how it changes |
| `planWeek` | Writes one week of workouts, returning injury warnings |
| `updateWorkout` | Moves, edits, swaps an exercise or skips |
| `logWorkout`, `logSet` | Records what was done, whole workout or set by set |
| `recall`, `searchExercises`, `getExercise`, `getWeek`, `getHistory` | The reads, as structured data |

The script runs in a Dynamic Worker (the `LOADER` binding) with no network and nothing in scope but `coach`, whose methods are bound to the signed-in person on the host. Each call is checked against the same zod schemas as the REST API and saves as it runs.

## The workout screen

`show_workout` is an [MCP App](https://modelcontextprotocol.io/extensions/apps/overview): its `_meta.ui.resourceUri` points at `ui://coach/workout.html`, one self-contained HTML page served as `text/html;profile=mcp-app`, which Claude and ChatGPT draw in a sandboxed frame. The resource asks Claude for its side panel (`preferredDisplayMode: "fullscreen"`), so it can stay beside the chat.

It has two states. Up next shows the next workout (today's if it isn't finished, otherwise the next planned one, rest days skipped) with each exercise's target and a Start button. Start switches to one exercise at a time: a short description and cues from the catalogue, the target for the next set, set dots, a rest timer, previous and next, and End workout. Starting also asks the host to move the screen beside the chat (the side panel in Claude, picture in picture in ChatGPT), since hosts only allow that after a tap.

Logging stays in the chat. While a workout is under way the page re-reads `show_workout` every 10 seconds, moves to the next set or exercise when a new set shows up (alternating within a superset), and runs the rest clock from when that set was saved. It tells the model which exercise and set they're on through `ui/update-model-context`, so "done that set" is enough. End workout calls `screen_finish_workout` with the minutes, then posts "I've finished …" into the chat so the coach runs the wrap-up.

Targets come from `src/targets.ts`: 2.5 kg more after an easy set (RPE 6 or less with the reps hit), a little lighter after missed reps, 10% off after pain of 4 or more, the same weight after a hard set, and 2.5 kg more on the first set when last session was easy at the planned weight. Each change carries a short reason the screen shows.

The screen's own tools have `visibility: ["app"]` so the model never sees them, and each returns the whole screen again so the page redraws from what was saved. Today the page only calls `screen_finish_workout`; the rest are there for screens to come:

| Tool | Calls |
| --- | --- |
| `screen_log_set` | `logSet` with the item's id |
| `screen_undo_set` | `deleteSet`, which renumbers the later sets and puts an untouched planned workout back to planned |
| `screen_finish_workout` | `logWorkout` with effort, minutes, pain and feedback, or `as_planned` |
| `screen_skip_workout` | `logWorkout` skipped with the reason, or `updateWorkout` for a workout later in the week, so it isn't moved to today |
| `screen_restore_workout`, `screen_move_workout` | `updateWorkout` |

The page lives in `screen/`: `index.html` for the markup and styles, `main.ts` for the `App` from `@modelcontextprotocol/ext-apps`. `scripts/build-screen.mjs` bundles it with esbuild into one inline script and writes `src/mcp/screen-html.generated.ts`, which is gitignored. `test`, `typecheck`, and wrangler's `build` step before `dev` and `deploy` all run it, or run it on its own with `pnpm --filter @day24/coach screen`.

The REST API under `build40for40.com/day24/api` serves the same data to a web or phone client. There's no route for planning a week: planning is the coach's job.

## Memory

| Where | What | Written by |
| --- | --- | --- |
| `USER.md` | Profile frontmatter, their own words and a `## Learned` list | `coach.saveProfile`, the REST API, `coach.remember`, reflection |
| `MEMORY.md` | `## Lessons`: how to coach this person | Reflection only |
| `sessions/<date>-<id>.md` | One note per logged workout | Reflection |
| `injuries` table | Areas, cause, status, what to avoid, rehab notes | `coach.logInjury`, `coach.updateInjury` |
| `programs`, `weeks`, `workouts`, `workout_items` | The plan, one week at a time | `coach.planWeek`, `coach.updateWorkout` |
| `set_logs` | Sets, load, effort and pain | `coach.logWorkout`, `coach.logSet`, the workout screen |
| `file_versions` | Every change to a note | Code |
| `recall_index` | FTS5 copy of notes, injuries, programs, week focus and workouts with notes | Code, in the same transaction as each write |

Memory is only ever written through `coach.*` methods with narrow fields, never free-form.

`recall` runs a strategy from `src/memory/recall.ts`: `fts` (FTS5 with stemming and BM25, the default) or `words` (plain word matching, no index). The person's `recall_strategy` setting wins, then the `RECALL_STRATEGY` var in `wrangler.jsonc`, then `fts`. An unknown name falls back, so a typo never breaks recall.

## Develop

From the repo root:

```sh
pnpm install
pnpm --filter @day24/coach test        # unit and integration tests, no network
pnpm --filter @day24/coach typecheck
pnpm --filter @day24/coach dev         # wrangler dev, with secrets read from .dev.vars
pnpm --filter @day24/coach types       # regenerate worker-configuration.d.ts
```

Copy `.dev.vars.example` to `.dev.vars` for local secrets. Run wrangler as `pnpm --filter @day24/coach wrangler <args>`, never `npx wrangler`. Tests fake WorkOS and Claude.

## Deploy

Pushes to `main` deploy it from `.github/workflows/ci.yml`, sending the `ANTHROPIC_API_KEY` and `WORKOS_API_KEY` organisation secrets with the code. There's no PR preview, because Cloudflare gives no preview URLs to a Worker with a Durable Object.

## Connect it

The MCP URL is `https://encorexl.build40for40.com/mcp`. Sign in with your 40 for 40 WorkOS account when asked. The install page at https://build40for40.com/encorexl/ (and the MCP host's root, in a browser) has the same steps.

### Claude

1. Open Settings, then Connectors, and add a custom connector.
2. Name it Coach and paste the MCP URL.
3. Sign in, then start a chat. Claude calls `open_coach` first.

Or install the skill in `plugin/skills/coach/SKILL.md`, which tells Claude when to reach for the connector and how to coach. It's generated from the instructions package with `pnpm --filter @day24/instructions skill`.

### ChatGPT

1. Turn on developer mode under Settings, then Apps, then Advanced.
2. Create an app (connector) with the same MCP URL and sign in.
3. Add these lines to custom instructions, from `CUSTOM_INSTRUCTIONS.chatgpt` in `@day24/instructions`:

> I have a personal coach in the Coach app. In every chat, use Coach's open_coach first. Coach me like I'm not a beginner, check my injuries before planning, plan one week at a time, and log what I tell you, saving through execute. Keep replies short. Never save card or bank numbers, passwords, codes or ID numbers.

The last sentence mirrors the package's wording for what never to store. If the package changes, it wins.
