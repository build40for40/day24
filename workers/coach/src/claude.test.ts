import { env } from "cloudflare:workers";
import { afterEach, describe, expect, it, vi } from "vitest";
import { createClient, DEFAULT_REFLECTION_MODEL, reflectionModel } from "./claude";
import { jsonReply, mockClaude } from "./testing";

afterEach(() => {
  vi.restoreAllMocks();
});

describe("reflectionModel", () => {
  it("reads REFLECTION_MODEL, falling back to Opus when it's blank", () => {
    expect(reflectionModel(env)).toBe("claude-opus-5-5");
    expect(reflectionModel({ REFLECTION_MODEL: " claude-fake-model " })).toBe("claude-fake-model");
    expect(reflectionModel({ REFLECTION_MODEL: " " })).toBe(DEFAULT_REFLECTION_MODEL);
  });
});

describe("createClient", () => {
  it("calls the Messages API through the Worker's own fetch with the key it was given", async () => {
    const claude = mockClaude(jsonReply("Fake hello"));
    const message = await createClient(env.ANTHROPIC_API_KEY).messages.stream({ model: "claude-fake", max_tokens: 10, messages: [{ role: "user", content: "Fake hi" }] }).finalMessage();
    expect(message.content).toEqual([{ type: "text", text: "Fake hello" }]);
    expect(claude.requests).toHaveLength(1);
  });

  it("sends a request with a wrong key to be refused", async () => {
    mockClaude(jsonReply("Never sent"));
    const failure = await createClient("fake-wrong-key").messages.create({ model: "claude-fake", max_tokens: 10, messages: [{ role: "user", content: "Fake hi" }] }).catch((e) => e);
    expect(failure).toMatchObject({ status: 401 });
  });
});
