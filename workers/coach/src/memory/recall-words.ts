import type { RecallHit } from "../contract";
import { allDocuments } from "./documents";
import { inScope, queryTerms, type RecallScope, type RecallStrategy, type ScoredHit } from "./recall-strategy";

const SOURCE_ORDER: RecallHit["source"][] = ["note", "injury", "program", "week", "workout"];

/** Scores each document by how many query words appear anywhere in it. Needs no index, only the tables. */
export const wordsStrategy = {
  search(sql: SqlStorage, query: string, limit: number, scope?: RecallScope): ScoredHit[] {
    const wanted = queryTerms(query);
    if (!wanted.length) return [];
    return allDocuments(sql)
      .filter(({ source, key }) => inScope(scope, source, key))
      .map(({ source, ref, text }): ScoredHit => {
        const haystack = `${ref}\n${text}`.toLowerCase();
        return { source, ref, text, score: wanted.filter((word) => haystack.includes(word)).length };
      })
      .filter(({ score }) => score > 0)
      .sort((a, b) => b.score - a.score || SOURCE_ORDER.indexOf(a.source) - SOURCE_ORDER.indexOf(b.source) || a.ref.localeCompare(b.ref))
      .slice(0, limit);
  },
} satisfies RecallStrategy;
