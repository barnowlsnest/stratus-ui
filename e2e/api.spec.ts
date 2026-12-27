import { expect, test, type APIRequestContext } from "@playwright/test";
import { STRATUS_ADDRESS } from "./env";

const b64 = (s: string) => Buffer.from(s).toString("base64");

/** The dedup window outlives a run, so keys must differ between runs against the same server. */
let nextKey = Date.now();
const dedupKey = () => String(++nextKey);

test.describe.configure({ mode: "serial" });

let conn: string;

async function append(request: APIRequestContext, payload: string, key = dedupKey()) {
  const res = await request.post(`/api/ops?conn=${conn}`, { data: { op: "append", dedupKey: key, data: b64(payload) } });
  expect(res.status()).toBe(200);
  return (await res.json()) as { added: { start: number; end: number }; stream: { start: number; end: number }; duplicates: number };
}

/** The events of a tail that has finished, in order. */
function parseEvents(body: string) {
  return body
    .split("\n\n")
    .filter(Boolean)
    .map((chunk) => {
      const [event, data] = chunk.split("\n");
      return { event: event.replace("event: ", ""), data: JSON.parse(data.replace("data: ", "")) };
    });
}

test.beforeAll(async ({ request }) => {
  const res = await request.post("/api/connections", { data: { name: "e2e-api", address: STRATUS_ADDRESS, transport: "plaintext" } });
  expect(res.status()).toBe(201);
  conn = (await res.json()).id;
});

test.afterAll(async ({ request }) => {
  await request.delete(`/api/connections/${conn}`);
});

test.describe("connections", () => {
  test("lists a saved connection without its token", async ({ request }) => {
    const created = await request.post("/api/connections", {
      data: { name: "e2e-secret", address: STRATUS_ADDRESS, transport: "plaintext", token: "hunter2" },
    });
    const { id } = await created.json();
    const res = await request.get("/api/connections");
    const text = await res.text();
    expect(text).not.toContain("hunter2");
    expect(JSON.parse(text).connections).toContainEqual(expect.objectContaining({ id, hasToken: true }));
    await request.delete(`/api/connections/${id}`);
  });

  test("probes a reachable server and reports an unreachable one", async ({ request }) => {
    const ok = await request.post("/api/connections/test", { data: { id: conn } });
    expect(ok.status()).toBe(200);
    expect(await ok.json()).toHaveProperty("range");

    const bad = await request.post("/api/connections/test", { data: { address: "127.0.0.1:1", transport: "plaintext" } });
    expect(bad.status()).toBe(502);
    expect((await bad.json()).code).toBe("UNAVAILABLE");
  });

  test("an unknown ?conn= is refused, not sent to the first server", async ({ request }) => {
    const res = await request.get("/api/info?conn=does-not-exist");
    expect(res.status()).toBe(404);
    expect((await res.json()).code).toBe("NO_SUCH_CONNECTION");
  });
});

