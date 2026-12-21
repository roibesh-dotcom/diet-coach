/**
 * Agreements: the only source of unprompted messages (spec "איפיון: הודעות יזומות של המאמן", approved by Roi
 * 2026-12-21). The coach creates and changes them in conversation; this file checks every change before it is
 * stored, so a model mistake can't create a message the person didn't agree to.
 */
import type { Deps } from "./deps";
import type { AgreementChange } from "./coach/schema";
import { AGREEMENT_KINDS, AGREEMENT_MEALS, AGREEMENT_TEMPLATES } from "./coach/schema";
import type { NewAgreement } from "./store";
import { daysBefore, type LocalTime } from "./time";
import type { Agreement, AgreementTemplate, DayLog, UserRow } from "./types";

export const MAX_ACTIVE = 6;
/** An announced (opt-out) check-in is a one-off, at most this many days ahead. */
export const ANNOUNCED_MAX_DAYS_AHEAD = 2;
export const ANNOUNCED_PER_DAY = 1;
export const DEFAULT_SILENT_HOURS = 48;

const TIME_RE = /^([01]\d|2[0-3]):[0-5]\d$/;
const DATE_RE = /^\d{4}-\d{2}-\d{2}$/;

export function toMinutes(hhmm: string): number {
  const [h, m] = hhmm.split(":").map(Number);
  return h * 60 + m;
}

/** Accepts "9:30" as well as "09:30". */
function normTime(v: string | null | undefined): string | null {
  if (!v) return null;
  const m = /^(\d{1,2}):(\d{2})$/.exec(v.trim());
  if (!m) return null;
  const t = `${m[1].padStart(2, "0")}:${m[2]}`;
  return TIME_RE.test(t) ? t : null;
}

/** Whether a local "HH:MM" falls in the 22:00-08:00 quiet hours. */
export function inQuietHours(hhmm: string): boolean {
  const hour = Math.floor(toMinutes(hhmm) / 60);
  return hour >= 22 || hour < 8;
}

const oneLine = (s: string | null | undefined, max: number) => (s ?? "").replace(/\s+/g, " ").trim().slice(0, max);

/** True when the profile records any eating-disorder history. "no" / "none" / "לא" count as no. */
export function hasEatingDisorderHistory(user: UserRow): boolean {
  const v = (user.profile.eating_disorder_history ?? "").trim();
  if (!v || /^(no|none|never|לא|אין)\b/i.test(v)) return false;
  return true;
}

function defaultTemplate(kind: Agreement["kind"]): AgreementTemplate {
  return kind === "if_no_meal" ? "meal_checkin" : "agreed_reminder";
}

/** Checks and stores the coach's agreement changes. Returns a note for each change that was refused. */
export async function applyAgreementChanges(
  deps: Deps, user: UserRow, changes: AgreementChange[], now: LocalTime,
): Promise<string[]> {
  if (!changes.length) return [];
  const refused: string[] = [];
  let current = await deps.store.listAgreements(user.user_id);

  for (const c of changes) {
    if (c.action === "create") {
      const built = await buildNew(deps, user, c, now, current);
      if (typeof built === "string") { refused.push(built); continue; }
      current = [...current, await deps.store.addAgreement(built)];
      continue;
    }
    const target = current.find((a) => a.id === c.id);
    if (!target) { refused.push(`${c.action}: no agreement #${c.id}`); continue; }
    if (c.action === "cancel") {
      await deps.store.updateAgreement(target.id, { status: "cancelled" });
      current = current.filter((a) => a.id !== target.id);
    } else if (c.action === "pause") {
      const days = c.pause_days && c.pause_days > 0 ? Math.min(c.pause_days, 90) : null;
      await deps.store.updateAgreement(target.id, { status: "paused", paused_until: days ? daysBefore(now.day, -days) : null });
    } else if (c.action === "resume") {
      await deps.store.updateAgreement(target.id, { status: "active", paused_until: null });
    } else if (c.action === "update") {
      const patch: Parameters<Deps["store"]["updateAgreement"]>[1] = {};
      const time = normTime(c.time);
      if (c.time && !time) { refused.push(`update #${target.id}: bad time ${c.time}`); continue; }
      if (time) patch.time = time;
      if (c.days) patch.days = cleanDays(c.days);
      if (c.date && DATE_RE.test(c.date)) patch.date = c.date;
      if (c.meal && (AGREEMENT_MEALS as readonly string[]).includes(c.meal)) patch.meal = c.meal;
      if (c.silent_hours) patch.silent_hours = clampSilent(c.silent_hours);
      if (c.label?.trim()) patch.label = oneLine(c.label, 80);
      if (c.purpose?.trim()) patch.purpose = oneLine(c.purpose, 300);
      if (c.fallback_text?.trim()) patch.fallback_text = c.fallback_text.trim().slice(0, 600);
      if (c.template && (AGREEMENT_TEMPLATES as readonly string[]).includes(c.template)) patch.template = c.template;
      if (c.template_param != null) patch.template_param = oneLine(c.template_param, 60);
      if (target.consent === "announced" && patch.time && inQuietHours(patch.time)) {
        refused.push(`update #${target.id}: announced check-in in quiet hours`);
        continue;
      }
      await deps.store.updateAgreement(target.id, patch);
    }
  }
  if (refused.length) deps.log("agreement changes refused", { user: user.user_id, refused });
  return refused;
}

