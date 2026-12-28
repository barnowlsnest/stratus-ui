"use client";

import { useCallback, useEffect, useRef, useState } from "react";
import { post } from "@/lib/client/api";
import { clockMs, preview, sizeLabel } from "@/lib/client/bytes";
import { parseDuration } from "@/lib/time";
import { topicLabel } from "@/lib/topic";
import type { OpRequest, StreamRecord } from "@/lib/types";
import { Actions, Desc, Result } from "@/components/op-forms";
import { RecordDialog, toRec, type Rec } from "@/components/record-dialog";
import { useStratus } from "@/components/stratus-provider";
import { Button } from "@/components/ui/button";
import { Dialog } from "@/components/ui/dialog";
import { Field, Input } from "@/components/ui/field";
import { Panel } from "@/components/ui/panel";

/** What a consumer joins with. */
export interface Join {
  group: string;
  max: string;
  ackTimeoutMs: number;
}

const DURATION = "such as 30s, 5m or 1h";

export function JoinForm({ group, onJoin, onCancel }: { group: string; onJoin: (join: Join) => void; onCancel: () => void }) {
  const [max, setMax] = useState("");
  const [timeout, setTimeout] = useState("");
  const ackTimeoutMs = parseDuration(timeout);
  const ready = /^[1-9]\d*$/.test(max.trim()) && !!ackTimeoutMs;

  return (
    <form
      className="contents"
      onSubmit={(e) => {
        e.preventDefault();
        if (ready) onJoin({ group, max: max.trim(), ackTimeoutMs });
      }}
    >
      <Desc>Read this group as one of its consumers. A record stays with you until you ack or nack it, or leave. Others in the group do not get it meanwhile.</Desc>
      <Field label="MAX UNACKED" hint="the most records to hold at once">
        <Input inputMode="numeric" value={max} onChange={(e) => setMax(e.target.value)} className="max-w-52" />
      </Field>
      <Field label="ACK TIMEOUT" hint={`${DURATION}; holding a record longer ends the read, and all you hold goes back to the group`}>
        <Input value={timeout} onChange={(e) => setTimeout(e.target.value)} className="max-w-52" />
      </Field>
      <Actions onCancel={onCancel}>
        <Button type="submit" tone="lime" disabled={!ready}>
          JOIN GROUP
        </Button>
      </Actions>
    </form>
  );
}

function NackForm({ record, onNack, onCancel }: { record: Rec; onNack: (delayMs: number) => void; onCancel: () => void }) {
  const [delay, setDelay] = useState("");
  const delayMs = delay.trim() === "" ? 0 : parseDuration(delay);

  return (
    <form
      className="contents"
      onSubmit={(e) => {
        e.preventDefault();
        if (delayMs !== null) onNack(delayMs);
      }}
    >
      <Desc>Give record #{record.id} back to the group, to be delivered again. With one consumer it comes back here.</Desc>
      <Field label="DELAY" hint={`${DURATION}, at most 24h; empty is no delay`}>
        <Input placeholder="none" value={delay} onChange={(e) => setDelay(e.target.value)} className="max-w-52" />
      </Field>
      <Actions onCancel={onCancel}>
        <Button type="submit" tone="amber" disabled={delayMs === null}>
          NACK RECORD
        </Button>
      </Actions>
    </form>
  );
}