test.describe("stream", () => {
  test("append then read returns the same bytes", async ({ request }) => {
    const payload = `e2e ${Date.now()} ✓`;
    const { added, duplicates } = await append(request, payload);
    expect(duplicates).toBe(0);
    expect(added.end).toBe(added.start);

    const res = await request.get(`/api/records?conn=${conn}&start=${added.start}&end=${added.end}`);
    expect(res.status()).toBe(200);
    expect(await res.json()).toEqual({ records: [{ id: added.start, data: b64(payload) }], truncated: false });
  });

  test("a range longer than the server returns at once is read in parts", async ({ request }) => {
    const { maxRange } = await (await request.get(`/api/info?conn=${conn}`)).json();
    expect(maxRange).toBeGreaterThan(0);
    const { added } = await append(request, "part-0");
    const more = Array.from({ length: maxRange }, (_, i) => `part-${i + 1}`);
    for (let i = 0; i < more.length; i += 16) await Promise.all(more.slice(i, i + 16).map((p) => append(request, p)));

    const res = await request.get(`/api/records?conn=${conn}&start=${added.start}&end=${added.start + maxRange}`);
    expect(res.status()).toBe(200);
    const ids = (await res.json()).records.map((r: { id: number }) => r.id);
    expect(ids).toEqual(Array.from({ length: maxRange + 1 }, (_, i) => added.start + i));
  });

  test("info follows appends", async ({ request }) => {
    const { stream } = await append(request, "info");
    const info = await (await request.get(`/api/info?conn=${conn}`)).json();
    expect(info.range).toEqual(stream);
    expect(info.disk).toBeGreaterThan(0);
  });

  test("a repeated dedup key is refused and writes nothing", async ({ request }) => {
    const key = dedupKey();
    const first = await append(request, "first", key);
    const second = await request.post(`/api/ops?conn=${conn}`, { data: { op: "append", dedupKey: key, data: b64("second") } });
    expect(second.status()).toBe(502);
    expect((await second.json()).code).toBe("ALREADY_EXISTS");
    const info = await (await request.get(`/api/info?conn=${conn}`)).json();
    expect(info.range.end).toBe(first.stream.end);
  });

  test("tail returns exactly the records asked for, then ends", async ({ request }) => {
    const start = (await append(request, "tail-0")).added.start;
    await append(request, "tail-1");
    await append(request, "tail-2");

    const res = await request.get(`/api/tail?conn=${conn}&start=${start}&max=3&timeout=5`);
    expect(res.headers()["content-type"]).toContain("text/event-stream");
    const events = parseEvents(await res.text());
    expect(events.map((e) => e.event)).toEqual(["records", "records", "records", "end"]);
    expect(events.slice(0, 3).map((e) => e.data[0].data)).toEqual(["tail-0", "tail-1", "tail-2"].map(b64));
  });

  test("tail of one record returns it", async ({ request }) => {
    const { added } = await append(request, "tail-one");
    const res = await request.get(`/api/tail?conn=${conn}&start=${added.start}&max=1&timeout=5`);
    const events = parseEvents(await res.text());
    expect(events.map((e) => e.event)).toEqual(["records", "end"]);
    expect(events[0].data[0]).toEqual({ id: added.start, data: b64("tail-one") });
  });

  test("tail errors reach EventSource as an event, and others as JSON", async ({ request }) => {
    const asEvents = await request.get("/api/tail?start=x", { headers: { accept: "text/event-stream" } });
    expect(asEvents.status()).toBe(200);
    expect(parseEvents(await asEvents.text())[0].event).toBe("error");

    const asJson = await request.get("/api/tail?start=x");
    expect(asJson.status()).toBe(400);
    expect(await asJson.json()).toHaveProperty("error");
  });

  test("delete keeps the record at the given ID", async ({ request }) => {
    await append(request, "delete-0");
    const { added } = await append(request, "delete-1");
    const res = await request.post(`/api/ops?conn=${conn}`, { data: { op: "delete", endId: String(added.start) } });
    expect(res.status()).toBe(200);
    expect((await res.json()).stream.start).toBe(added.start);

    const read = await request.get(`/api/records?conn=${conn}&start=${added.start}&end=${added.start}`);
    expect((await read.json()).records).toEqual([{ id: added.start, data: b64("delete-1") }]);
  });

  test("reconcile returns the stream's range", async ({ request }) => {
    const { stream } = await append(request, "reconcile");
    const res = await request.post(`/api/ops?conn=${conn}`, { data: { op: "reconcile" } });
    expect(res.status()).toBe(200);
    expect((await res.json()).range.end).toBe(stream.end);
  });

  test("bad operations are refused before reaching the server", async ({ request }) => {
    for (const data of [
      { op: "append", dedupKey: "0", data: b64("x") },
      { op: "append", dedupKey: "1", data: "not base64!" },
      { op: "append", dedupKey: "1", data: "" },
      { op: "delete", endId: "abc" },
      { op: "nope" },
    ]) {
      expect((await request.post(`/api/ops?conn=${conn}`, { data })).status(), JSON.stringify(data)).toBe(400);
    }
  });

  test("an oversized body gets 413", async ({ request }) => {
    const res = await request.post(`/api/ops?conn=${conn}`, {
      data: { op: "append", dedupKey: dedupKey(), data: "A".repeat(12 * 1024 * 1024 + 4) },
    });
    expect(res.status()).toBe(413);
  });
});

