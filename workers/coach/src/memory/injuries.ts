import { BODY_AREAS, coachError, INJURY_STATUSES, MOVEMENT_PATTERNS, slug, updateInjuryInput, type CoachError, type Injury, type InjuryInput, type InjuryStatus, type UpdateInjuryInput } from "../contract";
import { newId } from "../ids";
import { londonDate } from "../time";
import type { RecallDocument } from "./documents";
import { indexDocument } from "./recall-fts";

interface InjuryRow extends Record<string, SqlStorageValue> {
  id: string;
  title: string;
  areas: string;
  side: string;
  status: string;
  severity: string;
  cause: string;
  started_on: string | null;
  healed_on: string | null;
  avoid_patterns: string;
  avoid_exercises: string;
  rehab: string;
  notes: string;
  created_at: string;
  updated_at: string;
}

const known = <T extends string>(vocabulary: readonly T[], values: readonly string[] = []): T[] => [...new Set(values.filter((v): v is T => (vocabulary as readonly string[]).includes(v)))];
const slugs = (values: readonly string[] = []) => [...new Set(values.map((v) => slug.safeParse(v)).flatMap((parsed) => (parsed.success ? [parsed.data] : [])))];

function toInjury(row: InjuryRow): Injury {
  return {
    ...row,
    areas: known(BODY_AREAS, JSON.parse(row.areas)),
    side: row.side as Injury["side"],
    status: row.status as InjuryStatus,
    severity: row.severity as Injury["severity"],
    avoid_patterns: known(MOVEMENT_PATTERNS, JSON.parse(row.avoid_patterns)),
    avoid_exercises: JSON.parse(row.avoid_exercises),
  };
}

const issuesText = (issues: { path: PropertyKey[]; message: string }[]) => issues.map((issue) => `${issue.path.join(".") || "injury"}: ${issue.message}`).join("; ");

function save(sql: SqlStorage, injury: Injury): void {
  sql.exec(
    `INSERT INTO injuries (id, title, areas, side, status, severity, cause, started_on, healed_on, avoid_patterns, avoid_exercises, rehab, notes, created_at, updated_at)
     VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
     ON CONFLICT (id) DO UPDATE SET title = excluded.title, areas = excluded.areas, side = excluded.side, status = excluded.status, severity = excluded.severity,
       cause = excluded.cause, started_on = excluded.started_on, healed_on = excluded.healed_on, avoid_patterns = excluded.avoid_patterns,
       avoid_exercises = excluded.avoid_exercises, rehab = excluded.rehab, notes = excluded.notes, updated_at = excluded.updated_at`,
    injury.id,
    injury.title,
    JSON.stringify(injury.areas),
    injury.side,
    injury.status,
    injury.severity,
    injury.cause,
    injury.started_on,
    injury.healed_on,
    JSON.stringify(injury.avoid_patterns),
    JSON.stringify(injury.avoid_exercises),
    injury.rehab,
    injury.notes,
    injury.created_at,
    injury.updated_at,
  );
  indexDocument(sql, injuryDocument(injury));
}

/** Only an injury we watched heal gets today's date. One logged as already healed keeps the date given, or none. */
function healedOn(status: InjuryStatus, given: string | null | undefined, before: Pick<Injury, "status" | "healed_on"> | null, now: Date): string | null {
  if (status !== "healed") return null;
  if (given) return given;
  if (!before) return null;
  return before.status === "healed" ? before.healed_on : londonDate(now);
}

export function logInjury(sql: SqlStorage, input: InjuryInput, now: Date): Injury {
  const at = now.toISOString();
  const status = input.status ?? "active";
  const injury: Injury = {
    id: newId("in"),
    title: input.title.trim(),
    areas: known(BODY_AREAS, input.areas),
    side: input.side ?? "none",
    status,
    severity: input.severity ?? "moderate",
    cause: input.cause?.trim() ?? "",
    started_on: input.started_on ?? null,
    healed_on: healedOn(status, input.healed_on, null, now),
    avoid_patterns: known(MOVEMENT_PATTERNS, input.avoid_patterns),
    avoid_exercises: slugs(input.avoid_exercises),
    rehab: input.rehab?.trim() ?? "",
    notes: input.notes?.trim() ?? "",
    created_at: at,
    updated_at: at,
  };
  save(sql, injury);
  return injury;
}

