import type { Deps } from "./deps";
import { isQuietHours, isShabbat, localTime, type LocalTime } from "./time";
import type { DayLog, UserRow } from "./types";

/**
 * Unprompted messages (design doc, "Daily coaching loop" and "Timing rules"):
 * quiet 22:00-08:00, no Shabbat messages for people who keep it, at most 3 a day,
 * nothing if the person wrote in the last 90 minutes. Run every 15 minutes.
 */

export const MAX_PER_DAY = 3;
const RECENTLY_ACTIVE_MS = 90 * 60_000;

type Slot = "morning" | "evening" | "night" | "missyou";
type G = "female" | "male" | "other" | null;

interface SlotRule {
  slot: Slot;
  from: number; // local minutes since midnight
  to: number;
  due: (log: DayLog, user: UserRow, nowMs: number) => boolean;
  text: (lang: "he" | "en", g: G, name: string | null) => string;
  templateParam: { he: string; en: string };
}

const hasMeal = (log: DayLog, meal: string) => log.meals.some((m) => m.meal === meal);
const hi = (name: string | null, lang: "he" | "en") => (name ? (lang === "he" ? ` ${name}` : ` ${name}`) : "");
const he = (g: G, f: string, m: string, n: string) => (g === "female" ? f : g === "male" ? m : n);

export const SLOTS: SlotRule[] = [
  {
    slot: "morning", from: 9 * 60 + 30, to: 11 * 60,
    due: (log) => log.meals.length === 0,
    text: (lang, g, name) => lang === "he"
      ? `בוקר טוב${hi(name, lang)} ☀️ מתחילים את היום עם כוס מים? ${he(g, "ספרי", "ספר", "ספרו")} לי מה בארוחת הבוקר 💪🏽`
      : `Good morning${hi(name, lang)} ☀️ Start the day with a glass of water? Tell me what's for breakfast 💪🏽`,
    templateParam: { he: "ארוחת הבוקר", en: "breakfast" },
  },
  {
    slot: "evening", from: 17 * 60 + 30, to: 19 * 60,
    due: (log) => log.meals.length < 2,
    text: (lang, g, name) => lang === "he"
      ? `היי${hi(name, lang)}, מה מצבנו היום? 🙂 ${he(g, "עדכני", "עדכן", "עדכנו")} אותי מה אכלת ואיך עם המים 💧`
      : `Hey${hi(name, lang)}, how's our day going? 🙂 Tell me what you've eaten and how the water's going 💧`,
    templateParam: { he: "הארוחות של היום", en: "meals today" },
  },
  {
    slot: "night", from: 20 * 60 + 45, to: 21 * 60 + 30,
    due: (log) => log.meals.length > 0 && !hasMeal(log, "dinner"),
    text: (lang, g) => lang === "he"
      ? `איך הייתה ארוחת הערב? ${he(g, "שלחי", "שלח", "שלחו")} לי ונסגור את היום יחד ♥`
      : `How was dinner? Send it over and we'll wrap up the day together ♥`,
    templateParam: { he: "ארוחת הערב", en: "dinner" },
  },
  {
    slot: "missyou", from: 10 * 60, to: 12 * 60,
    due: (_log, user, nowMs) => {
      if (!user.last_inbound_at) return false;
      const silent = nowMs - Date.parse(user.last_inbound_at);
      return silent > 48 * 3600_000 && silent < 72 * 3600_000;
    },
    text: (lang, g, name) => lang === "he"
      ? `${name ? name + ", " : ""}התגעגעתי 🤗 הכל בסדר? לא משנה מה היה ביומיים האחרונים, ממשיכים מכאן. מה אכלת היום?`
      : `${name ? name + ", " : ""}I missed you 🤗 All good? Whatever happened the last two days, we pick it up from here. What have you eaten today?`,
    templateParam: { he: "הארוחות של היום", en: "meals today" },
  },
];

export function dueSlot(user: UserRow, log: DayLog, t: LocalTime, nowMs: number): SlotRule | null {
  if (!user.onboarding_done || !user.reminders_enabled) return null;
  if (isQuietHours(t)) return null;
  if (isShabbat(t) && /yes|true|כן/i.test(user.profile.keeps_shabbat ?? "")) return null;
  if (user.last_inbound_at && nowMs - Date.parse(user.last_inbound_at) < RECENTLY_ACTIVE_MS) return null;
  return SLOTS.find((s) => t.minutes >= s.from && t.minutes < s.to && s.due(log, user, nowMs)) ?? null;
}

export async function runNudges(deps: Deps): Promise<{ sent: number; skipped: number }> {
  const { store, hub } = deps;
  const nowDate = deps.now();
  const subs = new Map((await hub.users()).map((s) => [s.user_id, s]));
  let sent = 0;
  let skipped = 0;

  for (const user of await store.listUsers()) {
    const sub = subs.get(user.user_id);
    if (!sub || sub.status !== "active") { skipped++; continue; }
    const t = localTime(nowDate, user.timezone);
    const log = await store.getDayLog(user.user_id, t.day);
    const rule = dueSlot(user, log, t, nowDate.getTime());
    if (!rule) { skipped++; continue; }
    if ((await store.countNudges(user.user_id, t.day)) >= MAX_PER_DAY) { skipped++; continue; }
    if (!(await store.claimNudge(user.user_id, t.day, rule.slot))) { skipped++; continue; }

    const lang = user.language;
    try {
      await hub.sendText(user.user_id, rule.text(lang, user.gender, user.name), {
        fallback: { name: "meal_reminder", params: [rule.templateParam[lang]] },
        language: lang,
        idempotencyKey: `nudge:${user.user_id}:${t.day}:${rule.slot}`,
      });
      sent++;
    } catch (err) {
      const msg = String(err);
      if (/opted_out|disabled|user_not_found/.test(msg)) {
        await store.updateUser(user.user_id, { reminders_enabled: false });
      } else {
        await store.releaseNudge(user.user_id, t.day, rule.slot); // try again next run
      }
      deps.log("nudge failed", { user: user.user_id, err: msg });
    }
  }
  return { sent, skipped };
}
