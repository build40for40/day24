import { z } from "zod";
import { isDate } from "./time";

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
export const MAX_PAGE_CHARS = 20_000;
export const MAX_PATH_CHARS = 120;
export const REFLECT_QUIET_MINUTES = 20;

export type Modality = (typeof MODALITIES)[number];
export type MovementPattern = (typeof MOVEMENT_PATTERNS)[number];
export type BodyArea = (typeof BODY_AREAS)[number];
export type Muscle = (typeof MUSCLES)[number];
export type Equipment = (typeof EQUIPMENT)[number];
export type LoadKind = (typeof LOAD_KINDS)[number];
export type Metric = (typeof METRICS)[number];
export type Difficulty = (typeof DIFFICULTIES)[number];
export type TennisSkill = (typeof TENNIS_SKILLS)[number];
export type WorkoutKind = (typeof WORKOUT_KINDS)[number];
export type WorkoutStatus = (typeof WORKOUT_STATUSES)[number];
export type ProgramStatus = (typeof PROGRAM_STATUSES)[number];
export type InjuryStatus = (typeof INJURY_STATUSES)[number];
export type ConflictStatus = (typeof CONFLICT_STATUSES)[number];
export type Severity = (typeof SEVERITIES)[number];
export type Side = (typeof SIDES)[number];
export type Level = (typeof LEVELS)[number];
export type Weekday = (typeof WEEKDAYS)[number];
export type NoteKind = (typeof NOTE_KINDS)[number];
export type WikiLogKind = (typeof WIKI_LOG_KINDS)[number];

export interface Exercise {
  /** Kebab-case, unique across the catalogue and custom exercises. Custom ones start "my-". */
  slug: string;
  name: string;
  aliases: string[];
  modality: Modality;
  movement_pattern: MovementPattern;
  primary_muscles: Muscle[];
  secondary_muscles: Muscle[];
  /** Everything it needs, or ["bodyweight"] when nothing. */
  equipment: Equipment[];
  /** external needs a load, bodyweight takes load_kg as added weight, none takes no load. */
  load_kind: LoadKind;
  /** What a set records, in order. */
  default_metrics: Metric[];
  difficulty: Difficulty;
  overview: string;
  instructions: string[];
  cues: string[];
  /** What it loads meaningfully. Injuries rule exercises out through this. */
  body_areas_stressed: BodyArea[];
  substitutes: string[];
  /** Tennis drills only, [] otherwise. */
  trains: TennisSkill[];
}

export interface InjuryWarning {
  exercise_slug: string;
  exercise_name: string;
  /** null from search_exercises and get_exercise. */
  workout_id: string | null;
  item_id: string | null;
  date: string | null;
  injury_id: string;
  injury_title: string;
  injury_status: ConflictStatus;
  reason: "avoid_exercise" | "avoid_pattern" | "stresses_area";
  /** The slug, pattern or body area that matched. */
  match: string;
  text: string;
}

const text = (max: number) => z.string().trim().max(max);
export const isoDate = z.string().regex(/^\d{4}-\d{2}-\d{2}$/).refine(isDate, "Use a real date as YYYY-MM-DD.");
export const slug = z.string().trim().toLowerCase().max(64).regex(/^[a-z0-9]+(-[a-z0-9]+)*$/);
export const id = z.string().trim().regex(/^[a-z]{2}_[a-z0-9]{10}$/);
const int = (min: number, max: number) => z.number().int().min(min).max(max);

