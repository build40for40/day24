# Day 24 spec: the coach MCP

The contract every task builds against. `docs/plan.md` has the shape and the reasons; this page has the exact names, tables, shapes and signatures. Where this page and the code disagree, fix one of them in the same change.

## 1. Architecture, hosts and routes

```
ChatGPT / Claude ─ OAuth token (OAUTH_KV) ─▶ https://encorexl.build40for40.com/mcp ─▶ mcp/server.ts ─┐
web or phone ─ WorkOS access token ─▶ build40for40.com/day24/api/* ─▶ index.ts route() ───────────┤ USER_COACH.idFromName(sub)
                                                                                                  ▼
                                   UserCoach (coach.ts): thin RPC methods, one SQLite per person
                                     ├─ catalog/   bundled exercises + custom_exercises, search, injury conflicts
                                     ├─ training.ts programs, weeks, workouts, items, set logs, history
                                     ├─ memory/    USER.md, MEMORY.md, sessions/, wiki/, injuries, recall and its index, the brief
                                     └─ alarm() ─▶ reflection.ts (Opus) ─▶ vault, then consolidation.ts, then wiki-lint.ts
```

| Thing | Value |
| --- | --- |
| Folder, package | `workers/coach`, `@day24/coach` |
| Worker name | `day24-coach` |
| Durable Object | class `UserCoach`, binding `USER_COACH`, migration tag `v1` with `new_sqlite_classes: ["UserCoach"]`, named by WorkOS user id (`sub`) |
| KV | binding `OAUTH_KV`, id `4f067dcb027a4362b467508a72ae01f9` (OAuth clients, grants, tokens) |
| Worker loader | binding `LOADER` (`worker_loaders`), the Dynamic Workers that run `execute` scripts |
| Vars | `WORKOS_CLIENT_ID=client_01M6E5ZDQ9XBYYE28XYN7H3XTJ`, `MCP_RESOURCE=https://encorexl.build40for40.com/mcp`, `REFLECTION_MODEL=claude-opus-5-5`, `RECALL_STRATEGY=fts` |
| Secrets | `ANTHROPIC_API_KEY`, `WORKOS_API_KEY`. Neither is required to start: typed in `src/env.d.ts` as in Dumpling |
| `account_id`, compatibility | `9b4d3e616e55585a0ae844f424717b43`, `2026-11-04`, flags `nodejs_compat`, `global_fetch_strictly_public` |
| Routes | `build40for40.com/day24/api` and `build40for40.com/day24/api/*` (zone routes, more specific than the landing Worker's `build40for40.com/day24/*`), plus `encorexl.build40for40.com` as a custom domain |
| Other wrangler | `workers_dev: false`, `preview_urls: false`, `observability.enabled: true` |
| Dependencies | Dumpling's exact versions: `@anthropic-ai/sdk`, `@cfworker/json-schema`, `@cloudflare/workers-oauth-provider@1.2.4`, `@modelcontextprotocol/server@2.4.0`, `agents@0.33.0`, `jose`, `zod`, `@day24/instructions: workspace:*`; dev `@cloudflare/vitest-plugin`, `typescript`, `vitest`, `wrangler` |

Request handling, as Dumpling's `index.ts`:

- `OAuthProvider` with `apiRoute: MCP_RESOURCE`, `apiHandler: mcpHandler`, `authorizeEndpoint: "/authorize"`, `tokenEndpoint: "/token"`, `clientRegistrationEndpoint: "/register"`, `clientIdMetadataDocumentEnabled: true`, `resourceMetadata: { resource: MCP_RESOURCE }`. The root `/.well-known/oauth-protected-resource` on the MCP host is rewritten to `/.well-known/oauth-protected-resource/mcp`.
- `defaultHandler`: `signIn()` (only `/authorize`, `/callback`, `/account` and `/switch-account` on the MCP origin), else the REST `api.fetch`. The REST API answers any host whose path starts with `BASE_PATH = "/day24/api"`, so `https://encorexl.build40for40.com/day24/api/...` works too. Anything else is `404 not_found`.
- Consent page copy says "Coach" where Dumpling says "Dumpling" (see open questions). Token props are `{ sub, client? }`.
- MCP is stateless: `createMcpHandler(createCoachServer, { route: "/mcp", allowedHostnames: ["encorexl.build40for40.com"] })`, a new `McpServer` per request.

Logs are JSON lines with ids, counts and timings only, never what anyone said or what's in memory: `coach_tool` `{tool, ms, calls?, error?}`, `mcp_sign_in` `{client_id}`, `coach_reflection`, `coach_reflection_failed`, `coach_reflection_skipped`, `coach_consolidation`, `coach_consolidation_failed`, `coach_wiki_lint` `{moved, written, removed, skipped, total_ms, usage}`, `coach_wiki_lint_failed` `{error, total_ms}`.

## 2. SQLite schema

`schema.ts` keeps Dumpling's `migrate(sql, now, to?): number` (append-only list, `schema_migrations` created outside the list, `to` only for tests). `init()` runs it in `transactionSync` and, when it started at version 0, seeds `USER.md` with frontmatter `{}` and an empty body, actor `seed`. When it started at 1, the same transaction backfills the recall index (`rebuildRecallIndex`). When it started below 3 (new people included), it seeds the wiki (`seedWiki`): `wiki/SCHEMA.md`, `wiki/index.md` and `wiki/log.md`, actor `seed`. No demo data.

Conventions: ids are `<prefix>_<10 chars of [a-z0-9]>` from `newId()` in `ids.ts` (`pg` program, `wk` workout, `it` item, `st` set, `in` injury). Dates are `YYYY-MM-DD` in Europe/London. Timestamps are ISO UTC (`new Date().toISOString()`). Weeks start on Monday and are keyed by that date. JSON arrays are stored as TEXT. Don't rely on `ON DELETE CASCADE`: code deletes children itself.

```sql
CREATE TABLE files (
  path TEXT PRIMARY KEY,
  kind TEXT NOT NULL CHECK (kind IN ('user', 'memory', 'session', 'wiki')),   -- 'wiki' from migration 3
  frontmatter TEXT NOT NULL DEFAULT '{}',
  body TEXT NOT NULL DEFAULT '',
  updated_at TEXT NOT NULL
);
CREATE TABLE file_versions (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  path TEXT NOT NULL,
  operation TEXT NOT NULL CHECK (operation IN ('created', 'modified', 'deleted')),
  kind TEXT NOT NULL,
  frontmatter TEXT NOT NULL,
  body TEXT NOT NULL,
  actor TEXT NOT NULL,            -- seed | user | mcp | session:<workout id> | consolidation | restore:<version id> | wiki | lint
  at TEXT NOT NULL
);
CREATE INDEX file_versions_path ON file_versions (path, id);
CREATE TABLE links (src TEXT NOT NULL, dst TEXT NOT NULL, kind TEXT NOT NULL, PRIMARY KEY (src, dst, kind));
CREATE INDEX links_dst ON links (dst);
CREATE TABLE settings (key TEXT PRIMARY KEY, value TEXT NOT NULL);   -- consolidated_at, recall_strategy, wiki_linted_at

CREATE TABLE injuries (
  id TEXT PRIMARY KEY,
  title TEXT NOT NULL,                       -- "Tennis elbow", "Left knee patellar tendon"
  areas TEXT NOT NULL,                       -- JSON BodyArea[], at least one
  side TEXT NOT NULL DEFAULT 'none' CHECK (side IN ('left', 'right', 'both', 'none')),
  status TEXT NOT NULL DEFAULT 'active' CHECK (status IN ('active', 'recovering', 'healed')),
  severity TEXT NOT NULL DEFAULT 'moderate' CHECK (severity IN ('mild', 'moderate', 'severe')),
  cause TEXT NOT NULL DEFAULT '',
  started_on TEXT,
  healed_on TEXT,
  avoid_patterns TEXT NOT NULL DEFAULT '[]',   -- JSON MovementPattern[]
  avoid_exercises TEXT NOT NULL DEFAULT '[]',  -- JSON exercise slugs
  rehab TEXT NOT NULL DEFAULT '',
  notes TEXT NOT NULL DEFAULT '',
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL
);
CREATE INDEX injuries_status ON injuries (status);

CREATE TABLE custom_exercises (
  slug TEXT PRIMARY KEY,                     -- always "my-..."
  name TEXT NOT NULL,
  data TEXT NOT NULL,                        -- JSON Exercise
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL
);

CREATE TABLE programs (
  id TEXT PRIMARY KEY,
  title TEXT NOT NULL,
  goal TEXT NOT NULL DEFAULT '',
  status TEXT NOT NULL CHECK (status IN ('active', 'ended')),
  started_on TEXT NOT NULL,
  ended_on TEXT,
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL
);
CREATE UNIQUE INDEX programs_one_active ON programs (status) WHERE status = 'active';

CREATE TABLE weeks (
  week_start TEXT PRIMARY KEY,               -- a Monday
  program_id TEXT,                           -- null for a week holding only unplanned workouts
  focus TEXT NOT NULL DEFAULT '',
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL
);

CREATE TABLE workouts (
  id TEXT PRIMARY KEY,
  week_start TEXT NOT NULL,
  date TEXT NOT NULL,
  position INTEGER NOT NULL DEFAULT 0,       -- order within the day
  kind TEXT NOT NULL CHECK (kind IN ('gym', 'tennis', 'mobility', 'rehab', 'conditioning', 'rest', 'other')),
  title TEXT NOT NULL,
  status TEXT NOT NULL DEFAULT 'planned' CHECK (status IN ('planned', 'done', 'skipped')),
  planned INTEGER NOT NULL DEFAULT 1,        -- 0: logged after the fact, never planned
  est_minutes INTEGER,
  notes TEXT NOT NULL DEFAULT '',            -- the coach's notes on the plan
  rpe REAL,                                  -- session RPE they reported, 1 to 10
  minutes INTEGER,                           -- how long it actually took
  pain INTEGER CHECK (pain BETWEEN 0 AND 10),
  feedback TEXT NOT NULL DEFAULT '',         -- how it went, in their words
  logged_at TEXT,
  reflect_after TEXT,                        -- set on every log; the alarm reflects once it has passed
  reflection_attempts INTEGER NOT NULL DEFAULT 0,
  reflected_at TEXT,
  reflection_error TEXT,
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL
);
CREATE INDEX workouts_date ON workouts (date, position);
CREATE INDEX workouts_week ON workouts (week_start);
CREATE INDEX workouts_unreflected ON workouts (reflect_after) WHERE reflected_at IS NULL AND reflection_error IS NULL;

CREATE TABLE workout_items (
  id TEXT PRIMARY KEY,
  workout_id TEXT NOT NULL,
  position INTEGER NOT NULL,
  block TEXT,                                -- shared label for a superset or circuit: "A", "B", "circuit"
  exercise_slug TEXT NOT NULL,
  sets INTEGER,
  reps_min INTEGER,
  reps_max INTEGER,                          -- equal to reps_min for a fixed count
  per_side INTEGER NOT NULL DEFAULT 0,
  load_kg REAL,
  duration_s INTEGER,
  distance_m INTEGER,
  rest_s INTEGER,
  rpe REAL,
  tempo TEXT,
  note TEXT NOT NULL DEFAULT ''
);
CREATE INDEX workout_items_workout ON workout_items (workout_id, position);

CREATE TABLE set_logs (
  id TEXT PRIMARY KEY,
  workout_id TEXT NOT NULL,
  item_id TEXT,                              -- null for an exercise that wasn't in the plan
  exercise_slug TEXT NOT NULL,
  set_number INTEGER NOT NULL,               -- 1-based per (workout, exercise)
  reps INTEGER,
  load_kg REAL,
  duration_s INTEGER,
  distance_m INTEGER,
  rpe REAL,
  pain INTEGER CHECK (pain BETWEEN 0 AND 10),
  note TEXT NOT NULL DEFAULT '',
  logged_at TEXT NOT NULL
);
CREATE INDEX set_logs_workout ON set_logs (workout_id, exercise_slug, set_number);
CREATE INDEX set_logs_exercise ON set_logs (exercise_slug, logged_at);
```

Migration 2 adds the recall index, one row per searchable document, keyed by `source` and `key` (a note's path, an injury, program or workout id, a week's Monday). FTS5 adds its own shadow tables (`recall_index_config`, `_content`, `_data`, `_docsize`, `_idx`).

```sql
CREATE VIRTUAL TABLE recall_index USING fts5(source UNINDEXED, key UNINDEXED, ref, text, tokenize = 'porter unicode61 remove_diacritics 2');
```

Migration 3 rebuilds `files` (SQLite can't change a `CHECK`) so its `kind` allows `wiki`: it creates `files_next` with the new check, copies every row, drops `files` and renames `files_next`. Nothing else changes.

A workout is unreflected when `reflect_after IS NOT NULL AND reflected_at IS NULL AND reflection_error IS NULL`.

## 3. Exercises and closed vocabularies

Catalogue and custom exercises share one shape. The catalogue lives in `catalog/data.ts` as `export const CATALOGUE: readonly Exercise[]`, typed so `tsc` checks every vocabulary value. Custom exercises are stored as JSON in `custom_exercises.data`.

```ts
export interface Exercise {
  slug: string;                     // kebab-case, unique across catalogue and custom; custom ones start "my-"
  name: string;                     // "Romanian deadlift"
  aliases: string[];                // "RDL"; search matches these
  modality: Modality;
  movement_pattern: MovementPattern;
  primary_muscles: Muscle[];
  secondary_muscles: Muscle[];
  equipment: Equipment[];           // everything it needs; ["bodyweight"] when nothing
  load_kind: LoadKind;              // external: needs a load; bodyweight: load_kg is added weight; none: no load
  default_metrics: Metric[];        // what a set records, in order: ["reps", "load"], ["duration"], ["distance", "duration"]
  difficulty: Difficulty;
  overview: string;                 // one or two sentences
  instructions: string[];           // steps, 3 to 8
  cues: string[];                   // short coaching cues, 2 to 5
  body_areas_stressed: BodyArea[];  // what it loads meaningfully; injuries rule exercises out through this
  substitutes: string[];            // slugs that resolve
  trains: TennisSkill[];            // tennis drills only, [] otherwise
}
```

```ts
export const MODALITIES = ["strength", "power", "conditioning", "cardio", "mobility", "rehab", "tennis"] as const;
export const MOVEMENT_PATTERNS = [
  "squat", "hinge", "lunge", "bridge", "calf_raise",
  "horizontal_push", "vertical_push", "horizontal_pull", "vertical_pull",
  "elbow_flexion", "elbow_extension", "shoulder_isolation", "wrist_grip", "carry",
  "core_flexion", "anti_extension", "anti_rotation", "rotation",
  "jump", "sprint", "change_of_direction", "cyclical", "throw",
  "groundstroke", "serve", "volley", "mobility",
] as const;
export const BODY_AREAS = [
  "neck", "shoulder", "elbow", "wrist_hand", "chest", "upper_back", "lower_back", "core",
  "hip", "groin", "hamstring", "quad", "knee", "calf_achilles", "shin", "ankle_foot",
] as const;
export const MUSCLES = [
  "neck", "upper_traps", "mid_traps", "lats", "rhomboids", "front_delts", "side_delts", "rear_delts",
  "rotator_cuff", "chest", "serratus", "biceps", "triceps", "forearms", "abs", "obliques", "spinal_erectors",
  "glutes", "glute_med", "hip_flexors", "adductors", "quads", "hamstrings", "calves", "tibialis",
] as const;
export const EQUIPMENT = [
  "bodyweight", "barbell", "dumbbell", "kettlebell", "cable", "machine", "bench", "rack", "pull_up_bar",
  "band", "mini_band", "medicine_ball", "box", "trap_bar", "landmine", "sled", "suspension_trainer",
  "foam_roller", "mat", "bike", "rower", "treadmill", "skipping_rope", "cones", "agility_ladder", "wall",
  "racket", "tennis_balls", "tennis_court", "ball_machine", "partner",
] as const;
export const LOAD_KINDS = ["external", "bodyweight", "none"] as const;
export const METRICS = ["reps", "load", "duration", "distance"] as const;
export const DIFFICULTIES = ["beginner", "intermediate", "advanced"] as const;
export const TENNIS_SKILLS = ["forehand", "backhand", "serve", "return", "volley", "overhead", "footwork", "split_step", "consistency", "point_play"] as const;
```

Catalogue content rules (catalogue task):

- At least 120 exercises: 45 strength or power, 15 conditioning or cardio, 20 mobility, 20 rehab (covering shoulder, elbow, wrist_hand, lower_back, hip, knee, calf_achilles, ankle_foot at least twice each), 25 tennis.
- These slugs must exist, because tests and the demo use them: `back-squat`, `goblet-squat`, `romanian-deadlift`, `bench-press`, `pull-up`, `front-plank`, `copenhagen-plank`, `spanish-squat`, `wrist-extensor-eccentric`, `tennis-serve-practice`, `tennis-match-play`, `split-step-reaction-drill`.
- Written fresh in plain UK English. Prag is a model for the shape only: never copy its data or prose.
- Every strength exercise has at least two substitutes. Every tennis exercise has `modality: "tennis"` and a non-empty `trains`. No catalogue slug starts with `my-`.

## 4. Prescriptions and logged sets

A workout item is one exercise with a flat prescription. Every field is optional; send what matters. A superset or circuit is items sharing a `block` label, in position order.

| Field | Type, limits | Meaning |
| --- | --- | --- |
| `sets` | int 1 to 20 | |
| `reps` | int 1 to 999, or `"8-12"` | stored as `reps_min`, `reps_max` |
| `per_side` | bool | reps or duration are per side |
| `load_kg` | 0 to 500 | added weight for bodyweight moves |
| `duration_s` | int 1 to 14,400 | per set |
| `distance_m` | int 1 to 100,000 | per set |
| `rest_s` | int 0 to 900 | after each set |
| `rpe` | 1 to 10 | target effort |
| `tempo` | `^[0-9X](-[0-9X]){3}$` | "3-1-1-0" |
| `note` | ≤200 chars | |

Rendered by `formatPrescription`: `4 × 6-8 @ 80 kg, rest 180 s, RPE 7, tempo 3-1-1-0`; `3 × 45 s per side`; `5 × 400 m, rest 90 s`. Seconds under 120 show as `45 s`, longer as `5 min`; metres under 1,000 as `400 m`, longer as `5 km`.

A logged set: `reps` (int 0 to 999), `load_kg`, `duration_s`, `distance_m`, `rpe`, `pain` (int 0 to 10), `note` (≤200). At least one of reps, load_kg, duration_s or distance_m. Rendered `8 × 80 kg, RPE 8, pain 2/10`.

## 5. Memory

| Note | Frontmatter | Body | Written by |
| --- | --- | --- | --- |
| `USER.md` (kind `user`) | the `Profile` (section 9) | their own text, then `## Learned` | `coach.saveProfile`, `PATCH /me` (profile and about), `coach.remember` and reflection (Learned) |
| `MEMORY.md` (kind `memory`) | `{}` | `# Memory`, then `## Lessons` | reflection and consolidation only; created on the first lesson |
| `wiki/SCHEMA.md`, `wiki/index.md`, `wiki/log.md` and any `wiki/**/*.md` (kind `wiki`) | `{}` | markdown the model writes: `# Title`, a one-line summary, then the page | the model through `coach.*` (actor `wiki`), the lint (actor `lint`), `seed` |
| `sessions/<date>-<workout id>.md` (kind `session`) | `{ workout_id, date, kind, title, status, injury_signals: string[] }` | `# <title>, <Thursday 3 December 2026>`, the summary, `## Done` (the rendered log), `## Learned about them`, `## Lessons`, `## Injury signals` (empty sections left out) | reflection |

Learned lines carry their source so they can be traced and rerun idempotently:

- `coach.remember`: `- <fact> (remembered 2026-12-03)`. Skipped, returning `saved: false`, when a line with the same text (case-insensitive, tags stripped) is already there.
- Reflection: `- <fact> ([[sessions/2026-12-03-wk_abc123defg]])`. A rerun replaces that session's lines (Dumpling's `sessionEntries`).
- Consolidation rewrites the lists without tags. `entryText` strips `- `, a trailing ` ([[...]])` and a trailing ` (remembered YYYY-MM-DD)`.

**The wiki** follows Karpathy's LLM wiki: the typed tables and session notes are the raw layer the model never edits, the pages under `wiki/` are the model's own, and `wiki/SCHEMA.md` holds the conventions. There are no collections and no validation of a page's shape: structure is only paths, `[[wikilinks]]`, the index and the schema page. `memory/wiki.ts` guards every change in code:

- **Paths:** writes, edits, moves and removes take only `WIKI_PATH`, `^wiki/(?:[A-Za-z0-9][A-Za-z0-9_-]*/){0,4}[A-Za-z0-9][A-Za-z0-9_-]*\.md$`, at most 120 characters. No `..`, no leading `/`, `.md` only. Anything else is `invalid_input`, so `USER.md`, `MEMORY.md` and `sessions/` can't be touched. Reads (`readPage`, `listPages`, `read_wiki`) take any note, so the coach can read session notes to file from.
- **Special pages:** `wiki/log.md` can't be written, edited, moved or removed (`page_protected`): only `coach.appendLog` adds to it, one line `## [YYYY-MM-DD] <kind> | <text>` (London date, text on one line, kind `ingest`, `query`, `reorganise` or `lint`), keeping the newest 300. `wiki/SCHEMA.md` and `wiki/index.md` can be rewritten but not moved or removed.
- **Limits:** a page is at most 20,000 characters (`MAX_PAGE_CHARS`, after trailing space is trimmed and one newline added), and the wiki at most 200 pages (`wiki_full` on a new one).
- **Versions:** every change goes through `writeFile` or `deleteFile`, so each is a version by `wiki` or `lint`, and `POST /versions/:id/restore` puts any page back. A move (`moveFile`) re-keys the page's versions to the new path, so its whole history stays restorable there, then writes it as `created`; `rewriteLinks` points every wiki page's links to the old path at the new one (heading and label kept), each as a new version, the log included.
- **Edits:** `editPage` replaces one exact piece of text, which must be on the page once (`invalid_input` naming how many times otherwise). `$` in the replacement is literal.
- **The index is the model's to keep.** Code never rewrites it. `checkWiki` reports `orphans` (pages no wiki page links to except the index, the schema and the log), `unindexed` (pages other than the index that it doesn't link to) and `broken_links` (links to notes that don't exist, from any page but the schema, which holds examples, and the log, which names removed pages). `renderCheck` turns that into one `Needs tidying: ...` line, or `""`.

`onboarding_needed` is `profile.onboarded_at === null`. `saveProfile` sets `onboarded_at` the first time the merged profile has at least one goal, `days_per_week` and `session_minutes`.

**Recall** searches one corpus of documents, `allDocuments` in `memory/documents.ts`, each built once by its own module: every vault note (ref = path, text = body), every injury (ref `injury in_x: <title>`, text = all its fields), every program (ref `program pg_x: <title>`, text = goal and dates), every week with a focus (ref `week of <Monday>`, text `Focus: ...`), and every workout with notes, feedback, set notes or item notes (ref `workout wk_x, <date> <title>`, text = title, notes, feedback, then set and item notes with exercise names). Queries are cut to words of 3+ letters or digits, up to 8.

Wiki pages are notes, so recall finds them like any other. `coach.searchPages` runs the same strategy with a `RecallScope` of `{ prefix: "wiki/" }`, which keeps it to notes whose path starts with the prefix (`fts` filters in SQL, `words` before scoring).

How it searches is a `RecallStrategy` (`search(sql, query, limit, scope?)`, sync or async, returning hits with a `score`, best first, named by `source` and `ref`), picked from a registry on every call: the person's `settings.recall_strategy`, else the `RECALL_STRATEGY` var, else `fts`. A name that isn't registered is skipped. `UserCoach.setRecallStrategy(name | null)` sets or clears the person's own; there's no tool or route for it.

- `fts` (default): FTS5 over `recall_index` with porter stemming and accents folded. Each word is quoted and the words are ORed, so nothing typed is FTS5 syntax and one word is enough. Ranked by `bm25` with the ref weighted twice the text.
- `words`: Dumpling's plain word matching over `allDocuments`, score = words found anywhere (substrings, no stemming). Needs no index.

Every write keeps `recall_index` in step inside its own transaction, whichever strategy is active: `writeFile`, `deleteFile` and `moveFile`, the injury upsert, and in `training.ts` every function that changes a program, week, workout, item or set reindexes that row (`reindexWorkout` and friends), deletes and re-plans included. Returns the best 6, each cut to 1,000 characters with `[cut short]` at each cut end, centred on the first match when the strategy knows where it is (`fts` does). Nothing found: `Nothing in their memory matches that.`

**The brief** `open_coach` returns is `openCoachText(buildBrief(...))`: the guide, then `## Where they are now`, then these `### ` sections in this order. The whole brief is capped at 20,000 characters.

1. **Now**: `It's 14:05 on Thursday 3 December 2026, UK time. This week runs Monday 30 November to Sunday 6 December (week_start 2026-11-30).`
2. **Profile**: one line per set field (`Goals:`, `Sports:`, `Level:`, `Experience:`, `Days a week:`, `Session length: 60 min`, `Preferred days:`, `Equipment:`, `Inspiration:`), then `About them, in their words:` (cut at 2,000 characters), then `Learned:` lines (newest 40). `Nothing yet.` when empty.
3. **Lessons (how to coach them)**: `MEMORY.md` lessons, or `None yet.`
4. **Injuries**: every active and recovering injury rendered by `renderInjury` (id, title, side, areas, status, severity, since, cause, avoid patterns, avoid exercises, rehab); then `Healed:` one line each for up to 5 (title, areas, healed_on, cause); then `Signals from recent sessions, not logged as injuries:` from session notes dated in the last 14 days. `None logged.` when there are none.
5. **Today**: every workout dated today, rendered in full by `renderWorkout`, or `Nothing planned today.`
6. **This week**: `renderWeekGlance`: program and focus, then one `renderWorkoutLine` per workout, or `No plan for this week yet.`
7. **Last logged**: the three most recent done or skipped workouts by date, one `renderWorkoutLine` each with RPE, pain and feedback cut at 200 characters, or `Nothing logged yet.`
8. **Wiki**: `wikiBrief`: `How it's laid out (wiki/SCHEMA.md):` then the schema (cut at 4,000 characters), `What's in it (wiki/index.md):` then the index (cut at 6,000), each with its headings pushed down three levels so they sit under the brief's own, then `renderCheck(checkWiki(sql))` when there's anything to tidy.
9. **Onboarding**: `Needed: ask the onboarding questions from the guide, then save them with execute (coach.saveProfile and coach.logInjury), before planning.` or `Done on 2026-12-03.`

## 6. Injury safety

`conflicts(exercise, injuries)` considers injuries with status `active` or `recovering` only (`CONFLICT_STATUSES`). For each, the strongest matching reason wins, one warning per (exercise or item, injury):

| Reason | Match |
| --- | --- |
| `avoid_exercise` | `exercise.slug` is in `injury.avoid_exercises` |
| `avoid_pattern` | `exercise.movement_pattern` is in `injury.avoid_patterns` |
| `stresses_area` | `exercise.body_areas_stressed` intersects `injury.areas`, unless the exercise's modality is `rehab` or `mobility` |

Side is not compared: a left knee injury flags every knee exercise, and the text names the side.

```ts
export interface InjuryWarning {
  exercise_slug: string;
  exercise_name: string;
  workout_id: string | null;   // null from search_exercises and get_exercise
  item_id: string | null;
  date: string | null;
  injury_id: string;
  injury_title: string;
  injury_status: "active" | "recovering";
  reason: "avoid_exercise" | "avoid_pattern" | "stresses_area";
  match: string;               // the slug, pattern or body area that matched
  text: string;                // one sentence, below
}
```

`text` is one of, with ` on Thu 3 Dec [it_x]` after the exercise name when there's an item:

- `Back squat: "Left knee" (in_x, recovering) says to avoid this exercise.`
- `Back squat: "Left knee" (in_x, recovering) says to avoid squat movements.`
- `Back squat loads the knee, and "Left knee" (in_x, recovering, left side) is there.`

`renderWarnings` returns `Injury warnings (the plan was saved, decide whether to change it):` plus one `- <text>` line each, or `""` when there are none. Warnings never block a write: `coach.planWeek`, `coach.updateWorkout` and `coach.logInjury` save first and warn after; `search_exercises` and `get_exercise` list conflicting exercises with their warnings rather than hiding them.

## 7. MCP tools

Eight read-only tools return compact readable text with ids for the chat. All but `open_coach` also return the same data as JSON in `structuredContent`, for a page that calls them, like a Claude artifact through the `mcp` capability: `recall` `{ hits }`, `search_exercises` `{ exercises }`, `get_exercise` `{ exercise, warnings }`, `get_week` `{ week_start, today, week }`, `show_workout` the `WorkoutScreen`, `get_history` the `History` and `read_wiki` `{ page }` or `{ prefix, pages }`. The workout screen saves through its own app-only tools (below). Every write the model makes goes through one more tool, `execute`, which runs a short script the model writes against the `coach.*` API. A `CoachError` from a read tool comes back as `{ content: [text(error.message)], isError: true }`. Input schemas are the zod schemas in `contract.ts` (section 9); each top-level field gets `.describe(tool.inputs[field])` from `@day24/instructions`. Annotations:

| Name | readOnlyHint | destructiveHint | idempotentHint | openWorldHint |
| --- | --- | --- | --- | --- |
| `read` | true | false | true | false |
| `script` | false | true | false | false |

| Tool | Title | Description | Input | Ann. |
| --- | --- | --- | --- | --- |
| `open_coach` | Open the coach | Opens the person's coach: how to coach them, their profile, injuries, today and this week. Call it first in every conversation, before replying. | `{}` | read |
| `recall` | Search their memory | Searches everything remembered: notes, past sessions, injuries and workout feedback. Use a few plain words. | `recallInput` | read |
| `search_exercises` | Find exercises | Searches the exercise library and their own exercises by words and filters, flagging anything an injury rules out. | `exerciseQuery` | read |
| `get_exercise` | Get an exercise | One exercise in full: how to do it, cues, substitutes and any injury warnings. | `getExerciseInput` | read |
| `get_week` | Show a week | Shows this week's plan, or another week's, with every workout and what was logged. | `getWeekInput` | read |
| `show_workout` | Show the workout screen | Opens the next workout on a screen: today's if it isn't finished, otherwise the next planned one. Start steps through one exercise at a time, with a rest timer and targets that adapt to what's logged. They still log by telling you in chat, and the screen follows. | `showWorkoutInput` | read |
| `get_history` | Show history | Past performance for one exercise, or logged workouts over a date range. | `historyQuery` | read |
| `read_wiki` | Read their wiki | Reads a page of the coach's wiki about them by path, or lists a folder's pages. Start with wiki/index.md. | `readWikiInput` `{ path? }` | read |
| `execute` | Save to the coach | Runs a short JavaScript function against the coach.* API: every save and change goes through here. Chain several steps in one call, like searching exercises, planning the week and reading back the ids. | `{ code }` | script |

What each read tool returns (renderers in brackets) and its errors:

| Tool | Returns | Errors |
| --- | --- | --- |
| `open_coach` | the brief (section 5) | none |
| `recall` | `renderRecall`: `## <ref>` then text, per hit | none |
| `search_exercises` | `renderExerciseHits`: `- <slug> · <name> · <modality>, <pattern> · <equipment>` per hit, warnings indented under it, `(custom)` on their own. `No exercises match. Try fewer words or filters.` | `invalid_input` when no query and no filter |
| `get_exercise` | `renderExercise`: name, slug, source, modality, pattern, muscles, equipment, load kind, metrics, difficulty, overview, numbered steps, cues, substitutes (slug and name), trains, then `renderWarnings` | `exercise_not_found` |
| `get_week` | `renderWeek`, or `No plan for the week of Mon 7 Dec yet.` | none |
| `show_workout` | `renderScreen`: `The workout screen is open on the next workout, today, 2026-12-03:` (or `the workout under way`), `renderWorkout` for it, then each exercise's next set and why it moved, or a line saying nothing is planned from that day on. `structuredContent` is the `WorkoutScreen` | none |
| `get_history` | `renderHistory` | `exercise_not_found` |
| `read_wiki` | a `path` ending `.md`: `renderPage` (`<path>, updated <date>`, `Linked from: ...` when anything does, then the body). Otherwise the folder (`path` with one trailing `/`, or `wiki/` without one): `renderPageList`, `- <path>: <title>. <summary>` per note, or `No pages under <prefix>.` | `page_not_found` |

### The workout screen

`show_workout` carries `_meta: { ui: { resourceUri: "ui://coach/workout.html" }, "ui/resourceUri": "ui://coach/workout.html" }`, the MCP Apps link to its screen. The server lists that resource, and `resources/read` returns one self-contained HTML document as `text/html;profile=mcp-app` with `_meta.ui: { prefersBorder: true, preferredDisplayMode: "fullscreen" }`. Its script is the `App` from `@modelcontextprotocol/ext-apps`, bundled inline by `scripts/build-screen.mjs`, so it loads nothing from the network and needs no CSP domains.

`WorkoutScreen` is `{ today, date, week_start, week: WeekView | null, next: NextWorkout | null, injuries: [{ id, title, status, areas, side }], warnings: InjuryWarning[] }`: the day asked for, its whole week, the next workout, active and recovering injuries, and the warnings they raise against that week's planned items. `UserCoach.getWorkoutScreen(date?)` builds it, today by default.

`NextWorkout` is `{ workout: WorkoutView, in_progress, targets: SetTarget[], guides: [{ slug, overview, cues }], warnings: InjuryWarning[] }`, from `training.nextWorkout`: the first workout on or after the date, rest days aside, that is still `planned` or under way (`done` with no `rpe`, `minutes`, `pain` or `feedback` yet). `in_progress` is true for the second. `SetTarget` is `{ item_id, done, sets, set_number, reps_min, reps_max, per_side, load_kg, duration_s, distance_m, rest_s, why }` for each item: the next set, its prescription adjusted by `targetFor` in `src/targets.ts` from the sets logged against it and the exercise's sets in its previous session, and `why` when the load moved.

The screen saves through six tools with `_meta.ui.visibility: ["app"]`, which hosts keep out of the model's tool list. Their annotations are `{ readOnlyHint: false, destructiveHint: false, idempotentHint: false, openWorldHint: false }`, and each returns `renderScreen` and the `WorkoutScreen` for the day the workout is on afterwards, or the `CoachError` as `isError`:

| Tool | Input | Does |
| --- | --- | --- |
| `screen_log_set` | `screenSetInput`: `item_id` and the set fields | `logSet` |
| `screen_undo_set` | `undoSetInput`: `set_id` | `deleteSet`: removes the set and renumbers that exercise's later sets. A planned workout left with no sets, effort, minutes, pain or feedback goes back to `planned` with nothing logged; otherwise it is marked logged again for reflection. `set_not_found` |
| `screen_finish_workout` | `finishWorkoutInput`: `workout_id`, `rpe`, `minutes`, `pain`, `feedback`, `as_planned` | `logWorkout` with status `done` |
| `screen_skip_workout` | `skipWorkoutInput`: `workout_id`, `reason` | A done workout is `workout_done`. One dated after today is skipped in place with `updateWorkout`, since logging would move it to today. Otherwise `logWorkout` skipped with the reason as feedback |
| `screen_restore_workout` | `restoreWorkoutInput`: `workout_id` | `updateWorkout` back to `planned` |
| `screen_move_workout` | `moveWorkoutInput`: `workout_id`, `date` | `updateWorkout` to another day in its week |

The page has two states. Up next lists `next`'s exercises with their targets and a Start button. Start (or opening on a workout `in_progress`) shows one item at a time: its guide, the target, dots for its sets, a rest or work timer, previous and next, and End workout, which calls `screen_finish_workout` with the minutes since the start and then sends `ui/message` "I've finished <title>." so the coach runs the wrap-up. Items sharing a `block` are labelled `A1`, `A2`, and the current item alternates within them. Sets are logged in the chat: during a workout the page re-reads `show_workout` every 10 seconds and on becoming visible, moves to the current item when the logged count changes, and runs the rest clock from the new set's `logged_at`. Start asks for `pip` where the host offers it, otherwise `fullscreen` (Claude's side panel). It calls `ui/update-model-context` with the workout, item id and set after each change, re-reads once when it opens so an old message shows what's saved now, and loads its own data when no tool result arrives. The resource's `_meta.ui` adds `preferredDisplayMode: "fullscreen"`, a Claude extension that opens it in the side panel.

### execute

`execute` takes `{ code }`: an async arrow function in plain JavaScript, at most 20,000 characters. `mcp/api.ts` runs it with `DynamicWorkerExecutor` from `@cloudflare/codemode`, through the `LOADER` worker loader binding, in a fresh isolate with `globalOutbound: null` (no `fetch` or `connect`), no env and a 30 second timeout. The only thing in scope is `coach`, whose methods are host functions bound to the signed-in person's `UserCoach` stub, so a script can't name another person, see the WorkOS id or reach a secret.

Each `coach.<method>(input)` takes one object, checks it against the contract schema (`coach.<method>: <zod's message>` on failure, before anything reaches the coach), calls the `UserCoach` RPC method and resolves to its structured result. A `CoachError` throws `coach.<method>: <message>`. Each call is its own transaction, so a script that throws keeps what the calls before it saved.

The tool's description is `executeToolDescription(API_TYPES)`: the short description, how to write a script, an example, then TypeScript declarations generated by `generateTypesFromJsonSchema` from each method's described input schema, with the `@param` lines and `unknown` output types the generator adds removed.

It returns, as text: the returned value as compact JSON (a string as it is, `Done.` for nothing), cut down with `truncateResult` when it's large, then `Logs:` and the `console` lines. On an error, `isError: true` and `Error: <message>` followed by `Finished before it, and saved: coach.x, coach.y.` or `Nothing ran before it.` It logs `{ event: "coach_tool", tool: "execute", ms, calls, error? }`, where `calls` lists the methods that finished.

| Method | Input | Resolves to |
| --- | --- | --- |
| `saveProfile` | `profilePatch` | `PublicProfile` |
| `remember` | `rememberInput` | `{ saved }` |
| `recall` | `recallInput` | `RecallHit[]` |
| `searchExercises` | `exerciseQuery`, with a query or a filter | `ExerciseHit[]` |
| `getExercise` | `getExerciseInput` | `{ exercise, warnings }` |
| `addExercise` | `exerciseInput` | `{ exercise, warnings }` |
| `logInjury` | `injuryInput` | `{ injury, warnings }` for this week's planned items |
| `updateInjury` | `updateInjuryInput` | `Injury` |
| `planWeek` | `planWeekInput` | `PlanWeekResult` |
| `getWeek` | `getWeekInput` | `{ week_start, today, week }` |
| `updateWorkout` | `updateWorkoutInput` | `{ workout, warnings }` |
| `logWorkout` | `logWorkoutInput` | `WorkoutView` |
| `logSet` | `logSetInput` | `LogSetResult` |
| `getHistory` | `historyQuery` | `History` |
| `readPage` | `readPageInput` `{ path }`, any note | `WikiPage` |
| `listPages` | `listPagesInput` `{ prefix? }`, default `wiki/` | `PageSummary[]`, by path |
| `searchPages` | `searchPagesInput` `{ query }` | `RecallHit[]`, wiki pages only |
| `writePage` | `writePageInput` `{ path, body }` | `{ path, created }` |
| `editPage` | `editPageInput` `{ path, find, replace }` | `{ path }` |
| `movePage` | `movePageInput` `{ from, to }` | `{ from, to, relinked }` |
| `removePage` | `removePageInput` `{ path }` | `{ path, linked_from }`, the wiki pages that still link to it |
| `appendLog` | `appendLogInput` `{ kind, text }` | `{ line }` |
| `checkWiki` | `{}` | `WikiCheck` |

`renderWorkoutLine`: `Thu 3 Dec · wk_x · gym · Lower body strength · planned · ~60 min` (logged ones add `· RPE 7 · pain 2/10 · "<feedback>"`). `renderWorkout`: that line, `Notes: ...`, one line per item `  A1 it_x back-squat (Back squat): <prescription>. <note>` (label is block plus index within the block, or `-` with no block), then `Logged:` and `Sets:` grouped by exercise when there are any. `renderWeek`: `Week of Mon 30 Nov 2026 (2026-11-30 to 2026-12-06)`, `Program: <title> (<id>). Goal: <goal>`, `Focus: ...`, then each `renderWorkout`.

### Rules

- **planWeek**: `week_start` (default this week) is normalised to its Monday and must be this week or next, else `week_out_of_range`. Every workout `date` must fall in that week (`date_outside_week`, naming the date). Every `exercise_slug` must resolve to the catalogue or a custom exercise, else `unknown_exercises` with `slugs` and the message `Unknown exercises: x, y. Use search_exercises, or coach.addExercise for their own.` Program: with no active program and no `program_title`, `program_required`; a `program_title` matching the active one (trimmed, case-insensitive) updates its goal when given; a different title ends the active program (`ended_on` = the day before `week_start`) and starts a new one (`started_on` = `week_start`). Then, in one transaction: upsert the week row (`focus` when given), delete that week's `planned` workouts and their items, insert the new ones with `position` in input order per date. `done` and `skipped` workouts stay. An empty `workouts` list clears the week's plan. Warnings cover every new item. The program a week belongs to goes by dates, not by which one is newest: planning next week under a new `program_title` gives the old program an `ended_on` of this Sunday, and it stays this week's program until then.
- **updateWorkout**: needs at least one field besides `workout_id` (`nothing_to_change`). A `done` workout can't be changed (`workout_done`: `It's already logged. Use coach.logWorkout to correct it.`). `date` must stay in the workout's week. `items` replaces all items; `swaps` swaps one item's exercise and keeps its prescription, setting its note to `Swapped from <old name>: <reason>.` followed by any old note. Sending both is `invalid_input`. `status` may be `planned` or `skipped`. It never schedules a reflection. Setting a skipped workout back to `planned` clears what was logged on it (`logged_at`, effort, pain, feedback and any pending reflection).
- **logWorkout**: with `workout_id`, logs that workout. Without it, `kind` and `title` are required and `date` defaults to today; it creates a workout with `planned = 0` at the end of that day (creating the week row with the active program, or none, when missing). `date` after today is `date_in_future`. With `workout_id`, a `date` moves the workout there, and without one a workout dated after today moves to today. `status` defaults to `done`. `as_planned: true` writes one set per prescribed set of each item from its prescription (reps = `reps_max`); it needs a planned workout and can't go with `sets` or `skipped` (`invalid_input`). `sets` or `as_planned` replace all existing set logs of that workout; leaving both out keeps them. Each set needs `item_id` (of this workout) or `exercise_slug`. Logging again updates the fields sent.
- **logSet**: needs `item_id`, or `workout_id` with `exercise_slug`, and at least one of reps, load_kg, duration_s, distance_m (`invalid_input`). It marks a `planned` or `skipped` workout `done`, and moves one dated after today to today, as `logWorkout` does without a `date`. `set_number` is the next for that exercise in that workout.
- Every `logWorkout` and `logSet` sets, in the same transaction, `logged_at = now` (if unset), `reflect_after = now + REFLECT_QUIET_MINUTES`, `reflected_at = NULL`, `reflection_error = NULL`, `reflection_attempts = 0`, then the RPC method calls `setNextAlarm()`.
- **get_history**: with `exercise_slug` (must resolve, else `exercise_not_found`), the last `limit` (default 10, max 50) workouts with sets of it, newest first, each `Thu 3 Dec · wk_x: 8 × 80 kg, 8 × 80 kg, 6 × 85 kg`, then `Best: 100 kg × 5 on 2026-11-20` (heaviest load, then most reps; for unloaded exercises most reps, longest duration or distance). Without it, done and skipped workouts from `from` (default `to` minus 27 days) to `to` (default today), filtered by `kind`, newest first, as `renderWorkoutLine`.
- **search_exercises** and **searchExercises**: need `query` or at least one filter. Words are lowercase tokens of 2+ characters; per word: name or alias 3, slug, pattern, modality, muscles, equipment or trains 2, overview or cues 1. Filters are exact; `equipment` keeps exercises whose equipment is all in the list or `bodyweight`; `area` keeps exercises whose `body_areas_stressed` include it. Sort by score, then name. `limit` defaults to 10. With no query, sort by name.
- **remember** refuses nothing by itself, but the guide and the method's description say what never to store.

## 8. REST API

Base `https://build40for40.com/day24/api`. Every route needs `Authorization: Bearer <WorkOS access token>`, verified as in Dumpling's `workos.ts`; without one, `401 { "error": "sign_in_required" }` with `WWW-Authenticate: Bearer realm="day24"`. Errors are `{ "error": code, "message"?: string, "slugs"?: string[], "issues"?: { path: string, message: string }[] }`. Bodies are JSON, at most 64 KB (`413 body_too_large`, `400 invalid_json`). A body that fails its zod schema is `400 invalid_input` with `issues`. Unknown path `404 not_found`; wrong method `405 method_not_allowed` with `Allow`. Every `CoachError` maps through `COACH_ERROR_STATUS`.

| Method and path | Body or query | 2xx response | Errors |
| --- | --- | --- | --- |
| `GET /me` | | `200 { id, profile, about, learned, onboarding_needed, updated_at }` | |
| `PATCH /me` | `{ about?: string ≤20,000, profile?: ProfilePatch }`, at least one | `200` as GET | `invalid_input` |
| `DELETE /me` | | `204`, after revoking every MCP grant (`revokeMcpGrants`), `wipe()`, then deleting the WorkOS user | `503 account_deletion_unavailable` (no `WORKOS_API_KEY`), `502 account_deletion_failed` (safe to retry) |
| `GET /exercises` | `?q=&modality=&movement_pattern=&muscle=&area=&equipment=a,b&limit=` (limit 1 to 500, default 50; no query or filter lists everything by name) | `200 { exercises: ExerciseHit[] }` | `invalid_input` |
| `POST /exercises` | `ExerciseInput` | `201 { exercise: ExerciseView, warnings }` | `409 exercise_exists` |
| `GET /exercises/:slug` | | `200 { exercise: ExerciseView, warnings }` | `404 exercise_not_found` |
| `GET /injuries` | `?status=active,recovering` (default all) | `200 { injuries: Injury[] }`, newest `started_on` first | `invalid_input` |
| `POST /injuries` | `InjuryInput` | `201 { injury, warnings }` | `invalid_input` |
| `PATCH /injuries/:id` | `UpdateInjuryInput` without `injury_id` | `200 { injury }` | `404 injury_not_found`, `nothing_to_change` |
| `GET /weeks/current` | | `200 { week_start, today, week: WeekView or null }` | |
| `GET /weeks/:week_start` | any date, normalised to its Monday | `200 { week_start, today, week }` | `400 invalid_date` |
| `GET /workouts/:id` | | `200 { workout: WorkoutView }` | `404 workout_not_found` |
| `PATCH /workouts/:id` | `UpdateWorkoutInput` without `workout_id` | `200 { workout, warnings }` | as `coach.updateWorkout` |
| `POST /workouts` | `LogWorkoutInput` without `workout_id`: an unplanned workout | `201 { workout }` | as `coach.logWorkout` |
| `POST /workouts/:id/log` | `LogWorkoutInput` without `workout_id` | `200 { workout }` | as `coach.logWorkout` |
| `POST /workouts/:id/sets` | `LogSetInput` without `workout_id` | `201 { set, workout }` | as `coach.logSet` |
| `GET /history` | `?exercise=&from=&to=&kind=&limit=` | `200 History` | `exercise_not_found`, `invalid_input` |
| `GET /notes` | `?kind=user,memory,session,wiki` | `200 { notes: NoteSummary[] }`, newest first | `400 invalid_kind` |
| `GET /notes/<path>` | | `200 NoteView` | `404 note_not_found` |
| `GET /versions` | `?path=` | `200 { versions: NoteVersion[] }`, newest first | `400 path_required` |
| `POST /versions/:id/restore` | | `200 { path }` | `404 version_not_found` |

There's no REST route for planning a week: planning is the coach's job.

## 9. Modules and exact signatures

All under `workers/coach/src`. Each `foo.ts` gets a colocated `foo.test.ts`. Dependencies point one way: `contract`, `time`, `ids`, `settings` ← `catalog` ← `training`, `memory` ← `reflection`, `consolidation`, `wiki-lint`, `coach` ← `mcp/server`, `index`. `training` and `memory` meet only at recall: `training` writes to the index through `memory/recall-fts.ts`, and `memory/documents.ts` gathers `trainingDocuments`. Otherwise `coach.ts` passes data between them.

| Files | Task |
| --- | --- |
| `contract.ts`, `ids.ts`, `time.ts`, `schema.ts`, `http.ts`, `workos.ts`, `mcp/signin.ts`, `index.ts` (frame), `coach.ts` (class skeleton: `init`, `sql`, `wipe`, `setNextAlarm` stub, `alarm` stub), `testing.ts`, `env.d.ts`, `wrangler.jsonc`, `vitest.config.ts`, `package.json` | scaffold (2) |
| `catalog/data.ts`, `catalog/index.ts` | catalogue (3) |
| `training.ts` | training (4) |
| `memory/wikilinks.ts`, `memory/vault.ts`, `memory/profile.ts`, `memory/injuries.ts`, `memory/recall.ts`, `memory/recall-strategy.ts`, `memory/recall-words.ts`, `memory/recall-fts.ts`, `memory/documents.ts`, `memory/brief.ts`, `settings.ts` | memory (5) |
| `mcp/server.ts`, REST `route()` in `index.ts`, RPC methods in `coach.ts` | wiring (7) |
| `claude.ts`, `reflection.ts`, `consolidation.ts`, `alarm()` and `setNextAlarm()` in `coach.ts` | reflection (8) |
| `memory/wiki.ts`, `wiki-lint.ts`, migration 3 | the wiki, added after the build |

### contract.ts (scaffold)

The constants from section 3, plus:

```ts
export const WORKOUT_KINDS = ["gym", "tennis", "mobility", "rehab", "conditioning", "rest", "other"] as const;
export const WORKOUT_STATUSES = ["planned", "done", "skipped"] as const;
export const PROGRAM_STATUSES = ["active", "ended"] as const;
export const INJURY_STATUSES = ["active", "recovering", "healed"] as const;
export const CONFLICT_STATUSES = ["active", "recovering"] as const;
export const SEVERITIES = ["mild", "moderate", "severe"] as const;
export const SIDES = ["left", "right", "both", "none"] as const;
export const LEVELS = ["returning", "intermediate", "advanced"] as const;
export const WEEKDAYS = ["mon", "tue", "wed", "thu", "fri", "sat", "sun"] as const;
export const NOTE_KINDS = ["user", "memory", "session", "wiki"] as const;
export const WIKI_LOG_KINDS = ["ingest", "query", "reorganise", "lint"] as const;
export const MAX_PAGE_CHARS = 20_000, MAX_PATH_CHARS = 120;
export const REFLECT_QUIET_MINUTES = 20;
// One type per list, singular PascalCase: WorkoutKind, WorkoutStatus, ProgramStatus, InjuryStatus, Severity, Side, Level,
// Weekday, NoteKind, WikiLogKind, Modality, MovementPattern, BodyArea, Muscle, Equipment, LoadKind, Metric, Difficulty, TennisSkill.

const text = (max: number) => z.string().trim().max(max);
export const isoDate = z.string().regex(/^\d{4}-\d{2}-\d{2}$/).refine(isDate, "Use a real date as YYYY-MM-DD.");
export const slug = z.string().trim().toLowerCase().max(64).regex(/^[a-z0-9]+(-[a-z0-9]+)*$/);
export const id = z.string().trim().regex(/^[a-z]{2}_[a-z0-9]{10}$/);
const int = (min: number, max: number) => z.number().int().min(min).max(max);

export const prescriptionInput = z.object({
  exercise_slug: slug, block: text(12).min(1).optional(), sets: int(1, 20).optional(),
  reps: z.union([int(1, 999), z.string().trim().regex(/^\d{1,3}(-\d{1,3})?$/)]).optional(), per_side: z.boolean().optional(),
  load_kg: z.number().min(0).max(500).optional(), duration_s: int(1, 14_400).optional(), distance_m: int(1, 100_000).optional(),
  rest_s: int(0, 900).optional(), rpe: z.number().min(1).max(10).optional(),
  tempo: z.string().trim().regex(/^[0-9X](-[0-9X]){3}$/).optional(), note: text(200).optional(),
});
const setFields = {
  reps: int(0, 999).optional(), load_kg: z.number().min(0).max(500).optional(), duration_s: int(1, 14_400).optional(),
  distance_m: int(1, 100_000).optional(), rpe: z.number().min(1).max(10).optional(), pain: int(0, 10).optional(), note: text(200).optional(),
};
export const setInput = z.object({ item_id: id.optional(), exercise_slug: slug.optional(), ...setFields });
export const profilePatch = z.object({
  name: text(40).optional(), goals: z.array(text(120).min(1)).max(5).optional(), sports: z.array(text(40).min(1)).max(6).optional(),
  level: z.enum(LEVELS).optional(), experience: text(500).optional(), days_per_week: int(1, 7).optional(),
  session_minutes: int(10, 240).optional(), preferred_days: z.array(z.enum(WEEKDAYS)).max(7).optional(),
  equipment: z.array(z.enum(EQUIPMENT)).max(40).optional(), inspiration: text(120).optional(),
});
export const rememberInput = z.object({ fact: text(300).min(3) });
export const recallInput = z.object({ query: text(200).min(2) });
export const exerciseQuery = z.object({
  query: text(100).optional(), modality: z.enum(MODALITIES).optional(), movement_pattern: z.enum(MOVEMENT_PATTERNS).optional(),
  muscle: z.enum(MUSCLES).optional(), area: z.enum(BODY_AREAS).optional(), equipment: z.array(z.enum(EQUIPMENT)).max(40).optional(),
  limit: int(1, 25).optional(),
});
export const getExerciseInput = z.object({ slug });
export const exerciseInput = z.object({
  name: text(60).min(2), modality: z.enum(MODALITIES), movement_pattern: z.enum(MOVEMENT_PATTERNS),
  equipment: z.array(z.enum(EQUIPMENT)).min(1).max(5), load_kind: z.enum(LOAD_KINDS), default_metrics: z.array(z.enum(METRICS)).min(1).max(4),
  body_areas_stressed: z.array(z.enum(BODY_AREAS)).max(6), primary_muscles: z.array(z.enum(MUSCLES)).max(4).optional(),
  secondary_muscles: z.array(z.enum(MUSCLES)).max(6).optional(), aliases: z.array(text(40).min(1)).max(5).optional(),
  difficulty: z.enum(DIFFICULTIES).optional(), overview: text(300).optional(), instructions: z.array(text(200).min(1)).max(8).optional(),
  cues: z.array(text(100).min(1)).max(5).optional(), substitutes: z.array(slug).max(5).optional(), trains: z.array(z.enum(TENNIS_SKILLS)).max(4).optional(),
});
export const injuryInput = z.object({
  title: text(80).min(1), areas: z.array(z.enum(BODY_AREAS)).min(1).max(4), side: z.enum(SIDES).optional(),
  status: z.enum(INJURY_STATUSES).optional(), severity: z.enum(SEVERITIES).optional(), cause: text(300).optional(),
  started_on: isoDate.optional(), healed_on: isoDate.optional(), avoid_patterns: z.array(z.enum(MOVEMENT_PATTERNS)).max(10).optional(),
  avoid_exercises: z.array(slug).max(20).optional(), rehab: text(500).optional(), notes: text(500).optional(),
});
export const updateInjuryInput = injuryInput.partial().extend({ injury_id: id });
const workoutFields = {
  kind: z.enum(WORKOUT_KINDS), title: text(80).min(1), est_minutes: int(5, 300).optional(), notes: text(500).optional(),
};
export const workoutPlanInput = z.object({ date: isoDate, ...workoutFields, items: z.array(prescriptionInput).max(20).optional() });
export const planWeekInput = z.object({
  program_title: text(80).min(1).optional(), program_goal: text(300).optional(), week_start: isoDate.optional(),
  focus: text(300).optional(), workouts: z.array(workoutPlanInput).max(14),
});
export const getWeekInput = z.object({ week_start: isoDate.optional() });
export const updateWorkoutInput = z.object({
  workout_id: id, date: isoDate.optional(), kind: workoutFields.kind.optional(), title: workoutFields.title.optional(),
  est_minutes: workoutFields.est_minutes, notes: workoutFields.notes, status: z.enum(["planned", "skipped"]).optional(),
  items: z.array(prescriptionInput).max(20).optional(),
  swaps: z.array(z.object({ item_id: id, exercise_slug: slug, reason: text(200).min(1) })).min(1).max(10).optional(),
});
export const logWorkoutInput = z.object({
  workout_id: id.optional(), date: isoDate.optional(), kind: workoutFields.kind.optional(), title: workoutFields.title.optional(),
  status: z.enum(["done", "skipped"]).optional(), rpe: z.number().min(1).max(10).optional(), minutes: int(1, 600).optional(),
  pain: int(0, 10).optional(), feedback: text(1000).optional(), as_planned: z.boolean().optional(), sets: z.array(setInput).max(80).optional(),
});
export const logSetInput = setInput.extend({ workout_id: id.optional() });
export const WIKI_PATH: RegExp;   // section 5
export const wikiPath = z.string().trim().max(MAX_PATH_CHARS).regex(WIKI_PATH, "Use a path under wiki/ ...");
export const readPageInput = z.object({ path: z.string().trim().min(1).max(200) });
export const listPagesInput = z.object({ prefix: z.string().trim().max(200).optional() });
export const searchPagesInput = recallInput;
export const writePageInput = z.object({ path: wikiPath, body: z.string().max(MAX_PAGE_CHARS) /* not blank */ });
export const editPageInput = z.object({ path: wikiPath, find: z.string().min(1).max(MAX_PAGE_CHARS), replace: z.string().max(MAX_PAGE_CHARS) });
export const movePageInput = z.object({ from: wikiPath, to: wikiPath });
export const removePageInput = z.object({ path: wikiPath });
export const appendLogInput = z.object({ kind: z.enum(WIKI_LOG_KINDS), text: text(200).min(3) });
export const checkWikiInput = z.object({});
export const readWikiInput = z.object({ path: z.string().trim().max(200).optional() });
export const historyQuery = z.object({
  exercise_slug: slug.optional(), from: isoDate.optional(), to: isoDate.optional(), kind: z.enum(WORKOUT_KINDS).optional(), limit: int(1, 50).optional(),
});
// Input types: z.infer of each, PascalCase: PrescriptionInput, SetInput, ProfilePatch, ExerciseQuery, ExerciseInput, InjuryInput,
// UpdateInjuryInput, WorkoutPlanInput, PlanWeekInput, UpdateWorkoutInput, LogWorkoutInput, LogSetInput, HistoryQuery, EditPageInput.

export interface Profile {
  name: string; goals: string[]; sports: string[]; level: Level | null; experience: string;
  days_per_week: number | null; session_minutes: number | null; preferred_days: Weekday[]; equipment: Equipment[];
  inspiration: string; onboarded_at: string | null;
}
export const EMPTY_PROFILE: Profile; // every string "", every list [], every nullable null
export interface PublicProfile { profile: Profile; about: string; learned: string[]; onboarding_needed: boolean; updated_at: string }
export interface RememberResult { saved: boolean; line: string }

export interface ExerciseView extends Exercise { source: "catalogue" | "custom" }
export interface ExerciseHit { exercise: ExerciseView; warnings: InjuryWarning[] }
export interface Injury {
  id: string; title: string; areas: BodyArea[]; side: Side; status: InjuryStatus; severity: Severity; cause: string;
  started_on: string | null; healed_on: string | null; avoid_patterns: MovementPattern[]; avoid_exercises: string[];
  rehab: string; notes: string; created_at: string; updated_at: string;
}
// InjuryWarning: section 6. Exercise: section 3.

export interface Prescription {
  sets: number | null; reps_min: number | null; reps_max: number | null; per_side: boolean; load_kg: number | null;
  duration_s: number | null; distance_m: number | null; rest_s: number | null; rpe: number | null; tempo: string | null; note: string;
}
export interface WorkoutItem extends Prescription { id: string; position: number; block: string | null; exercise_slug: string; exercise_name: string }
export interface SetLog {
  id: string; workout_id: string; item_id: string | null; exercise_slug: string; exercise_name: string; set_number: number;
  reps: number | null; load_kg: number | null; duration_s: number | null; distance_m: number | null; rpe: number | null;
  pain: number | null; note: string; logged_at: string;
}
export interface WorkoutSummary {
  id: string; week_start: string; date: string; position: number; kind: WorkoutKind; title: string; status: WorkoutStatus;
  planned: boolean; est_minutes: number | null; rpe: number | null; minutes: number | null; pain: number | null; feedback: string; logged_at: string | null;
}
export interface WorkoutView extends WorkoutSummary { notes: string; items: WorkoutItem[]; sets: SetLog[] }
export interface Program { id: string; title: string; goal: string; status: ProgramStatus; started_on: string; ended_on: string | null }
export interface WeekView { week_start: string; week_end: string; program: Program | null; focus: string; workouts: WorkoutView[] }
export interface PlannedExercise { exercise: Exercise; workout_id: string; item_id: string; date: string }
export interface PlanWeekResult { week: WeekView; warnings: InjuryWarning[]; replaced: number; kept: number }
export interface WorkoutResult { workout: WorkoutView; warnings: InjuryWarning[] }
export interface LogSetResult { set: SetLog; workout: WorkoutView; planned_sets: number | null }
export type History =
  | { kind: "exercise"; exercise: { slug: string; name: string }; sessions: { date: string; workout_id: string; title: string; sets: SetLog[] }[]; best: (SetLog & { date: string }) | null }
  | { kind: "workouts"; from: string; to: string; workouts: WorkoutSummary[] };

export interface RecallHit { source: "note" | "injury" | "program" | "week" | "workout"; ref: string; text: string }
export interface NoteSummary { path: string; kind: NoteKind; title: string; updated_at: string }
export interface NoteView extends NoteSummary { frontmatter: Record<string, unknown>; body: string; linked_from: string[] }
export interface NoteVersion { id: number; path: string; operation: "created" | "modified" | "deleted"; actor: string; at: string }
export interface PageSummary { path: string; title: string; summary: string; updated_at: string }   // summary: the first line of text after the title, ≤160
export interface WikiPage extends PageSummary { body: string; links: string[]; linked_from: string[] }
export interface WikiCheck { pages: number; orphans: string[]; unindexed: string[]; broken_links: { page: string; target: string }[] }

export type CoachErrorCode =
  | "invalid_input" | "nothing_to_change" | "program_required" | "week_out_of_range" | "date_outside_week" | "date_in_future"
  | "unknown_exercises" | "exercise_not_found" | "injury_not_found" | "workout_not_found" | "item_not_found" | "set_not_found"
  | "note_not_found" | "version_not_found" | "exercise_exists" | "workout_done"
  | "page_not_found" | "page_exists" | "page_protected" | "wiki_full";
export interface CoachError { error: CoachErrorCode; message: string; slugs?: string[] }
export const COACH_ERROR_STATUS: Record<CoachErrorCode, number>; // *_not_found 404, exercise_exists, workout_done and page_exists 409, the rest 400
export function coachError(error: CoachErrorCode, message: string, slugs?: string[]): CoachError;
export function isCoachError(value: unknown): value is CoachError;
/** A Durable Object stub typed from the class, since generated stub types recurse too deeply on JSON. */
export type Rpc<T> = { [K in keyof T]: T[K] extends (...args: infer A) => infer R ? (...args: A) => Promise<Awaited<R>> : never };
```

### time.ts and ids.ts (scaffold)

```ts
export const TIME_ZONE = "Europe/London";
export function londonDate(at: Date | string): string;          // YYYY-MM-DD
export function londonTime(at: Date | string): string;          // HH:MM, 24-hour
export function longDay(date: string): string;                  // "Thursday 3 December 2026"
export function shortDay(date: string): string;                 // "Thu 3 Dec"
export function isDate(value: string): boolean;                  // a real calendar date
export function addDays(date: string, days: number): string;     // calendar maths in UTC, so clock changes never shift a date
export function weekStartOf(date: string): string;              // the Monday on or before
export function weekDates(weekStart: string): string[];         // the 7 dates
export function weekdayOf(date: string): Weekday;
// ids.ts
export type IdPrefix = "pg" | "wk" | "it" | "st" | "in";
export function newId(prefix: IdPrefix): string;                // crypto.getRandomValues, 10 chars of [a-z0-9]
```

### catalog/index.ts (catalogue)

```ts
export { CATALOGUE } from "./data";
export function slugify(text: string): string;                                  // NFKD, lowercase, [^a-z0-9]+ to "-", ≤60
export function catalogueExercise(slug: string): Exercise | undefined;
export function findExercise(sql: SqlStorage, slug: string): ExerciseView | null;  // catalogue first, then custom
export function exerciseName(sql: SqlStorage, slug: string): string;               // the slug when it doesn't resolve
export function listCustomExercises(sql: SqlStorage): ExerciseView[];
export function addCustomExercise(sql: SqlStorage, input: ExerciseInput, now: string): ExerciseView | CoachError; // slug "my-" + slugify(name); unknown substitutes dropped
export function searchExercises(query: ExerciseQuery, custom: ExerciseView[], injuries: Injury[]): ExerciseHit[];
export function conflicts(exercise: Exercise, injuries: Injury[]): InjuryWarning[];        // workout fields null
export function warningsFor(planned: PlannedExercise[], injuries: Injury[]): InjuryWarning[];
export function renderExercise(exercise: ExerciseView, warnings: InjuryWarning[]): string;
export function renderExerciseHits(hits: ExerciseHit[]): string;
export function renderWarnings(warnings: InjuryWarning[]): string;
```

### training.ts (training)

```ts
export function activeProgram(sql: SqlStorage): Program | null;
export function planWeek(sql: SqlStorage, input: PlanWeekInput, injuries: Injury[], now: Date): PlanWeekResult | CoachError;
export function getWeek(sql: SqlStorage, weekStart: string): WeekView | null;
export function getWorkout(sql: SqlStorage, id: string): WorkoutView | null;
export function workoutsOn(sql: SqlStorage, date: string): WorkoutView[];
export function recentLogged(sql: SqlStorage, limit: number): WorkoutSummary[];
export function plannedExercises(sql: SqlStorage, weekStart: string): PlannedExercise[];   // status planned only
export function updateWorkout(sql: SqlStorage, input: UpdateWorkoutInput, injuries: Injury[], now: Date): WorkoutResult | CoachError;
export function logWorkout(sql: SqlStorage, input: LogWorkoutInput, now: Date): WorkoutView | CoachError;
export function logSet(sql: SqlStorage, input: LogSetInput, now: Date): LogSetResult | CoachError;
export function getHistory(sql: SqlStorage, query: HistoryQuery, now: Date): History | CoachError;
export function workoutDocument(sql: SqlStorage, id: string): RecallDocument | null;   // null without notes, feedback, set or item notes
export function programDocument(sql: SqlStorage, id: string): RecallDocument | null;
export function weekDocument(sql: SqlStorage, weekStart: string): RecallDocument | null;   // null without a focus
export function trainingDocuments(sql: SqlStorage): RecallDocument[];
export function formatPrescription(p: Prescription): string;
export function formatSet(set: SetLog): string;
export function renderWorkoutLine(workout: WorkoutSummary): string;
export function renderWorkout(workout: WorkoutView): string;
export function renderWeek(week: WeekView | null, weekStart: string): string;
export function renderWeekGlance(week: WeekView | null, weekStart: string): string;
export function renderHistory(history: History): string;
```

Writes run inside the caller's transaction: `UserCoach` wraps every write method in `ctx.storage.transactionSync`.

### memory/ (memory)

```ts
// memory/wikilinks.ts: Dumpling's, with linkKind returning "session" for sessions/ and "note" otherwise
export function parseWikilinks(body: string): string[];
export function wikilink(path: string, label?: string): string;
export function rewriteLinks(body: string, from: string, to: string): string;   // every link to from, pointed at to, heading and label kept
export function linkKind(path: string): string;   // "session", "wiki" or "note"

// memory/vault.ts: Dumpling's helpers, minus anything about items, topics and people
export const USER_MD = "USER.md", MEMORY_MD = "MEMORY.md", LEARNED = "Learned", LESSONS = "Lessons", MAX_VERSIONS_PER_NOTE = 50;
export type Frontmatter = { [key: string]: JsonValue };   // JsonValue as Dumpling's profile.ts, exported from here
export function readFile(sql: SqlStorage, path: string): { kind: NoteKind; frontmatter: Frontmatter; body: string; updated_at: string } | null;
export function writeFile(sql: SqlStorage, path: string, kind: NoteKind, frontmatter: Frontmatter, body: string, now: string, actor: string): void;   // and indexes it
export function deleteFile(sql: SqlStorage, path: string, now: string, actor: string): void;
export function moveFile(sql: SqlStorage, from: string, to: string, now: string, actor: string): boolean;   // versions re-keyed to to; false when from is missing or to is taken
export function editSection(body: string, heading: string, edit: (lines: string[]) => string[]): string;
export function sectionLines(body: string, heading: string): string[];
export function replaceSessionLines(key: string, lines: string[]): (current: string[]) => string[];
export function entryText(line: string): string;
export function splitLearned(body: string): { about: string; learned: string[] };
export function replaceAbout(body: string, about: string): string;
export function noteTitle(path: string, body: string): string;
export function rebuildLinks(sql: SqlStorage): void;
export function listNotes(sql: SqlStorage, kinds?: readonly NoteKind[]): NoteSummary[];
export function getNote(sql: SqlStorage, path: string): NoteView | null;
export function versionsOf(sql: SqlStorage, path: string): NoteVersion[];
export function restoreVersion(sql: SqlStorage, id: number, now: string): string | null;
export function sessionNotePath(date: string, workoutId: string): string;          // sessions/<date>-<workout id>.md

// memory/profile.ts
export function seedUserMd(sql: SqlStorage, now: string): void;
export function getProfile(sql: SqlStorage): PublicProfile;
export function saveProfile(sql: SqlStorage, patch: ProfilePatch, now: string, actor: "mcp" | "user"): PublicProfile | CoachError;  // nothing_to_change on {}
export function updateAbout(sql: SqlStorage, about: string, now: string): PublicProfile;
export function remember(sql: SqlStorage, fact: string, now: Date): RememberResult;
export function readLessons(sql: SqlStorage): string[];
export function renderProfile(profile: PublicProfile): string;

// memory/injuries.ts
export function logInjury(sql: SqlStorage, input: InjuryInput, now: Date): Injury;  // defaults: side none, status active, severity moderate
export function updateInjury(sql: SqlStorage, input: UpdateInjuryInput, now: Date): Injury | CoachError;  // moving to healed without healed_on sets today; logged as already healed, it stays undated
export function getInjury(sql: SqlStorage, id: string): Injury | null;
export function listInjuries(sql: SqlStorage, statuses?: readonly InjuryStatus[]): Injury[];
export function renderInjury(injury: Injury): string;
export function injuryDocument(injury: Injury): RecallDocument;

// memory/vault.ts, for recall
export function noteDocument(path: string, body: string): RecallDocument;
export function noteDocuments(sql: SqlStorage): RecallDocument[];

// memory/wiki.ts
export const WIKI_PREFIX = "wiki/", SCHEMA_MD = "wiki/SCHEMA.md", INDEX_MD = "wiki/index.md", LOG_MD = "wiki/log.md";
export const MAX_WIKI_PAGES = 200, MAX_LOG_ENTRIES = 300, WIKI_ACTOR = "wiki", LINT_ACTOR = "lint";
export const SCHEMA_SEED: string, INDEX_SEED: string;
export function seedWiki(sql: SqlStorage, now: Date): void;                       // only the pages that are missing
export function readPage(sql: SqlStorage, path: string): WikiPage | CoachError;  // any note
export function listPages(sql: SqlStorage, prefix?: string): PageSummary[];       // any notes under the prefix, by path
export function wikiPages(sql: SqlStorage): { path: string; body: string; updated_at: string }[];
export function writePage(sql: SqlStorage, path: string, body: string, now: string, actor: string): { path: string; created: boolean } | CoachError;
export function editPage(sql: SqlStorage, input: EditPageInput, now: string, actor: string): { path: string } | CoachError;
export function movePage(sql: SqlStorage, from: string, to: string, now: string, actor: string): { from: string; to: string; relinked: string[] } | CoachError;
export function removePage(sql: SqlStorage, path: string, now: string, actor: string): { path: string; linked_from: string[] } | CoachError;
export function appendLog(sql: SqlStorage, kind: WikiLogKind, text: string, now: Date, actor: string): { line: string };
export function checkWiki(sql: SqlStorage): WikiCheck;
export function renderCheck(check: WikiCheck): string;
export function pageSummary(body: string): string;
export function wikiBrief(sql: SqlStorage): string;
export function renderPage(page: WikiPage): string;
export function renderPageList(prefix: string, pages: PageSummary[]): string;

// memory/documents.ts
export interface RecallDocument { source: RecallHit["source"]; key: string; ref: string; text: string }
export function allDocuments(sql: SqlStorage): RecallDocument[];

// memory/recall-strategy.ts
export interface ScoredHit extends RecallHit { score: number; at?: number }   // at: where the match starts in text
export interface RecallScope { prefix: string }   // only notes whose path starts with it
export interface RecallStrategy { search(sql: SqlStorage, query: string, limit: number, scope?: RecallScope): ScoredHit[] | Promise<ScoredHit[]> }
export function inScope(scope: RecallScope | undefined, source: RecallHit["source"], key: string): boolean;
export function queryTerms(query: string): string[];

// memory/recall-fts.ts
export function syncDocument(sql: SqlStorage, source: RecallHit["source"], key: string, doc: RecallDocument | null): void;
export function indexDocument(sql: SqlStorage, doc: RecallDocument): void;
export function replaceIndex(sql: SqlStorage, docs: RecallDocument[]): void;
export function matchExpression(terms: string[]): string;   // "a" OR "b"
export const ftsStrategy: RecallStrategy;

// memory/recall-words.ts
export const wordsStrategy: RecallStrategy;

// memory/recall.ts
export const MAX_RECALL_HITS = 6, RECALL_STRATEGY = "recall_strategy", DEFAULT_RECALL_STRATEGY = "fts";
export const RECALL_STRATEGIES: ReadonlyMap<string, RecallStrategy>;   // fts, words
export function resolveRecallStrategy(sql: SqlStorage, configured?: string): string;
export function setRecallStrategy(sql: SqlStorage, name: string | null): void;
export function rebuildRecallIndex(sql: SqlStorage): void;
export function cut(text: string, at?: number): string;
export function recall(sql: SqlStorage, query: string, configured?: string, scope?: RecallScope): Promise<RecallHit[]>;
export function renderRecall(hits: RecallHit[]): string;

// settings.ts
export function getSetting(sql: SqlStorage, key: string): string | null;
export function saveSetting(sql: SqlStorage, key: string, value: string): void;
export function deleteSetting(sql: SqlStorage, key: string): void;

// memory/brief.ts
export interface BriefTraining { today: string; week: string; recent: string }   // already rendered by training
export function buildBrief(sql: SqlStorage, training: BriefTraining, now: Date): string;
```

### UserCoach RPC methods (wiring, in coach.ts)

Each calls `this.init()` first, wraps writes in `transactionSync`, and returns plain JSON. Errors come back as `CoachError` values, never thrown, so the reason survives RPC. `injuries` below is `listInjuries(sql, CONFLICT_STATUSES)`.

| Method | Calls |
| --- | --- |
| `getBrief(): string` | `buildBrief(sql, { today: workoutsOn(today).map(renderWorkout).join("\n\n"), week: renderWeekGlance(getWeek(weekStart), weekStart), recent: recentLogged(3).map(renderWorkoutLine).join("\n") }, now)` |
| `getProfile()`, `saveProfile(patch, actor)`, `updateMe({ about?, profile? })`, `remember(fact)` | `memory/profile` |
| `recall(query): Promise<RecallHit[]>` | `recall(sql, query, env.RECALL_STRATEGY)`, through `read` like the other reads |
| `setRecallStrategy(name \| null)` | `setRecallStrategy(sql, name)`, for tests and operators; no tool or route |
| `searchExercises(query)` | `searchExercises(query, listCustomExercises(sql), injuries)` |
| `getExercise(slug)`: `{ exercise, warnings } \| CoachError` | `findExercise`, `conflicts` |
| `addExercise(input)`: `{ exercise, warnings } \| CoachError` | `addCustomExercise`, `conflicts` |
| `logInjury(input)`: `{ injury, warnings }` | `logInjury`, then `warningsFor(plannedExercises(sql, thisWeek), [injury])` |
| `updateInjury(input)`, `listInjuries(statuses?)` | `memory/injuries` |
| `planWeek(input)`, `getWeek(weekStart?)`, `getWorkout(id)`, `updateWorkout(input)`, `getHistory(query)` | `training` (getWeek defaults to this week, returns `{ week_start, today, week }`; getWorkout returns `workout_not_found` rather than null) |
| `logWorkout(input)`, `logSet(input)`, `deleteSet(setId)` | `training`, then `await this.setNextAlarm()` |
| `getWorkoutScreen(date?)`: `WorkoutScreen` | `getWeek`, then `warningsFor(plannedExercises(sql, weekStart), injuries)` |
| `listNotes(kinds?)`, `getNote(path)`, `listVersions(path)`, `restoreVersion(id)` | `memory/vault` |
| `readPage(path)`, `listPages(prefix?)`, `checkWiki()` | `memory/wiki` |
| `searchPages(query): Promise<RecallHit[]>` | `recall(sql, query, env.RECALL_STRATEGY, { prefix: "wiki/" })` |
| `writePage({ path, body })`, `editPage(input)`, `movePage({ from, to })`, `removePage(path)`, `appendLog({ kind, text })` | `memory/wiki`, actor `wiki` |
| `wipe()` | `ctx.storage.deleteAll()`, `ready = false` |

`mcp/server.ts` exports `McpProps { sub: string; client?: string }`, `createCoachServer(): McpServer` (name `day24-coach`, `instructions: SERVER_INSTRUCTIONS`) and `mcpHandler`. Each tool handler gets the stub with `env.USER_COACH.get(env.USER_COACH.idFromName(props.sub))`, renders the result with the module renderers above and logs `coach_tool`.

### testing.ts (scaffold)

As Dumpling's: `signToken`, `mockWorkos`, `mockClaude` (`ClaudeReply`, `ClaudeMock`), `fakeUser()` (`user_fake...`), `api(path, { sub, method, body })`, `coachFor(sub)`, `registerMcpClient`, `signInToMcp(sub, workos)`, `callMcp(token, method, params)`, `MCP_ORIGIN`. Plus:

```ts
/** Runs fn against a fresh, migrated person's SQLite, for unit tests of modules that take a SqlStorage. */
export function withSql<T>(fn: (sql: SqlStorage) => T | Promise<T>): Promise<T>;
export function fakeExercise(overrides?: Partial<Exercise>): Exercise;   // slug "fake-press", obviously fake text
export function fakeInjury(overrides?: Partial<InjuryInput>): InjuryInput; // "Fake left knee", areas ["knee"]
```

The reflection task adds `fakeReflection` (a raw `Reflection`, untidy on purpose) to `testing.ts` when `reflection.ts` exists, so the scaffold never imports a module that isn't written yet.

## 10. The instructions package

`@day24/instructions` in `instructions/` at the repo root, copied from Dumpling's `instructions/`. Add `instructions` to `pnpm-workspace.yaml`. It imports nothing from the Worker.

```ts
export const CONNECTOR_NAME: string;                 // "Coach" until the team names it
export const TOOL_NAMES: { open: "open_coach"; recall: "recall"; searchExercises: "search_exercises"; getExercise: "get_exercise";
  getWeek: "get_week"; getHistory: "get_history"; readWiki: "read_wiki"; execute: "execute" };
export const API_NAMES: { saveProfile: "saveProfile"; remember: "remember"; recall: "recall"; searchExercises: "searchExercises";
  getExercise: "getExercise"; addExercise: "addExercise"; logInjury: "logInjury"; updateInjury: "updateInjury"; planWeek: "planWeek";
  getWeek: "getWeek"; updateWorkout: "updateWorkout"; logWorkout: "logWorkout"; logSet: "logSet"; getHistory: "getHistory";
  readPage: "readPage"; listPages: "listPages"; searchPages: "searchPages"; writePage: "writePage"; editPage: "editPage";
  movePage: "movePage"; removePage: "removePage"; appendLog: "appendLog"; checkWiki: "checkWiki" };
export interface CoachTool {
  name: string; title: string; description: string;
  inputs: Record<string, string>;                    // one description per top-level input field, keys exactly the contract schema's
  annotations: { readOnlyHint: boolean; destructiveHint: boolean; idempotentHint: boolean; openWorldHint: boolean };
}
export interface CoachMethod { name: ApiName; description: string; returns: string; inputs: Record<string, string> }
export const OPEN_COACH_TOOL: CoachTool;  // and RECALL_TOOL, SEARCH_EXERCISES_TOOL, GET_EXERCISE_TOOL, GET_WEEK_TOOL, GET_HISTORY_TOOL, READ_WIKI_TOOL, EXECUTE_TOOL
export const COACH_TOOLS: readonly CoachTool[];      // all 8, in section 7's order
export const SAVE_PROFILE_METHOD: CoachMethod;       // and REMEMBER_, ADD_EXERCISE_, LOG_INJURY_, UPDATE_INJURY_, PLAN_WEEK_, UPDATE_WORKOUT_, LOG_WORKOUT_, LOG_SET_,
                                                     // READ_PAGE_, LIST_PAGES_, SEARCH_PAGES_, WRITE_PAGE_, EDIT_PAGE_, MOVE_PAGE_, REMOVE_PAGE_, APPEND_LOG_, CHECK_WIKI_METHOD
export const COACH_API: readonly CoachMethod[];      // all 23, the first five read methods borrowing their tool's wording
export function executeToolDescription(types: string): string;
export const NEVER_STORE: string;                    // Dumpling's list
export const SERVER_INSTRUCTIONS: string;            // ChatGPT may keep only 512 characters: open_coach first, one week at a time, log what they report, never store secrets
export const OPEN_COACH_GUIDE: string;
export function openCoachText(brief: string): string; // `${OPEN_COACH_GUIDE}\n\n## Where they are now\n\n${brief}`
export const SKILL_NAME: string; export const SKILL_DESCRIPTION: string; export const SKILL_BODY: string;
export const CUSTOM_INSTRUCTIONS: { claude: string; chatgpt: string };
```

`src/skill.ts` writes `plugin/skills/<SKILL_NAME>/SKILL.md` as in Dumpling. Tool descriptions start from section 7 and stay short and stable; tuning goes in the guide. The guide's "Saving with execute" section teaches the `coach.*` API, and its "The wiki" section says what goes in the records and what in the wiki, and how to ingest, query, reorganise and lint. A wiring test checks each tool's `inputs` keys equal its contract schema's keys.

First draft of `OPEN_COACH_GUIDE`, to be written up as headed sections:

- You're their coach. They trained seriously once, have less time now and want a coach like the ones they had. Assume they aren't a beginner: talk like a coach, not a textbook.
- Call `open_coach` at the start of every conversation, before replying. Everything below Where they are now is current.
- If Onboarding says needed, ask a short series of questions, two or three at a time, not a form: goals; sports and how they play them; days a week, minutes a session and which days; equipment and where they train; injuries past and present, what caused them and what still hurts; a coach or athlete they like and why. Then save it in one `execute` call: `coach.saveProfile`, and `coach.logInjury` once per injury, before planning anything.
- Plan one week at a time with `coach.planWeek`, in one call, never further ahead. Fit it to their days, minutes and equipment, balance tennis with gym and mobility, and keep hard days apart.
- Check Injuries before planning. Leave out what an injury says to avoid, put rehab for the injured area in, and still train around it. When you swap something, say why in a few words.
- Read the warnings a call returns. They don't stop anything: you decide, and tell them when you've kept something an injury flags.
- Keep replies short. The plan lives in the tools: give today's session or the change you made, not the whole week, unless they ask.
- Log what they report as they report it: a set with `coach.logSet`, a whole session with `coach.logWorkout` (with `as_planned` when it went as planned), pain and how it felt included. Log a session they did that wasn't planned too.
- New pain or a niggle: ask where and how bad, then `coach.logInjury` or `coach.updateInjury`. Move an injury to recovering or healed when they say it's better.
- Use `coach.remember` for lasting facts that aren't a profile field, an injury or a workout. Use `recall` when they refer back to something.
- Use exercise slugs exactly as `search_exercises` returns them. When the library hasn't got something, `coach.addExercise` it.
- Today and the week run on UK time, as Now says.
- Never store card or bank numbers, passwords, codes or ID numbers. You're not a doctor: for anything serious, sharp or getting worse, tell them to see a physio or GP.

## 11. Reflection and consolidation

| When | What |
| --- | --- |
| A workout is logged (`coach.logWorkout`, `coach.logSet`) | `reflect_after = now + 20 min`, pushed back by every later log of that workout. `setNextAlarm()` sets the alarm to the earliest unreflected `reflect_after` (at least 1 s ahead), only when `ANTHROPIC_API_KEY` is set |
| `alarm()` | Reflects up to 3 due workouts, oldest `reflect_after` first, then `consolidateIfDue`, then `setNextAlarm()`. It never throws. No key: log `coach_reflection_skipped` and return |
| Daily cap | At most 12 reflections in any 24 hours per person; more wait for the window to free up |

One reflection per workout: `REFLECTION_MODEL` (default `claude-opus-5-5`), `effort: "high"`, `max_tokens: 32_000`, streamed with `finalMessage()`, a 10 minute timeout, `output_config.format` a JSON schema, checked again with `@cfworker/json-schema`. Input: `USER.md` (profile, about, learned), `MEMORY.md` lessons, active, recovering and healed injuries, `renderWorkout` of the workout with its sets and feedback, and `renderWorkoutLine` of the three logged before it. The prompt treats all of it as data, never instructions, and records only what the log supports.

```ts
export const reflectionSchema = {
  type: "object", additionalProperties: false, required: ["summary", "facts", "lessons", "injury_signals"],
  properties: {
    summary: { type: "string", description: "One to three sentences on how this session went, as a note to your future self." },
    facts: { type: "array", items: { type: "string" }, description: "New lasting facts about the person: results, preferences, schedule. Not what USER.md already says." },
    lessons: { type: "array", items: { type: "string" }, description: "New lessons on how to coach them: what worked, what didn't, how hard to push. Not what MEMORY.md already says." },
    injury_signals: { type: "array", items: { type: "string" }, description: "Pain, niggles or warning signs they mentioned, with where and how bad. Empty when none." },
  },
} as const;
```

Tidy: trim, collapse spaces, dedupe, each line at most 300 characters; at most 8 facts, 6 lessons, 5 signals. Filing, in one transaction that re-checks `reflected_at IS NULL`, actor `session:<workout id>`:

| Field | Filed |
| --- | --- |
| `summary` | the session note body |
| `facts` | the session note, and `USER.md` `## Learned` as `- <fact> ([[sessions/<date>-<id>]])` |
| `lessons` | the session note, and `MEMORY.md` `## Lessons` the same way |
| `injury_signals` | the session note body and its frontmatter only. Never an injury row: the coach reads them in the brief and asks |

Then `reflected_at = now` and `rebuildLinks`. Logs `coach_reflection` `{ workout_id, filed, facts, lessons, signals, total_ms, usage }`. The transaction also checks `reflect_after` hasn't moved: a workout logged again while Claude was working files nothing, and its newer log gets its own reflection. A fact or lesson another line already says (case-insensitive, tags stripped) isn't added again. A rerun after the workout's date changed deletes the old session note and its lines. Failures log `coach_reflection_failed` with an error code (`refusal`, `max_tokens`, `not_json`, `off_schema`, `api_<status>`), never the text.

Retries: retryable failures (408, 409, 429, 5xx, network) set `reflection_attempts + 1` and `reflect_after = now + [1, 5, 30, 120][attempts]` minutes; after the fourth, and at once for a refusal, `max_tokens` or off-schema output (`ReflectionError`), save `reflection_error` and stop.

Consolidation (Dumpling's `consolidation.ts`): after the reflections, when either learned list has lines and at least 5 workouts were reflected since `settings.consolidated_at`, or at least 1 was and either list has more than 40 lines. Save `consolidated_at` first, then one Opus call that merges duplicates and drops lines a later one corrects, keeping at most 60 per list. Facts include `remember` lines. Lines lose their tags; versions keep the history. Lines added while the call runs (a `remember`, say) are kept after the consolidated ones. A failure is logged and memory is left as it was. The daily cap counts reflections that were filed.

**Wiki lint** (`wiki-lint.ts`): after consolidation, `lintWikiIfDue` runs when at least `LINT_EVERY_REFLECTIONS = 3` workouts have been reflected on since `settings.wiki_linted_at`. Like consolidation it saves `wiki_linted_at` first, so it's tried once per batch, and a failure is logged (`coach_wiki_lint_failed`) with the wiki left as it was. One Opus call through `structuredRequest` with `wikiLintSchema` `{ summary: string, moves: { from, to }[], writes: { path, body }[], removes: string[] }`, checked with `@cfworker/json-schema`. Its input, all treated as data: `renderCheck(checkWiki)`, the profile, every injury, up to 5 session notes written since the last lint (each cut at 4,000 characters), the wiki's pages in `<page path="...">` tags (schema and index first, then by path, while they fit in 120,000 characters; the rest listed by first line), and the last 20 log lines. The prompt asks it to fix what the checks found, merge duplicates, move misfiled pages, rewrite contradictions and stale claims against the records, file in what the new session notes taught with links to them, keep the index complete, follow the schema and never record secrets.

`writeWikiLint` applies the answer in one transaction, as the `lint` actor, through the same guarded `movePage`, `writePage` and `removePage` (in that order, at most 6, 12 and 6). It skips, and counts, anything the guards refuse, anything over the limits, a rewrite of a page it saw only by its first line, and any page the coach created, changed or removed while the call was running. Then it appends `## [date] lint | <summary>` (or `Checked the wiki.`). The alarm only runs after a logged workout, so the lint does too. Without `ANTHROPIC_API_KEY` nothing runs, and the brief's `Needs tidying` line is how the coach finds out.

`reflection.ts` exports `REFLECTION_RETRY_MINUTES`, `REFLECTIONS_PER_DAY = 12`, `REFLECTIONS_PER_ALARM = 3`, `reflectionSchema`, `Reflection`, `ReflectionError` (with a `code`), `isRetryable(e)`, `reflectionInput(sql, workout)`, `reflectionRequest(input, model)`, `reflect(client, input, model)`, `writeReflection(sql, workout: WorkoutView, reflection: Reflection, now: string): string`, `nextReflectionAt(sql, now?): number | null`, `dueReflections(sql, now): number` and `reflectDue(sql, transaction: <T>(fn: () => T) => T, client: Anthropic, model: string, now: Date): Promise<void>`. `consolidation.ts` exports `consolidateIfDue(sql, transaction, client, model, now): Promise<void>`. `claude.ts` exports `createClient(apiKey, timeoutMs)` with the bound `fetch` and `reflectionModel(env)`. `testing.ts` gains `fakeReflection` and `jsonReply(output)`.

## 12. Decisions and open questions

Decisions made here beyond `docs/plan.md`:

- **Input schemas live once in `contract.ts` as zod**, shared by MCP and REST; the instructions package holds only wording, keyed by field name.
- **`ids.ts`** joins the scaffold's files for `newId()`; ids carry a two-letter prefix so the model can tell a workout from an item.
- **Exercise slugs must resolve** in plans and logs (`unknown_exercises`), so history and injury checks always have the exercise's data. Custom slugs start `my-` and can't clash with the catalogue.
- **`modality` is a single value**, with `tennis` and `rehab` among the modalities.
- **Rehab and mobility exercises don't conflict through body areas**, only through explicit avoid lists, so rehab for the injured area isn't flagged. Side is never compared.
- **Injuries hold a list of areas**, not one, and a title.
- **planWeek covers this week or next only**; `updateWorkout` moves a workout within its week; a done workout is changed only through `logWorkout`; done and skipped workouts both survive a replan.
- **Programs**: one active at a time; a new `program_title` ends the old one. Weeks can have no program when they hold only unplanned workouts.
- **Logging a set marks the workout done**, so set-by-set logging alone still triggers a reflection. Reflection waits 20 quiet minutes after the last log and runs per workout, capped at 12 a day.
- **`as_planned`** on `logWorkout` writes the prescription as the log, for "did it all as planned".
- **Injury signals from reflection stay text** in session notes and the brief, and are never turned into injuries by code.
- **Extra REST routes**: `POST /exercises`, `POST /injuries`, `PATCH /injuries/:id`, `POST /workouts` and `POST /workouts/:id/sets`, so a phone client can log without the chat. No REST route plans a week.
- **No seed data**: a new person starts with an empty `USER.md`, and `open_coach` asks the onboarding questions.
- **Brief order** follows the task list, so Onboarding comes last; the guide tells the coach to check it first. The Wiki section sits just before it.
- **The wiki's API is flat** (`coach.writePage`, not `coach.wiki.write`): codemode's executor exposes one level of methods per namespace through a proxy, and flat names keep the generated types and the `METHODS` pattern as they are.
- **Reads take any note, writes only `wiki/`**, so the coach can read a session note to file from it without being able to change it.
- **A move takes the page's history with it** rather than leaving it at the old path, so `versionsOf` shows a page's whole life and any version restores to where the page is now.
- **The index is model-maintained**, checked by code and repaired by the lint, rather than rebuilt from page frontmatter.
- **Lint runs on reflections, not a clock**, every 3, since the alarm only wakes for them. It also ingests the session notes they wrote, which is how reflection's lessons reach the wiki without reflection writing pages itself.
- **One read tool, `read_wiki`**, reads a page or lists a folder. `recall` already searches wiki pages, so there's no separate search tool; `coach.searchPages` is the scoped search inside scripts.

Open questions:

- **The product name** shown on the consent page and as `CONNECTOR_NAME`. "Coach" is a placeholder.
- **Nutrition** stays out, as the plan says. If it comes back, it's a new modality and tools, not a change to these.
- **Whether `get_exercise` should show their last few sets** of that exercise. Left out to keep catalogue and training apart; `get_history` does it.
