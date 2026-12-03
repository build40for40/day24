import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { COACH_TOOLS, SERVER_INSTRUCTIONS } from "@day24/instructions";
import { callMcp, fakeInjury, fakeUser, mockWorkos, signInToMcp, type WorkosMock } from "../testing";
import { londonDate } from "../time";

let workos: WorkosMock;
beforeEach(() => {
  workos = mockWorkos();
});
afterEach(() => {
  vi.restoreAllMocks();
});

interface ToolResult {
  text: string;
  isError: boolean;
}

async function callTool(token: string, name: string, args: Record<string, unknown> = {}): Promise<ToolResult> {
  const { result, error } = await (await callMcp(token, "tools/call", { name, arguments: args })).rpc();
  if (error) throw new Error(`${name} failed: ${error.message}`);
  return { text: result.content.map((part: { text: string }) => part.text).join("\n"), isError: result.isError === true };
}

const idIn = (text: string, prefix: string) => text.match(new RegExp(`\\b${prefix}_[a-z0-9]{10}\\b`))?.[0] ?? "";

describe("the MCP server", () => {
  it("introduces itself as the coach, with the server instructions", async () => {
    const token = await signInToMcp(fakeUser(), workos);
    const { result } = await (await callMcp(token, "initialize", { protocolVersion: "2025-11-25", capabilities: {}, clientInfo: { name: "Fake MCP client", version: "0.0.0" } })).rpc();
    expect(result.serverInfo.name).toBe("day24-coach");
    expect(result.instructions).toBe(SERVER_INSTRUCTIONS);
  });

  it("lists exactly the spec's tools, with their hints and one described input per contract field", async () => {
    const token = await signInToMcp(fakeUser(), workos);
    const { tools } = (await (await callMcp(token, "tools/list")).rpc()).result;
    expect(tools.map((tool: { name: string }) => tool.name)).toEqual(COACH_TOOLS.map((tool) => tool.name));
    for (const expected of COACH_TOOLS) {
      const listed = tools.find((tool: { name: string }) => tool.name === expected.name);
      expect(listed.title).toBe(expected.title);
      expect(listed.annotations).toMatchObject(expected.annotations);
      const properties: Record<string, { description?: string }> = listed.inputSchema.properties ?? {};
      expect(Object.keys(properties).sort(), expected.name).toEqual(Object.keys(expected.inputs).sort());
      for (const [key, description] of Object.entries(expected.inputs)) expect(properties[key].description).toBe(description);
    }
    const readOnly = tools.filter((tool: { annotations: { readOnlyHint: boolean } }) => tool.annotations.readOnlyHint).map((tool: { name: string }) => tool.name);
    expect(readOnly.sort()).toEqual(["get_exercise", "get_history", "get_week", "open_coach", "recall", "search_exercises"]);
  });

  it("refuses a tool call without a token", async () => {
    const response = await callMcp(null, "tools/call", { name: "open_coach", arguments: {} });
    expect(response.status).toBe(401);
  });

  it("coaches one person from onboarding to history, and shows none of it to anyone else", async () => {
    const alice = await signInToMcp(fakeUser(), workos);
    const today = londonDate(new Date());

    expect((await callTool(alice, "open_coach")).text).toContain("Needed: ask the onboarding questions");

    const profile = await callTool(alice, "save_profile", { goals: ["Fake goal: get the fake serve back"], sports: ["tennis"], days_per_week: 3, session_minutes: 60 });
    expect(profile.text).toContain("Saved their profile.");
    expect(profile.text).toContain("Onboarding: done.");

    const injury = await callTool(alice, "log_injury", fakeInjury());
    expect(injury.text).toMatch(/^Logged injury in_[a-z0-9]{10}\./);
    const injuryId = idIn(injury.text, "in");

    const search = await callTool(alice, "search_exercises", { query: "back squat" });
    expect(search.text).toContain("- back-squat · Back squat");
    expect(search.text).toContain(`! Back squat loads the knee, and "Fake left knee" (${injuryId}, active, left side) is there.`);

    const unknown = await callTool(alice, "plan_week", { program_title: "Fake program", workouts: [{ date: today, kind: "gym", title: "Fake", items: [{ exercise_slug: "fake-nothing" }] }] });
    expect(unknown).toEqual({ isError: true, text: "Unknown exercises: fake-nothing. Use search_exercises, or add_exercise for their own." });

    const plan = await callTool(alice, "plan_week", {
      program_title: "Fake program",
      focus: "Fake focus",
      workouts: [{ date: today, kind: "gym", title: "Fake lower body", items: [{ exercise_slug: "back-squat", sets: 3, reps: 5, load_kg: 60 }, { exercise_slug: "spanish-squat", sets: 3, reps: "10-12" }] }],
    });
    expect(plan.isError).toBe(false);
    expect(plan.text).toContain("Injury warnings (the plan was saved, decide whether to change it):");
    expect(plan.text).toContain("- Back squat on ");
    expect(plan.text).not.toContain("- Spanish squat");
    const workoutId = idIn(plan.text, "wk");

    const week = await callTool(alice, "get_week");
    expect(week.text).toContain(`${workoutId} · gym · Fake lower body · planned`);
    expect(week.text).toContain("Program: Fake program");

    const logged = await callTool(alice, "log_workout", { workout_id: workoutId, as_planned: true, rpe: 7, feedback: "Fake feedback: the fake squats felt strong" });
    expect(logged.text).toContain(`Logged ${workoutId} as done.`);
    expect(logged.text).toContain("Back squat: 5 × 60 kg; 5 × 60 kg; 5 × 60 kg");

    const history = await callTool(alice, "get_history", { exercise_slug: "back-squat" });
    expect(history.text).toContain(`Best: 60 kg × 5 on ${today}`);

    const brief = (await callTool(alice, "open_coach")).text;
    expect(brief).toContain("## Where they are now");
    expect(brief).toContain("Goals: Fake goal: get the fake serve back");
    expect(brief).toContain("Fake left knee");
    expect(brief).toContain("Fake lower body · done");
    expect(brief).toContain('"Fake feedback: the fake squats felt strong"');
    expect(brief).toContain(`Done on ${today}.`);

    const bob = await signInToMcp(fakeUser(), workos);
    const theirs = (await callTool(bob, "open_coach")).text;
    for (const secret of ["Fake goal", "Fake left knee", "Fake lower body", workoutId]) expect(theirs).not.toContain(secret);
    expect((await callTool(bob, "get_week")).text).toMatch(/^No plan for the week of/);
    expect(await callTool(bob, "update_injury", { injury_id: injuryId, status: "healed" })).toMatchObject({ isError: true });
  });

  it("logs set by set and remembers what it's told once", async () => {
    const token = await signInToMcp(fakeUser(), workos);
    const today = londonDate(new Date());
    const plan = await callTool(token, "plan_week", { program_title: "Fake program", workouts: [{ date: today, kind: "gym", title: "Fake pulls", items: [{ exercise_slug: "pull-up", sets: 3, reps: 8 }] }] });
    const itemId = idIn(plan.text, "it");
    expect((await callTool(token, "log_set", { item_id: itemId, reps: 8 })).text).toMatch(/^Logged set 1 of Pull-up in wk_[a-z0-9]{10}: 8 reps\. 2 of 3 planned sets left\.$/);

    expect((await callTool(token, "remember", { fact: "Fake fact: plays fake league tennis on Tuesdays" })).text).toBe("Remembered.");
    expect((await callTool(token, "remember", { fact: "fake fact: plays fake league tennis on tuesdays" })).text).toBe("Already known.");
    expect((await callTool(token, "recall", { query: "fake league tennis" })).text).toContain("## USER.md");
  });

  it("asks search_exercises for a query or a filter", async () => {
    const token = await signInToMcp(fakeUser(), workos);
    expect(await callTool(token, "search_exercises")).toEqual({ isError: true, text: "Send a query or at least one filter." });
  });
});
