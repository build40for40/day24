import { describe, expect, it } from "vitest";
import { withSql } from "../testing";
import type { RecallDocument } from "./documents";
import { ftsStrategy, indexDocument, matchExpression, replaceIndex, syncDocument } from "./recall-fts";

const note = (key: string, text: string): RecallDocument => ({ source: "note", key, ref: key, text });
const keys = (sql: SqlStorage) => sql.exec<{ key: string }>("SELECT key FROM recall_index ORDER BY key").toArray().map((row) => row.key);

describe("syncDocument and replaceIndex", () => {
  it("replaces a row's document, removes it with null and can swap the whole index", async () => {
    const result = await withSql((sql) => {
      replaceIndex(sql, []);
      indexDocument(sql, note("fake-a.md", "Fake squats"));
      indexDocument(sql, note("fake-a.md", "Fake lunges"));
      indexDocument(sql, note("fake-b.md", "Fake rows"));
      const afterWrites = { keys: keys(sql), squats: ftsStrategy.search(sql, "squats", 6).length, lunges: ftsStrategy.search(sql, "lunges", 6).length };
      syncDocument(sql, "note", "fake-b.md", null);
      const afterDelete = keys(sql);
      replaceIndex(sql, [note("fake-c.md", "Fake presses")]);
      return { afterWrites, afterDelete, afterReplace: keys(sql) };
    });
    expect(result).toEqual({ afterWrites: { keys: ["fake-a.md", "fake-b.md"], squats: 0, lunges: 1 }, afterDelete: ["fake-a.md"], afterReplace: ["fake-c.md"] });
  });
});

describe("ftsStrategy", () => {
  it("finds stemmed and accented forms of a word", async () => {
    const refs = await withSql((sql) => {
      replaceIndex(sql, [note("fake-squat.md", "Fake squatting felt heavy."), note("fake-cafe.md", "Fake recovery at the café.")]);
      return ["squat", "squats", "cafe"].map((query) => ftsStrategy.search(sql, query, 6).map((hit) => hit.ref));
    });
    expect(refs).toEqual([["fake-squat.md"], ["fake-squat.md"], ["fake-cafe.md"]]);
  });

  it("needs only one of the words, ranks a match in the ref above one in the text and says where the text matched", async () => {
    const hits = await withSql((sql) => {
      replaceIndex(sql, [note("fake-body.md", "Some fake words first, then the serve."), { source: "workout", key: "wk_fake000001", ref: "workout wk_fake000001, Fake serve", text: "Fake drills." }]);
      return ftsStrategy.search(sql, "serve submarine", 6);
    });
    expect(hits.map((hit) => [hit.ref, hit.at])).toEqual([
      ["workout wk_fake000001, Fake serve", undefined],
      ["fake-body.md", "Some fake words first, then the ".length],
    ]);
    expect(hits[0].score).toBeGreaterThan(hits[1].score);
  });

  it("reads anything typed as plain words, never as FTS5 syntax", async () => {
    const results = await withSql((sql) => {
      replaceIndex(sql, [note("fake.md", "Fake knee and fake title notes")]);
      return ['"', "AND (", 'knee" OR "x', "NEAR(knee", "title:knee*", "-knee ^and", "a ?? to"].map((query) => ftsStrategy.search(sql, query, 6).length);
    });
    expect(results).toEqual([0, 1, 1, 1, 1, 1, 0]);
    expect(matchExpression(["knee", 'fake"quote'])).toBe('"knee" OR "fake""quote"');
  });

  it("returns at most the limit asked for", async () => {
    const count = await withSql((sql) => {
      replaceIndex(sql, Array.from({ length: 9 }, (_, i) => note(`fake-${i}.md`, "Fake run")));
      return ftsStrategy.search(sql, "run", 8).length;
    });
    expect(count).toBe(8);
  });
});
