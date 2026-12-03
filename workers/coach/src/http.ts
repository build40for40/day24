import type { z } from "zod";
import { COACH_ERROR_STATUS, type CoachError } from "./contract";

export const BASE_PATH = "/day24/api";

export function json(body: unknown, status = 200, headers?: HeadersInit): Response {
  return Response.json(body, { status, headers });
}

export function error(status: number, code: string, extra?: Record<string, unknown>, headers?: HeadersInit): Response {
  return json({ error: code, ...extra }, status, headers);
}

export class HttpError extends Error {
  constructor(
    readonly status: number,
    readonly code: string,
    readonly extra?: Record<string, unknown>,
  ) {
    super(code);
  }

  toResponse(): Response {
    return error(this.status, this.code, this.extra);
  }
}

export async function readJson(request: Request, maxBytes: number): Promise<unknown> {
  const declared = Number(request.headers.get("Content-Length"));
  if (declared > maxBytes) throw new HttpError(413, "body_too_large");
  const text = await request.text();
  if (new TextEncoder().encode(text).byteLength > maxBytes) throw new HttpError(413, "body_too_large");
  try {
    return JSON.parse(text);
  } catch {
    throw new HttpError(400, "invalid_json");
  }
}

export function isPlainObject(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

/** The parsed input, or a 400 `invalid_input` listing what's wrong with it. */
export function parseInput<S extends z.ZodType>(schema: S, input: unknown): z.infer<S> {
  const parsed = schema.safeParse(input);
  if (parsed.success) return parsed.data;
  const issues = parsed.error.issues.map((issue) => ({ path: issue.path.join("."), message: issue.message }));
  throw new HttpError(400, "invalid_input", { issues });
}

export function coachErrorResponse({ error: code, message, slugs }: CoachError): Response {
  return error(COACH_ERROR_STATUS[code], code, { message, ...(slugs ? { slugs } : {}) });
}

export function methodNotAllowed(allow: string): Response {
  return error(405, "method_not_allowed", undefined, { Allow: allow });
}
