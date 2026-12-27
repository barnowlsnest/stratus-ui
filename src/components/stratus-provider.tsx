"use client";

import { createContext, useCallback, useContext, useEffect, useMemo, useRef, useState, type ReactNode } from "react";
import { api, isMissingTopic } from "@/lib/client/api";
import { topicQuery } from "@/lib/topic";
import type { ConnectionView, StreamInfo } from "@/lib/types";

export type Status = "connecting" | "online" | "offline" | "none";

interface StratusState {
  conn: ConnectionView | null;
  /** The stream every page reads and changes; empty is the default stream. */
  topic: string;
  /** The topic does not exist yet: the first append creates it. */
  topicMissing: boolean;
  selectTopic: (topic: string) => void;
  info: StreamInfo | null;
  status: Status;
  error: string | null;
  /** When the stream info was last fetched (ms since epoch). */
  syncedAt: number | null;
  autoRefresh: boolean;
  setAutoRefresh: (on: boolean) => void;
  refresh: () => Promise<void>;
  /** Re-reads which server is active, after the user picks another. */
  reloadConn: () => Promise<void>;
}

const Ctx = createContext<StratusState | null>(null);

const POLL_MS = 3000;

/** The topic open on each server, so reloading the page keeps it. Per browser tab. */
const topicKey = (connId: string) => `stratus-topic:${connId}`;

export function StratusProvider({ children }: { children: ReactNode }) {
  const [conn, setConn] = useState<ConnectionView | null>(null);
  const [topic, setTopic] = useState("");
  const [topicMissing, setTopicMissing] = useState(false);
  const [info, setInfo] = useState<StreamInfo | null>(null);
  const [status, setStatus] = useState<Status>("connecting");
  const [error, setError] = useState<string | null>(null);
  const [syncedAt, setSyncedAt] = useState<number | null>(null);
  const [autoRefresh, setAutoRefresh] = useState(true);
  const seq = useRef(0);
  const reloads = useRef(0);
  // What `refresh` asks for: the poll and commands in progress hold on to one `refresh` while the topic changes.
  const current = useRef("");

  const refresh = useCallback(async () => {
    const mine = ++seq.current;
    try {
      const next = await api<StreamInfo>(`/api/info${topicQuery(current.current)}`);
      if (mine !== seq.current) return;
      setInfo(next);
      setTopicMissing(false);
      setStatus("online");
      setError(null);
      setSyncedAt(Date.now());
    } catch (e) {
      if (mine !== seq.current) return;
      const missing = isMissingTopic(e);
      setTopicMissing(missing);
      if (missing) {
        // The server answered, so it is online; there is just no stream to describe.
        setInfo(null);
        setStatus("online");
        setError(null);
        return;
      }
      setStatus("offline");
      setError(e instanceof Error ? e.message : String(e));
    }
  }, []);

  /** Clears what belongs to the stream shown so far; a refresh still in flight is for that one, so it is dropped. */
  const showTopic = useCallback((next: string) => {
    seq.current++;
    current.current = next;
    setTopic(next);
    setTopicMissing(false);
    setInfo(null);
    setSyncedAt(null);
    setError(null);
  }, []);

  const connId = conn?.id;
  const selectTopic = useCallback(
    (next: string) => {
      if (!connId) return;
      sessionStorage.setItem(topicKey(connId), next);
      showTopic(next);
      void refresh();
    },
    [connId, showTopic, refresh],
  );

  const reloadConn = useCallback(async () => {
    const mine = ++reloads.current;
    try {
      const { connections, active } = await api<{ connections: ConnectionView[]; active: string | null }>("/api/connections");
      if (mine !== reloads.current) return; // a newer reload was started while this one was in flight
      const next = connections.find((c) => c.id === active) ?? null;
      showTopic(next ? (sessionStorage.getItem(topicKey(next.id)) ?? "") : "");
      setStatus(next ? "connecting" : "none");
      setConn(next);
      // The poll only restarts when the server changes; reopening the same one still needs fresh info.
      if (next) void refresh();
    } catch (e) {
      if (mine !== reloads.current) return; // only the latest reload speaks for the current state
      // The active server may have just changed on the server, so showing the old one would be a lie.
      showTopic("");
      setConn(null);
      setStatus("offline");
      setError(e instanceof Error ? e.message : String(e));
      throw e;
    }
  }, [refresh, showTopic]);

  useEffect(() => {
    reloadConn().catch(() => setStatus("offline"));
  }, [reloadConn]);

  useEffect(() => {
    if (!connId) return;
    refresh();
    if (!autoRefresh) return;
    const t = setInterval(refresh, POLL_MS);
    return () => clearInterval(t);
  }, [connId, autoRefresh, refresh]);

  const value = useMemo(
    () => ({ conn, topic, topicMissing, selectTopic, info, status, error, syncedAt, autoRefresh, setAutoRefresh, refresh, reloadConn }),
    [conn, topic, topicMissing, selectTopic, info, status, error, syncedAt, autoRefresh, refresh, reloadConn],
  );
  return <Ctx.Provider value={value}>{children}</Ctx.Provider>;
}

export function useStratus(): StratusState {
  const v = useContext(Ctx);
  if (!v) throw new Error("useStratus must be used inside <StratusProvider>");
  return v;
}
