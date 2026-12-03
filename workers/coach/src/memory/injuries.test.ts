import { describe, expect, it } from "vitest";
import { isCoachError, type Injury, type InjuryInput, type UpdateInjuryInput } from "../contract";
import { fakeInjury, withSql } from "../testing";
import { getInjury, listInjuries, logInjury, renderHealedInjury, renderInjury, updateInjury } from "./injuries";

const NOW = new Date("2026-12-03T14:05:00Z");
const LATER = new Date("2026-12-10T09:00:00Z");

const ok = (result: Injury | ReturnType<typeof updateInjury>): Injury => {
  if (isCoachError(result)) throw new Error(result.message);
  return result;
};

describe("logInjury", () => {
  it("saves an injury with the defaults and reads it back", async () => {
    const result = await withSql((sql) => {
      const injury = logInjury(sql, { title: "Fake tennis elbow", areas: ["elbow"] }, NOW);
      return { injury, read: getInjury(sql, injury.id) };
    });
    expect(result.injury).toMatchObject({ title: "Fake tennis elbow", areas: ["elbow"], side: "none", status: "active", severity: "moderate", cause: "", started_on: null, healed_on: null, avoid_patterns: [], avoid_exercises: [], rehab: "", notes: "" });
    expect(result.injury.id).toMatch(/^in_[a-z0-9]{10}$/);
    expect(result.injury.created_at).toBe(NOW.toISOString());
    expect(result.read).toEqual(result.injury);
  });

  it("keeps only avoid lists and areas from the contract's vocabularies, without repeats", async () => {
    const injury = await withSql((sql) =>
      logInjury(sql, { ...fakeInjury(), areas: ["knee", "knee", "spleen"], avoid_patterns: ["jump", "jump", "cartwheel"], avoid_exercises: ["Back-Squat", "back-squat", "not a slug!"] } as unknown as InjuryInput, NOW),
    );
    expect(injury.areas).toEqual(["knee"]);
    expect(injury.avoid_patterns).toEqual(["jump"]);
    expect(injury.avoid_exercises).toEqual(["back-squat"]);
  });

  it("leaves a past injury logged as healed undated unless a date is given, even when it's changed later", async () => {
    const result = await withSql((sql) => {
      const undated = logInjury(sql, fakeInjury({ status: "healed" }), NOW);
      const dated = logInjury(sql, fakeInjury({ status: "healed", healed_on: "2019-06-01" }), NOW);
      return { undated, dated, edited: ok(updateInjury(sql, { injury_id: undated.id, cause: "Fake serving too much" }, LATER)) };
    });
    expect(result.undated.healed_on).toBeNull();
    expect(result.dated.healed_on).toBe("2019-06-01");
    expect(result.edited.healed_on).toBeNull();
    expect(renderHealedInjury(result.edited)).toBe('- "Fake left knee" (knee), healed, cause: Fake serving too much');
  });
});

