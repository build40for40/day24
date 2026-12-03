import Anthropic from "@anthropic-ai/sdk";

export const DEFAULT_REFLECTION_MODEL = "claude-opus-5-5";
export const REFLECTION_TIMEOUT_MS = 10 * 60_000;

export function reflectionModel(env: Pick<Env, "REFLECTION_MODEL">): string {
  return env.REFLECTION_MODEL?.trim() || DEFAULT_REFLECTION_MODEL;
}

export function createClient(apiKey: string, timeout = REFLECTION_TIMEOUT_MS): Anthropic {
  return new Anthropic({
    apiKey,
    maxRetries: 1,
    timeout,
    // The Workers global can throw "Illegal invocation" when it's called unbound.
    fetch: (input, init) => fetch(input, init),
  });
}
