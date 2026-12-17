/** Local-time helpers. Everyone is in Israel for now, but the zone comes from the person's row. */

export interface LocalTime {
  day: string; // YYYY-MM-DD
  weekday: number; // 0 = Sunday ... 6 = Saturday
  hour: number;
  minute: number;
  minutes: number; // minutes since local midnight
  label: string; // e.g. "Friday 2026-12-11 14:05"
}

const WEEKDAYS = ["Sunday", "Monday", "Tuesday", "Wednesday", "Thursday", "Friday", "Saturday"];

export function localTime(now: Date, timeZone = "Asia/Jerusalem"): LocalTime {
  const parts = Object.fromEntries(
    new Intl.DateTimeFormat("en-US", {
      timeZone, year: "numeric", month: "2-digit", day: "2-digit", hour: "2-digit", minute: "2-digit", weekday: "short", hourCycle: "h23",
    }).formatToParts(now).map((p) => [p.type, p.value]),
  );
  const weekday = ["Sun", "Mon", "Tue", "Wed", "Thu", "Fri", "Sat"].indexOf(parts.weekday);
  const hour = Number(parts.hour) % 24;
  const minute = Number(parts.minute);
  const day = `${parts.year}-${parts.month}-${parts.day}`;
  return {
    day, weekday, hour, minute, minutes: hour * 60 + minute,
    label: `${WEEKDAYS[weekday]} ${day} ${parts.hour}:${parts.minute}`,
  };
}

/** The local date `n` days before `day` (YYYY-MM-DD). */
export function daysBefore(day: string, n: number): string {
  const d = new Date(day + "T12:00:00Z");
  d.setUTCDate(d.getUTCDate() - n);
  return d.toISOString().slice(0, 10);
}

/**
 * Shabbat, roughly: Friday from 16:00 to Saturday 20:00 local time. Close enough for not sending
 * reminders; exact candle-lighting times vary through the year.
 */
export function isShabbat(t: LocalTime): boolean {
  return (t.weekday === 5 && t.hour >= 16) || (t.weekday === 6 && t.hour < 20);
}

/** No unprompted messages between 22:00 and 08:00. */
export function isQuietHours(t: LocalTime): boolean {
  return t.hour >= 22 || t.hour < 8;
}
