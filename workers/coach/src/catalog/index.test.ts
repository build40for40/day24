import { describe, expect, it } from "vitest";
import { fakeExercise, fakeInjury, withSql } from "../testing";
import { isCoachError, type Injury, type InjuryInput } from "../contract";
import {
  CATALOGUE,
  addCustomExercise,
  catalogueExercise,
  conflicts,
  exerciseName,
  findExercise,
  listCustomExercises,
  renderExercise,
  renderExerciseHits,
  renderWarnings,
  searchExercises,
  slugify,
  warningsFor,
} from "./index";

const injury = (overrides: Partial<InjuryInput> = {}, id = "in_fakeknee01"): Injury => {
  const input = fakeInjury(overrides);
  return {
    id,
    title: input.title,
    areas: input.areas,
    side: input.side ?? "none",
    status: input.status ?? "active",
    severity: input.severity ?? "mild",
    cause: input.cause ?? "",
    started_on: null,
    healed_on: null,
    avoid_patterns: input.avoid_patterns ?? [],
    avoid_exercises: input.avoid_exercises ?? [],
    rehab: "",
    notes: "",
    created_at: "2026-12-01T00:00:00.000Z",
    updated_at: "2026-12-01T00:00:00.000Z",
  };
};

const slugsOf = (query: Parameters<typeof searchExercises>[0], custom = [] as Parameters<typeof searchExercises>[1]) => searchExercises({ limit: 25, ...query }, custom, []).map((hit) => hit.exercise.slug);

describe("slugify", () => {
  it("makes kebab-case ascii and caps the length", () => {
    expect(slugify("Fake  Café Press!")).toBe("fake-cafe-press");
    expect(slugify("  --Fake--  ")).toBe("fake");
    expect(slugify("x".repeat(100))).toHaveLength(60);
    expect(slugify("???")).toBe("");
  });
});

describe("search", () => {
  it("finds by name and by alias, best match first", () => {
    expect(slugsOf({ query: "romanian deadlift" })[0]).toBe("romanian-deadlift");
    expect(slugsOf({ query: "RDL" })).toContain("romanian-deadlift");
    expect(slugsOf({ query: "kb swing" })).toEqual(["kettlebell-swing"]);
  });

  it("matches every word of the query", () => {
    expect(slugsOf({ query: "squat tennis" })).toEqual([]);
    expect(slugsOf({ query: "split step" })).toContain("split-step-reaction-drill");
  });

  it("filters by muscle, equipment, modality, pattern and area", () => {
    const glutes = slugsOf({ muscle: "glutes", limit: 25 });
    expect(glutes).toEqual(expect.arrayContaining(["hip-thrust", "back-squat"]));
    expect(glutes).not.toContain("bench-press");

    const kettlebells = searchExercises({ equipment: ["kettlebell"], limit: 25 }, [], []).map((hit) => hit.exercise);
    expect(kettlebells.map((e) => e.slug)).toContain("kettlebell-swing");
    expect(kettlebells.every((e) => e.equipment.every((item) => item === "bodyweight" || item === "kettlebell"))).toBe(true);

    expect(searchExercises({ modality: "rehab", limit: 25 }, [], []).every((hit) => hit.exercise.modality === "rehab")).toBe(true);
    expect(slugsOf({ movement_pattern: "serve" })).toContain("tennis-serve-practice");
    expect(slugsOf({ area: "elbow", modality: "rehab" })).toContain("wrist-extensor-eccentric");
  });

  it("treats bodyweight as available with any equipment list", () => {
    const slugs = slugsOf({ equipment: ["dumbbell"] });
    expect(slugs).toContain("push-up");
    expect(slugs).not.toContain("back-squat");
  });

  it("combines a query with filters, sorts by name without a query and honours the limit", () => {
    expect(slugsOf({ query: "press", modality: "strength", muscle: "chest" })).toContain("bench-press");
    const names = searchExercises({ modality: "mobility", limit: 25 }, [], []).map((hit) => hit.exercise.name);
    expect(names).toEqual([...names].sort((a, b) => a.localeCompare(b)));
    expect(searchExercises({ limit: 3 }, [], [])).toHaveLength(3);
    expect(searchExercises({}, [], [])).toHaveLength(10);
  });

  it("marks catalogue and custom hits by source and includes custom exercises", () => {
    const custom = { ...fakeExercise({ slug: "my-fake-press", name: "Fake press" }), source: "custom" as const };
    const hits = searchExercises({ query: "fake press" }, [custom], []);
    expect(hits).toHaveLength(1);
    expect(hits[0].exercise.source).toBe("custom");
    expect(searchExercises({ query: "squat" }, [], [])[0].exercise.source).toBe("catalogue");
  });

  it("attaches injury warnings to hits rather than hiding them", () => {
    const hits = searchExercises({ query: "back squat" }, [], [injury()]);
    expect(hits[0].exercise.slug).toBe("back-squat");
    expect(hits[0].warnings.map((warning) => warning.reason)).toEqual(["stresses_area"]);
  });
});

