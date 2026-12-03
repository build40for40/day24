import { exerciseName, findExercise, warningsFor } from "./catalog";
import { targetFor } from "./targets";
import {
  coachError,
  isCoachError,
  REFLECT_QUIET_MINUTES,
  type CoachError,
  type History,
  type HistoryQuery,
  type Injury,
  type LogSetInput,
  type LogSetResult,
  type LogWorkoutInput,
  type NextWorkout,
  type PlannedExercise,
  type PlanWeekInput,
  type PlanWeekResult,
  type Prescription,
  type PrescriptionInput,
  type Program,
  type ProgramStatus,
  type SetInput,
  type SetLog,
  type UpdateWorkoutInput,
  type WeekView,
  type WorkoutItem,
  type WorkoutKind,
  type WorkoutResult,
  type WorkoutStatus,
  type WorkoutSummary,
  type WorkoutView,
} from "./contract";
import { newId } from "./ids";
import type { RecallDocument } from "./memory/documents";
import { syncDocument } from "./memory/recall-fts";
import { addDays, londonDate, londonTime, shortDay, weekDates, weekStartOf } from "./time";

type ProgramRow = { id: string; title: string; goal: string; status: string; started_on: string; ended_on: string | null };
type WeekRow = { week_start: string; program_id: string | null; focus: string };
type WorkoutRow = {
  id: string;
  week_start: string;
  date: string;
  position: number;
  kind: string;
  title: string;
  status: string;
  planned: number;
  est_minutes: number | null;
  notes: string;
  rpe: number | null;
  minutes: number | null;
  pain: number | null;
  feedback: string;
  logged_at: string | null;
};
type ItemRow = {
  id: string;
  workout_id: string;
  position: number;
  block: string | null;
  exercise_slug: string;
  sets: number | null;
  reps_min: number | null;
  reps_max: number | null;
  per_side: number;
  load_kg: number | null;
  duration_s: number | null;
  distance_m: number | null;
  rest_s: number | null;
  rpe: number | null;
  tempo: string | null;
  note: string;
};
type SetRow = {
  id: string;
  workout_id: string;
  item_id: string | null;
  exercise_slug: string;
  set_number: number;
  reps: number | null;
  load_kg: number | null;
  duration_s: number | null;
  distance_m: number | null;
  rpe: number | null;
  pain: number | null;
  note: string;
  logged_at: string;
};
type SetFields = Pick<SetInput, "reps" | "load_kg" | "duration_s" | "distance_m" | "rpe" | "pain" | "note">;
type ResolvedSet = SetFields & { item_id: string | null; exercise_slug: string };

const PROGRAM_COLUMNS = "id, title, goal, status, started_on, ended_on";
const WORKOUT_COLUMNS = "id, week_start, date, position, kind, title, status, planned, est_minutes, notes, rpe, minutes, pain, feedback, logged_at";
const ITEM_COLUMNS = "id, workout_id, position, block, exercise_slug, sets, reps_min, reps_max, per_side, load_kg, duration_s, distance_m, rest_s, rpe, tempo, note";
const SET_COLUMNS = "id, workout_id, item_id, exercise_slug, set_number, reps, load_kg, duration_s, distance_m, rpe, pain, note, logged_at";
const HISTORY_LIMIT = 10;
const HISTORY_DAYS = 28;
const FEEDBACK_IN_LINE = 200;

const toProgram = (row: ProgramRow): Program => ({ ...row, status: row.status as ProgramStatus });

/** The program running on that day, or failing that the next one due to start. */
export function activeProgram(sql: SqlStorage, on: string): Program | null {
  const row =
    sql.exec<ProgramRow>(`SELECT ${PROGRAM_COLUMNS} FROM programs WHERE started_on <= ? AND (ended_on IS NULL OR ended_on >= ?) ORDER BY started_on DESC, rowid DESC LIMIT 1`, on, on).toArray()[0] ??
    sql.exec<ProgramRow>(`SELECT ${PROGRAM_COLUMNS} FROM programs WHERE started_on > ? ORDER BY started_on, rowid LIMIT 1`, on).toArray()[0];
  return row ? toProgram(row) : null;
}

function programById(sql: SqlStorage, id: string): Program | null {
  const row = sql.exec<ProgramRow>(`SELECT ${PROGRAM_COLUMNS} FROM programs WHERE id = ?`, id).toArray()[0];
  return row ? toProgram(row) : null;
}

function namer(sql: SqlStorage): (slug: string) => string {
  const names = new Map<string, string>();
  return (slug) => {
    if (!names.has(slug)) names.set(slug, exerciseName(sql, slug));
    return names.get(slug)!;
  };
}

function workoutRow(sql: SqlStorage, id: string): WorkoutRow | undefined {
  return sql.exec<WorkoutRow>(`SELECT ${WORKOUT_COLUMNS} FROM workouts WHERE id = ?`, id).toArray()[0];
}

function workoutRows(sql: SqlStorage, where: string, ...bindings: SqlStorageValue[]): WorkoutRow[] {
  return sql.exec<WorkoutRow>(`SELECT ${WORKOUT_COLUMNS} FROM workouts WHERE ${where} ORDER BY date, position, created_at`, ...bindings).toArray();
}

function itemRows(sql: SqlStorage, workoutId: string): ItemRow[] {
  return sql.exec<ItemRow>(`SELECT ${ITEM_COLUMNS} FROM workout_items WHERE workout_id = ? ORDER BY position`, workoutId).toArray();
}

