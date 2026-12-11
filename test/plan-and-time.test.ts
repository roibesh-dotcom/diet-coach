import { describe, expect, it } from "vitest";
import { computePlan, planFromProfile } from "../src/lib/plan";
import { isQuietHours, isShabbat, localTime } from "../src/lib/time";
import { splitLong } from "../src/lib/process";
import { buildMessages, type CoachInput } from "../src/lib/coach/engine";
import { parseCoachOutput } from "../src/lib/coach/schema";
import { emptyDayLog } from "../src/lib/store";

describe("plan math", () => {
  it("uses Mifflin-St Jeor and never goes under the floor", () => {
    const p = computePlan({ sex: "female", age: 30, heightCm: 160, weightKg: 60, activity: "sedentary", goal: "event" });
    expect(p.bmr).toBe(1289); // 10*60 + 6.25*160 - 5*30 - 161
    expect(p.target).toBeGreaterThanOrEqual(1200);
  });
  it("no deficit for 'healthier' unless they also want to lose weight", () => {
    const base = { sex: "female" as const, age: 40, heightCm: 165, weightKg: 75, activity: "light" as const, goal: "healthier" as const };
    expect(computePlan(base).target).toBe(computePlan(base).maintenance);
    expect(computePlan({ ...base, wantsWeightLoss: true }).target).toBeLessThan(computePlan(base).maintenance);
  });
  it("reads numbers out of the onboarding profile", () => {
    const p = planFromProfile({ sex: "female", age: "34", height_cm: "165 cm", weight_kg: "72", activity_level: "moderate", goal_type: "doctor" }, null);
    expect(p).not.toBeNull();
    expect(p!.proteinG).toBeGreaterThan(90);
    expect(planFromProfile({ age: "34" }, null)).toBeNull();
  });
});

describe("time rules", () => {
  it("knows Israel local time, Shabbat and quiet hours", () => {
    const fri = localTime(new Date("2026-12-11T15:00:00Z")); // Friday 17:00 in Israel
    expect(fri.weekday).toBe(5);
    expect(isShabbat(fri)).toBe(true);
    const night = localTime(new Date("2026-12-14T21:30:00Z")); // 23:30
    expect(isQuietHours(night)).toBe(true);
    expect(isQuietHours(localTime(new Date("2026-12-14T08:00:00Z")))).toBe(false);
  });
});

describe("messages", () => {
  it("splits long text under WhatsApp's limit", () => {
    const parts = splitLong("שורה\n".repeat(2000));
    expect(parts.length).toBeGreaterThan(1);
    expect(parts.every((p) => p.length <= 4000)).toBe(true);
  });

  it("builds alternating history starting with the person", () => {
    const input: CoachInput = {
      user: { user_id: "u", created_at: "", language: "he", coach: "lia", name: null, gender: "female", profile: {}, notes: [], plan: null,
        onboarding_done: false, reminders_enabled: true, is_admin: false, timezone: "Asia/Jerusalem", last_inbound_at: null },
      history: [{ role: "assistant", content: "orphan" }, { role: "user", content: "a" }, { role: "user", content: "b" }, { role: "assistant", content: "c" }],
      today: emptyDayLog("u", "2026-12-14"), recent: [], planNumbers: null,
      now: localTime(new Date("2026-12-14T10:00:00Z")), incomingText: "new", images: [],
    };
    const msgs = buildMessages(input);
    expect(msgs.map((m) => m.role)).toEqual(["user", "assistant", "user"]);
    expect((msgs[0].content as unknown[]).length).toBe(2);
  });

  it("parses coach output defensively", () => {
    expect(() => parseCoachOutput(JSON.stringify({ messages: [] }))).toThrow();
    const o = parseCoachOutput(JSON.stringify({ messages: ["hi"], weight_kg: 5000, water_glasses_add: 3, profile_updates: [{ field: "bogus", value: "x" }] }));
    expect(o.weight_kg).toBeNull();
    expect(o.water_glasses_add).toBe(3);
    expect(o.profile_updates).toHaveLength(0);
  });
});
