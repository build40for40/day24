import type { RecallHit } from "../contract";
import { trainingDocuments } from "../training";
import { injuryDocument, listInjuries } from "./injuries";
import { noteDocuments } from "./vault";

/** One searchable thing: a note, injury, program, week or workout. `key` is the row it was built from, so a write can replace it. */
export interface RecallDocument {
  source: RecallHit["source"];
  key: string;
  ref: string;
  text: string;
}

/** Everything recall searches. Each source builds its own documents, and the full-text index stores the same ones as they're written. */
export function allDocuments(sql: SqlStorage): RecallDocument[] {
  return [...noteDocuments(sql), ...listInjuries(sql).map(injuryDocument), ...trainingDocuments(sql)];
}
