import { describe, expect, it } from "vitest";
import { handleWebhook } from "../src/lib/webhook";
import { makeDeps, messageEvent, sign, SECRET } from "./helpers";

async function deliver(deps: ReturnType<typeof makeDeps>["deps"], event: object, secret = SECRET) {
  const body = JSON.stringify(event);
  const { timestamp, signature } = sign(body, secret);
  const res = await handleWebhook(deps, body, timestamp, signature);
  if (res.background) await res.background();
  return res;
}

describe("webhook", () => {
  it("rejects a bad signature with 403", async () => {
    const { deps, hub } = makeDeps();
    const res = await deliver(deps, messageEvent(), "wrong-secret");
    expect(res.status).toBe(403);
    expect(hub.sent).toHaveLength(0);
  });

  it("rejects an old timestamp", async () => {
    const { deps } = makeDeps();
    const body = JSON.stringify(messageEvent());
    const { timestamp, signature } = sign(body, SECRET, Math.floor(Date.now() / 1000) - 600);
    expect((await handleWebhook(deps, body, timestamp, signature)).status).toBe(403);
  });

  it("answers a Hebrew text message through the coach", async () => {
    const { deps, hub, calls, store } = makeDeps();
    const res = await deliver(deps, messageEvent({ text: "היי, אכלתי סלט עם טונה" }));
    expect(res.status).toBe(200);
    expect(res.body).toEqual({});
    expect(calls).toHaveLength(1);
    expect(calls[0].incomingText).toContain("סלט עם טונה");
    expect(hub.sent.map((s) => s.text)).toEqual(["קיבלתי! 💪🏽"]);
    expect(store.inbox[0].status).toBe("done");
    expect(await store.recentTurns("sub_tester", 10)).toHaveLength(2);
  });

  it("acknowledges status events with {} and does nothing else", async () => {
    const { deps, hub, calls } = makeDeps();
    const res = await deliver(deps, { event: "status", agent_id: "a", user_id: "sub_tester", message_id: "m", status: "read", error: null });
    expect(res).toEqual({ status: 200, body: {} });
    expect(calls).toHaveLength(0);
    expect(hub.sent).toHaveLength(0);
  });

  it("skips a duplicate message_id", async () => {
    const { deps, calls } = makeDeps();
    const ev = messageEvent({ text: "בוקר טוב" });
    await deliver(deps, ev);
    const again = await deliver(deps, ev);
    expect(again.status).toBe(200);
    expect(again.background).toBeUndefined();
    expect(calls).toHaveLength(1);
  });

  it("sends a food photo to the coach as an image and deletes it afterwards", async () => {
    const { deps, hub, calls, store } = makeDeps();
    hub.media.set("media_1", { data: Buffer.from("jpegbytes"), mimeType: "image/jpeg" });
    await deliver(deps, messageEvent({ type: "image", media_id: "media_1", mime_type: "image/jpeg", text: "צהריים" }));
    expect(calls[0].images).toHaveLength(1);
    expect(calls[0].incomingText).toContain("[photo 1] caption: צהריים");
    expect(store.media.size).toBe(0);
  });

  it("transcribes a voice note and never stores the audio", async () => {
    const { deps, hub, calls, store } = makeDeps();
    hub.media.set("voice_1", { data: Buffer.from("ogg"), mimeType: "audio/ogg" });
    await deliver(deps, messageEvent({ type: "audio", media_id: "voice_1", mime_type: "audio/ogg", text: null }));
    expect(calls[0].incomingText).toBe("[voice note] אכלתי שקשוקה עם לחם");
    expect(store.media.size).toBe(0);
  });

  it("asks for text when voice notes are off", async () => {
    const { deps, hub, calls } = makeDeps({ transcribe: null });
    hub.media.set("voice_2", { data: Buffer.from("ogg"), mimeType: "audio/ogg" });
    await deliver(deps, messageEvent({ type: "audio", media_id: "voice_2", text: null }));
    expect(calls).toHaveLength(0);
    expect(hub.sent[0].text).toContain("לכתוב");
  });

  it("tells the coach about unsupported content", async () => {
    const { deps, calls } = makeDeps();
    await deliver(deps, messageEvent({ type: "unsupported", text: null }));
    expect(calls[0].incomingText).toContain("can't read yet");
  });

  it("answers a burst of messages once", async () => {
    const { deps, hub, calls } = makeDeps();
    const a = messageEvent({ text: "אכלתי ביצה" });
    const b = messageEvent({ text: "וקפה" });
    const ra = await handleWebhook(deps, JSON.stringify(a), ...Object.values(sign(JSON.stringify(a))) as [string, string]);
    const rb = await handleWebhook(deps, JSON.stringify(b), ...Object.values(sign(JSON.stringify(b))) as [string, string]);
    // Both arrive before either background run starts, as with a quick burst.
    await Promise.all([ra.background!(), rb.background!()]);
    expect(calls).toHaveLength(1);
    expect(calls[0].incomingText).toBe("אכלתי ביצה\nוקפה");
    expect(hub.sent).toHaveLength(1);
  });

  it("applies profile, meals, water and weight from the coach", async () => {
    const { deps, store } = makeDeps({
      reply: () => ({
        coach: "lia", address_as: "female",
        profile_updates: [{ field: "name", value: "Dana" }, { field: "age", value: "34" }],
        meals: [{ meal: "lunch", description: "salad with tuna", calories_est: 420, protein_g: 35, on_plan: true }],
        water_glasses_add: 2, weight_kg: 68.4,
      }),
    });
    await deliver(deps, messageEvent({ text: "lunch was a tuna salad" }));
    const user = await store.getUser("sub_tester");
    expect(user).toMatchObject({ coach: "lia", gender: "female", name: "Dana" });
    expect(user!.profile.age).toBe("34");
    const log = await store.getDayLog("sub_tester", "2026-12-14");
    expect(log.meals[0]).toMatchObject({ meal: "lunch", calories_est: 420 });
    expect(log.water_glasses).toBe(2);
    expect(log.weight_kg).toBe(68.4);
  });

  it("sends flags to the admin", async () => {
    const { deps, hub, store } = makeDeps({
      reply: (input) => input.user.user_id === "sub_tester"
        ? { flag: { severity: "urgent", reason: "Mentions chest pain" } }
        : {},
    });
    await deliver(deps, messageEvent({ user_id: "sub_roi", text: "admin letmein" }));
    expect((await store.getUser("sub_roi"))!.is_admin).toBe(true);
    await deliver(deps, messageEvent({ text: "יש לי כאבים בחזה" }));
    const toAdmin = hub.sent.filter((s) => s.userId === "sub_roi");
    expect(toAdmin.at(-1)!.text).toContain("URGENT");
    expect(store.flags).toHaveLength(1);
  });

  it("ignores a wrong admin code (goes to the coach instead)", async () => {
    const { deps, store, calls } = makeDeps();
    await deliver(deps, messageEvent({ user_id: "sub_x", text: "admin nope" }));
    expect((await store.getUser("sub_x"))!.is_admin).toBe(false);
    expect(calls).toHaveLength(1);
  });

  it("deletes the person's data when asked", async () => {
    const { deps, store, hub } = makeDeps({ reply: () => ({ delete_my_data: true }) });
    await deliver(deps, messageEvent({ text: "מחק את המידע שלי" }));
    expect(await store.getUser("sub_tester")).toBeNull();
    expect(hub.sent.at(-1)!.text).toContain("נמחק");
  });

  it("sends an apology when the coach fails", async () => {
    const { deps, hub } = makeDeps();
    deps.coach = async () => { throw new Error("boom"); };
    await deliver(deps, messageEvent({ text: "hello there" }));
    expect(hub.sent[0].text).toContain("Oops");
  });
});
