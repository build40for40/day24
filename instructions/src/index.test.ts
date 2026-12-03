import { describe, expect, it } from "vitest";
import * as wording from "./index.ts";
import { COACH_TOOLS, CUSTOM_INSTRUCTIONS, OPEN_COACH_GUIDE, SERVER_INSTRUCTIONS, SKILL_DESCRIPTION, TOOL_NAMES, openCoachText } from "./index.ts";

function allText(value: unknown): string[] {
  if (typeof value === "string") return [value];
  if (Array.isArray(value)) return value.flatMap(allText);
  if (value && typeof value === "object") return Object.values(value).flatMap(allText);
  return [];
}

describe("the coach's wording", () => {
  it("never joins clauses with an em or en dash", () => {
    for (const text of allText(wording)) expect(text).not.toMatch(/[–—]/);
  });

  it("has one tool per name, in order, each with a short description and a description for every input", () => {
    expect(COACH_TOOLS.map((t) => t.name)).toEqual(Object.values(TOOL_NAMES));
    expect(new Set(COACH_TOOLS.map((t) => t.name)).size).toBe(COACH_TOOLS.length);
    for (const tool of COACH_TOOLS) {
      expect(tool.name).toMatch(/^[a-z][a-z_]*$/);
      expect(tool.description.length).toBeGreaterThan(30);
      expect(tool.description.length).toBeLessThanOrEqual(300);
      for (const text of Object.values(tool.inputs)) expect(text.length).toBeGreaterThan(5);
    }
  });

  it("marks reading tools read-only, plan_week as the only destructive one and everything else as a write", () => {
    const readers = [TOOL_NAMES.open, TOOL_NAMES.recall, TOOL_NAMES.searchExercises, TOOL_NAMES.getExercise, TOOL_NAMES.getWeek, TOOL_NAMES.getHistory];
    for (const tool of COACH_TOOLS) {
      expect(tool.annotations.readOnlyHint).toBe(readers.includes(tool.name as never));
      expect(tool.annotations.destructiveHint).toBe(tool.name === TOOL_NAMES.planWeek);
      expect(tool.annotations.openWorldHint).toBe(false);
    }
  });

  it("puts every rule ChatGPT needs in the first 512 characters of the server instructions", () => {
    const head = SERVER_INSTRUCTIONS.slice(0, 512);
    for (const phrase of ["open_coach", "start of every conversation", "injuries", "one week at a time", "plan_week", "today and this week", "log_workout", "short", "Never store", "passwords"]) {
      expect(head).toContain(phrase);
    }
  });

  it("covers onboarding, injuries, one-week planning, short replies and logging in the guide", () => {
    for (const phrase of ["aren't a beginner", "save_profile", "log_injury", "plan_week", "one week at a time", "rehab", "log_set", "log_workout", "remember", "Keep it short", "physio"]) {
      expect(OPEN_COACH_GUIDE).toContain(phrase);
    }
    for (const question of ["Goals", "Sports", "Time", "Equipment", "Injuries", "Inspiration"]) expect(OPEN_COACH_GUIDE).toContain(`**${question}:**`);
  });

  it("only names tools that exist", () => {
    const names = new Set<string>(Object.values(TOOL_NAMES));
    for (const text of [OPEN_COACH_GUIDE, wording.SKILL_BODY, SERVER_INSTRUCTIONS, ...Object.values(CUSTOM_INSTRUCTIONS)]) {
      for (const [word] of text.matchAll(/\b(?:open|save|log|update|plan|get|search|add)_[a-z]+\b/g)) expect(names.has(word), word).toBe(true);
    }
  });

  it("keeps the skill description within Claude's limit and the custom lines short enough to paste", () => {
    expect(SKILL_DESCRIPTION.length).toBeLessThanOrEqual(1024);
    expect(CUSTOM_INSTRUCTIONS.claude.length).toBeLessThan(500);
    expect(CUSTOM_INSTRUCTIONS.chatgpt.length).toBeLessThan(500);
  });

  it("returns the guide followed by the brief", () => {
    expect(openCoachText("It's Thursday.")).toBe(`${OPEN_COACH_GUIDE}\n\n## Where they are now\n\nIt's Thursday.`);
  });
});
