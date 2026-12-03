import { truncateResult } from "@cloudflare/codemode";
import { env } from "cloudflare:workers";
import { McpServer } from "@modelcontextprotocol/server";
import { createMcpHandler, getMcpAuthContext } from "agents/mcp/server";
import { z } from "zod";
import {
  EXECUTE_TOOL,
  GET_EXERCISE_TOOL,
  GET_HISTORY_TOOL,
  GET_WEEK_TOOL,
  OPEN_COACH_TOOL,
  RECALL_TOOL,
  SEARCH_EXERCISES_TOOL,
  SERVER_INSTRUCTIONS,
  executeToolDescription,
  openCoachText,
  type CoachTool,
} from "@day24/instructions";
import { renderExercise, renderExerciseHits } from "../catalog";
import { coachError, exerciseQuery, getExerciseInput, getWeekInput, historyQuery, isCoachError, recallInput, type CoachError } from "../contract";
import { renderRecall } from "../memory/recall";
import { renderHistory, renderWeek } from "../training";
import { API_TYPES, describedInputs, executeInput, hasFilter, runScript, type Coach, type ScriptRun } from "./api";

const SERVER_NAME = "day24-coach";

/** What the OAuth token was issued with, from `completeAuthorization()` at sign-in. */
export interface McpProps extends Record<string, unknown> {
  sub: string;
  /** The name the connected app gave itself at sign-in. */
  client?: string;
}

function signedInCoach(): Coach {
  const sub = getMcpAuthContext()?.props.sub;
  if (typeof sub !== "string" || !sub) throw new Error("Not signed in.");
  return env.USER_COACH.get(env.USER_COACH.idFromName(sub)) as unknown as Coach;
}

const textContent = (text: string) => ({ content: [{ type: "text" as const, text }] });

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

function logTool(tool: string, started: number, error?: string, extra: Record<string, unknown> = {}): void {
  console.log(JSON.stringify({ event: "coach_tool", tool, ms: Date.now() - started, ...extra, ...(error ? { error } : {}) }));
}

/** What execute sends back: the returned value as compact JSON, then any console lines. On an error, which calls had already saved. */
export function renderScriptRun({ result, error, logs, calls }: ScriptRun): string {
  const finished = calls.length ? `Finished before it, and saved: ${calls.map((name) => `coach.${name}`).join(", ")}.` : "Nothing ran before it.";
  const body = error
    ? `Error: ${error}\n${finished}`
    : result === undefined
      ? "Done."
      : typeof result === "string"
        ? result
        : JSON.stringify(truncateResult(result));
  return logs?.length ? `${body}\n\nLogs:\n${logs.join("\n")}` : body;
}

function registerExecute(server: McpServer): void {
  server.registerTool(
    EXECUTE_TOOL.name,
    {
      title: EXECUTE_TOOL.title,
      description: executeToolDescription(API_TYPES),
      annotations: EXECUTE_TOOL.annotations,
      inputSchema: describedInputs(executeInput, EXECUTE_TOOL) as z.ZodObject,
    },
    async (input) => {
      const started = Date.now();
      const run = await runScript((input as z.infer<typeof executeInput>).code, signedInCoach(), env.LOADER);
      logTool(EXECUTE_TOOL.name, started, run.error ? "script_error" : undefined, { calls: run.calls });
      return { ...textContent(renderScriptRun(run)), ...(run.error ? { isError: true } : {}) };
    },
  );
}

/** A new server per request: clients share one MCP session across chats and send no conversation id, so nothing is kept between calls. */
export function createCoachServer(): McpServer {
  const server = new McpServer({ name: SERVER_NAME, version: "0.1.0" }, { instructions: SERVER_INSTRUCTIONS, capabilities: { tools: {} } });

  register(server, OPEN_COACH_TOOL, z.object({}), async (coach) => openCoachText(await coach.getBrief()));

  register(server, RECALL_TOOL, recallInput, async (coach, { query }) => renderRecall(await coach.recall(query)));

  register(server, SEARCH_EXERCISES_TOOL, exerciseQuery, async (coach, query) => {
    if (!hasFilter(query)) return coachError("invalid_input", "Send a query or at least one filter.");
    return renderExerciseHits(await coach.searchExercises(query));
  });

  register(server, GET_EXERCISE_TOOL, getExerciseInput, async (coach, { slug }) => {
    const found = await coach.getExercise(slug);
    return isCoachError(found) ? found : renderExercise(found.exercise, found.warnings);
  });

  register(server, GET_WEEK_TOOL, getWeekInput, async (coach, { week_start }) => {
    const { week, week_start: monday } = await coach.getWeek(week_start);
    return renderWeek(week, monday);
  });

  register(server, GET_HISTORY_TOOL, historyQuery, async (coach, query) => {
    const history = await coach.getHistory(query);
    return isCoachError(history) ? history : renderHistory(history);
  });

  registerExecute(server);

  return server;
}

const resource = new URL(env.MCP_RESOURCE);

export const mcpHandler = createMcpHandler(createCoachServer, { route: resource.pathname, allowedHostnames: [resource.hostname] });
