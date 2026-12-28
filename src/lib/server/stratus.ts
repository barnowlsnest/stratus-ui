import "server-only";
import { InterceptingCall, status, type Interceptor, type ServiceError } from "@grpc/grpc-js";
import { createStratusClient, type OutputRecord, type Range, type StratusClient } from "ts-stratus";
import type { AddResult, DeleteResult, GroupInfo, StreamInfo, StreamRange, StreamRecord, TimePage } from "@/lib/types";
import type { Connection } from "./connections";

/** One response is held in memory whole; a range of very large records past this is refused instead. */
const MAX_RESPONSE_BYTES = 32 * 1024 * 1024;

const clients = new Map<string, StratusClient>();

const build = (c: Connection, interceptors: Interceptor[] = []): StratusClient =>
  createStratusClient({
    address: c.address,
    token: c.token ?? "",
    tls: c.transport === "plaintext" ? false : c.transport === "tls-ca" && c.caFile ? { caFile: c.caFile } : true,
    channelOptions: { "grpc.max_receive_message_length": MAX_RESPONSE_BYTES, interceptors },
  });

function clientFor(c: Connection): StratusClient {
  const key = [c.id, c.address, c.transport, c.caFile ?? "", c.token ?? ""].join("|");
  let client = clients.get(key);
  if (!client) {
    client = build(c);
    clients.set(key, client);
  }
  return client;
}

/** Closes and forgets the clients of a removed connection, releasing their channels and tokens. */
export function evictClients(id: string): void {
  for (const [key, client] of clients) {
    if (key.startsWith(`${id}|`)) {
      client.close();
      clients.delete(key);
    }
  }
}

/** A gRPC failure reduced to what the UI shows. */
export class StratusError extends Error {
  constructor(
    message: string,
    readonly code: string,
  ) {
    super(message);
  }
}

export function toError(err: unknown): StratusError {
  if (err instanceof StratusError) return err;
  const e = err as Partial<ServiceError>;
  if (typeof e.code === "number") {
    const code = status[e.code] ?? "UNKNOWN";
    return new StratusError(`${code}: ${e.details || e.message}`, code);
  }
  return new StratusError(err instanceof Error ? err.message : String(err), "UNKNOWN");
}

async function run<T>(fn: () => Promise<T>): Promise<T> {
  try {
    return await fn();
  } catch (e) {
    throw toError(e);
  }
}

/** IDs and counts are uint64; the UI uses numbers, so anything past 2^53 is refused rather than silently rounded. */
function safe(n: bigint): number {
  if (n > BigInt(Number.MAX_SAFE_INTEGER)) throw new StratusError(`ID ${n} is beyond 2^53 and cannot be shown exactly`, "ID_OUT_OF_RANGE");
  return Number(n);
}

const range = (r: Range): StreamRange => ({ start: safe(r.start), end: safe(r.end) });
export const toRecord = (r: OutputRecord): StreamRecord => ({ id: safe(r.id), data: Buffer.from(r.rawData).toString("base64") });

export function getInfo(c: Connection, topic = ""): Promise<StreamInfo> {
  return run(async () => toInfo(await clientFor(c).getStreamInfo({ topic, deadlineMs: 5_000 })));
}

/** Tries a connection that is not saved: a one-off client, closed afterwards, never cached. */
export function probeInfo(c: Connection): Promise<StreamInfo> {
  return run(async () => {
    const client = build(c);
    try {
      return toInfo(await client.getStreamInfo({ deadlineMs: 5_000 }));
    } finally {
      client.close();
    }
  });
}

const toInfo = (info: Awaited<ReturnType<StratusClient["getStreamInfo"]>>): StreamInfo => ({
  range: range(info.range),
  cached: safe(info.cachedRecords),
  disk: safe(info.fsRecords),
  maxRange: safe(info.maxRangeRecords),
});

/** Reads a range in calls of at most `maxRange` records (see StreamInfo), as the server refuses a longer one. */
export async function readRange(c: Connection, topic: string, startId: number, endId: number, maxRange: number): Promise<StreamRecord[]> {
  const step = maxRange || endId - startId + 1;
  const records: StreamRecord[] = [];
  let bytes = 0;
  for (let from = startId; from <= endId; from += step) {
    for (const r of await readChunk(c, topic, from, Math.min(from + step - 1, endId))) {
      bytes += r.rawData.length;
      records.push(toRecord(r));
    }
    if (bytes > MAX_RESPONSE_BYTES) throw new StratusError("RESOURCE_EXHAUSTED: the records are too large to load at once; narrow the range", "RESOURCE_EXHAUSTED");
  }
  return records;
}

