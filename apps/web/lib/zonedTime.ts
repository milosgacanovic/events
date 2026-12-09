/**
 * Wall-clock <-> UTC conversion in an IANA timezone, using Intl only.
 *
 * Event forms show and accept times in the event's own timezone (not the
 * browser's), so a "18:00 UTC" event reads 18:00 whatever the editor's zone.
 */

const LOCAL_RE = /^(\d{4})-(\d{2})-(\d{2})T(\d{2}):(\d{2})(?::(\d{2}))?/;

const formatterCache = new Map<string, Intl.DateTimeFormat>();

function wallFormatter(timeZone: string): Intl.DateTimeFormat {
  let fmt = formatterCache.get(timeZone);
  if (!fmt) {
    fmt = new Intl.DateTimeFormat("en-US", {
      timeZone,
      hourCycle: "h23",
      year: "numeric",
      month: "2-digit",
      day: "2-digit",
      hour: "2-digit",
      minute: "2-digit",
      second: "2-digit",
    });
    formatterCache.set(timeZone, fmt);
  }
  return fmt;
}

/** Wall clock of `instantMs` in `timeZone`, expressed as if it were UTC ms. */
function wallAsUtcMs(instantMs: number, timeZone: string): number {
  const parts: Record<string, number> = {};
  for (const p of wallFormatter(timeZone).formatToParts(new Date(instantMs))) {
    if (p.type !== "literal") parts[p.type] = Number(p.value);
  }
  return Date.UTC(parts.year, parts.month - 1, parts.day, parts.hour % 24, parts.minute, parts.second);
}

/** Offset of `timeZone` from UTC at the given instant, in ms (east positive). */
function offsetMs(instantMs: number, timeZone: string): number {
  return wallAsUtcMs(instantMs, timeZone) - instantMs;
}

export function isValidTimeZone(timeZone: string | null | undefined): timeZone is string {
  if (!timeZone) return false;
  try {
    new Intl.DateTimeFormat("en-US", { timeZone });
    return true;
  } catch {
    return false;
  }
}

/**
 * Interpret a local date-time ("2027-04-15T18:00[:00]") as wall-clock time in
 * `timeZone` and return the UTC instant. Two passes so times next to a DST
 * change use the offset in force at that wall time. A time skipped by a
 * spring-forward gap resolves to the instant just after the gap.
 */
export function zonedLocalToUtc(localISO: string, timeZone: string): Date {
  const m = localISO.match(LOCAL_RE);
  if (!m || !isValidTimeZone(timeZone)) return new Date(localISO);
  const [, y, mo, d, h, mi, s] = m;
  const wall = Date.UTC(+y, +mo - 1, +d, +h, +mi, +(s ?? "0"));
  const first = wall - offsetMs(wall, timeZone);
  const second = wall - offsetMs(first, timeZone);
  if (second === first) return new Date(first);
  // Offsets disagree: either the wall time is in a gap (neither candidate maps
  // back to it) or the candidates straddle the change. Prefer one that maps back.
  if (wallAsUtcMs(second, timeZone) === wall) return new Date(second);
  if (wallAsUtcMs(first, timeZone) === wall) return new Date(first);
  return new Date(Math.max(first, second));
}

/** UTC instant -> "YYYY-MM-DDTHH:mm" wall clock in `timeZone` (datetime-local format). */
export function utcToZonedLocal(value: string | Date, timeZone: string): string {
  const instant = value instanceof Date ? value.getTime() : Date.parse(value);
  if (Number.isNaN(instant)) return "";
  const zone = isValidTimeZone(timeZone) ? timeZone : "UTC";
  return new Date(wallAsUtcMs(instant, zone)).toISOString().slice(0, 16);
}

/**
 * True when a wall-clock time in `timeZone` is before `now`. Both sides are
 * compared as instants, so the browser's own zone plays no part.
 */
export function isZonedLocalInPast(localISO: string, timeZone: string, now: Date = new Date()): boolean {
  if (!localISO) return false;
  const instant = zonedLocalToUtc(localISO, timeZone);
  if (Number.isNaN(instant.getTime())) return false;
  return instant.getTime() < now.getTime();
}
