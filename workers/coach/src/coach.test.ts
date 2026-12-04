import { runDurableObjectAlarm, runInDurableObject } from "cloudflare:test";
import { env } from "cloudflare:workers";
import { afterEach, describe, expect, it, vi } from "vitest";
import type { UserCoach } from "./coach";
import { isCoachError } from "./contract";
import { migrate, SCHEMA_VERSION, WIKI_VERSION } from "./schema";
import { addDays, londonDate } from "./time";
import { callMcp, coachFor, fakeReflection, fakeUser, jsonReply, mockClaude, mockWorkos, signInToMcp } from "./testing";

const inCoach = <T>(sub: string, fn: (coach: UserCoach, sql: SqlStorage) => T | Promise<T>) => runInDurableObject(coachFor(sub), (coach: UserCoach, state) => fn(coach, state.storage.sql));

const settings = (sql: SqlStorage) => sql.exec<{ key: string; value: string }>("SELECT key, value FROM settings").toArray();

const tableCount = (sql: SqlStorage) => sql.exec<{ n: number }>("SELECT COUNT(*) AS n FROM sqlite_master WHERE type = 'table' AND name NOT LIKE 'sqlite_%' AND name NOT LIKE '_cf_%'").one().n;

describe("UserCoach", () => {
  it("migrates once, however often it's opened", async () => {
    await inCoach(fakeUser(), (coach, sql) => {
      coach.init();
      coach.init();
      const versions = sql.exec<{ version: number }>("SELECT version FROM schema_migrations").toArray();
      expect(versions.map((v) => v.version)).toEqual(Array.from({ length: SCHEMA_VERSION }, (_, i) => i + 1));
    });
  });

  it("gives a new person an empty USER.md, once", async () => {
    const sub = fakeUser();
    await inCoach(sub, (coach) => coach.init());
    const coach = coachFor(sub);
    expect(await coach.getNote("USER.md")).toMatchObject({ path: "USER.md", kind: "user", frontmatter: {}, body: "" });
    expect((await coach.listVersions("USER.md")).map((v) => v.actor)).toEqual(["seed"]);
  });

  it("checks the profile before saving their own words", async () => {
    const coach = coachFor(fakeUser());
    expect(await coach.updateMe({ about: "Fake words", profile: { days_per_week: 9 } })).toMatchObject({ error: "invalid_input" });
    expect(await coach.getProfile()).toMatchObject({ about: "" });
  });

  it("gives two people separate Durable Objects", async () => {
    const alice = fakeUser();
    const bob = fakeUser();
    expect(coachFor(alice).id.toString()).not.toBe(coachFor(bob).id.toString());
    await inCoach(alice, (coach, sql) => {
      coach.init();
      sql.exec("INSERT INTO settings (key, value) VALUES ('fake', 'Fake Alice')");
    });
    expect(await inCoach(bob, (coach, sql) => (coach.init(), settings(sql)))).toEqual([]);
    expect(await inCoach(alice, (_, sql) => settings(sql))).toEqual([{ key: "fake", value: "Fake Alice" }]);
  });

  it("wipes every table, then migrates afresh when it's next used", async () => {
    const sub = fakeUser();
    await inCoach(sub, (coach, sql) => {
      coach.init();
      sql.exec("INSERT INTO settings (key, value) VALUES ('fake', 'gone soon')");
    });
    await coachFor(sub).wipe();
    expect(await inCoach(sub, (_, sql) => tableCount(sql))).toBe(0);
    expect(await inCoach(sub, (coach, sql) => (coach.init(), settings(sql)))).toEqual([]);
  });

  it("backfills the recall index when it opens a database from before it", async () => {
    const sub = fakeUser();
    const T = "2026-11-20T10:00:00.000Z";
    await inCoach(sub, (_, sql) => {
      migrate(sql, T, 1);
      sql.exec("INSERT INTO files (path, kind, body, updated_at) VALUES ('USER.md', 'user', 'Fake Alice plays fake padel.', ?)", T);
      sql.exec("INSERT INTO injuries (id, title, areas, cause, created_at, updated_at) VALUES ('in_fake000001', 'Fake sore wrist', '[\"wrist\"]', 'Fake padel smashes', ?, ?)", T, T);
      sql.exec("INSERT INTO programs (id, title, goal, status, started_on, created_at, updated_at) VALUES ('pg_fake000001', 'Fake padel block', 'Fake smash power', 'active', '2026-11-16', ?, ?)", T, T);
      sql.exec("INSERT INTO weeks (week_start, program_id, focus, created_at, updated_at) VALUES ('2026-11-16', 'pg_fake000001', 'Fake padel footwork', ?, ?)", T, T);
      sql.exec("INSERT INTO workouts (id, week_start, date, kind, title, status, feedback, created_at, updated_at) VALUES ('wk_fake000001', '2026-11-16', '2026-11-18', 'other', 'Fake padel', 'done', 'Fake smashes landed', ?, ?)", T, T);
      sql.exec("INSERT INTO set_logs (id, workout_id, exercise_slug, set_number, reps, note, logged_at) VALUES ('st_fake000001', 'wk_fake000001', 'back-squat', 1, 5, 'Fake padel legs', ?)", T);
    });
    const hits = await coachFor(sub).recall("padel");
    expect(hits.map((hit) => hit.source).sort()).toEqual(["injury", "note", "program", "week", "workout"]);
    expect(await inCoach(sub, (_, sql) => sql.exec<{ version: number }>("SELECT MAX(version) AS version FROM schema_migrations").one().version)).toBe(SCHEMA_VERSION);
  });

  it("seeds the wiki for a person from before it, keeping their notes", async () => {
    const sub = fakeUser();
    await inCoach(sub, (_, sql) => {
      migrate(sql, "2026-11-20T10:00:00.000Z", WIKI_VERSION - 1);
      sql.exec("INSERT INTO files (path, kind, body, updated_at) VALUES ('USER.md', 'user', 'Fake Alice plays fake tennis.', '2026-11-20T10:00:00.000Z')");
    });
    const coach = coachFor(sub);
    expect((await coach.listPages()).map((page) => page.path)).toEqual(["wiki/SCHEMA.md", "wiki/index.md", "wiki/log.md"]);
    expect(await coach.getNote("USER.md")).toMatchObject({ kind: "user", body: "Fake Alice plays fake tennis." });
    expect(await coach.writePage({ path: "wiki/fake.md", body: "# Fake\n" })).toEqual({ path: "wiki/fake.md", created: true });
  });

  it("swaps a person's recall strategy at once, and back to the Worker's", async () => {
    const coach = coachFor(fakeUser());
    await coach.remember("Fake squats felt heavy");
    expect(await coach.recall("squatting")).toHaveLength(1);
    await coach.setRecallStrategy("words");
    expect(await coach.recall("squatting")).toEqual([]);
    await coach.setRecallStrategy(null);
    expect(await coach.recall("squatting")).toHaveLength(1);
  });
});

