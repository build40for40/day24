import { env } from "cloudflare:workers";
import OAuthProvider from "@cloudflare/workers-oauth-provider";
import { z } from "zod";
import type { UserCoach } from "./coach";
import {
  exerciseInput,
  exerciseQuery,
  historyQuery,
  id,
  INJURY_STATUSES,
  injuryInput,
  isCoachError,
  logSetInput,
  logWorkoutInput,
  NOTE_KINDS,
  profilePatch,
  updateInjuryInput,
  updateWorkoutInput,
  type NoteKind,
  type Rpc,
} from "./contract";
import { routeHost } from "./hosts";
import { BASE_PATH, coachErrorResponse, error, HttpError, isPlainObject, json, methodNotAllowed, parseInput, readJson } from "./http";
import { mcpHandler } from "./mcp/server";
import { AUTHORIZE_PATH, revokeMcpGrants, signIn, type SignInEnv } from "./mcp/signin";
import { isDate } from "./time";
import { authenticate, deleteWorkosUser } from "./workos";

export { UserCoach } from "./coach";

const MAX_BODY_BYTES = 64 * 1024;
const MAX_ABOUT_CHARS = 20_000;
const DEFAULT_EXERCISE_LIMIT = 50;

type Coach = Rpc<UserCoach>;

/** The REST API at `/day24/api`, signed in with a WorkOS access token. */
const api = {
  async fetch(request, env): Promise<Response> {
    const { pathname } = new URL(request.url);
    if (pathname !== BASE_PATH && !pathname.startsWith(`${BASE_PATH}/`)) return error(404, "not_found");

    const userId = await authenticate(request, env.WORKOS_CLIENT_ID);
    if (!userId) return error(401, "sign_in_required", undefined, { "WWW-Authenticate": 'Bearer realm="day24"' });

    const coach = env.USER_COACH.get(env.USER_COACH.idFromName(userId)) as unknown as Coach;
    try {
      return await route(request, pathname.slice(BASE_PATH.length), userId, coach, env);
    } catch (e) {
      if (e instanceof HttpError) return e.toResponse();
      throw e;
    }
  },
} satisfies ExportedHandler<Env>;

const mcpResource = new URL(env.MCP_RESOURCE);
const PROTECTED_RESOURCE_METADATA = "/.well-known/oauth-protected-resource";

/**
 * MCP clients connect to `MCP_RESOURCE`, signing in through `/authorize` and `/callback`. The provider owns discovery, `/token`
 * and `/register`, checks the token on every MCP request, and hands everything else to the REST API unchanged.
 */
const provider = new OAuthProvider<Env>({
  apiRoute: env.MCP_RESOURCE,
  apiHandler: { fetch: mcpHandler },
  defaultHandler: {
    async fetch(request, env) {
      const signedIn = await signIn(request, env as SignInEnv);
      if (signedIn) return signedIn;
      return isLandingPage(new URL(request.url)) ? env.ASSETS.fetch(request) : api.fetch(request, env);
    },
  },
  authorizeEndpoint: AUTHORIZE_PATH,
  tokenEndpoint: "/token",
  clientRegistrationEndpoint: "/register",
  clientIdMetadataDocumentEnabled: true,
  resourceMetadata: { resource: env.MCP_RESOURCE },
});

/** The landing page in landing/ and its files, served at the root of the MCP host. */
function isLandingPage(url: URL): boolean {
  return url.origin === mcpResource.origin && url.pathname !== BASE_PATH && !url.pathname.startsWith(`${BASE_PATH}/`);
}

const wantsPage = (request: Request) => (request.method === "GET" || request.method === "HEAD") && (request.headers.get("Accept") ?? "").includes("text/html");

export default {
  fetch(original, env, ctx) {
    const routed = routeHost(original, env.MCP_RESOURCE);
    if (routed instanceof Response) return routed;
    const request = routed;
    const url = new URL(request.url);
    // Claude looks for the resource metadata at the root rather than under the resource's path (claude-ai-mcp#1277).
    if (url.origin === mcpResource.origin && url.pathname === PROTECTED_RESOURCE_METADATA) {
      return provider.fetch(new Request(new URL(`${PROTECTED_RESOURCE_METADATA}${mcpResource.pathname}`, url), request), env, ctx);
    }
    // ChatGPT calls whatever URL the connector was added with, and the bare host is an easy thing to paste.
    if (url.origin === mcpResource.origin && url.pathname === "/" && !wantsPage(request)) {
      return provider.fetch(new Request(mcpResource, request), env, ctx);
    }
    return provider.fetch(request, env, ctx);
  },
} satisfies ExportedHandler<Env>;