export const prescriptionInput = z.object({
  exercise_slug: slug,
  block: text(12).min(1).optional(),
  sets: int(1, 20).optional(),
  reps: z.union([int(1, 999), z.string().trim().regex(/^\d{1,3}(-\d{1,3})?$/)]).optional(),
  per_side: z.boolean().optional(),
  load_kg: z.number().min(0).max(500).optional(),
  duration_s: int(1, 14_400).optional(),
  distance_m: int(1, 100_000).optional(),
  rest_s: int(0, 900).optional(),
  rpe: z.number().min(1).max(10).optional(),
  tempo: z.string().trim().regex(/^[0-9X](-[0-9X]){3}$/).optional(),
  note: text(200).optional(),
});
const setFields = {
  reps: int(0, 999).optional(),
  load_kg: z.number().min(0).max(500).optional(),
  duration_s: int(1, 14_400).optional(),
  distance_m: int(1, 100_000).optional(),
  rpe: z.number().min(1).max(10).optional(),
  pain: int(0, 10).optional(),
  note: text(200).optional(),
};
export const setInput = z.object({ item_id: id.optional(), exercise_slug: slug.optional(), ...setFields });
export const profilePatch = z.object({
  name: text(40).optional(),
  goals: z.array(text(120).min(1)).max(5).optional(),
  sports: z.array(text(40).min(1)).max(6).optional(),
  level: z.enum(LEVELS).optional(),
  experience: text(500).optional(),
  days_per_week: int(1, 7).optional(),
  session_minutes: int(10, 240).optional(),
  preferred_days: z.array(z.enum(WEEKDAYS)).max(7).optional(),
  equipment: z.array(z.enum(EQUIPMENT)).max(40).optional(),
  inspiration: text(120).optional(),
});
export const rememberInput = z.object({ fact: text(300).min(3) });
export const recallInput = z.object({ query: text(200).min(2) });
export const exerciseQuery = z.object({
  query: text(100).optional(),
  modality: z.enum(MODALITIES).optional(),
  movement_pattern: z.enum(MOVEMENT_PATTERNS).optional(),
  muscle: z.enum(MUSCLES).optional(),
  area: z.enum(BODY_AREAS).optional(),
  equipment: z.array(z.enum(EQUIPMENT)).max(40).optional(),
  limit: int(1, 25).optional(),
});
export const getExerciseInput = z.object({ slug });
export const exerciseInput = z.object({
  name: text(60).min(2),
  modality: z.enum(MODALITIES),
  movement_pattern: z.enum(MOVEMENT_PATTERNS),
  equipment: z.array(z.enum(EQUIPMENT)).min(1).max(5),
  load_kind: z.enum(LOAD_KINDS),
  default_metrics: z.array(z.enum(METRICS)).min(1).max(4),
  body_areas_stressed: z.array(z.enum(BODY_AREAS)).max(6),
  primary_muscles: z.array(z.enum(MUSCLES)).max(4).optional(),
  secondary_muscles: z.array(z.enum(MUSCLES)).max(6).optional(),
  aliases: z.array(text(40).min(1)).max(5).optional(),
  difficulty: z.enum(DIFFICULTIES).optional(),
  overview: text(300).optional(),
  instructions: z.array(text(200).min(1)).max(8).optional(),
  cues: z.array(text(100).min(1)).max(5).optional(),
  substitutes: z.array(slug).max(5).optional(),
  trains: z.array(z.enum(TENNIS_SKILLS)).max(4).optional(),
});
export const injuryInput = z.object({
  title: text(80).min(1),
  areas: z.array(z.enum(BODY_AREAS)).min(1).max(4),
  side: z.enum(SIDES).optional(),
  status: z.enum(INJURY_STATUSES).optional(),
  severity: z.enum(SEVERITIES).optional(),
  cause: text(300).optional(),
  started_on: isoDate.optional(),
  healed_on: isoDate.optional(),
  avoid_patterns: z.array(z.enum(MOVEMENT_PATTERNS)).max(10).optional(),
  avoid_exercises: z.array(slug).max(20).optional(),
  rehab: text(500).optional(),
  notes: text(500).optional(),
});
export const updateInjuryInput = injuryInput.partial().extend({ injury_id: id });
const workoutFields = {
  kind: z.enum(WORKOUT_KINDS),
  title: text(80).min(1),
  est_minutes: int(5, 300).optional(),
  notes: text(500).optional(),
};
export const workoutPlanInput = z.object({ date: isoDate, ...workoutFields, items: z.array(prescriptionInput).max(20).optional() });
export const planWeekInput = z.object({
  program_title: text(80).min(1).optional(),
  program_goal: text(300).optional(),
  week_start: isoDate.optional(),
  focus: text(300).optional(),
  workouts: z.array(workoutPlanInput).max(14),
});
export const getWeekInput = z.object({ week_start: isoDate.optional() });
export const updateWorkoutInput = z.object({
  workout_id: id,
  date: isoDate.optional(),
  kind: workoutFields.kind.optional(),
  title: workoutFields.title.optional(),
  est_minutes: workoutFields.est_minutes,
  notes: workoutFields.notes,
  status: z.enum(["planned", "skipped"]).optional(),
  items: z.array(prescriptionInput).max(20).optional(),
  swaps: z.array(z.object({ item_id: id, exercise_slug: slug, reason: text(200).min(1) })).min(1).max(10).optional(),
});
export const logWorkoutInput = z.object({
  workout_id: id.optional(),
  date: isoDate.optional(),
  kind: workoutFields.kind.optional(),
  title: workoutFields.title.optional(),
  status: z.enum(["done", "skipped"]).optional(),
  rpe: z.number().min(1).max(10).optional(),
  minutes: int(1, 600).optional(),
  pain: int(0, 10).optional(),
  feedback: text(1000).optional(),
  as_planned: z.boolean().optional(),
  sets: z.array(setInput).max(80).optional(),
});
export const logSetInput = setInput.extend({ workout_id: id.optional() });
export const showWorkoutInput = z.object({ date: isoDate.optional() });
export const screenSetInput = setInput.omit({ exercise_slug: true }).extend({ item_id: id });
export const undoSetInput = z.object({ set_id: id });
export const finishWorkoutInput = logWorkoutInput.pick({ rpe: true, minutes: true, pain: true, feedback: true, as_planned: true }).extend({ workout_id: id });
export const skipWorkoutInput = z.object({ workout_id: id, reason: text(1000).optional() });
export const restoreWorkoutInput = z.object({ workout_id: id });
export const moveWorkoutInput = z.object({ workout_id: id, date: isoDate });
/** Lowercase-friendly folders and names under wiki/, at most four folders deep, ending .md. No dots inside a name, so no `..`. */
export const WIKI_PATH = /^wiki\/(?:[A-Za-z0-9][A-Za-z0-9_-]*\/){0,4}[A-Za-z0-9][A-Za-z0-9_-]*\.md$/;
export const wikiPath = z
  .string()
  .trim()
  .max(MAX_PATH_CHARS)
  .regex(WIKI_PATH, "Use a path under wiki/ made of letters, digits, - and _, ending .md, like wiki/tennis/serve.md.");
