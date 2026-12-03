import { env } from "cloudflare:workers";
import { McpServer } from "@modelcontextprotocol/server";
import { createMcpHandler, getMcpAuthContext } from "agents/mcp/server";
import { z } from "zod";
import {
  ADD_EXERCISE_TOOL,
  GET_EXERCISE_TOOL,
  GET_HISTORY_TOOL,
  GET_WEEK_TOOL,
  LOG_INJURY_TOOL,
  LOG_SET_TOOL,
  LOG_WORKOUT_TOOL,
  OPEN_COACH_TOOL,
  PLAN_WEEK_TOOL,
  RECALL_TOOL,
  REMEMBER_TOOL,
  SAVE_PROFILE_TOOL,
  SEARCH_EXERCISES_TOOL,
  SERVER_INSTRUCTIONS,
  UPDATE_INJURY_TOOL,
  UPDATE_WORKOUT_TOOL,
  openCoachText,
  type CoachTool,
} from "@day24/instructions";
import { renderExercise, renderExerciseHits, renderWarnings } from "../catalog";
import type { UserCoach } from "../coach";
import {
  coachError,
  exerciseInput,
  exerciseQuery,
  getExerciseInput,
  getWeekInput,
  historyQuery,
  injuryInput,
  isCoachError,
  logSetInput,
  logWorkoutInput,
  planWeekInput,
  profilePatch,
  recallInput,
  rememberInput,
  updateInjuryInput,
  updateWorkoutInput,
  type CoachError,
  type Profile,
  type Rpc,
} from "../contract";
import { renderInjury } from "../memory/injuries";
import { renderProfile } from "../memory/profile";
import { renderRecall } from "../memory/recall";
import { renderHistory, renderLogSet, renderPlanResult, renderWeek, renderWorkout } from "../training";

const SERVER_NAME = "day24-coach";

/** What the OAuth token was issued with, from `completeAuthorization()` at sign-in. */
export interface McpProps extends Record<string, unknown> {
  sub: string;
  /** The name the connected app gave itself at sign-in. */
  client?: string;
}

type Coach = Rpc<UserCoach>;

function signedInCoach(): Coach {
  const sub = getMcpAuthContext()?.props.sub;
  if (typeof sub !== "string" || !sub) throw new Error("Not signed in.");
  return env.USER_COACH.get(env.USER_COACH.idFromName(sub)) as unknown as Coach;
}

/** The contract's schema with each field described from the instructions package, so the wording lives in one place. */
export function describedInputs<S extends z.ZodObject>(schema: S, tool: CoachTool): S {
  const described = Object.fromEntries(Object.entries(schema.shape).map(([key, field]) => [key, (field as z.ZodType).describe(tool.inputs[key] ?? "")]));
  return schema.extend(described) as unknown as S;
}

const textContent = (text: string) => ({ content: [{ type: "text" as const, text }] });

const joined = (...parts: string[]) => parts.filter(Boolean).join("\n\n");

function register<S extends z.ZodObject>(server: McpServer, tool: CoachTool, schema: S, run: (coach: Coach, input: z.infer<S>) => Promise<string | CoachError>): void {
  server.registerTool(
    tool.name,
    { title: tool.title, description: tool.description, annotations: tool.annotations, inputSchema: describedInputs(schema, tool) as z.ZodObject },
    async (input) => {
      const started = Date.now();
      try {
        const result = await run(signedInCoach(), input as z.infer<S>);
        if (isCoachError(result)) {
          logTool(tool.name, started, result.error);
          return { ...textContent(result.message), isError: true };
        }
        logTool(tool.name, started);
        return textContent(result);
      } catch (e) {
        logTool(tool.name, started, "exception");
        throw e;
      }
    },
  );
}

function logTool(tool: string, started: number, error?: string): void {
  console.log(JSON.stringify({ event: "coach_tool", tool, ms: Date.now() - started, ...(error ? { error } : {}) }));
}

function onboardingLine(profile: Profile): string {
  if (profile.onboarded_at) return "Onboarding: done.";
  const missing = [!profile.goals.length && "goals", profile.days_per_week === null && "days a week", profile.session_minutes === null && "session length"].filter(Boolean);
  return `Onboarding: still need ${missing.join(", ").replace(/, ([^,]*)$/, " and $1")}.`;
}

