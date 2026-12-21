import { describe, expect, it } from "vitest";
import { handleWebhook } from "../src/lib/webhook";
import { costUsd, DEFAULT_ROUTER, isEmotional, isSimple, route, type RouteInput } from "../src/lib/coach/router";
import { costReport } from "../src/lib/cost-report";
import type { InboxRow, ModelCall, UserRow } from "../src/lib/types";
import { makeDeps, messageEvent, sign } from "./helpers";

const NOW = new Date("2026-12-14T10:00:00Z");

function user(over: Partial<UserRow> = {}): UserRow {
  return {
    user_id: "sub_tester", created_at: NOW.toISOString(), language: "he", coach: "lia", name: "רוני", gender: "female",
    profile: {}, notes: [], plan: "plan", onboarding_done: true, reminders_enabled: true, is_admin: false,
    timezone: "Asia/Jerusalem", last_inbound_at: null, ...over,
  };
}

function row(type: InboxRow["type"], text: string | null = null): InboxRow {
  return {
    id: 1, user_id: "sub_tester", message_id: "m", type, text, media_path: null, mime_type: null, transcript: null,
    received_at: NOW.toISOString(), status: "processing",
  };
}

function call(over: Partial<ModelCall> = {}): ModelCall {
  return {
    id: 1, user_id: "sub_tester", created_at: new Date(NOW.getTime() - 10 * 60_000).toISOString(), tier: "sonnet",
    model: "claude-sonnet-5-5", effort: "low", reason: "routine", input_tokens: 0, output_tokens: 0,
    cache_read_input_tokens: 0, cache_creation_input_tokens: 0, cost_usd: 0.01, stop_reason: "end_turn", superseded: false,
    needs_stronger_model: false, sensitive: false, off_topic: false, correction_kind: null, correction_note: null,
    corrects_call_id: null, ...over,
  };
}

function input(text: string, over: Partial<RouteInput> = {}): RouteInput {
  return { user: user(), batch: [row("text", text)], text, recentCalls: [], spentTodayUsd: 0, now: NOW, ...over };
}

describe("route", () => {
  it("sends routine food messages to Sonnet at low effort", () => {
    expect(route(DEFAULT_ROUTER, input("אכלתי שקשוקה עם לחם ויוגורט"))).toMatchObject({ tier: "sonnet", effort: "low", reason: "routine" });
  });

  it("sends short simple messages to Haiku", () => {
    for (const t of ["תודה!", "סבבה 👍", "שתיתי 2 כוסות מים", "עוד כוס מים", "78.5", "שקלתי 80.2 קילו", "drank a glass of water", "💪🏽"]) {
      expect(route(DEFAULT_ROUTER, input(t)).tier, t).toBe("haiku");
    }
  });

  it("keeps meal reports that mention water off Haiku", () => {
    expect(isSimple("שתיתי קפה ואכלתי עוגה")).toBe(false);
    expect(isSimple("had water and a big sandwich")).toBe(false);
  });

  it("sends food photos to Sonnet", () => {
    expect(route(DEFAULT_ROUTER, input("[photo 1]", { batch: [row("image")] }))).toMatchObject({ tier: "sonnet", reason: "photo" });
  });

  it("sends onboarding, emotional and medical turns to Opus", () => {
    expect(route(DEFAULT_ROUTER, input("תודה", { user: user({ onboarding_done: false }) }))).toMatchObject({ tier: "opus", reason: "onboarding" });
    expect(route(DEFAULT_ROUTER, input("נשברתי ואכלתי פיצה שלמה"))).toMatchObject({ tier: "opus", reason: "emotional" });
    expect(isEmotional("I binged last night")).toBe(true);
    expect(route(DEFAULT_ROUTER, input("הנה בדיקות הדם שלי", { batch: [row("image")] })))
      .toMatchObject({ tier: "opus", effort: "high", reason: "medical" });
  });

  it("keeps a sensitive conversation on Opus for an hour", () => {
    const recent = [call({ sensitive: true, tier: "opus" })];
    expect(route(DEFAULT_ROUTER, input("תודה", { recentCalls: recent }))).toMatchObject({ tier: "opus", reason: "sensitive_followup" });
    const old = [call({ sensitive: true, created_at: new Date(NOW.getTime() - 61 * 60_000).toISOString() })];
    expect(route(DEFAULT_ROUTER, input("תודה", { recentCalls: old })).tier).toBe("haiku");
  });

  it("sends a flood of off-topic chat to Haiku", () => {
    const recent = [call({ off_topic: true, id: 2 }), call({ off_topic: true, id: 1 })];
    expect(route(DEFAULT_ROUTER, input("ומה דעתך על הבחירות?", { recentCalls: recent }))).toMatchObject({ tier: "haiku", reason: "off_topic" });
  });

  it("drops routine turns to Haiku past the daily cap, never sensitive ones", () => {
    expect(route(DEFAULT_ROUTER, input("אכלתי סלט", { spentTodayUsd: 5 })).reason).toBe("daily_cap");
    expect(route(DEFAULT_ROUTER, input("נשברתי", { spentTodayUsd: 5 })).tier).toBe("opus");
  });

  it("sends everything to Opus when the router is off", () => {
    const cfg = { ...DEFAULT_ROUTER, enabled: false, opusEffort: "high" as const };
    expect(route(cfg, input("תודה"))).toMatchObject({ tier: "opus", effort: "high", reason: "router_off" });
  });

  it("prices calls per model", () => {
    const u = { input_tokens: 1_000_000, output_tokens: 0, cache_read_input_tokens: 0, cache_creation_input_tokens: 0 };
    expect(costUsd("claude-opus-5-5", u)).toBeCloseTo(4);
    expect(costUsd("claude-haiku-5-5", u)).toBeCloseTo(0.1);
    expect(costUsd("some-new-model", u)).toBeCloseTo(4);
  });
});

