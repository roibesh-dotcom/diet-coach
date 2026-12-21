import type { Deps } from "./deps";
import type { HubMessage } from "./hub-client";
import { emptyOutput, type CoachImage, type CoachInput, type CoachResult } from "./coach/engine";
import { costUsd, escalate, route, type Route } from "./coach/router";
import type { CoachOutput } from "./coach/schema";
import { applyAgreementChanges } from "./agreements";
import { costReport } from "./cost-report";
import { planFromProfile } from "./plan";
import { daysBefore, localTime } from "./time";
import type { InboxRow, Lang, ModelCall, UserRow } from "./types";

const HISTORY_TURNS = 40;
const MAX_WAIT_FOR_BUSY_MS = 90_000;
const REPORT_DAYS = 7;

const T = {
  sorry: {
    he: "אופס, משהו השתבש אצלי 🙈 אפשר לשלוח שוב?",
    en: "Oops, something went wrong on my side 🙈 Could you send that again?",
  },
  noVoice: {
    he: "עוד לא יודע/ת לשמוע הודעות קוליות 🙈 אפשר לכתוב לי?",
    en: "I can't listen to voice notes yet 🙈 Could you type it for me?",
  },
  adminOk: {
    he: "נרשמת כמנהל. התראות בטיחות יגיעו לכאן.",
    en: "You're registered as the admin. Safety flags will come here.",
  },
  reset: {
    he: "איפסתי הכל 🧹 שלחו הודעה כדי להתחיל מחדש.",
    en: "Everything is reset 🧹 Send any message to start again.",
  },
  deleted: {
    he: "כל המידע שלך נמחק. תודה שהיית איתנו 💛 אם תרצו לחזור, פשוט שלחו הודעה.",
    en: "All your data has been deleted. Thanks for being with us 💛 If you want to come back, just send a message.",
  },
};

/**
 * Step 1, right after the hub's event is accepted: store media (the hub doesn't keep it), transcribe
 * voice notes, and mark the message ready.
 */
export async function ingest(deps: Deps, ev: HubMessage, row: InboxRow): Promise<void> {
  const { store, hub } = deps;
  try {
    if (ev.type === "image" && ev.media_id) {
      const media = await hub.downloadMedia(ev.media_id);
      const path = `${ev.user_id}/${row.id}`;
      await store.putMedia(path, media.data, media.mimeType || ev.mime_type || "image/jpeg");
      await store.updateInbox(row.id, { media_path: path, status: "new" });
    } else if (ev.type === "audio" && ev.media_id) {
      // Voice notes are transcribed and the audio is not kept (design doc: minimum data).
      if (!deps.transcribe) {
        await store.updateInbox(row.id, { transcript: "", status: "new" });
      } else {
        const media = await hub.downloadMedia(ev.media_id);
        const transcript = await deps.transcribe(media.data, media.mimeType || ev.mime_type || "audio/ogg", ev.language);
        await store.updateInbox(row.id, { transcript, status: "new" });
      }
    } else {
      await store.updateInbox(row.id, { status: "new" });
    }
  } catch (err) {
    deps.log("ingest failed", { id: row.id, err: String(err) });
    // Keep the message, without its media, so the person still gets an answer.
    await store.updateInbox(row.id, { status: "new", text: (row.text ?? "") + "\n[the attachment could not be loaded]" });
  }
}

/**
 * Step 2: answer the person. Waits briefly so a burst of messages ("eggs", "and coffee", photo)
 * gets one reply, and so one person's messages are never answered in parallel.
 */
