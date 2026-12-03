# Day 24 coach

The Worker behind Day 24: a workout coach that ChatGPT and Claude drive through MCP tools. The chat model is the coach. This Worker is its memory, its exercise library and its record of what was planned and what was done.

The contract (tables, endpoints, tools, signatures) is in [docs/spec.md](../../docs/spec.md), and the reasons behind it are in [docs/plan.md](../../docs/plan.md). This page is the short version.

## How a request flows

```
ChatGPT / Claude ─ OAuth token from this Worker ─▶ day24.build40for40.com/mcp ─▶ MCP tools ─┐
                                                                                             ▼
web or phone ─ WorkOS access token ─▶ build40for40.com/day24/api/* ─────────────────────▶ UserCoach
                                                                                  (one Durable Object per person,
                                                                                   its own SQLite)
UserCoach alarm ─▶ Opus reflection after a logged workout ─▶ USER.md, MEMORY.md, session notes
```

- **Sign-in:** the shared WorkOS AuthKit app. The Worker is its own OAuth server for MCP clients, and the token carries the WorkOS user id.
- **Storage:** one `UserCoach` Durable Object per person, named by WorkOS user id, so nothing is shared between people and deleting an account is one wipe.
- **Exercise catalogue:** read-only JSON bundled in the Worker, plus each person's own exercises.
- **Reflection:** optional. With no `ANTHROPIC_API_KEY` every tool still works.

## Tools

| Tool | Does |
| --- | --- |
| `open_coach` | Call first. Returns the guide, profile, lessons, active injuries, today and this week |
| `save_profile` | Stores onboarding answers |
| `remember` | Saves one lasting fact about the person |
| `recall` | Searches memory, past sessions and injuries |
| `search_exercises` | Searches the catalogue and their own exercises, flagging anything an active injury rules out |
| `get_exercise` | One exercise in full |
| `add_exercise` | Adds one of their own |
| `log_injury`, `update_injury` | Records an injury and how it changes |
| `plan_week` | Writes one week of workouts, returning injury warnings |
| `get_week` | This week, or another |
| `update_workout` | Moves, edits, swaps an exercise or skips |
| `log_workout`, `log_set` | Records what was done, whole workout or set by set |
| `get_history` | Past performance for an exercise or a date range |

The REST API under `build40for40.com/day24/api` serves the same data to a web or phone client. There's no route for planning a week: planning is the coach's job.

## Memory

| Where | What | Written by |
| --- | --- | --- |
| `USER.md` | Profile frontmatter, their own words and a `## Learned` list | `save_profile`, the REST API, `remember`, reflection |
| `MEMORY.md` | `## Lessons`: how to coach this person | Reflection only |
| `sessions/<date>-<id>.md` | One note per logged workout | Reflection |
| `injuries` table | Areas, cause, status, what to avoid, rehab notes | `log_injury`, `update_injury` |
| `programs`, `weeks`, `workouts`, `workout_items` | The plan, one week at a time | `plan_week`, `update_workout` |
| `set_logs` | Sets, load, effort and pain | `log_workout`, `log_set` |
| `file_versions` | Every change to a note | Code |

Memory is only ever written through tools with narrow fields, never free-form.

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

The MCP URL is `https://day24.build40for40.com/mcp`. Sign in with your 40 for 40 WorkOS account when asked.

### Claude

1. Open Settings, then Connectors, and add a custom connector.
2. Name it Coach and paste the MCP URL.
3. Sign in, then start a chat. Claude calls `open_coach` first.

Or install the skill in `plugin/skills/coach/SKILL.md`, which tells Claude when to reach for the connector and how to coach. It's generated from the instructions package with `pnpm --filter @day24/instructions skill`.

### ChatGPT

1. Turn on developer mode under Settings, then Apps, then Advanced.
2. Create an app (connector) with the same MCP URL and sign in.
3. Add these lines to custom instructions, from `CUSTOM_INSTRUCTIONS.chatgpt` in `@day24/instructions`:

> I have a personal coach in the Coach app. In every chat, use Coach's open_coach first. Coach me like I'm not a beginner, check my injuries before planning, plan one week at a time with plan_week, and log what I tell you with log_workout or log_set. Keep replies short. Never save card or bank numbers, passwords, codes or ID numbers.

The last sentence mirrors the package's wording for what never to store. If the package changes, it wins.
