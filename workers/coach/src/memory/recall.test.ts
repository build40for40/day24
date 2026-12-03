import { runInDurableObject } from "cloudflare:test";
import { describe, expect, it } from "vitest";
import type { UserCoach } from "../coach";
import { coachFor, fakeInjury, fakeUser, withSql } from "../testing";
import { logInjury } from "./injuries";
import { remember, seedUserMd } from "./profile";
import { recall, renderRecall } from "./recall";
import { writeFile } from "./vault";

const NOW = new Date("2026-12-03T14:05:00Z");
const T = NOW.toISOString();

const workouts = [
  { path: "workout wk_fake000001, 2026-12-01 Fake lower body", body: "Feedback: knee felt sore on the fake lunges." },
  { path: "workout wk_fake000002, 2026-12-02 Fake serve practice", body: "Feedback: shoulder fine, serve felt sharp." },
];

describe("recall", () => {
  it("searches vault notes, injuries and workouts, best match first", async () => {
    const hits = await withSql((sql) => {
      seedUserMd(sql, T);
      remember(sql, "Fake Alice's knee goes after long tennis matches", NOW);
      writeFile(sql, "sessions/2026-12-01-wk_fake000001.md", "session", {}, "# Fake lower body\n\nThe knee was sore after lunges.\n", T, "session:wk_fake000001");
      logInjury(sql, fakeInjury({ title: "Fake left knee", cause: "Fake lunges on a fake court." }), NOW);
      return recall(sql, "knee sore lunges", workouts);
    });
    expect(hits.map((h) => [h.source, h.ref])).toEqual([
      ["note", "sessions/2026-12-01-wk_fake000001.md"],
      ["workout", "workout wk_fake000001, 2026-12-01 Fake lower body"],
      ["injury", expect.stringMatching(/^injury in_[a-z0-9]{10}: Fake left knee$/)],
      ["note", "USER.md"],
    ]);
    expect(hits[2].text).toContain("Cause: Fake lunges on a fake court.");
  });

  it("returns at most six hits, each cut at 1,000 characters", async () => {
    const many = Array.from({ length: 8 }, (_, i) => ({ path: `workout wk_fake00000${i}, 2026-11-2${i} Fake run`, body: `Fake run ${"x".repeat(1_200)}` }));
    const hits = await withSql((sql) => recall(sql, "fake run", many));
    expect(hits).toHaveLength(6);
    expect(hits[0].text).toBe(`Fake run ${"x".repeat(1_000 - "Fake run ".length)}\n[cut short]`);
  });

  it("finds nothing for words that aren't there or a query with no real words", async () => {
    const result = await withSql((sql) => {
      seedUserMd(sql, T);
      remember(sql, "Plays fake tennis", NOW);
      return { missing: recall(sql, "submarine", workouts), short: recall(sql, "a ?? to", workouts) };
    });
    expect(result).toEqual({ missing: [], short: [] });
  });

  it("never finds another person's memory", async () => {
    await runInDurableObject(coachFor(fakeUser()), (coach: UserCoach) => {
      coach.init();
      remember(coach.sql, "Fake Alice hates burpees", NOW);
      logInjury(coach.sql, fakeInjury({ title: "Fake Alice knee" }), NOW);
    });
    const hits = await runInDurableObject(coachFor(fakeUser()), (coach: UserCoach) => {
      coach.init();
      return recall(coach.sql, "Alice burpees knee", []);
    });
    expect(hits).toEqual([]);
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
