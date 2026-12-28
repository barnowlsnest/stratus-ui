// Topic and group names, checked the same way by the route handlers and the browser.

/** The server's own limit for both, in UTF-8 bytes. */
const MAX_NAME_BYTES = 127;

const tooLong = (name: string) => new TextEncoder().encode(name).length > MAX_NAME_BYTES;

/** Why a topic name cannot be used, or null. The empty name is the default stream. */
export function topicProblem(topic: string): string | null {
  return tooLong(topic) ? `A topic name is at most ${MAX_NAME_BYTES} bytes` : null;
}

/** Why a consumer group name cannot be used, or null. */
export function groupProblem(group: string): string | null {
  if (group === "") return "A group needs a name";
  return tooLong(group) ? `A group name is at most ${MAX_NAME_BYTES} bytes` : null;
}

/** The query that names a topic, to append to a URL with no other parameters; empty for the default stream. */
export const topicQuery = (topic: string): string => (topic === "" ? "" : `?topic=${encodeURIComponent(topic)}`);

export const topicLabel = (topic: string): string => topic || "default stream";
