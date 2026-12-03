import {
  CONFLICT_STATUSES,
  coachError,
  type BodyArea,
  type CoachError,
  type ConflictStatus,
  type Exercise,
  type ExerciseHit,
  type ExerciseInput,
  type ExerciseQuery,
  type ExerciseView,
  type Injury,
  type InjuryWarning,
  type PlannedExercise,
} from "../contract";
import { shortDay } from "../time";
import { CATALOGUE } from "./data";

export { CATALOGUE } from "./data";

const DEFAULT_LIMIT = 10;
const MAX_SLUG_LENGTH = 60;
const CUSTOM_PREFIX = "my-";
const BY_SLUG = new Map(CATALOGUE.map((exercise) => [exercise.slug, exercise]));

export function slugify(text: string): string {
  return text
    .normalize("NFKD")
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, "-")
    .replace(/^-+/, "")
    .slice(0, MAX_SLUG_LENGTH)
    .replace(/-+$/, "");
}

export function catalogueExercise(slug: string): Exercise | undefined {
  return BY_SLUG.get(slug);
}

const asView = (exercise: Exercise, source: ExerciseView["source"]): ExerciseView => ({ ...exercise, source });

function customRow(sql: SqlStorage, slug: string): ExerciseView | null {
  const row = sql.exec<{ data: string }>("SELECT data FROM custom_exercises WHERE slug = ?", slug).toArray()[0];
  return row ? asView(JSON.parse(row.data) as Exercise, "custom") : null;
}

export function findExercise(sql: SqlStorage, slug: string): ExerciseView | null {
  const bundled = BY_SLUG.get(slug);
  return bundled ? asView(bundled, "catalogue") : customRow(sql, slug);
}

export function exerciseName(sql: SqlStorage, slug: string): string {
  return findExercise(sql, slug)?.name ?? slug;
}

export function listCustomExercises(sql: SqlStorage): ExerciseView[] {
  return sql
    .exec<{ data: string }>("SELECT data FROM custom_exercises ORDER BY name COLLATE NOCASE, slug")
    .toArray()
    .map((row) => asView(JSON.parse(row.data) as Exercise, "custom"));
}

export function addCustomExercise(sql: SqlStorage, input: ExerciseInput, now: string): ExerciseView | CoachError {
  const base = slugify(input.name);
  if (!base) return coachError("invalid_input", "Give the exercise a name with letters or numbers in it.");
  const slug = `${CUSTOM_PREFIX}${base}`;
  if (customRow(sql, slug)) return coachError("exercise_exists", `You already have an exercise called ${input.name}: ${slug}.`);

  const exercise: Exercise = {
    slug,
    name: input.name,
    aliases: input.aliases ?? [],
    modality: input.modality,
    movement_pattern: input.movement_pattern,
    primary_muscles: input.primary_muscles ?? [],
    secondary_muscles: input.secondary_muscles ?? [],
    equipment: input.equipment,
    load_kind: input.load_kind,
    default_metrics: input.default_metrics,
    difficulty: input.difficulty ?? "intermediate",
    overview: input.overview ?? "",
    instructions: input.instructions ?? [],
    cues: input.cues ?? [],
    body_areas_stressed: input.body_areas_stressed,
    substitutes: (input.substitutes ?? []).filter((substitute) => findExercise(sql, substitute)),
    trains: input.trains ?? [],
  };
  sql.exec("INSERT INTO custom_exercises (slug, name, data, created_at, updated_at) VALUES (?, ?, ?, ?, ?)", slug, exercise.name, JSON.stringify(exercise), now, now);
  return asView(exercise, "custom");
}

const spaced = (value: string) => value.replaceAll("_", " ");

function wordsOf(query: string | undefined): string[] {
  return (query?.toLowerCase().match(/[a-z0-9]+/g) ?? []).filter((word) => word.length >= 2);
}

function scoreWord(exercise: Exercise, word: string): number {
  const pattern = new RegExp(`(^|[^a-z0-9])${word}`);
  const has = (text: string) => pattern.test(text);
  if (has(exercise.name.toLowerCase()) || exercise.aliases.some((alias) => has(alias.toLowerCase()))) return 3;
  const tags = [
    exercise.slug.replaceAll("-", " "),
    spaced(exercise.movement_pattern),
    exercise.modality,
    ...exercise.primary_muscles.map(spaced),
    ...exercise.secondary_muscles.map(spaced),
    ...exercise.equipment.map(spaced),
    ...exercise.trains.map(spaced),
  ];
  if (tags.some(has)) return 2;
  return has(`${exercise.overview} ${exercise.cues.join(" ")}`.toLowerCase()) ? 1 : 0;
}

function passesFilters(exercise: Exercise, query: ExerciseQuery): boolean {
  if (query.modality && exercise.modality !== query.modality) return false;
  if (query.movement_pattern && exercise.movement_pattern !== query.movement_pattern) return false;
  if (query.muscle && !exercise.primary_muscles.includes(query.muscle) && !exercise.secondary_muscles.includes(query.muscle)) return false;
  if (query.area && !exercise.body_areas_stressed.includes(query.area)) return false;
  if (query.equipment && !exercise.equipment.every((item) => item === "bodyweight" || query.equipment!.includes(item))) return false;
  return true;
}

