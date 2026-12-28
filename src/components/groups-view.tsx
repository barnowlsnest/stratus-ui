"use client";

import { useEffect, useRef, useState } from "react";
import { api, isMissingTopic, post } from "@/lib/client/api";
import { groupProblem, topicLabel, topicQuery } from "@/lib/topic";
import type { GroupInfo, OpRequest } from "@/lib/types";
import { GroupReader, JoinForm, type Join } from "@/components/group-reader";
import { Actions, Desc, Result, Target, useCommand } from "@/components/op-forms";
import { useStratus } from "@/components/stratus-provider";
import { Button } from "@/components/ui/button";
import { Dialog } from "@/components/ui/dialog";
import { Field, Input } from "@/components/ui/field";
import { Panel } from "@/components/ui/panel";
import { Toggle } from "@/components/ui/toggle";

const COLUMNS: { label: string; title: string; value: (g: GroupInfo) => string | number }[] = [
  { label: "POSITION", title: "The last ID the group is done with, all before it included", value: (g) => `#${g.position}` },
  { label: "LAG", title: "Records after the position that are not acknowledged, held ones included", value: (g) => g.lag },
  { label: "HELD", title: "Records its consumers hold", value: (g) => g.held },
  { label: "DELAYED", title: "Records waiting out the delay of a nack", value: (g) => g.delayed },
  { label: "ACKED AHEAD", title: "Acknowledged records after the position, which waits for an earlier one", value: (g) => g.ackedAhead },
  { label: "MEMBERS", title: "Consumers connected now", value: (g) => g.members },
  { label: "REMOVED", title: "Records deleted before the group acknowledged them", value: (g) => g.removed },
];

interface FormProps {
  /** Called with what was done, after the server accepted it. */
  onDone: (done: string) => void;
  onCancel: () => void;
}

const send = (topic: string, op: OpRequest) => post<object>(`/api/ops${topicQuery(topic)}`, op);

function NewGroupForm({ onDone, onCancel, onJoin }: FormProps & { onJoin: (group: string) => void }) {
  const { topic } = useStratus();
  const [name, setName] = useState("");
  const [startId, setStartId] = useState("");
  const problem = name === "" ? null : groupProblem(name);
  const joining = useRef(false);
  const cmd = useCommand(
    () => send(topic, { op: "group-create", group: name, startId: startId.trim() }),
    () => {
      onDone(`group ${name} created`);
      if (joining.current) onJoin(name);
    },
  );
  const create = (join: boolean) => {
    joining.current = join;
    void cmd.exec();
  };

  return (
    <>
      <Desc>
        Create a consumer group on <Target topic={topic} />. The server creates one when a consumer joins, so the console joins and leaves again, which can take a few seconds.
      </Desc>
      <Field label="GROUP" hint={problem ? <span className="not-italic text-red">{problem}</span> : "used exactly as typed"}>
        <Input autoComplete="off" spellCheck={false} value={name} onChange={(e) => setName(e.target.value)} />
      </Field>
      <Field label="START ID" hint="the first record it gets; empty is the first in the topic">
        <Input inputMode="numeric" placeholder="first record" value={startId} onChange={(e) => setStartId(e.target.value)} className="max-w-52" />
      </Field>
      {cmd.error && <Result ok={false}>{cmd.error}</Result>}
      <Actions onCancel={onCancel}>
        <Button tone="cyan" disabled={cmd.busy || name === "" || !!problem} onClick={() => create(true)}>
          CREATE AND JOIN
        </Button>
        <Button tone="lime" disabled={cmd.busy || name === "" || !!problem} onClick={() => create(false)}>
          CREATE GROUP
        </Button>
      </Actions>
    </>
  );
}

