import { describe, expect, it } from "vitest";
import { isCoachError, type CoachError, type Injury, type PlanWeekInput, type Prescription, type SetLog, type WeekView, type WorkoutView } from "./contract";
import { withSql } from "./testing";
import {
  activeProgram,
  deleteSet,
  formatPrescription,
  formatSet,
  getHistory,
  getWeek,
  getWorkout,
  logSet,
  logWorkout,
  planWeek,
  plannedExercises,
  recentLogged,
  renderHistory,
  renderWeek,
  renderWeekGlance,
  renderWorkout,
  renderWorkoutLine,
  trainingDocuments,
  updateWorkout,
  workoutsOn,
} from "./training";

const NOW = new Date("2026-12-03T14:05:00Z");
const LATER = new Date("2026-12-03T15:00:00Z");

const WEEK: PlanWeekInput = {
  program_title: "Fake comeback block",
  program_goal: "Fake goal: serve without a sore elbow",
  focus: "Fake focus on legs",
  workouts: [
    {
      date: "2026-12-01",
      kind: "gym",
      title: "Fake lower body",
      est_minutes: 60,
      items: [
        { exercise_slug: "back-squat", block: "A", sets: 4, reps: "6-8", load_kg: 80, rest_s: 180 },
        { exercise_slug: "romanian-deadlift", block: "A", sets: 3, reps: 10, load_kg: 60 },
        { exercise_slug: "front-plank", sets: 3, duration_s: 45 },
      ],
    },
    { date: "2026-12-03", kind: "tennis", title: "Fake serve practice", items: [{ exercise_slug: "tennis-serve-practice", duration_s: 1800 }] },
    { date: "2026-12-03", kind: "mobility", title: "Fake evening mobility" },
    { date: "2026-12-05", kind: "gym", title: "Fake upper body", items: [{ exercise_slug: "bench-press", sets: 3, reps: 8, load_kg: 70 }] },
  ],
};

function ok<T>(value: T | CoachError): T {
  if (isCoachError(value)) throw new Error(`${value.error}: ${value.message}`);
  return value;
}

function expectError(value: unknown, error: CoachError["error"]): CoachError {
  expect(isCoachError(value) && value.error).toBe(error);
  return value as CoachError;
}

const plan = (sql: SqlStorage, input: PlanWeekInput = WEEK, now = NOW) => ok(planWeek(sql, input, [], now));
const titled = (week: WeekView | null, title: string) => week!.workouts.find((workout) => workout.title === title)!;
const count = (sql: SqlStorage, table: string) => sql.exec<{ n: number }>(`SELECT COUNT(*) AS n FROM ${table}`).one().n;

function fakeInjury(overrides: Partial<Injury> = {}): Injury {
  return {
    id: "in_fakeknee01",
    title: "Fake left knee",
    areas: ["knee"],
    side: "left",
    status: "active",
    severity: "moderate",
    cause: "",
    started_on: null,
    healed_on: null,
    avoid_patterns: [],
    avoid_exercises: ["back-squat"],
    rehab: "",
    notes: "",
    created_at: NOW.toISOString(),
    updated_at: NOW.toISOString(),
    ...overrides,
  };
}

