import { describe, expect, it } from "vitest";
import { isCoachError } from "../contract";
import { fakeInjury, withSql } from "../testing";
import { planWeek } from "../training";
import { allDocuments } from "./documents";
import { logInjury } from "./injuries";

const NOW = new Date("2026-12-03T14:05:00Z");

describe("allDocuments", () => {
  it("covers notes, injuries, the program, a week with a focus and workouts with notes, item notes included", async () => {
    const docs = await withSql((sql) => {
      logInjury(sql, fakeInjury(), NOW);
      const planned = planWeek(
        sql,
        {
          program_title: "Fake comeback block",
          program_goal: "Fake goal: serve without a sore elbow",
          focus: "Fake focus on legs",
          workouts: [
            { date: "2026-12-01", kind: "gym", title: "Fake lower body", items: [{ exercise_slug: "back-squat", sets: 3, reps: 5, note: "Fake pause at the bottom" }] },
            { date: "2026-12-02", kind: "mobility", title: "Fake quiet mobility" },
          ],
        },
        [],
        NOW,
      );
      if (isCoachError(planned)) throw new Error(planned.message);
      return allDocuments(sql);
    });
    expect(docs.map((doc) => [doc.source, doc.ref])).toEqual([
      ["note", "USER.md"],
      ["note", "wiki/SCHEMA.md"],
      ["note", "wiki/index.md"],
      ["note", "wiki/log.md"],
      ["injury", expect.stringMatching(/^injury in_[a-z0-9]{10}: Fake left knee$/)],
      ["program", expect.stringMatching(/^program pg_[a-z0-9]{10}: Fake comeback block$/)],
      ["week", "week of 2026-11-30"],
      ["workout", expect.stringMatching(/^workout wk_[a-z0-9]{10}, 2026-12-01 Fake lower body$/)],
    ]);
    expect(docs[5].text).toBe("Goal: Fake goal: serve without a sore elbow\nStarted: 2026-11-30");
    expect(docs[6].text).toBe("Focus: Fake focus on legs");
    expect(docs[7].text).toMatch(/^Fake lower body\n.+: Fake pause at the bottom$/);
  });
});
