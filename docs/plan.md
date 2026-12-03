# Day 24 plan: the coach MCP

A workout planner and log that ChatGPT and Claude drive through MCP tools. The chat model is the coach. Our Worker is its memory, its exercise library and its record of what was planned and what was done.

`docs/spec.md` is the detailed contract (tables, endpoints, tools). This page is the shape and the decisions behind it.

## Architecture

```
ChatGPT / Claude ─ OAuth token from this Worker ─▶ OAuthProvider: token checked, props.sub ─▶ MCP tools ─┐
                                                                                                         ▼
web or phone client ─ WorkOS access token ─▶ REST API at /day24/api ───────────────────────────▶ UserCoach
                                                                                                 (one Durable Object
                                                                                                  per person, SQLite)
exercise catalogue: read-only JSON shipped inside the Worker, the same for everyone
UserCoach alarm ─▶ Opus reflection after a logged workout ─▶ USER.md, MEMORY.md, session notes
                 └▶ every 3 reflections, an Opus lint of wiki/ that also files in the new session notes
```

One Worker, `day24-coach`, in `workers/coach`. It follows Dumpling (Day 13) file for file where it can.

## Decisions

| Decision | Choice | Why |
| --- | --- | --- |
| **MCP stack** | `createMcpHandler` from `agents`, `@modelcontextprotocol/server`, `@cloudflare/workers-oauth-provider`, pinned to Dumpling's versions | Already proven with ChatGPT and Claude on Day 13 and Day 19 |
| **Sign-in** | The shared WorkOS AuthKit app (production client), consent page then WorkOS, token carries the WorkOS user id | Same as Dumpling. The redirect URI `https://encorexl.build40for40.com/callback` must be on the production client |
| **Host** | MCP at `https://encorexl.build40for40.com/mcp` (Worker custom domain). REST API at `build40for40.com/day24/api` | OAuth discovery needs the host's root, and tokens are bound to one host. The landing page stays at `/day24/` |
| **Database** | One `UserCoach` Durable Object per person with its own SQLite, named by WorkOS user id | The house pattern from Sous onward: nothing shared between people, and deleting an account is one wipe |
| **Exercise catalogue** | A curated JSON file bundled with the Worker (strength, mobility, rehab, tennis drills), plus a per-person `custom_exercises` table | No shared database to run, and no conversation can change the shared library. The shape follows the Prag exercise library. The data is written fresh, not copied |
| **Memory: who writes** | Tools with narrow fields, filed by code, for the records and for `USER.md`, `MEMORY.md` and session notes. The one exception is the wiki below | The agent-memory skill's rule: free-form writes are how a message talks its way into long-term memory |
| **The wiki** | Karpathy's LLM wiki: markdown pages under `wiki/` in the vault that the model owns and writes free-form through `coach.*` (write, edit, move, remove, append to the log). Structure is only paths, `[[wikilinks]]`, `wiki/index.md` and `wiki/SCHEMA.md`, which the model edits like any page. No collections, no schema validation | This reverses "never free-form" for the wiki zone only. Narrow fields can hold facts but not understanding: how someone plays, how an old injury behaves, how to coach them. The wiki lets the model build and reshape that as it learns. The risk stays small because the records it might corrupt can't be reached (planning and injury warnings read only the typed tables), code rejects any path outside `wiki/` and every write is a version that can be put back |
| **Wiki index** | Model-maintained, as Karpathy has it. Code never rewrites it, but `checkWiki` finds pages missing from it, broken links and orphans, the brief shows what it finds, and the lint fixes it | A code-built index would need frontmatter rules the model must follow. A checked one tests cleanly and keeps the model in charge |
| **Wiki lint** | On the alarm, once 3 workouts have been reflected on since the last lint: one Opus call with structured output that sees the checks, the records, the new session notes and the pages, and returns moves, whole-page writes and removes. Code applies them through the same guarded functions as the `lint` actor, skips any page the coach changed during the call, and logs a line | Karpathy's lint, plus the ingest of session notes that reflection writes. Optional like reflection: without `ANTHROPIC_API_KEY` the wiki works and the brief still shows what needs tidying |
| **Memory: structure** | Structured tables for what code must reason about (injuries, plans, logs). A markdown vault for what the coach has learned (`USER.md`, `MEMORY.md`, session notes), with versions | Injury checks need real fields. Coaching lessons are prose |
| **Recall** | A strategy picked per call from a registry: the person's setting, else the `RECALL_STRATEGY` var, else SQLite FTS5 full-text search with stemming and BM25. Plain word matching stays as the `words` fallback. Every write keeps the FTS index in step inside its transaction | Stemming finds "squatting" from "squat", and BM25 ranks better than counting words. Strategies leave room for semantic search and a hybrid that fuses both lists later, without a rewrite |
| **Reflection** | After a workout is logged and things go quiet, the Durable Object's alarm runs one Opus call with structured output and files lessons into the vault. Consolidation merges them later | The Sous brain's loop. It's optional at runtime: with no `ANTHROPIC_API_KEY` the tools all still work |
| **One week at a time** | A program holds a goal and a run of weeks, but only the current week has workouts. `coach.planWeek` writes one week | From the brief: the person never sees next month |
| **Injury safety** | Each injury lists movement patterns and exercises to avoid. Planning and exercise search check against active injuries and return warnings | From the brief: warn before repeating what caused an injury |
| **Instructions** | One `instructions/` package holds every tool name, description and the guide `open_coach` returns. The Claude skill is generated from it | Dumpling's pattern. Tool descriptions stay short and stable, the guide is where tuning happens |
| **Workout screen** | `show_workout` draws one screen, served by the Worker as an MCP App, in Claude and ChatGPT. End workout goes through a `screen_*` tool visible to the screen only, and sets are logged in the chat | Built once, the same for everyone and every day, with no code written in the chat. App-only tools bring back narrow writes for taps without growing the model's tool list. Card 486 |
| **Writes: one execute tool** | Read-only tools for every lookup (eight, with `read_wiki`), and one `execute` tool that runs a script the model writes against a typed `coach.*` API in a Dynamic Worker with no network. The nine write tools it replaced are its methods | One call can chain steps (search, plan, read back) instead of one round trip each, and only the values the script returns come back. Reads stay separate so ChatGPT never asks to approve a lookup. Card 485 |