describe("planWeek", () => {
  it("writes a week in one call: the program, the week, its workouts and their items in order", async () => {
    await withSql((sql) => {
      const result = plan(sql);
      expect(result).toMatchObject({ replaced: 0, kept: 0, warnings: [] });
      expect(activeProgram(sql, "2026-12-03")).toMatchObject({ title: "Fake comeback block", goal: "Fake goal: serve without a sore elbow", status: "active", started_on: "2026-11-30" });
      const week = getWeek(sql, "2026-12-03")!;
      expect(week).toMatchObject({ week_start: "2026-11-30", week_end: "2026-12-06", focus: "Fake focus on legs" });
      expect(week.workouts.map((w) => [w.date, w.position, w.title, w.status, w.planned])).toEqual([
        ["2026-12-01", 0, "Fake lower body", "planned", true],
        ["2026-12-03", 0, "Fake serve practice", "planned", true],
        ["2026-12-03", 1, "Fake evening mobility", "planned", true],
        ["2026-12-05", 0, "Fake upper body", "planned", true],
      ]);
      const legs = titled(week, "Fake lower body");
      expect(legs.items.map((i) => [i.position, i.block, i.exercise_slug, i.sets, i.reps_min, i.reps_max, i.load_kg])).toEqual([
        [0, "A", "back-squat", 4, 6, 8, 80],
        [1, "A", "romanian-deadlift", 3, 10, 10, 60],
        [2, null, "front-plank", 3, null, null, null],
      ]);
      expect(legs.items[0].exercise_name).not.toBe("back-squat");
      expect(getWorkout(sql, legs.id)).toEqual(legs);
    });
  });

  it("re-planning replaces the still-planned workouts and keeps a done one", async () => {
    await withSql((sql) => {
      const first = plan(sql);
      const done = titled(first.week, "Fake lower body");
      ok(logWorkout(sql, { workout_id: done.id, rpe: 7 }, NOW));
      const second = plan(sql, { workouts: [{ date: "2026-12-01", kind: "mobility", title: "Fake replacement", items: [{ exercise_slug: "spanish-squat", sets: 3, reps: 15 }] }] });
      expect(second).toMatchObject({ replaced: 3, kept: 1 });
      expect(second.week.workouts.map((w) => [w.title, w.status, w.position])).toEqual([
        ["Fake lower body", "done", 0],
        ["Fake replacement", "planned", 1],
      ]);
      expect(getWorkout(sql, done.id)!.items).toHaveLength(3);
      expect(count(sql, "workout_items")).toBe(4);
      expect(second.week.focus).toBe("Fake focus on legs");
    });
  });

  it("needs a program, updates the goal of the same one and ends it for a new title", async () => {
    await withSql((sql) => {
      expectError(planWeek(sql, { workouts: [] }, [], NOW), "program_required");
      const first = plan(sql, { ...WEEK, workouts: [] });
      plan(sql, { program_title: "  FAKE comeback BLOCK ", program_goal: "Fake new goal", workouts: [] });
      expect(activeProgram(sql, "2026-12-03")).toMatchObject({ id: first.week.program!.id, goal: "Fake new goal" });
      const next = plan(sql, { program_title: "Fake second block", week_start: "2026-12-07", workouts: [] });
      expect(next.week.program).toMatchObject({ title: "Fake second block", started_on: "2026-12-07", status: "active" });
      expect(getWeek(sql, "2026-11-30")!.program).toMatchObject({ id: first.week.program!.id, status: "ended", ended_on: "2026-12-06" });
    });
  });

  it("keeps this week on its own program after next week is planned under a new one", async () => {
    await withSql((sql) => {
      const first = plan(sql, { ...WEEK, workouts: [] });
      const next = plan(sql, { program_title: "Fake second block", week_start: "2026-12-07", workouts: [] });
      expect(activeProgram(sql, "2026-12-03")!.id).toBe(first.week.program!.id);
      expect(activeProgram(sql, "2026-12-07")!.id).toBe(next.week.program!.id);
      expect(plan(sql, { workouts: [] }).week.program!.id).toBe(first.week.program!.id);
    });
  });

  it("refuses a week out of range, a date outside the week and unknown exercises, writing nothing", async () => {
    await withSql((sql) => {
      expectError(planWeek(sql, { ...WEEK, week_start: "2026-12-14" }, [], NOW), "week_out_of_range");
      expectError(planWeek(sql, { ...WEEK, week_start: "2026-11-23" }, [], NOW), "week_out_of_range");
      expect(expectError(planWeek(sql, { ...WEEK, workouts: [{ date: "2026-12-07", kind: "gym", title: "Fake" }] }, [], NOW), "date_outside_week").message).toContain("2026-12-07");
      const unknown = expectError(planWeek(sql, { ...WEEK, workouts: [{ date: "2026-12-01", kind: "gym", title: "Fake", items: [{ exercise_slug: "fake-nonsense" }, { exercise_slug: "back-squat" }, { exercise_slug: "fake-nonsense" }] }] }, [], NOW), "unknown_exercises");
      expect(unknown).toMatchObject({ slugs: ["fake-nonsense"], message: "Unknown exercises: fake-nonsense. Use search_exercises, or coach.addExercise for their own." });
      expect(count(sql, "programs") + count(sql, "weeks") + count(sql, "workouts")).toBe(0);
    });
  });

  it("warns about every new item an injury conflicts with, after saving", async () => {
    await withSql((sql) => {
      const result = ok(planWeek(sql, WEEK, [fakeInjury()], NOW));
      const squat = titled(result.week, "Fake lower body").items[0];
      expect(result.warnings).toContainEqual(expect.objectContaining({ exercise_slug: "back-squat", item_id: squat.id, date: "2026-12-01", injury_id: "in_fakeknee01", reason: "avoid_exercise" }));
      expect(result.week.workouts).toHaveLength(4);
    });
  });

  it("takes the week from London time around Sunday midnight, in winter and in summer", async () => {
    await withSql((sql) => {
      const sundayNight = plan(sql, { ...WEEK, workouts: [] }, new Date("2026-12-06T23:30:00Z"));
      expect(sundayNight.week.week_start).toBe("2026-11-30");
      const mondayMorningBst = plan(sql, { workouts: [{ date: "2026-06-29", kind: "rest", title: "Fake rest" }] }, new Date("2026-06-28T23:30:00Z"));
      expect(mondayMorningBst.week.week_start).toBe("2026-06-29");
      const unplanned = ok(logWorkout(sql, { kind: "tennis", title: "Fake late hit" }, new Date("2026-12-06T23:30:00Z")));
      expect([unplanned.date, unplanned.week_start]).toEqual(["2026-12-06", "2026-11-30"]);
    });
  });
});

