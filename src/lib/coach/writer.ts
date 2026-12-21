/**
 * Writes one proactive message at send time with a cheap model, so check-ins don't repeat word for word.
 * The agreement's fixed fallback_text is used whenever this fails or isn't needed (window closed: the hub
 * sends the template instead).
 */
import Anthropic from "@anthropic-ai/sdk";
import type { Usage } from "./router";
import type { LocalTime } from "../time";
import type { Agreement, DayLog, Turn, UserRow } from "../types";

export interface WriteInput {
  user: UserRow;
  agreement: Agreement;
  today: DayLog;
  now: LocalTime;
  /** The latest few turns, oldest first. */
  recent: Turn[];
}

export interface WriteResult {
  text: string;
  model: string;
  usage: Usage | null;
}

export type Writer = (input: WriteInput) => Promise<WriteResult>;

const MAX_CHARS = 500;

export function writerPrompt(input: WriteInput): { system: string; user: string } {
  const { user, agreement: a, today, now, recent } = input;
  const coach = user.coach === "lidor" ? "Lidor (male)" : "Lia (female)";
  const lang = a.language === "he" ? "Hebrew" : "English";
  const system = [
    `You write one short WhatsApp message from ${coach}, an AI diet coach, to a person who agreed to this check-in.`,
    `Write in ${lang}. In Hebrew the coach speaks in their own gender and addresses the person as ${user.gender ?? "unknown (use plural or neutral phrasing)"}.`,
    "One or two short lines, at most one emoji. Warm, specific, no pressure, no guilt, never about body shape.",
    "Only food, water, meals, weight and the feelings around them. No offers, sales or anything promotional.",
    "Don't invent facts about the person. Don't mention being an AI or that this is automated.",
    "Return only the message text.",
  ].join("\n");
  const meals = today.meals.map((m) => `${m.meal}: ${m.description}`).join("; ") || "nothing logged yet";
  const userText = [
    `Local time: ${now.label}.`,
    `Person: ${user.name ?? "unknown name"}.`,
    `Check-in purpose: ${a.purpose}`,
    `Today so far: ${meals}; water ${today.water_glasses} glasses.`,
    recent.length ? `Latest messages:\n${recent.map((t) => `${t.role === "user" ? "Person" : "Coach"}: ${t.content.slice(0, 300)}`).join("\n")}` : "",
    `A message that would work (say it your own way, same meaning): ${a.fallback_text}`,
  ].filter(Boolean).join("\n");
  return { system, user: userText };
}

export function makeClaudeWriter(model: string, opts: { apiKey?: string } = {}): Writer {
  const client = new Anthropic(opts.apiKey ? { apiKey: opts.apiKey } : {});
  return async (input) => {
    const p = writerPrompt(input);
    const res = await client.messages.create({
      model,
      max_tokens: 400,
      system: p.system,
      messages: [{ role: "user", content: p.user }],
    });
    if (res.stop_reason !== "end_turn") throw new Error(`writer stopped: ${res.stop_reason}`);
    const text = res.content.map((b) => (b.type === "text" ? b.text : "")).join("").trim();
    if (!text || text.length > MAX_CHARS) throw new Error("writer returned an unusable message");
    const u = res.usage;
    return {
      text,
      model: res.model || model,
      usage: {
        input_tokens: u.input_tokens ?? 0,
        output_tokens: u.output_tokens ?? 0,
        cache_read_input_tokens: u.cache_read_input_tokens ?? 0,
        cache_creation_input_tokens: u.cache_creation_input_tokens ?? 0,
      },
    };
  };
}
