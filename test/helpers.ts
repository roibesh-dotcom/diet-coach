import { createHmac } from "node:crypto";
import type { Deps, Hub } from "../src/lib/deps";
import type { CoachInput, CoachResult } from "../src/lib/coach/engine";
import { emptyOutput } from "../src/lib/coach/engine";
import { DEFAULT_ROUTER, type Route } from "../src/lib/coach/router";
import type { CoachOutput } from "../src/lib/coach/schema";
import { MemoryStore } from "../src/lib/store-memory";

export const SECRET = "test-secret";

export function sign(body: string, secret = SECRET, ts = Math.floor(Date.now() / 1000)) {
  const timestamp = String(ts);
  const signature = "sha256=" + createHmac("sha256", secret).update(`${timestamp}.${body}`).digest("hex");
  return { timestamp, signature };
}

let n = 0;
export function messageEvent(over: Record<string, unknown> = {}) {
  n++;
  return {
    event: "message", agent_id: "agent_diet", user_id: "sub_tester", message_id: `msg_${n}_${Date.now()}`,
    type: "text", text: "שלום", media_id: null, mime_type: null, language: "he",
    received_at: new Date().toISOString(), ...over,
  };
}

export class FakeHub implements Hub {
  sent: { userId: string; text: string; opts?: unknown }[] = [];
  media = new Map<string, { data: Buffer; mimeType: string }>();
  subs: { user_id: string; status: string; language: "en" | "he"; window_open: boolean }[] = [];
  failWith: string | null = null;
  async sendText(userId: string, text: string, opts?: unknown) {
    if (this.failWith) throw new Error(this.failWith);
    this.sent.push({ userId, text, opts });
    return { message_id: `out_${this.sent.length}`, status: "queued" };
  }
  async downloadMedia(id: string) {
    const m = this.media.get(id);
    if (!m) throw new Error("hub 404: not_found");
    return m;
  }
  async users() {
    return this.subs;
  }
}

type Reply = (input: CoachInput, route: Route) => Partial<CoachOutput> | { refused: true } | Error;

export function makeDeps(over: Partial<Deps> & { reply?: Reply } = {}) {
  const store = new MemoryStore();
  const hub = new FakeHub();
  const calls: CoachInput[] = [];
  const routes: Route[] = [];
  const deps: Deps = {
    store, hub,
    router: DEFAULT_ROUTER,
    coach: async (input, route): Promise<CoachResult> => {
      calls.push(input);
      routes.push(route);
      const r = over.reply?.(input, route) ?? {};
      if (r instanceof Error) throw r;
      const usage = { input_tokens: 10_000, output_tokens: 1_000, cache_read_input_tokens: 0, cache_creation_input_tokens: 0 };
      if ("refused" in r) {
        return { output: emptyOutput(["refused"]), model: route.model, usage, stopReason: "refusal", refused: true };
      }
      return { output: { ...emptyOutput(["קיבלתי! 💪🏽"]), ...r }, model: route.model, usage, stopReason: "end_turn", refused: false };
    },
    transcribe: async () => "אכלתי שקשוקה עם לחם",
    webhookSecret: SECRET,
    adminClaimCode: "letmein",
    allowReset: true,
    debounceMs: 0,
    sleep: async () => {},
    now: () => new Date("2026-12-14T10:00:00Z"), // Monday 12:00 in Israel
    log: (m: string, e?: unknown) => { if (process.env.DEBUG_TEST) console.log(m, e); },
    ...over,
  };
  return { deps, store, hub, calls, routes };
}