async function deliver(deps: ReturnType<typeof makeDeps>["deps"], event: object) {
  const body = JSON.stringify(event);
  const { timestamp, signature } = sign(body);
  const res = await handleWebhook(deps, body, timestamp, signature);
  if (res.background) await res.background();
}

async function onboarded(store: ReturnType<typeof makeDeps>["store"]) {
  await store.ensureUser("sub_tester", "he");
  await store.updateUser("sub_tester", { onboarding_done: true, coach: "lia", gender: "female" });
}

describe("routed turns", () => {
  it("logs each call with its model, reason and cost", async () => {
    const { deps, store, routes, calls } = makeDeps();
    await onboarded(store);
    await deliver(deps, messageEvent({ text: "אכלתי סלט עם טונה" }));
    expect(routes.map((r) => r.tier)).toEqual(["sonnet"]);
    expect(calls[0].canEscalate).toBe(true);
    expect(store.modelCalls).toHaveLength(1);
    expect(store.modelCalls[0]).toMatchObject({ tier: "sonnet", reason: "routine", model: "claude-sonnet-5-5", superseded: false });
    expect(store.modelCalls[0].cost_usd).toBeCloseTo(0.03); // 10K in at $2 + 1K out at $10
  });

  it("redoes the turn on Opus when the cheaper model asks for it", async () => {
    const { deps, store, hub, routes, calls } = makeDeps({
      reply: (_i, r) => (r.tier === "opus" ? { messages: ["תשובה של Opus"] } : { messages: ["טיוטה"], needs_stronger_model: true }),
    });
    await onboarded(store);
    await deliver(deps, messageEvent({ text: "אכלתי סלט" }));
    expect(routes.map((r) => r.tier)).toEqual(["sonnet", "opus"]);
    expect(routes[1].reason).toBe("escalated");
    expect(calls[1].canEscalate).toBe(false);
    expect(hub.sent.map((s) => s.text)).toEqual(["תשובה של Opus"]);
    expect(store.modelCalls.map((c) => c.superseded)).toEqual([true, false]);
  });

  it("retries a Haiku refusal on Sonnet", async () => {
    const { deps, store, routes } = makeDeps({ reply: (_i, r) => (r.tier === "haiku" ? { refused: true as const } : { messages: ["ok"] }) });
    await onboarded(store);
    await deliver(deps, messageEvent({ text: "תודה" }));
    expect(routes.map((r) => r.tier)).toEqual(["haiku", "sonnet"]);
    expect(routes[1].reason).toBe("refusal_retry");
  });

  it("redoes a failed cheap turn on Opus", async () => {
    const { deps, store, hub, routes } = makeDeps({ reply: (_i, r) => (r.tier === "sonnet" ? new Error("bad json") : {}) });
    await onboarded(store);
    await deliver(deps, messageEvent({ text: "אכלתי סלט" }));
    expect(routes.map((r) => r.tier)).toEqual(["sonnet", "opus"]);
    expect(hub.sent.map((s) => s.text)).toEqual(["קיבלתי! 💪🏽"]);
  });

  it("links a correction to the answer it corrects", async () => {
    const { deps, store } = makeDeps({
      reply: (i) => (i.incomingText.includes("טעית")
        ? { correction: { kind: "amount", note: "Said 400 g, it was 200 g" } }
        : {}),
    });
    await onboarded(store);
    await deliver(deps, messageEvent({ text: "[photo]", type: "image", media_id: null }));
    await deliver(deps, messageEvent({ text: "טעית, זה היה 200 גרם" }));
    const [first, second] = store.modelCalls;
    expect(second).toMatchObject({ correction_kind: "amount", corrects_call_id: first.id });
  });

  it("stays on Opus after a sensitive turn", async () => {
    const { deps, store, routes } = makeDeps({ reply: (i) => (i.incomingText.includes("נשברתי") ? { sensitive: true } : {}) });
    await onboarded(store);
    store.clock = () => NOW;
    await deliver(deps, messageEvent({ text: "נשברתי היום" }));
    await deliver(deps, messageEvent({ text: "תודה" }));
    expect(routes.map((r) => r.reason)).toEqual(["emotional", "sensitive_followup"]);
  });

  it("gives the admin a cost report without calling a model", async () => {
    const { deps, store, hub, calls } = makeDeps();
    await onboarded(store);
    await deliver(deps, messageEvent({ text: "אכלתי סלט" }));
    await store.updateUser("sub_tester", { is_admin: true });
    await deliver(deps, messageEvent({ text: "עלויות" }));
    expect(calls).toHaveLength(1);
    expect(hub.sent.at(-1)!.text).toContain("Sonnet: 1 תשובות");
  });
});

describe("costReport", () => {
  it("shows the correction rate per model", () => {
    const calls = [
      call({ id: 1, tier: "sonnet", reason: "photo", cost_usd: 0.02 }),
      call({ id: 2, tier: "haiku", reason: "simple", cost_usd: 0.001, correction_kind: "food_id", correction_note: "Not rice, quinoa", corrects_call_id: 1 }),
    ];
    const text = costReport(calls, 7);
    expect(text).toContain("Sonnet: 1 תשובות");
    expect(text).toContain("תוקן 1 (100%)");
    expect(text).toContain("food_id 1");
    expect(text).toContain("Sonnet/photo: Not rice, quinoa");
  });
});
