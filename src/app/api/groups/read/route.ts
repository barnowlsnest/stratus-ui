import type { NextRequest } from "next/server";
import { connectionFor, parseId, topicFor } from "@/lib/server/api";
import { failStream, invalid, sse, SSE_HEADERS } from "@/lib/server/sse";
import { joinGroup, toError, toRecord, type Membership } from "@/lib/server/stratus";
import { groupProblem } from "@/lib/topic";

export const dynamic = "force-dynamic";

/**
 * Joins a consumer group for as long as the request is open, as server-sent events: `records` for
 * each batch the server hands out, then `end` or `error`. Acks and nacks go to /api/ops.
 */
export async function GET(req: NextRequest) {
  const q = req.nextUrl.searchParams;
  const group = q.get("group") ?? "";
  const problem = groupProblem(group);
  if (problem) return invalid(req, problem);
  const max = parseId(q.get("max"));
  const ackTimeoutMs = parseId(q.get("ackTimeoutMs"));
  if (!max || !ackTimeoutMs) return invalid(req, "max and ackTimeoutMs must be whole numbers above 0");

  let member: Membership;
  try {
    member = await joinGroup(await connectionFor(req), topicFor(req), group, max, ackTimeoutMs);
  } catch (e) {
    return failStream(req, e);
  }

  const encoder = new TextEncoder();
  let left = false;
  const leave = () => {
    left = true;
    member.leave();
  };
  // Whichever comes first: the client may be gone before the body is read.
  req.signal.addEventListener("abort", leave);
  if (req.signal.aborted) leave();

  const body = new ReadableStream<Uint8Array>(
    {
      start(controller) {
        // A comment, so the response starts now and not with the first record.
        controller.enqueue(encoder.encode(": joining\n\n"));
      },
      async pull(controller) {
        try {
          const next = await member.batches.next();
          if (left) return;
          if (!next.done) {
            controller.enqueue(encoder.encode(sse("records", next.value.map(toRecord))));
            return;
          }
          controller.enqueue(encoder.encode(sse("end", {})));
        } catch (e) {
          if (left) return;
          const err = toError(e);
          controller.enqueue(encoder.encode(sse("error", { error: err.message, code: err.code })));
        }
        leave();
        controller.close();
      },
      cancel: leave,
    },
    { highWaterMark: 1 },
  );

  return new Response(body, { headers: SSE_HEADERS });
}