const mePatch = z
  .object({ about: z.string().max(MAX_ABOUT_CHARS).optional(), profile: profilePatch.optional() })
  .refine((patch) => patch.about !== undefined || patch.profile !== undefined, "Send about, profile or both.");
const exerciseListQuery = exerciseQuery.extend({ limit: z.number().int().min(1).max(500).optional() });
const injuryStatuses = z.array(z.enum(INJURY_STATUSES)).min(1);
const injuryPatch = updateInjuryInput.omit({ injury_id: true });
const workoutLog = logWorkoutInput.omit({ workout_id: true });
const setLog = logSetInput.omit({ workout_id: true });

const isId = (value: string) => id.safeParse(value).success;
const body = (request: Request) => readJson(request, MAX_BODY_BYTES);
const withField = (input: unknown, key: string, value: string) => (isPlainObject(input) ? { ...input, [key]: value } : input);

/** A query parameter, with an empty one treated as missing. */
function param(url: URL, name: string): string | undefined {
  return url.searchParams.get(name) || undefined;
}

/** A path segment as text. One with broken percent-encoding can't name anything, so it's a 404. */
function decoded(segment: string): string {
  try {
    return decodeURIComponent(segment);
  } catch {
    throw new HttpError(404, "not_found");
  }
}

const list = (value: string | undefined) => value?.split(",").map((part) => part.trim()).filter(Boolean);
const number = (value: string | undefined) => (value === undefined ? undefined : Number(value));

