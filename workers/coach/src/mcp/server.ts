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
  READ_WIKI_TOOL,
  RECALL_TOOL,
  SEARCH_EXERCISES_TOOL,
  SERVER_INSTRUCTIONS,
  executeToolDescription,
  openCoachText,
  type CoachTool,
} from "@day24/instructions";
import { renderExercise, renderExerciseHits } from "../catalog";
import { coachError, exerciseQuery, getExerciseInput, getWeekInput, historyQuery, isCoachError, readWikiInput, recallInput, type CoachError } from "../contract";
import { renderRecall } from "../memory/recall";
import { renderPage, renderPageList, WIKI_PREFIX } from "../memory/wiki";
import { renderHistory, renderWeek } from "../training";
import { API_TYPES, describedInputs, executeInput, hasFilter, runScript, type Coach, type ScriptRun } from "./api";
import { registerScreen } from "./screen";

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

/** What a read tool sends back: text for the chat, and the same data as JSON for a page that calls the tool, like an artifact. */
interface Reply {
  text: string;
  data?: Record<string, unknown>;
}

const reply = (text: string, data?: object): Reply => ({ text, data: data as Record<string, unknown> | undefined });

function register<S extends z.ZodObject>(
  server: McpServer,
  tool: CoachTool,
  schema: S,
  run: (coach: Coach, input: z.infer<S>) => Promise<Reply | CoachError>,
  _meta?: Record<string, unknown>,
): void {
  server.registerTool(
    tool.name,
    { title: tool.title, description: tool.description, annotations: tool.annotations, inputSchema: describedInputs(schema, tool) as z.ZodObject, ...(_meta ? { _meta } : {}) },
    async (input) => {
      const started = Date.now();
      try {
        const result = await run(signedInCoach(), input as z.infer<S>);
        if (isCoachError(result)) {
          logTool(tool.name, started, result.error);
          return { ...textContent(result.message), isError: true };
        }
        logTool(tool.name, started);
        return { ...textContent(result.text), ...(result.data ? { structuredContent: result.data } : {}) };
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
  const server = new McpServer({ name: SERVER_NAME, version: "0.1.0" }, { instructions: SERVER_INSTRUCTIONS, capabilities: { tools: {}, resources: {} } });

  register(server, OPEN_COACH_TOOL, z.object({}), async (coach) => reply(openCoachText(await coach.getBrief())));

  register(server, RECALL_TOOL, recallInput, async (coach, { query }) => {
    const hits = await coach.recall(query);
    return reply(renderRecall(hits), { hits });
  });

  register(server, SEARCH_EXERCISES_TOOL, exerciseQuery, async (coach, query) => {
    if (!hasFilter(query)) return coachError("invalid_input", "Send a query or at least one filter.");
    const exercises = await coach.searchExercises(query);
    return reply(renderExerciseHits(exercises), { exercises });
  });

  register(server, GET_EXERCISE_TOOL, getExerciseInput, async (coach, { slug }) => {
    const found = await coach.getExercise(slug);
    return isCoachError(found) ? found : reply(renderExercise(found.exercise, found.warnings), found);
  });

  register(server, GET_WEEK_TOOL, getWeekInput, async (coach, { week_start }) => {
    const found = await coach.getWeek(week_start);
    return reply(renderWeek(found.week, found.week_start), found);
  });

  registerScreen(server, (tool, schema, run, meta) => register(server, tool, schema, (coach, input) => run(coach, input).then((result) => (isCoachError(result) ? result : reply(result.text, result.data))), meta));

  register(server, GET_HISTORY_TOOL, historyQuery, async (coach, query) => {
    const history = await coach.getHistory(query);
    return isCoachError(history) ? history : reply(renderHistory(history), history);
  });

  register(server, READ_WIKI_TOOL, readWikiInput, async (coach, { path }) => {
    if (path?.endsWith(".md")) {
      const page = await coach.readPage(path);
      return isCoachError(page) ? page : reply(renderPage(page), { page });
    }
    const prefix = path ? `${path.replace(/\/+$/, "")}/` : WIKI_PREFIX;
    const pages = await coach.listPages(prefix);
    return reply(renderPageList(prefix, pages), { prefix, pages });
  });

  registerExecute(server);

  return server;
}

const resource = new URL(env.MCP_RESOURCE);

export const mcpHandler = createMcpHandler(createCoachServer, { route: resource.pathname, allowedHostnames: [resource.hostname] });
