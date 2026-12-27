import { NextResponse, type NextRequest } from "next/server";
import { connectionFor, fail, topicFor } from "@/lib/server/api";
import { findByTime } from "@/lib/server/stratus";
import { parseInstant } from "@/lib/time";

/** One page of the records written from `start` to `end`, both included; no `end` means every record since. */
export async function GET(req: NextRequest) {
  const q = req.nextUrl.searchParams;
  const start = parseInstant(q.get("start") ?? "");
  const end = q.get("end") ? parseInstant(q.get("end") ?? "") : undefined;
  if (start === null || end === null) return NextResponse.json({ error: "start and end must be times like 2026-01-02T09:00:00Z" }, { status: 400 });
  if (end && end < start) return NextResponse.json({ error: "The end time is before the start time" }, { status: 400 });
  try {
    const topic = topicFor(req);
    return NextResponse.json(await findByTime(await connectionFor(req), topic, start, end, q.get("token") ?? ""));
  } catch (e) {
    return fail(e);
  }
}
