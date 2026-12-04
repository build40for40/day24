import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { SCREEN_TOOL_NAMES } from "@day24/instructions";
import { callMcp, fakeInjury, fakeUser, mockWorkos, signInToMcp, type WorkosMock } from "../testing";
import { addDays, londonDate, weekDates, weekStartOf } from "../time";
import { SCREEN_URI } from "./screen";

let workos: WorkosMock;
beforeEach(() => {
  workos = mockWorkos();
});
afterEach(() => {
  vi.restoreAllMocks();
});

async function rpc(token: string, method: string, params: Record<string, unknown> = {}): Promise<any> {
  const { result, error } = await (await callMcp(token, method, params)).rpc();
  if (error) throw new Error(`${method} failed: ${error.message}`);
  return result;
}

async function callTool(token: string, name: string, args: Record<string, unknown> = {}): Promise<{ text: string; isError: boolean; data?: any }> {
  const result = await rpc(token, "tools/call", { name, arguments: args });
  return { text: result.content.map((part: { text: string }) => part.text).join("\n"), isError: result.isError === true, data: result.structuredContent };
}

async function tap(token: string, name: string, args: Record<string, unknown>): Promise<any> {
  const { text, isError, data } = await callTool(token, name, args);
  if (isError) throw new Error(text);
  return data;
}

async function execute(token: string, code: string): Promise<any> {
  const { text, isError } = await callTool(token, "execute", { code });
  if (isError) throw new Error(text);
  return JSON.parse(text);
}

const today = () => londonDate(new Date());
const otherDayThisWeek = () => weekDates(weekStartOf(today())).find((date) => date !== today())!;

/** Plans today's lower body around a fake knee, plus a mobility session on another day this week. */
async function planToday(token: string): Promise<{ legs: string; squat: string; split: string; mobility: string }> {
  return execute(token, `async () => {
    await coach.logInjury(${JSON.stringify(fakeInjury())});
    const { week } = await coach.planWeek({
      program_title: "Fake program",
      focus: "Fake focus",
      workouts: [
        { date: "${today()}", kind: "gym", title: "Fake lower body", items: [
          { exercise_slug: "back-squat", block: "A", sets: 2, reps: 5, load_kg: 60, rest_s: 120 },
          { exercise_slug: "spanish-squat", block: "A", sets: 2, reps: 10 },
        ] },
        { date: "${otherDayThisWeek()}", kind: "mobility", title: "Fake mobility" },
      ],
    });
    const legs = week.workouts.find((w) => w.title === "Fake lower body");
    return { legs: legs.id, squat: legs.items[0].id, split: legs.items[1].id, mobility: week.workouts.find((w) => w.title === "Fake mobility").id };
  }`);
}