/** A consumer of a group for as long as this is mounted: unmounting closes the request, which leaves the group. */
export function GroupReader({ join, connId, topic, onEnded, onLeave }: { join: Join; connId: string; topic: string; onEnded: () => void; onLeave: () => void }) {
  const { refresh } = useStratus();
  const { group, max, ackTimeoutMs } = join;
  // The records this consumer got and has neither acked nor nacked.
  const [held, setHeld] = useState<Rec[]>([]);
  const [received, setReceived] = useState(0);
  const [ended, setEnded] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [shown, setShown] = useState<Rec | null>(null);
  const [nacking, setNacking] = useState<Rec | null>(null);
  const source = useRef<EventSource | null>(null);
  const onEnd = useRef(onEnded);
  useEffect(() => {
    onEnd.current = onEnded;
  });

  // By ID, so one that comes again is listed once.
  const hold = useCallback((records: Rec[]) => {
    setHeld((prev) => [...prev.filter((p) => !records.some((r) => r.id === p.id)), ...records].sort((a, b) => a.id - b.id));
  }, []);

  useEffect(() => {
    const es = new EventSource(`/api/groups/read?${new URLSearchParams({ conn: connId, topic, group, max, ackTimeoutMs: String(ackTimeoutMs) })}`);
    source.current = es;
    const end = (reason: string) => {
      if (source.current !== es) return;
      // Closed here as well, because EventSource would otherwise connect, and so join, again.
      es.close();
      source.current = null;
      // The server has given them back to the group, so they are no longer ours to ack or nack.
      setHeld([]);
      setNacking(null);
      setEnded(reason);
      onEnd.current();
      void refresh();
    };
    es.addEventListener("records", (ev) => {
      if (source.current !== es) return;
      const at = new Date();
      const batch = (JSON.parse((ev as MessageEvent<string>).data) as StreamRecord[]).map((r) => toRec(r, at));
      setReceived((n) => n + batch.length);
      hold(batch);
    });
    es.addEventListener("end", () => end("the server ended the read"));
    es.addEventListener("error", (ev) => {
      const data = (ev as MessageEvent<string | undefined>).data;
      end(data ? (JSON.parse(data) as { error: string }).error : "lost connection to the Next.js server");
    });
    return () => {
      es.close();
      if (source.current === es) source.current = null;
    };
  }, [connId, topic, group, max, ackTimeoutMs, hold, refresh]);

  /** Sends an ack or a nack. The records go first: one nacked without a delay can be back before the answer is. */
  const settle = async (records: Rec[], op: OpRequest) => {
    const read = source.current;
    if (!read) return;
    const ids = new Set(records.map((r) => r.id));
    setHeld((prev) => prev.filter((r) => !ids.has(r.id)));
    setError(null);
    try {
      await post(`/api/ops?${new URLSearchParams({ conn: connId, topic })}`, op);
      void refresh();
    } catch (e) {
      setError(e instanceof Error ? e.message : String(e));
      if (source.current === read) hold(records);
    }
  };
  const idsOf = (records: Rec[]) => records.map((r) => String(r.id));
  const ack = (records: Rec[]) => void settle(records, { op: "group-ack", group, ids: idsOf(records) });

  return (
    <Panel
      title={`${ended ? "LEFT" : "READING"} ${group}`}
      border={ended ? "dim" : "magenta"}
      titleTone="cyan"
      className="flex w-full flex-col gap-2"
      meta={
        <span className="min-w-0 text-violet [overflow-wrap:anywhere]">
          {topicLabel(topic)} · held {held.length} · received {received}
        </span>
      }
      actions={
        <>
          <Button small tone="lime" disabled={held.length === 0} onClick={() => ack(held)}>
            ACK ALL
          </Button>
          <Button small tone="ghost" onClick={onLeave}>
            {ended ? "CLOSE" : "LEAVE"}
          </Button>
        </>
      }
    >
      {ended && <Result ok={false}>read ended: {ended}</Result>}
      {error && <Result ok={false}>{error}</Result>}
      {!ended && held.length === 0 && <p className="m-0 px-2 text-violet">waiting for records</p>}
      <ul aria-label="Held records" className="m-0 flex list-none flex-col p-0">
        {held.map((r) => (
          <li key={r.id} className="flex items-center gap-2">
            <button
              type="button"
              aria-haspopup="dialog"
              onClick={() => setShown(r)}
              className="flex min-h-11 min-w-0 flex-1 cursor-pointer items-center gap-3 rounded-md px-2 py-1 text-left text-[13px] text-text hover:bg-panel"
            >
              <span className="text-violet">{clockMs(r.time)}</span>
              <span className="min-w-14 font-bold text-magenta">#{r.id}</span>
              <span className="min-w-0 flex-1 truncate">{preview(r.text)}</span>
              <span className="text-xs text-violet">{sizeLabel(r.bytes.length)}</span>
            </button>
            <Button small tone="cyan" aria-label={`ACK #${r.id}`} onClick={() => ack([r])}>
              ACK
            </Button>
            <Button small tone="ghost" aria-label={`NACK #${r.id}`} aria-haspopup="dialog" onClick={() => setNacking(r)}>
              NACK
            </Button>
          </li>
        ))}
      </ul>

      <RecordDialog record={shown} topic={topic} onClose={() => setShown(null)} />
      <Dialog open={!!nacking} onClose={() => setNacking(null)} title={`NACK #${nacking?.id ?? ""}`} tone="amber">
        {nacking && (
          <NackForm
            record={nacking}
            onCancel={() => setNacking(null)}
            onNack={(delayMs) => {
              setNacking(null);
              void settle([nacking], { op: "group-nack", group, ids: idsOf([nacking]), delayMs });
            }}
          />
        )}
      </Dialog>
    </Panel>
  );
}
