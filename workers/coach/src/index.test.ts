import { runInDurableObject } from "cloudflare:test";
import { env, exports } from "cloudflare:workers";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { UserCoach } from "./coach";
import type { Rpc } from "./contract";
import { BASE_PATH } from "./http";
import { api, callMcp, coachFor, fakeInjury, fakeUser, MCP_ORIGIN, mockWorkos, signInToMcp, signToken, type WorkosMock } from "./testing";
import { londonDate, weekStartOf } from "./time";

let workos: WorkosMock;
beforeEach(() => {
  workos = mockWorkos();
});
afterEach(() => {
  vi.restoreAllMocks();
});

describe("sign-in", () => {
  it("answers 404 outside its own path, before checking anything", async () => {
    const response = await api("/../../elsewhere", { sub: null });
    expect(response.status).toBe(404);
  });

  it("needs a valid WorkOS token for /me", async () => {
    const response = await api("/me", { sub: null });
    expect(response.status).toBe(401);
    expect(await response.json()).toEqual({ error: "sign_in_required" });
    expect(response.headers.get("WWW-Authenticate")).toBe('Bearer realm="day24"');
  });

  it("rejects an expired token", async () => {
    const expired = await signToken({ expiresAt: Math.floor(Date.now() / 1000) - 10 });
    const response = await exports.default.fetch(`https://build40for40.com${BASE_PATH}/me`, { headers: { Authorization: `Bearer ${expired}` } });
    expect(response.status).toBe(401);
  });

  it("answers on the MCP host's path too", async () => {
    const sub = fakeUser();
    const response = await exports.default.fetch(`${MCP_ORIGIN}${BASE_PATH}/me`, { headers: { Authorization: `Bearer ${await signToken({ sub })}` } });
    expect(await response.json()).toMatchObject({ id: sub });
  });
});

describe("/me", () => {
  it("says who's signed in", async () => {
    const sub = fakeUser();
    const response = await api("/me", { sub });
    expect(response.status).toBe(200);
    expect(await response.json()).toMatchObject({ id: sub, profile: { goals: [], onboarded_at: null }, about: "", learned: [], onboarding_needed: true });
  });

  it("answers 405 for the wrong method and 404 for a path it doesn't have", async () => {
    const wrong = await api("/me", { method: "PUT" });
    expect(wrong.status).toBe(405);
    expect(wrong.headers.get("Allow")).toBe("GET, PATCH, DELETE");
    expect(await (await api("/nothing")).json()).toEqual({ error: "not_found" });
  });

  it("wipes the coach and then deletes the WorkOS user", async () => {
    const sub = fakeUser();
    await runInDurableObject(coachFor(sub), (coach: UserCoach) => {
      coach.init();
      coach.sql.exec("INSERT INTO settings (key, value) VALUES ('fake', 'Fake Alice')");
    });
    const response = await api("/me", { sub, method: "DELETE" });
    expect(response.status).toBe(204);
    expect(workos.deletedUsers).toEqual([sub]);
    const tables = await runInDurableObject(coachFor(sub), (_: UserCoach, state) => state.storage.sql.exec("SELECT name FROM sqlite_master WHERE name = 'settings'").toArray());
    expect(tables).toEqual([]);
  });

  it("signs MCP clients out of the coach it deletes", async () => {
    const sub = fakeUser();
    const token = await signInToMcp(sub, workos);
    expect((await api("/me", { sub, method: "DELETE" })).status).toBe(204);
    expect((await callMcp(token, "tools/list")).status).toBe(401);
  });

  it("reports a WorkOS failure after wiping, so it's safe to retry", async () => {
    workos.deleteStatus = 500;
    const response = await api("/me", { sub: fakeUser(), method: "DELETE" });
    expect(response.status).toBe(502);
    expect(await response.json()).toEqual({ error: "account_deletion_failed" });
  });
});