function setRows(sql: SqlStorage, where: string, ...bindings: SqlStorageValue[]): SetRow[] {
  return sql.exec<SetRow>(`SELECT ${SET_COLUMNS} FROM set_logs WHERE ${where} ORDER BY logged_at, rowid`, ...bindings).toArray();
}

function toSummary(row: WorkoutRow): WorkoutSummary {
  return {
    id: row.id,
    week_start: row.week_start,
    date: row.date,
    position: row.position,
    kind: row.kind as WorkoutKind,
    title: row.title,
    status: row.status as WorkoutStatus,
    planned: row.planned === 1,
    est_minutes: row.est_minutes,
    rpe: row.rpe,
    minutes: row.minutes,
    pain: row.pain,
    feedback: row.feedback,
    logged_at: row.logged_at,
  };
}

const toItem = (row: ItemRow, name: (slug: string) => string): WorkoutItem => {
  const { workout_id: _, per_side, ...rest } = row;
  return { ...rest, per_side: per_side === 1, exercise_name: name(row.exercise_slug) };
};

const toSet = (row: SetRow, name: (slug: string) => string): SetLog => ({ ...row, exercise_name: name(row.exercise_slug) });

function toView(sql: SqlStorage, row: WorkoutRow, name = namer(sql)): WorkoutView {
  return {
    ...toSummary(row),
    notes: row.notes,
    items: itemRows(sql, row.id).map((item) => toItem(item, name)),
    sets: setRows(sql, "workout_id = ?", row.id).map((set) => toSet(set, name)),
  };
}

export function getWorkout(sql: SqlStorage, id: string): WorkoutView | null {
  const row = workoutRow(sql, id);
  return row ? toView(sql, row) : null;
}

export function getWeek(sql: SqlStorage, weekStart: string): WeekView | null {
  const start = weekStartOf(weekStart);
  const row = sql.exec<WeekRow>("SELECT week_start, program_id, focus FROM weeks WHERE week_start = ?", start).toArray()[0];
  if (!row) return null;
  const name = namer(sql);
  return {
    week_start: start,
    week_end: addDays(start, 6),
    program: row.program_id ? programById(sql, row.program_id) : null,
    focus: row.focus,
    workouts: workoutRows(sql, "week_start = ?", start).map((workout) => toView(sql, workout, name)),
  };
}

export function workoutsOn(sql: SqlStorage, date: string): WorkoutView[] {
  const name = namer(sql);
  return workoutRows(sql, "date = ?", date).map((row) => toView(sql, row, name));
}

export function recentLogged(sql: SqlStorage, limit: number): WorkoutSummary[] {
  return sql
    .exec<WorkoutRow>(`SELECT ${WORKOUT_COLUMNS} FROM workouts WHERE status IN ('done', 'skipped') ORDER BY date DESC, position DESC, logged_at DESC LIMIT ?`, limit)
    .toArray()
    .map(toSummary);
}

function plannedFrom(sql: SqlStorage, workouts: WorkoutView[]): PlannedExercise[] {
  return workouts.flatMap((workout) =>
    workout.items.flatMap((item) => {
      const exercise = findExercise(sql, item.exercise_slug);
      return exercise ? [{ exercise, workout_id: workout.id, item_id: item.id, date: workout.date }] : [];
    }),
  );
}

const UNDER_WAY = "status = 'done' AND rpe IS NULL AND minutes IS NULL AND pain IS NULL AND feedback = ''";

/** The first workout on or after `from` still to do or under way (sets logged, no wrap-up yet), with the next set of each exercise. Rest days are skipped. */
export function nextWorkout(sql: SqlStorage, from: string, injuries: Injury[]): NextWorkout | null {
  const row = workoutRows(sql, `date >= ? AND kind != 'rest' AND (status = 'planned' OR (${UNDER_WAY}))`, from)[0];
  if (!row) return null;
  const name = namer(sql);
  const workout = toView(sql, row, name);
  const targets = workout.items.map((item) =>
    targetFor(
      item,
      workout.sets.filter((set) => set.item_id === item.id).sort((a, b) => a.set_number - b.set_number),
      lastSessionSets(sql, item.exercise_slug, workout.id, workout.date, name),
    ),
  );
  const guides = [...new Set(workout.items.map((item) => item.exercise_slug))].flatMap((slug) => {
    const exercise = findExercise(sql, slug);
    return exercise ? [{ slug, overview: exercise.overview, cues: exercise.cues }] : [];
  });
  return { workout, in_progress: workout.status === "done", targets, guides, warnings: warningsFor(plannedFrom(sql, [workout]), injuries) };
}

function lastSessionSets(sql: SqlStorage, slug: string, notWorkout: string, onOrBefore: string, name: (slug: string) => string): SetLog[] {
  const last = sql
    .exec<{ workout_id: string }>(
      "SELECT s.workout_id FROM set_logs s JOIN workouts w ON w.id = s.workout_id WHERE s.exercise_slug = ? AND s.workout_id != ? AND w.date <= ? ORDER BY w.date DESC, s.logged_at DESC LIMIT 1",
      slug,
      notWorkout,
      onOrBefore,
    )
    .toArray()[0];
  return last ? setRows(sql, "workout_id = ? AND exercise_slug = ?", last.workout_id, slug).map((set) => toSet(set, name)) : [];
}

export function plannedExercises(sql: SqlStorage, weekStart: string): PlannedExercise[] {
  const name = namer(sql);
  return plannedFrom(sql, workoutRows(sql, "week_start = ? AND status = 'planned'", weekStartOf(weekStart)).map((row) => toView(sql, row, name)));
}