describe("reading", () => {
  it("lists today's workouts, the planned exercises of a week and the latest logged", async () => {
    await withSql((sql) => {
      const { week } = plan(sql);
      expect(workoutsOn(sql, "2026-12-03").map((w) => w.title)).toEqual(["Fake serve practice", "Fake evening mobility"]);
      expect(workoutsOn(sql, "2026-12-04")).toEqual([]);
      expect(getWeek(sql, "2026-12-07")).toBeNull();
      ok(logWorkout(sql, { workout_id: titled(week, "Fake lower body").id }, NOW));
      ok(updateWorkout(sql, { workout_id: titled(week, "Fake serve practice").id, status: "skipped" }, [], NOW));
      expect(plannedExercises(sql, "2026-11-30").map((p) => [p.exercise.slug, p.date])).toEqual([["bench-press", "2026-12-05"]]);
      expect(recentLogged(sql, 5).map((w) => [w.title, w.status])).toEqual([
        ["Fake serve practice", "skipped"],
        ["Fake lower body", "done"],
      ]);
    });
  });
});

describe("updateWorkout", () => {
  it("moves a workout within its week and edits its fields, but never out of the week", async () => {
    await withSql((sql) => {
      const legs = titled(plan(sql).week, "Fake lower body");
      const { workout } = ok(updateWorkout(sql, { workout_id: legs.id, date: "2026-12-03", title: "Fake legs, moved", est_minutes: 45, notes: "Fake note" }, [], NOW));
      expect(workout).toMatchObject({ date: "2026-12-03", position: 2, title: "Fake legs, moved", est_minutes: 45, notes: "Fake note", kind: "gym" });
      expect(workout.items).toHaveLength(3);
      expectError(updateWorkout(sql, { workout_id: legs.id, date: "2026-12-07" }, [], NOW), "date_outside_week");
      expectError(updateWorkout(sql, { workout_id: legs.id }, [], NOW), "nothing_to_change");
      expectError(updateWorkout(sql, { workout_id: "wk_fakefake00", title: "Fake" }, [], NOW), "workout_not_found");
    });
  });

  it("replaces every item, and warns about the new ones", async () => {
    await withSql((sql) => {
      const legs = titled(plan(sql).week, "Fake lower body");
      const result = ok(updateWorkout(sql, { workout_id: legs.id, items: [{ exercise_slug: "goblet-squat", sets: 3, reps: 12 }, { exercise_slug: "back-squat", sets: 2, reps: 5 }] }, [fakeInjury()], NOW));
      expect(result.workout.items.map((i) => [i.position, i.exercise_slug])).toEqual([
        [0, "goblet-squat"],
        [1, "back-squat"],
      ]);
      expect(result.warnings).toContainEqual(expect.objectContaining({ exercise_slug: "back-squat", item_id: result.workout.items[1].id, reason: "avoid_exercise" }));
      expect(count(sql, "workout_items")).toBe(4);
    });
  });

  it("swaps one exercise, keeping its prescription and what it was swapped from", async () => {
    await withSql((sql) => {
      const legs = titled(plan(sql).week, "Fake lower body");
      const squat = legs.items[0];
      const { workout } = ok(updateWorkout(sql, { workout_id: legs.id, swaps: [{ item_id: squat.id, exercise_slug: "goblet-squat", reason: "Fake sore knee." }] }, [], NOW));
      const swapped = workout.items[0];
      expect(swapped).toMatchObject({ id: squat.id, exercise_slug: "goblet-squat", sets: 4, reps_min: 6, reps_max: 8, load_kg: 80, rest_s: 180 });
      expect(swapped.note).toBe(`Swapped from ${squat.exercise_name}: Fake sore knee.`);
      expectError(updateWorkout(sql, { workout_id: legs.id, swaps: [{ item_id: "it_fakefake00", exercise_slug: "goblet-squat", reason: "Fake" }] }, [], NOW), "item_not_found");
      expectError(updateWorkout(sql, { workout_id: legs.id, items: [], swaps: [{ item_id: squat.id, exercise_slug: "goblet-squat", reason: "Fake" }] }, [], NOW), "invalid_input");
      expectError(updateWorkout(sql, { workout_id: legs.id, swaps: [{ item_id: squat.id, exercise_slug: "fake-nonsense", reason: "Fake" }] }, [], NOW), "unknown_exercises");
    });
  });

  it("skips a workout without scheduling a reflection, and can't change a done one", async () => {
    await withSql((sql) => {
      const { week } = plan(sql);
      const legs = titled(week, "Fake lower body");
      const { workout } = ok(updateWorkout(sql, { workout_id: legs.id, status: "skipped" }, [], NOW));
      expect(workout.status).toBe("skipped");
      expect(sql.exec("SELECT reflect_after FROM workouts WHERE id = ?", legs.id).one().reflect_after).toBeNull();
      const upper = titled(week, "Fake upper body");
      ok(logWorkout(sql, { workout_id: upper.id, date: "2026-12-03" }, NOW));
      expect(expectError(updateWorkout(sql, { workout_id: upper.id, title: "Fake" }, [], NOW), "workout_done").message).toBe("It's already logged. Use coach.logWorkout to correct it.");
    });
  });

  it("forgets the log of a skipped workout when it's planned again", async () => {
    await withSql((sql) => {
      const legs = titled(plan(sql).week, "Fake lower body");
      ok(logWorkout(sql, { workout_id: legs.id, status: "skipped", feedback: "Fake rain" }, NOW));
      const { workout } = ok(updateWorkout(sql, { workout_id: legs.id, status: "planned" }, [], NOW));
      expect(workout).toMatchObject({ status: "planned", logged_at: null, feedback: "" });
      expect(sql.exec("SELECT reflect_after FROM workouts WHERE id = ?", legs.id).one().reflect_after).toBeNull();
    });
  });
});

