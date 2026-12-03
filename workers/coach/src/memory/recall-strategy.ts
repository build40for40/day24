import type { RecallHit } from "../contract";

const MAX_QUERY_TERMS = 8;

/** A hit with how well it matched, higher is better. `source` and `ref` name it, so two strategies' lists can be merged. `at` is where the match starts in `text`, when known. */
export interface ScoredHit extends RecallHit {
  score: number;
  at?: number;
}

/** One way of searching a person's memory. A sync strategy runs all its SQL before `recall` first awaits, so it reads one consistent state. */
export interface RecallStrategy {
  /** The best `limit` hits, best first. `limit` can be more than recall returns, for a strategy that merges others. */
  search(sql: SqlStorage, query: string, limit: number): ScoredHit[] | Promise<ScoredHit[]>;
}

/** The query's distinct words of 3+ letters or digits, lowercased, at most 8. */
export const queryTerms = (query: string): string[] => [...new Set(query.toLowerCase().match(/[\p{L}\p{N}]{3,}/gu) ?? [])].slice(0, MAX_QUERY_TERMS);
