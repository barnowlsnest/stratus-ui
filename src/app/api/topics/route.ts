import { NextResponse, type NextRequest } from "next/server";
import { connectionFor, fail } from "@/lib/server/api";
import { listTopics } from "@/lib/server/stratus";

export async function GET(req: NextRequest) {
  try {
    return NextResponse.json({ topics: await listTopics(await connectionFor(req)) });
  } catch (e) {
    return fail(e);
  }
}