describe("logWorkout", () => {
  it("logs a whole workout: sets per item, rpe, pain and feedback, done and waiting for reflection", async () => {
    await withSql((sql) => {
      const legs = titled(plan(sql).week, "Fake lower body");
      const [squat, rdl] = legs.items;
      sql.exec("UPDATE workouts SET reflected_at = 'x', reflection_error = 'x', reflection_attempts = 3 WHERE id = ?", legs.id);
      const workout = ok(
        logWorkout(
          sql,
          {
            workout_id: legs.id,
            rpe: 8,
            minutes: 55,
            pain: 2,
            feedback: "Fake: felt strong",
            sets: [
              { item_id: squat.id, reps: 8, load_kg: 80 },
              { item_id: squat.id, reps: 6, load_kg: 85, rpe: 9, note: "Fake grind" },
              { exercise_slug: "romanian-deadlift", reps: 10, load_kg: 60 },
              { exercise_slug: "copenhagen-plank", duration_s: 30 },
            ],
          },
          NOW,
        ),
      );
      expect(workout).toMatchObject({ status: "done", rpe: 8, minutes: 55, pain: 2, feedback: "Fake: felt strong", logged_at: NOW.toISOString() });
      expect(workout.sets.map((s) => [s.item_id, s.exercise_slug, s.set_number, s.reps, s.load_kg])).toEqual([
        [squat.id, "back-squat", 1, 8, 80],
        [squat.id, "back-squat", 2, 6, 85],
        [rdl.id, "romanian-deadlift", 1, 10, 60],
        [null, "copenhagen-plank", 1, null, null],
      ]);
      expect(sql.exec("SELECT reflect_after, reflected_at, reflection_error, reflection_attempts FROM workouts WHERE id = ?", legs.id).one()).toEqual({
        reflect_after: "2026-12-03T14:25:00.000Z",
        reflected_at: null,
        reflection_error: null,
        reflection_attempts: 0,
      });
    });
  });

  it("logs a planned workout as planned, one set per prescribed set", async () => {
    await withSql((sql) => {
      const legs = titled(plan(sql).week, "Fake lower body");
      const workout = ok(logWorkout(sql, { workout_id: legs.id, as_planned: true }, NOW));
      expect(workout.sets.map((s) => [s.exercise_slug, s.set_number, s.reps, s.load_kg, s.duration_s])).toEqual([
        ["back-squat", 1, 8, 80, null],
        ["back-squat", 2, 8, 80, null],
        ["back-squat", 3, 8, 80, null],
        ["back-squat", 4, 8, 80, null],
        ["romanian-deadlift", 1, 10, 60, null],
        ["romanian-deadlift", 2, 10, 60, null],
        ["romanian-deadlift", 3, 10, 60, null],
        ["front-plank", 1, null, null, 45],
        ["front-plank", 2, null, null, 45],
        ["front-plank", 3, null, null, 45],
      ]);
      expectError(logWorkout(sql, { workout_id: legs.id, as_planned: true, status: "skipped" }, NOW), "invalid_input");
      expectError(logWorkout(sql, { workout_id: legs.id, as_planned: true, sets: [] }, NOW), "invalid_input");
    });
  });

  it("logs a workout that wasn't planned, but not one in the future", async () => {
    await withSql((sql) => {
      const workout = ok(logWorkout(sql, { kind: "conditioning", title: "Fake run", date: "2026-11-24", minutes: 30, sets: [{ exercise_slug: "back-squat", reps: 5, load_kg: 60 }] }, NOW));
      expect(workout).toMatchObject({ planned: false, status: "done", date: "2026-11-24", week_start: "2026-11-23", minutes: 30 });
      expect(getWeek(sql, "2026-11-23")).toMatchObject({ program: null, workouts: [expect.objectContaining({ id: workout.id })] });
      expectError(logWorkout(sql, { kind: "gym", title: "Fake", date: "2026-12-04" }, NOW), "date_in_future");
      expectError(logWorkout(sql, { title: "Fake" }, NOW), "invalid_input");
      expectError(logWorkout(sql, { workout_id: "wk_fakefake00" }, NOW), "workout_not_found");
      expectError(logWorkout(sql, { workout_id: workout.id, sets: [{ item_id: "it_fakefake00", reps: 5 }] }, NOW), "item_not_found");
      expectError(logWorkout(sql, { workout_id: workout.id, sets: [{ exercise_slug: "fake-nonsense", reps: 5 }] }, NOW), "unknown_exercises");
      expectError(logWorkout(sql, { workout_id: workout.id, sets: [{ exercise_slug: "back-squat", rpe: 7 }] }, NOW), "invalid_input");
    });
  });

  it("logging again updates the fields sent, keeps the sets and pushes reflection back", async () => {
    await withSql((sql) => {
      const legs = titled(plan(sql).week, "Fake lower body");
      ok(logWorkout(sql, { workout_id: legs.id, rpe: 7, feedback: "Fake first", sets: [{ item_id: legs.items[0].id, reps: 8, load_kg: 80 }] }, NOW));
      const again = ok(logWorkout(sql, { workout_id: legs.id, pain: 3 }, LATER));
      expect(again).toMatchObject({ rpe: 7, pain: 3, feedback: "Fake first", logged_at: NOW.toISOString() });
      expect(again.sets).toHaveLength(1);
      expect(sql.exec("SELECT reflect_after FROM workouts WHERE id = ?", legs.id).one().reflect_after).toBe("2026-12-03T15:20:00.000Z");
    });
  });
});