async function readChunk(c: Connection, topic: string, startId: number, endId: number): Promise<OutputRecord[]> {
  try {
    return await run(() => clientFor(c).readRange(startId, endId, { topic, deadlineMs: 10_000 }));
  } catch (e) {
    // An empty stream, or a window outside it, simply has nothing to show.
    if (e instanceof StratusError && e.code === "OUT_OF_RANGE") return [];
    if (e instanceof StratusError && e.code === "RESOURCE_EXHAUSTED") throw new StratusError(`${e.message} (the response is too large to load; narrow the range)`, e.code);
    throw e;
  }
}

/** One page of the records written from `start` to `end`, both included. None is an empty page, not an error. */
export async function findByTime(c: Connection, topic: string, start: Date, end: Date | undefined, token = ""): Promise<TimePage> {
  try {
    const page = await run(() =>
      clientFor(c).findByTime(start, {
        // The server compares nanoseconds and the console shows milliseconds: take the end's whole millisecond.
        end: end && BigInt(end.getTime()) * 1_000_000n + 999_999n,
        token,
        topic,
        deadlineMs: 10_000,
      }),
    );
    return { records: page.records.map((r) => ({ ...toRecord(r), writtenAt: r.writtenAt.toISOString() })), nextToken: page.nextToken };
  } catch (e) {
    if (e instanceof StratusError && e.code === "UNIMPLEMENTED") throw new StratusError("Finding records by time needs Stratus v1.14.0 or newer", e.code);
    if (e instanceof StratusError && e.code === "OUT_OF_RANGE") throw new StratusError("The next records were deleted since the search; search again", e.code);
    throw e;
  }
}

/** The ID of the first record written at or after `start`; when there is none, the ID the next record will get. */
export async function firstIdSince(c: Connection, topic: string, start: Date): Promise<number> {
  // Read before the search, so a record written in between is not skipped.
  const info = await getInfo(c, topic);
  const { records } = await findByTime(c, topic, start, undefined);
  return records[0]?.id ?? info.range.end + 1;
}

export function addRecord(c: Connection, topic: string, dedupKey: string, data: Buffer): Promise<AddResult> {
  return run(async () => {
    const res = await clientFor(c).add([{ dedupKey: BigInt(dedupKey), rawData: data }], { topic, deadlineMs: 10_000 });
    return { added: range(res.addedRecords), stream: range(res.streamRecords), duplicates: safe(res.duplicateRecords) };
  });
}

export function deleteUpTo(c: Connection, topic: string, endId: string): Promise<DeleteResult> {
  return run(async () => {
    const res = await clientFor(c).deleteUpTo(BigInt(endId), { topic, deadlineMs: 10_000 });
    return { deleted: range(res.deletedRecords), stream: range(res.streamRecords) };
  });
}

export function reconcile(c: Connection, topic: string): Promise<StreamRange> {
  return run(async () => range(await clientFor(c).reconcileCache({ topic, deadlineMs: 60_000 })));
}

/** Runs a call that came with consumer groups; an older server does not know it. */
async function runGroups<T>(fn: () => Promise<T>): Promise<T> {
  try {
    return await run(fn);
  } catch (e) {
    if (e instanceof StratusError && e.code === "UNIMPLEMENTED") throw new StratusError("Listing topics and consumer groups need Stratus v1.15.0 or newer", e.code);
    throw e;
  }
}

/** The names of all topics, sorted; the default stream is the empty name. */
export function listTopics(c: Connection): Promise<string[]> {
  return runGroups(() => clientFor(c).listTopics({ deadlineMs: 5_000 }));
}

export function listGroups(c: Connection, topic: string): Promise<GroupInfo[]> {
  return runGroups(async () =>
    (await clientFor(c).listGroups({ topic, deadlineMs: 5_000 })).map((g) => ({
      name: g.name,
      position: safe(g.position),
      lag: safe(g.lag),
      held: safe(g.held),
      delayed: safe(g.delayed),
      ackedAhead: safe(g.ackedAhead),
      members: safe(g.members),
      removed: safe(g.removedRecords),
    })),
  );
}

/** How long a new group may take to appear, and how often the list is asked for it. */
const CREATE_MS = 10_000;
const CREATE_POLL_MS = 50;

/**
 * Creates a group. The server does that only when a consumer joins, so this joins and, as soon as the
 * group is there, leaves, which gives back the record it may have been handed. A group that exists is
 * refused: joining it would take a record from its consumers for a moment.
 */
