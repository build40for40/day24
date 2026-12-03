import { env } from "cloudflare:workers";
import { API_NAMES } from "@day24/instructions";
import { describe, expect, it, vi } from "vitest";
import { coachError } from "../contract";
import { API_TYPES, coachApi, runScript, type Coach } from "./api";

const fakeCoach = (overrides: Partial<Record<keyof Coach, unknown>> = {}) => overrides as unknown as Coach;

describe("API_TYPES", () => {
  it("declares every method on coach, once, with its input type and no duplicated field descriptions", () => {
    expect(API_TYPES).toContain("declare const coach: {");
    for (const name of Object.values(API_NAMES)) expect(API_TYPES.split(`\t${name}: (input: `)).toHaveLength(2);
    expect(API_TYPES).toContain("kind: \"gym\" | \"tennis\"");
    expect(API_TYPES).not.toMatch(/@param|Output|codemode/);
  });
});

describe("coachApi", () => {
  it("checks the input before it reaches the coach", async () => {
    const remember = vi.fn();
    await expect(coachApi(fakeCoach({ remember })).remember({ fact: 3 })).rejects.toThrow(/^coach\.remember: .*fact/s);
    expect(remember).not.toHaveBeenCalled();
  });

  it("throws a coach error's message and counts only the calls that finished", async () => {
    const calls: string[] = [];
    const api = coachApi(
      fakeCoach({ remember: async () => ({ saved: true, line: "x" }), updateInjury: async () => coachError("injury_not_found", "No injury in_fakefake01.") }),
      (name) => calls.push(name),
    );
    expect(await api.remember({ fact: "Fake fact" })).toEqual({ saved: true });
    await expect(api.updateInjury({ injury_id: "in_fakefake01", status: "healed" })).rejects.toThrow("coach.updateInjury: No injury in_fakefake01.");
    expect(calls).toEqual(["remember"]);
  });

  it("keeps wiki writes under wiki/ before they reach the coach", async () => {
    const writePage = vi.fn();
    const api = coachApi(fakeCoach({ writePage, movePage: writePage, removePage: writePage }));
    await expect(api.writePage({ path: "USER.md", body: "Forged" })).rejects.toThrow(/^coach\.writePage: .*under wiki\//s);
    await expect(api.movePage({ from: "wiki/fake.md", to: "sessions/fake.md" })).rejects.toThrow(/^coach\.movePage: /);
    await expect(api.removePage({ path: "wiki/../MEMORY.md" })).rejects.toThrow(/^coach\.removePage: /);
    expect(writePage).not.toHaveBeenCalled();
  });

  it("asks searchExercises for a query or a filter", async () => {
    await expect(coachApi(fakeCoach()).searchExercises({})).rejects.toThrow("coach.searchExercises: Send a query or at least one filter.");
  });
});

describe("runScript", () => {
  it("chains calls and returns the value and the console lines", async () => {
    const coach = fakeCoach({ remember: async () => ({ saved: true, line: "x" }), recall: async () => [{ source: "note", ref: "USER.md", text: "Fake" }] });
    const run = await runScript(`async () => { await coach.remember({ fact: "Fake fact" }); console.log("fake line"); return (await coach.recall({ query: "fake" })).length; }`, coach, env.LOADER);
    expect(run).toEqual({ result: 1, logs: ["fake line"], calls: ["remember", "recall"] });
  });

  it("has no network and no environment", async () => {
    const run = await runScript(`async () => { const seen = typeof env; await fetch("https://example.com"); return seen; }`, fakeCoach(), env.LOADER);
    expect(run.error).toMatch(/not permitted to access the internet/);
    expect((await runScript("async () => typeof env + typeof USER_COACH", fakeCoach(), env.LOADER)).result).toBe("undefinedundefined");
  });
});