function MoveGroupForm({ group, onDone, onCancel }: FormProps & { group: string }) {
  const { topic, info } = useStratus();
  const [nextId, setNextId] = useState("");
  const cmd = useCommand(() => send(topic, { op: "group-move", group, nextId }), () => onDone(`group ${group} moved, its next record is #${nextId.trim()}`));

  return (
    <>
      <Desc>
        Choose the next record this group of <Target topic={topic} /> gets: an earlier one to read records again, a later one to skip some. The server refuses it while the group has members.
      </Desc>
      <Field label="NEXT ID" hint={info && info.range.end > 0 ? `from ${info.range.start} to ${info.range.end + 1}, the ID the next record will get` : undefined}>
        <Input inputMode="numeric" value={nextId} onChange={(e) => setNextId(e.target.value)} className="max-w-52" />
      </Field>
      {cmd.error && <Result ok={false}>{cmd.error}</Result>}
      <Actions onCancel={onCancel}>
        <Button tone="amber" disabled={cmd.busy || nextId.trim() === ""} onClick={cmd.exec}>
          MOVE GROUP
        </Button>
      </Actions>
    </>
  );
}

function DeleteGroupForm({ group, onDone, onCancel }: FormProps & { group: string }) {
  const { topic } = useStratus();
  const cmd = useCommand(() => send(topic, { op: "group-delete", group }), () => onDone(`group ${group} deleted`));

  return (
    <>
      <Desc>
        Delete this group of <Target topic={topic} />. The records stay, but the server forgets which ones the group has processed. This cannot be undone. The server refuses it while the group has members.
      </Desc>
      {cmd.error && <Result ok={false}>{cmd.error}</Result>}
      <Actions onCancel={onCancel}>
        <Button tone="red" disabled={cmd.busy} onClick={cmd.exec}>
          DELETE GROUP
        </Button>
      </Actions>
    </>
  );
}

type Open = { form: "new" } | { form: "move" | "delete" | "join"; group: string };

/** Starts over when the server or the topic changes: a group belongs to one topic. */
export function GroupsView() {
  const { conn, topic } = useStratus();
  return <TopicGroups key={`${conn?.id ?? ""}|${topic}`} />;
}