export async function respond(deps: Deps, userId: string, rowId: number): Promise<void> {
  const { store } = deps;
  await deps.sleep(deps.debounceMs);
  if (await store.hasNewerOpen(userId, rowId)) return; // the later message's run answers everything

  const started = Date.now();
  while (await store.hasProcessing(userId)) {
    if (Date.now() - started > MAX_WAIT_FOR_BUSY_MS) break;
    await deps.sleep(2000);
  }
  if (await store.hasNewerOpen(userId, rowId)) return;

  const batch = await store.claimNew(userId);
  if (!batch.length) return;
  const user = await store.getUser(userId);
  if (!user) return;
  const ids = batch.map((r) => r.id);

  try {
    // Plain commands, handled without the model.
    const command = await handleCommand(deps, user, batch);
    if (command) {
      await store.setInboxStatus(ids, "done");
      return;
    }
    await coachTurn(deps, user, batch);
    await store.setInboxStatus(ids, "done");
  } catch (err) {
    deps.log("respond failed", { userId, err: String(err) });
    await store.setInboxStatus(ids, "failed");
    await deps.hub.sendText(userId, T.sorry[langOf(user, batch)]).catch(() => {});
  } finally {
    await cleanupMedia(deps, batch);
  }
}

async function handleCommand(deps: Deps, user: UserRow, batch: InboxRow[]): Promise<boolean> {
  if (batch.length !== 1 || batch[0].type !== "text") return false;
  const text = (batch[0].text ?? "").trim();
  const lang = langOf(user, batch);

  const admin = /^admin\s+(\S+)$/i.exec(text);
  if (admin && deps.adminClaimCode && admin[1] === deps.adminClaimCode) {
    await deps.store.updateUser(user.user_id, { is_admin: true });
    await deps.hub.sendText(user.user_id, T.adminOk[lang]);
    return true;
  }
  if (user.is_admin && /^(\/?cost|עלויות)$/i.test(text)) {
    const since = new Date(deps.now().getTime() - REPORT_DAYS * 86_400_000).toISOString();
    await deps.hub.sendText(user.user_id, costReport(await deps.store.modelCallsSince(since), REPORT_DAYS));
    return true;
  }
  if (text === "/reset" && deps.allowReset) {
    const wasAdmin = user.is_admin;
    await deps.store.deleteUser(user.user_id);
    if (wasAdmin) {
      await deps.store.ensureUser(user.user_id, lang);
      await deps.store.updateUser(user.user_id, { is_admin: true });
    }
    await deps.hub.sendText(user.user_id, T.reset[lang]);
    return true;
  }
  return false;
}

async function coachTurn(deps: Deps, user: UserRow, batch: InboxRow[]): Promise<void> {
  const { store } = deps;
  const lang = langOf(user, batch);

  if (batch.every((r) => r.type === "audio" && !r.transcript) && !deps.transcribe) {
    await deps.hub.sendText(user.user_id, T.noVoice[lang]);
    return;
  }

  const now = localTime(deps.now(), user.timezone);
  const images: CoachImage[] = [];
  const parts: string[] = [];
  for (const r of batch) {
    if (r.type === "text") parts.push(r.text ?? "");
    else if (r.type === "audio") parts.push(r.transcript ? `[voice note] ${r.transcript}` : "[voice note that could not be transcribed]");
    else if (r.type === "image") {
      if (r.media_path) {
        const data = await store.getMedia(r.media_path);
        images.push({ data, mimeType: r.mime_type ?? "image/jpeg" });
        parts.push(`[photo ${images.length}]${r.text ? ` caption: ${r.text}` : ""}`);
      } else parts.push(`[a photo that could not be loaded]${r.text ? ` caption: ${r.text}` : ""}`);
    } else {
      parts.push("[something the app can't read yet: a document, video, sticker, contact or location. If it might be a document, ask for a photo or screenshot of it.]");
    }
  }
  const incomingText = parts.join("\n");

  const [history, today, recent, agreements] = await Promise.all([
    store.recentTurns(user.user_id, HISTORY_TURNS),
    store.getDayLog(user.user_id, now.day),
    store.recentDayLogs(user.user_id, daysBefore(now.day, 7)),
    // Agreements are optional context: if the table is missing (migration not run yet), still answer.
    store.listAgreements(user.user_id).catch((e) => {
      deps.log("agreements unavailable", String(e));
      return [];
    }),
  ]);

  const input: CoachInput = {
    user, history, today, recent: recent.filter((d) => d.day !== now.day),
    planNumbers: planFromProfile(user.profile, user.gender), now, incomingText, images, agreements,
  };

  let out: CoachOutput;
  try {
    out = await routedTurn(deps, user, batch, input);
  } catch (err) {
    deps.log("coach failed", { err: String(err) });
    out = emptyOutput([T.sorry[lang]]);
  }

  if (out.delete_my_data) {
    await store.deleteUser(user.user_id);
    await deps.hub.sendText(user.user_id, T.deleted[lang]);
    return;
  }

  await applyOutput(deps, user, out, now.day, incomingText);
  if (out.agreements.length) {
    // Checked in code: a refused change is logged, and the reply still goes out.
    const refreshed = (await store.getUser(user.user_id)) ?? user;
    const refused = await applyAgreementChanges(deps, refreshed, out.agreements, now).catch((e) => {
      deps.log("agreements failed", String(e));
      return ["the change could not be saved"];
    });
    // The coach may already have confirmed it; tell it next turn so it can correct itself honestly.
    if (refused.length) {
      const notes = [...refreshed.notes, ...refused.map((r) => `${now.day}: an agreement change was not saved (${r}).`)].slice(-40);
      await store.updateUser(user.user_id, { notes });
    }
  }

  // Send in order. Each part is under WhatsApp's 4096-character limit.
  for (const [i, text] of out.messages.flatMap((m) => splitLong(m)).entries()) {
    await deps.hub.sendText(user.user_id, text, { idempotencyKey: `reply:${batch[batch.length - 1].message_id}:${i}` });
  }
}

