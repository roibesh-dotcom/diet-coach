import { describe, expect, it } from "vitest";
import { applyAgreementChanges, describeAgreements } from "../src/lib/agreements";
import type { AgreementChange } from "../src/lib/coach/schema";
import { handleWebhook } from "../src/lib/webhook";
import { localTime } from "../src/lib/time";
import { makeDeps, messageEvent, sign } from "./helpers";

const NOW = "2026-12-14T10:00:00Z"; // Monday 12:00 Israel

function change(over: Partial<AgreementChange>): AgreementChange {
  return {
    action: "create", id: null, kind: "at_time", consent: "explicit", time: "12:00", days: [], date: null, meal: null,
    silent_hours: null, label: "חלון האכילה נפתח", purpose: "Eating window opens.", fallback_text: "חלון האכילה נפתח 🍽️",
    template: "agreed_reminder", template_param: "חלון האכילה נפתח", pause_days: null, ...over,
  };
}

async function setup(profile: Record<string, string> = {}) {
  const ctx = makeDeps({ now: () => new Date(NOW) });
  ctx.store.clock = () => new Date(NOW);
  await ctx.store.ensureUser("sub_a", "he");
  await ctx.store.updateUser("sub_a", { onboarding_done: true, profile });
  const user = (await ctx.store.getUser("sub_a"))!;
  return { ...ctx, user, t: localTime(new Date(NOW)) };
}

describe("agreement changes", () => {
  it("creates an explicit recurring agreement", async () => {
    const { deps, store, user, t } = await setup();
    expect(await applyAgreementChanges(deps, user, [change({ time: "9:30", days: [1, 3, 3, 9] })], t)).toEqual([]);
    const [a] = await store.listAgreements("sub_a");
    expect(a).toMatchObject({ kind: "at_time", time: "09:30", days: [1, 3], language: "he", status: "active" });
  });

  it("allows an announced one-off tomorrow, but not a recurring, far, night-time or second one", async () => {
    const { deps, store, user, t } = await setup();
    const ok = change({ kind: "once", consent: "announced", date: "2026-12-15", time: "09:00", label: "איך היה האירוע" });
    expect(await applyAgreementChanges(deps, user, [ok], t)).toEqual([]);
    const refused = await applyAgreementChanges(deps, user, [
      change({ consent: "announced" }),
      change({ kind: "once", consent: "announced", date: "2026-12-20", time: "09:00" }),
      change({ kind: "once", consent: "announced", date: "2026-12-15", time: "23:00" }),
      change({ kind: "once", consent: "announced", date: "2026-12-16", time: "10:00" }),
    ], t);
    expect(refused).toHaveLength(4);
    expect(await store.listAgreements("sub_a")).toHaveLength(1);
  });

  it("refuses if_no_meal for someone with an eating-disorder history", async () => {
    const { deps, store, user, t } = await setup({ eating_disorder_history: "yes, in my twenties" });
    const refused = await applyAgreementChanges(deps, user, [change({ kind: "if_no_meal", meal: "lunch", time: "13:30" })], t);
    expect(refused[0]).toContain("eating-disorder");
    expect(await store.listAgreements("sub_a")).toHaveLength(0);
    const none = await setup({ eating_disorder_history: "no" });
    expect(await applyAgreementChanges(none.deps, none.user, [change({ kind: "if_no_meal", meal: "lunch", time: "13:30" })], none.t)).toEqual([]);
  });

  it("refuses a bad time, a past once, and more than 6 active", async () => {
    const { deps, store, user, t } = await setup();
    expect(await applyAgreementChanges(deps, user, [change({ time: "25:00" })], t)).toHaveLength(1);
    expect(await applyAgreementChanges(deps, user, [change({ kind: "once", date: "2026-12-14", time: "11:00" })], t)).toHaveLength(1);
    await applyAgreementChanges(deps, user, Array.from({ length: 5 }, () => change({})), t);
    await applyAgreementChanges(deps, user, [change({})], t);
    expect(await applyAgreementChanges(deps, user, [change({})], t)).toEqual(["create: already 6 active"]);
    expect(await store.listAgreements("sub_a")).toHaveLength(6);
  });

  it("updates, pauses, resumes and cancels by number", async () => {
    const { deps, store, user, t } = await setup();
    await applyAgreementChanges(deps, user, [change({})], t);
    const id = (await store.listAgreements("sub_a"))[0].id;
    await applyAgreementChanges(deps, user, [change({ action: "update", id, time: "12:30", label: null, fallback_text: null })], t);
    expect((await store.listAgreements("sub_a"))[0]).toMatchObject({ time: "12:30", label: "חלון האכילה נפתח" });
    await applyAgreementChanges(deps, user, [change({ action: "pause", id, pause_days: 7 })], t);
    expect((await store.listAgreements("sub_a"))[0]).toMatchObject({ status: "paused", paused_until: "2026-12-21" });
    await applyAgreementChanges(deps, user, [change({ action: "resume", id })], t);
    expect((await store.listAgreements("sub_a"))[0].status).toBe("active");
    await applyAgreementChanges(deps, user, [change({ action: "cancel", id })], t);
    expect(await store.listAgreements("sub_a")).toHaveLength(0);
    expect(await applyAgreementChanges(deps, user, [change({ action: "cancel", id: 999 })], t)).toHaveLength(1);
  });

  it("describes agreements for the coach", async () => {
    const { deps, store, user, t } = await setup();
    expect(describeAgreements([])).toContain("none");
    await applyAgreementChanges(deps, user, [change({ kind: "if_no_meal", meal: "lunch", time: "13:30", days: [0, 1] })], t);
    expect(describeAgreements(await store.listAgreements("sub_a"))).toMatch(/#1 if no lunch logged by 13:30 Sun,Mon: "חלון האכילה נפתח" \(explicit, active\)/);
  });
});

describe("agreements in a coach turn", () => {
  it("stores what the coach agreed, shows it next turn, and notes a refused change", async () => {
    const { deps, store, calls } = makeDeps({
      now: () => new Date(NOW),
      reply: (input) => input.incomingText.includes("כן")
        ? { messages: ["סגור, כל יום ב-12:00 אזכיר שהחלון נפתח"], agreements: [change({}), change({ consent: "announced" })] }
        : {},
    });
    await store.ensureUser("sub_tester", "he");
    await store.updateUser("sub_tester", { onboarding_done: true });
    for (const text of ["כן, תזכירי לי", "אכלתי סלט"]) {
      const body = JSON.stringify(messageEvent({ text }));
      const { timestamp, signature } = sign(body);
      const res = await handleWebhook(deps, body, timestamp, signature);
      await res.background?.();
    }
    expect(await store.listAgreements("sub_tester")).toHaveLength(1);
    expect(calls[1].agreements).toHaveLength(1);
    expect((await store.getUser("sub_tester"))!.notes.at(-1)).toContain("was not saved");
  });

  it("still answers when the agreements table is unavailable", async () => {
    const { deps, store, hub } = makeDeps({ now: () => new Date(NOW) });
    store.listAgreements = async () => { throw new Error("supabase: relation \"agreements\" does not exist"); };
    const body = JSON.stringify(messageEvent({ text: "אכלתי סלט" }));
    const { timestamp, signature } = sign(body);
    await (await handleWebhook(deps, body, timestamp, signature)).background?.();
    expect(hub.sent.map((s) => s.text)).toEqual(["קיבלתי! 💪🏽"]);
  });
});
