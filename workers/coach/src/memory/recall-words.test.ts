import { describe, expect, it } from "vitest";
import { fakeInjury, withSql } from "../testing";
import { logWorkout } from "../training";
import { logInjury } from "./injuries";
import { remember, seedUserMd } from "./profile";
import { wordsStrategy } from "./recall-words";
import { writeFile } from "./vault";

const NOW = new Date("2026-12-03T14:05:00Z");
const T = NOW.toISOString();

describe("wordsStrategy", () => {
  it("scores by how many query words appear anywhere, then notes, injuries and workouts in that order", async () => {
    const hits = await withSql((sql) => {
      seedUserMd(sql, T);
      remember(sql, "Fake Alice's knee goes after long tennis matches", NOW);
      writeFile(sql, "sessions/2026-12-01-wk_fake000001.md", "session", {}, "# Fake lower body\n\nThe knee was sore after lunges.\n", T, "session:wk_fake000001");
      logInjury(sql, fakeInjury({ title: "Fake left knee", cause: "Fake lunges on a fake court." }), NOW);
      logWorkout(sql, { kind: "gym", title: "Fake lower body", date: "2026-12-01", feedback: "Knee felt sore on the fake lunges." }, NOW);
      return wordsStrategy.search(sql, "knee sore lunges", 6);
    });
    expect(hits.map((h) => [h.source, h.ref, h.score])).toEqual([
      ["note", "sessions/2026-12-01-wk_fake000001.md", 3],
      ["workout", expect.stringMatching(/^workout wk_[a-z0-9]{10}, 2026-12-01 Fake lower body$/), 3],
      ["injury", expect.stringMatching(/^injury in_[a-z0-9]{10}: Fake left knee$/), 2],
      ["note", "USER.md", 1],
    ]);
  });

  it("matches inside longer words but never stems", async () => {
    const result = await withSql((sql) => {
      writeFile(sql, "MEMORY.md", "memory", {}, "Fake kneeling work went well.", T, "fake");
      return { inside: wordsStrategy.search(sql, "knee", 6).length, stemmed: wordsStrategy.search(sql, "kneels", 6).length };
    });
    expect(result).toEqual({ inside: 1, stemmed: 0 });
  });
});