/**
 * Picks the model for this turn, runs it, and logs the call. A cheaper model's turn is redone on Opus when
 * it asks for it or fails; a Haiku refusal is retried on Sonnet (Haiku has no server-side fallback).
 */
async function routedTurn(deps: Deps, user: UserRow, batch: InboxRow[], input: CoachInput): Promise<CoachOutput> {
  const { store } = deps;
  const nowDate = deps.now();
  const since = new Date(nowDate.getTime() - 86_400_000).toISOString();
  const [recentCalls, lastDay] = await Promise.all([
    store.recentModelCalls(user.user_id, 5).catch(() => [] as ModelCall[]),
    store.modelCallsSince(since, user.user_id).catch(() => [] as ModelCall[]),
  ]);
  const previous = recentCalls.find((c) => !c.superseded) ?? null;

  let r = route(deps.router, {
    user, batch, text: input.incomingText, recentCalls, now: nowDate,
    spentTodayUsd: lastDay.reduce((s, c) => s + c.cost_usd, 0),
  });

  const run = async (rt: Route) => {
    const res = await deps.coach({ ...input, canEscalate: rt.tier !== "opus" }, rt);
    const id = await logCall(deps, user.user_id, rt, res, previous);
    return { res, id };
  };

  let attempt: { res: CoachResult; id: number | null };
  try {
    attempt = await run(r);
  } catch (err) {
    if (r.tier === "opus") throw err;
    deps.log("coach failed, redoing on opus", { tier: r.tier, err: String(err) });
    r = escalate(deps.router, r);
    return (await run(r)).res.output;
  }

  let next: Route | null = null;
  if (attempt.res.refused && r.tier === "haiku") {
    next = { tier: "sonnet", model: deps.router.models.sonnet, effort: r.effort, reason: "refusal_retry" };
  } else if (!attempt.res.refused && attempt.res.output.needs_stronger_model && r.tier !== "opus") {
    next = escalate(deps.router, r);
  }
  if (next) {
    if (attempt.id != null) await store.markSuperseded(attempt.id).catch((e) => deps.log("mark superseded failed", String(e)));
    attempt = await run(next);
  }
  return attempt.res.output;
}

/** Logging never blocks the reply: a failed insert is only logged. */
async function logCall(deps: Deps, userId: string, r: Route, res: CoachResult, previous: ModelCall | null): Promise<number | null> {
  const o = res.output;
  const u = res.usage ?? { input_tokens: 0, output_tokens: 0, cache_read_input_tokens: 0, cache_creation_input_tokens: 0 };
  try {
    return await deps.store.addModelCall({
      user_id: userId, tier: r.tier, model: res.model, effort: r.effort, reason: r.reason,
      ...u, cost_usd: res.usage ? costUsd(res.model, u) : 0, stop_reason: res.stopReason, superseded: false,
      needs_stronger_model: o.needs_stronger_model, sensitive: o.sensitive, off_topic: o.off_topic,
      correction_kind: o.correction?.kind ?? null, correction_note: o.correction?.note ?? null,
      corrects_call_id: o.correction ? previous?.id ?? null : null,
    });
  } catch (err) {
    deps.log("model call log failed", String(err));
    return null;
  }
}

