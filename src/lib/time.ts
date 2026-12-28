// Times, as typed in the browser and as sent to the route handlers.

/** What `parseTime` accepts; the same formats as `stratuscli find`, plus seconds. */
export const TIME_FORMATS = "1h, 09:00, 2026-01-02, 2026-01-02 09:00 or 2026-01-02T09:00:00Z";

const UNIT_MS = { h: 3_600_000, m: 60_000, s: 1000 };
const AGO = /^(?:\d+[hms])+$/;
const LOCAL = /^(?:(\d{4})-(\d{2})-(\d{2}))?(?:(?:^| )(\d{2}):(\d{2})(?::(\d{2})(?:\.(\d{1,3}))?)?)?$/;
const INSTANT = /^(\d{4})-(\d{2})-(\d{2})T(\d{2}):(\d{2}):(\d{2})(?:\.\d{1,9})?(?:Z|[+-]\d{2}:\d{2})$/;

/** `Date` turns February 31 into March 3; a typed date like that is a mistake. */
const isDay = (year: number, month: number, day: number) => month >= 1 && month <= 12 && day >= 1 && day <= new Date(Date.UTC(year, month, 0)).getUTCDate();

/** An RFC 3339 time with its own time zone, down to the millisecond, or null. */
export function parseInstant(raw: string): Date | null {
  const m = INSTANT.exec(raw);
  if (!m || !isDay(Number(m[1]), Number(m[2]), Number(m[3]))) return null;
  const at = new Date(raw);
  return Number.isNaN(at.getTime()) ? null : at;
}

/** A time typed by the user, or null: that long before `now`, or a time in this computer's time zone unless it names its own. */
export function parseTime(raw: string, now: Date): Date | null {
  const text = raw.trim();
  if (text === "") return null;

  if (AGO.test(text)) {
    let ago = 0;
    for (const [, n, unit] of text.matchAll(/(\d+)([hms])/g)) ago += Number(n) * UNIT_MS[unit as keyof typeof UNIT_MS];
    const at = new Date(now.getTime() - ago);
    return Number.isNaN(at.getTime()) ? null : at;
  }

  const m = LOCAL.exec(text);
  if (!m) return parseInstant(text);
  const [year, month, day] = m[1] ? [Number(m[1]), Number(m[2]), Number(m[3])] : [now.getFullYear(), now.getMonth() + 1, now.getDate()];
  const [hour, minute, second] = [Number(m[4] ?? 0), Number(m[5] ?? 0), Number(m[6] ?? 0)];
  if (!isDay(year, month, day) || hour > 23 || minute > 59 || second > 59) return null;
  return new Date(year, month - 1, day, hour, minute, second, Number((m[7] ?? "").padEnd(3, "0")));
}

/** "30s", "5m", "1h", "500ms" or, as seconds, "30" in milliseconds; null when it is none of them. */
export function parseDuration(raw: string): number | null {
  const m = /^(\d+)\s*(ms|s|m|h)?$/i.exec(raw.trim());
  if (!m) return null;
  const ms = Number(m[1]) * { ms: 1, s: 1_000, m: 60_000, h: 3_600_000 }[(m[2] ?? "s").toLowerCase() as "ms" | "s" | "m" | "h"];
  return Number.isSafeInteger(ms) ? ms : null;
}