describe("logSet", () => {
  it("logs one set at a time, numbering per exercise and marking the workout done", async () => {
    await withSql((sql) => {
      const legs = titled(plan(sql).week, "Fake lower body");
      const squat = legs.items[0];
      const first = ok(logSet(sql, { item_id: squat.id, reps: 8, load_kg: 80 }, NOW));
      expect(first).toMatchObject({ planned_sets: 4, set: { set_number: 1, item_id: squat.id, exercise_slug: "back-squat" } });
      expect(first.workout.status).toBe("done");
      const second = ok(logSet(sql, { workout_id: legs.id, exercise_slug: "back-squat", reps: 8, load_kg: 80, rpe: 8 }, LATER));
      expect(second).toMatchObject({ planned_sets: 4, set: { set_number: 2, item_id: squat.id } });
      const extra = ok(logSet(sql, { workout_id: legs.id, exercise_slug: "pull-up", reps: 5 }, LATER));
      expect(extra).toMatchObject({ planned_sets: null, set: { set_number: 1, item_id: null } });
      expect(sql.exec("SELECT logged_at, reflect_after FROM workouts WHERE id = ?", legs.id).one()).toEqual({ logged_at: NOW.toISOString(), reflect_after: "2026-12-03T15:20:00.000Z" });
    });
  });

  it("moves a workout planned for later in the week to today", async () => {
    await withSql((sql) => {
      const upper = titled(plan(sql).week, "Fake upper body");
      const { workout } = ok(logSet(sql, { item_id: upper.items[0].id, reps: 8, load_kg: 70 }, NOW));
      expect(workout).toMatchObject({ date: "2026-12-03", week_start: "2026-11-30", status: "done" });
    });
  });

  it("needs an item, or a workout and exercise, and something measured", async () => {
    await withSql((sql) => {
      const legs = titled(plan(sql).week, "Fake lower body");
      expectError(logSet(sql, { exercise_slug: "back-squat", reps: 5 }, NOW), "invalid_input");
      expectError(logSet(sql, { item_id: legs.items[0].id, rpe: 8 }, NOW), "invalid_input");
      expectError(logSet(sql, { item_id: "it_fakefake00", reps: 5 }, NOW), "item_not_found");
      expectError(logSet(sql, { workout_id: "wk_fakefake00", exercise_slug: "back-squat", reps: 5 }, NOW), "workout_not_found");
      expectError(logSet(sql, { workout_id: legs.id, exercise_slug: "fake-nonsense", reps: 5 }, NOW), "unknown_exercises");
      expect(count(sql, "set_logs")).toBe(0);
    });
  });
});

