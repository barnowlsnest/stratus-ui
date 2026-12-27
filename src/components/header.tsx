"use client";

import Link from "next/link";
import { usePathname } from "next/navigation";
import { useEffect, useState } from "react";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/field";
import { Logo } from "@/components/ui/logo";
import { useStratus, type Status } from "@/components/stratus-provider";
import { topicProblem } from "@/lib/topic";

const NAV = [
  { href: "/connections", label: "CONNECTIONS" },
  { href: "/", label: "RECORDS" },
  { href: "/operations", label: "OPERATIONS" },
];

const STATUS: Record<Status, { text: string; tone: string }> = {
  online: { text: "▶ ONLINE", tone: "text-lime" },
  connecting: { text: "▷ CONNECTING", tone: "text-amber" },
  offline: { text: "▷ OFFLINE", tone: "text-red" },
  none: { text: "▷ NOT CONNECTED", tone: "text-violet" },
};

/** Chooses the topic every page works on. Stratus cannot list topics, so the name is typed. */
function TopicPicker() {
  const { conn, topic, topicMissing, selectTopic } = useStratus();
  const [draft, setDraft] = useState(topic);
  useEffect(() => setDraft(topic), [conn?.id, topic]);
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
