import { coachError, isCoachError, MAX_PAGE_CHARS, MAX_PATH_CHARS, WIKI_PATH, type CoachError, type EditPageInput, type PageSummary, type WikiCheck, type WikiLogKind, type WikiPage } from "../contract";
import { londonDate } from "../time";
import { deleteFile, moveFile, noteTitle, readFile, rebuildLinks, writeFile } from "./vault";
import { parseWikilinks, rewriteLinks } from "./wikilinks";

export const WIKI_PREFIX = "wiki/";
export const SCHEMA_MD = "wiki/SCHEMA.md";
export const INDEX_MD = "wiki/index.md";
export const LOG_MD = "wiki/log.md";
export const MAX_WIKI_PAGES = 200;
export const MAX_LOG_ENTRIES = 300;
/** Who wrote a wiki change in file_versions: the coach through execute, or the lint pass on the alarm. */
export const WIKI_ACTOR = "wiki";
export const LINT_ACTOR = "lint";

const MAX_SUMMARY_CHARS = 160;
const BRIEF_SCHEMA_CHARS = 4_000;
const BRIEF_INDEX_CHARS = 6_000;
const SHOWN_PER_PROBLEM = 5;
const LOG_ENTRY = /^## \[\d{4}-\d{2}-\d{2}\] /;
/** Pages that hold examples or history rather than knowledge, so their links don't count as a page being linked or broken. */
const NOT_KNOWLEDGE = new Set([SCHEMA_MD, LOG_MD]);

export const SCHEMA_SEED = `# Wiki schema

How this wiki is laid out. It's yours: reshape it when a better structure appears, then update this page and log the change as reorganise.

## Three layers

- **Records:** the profile, injuries, plans and logged sets live in the coach's tables, and session notes in sessions/. Read them and link to them, but change them only through their own coach.* methods. Planning checks the injuries table, so an injury always goes there first.
- **The wiki:** every page under wiki/. What you understand about this person, kept up to date as pages.
- **This page:** the conventions below.

## Folders

- wiki/person/: who they are as an athlete: history, motivation, schedule, likes and dislikes.
- wiki/tennis/: their game: strokes, tactics, match notes, what they're working on.
- wiki/training/: how they respond to training: loads, volume, recovery, exercises that suit them or don't.
- wiki/body/: how old and current injuries behave over time: what sets them off, what helps, how rehab is going.
- wiki/coaching/: how to coach them: tone, how hard to push, what keeps them going.
- wiki/answers/: answers worth keeping, like a comparison or the reasoning behind a block.

Make a new folder when a topic doesn't fit, and add it here.

## Pages

- Names are lowercase with hyphens, like wiki/tennis/serve.md.
- Start with \`# Title\`, then one line saying what the page covers. Lists show that line.
- One page per topic, not per conversation. Update a page before starting a new one.
- Link related pages with [[wiki/tennis/serve]], and the session a claim came from with [[sessions/2026-12-03-wk_abc123defg]].
- Date anything that changes, like "Dec 2026: second serve at 70% pace".
- When something new contradicts a page, rewrite the claim and say what changed and when.

## Special pages

- wiki/index.md: every page with its one line, by folder. Update it whenever a page is added, moved or removed.
- wiki/log.md: one line per change, added with coach.appendLog. It's never rewritten.
`;

export const INDEX_SEED = `# Wiki index

Every page with its one line, by folder. Read this first, then open the pages you need.

## Wiki

- [[wiki/SCHEMA]]: how the wiki is laid out.
- [[wiki/log]]: what changed and when, one line each.
`;

const LOG_START = "# Wiki log\n\nWhat changed in the wiki, oldest first, one line each. Only coach.appendLog adds to it.\n";

export const logLine = (now: Date, kind: WikiLogKind, text: string) => `## [${londonDate(now)}] ${kind} | ${text.replace(/\s+/g, " ").trim()}`;

