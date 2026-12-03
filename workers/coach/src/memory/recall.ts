import type { RecallHit } from "../contract";
import { deleteSetting, getSetting, saveSetting } from "../settings";
import { allDocuments } from "./documents";
import { ftsStrategy, replaceIndex } from "./recall-fts";
import type { RecallScope, RecallStrategy } from "./recall-strategy";
import { wordsStrategy } from "./recall-words";

export const MAX_RECALL_HITS = 6;
const MAX_HIT_CHARS = 1_000;
const CUT = "[cut short]";
/** The settings key for a person's own strategy. */
export const RECALL_STRATEGY = "recall_strategy";
export const DEFAULT_RECALL_STRATEGY = "fts";

export const RECALL_STRATEGIES: ReadonlyMap<string, RecallStrategy> = new Map([
  ["fts", ftsStrategy],
  ["words", wordsStrategy],
]);

/** The person's own strategy, else the Worker's RECALL_STRATEGY, else fts. A name that isn't registered is skipped. */
export function resolveRecallStrategy(sql: SqlStorage, configured?: string): string {
  return [getSetting(sql, RECALL_STRATEGY), configured].find((name) => name && RECALL_STRATEGIES.has(name)) ?? DEFAULT_RECALL_STRATEGY;
}

/** Sets this person's strategy, or with null goes back to the Worker's. */
export function setRecallStrategy(sql: SqlStorage, name: string | null): void {
  if (name === null) deleteSetting(sql, RECALL_STRATEGY);
  else saveSetting(sql, RECALL_STRATEGY, name);
}

export function rebuildRecallIndex(sql: SqlStorage): void {
  replaceIndex(sql, allDocuments(sql));
}

/** Up to 1,000 characters around `at`, or from the start, marking each end that was cut. */
export function cut(text: string, at = 0): string {
  const trimmed = text.trim();
  if (trimmed.length <= MAX_HIT_CHARS) return trimmed;
  const match = Math.max(0, at - (text.length - text.trimStart().length));
  const from = Math.min(Math.max(0, match - MAX_HIT_CHARS / 2), trimmed.length - MAX_HIT_CHARS);
  const to = from + MAX_HIT_CHARS;
  return [from > 0 && CUT, trimmed.slice(from, to), to < trimmed.length && CUT].filter(Boolean).join("\n");
}

/** The notes, injuries, programs, weeks and workouts that best match the query, best first, by the strategy this person resolves to. A scope keeps it to some notes. */
export async function recall(sql: SqlStorage, query: string, configured?: string, scope?: RecallScope): Promise<RecallHit[]> {
  const strategy = RECALL_STRATEGIES.get(resolveRecallStrategy(sql, configured))!;
  const hits = await strategy.search(sql, query, MAX_RECALL_HITS, scope);
  return hits.slice(0, MAX_RECALL_HITS).map(({ source, ref, text, at }) => ({ source, ref, text: cut(text, at) }));
}

export function renderRecall(hits: RecallHit[]): string {
  if (!hits.length) return "Nothing in their memory matches that.";
  return hits.map(({ ref, text }) => `## ${ref}\n${text}`).join("\n\n");
}
