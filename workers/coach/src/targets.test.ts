import { describe, expect, it } from "vitest";
import type { SetLog, WorkoutItem } from "./contract";
import { formatTarget, targetFor } from "./targets";

const item = (fields: Partial<WorkoutItem> = {}): WorkoutItem => ({
  id: "it_fake",
  position: 0,
  block: null,
  exercise_slug: "back-squat",
  exercise_name: "Back squat",
  sets: 3,
  reps_min: 5,
  reps_max: null,
  per_side: false,
  load_kg: 60,
  duration_s: null,
  distance_m: null,
  rest_s: 120,
  rpe: null,
  tempo: null,
  note: "",
  ...fields,
});

const set = (fields: Partial<SetLog> = {}): SetLog => ({
  id: "st_fake",
  workout_id: "wk_fake",
  item_id: "it_fake",
  exercise_slug: "back-squat",
  exercise_name: "Back squat",
  set_number: 1,
  reps: 5,
  load_kg: 60,
  duration_s: null,
  distance_m: null,
  rpe: null,
  pain: null,
  note: "",
  logged_at: "2026-12-03T10:00:00.000Z",
  ...fields,
});

describe("targetFor", () => {
  it("starts with the plan when nothing is logged", () => {
    expect(targetFor(item(), [], [])).toMatchObject({ done: 0, set_number: 1, sets: 3, reps_min: 5, load_kg: 60, rest_s: 120, why: null });
  });

  it("goes up 2.5 kg after an easy set and holds after a hard one", () => {
    expect(targetFor(item(), [set({ rpe: 6 })], [])).toMatchObject({ set_number: 2, load_kg: 62.5, why: "Last set felt easy (RPE 6), so 2.5 kg more." });
    expect(targetFor(item(), [set({ rpe: 9, load_kg: 62.5 })], [])).toMatchObject({ load_kg: 62.5, why: "Last set was hard (RPE 9), so the same weight." });
  });

  it("goes lighter after missed reps and eases off after pain", () => {
    expect(targetFor(item(), [set({ reps: 3 })], [])).toMatchObject({ load_kg: 57.5, why: "3 of 5 reps last set, so a little lighter." });
    expect(targetFor(item(), [set({ pain: 5, rpe: 5 })], [])).toMatchObject({ load_kg: 55, why: "Pain 5/10 last set, so ease off. Stop if it gets worse." });
  });

  it("keeps the weight they actually used", () => {
    expect(targetFor(item(), [set({ load_kg: 65, rpe: 8 })], [])).toMatchObject({ load_kg: 65, why: "Same weight as your last set." });
    expect(targetFor(item(), [set({ rpe: 8 })], [])).toMatchObject({ load_kg: 60, why: null });
  });

  it("starts heavier when last session was easy at the planned weight, and lighter when it hurt", () => {
    const easy = [set({ rpe: 6 }), set({ set_number: 2, rpe: 7 })];
    expect(targetFor(item(), [], easy)).toMatchObject({ load_kg: 62.5, why: "Last time was easy at 60 kg, so 2.5 kg more." });
    expect(targetFor(item(), [], [set({ rpe: 6 }), set({ set_number: 2, reps: 4, rpe: 7 })])).toMatchObject({ load_kg: 60, why: null });
    expect(targetFor(item(), [], [set()])).toMatchObject({ load_kg: 60, why: null });
    expect(targetFor(item(), [], [set({ pain: 4 })])).toMatchObject({ load_kg: 55, why: "It hurt last time (pain 4/10), so start lighter." });
  });

  it("only flags pain on unloaded work", () => {
    const plank = item({ load_kg: null, reps_min: null, duration_s: 45 });
    expect(targetFor(plank, [set({ load_kg: null, reps: null, duration_s: 45, rpe: 5 })], [])).toMatchObject({ load_kg: null, duration_s: 45, why: null });
    expect(targetFor(plank, [set({ load_kg: null, reps: null, duration_s: 45, pain: 6 })], [])).toMatchObject({ load_kg: null, why: expect.stringContaining("Pain 6/10") });
  });
});

describe("formatTarget", () => {
  it("says which set is next and what it is, or that they're all done", () => {
    expect(formatTarget(targetFor(item(), [set({ rpe: 6 })], []))).toBe("set 2 of 3: 5 × 62.5 kg");
    expect(formatTarget(targetFor(item({ reps_min: 8, reps_max: 10, load_kg: null, per_side: true, sets: null }), [], []))).toBe("set 1: 8-10 per side");
    expect(formatTarget(targetFor(item({ sets: 1 }), [set()], []))).toBe("done");
    expect(formatTarget(targetFor(item({ sets: 2 }), [set(), set({ set_number: 2 })], []))).toBe("all 2 sets done");
  });
});