describe("MCP discovery", () => {
  const metadataUrl = `${MCP_ORIGIN}/.well-known/oauth-protected-resource/mcp`;

  it("challenges an MCP request without a token, pointing at the resource metadata", async () => {
    const response = await callMcp(null, "tools/list");
    expect(response.status).toBe(401);
    expect(response.headers.get("WWW-Authenticate")).toContain(`resource_metadata="${metadataUrl}"`);
  });

  it("shows a browser the landing page at the bare host and under build40for40.com/encorexl/", async () => {
    for (const url of [`${MCP_ORIGIN}/`, "https://build40for40.com/encorexl/"]) {
      const response = await exports.default.fetch(url, { headers: { Accept: "text/html" } });
      expect(response.status).toBe(200);
      expect(await response.text()).toContain("https://encorexl.build40for40.com/mcp");
    }
  });

  it("answers MCP calls sent to the bare host", async () => {
    const headers = { Host: new URL(MCP_ORIGIN).host, "Content-Type": "application/json", Accept: "application/json, text/event-stream" };
    const body = JSON.stringify({ jsonrpc: "2.0", id: 1, method: "tools/list", params: {} });
    const refused = await exports.default.fetch(`${MCP_ORIGIN}/`, { method: "POST", headers, body });
    expect(refused.status).toBe(401);
    expect(refused.headers.get("WWW-Authenticate")).toContain(`resource_metadata="${metadataUrl}"`);
    const token = await signInToMcp(fakeUser(), mockWorkos());
    const listed = await exports.default.fetch(`${MCP_ORIGIN}/`, { method: "POST", headers: { ...headers, Authorization: `Bearer ${token}` }, body });
    expect(listed.status).toBe(200);
    expect(await listed.text()).toContain("open_coach");
  });

  it("serves the resource metadata under the resource's path and at the root", async () => {
    const atPath = await exports.default.fetch(metadataUrl);
    const atRoot = await exports.default.fetch(`${MCP_ORIGIN}/.well-known/oauth-protected-resource`);
    const metadata = await atPath.json();
    expect(metadata).toMatchObject({ resource: env.MCP_RESOURCE, authorization_servers: [MCP_ORIGIN] });
    expect(atRoot.status).toBe(200);
    expect(await atRoot.json()).toEqual(metadata);
  });

  it("advertises sign-in with both client metadata documents and dynamic registration", async () => {
    const response = await exports.default.fetch(`${MCP_ORIGIN}/.well-known/oauth-authorization-server`);
    expect(await response.json()).toMatchObject({
      issuer: MCP_ORIGIN,
      authorization_endpoint: `${MCP_ORIGIN}/authorize`,
      token_endpoint: `${MCP_ORIGIN}/token`,
      registration_endpoint: `${MCP_ORIGIN}/register`,
      client_id_metadata_document_supported: true,
      code_challenge_methods_supported: ["S256"],
    });
  });

  it("keeps the REST API on WorkOS tokens, so an MCP token doesn't open it", async () => {
    const token = await signInToMcp(fakeUser(), workos);
    const response = await exports.default.fetch(`https://build40for40.com${BASE_PATH}/me`, { headers: { Authorization: `Bearer ${token}` } });
    expect(response.status).toBe(401);
  });
});

const rpc = (sub: string) => coachFor(sub) as unknown as Rpc<UserCoach>;

async function planToday(sub: string): Promise<{ workoutId: string; itemId: string }> {
  const planned = await rpc(sub).planWeek({
    program_title: "Fake program",
    workouts: [{ date: londonDate(new Date()), kind: "gym", title: "Fake lower body", items: [{ exercise_slug: "back-squat", sets: 3, reps: 5, load_kg: 60 }] }],
  });
  if ("error" in planned) throw new Error(planned.message);
  const [workout] = planned.week.workouts;
  return { workoutId: workout.id, itemId: workout.items[0].id };
}