describe("deleteSet", () => {
  it("removes a set and renumbers the later sets of that exercise", async () => {
    await withSql((sql) => {
      const legs = titled(plan(sql).week, "Fake lower body");
      const squat = legs.items[0];
      const sets = [80, 85, 90].map((load_kg) => ok(logSet(sql, { item_id: squat.id, reps: 6, load_kg }, NOW)).set);
      ok(logSet(sql, { item_id: legs.items[1].id, reps: 10, load_kg: 60 }, NOW));
      const workout = ok(deleteSet(sql, sets[0].id, LATER));
      expect(workout.status).toBe("done");
      expect(workout.sets.map((set) => [set.exercise_slug, set.set_number, set.load_kg])).toEqual([
        ["back-squat", 1, 85],
        ["back-squat", 2, 90],
        ["romanian-deadlift", 1, 60],
      ]);
      expect(sql.exec("SELECT reflect_after FROM workouts WHERE id = ?", legs.id).one().reflect_after).toBe("2026-12-03T15:20:00.000Z");
      expectError(deleteSet(sql, sets[0].id, LATER), "set_not_found");
    });
  });

  it("puts a planned workout back to planned once its last set is gone, unless it was finished", async () => {
    await withSql((sql) => {
      const week = plan(sql).week;
      const legs = titled(week, "Fake lower body");
      const { set } = ok(logSet(sql, { item_id: legs.items[0].id, reps: 6, load_kg: 80 }, NOW));
      expect(ok(deleteSet(sql, set.id, LATER))).toMatchObject({ status: "planned", logged_at: null, sets: [] });
      expect(sql.exec("SELECT reflect_after FROM workouts WHERE id = ?", legs.id).one().reflect_after).toBeNull();

      const upper = titled(week, "Fake upper body");
      const finished = ok(logSet(sql, { item_id: upper.items[0].id, reps: 8, load_kg: 70 }, NOW)).set;
      ok(logWorkout(sql, { workout_id: upper.id, rpe: 7 }, NOW));
      expect(ok(deleteSet(sql, finished.id, LATER))).toMatchObject({ status: "done", rpe: 7, sets: [] });
    });
  });
});

describe("getHistory", () => {
  it("shows one exercise's sessions, newest first, with the best set", async () => {
    await withSql((sql) => {
      const log = (date: string, sets: [number, number][]) => ok(logWorkout(sql, { kind: "gym", title: `Fake ${date}`, date, sets: sets.map(([reps, load_kg]) => ({ exercise_slug: "back-squat", reps, load_kg })) }, NOW));
      log("2026-11-20", [[5, 100], [5, 100]]);
      const latest = log("2026-12-02", [[8, 80], [6, 100]]);
      log("2026-11-25", [[3, 95]]);
      const history = ok(getHistory(sql, { exercise_slug: "back-squat", limit: 2 }, NOW));
      if (history.kind !== "exercise") throw new Error("expected exercise history");
      expect(history.sessions.map((s) => [s.date, s.sets.length])).toEqual([
        ["2026-12-02", 2],
        ["2026-11-25", 1],
      ]);
      expect(history.sessions[0].workout_id).toBe(latest.id);
      expect(history.best).toMatchObject({ load_kg: 100, reps: 6, date: "2026-12-02" });
      expectError(getHistory(sql, { exercise_slug: "fake-nonsense" }, NOW), "exercise_not_found");
    });
  });

  it("lists logged workouts over a date range, four weeks to today by default", async () => {
    await withSql((sql) => {
      for (const [date, kind] of [["2026-11-01", "gym"], ["2026-11-06", "gym"], ["2026-11-20", "tennis"], ["2026-12-03", "gym"]] as const) {
        ok(logWorkout(sql, { kind, title: `Fake ${date}`, date }, NOW));
      }
      plan(sql);
      const range = ok(getHistory(sql, {}, NOW));
      expect(range).toMatchObject({ kind: "workouts", from: "2026-11-06", to: "2026-12-03" });
      if (range.kind !== "workouts") throw new Error("expected workouts");
      expect(range.workouts.map((w) => w.date)).toEqual(["2026-12-03", "2026-11-20", "2026-11-06"]);
      const tennis = ok(getHistory(sql, { from: "2026-11-01", to: "2026-11-30", kind: "tennis" }, NOW));
      expect(tennis.kind === "workouts" && tennis.workouts.map((w) => w.title)).toEqual(["Fake 2026-11-20"]);
      expectError(getHistory(sql, { from: "2026-12-01", to: "2026-11-01" }, NOW), "invalid_input");
    });
  });
});