async function applyOutput(deps: Deps, user: UserRow, out: CoachOutput, day: string, incomingText: string) {
  const { store } = deps;
  const profile = { ...user.profile };
  for (const u of out.profile_updates) profile[u.field] = u.value;
  const patch: Partial<UserRow> = { profile, last_inbound_at: deps.now().toISOString() };
  if (out.coach) patch.coach = out.coach;
  if (out.address_as) patch.gender = out.address_as;
  if (profile.name) patch.name = profile.name;
  if (out.plan) patch.plan = out.plan;
  if (out.onboarding_complete) patch.onboarding_done = true;
  if (out.reminders_enabled !== null) patch.reminders_enabled = out.reminders_enabled;
  if (out.notes_add.length) patch.notes = [...user.notes, ...out.notes_add].slice(-40);
  await store.updateUser(user.user_id, patch);

  if (out.meals.length || out.water_glasses_add || out.weight_kg) {
    const log = await store.getDayLog(user.user_id, day);
    const at = deps.now().toISOString();
    log.meals.push(...out.meals.map((m) => ({ ...m, logged_at: at })));
    log.water_glasses += out.water_glasses_add;
    if (out.weight_kg) log.weight_kg = out.weight_kg;
    await store.saveDayLog(log);
  }

  await store.addTurns(user.user_id, [
    { role: "user", content: incomingText },
    { role: "assistant", content: out.messages.join("\n\n") },
  ]);

  if (out.flag) {
    const excerpt = incomingText.slice(0, 300);
    await store.addFlag(user.user_id, { ...out.flag, excerpt });
    await notifyAdmins(deps, user, out.flag, excerpt);
  }
}

async function notifyAdmins(deps: Deps, user: UserRow, flag: NonNullable<CoachOutput["flag"]>, excerpt: string) {
  const admins = (await deps.store.listUsers()).filter((u) => u.is_admin && u.user_id !== user.user_id);
  const icon = flag.severity === "urgent" ? "🚨" : flag.severity === "concern" ? "⚠️" : "ℹ️";
  const who = user.name ? `${user.name} (${user.user_id.slice(-6)})` : user.user_id.slice(-6);
  const text = `${icon} *${flag.severity.toUpperCase()}* flag: ${who}\n${flag.reason}\n\n_Their message:_ ${excerpt}`;
  for (const a of admins) await deps.hub.sendText(a.user_id, text).catch((e) => deps.log("admin notify failed", String(e)));
}

async function cleanupMedia(deps: Deps, batch: InboxRow[]) {
  // Photos are deleted once analyzed (design doc: minimum data). The estimate stays in the log.
  const paths = batch.map((r) => r.media_path).filter((p): p is string => !!p);
  await deps.store.deleteMedia(paths).catch((e) => deps.log("media cleanup failed", String(e)));
}

export function splitLong(text: string, max = 4000): string[] {
  if (text.length <= max) return [text];
  const out: string[] = [];
  let rest = text;
  while (rest.length > max) {
    let cut = rest.lastIndexOf("\n", max);
    if (cut < max / 2) cut = rest.lastIndexOf(" ", max);
    if (cut < max / 2) cut = max;
    out.push(rest.slice(0, cut).trimEnd());
    rest = rest.slice(cut).trimStart();
  }
  if (rest) out.push(rest);
  return out;
}

function langOf(user: UserRow, batch: InboxRow[]): Lang {
  const text = batch.map((r) => r.text ?? r.transcript ?? "").join(" ");
  if (/[֐-׿]/.test(text)) return "he";
  if (/[a-z]{3,}/i.test(text)) return "en";
  return user.language;
}
