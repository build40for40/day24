import { describe, expect, it } from "vitest";
import { BODY_AREAS, DIFFICULTIES, EQUIPMENT, LOAD_KINDS, METRICS, MODALITIES, MOVEMENT_PATTERNS, MUSCLES, TENNIS_SKILLS, slug as slugSchema } from "../contract";
import { CATALOGUE } from "./data";

const bySlug = new Map(CATALOGUE.map((exercise) => [exercise.slug, exercise]));
const inModality = (...modalities: string[]) => CATALOGUE.filter((exercise) => modalities.includes(exercise.modality));
const within = (values: readonly string[], allowed: readonly string[]) => values.every((value) => allowed.includes(value));

describe("CATALOGUE", () => {
  it("has unique kebab-case slugs that never start with my-", () => {
    expect(bySlug.size).toBe(CATALOGUE.length);
    for (const { slug } of CATALOGUE) {
      expect(slugSchema.safeParse(slug).success, slug).toBe(true);
      expect(slug.startsWith("my-"), slug).toBe(false);
    }
  });

  it("only uses the contract's vocabularies", () => {
    for (const e of CATALOGUE) {
      expect(MODALITIES, e.slug).toContain(e.modality);
      expect(MOVEMENT_PATTERNS, e.slug).toContain(e.movement_pattern);
      expect(LOAD_KINDS, e.slug).toContain(e.load_kind);
      expect(DIFFICULTIES, e.slug).toContain(e.difficulty);
      expect(within(e.primary_muscles, MUSCLES), e.slug).toBe(true);
      expect(within(e.secondary_muscles, MUSCLES), e.slug).toBe(true);
      expect(within(e.equipment, EQUIPMENT), e.slug).toBe(true);
      expect(within(e.default_metrics, METRICS), e.slug).toBe(true);
      expect(within(e.body_areas_stressed, BODY_AREAS), e.slug).toBe(true);
      expect(within(e.trains, TENNIS_SKILLS), e.slug).toBe(true);
    }
  });

  it("fills every field", () => {
    for (const e of CATALOGUE) {
      expect(e.name.length, e.slug).toBeGreaterThan(2);
      expect(e.overview.length, e.slug).toBeGreaterThan(30);
      expect(e.instructions.length, e.slug).toBeGreaterThanOrEqual(3);
      expect(e.instructions.length, e.slug).toBeLessThanOrEqual(8);
      expect(e.cues.length, e.slug).toBeGreaterThanOrEqual(2);
      expect(e.cues.length, e.slug).toBeLessThanOrEqual(5);
      expect(e.primary_muscles.length, e.slug).toBeGreaterThan(0);
      expect(e.equipment.length, e.slug).toBeGreaterThan(0);
      expect(e.default_metrics.length, e.slug).toBeGreaterThan(0);
      expect(e.body_areas_stressed.length, e.slug).toBeGreaterThan(0);
      expect(e.substitutes.length, e.slug).toBeGreaterThan(0);
    }
  });

  it("only substitutes exercises that exist, never itself", () => {
    for (const e of CATALOGUE) {
      for (const substitute of e.substitutes) {
        expect(bySlug.has(substitute), `${e.slug} -> ${substitute}`).toBe(true);
        expect(substitute).not.toBe(e.slug);
      }
    }
  });

  it("has the mix the spec asks for", () => {
    expect(CATALOGUE.length).toBeGreaterThanOrEqual(120);
    expect(inModality("strength", "power").length).toBeGreaterThanOrEqual(45);
    expect(inModality("conditioning", "cardio").length).toBeGreaterThanOrEqual(15);
    expect(inModality("mobility").length).toBeGreaterThanOrEqual(20);
    expect(inModality("rehab").length).toBeGreaterThanOrEqual(20);
    expect(inModality("tennis").length).toBeGreaterThanOrEqual(25);
  });

  it("covers every rehab area at least twice", () => {
    for (const area of ["shoulder", "elbow", "wrist_hand", "lower_back", "hip", "knee", "calf_achilles", "ankle_foot"] as const) {
      expect(inModality("rehab").filter((e) => e.body_areas_stressed.includes(area)).length, area).toBeGreaterThanOrEqual(2);
    }
  });

  it("gives every strength exercise two substitutes and every tennis drill something to train", () => {
    for (const e of inModality("strength", "power")) expect(e.substitutes.length, e.slug).toBeGreaterThanOrEqual(2);
    for (const e of inModality("tennis")) expect(e.trains.length, e.slug).toBeGreaterThan(0);
    for (const e of CATALOGUE.filter((e) => e.modality !== "tennis")) expect(e.trains, e.slug).toEqual([]);
  });

  it("is honest about what the key lifts and drills stress", () => {
    expect(bySlug.get("overhead-press")!.body_areas_stressed).toContain("shoulder");
    expect(bySlug.get("tennis-serve-practice")!.body_areas_stressed).toEqual(expect.arrayContaining(["shoulder", "elbow"]));
    expect(bySlug.get("back-squat")!.body_areas_stressed).toContain("knee");
    expect(bySlug.get("copenhagen-plank")!.body_areas_stressed).toContain("groin");
  });

  it("has the slugs the tests and demo rely on", () => {
    for (const slug of ["back-squat", "goblet-squat", "romanian-deadlift", "bench-press", "pull-up", "front-plank", "copenhagen-plank", "spanish-squat", "wrist-extensor-eccentric", "tennis-serve-practice", "tennis-match-play", "split-step-reaction-drill"]) {
      expect(bySlug.has(slug), slug).toBe(true);
    }
  });

  it("names rehab exercises for their area in the overview", () => {
    for (const e of inModality("rehab")) expect(e.overview, e.slug).toMatch(/^Rehab (and prehab )?for the /);
  });

  it("avoids em and en dashes in prose", () => {
    for (const e of CATALOGUE) expect(JSON.stringify(e), e.slug).not.toMatch(/[–—]/);
  });
});