export function searchExercises(query: ExerciseQuery, custom: ExerciseView[], injuries: Injury[]): ExerciseHit[] {
  const words = wordsOf(query.query);
  const pool: ExerciseView[] = [...CATALOGUE.map((exercise) => asView(exercise, "catalogue")), ...custom];
  const scored: { view: ExerciseView; score: number }[] = [];
  for (const view of pool) {
    if (!passesFilters(view, query)) continue;
    const scores = words.map((word) => scoreWord(view, word));
    if (scores.some((score) => score === 0)) continue;
    scored.push({ view, score: scores.reduce((sum, score) => sum + score, 0) });
  }
  scored.sort((a, b) => b.score - a.score || a.view.name.localeCompare(b.view.name));
  return scored.slice(0, query.limit ?? DEFAULT_LIMIT).map(({ view }) => ({ exercise: view, warnings: conflicts(view, injuries) }));
}

type Match = Pick<InjuryWarning, "reason" | "match">;

function strongestMatch(exercise: Exercise, injury: Injury): Match | null {
  if (injury.avoid_exercises.includes(exercise.slug)) return { reason: "avoid_exercise", match: exercise.slug };
  if (injury.avoid_patterns.includes(exercise.movement_pattern)) return { reason: "avoid_pattern", match: exercise.movement_pattern };
  if (exercise.modality === "rehab" || exercise.modality === "mobility") return null;
  const area = exercise.body_areas_stressed.find((stressed: BodyArea) => injury.areas.includes(stressed));
  return area ? { reason: "stresses_area", match: area } : null;
}

const sideNote = (side: Injury["side"]) => (side === "left" || side === "right" ? `, ${side} side` : side === "both" ? ", both sides" : "");

function warningText(exercise: Exercise, injury: Injury, found: Match, where: string): string {
  const label = `"${injury.title}" (${injury.id}, ${injury.status}`;
  const subject = `${exercise.name}${where}`;
  if (found.reason === "avoid_exercise") return `${subject}: ${label}) says to avoid this exercise.`;
  if (found.reason === "avoid_pattern") return `${subject}: ${label}) says to avoid ${spaced(found.match)} movements.`;
  return `${subject} loads the ${spaced(found.match)}, and ${label}${sideNote(injury.side)}) is there.`;
}

function warningsAt(exercise: Exercise, injuries: Injury[], at: Pick<InjuryWarning, "workout_id" | "item_id" | "date">): InjuryWarning[] {
  const where = at.item_id && at.date ? ` on ${shortDay(at.date)} [${at.item_id}]` : "";
  const warnings: InjuryWarning[] = [];
  for (const injury of injuries) {
    if (!(CONFLICT_STATUSES as readonly string[]).includes(injury.status)) continue;
    const found = strongestMatch(exercise, injury);
    if (!found) continue;
    warnings.push({
      exercise_slug: exercise.slug,
      exercise_name: exercise.name,
      ...at,
      injury_id: injury.id,
      injury_title: injury.title,
      injury_status: injury.status as ConflictStatus,
      ...found,
      text: warningText(exercise, injury, found, where),
    });
  }
  return warnings;
}

export function conflicts(exercise: Exercise, injuries: Injury[]): InjuryWarning[] {
  return warningsAt(exercise, injuries, { workout_id: null, item_id: null, date: null });
}

export function warningsFor(planned: PlannedExercise[], injuries: Injury[]): InjuryWarning[] {
  return planned.flatMap(({ exercise, workout_id, item_id, date }) => warningsAt(exercise, injuries, { workout_id, item_id, date }));
}

export function renderWarnings(warnings: InjuryWarning[]): string {
  if (!warnings.length) return "";
  return ["Injury warnings (the plan was saved, decide whether to change it):", ...warnings.map((warning) => `- ${warning.text}`)].join("\n");
}

const list = (items: readonly string[]) => (items.length ? items.map(spaced).join(", ") : "none");

export function renderExercise(exercise: ExerciseView, warnings: InjuryWarning[]): string {
  const lines = [
    `${exercise.name} (${exercise.slug}), ${exercise.source}`,
    `Modality: ${exercise.modality}. Pattern: ${spaced(exercise.movement_pattern)}.`,
    `Primary muscles: ${list(exercise.primary_muscles)}. Secondary: ${list(exercise.secondary_muscles)}.`,
    `Equipment: ${list(exercise.equipment)}. Load: ${exercise.load_kind}. A set records: ${list(exercise.default_metrics)}. Difficulty: ${exercise.difficulty}.`,
  ];
  if (exercise.overview) lines.push("", exercise.overview);
  if (exercise.instructions.length) lines.push("", ...exercise.instructions.map((step, index) => `${index + 1}. ${step}`));
  if (exercise.cues.length) lines.push("", `Cues: ${exercise.cues.join("; ")}.`);
  if (exercise.substitutes.length) lines.push(`Substitutes: ${exercise.substitutes.map((slug) => (BY_SLUG.has(slug) ? `${slug} (${BY_SLUG.get(slug)!.name})` : slug)).join(", ")}.`);
  if (exercise.trains.length) lines.push(`Trains: ${list(exercise.trains)}.`);
  const warning = renderWarnings(warnings);
  if (warning) lines.push("", warning);
  return lines.join("\n");
}

export function renderExerciseHits(hits: ExerciseHit[]): string {
  if (!hits.length) return "No exercises match. Try fewer words or filters.";
  return hits
    .flatMap(({ exercise, warnings }) => [
      `- ${exercise.slug} · ${exercise.name} · ${exercise.modality}, ${exercise.movement_pattern} · ${exercise.equipment.join(", ")}${exercise.source === "custom" ? " (custom)" : ""}`,
      ...warnings.map((warning) => `  ! ${warning.text}`),
    ])
    .join("\n");
}