describe("the REST journey", () => {
  it("onboards, logs an injury, flags it, reads the week, logs the workout and reads it back", async () => {
    const sub = fakeUser();
    const today = londonDate(new Date());

    const me = await api("/me", { sub, method: "PATCH", body: { about: "Fake Alice, back on court.", profile: { goals: ["Fake goal"], days_per_week: 3, session_minutes: 60 } } });
    expect(me.status).toBe(200);
    expect(await me.json()).toMatchObject({ id: sub, about: "Fake Alice, back on court.", profile: { goals: ["Fake goal"], onboarded_at: expect.any(String) }, onboarding_needed: false });

    const logged = await api("/injuries", { sub, method: "POST", body: fakeInjury() });
    expect(logged.status).toBe(201);
    const { injury } = (await logged.json()) as { injury: { id: string } };
    expect(await (await api("/injuries?status=active,recovering", { sub })).json()).toMatchObject({ injuries: [{ id: injury.id, title: "Fake left knee" }] });

    const search = (await (await api("/exercises?q=back+squat&limit=3", { sub })).json()) as { exercises: { exercise: { slug: string }; warnings: { injury_id: string; reason: string }[] }[] };
    const backSquat = search.exercises.find((hit) => hit.exercise.slug === "back-squat");
    expect(backSquat?.warnings).toMatchObject([{ injury_id: injury.id, reason: "stresses_area" }]);
    expect(await (await api("/exercises/back-squat", { sub })).json()).toMatchObject({ exercise: { slug: "back-squat", source: "catalogue" }, warnings: [{ injury_id: injury.id }] });
    expect(await (await api("/exercises/Back-Squat", { sub })).json()).toMatchObject({ exercise: { slug: "back-squat" } });

    const { workoutId } = await planToday(sub);
    const week = await (await api("/weeks/current", { sub })).json();
    expect(week).toMatchObject({ week_start: weekStartOf(today), today, week: { program: { title: "Fake program" }, workouts: [{ id: workoutId, status: "planned" }] } });
    expect(await (await api(`/weeks/${today}`, { sub })).json()).toEqual(week);

    const done = await api(`/workouts/${workoutId}/log`, { sub, method: "POST", body: { as_planned: true, rpe: 7, feedback: "Fake feedback" } });
    expect(done.status).toBe(200);
    expect(await done.json()).toMatchObject({ workout: { id: workoutId, status: "done", rpe: 7, sets: [{ reps: 5, load_kg: 60 }, {}, {}] } });
    expect(await (await api(`/workouts/${workoutId}`, { sub })).json()).toMatchObject({ workout: { id: workoutId, feedback: "Fake feedback" } });

    const history = await (await api("/history?exercise=back-squat", { sub })).json();
    expect(history).toMatchObject({ kind: "exercise", sessions: [{ workout_id: workoutId }], best: { load_kg: 60, reps: 5, date: today } });
    expect(await (await api("/history", { sub })).json()).toMatchObject({ kind: "workouts", to: today, workouts: [{ id: workoutId }] });

    const other = fakeUser();
    expect(await (await api("/weeks/current", { sub: other })).json()).toMatchObject({ week: null });
    expect(await (await api("/injuries", { sub: other })).json()).toEqual({ injuries: [] });
    expect((await api(`/workouts/${workoutId}`, { sub: other })).status).toBe(404);
  });

  it("changes a workout, logs sets and unplanned workouts, and updates an injury", async () => {
    const sub = fakeUser();
    const { workoutId, itemId } = await planToday(sub);
    const { injury } = (await (await api("/injuries", { sub, method: "POST", body: fakeInjury() })).json()) as { injury: { id: string } };

    const changed = await api(`/workouts/${workoutId}`, { sub, method: "PATCH", body: { title: "Fake heavier lower body" } });
    expect(await changed.json()).toMatchObject({ workout: { title: "Fake heavier lower body" }, warnings: [{ injury_id: injury.id, item_id: itemId }] });

    const set = await api(`/workouts/${workoutId}/sets`, { sub, method: "POST", body: { item_id: itemId, reps: 5, load_kg: 62.5 } });
    expect(set.status).toBe(201);
    expect(await set.json()).toMatchObject({ set: { set_number: 1, load_kg: 62.5 }, workout: { status: "done" } });

    const unplanned = await api("/workouts", { sub, method: "POST", body: { kind: "tennis", title: "Fake hit", minutes: 45 } });
    expect(unplanned.status).toBe(201);
    expect(await unplanned.json()).toMatchObject({ workout: { planned: false, status: "done", minutes: 45 } });

    expect(await (await api(`/injuries/${injury.id}`, { sub, method: "PATCH", body: { status: "recovering" } })).json()).toMatchObject({ injury: { status: "recovering" } });
    expect(await (await api(`/injuries/${injury.id}`, { sub, method: "PATCH", body: {} })).json()).toMatchObject({ error: "nothing_to_change" });
  });

  it("adds their own exercise once", async () => {
    const sub = fakeUser();
    const body = { name: "Fake band walk", modality: "strength", movement_pattern: "lunge", equipment: ["mini_band"], load_kind: "none", default_metrics: ["reps"], body_areas_stressed: ["hip"] };
    const added = await api("/exercises", { sub, method: "POST", body });
    expect(added.status).toBe(201);
    expect(await added.json()).toMatchObject({ exercise: { slug: "my-fake-band-walk", source: "custom" }, warnings: [] });
    expect((await api("/exercises", { sub, method: "POST", body })).status).toBe(409);
  });

  it("keeps USER.md as a note with versions", async () => {
    const sub = fakeUser();
    await api("/me", { sub, method: "PATCH", body: { about: "Fake first words." } });
    await api("/me", { sub, method: "PATCH", body: { about: "Fake second words." } });
    expect(await (await api("/notes?kind=user", { sub })).json()).toMatchObject({ notes: [{ path: "USER.md", kind: "user" }] });
    expect(await (await api("/notes/USER.md", { sub })).json()).toMatchObject({ path: "USER.md", body: expect.stringContaining("Fake second words.") });

    const { versions } = (await (await api("/versions?path=USER.md", { sub })).json()) as { versions: { id: number; actor: string }[] };
    expect(versions.map((v) => v.actor)).toEqual(["user", "user", "seed"]);
    expect(await (await api(`/versions/${versions[1].id}/restore`, { sub, method: "POST" })).json()).toEqual({ path: "USER.md" });
    expect(await (await api("/me", { sub })).json()).toMatchObject({ about: "Fake first words." });
  });

  it("lists wiki pages as notes", async () => {
    const { notes } = (await (await api("/notes?kind=wiki", { sub: fakeUser() })).json()) as { notes: { path: string }[] };
    expect(notes.map((note) => note.path).sort()).toEqual(["wiki/SCHEMA.md", "wiki/index.md", "wiki/log.md"]);
  });

  it("answers bad requests with the spec's error codes", async () => {
    const sub = fakeUser();
    const cases: [Response, number, string][] = [
      [await api("/injuries", { sub, method: "POST", body: { title: "Fake", areas: [] } }), 400, "invalid_input"],
      [await api("/injuries", { sub, method: "POST", body: "{not json" }), 400, "invalid_json"],
      [await api("/injuries", { sub, method: "POST", body: { title: "x".repeat(70_000) } }), 413, "body_too_large"],
      [await api("/me", { sub, method: "PATCH", body: {} }), 400, "invalid_input"],
      [await api("/exercises?limit=0", { sub }), 400, "invalid_input"],
      [await api("/exercises/fake-nothing", { sub }), 404, "exercise_not_found"],
      [await api("/injuries?status=broken", { sub }), 400, "invalid_input"],
      [await api("/injuries/in_fakefake00", { sub, method: "PATCH", body: { status: "healed" } }), 404, "injury_not_found"],
      [await api("/weeks/someday", { sub }), 400, "invalid_date"],
      [await api("/workouts/wk_fakefake00", { sub }), 404, "workout_not_found"],
      [await api("/workouts", { sub, method: "POST", body: { kind: "gym", title: "Fake", date: "2099-01-01" } }), 400, "date_in_future"],
      [await api("/history?exercise=fake-nothing", { sub }), 404, "exercise_not_found"],
      [await api("/notes?kind=diary", { sub }), 400, "invalid_kind"],
      [await api("/notes/nothing.md", { sub }), 404, "note_not_found"],
      [await api("/notes/%E0", { sub }), 404, "not_found"],
      [await api("/versions", { sub }), 400, "path_required"],
      [await api("/versions/999999/restore", { sub, method: "POST" }), 404, "version_not_found"],
      [await api("/weeks/current", { sub, method: "POST" }), 405, "method_not_allowed"],
    ];
    for (const [response, status, code] of cases) {
      expect({ status: response.status, code: ((await response.json()) as { error: string }).error }).toEqual({ status, code });
    }
  });

  it("lists the issues with an invalid body", async () => {
    const response = await api("/injuries", { sub: fakeUser(), method: "POST", body: { title: "Fake", areas: ["elbows"] } });
    expect(await response.json()).toMatchObject({ error: "invalid_input", issues: [{ path: "areas.0", message: expect.any(String) }] });
  });
});