describe("trainingDocuments", () => {
  it("gives recall every workout with notes, feedback, set notes or item notes", async () => {
    await withSql((sql) => {
      const { week } = plan(sql);
      ok(updateWorkout(sql, { workout_id: titled(week, "Fake upper body").id, notes: "Fake coach note" }, [], NOW));
      const legs = titled(week, "Fake lower body");
      ok(logWorkout(sql, { workout_id: legs.id, feedback: "Fake knee twinge", sets: [{ item_id: legs.items[0].id, reps: 5, note: "Fake set note" }] }, NOW));
      const serve = titled(week, "Fake serve practice");
      ok(updateWorkout(sql, { workout_id: serve.id, swaps: [{ item_id: serve.items[0].id, exercise_slug: "tennis-serve-practice", reason: "Fake swap reason" }] }, [], NOW));
      const workouts = trainingDocuments(sql).filter((doc) => doc.source === "workout");
      expect(workouts.map((doc) => doc.ref)).toEqual([
        `workout ${titled(week, "Fake upper body").id}, 2026-12-05 Fake upper body`,
        `workout ${serve.id}, 2026-12-03 Fake serve practice`,
        `workout ${legs.id}, 2026-12-01 Fake lower body`,
      ]);
      expect(workouts[1].text).toContain("Fake swap reason");
      expect(workouts[2].text).toContain("Feedback: Fake knee twinge");
      expect(workouts[2].text).toContain("set 1: Fake set note");
    });
  });

  it("keeps the recall index in step with every plan, edit, log and re-plan", async () => {
    await withSql((sql) => {
      const indexed = () =>
        sql.exec<{ source: string; key: string; ref: string; text: string }>("SELECT source, key, ref, text FROM recall_index WHERE source != 'note' ORDER BY source, key").toArray();
      const built = () =>
        trainingDocuments(sql)
          .map(({ source, key, ref, text }) => ({ source, key, ref, text }))
          .sort((a, b) => a.source.localeCompare(b.source) || a.key.localeCompare(b.key));
      const { week } = plan(sql);
      expect(indexed().map((row) => row.source)).toEqual(["program", "week"]);
      const upper = titled(week, "Fake upper body");
      ok(updateWorkout(sql, { workout_id: upper.id, notes: "Fake coach note" }, [], NOW));
      ok(logWorkout(sql, { kind: "tennis", title: "Fake hit", date: "2026-12-02", feedback: "Fake forehand felt loose" }, NOW));
      const legs = titled(week, "Fake lower body");
      ok(logSet(sql, { item_id: legs.items[0].id, reps: 5, load_kg: 80, note: "Fake grind" }, NOW));
      expect(indexed()).toEqual(built());
      expect(indexed().filter((row) => row.source === "workout")).toHaveLength(3);
      plan(sql, { program_title: "Fake second block", program_goal: "Fake new goal", focus: "Fake new focus", workouts: [] });
      expect(indexed()).toEqual(built());
      expect(indexed().some((row) => row.key === upper.id)).toBe(false);
      const programs = indexed().filter((row) => row.source === "program").map((row) => row.text).sort();
      expect(programs).toEqual([expect.stringContaining("Ended: 2026-11-30"), "Goal: Fake new goal\nStarted: 2026-11-30"]);
    });
  });
});

const PRESCRIPTION: Prescription = { sets: null, reps_min: null, reps_max: null, per_side: false, load_kg: null, duration_s: null, distance_m: null, rest_s: null, rpe: null, tempo: null, note: "" };
const fakeSet = (overrides: Partial<SetLog>): SetLog => ({
  id: "st_fakefake01",
  workout_id: "wk_fakefake01",
  item_id: null,
  exercise_slug: "fake-press",
  exercise_name: "Fake press",
  set_number: 1,
  reps: null,
  load_kg: null,
  duration_s: null,
  distance_m: null,
  rpe: null,
  pain: null,
  note: "",
  logged_at: NOW.toISOString(),
  ...overrides,
});
const fakeWorkout = (overrides: Partial<WorkoutView> = {}): WorkoutView => ({
  id: "wk_fakefake01",
  week_start: "2026-11-30",
  date: "2026-12-03",
  position: 0,
  kind: "gym",
  title: "Fake press day",
  status: "planned",
  planned: true,
  est_minutes: 60,
  rpe: null,
  minutes: null,
  pain: null,
  feedback: "",
  logged_at: null,
  notes: "",
  items: [],
  sets: [],
  ...overrides,
});

