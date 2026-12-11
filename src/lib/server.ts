import { HubClient } from "./hub-client";
import type { Deps } from "./deps";
import { makeClaudeCoach } from "./coach/engine";
import { SupabaseStore } from "./store-supabase";
import { makeTranscriber } from "./transcribe";

let cached: Deps | null = null;

function required(name: string): string {
  const v = process.env[name];
  if (!v) throw new Error(`missing setting ${name}`);
  return v;
}

/** Production wiring from environment variables. */
export function serverDeps(): Deps {
  if (cached) return cached;
  const effort = process.env.COACH_EFFORT;
  cached = {
    store: new SupabaseStore(required("SUPABASE_URL"), required("SUPABASE_SERVICE_ROLE_KEY")),
    hub: new HubClient(process.env.HUB_URL || "https://whatsapp-hub-sigma.vercel.app", required("HUB_API_KEY")),
    coach: makeClaudeCoach({ effort: effort === "low" || effort === "high" ? effort : "medium" }),
    transcribe: makeTranscriber(),
    webhookSecret: required("HUB_WEBHOOK_SECRET"),
    adminClaimCode: process.env.ADMIN_CLAIM_CODE || undefined,
    allowReset: process.env.ALLOW_RESET === "true",
    debounceMs: Number(process.env.DEBOUNCE_MS ?? 4000),
    sleep: (ms) => new Promise((r) => setTimeout(r, ms)),
    now: () => new Date(),
    log: (msg, extra) => console.log(`[diet-coach] ${msg}`, extra ?? ""),
  };
  return cached;
}