const notePath = z.string().trim().min(1).max(200);
const pageBody = z.string().max(MAX_PAGE_CHARS).refine((body) => body.trim() !== "", "A page needs some text.");
export const readPageInput = z.object({ path: notePath });
export const listPagesInput = z.object({ prefix: z.string().trim().max(200).optional() });
export const searchPagesInput = recallInput;
export const writePageInput = z.object({ path: wikiPath, body: pageBody });
export const editPageInput = z.object({ path: wikiPath, find: z.string().min(1).max(MAX_PAGE_CHARS), replace: z.string().max(MAX_PAGE_CHARS) });
export const movePageInput = z.object({ from: wikiPath, to: wikiPath });
export const removePageInput = z.object({ path: wikiPath });
export const appendLogInput = z.object({ kind: z.enum(WIKI_LOG_KINDS), text: text(200).min(3) });
export const checkWikiInput = z.object({});
export const readWikiInput = z.object({ path: z.string().trim().max(200).optional() });
export const historyQuery = z.object({
  exercise_slug: slug.optional(),
  from: isoDate.optional(),
  to: isoDate.optional(),
  kind: z.enum(WORKOUT_KINDS).optional(),
  limit: int(1, 50).optional(),
});

export type PrescriptionInput = z.infer<typeof prescriptionInput>;
export type SetInput = z.infer<typeof setInput>;
export type ProfilePatch = z.infer<typeof profilePatch>;
export type ExerciseQuery = z.infer<typeof exerciseQuery>;
export type ExerciseInput = z.infer<typeof exerciseInput>;
export type InjuryInput = z.infer<typeof injuryInput>;
export type UpdateInjuryInput = z.infer<typeof updateInjuryInput>;
export type WorkoutPlanInput = z.infer<typeof workoutPlanInput>;
export type PlanWeekInput = z.infer<typeof planWeekInput>;
export type UpdateWorkoutInput = z.infer<typeof updateWorkoutInput>;
export type LogWorkoutInput = z.infer<typeof logWorkoutInput>;
export type LogSetInput = z.infer<typeof logSetInput>;
export type HistoryQuery = z.infer<typeof historyQuery>;
export type EditPageInput = z.infer<typeof editPageInput>;

