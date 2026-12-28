"use client";

import { useState } from "react";
import { b64ToBytes, clockMs, dateMs, download, prettyJson, toHex, toText } from "@/lib/client/bytes";
import { topicLabel } from "@/lib/topic";
import type { StreamRecord } from "@/lib/types";
import { Button } from "@/components/ui/button";
import { Dialog } from "@/components/ui/dialog";

export interface Rec {
  id: number;
  bytes: Uint8Array;
  text: string;
  /** When the server wrote the record if `written`, otherwise when this browser received it: only a search by time returns write times. */
  time: Date;
  written: boolean;
}

export const toRec = (r: StreamRecord, time: Date, written = false): Rec => {
  const bytes = b64ToBytes(r.data);
  return { id: r.id, bytes, text: toText(bytes), time, written };
};

const VIEWS = ["pretty", "text", "hex"] as const;
type View = (typeof VIEWS)[number];

export const tabClass = (on: boolean) =>
  `min-h-11 cursor-pointer border px-3 text-sm font-bold ${on ? "border-magenta bg-magenta text-void" : "border-magenta text-text hover:bg-panel"}`;

/** One record in full; open while `record` is set. */
export function RecordDialog({ record: sel, topic, onClose }: { record: Rec | null; topic: string; onClose: () => void }) {
  const [view, setView] = useState<View>("pretty");
  const body = sel ? (view === "hex" ? toHex(sel.bytes) : view === "text" ? sel.text : prettyJson(sel.text)) : "";

  return (
    <Dialog
      open={!!sel}
      onClose={onClose}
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
        <Button tone="magenta" onClick={onClose}>
          CLOSE
        </Button>
      </div>
    </Dialog>
  );
}
