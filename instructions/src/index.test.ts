import { describe, expect, it } from "vitest";
import * as wording from "./index.ts";
import {
  API_NAMES,
  COACH_API,
  COACH_TOOLS,
  CUSTOM_INSTRUCTIONS,
  EXECUTE_TOOL,
  OPEN_COACH_GUIDE,
  SCREEN_TOOLS,
  SCREEN_TOOL_NAMES,
  SERVER_INSTRUCTIONS,
  SKILL_DESCRIPTION,
  TOOL_NAMES,
  executeToolDescription,
  openCoachText,
} from "./index.ts";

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

  it("marks every tool but execute read-only, and execute as the one that writes and can replace a plan", () => {
    for (const tool of COACH_TOOLS) {
      expect(tool.annotations.readOnlyHint).toBe(tool.name !== TOOL_NAMES.execute);
      expect(tool.annotations.destructiveHint).toBe(tool.name === TOOL_NAMES.execute);
      expect(tool.annotations.openWorldHint).toBe(false);
    }
  });

  it("has one screen tool per name, none clashing with the model's, each a write that never destroys", () => {
    expect(SCREEN_TOOLS.map((t) => t.name)).toEqual(Object.values(SCREEN_TOOL_NAMES));
    for (const tool of SCREEN_TOOLS) {
      expect(tool.name).toMatch(/^screen_[a-z_]+$/);
      expect(tool.description.length).toBeGreaterThan(30);
      expect(tool.annotations).toEqual({ readOnlyHint: false, destructiveHint: false, idempotentHint: false, openWorldHint: false });
      for (const text of Object.values(tool.inputs)) expect(text.length).toBeGreaterThan(5);
    }
  });

  it("has one API method per name, in order, each saying what it returns", () => {
    expect(COACH_API.map((m) => m.name)).toEqual(Object.values(API_NAMES));
    for (const method of COACH_API) {
      expect(method.description.length).toBeGreaterThan(30);
      expect(method.returns.length).toBeGreaterThan(5);
      for (const text of Object.values(method.inputs)) expect(text.length).toBeGreaterThan(5);
    }
  });

  it("builds execute's description from the short one, an example and the generated types", () => {
    const description = executeToolDescription("declare const coach: {}");
    expect(description.startsWith(EXECUTE_TOOL.description)).toBe(true);
    expect(description).toContain("await coach.planWeek(");
    expect(description.endsWith("declare const coach: {}")).toBe(true);
  });

  it("puts every rule ChatGPT needs in the first 512 characters of the server instructions", () => {
    const head = SERVER_INSTRUCTIONS.slice(0, 512);
    for (const phrase of ["open_coach", "start of every conversation", "injuries", "execute", "one week at a time", "coach.planWeek", "today and this week", "coach.logWorkout", "short", "Never store", "passwords"]) {
      expect(head).toContain(phrase);
    }
  });

  it("covers onboarding, injuries, one-week planning, short replies and logging in the guide", () => {
    for (const phrase of ["never a beginner", "execute", "show_workout", "felt really good", "coach.saveProfile", "coach.logInjury", "coach.planWeek", "one week at a time", "rehab", "coach.logSet", "coach.logWorkout", "coach.remember", "Keep it short", "physio"]) {
      expect(OPEN_COACH_GUIDE).toContain(phrase);
    }
    expect(OPEN_COACH_GUIDE).toContain("Who would you like to train like if you could have anyone in their prime?");
    for (const coach of ["Alex Ferguson", "David Goggins", "Phil Jackson", "Arsene Wenger", "Encore40"]) expect(OPEN_COACH_GUIDE).toContain(coach);
    for (const old of ["**Goals:**", "**Time:**", "**Equipment:**"]) expect(OPEN_COACH_GUIDE).not.toContain(old);
  });

  it("explains the wiki: what goes where, and how to ingest, query, reorganise and lint", () => {
    for (const phrase of ["## The wiki", "wiki/SCHEMA.md", "wiki/index.md", "read_wiki", "coach.appendLog", "coach.movePage", "planning warns from the injury record", "Never store applies to the wiki too"]) {
      expect(OPEN_COACH_GUIDE).toContain(phrase);
    }
    for (const step of ["Ingest", "Query", "Reorganise", "Lint"]) expect(OPEN_COACH_GUIDE).toContain(`**${step}:**`);
  });

  it("only names tools and API methods that exist", () => {
    const tools = new Set<string>(Object.values(TOOL_NAMES));
    const methods = new Set<string>(Object.values(API_NAMES));
    const texts = [OPEN_COACH_GUIDE, wording.SKILL_BODY, SERVER_INSTRUCTIONS, ...Object.values(CUSTOM_INSTRUCTIONS), ...COACH_API.map((m) => m.description)];
    for (const text of texts) {
      for (const [word] of text.matchAll(/\b(?:open|save|log|update|plan|get|search|add)_[a-z]+\b/g)) expect(tools.has(word), word).toBe(true);
      for (const [, name] of text.matchAll(/\bcoach\.([a-zA-Z]+)/g)) expect(methods.has(name), name).toBe(true);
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
