import { DynamicWorkerExecutor, generateTypesFromJsonSchema, type ExecuteResult } from "@cloudflare/codemode";
import { COACH_API, type ApiName } from "@day24/instructions";
import { z } from "zod";
import type { UserCoach } from "../coach";
import {
  appendLogInput,
  checkWikiInput,
  coachError,
  editPageInput,
  exerciseInput,
  exerciseQuery,
  getExerciseInput,
  getWeekInput,
  historyQuery,
  injuryInput,
  isCoachError,
  listPagesInput,
  logSetInput,
  logWorkoutInput,
  movePageInput,
  planWeekInput,
  profilePatch,
  readPageInput,
  recallInput,
  rememberInput,
  removePageInput,
  searchPagesInput,
  updateInjuryInput,
  updateWorkoutInput,
  writePageInput,
  type Rpc,
} from "../contract";

export type Coach = Rpc<UserCoach>;

const SCRIPT_TIMEOUT_MS = 30_000;

export const executeInput = z.object({ code: z.string().trim().min(1).max(20_000) });

/** The contract's schema with each field described from the instructions package, so the wording lives in one place. */
export function describedInputs<S extends z.ZodObject>(schema: S, wording: { inputs: Record<string, string> }): S {
  const described = Object.fromEntries(Object.entries(schema.shape).map(([key, field]) => [key, (field as z.ZodType).describe(wording.inputs[key] ?? "")]));
  return schema.extend(described) as unknown as S;
}

export const hasFilter = (query: z.infer<typeof exerciseQuery>) =>
  Boolean(query.query || query.modality || query.movement_pattern || query.muscle || query.area || query.equipment?.length);

interface Method<S extends z.ZodObject> {
  schema: S;
  run: (coach: Coach, input: z.infer<S>) => Promise<unknown>;
}

const method = <S extends z.ZodObject>(schema: S, run: Method<S>["run"]): Method<S> => ({ schema, run });

const METHODS: Record<ApiName, Method<z.ZodObject>> = {
  saveProfile: method(profilePatch, (coach, patch) => coach.saveProfile(patch, "mcp")),
  remember: method(rememberInput, async (coach, { fact }) => ({ saved: (await coach.remember(fact)).saved })),
  recall: method(recallInput, (coach, { query }) => coach.recall(query)),
  searchExercises: method(exerciseQuery, async (coach, query) =>
    hasFilter(query) ? coach.searchExercises(query) : coachError("invalid_input", "Send a query or at least one filter."),
  ),
  getExercise: method(getExerciseInput, (coach, { slug }) => coach.getExercise(slug)),
  addExercise: method(exerciseInput, (coach, input) => coach.addExercise(input)),
  logInjury: method(injuryInput, (coach, input) => coach.logInjury(input)),
  updateInjury: method(updateInjuryInput, (coach, input) => coach.updateInjury(input)),
  planWeek: method(planWeekInput, (coach, input) => coach.planWeek(input)),
  getWeek: method(getWeekInput, (coach, { week_start }) => coach.getWeek(week_start)),
  updateWorkout: method(updateWorkoutInput, (coach, input) => coach.updateWorkout(input)),
  logWorkout: method(logWorkoutInput, (coach, input) => coach.logWorkout(input)),
  logSet: method(logSetInput, (coach, input) => coach.logSet(input)),
  getHistory: method(historyQuery, (coach, query) => coach.getHistory(query)),
  readPage: method(readPageInput, (coach, { path }) => coach.readPage(path)),
  listPages: method(listPagesInput, (coach, { prefix }) => coach.listPages(prefix)),
  searchPages: method(searchPagesInput, (coach, { query }) => coach.searchPages(query)),
  writePage: method(writePageInput, (coach, input) => coach.writePage(input)),
  editPage: method(editPageInput, (coach, input) => coach.editPage(input)),
  movePage: method(movePageInput, (coach, input) => coach.movePage(input)),
  removePage: method(removePageInput, (coach, { path }) => coach.removePage(path)),
  appendLog: method(appendLogInput, (coach, input) => coach.appendLog(input)),
  checkWiki: method(checkWikiInput, (coach) => coach.checkWiki()),
} as Record<ApiName, Method<z.ZodObject>>;

/**
 * The `coach.*` declarations that go in execute's description, generated from the contract and the instructions' wording.
 * The generator repeats every field's description as an `@param` line and declares an `unknown` output per method,
 * so those lines go: the input types already carry the descriptions, and each method says what it resolves to.
 */
export const API_TYPES = generateTypesFromJsonSchema(
  Object.fromEntries(
    COACH_API.map((wording) => [
      wording.name,
      {
        description: `${wording.description} Resolves to ${wording.returns}.`,
        inputSchema: z.toJSONSchema(describedInputs(METHODS[wording.name].schema, wording), { io: "input" }) as never,
      },
    ]),
  ),
)
  .replace("declare const codemode:", "declare const coach:")
  .replace(/^\s*\* @param .*\n/gm, "")
  .replace(/^type \w+Output = unknown\n/gm, "")
  .replace(/Promise<\w+Output>/g, "Promise<any>");

/** The methods a script can call, bound to one person's coach. A call either resolves or throws a message the model can act on. */
export function coachApi(coach: Coach, onCall: (name: ApiName) => void = () => {}): Record<ApiName, (input?: unknown) => Promise<unknown>> {
  const entries = (Object.entries(METHODS) as [ApiName, Method<z.ZodObject>][]).map(([name, { schema, run }]) => [
    name,
    async (input: unknown = {}) => {
      const parsed = schema.safeParse(input);
      if (!parsed.success) throw new Error(`coach.${name}: ${z.prettifyError(parsed.error)}`);
      const result = await run(coach, parsed.data);
      if (isCoachError(result)) throw new Error(`coach.${name}: ${result.message}`);
      onCall(name);
      return result;
    },
  ]);
  return Object.fromEntries(entries);
}

export interface ScriptRun extends ExecuteResult {
  /** The coach.* calls that finished, in order. */
  calls: ApiName[];
}

/** Runs the model's script in a fresh isolate with no network, no env and nothing but `coach.*`, which is bound to `coach` here on the host. */
export async function runScript(code: string, coach: Coach, loader: WorkerLoader): Promise<ScriptRun> {
  const calls: ApiName[] = [];
  const executor = new DynamicWorkerExecutor({ loader, timeout: SCRIPT_TIMEOUT_MS });
  try {
    return { ...(await executor.execute(code, [{ name: "coach", fns: coachApi(coach, (name) => calls.push(name)) }])), calls };
  } catch (e) {
    return { result: undefined, error: e instanceof Error ? e.message : String(e), calls };
  }
}
