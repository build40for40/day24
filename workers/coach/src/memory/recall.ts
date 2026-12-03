import type { Injury, RecallHit, SearchableNote } from "../contract";
import { listInjuries } from "./injuries";

export const MAX_RECALL_HITS = 6;
const MAX_HIT_CHARS = 1_000;
const MAX_QUERY_WORDS = 8;
const SOURCE_ORDER: RecallHit["source"][] = ["note", "injury", "workout"];

const words = (text: string) => [...new Set(text.toLowerCase().match(/[\p{L}\p{N}]{3,}/gu) ?? [])];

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

const workoutRef = (path: string) => (path.startsWith("workout ") ? path : `workout ${path}`);

function cut(text: string): string {
  const trimmed = text.trim();
  return trimmed.length > MAX_HIT_CHARS ? `${trimmed.slice(0, MAX_HIT_CHARS)}\n[cut short]` : trimmed;
}

/** The notes, injuries and workouts that mention the most words of the query, best first. Plain word matching: one person's memory is small. */
export function recall(sql: SqlStorage, query: string, workouts: SearchableNote[]): RecallHit[] {
  const wanted = words(query).slice(0, MAX_QUERY_WORDS);
  if (!wanted.length) return [];
  const notes = sql.exec<{ path: string; body: string }>("SELECT path, body FROM files ORDER BY path").toArray();
  const candidates: RecallHit[] = [
    ...notes.map((note): RecallHit => ({ source: "note", ref: note.path, text: note.body })),
    ...listInjuries(sql).map((injury): RecallHit => ({ source: "injury", ref: `injury ${injury.id}: ${injury.title}`, text: injuryText(injury) })),
    ...workouts.map((workout): RecallHit => ({ source: "workout", ref: workoutRef(workout.path), text: workout.body })),
  ];
  return candidates
    .map((hit) => {
      const haystack = `${hit.ref}\n${hit.text}`.toLowerCase();
      return { hit, score: wanted.filter((word) => haystack.includes(word)).length };
    })
    .filter(({ score }) => score > 0)
    .sort((a, b) => b.score - a.score || SOURCE_ORDER.indexOf(a.hit.source) - SOURCE_ORDER.indexOf(b.hit.source) || a.hit.ref.localeCompare(b.hit.ref))
    .slice(0, MAX_RECALL_HITS)
    .map(({ hit }) => ({ ...hit, text: cut(hit.text) }));
}

export function renderRecall(hits: RecallHit[]): string {
  if (!hits.length) return "Nothing in their memory matches that.";
  return hits.map(({ ref, text }) => `## ${ref}\n${text}`).join("\n\n");
}
