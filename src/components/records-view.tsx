"use client";

import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { api, isMissingTopic } from "@/lib/client/api";
import { b64ToBytes, clock, clockMs, dateMs, download, preview, prettyJson, sizeLabel, toHex, toText } from "@/lib/client/bytes";
import { topicLabel } from "@/lib/topic";
import { parseTime, TIME_FORMATS } from "@/lib/time";
import type { StreamRecord, TimePage } from "@/lib/types";
import { AppendForm, DeleteForm, ReconcileForm } from "@/components/op-forms";
import { useStratus } from "@/components/stratus-provider";
import { Button } from "@/components/ui/button";
import { Dialog } from "@/components/ui/dialog";
import { Field, Input } from "@/components/ui/field";
import { Panel } from "@/components/ui/panel";
import { Toggle } from "@/components/ui/toggle";

/** The CLI keeps the same many records in its live buffer. */
const BUFFER = 5000;
/** The most records one range read returns (see /api/records); the default window ends at the stream's last ID. */
const WINDOW = 500;
const HOVER = "rounded-md hover:bg-panel";

interface Rec {
  id: number;
  bytes: Uint8Array;
  text: string;
  /** When the server wrote the record if `written`, otherwise when this browser received it: only a search by time returns write times. */
  time: Date;
  written: boolean;
}

const toRec = (r: StreamRecord, time: Date, written = false): Rec => {
  const bytes = b64ToBytes(r.data);
  return { id: r.id, bytes, text: toText(bytes), time, written };
};

const MODES = [
  { mode: "range", label: "RANGE" },
  { mode: "time", label: "TIME" },
  { mode: "tail", label: "LIVE" },
] as const;
type Mode = (typeof MODES)[number]["mode"];

/** A search by time with its times fixed, so "1h" means the same on every page. */
interface TimeQuery {
  start: Date;
  end?: Date;
}

const BAD_TIME = `Enter a time as ${TIME_FORMATS}`;

type Op = "append" | "delete" | "reconcile";
const OPS: { op: Op; name: string; desc: string; tone: "lime" | "red" | "amber"; text: string; hover: string }[] = [
  { op: "append", name: "APPEND", desc: "push a record onto the stream", tone: "lime", text: "text-lime", hover: "hover:shadow-[inset_0_0_0_1px_var(--color-lime)]" },
  { op: "delete", name: "DELETE", desc: "delete the records before an id", tone: "red", text: "text-red", hover: "hover:shadow-[inset_0_0_0_1px_var(--color-red)]" },
  { op: "reconcile", name: "RECONCILE", desc: "rebuild the in-memory cache", tone: "amber", text: "text-amber", hover: "hover:shadow-[inset_0_0_0_1px_var(--color-amber)]" },
];

const VIEWS = ["pretty", "text", "hex"] as const;
type View = (typeof VIEWS)[number];

/** "30s", "30" or "2m" as seconds. */
function seconds(raw: string): number {
  const m = /^(\d+)\s*(s|m|h)?$/i.exec(raw.trim());
  if (!m) return 30;
  return Number(m[1]) * ({ s: 1, m: 60, h: 3600 }[(m[2] ?? "s").toLowerCase() as "s" | "m" | "h"]);
}