/** Writes the schema, index and log a person's wiki starts from, leaving any that exist alone. */
export function seedWiki(sql: SqlStorage, now: Date): void {
  const at = now.toISOString();
  if (!readFile(sql, SCHEMA_MD)) writeFile(sql, SCHEMA_MD, "wiki", {}, SCHEMA_SEED, at, "seed");
  if (!readFile(sql, INDEX_MD)) writeFile(sql, INDEX_MD, "wiki", {}, INDEX_SEED, at, "seed");
  if (!readFile(sql, LOG_MD)) writeFile(sql, LOG_MD, "wiki", {}, `${LOG_START}\n${logLine(now, "reorganise", "Started the wiki with the default schema.")}\n`, at, "seed");
  rebuildLinks(sql);
}

/** The first line of text after the title, cut short for lists. */
export function pageSummary(body: string): string {
  const line = body
    .split("\n")
    .map((l) => l.trim())
    .find((l) => l && !l.startsWith("#") && l !== "---");
  if (!line) return "";
  return line.length > MAX_SUMMARY_CHARS ? `${line.slice(0, MAX_SUMMARY_CHARS - 3).trimEnd()}...` : line;
}

type Change = "write" | "move" | "remove";

/** Only pages under wiki/ can change. The log only grows, and the schema and index stay where they are. */
function guard(path: string, change: Change): CoachError | null {
  if (path.length > MAX_PATH_CHARS || !WIKI_PATH.test(path)) {
    return coachError(
      "invalid_input",
      `${path} isn't a wiki page. Only pages under wiki/ can change, named like wiki/tennis/serve.md. USER.md, MEMORY.md and sessions/ are kept by the coach itself.`,
    );
  }
  if (path === LOG_MD) return coachError("page_protected", `${LOG_MD} only grows: add a line with coach.appendLog.`);
  if (change !== "write" && (path === SCHEMA_MD || path === INDEX_MD)) return coachError("page_protected", `${path} stays where it is: rewrite it instead.`);
  return null;
}

const notFound = (path: string) => coachError("page_not_found", `No page at ${path}. List pages with read_wiki or coach.listPages.`);

const tidyBody = (body: string) => `${body.replace(/\s+$/, "")}\n`;

const linkedFrom = (sql: SqlStorage, path: string) => sql.exec<{ src: string }>("SELECT DISTINCT src FROM links WHERE dst = ? ORDER BY src", path).toArray().map((row) => row.src);

const summaryOf = (path: string, body: string, updated_at: string): PageSummary => ({ path, title: noteTitle(path, body), summary: pageSummary(body), updated_at });

/** Any note, wiki page or not, so the coach can read the session notes it files from. */
export function readPage(sql: SqlStorage, path: string): WikiPage | CoachError {
  const file = readFile(sql, path);
  if (!file) return notFound(path);
  return { ...summaryOf(path, file.body, file.updated_at), body: file.body, links: parseWikilinks(file.body), linked_from: linkedFrom(sql, path) };
}

interface PageRow extends Record<string, SqlStorageValue> {
  path: string;
  body: string;
  updated_at: string;
}

const notesUnder = (sql: SqlStorage, prefix: string) =>
  sql.exec<PageRow>("SELECT path, body, updated_at FROM files WHERE substr(path, 1, length(?)) = ? ORDER BY path", prefix, prefix).toArray();

/** Every wiki page with its body, by path. */
export const wikiPages = (sql: SqlStorage): PageRow[] => notesUnder(sql, WIKI_PREFIX);

/** The notes whose path starts with `prefix`, by path, each with its title and first line. */
export function listPages(sql: SqlStorage, prefix = WIKI_PREFIX): PageSummary[] {
  return notesUnder(sql, prefix).map((row) => summaryOf(row.path, row.body, row.updated_at));
}

const pageCount = (sql: SqlStorage) => sql.exec<{ n: number }>("SELECT COUNT(*) AS n FROM files WHERE kind = 'wiki'").one().n;