function cleanDays(days: number[]): number[] {
  return [...new Set(days.filter((d) => Number.isInteger(d) && d >= 0 && d <= 6))].sort();
}

function clampSilent(h: number): number {
  return Math.max(24, Math.min(168, Math.round(h)));
}

async function buildNew(
  deps: Deps, user: UserRow, c: AgreementChange, now: LocalTime, current: Agreement[],
): Promise<NewAgreement | string> {
  const kind = c.kind;
  if (!kind || !(AGREEMENT_KINDS as readonly string[]).includes(kind)) return "create: missing kind";
  const consent = c.consent ?? "explicit";
  if (current.filter((a) => a.status === "active").length >= MAX_ACTIVE) return `create: already ${MAX_ACTIVE} active`;

  const time = normTime(c.time) ?? (kind === "if_silent" ? "10:00" : null);
  if (!time) return `create ${kind}: bad time ${c.time}`;
  const label = oneLine(c.label, 80);
  const fallback = (c.fallback_text ?? "").trim().slice(0, 600);
  if (!label || !fallback) return `create ${kind}: missing label or fallback_text`;

  let date: string | null = null;
  if (kind === "once") {
    if (!c.date || !DATE_RE.test(c.date) || c.date < now.day) return `create once: bad date ${c.date}`;
    if (c.date === now.day && toMinutes(time) <= now.minutes) return "create once: time already passed";
    date = c.date;
  }

  if (consent === "announced") {
    // Announced = opt-out. Only a near one-off tied to what the person just said; never recurring, never at night.
    if (kind !== "once") return "create: announced check-ins must be one-off";
    if (date! > daysBefore(now.day, -ANNOUNCED_MAX_DAYS_AHEAD)) return "create: announced check-in too far ahead";
    if (inQuietHours(time)) return "create: announced check-in in quiet hours";
    const since = new Date(deps.now().getTime() - 86_400_000).toISOString();
    const recent = await deps.store.agreementsCreatedSince(user.user_id, since);
    if (recent.filter((a) => a.consent === "announced").length >= ANNOUNCED_PER_DAY) return "create: one announced check-in a day";
  }

  const meal = kind === "if_no_meal"
    ? (c.meal && (AGREEMENT_MEALS as readonly string[]).includes(c.meal) ? c.meal : "any")
    : null;
  if (kind === "if_no_meal" && hasEatingDisorderHistory(user)) return "create if_no_meal: eating-disorder history";

  const template = c.template && (AGREEMENT_TEMPLATES as readonly string[]).includes(c.template) ? c.template : defaultTemplate(kind);
  return {
    user_id: user.user_id,
    kind,
    consent,
    time,
    days: kind === "once" ? [] : cleanDays(c.days ?? []),
    date,
    meal,
    silent_hours: kind === "if_silent" ? clampSilent(c.silent_hours ?? DEFAULT_SILENT_HOURS) : null,
    label,
    purpose: oneLine(c.purpose, 300) || label,
    fallback_text: fallback,
    language: /[֐-׿]/.test(fallback) ? "he" : "en",
    template,
    template_param: template === "weigh_in_reminder" ? "" : oneLine(c.template_param, 60) || label,
  };
}

const DAY_NAMES = ["Sun", "Mon", "Tue", "Wed", "Thu", "Fri", "Sat"];

/** One line per agreement, for the coach's per-turn context. */
export function describeAgreements(list: Agreement[]): string {
  if (!list.length) return "Agreements: none. The app sends no proactive messages to this person.";
  const lines = list.map((a) => {
    const when =
      a.kind === "once" ? `once on ${a.date} at ${a.time}`
      : a.kind === "if_silent" ? `if silent ${a.silent_hours}h, from ${a.time}`
      : `${a.kind === "if_no_meal" ? `if no ${a.meal} logged by` : "at"} ${a.time} ${a.days.length ? a.days.map((d) => DAY_NAMES[d]).join(",") : "every day"}`;
    const state = a.status === "paused" ? `paused${a.paused_until ? ` until ${a.paused_until}` : ""}` : "active";
    return `#${a.id} ${when}: "${a.label}" (${a.consent}, ${state})`;
  });
  return `Agreements (the only proactive messages the app sends):\n${lines.join("\n")}`;
}

/** Whether a meal of this type (or any meal) is in today's log. */
export function mealLogged(log: DayLog, meal: Agreement["meal"]): boolean {
  if (!meal || meal === "any") return log.meals.length > 0;
  return log.meals.some((m) => m.meal === meal);
}
