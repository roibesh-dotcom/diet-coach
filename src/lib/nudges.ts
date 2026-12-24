import type { Deps } from "./deps";
import { inQuietHours, mealLogged, toMinutes } from "./agreements";
import { costUsd } from "./coach/router";
import { isShabbat, localTime, type LocalTime } from "./time";
import type { Agreement, DayLog, UserRow } from "./types";

/**
 * Proactive messages (spec "איפיון: הודעות יזומות של המאמן"). Every unprompted message comes from an agreement
 * the person accepted (or an announced one-off they didn't object to). Runs every 5 minutes.
 *
 * Rules: at most 10 a day; none on Shabbat for people who keep it; none 22:00-08:00 unless the person asked
 * for that exact time; check-ins (if_no_meal, if_silent, announced) wait while the person wrote in the last 30 minutes
 * (they go out later in their window), but a reminder the person set for a time goes out on time;
 * one per run per person; after 3 unanswered messages and a day of silence, everything pauses.
 */

export const MAX_PER_DAY = 10;
export const UNANSWERED_LIMIT = 3;
const RECENTLY_ACTIVE_MS = 30 * 60_000;
/** How long after its time a check-in may still go out (cron gaps, the 30-minute rule). */
const WINDOW_MIN = 30;
const ONCE_WINDOW_MIN = 180;
/** if_silent check-ins go out between their time and this local hour. */
const SILENT_LAST_HOUR = 21;

const PAUSED_TEXT = {
  he: "לא שמעתי ממך כמה זמן, אז הורדתי את התזכורות בינתיים 🙂 כשתרצו לחזור, פשוט תכתבו לי.",
  en: "I haven't heard from you for a bit, so I've paused the reminders for now 🙂 Whenever you want to pick it up again, just write to me.",
};

function sameLocalDay(iso: string | null, t: LocalTime, tz: string) {
  return !!iso && localTime(new Date(iso), tz).day === t.day;
}

/**
 * A check-in ("haven't heard about lunch", "haven't heard from you") is pointless while the person is chatting, so it
 * waits. A reminder they asked for at a set time ("remind me in 10 minutes", "eating window opens at 12") does not.
 */
export function waitsForQuiet(a: Agreement): boolean {
  return a.kind === "if_no_meal" || a.kind === "if_silent" || a.consent === "announced";
}

/** Whether one agreement should go out now. Pure, so the timing rules are easy to test. */
export function isDue(a: Agreement, user: UserRow, log: DayLog, t: LocalTime, nowMs: number): boolean {
  if (a.status === "paused" && (!a.paused_until || t.day < a.paused_until)) return false;
  if (a.status !== "active" && a.status !== "paused") return false;
  if (sameLocalDay(a.last_sent_at, t, user.timezone)) return false;

  const start = toMinutes(a.time);
  const inWindow = (w: number) => t.minutes >= start && t.minutes < start + w;
  const onDay = !a.days.length || a.days.includes(t.weekday);
  // Quiet hours apply unless the person asked for a time inside them.
  if ((t.hour >= 22 || t.hour < 8) && !inQuietHours(a.time)) return false;

  switch (a.kind) {
    case "at_time":
      return onDay && inWindow(WINDOW_MIN);
    case "if_no_meal":
      return onDay && inWindow(WINDOW_MIN) && !mealLogged(log, a.meal);
    case "once":
      return a.date === t.day && inWindow(ONCE_WINDOW_MIN);
    case "if_silent": {
      if (!user.last_inbound_at || !a.silent_hours) return false;
      if (a.last_sent_at && a.last_sent_at > user.last_inbound_at) return false; // once per silence
      const silent = nowMs - Date.parse(user.last_inbound_at);
      if (silent < a.silent_hours * 3600_000 || silent > (a.silent_hours + 24) * 3600_000) return false;
      return t.minutes >= start && t.hour < SILENT_LAST_HOUR;
    }
  }
}