async function route(request: Request, path: string, userId: string, coach: Coach, env: Env): Promise<Response> {
  const { method } = request;
  const url = new URL(request.url);

  if (path === "/me") {
    if (method === "GET") return json({ id: userId, ...(await coach.getProfile()) });
    if (method === "PATCH") {
      const updated = await coach.updateMe(parseInput(mePatch, await body(request)));
      return isCoachError(updated) ? coachErrorResponse(updated) : json({ id: userId, ...updated });
    }
    if (method === "DELETE") return deleteAccount(userId, coach, env);
    return methodNotAllowed("GET, PATCH, DELETE");
  }

  if (path === "/exercises") {
    if (method === "GET") {
      const query = parseInput(exerciseListQuery, {
        query: param(url, "q"),
        modality: param(url, "modality"),
        movement_pattern: param(url, "movement_pattern"),
        muscle: param(url, "muscle"),
        area: param(url, "area"),
        equipment: list(param(url, "equipment")),
        limit: number(param(url, "limit")),
      });
      return json({ exercises: await coach.searchExercises({ ...query, limit: query.limit ?? DEFAULT_EXERCISE_LIMIT }) });
    }
    if (method === "POST") {
      const added = await coach.addExercise(parseInput(exerciseInput, await body(request)));
      return isCoachError(added) ? coachErrorResponse(added) : json(added, 201);
    }
    return methodNotAllowed("GET, POST");
  }

  const exercise = path.match(/^\/exercises\/([^/]+)$/);
  if (exercise) {
    if (method !== "GET") return methodNotAllowed("GET");
    const found = await coach.getExercise(decoded(exercise[1]).toLowerCase());
    return isCoachError(found) ? coachErrorResponse(found) : json(found);
  }

  if (path === "/injuries") {
    if (method === "GET") {
      const statuses = list(param(url, "status"));
      return json({ injuries: await coach.listInjuries(statuses ? parseInput(injuryStatuses, statuses) : undefined) });
    }
    if (method === "POST") return json(await coach.logInjury(parseInput(injuryInput, await body(request))), 201);
    return methodNotAllowed("GET, POST");
  }

  const injury = path.match(/^\/injuries\/([^/]+)$/);
  if (injury) {
    if (method !== "PATCH") return methodNotAllowed("PATCH");
    const injuryId = decoded(injury[1]);
    if (!isId(injuryId)) return error(404, "injury_not_found");
    const updated = await coach.updateInjury({ ...parseInput(injuryPatch, await body(request)), injury_id: injuryId });
    return isCoachError(updated) ? coachErrorResponse(updated) : json({ injury: updated });
  }

  const week = path.match(/^\/weeks\/([^/]+)$/);
  if (week) {
    if (method !== "GET") return methodNotAllowed("GET");
    const date = decoded(week[1]);
    if (date !== "current" && !isDate(date)) return error(400, "invalid_date", { message: "Use current or a date as YYYY-MM-DD." });
    return json(await coach.getWeek(date === "current" ? undefined : date));
  }

  if (path === "/workouts") {
    if (method !== "POST") return methodNotAllowed("POST");
    const logged = await coach.logWorkout(parseInput(workoutLog, await body(request)));
    return isCoachError(logged) ? coachErrorResponse(logged) : json({ workout: logged }, 201);
  }

  const workout = path.match(/^\/workouts\/([^/]+)(?:\/(log|sets))?$/);
  if (workout) {
    const workoutId = decoded(workout[1]);
    const action = workout[2];
    if (action === "log") {
      if (method !== "POST") return methodNotAllowed("POST");
      if (!isId(workoutId)) return error(404, "workout_not_found");
      const logged = await coach.logWorkout({ ...parseInput(workoutLog, await body(request)), workout_id: workoutId });
      return isCoachError(logged) ? coachErrorResponse(logged) : json({ workout: logged });
    }
    if (action === "sets") {
      if (method !== "POST") return methodNotAllowed("POST");
      if (!isId(workoutId)) return error(404, "workout_not_found");
      const logged = await coach.logSet({ ...parseInput(setLog, await body(request)), workout_id: workoutId });
      return isCoachError(logged) ? coachErrorResponse(logged) : json({ set: logged.set, workout: logged.workout }, 201);
    }
    if (!isId(workoutId)) return method === "GET" || method === "PATCH" ? error(404, "workout_not_found") : methodNotAllowed("GET, PATCH");
    if (method === "GET") {
      const found = await coach.getWorkout(workoutId);
      return isCoachError(found) ? coachErrorResponse(found) : json({ workout: found });
    }
    if (method === "PATCH") {
      const updated = await coach.updateWorkout(parseInput(updateWorkoutInput, withField(await body(request), "workout_id", workoutId)));
      return isCoachError(updated) ? coachErrorResponse(updated) : json(updated);
    }
    return methodNotAllowed("GET, PATCH");
  }

  if (path === "/history") {
    if (method !== "GET") return methodNotAllowed("GET");
    const query = parseInput(historyQuery, {
      exercise_slug: param(url, "exercise"),
      from: param(url, "from"),
      to: param(url, "to"),
      kind: param(url, "kind"),
      limit: number(param(url, "limit")),
    });
    const history = await coach.getHistory(query);
    return isCoachError(history) ? coachErrorResponse(history) : json(history);
  }

  if (path === "/notes") {
    if (method !== "GET") return methodNotAllowed("GET");
    const kinds = list(param(url, "kind"));
    if (kinds?.some((kind) => !NOTE_KINDS.includes(kind as NoteKind))) return error(400, "invalid_kind", { kinds: NOTE_KINDS });
    return json({ notes: await coach.listNotes(kinds as NoteKind[] | undefined) });
  }

  if (path.startsWith("/notes/")) {
    if (method !== "GET") return methodNotAllowed("GET");
    const note = await coach.getNote(decoded(path.slice("/notes/".length)));
    return note ? json(note) : error(404, "note_not_found");
  }

  if (path === "/versions") {
    if (method !== "GET") return methodNotAllowed("GET");
    const notePath = param(url, "path");
    if (!notePath) return error(400, "path_required");
    return json({ versions: await coach.listVersions(notePath) });
  }

  const restore = path.match(/^\/versions\/(\d+)\/restore$/);
  if (restore) {
    if (method !== "POST") return methodNotAllowed("POST");
    const restored = await coach.restoreVersion(Number(restore[1]));
    return restored ? json({ path: restored }) : error(404, "version_not_found");
  }

  return error(404, "not_found");
}

async function deleteAccount(userId: string, coach: Coach, env: Env): Promise<Response> {
  if (!env.WORKOS_API_KEY) return error(503, "account_deletion_unavailable");
  await revokeMcpGrants((env as SignInEnv).OAUTH_PROVIDER, userId);
  await coach.wipe();
  if (!(await deleteWorkosUser(userId, env.WORKOS_API_KEY))) return error(502, "account_deletion_failed");
  return new Response(null, { status: 204 });
}
