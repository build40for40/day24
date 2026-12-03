import { NOTE_KINDS, type NoteKind, type NoteSummary, type NoteVersion, type NoteView } from "../contract";
import type { RecallDocument } from "./documents";
import { indexDocument, syncDocument } from "./recall-fts";
import { linkKind, parseWikilinks } from "./wikilinks";

export const USER_MD = "USER.md";
export const MEMORY_MD = "MEMORY.md";
/** The heading in USER.md that `remember` and reflection write under. The person's own text sits outside it. */
export const LEARNED = "Learned";
/** The heading in MEMORY.md that reflection writes under. */
export const LESSONS = "Lessons";
export const MAX_VERSIONS_PER_NOTE = 50;
export const MEMORY_START = "# Memory\n";

export type JsonValue = string | number | boolean | null | JsonValue[] | { [key: string]: JsonValue };
export type Frontmatter = { [key: string]: JsonValue };

interface FileRow extends Record<string, SqlStorageValue> {
  path: string;
  kind: string;
  frontmatter: string;
  body: string;
  updated_at: string;
}

export interface VaultFile {
  kind: NoteKind;
  frontmatter: Frontmatter;
  body: string;
  updated_at: string;
}

const fileRow = (sql: SqlStorage, path: string) => sql.exec<FileRow>("SELECT path, kind, frontmatter, body, updated_at FROM files WHERE path = ?", path).toArray()[0];

export function readFile(sql: SqlStorage, path: string): VaultFile | null {
  const row = fileRow(sql, path);
  return row ? { kind: row.kind as NoteKind, frontmatter: JSON.parse(row.frontmatter), body: row.body, updated_at: row.updated_at } : null;
}

/** Saves a note and keeps the version with who wrote it, leaving both untouched when nothing changed. */
export function writeFile(sql: SqlStorage, path: string, kind: NoteKind, frontmatter: Frontmatter, body: string, now: string, actor: string): void {
  const meta = JSON.stringify(frontmatter);
  const current = fileRow(sql, path);
  if (current && current.kind === kind && current.frontmatter === meta && current.body === body) return;
  sql.exec(
    `INSERT INTO files (path, kind, frontmatter, body, updated_at) VALUES (?, ?, ?, ?, ?)
     ON CONFLICT (path) DO UPDATE SET kind = excluded.kind, frontmatter = excluded.frontmatter, body = excluded.body, updated_at = excluded.updated_at`,
    path,
    kind,
    meta,
    body,
    now,
  );
  indexDocument(sql, noteDocument(path, body));
  sql.exec("INSERT INTO file_versions (path, operation, kind, frontmatter, body, actor, at) VALUES (?, ?, ?, ?, ?, ?, ?)", path, current ? "modified" : "created", kind, meta, body, actor, now);
  sql.exec("DELETE FROM file_versions WHERE path = ? AND id NOT IN (SELECT id FROM file_versions WHERE path = ? ORDER BY id DESC LIMIT ?)", path, path, MAX_VERSIONS_PER_NOTE);
}

/** Removes a note, keeping its last content as a version so it can be put back. */
export function deleteFile(sql: SqlStorage, path: string, now: string, actor: string): void {
  const current = fileRow(sql, path);
  if (!current) return;
  sql.exec("DELETE FROM files WHERE path = ?", path);
  syncDocument(sql, "note", path, null);
  sql.exec("INSERT INTO file_versions (path, operation, kind, frontmatter, body, actor, at) VALUES (?, 'deleted', ?, ?, ?, ?, ?)", path, current.kind, current.frontmatter, current.body, actor, now);
}

/** Moves a note to a free path, taking its version history with it so every version stays restorable under the new path. False when there's nothing to move or the path is taken. */
export function moveFile(sql: SqlStorage, from: string, to: string, now: string, actor: string): boolean {
  const current = fileRow(sql, from);
  if (!current || fileRow(sql, to)) return false;
  sql.exec("UPDATE file_versions SET path = ? WHERE path = ?", to, from);
  sql.exec("DELETE FROM files WHERE path = ?", from);
  syncDocument(sql, "note", from, null);
  writeFile(sql, to, current.kind as NoteKind, JSON.parse(current.frontmatter), current.body, now, actor);
  return true;
}

/** Rewrites the list under `## heading`, adding the section at the end when it's missing and dropping it when it ends up empty. */
export function editSection(body: string, heading: string, edit: (lines: string[]) => string[]): string {
  const lines = body.replace(/\s+$/, "").split("\n");
  const start = lines.indexOf(`## ${heading}`);
  const end = start === -1 ? lines.length : nextHeading(lines, start + 1);
  const current = start === -1 ? [] : lines.slice(start + 1, end).filter((l) => l.trim());
  const next = edit(current);
  const before = (start === -1 ? lines : lines.slice(0, start)).join("\n").replace(/\s+$/, "");
  const after = lines.slice(end).join("\n").replace(/\s+$/, "");
  const section = next.length ? `## ${heading}\n\n${next.join("\n")}` : "";
  const joined = [before, section, after].filter(Boolean).join("\n\n");
  return joined ? `${joined}\n` : "";
}

