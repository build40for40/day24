import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { COACH_TOOLS, SCREEN_TOOLS, SERVER_INSTRUCTIONS, executeToolDescription } from "@day24/instructions";
import { callMcp, fakeInjury, fakeUser, mockWorkos, signInToMcp, type WorkosMock } from "../testing";
import { londonDate } from "../time";
import { API_TYPES } from "./api";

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
  data?: any;
}

async function callTool(token: string, name: string, args: Record<string, unknown> = {}): Promise<ToolResult> {
  const { result, error } = await (await callMcp(token, "tools/call", { name, arguments: args })).rpc();
  if (error) throw new Error(`${name} failed: ${error.message}`);
  return { text: result.content.map((part: { text: string }) => part.text).join("\n"), isError: result.isError === true, data: result.structuredContent };
}

/** Runs a script that should succeed, and returns what it returned. */
async function execute(token: string, code: string): Promise<any> {
  const { text, isError } = await callTool(token, "execute", { code });
  if (isError) throw new Error(text);
  return JSON.parse(text);
}

describe("the MCP server", () => {
  it("introduces itself as the coach, with the server instructions", async () => {
    const token = await signInToMcp(fakeUser(), workos);
    const { result } = await (await callMcp(token, "initialize", { protocolVersion: "2025-11-25", capabilities: {}, clientInfo: { name: "Fake MCP client", version: "0.0.0" } })).rpc();
    expect(result.serverInfo.name).toBe("day24-coach");
    expect(result.instructions).toBe(SERVER_INSTRUCTIONS);
  });

  it("lists the read tools, execute and the screen's taps, with their hints, one described input per contract field and the coach API in execute's description", async () => {
    const token = await signInToMcp(fakeUser(), workos);
    const { tools } = (await (await callMcp(token, "tools/list")).rpc()).result;
    expect(tools.map((tool: { name: string }) => tool.name).sort()).toEqual([...COACH_TOOLS, ...SCREEN_TOOLS].map((tool) => tool.name).sort());
    for (const expected of [...COACH_TOOLS, ...SCREEN_TOOLS]) {
      const listed = tools.find((tool: { name: string }) => tool.name === expected.name);
      expect(listed.title).toBe(expected.title);
      expect(listed.annotations).toMatchObject(expected.annotations);
      const properties: Record<string, { description?: string }> = listed.inputSchema.properties ?? {};
      expect(Object.keys(properties).sort(), expected.name).toEqual(Object.keys(expected.inputs).sort());
      for (const [key, description] of Object.entries(expected.inputs)) expect(properties[key].description).toBe(description);
    }
    const readOnly = tools.filter((tool: { annotations: { readOnlyHint: boolean } }) => tool.annotations.readOnlyHint).map((tool: { name: string }) => tool.name);
    expect(readOnly.sort()).toEqual(["get_exercise", "get_history", "get_week", "open_coach", "read_wiki", "recall", "search_exercises", "show_workout"]);
    expect(tools.find((tool: { name: string }) => tool.name === "execute").description).toBe(executeToolDescription(API_TYPES));
  });

  it("refuses a tool call without a token", async () => {
    const response = await callMcp(null, "tools/call", { name: "open_coach", arguments: {} });
    expect(response.status).toBe(401);
  });

  it("coaches one person from onboarding to history in a few scripts, and shows none of it to anyone else", async () => {
    const alice = await signInToMcp(fakeUser(), workos);
    const today = londonDate(new Date());

    expect((await callTool(alice, "open_coach")).text).toContain("Needed: first launch");

    const onboarded = await execute(alice, `async () => {
      const { profile } = await coach.saveProfile({ goals: ["Fake goal: get the fake serve back"], sports: ["tennis"], days_per_week: 3, session_minutes: 60 });
      const { injury } = await coach.logInjury(${JSON.stringify(fakeInjury())});
      return { onboarded: profile.onboarded_at !== null, injury: injury.id };
    }`);
    expect(onboarded).toEqual({ onboarded: true, injury: expect.stringMatching(/^in_[a-z0-9]{10}$/) });

    const failed = await callTool(alice, "execute", {
      code: `async () => {
        await coach.remember({ fact: "Fake fact: plays fake league tennis on Tuesdays" });
        await coach.planWeek({ program_title: "Fake program", workouts: [{ date: "${today}", kind: "gym", title: "Fake", items: [{ exercise_slug: "fake-nothing" }] }] });
      }`,
    });
    expect(failed).toEqual({
      isError: true,
      text: "Error: coach.planWeek: Unknown exercises: fake-nothing. Use search_exercises, or coach.addExercise for their own.\nFinished before it, and saved: coach.remember.",
    });

    const planned = await execute(alice, `async () => {
      const [hit] = await coach.searchExercises({ query: "back squat", limit: 1 });
      const { week, warnings } = await coach.planWeek({
        program_title: "Fake program",
        focus: "Fake focus",
        workouts: [{ date: "${today}", kind: "gym", title: "Fake lower body", items: [
          { exercise_slug: hit.exercise.slug, sets: 3, reps: 5, load_kg: 60 },
          { exercise_slug: "spanish-squat", sets: 3, reps: "10-12" },
        ] }],
      });
      const readBack = await coach.getWeek({});
      return { planned: week.workouts[0].id, readBack: readBack.week.workouts.map((w) => w.id), warnings: warnings.map((w) => w.exercise_slug) };
    }`);
    expect(planned).toEqual({ planned: expect.stringMatching(/^wk_/), readBack: [planned.planned], warnings: ["back-squat"] });
    const workoutId: string = planned.planned;

    const week = await callTool(alice, "get_week");
    expect(week.text).toContain(`${workoutId} · gym · Fake lower body · planned`);
    expect(week.data).toMatchObject({ today, week: { focus: "Fake focus", workouts: [{ id: workoutId, status: "planned", items: [{ exercise_slug: "back-squat" }, { exercise_slug: "spanish-squat" }] }] } });

    const logged = await execute(alice, `async () => {
      const workout = await coach.logWorkout({ workout_id: "${workoutId}", as_planned: true, rpe: 7, feedback: "Fake feedback: the fake squats felt strong" });
      return [workout.status, workout.sets.length];
    }`);
    expect(logged).toEqual(["done", 6]);
    expect((await callTool(alice, "get_history", { exercise_slug: "back-squat" })).text).toContain(`Best: 60 kg × 5 on ${today}`);

    const brief = (await callTool(alice, "open_coach")).text;
    for (const expected of ["Goals: Fake goal: get the fake serve back", "Fake left knee", "Fake lower body · done", "plays fake league tennis", `Done on ${today}.`]) expect(brief).toContain(expected);

    const bob = await signInToMcp(fakeUser(), workos);
    const theirs = (await callTool(bob, "open_coach")).text;
    for (const secret of ["Fake goal", "Fake left knee", "Fake lower body", "fake league", workoutId]) expect(theirs).not.toContain(secret);
    expect((await callTool(bob, "get_week")).text).toMatch(/^No plan for the week of/);
    const stolen = await callTool(bob, "execute", { code: `async () => coach.updateInjury({ injury_id: "${onboarded.injury}", status: "healed" })` });
    expect(stolen).toMatchObject({ isError: true, text: expect.stringMatching(/^Error: coach\.updateInjury: /) });
  });

  it("logs set by set, says what it remembered and passes console lines back", async () => {
    const token = await signInToMcp(fakeUser(), workos);
    const today = londonDate(new Date());
    const result = await callTool(token, "execute", {
      code: `async () => {
        const { week } = await coach.planWeek({ program_title: "Fake program", workouts: [{ date: "${today}", kind: "gym", title: "Fake pulls", items: [{ exercise_slug: "pull-up", sets: 3, reps: 8 }] }] });
        const { set, planned_sets } = await coach.logSet({ item_id: week.workouts[0].items[0].id, reps: 8 });
        const first = await coach.remember({ fact: "Fake fact: plays fake league tennis on Tuesdays" });
        const again = await coach.remember({ fact: "fake fact: plays fake league tennis on tuesdays" });
        console.log("fake line");
        return { set: set.set_number, planned_sets, saved: [first.saved, again.saved] };
      }`,
    });
    expect(result).toEqual({ isError: false, text: '{"set":1,"planned_sets":3,"saved":[true,false]}\n\nLogs:\nfake line' });
    expect((await callTool(token, "recall", { query: "fake league tennis" })).text).toContain("## USER.md");
  });

  it("keeps a wiki the coach writes and reorganises through execute, and reads back without approval", async () => {
    const token = await signInToMcp(fakeUser(), workos);
    const filed = await execute(token, `async () => {
      await coach.writePage({ path: "wiki/fake-serve.md", body: "# Fake serve\\n\\nFake toss drifts left under pressure.\\n" });
      await coach.editPage({ path: "wiki/index.md", find: "## Wiki\\n", replace: "## Wiki\\n\\n- [[wiki/fake-serve]]: the fake serve.\\n" });
      const moved = await coach.movePage({ from: "wiki/fake-serve.md", to: "wiki/tennis/fake-serve.md" });
      await coach.appendLog({ kind: "ingest", text: "Fake serve notes" });
      return { relinked: moved.relinked, check: await coach.checkWiki({}), found: (await coach.searchPages({ query: "toss" })).map((hit) => hit.ref) };
    }`);
    expect(filed).toEqual({ relinked: ["wiki/index.md"], check: { pages: 4, orphans: ["wiki/tennis/fake-serve.md"], unindexed: [], broken_links: [] }, found: ["wiki/tennis/fake-serve.md"] });

    const refused = await callTool(token, "execute", { code: `async () => coach.writePage({ path: "USER.md", body: "Forged" })` });
    expect(refused).toMatchObject({ isError: true, text: expect.stringMatching(/^Error: coach\.writePage: .*under wiki\//s) });

    const page = await callTool(token, "read_wiki", { path: "wiki/tennis/fake-serve.md" });
    expect(page.text).toContain("Linked from: wiki/index.md\n\n# Fake serve");
    expect(page.data.page).toMatchObject({ path: "wiki/tennis/fake-serve.md", title: "Fake serve" });
    expect((await callTool(token, "read_wiki", { path: "wiki/tennis" })).text).toBe("- wiki/tennis/fake-serve.md: Fake serve. Fake toss drifts left under pressure.");
    expect((await callTool(token, "read_wiki")).data.pages.map((p: { path: string }) => p.path)).toEqual(["wiki/SCHEMA.md", "wiki/index.md", "wiki/log.md", "wiki/tennis/fake-serve.md"]);
    expect(await callTool(token, "read_wiki", { path: "wiki/nowhere.md" })).toMatchObject({ isError: true, text: expect.stringContaining("No page at wiki/nowhere.md") });
    expect((await callTool(token, "recall", { query: "toss" })).text).toContain("## wiki/tennis/fake-serve.md");
    expect((await callTool(token, "open_coach")).text).toContain("- [[wiki/tennis/fake-serve]]: the fake serve.");
  });

  it("says which field is wrong before anything is saved", async () => {
    const token = await signInToMcp(fakeUser(), workos);
    const { isError, text } = await callTool(token, "execute", { code: `async () => coach.logSet({ reps: "eight" })` });
    expect(isError).toBe(true);
    expect(text).toMatch(/^Error: coach\.logSet: .*reps/s);
    expect(text).toContain("Nothing ran before it.");
  });

  it("gives a page every read as JSON too, except the guide", async () => {
    const token = await signInToMcp(fakeUser(), workos);
    expect((await callTool(token, "open_coach")).data).toBeUndefined();
    expect((await callTool(token, "get_week")).data).toMatchObject({ week_start: expect.any(String), today: expect.any(String), week: null });
    expect((await callTool(token, "search_exercises", { query: "back squat", limit: 1 })).data).toMatchObject({ exercises: [{ exercise: { slug: "back-squat" }, warnings: [] }] });
    expect((await callTool(token, "get_exercise", { slug: "pull-up" })).data).toMatchObject({ exercise: { slug: "pull-up" }, warnings: [] });
    expect((await callTool(token, "get_history", { exercise_slug: "pull-up" })).data).toMatchObject({ kind: "exercise", sessions: [], best: null });
    expect((await callTool(token, "recall", { query: "fake nothing" })).data).toEqual({ hits: [] });
  });

  it("asks search_exercises for a query or a filter", async () => {
    const token = await signInToMcp(fakeUser(), workos);
    expect(await callTool(token, "search_exercises")).toEqual({ isError: true, text: "Send a query or at least one filter." });
  });
});