export interface Profile {
  name: string;
  goals: string[];
  sports: string[];
  level: Level | null;
  experience: string;
  days_per_week: number | null;
  session_minutes: number | null;
  preferred_days: Weekday[];
  equipment: Equipment[];
  inspiration: string;
  onboarded_at: string | null;
}

export const EMPTY_PROFILE: Profile = {
  name: "",
  goals: [],
  sports: [],
  level: null,
  experience: "",
  days_per_week: null,
  session_minutes: null,
  preferred_days: [],
  equipment: [],
  inspiration: "",
  onboarded_at: null,
};

export interface PublicProfile {
  profile: Profile;
  about: string;
  learned: string[];
  onboarding_needed: boolean;
  updated_at: string;
}
export interface RememberResult {
  saved: boolean;
  line: string;
}

export interface ExerciseView extends Exercise {
  source: "catalogue" | "custom";
}
export interface ExerciseHit {
  exercise: ExerciseView;
  warnings: InjuryWarning[];
}
export interface Injury {
  id: string;
  title: string;
  areas: BodyArea[];
  side: Side;
  status: InjuryStatus;
  severity: Severity;
  cause: string;
  started_on: string | null;
  healed_on: string | null;
  avoid_patterns: MovementPattern[];
  avoid_exercises: string[];
  rehab: string;
  notes: string;
  created_at: string;
  updated_at: string;
}

export interface Prescription {
  sets: number | null;
  reps_min: number | null;
  reps_max: number | null;
  per_side: boolean;
  load_kg: number | null;
  duration_s: number | null;
  distance_m: number | null;
  rest_s: number | null;
  rpe: number | null;
  tempo: string | null;
  note: string;
}
export interface WorkoutItem extends Prescription {
  id: string;
  position: number;
  block: string | null;
  exercise_slug: string;
  exercise_name: string;
}
export interface SetLog {
  id: string;
  workout_id: string;
  item_id: string | null;
  exercise_slug: string;
  exercise_name: string;
  set_number: number;
  reps: number | null;
  load_kg: number | null;
  duration_s: number | null;
  distance_m: number | null;
  rpe: number | null;
  pain: number | null;
  note: string;
  logged_at: string;
}
export interface WorkoutSummary {
  id: string;
  week_start: string;
  date: string;
  position: number;
  kind: WorkoutKind;
  title: string;
  status: WorkoutStatus;
  planned: boolean;
  est_minutes: number | null;
  rpe: number | null;
  minutes: number | null;
  pain: number | null;
  feedback: string;
  logged_at: string | null;
}
export interface WorkoutView extends WorkoutSummary {
  notes: string;
  items: WorkoutItem[];
  sets: SetLog[];
}
export interface Program {
  id: string;
  title: string;
  goal: string;
  status: ProgramStatus;
  started_on: string;
  ended_on: string | null;
}
export interface WeekView {
  week_start: string;
  week_end: string;
  program: Program | null;
  focus: string;
  workouts: WorkoutView[];
}
/** The next set of one planned exercise, adjusted to what was logged, with the reason when it moved. */
export interface SetTarget {
  item_id: string;
  done: number;
  sets: number | null;
  set_number: number;
  reps_min: number | null;
  reps_max: number | null;
  per_side: boolean;
  load_kg: number | null;
  duration_s: number | null;
  distance_m: number | null;
  rest_s: number | null;
  why: string | null;
}
export interface ExerciseGuide {
  slug: string;
  overview: string;
  cues: string[];
}
/** The workout to do next, or the one under way: logged sets but no wrap-up yet. */
export interface NextWorkout {
  workout: WorkoutView;
  in_progress: boolean;
  targets: SetTarget[];
  guides: ExerciseGuide[];
  warnings: InjuryWarning[];
}
/** What the workout screen draws: the next workout, the week around the day asked for, and what active injuries flag in its plan. */
export interface WorkoutScreen {
  today: string;
  date: string;
  week_start: string;
  week: WeekView | null;
  next: NextWorkout | null;
  injuries: Pick<Injury, "id" | "title" | "status" | "areas" | "side">[];
  warnings: InjuryWarning[];
}
export interface PlannedExercise {
  exercise: Exercise;
  workout_id: string;
  item_id: string;
  date: string;
}
export interface PlanWeekResult {
  week: WeekView;
  warnings: InjuryWarning[];
  replaced: number;
  kept: number;
}
export interface WorkoutResult {
  workout: WorkoutView;
  warnings: InjuryWarning[];
}
export interface LogSetResult {
  set: SetLog;
  workout: WorkoutView;
  planned_sets: number | null;
}
export type History =
  | {
      kind: "exercise";
      exercise: { slug: string; name: string };
      sessions: { date: string; workout_id: string; title: string; sets: SetLog[] }[];
      best: (SetLog & { date: string }) | null;
    }
  | { kind: "workouts"; from: string; to: string; workouts: WorkoutSummary[] };