## Memory structure

| Where | What | Written by |
| --- | --- | --- |
| `profile` (in `USER.md` frontmatter) | Goals, sports, experience, days a week, session length, equipment, a coach or athlete they like | `coach.saveProfile` |
| `USER.md` body | Their own words, plus `## Learned` | The REST API for their part, `coach.remember` and reflection for the learned part |
| `MEMORY.md` | `## Lessons`: how to coach this person | Reflection only |
| `injuries` table | Area, side, cause, status, severity, dates, patterns and exercises to avoid, rehab notes | `coach.logInjury`, `coach.updateInjury` |
| `programs`, `weeks`, `workouts`, `workout_items` | The plan, one week at a time | `coach.planWeek`, `coach.updateWorkout` |
| `set_logs` and workout feedback | What was done: sets, load, effort, pain | `coach.logWorkout`, `coach.logSet` |
| `sessions/<date>-<id>.md` | One note per logged workout: a summary and what was learned | Reflection |
| `wiki/SCHEMA.md` | The wiki's conventions: folders, page types, naming, when to file what. Seeded with a coaching default | The model (`coach.writePage`, `coach.editPage`) |
| `wiki/index.md` | Every page with a one-line summary, by folder. Read first | The model, repaired by the lint |
| `wiki/log.md` | One `## [YYYY-MM-DD] kind \| text` line per ingest, query, reorganisation or lint | `coach.appendLog` and the lint only |
| `wiki/**/*.md` | What the coach understands: tennis, training response, injury history, how to coach them, saved answers | The model, and the lint |
| `file_versions` | Every change to a vault note, with who and when | Code |
| `recall_index` | A full-text copy of every note (wiki pages included), injury, program, week focus and workout with notes, for `recall` and `coach.searchPages` | Code, on every write, move and remove |

## MCP tools

| Tool | Does |
| --- | --- |
| `open_coach` | Call first. Returns the guide, profile, lessons, active injuries, today, this week, and the wiki's schema and index |
| `recall` | Searches memory, past sessions and injuries |
| `search_exercises` | Searches the catalogue and their own exercises, flagging anything an active injury rules out |
| `get_exercise` | One exercise in full: instructions, cues, substitutes |
| `get_week` | This week, or a past one |
| `show_workout` | The workout screen: the next workout, then one exercise at a time with adaptive targets while they log in the chat |
| `get_history` | Past performance for an exercise or a date range |
| `read_wiki` | Reads a wiki page by path, or lists a folder |
| `execute` | Runs a script against `coach.*`, the only way to save: `saveProfile`, `remember`, `addExercise`, `logInjury`, `updateInjury`, `planWeek`, `updateWorkout`, `logWorkout`, `logSet`, the wiki's `writePage`, `editPage`, `movePage`, `removePage` and `appendLog`, plus the reads |

## Tasks

Each one is a card on the Superthread `day24` board and one subagent in the workflow.

| # | Task | Model | Depends on |
| --- | --- | --- | --- |
| 1 | Spec: endpoints, tables, tools, memory (`docs/spec.md`) | Opus | none |
| 2 | Scaffold `workers/coach`: OAuth, WorkOS, Durable Object, schema, contract types, test helpers | Opus | 1 |
| 3 | Exercise catalogue and search | Sonnet | 2 |
| 4 | Training store: programs, weeks, workouts, logs, history | Opus | 2 |
| 5 | Memory: profile, vault, injuries, remember, recall, the brief | Opus | 2 |
| 6 | Instructions package, Claude skill, ChatGPT lines | Sonnet | 1 |
| 7 | Wire up the MCP tools and the REST API, with integration tests | Opus | 3, 4, 5, 6 |
| 8 | Reflection and consolidation on the alarm | Opus | 7 |
| 9 | CI, deploy workflow, `AGENTS.md` and README | Sonnet | 7 |
| 10 | Independent review against the spec, with fixes | Opus | 8, 9 |

## Not in this build

Nutrition, the voice client, video form feedback, and importing a large open exercise dataset. The workout screen (card 486) brought in the one widget.
