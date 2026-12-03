import { runInDurableObject } from "cloudflare:test";
import { describe, expect, it } from "vitest";
import type { UserCoach } from "../coach";
import { coachFor, fakeInjury, fakeUser, withSql } from "../testing";
import { logWorkout } from "../training";
import { logInjury } from "./injuries";
import { remember, seedUserMd } from "./profile";
import { cut, DEFAULT_RECALL_STRATEGY, recall, renderRecall, resolveRecallStrategy, setRecallStrategy } from "./recall";
import { writeFile } from "./vault";

const NOW = new Date("2026-12-03T14:05:00Z");
const T = NOW.toISOString();

describe("resolveRecallStrategy", () => {
  it("takes the person's own choice, then the Worker's, then fts, skipping names it doesn't know", async () => {
    const result = await withSql((sql) => {
      const none = resolveRecallStrategy(sql);
      const worker = resolveRecallStrategy(sql, "words");
      const unknownWorker = resolveRecallStrategy(sql, "fake-strategy");
      setRecallStrategy(sql, "fts");
      const own = resolveRecallStrategy(sql, "words");
      setRecallStrategy(sql, "fake-strategy");
      const unknownOwn = resolveRecallStrategy(sql, "words");
      setRecallStrategy(sql, null);
      return { none, worker, unknownWorker, own, unknownOwn, cleared: resolveRecallStrategy(sql) };
    });
    expect(DEFAULT_RECALL_STRATEGY).toBe("fts");
    expect(result).toEqual({ none: "fts", worker: "words", unknownWorker: "fts", own: "fts", unknownOwn: "words", cleared: "fts" });
  });
});

describe("recall", () => {
  it("searches with the strategy the person resolves to, returning hits without scores", async () => {
    const result = await withSql(async (sql) => {
      writeFile(sql, "MEMORY.md", "memory", {}, "Fake squats felt heavy.", T, "fake");
      const fts = await recall(sql, "squatting");
      setRecallStrategy(sql, "words");
      return { fts, words: await recall(sql, "squatting") };
    });
    expect(result).toEqual({ fts: [{ source: "note", ref: "MEMORY.md", text: "Fake squats felt heavy." }], words: [] });
  });

  it("finds notes, injuries and workouts by default", async () => {
    const hits = await withSql((sql) => {
      seedUserMd(sql, T);
      remember(sql, "Fake Alice's knee goes after long tennis matches", NOW);
      logInjury(sql, fakeInjury({ title: "Fake left knee", cause: "Fake lunges on a fake court." }), NOW);
      logWorkout(sql, { kind: "gym", title: "Fake lower body", date: "2026-12-01", feedback: "Fake knee twinge." }, NOW);
      return recall(sql, "knee");
    });
    expect(hits.map((h) => h.source).sort()).toEqual(["injury", "note", "workout"]);
    expect(hits.find((h) => h.source === "injury")!.text).toContain("Cause: Fake lunges on a fake court.");
  });

  it("returns at most six hits, each cut at 1,000 characters around the match", async () => {
    const hits = await withSql((sql) => {
      for (let i = 0; i < 8; i++) writeFile(sql, `sessions/fake-${i}.md`, "session", {}, `${"x ".repeat(1_000)}Fake run ${"y ".repeat(1_000)}`, T, "fake");
      return recall(sql, "run");
    });
    expect(hits).toHaveLength(6);
    expect(hits[0].text).toMatch(/^\[cut short\]\n[xy ]+Fake run [xy ]+\n\[cut short\]$/);
    expect(hits[0].text.indexOf("Fake run")).toBeGreaterThan(400);
  });

  it("finds nothing for words that aren't there or a query with no real words", async () => {
    const result = await withSql(async (sql) => {
      seedUserMd(sql, T);
      remember(sql, "Plays fake tennis", NOW);
      return { missing: await recall(sql, "submarine"), short: await recall(sql, "a ?? to") };
    });
    expect(result).toEqual({ missing: [], short: [] });
  });

  it("keeps to the notes under a prefix when given a scope, with either strategy", async () => {
    const result = await withSql(async (sql) => {
      remember(sql, "Fake serve toss drifts", NOW);
      writeFile(sql, "wiki/tennis/fake-serve.md", "wiki", {}, "# Fake serve\n\nFake toss drifts left.\n", T, "wiki");
      const fts = await recall(sql, "toss", undefined, { prefix: "wiki/" });
      setRecallStrategy(sql, "words");
      return { fts, words: await recall(sql, "toss", undefined, { prefix: "wiki/" }), everything: await recall(sql, "toss") };
    });
    expect(result.fts.map((h) => h.ref)).toEqual(["wiki/tennis/fake-serve.md"]);
    expect(result.words.map((h) => h.ref)).toEqual(["wiki/tennis/fake-serve.md"]);
    expect(result.everything.map((h) => h.ref).sort()).toEqual(["USER.md", "wiki/tennis/fake-serve.md"]);
  });

  it("never finds another person's memory", async () => {
    await runInDurableObject(coachFor(fakeUser()), (coach: UserCoach) => {
      coach.init();
      remember(coach.sql, "Fake Alice hates burpees", NOW);
      logInjury(coach.sql, fakeInjury({ title: "Fake Alice knee" }), NOW);
    });
    const hits = await runInDurableObject(coachFor(fakeUser()), (coach: UserCoach) => {
      coach.init();
      return recall(coach.sql, "Alice burpees knee");
    });
    expect(hits).toEqual([]);
  });
});

describe("cut", () => {
  it("keeps short text, cuts from the start without a match and centres on one later on", () => {
    const long = `${"a".repeat(1_500)}MATCH${"b".repeat(1_500)}`;
    expect(cut("  Fake short  ")).toBe("Fake short");
    expect(cut(long)).toBe(`${"a".repeat(1_000)}\n[cut short]`);
    expect(cut(long, 1_500)).toBe(`[cut short]\n${"a".repeat(500)}MATCH${"b".repeat(495)}\n[cut short]`);
    expect(cut(long, 2_990)).toBe(`[cut short]\n${long.slice(-1_000)}`);
  });
});

describe("renderRecall", () => {
  it("shows each hit under its ref, or says there's nothing", () => {
    expect(renderRecall([{ source: "note", ref: "USER.md", text: "## Learned\n\n- Fake fact" }, { source: "workout", ref: "workout wk_fake000001, 2026-12-01 Fake", text: "Fake feedback." }])).toBe(
      "## USER.md\n## Learned\n\n- Fake fact\n\n## workout wk_fake000001, 2026-12-01 Fake\nFake feedback.",
    );
    expect(renderRecall([])).toBe("Nothing in their memory matches that.");
  });
});