export interface RecallHit {
  source: "note" | "injury" | "program" | "week" | "workout";
  ref: string;
  text: string;
}
export interface NoteSummary {
  path: string;
  kind: NoteKind;
  title: string;
  updated_at: string;
}
export interface NoteView extends NoteSummary {
  frontmatter: Record<string, unknown>;
  body: string;
  linked_from: string[];
}
export interface PageSummary {
  path: string;
  title: string;
  /** The first line of text after the title. */
  summary: string;
  updated_at: string;
}
export interface WikiPage extends PageSummary {
  body: string;
  /** The notes this page links to. */
  links: string[];
  linked_from: string[];
}
export interface WikiCheck {
  pages: number;
  /** Pages nothing links to but the index and the log. */
  orphans: string[];
  /** Pages the index doesn't link to. */
  unindexed: string[];
  /** Links to notes that don't exist, outside the log. */
  broken_links: { page: string; target: string }[];
}
export interface NoteVersion {
  id: number;
  path: string;
  operation: "created" | "modified" | "deleted";
  actor: string;
  at: string;
}

export type CoachErrorCode =
  | "invalid_input"
  | "nothing_to_change"
  | "program_required"
  | "week_out_of_range"
  | "date_outside_week"
  | "date_in_future"
  | "unknown_exercises"
  | "exercise_not_found"
  | "injury_not_found"
  | "workout_not_found"
  | "item_not_found"
  | "set_not_found"
  | "note_not_found"
  | "version_not_found"
  | "exercise_exists"
  | "workout_done"
  | "page_not_found"
  | "page_exists"
  | "page_protected"
  | "wiki_full";

export const COACH_ERROR_STATUS: Record<CoachErrorCode, number> = {
  invalid_input: 400,
  nothing_to_change: 400,
  program_required: 400,
  week_out_of_range: 400,
  date_outside_week: 400,
  date_in_future: 400,
  unknown_exercises: 400,
  exercise_not_found: 404,
  injury_not_found: 404,
  workout_not_found: 404,
  item_not_found: 404,
  set_not_found: 404,
  note_not_found: 404,
  version_not_found: 404,
  exercise_exists: 409,
  workout_done: 409,
  page_not_found: 404,
  page_exists: 409,
  page_protected: 400,
  wiki_full: 400,
};

export interface CoachError {
  error: CoachErrorCode;
  message: string;
  slugs?: string[];
}

export function coachError(error: CoachErrorCode, message: string, slugs?: string[]): CoachError {
  return slugs ? { error, message, slugs } : { error, message };
}

export function isCoachError(value: unknown): value is CoachError {
  if (typeof value !== "object" || value === null || Array.isArray(value)) return false;
  const { error, message } = value as Record<string, unknown>;
  return typeof error === "string" && Object.hasOwn(COACH_ERROR_STATUS, error) && typeof message === "string";
}

/** A Durable Object stub typed from the class, since generated stub types recurse too deeply on JSON. */
export type Rpc<T> = { [K in keyof T]: T[K] extends (...args: infer A) => infer R ? (...args: A) => Promise<Awaited<R>> : never };