export async function createGroup(c: Connection, topic: string, group: string, startId: string): Promise<void> {
  const exists = async () => (await listGroups(c, topic)).some((g) => g.name === group);
  if (await exists()) throw new StratusError(`Group ${group} already exists`, "GROUP_EXISTS");
  const member = openMembership(c, topic, group, { startId: BigInt(startId || 0), maxUnacked: 1, ackTimeoutMs: 30_000 });
  try {
    // A refused join fails here. A successful one says nothing until a record comes, which may be never, so the list is asked too.
    let failure: unknown;
    const joined = member.batches.next().then(
      () => undefined,
      (e: unknown) => {
        failure = e;
      },
    );
    for (const until = Date.now() + CREATE_MS; Date.now() < until; ) {
      await Promise.race([joined, new Promise((resolve) => setTimeout(resolve, CREATE_POLL_MS))]);
      if (failure) throw toError(failure);
      if (await exists()) return;
    }
    throw new StratusError(`Group ${group} was not created within ${CREATE_MS / 1000}s`, "DEADLINE_EXCEEDED");
  } finally {
    member.leave();
  }
}

/** Makes `nextId` the next record the group gets. The server refuses it while the group has members. */
export function moveGroup(c: Connection, topic: string, group: string, nextId: string): Promise<void> {
  return runGroups(() => clientFor(c).setGroupPosition(group, BigInt(nextId), { topic, deadlineMs: 10_000 }));
}

/** The server refuses it while the group has members. */
export function deleteGroup(c: Connection, topic: string, group: string): Promise<void> {
  return runGroups(() => clientFor(c).deleteGroup(group, { topic, deadlineMs: 10_000 }));
}

/** A consumer's place in a group. */
export interface Membership {
  /** The records in the batches the server sends them in. */
  batches: AsyncGenerator<OutputRecord[], void>;
  /** Leaves at once, even while waiting for a record; what is held goes back to the group. */
  leave: () => void;
}

/** Joins a group that exists; joining any other name would create it. */
export async function joinGroup(c: Connection, topic: string, group: string, maxUnacked: number, ackTimeoutMs: number): Promise<Membership> {
  if (!(await listGroups(c, topic)).some((g) => g.name === group)) throw new StratusError(`Group ${group} does not exist`, "NOT_FOUND");
  return openMembership(c, topic, group, { maxUnacked, ackTimeoutMs });
}

/**
 * Joins a group once its batches are read. It uses a client of its own: ending the generator only
 * takes effect at the next batch, which may never come, so `leave` cancels the call underneath.
 */
function openMembership(c: Connection, topic: string, group: string, options: { startId?: bigint; maxUnacked: number; ackTimeoutMs: number }): Membership {
  let left = false;
  const calls = new Set<InterceptingCall>();
  const cancel = (call: InterceptingCall) => call.cancelWithStatus(status.CANCELLED, "left the group");
  const track: Interceptor = (options, nextCall) => {
    const call: InterceptingCall = new InterceptingCall(nextCall(options), {
      start(metadata, listener, next) {
        next(metadata, listener);
        calls.add(call);
        if (left) cancel(call);
      },
    });
    return call;
  };
  const client = build(c, [track]);
  return {
    batches: client.readGroup(group, { ...options, topic }),
    leave: () => {
      if (left) return;
      left = true;
      calls.forEach(cancel);
      client.close();
    },
  };
}

/** Marks records as processed, all or none. */
export function ackGroup(c: Connection, topic: string, group: string, ids: string[]): Promise<void> {
  return runGroups(() => clientFor(c).ackGroup(group, ids.map(BigInt), { topic, deadlineMs: 10_000 }));
}

/** Gives records back to the group, to be delivered again after the delay. */
export function nackGroup(c: Connection, topic: string, group: string, ids: string[], delayMs: number): Promise<void> {
  return runGroups(() => clientFor(c).nackGroup(group, ids.map(BigInt), { topic, delayMs, deadlineMs: 10_000 }));
}

/** Yields at most `n` records, then returns, which cancels the underlying call. */
async function* take(source: AsyncGenerator<OutputRecord, void>, n: number): AsyncGenerator<OutputRecord, void> {
  if (n <= 0) return;
  let seen = 0;
  for await (const record of source) {
    yield record;
    if (++seen >= n) return;
  }
}

/**
 * Opens a live tail of exactly `maxRecords`, or fewer if it times out. The server
 * stops one record short when it catches up with the stream (and sends nothing
 * for a max of 1), so ask for one more and stop at the limit here.
 * Breaking out of the loop cancels the underlying call.
 */
export function openTail(c: Connection, topic: string, startId: number, maxRecords: number, timeoutSec: number): AsyncGenerator<OutputRecord, void> {
  const serverTimeoutMs = Math.max(1, Math.floor(timeoutSec)) * 1000;
  return take(clientFor(c).readOffset(startId, maxRecords + 1, { topic, serverTimeoutMs }), maxRecords);
}
