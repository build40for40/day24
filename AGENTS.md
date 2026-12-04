# Day 24

Day 24 of 40 for 40, built live on Twitch on Thursday 3 December 2026. The problem is "Juggling training and nutrition", from Aqil. Work is tracked on the Superthread `day24` board.

- **Form factor:** a ChatGPT plugin or skill backed by an MCP server with memory.
- **Live at:** https://build40for40.com/day24/.
- **Licence:** MIT (`LICENSE`).

Shared 40 for 40 context, services and rules live in `../AGENTS.md`.

## Layout

A pnpm workspace, so the day can add artifacts without restructuring.

- `apps/landing`: the landing page. Plain HTML in `public/day24/`, served as static assets by a Cloudflare Worker named `day24`. The folder is named after the URL path so the files match it.
- `workers/coach`: the `day24-coach` Worker (`@day24/coach`). OAuth and the MCP server for ChatGPT and Claude, a REST API, and one `UserCoach` Durable Object per person, plus the install page in `landing/`. See `workers/coach/README.md`.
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
- **Open:** whether the generalised memory replaces the specialised one. (Nutrition is now a stretch goal, see Decided.)
- **Demo:** run a real workout with the equipment on site, working around the injury, and film it.

## Decided

**Product and persona decisions (3 December 2026).**

- **Name:** Encore40 (was Encore). Private use only, not a commercial app. Aimed at people around 40 who used to train seriously. The "on the decline" angle was dropped: no coach shames anyone, and hard coaches still take injury seriously.
- **The athlete picks the coach, never the idol.** You can train like Kobe and be coached by Ferguson. The idol only sets the programme.
- **Blocks of four to five weeks**, one block built at a time, with one week shown. Twelve weeks was too long.
- **Keep what worked in the ChatGPT trial, cut the length:** an objective (inferred where possible, asked once and gently otherwise), the chosen coach's own thesis (not a generic line), a reasoned focus split, a phased block, and an old against new view whenever the plan changes. Show only those plus this week, and the rest on request. Onboarding is short and every answer visibly changes the plan. See section 14 of `docs/harness-and-personality.md`.
- **Wrap-ups:** one after each workout, about how it felt (too heavy, too light, hurts), recorded through the MCP. None weekly. A short progress story at the end of a block. A game plan before each session. Keep it all short.
- **Harness drafts** for testing are in `harness/` (guide, server instructions, five coach cards: Goggins, Ferguson, Jackson, Wenger and a neutral one). The coaches are locked: Goggins, Ferguson, Jackson, Wenger and the neutral Encore40 coach. Kobe stays available as an idol, not a coach.
- **Onboarding is idol first, and treats the user as an athlete, never a beginner:** the skill launches with "I want to launch Encore40" and asks whose prime they would train like. It infers the style from the answer, builds their whole programme around that person in the backend, and shows the legend and week one. Only then does it invite the truth (injuries, age, goal, hours) as a pivot and adjust the programme. No "what's your level" question. See `docs/harness-and-personality.md`, section 13.
- **Text only:** no voice models for now.
- **Coaches are real, named people**, each with a short tagline, for example David Goggins ("Toughest man on the planet") and Alex Ferguson (a demanding disciplinarian with deep paternal warmth). The set should cover a breadth of personalities and coaching styles, and the user picks one in onboarding.
- **The five coaches (locked 3 December):** David Goggins (Toughest man on the planet), Alex Ferguson (a demanding disciplinarian with deep paternal warmth), Phil Jackson (The Zen master), Arsene Wenger (The Professor: train smart, recover properly, measure what changes) and a neutral Encore40 coach that changes with the user over time. Cards are in `harness/coaches/`.
- **Default coach: Alex Ferguson.** Anyone who skips the coach question gets him, not the neutral coach.
- **Brand (3 December):** direction "Members' Club", in `brand/brand.json` and `brand/tokens.css`. Dark base (Ink), Bone text, one orange accent (Tango) with turquoise for done and good news. Cormorant Garamond for headlines, Inter for body, IBM Plex Mono for numbers. Mark: Encore XL (40 in Roman numerals). Never a cold white lab, a locker room, a stage or spotlight, or gym bro. Read `brand/brand.json` before building any UI or writing anything users will see.
- **Nutrition:** a stretch goal, not part of the MVP.
- **Opening music:** a stretch goal. Ignore it for now. Notes on what the hosts allow are in `docs/harness-and-personality.md`, section 12.

The reasoning and the proposed design are in `docs/harness-and-personality.md`. Anything in it not listed here is still a proposal.

**Technical decisions (the Coach MCP build).**

Details and reasons are in `docs/plan.md`.

- **MCP stack:** `createMcpHandler` from `agents`, `@modelcontextprotocol/server` and `@cloudflare/workers-oauth-provider`, pinned to Dumpling's versions.
- **Sign-in:** the shared WorkOS AuthKit app, with the token carrying the WorkOS user id.
- **Hosts:** MCP at `https://encorexl.build40for40.com/mcp`, REST API at `build40for40.com/day24/api`, Day 24 landing page at `/day24/`, and the install page from `workers/coach/landing` at the MCP host's root and `build40for40.com/encorexl/`.
- **Database:** one `UserCoach` Durable Object per person with its own SQLite, named by WorkOS user id.
- **Exercise catalogue:** curated JSON bundled with the Worker, plus a per-person `custom_exercises` table.
- **Memory:** structured tables for what code reasons about (injuries, plans, logs), written through tools with narrow fields. A markdown vault with versions for what the coach learns: `USER.md`, `MEMORY.md` and session notes are written by code only.
- **Wiki:** Karpathy's LLM wiki pattern. Pages under `wiki/` in the vault are the model's own, written free-form through `coach.writePage` and friends: it creates, rewrites, links, moves and removes them. `wiki/SCHEMA.md` holds the conventions, `wiki/index.md` the catalogue (model-maintained) and `wiki/log.md` an append-only line per change. Code guards the paths, caps sizes and versions every write. A lint on the alarm tidies it every three reflected sessions.
- **Reflection:** after a logged workout, the Durable Object's alarm runs one Opus call and files lessons into the vault. Optional: without `ANTHROPIC_API_KEY` every tool still works.
- **One week at a time:** a program holds a goal and a run of weeks, but only the current week has workouts.
- **Injury safety:** each injury lists patterns and exercises to avoid, and planning and exercise search return warnings against active injuries.
- **Instructions:** one `instructions/` package holds every tool name, description and the guide, and the Claude skill is generated from it.
- **Writes:** eight read-only tools (`read_wiki` among them), and one `execute` tool that runs a model-written script against a typed `coach.*` API in a Dynamic Worker (the `LOADER` binding) with no network. It replaced the nine write tools.
- **Workout screen:** `show_workout` draws the next workout as an MCP App in Claude and ChatGPT, then one exercise at a time with targets that adapt to what's logged in the chat. End workout goes through a `screen_*` tool only the screen can call, so the model's tool list stays as it was.
- **Not in this build:** nutrition, the voice client, video form feedback, importing a large open exercise dataset.