describe("the workout screen", () => {
  it("is served as an MCP App, shown by show_workout and tapped through tools the model can't see", async () => {
    const token = await signInToMcp(fakeUser(), workos);
    const { resources } = await rpc(token, "resources/list");
    expect(resources).toContainEqual(expect.objectContaining({ uri: SCREEN_URI, mimeType: "text/html;profile=mcp-app" }));
    const { contents } = await rpc(token, "resources/read", { uri: SCREEN_URI });
    expect(contents).toEqual([{ uri: SCREEN_URI, mimeType: "text/html;profile=mcp-app", text: expect.stringContaining("<script>"), _meta: { ui: { prefersBorder: true, preferredDisplayMode: "fullscreen" } } }]);
    expect(contents[0].text).not.toMatch(/<script src=|<link /);

    const { tools } = await rpc(token, "tools/list");
    const meta = (name: string) => tools.find((tool: { name: string }) => tool.name === name)._meta;
    expect(meta("show_workout")).toEqual({ ui: { resourceUri: SCREEN_URI }, "ui/resourceUri": SCREEN_URI });
    for (const name of Object.values(SCREEN_TOOL_NAMES)) expect(meta(name)).toEqual({ ui: { visibility: ["app"] } });
    expect(meta("get_week")).toBeUndefined();
  });

  it("opens on the next workout to do, across weeks, skipping rest days", async () => {
    const token = await signInToMcp(fakeUser(), workos);
    expect((await callTool(token, "show_workout")).text).toBe("The workout screen is open. Nothing is planned from today on, so it asks them to get a plan from you.");
    const nextMonday = addDays(weekStartOf(today()), 7);
    const tuesday = addDays(nextMonday, 1);
    const { id } = await execute(token, `async () => {
      const { week } = await coach.planWeek({ program_title: "Fake program", week_start: "${nextMonday}", workouts: [
        { date: "${nextMonday}", kind: "rest", title: "Fake rest" },
        { date: "${tuesday}", kind: "tennis", title: "Fake hitting" },
      ] });
      return { id: week.workouts.find((w) => w.kind === "tennis").id };
    }`);

    const shown = await callTool(token, "show_workout");
    expect(shown.text).toContain(`The workout screen is open on the next workout, ${tuesday}:`);
    expect(shown.data).toMatchObject({ today: today(), date: today(), next: { in_progress: false, workout: { id, title: "Fake hitting" }, targets: [] } });
    expect((await callTool(token, "show_workout", { date: addDays(nextMonday, 2) })).data).toMatchObject({ week_start: nextMonday, next: null });
  });

  it("adapts each exercise's next set to what's logged, and moves on once the workout is finished", async () => {
    const token = await signInToMcp(fakeUser(), workos);
    const { legs, squat, split } = await planToday(token);
    const shown = (await callTool(token, "show_workout")).data;
    expect(shown).toMatchObject({
      week: { focus: "Fake focus" },
      injuries: [{ title: "Fake left knee", status: "active", areas: ["knee"], side: "left" }],
      next: { in_progress: false, workout: { id: legs }, targets: [{ item_id: squat, set_number: 1, sets: 2, load_kg: 60, rest_s: 120, why: null }, { item_id: split, set_number: 1 }] },
    });
    expect(shown.next.warnings.map((warning: { item_id: string }) => warning.item_id)).toContain(squat);
    expect(shown.next.guides).toEqual([
      { slug: "back-squat", overview: expect.any(String), cues: expect.any(Array) },
      { slug: "spanish-squat", overview: expect.any(String), cues: expect.any(Array) },
    ]);

    await execute(token, `async () => coach.logSet({ item_id: "${squat}", reps: 5, load_kg: 60, rpe: 6 })`);
    const underWay = await callTool(token, "show_workout");
    expect(underWay.data.next).toMatchObject({ in_progress: true, workout: { id: legs }, targets: [{ item_id: squat, done: 1, set_number: 2, load_kg: 62.5 }, { item_id: split, done: 0 }] });
    expect(underWay.text).toContain(`The workout screen is open on the workout under way, today, ${today()}:`);
    expect(underWay.text).toContain("Back squat, set 2 of 2: 5 × 62.5 kg. Last set felt easy (RPE 6), so 2.5 kg more.");

    const finished = await tap(token, SCREEN_TOOL_NAMES.finishWorkout, { workout_id: legs, minutes: 35 });
    expect(finished.next?.workout.id).not.toBe(legs);
    expect((await callTool(token, "get_week")).text).toContain(`${legs} · gym · Fake lower body · done · 35 min`);
  });

  it("logs and undoes sets, then finishes the workout, all visible to get_week and get_history", async () => {
    const token = await signInToMcp(fakeUser(), workos);
    const { legs, squat, split } = await planToday(token);

    const first = await tap(token, SCREEN_TOOL_NAMES.logSet, { item_id: squat, reps: 5, load_kg: 62.5 });
    const workout = () => first.week.workouts.find((w: { id: string }) => w.id === legs);
    expect(workout()).toMatchObject({ status: "done", sets: [{ item_id: squat, set_number: 1, reps: 5, load_kg: 62.5 }] });
    expect((await callTool(token, "get_history", { exercise_slug: "back-squat" })).text).toContain(`Best: 62.5 kg × 5 on ${today()}`);

    const undone = await tap(token, SCREEN_TOOL_NAMES.undoSet, { set_id: workout().sets[0].id });
    expect(undone.week.workouts.find((w: { id: string }) => w.id === legs)).toMatchObject({ status: "planned", sets: [] });
    expect(await callTool(token, SCREEN_TOOL_NAMES.undoSet, { set_id: workout().sets[0].id })).toMatchObject({ isError: true, text: expect.stringContaining("There's no set") });

    await tap(token, SCREEN_TOOL_NAMES.logSet, { item_id: split, reps: 10, pain: 2 });
    const done = await tap(token, SCREEN_TOOL_NAMES.finishWorkout, { workout_id: legs, rpe: 7, minutes: 40, feedback: "Fake feedback: fake squats felt fine" });
    expect(done.week.workouts.find((w: { id: string }) => w.id === legs)).toMatchObject({ status: "done", rpe: 7, minutes: 40, sets: [{ item_id: split, pain: 2 }] });
    const week = await callTool(token, "get_week");
    expect(week.text).toContain(`${legs} · gym · Fake lower body · done · 40 min · RPE 7`);
    expect(week.text).toContain("Spanish squat: 10 reps, pain 2/10");
  });

  it("logs a whole workout as planned in one tap", async () => {
    const token = await signInToMcp(fakeUser(), workos);
    const { legs } = await planToday(token);
    const done = await tap(token, SCREEN_TOOL_NAMES.finishWorkout, { workout_id: legs, as_planned: true, rpe: 6 });
    expect(done.week.workouts.find((w: { id: string }) => w.id === legs)).toMatchObject({ status: "done", rpe: 6 });
    expect(done.week.workouts.find((w: { id: string }) => w.id === legs).sets).toHaveLength(4);
  });

  it("skips, puts back and moves workouts within their week", async () => {
    const token = await signInToMcp(fakeUser(), workos);
    const { legs, mobility } = await planToday(token);

    const skipped = await tap(token, SCREEN_TOOL_NAMES.skipWorkout, { workout_id: legs, reason: "Fake reason: fake work trip" });
    expect(skipped.week.workouts.find((w: { id: string }) => w.id === legs)).toMatchObject({ status: "skipped", feedback: "Fake reason: fake work trip" });
    const restored = await tap(token, SCREEN_TOOL_NAMES.restoreWorkout, { workout_id: legs });
    expect(restored.week.workouts.find((w: { id: string }) => w.id === legs)).toMatchObject({ status: "planned", feedback: "", logged_at: null });

    const moved = await tap(token, SCREEN_TOOL_NAMES.moveWorkout, { workout_id: mobility, date: today() });
    expect(moved).toMatchObject({ date: today() });
    expect(moved.week.workouts.find((w: { id: string }) => w.id === mobility).date).toBe(today());
    const outside = await callTool(token, SCREEN_TOOL_NAMES.moveWorkout, { workout_id: mobility, date: addDays(weekStartOf(today()), 7) });
    expect(outside).toMatchObject({ isError: true, text: expect.stringContaining("It can move within its week only") });

    await tap(token, SCREEN_TOOL_NAMES.logSet, { item_id: (await planToday(token)).squat, reps: 5 });
    const after = (await callTool(token, "show_workout")).data.week.workouts.find((w: { title: string; status: string }) => w.title === "Fake lower body" && w.status === "done");
    expect(await callTool(token, SCREEN_TOOL_NAMES.skipWorkout, { workout_id: after.id })).toMatchObject({ isError: true, text: "It's already logged as done. Undo its sets first." });
  });

  it("skips a workout later in the week in place, without logging it", async () => {
    const token = await signInToMcp(fakeUser(), workos);
    const nextMonday = addDays(weekStartOf(today()), 7);
    const { id } = await execute(token, `async () => {
      const { week } = await coach.planWeek({ program_title: "Fake program", week_start: "${nextMonday}", workouts: [{ date: "${nextMonday}", kind: "tennis", title: "Fake hitting" }] });
      return { id: week.workouts[0].id };
    }`);
    const skipped = await tap(token, SCREEN_TOOL_NAMES.skipWorkout, { workout_id: id, reason: "Fake reason" });
    expect(skipped).toMatchObject({ date: nextMonday, week: { workouts: [{ id, date: nextMonday, status: "skipped", logged_at: null }] } });
  });

  it("keeps one person's taps away from another's workouts", async () => {
    const alice = await signInToMcp(fakeUser(), workos);
    const { squat, legs } = await planToday(alice);
    const bob = await signInToMcp(fakeUser(), workos);
    expect(await callTool(bob, SCREEN_TOOL_NAMES.logSet, { item_id: squat, reps: 5 })).toMatchObject({ isError: true });
    expect(await callTool(bob, SCREEN_TOOL_NAMES.finishWorkout, { workout_id: legs, rpe: 5 })).toMatchObject({ isError: true });
    expect((await callTool(alice, "show_workout")).data.week.workouts.find((w: { id: string }) => w.id === legs)).toMatchObject({ status: "planned", sets: [] });
  });
});
