import { RESOURCE_MIME_TYPE, RESOURCE_URI_META_KEY } from "@modelcontextprotocol/ext-apps/server";
import type { McpServer } from "@modelcontextprotocol/server";
import { SCREEN_TOOL_NAMES, SCREEN_TOOLS, SHOW_WORKOUT_TOOL, type CoachTool } from "@day24/instructions";
import { z } from "zod";
import {
  coachError,
  finishWorkoutInput,
  isCoachError,
  moveWorkoutInput,
  restoreWorkoutInput,
  screenSetInput,
  showWorkoutInput,
  skipWorkoutInput,
  undoSetInput,
  type CoachError,
  type WorkoutScreen,
} from "../contract";
import { londonDate } from "../time";
import { formatTarget } from "../targets";
import { renderWorkout } from "../training";
import type { Coach } from "./api";
import { SCREEN_HTML } from "./screen-html.generated";

export const SCREEN_URI = "ui://coach/workout.html";
const SCREEN_NAME = "Workout screen";

/** Tool `_meta` for MCP Apps hosts: the screen to draw, under both the current key and the older flat one some hosts still read. */
export const SCREEN_TOOL_META = { ui: { resourceUri: SCREEN_URI }, [RESOURCE_URI_META_KEY]: SCREEN_URI };
const APP_ONLY_META = { ui: { visibility: ["app"] } };
/** preferredDisplayMode is a Claude extension: it opens the screen in the side panel, beside the chat, where the host has one. */
const SCREEN_UI = { prefersBorder: true, preferredDisplayMode: "fullscreen" };

/** The chat's half of a screen result: the next workout in the same text get_week uses, so the model has the ids, and where each exercise stands. */
export function renderScreen(screen: WorkoutScreen): string {
  const next = screen.next;
  const from = screen.date === screen.today ? "today" : screen.date;
  if (!next) return `The workout screen is open. Nothing is planned from ${from} on, so it asks them to get a plan from you.`;
  const day = next.workout.date === screen.today ? `today, ${next.workout.date}` : next.workout.date;
  const items = new Map(next.workout.items.map((item) => [item.id, item.exercise_name]));
  const targets = next.targets.map((target) => `  ${items.get(target.item_id)}, ${formatTarget(target)}${target.why ? `. ${target.why}` : ""}`);
  return [
    `The workout screen is open on the ${next.in_progress ? "workout under way" : "next workout"}, ${day}:`,
    renderWorkout(next.workout),
    `Next set of each exercise:\n${targets.join("\n")}`,
  ].join("\n\n");
}

type Register = <S extends z.ZodObject>(tool: CoachTool, schema: S, run: (coach: Coach, input: z.infer<S>) => Promise<{ text: string; data?: object } | CoachError>, meta?: Record<string, unknown>) => void;

const screenReply = (screen: WorkoutScreen) => ({ text: renderScreen(screen), data: screen });

/** Every tap returns the screen for the day its workout ended up on, so the page redraws from what was saved. */
async function screenAfter(coach: Coach, result: { date: string } | CoachError): Promise<{ text: string; data: object } | CoachError> {
  return isCoachError(result) ? result : screenReply(await coach.getWorkoutScreen(result.date));
}

const screenTool = (name: string) => SCREEN_TOOLS.find((tool) => tool.name === name)!;

export function registerScreen(server: McpServer, register: Register): void {
  server.registerResource(SCREEN_NAME, SCREEN_URI, { title: SCREEN_NAME, description: "Today's workout, set by set, with the week around it.", mimeType: RESOURCE_MIME_TYPE }, async () => ({
    contents: [{ uri: SCREEN_URI, mimeType: RESOURCE_MIME_TYPE, text: SCREEN_HTML, _meta: { ui: SCREEN_UI } }],
  }));

  register(SHOW_WORKOUT_TOOL, showWorkoutInput, async (coach, { date }) => screenReply(await coach.getWorkoutScreen(date)), SCREEN_TOOL_META);

  register(
    screenTool(SCREEN_TOOL_NAMES.logSet),
    screenSetInput,
    async (coach, input) => {
      const logged = await coach.logSet(input);
      return screenAfter(coach, isCoachError(logged) ? logged : logged.workout);
    },
    APP_ONLY_META,
  );

  register(screenTool(SCREEN_TOOL_NAMES.undoSet), undoSetInput, async (coach, { set_id }) => screenAfter(coach, await coach.deleteSet(set_id)), APP_ONLY_META);

  register(screenTool(SCREEN_TOOL_NAMES.finishWorkout), finishWorkoutInput, async (coach, input) => screenAfter(coach, await coach.logWorkout({ ...input, status: "done" })), APP_ONLY_META);

  register(
    screenTool(SCREEN_TOOL_NAMES.skipWorkout),
    skipWorkoutInput,
    async (coach, { workout_id, reason }) => {
      const workout = await coach.getWorkout(workout_id);
      if (isCoachError(workout)) return workout;
      if (workout.status === "done") return coachError("workout_done", "It's already logged as done. Undo its sets first.");
      // Logging moves a workout dated after today to today, so a future one is skipped in place without a log.
      const skipped =
        workout.date > londonDate(new Date())
          ? await coach.updateWorkout({ workout_id, status: "skipped" }).then((result) => (isCoachError(result) ? result : result.workout))
          : await coach.logWorkout({ workout_id, status: "skipped", ...(reason ? { feedback: reason } : {}) });
      return screenAfter(coach, skipped);
    },
    APP_ONLY_META,
  );

  register(
    screenTool(SCREEN_TOOL_NAMES.restoreWorkout),
    restoreWorkoutInput,
    async (coach, { workout_id }) => {
      const restored = await coach.updateWorkout({ workout_id, status: "planned" });
      return screenAfter(coach, isCoachError(restored) ? restored : restored.workout);
    },
    APP_ONLY_META,
  );

  register(
    screenTool(SCREEN_TOOL_NAMES.moveWorkout),
    moveWorkoutInput,
    async (coach, input) => {
      const moved = await coach.updateWorkout(input);
      return screenAfter(coach, isCoachError(moved) ? moved : moved.workout);
    },
    APP_ONLY_META,
  );
}