export function updateInjury(sql: SqlStorage, input: UpdateInjuryInput, now: Date): Injury | CoachError {
  const parsed = updateInjuryInput.safeParse(input);
  if (!parsed.success) return coachError("invalid_input", issuesText(parsed.error.issues));
  const { injury_id, ...fields } = parsed.data;
  const changes = Object.fromEntries(Object.entries(fields).filter(([, value]) => value !== undefined)) as Partial<InjuryInput>;
  if (!Object.keys(changes).length) return coachError("nothing_to_change", "Send at least one field to change.");
  const current = getInjury(sql, injury_id);
  if (!current) return coachError("injury_not_found", `No injury ${injury_id}.`);

  const status = changes.status ?? current.status;
  const injury: Injury = {
    ...current,
    ...changes,
    areas: changes.areas ? known(BODY_AREAS, changes.areas) : current.areas,
    avoid_patterns: changes.avoid_patterns ? known(MOVEMENT_PATTERNS, changes.avoid_patterns) : current.avoid_patterns,
    avoid_exercises: changes.avoid_exercises ? slugs(changes.avoid_exercises) : current.avoid_exercises,
    started_on: changes.started_on ?? current.started_on,
    healed_on: healedOn(status, changes.healed_on, current, now),
    status,
    updated_at: now.toISOString(),
  };
  save(sql, injury);
  return injury;
}

export function getInjury(sql: SqlStorage, id: string): Injury | null {
  const row = sql.exec<InjuryRow>("SELECT * FROM injuries WHERE id = ?", id).toArray()[0];
  return row ? toInjury(row) : null;
}

/** Injuries with the given statuses, or all of them, the most recent first. */
export function listInjuries(sql: SqlStorage, statuses: readonly InjuryStatus[] = INJURY_STATUSES): Injury[] {
  if (!statuses.length) return [];
  const marks = statuses.map(() => "?").join(", ");
  return sql
    .exec<InjuryRow>(`SELECT * FROM injuries WHERE status IN (${marks}) ORDER BY started_on IS NULL, started_on DESC, created_at DESC`, ...statuses)
    .toArray()
    .map(toInjury);
}

const SIDE_TEXT = { left: "left side", right: "right side", both: "both sides", none: "" } as const;
const readable = (values: readonly string[]) => values.map((v) => v.replaceAll("_", " ")).join(", ");

/** One injury as the coach reads it: what it is and where, how it stands, then what caused it, what to avoid and the rehab. */
export function renderInjury(injury: Injury): string {
  const where = [readable(injury.areas), SIDE_TEXT[injury.side]].filter(Boolean).join(", ");
  const since = injury.started_on ? `, since ${injury.started_on}` : "";
  const healed = injury.healed_on ? `, healed ${injury.healed_on}` : "";
  const lines = [
    `${injury.id}: "${injury.title}" (${where}). ${capitalise(injury.status)}, ${injury.severity}${since}${healed}.`,
    injury.cause ? `  Cause: ${injury.cause}` : "",
    injury.avoid_patterns.length ? `  Avoid patterns: ${injury.avoid_patterns.join(", ")}` : "",
    injury.avoid_exercises.length ? `  Avoid exercises: ${injury.avoid_exercises.join(", ")}` : "",
    injury.rehab ? `  Rehab: ${injury.rehab}` : "",
    injury.notes ? `  Notes: ${injury.notes}` : "",
  ];
  return lines.filter(Boolean).join("\n");
}

/** A healed injury in one line, for the brief. */
export function renderHealedInjury(injury: Injury): string {
  const cause = injury.cause ? `, cause: ${injury.cause}` : "";
  return `- "${injury.title}" (${readable(injury.areas)}), healed${injury.healed_on ? ` ${injury.healed_on}` : ""}${cause}`;
}

/** Every field, labelled, for recall to search. */
function injuryText(injury: Injury): string {
  const fields: [string, string][] = [
    ["Areas", injury.areas.join(", ")],
    ["Side", injury.side],
    ["Status", injury.status],
    ["Severity", injury.severity],
    ["Started", injury.started_on ?? ""],
    ["Healed", injury.healed_on ?? ""],
    ["Cause", injury.cause],
    ["Avoid patterns", injury.avoid_patterns.join(", ")],
    ["Avoid exercises", injury.avoid_exercises.join(", ")],
    ["Rehab", injury.rehab],
    ["Notes", injury.notes],
  ];
  return fields.filter(([, value]) => value).map(([label, value]) => `${label}: ${value}`).join("\n");
}

export const injuryDocument = (injury: Injury): RecallDocument => ({ source: "injury", key: injury.id, ref: `injury ${injury.id}: ${injury.title}`, text: injuryText(injury) });

const capitalise = (text: string) => text.charAt(0).toUpperCase() + text.slice(1);