export async function runNudges(deps: Deps): Promise<{ sent: number; skipped: number; paused: number }> {
  const { store, hub } = deps;
  const nowDate = deps.now();
  const nowMs = nowDate.getTime();
  const subs = new Map((await hub.users()).map((s) => [s.user_id, s]));
  let sent = 0;
  let skipped = 0;
  let paused = 0;

  for (const user of await store.listUsers()) {
    const sub = subs.get(user.user_id);
    if (!sub || sub.status !== "active" || !user.onboarding_done || !user.reminders_enabled) { skipped++; continue; }
    const t = localTime(nowDate, user.timezone);
    if (isShabbat(t) && /yes|true|כן/i.test(user.profile.keeps_shabbat ?? "")) { skipped++; continue; }
    const recentlyActive = !!user.last_inbound_at && nowMs - Date.parse(user.last_inbound_at) < RECENTLY_ACTIVE_MS;

    const agreements = await store.listAgreements(user.user_id).catch((e) => {
      deps.log("agreements unavailable", String(e));
      return [];
    });
    for (const a of agreements) {
      // A one-off whose window passed without a send (app down, cron off) is over: drop it, don't send it late.
      if (a.kind === "once" && (a.status === "active" || a.status === "paused") && a.date
          && (a.date < t.day || (a.date === t.day && t.minutes >= toMinutes(a.time) + ONCE_WINDOW_MIN))) {
        await store.updateAgreement(a.id, { status: "done" });
        a.status = "done";
        continue;
      }
      if (a.status === "paused" && a.paused_until && t.day >= a.paused_until) {
        await store.updateAgreement(a.id, { status: "active", paused_until: null });
        a.status = "active";
        a.paused_until = null;
      }
    }
    if (!agreements.length) { skipped++; continue; }

    const log = await store.getDayLog(user.user_id, t.day);
    const due = agreements
      .filter((a) => !(recentlyActive && waitsForQuiet(a)))
      .filter((a) => isDue(a, user, log, t, nowMs)).sort((x, y) => toMinutes(x.time) - toMinutes(y.time));
    if (!due.length) { skipped++; continue; }
    if ((await store.countNudges(user.user_id, t.day)) >= MAX_PER_DAY) { skipped++; continue; }

    // Unanswered: several check-ins since the person last wrote, and a full day of silence.
    const lastSeen = user.last_inbound_at ?? user.created_at;
    if (nowMs - Date.parse(lastSeen) > 86_400_000 && (await store.countNudgesSince(user.user_id, lastSeen)) >= UNANSWERED_LIMIT) {
      await autoPause(deps, user, t, sub.window_open);
      paused++;
      continue;
    }

    const a = due[0];
    const slot = `a:${a.id}`;
    if (!(await store.claimNudge(user.user_id, t.day, slot))) { skipped++; continue; }

    // Inside the 24-hour window a cheap model writes the message; outside it, the hub sends the template.
    const text = sub.window_open ? await writeText(deps, user, a, log, t) : a.fallback_text;
    try {
      await sendWithTemplate(deps, user, a, text, `agreement:${a.id}:${t.day}`);
      await store.updateAgreement(a.id, { last_sent_at: nowDate.toISOString(), ...(a.kind === "once" ? { status: "done" as const } : {}) });
      await store.addTurns(user.user_id, [{ role: "assistant", content: sub.window_open ? text : `[reminder template] ${a.label}` }]);
      sent++;
    } catch (err) {
      const msg = String(err);
      if (/opted_out|disabled|user_not_found/.test(msg)) {
        await store.updateUser(user.user_id, { reminders_enabled: false });
      } else {
        await store.releaseNudge(user.user_id, t.day, slot); // try again next run
      }
      deps.log("proactive send failed", { user: user.user_id, agreement: a.id, err: msg });
    }
  }
  return { sent, skipped, paused };
}

/** Sends with the agreement's template as the fallback; until a new template is registered, uses meal_reminder. */
async function sendWithTemplate(deps: Deps, user: UserRow, a: Agreement, text: string, key: string) {
  const opts = { language: a.language, idempotencyKey: key };
  try {
    await deps.hub.sendText(user.user_id, text, { ...opts, fallback: { name: a.template, params: a.template_param ? [a.template_param] : [] } });
  } catch (err) {
    if (!/unknown_template/.test(String(err))) throw err;
    deps.log("template not registered, using meal_reminder", { template: a.template });
    await deps.hub.sendText(user.user_id, text, { ...opts, idempotencyKey: `${key}:mr`, fallback: { name: "meal_reminder", params: [a.template_param || a.label] } });
  }
}

async function writeText(deps: Deps, user: UserRow, a: Agreement, log: DayLog, t: LocalTime): Promise<string> {
  if (!deps.writer) return a.fallback_text;
  try {
    const recent = await deps.store.recentTurns(user.user_id, 4);
    const res = await deps.writer({ user, agreement: a, today: log, now: t, recent });
    await deps.store.addModelCall({
      user_id: user.user_id, tier: "haiku", model: res.model, effort: "low", reason: "proactive",
      input_tokens: res.usage?.input_tokens ?? 0, output_tokens: res.usage?.output_tokens ?? 0,
      cache_read_input_tokens: res.usage?.cache_read_input_tokens ?? 0, cache_creation_input_tokens: res.usage?.cache_creation_input_tokens ?? 0,
      cost_usd: res.usage ? costUsd(res.model, res.usage) : 0, stop_reason: "end_turn", superseded: false,
      needs_stronger_model: false, sensitive: false, off_topic: false, correction_kind: null, correction_note: null, corrects_call_id: null,
    }).catch((e) => deps.log("writer call log failed", String(e)));
    return res.text;
  } catch (err) {
    deps.log("writer failed, using the fixed text", { agreement: a.id, err: String(err) });
    return a.fallback_text;
  }
}

/** Stops all check-ins after repeated silence, and says so once if a free-text message is still allowed. */
async function autoPause(deps: Deps, user: UserRow, t: LocalTime, windowOpen: boolean) {
  const note = `Proactive check-ins were paused automatically on ${t.day} after ${UNANSWERED_LIMIT} unanswered messages. Offer to turn them back on if it fits.`;
  await deps.store.updateUser(user.user_id, { reminders_enabled: false, notes: [...user.notes, note].slice(-40) });
  if (!windowOpen) return;
  const text = PAUSED_TEXT[user.language];
  await deps.hub.sendText(user.user_id, text, { idempotencyKey: `autopause:${user.user_id}:${t.day}` })
    .then(() => deps.store.addTurns(user.user_id, [{ role: "assistant", content: text }]))
    .catch((e) => deps.log("auto-pause message failed", String(e)));
}