describe("reflection on the alarm", () => {
  afterEach(() => {
    vi.restoreAllMocks();
  });

  const LESSON = "Push the fake squats, she has more in her";

  async function callTool(token: string, name: string, args: Record<string, unknown> = {}): Promise<string> {
    const { result } = await (await callMcp(token, "tools/call", { name, arguments: args })).rpc();
    return result.content.map((part: { text: string }) => part.text).join("\n");
  }

  const logWorkout = (token: string, input: Record<string, unknown>) => callTool(token, "execute", { code: `async () => { await coach.logWorkout(${JSON.stringify(input)}); }` });

  const logSquats = (token: string, args: Record<string, unknown> = {}) =>
    logWorkout(token, { kind: "gym", title: "Fake squat day", rpe: 8, pain: 4, feedback: "Fake knee grumbled", sets: [{ exercise_slug: "back-squat", reps: 5, load_kg: 60 }], ...args });

  const workoutState = (sub: string) =>
    inCoach(sub, (_, sql) => sql.exec<{ id: string; reflection_attempts: number; reflected_at: string | null; reflection_error: string | null }>("SELECT id, reflection_attempts, reflected_at, reflection_error FROM workouts").one());

  /** Skips the quiet time, so the alarm finds the workout due. */
  const makeDue = (sub: string) => inCoach(sub, (_, sql) => sql.exec("UPDATE workouts SET reflect_after = ?", new Date(Date.now() - 60_000).toISOString()));

  const alarmAt = (sub: string) => runInDurableObject(coachFor(sub), (_: UserCoach, state) => state.storage.getAlarm());

  async function signIn(): Promise<{ sub: string; token: string }> {
    const sub = fakeUser();
    return { sub, token: await signInToMcp(sub, mockWorkos()) };
  }

  it("is set for when things go quiet after a log", async () => {
    const sub = fakeUser();
    const before = Date.now();
    const logged = await coachFor(sub).logWorkout({ kind: "gym", title: "Fake squat day", rpe: 7 });
    expect(isCoachError(logged)).toBe(false);
    expect(await alarmAt(sub)).toBeGreaterThanOrEqual(before + 20 * 60_000);
  });

  it("files a reflection, and the lesson and the signal are in the next open_coach", async () => {
    const { sub, token } = await signIn();
    await logSquats(token);
    await makeDue(sub);
    const claude = mockClaude(jsonReply(fakeReflection));
    expect(await runDurableObjectAlarm(coachFor(sub))).toBe(true);

    expect(claude.requests).toHaveLength(1);
    expect(claude.requests[0]).toMatchObject({ model: env.REFLECTION_MODEL, output_config: { effort: "high" } });
    expect(await workoutState(sub)).toMatchObject({ reflected_at: expect.any(String), reflection_error: null });
    const brief = await callTool(token, "open_coach");
    expect(brief).toContain(`### Lessons (how to coach them)\n\n- Fake Alice likes the plan written out sessions/2020-01-01-wk_forgedlink in full\n- ${LESSON}`);
    expect(brief).toContain("- Fake squat best is 3 × 5 at 60 kg");
    expect(brief).toMatch(/Signals from recent sessions, not logged as injuries:\n- .*Fake squat day: Fake left knee 4\/10 on the last set of squats/);
    expect(await coachFor(sub).listInjuries()).toEqual([]);
    expect(await alarmAt(sub)).toBeNull();
  });

  it("replaces a workout's lines when it's logged again and reflected on again", async () => {
    const { sub, token } = await signIn();
    await logSquats(token);
    await makeDue(sub);
    mockClaude(jsonReply(fakeReflection));
    await runDurableObjectAlarm(coachFor(sub));
    const first = await coachFor(sub).getProfile();

    const { id } = await workoutState(sub);
    await logWorkout(token, { workout_id: id, feedback: "Fake knee fine the next day" });
    expect(await workoutState(sub)).toMatchObject({ reflected_at: null });
    await makeDue(sub);
    mockClaude(jsonReply(fakeReflection));
    expect(await runDurableObjectAlarm(coachFor(sub))).toBe(true);

    expect((await coachFor(sub).getProfile()).learned).toEqual(first.learned);
    expect(first.learned).toHaveLength(2);
    const brief = await callTool(token, "open_coach");
    expect(brief.split(LESSON)).toHaveLength(2);
  });

  it("lints the wiki after enough sessions, filing what they taught", async () => {
    const sub = fakeUser();
    for (const ago of [3, 2, 1]) await coachFor(sub).logWorkout({ kind: "tennis", title: `Fake hitting ${ago}`, date: addDays(londonDate(new Date()), -ago), rpe: 6 });
    await makeDue(sub);
    const lint = { summary: "Fake: filed the hitting", moves: [], writes: [{ path: "wiki/tennis/fake-hitting.md", body: "# Fake hitting\n\nThree fake sessions.\n" }], removes: [] };
    const claude = mockClaude(jsonReply(fakeReflection), jsonReply(fakeReflection), jsonReply(fakeReflection), jsonReply(lint));
    await runDurableObjectAlarm(coachFor(sub));
    expect(claude.requests).toHaveLength(4);
    expect(claude.requests[3].messages[0].content).toContain('<session path="sessions/');
    expect(await coachFor(sub).readPage("wiki/tennis/fake-hitting.md")).toMatchObject({ summary: "Three fake sessions." });
    expect((await coachFor(sub).listVersions("wiki/tennis/fake-hitting.md")).map((v) => v.actor)).toEqual(["lint"]);
  });

  it("records a refusal and doesn't try it again", async () => {
    const { sub, token } = await signIn();
    await logSquats(token);
    await makeDue(sub);
    const claude = mockClaude({ content: [], stop_reason: "refusal" });
    await runDurableObjectAlarm(coachFor(sub));
    expect(await workoutState(sub)).toMatchObject({ reflected_at: null, reflection_error: "Claude declined.", reflection_attempts: 1 });
    expect(await alarmAt(sub)).toBeNull();
    expect(await runDurableObjectAlarm(coachFor(sub))).toBe(false);
    expect(claude.requests).toHaveLength(1);
    expect(await callTool(token, "open_coach")).toContain("### Lessons (how to coach them)\n\nNone yet.");
  });

  it("tries again later when Claude is overloaded", async () => {
    const { sub, token } = await signIn();
    await logSquats(token);
    await makeDue(sub);
    const overloaded = { status: 529, message: "Overloaded" };
    mockClaude(overloaded, overloaded);
    const before = Date.now();
    await runDurableObjectAlarm(coachFor(sub));
    expect(await workoutState(sub)).toMatchObject({ reflected_at: null, reflection_error: null, reflection_attempts: 1 });
    const next = await alarmAt(sub);
    expect(next).toBeGreaterThanOrEqual(before + 60_000);
    expect(next).toBeLessThan(before + 5 * 60_000);
  });

  it("is set by the next open_coach when a workout was logged before there was a key", async () => {
    const sub = fakeUser();
    await runInDurableObject(coachFor(sub), async (coach: UserCoach, state) => {
      const withKey = (coach as unknown as { env: Env }).env;
      (coach as unknown as { env: Env }).env = { ...withKey, ANTHROPIC_API_KEY: undefined as unknown as string };
      await coach.logWorkout({ kind: "gym", title: "Fake squat day", rpe: 7 });
      expect(await state.storage.getAlarm()).toBeNull();
      (coach as unknown as { env: Env }).env = withKey;
      coach.getBrief();
    });
    await vi.waitFor(async () => expect(await alarmAt(sub)).not.toBeNull());
  });

  it("without a key, makes no call and sets no alarm, and every tool still works", async () => {
    const sub = fakeUser();
    const claude = mockClaude(jsonReply(fakeReflection));
    const warn = vi.spyOn(console, "warn").mockImplementation(() => {});
    await runInDurableObject(coachFor(sub), async (coach: UserCoach, state) => {
      (coach as unknown as { env: Env }).env = { ...env, ANTHROPIC_API_KEY: undefined as unknown as string };
      expect(isCoachError(await coach.logWorkout({ kind: "gym", title: "Fake squat day", rpe: 7 }))).toBe(false);
      expect(await state.storage.getAlarm()).toBeNull();
      state.storage.sql.exec("UPDATE workouts SET reflect_after = ?", new Date(Date.now() - 60_000).toISOString());
      await coach.alarm();
      expect(coach.getBrief()).toContain("Fake squat day");
    });
    expect(claude.requests).toEqual([]);
    expect(warn.mock.calls.map(([line]) => JSON.parse(line))).toEqual([{ event: "coach_reflection_skipped", reason: "no_api_key", due: 1 }]);
  });
});