const invalid = (message: string) => coachError("invalid_input", message);
const workoutNotFound = (id: string) => coachError("workout_not_found", `There's no workout ${id}. Use get_week to see this week's ids.`);
const itemNotFound = (id: string, workoutId?: string) => coachError("item_not_found", workoutId ? `${id} isn't an item in ${workoutId}.` : `There's no item ${id}.`);

function unknownExercises(sql: SqlStorage, slugs: string[]): CoachError | null {
  const unknown = [...new Set(slugs)].filter((slug) => !findExercise(sql, slug));
  return unknown.length ? coachError("unknown_exercises", `Unknown exercises: ${unknown.join(", ")}. Use search_exercises, or coach.addExercise for their own.`, unknown) : null;
}

function repsRange(reps: PrescriptionInput["reps"]): [number | null, number | null] {
  if (reps === undefined) return [null, null];
  const [low, high = low] = String(reps).split("-").map(Number);
  return [Math.min(low, high), Math.max(low, high)];
}

function insertItems(sql: SqlStorage, workoutId: string, items: PrescriptionInput[]): void {
  items.forEach((item, position) => {
    const [repsMin, repsMax] = repsRange(item.reps);
    sql.exec(
      `INSERT INTO workout_items (${ITEM_COLUMNS}) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
      newId("it"),
      workoutId,
      position,
      item.block ?? null,
      item.exercise_slug,
      item.sets ?? null,
      repsMin,
      repsMax,
      item.per_side ? 1 : 0,
      item.load_kg ?? null,
      item.duration_s ?? null,
      item.distance_m ?? null,
      item.rest_s ?? null,
      item.rpe ?? null,
      item.tempo ?? null,
      item.note ?? "",
    );
  });
}

function deleteItems(sql: SqlStorage, workoutId: string): void {
  sql.exec("UPDATE set_logs SET item_id = NULL WHERE item_id IN (SELECT id FROM workout_items WHERE workout_id = ?)", workoutId);
  sql.exec("DELETE FROM workout_items WHERE workout_id = ?", workoutId);
}

function nextPosition(sql: SqlStorage, date: string): number {
  return sql.exec<{ next: number }>("SELECT COALESCE(MAX(position) + 1, 0) AS next FROM workouts WHERE date = ?", date).one().next;
}

function ensureWeek(sql: SqlStorage, weekStart: string, at: string): void {
  sql.exec(
    "INSERT INTO weeks (week_start, program_id, focus, created_at, updated_at) VALUES (?, ?, '', ?, ?) ON CONFLICT (week_start) DO NOTHING",
    weekStart,
    activeProgram(sql, weekStart)?.id ?? null,
    at,
    at,
  );
}

const sameTitle = (a: string, b: string) => a.trim().toLowerCase() === b.trim().toLowerCase();

function programFor(sql: SqlStorage, input: PlanWeekInput, weekStart: string, at: string): string | CoachError {
  const active = activeProgram(sql, weekStart);
  const title = input.program_title?.trim();
  const keep = active && (!title || sameTitle(active.title, title)) ? active : null;
  if (keep) {
    if (input.program_goal !== undefined) sql.exec("UPDATE programs SET goal = ?, updated_at = ? WHERE id = ?", input.program_goal, at, keep.id);
    if (keep.started_on > weekStart) sql.exec("UPDATE programs SET started_on = ?, updated_at = ? WHERE id = ?", weekStart, at, keep.id);
    reindexProgram(sql, keep.id);
    return keep.id;
  }
  if (!title) return coachError("program_required", "There's no program yet. Send program_title, and program_goal, to start one.");
  if (active) {
    const endedOn = [addDays(weekStart, -1), active.started_on].sort().at(-1)!;
    sql.exec("UPDATE programs SET status = 'ended', ended_on = ?, updated_at = ? WHERE id = ?", endedOn, at, active.id);
    reindexProgram(sql, active.id);
  }
  const id = newId("pg");
  sql.exec(
    "INSERT INTO programs (id, title, goal, status, started_on, created_at, updated_at) VALUES (?, ?, ?, 'active', ?, ?, ?)",
    id,
    title,
    input.program_goal ?? "",
    weekStart,
    at,
    at,
  );
  reindexProgram(sql, id);
  return id;
}

export function planWeek(sql: SqlStorage, input: PlanWeekInput, injuries: Injury[], now: Date): PlanWeekResult | CoachError {
  const today = londonDate(now);
  const thisWeek = weekStartOf(today);
  const nextWeek = addDays(thisWeek, 7);
  const weekStart = weekStartOf(input.week_start ?? today);
  if (weekStart !== thisWeek && weekStart !== nextWeek) {
    return coachError("week_out_of_range", `Plan this week (week_start ${thisWeek}) or next (${nextWeek}) only, one week at a time.`);
  }
  const dates = weekDates(weekStart);
  const outside = input.workouts.find((workout) => !dates.includes(workout.date));
  if (outside) return coachError("date_outside_week", `${outside.date} isn't in the week of ${shortDay(weekStart)} (${weekStart} to ${dates[6]}).`);
  const unknown = unknownExercises(sql, input.workouts.flatMap((workout) => (workout.items ?? []).map((item) => item.exercise_slug)));
  if (unknown) return unknown;
  if (!activeProgram(sql, weekStart) && !input.program_title?.trim()) return coachError("program_required", "There's no program yet. Send program_title, and program_goal, to start one.");

  const at = now.toISOString();
  const programId = programFor(sql, input, weekStart, at);
  if (isCoachError(programId)) return programId;
  sql.exec(
    `INSERT INTO weeks (week_start, program_id, focus, created_at, updated_at) VALUES (?, ?, ?, ?, ?)
     ON CONFLICT (week_start) DO UPDATE SET program_id = excluded.program_id, focus = COALESCE(?, weeks.focus), updated_at = excluded.updated_at`,
    weekStart,
    programId,
    input.focus ?? "",
    at,
    at,
    input.focus ?? null,
  );
  reindexWeek(sql, weekStart);

  const replaced = sql.exec<{ id: string }>("SELECT id FROM workouts WHERE week_start = ? AND status = 'planned'", weekStart).toArray();
  for (const { id } of replaced) {
    sql.exec("DELETE FROM workout_items WHERE workout_id = ?", id);
    sql.exec("DELETE FROM set_logs WHERE workout_id = ?", id);
    sql.exec("DELETE FROM workouts WHERE id = ?", id);
    reindexWorkout(sql, id);
  }
  const kept = sql.exec<{ count: number }>("SELECT COUNT(*) AS count FROM workouts WHERE week_start = ?", weekStart).one().count;

  const positions = new Map<string, number>();
  for (const workout of input.workouts) {
    const position = positions.get(workout.date) ?? nextPosition(sql, workout.date);
    positions.set(workout.date, position + 1);
    const id = newId("wk");
    sql.exec(
      "INSERT INTO workouts (id, week_start, date, position, kind, title, status, planned, est_minutes, notes, created_at, updated_at) VALUES (?, ?, ?, ?, ?, ?, 'planned', 1, ?, ?, ?, ?)",
      id,
      weekStart,
      workout.date,
      position,
      workout.kind,
      workout.title,
      workout.est_minutes ?? null,
      workout.notes ?? "",
      at,
      at,
    );
    insertItems(sql, id, workout.items ?? []);
    reindexWorkout(sql, id);
  }

  return { week: getWeek(sql, weekStart)!, warnings: warningsFor(plannedExercises(sql, weekStart), injuries), replaced: replaced.length, kept };
}

const stripFullStop = (text: string) => text.trim().replace(/\.+$/, "");

export function updateWorkout(sql: SqlStorage, input: UpdateWorkoutInput, injuries: Injury[], now: Date): WorkoutResult | CoachError {
  const row = workoutRow(sql, input.workout_id);
  if (!row) return workoutNotFound(input.workout_id);
  const { workout_id: _, ...changes } = input;
  if (Object.values(changes).every((value) => value === undefined)) return coachError("nothing_to_change", "Send at least one thing to change besides workout_id.");
  if (row.status === "done") return coachError("workout_done", "It's already logged. Use coach.logWorkout to correct it.");
  if (input.items && input.swaps) return invalid("Send items to replace them all, or swaps to change single exercises, not both.");
  if (input.date && !weekDates(row.week_start).includes(input.date)) {
    return coachError("date_outside_week", `${input.date} isn't in this workout's week (${row.week_start} to ${addDays(row.week_start, 6)}). It can move within its week only.`);
  }
  const items = itemRows(sql, row.id);
  const missing = input.swaps?.find((swap) => !items.some((item) => item.id === swap.item_id));
  if (missing) return itemNotFound(missing.item_id, row.id);
  const unknown = unknownExercises(sql, [...(input.items ?? []), ...(input.swaps ?? [])].map((item) => item.exercise_slug));
  if (unknown) return unknown;

  const at = now.toISOString();
  const date = input.date ?? row.date;
  sql.exec(
    "UPDATE workouts SET date = ?, position = ?, kind = ?, title = ?, est_minutes = ?, notes = ?, status = ?, updated_at = ? WHERE id = ?",
    date,
    date === row.date ? row.position : nextPosition(sql, date),
    input.kind ?? row.kind,
    input.title ?? row.title,
    input.est_minutes ?? row.est_minutes,
    input.notes ?? row.notes,
    input.status ?? row.status,
    at,
    row.id,
  );
  if (row.status === "skipped" && input.status === "planned") {
    sql.exec("UPDATE workouts SET logged_at = NULL, reflect_after = NULL, reflected_at = NULL, reflection_error = NULL, reflection_attempts = 0, rpe = NULL, minutes = NULL, pain = NULL, feedback = '' WHERE id = ?", row.id);
  }
  if (input.items) {
    deleteItems(sql, row.id);
    insertItems(sql, row.id, input.items);
  }
  const name = namer(sql);
  for (const swap of input.swaps ?? []) {
    const old = sql.exec<{ exercise_slug: string; note: string }>("SELECT exercise_slug, note FROM workout_items WHERE id = ?", swap.item_id).one();
    const note = [`Swapped from ${name(old.exercise_slug)}: ${stripFullStop(swap.reason)}.`, old.note].filter(Boolean).join(" ");
    sql.exec("UPDATE workout_items SET exercise_slug = ?, note = ? WHERE id = ?", swap.exercise_slug, note, swap.item_id);
  }
  reindexWorkout(sql, row.id);

  const workout = getWorkout(sql, row.id)!;
  return { workout, warnings: workout.status === "planned" ? warningsFor(plannedFrom(sql, [workout]), injuries) : [] };
}

const hasMetric = (set: SetFields) => [set.reps, set.load_kg, set.duration_s, set.distance_m].some((value) => value !== undefined);
const NO_METRIC = "Each set needs at least one of reps, load_kg, duration_s or distance_m.";

function resolveSets(sql: SqlStorage, sets: SetInput[], items: ItemRow[], workoutId: string | null): ResolvedSet[] | CoachError {
  const resolved: ResolvedSet[] = [];
  for (const set of sets) {
    if (!set.item_id && !set.exercise_slug) return invalid("Each set needs item_id or exercise_slug.");
    if (!hasMetric(set)) return invalid(NO_METRIC);
    const item = set.item_id ? items.find((candidate) => candidate.id === set.item_id) : items.find((candidate) => candidate.exercise_slug === set.exercise_slug);
    if (set.item_id && !item) return itemNotFound(set.item_id, workoutId ?? undefined);
    const { item_id: _, exercise_slug, ...fields } = set;
    resolved.push({ ...fields, item_id: item?.id ?? null, exercise_slug: exercise_slug ?? item!.exercise_slug });
  }
  return unknownExercises(sql, sets.flatMap((set) => (set.exercise_slug ? [set.exercise_slug] : []))) ?? resolved;
}

function setsAsPlanned(items: ItemRow[]): ResolvedSet[] {
  return items.flatMap((item) => {
    const fields = { reps: item.reps_max ?? undefined, load_kg: item.load_kg ?? undefined, duration_s: item.duration_s ?? undefined, distance_m: item.distance_m ?? undefined, rpe: item.rpe ?? undefined };
    if (!hasMetric(fields)) return [];
    return Array.from({ length: item.sets ?? 1 }, () => ({ ...fields, item_id: item.id, exercise_slug: item.exercise_slug }));
  });
}

function nextSetNumber(sql: SqlStorage, workoutId: string, slug: string): number {
  return sql.exec<{ next: number }>("SELECT COALESCE(MAX(set_number), 0) + 1 AS next FROM set_logs WHERE workout_id = ? AND exercise_slug = ?", workoutId, slug).one().next;
}

function insertSet(sql: SqlStorage, workoutId: string, set: ResolvedSet, at: string): string {
  const id = newId("st");
  sql.exec(
    `INSERT INTO set_logs (${SET_COLUMNS}) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
    id,
    workoutId,
    set.item_id,
    set.exercise_slug,
    nextSetNumber(sql, workoutId, set.exercise_slug),
    set.reps ?? null,
    set.load_kg ?? null,
    set.duration_s ?? null,
    set.distance_m ?? null,
    set.rpe ?? null,
    set.pain ?? null,
    set.note ?? "",
    at,
  );
  return id;
}

function markLogged(sql: SqlStorage, workoutId: string, now: Date): void {
  const at = now.toISOString();
  const reflectAfter = new Date(now.getTime() + REFLECT_QUIET_MINUTES * 60_000).toISOString();
  sql.exec(
    "UPDATE workouts SET logged_at = COALESCE(logged_at, ?), reflect_after = ?, reflected_at = NULL, reflection_error = NULL, reflection_attempts = 0, updated_at = ? WHERE id = ?",
    at,
    reflectAfter,
    at,
    workoutId,
  );
}

function createUnplanned(sql: SqlStorage, kind: WorkoutKind, title: string, date: string, at: string): string {
  const weekStart = weekStartOf(date);
  ensureWeek(sql, weekStart, at);
  const id = newId("wk");
  sql.exec(
    "INSERT INTO workouts (id, week_start, date, position, kind, title, status, planned, created_at, updated_at) VALUES (?, ?, ?, ?, ?, ?, 'done', 0, ?, ?)",
    id,
    weekStart,
    date,
    nextPosition(sql, date),
    kind,
    title,
    at,
    at,
  );
  return id;
}

function moveTo(sql: SqlStorage, id: string, from: string, date: string, at: string): void {
  if (date === from) return;
  ensureWeek(sql, weekStartOf(date), at);
  sql.exec("UPDATE workouts SET date = ?, week_start = ?, position = ? WHERE id = ?", date, weekStartOf(date), nextPosition(sql, date), id);
}

const notAfter = (date: string, today: string) => (date > today ? today : date);

export function logWorkout(sql: SqlStorage, input: LogWorkoutInput, now: Date): WorkoutView | CoachError {
  const today = londonDate(now);
  if (input.date && input.date > today) return coachError("date_in_future", `${input.date} hasn't happened yet (today is ${today}). Log it once it's done.`);
  const status = input.status ?? "done";
  if (input.as_planned && (input.sets || status === "skipped")) return invalid("as_planned logs the plan as it was, so send it without sets and without status skipped.");
  const row = input.workout_id ? workoutRow(sql, input.workout_id) : undefined;
  if (input.workout_id && !row) return workoutNotFound(input.workout_id);
  if (!row && (!input.kind || !input.title)) return invalid("To log a workout that wasn't planned, send kind and title, and date when it wasn't today.");
  if (input.as_planned && !row?.planned) return invalid("as_planned needs the workout_id of a planned workout.");
  const items = row ? itemRows(sql, row.id) : [];
  const sets = input.sets ? resolveSets(sql, input.sets, items, row?.id ?? null) : input.as_planned ? setsAsPlanned(items) : null;
  if (isCoachError(sets)) return sets;

  const at = now.toISOString();
  const id = row?.id ?? createUnplanned(sql, input.kind!, input.title!, input.date ?? today, at);
  if (row) moveTo(sql, id, row.date, input.date ?? notAfter(row.date, today), at);
  sql.exec(
    `UPDATE workouts SET kind = COALESCE(?, kind), title = COALESCE(?, title), status = ?, rpe = COALESCE(?, rpe), minutes = COALESCE(?, minutes),
     pain = COALESCE(?, pain), feedback = COALESCE(?, feedback) WHERE id = ?`,
    input.kind ?? null,
    input.title ?? null,
    status,
    input.rpe ?? null,
    input.minutes ?? null,
    input.pain ?? null,
    input.feedback ?? null,
    id,
  );
  if (sets) {
    sql.exec("DELETE FROM set_logs WHERE workout_id = ?", id);
    for (const set of sets) insertSet(sql, id, set, at);
  }
  markLogged(sql, id, now);
  reindexWorkout(sql, id);
  return getWorkout(sql, id)!;
}

export function logSet(sql: SqlStorage, input: LogSetInput, now: Date): LogSetResult | CoachError {
  if (!input.item_id && !(input.workout_id && input.exercise_slug)) return invalid("Send item_id, or workout_id with exercise_slug.");
  if (!hasMetric(input)) return invalid(NO_METRIC);
  let item = input.item_id ? sql.exec<ItemRow>(`SELECT ${ITEM_COLUMNS} FROM workout_items WHERE id = ?`, input.item_id).toArray()[0] : undefined;
  if (input.item_id && (!item || (input.workout_id && item.workout_id !== input.workout_id))) return itemNotFound(input.item_id, input.workout_id);
  const workoutId = item?.workout_id ?? input.workout_id!;
  const row = workoutRow(sql, workoutId);
  if (!row) return workoutNotFound(workoutId);
  const unknown = input.exercise_slug ? unknownExercises(sql, [input.exercise_slug]) : null;
  if (unknown) return unknown;
  const slug = input.exercise_slug ?? item!.exercise_slug;
  item ??= itemRows(sql, workoutId).find((candidate) => candidate.exercise_slug === slug);

  const { item_id: _, workout_id: __, exercise_slug: ___, ...fields } = input;
  const at = now.toISOString();
  const setId = insertSet(sql, workoutId, { ...fields, item_id: item?.id ?? null, exercise_slug: slug }, at);
  moveTo(sql, workoutId, row.date, notAfter(row.date, londonDate(now)), at);
  sql.exec("UPDATE workouts SET status = 'done' WHERE id = ?", workoutId);
  markLogged(sql, workoutId, now);
  reindexWorkout(sql, workoutId);
  const workout = getWorkout(sql, workoutId)!;
  return { set: workout.sets.find((set) => set.id === setId)!, workout, planned_sets: item?.sets ?? null };
}

/**
 * Removes one logged set and renumbers the later sets of that exercise.
 * A planned workout left with nothing logged goes back to planned, so a mistaken tap doesn't count as a session.
 */
export function deleteSet(sql: SqlStorage, setId: string, now: Date): WorkoutView | CoachError {
  const set = setRows(sql, "id = ?", setId)[0];
  if (!set) return coachError("set_not_found", `There's no set ${setId}.`);
  sql.exec("DELETE FROM set_logs WHERE id = ?", setId);
  sql.exec("UPDATE set_logs SET set_number = set_number - 1 WHERE workout_id = ? AND exercise_slug = ? AND set_number > ?", set.workout_id, set.exercise_slug, set.set_number);
  const row = workoutRow(sql, set.workout_id)!;
  const empty = setRows(sql, "workout_id = ?", row.id).length === 0;
  const nothingElse = row.rpe === null && row.minutes === null && row.pain === null && row.feedback === "";
  if (empty && nothingElse && row.planned === 1 && row.status === "done") {
    sql.exec(
      "UPDATE workouts SET status = 'planned', logged_at = NULL, reflect_after = NULL, reflected_at = NULL, reflection_error = NULL, reflection_attempts = 0, updated_at = ? WHERE id = ?",
      now.toISOString(),
      row.id,
    );
  } else {
    markLogged(sql, row.id, now);
  }
  return getWorkout(sql, row.id)!;
}

function bestSet(sets: (SetLog & { date: string })[]): (SetLog & { date: string }) | null {
  const loaded = sets.some((set) => set.load_kg !== null);
  const score = (set: SetLog) => (loaded ? [set.load_kg ?? -1, set.reps ?? -1] : [set.reps ?? -1, set.duration_s ?? -1, set.distance_m ?? -1]);
  const beats = (a: number[], b: number[]) => {
    const i = a.findIndex((value, index) => value !== b[index]);
    return i >= 0 && a[i] > b[i];
  };
  return sets.reduce<(SetLog & { date: string }) | null>((best, set) => (!best || beats(score(set), score(best)) ? set : best), null);
}

export function getHistory(sql: SqlStorage, query: HistoryQuery, now: Date): History | CoachError {
  const today = londonDate(now);
  if (query.from && query.to && query.from > query.to) return invalid(`from (${query.from}) is after to (${query.to}).`);
  if (query.exercise_slug) {
    const exercise = findExercise(sql, query.exercise_slug);
    if (!exercise) return coachError("exercise_not_found", `There's no exercise ${query.exercise_slug}. Use search_exercises to find its slug.`);
    const name = namer(sql);
    const range = [query.from ? " AND w.date >= ?" : "", query.to ? " AND w.date <= ?" : ""].join("");
    const bounds = [query.from, query.to].filter((value): value is string => value !== undefined);
    const workouts = sql
      .exec<{ id: string; date: string; title: string }>(
        `SELECT w.id, w.date, w.title FROM workouts w WHERE EXISTS (SELECT 1 FROM set_logs s WHERE s.workout_id = w.id AND s.exercise_slug = ?)${range} ORDER BY w.date DESC, w.position DESC LIMIT ?`,
        exercise.slug,
        ...bounds,
        query.limit ?? HISTORY_LIMIT,
      )
      .toArray();
    const sessions = workouts.map((workout) => ({
      date: workout.date,
      workout_id: workout.id,
      title: workout.title,
      sets: setRows(sql, "workout_id = ? AND exercise_slug = ?", workout.id, exercise.slug).map((set) => toSet(set, name)),
    }));
    const allSets = sql
      .exec<SetRow & { date: string }>(
        `SELECT ${SET_COLUMNS.split(", ").map((column) => `s.${column}`).join(", ")}, w.date FROM set_logs s JOIN workouts w ON w.id = s.workout_id WHERE s.exercise_slug = ? ORDER BY w.date, s.set_number`,
        exercise.slug,
      )
      .toArray()
      .map((set) => ({ ...toSet(set, name), date: set.date }));
    return { kind: "exercise", exercise: { slug: exercise.slug, name: exercise.name }, sessions, best: bestSet(allSets) };
  }
  const to = query.to ?? today;
  const from = query.from ?? addDays(to, -(HISTORY_DAYS - 1));
  if (from > to) return invalid(`from (${from}) is after to (${to}).`);
  const kind = query.kind ? " AND kind = ?" : "";
  const limit = query.limit ? " LIMIT ?" : "";
  const bindings = [from, to, query.kind, query.limit].filter((value) => value !== undefined) as SqlStorageValue[];
  const workouts = sql
    .exec<WorkoutRow>(`SELECT ${WORKOUT_COLUMNS} FROM workouts WHERE status IN ('done', 'skipped') AND date >= ? AND date <= ?${kind} ORDER BY date DESC, position DESC${limit}`, ...bindings)
    .toArray()
    .map(toSummary);
  return { kind: "workouts", from, to, workouts };
}

const HAS_TEXT = `(notes != '' OR feedback != ''
  OR EXISTS (SELECT 1 FROM set_logs s WHERE s.workout_id = w.id AND s.note != '')
  OR EXISTS (SELECT 1 FROM workout_items i WHERE i.workout_id = w.id AND i.note != ''))`;

/** A workout as recall searches it, or null when it has no notes, feedback, set notes or item notes to search. */
export function workoutDocument(sql: SqlStorage, id: string, name = namer(sql)): RecallDocument | null {
  const row = sql.exec<{ date: string; title: string; notes: string; feedback: string }>(`SELECT date, title, notes, feedback FROM workouts w WHERE id = ? AND ${HAS_TEXT}`, id).toArray()[0];
  if (!row) return null;
  const setNotes = setRows(sql, "workout_id = ? AND note != ''", id).map((set) => `${name(set.exercise_slug)}, set ${set.set_number}: ${set.note}`);
  const itemNotes = itemRows(sql, id).flatMap((item) => (item.note ? [`${name(item.exercise_slug)}: ${item.note}`] : []));
  const text = [row.title, row.notes && `Notes: ${row.notes}`, row.feedback && `Feedback: ${row.feedback}`, ...setNotes, ...itemNotes].filter(Boolean).join("\n");
  return { source: "workout", key: id, ref: `workout ${id}, ${row.date} ${row.title}`, text };
}

export function programDocument(sql: SqlStorage, id: string): RecallDocument | null {
  const program = programById(sql, id);
  if (!program) return null;
  const fields = [program.goal && `Goal: ${program.goal}`, `Started: ${program.started_on}`, program.ended_on && `Ended: ${program.ended_on}`];
  return { source: "program", key: id, ref: `program ${id}: ${program.title}`, text: fields.filter(Boolean).join("\n") };
}

export function weekDocument(sql: SqlStorage, weekStart: string): RecallDocument | null {
  const focus = sql.exec<{ focus: string }>("SELECT focus FROM weeks WHERE week_start = ?", weekStart).toArray()[0]?.focus;
  return focus ? { source: "week", key: weekStart, ref: `week of ${weekStart}`, text: `Focus: ${focus}` } : null;
}

const reindexWorkout = (sql: SqlStorage, id: string) => syncDocument(sql, "workout", id, workoutDocument(sql, id));
const reindexProgram = (sql: SqlStorage, id: string) => syncDocument(sql, "program", id, programDocument(sql, id));
const reindexWeek = (sql: SqlStorage, weekStart: string) => syncDocument(sql, "week", weekStart, weekDocument(sql, weekStart));

/** Every program, week with a focus and workout with something to search, for recall. */
export function trainingDocuments(sql: SqlStorage): RecallDocument[] {
  const name = namer(sql);
  const keys = (query: string) => sql.exec<{ key: string }>(query).toArray().map((row) => row.key);
  return [
    ...keys("SELECT id AS key FROM programs ORDER BY started_on DESC").map((id) => programDocument(sql, id)),
    ...keys("SELECT week_start AS key FROM weeks WHERE focus != '' ORDER BY week_start DESC").map((weekStart) => weekDocument(sql, weekStart)),
    ...keys(`SELECT id AS key FROM workouts w WHERE ${HAS_TEXT} ORDER BY date DESC, position DESC`).map((id) => workoutDocument(sql, id, name)),
  ].filter((doc): doc is RecallDocument => doc !== null);
}

const decimal = (value: number) => String(Math.round(value * 10) / 10);
const seconds = (s: number) => (s < 120 ? `${s} s` : `${decimal(s / 60)} min`);
const metres = (m: number) => (m < 1000 ? `${m} m` : `${decimal(m / 1000)} km`);
const cut = (text: string, max: number) => (text.length > max ? `${text.slice(0, max).trimEnd()}…` : text);

export function formatPrescription(p: Prescription): string {
  const reps = p.reps_min === null ? null : p.reps_max !== null && p.reps_max !== p.reps_min ? `${p.reps_min}-${p.reps_max}` : `${p.reps_min}`;
  const amount = [reps, p.duration_s !== null && seconds(p.duration_s), p.distance_m !== null && metres(p.distance_m)].filter(Boolean).join(", ");
  let head = amount ? (p.sets !== null ? `${p.sets} × ${amount}` : amount) : p.sets !== null ? `${p.sets} sets` : "";
  if (p.per_side && head) head += " per side";
  if (p.load_kg !== null) head = head ? `${head} @ ${p.load_kg} kg` : `${p.load_kg} kg`;
  return [head, p.rest_s !== null && `rest ${seconds(p.rest_s)}`, p.rpe !== null && `RPE ${p.rpe}`, p.tempo && `tempo ${p.tempo}`].filter(Boolean).join(", ");
}

function setAmount(set: Pick<SetLog, "reps" | "load_kg" | "duration_s" | "distance_m">): string {
  const head = set.reps !== null && set.load_kg !== null ? `${set.reps} × ${set.load_kg} kg` : set.reps !== null ? `${set.reps} reps` : set.load_kg !== null ? `${set.load_kg} kg` : "";
  return [head, set.duration_s !== null && seconds(set.duration_s), set.distance_m !== null && metres(set.distance_m)].filter(Boolean).join(", ");
}

export function formatSet(set: SetLog): string {
  return [setAmount(set), set.rpe !== null && `RPE ${set.rpe}`, set.pain !== null && `pain ${set.pain}/10`].filter(Boolean).join(", ");
}

export function renderWorkoutLine(workout: WorkoutSummary): string {
  const parts = [shortDay(workout.date), workout.id, workout.kind, workout.title, workout.planned ? workout.status : `${workout.status}, unplanned`];
  if (workout.minutes !== null) parts.push(`${workout.minutes} min`);
  else if (workout.est_minutes !== null) parts.push(`~${workout.est_minutes} min`);
  if (workout.rpe !== null) parts.push(`RPE ${workout.rpe}`);
  if (workout.pain !== null) parts.push(`pain ${workout.pain}/10`);
  if (workout.feedback) parts.push(`"${cut(workout.feedback, FEEDBACK_IN_LINE)}"`);
  return parts.join(" · ");
}

export function renderWorkout(workout: WorkoutView): string {
  const lines = [renderWorkoutLine(workout)];
  if (workout.notes) lines.push(`Notes: ${workout.notes}`);
  const inBlock = new Map<string, number>();
  for (const item of workout.items) {
    const index = (inBlock.get(item.block ?? "") ?? 0) + 1;
    if (item.block) inBlock.set(item.block, index);
    const detail = [formatPrescription(item), item.note].filter(Boolean).join(". ");
    lines.push(`  ${item.block ? `${item.block}${index}` : "-"} ${item.id} ${item.exercise_slug} (${item.exercise_name})${detail ? `: ${detail}` : ""}`);
  }
  if (workout.logged_at) {
    const feedback = workout.feedback.length > FEEDBACK_IN_LINE ? ` Feedback: "${workout.feedback}"` : "";
    lines.push(`Logged: ${shortDay(londonDate(workout.logged_at))} at ${londonTime(workout.logged_at)}.${feedback}`);
  }
  if (workout.sets.length) {
    lines.push("Sets:");
    const byExercise = Map.groupBy(workout.sets, (set) => set.exercise_slug);
    for (const sets of byExercise.values()) {
      lines.push(`  ${sets[0].exercise_name}: ${sets.map((set) => (set.note ? `${formatSet(set)} ("${set.note}")` : formatSet(set))).join("; ")}`);
    }
  }
  return lines.join("\n");
}

const weekHeading = (week: WeekView) => `Week of ${shortDay(week.week_start)} ${week.week_start.slice(0, 4)} (${week.week_start} to ${week.week_end})`;

function weekContext(week: WeekView): string[] {
  const lines: string[] = [];
  if (week.program) lines.push(`Program: ${week.program.title} (${week.program.id}).${week.program.goal ? ` Goal: ${week.program.goal}` : ""}`);
  if (week.focus) lines.push(`Focus: ${week.focus}`);
  return lines;
}

export function renderWeek(week: WeekView | null, weekStart: string): string {
  if (!week) return `No plan for the week of ${shortDay(weekStartOf(weekStart))} yet.`;
  const workouts = week.workouts.length ? week.workouts.map(renderWorkout).join("\n\n") : "No workouts in it yet.";
  return [[weekHeading(week), ...weekContext(week)].join("\n"), workouts].join("\n\n");
}

export function renderWeekGlance(week: WeekView | null, _weekStart: string): string {
  if (!week || (!week.workouts.length && !week.program)) return "No plan for this week yet.";
  return [...weekContext(week), ...(week.workouts.length ? week.workouts.map(renderWorkoutLine) : ["No workouts in it yet."])].join("\n");
}

function renderBest(best: SetLog & { date: string }): string {
  const amount = best.load_kg !== null && best.reps !== null ? `${best.load_kg} kg × ${best.reps}` : setAmount(best);
  return `Best: ${amount} on ${best.date}`;
}

export function renderHistory(history: History): string {
  if (history.kind === "exercise") {
    const { exercise, sessions, best } = history;
    if (!sessions.length) return `No logged sets of ${exercise.name} (${exercise.slug}) yet.`;
    const lines = sessions.map((session) => `${shortDay(session.date)} · ${session.workout_id}: ${session.sets.map(formatSet).join("; ")}`);
    return [`${exercise.name} (${exercise.slug}), newest first:`, ...lines, ...(best ? [renderBest(best)] : [])].join("\n");
  }
  if (!history.workouts.length) return `Nothing logged from ${history.from} to ${history.to}.`;
  return [`Logged from ${history.from} to ${history.to}, newest first:`, ...history.workouts.map(renderWorkoutLine)].join("\n");
}