test.describe("time", () => {
  const byTime = (request: APIRequestContext, query: Record<string, string>) => request.get(`/api/records/by-time?${new URLSearchParams({ conn, ...query })}`);
  const inAnHour = () => new Date(Date.now() + 3_600_000).toISOString();

  /** A time after everything written so far and before everything written next. */
  async function moment() {
    await new Promise((r) => setTimeout(r, 5));
    const at = new Date().toISOString();
    await new Promise((r) => setTimeout(r, 5));
    return at;
  }

  test("finds the records written from a time, with their write times", async ({ request }) => {
    await append(request, "before");
    const start = await moment();
    const first = (await append(request, "first")).added.start;
    await append(request, "second");

    const page = await (await byTime(request, { start })).json();
    expect(page.records.map((r: { data: string }) => r.data)).toEqual(["first", "second"].map(b64));
    expect(page.records[0].id).toBe(first);
    expect(page.nextToken).toBeUndefined();
    const at = Date.parse(page.records[0].writtenAt);
    expect(at).toBeGreaterThanOrEqual(Date.parse(start));
    expect(at).toBeLessThanOrEqual(Date.now());
  });

  test("a record is inside a range that ends at its own write time", async ({ request }) => {
    const start = await moment();
    await append(request, "in");
    await moment();
    await append(request, "out");
    const { writtenAt } = (await (await byTime(request, { start })).json()).records[0];

    const page = await (await byTime(request, { start: writtenAt, end: writtenAt })).json();
    expect(page.records.map((r: { data: string }) => r.data)).toEqual([b64("in")]);
  });

  test("pages through more than one response holds", async ({ request }) => {
    const start = await moment();
    // Over half the server's 32000 bytes for a page, so each record gets its own.
    const payloads = ["a", "b", "c"].map((c) => c.repeat(20_000));
    for (const p of payloads) await append(request, p);

    const seen: string[] = [];
    let token = "";
    let pages = 0;
    do {
      const page = await (await byTime(request, { start, token })).json();
      seen.push(...page.records.map((r: { data: string }) => r.data));
      token = page.nextToken ?? "";
      pages++;
    } while (token && pages < 10);
    expect(seen).toEqual(payloads.map(b64));
    expect(pages).toBe(3);
  });

  test("a time after the last record finds nothing, without an error", async ({ request }) => {
    await append(request, "last");
    const res = await byTime(request, { start: inAnHour() });
    expect(res.status()).toBe(200);
    expect(await res.json()).toEqual({ records: [] });
  });

  test("bad times are refused, and an unknown topic is NOT_FOUND", async ({ request }) => {
    const start = "2026-01-02T09:00:00Z";
    const refused: Record<string, string>[] = [{}, { start: "09:00" }, { start: "2026-02-31T09:00:00Z" }, { start, end: "later" }, { start, end: "2026-01-01T09:00:00Z" }];
    for (const query of refused) {
      expect((await byTime(request, query)).status(), JSON.stringify(query)).toBe(400);
    }
    expect((await byTime(request, { start, topic: `missing-${Date.now()}` })).status()).toBe(404);
  });

  test("tail starts at the first record written since a time", async ({ request }) => {
    await append(request, "before");
    const since = await moment();
    const { added } = await append(request, "since");

    const res = await request.get(`/api/tail?conn=${conn}&since=${since}&max=1&timeout=5`);
    const events = parseEvents(await res.text());
    expect(events.map((e) => e.event)).toEqual(["start", "records", "end"]);
    expect(events[0].data).toEqual({ id: added.start });
    expect(events[1].data).toEqual([{ id: added.start, data: b64("since") }]);

    expect((await request.get(`/api/tail?conn=${conn}&since=${since}&start=1`)).status()).toBe(400);
    expect((await request.get(`/api/tail?conn=${conn}&since=09:00`)).status()).toBe(400);
  });

  test("tail from a time after the last record waits for the next one", async ({ request }) => {
    const { added } = await append(request, "last");
    const tail = request.get(`/api/tail?conn=${conn}&since=${inAnHour()}&max=1&timeout=5`);
    await new Promise((r) => setTimeout(r, 500));
    await append(request, "next");

    const events = parseEvents(await (await tail).text());
    expect(events[0]).toEqual({ event: "start", data: { id: added.start + 1 } });
    expect(events[1].data).toEqual([{ id: added.start + 1, data: b64("next") }]);
  });
});

