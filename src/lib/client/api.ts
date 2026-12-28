import type { ApiError } from "@/lib/types";

/** A failed request: the server's message, and its code when it sent one. */
export class ApiFailure extends Error {
  constructor(
    message: string,
    readonly code?: string,
  ) {
    super(message);
  }
}

/** For a read of a topic, or of its list of groups, NOT_FOUND means the topic does not exist; the first append creates it. */
export const isMissingTopic = (e: unknown): boolean => e instanceof ApiFailure && e.code === "NOT_FOUND";

/** JSON fetch against our own route handlers; throws an ApiFailure carrying the server's message. */
export async function api<T>(url: string, init?: RequestInit): Promise<T> {
  const res = await fetch(url, {
    cache: "no-store",
    ...init,
    headers: { "content-type": "application/json", ...init?.headers },
  });
  const body: unknown = await res.json().catch(() => ({}));
  if (!res.ok) {
    const { error, code } = body as Partial<ApiError>;
    throw new ApiFailure(error ?? `HTTP ${res.status}`, code);
  }
  return body as T;
}

export const post = <T>(url: string, body: unknown) => api<T>(url, { method: "POST", body: JSON.stringify(body) });