describe("conflicts", () => {
  const squat = catalogueExercise("back-squat")!;

  it("flags an exercise that stresses an active injury's area", () => {
    const [warning] = conflicts(squat, [injury({ avoid_patterns: [] })]);
    expect(warning).toMatchObject({ exercise_slug: "back-squat", injury_id: "in_fakeknee01", injury_status: "active", reason: "stresses_area", match: "knee", workout_id: null, item_id: null, date: null });
    expect(warning.text).toBe('Back squat loads the knee, and "Fake left knee" (in_fakeknee01, active, left side) is there.');
  });

  it("flags recovering injuries but not healed ones", () => {
    expect(conflicts(squat, [injury({ status: "recovering", avoid_patterns: [] })])).toHaveLength(1);
    expect(conflicts(squat, [injury({ status: "healed", avoid_patterns: [] })])).toEqual([]);
  });

  it("does not flag exercises that load other areas", () => {
    expect(conflicts(catalogueExercise("bench-press")!, [injury({ avoid_patterns: [] })])).toEqual([]);
  });

  it("picks the strongest reason, avoid_exercise over avoid_pattern over area", () => {
    const all = injury({ avoid_exercises: ["back-squat"], avoid_patterns: ["squat"] });
    expect(conflicts(squat, [all])).toMatchObject([{ reason: "avoid_exercise", match: "back-squat" }]);
    expect(conflicts(squat, [all])[0].text).toBe('Back squat: "Fake left knee" (in_fakeknee01, active) says to avoid this exercise.');
    expect(conflicts(squat, [injury({ avoid_patterns: ["squat"] })])[0]).toMatchObject({ reason: "avoid_pattern", match: "squat" });
    expect(conflicts(squat, [injury({ avoid_patterns: ["squat"] })])[0].text).toContain("says to avoid squat movements.");
  });

  it("does not flag rehab or mobility work through the area alone, but still honours explicit avoids", () => {
    const spanish = catalogueExercise("spanish-squat")!;
    expect(spanish.body_areas_stressed).toContain("knee");
    expect(conflicts(spanish, [injury({ avoid_patterns: [] })])).toEqual([]);
    expect(conflicts(spanish, [injury({ avoid_patterns: [], avoid_exercises: ["spanish-squat"] })])).toHaveLength(1);
    expect(conflicts(catalogueExercise("couch-stretch")!, [injury({ avoid_patterns: [] })])).toEqual([]);
  });

  it("gives one warning per injury", () => {
    const warnings = conflicts(squat, [injury({}, "in_fakeknee01"), injury({ title: "Fake hip", areas: ["hip"], side: "none" }, "in_fakehip001")]);
    expect(warnings.map((warning) => warning.injury_id)).toEqual(["in_fakeknee01", "in_fakehip001"]);
  });

  it("flags the serve for a sore elbow and not the forehand rally's lower body", () => {
    const elbow = injury({ title: "Fake tennis elbow", areas: ["elbow"], side: "right", avoid_patterns: [] });
    expect(conflicts(catalogueExercise("tennis-serve-practice")!, [elbow])).toHaveLength(1);
    expect(conflicts(catalogueExercise("goblet-squat")!, [elbow])).toEqual([]);
  });
});

describe("warningsFor", () => {
  it("names the day and item for each planned exercise", () => {
    const planned = [
      { exercise: catalogueExercise("back-squat")!, workout_id: "wk_fake000001", item_id: "it_fake000001", date: "2026-12-03" },
      { exercise: catalogueExercise("bench-press")!, workout_id: "wk_fake000001", item_id: "it_fake000002", date: "2026-12-03" },
    ];
    const warnings = warningsFor(planned, [injury({ avoid_patterns: ["squat"], avoid_exercises: [] })]);
    expect(warnings).toHaveLength(1);
    expect(warnings[0]).toMatchObject({ workout_id: "wk_fake000001", item_id: "it_fake000001", date: "2026-12-03", reason: "avoid_pattern" });
    expect(warnings[0].text).toBe('Back squat on Thu 3 Dec [it_fake000001]: "Fake left knee" (in_fakeknee01, active) says to avoid squat movements.');
    expect(warningsFor(planned, [injury({ avoid_patterns: [], areas: ["knee"] })])[0].text).toBe('Back squat on Thu 3 Dec [it_fake000001] loads the knee, and "Fake left knee" (in_fakeknee01, active, left side) is there.');
  });
});