function save(sql: SqlStorage, path: string, body: string, now: string, actor: string): { path: string; created: boolean } | CoachError {
  const tidy = tidyBody(body);
  if (tidy.length > MAX_PAGE_CHARS) return coachError("invalid_input", `${path} would be ${tidy.length} characters, over ${MAX_PAGE_CHARS}. Split it into linked pages.`);
  const created = !readFile(sql, path);
  if (created && pageCount(sql) >= MAX_WIKI_PAGES) return coachError("wiki_full", `The wiki has ${MAX_WIKI_PAGES} pages, the most it holds. Merge or remove some first.`);
  writeFile(sql, path, "wiki", {}, tidy, now, actor);
  rebuildLinks(sql);
  return { path, created };
}

/** Creates a page or replaces one, as a new version. */
export function writePage(sql: SqlStorage, path: string, body: string, now: string, actor: string): { path: string; created: boolean } | CoachError {
  return guard(path, "write") ?? save(sql, path, body, now, actor);
}

/** Replaces one exact piece of a page's text, which must appear on it once. */
export function editPage(sql: SqlStorage, { path, find, replace }: EditPageInput, now: string, actor: string): { path: string } | CoachError {
  const refused = guard(path, "write");
  if (refused) return refused;
  const file = readFile(sql, path);
  if (!file) return notFound(path);
  const times = file.body.split(find).length - 1;
  if (times === 0) return coachError("invalid_input", `That text isn't on ${path}. Read the page and copy the text exactly.`);
  if (times > 1) return coachError("invalid_input", `That text is on ${path} ${times} times. Include more of the text around it so it's there once.`);
  const saved = save(sql, path, file.body.replace(find, () => replace), now, actor);
  return isCoachError(saved) ? saved : { path };
}

/** Moves a page and points every wiki link to it at the new path. Returns the pages whose links changed. */
export function movePage(sql: SqlStorage, from: string, to: string, now: string, actor: string): { from: string; to: string; relinked: string[] } | CoachError {
  const refused = guard(from, "move") ?? guard(to, "write");
  if (refused) return refused;
  if (from === to) return coachError("invalid_input", "That's where it already is.");
  if (!readFile(sql, from)) return notFound(from);
  if (readFile(sql, to)) return coachError("page_exists", `There's already a page at ${to}. Merge the two with coach.writePage, then remove one.`);
  moveFile(sql, from, to, now, actor);
  const relinked: string[] = [];
  for (const page of wikiPages(sql)) {
    const body = rewriteLinks(page.body, from, to);
    if (body === page.body) continue;
    writeFile(sql, page.path, "wiki", {}, body, now, actor);
    relinked.push(page.path);
  }
  rebuildLinks(sql);
  return { from, to, relinked };
}

/** Removes a page, keeping its last text as a version. Returns the wiki pages that still link to it. */
export function removePage(sql: SqlStorage, path: string, now: string, actor: string): { path: string; linked_from: string[] } | CoachError {
  const refused = guard(path, "remove");
  if (refused) return refused;
  if (!readFile(sql, path)) return notFound(path);
  deleteFile(sql, path, now, actor);
  rebuildLinks(sql);
  return { path, linked_from: linkedFrom(sql, path).filter((src) => !NOT_KNOWLEDGE.has(src)) };
}

/** Adds one line to the end of the log, keeping the newest entries once it's long. */
export function appendLog(sql: SqlStorage, kind: WikiLogKind, text: string, now: Date, actor: string): { line: string } {
  const line = logLine(now, kind, text);
  const lines = (readFile(sql, LOG_MD)?.body ?? LOG_START).replace(/\s+$/, "").split("\n");
  const first = lines.findIndex((l) => LOG_ENTRY.test(l));
  const head = first === -1 ? lines : lines.slice(0, first);
  const entries = [...(first === -1 ? [] : lines.slice(first).filter((l) => LOG_ENTRY.test(l))), line].slice(-MAX_LOG_ENTRIES);
  writeFile(sql, LOG_MD, "wiki", {}, `${[...head, ...(head.at(-1) === "" ? [] : [""]), ...entries].join("\n")}\n`, now.toISOString(), actor);
  rebuildLinks(sql);
  return { line };
}