const hasFilter = (query: z.infer<typeof exerciseQuery>) =>
  Boolean(query.query || query.modality || query.movement_pattern || query.muscle || query.area || query.equipment?.length);

/** A new server per request: clients share one MCP session across chats and send no conversation id, so nothing is kept between calls. */
export function createCoachServer(): McpServer {
  const server = new McpServer({ name: SERVER_NAME, version: "0.1.0" }, { instructions: SERVER_INSTRUCTIONS, capabilities: { tools: {} } });

  register(server, OPEN_COACH_TOOL, z.object({}), async (coach) => openCoachText(await coach.getBrief()));

  register(server, SAVE_PROFILE_TOOL, profilePatch, async (coach, patch) => {
    const saved = await coach.saveProfile(patch, "mcp");
    return isCoachError(saved) ? saved : joined("Saved their profile.", renderProfile(saved), onboardingLine(saved.profile));
  });

  register(server, REMEMBER_TOOL, rememberInput, async (coach, { fact }) => ((await coach.remember(fact)).saved ? "Remembered." : "Already known."));

  register(server, RECALL_TOOL, recallInput, async (coach, { query }) => renderRecall(await coach.recall(query)));

  register(server, SEARCH_EXERCISES_TOOL, exerciseQuery, async (coach, query) => {
    if (!hasFilter(query)) return coachError("invalid_input", "Send a query or at least one filter.");
    return renderExerciseHits(await coach.searchExercises(query));
  });

  register(server, GET_EXERCISE_TOOL, getExerciseInput, async (coach, { slug }) => {
    const found = await coach.getExercise(slug);
    return isCoachError(found) ? found : renderExercise(found.exercise, found.warnings);
  });

  register(server, ADD_EXERCISE_TOOL, exerciseInput, async (coach, input) => {
    const added = await coach.addExercise(input);
    return isCoachError(added) ? added : joined(`Added ${added.exercise.name} as ${added.exercise.slug}.`, renderWarnings(added.warnings));
  });

  register(server, LOG_INJURY_TOOL, injuryInput, async (coach, input) => {
    const { injury, warnings } = await coach.logInjury(input);
    return joined(`Logged injury ${injury.id}.`, renderInjury(injury), renderWarnings(warnings));
  });

  register(server, UPDATE_INJURY_TOOL, updateInjuryInput, async (coach, input) => {
    const injury = await coach.updateInjury(input);
    return isCoachError(injury) ? injury : joined(`Updated injury ${injury.id}.`, renderInjury(injury));
  });

  register(server, PLAN_WEEK_TOOL, planWeekInput, async (coach, input) => {
    const planned = await coach.planWeek(input);
    return isCoachError(planned) ? planned : renderPlanResult(planned);
  });

  register(server, GET_WEEK_TOOL, getWeekInput, async (coach, { week_start }) => {
    const { week, week_start: monday } = await coach.getWeek(week_start);
    return renderWeek(week, monday);
  });

  register(server, UPDATE_WORKOUT_TOOL, updateWorkoutInput, async (coach, input) => {
    const updated = await coach.updateWorkout(input);
    return isCoachError(updated) ? updated : joined(`Updated ${updated.workout.id}.`, renderWorkout(updated.workout), renderWarnings(updated.warnings));
  });

  register(server, LOG_WORKOUT_TOOL, logWorkoutInput, async (coach, input) => {
    const workout = await coach.logWorkout(input);
    return isCoachError(workout) ? workout : joined(`Logged ${workout.id} as ${workout.status}.`, renderWorkout(workout));
  });

  register(server, LOG_SET_TOOL, logSetInput, async (coach, input) => {
    const logged = await coach.logSet(input);
    return isCoachError(logged) ? logged : renderLogSet(logged);
  });

  register(server, GET_HISTORY_TOOL, historyQuery, async (coach, query) => {
    const history = await coach.getHistory(query);
    return isCoachError(history) ? history : renderHistory(history);
  });

  return server;
}

const resource = new URL(env.MCP_RESOURCE);

export const mcpHandler = createMcpHandler(createCoachServer, { route: resource.pathname, allowedHostnames: [resource.hostname] });
