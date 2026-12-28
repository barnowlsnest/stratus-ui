import "server-only";
import type { NextRequest } from "next/server";
import { NextResponse } from "next/server";
import { topicProblem } from "@/lib/topic";
import type { ApiError } from "@/lib/types";
import { ACTIVE_COOKIE, getConnection, resolveConnection, type Connection } from "./connections";
import { StratusError } from "./stratus";

/** The connection a request is for: an explicit `?conn=<id>` must exist, otherwise the active cookie, otherwise the first saved one. */
export async function connectionFor(req: NextRequest): Promise<Connection> {
  const explicit = req.nextUrl.searchParams.get("conn");
  if (explicit) {
    const conn = await getConnection(explicit);
    if (!conn) throw new StratusError("No such server.", "NO_SUCH_CONNECTION");
    return conn;
  }
  const conn = await resolveConnection(req.cookies.get(ACTIVE_COOKIE)?.value);
  if (!conn) throw new StratusError("No server selected. Add one on the Connections page.", "NO_CONNECTION");
  return conn;
}

/** The stream a request is for: `?topic=<name>`, exactly as given, or the default stream. */
export function topicFor(req: NextRequest): string {
  const topic = req.nextUrl.searchParams.get("topic") ?? "";
  const problem = topicProblem(topic);
  if (problem) throw new StratusError(problem, "INVALID_TOPIC");
  return topic;
}

/** The HTTP status of errors that are not simply a failed call to Stratus. NOT_FOUND is a topic nothing was appended to yet, or a group that does not exist. */
const STATUS: Record<string, number> = { NO_CONNECTION: 409, NO_SUCH_CONNECTION: 404, NOT_FOUND: 404, INVALID_TOPIC: 400, GROUP_EXISTS: 409 };

export function fail(e: unknown, status = 502): NextResponse<ApiError> {
  if (e instanceof StratusError) return NextResponse.json({ error: e.message, code: e.code }, { status: STATUS[e.code] ?? status });
  return NextResponse.json({ error: e instanceof Error ? e.message : String(e) }, { status: 500 });
}

/** A non-negative safe integer from a string (empty is 0), or null. IDs are uint64 on the wire; beyond 2^53 they would round, so they are rejected. */
export function parseId(raw: string | null | undefined): number | null {
  if (raw == null || raw.trim() === "") return 0;
  const text = raw.trim();
  if (!/^\d+$/.test(text)) return null;
  const n = Number(text);
  return Number.isSafeInteger(n) ? n : null;
}