describe("rendering", () => {
  it("renders warnings with the saved-then-decide header, or nothing", () => {
    expect(renderWarnings([])).toBe("");
    const warnings = conflicts(catalogueExercise("back-squat")!, [injury()]);
    expect(renderWarnings(warnings)).toBe(`Injury warnings (the plan was saved, decide whether to change it):\n- ${warnings[0].text}`);
  });

  it("renders hits one per line with warnings under them", () => {
    expect(renderExerciseHits([])).toBe("No exercises match. Try fewer words or filters.");
    const custom = { ...fakeExercise({ slug: "my-fake-press" }), source: "custom" as const };
    const text = renderExerciseHits([...searchExercises({ query: "back squat", limit: 1 }, [], [injury()]), { exercise: custom, warnings: [] }]);
    const lines = text.split("\n");
    expect(lines[0]).toBe("- back-squat · Back squat · strength, squat · barbell, rack");
    expect(lines[1]).toMatch(/^ {2}! Back squat loads the knee/);
    expect(lines[2]).toBe("- my-fake-press · Fake press · strength, horizontal_push · dumbbell, bench (custom)");
  });

  it("renders an exercise with steps, substitutes and warnings", () => {
    const view = findExerciseView("goblet-squat");
    const text = renderExercise(view, conflicts(view, [injury()]));
    expect(text).toContain("Goblet squat (goblet-squat), catalogue");
    expect(text).toContain("1. Hold a dumbbell");
    expect(text).toContain("Substitutes: bodyweight-squat (Bodyweight squat)");
    expect(text).toContain("Injury warnings");
  });
});

function findExerciseView(slug: string) {
  return { ...catalogueExercise(slug)!, source: "catalogue" as const };
}

describe("custom exercises", () => {
  const input = {
    name: "Fake Sled Push!",
    modality: "conditioning" as const,
    movement_pattern: "sprint" as const,
    equipment: ["sled" as const],
    load_kind: "external" as const,
    default_metrics: ["distance" as const, "load" as const],
    body_areas_stressed: ["knee" as const],
    substitutes: ["sled-push", "no-such-exercise"],
  };

  it("adds one, fills defaults and drops substitutes that do not resolve", async () => {
    await withSql((sql) => {
      const added = addCustomExercise(sql, input, "2026-12-03T10:00:00.000Z");
      if (isCoachError(added)) throw new Error(added.message);
      expect(added).toMatchObject({ slug: "my-fake-sled-push", source: "custom", substitutes: ["sled-push"], aliases: [], difficulty: "intermediate", trains: [], instructions: [] });
      expect(findExercise(sql, "my-fake-sled-push")).toEqual(added);
      expect(exerciseName(sql, "my-fake-sled-push")).toBe("Fake Sled Push!");
      expect(listCustomExercises(sql)).toEqual([added]);
    });
  });

  it("refuses a repeat and a name with no usable characters", async () => {
    await withSql((sql) => {
      addCustomExercise(sql, input, "2026-12-03T10:00:00.000Z");
      expect(addCustomExercise(sql, { ...input, name: "fake sled push" }, "2026-12-03T10:00:00.000Z")).toMatchObject({ error: "exercise_exists" });
      expect(addCustomExercise(sql, { ...input, name: "???" }, "2026-12-03T10:00:00.000Z")).toMatchObject({ error: "invalid_input" });
    });
  });

  it("can never shadow the catalogue", async () => {
    await withSql((sql) => {
      const added = addCustomExercise(sql, { ...input, name: "Back squat" }, "2026-12-03T10:00:00.000Z");
      expect(isCoachError(added)).toBe(false);
      expect(findExercise(sql, "back-squat")?.source).toBe("catalogue");
      expect(findExercise(sql, "my-back-squat")?.source).toBe("custom");
    });
  });

  it("keeps custom exercises per person", async () => {
    await withSql((sql) => void addCustomExercise(sql, input, "2026-12-03T10:00:00.000Z"));
    await withSql((sql) => {
      expect(findExercise(sql, "my-fake-sled-push")).toBeNull();
      expect(listCustomExercises(sql)).toEqual([]);
      expect(exerciseName(sql, "my-fake-sled-push")).toBe("my-fake-sled-push");
    });
  });

  it("searches a person's own exercises alongside the catalogue and warns about them", async () => {
    await withSql((sql) => {
      addCustomExercise(sql, input, "2026-12-03T10:00:00.000Z");
      const hits = searchExercises({ query: "fake sled" }, listCustomExercises(sql), [injury({ avoid_patterns: [] })]);
      expect(hits.map((hit) => hit.exercise.slug)).toEqual(["my-fake-sled-push"]);
      expect(hits[0].warnings).toHaveLength(1);
    });
  });
});

describe("catalogue lookup", () => {
  it("finds catalogue exercises by slug and nothing else", () => {
    expect(catalogueExercise("pull-up")?.name).toBe("Pull-up");
    expect(catalogueExercise("my-pull-up")).toBeUndefined();
    expect(CATALOGUE.length).toBeGreaterThan(120);
  });
});
