// Topic names, checked the same way by the route handlers and the browser.

/** The server's own limit, in UTF-8 bytes. */
const MAX_TOPIC_BYTES = 127;

/** Why a topic name cannot be used, or null. The empty name is the default stream. */
export function topicProblem(topic: string): string | null {
  return new TextEncoder().encode(topic).length > MAX_TOPIC_BYTES ? `A topic name is at most ${MAX_TOPIC_BYTES} bytes` : null;
}

/** The query that names a topic, to append to a URL with no other parameters; empty for the default stream. */
export const topicQuery = (topic: string): string => (topic === "" ? "" : `?topic=${encodeURIComponent(topic)}`);

export const topicLabel = (topic: string): string => topic || "default stream";
