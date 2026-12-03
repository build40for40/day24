import { env } from "cloudflare:workers";
import { afterEach, describe, expect, it, vi } from "vitest";
import { createClient } from "./claude";
import {
  consolidate,
  CONSOLIDATE_EVERY_REFLECTIONS,
  CONSOLIDATE_OVER_LINES,
  consolidateIfDue,
  consolidationRequest,
  needsConsolidation,
  readLearned,
} from "./consolidation";
import { remember } from "./memory/profile";
import { readFile, versionsOf } from "./memory/vault";
import { isRetryable, ReflectionError, writeReflection } from "./reflection";
import { jsonReply, mockClaude, withSql } from "./testing";
import { logWorkout } from "./training";
import { isCoachError } from "./contract";

afterEach(() => {
  vi.restoreAllMocks();
});

const NOW = new Date("2026-12-03T14:05:00Z");
const MODEL = "claude-fake-opus";
const client = () => createClient(env.ANTHROPIC_API_KEY);
const direct = <T>(fn: () => T) => fn();
const learned = { facts: ["- Trains on fake Mondays (remembered 2026-11-01)", "- Trains on fake Tuesdays now ([[sessions/2026-12-01-wk_fakefake01]])"], lessons: ["- Lists land better than paragraphs"] };

/** Logs and reflects on `count` fake workouts, each adding a fact and a lesson. */
function reflectOn(sql: SqlStorage, count: number): void {
  for (let i = 0; i < count; i++) {
    const workout = logWorkout(sql, { kind: "gym", title: `Fake session ${i}`, rpe: 7 }, NOW);
    if (isCoachError(workout)) throw new Error(workout.message);
    writeReflection(sql, workout, { summary: "Fake.", facts: [`Fake fact ${i}`], lessons: [`Fake lesson ${i}`], injury_signals: [] }, NOW.toISOString());
    sql.exec("UPDATE workouts SET reflected_at = ? WHERE id = ?", NOW.toISOString(), workout.id);
  }
}

describe("needsConsolidation", () => {
  it("waits for enough reflections, unless a list has grown too long", () => {
    expect(needsConsolidation(learned, CONSOLIDATE_EVERY_REFLECTIONS - 1)).toBe(false);
    expect(needsConsolidation(learned, CONSOLIDATE_EVERY_REFLECTIONS)).toBe(true);
    const long = { facts: Array.from({ length: CONSOLIDATE_OVER_LINES + 1 }, (_, i) => `- Fake fact ${i}`), lessons: [] };
    expect(needsConsolidation(long, 1)).toBe(true);
    expect(needsConsolidation(long, 0)).toBe(false);
    expect(needsConsolidation({ facts: [], lessons: [] }, CONSOLIDATE_EVERY_REFLECTIONS)).toBe(false);
  });
});

describe("consolidate", () => {
  it("sends both lists without their tags, oldest first", () => {
    const request = consolidationRequest(learned, MODEL);
    expect(request).toMatchObject({ model: MODEL, output_config: { effort: "high", format: { type: "json_schema" } } });
    expect(request.messages[0].content).toBe("# Facts about the person\n\n- Trains on fake Mondays\n- Trains on fake Tuesdays now\n\n# Lessons on how to coach them\n\n- Lists land better than paragraphs");
  });

  it("checks and tidies what Opus returns", async () => {
    mockClaude(jsonReply({ facts: [" Trains on fake   Tuesdays now ", "trains on fake tuesdays now"], lessons: ["Lists land better than paragraphs", " "] }));
    const result = await consolidate(client(), learned, MODEL);
    expect(result.learned).toEqual({ facts: ["Trains on fake Tuesdays now"], lessons: ["Lists land better than paragraphs"] });
  });

  it("fails for good on output off the schema", async () => {
    mockClaude(jsonReply({ facts: ["Trains on fake Tuesdays"] }));
    const failure = await consolidate(client(), learned, MODEL).catch((e) => e);
    expect(failure).toBeInstanceOf(ReflectionError);
    expect(isRetryable(failure)).toBe(false);
  });
});

describe("consolidateIfDue", () => {
  it("does nothing until enough workouts were reflected on", async () => {
    const claude = mockClaude();
    await withSql(async (sql) => {
      reflectOn(sql, CONSOLIDATE_EVERY_REFLECTIONS - 1);
      await consolidateIfDue(sql, direct, client(), MODEL, NOW);
    });
    expect(claude.requests).toEqual([]);
  });

  it("rewrites both lists without tags, keeping their own words and anything added during the call", async () => {
    let added: () => void = () => {};
    const call = new Promise<void>((resolve) => (added = resolve));
    const claude = mockClaude({ content: [{ type: "text", text: JSON.stringify({ facts: ["Fake facts 0 to 4"], lessons: ["Fake lessons 0 to 4"] }) }], after: call });
    const result = await withSql(async (sql) => {
      remember(sql, "Fake remembered before", NOW);
      reflectOn(sql, CONSOLIDATE_EVERY_REFLECTIONS);
      const running = consolidateIfDue(sql, direct, client(), MODEL, NOW);
      remember(sql, "Fake remembered during the call", NOW);
      added();
      await running;
      return { user: readFile(sql, "USER.md")!.body, memory: readFile(sql, "MEMORY.md")!.body, actors: versionsOf(sql, "USER.md").map((v) => v.actor), again: (await consolidateIfDue(sql, direct, client(), MODEL, NOW), readLearned(sql)) };
    });
    expect(claude.requests).toHaveLength(1);
    expect(claude.requests[0].messages[0].content).toContain("- Fake remembered before\n- Fake fact 0\n");
    expect(result.user).toBe("## Learned\n\n- Fake facts 0 to 4\n- Fake remembered during the call (remembered 2026-12-03)\n");
    expect(result.memory).toBe("# Memory\n\n## Lessons\n\n- Fake lessons 0 to 4\n");
    expect(result.actors[0]).toBe("consolidation");
    expect(result.again.facts).toHaveLength(2);
  });

  it("is tried once per batch, and a failure leaves memory as it was", async () => {
    const claude = mockClaude({ content: [], stop_reason: "refusal" });
    const result = await withSql(async (sql) => {
      reflectOn(sql, CONSOLIDATE_EVERY_REFLECTIONS);
      const before = readLearned(sql);
      await consolidateIfDue(sql, direct, client(), MODEL, NOW);
      await consolidateIfDue(sql, direct, client(), MODEL, NOW);
      return { before, after: readLearned(sql) };
    });
    expect(claude.requests).toHaveLength(1);
    expect(result.after).toEqual(result.before);
    expect(result.after.facts).toHaveLength(CONSOLIDATE_EVERY_REFLECTIONS);
  });
});