test.describe("topics", () => {
  // Fixed, so repeated runs against one server do not use up its max_topics (default 64).
  const TOPIC = "e2e/api ✓";
  const url = (path: string, topic: string, query = "") => `/api/${path}?conn=${conn}&topic=${encodeURIComponent(topic)}${query}`;

  async function appendTo(request: APIRequestContext, topic: string, payload: string, key = dedupKey()) {
    const res = await request.post(url("ops", topic), { data: { op: "append", dedupKey: key, data: b64(payload) } });
    expect(res.status()).toBe(200);
    return (await res.json()) as { added: { start: number; end: number }; stream: { start: number; end: number } };
  }

  test("a topic is a stream of its own", async ({ request }) => {
    const key = dedupKey();
    const main = await append(request, "in the default stream", key);
    // The same dedup key is accepted: each topic has its own.
    const { added, stream } = await appendTo(request, TOPIC, "in the topic", key);

    const read = await request.get(url("records", TOPIC, `&start=${added.start}&end=${added.end}`));
    expect((await read.json()).records).toEqual([{ id: added.start, data: b64("in the topic") }]);
    expect((await (await request.get(url("info", TOPIC))).json()).range).toEqual(stream);
    // The default stream did not move.
    expect((await (await request.get(`/api/info?conn=${conn}`)).json()).range).toEqual(main.stream);
  });

  test("tail follows only its topic", async ({ request }) => {
    const { added } = await appendTo(request, TOPIC, "topic-0");
    await append(request, "not in the topic");
    await appendTo(request, TOPIC, "topic-1");

    const events = parseEvents(await (await request.get(url("tail", TOPIC, `&start=${added.start}&max=2&timeout=5`))).text());
    expect(events.map((e) => e.event)).toEqual(["records", "records", "end"]);
    expect(events.slice(0, 2).map((e) => e.data[0].data)).toEqual(["topic-0", "topic-1"].map(b64));
  });

  test("a search by time, and a tail from a time, stay in their topic", async ({ request }) => {
    await appendTo(request, TOPIC, "before");
    await new Promise((r) => setTimeout(r, 5));
    const start = new Date().toISOString();
    await new Promise((r) => setTimeout(r, 5));
    await append(request, "in the default stream");
    // Two pages: the token has to work with the topic as well.
    const payloads = ["a", "b"].map((c) => c.repeat(20_000));
    const first = (await appendTo(request, TOPIC, payloads[0])).added.start;
    await appendTo(request, TOPIC, payloads[1]);

    const one = await (await request.get(url("records/by-time", TOPIC, `&start=${start}`))).json();
    expect(one.records.map((r: { id: number; data: string }) => [r.id, r.data])).toEqual([[first, b64(payloads[0])]]);
    const token = encodeURIComponent(one.nextToken);
    const two = await (await request.get(url("records/by-time", TOPIC, `&start=${start}&token=${token}`))).json();
    expect(two.records.map((r: { data: string }) => r.data)).toEqual([b64(payloads[1])]);
    expect(two.nextToken).toBeUndefined();
    // A token belongs to its topic.
    expect((await request.get(`/api/records/by-time?conn=${conn}&start=${start}&token=${token}`)).ok()).toBe(false);

    const events = parseEvents(await (await request.get(url("tail", TOPIC, `&since=${start}&max=1&timeout=5`))).text());
    expect(events[0]).toEqual({ event: "start", data: { id: first } });
    expect(events[1].data).toEqual([{ id: first, data: b64(payloads[0]) }]);
  });

  test("delete and reconcile change only their topic", async ({ request }) => {
    const main = await append(request, "stays");
    await appendTo(request, TOPIC, "goes");
    const { added } = await appendTo(request, TOPIC, "kept");

    const deleted = await request.post(url("ops", TOPIC), { data: { op: "delete", endId: String(added.start) } });
    expect((await deleted.json()).stream).toEqual({ start: added.start, end: added.start });
    const reconciled = await request.post(url("ops", TOPIC), { data: { op: "reconcile" } });
    expect((await reconciled.json()).range.end).toBe(added.start);
    expect((await (await request.get(`/api/info?conn=${conn}`)).json()).range).toEqual(main.stream);
  });

  test("a topic that does not exist is NOT_FOUND, and reading does not create it", async ({ request }) => {
    const missing = `missing-${Date.now()}`;
    for (const path of ["info", "records", "info"]) {
      const res = await request.get(url(path, missing));
      expect(res.status(), path).toBe(404);
      expect((await res.json()).code).toBe("NOT_FOUND");
    }
    const [event] = parseEvents(await (await request.get(url("tail", missing, "&start=1&max=1&timeout=1"))).text());
    expect(event).toMatchObject({ event: "error", data: { code: "NOT_FOUND" } });
  });

  test("a name over 127 bytes, or a topic in the body, is refused", async ({ request }) => {
    const long = "✓".repeat(43); // 129 bytes, 43 characters
    for (const path of ["info", "records", "tail"]) expect((await request.get(url(path, long))).status(), path).toBe(400);
    expect((await request.post(url("ops", long), { data: { op: "reconcile" } })).status()).toBe(400);
    expect((await request.post(`/api/ops?conn=${conn}`, { data: { op: "delete", endId: "1", topic: TOPIC } })).status()).toBe(400);
  });
});

test.describe("proxy", () => {
  test("refuses other websites", async ({ request }) => {
    const byOrigin = await request.get("/api/connections", { headers: { origin: "https://evil.example" } });
    expect(byOrigin.status()).toBe(403);
    const byFetchMetadata = await request.get("/api/connections", { headers: { "sec-fetch-site": "cross-site" } });
    expect(byFetchMetadata.status()).toBe(403);
  });

  test("refuses a foreign Host", async ({ request }) => {
    const res = await request.get("/api/connections", { headers: { host: "evil.example" } });
    expect(res.status()).toBe(403);
  });

  test("requires JSON on POST", async ({ request }) => {
    const res = await request.post("/api/ops", { headers: { "content-type": "text/plain" }, data: "{}" });
    expect(res.status()).toBe(415);
  });
});