export function RecordsView() {
  const { conn, topic, topicMissing, info, status, syncedAt, autoRefresh, setAutoRefresh } = useStratus();
  const [mode, setMode] = useState<Mode>("range");
  const [startId, setStartId] = useState("0");
  const [endId, setEndId] = useState("0");
  const [startTime, setStartTime] = useState("");
  const [endTime, setEndTime] = useState("");
  // The search whose records are shown, and the token of its next page.
  const [found, setFound] = useState<(TimeQuery & { nextToken?: string }) | null>(null);
  const [tailStart, setTailStart] = useState("1");
  const [tailTime, setTailTime] = useState("");
  const [tailMax, setTailMax] = useState("100");
  const [tailTimeout, setTailTimeout] = useState("30s");
  const [records, setRecords] = useState<Rec[]>([]);
  const [picked, setPicked] = useState<number | null>(null);
  const [showTime, setShowTime] = useState(true);
  const [wrap, setWrap] = useState(false);
  const [rx, setRx] = useState(0);
  const [rate, setRate] = useState(0);
  const [following, setFollowing] = useState(false);
  const [note, setNote] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [loading, setLoading] = useState(false);
  const [full, setFull] = useState(false);
  const [view, setView] = useState<View>("pretty");
  const [op, setOp] = useState<Op | null>(null);
  const [now, setNow] = useState(() => Date.now());
  const source = useRef<EventSource | null>(null);
  // Inputs the user has typed in keep their value; the others follow the stream.
  const touched = useRef({ start: false, end: false, tail: false });
  const arrivals = useRef<number[]>([]);
  // Only the latest read, by range or by time, may update the view; older responses are dropped.
  const rangeRequest = useRef(0);

  const stopTail = useCallback(() => {
    source.current?.close();
    source.current = null;
    setFollowing(false);
  }, []);

  const loadRange = useCallback(async (override?: { start: string; end: string }) => {
    const mine = ++rangeRequest.current;
    setLoading(true);
    setError(null);
    try {
      const res = await api<{ records: StreamRecord[]; truncated: boolean }>(
        `/api/records?start=${encodeURIComponent(override?.start ?? startId)}&end=${encodeURIComponent(override?.end ?? endId)}&topic=${encodeURIComponent(topic)}`,
      );
      if (mine !== rangeRequest.current) return;
      const at = new Date();
      setRecords(res.records.map((r) => toRec(r, at)));
      setNote(res.truncated ? "showing 500 records, narrow the range to see others" : null);
      setPicked((p) => (res.records.some((r) => r.id === p) ? p : (res.records.at(-1)?.id ?? null)));
    } catch (e) {
      if (mine !== rangeRequest.current) return;
      // Not a failure: the empty list says the topic does not exist yet.
      if (isMissingTopic(e)) setRecords([]);
      else setError(e instanceof Error ? e.message : String(e));
    } finally {
      if (mine === rangeRequest.current) setLoading(false);
    }
  }, [startId, endId, topic]);

  /** Shows the first page of a search or, with a token, adds the next page to it. */
  const findPage = async ({ start, end }: TimeQuery, token?: string) => {
    const mine = ++rangeRequest.current;
    setLoading(true);
    setError(null);
    const q = new URLSearchParams({ start: start.toISOString(), topic });
    if (end) q.set("end", end.toISOString());
    if (token) q.set("token", token);
    try {
      const page = await api<TimePage>(`/api/records/by-time?${q}`);
      if (mine !== rangeRequest.current) return;
      const next = page.records.map((r) => toRec(r, new Date(r.writtenAt), true));
      setRecords((prev) => (token ? [...prev, ...next].slice(-BUFFER) : next));
      if (!token) setPicked(next[0]?.id ?? null);
      setFound({ start, end, nextToken: page.nextToken });
    } catch (e) {
      if (mine !== rangeRequest.current) return;
      if (!token) {
        setRecords([]);
        setFound(null);
      }
      if (!isMissingTopic(e)) setError(e instanceof Error ? e.message : String(e));
    } finally {
      if (mine === rangeRequest.current) setLoading(false);
    }
  };

  const find = () => {
    const now = new Date();
    const start = parseTime(startTime, now);
    const end = endTime.trim() === "" ? undefined : parseTime(endTime, now);
    if (!start || end === null) return setError(BAD_TIME);
    void findPage({ start, end });
  };

  const startTail = useCallback(() => {
    const since = tailTime.trim() === "" ? undefined : parseTime(tailTime, new Date());
    if (since === null) return setError(BAD_TIME);
    stopTail();
    setError(null);
    setRecords([]);
    setRx(0);
    setPicked(null);
    arrivals.current = [];
    const from = Number(tailStart) > 0 ? tailStart : "1";
    setNote(`live tail from ${since ? dateMs(since) : `#${from}`}`);
    const q = new URLSearchParams({ max: tailMax, timeout: String(seconds(tailTimeout)), topic });
    if (since) q.set("since", since.toISOString());
    else q.set("start", from);
    const es = new EventSource(`/api/tail?${q}`);
    source.current = es;
    setFollowing(true);
    // A queued event from a tail that was replaced or stopped must not touch the current view.
    const live = () => source.current === es;
    es.addEventListener("start", (ev) => {
      if (!live()) return;
      setNote(`live tail from #${(JSON.parse((ev as MessageEvent<string>).data) as { id: number }).id}`);
    });
    es.addEventListener("records", (ev) => {
      if (!live()) return;
      const at = new Date();
      const batch = (JSON.parse((ev as MessageEvent<string>).data) as StreamRecord[]).map((r) => toRec(r, at));
      arrivals.current.push(...batch.map(() => at.getTime()));
      setRx((n) => n + batch.length);
      setRecords((prev) => [...prev, ...batch].slice(-BUFFER));
      setPicked((p) => p ?? batch[0]?.id ?? null);
    });
    es.addEventListener("end", () => {
      if (!live()) return;
      setNote("tail ended: max records or timeout reached");
      stopTail();
    });
    es.addEventListener("error", (ev) => {
      if (!live()) return;
      const data = (ev as MessageEvent<string | undefined>).data;
      if (data) setError((JSON.parse(data) as { error: string }).error);
      else if (es.readyState === EventSource.CLOSED) setError("lost connection to the Next.js server");
      stopTail();
    });
  }, [stopTail, tailStart, tailTime, tailMax, tailTimeout, topic]);

  // A command moves the stream, and the prefilled IDs have not caught up yet: inputs the user has not typed in read the stream's own first and last ID.
  const reloadAfterCommand = () => {
    if (mode === "time" && found) void findPage({ start: found.start, end: found.end });
    if (mode !== "range") return;
    loadRange({ start: touched.current.start ? startId : "0", end: touched.current.end ? endId : "0" });
  };

  // Range mode shows the stream as soon as a server is selected; changing server or topic starts over.
  // Server IDs have no spaces, so this is unique for a server and a topic.
  const streamId = conn ? `${conn.id} ${topic}` : undefined;
  const loadedFor = useRef<string | undefined>(undefined);
  useEffect(() => {
    stopTail();
    rangeRequest.current++; // a range read still in flight belongs to the previous stream or mode
    setLoading(false);
    setError(null);
    setFound(null);
    if (!streamId) return;
    setRecords([]);
    setPicked(null);
    setRx(0);
    setNote(null);
    // The inputs still hold the previous stream's IDs until the reset effect below runs, so a new stream reads its own default window.
    const switched = loadedFor.current !== streamId;
    loadedFor.current = streamId;
    if (mode === "range") loadRange(switched ? { start: "0", end: "0" } : undefined);
    // eslint-disable-next-line react-hooks/exhaustive-deps -- reload on stream or mode change only, not on every keystroke
  }, [streamId, mode]);

  useEffect(() => stopTail, [stopTail]);

  // A new stream starts with untouched inputs.
  useEffect(() => {
    touched.current = { start: false, end: false, tail: false };
    setStartId("0");
    setEndId("0");
    setTailStart("1");
  }, [streamId]);

  // Prefill the ID inputs from the stream's real first and last ID.
  useEffect(() => {
    if (!info || info.disk === 0 || info.range.end === 0) return;
    const { start, end } = info.range;
    if (!touched.current.start) setStartId(String(Math.max(start, end - WINDOW + 1)));
    if (!touched.current.end) setEndId(String(end));
    if (!touched.current.tail) setTailStart(String(start));
  }, [info]);

  // Clock for SYNC age and the rec/s window.
  useEffect(() => {
    const t = setInterval(() => {
      const cutoff = Date.now() - 5000;
      arrivals.current = arrivals.current.filter((x) => x > cutoff);
      setRate(arrivals.current.length / 5);
      setNow(Date.now());
    }, 1000);
    return () => clearInterval(t);
  }, []);

  const sel = useMemo(() => records.find((r) => r.id === picked) ?? null, [records, picked]);
  const split = info && info.disk > 0 ? Math.min(100, Math.round((info.cached / info.disk) * 100)) : 0;
  const age = syncedAt ? Math.max(0, Math.round((now - syncedAt) / 1000)) : null;

  const infoRows: [string, string][] = [
    ["TOPIC", topicLabel(topic)],
    ["RANGE", info ? `#${info.range.start} → #${info.range.end}` : "—"],
    ["HELD", String(records.length)],
    ["CACHE", info ? String(info.cached) : "—"],
    ["DISK", info ? String(info.disk) : "—"],
    ["FLUX", `${rate.toFixed(1)} rec/s`],
    ["SYNC", syncedAt && age !== null ? `${clock(new Date(syncedAt))} · ${age}s` : "—"],
  ];

  const body = sel ? (view === "hex" ? toHex(sel.bytes) : view === "text" ? sel.text : prettyJson(sel.text)) : "";
  const emptyText = {
    range: "no records in this stream yet",
    tail: following ? "waiting for records" : "press FOLLOW to tail the stream",
    time: !found
      ? "enter a time and press FIND to see the records written since"
      : found.end
        ? `no records written from ${dateMs(found.start)} to ${dateMs(found.end)}`
        : `no records written since ${dateMs(found.start)}`,
  }[mode];
  const tabClass = (on: boolean) =>
    `min-h-11 cursor-pointer border px-3 text-sm font-bold ${on ? "border-magenta bg-magenta text-void" : "border-magenta text-text hover:bg-panel"}`;

  return (
    <main className="flex flex-1 flex-wrap items-stretch gap-4">
      <Panel
        title="STREAM"
        border="magenta"
        titleTone="cyan"
        className="flex min-h-[700px] min-w-[min(100%,520px)] flex-[999_1_520px] flex-col gap-2"
        meta={
          <>
            <span aria-hidden className="text-dim">│</span>
            <div
              role="tablist"
              aria-label="Read mode"
              className="flex"
              onKeyDown={(e) => {
                if (e.key !== "ArrowLeft" && e.key !== "ArrowRight") return;
                e.preventDefault();
                const at = MODES.findIndex((m) => m.mode === mode) + (e.key === "ArrowRight" ? 1 : -1);
                const next = MODES[(at + MODES.length) % MODES.length].mode;
                setMode(next);
                e.currentTarget.querySelector<HTMLElement>(`[data-mode="${next}"]`)?.focus();
              }}
            >
              {MODES.map((m) => (
                <button key={m.mode} role="tab" data-mode={m.mode} tabIndex={mode === m.mode ? 0 : -1} aria-selected={mode === m.mode} onClick={() => setMode(m.mode)} className={tabClass(mode === m.mode)}>
                  {m.label}
                </button>
              ))}
            </div>
            <span className="text-violet">rx {rx}</span>
            <span aria-hidden className="text-dim">│</span>
            <span className="font-bold text-cyan">{rate.toFixed(1)} rec/s</span>
          </>
        }
        actions={
          <>
            <Toggle label="TIMESTAMPS" on={showTime} onChange={setShowTime} />
            <Toggle label="WRAP LINES" on={wrap} onChange={setWrap} />
            <Button
              small
              onClick={() => {
                setRecords([]);
                setPicked(null);
                setRx(0);
                setFound(null);
              }}
            >
              CLEAR
            </Button>
          </>
        }
      >
        <div className="flex flex-wrap items-end gap-3 pb-3 pt-2">
          {mode === "range" ? (
            <>
              <Field label="START ID">
                <Input inputMode="numeric" value={startId} onChange={(e) => {
                    touched.current.start = true;
                    setStartId(e.target.value);
                  }} className="w-[120px]" />
              </Field>
              <Field label="END ID">
                <Input inputMode="numeric" value={endId} onChange={(e) => {
                    touched.current.end = true;
                    setEndId(e.target.value);
                  }} className="w-[120px]" />
              </Field>
              <Button tone="magenta" disabled={loading} onClick={() => loadRange()}>
                READ RANGE
              </Button>
              <span className="self-center text-xs text-violet">0 = first / last ID</span>
            </>
          ) : mode === "time" ? (
            <form
              className="contents"
              onSubmit={(e) => {
                e.preventDefault();
                find();
              }}
            >
              <Field label="START TIME">
                <Input value={startTime} placeholder="1h" onChange={(e) => setStartTime(e.target.value)} className="w-[210px]" />
              </Field>
              <Field label="END TIME">
                <Input value={endTime} placeholder="no end" onChange={(e) => setEndTime(e.target.value)} className="w-[210px]" />
              </Field>
              <Button tone="magenta" type="submit" disabled={loading}>
                FIND
              </Button>
              <span className="basis-full text-xs text-violet">{TIME_FORMATS}, in your time zone</span>
            </form>
          ) : (
            <>
              <Field label="START ID">
                <Input inputMode="numeric" disabled={tailTime.trim() !== ""} value={tailStart} onChange={(e) => {
                    touched.current.tail = true;
                    setTailStart(e.target.value);
                  }} className="w-[120px]" />
              </Field>
              <Field label="OR START TIME">
                <Input value={tailTime} placeholder="1h, 09:00" title={`${TIME_FORMATS}, in your time zone`} onChange={(e) => setTailTime(e.target.value)} className="w-[180px]" />
              </Field>
              <Field label="MAX RECORDS">
                <Input inputMode="numeric" value={tailMax} onChange={(e) => setTailMax(e.target.value)} className="w-[120px]" />
              </Field>
              <Field label="TIMEOUT">
                <Input value={tailTimeout} onChange={(e) => setTailTimeout(e.target.value)} className="w-[100px]" />
              </Field>
              {following ? (
                <Button tone="ghost" onClick={stopTail}>
                  STOP
                </Button>
              ) : (
                <Button tone="magenta" onClick={startTail}>
                  FOLLOW
                </Button>
              )}
              {following && <span className="self-center text-xs text-lime">◆ {note}</span>}
            </>
          )}
        </div>

        {error && (
          <p role="alert" className="m-0 bg-panel px-3 py-2 text-[13px] text-red">
            ▲ {error}
          </p>
        )}
        {note && !(mode === "tail" && following) && <p className="m-0 px-2 text-xs text-violet">{note}</p>}

        <ul className="m-0 flex list-none flex-col p-0">
          {records.map((r) => (
            <li key={r.id}>
              <button
                type="button"
                aria-haspopup="dialog"
                onClick={() => {
                  setPicked(r.id);
                  setFull(true);
                }}
                className={`flex min-h-11 w-full cursor-pointer flex-wrap items-center gap-3 px-2 py-1 text-left text-[13px] text-text hover:shadow-[inset_0_0_0_1px_var(--color-dim)] ${HOVER} ${r.id === picked ? "bg-panel" : ""}`}
              >
                {showTime && <span className="text-violet">{r.written ? dateMs(r.time) : clockMs(r.time)}</span>}
                <span className="min-w-14 font-bold text-magenta">#{r.id}</span>
                <span aria-hidden className="text-cyan">▪</span>
                <span className={`min-w-0 flex-[1_1_200px] overflow-hidden text-ellipsis [overflow-wrap:anywhere] ${wrap ? "whitespace-normal" : "whitespace-nowrap"}`}>
                  {preview(r.text)}
                </span>
                <span className="text-xs text-violet">{sizeLabel(r.bytes.length)}</span>
              </button>
            </li>
          ))}
        </ul>
        {records.length === 0 && !loading && !error && (
          <p className="m-0 px-2 text-violet">{topicMissing ? "this topic does not exist yet; append a record to create it" : emptyText}</p>
        )}
        {mode === "time" && found?.nextToken && (
          <Button className="self-start" disabled={loading} onClick={() => findPage(found, found.nextToken)}>
            LOAD MORE
          </Button>
        )}
      </Panel>

      <div className="flex min-w-[min(100%,340px)] flex-[1_1_340px] flex-col gap-4 self-stretch">
        <Panel
          title="INFO"
          className="flex-1"
          meta={
            <>
              <span aria-hidden className="text-dim">│</span>
              <span className={`font-bold ${status === "online" ? "text-cyan" : "text-red"}`}>{status === "online" ? "LIVE" : "OFFLINE"}</span>
            </>
          }
        >
          {infoRows.map(([label, value]) => (
            <div key={label} className="flex min-h-7 items-center gap-4">
              <span className="w-[72px] text-violet">{label}</span>
              <span className="min-w-0 font-bold [overflow-wrap:anywhere]">{value}</span>
            </div>
          ))}
          <div className="flex min-h-7 items-center gap-4">
            <span className="w-[72px] text-violet">SPLIT</span>
            <span className="h-2 flex-1 bg-panel">
              <span className="block h-2 bg-magenta" style={{ width: `${split}%` }} />
            </span>
            <span className="font-bold">{split}%</span>
          </div>
          <Toggle label="AUTO-REFRESH" on={autoRefresh} onChange={setAutoRefresh} />

          <div className="mb-2 mt-4 flex items-center gap-3">
            <span className="font-bold text-violet">▛ COMMANDS</span>
            <span aria-hidden className="h-px min-w-5 flex-1 bg-dim" />
          </div>
          <div className="flex flex-col">
            {OPS.map((o) => (
              <button
                key={o.op}
                type="button"
                aria-haspopup="dialog"
                onClick={() => setOp(o.op)}
                className={`flex min-h-11 w-full cursor-pointer flex-col items-start px-2 py-1.5 text-left text-sm text-text ${HOVER} ${o.hover}`}
              >
                <span className={`font-bold ${o.text}`}>▶ {o.name}</span>
                <span className="text-xs text-violet">{o.desc}</span>
              </button>
            ))}
          </div>
        </Panel>
      </div>

      <Dialog
        open={full && !!sel}
        onClose={() => setFull(false)}
        title={`RECORD #${sel?.id ?? ""}`}
        maxWidth={980}
        meta={<span className="text-xs text-violet">{sel ? `${topicLabel(topic)} · ${sel.written ? `written ${dateMs(sel.time)}` : `received ${clockMs(sel.time)}`} · ${sel.bytes.length} bytes` : ""}</span>}
      >
        <div className="flex flex-wrap items-center gap-2" role="tablist" aria-label="Payload view">
          {VIEWS.map((v) => (
            <button key={v} role="tab" aria-selected={view === v} onClick={() => setView(v)} className={tabClass(view === v)}>
              {v.toUpperCase()}
            </button>
          ))}
        </div>
        <pre className="m-0 max-h-[520px] min-h-[360px] overflow-auto whitespace-pre-wrap bg-panel p-3 text-xs leading-[1.6] [overflow-wrap:anywhere]">{body}</pre>
        <div className="flex flex-wrap items-center justify-end gap-2">
          <Button onClick={() => navigator.clipboard.writeText(body)}>COPY</Button>
          <Button title="Save the payload as a UTF-8 .txt file" onClick={() => sel && download(`record-${sel.id}.txt`, sel.text, "text/plain;charset=utf-8")}>
            DOWNLOAD TEXT
          </Button>
          <Button title="Save the payload as raw bytes (.bin), unchanged" onClick={() => sel && download(`record-${sel.id}.bin`, sel.bytes as BlobPart, "application/octet-stream")}>
            DOWNLOAD BYTES
          </Button>
          <Button tone="magenta" onClick={() => setFull(false)}>
            CLOSE
          </Button>
        </div>
      </Dialog>

      {OPS.map((o) => (
        <Dialog key={o.op} open={op === o.op} onClose={() => setOp(null)} title={o.name} tone={o.tone}>
          {o.op === "append" && <AppendForm dialog onCancel={() => setOp(null)} onDone={reloadAfterCommand} />}
          {o.op === "delete" && <DeleteForm dialog onCancel={() => setOp(null)} onDone={reloadAfterCommand} />}
          {o.op === "reconcile" && <ReconcileForm dialog onCancel={() => setOp(null)} />}
        </Dialog>
      ))}
    </main>
  );
}
