/** Append-only: once the Worker has been deployed, never edit a migration, add a new one. */
const migrations: string[] = [
  `
  CREATE TABLE files (
    path TEXT PRIMARY KEY,
    kind TEXT NOT NULL CHECK (kind IN ('user', 'memory', 'session')),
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
    actor TEXT NOT NULL,
    at TEXT NOT NULL
  );
  CREATE INDEX file_versions_path ON file_versions (path, id);
  CREATE TABLE links (src TEXT NOT NULL, dst TEXT NOT NULL, kind TEXT NOT NULL, PRIMARY KEY (src, dst, kind));
  CREATE INDEX links_dst ON links (dst);
  CREATE TABLE settings (key TEXT PRIMARY KEY, value TEXT NOT NULL);

  CREATE TABLE injuries (
    id TEXT PRIMARY KEY,
    title TEXT NOT NULL,
    areas TEXT NOT NULL,
    side TEXT NOT NULL DEFAULT 'none' CHECK (side IN ('left', 'right', 'both', 'none')),
    status TEXT NOT NULL DEFAULT 'active' CHECK (status IN ('active', 'recovering', 'healed')),
    severity TEXT NOT NULL DEFAULT 'moderate' CHECK (severity IN ('mild', 'moderate', 'severe')),
    cause TEXT NOT NULL DEFAULT '',
    started_on TEXT,
    healed_on TEXT,
    avoid_patterns TEXT NOT NULL DEFAULT '[]',
    avoid_exercises TEXT NOT NULL DEFAULT '[]',
    rehab TEXT NOT NULL DEFAULT '',
    notes TEXT NOT NULL DEFAULT '',
    created_at TEXT NOT NULL,
    updated_at TEXT NOT NULL
  );
  CREATE INDEX injuries_status ON injuries (status);

  CREATE TABLE custom_exercises (
    slug TEXT PRIMARY KEY,
    name TEXT NOT NULL,
    data TEXT NOT NULL,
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
    week_start TEXT PRIMARY KEY,
    program_id TEXT,
    focus TEXT NOT NULL DEFAULT '',
    created_at TEXT NOT NULL,
    updated_at TEXT NOT NULL
  );

  CREATE TABLE workouts (
    id TEXT PRIMARY KEY,
    week_start TEXT NOT NULL,
    date TEXT NOT NULL,
    position INTEGER NOT NULL DEFAULT 0,
    kind TEXT NOT NULL CHECK (kind IN ('gym', 'tennis', 'mobility', 'rehab', 'conditioning', 'rest', 'other')),
    title TEXT NOT NULL,
    status TEXT NOT NULL DEFAULT 'planned' CHECK (status IN ('planned', 'done', 'skipped')),
    planned INTEGER NOT NULL DEFAULT 1,
    est_minutes INTEGER,
    notes TEXT NOT NULL DEFAULT '',
    rpe REAL,
    minutes INTEGER,
    pain INTEGER CHECK (pain BETWEEN 0 AND 10),
    feedback TEXT NOT NULL DEFAULT '',
    logged_at TEXT,
    reflect_after TEXT,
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
    block TEXT,
    exercise_slug TEXT NOT NULL,
    sets INTEGER,
    reps_min INTEGER,
    reps_max INTEGER,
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
    item_id TEXT,
    exercise_slug TEXT NOT NULL,
    set_number INTEGER NOT NULL,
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
  `,
  // Filled from JS after migrating (rebuildRecallIndex), since workout text needs exercise names from the bundled catalogue.
  `
  CREATE VIRTUAL TABLE recall_index USING fts5(source UNINDEXED, key UNINDEXED, ref, text, tokenize = 'porter unicode61 remove_diacritics 2');
  `,
  // SQLite can't change a CHECK, so files is rebuilt to allow wiki pages. The pages themselves are seeded from JS (seedWiki).
  `
  CREATE TABLE files_next (
    path TEXT PRIMARY KEY,
    kind TEXT NOT NULL CHECK (kind IN ('user', 'memory', 'session', 'wiki')),
    frontmatter TEXT NOT NULL DEFAULT '{}',
    body TEXT NOT NULL DEFAULT '',
    updated_at TEXT NOT NULL
  );
  INSERT INTO files_next (path, kind, frontmatter, body, updated_at) SELECT path, kind, frontmatter, body, updated_at FROM files;
  DROP TABLE files;
  ALTER TABLE files_next RENAME TO files;
  `,
];

export const SCHEMA_VERSION = migrations.length;
/** The version that added recall_index: a database that started below it needs the index backfilled. */
export const RECALL_INDEX_VERSION = 2;
/** The version that allowed wiki pages: a database that started below it needs them seeded. */
export const WIKI_VERSION = 3;

/** Applies pending migrations, up to `to`, and returns the version the database started at. */
export function migrate(sql: SqlStorage, now: string, to = migrations.length): number {
  sql.exec("CREATE TABLE IF NOT EXISTS schema_migrations (version INTEGER PRIMARY KEY, applied_at TEXT NOT NULL)");
  const from = sql.exec<{ version: number }>("SELECT COALESCE(MAX(version), 0) AS version FROM schema_migrations").one().version;
  for (let version = from + 1; version <= to; version++) {
    sql.exec(migrations[version - 1]);
    sql.exec("INSERT INTO schema_migrations (version, applied_at) VALUES (?, ?)", version, now);
  }
  return from;
}
