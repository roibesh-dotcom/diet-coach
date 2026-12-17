import { describe, expect, it } from "vitest";
import { runNudges } from "../src/lib/nudges";
import { makeDeps } from "./helpers";

async function setup(utc: string, profile: Record<string, string> = {}) {
  const ctx = makeDeps({ now: () => new Date(utc) });
  const { store, hub } = ctx;
  await store.ensureUser("sub_a", "he");
  await store.updateUser("sub_a", { onboarding_done: true, gender: "female", name: "דנה", profile, last_inbound_at: "2026-12-10T18:00:00Z" });
  hub.subs = [{ user_id: "sub_a", status: "active", language: "he", window_open: true }];
  return ctx;
}

describe("nudges", () => {
  it("sends the morning nudge once, with a template fallback", async () => {
    const { deps, hub } = await setup("2026-12-14T07:45:00Z"); // Monday 09:45 Israel
    expect(await runNudges(deps)).toEqual({ sent: 1, skipped: 0 });
    expect(hub.sent[0].text).toContain("ספרי");
    expect(hub.sent[0].opts).toMatchObject({ fallback: { name: "meal_reminder" } });
    expect((await runNudges(deps)).sent).toBe(0);
  });

  it("stays quiet at night", async () => {
    const { deps } = await setup("2026-12-14T21:00:00Z"); // 23:00
    expect((await runNudges(deps)).sent).toBe(0);
  });

  it("stays quiet on Shabbat for people who keep it", async () => {
    const keep = await setup("2026-12-12T08:00:00Z", { keeps_shabbat: "yes" }); // Saturday 10:00
    expect((await runNudges(keep.deps)).sent).toBe(0);
    const not = await setup("2026-12-12T08:00:00Z", { keeps_shabbat: "no" });
    expect((await runNudges(not.deps)).sent).toBe(1);
  });

  it("skips people who wrote recently, opted out, or haven't finished onboarding", async () => {
    const recent = await setup("2026-12-14T07:45:00Z");
    await recent.store.updateUser("sub_a", { last_inbound_at: "2026-12-14T07:30:00Z" });
    expect((await runNudges(recent.deps)).sent).toBe(0);

    const out = await setup("2026-12-14T07:45:00Z");
    out.hub.subs[0].status = "opted_out";
    expect((await runNudges(out.deps)).sent).toBe(0);

    const onboarding = await setup("2026-12-14T07:45:00Z");
    await onboarding.store.updateUser("sub_a", { onboarding_done: false });
    expect((await runNudges(onboarding.deps)).sent).toBe(0);
  });

  it("turns reminders off when the hub says the person opted out", async () => {
    const { deps, hub, store } = await setup("2026-12-14T07:45:00Z");
    hub.failWith = "hub 409: opted_out";
    await runNudges(deps);
    expect((await store.getUser("sub_a"))!.reminders_enabled).toBe(false);
  });

  it("never sends more than 3 in a day", async () => {
    const { deps, store } = await setup("2026-12-14T07:45:00Z");
    for (const s of ["x", "y", "z"]) await store.claimNudge("sub_a", "2026-12-14", s);
    expect((await runNudges(deps)).sent).toBe(0);
  });
});