/** What a tidy-up should look at: pages only the index or log link to, pages missing from the index, and links to nothing. */
export function checkWiki(sql: SqlStorage): WikiCheck {
  const pages = wikiPages(sql);
  const exists = new Set(sql.exec<{ path: string }>("SELECT path FROM files").toArray().map((row) => row.path));
  const linked = new Set<string>();
  const broken: WikiCheck["broken_links"] = [];
  for (const page of pages) {
    if (NOT_KNOWLEDGE.has(page.path)) continue;
    for (const target of parseWikilinks(page.body)) {
      if (!exists.has(target)) broken.push({ page: page.path, target });
      else if (target !== page.path && page.path !== INDEX_MD) linked.add(target);
    }
  }
  const indexed = new Set(parseWikilinks(readFile(sql, INDEX_MD)?.body ?? ""));
  const special = new Set([INDEX_MD, ...NOT_KNOWLEDGE]);
  return {
    pages: pages.length,
    orphans: pages.filter((p) => !special.has(p.path) && !linked.has(p.path)).map((p) => p.path),
    unindexed: pages.filter((p) => p.path !== INDEX_MD && !indexed.has(p.path)).map((p) => p.path),
    broken_links: broken,
  };
}

const some = (paths: string[]) => `${paths.slice(0, SHOWN_PER_PROBLEM).join(", ")}${paths.length > SHOWN_PER_PROBLEM ? ", ..." : ""}`;

/** One line naming what needs tidying, or "" when nothing does. */
export function renderCheck({ orphans, unindexed, broken_links }: WikiCheck): string {
  const problems = [
    unindexed.length ? `not in the index: ${some(unindexed)}` : "",
    broken_links.length ? `broken links: ${some(broken_links.map(({ page, target }) => `${page} to ${target}`))}` : "",
    orphans.length ? `linked from nowhere but the index: ${some(orphans)}` : "",
  ].filter(Boolean);
  return problems.length ? `Needs tidying: ${problems.join("; ")}.` : "";
}

const cutAt = (text: string, max: number) => (text.length > max ? `${text.slice(0, max)}\n[cut short]` : text);

/** Headings pushed below the brief's own, so a page's `#` never reads as a new part of the brief. */
const demote = (body: string) => body.replace(/^(#{1,3}) /gm, "###$1 ");

/** The schema and the index, so every conversation starts knowing how the wiki is laid out and what's in it. */
export function wikiBrief(sql: SqlStorage): string {
  const schema = readFile(sql, SCHEMA_MD)?.body.trim() ?? "";
  const index = readFile(sql, INDEX_MD)?.body.trim() ?? "";
  return [
    `How it's laid out (${SCHEMA_MD}):\n\n${schema ? demote(cutAt(schema, BRIEF_SCHEMA_CHARS)) : "Missing."}`,
    `What's in it (${INDEX_MD}):\n\n${index ? demote(cutAt(index, BRIEF_INDEX_CHARS)) : "Missing."}`,
    renderCheck(checkWiki(sql)),
  ]
    .filter(Boolean)
    .join("\n\n");
}

export function renderPage(page: WikiPage): string {
  const meta = [`${page.path}, updated ${londonDate(page.updated_at)}`, page.linked_from.length ? `Linked from: ${page.linked_from.join(", ")}` : ""].filter(Boolean).join("\n");
  return `${meta}\n\n${page.body.trimEnd()}`;
}

export function renderPageList(prefix: string, pages: PageSummary[]): string {
  if (!pages.length) return `No pages under ${prefix}.`;
  return pages.map(({ path, title, summary }) => `- ${path}: ${title}${summary ? `. ${summary}` : ""}`).join("\n");
}
