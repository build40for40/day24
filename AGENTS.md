# Day 24

Day 24 of 40 for 40, built live on Twitch on Thursday 3 December 2026. The problem is "Juggling training and nutrition", from Aqil. Work is tracked on the Superthread `day24` board.

- **Form factor:** a ChatGPT plugin or skill backed by an MCP server with memory.
- **Live at:** https://build40for40.com/day24/.
- **Licence:** MIT (`LICENSE`).

Shared 40 for 40 context, services and rules live in `../AGENTS.md`.

## Layout

A pnpm workspace, so the day can add artifacts without restructuring.

- `apps/landing`: the landing page. Plain HTML in `public/day24/`, served as static assets by a Cloudflare Worker named `day24`. The folder is named after the URL path so the files match it.
- `workers/coach`: the `day24-coach` Worker (`@day24/coach`). OAuth and the MCP server for ChatGPT and Claude, a REST API, and one `UserCoach` Durable Object per person. See `workers/coach/README.md`.
- `workers/coach/screen`: the workout screen, an MCP App that `show_workout` draws in the chat. Built into `src/mcp/screen-html.generated.ts` (gitignored) by `scripts/build-screen.mjs`.
- `instructions`: `@day24/instructions`, every tool name, description and the guide `open_coach` returns, plus the custom-instruction lines.
- `plugin/skills/coach`: the Claude skill, generated from `instructions` with `pnpm --filter @day24/instructions skill`.
- `docs`: `plan.md` (the shape and the decisions) and `spec.md` (the contract).
- `apps/`, `workers/` and `packages/`: where the day's other apps, Workers and shared code go.

`pnpm-workspace.yaml` lists the packages, the only lockfile is the root `pnpm-lock.yaml`, and the pnpm version is pinned in the root `package.json`. Run `pnpm install` from the root and `pnpm --filter <package> add <dep>` to add a dependency. Never npm or yarn, and never a `package-lock.json`. A new dependency with an install script needs an entry under `allowBuilds` in `pnpm-workspace.yaml`.

## Commands

- `pnpm dev`: the landing page at http://localhost:8787/day24/.
- `pnpm test` and `pnpm typecheck`: run across every package that has them.
- `pnpm --filter @day24/coach dev`: the coach Worker locally, with secrets in `workers/coach/.dev.vars`.
- `pnpm run deploy`: deploy the landing page as the `40for40` wrangler profile. CI does this on every push to `main`.
- Run wrangler as `pnpm --filter landing wrangler <args>` or `pnpm --filter @day24/coach wrangler <args>`, never `npx wrangler`.

## CI and CD

`.github/workflows/ci.yml` runs on every PR and every push to `main`, with no paths filter so it can be a required check. It dry-runs the landing deploy, typechecks and tests `instructions` and `workers/coach`, and gives PRs a preview link for the landing page in a comment once its Worker exists. The coach Worker has no PR preview, because Cloudflare gives no preview URLs to a Worker with a Durable Object.

Pushes to `main` deploy the landing page and `workers/coach`. Deploys use the `CLOUDFLARE_API_TOKEN` organisation secret, and the coach deploy also sends `ANTHROPIC_API_KEY` and `WORKOS_API_KEY`.

## The problem

> The Frictionless Performance Coach: Voice-First Training, Nutrition, and Tennis Accountability
>
> Managing peak performance across the gym, tennis court, and kitchen currently feels like a chore of manual tracking and fragmented plans. I want to solve this with a completely frictionless, voice-first AI coach I can simply talk to on the fly. It turns daily training into a convenient, hands-free routine—balancing my tennis drills and gym workouts, guiding me through healthy cooking directly from my weekly grocery haul, and holding me accountable without ever forcing me to tap a screen.

## What we're building

A workout planner and log for someone who used to train seriously, has less time now and wants a coach like the ones they once had. The AI builds a personal program (tennis, fitness, mobility and working around an injury), records it through tools so the chat isn't a wall of text, and shows only what matters now: today and this week. It remembers what happened, including past injuries, and adjusts the plan around them.

## From the brief and plan

From the Superthread pages "Day 24 - ideation" and "Day 24 - brief & plan".

- **MVP:** an exercise database (extended with sport drills, tennis first) plus MCP tools that record and track a program, used from ChatGPT as a plugin or skill with memory.
- **The harness:** assumes the user isn't a beginner, asks a short series of questions (goals, injuries, a coach or athlete they like) and builds the journey from there. The model does most of the work.
- **Injury memory:** recall past injuries and warn before repeating what caused them. Swap in rehab work for the injured area while still training it.
- **One week at a time:** the user sees the current week only, never next month.
- **Decided:** build the specialised version first (a workout database with MCP tooling), and research a generalised, self-modifying memory system alongside it.
- **Not today:** video form feedback, the live conversational coach, a fine-tuned local model. Adjusting per set during a workout is a stretch goal.
- **Open:** how much nutrition makes it in, and whether the generalised memory replaces the specialised one.
- **Demo:** run a real workout with the equipment on site, working around the injury, and film it.

## Decided

Details and reasons are in `docs/plan.md`.

- **MCP stack:** `createMcpHandler` from `agents`, `@modelcontextprotocol/server` and `@cloudflare/workers-oauth-provider`, pinned to Dumpling's versions.
- **Sign-in:** the shared WorkOS AuthKit app, with the token carrying the WorkOS user id.
- **Hosts:** MCP at `https://day24.build40for40.com/mcp`, REST API at `build40for40.com/day24/api`, landing page at `/day24/`.
- **Database:** one `UserCoach` Durable Object per person with its own SQLite, named by WorkOS user id.
- **Exercise catalogue:** curated JSON bundled with the Worker, plus a per-person `custom_exercises` table.
- **Memory:** tools with narrow fields, never free-form writes. Structured tables for what code reasons about (injuries, plans, logs), a markdown vault with versions for what the coach learns (`USER.md`, `MEMORY.md`, session notes).
- **Reflection:** after a logged workout, the Durable Object's alarm runs one Opus call and files lessons into the vault. Optional: without `ANTHROPIC_API_KEY` every tool still works.
- **One week at a time:** a program holds a goal and a run of weeks, but only the current week has workouts.
- **Injury safety:** each injury lists patterns and exercises to avoid, and planning and exercise search return warnings against active injuries.
- **Instructions:** one `instructions/` package holds every tool name, description and the guide, and the Claude skill is generated from it.
- **Writes:** seven read-only tools, and one `execute` tool that runs a model-written script against a typed `coach.*` API in a Dynamic Worker (the `LOADER` binding) with no network. It replaced the nine write tools.
- **Workout screen:** `show_workout` draws the week and the day's session as an MCP App in Claude and ChatGPT. Its taps go through `screen_*` tools only the screen can call, so the model's tool list stays as it was.
- **Not in this build:** nutrition, the voice client, video form feedback, importing a large open exercise dataset.