describe("rendering", () => {
  it("formats prescriptions and sets", () => {
    expect(formatPrescription({ ...PRESCRIPTION, sets: 4, reps_min: 6, reps_max: 8, load_kg: 80, rest_s: 180, rpe: 7, tempo: "3-1-1-0" })).toBe("4 × 6-8 @ 80 kg, rest 3 min, RPE 7, tempo 3-1-1-0");
    expect(formatPrescription({ ...PRESCRIPTION, sets: 3, duration_s: 45, per_side: true })).toBe("3 × 45 s per side");
    expect(formatPrescription({ ...PRESCRIPTION, sets: 5, distance_m: 400, rest_s: 90 })).toBe("5 × 400 m, rest 90 s");
    expect(formatPrescription({ ...PRESCRIPTION, distance_m: 5000 })).toBe("5 km");
    expect(formatSet(fakeSet({ reps: 8, load_kg: 80, rpe: 8, pain: 2 }))).toBe("8 × 80 kg, RPE 8, pain 2/10");
    expect(formatSet(fakeSet({ duration_s: 45 }))).toBe("45 s");
  });

  it("renders a workout line, a workout and a week", () => {
    const logged = fakeWorkout({
      status: "done",
      rpe: 7,
      pain: 2,
      minutes: 55,
      feedback: "Fake: went well",
      logged_at: NOW.toISOString(),
      notes: "Fake notes",
      items: [
        { ...PRESCRIPTION, id: "it_fakefake01", position: 0, block: "A", exercise_slug: "fake-press", exercise_name: "Fake press", sets: 3, reps_min: 8, reps_max: 8, note: "Fake cue" },
        { ...PRESCRIPTION, id: "it_fakefake02", position: 1, block: "A", exercise_slug: "fake-row", exercise_name: "Fake row" },
        { ...PRESCRIPTION, id: "it_fakefake03", position: 2, block: null, exercise_slug: "fake-plank", exercise_name: "Fake plank", duration_s: 30 },
      ],
      sets: [fakeSet({ reps: 8, load_kg: 40 }), fakeSet({ set_number: 2, reps: 7, load_kg: 40, note: "Fake hard" })],
    });
    expect(renderWorkoutLine(fakeWorkout())).toBe("Thu 3 Dec · wk_fakefake01 · gym · Fake press day · planned · ~60 min");
    expect(renderWorkout(logged)).toBe(
      [
        'Thu 3 Dec · wk_fakefake01 · gym · Fake press day · done · 55 min · RPE 7 · pain 2/10 · "Fake: went well"',
        "Notes: Fake notes",
        "  A1 it_fakefake01 fake-press (Fake press): 3 × 8. Fake cue",
        "  A2 it_fakefake02 fake-row (Fake row)",
        "  - it_fakefake03 fake-plank (Fake plank): 30 s",
        "Logged: Thu 3 Dec at 14:05.",
        "Sets:",
        '  Fake press: 8 × 40 kg; 7 × 40 kg ("Fake hard")',
      ].join("\n"),
    );
    const week: WeekView = { week_start: "2026-11-30", week_end: "2026-12-06", program: { id: "pg_fakefake01", title: "Fake block", goal: "Fake goal", status: "active", started_on: "2026-11-30", ended_on: null }, focus: "Fake focus", workouts: [fakeWorkout()] };
    expect(renderWeek(week, "2026-11-30")).toBe(`Week of Mon 30 Nov 2026 (2026-11-30 to 2026-12-06)\nProgram: Fake block (pg_fakefake01). Goal: Fake goal\nFocus: Fake focus\n\n${renderWorkout(fakeWorkout())}`);
    expect(renderWeek(null, "2026-12-09")).toBe("No plan for the week of Mon 7 Dec yet.");
    expect(renderWeekGlance(week, "2026-11-30")).toBe(`Program: Fake block (pg_fakefake01). Goal: Fake goal\nFocus: Fake focus\n${renderWorkoutLine(fakeWorkout())}`);
    expect(renderWeekGlance(null, "2026-11-30")).toBe("No plan for this week yet.");
  });

  it("renders history", () => {
    const history = renderHistory({
      kind: "exercise",
      exercise: { slug: "fake-press", name: "Fake press" },
      sessions: [{ date: "2026-12-03", workout_id: "wk_fakefake01", title: "Fake", sets: [fakeSet({ reps: 8, load_kg: 80 }), fakeSet({ reps: 6, load_kg: 85 })] }],
      best: { ...fakeSet({ reps: 5, load_kg: 100 }), date: "2026-11-20" },
    });
    expect(history).toBe("Fake press (fake-press), newest first:\nThu 3 Dec · wk_fakefake01: 8 × 80 kg; 6 × 85 kg\nBest: 100 kg × 5 on 2026-11-20");
    expect(renderHistory({ kind: "workouts", from: "2026-11-06", to: "2026-12-03", workouts: [] })).toBe("Nothing logged from 2026-11-06 to 2026-12-03.");
  });
});
