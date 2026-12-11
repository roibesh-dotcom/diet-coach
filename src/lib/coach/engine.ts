import Anthropic from "@anthropic-ai/sdk";
import type { BetaContentBlockParam, BetaMessageParam } from "@anthropic-ai/sdk/resources/beta/messages/messages";
import { COACH_SYSTEM } from "./prompt";
import { COACH_OUTPUT_SCHEMA, parseCoachOutput, type CoachOutput } from "./schema";
import type { PlanNumbers } from "../plan";
import type { LocalTime } from "../time";
import type { DayLog, Turn, UserRow } from "../types";

export const MODEL = "claude-opus-5-5";

export interface CoachImage {
  data: Buffer;
  mimeType: string;
}

export interface CoachInput {
  user: UserRow;
  history: Turn[];
  today: DayLog;
  recent: DayLog[]; // last 7 days, without today
  planNumbers: PlanNumbers | null;
  now: LocalTime;
  /** What the person sent since the last reply, already turned into text. */
  incomingText: string;
  images: CoachImage[];
}

export type Coach = (input: CoachInput) => Promise<CoachOutput>;

const IMAGE_TYPES = ["image/jpeg", "image/png", "image/gif", "image/webp"] as const;
type ImageType = (typeof IMAGE_TYPES)[number];

/** The per-turn context: who the person is and where they are today. Changes every turn, so it is not cached. */
export function renderContext(input: CoachInput): string {
  const { user, today, recent, planNumbers, now } = input;
  const coachLine = user.coach
    ? `Speaking coach: ${user.coach === "lia" ? "Lia (female)" : "Lidor (male)"}.`
    : "No coach chosen yet. Introduce yourself as the Lia and Lidor team and ask which coach they want.";
  const lines = [
    `<context>`,
    `Local time: ${now.label} (${user.timezone}).`,
    coachLine,
    `Address the person as: ${user.gender ?? "unknown yet"}. Default language: ${user.language === "he" ? "Hebrew" : "English"}.`,
    `Onboarding: ${user.onboarding_done ? "done" : "in progress"}.`,
    `Reminders: ${user.reminders_enabled ? "on" : "off"}.`,
    `Profile so far: ${JSON.stringify({ name: user.name, ...user.profile })}`,
    user.notes.length ? `Notes: ${user.notes.map((n) => `- ${n}`).join("\n")}` : `Notes: none`,
    planNumbers
      ? `Plan numbers (computed by the app; use these): maintenance about ${planNumbers.maintenance} kcal, daily target about ${planNumbers.target} kcal${planNumbers.floorApplied ? " (raised to the safety floor)" : ""}, protein about ${planNumbers.proteinG} g a day, expected loss about ${planNumbers.weeklyLossKg} kg a week.`
      : `Plan numbers: not available yet (need sex, age, height, weight, activity).`,
    `Plan: ${user.plan ?? "none yet"}`,
    `Today's log: ${JSON.stringify({ meals: today.meals.map(({ logged_at, ...m }) => m), water_glasses: today.water_glasses, weight_kg: today.weight_kg })}`,
    `Last days: ${recent.length ? recent.map((d) => `${d.day}: ${d.meals.length} meals, ${sumKcal(d)} kcal est, ${d.water_glasses} water${d.weight_kg ? `, ${d.weight_kg} kg` : ""}`).join("; ") : "no logs"}`,
    `</context>`,
  ];
  return lines.join("\n");
}

function sumKcal(d: DayLog) {
  return d.meals.reduce((s, m) => s + (m.calories_est ?? 0), 0);
}

/** History as alternating user/assistant messages, starting with a user turn. */
export function buildMessages(input: CoachInput): BetaMessageParam[] {
  const msgs: BetaMessageParam[] = [];
  for (const t of input.history) {
    const last = msgs[msgs.length - 1];
    if (!last && t.role === "assistant") continue; // must start with the person
    if (last && last.role === t.role) {
      (last.content as BetaContentBlockParam[]).push({ type: "text", text: t.content });
    } else {
      msgs.push({ role: t.role, content: [{ type: "text", text: t.content }] });
    }
  }
  // Cache the conversation so far: it is the same prefix next turn.
  const lastHist = msgs[msgs.length - 1];
  if (lastHist) {
    const blocks = lastHist.content as BetaContentBlockParam[];
    const lastBlock = blocks[blocks.length - 1] as BetaContentBlockParam & { cache_control?: unknown };
    lastBlock.cache_control = { type: "ephemeral" };
  }

  const current: BetaContentBlockParam[] = [{ type: "text", text: renderContext(input) }];
  for (const img of input.images) {
    const mt = img.mimeType.split(";")[0] as ImageType;
    if (!IMAGE_TYPES.includes(mt)) continue;
    current.push({ type: "image", source: { type: "base64", media_type: mt, data: img.data.toString("base64") } });
  }
  current.push({ type: "text", text: `New from the person:\n${input.incomingText}` });

  if (lastHist?.role === "user") (lastHist.content as BetaContentBlockParam[]).push(...current);
  else msgs.push({ role: "user", content: current });
  return msgs;
}

const REFUSAL_FALLBACK: Record<"he" | "en", string> = {
  he: "אני כאן בשביל האוכל, המים והתהליך שלנו 🙂 ספרי/ספר לי מה אכלת היום?",
  en: "I'm here for your food, water and our process 🙂 What have you eaten today?",
};

export function makeClaudeCoach(opts: { apiKey?: string; effort?: "low" | "medium" | "high" } = {}): Coach {
  const client = new Anthropic(opts.apiKey ? { apiKey: opts.apiKey } : {});
  const effort = opts.effort ?? "medium";

  return async (input) => {
    const response = await client.beta.messages.create({
      model: MODEL,
      max_tokens: 16000,
      betas: ["server-side-fallback-2026-07-01"],
      fallbacks: "default", // if the model declines on policy grounds, the API retries on a fallback model
      thinking: { type: "adaptive" },
      output_config: { effort, format: { type: "json_schema", schema: COACH_OUTPUT_SCHEMA as unknown as Record<string, unknown> } },
      system: [{ type: "text", text: COACH_SYSTEM, cache_control: { type: "ephemeral" } }],
      messages: buildMessages(input),
    });

    if (response.stop_reason === "refusal") {
      return emptyOutput([REFUSAL_FALLBACK[input.user.language]], {
        severity: "info", reason: `Model declined a turn (${response.stop_details?.category ?? "no category"})`,
      });
    }
    if (response.stop_reason === "max_tokens") throw new Error("coach hit max_tokens");
    const text = response.content.map((b) => (b.type === "text" ? b.text : "")).join("");
    return parseCoachOutput(text);
  };
}

export function emptyOutput(messages: string[], flag: CoachOutput["flag"] = null): CoachOutput {
  return {
    messages, coach: null, address_as: null, profile_updates: [], notes_add: [], plan: null, onboarding_complete: false,
    meals: [], water_glasses_add: 0, weight_kg: null, flag, reminders_enabled: null, delete_my_data: false,
  };
}