function nextHeading(lines: string[], from: number): number {
  for (let i = from; i < lines.length; i++) if (/^#{1,2} /.test(lines[i])) return i;
  return lines.length;
}

export function sectionLines(body: string, heading: string): string[] {
  let found: string[] = [];
  editSection(body, heading, (lines) => (found = lines));
  return found;
}

/** Swaps one session's lines for new ones, leaving every other line alone. */
export const replaceSessionLines = (key: string, lines: string[]) => (current: string[]) => [...current.filter((l) => !l.includes(key)), ...lines];

/** Adds the lines that aren't there yet. */
export const addLines = (lines: string[]) => (current: string[]) => [...new Set([...current, ...lines])];

/** A learned line without its bullet or the tag that says where it came from. */
export function entryText(line: string): string {
  return line
    .replace(/^- /, "")
    .replace(/ \(\[\[[^\]]*\]\]\)$/, "")
    .replace(/ \(remembered \d{4}-\d{2}-\d{2}\)$/, "");
}

const hasLearned = (body: string) => body.split("\n").includes(`## ${LEARNED}`);
const withoutLearned = (body: string) => (hasLearned(body) ? editSection(body, LEARNED, () => []) : body);

/** Splits USER.md's body into the person's own text and what was learned, as plain lines. */
export function splitLearned(body: string): { about: string; learned: string[] } {
  return { about: withoutLearned(body), learned: sectionLines(body, LEARNED).map(entryText) };
}

/** Replaces the person's own text in USER.md's body, keeping the learned section as it is, at the end. */
export function replaceAbout(body: string, about: string): string {
  const learned = sectionLines(body, LEARNED);
  const free = withoutLearned(about);
  return learned.length ? editSection(free, LEARNED, () => learned) : free;
}

/** The first heading of a note, or its path when it has none. */
export function noteTitle(path: string, body: string): string {
  return body.match(/^# (.+)$/m)?.[1].trim() ?? path;
}

/** Throws away the links table and reads it back from every note's [[wikilinks]], so it can never drift from the notes. */
export function rebuildLinks(sql: SqlStorage): void {
  sql.exec("DELETE FROM links");
  for (const { path, body } of sql.exec<FileRow>("SELECT path, body FROM files ORDER BY path").toArray()) {
    for (const dst of parseWikilinks(body)) {
      if (dst !== path) sql.exec("INSERT OR IGNORE INTO links (src, dst, kind) VALUES (?, ?, ?)", path, dst, linkKind(dst));
    }
  }
}

const noteSummary = (row: FileRow): NoteSummary => ({ path: row.path, kind: row.kind as NoteKind, title: noteTitle(row.path, row.body), updated_at: row.updated_at });

/** Every note, newest first, or only the notes of the given kinds. */
export function listNotes(sql: SqlStorage, kinds: readonly NoteKind[] = NOTE_KINDS): NoteSummary[] {
  if (!kinds.length) return [];
  const marks = kinds.map(() => "?").join(", ");
  return sql.exec<FileRow>(`SELECT path, kind, frontmatter, body, updated_at FROM files WHERE kind IN (${marks}) ORDER BY updated_at DESC, path`, ...kinds).toArray().map(noteSummary);
}

export function getNote(sql: SqlStorage, path: string): NoteView | null {
  const row = fileRow(sql, path);
  if (!row) return null;
  const linkedFrom = sql.exec<{ src: string }>("SELECT DISTINCT src FROM links WHERE dst = ? ORDER BY src", path).toArray();
  return { ...noteSummary(row), frontmatter: JSON.parse(row.frontmatter), body: row.body, linked_from: linkedFrom.map((l) => l.src) };
}

/** Every kept version of a note, newest first. */
export function versionsOf(sql: SqlStorage, path: string): NoteVersion[] {
  return sql.exec<NoteVersion & Record<string, SqlStorageValue>>("SELECT id, path, operation, actor, at FROM file_versions WHERE path = ? ORDER BY id DESC", path).toArray();
}

/** Puts a note back to how one of its versions left it, as a new version. Returns the note's path, or null when there's no such version. */
export function restoreVersion(sql: SqlStorage, id: number, now: string): string | null {
  const version = sql.exec<FileRow>("SELECT path, kind, frontmatter, body FROM file_versions WHERE id = ? AND operation != 'deleted'", id).toArray()[0];
  if (!version) return null;
  writeFile(sql, version.path, version.kind as NoteKind, JSON.parse(version.frontmatter), version.body, now, `restore:${id}`);
  rebuildLinks(sql);
  return version.path;
}

export const noteDocument = (path: string, body: string): RecallDocument => ({ source: "note", key: path, ref: path, text: body });

export function noteDocuments(sql: SqlStorage): RecallDocument[] {
  return sql.exec<FileRow>("SELECT path, body FROM files ORDER BY path").toArray().map((row) => noteDocument(row.path, row.body));
}

export function sessionNotePath(date: string, workoutId: string): string {
  return `sessions/${date}-${workoutId}.md`;
}
