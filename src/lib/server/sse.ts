import "server-only";
import { NextResponse, type NextRequest } from "next/server";
import { fail } from "./api";
import { toError } from "./stratus";

export const sse = (event: string, data: unknown) => `event: ${event}\ndata: ${JSON.stringify(data)}\n\n`;

export const SSE_HEADERS = { "Content-Type": "text/event-stream", "Cache-Control": "no-store, no-transform", Connection: "keep-alive" };

/** EventSource cannot read a failed response, so it gets the error as an event; other clients get the usual JSON. */
const wantsEvents = (req: NextRequest) => req.headers.get("accept")?.includes("text/event-stream") ?? false;
const sseError = (error: string, code?: string) => new Response(sse("error", { error, code }), { headers: SSE_HEADERS });

export function invalid(req: NextRequest, error: string): Response {
  return wantsEvents(req) ? sseError(error) : NextResponse.json({ error }, { status: 400 });
}

/** A failure before the stream could start. */
export function failStream(req: NextRequest, e: unknown): Response {
  const err = toError(e);
  return wantsEvents(req) ? sseError(err.message, err.code) : fail(err);
}
