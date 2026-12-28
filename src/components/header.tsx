"use client";

import Link from "next/link";
import { usePathname } from "next/navigation";
import { useEffect, useState } from "react";
import { Button } from "@/components/ui/button";
import { Dialog } from "@/components/ui/dialog";
import { Input } from "@/components/ui/field";
import { Logo } from "@/components/ui/logo";
import { useStratus, type Status } from "@/components/stratus-provider";
import { api } from "@/lib/client/api";
import { topicLabel, topicProblem } from "@/lib/topic";

const NAV = [
  { href: "/connections", label: "CONNECTIONS" },
  { href: "/", label: "RECORDS" },
  { href: "/groups", label: "GROUPS" },
  { href: "/operations", label: "OPERATIONS" },
];

const STATUS: Record<Status, { text: string; tone: string }> = {
  online: { text: "▶ ONLINE", tone: "text-lime" },
  connecting: { text: "▷ CONNECTING", tone: "text-amber" },
  offline: { text: "▷ OFFLINE", tone: "text-red" },
  none: { text: "▷ NOT CONNECTED", tone: "text-violet" },
};

/** The topics of the server, to pick one from. Mounted when its dialog opens, so the list is fresh each time. */
function TopicList({ onPick }: { onPick: (topic: string) => void }) {
  const { topic } = useStratus();
  const [topics, setTopics] = useState<string[] | null>(null);
  const [error, setError] = useState<string | null>(null);
  useEffect(() => {
    let open = true;
    api<{ topics: string[] }>("/api/topics").then(
      (res) => open && setTopics(res.topics),
      (e: unknown) => open && setError(e instanceof Error ? e.message : String(e)),
    );
    return () => {
      open = false;
    };
  }, []);

  if (error)
    return (
      <>
        <p role="alert" className="m-0 bg-panel px-3 py-2 text-[13px] text-red">
          ▲ {error}
        </p>
        <p className="m-0 text-violet">You can still type a name in the TOPIC box.</p>
      </>
    );
  if (!topics) return <p className="m-0 text-violet">loading</p>;
  return (
    <ul className="m-0 flex max-h-[60vh] list-none flex-col overflow-y-auto p-0">
      {topics.map((t) => (
        <li key={t}>
          <button
            type="button"
            aria-current={t === topic ? "true" : undefined}
            onClick={() => onPick(t)}
            className={`flex min-h-11 w-full cursor-pointer items-center gap-2 px-2 text-left text-sm hover:bg-panel ${t === topic ? "bg-panel font-bold text-cyan" : "text-text"}`}
          >
            <span aria-hidden className="w-3 flex-none text-magenta">
              {t === topic ? "◆" : ""}
            </span>
            <span className={`min-w-0 whitespace-pre-wrap [overflow-wrap:anywhere] ${t === "" ? "italic" : ""}`}>{topicLabel(t)}</span>
          </button>
        </li>
      ))}
    </ul>
  );
}

/** Chooses the topic every page works on: picked from the server's list, or typed, as a new topic is not on it. */
function TopicPicker() {
  const { conn, topic, topicMissing, selectTopic } = useStratus();
  const [draft, setDraft] = useState(topic);
  useEffect(() => setDraft(topic), [conn?.id, topic]);
  const [listing, setListing] = useState(false);
  const problem = topicProblem(draft);

  return (
    <form
      aria-label="Topic"
      className="flex flex-wrap items-center gap-2"
      onSubmit={(e) => {
        e.preventDefault();
        if (!problem) selectTopic(draft);
      }}
    >
      <span aria-hidden className="text-xs font-bold text-cyan">
        TOPIC
      </span>
      <div className="w-44">
        <Input aria-label="Current topic" autoComplete="off" spellCheck={false} placeholder="default stream" value={draft} onChange={(e) => setDraft(e.target.value)} />
      </div>
      <Button type="submit" small disabled={draft === topic || !!problem}>
        SWITCH
      </Button>
      <Button small tone="ghost" aria-haspopup="dialog" onClick={() => setListing(true)}>
        LIST
      </Button>
      <Dialog open={listing} onClose={() => setListing(false)} title="TOPICS">
        <TopicList
          onPick={(next) => {
            setListing(false);
            setDraft(next);
            if (next !== topic) selectTopic(next);
          }}
        />
      </Dialog>
      {problem ? (
        <span role="alert" className="text-xs text-red">
          {problem}
        </span>
      ) : (
        topicMissing && <span className="text-xs text-amber">does not exist yet</span>
      )}
    </form>
  );
}

export function Header() {
  const path = usePathname();
  const { conn, status } = useStratus();
  const s = STATUS[status];

  return (
    <header className="flex flex-wrap items-center gap-4">
      <h1 className="sr-only">Stratus {NAV.find((n) => (n.href === "/" ? path === "/" : path.startsWith(n.href)))?.label.toLowerCase()}</h1>
      <nav aria-label="Sections" className="flex flex-wrap gap-1">
        {NAV.map((n) => {
          const active = n.href === "/" ? path === "/" : path.startsWith(n.href);
          return (
            <Link
              key={n.href}
              href={n.href}
              aria-current={active ? "page" : undefined}
              className={`inline-flex min-h-11 items-center px-3 text-cyan hover:text-magenta ${active ? "bg-magenta font-bold text-void hover:text-void" : ""}`}
            >
              {n.label}
            </Link>
          );
        })}
      </nav>
      <span aria-hidden className="h-px min-w-10 flex-1 bg-dim" />
      {path !== "/connections" && (
        <>
          <span role="status" className={`font-bold ${s.tone}`}>
            {s.text}
          </span>
          {conn && (
            <span className="text-violet">
              {conn.name} · {conn.address}
            </span>
          )}
          {conn && <TopicPicker />}
        </>
      )}
      <Logo />
    </header>
  );
}
