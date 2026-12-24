import { describe, expect, it } from "vitest";
import { runNudges } from "../src/lib/nudges";
import type { NewAgreement } from "../src/lib/store";
import { makeDeps } from "./helpers";

const base: NewAgreement = {
  user_id: "sub_a", kind: "at_time", consent: "explicit", time: "12:00", days: [], date: null, meal: null,
  silent_hours: null, label: "חלון האכילה נפתח", purpose: "Eating window (16:8) opens now.",
  fallback_text: "חלון האכילה נפתח 🍽️ מה בתפריט?", language: "he", template: "agreed_reminder", template_param: "חלון האכילה נפתח",
};

async function setup(utc: string, profile: Record<string, string> = {}, over: Parameters<typeof makeDeps>[0] = {}) {
  const ctx = makeDeps({ now: () => new Date(utc), ...over });
  const { store, hub } = ctx;
  store.clock = () => new Date(utc);
  await store.ensureUser("sub_a", "he");
  await store.updateUser("sub_a", { onboarding_done: true, gender: "female", name: "דנה", profile, last_inbound_at: new Date(Date.parse(utc) - 2 * 3600_000).toISOString() });
  hub.subs = [{ user_id: "sub_a", status: "active", language: "he", window_open: true }];
  return ctx;
}

describe("proactive messages", () => {
  it("sends nothing without an agreement", async () => {
    const { deps, hub } = await setup("2026-12-14T10:05:00Z"); // Monday 12:05 Israel
    expect((await runNudges(deps)).sent).toBe(0);
    expect(hub.sent).toHaveLength(0);
  });

  it("sends an at_time agreement once in its window, with its template as the fallback", async () => {
    const { deps, hub, store } = await setup("2026-12-14T10:05:00Z");
    await store.addAgreement(base);
    expect((await runNudges(deps)).sent).toBe(1);
    expect(hub.sent[0].text).toBe(base.fallback_text); // no writer in tests: the fixed text
    expect(hub.sent[0].opts).toMatchObject({ fallback: { name: "agreed_reminder", params: ["חלון האכילה נפתח"] } });
    expect((await runNudges(deps)).sent).toBe(0);
    const turns = await store.recentTurns("sub_a", 5);
    expect(turns.at(-1)).toEqual({ role: "assistant", content: base.fallback_text });
  });

  it("doesn't send before its time or after its window, or on other weekdays", async () => {
    const early = await setup("2026-12-14T09:55:00Z");
    await early.store.addAgreement(base);
    expect((await runNudges(early.deps)).sent).toBe(0);
    const late = await setup("2026-12-14T10:45:00Z");
    await late.store.addAgreement(base);
    expect((await runNudges(late.deps)).sent).toBe(0);
    const otherDay = await setup("2026-12-14T10:05:00Z");
    await otherDay.store.addAgreement({ ...base, days: [0, 2] }); // Sunday, Tuesday
    expect((await runNudges(otherDay.deps)).sent).toBe(0);
  });

  it("sends a reminder the person set even if they wrote a few minutes ago, but holds a check-in", async () => {
    const utc = "2026-12-14T10:05:00Z"; // 12:05
    const justWrote = new Date(Date.parse(utc) - 10 * 60_000).toISOString();
    const reminder = await setup(utc);
    await reminder.store.updateUser("sub_a", { last_inbound_at: justWrote });
    await reminder.store.addAgreement({ ...base, kind: "once", date: "2026-12-14", time: "12:03" });
    expect((await runNudges(reminder.deps)).sent).toBe(1);

    const checkin = await setup(utc);
    await checkin.store.updateUser("sub_a", { last_inbound_at: justWrote });
    await checkin.store.addAgreement({ ...base, kind: "if_no_meal", meal: "lunch", time: "12:00", template: "meal_checkin" });
    expect((await runNudges(checkin.deps)).sent).toBe(0);

    const announced = await setup(utc);
    await announced.store.updateUser("sub_a", { last_inbound_at: justWrote });
    await announced.store.addAgreement({ ...base, kind: "once", consent: "announced", date: "2026-12-14", time: "12:00" });
    expect((await runNudges(announced.deps)).sent).toBe(0);
  });

  it("closes a one-off whose window passed without sending it", async () => {
    const ctx = await setup("2026-12-14T10:05:00Z"); // Monday 12:05
    const a = await ctx.store.addAgreement({ ...base, kind: "once", date: "2026-12-13", time: "21:21" });
    expect((await runNudges(ctx.deps)).sent).toBe(0);
    expect(ctx.store.agreements.find((x) => x.id === a.id)?.status).toBe("done");
  });

  it("if_no_meal only fires when that meal is missing", async () => {
    const lunch = { ...base, kind: "if_no_meal" as const, time: "13:30", meal: "lunch" as const, template: "meal_checkin" as const, template_param: "ארוחת הצהריים" };
    const missing = await setup("2026-12-14T11:35:00Z"); // 13:35
    await missing.store.addAgreement(lunch);
    expect((await runNudges(missing.deps)).sent).toBe(1);
    expect(missing.hub.sent[0].opts).toMatchObject({ fallback: { name: "meal_checkin" } });

    const eaten = await setup("2026-12-14T11:35:00Z");
    await eaten.store.addAgreement(lunch);
    await eaten.store.saveDayLog({ user_id: "sub_a", day: "2026-12-14", meals: [{ meal: "lunch", description: "סלט", calories_est: 300, protein_g: 20, on_plan: true, logged_at: "2026-12-14T10:40:00Z" }], water_glasses: 0, weight_kg: null });
    expect((await runNudges(eaten.deps)).sent).toBe(0);
  });

  it("a once agreement goes out on its date and is then done", async () => {
    const { deps, store } = await setup("2026-12-15T07:10:00Z"); // Tuesday 09:10
    const a = await store.addAgreement({ ...base, kind: "once", consent: "announced", date: "2026-12-15", time: "09:00" });
    expect((await runNudges(deps)).sent).toBe(1);
    expect(store.agreements.find((x) => x.id === a.id)!.status).toBe("done");
  });

  it("holds a check-in while the person is writing, then sends it later in the window", async () => {
    const checkin = { ...base, kind: "if_no_meal" as const, meal: "lunch" as const, template: "meal_checkin" as const };
    const ctx = await setup("2026-12-14T10:05:00Z");
    await ctx.store.addAgreement(checkin);
    await ctx.store.updateUser("sub_a", { last_inbound_at: "2026-12-14T09:50:00Z" }); // 15 minutes ago
    expect((await runNudges(ctx.deps)).sent).toBe(0);
    const later = await setup("2026-12-14T10:25:00Z");
    await later.store.addAgreement(checkin);
    await later.store.updateUser("sub_a", { last_inbound_at: "2026-12-14T09:50:00Z" }); // 35 minutes ago
    expect((await runNudges(later.deps)).sent).toBe(1);
  });

  it("stays quiet at night unless the person asked for that time", async () => {
    const night = await setup("2026-12-14T21:05:00Z"); // 23:05
    await night.store.addAgreement({ ...base, time: "21:50" });
    expect((await runNudges(night.deps)).sent).toBe(0);
    const asked = await setup("2026-12-14T20:35:00Z"); // 22:35
    await asked.store.addAgreement({ ...base, time: "22:30", label: "סוף חלון האכילה" });
    expect((await runNudges(asked.deps)).sent).toBe(1);
  });

  it("stays quiet on Shabbat for people who keep it", async () => {
    const keep = await setup("2026-12-12T10:05:00Z", { keeps_shabbat: "yes" }); // Saturday 12:05
    await keep.store.addAgreement(base);
    expect((await runNudges(keep.deps)).sent).toBe(0);
    const not = await setup("2026-12-12T10:05:00Z", { keeps_shabbat: "no" });
    await not.store.addAgreement(base);
    expect((await runNudges(not.deps)).sent).toBe(1);
  });

  it("skips paused agreements and wakes them when the pause ends", async () => {
    const ctx = await setup("2026-12-14T10:05:00Z");
    const a = await ctx.store.addAgreement(base);
    await ctx.store.updateAgreement(a.id, { status: "paused", paused_until: "2026-12-15" });
    expect((await runNudges(ctx.deps)).sent).toBe(0);
    const after = await setup("2026-12-15T10:05:00Z");
    const b = await after.store.addAgreement(base);
    await after.store.updateAgreement(b.id, { status: "paused", paused_until: "2026-12-15" });
    expect((await runNudges(after.deps)).sent).toBe(1);
    expect(after.store.agreements[0].status).toBe("active");
  });

  it("if_silent checks in once after the agreed silence", async () => {
    const ctx = await setup("2026-12-16T08:30:00Z"); // Wednesday 10:30
    await ctx.store.updateUser("sub_a", { last_inbound_at: "2026-12-14T07:00:00Z" }); // ~49.5 hours ago
    await ctx.store.addAgreement({ ...base, kind: "if_silent", time: "10:00", silent_hours: 48, label: "בדיקה אחרי יומיים" });
    expect((await runNudges(ctx.deps)).sent).toBe(1);
    ctx.store.clock = () => new Date("2026-12-17T08:30:00Z");
    ctx.deps.now = () => new Date("2026-12-17T08:30:00Z");
    expect((await runNudges(ctx.deps)).sent).toBe(0);
  });

  it("never sends more than 10 in a day", async () => {
    const { deps, store } = await setup("2026-12-14T10:05:00Z");
    await store.addAgreement(base);
    for (let i = 0; i < 10; i++) await store.claimNudge("sub_a", "2026-12-14", `x${i}`);
    expect((await runNudges(deps)).sent).toBe(0);
  });

  it("pauses everything after 3 unanswered check-ins and a day of silence", async () => {
    const { deps, store, hub } = await setup("2026-12-14T10:05:00Z");
    await store.updateUser("sub_a", { last_inbound_at: "2026-12-13T06:00:00Z" });
    await store.addAgreement(base);
    store.clock = () => new Date("2026-12-13T12:00:00Z");
    for (const s of ["x", "y", "z"]) await store.claimNudge("sub_a", "2026-12-13", s);
    store.clock = () => new Date("2026-12-14T10:05:00Z");
    expect(await runNudges(deps)).toMatchObject({ sent: 0, paused: 1 });
    const user = (await store.getUser("sub_a"))!;
    expect(user.reminders_enabled).toBe(false);
    expect(user.notes.at(-1)).toContain("paused automatically");
    expect(hub.sent[0].text).toContain("הורדתי את התזכורות");
  });

  it("uses the writer's text inside the window and the fixed text when the window is closed", async () => {
    const writer = async () => ({ text: "חלון האכילה נפתח! מה נאכל היום? 😋", model: "claude-haiku-5-5", usage: null });
    const open = await setup("2026-12-14T10:05:00Z", {}, { writer });
    await open.store.addAgreement(base);
    await runNudges(open.deps);
    expect(open.hub.sent[0].text).toBe("חלון האכילה נפתח! מה נאכל היום? 😋");
    expect(open.store.modelCalls[0]).toMatchObject({ reason: "proactive", tier: "haiku" });

    const closed = await setup("2026-12-14T10:05:00Z", {}, { writer });
    closed.hub.subs[0].window_open = false;
    await closed.store.addAgreement(base);
    await runNudges(closed.deps);
    expect(closed.hub.sent[0].text).toBe(base.fallback_text);
    expect(closed.store.modelCalls).toHaveLength(0);
  });

  it("falls back to the fixed text when the writer fails", async () => {
    const { deps, hub, store } = await setup("2026-12-14T10:05:00Z", {}, { writer: async () => { throw new Error("boom"); } });
    await store.addAgreement(base);
    expect((await runNudges(deps)).sent).toBe(1);
    expect(hub.sent[0].text).toBe(base.fallback_text);
  });

  it("retries with meal_reminder when the new template isn't registered yet", async () => {
    const { deps, hub, store } = await setup("2026-12-14T10:05:00Z");
    await store.addAgreement(base);
    let first = true;
    const send = hub.sendText.bind(hub);
    hub.sendText = async (u, t, o) => {
      if (first) { first = false; throw new Error("hub 400: unknown_template"); }
      return send(u, t, o);
    };
    expect((await runNudges(deps)).sent).toBe(1);
    expect(hub.sent[0].opts).toMatchObject({ fallback: { name: "meal_reminder", params: ["חלון האכילה נפתח"] } });
  });

  it("turns reminders off when the hub says the person opted out", async () => {
    const { deps, hub, store } = await setup("2026-12-14T10:05:00Z");
    await store.addAgreement(base);
    hub.failWith = "hub 409: opted_out";
    await runNudges(deps);
    expect((await store.getUser("sub_a"))!.reminders_enabled).toBe(false);
  });

  it("skips people who opted out or haven't finished onboarding", async () => {
    const out = await setup("2026-12-14T10:05:00Z");
    await out.store.addAgreement(base);
    out.hub.subs[0].status = "opted_out";
    expect((await runNudges(out.deps)).sent).toBe(0);
    const onboarding = await setup("2026-12-14T10:05:00Z");
    await onboarding.store.addAgreement(base);
    await onboarding.store.updateUser("sub_a", { onboarding_done: false });
    expect((await runNudges(onboarding.deps)).sent).toBe(0);
  });
});