describe("updateInjury", () => {
  it("changes only the fields sent and moves it through recovering to healed", async () => {
    const result = await withSql((sql) => {
      const { id } = logInjury(sql, fakeInjury({ started_on: "2026-11-01" }), NOW);
      const recovering = ok(updateInjury(sql, { injury_id: id, status: "recovering", severity: "mild", rehab: "Fake rehab" }, NOW));
      const healed = ok(updateInjury(sql, { injury_id: id, status: "healed" }, LATER));
      const back = ok(updateInjury(sql, { injury_id: id, status: "active" }, LATER));
      return { recovering, healed, back };
    });
    expect(result.recovering).toMatchObject({ status: "recovering", severity: "mild", rehab: "Fake rehab", title: "Fake left knee", side: "left", started_on: "2026-11-01", healed_on: null });
    expect(result.healed).toMatchObject({ status: "healed", healed_on: "2026-12-10", updated_at: LATER.toISOString() });
    expect(result.back).toMatchObject({ status: "active", healed_on: null });
  });

  it("validates the avoid lists against the vocabularies", async () => {
    const result = await withSql((sql) => {
      const { id } = logInjury(sql, fakeInjury(), NOW);
      return updateInjury(sql, { injury_id: id, avoid_patterns: ["cartwheel"] } as unknown as UpdateInjuryInput, NOW);
    });
    expect(result).toMatchObject({ error: "invalid_input" });
  });

  it("says when there's nothing to change or no such injury", async () => {
    const result = await withSql((sql) => {
      const { id } = logInjury(sql, fakeInjury(), NOW);
      return { nothing: updateInjury(sql, { injury_id: id }, NOW), missing: updateInjury(sql, { injury_id: "in_fake000000", status: "healed" }, NOW) };
    });
    expect(result.nothing).toMatchObject({ error: "nothing_to_change" });
    expect(result.missing).toMatchObject({ error: "injury_not_found" });
  });

  it("keeps the injury's recall document up to date", async () => {
    const indexed = await withSql((sql) => {
      const { id } = logInjury(sql, fakeInjury(), NOW);
      ok(updateInjury(sql, { injury_id: id, title: "Fake right knee", rehab: "Fake wall sits" }, NOW));
      return sql.exec<{ key: string; ref: string; text: string }>("SELECT key, ref, text FROM recall_index WHERE source = 'injury'").toArray();
    });
    expect(indexed).toEqual([{ key: expect.stringMatching(/^in_/), ref: `injury ${indexed[0].key}: Fake right knee`, text: expect.stringContaining("Rehab: Fake wall sits") }]);
  });
});

describe("listInjuries", () => {
  it("filters by status, newest start first", async () => {
    const result = await withSql((sql) => {
      logInjury(sql, fakeInjury({ title: "Fake old shoulder", areas: ["shoulder"], status: "healed", started_on: "2025-03-01" }), NOW);
      logInjury(sql, fakeInjury({ title: "Fake knee", started_on: "2026-11-20" }), NOW);
      logInjury(sql, fakeInjury({ title: "Fake wrist", areas: ["wrist_hand"], status: "recovering", started_on: "2026-11-25" }), NOW);
      return { all: listInjuries(sql), current: listInjuries(sql, ["active", "recovering"]), none: listInjuries(sql, []) };
    });
    expect(result.all.map((i) => i.title)).toEqual(["Fake wrist", "Fake knee", "Fake old shoulder"]);
    expect(result.current.map((i) => i.title)).toEqual(["Fake wrist", "Fake knee"]);
    expect(result.none).toEqual([]);
  });
});

describe("renderInjury", () => {
  const injury: Injury = {
    id: "in_fake000001",
    title: "Fake left knee",
    areas: ["knee", "calf_achilles"],
    side: "left",
    status: "recovering",
    severity: "moderate",
    cause: "Fake jumping.",
    started_on: "2026-11-01",
    healed_on: null,
    avoid_patterns: ["jump", "lunge"],
    avoid_exercises: ["back-squat"],
    rehab: "Fake Spanish squats.",
    notes: "",
    created_at: NOW.toISOString(),
    updated_at: NOW.toISOString(),
  };

  it("shows what it is, where, how it stands, what caused it, what to avoid and the rehab", () => {
    expect(renderInjury(injury)).toBe(
      [
        'in_fake000001: "Fake left knee" (knee, calf achilles, left side). Recovering, moderate, since 2026-11-01.',
        "  Cause: Fake jumping.",
        "  Avoid patterns: jump, lunge",
        "  Avoid exercises: back-squat",
        "  Rehab: Fake Spanish squats.",
      ].join("\n"),
    );
  });

  it("puts a healed injury on one line", () => {
    expect(renderHealedInjury({ ...injury, status: "healed", healed_on: "2026-11-30" })).toBe('- "Fake left knee" (knee, calf achilles), healed 2026-11-30, cause: Fake jumping.');
  });
});
