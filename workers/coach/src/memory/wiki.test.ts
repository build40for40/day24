import { describe, expect, it } from "vitest";
import { isCoachError, MAX_PAGE_CHARS } from "../contract";
import { withSql } from "../testing";
import { readFile, versionsOf, writeFile } from "./vault";
import {
  appendLog,
  checkWiki,
  editPage,
  INDEX_MD,
  listPages,
  LOG_MD,
  MAX_LOG_ENTRIES,
  MAX_WIKI_PAGES,
  movePage,
  pageSummary,
  readPage,
  removePage,
  renderCheck,
  renderPageList,
  SCHEMA_MD,
  seedWiki,
  WIKI_ACTOR,
  wikiBrief,
  writePage,
} from "./wiki";

const NOW = new Date("2026-12-03T14:05:00Z");
const T = NOW.toISOString();
const SERVE = "# Fake serve\n\nFake toss drifts left under pressure.\n\nSee [[wiki/body/fake-shoulder]].\n";
const indexed = (sql: SqlStorage, key: string) => sql.exec("SELECT key FROM recall_index WHERE source = 'note' AND key = ?", key).toArray().length;

describe("seedWiki", () => {
  it("starts every person with a schema, an index and a log, once, with nothing to tidy", async () => {
    const result = await withSql((sql) => {
      seedWiki(sql, NOW);
      return { pages: listPages(sql).map((p) => p.path), versions: versionsOf(sql, SCHEMA_MD).length, log: readFile(sql, LOG_MD)!.body, check: checkWiki(sql) };
    });
    expect(result.pages).toEqual([SCHEMA_MD, INDEX_MD, LOG_MD]);
    expect(result.versions).toBe(1);
    expect(result.log).toMatch(/\n\n## \[\d{4}-\d{2}-\d{2}\] reorganise \| Started the wiki with the default schema\.\n$/);
    expect(result.check).toEqual({ pages: 3, orphans: [], unindexed: [], broken_links: [] });
  });
});

describe("writePage and editPage", () => {
  it("only writes pages under wiki/, and never the log", async () => {
    const refused = await withSql((sql) =>
      ["USER.md", "MEMORY.md", "sessions/2026-12-03-wk_fake000001.md", "wiki/../USER.md", "/wiki/fake.md", "wiki/fake.txt", "wiki/.fake.md", `wiki/${"x".repeat(120)}.md`, LOG_MD].map(
        (path) => (writePage(sql, path, "# Fake\n", T, WIKI_ACTOR) as { error?: string }).error,
      ),
    );
    expect(refused).toEqual([...Array(8).fill("invalid_input"), "page_protected"]);
  });

  it("creates and replaces a page as versions by the wiki actor, and keeps it searchable", async () => {
    const result = await withSql((sql) => {
      const first = writePage(sql, "wiki/tennis/fake-serve.md", SERVE, T, WIKI_ACTOR);
      const second = writePage(sql, "wiki/tennis/fake-serve.md", `${SERVE}More.  \n\n`, T, WIKI_ACTOR);
      return { first, second, page: readPage(sql, "wiki/tennis/fake-serve.md"), versions: versionsOf(sql, "wiki/tennis/fake-serve.md").map((v) => [v.operation, v.actor]), indexed: indexed(sql, "wiki/tennis/fake-serve.md") };
    });
    expect(result.first).toEqual({ path: "wiki/tennis/fake-serve.md", created: true });
    expect(result.second).toEqual({ path: "wiki/tennis/fake-serve.md", created: false });
    expect(result.page).toMatchObject({ title: "Fake serve", summary: "Fake toss drifts left under pressure.", body: `${SERVE}More.\n`, links: ["wiki/body/fake-shoulder.md"] });
    expect(result.versions).toEqual([["modified", WIKI_ACTOR], ["created", WIKI_ACTOR]]);
    expect(result.indexed).toBe(1);
  });

  it("caps a page's size and the number of pages", async () => {
    const result = await withSql((sql) => {
      const big = writePage(sql, "wiki/fake-big.md", "x".repeat(MAX_PAGE_CHARS + 1), T, WIKI_ACTOR);
      for (let i = listPages(sql).length; i < MAX_WIKI_PAGES; i++) sql.exec("INSERT INTO files (path, kind, body, updated_at) VALUES (?, 'wiki', '# Fake', ?)", `wiki/fake-${i}.md`, T);
      return { big, full: writePage(sql, "wiki/fake-one-more.md", "# Fake\n", T, WIKI_ACTOR), replace: writePage(sql, "wiki/fake-5.md", "# Fake five\n", T, WIKI_ACTOR) };
    });
    expect(result.big).toMatchObject({ error: "invalid_input" });
    expect(result.full).toMatchObject({ error: "wiki_full" });
    expect(result.replace).toEqual({ path: "wiki/fake-5.md", created: false });
  });

  it("swaps one exact piece of text, which must be on the page once", async () => {
    const result = await withSql((sql) => {
      writePage(sql, "wiki/fake.md", "# Fake\n\nToss left. Toss left. Feet $1.\n", T, WIKI_ACTOR);
      return {
        missing: editPage(sql, { path: "wiki/fake.md", find: "Toss right", replace: "x" }, T, WIKI_ACTOR),
        twice: editPage(sql, { path: "wiki/fake.md", find: "Toss left", replace: "x" }, T, WIKI_ACTOR),
        once: editPage(sql, { path: "wiki/fake.md", find: "Feet $1.", replace: "Feet $& set." }, T, WIKI_ACTOR),
        nowhere: editPage(sql, { path: "wiki/nowhere.md", find: "x", replace: "y" }, T, WIKI_ACTOR),
        body: readFile(sql, "wiki/fake.md")!.body,
      };
    });
    expect(result.missing).toMatchObject({ error: "invalid_input", message: expect.stringContaining("isn't on wiki/fake.md") });
    expect(result.twice).toMatchObject({ error: "invalid_input", message: expect.stringContaining("2 times") });
    expect(result.once).toEqual({ path: "wiki/fake.md" });
    expect(result.nowhere).toMatchObject({ error: "page_not_found" });
    expect(result.body).toBe("# Fake\n\nToss left. Toss left. Feet $& set.\n");
  });
});

describe("movePage", () => {
  it("takes the page's history along and points every wiki link at the new path, keeping labels and headings", async () => {
    const result = await withSql((sql) => {
      writePage(sql, "wiki/fake-serve.md", SERVE, T, WIKI_ACTOR);
      writePage(sql, "wiki/fake-serve.md", `${SERVE}Second.\n`, T, WIKI_ACTOR);
      writePage(sql, "wiki/fake-plan.md", "# Fake plan\n\nWork on [[wiki/fake-serve|the serve]] and [[wiki/fake-serve.md#Toss]].\n", T, WIKI_ACTOR);
      const moved = movePage(sql, "wiki/fake-serve.md", "wiki/tennis/fake-serve.md", T, WIKI_ACTOR);
      return {
        moved,
        plan: readFile(sql, "wiki/fake-plan.md")!.body,
        old: readFile(sql, "wiki/fake-serve.md"),
        history: versionsOf(sql, "wiki/tennis/fake-serve.md").map((v) => v.operation),
        oldHistory: versionsOf(sql, "wiki/fake-serve.md"),
        indexed: [indexed(sql, "wiki/fake-serve.md"), indexed(sql, "wiki/tennis/fake-serve.md")],
        linkedFrom: (readPage(sql, "wiki/tennis/fake-serve.md") as { linked_from: string[] }).linked_from,
      };
    });
    expect(result.moved).toEqual({ from: "wiki/fake-serve.md", to: "wiki/tennis/fake-serve.md", relinked: ["wiki/fake-plan.md"] });
    expect(result.plan).toBe("# Fake plan\n\nWork on [[wiki/tennis/fake-serve|the serve]] and [[wiki/tennis/fake-serve#Toss]].\n");
    expect(result.old).toBeNull();
    expect(result.history).toEqual(["created", "modified", "created"]);
    expect(result.oldHistory).toEqual([]);
    expect(result.indexed).toEqual([0, 1]);
    expect(result.linkedFrom).toEqual(["wiki/fake-plan.md"]);
  });

  it("refuses to move the schema, index or log, onto a page that exists, or out of the wiki", async () => {
    const result = await withSql((sql) => {
      writePage(sql, "wiki/fake-a.md", "# A\n", T, WIKI_ACTOR);
      writePage(sql, "wiki/fake-b.md", "# B\n", T, WIKI_ACTOR);
      const error = (from: string, to: string) => (movePage(sql, from, to, T, WIKI_ACTOR) as { error?: string }).error;
      return [error(SCHEMA_MD, "wiki/fake-schema.md"), error(INDEX_MD, "wiki/fake-index.md"), error(LOG_MD, "wiki/fake-log.md"), error("wiki/fake-a.md", "wiki/fake-b.md"), error("wiki/fake-a.md", "USER.md"), error("wiki/fake-c.md", "wiki/fake-d.md")];
    });
    expect(result).toEqual(["page_protected", "page_protected", "page_protected", "page_exists", "invalid_input", "page_not_found"]);
  });
});

describe("removePage", () => {
  it("keeps the last text as a version, says who still links to it and clears it from search", async () => {
    const result = await withSql((sql) => {
      writePage(sql, "wiki/fake-old.md", "# Fake old\n", T, WIKI_ACTOR);
      writePage(sql, "wiki/fake-plan.md", "# Fake plan\n\nSee [[wiki/fake-old]].\n", T, WIKI_ACTOR);
      return {
        removed: removePage(sql, "wiki/fake-old.md", T, WIKI_ACTOR),
        versions: versionsOf(sql, "wiki/fake-old.md").map((v) => v.operation),
        indexed: indexed(sql, "wiki/fake-old.md"),
        protectedPages: [SCHEMA_MD, INDEX_MD, LOG_MD].map((path) => (removePage(sql, path, T, WIKI_ACTOR) as { error?: string }).error),
      };
    });
    expect(result.removed).toEqual({ path: "wiki/fake-old.md", linked_from: ["wiki/fake-plan.md"] });
    expect(result.versions).toEqual(["deleted", "created"]);
    expect(result.indexed).toBe(0);
    expect(result.protectedPages).toEqual(["page_protected", "page_protected", "page_protected"]);
  });
});

describe("appendLog", () => {
  it("adds one prefixed line at the end, on one line, and keeps only the newest entries", async () => {
    const result = await withSql((sql) => {
      const { line } = appendLog(sql, "ingest", "Fake serve notes\ninto [[wiki/tennis/fake-serve]]", NOW, WIKI_ACTOR);
      const first = readFile(sql, LOG_MD)!.body;
      for (let i = 0; i < MAX_LOG_ENTRIES; i++) appendLog(sql, "lint", `Fake tidy ${i}`, NOW, WIKI_ACTOR);
      const lines = readFile(sql, LOG_MD)!.body.trimEnd().split("\n");
      return { line, first, head: lines.slice(0, 3), entries: lines.filter((l) => l.startsWith("## [")) };
    });
    expect(result.line).toBe("## [2026-12-03] ingest | Fake serve notes into [[wiki/tennis/fake-serve]]");
    expect(result.first.endsWith(`reorganise | Started the wiki with the default schema.\n${result.line}\n`)).toBe(true);
    expect(result.head[0]).toBe("# Wiki log");
    expect(result.entries).toHaveLength(MAX_LOG_ENTRIES);
    expect(result.entries.at(-1)).toBe(`## [2026-12-03] lint | Fake tidy ${MAX_LOG_ENTRIES - 1}`);
  });
});

describe("checkWiki and wikiBrief", () => {
  it("finds pages missing from the index, links to nothing and pages only the index links to", async () => {
    const result = await withSql((sql) => {
      writePage(sql, "wiki/fake-a.md", "# A\n\nSee [[wiki/fake-b]] and [[wiki/fake-gone]] and [[USER]].\n", T, WIKI_ACTOR);
      writePage(sql, "wiki/fake-b.md", "# B\n", T, WIKI_ACTOR);
      writePage(sql, INDEX_MD, `${readFile(sql, INDEX_MD)!.body}- [[wiki/fake-a]]: A.\n- [[wiki/fake-missing]]: gone.\n`, T, WIKI_ACTOR);
      return { check: checkWiki(sql), brief: wikiBrief(sql) };
    });
    expect(result.check).toEqual({
      pages: 5,
      orphans: ["wiki/fake-a.md"],
      unindexed: ["wiki/fake-b.md"],
      broken_links: [
        { page: "wiki/fake-a.md", target: "wiki/fake-gone.md" },
        { page: INDEX_MD, target: "wiki/fake-missing.md" },
      ],
    });
    expect(renderCheck(result.check)).toBe(
      "Needs tidying: not in the index: wiki/fake-b.md; broken links: wiki/fake-a.md to wiki/fake-gone.md, wiki/index.md to wiki/fake-missing.md; linked from nowhere but the index: wiki/fake-a.md.",
    );
    expect(result.brief).toContain("#### Wiki schema");
    expect(result.brief).not.toMatch(/^#{1,3} /m);
    expect(result.brief.endsWith(renderCheck(result.check))).toBe(true);
  });
});

describe("readPage, listPages and their rendering", () => {
  it("reads any note, lists by prefix and says when a folder is empty", async () => {
    const result = await withSql((sql) => {
      writeFile(sql, "sessions/2026-12-03-wk_fake000001.md", "session", {}, "# Fake legs\n\nWent well.\n", T, "session:wk_fake000001");
      writePage(sql, "wiki/tennis/fake-serve.md", SERVE, T, WIKI_ACTOR);
      return { session: readPage(sql, "sessions/2026-12-03-wk_fake000001.md"), missing: readPage(sql, "wiki/nowhere.md"), tennis: listPages(sql, "wiki/tennis/"), none: listPages(sql, "wiki/fake-empty/") };
    });
    expect(isCoachError(result.session)).toBe(false);
    expect(result.session).toMatchObject({ title: "Fake legs", summary: "Went well." });
    expect(result.missing).toMatchObject({ error: "page_not_found" });
    expect(renderPageList("wiki/tennis/", result.tennis)).toBe("- wiki/tennis/fake-serve.md: Fake serve. Fake toss drifts left under pressure.");
    expect(renderPageList("wiki/fake-empty/", result.none)).toBe("No pages under wiki/fake-empty/.");
  });

  it("summarises a page by its first line of text, cut short", () => {
    expect(pageSummary("---\n# Title\n\n## Part\n\nFirst line.\nSecond.")).toBe("First line.");
    expect(pageSummary("# Only a title")).toBe("");
    expect(pageSummary(`# T\n\n${"x".repeat(200)}`)).toBe(`${"x".repeat(157)}...`);
  });
});
