// Types shared by the Next.js server (route handlers) and the browser.

export type Transport = "plaintext" | "tls" | "tls-ca";

export const TRANSPORTS: { value: Transport; label: string }[] = [
  { value: "plaintext", label: "plaintext (insecure)" },
  { value: "tls", label: "tls (system roots)" },
  { value: "tls-ca", label: "tls (custom ca file)" },
];

/** A saved server, as the browser sees it: the token never leaves the server. */
export interface ConnectionView {
  id: string;
  name: string;
  address: string;
  transport: Transport;
  caFile?: string;
  hasToken: boolean;
}

export interface StreamRange {
  start: number;
  end: number;
}

export interface StreamInfo {
  range: StreamRange;
  cached: number;
  disk: number;
  /** The most records the server returns for one range read; 0 when it does not say (before v1.9.1). */
  maxRange: number;
}

/** One record; `data` is the raw payload, base64 encoded. */
export interface StreamRecord {
  id: number;
  data: string;
}

/** A record found by time. */
export interface TimedRecord extends StreamRecord {
  /** The server's time when it wrote the record, as RFC 3339 in UTC, down to the millisecond. */
  writtenAt: string;
}

export interface TimePage {
  records: TimedRecord[];
  /** Asks for the next page, with the same start, end and topic; absent on the last one. */
  nextToken?: string;
}

export interface AddResult {
  added: StreamRange;
  stream: StreamRange;
  duplicates: number;
}

export interface DeleteResult {
  deleted: StreamRange;
  stream: StreamRange;
}

/** A consumer group of a topic, as the server describes it. */
export interface GroupInfo {
  name: string;
  /** The last ID the group is done with, all before it included. */
  position: number;
  /** Records after `position` that are not acked, held ones included. */
  lag: number;
  held: number;
  delayed: number;
  ackedAhead: number;
  members: number;
  /** Records deleted from the topic before the group acked them. */
  removed: number;
}

export interface ApiError {
  error: string;
  code?: string;
}

export type OpRequest =
  | { op: "append"; dedupKey: string; data: string }
  | { op: "delete"; endId: string }
  | { op: "reconcile" }
  /** An empty `startId` is the topic's first record. */
  | { op: "group-create"; group: string; startId: string }
  | { op: "group-move"; group: string; nextId: string }
  | { op: "group-delete"; group: string }
  | { op: "group-ack"; group: string; ids: string[] }
  | { op: "group-nack"; group: string; ids: string[]; delayMs: number };