function TopicGroups() {
  const { conn, topic, topicMissing, status, error: offline, syncedAt, autoRefresh, setAutoRefresh } = useStratus();
  const [groups, setGroups] = useState<GroupInfo[] | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [open, setOpen] = useState<Open | null>(null);
  const [done, setDone] = useState<string | null>(null);
  // `session` tells two reads of one group apart, so joining again starts over.
  const [reading, setReading] = useState<{ join: Join; session: number; ended: boolean } | null>(null);

  // Follows the stream info, which the provider reloads on its timer and after every command.
  useEffect(() => {
    if (syncedAt === null) return;
    let latest = true;
    api<{ groups: GroupInfo[] }>(`/api/groups${topicQuery(topic)}`).then(
      (res) => {
        if (!latest) return;
        setGroups(res.groups);
        setError(null);
      },
      (e: unknown) => {
        if (!latest || isMissingTopic(e)) return;
        setGroups(null);
        setError(e instanceof Error ? e.message : String(e));
      },
    );
    return () => {
      latest = false;
    };
  }, [syncedAt, topic]);

  const close = () => setOpen(null);
  const start = (next: Open) => {
    setDone(null);
    setOpen(next);
  };
  const finish = (what: string) => {
    setOpen(null);
    setDone(what);
  };
  const failure = status === "offline" ? offline : error;

  return (
    <main className="flex flex-1 flex-col items-stretch gap-4">
      <Panel
        title="GROUPS"
        border="magenta"
        titleTone="cyan"
        className="flex w-full flex-col gap-2"
        meta={<span className="min-w-0 text-violet [overflow-wrap:anywhere]">{topicLabel(topic)}</span>}
        actions={
          <>
            <Toggle label="AUTO-REFRESH" on={autoRefresh} onChange={setAutoRefresh} />
            <Button small tone="lime" aria-haspopup="dialog" disabled={!groups || topicMissing} onClick={() => start({ form: "new" })}>
              NEW GROUP
            </Button>
          </>
        }
      >
        {failure && <Result ok={false}>{failure}</Result>}
        {done && <Result ok>{done}</Result>}
        {topicMissing ? (
          <p className="m-0 px-2 text-violet">this topic does not exist yet; append a record to create it</p>
        ) : groups?.length === 0 ? (
          <p className="m-0 px-2 text-violet">no consumer groups on this topic yet</p>
        ) : groups ? (
          <div className="overflow-x-auto">
            <table className="w-full border-collapse text-[13px]">
              <thead>
                <tr className="text-xs text-cyan">
                  <th scope="col" className="px-2 py-2 text-left">
                    GROUP
                  </th>
                  {COLUMNS.map((c) => (
                    <th key={c.label} scope="col" title={c.title} className="whitespace-nowrap px-2 py-2 text-right">
                      {c.label}
                    </th>
                  ))}
                  <th scope="col">
                    <span className="sr-only">Actions</span>
                  </th>
                </tr>
              </thead>
              <tbody>
                {groups.map((g) => (
                  <tr key={g.name} className="border-t border-dim">
                    <th scope="row" className="min-w-40 whitespace-pre-wrap px-2 text-left font-bold text-magenta [overflow-wrap:anywhere]">
                      {g.name}
                    </th>
                    {COLUMNS.map((c) => (
                      <td key={c.label} className="whitespace-nowrap px-2 text-right">
                        {c.value(g)}
                      </td>
                    ))}
                    <td className="px-2 py-1">
                      <div className="flex justify-end gap-2">
                        <Button small tone="lime" aria-haspopup="dialog" aria-label={`JOIN ${g.name}`} disabled={!!reading && !reading.ended} onClick={() => start({ form: "join", group: g.name })}>
                          JOIN
                        </Button>
                        <Button small tone="cyan" aria-haspopup="dialog" aria-label={`MOVE ${g.name}`} onClick={() => start({ form: "move", group: g.name })}>
                          MOVE
                        </Button>
                        <Button small tone="redOutline" aria-haspopup="dialog" aria-label={`DELETE ${g.name}`} onClick={() => start({ form: "delete", group: g.name })}>
                          DELETE
                        </Button>
                      </div>
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        ) : (
          !failure && <p className="m-0 px-2 text-violet">loading</p>
        )}
      </Panel>

      {reading && conn && (
        <GroupReader
          key={reading.session}
          join={reading.join}
          connId={conn.id}
          topic={topic}
          onEnded={() => setReading((r) => r && { ...r, ended: true })}
          onLeave={() => setReading(null)}
        />
      )}

      <Dialog open={open?.form === "join"} onClose={close} title={`JOIN ${open?.form === "join" ? open.group : ""}`} tone="lime">
        {open?.form === "join" && (
          <JoinForm
            group={open.group}
            onCancel={close}
            onJoin={(join) => {
              close();
              setReading((r) => ({ join, session: (r?.session ?? 0) + 1, ended: false }));
            }}
          />
        )}
      </Dialog>
      <Dialog open={open?.form === "new"} onClose={close} title="NEW GROUP" tone="lime">
        <NewGroupForm onCancel={close} onDone={finish} onJoin={(group) => setOpen({ form: "join", group })} />
      </Dialog>
      <Dialog open={open?.form === "move"} onClose={close} title={`MOVE ${open?.form === "move" ? open.group : ""}`} tone="amber">
        {open?.form === "move" && <MoveGroupForm group={open.group} onCancel={close} onDone={finish} />}
      </Dialog>
      <Dialog open={open?.form === "delete"} onClose={close} title={`DELETE ${open?.form === "delete" ? open.group : ""}`} tone="red">
        {open?.form === "delete" && <DeleteGroupForm group={open.group} onCancel={close} onDone={finish} />}
      </Dialog>
    </main>
  );
}
