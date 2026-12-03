import { describe, expect, it } from "vitest";
import { coachError, rememberInput } from "./contract";
import { coachErrorResponse, HttpError, parseInput, readJson } from "./http";

const post = (body: string, headers: Record<string, string> = {}) => new Request("https://example.com/", { method: "POST", body, headers });

async function thrown(fn: () => unknown): Promise<HttpError> {
  try {
    await fn();
  } catch (e) {
    if (e instanceof HttpError) return e;
    throw e;
  }
  throw new Error("Nothing was thrown");
}

describe("readJson", () => {
  it("parses a body under the limit", async () => {
    expect(await readJson(post('{"fact":"Fake"}'), 100)).toEqual({ fact: "Fake" });
  });

  it("refuses a body that's too big or isn't JSON", async () => {
    expect((await thrown(() => readJson(post("x".repeat(101)), 100))).code).toBe("body_too_large");
    expect((await thrown(() => readJson(post("{}", { "Content-Length": "101" }), 100))).status).toBe(413);
    expect((await thrown(() => readJson(post("{not json"), 100))).code).toBe("invalid_json");
  });
});

describe("parseInput", () => {
  it("returns the parsed input, or a 400 listing each issue by path", async () => {
    expect(parseInput(rememberInput, { fact: "  Fake fact  " })).toEqual({ fact: "Fake fact" });
    const e = await thrown(() => parseInput(rememberInput, { fact: 4 }));
    expect([e.status, e.code]).toEqual([400, "invalid_input"]);
    expect(e.extra).toEqual({ issues: [{ path: "fact", message: expect.any(String) }] });
  });
});

describe("coachErrorResponse", () => {
  it("answers with the code's status, message and any slugs", async () => {
    const response = coachErrorResponse(coachError("unknown_exercises", "Unknown exercises: fake-lift.", ["fake-lift"]));
    expect(response.status).toBe(400);
    expect(await response.json()).toEqual({ error: "unknown_exercises", message: "Unknown exercises: fake-lift.", slugs: ["fake-lift"] });
    expect(coachErrorResponse(coachError("workout_not_found", "No such workout.")).status).toBe(404);
  });
});
