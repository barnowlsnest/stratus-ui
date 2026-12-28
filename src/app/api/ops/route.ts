import { NextResponse, type NextRequest } from "next/server";
import { connectionFor, fail, topicFor } from "@/lib/server/api";
import { readJsonBounded } from "@/lib/server/body";
import { ackGroup, addRecord, createGroup, deleteGroup, deleteUpTo, moveGroup, nackGroup, reconcile } from "@/lib/server/stratus";
import { groupProblem } from "@/lib/topic";
import type { OpRequest } from "@/lib/types";

/** Above the server's default 4 MiB message limit, leaving room for servers configured higher (8 MiB once base64 adds a third). */
const MAX_BODY_BYTES = 12 * 1024 * 1024;
const UINT64_MAX = 2n ** 64n - 1n;

const isId = (v: unknown): v is string => typeof v === "string" && /^[1-9]\d*$/.test(v.trim()) && BigInt(v.trim()) <= UINT64_MAX;

const badRequest = (error: string) => NextResponse.json({ error }, { status: 400 });

/** What makes a group name unusable, or null. */
const badGroup = (v: unknown) => (typeof v === "string" ? groupProblem(v) : "A group needs a name");

const isIds = (v: unknown): v is string[] => Array.isArray(v) && v.length > 0 && v.every(isId);

/** Decodes standard base64 once; null when it has stray characters or bad padding (it must encode back to the same text). */
function decodeBase64(v: unknown): Buffer | null {
  if (typeof v !== "string") return null;
  const bytes = Buffer.from(v, "base64");
  return bytes.toString("base64") === v ? bytes : null;
}

/** The commands that change a stream or its consumer groups. The topic is in the query, as for reads. */
export async function POST(req: NextRequest) {
  const read = await readJsonBounded(req, MAX_BODY_BYTES);
  if (!read.ok) return NextResponse.json({ error: read.error }, { status: read.status });
  if (typeof read.value !== "object" || read.value === null) return NextResponse.json({ error: "Invalid request" }, { status: 400 });
  // Ignoring it would run the command, a delete included, on the default stream.
  if ("topic" in read.value) return NextResponse.json({ error: "Pass the topic as ?topic=, not in the body" }, { status: 400 });
  const body = read.value as OpRequest;
  try {
    const topic = topicFor(req);
    const conn = await connectionFor(req);
    switch (body.op) {
      case "append": {
        if (!isId(body.dedupKey)) return NextResponse.json({ error: "Dedup key must be a non-zero number up to 2^64 - 1" }, { status: 400 });
        const data = decodeBase64(body.data);
        if (!data) return NextResponse.json({ error: "Data must be valid base64" }, { status: 400 });
        if (data.length === 0) return NextResponse.json({ error: "Data must not be empty" }, { status: 400 });
        return NextResponse.json(await addRecord(conn, topic, body.dedupKey.trim(), data));
      }
      case "delete":
        if (!isId(body.endId)) return NextResponse.json({ error: "ID must be a non-zero number up to 2^64 - 1" }, { status: 400 });
        return NextResponse.json(await deleteUpTo(conn, topic, body.endId.trim()));
      case "reconcile":
        return NextResponse.json({ range: await reconcile(conn, topic) });
      case "group-create": {
        const problem = badGroup(body.group);
        if (problem) return badRequest(problem);
        const startId = body.startId ?? "";
        if (startId !== "" && !isId(startId)) return badRequest("Start ID must be empty or a non-zero number up to 2^64 - 1");
        await createGroup(conn, topic, body.group, startId.trim());
        return NextResponse.json({});
      }
      case "group-move": {
        const problem = badGroup(body.group);
        if (problem) return badRequest(problem);
        if (!isId(body.nextId)) return badRequest("Next ID must be a non-zero number up to 2^64 - 1");
        await moveGroup(conn, topic, body.group, body.nextId.trim());
        return NextResponse.json({});
      }
      case "group-delete": {
        const problem = badGroup(body.group);
        if (problem) return badRequest(problem);
        await deleteGroup(conn, topic, body.group);
        return NextResponse.json({});
      }
      case "group-ack":
      case "group-nack": {
        const problem = badGroup(body.group);
        if (problem) return badRequest(problem);
        if (!isIds(body.ids)) return badRequest("IDs must be non-zero numbers up to 2^64 - 1");
        const ids = body.ids.map((id) => id.trim());
        if (body.op === "group-ack") {
          await ackGroup(conn, topic, body.group, ids);
          return NextResponse.json({});
        }
        const delayMs = body.delayMs ?? 0;
        if (!Number.isSafeInteger(delayMs) || delayMs < 0) return badRequest("Delay must be a whole number of milliseconds");
        await nackGroup(conn, topic, body.group, ids, delayMs);
        return NextResponse.json({});
      }
      default:
        return NextResponse.json({ error: "Unknown operation" }, { status: 400 });
    }
  } catch (e) {
    return fail(e);
  }
}
