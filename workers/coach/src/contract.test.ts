import { describe, expect, it } from "vitest";
import {
  COACH_ERROR_STATUS,
  coachError,
  EMPTY_PROFILE,
  injuryInput,
  isCoachError,
  isoDate,
  logWorkoutInput,
  planWeekInput,
  prescriptionInput,
  profilePatch,
  slug,
  updateInjuryInput,
  wikiPath,
} from "./contract";

describe("input schemas", () => {
  it("takes a prescription with a rep range, a fixed count or a tempo, and refuses one out of bounds", () => {
    expect(prescriptionInput.parse({ exercise_slug: " Back-Squat ", sets: 4, reps: "6-8", tempo: "3-1-1-0" })).toMatchObject({ exercise_slug: "back-squat", reps: "6-8" });
    expect(prescriptionInput.safeParse({ exercise_slug: "back-squat", reps: 8 }).success).toBe(true);
    expect(prescriptionInput.safeParse({ exercise_slug: "back-squat", sets: 21 }).success).toBe(false);
    expect(prescriptionInput.safeParse({ exercise_slug: "back-squat", reps: "eight" }).success).toBe(false);
    expect(prescriptionInput.safeParse({ exercise_slug: "back-squat", tempo: "slow" }).success).toBe(false);
    expect(prescriptionInput.safeParse({ exercise_slug: "back_squat" }).success).toBe(false);
  });

  it("only takes real dates and kebab-case slugs", () => {
    expect(isoDate.safeParse("2026-12-03").success).toBe(true);
    expect(isoDate.safeParse("2026-02-30").success).toBe(false);
    expect(slug.safeParse("my-fake-row").success).toBe(true);
    expect(slug.safeParse("my--fake").success).toBe(false);
  });

  it("only takes wiki paths that stay under wiki/ and end .md", () => {
    expect(wikiPath.parse(" wiki/tennis/serve-toss.md ")).toBe("wiki/tennis/serve-toss.md");
    expect(wikiPath.safeParse("wiki/SCHEMA.md").success).toBe(true);
    for (const path of ["USER.md", "sessions/x.md", "wiki/../USER.md", "/wiki/x.md", "wiki/x", "wiki/a b.md", "wiki/a/b/c/d/e/f.md"]) expect(wikiPath.safeParse(path).success, path).toBe(false);
  });

  it("keeps profile answers inside the closed lists", () => {
    expect(profilePatch.safeParse({ level: "returning", preferred_days: ["mon", "thu"], equipment: ["dumbbell", "racket"] }).success).toBe(true);
    expect(profilePatch.safeParse({ level: "beginner" }).success).toBe(false);
    expect(profilePatch.safeParse({ preferred_days: ["monday"] }).success).toBe(false);
    expect(profilePatch.safeParse({ days_per_week: 8 }).success).toBe(false);
  });

  it("needs an injury to name at least one area, and lets an update change any field", () => {
    expect(injuryInput.safeParse({ title: "Fake left knee", areas: [] }).success).toBe(false);
    expect(injuryInput.safeParse({ title: "Fake left knee", areas: ["knee"], avoid_patterns: ["jump"] }).success).toBe(true);
    expect(updateInjuryInput.safeParse({ injury_id: "in_abcdefghij", status: "healed" }).success).toBe(true);
    expect(updateInjuryInput.safeParse({ status: "healed" }).success).toBe(false);
  });

  it("caps a week at 14 workouts and a log at 80 sets", () => {
    const workout = { date: "2026-12-03", kind: "gym", title: "Fake legs" };
    expect(planWeekInput.safeParse({ workouts: Array(14).fill(workout) }).success).toBe(true);
    expect(planWeekInput.safeParse({ workouts: Array(15).fill(workout) }).success).toBe(false);
    expect(logWorkoutInput.safeParse({ sets: Array(81).fill({ reps: 5 }) }).success).toBe(false);
  });
});

describe("coach errors", () => {
  it("maps each code to its HTTP status", () => {
    expect(COACH_ERROR_STATUS.workout_not_found).toBe(404);
    expect(COACH_ERROR_STATUS.exercise_exists).toBe(409);
    expect(COACH_ERROR_STATUS.workout_done).toBe(409);
    expect(COACH_ERROR_STATUS.unknown_exercises).toBe(400);
  });

  it("tells a coach error from anything else", () => {
    expect(coachError("unknown_exercises", "Unknown exercises: fake-lift.", ["fake-lift"])).toEqual({ error: "unknown_exercises", message: "Unknown exercises: fake-lift.", slugs: ["fake-lift"] });
    expect(isCoachError(coachError("nothing_to_change", "Nothing to change."))).toBe(true);
    expect(isCoachError({ error: "made_up", message: "Fake." })).toBe(false);
    expect(isCoachError({ error: "invalid_input" })).toBe(false);
    expect(isCoachError(EMPTY_PROFILE)).toBe(false);
    expect(isCoachError(null)).toBe(false);
  });
});
