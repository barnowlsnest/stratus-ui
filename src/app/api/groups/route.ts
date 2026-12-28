import { NextResponse, type NextRequest } from "next/server";
import { connectionFor, fail, topicFor } from "@/lib/server/api";
import { listGroups } from "@/lib/server/stratus";

export async function GET(req: NextRequest) {
  try {
    return NextResponse.json({ groups: await listGroups(await connectionFor(req), topicFor(req)) });
  } catch (e) {
    return fail(e);
  }
}
