/**
 * Model routing: each turn goes to the cheapest model that can handle it well.
 * Spec: "אפיון: ניתוב הודעות למודל המתאים" (approved by Roi, 2026-12-21).
 *
 * The decision uses only what the app already knows before calling a model (onboarding state, photos,
 * keywords, recent turns), so routing itself costs nothing. A cheaper model can still ask for the
 * strong one (needs_stronger_model), and the app then redoes the turn on Opus.
 */
import type { InboxRow, ModelCall, UserRow } from "../types";

export type Tier = "haiku" | "sonnet" | "opus";
export type Effort = "low" | "medium" | "high";

export type RouteReason =
  | "router_off"
  | "onboarding"
  | "emotional"
  | "sensitive_followup"
  | "medical"
  | "daily_cap"
  | "off_topic"
  | "photo"
  | "simple"
  | "routine"
  | "escalated"
  | "refusal_retry";

export interface Route {
  tier: Tier;
  model: string;
  effort: Effort;
  reason: RouteReason;
}

export interface RouterConfig {
  /** false sends every turn to Opus: the kill switch (COACH_ROUTER=off). */
  enabled: boolean;
  models: Record<Tier, string>;
  /** Effort for turns that stay on Opus by default (COACH_EFFORT). */
  opusEffort: Effort;
  /** Very high daily spend per person, in USD, past which routine turns go to Haiku. Guards against flooding. */
  dailyCapUsd: number;
}

export const DEFAULT_MODELS: Record<Tier, string> = {
  haiku: "claude-haiku-5-5",
  sonnet: "claude-sonnet-5-5",
  opus: "claude-opus-5-5",
};

export const DEFAULT_ROUTER: RouterConfig = { enabled: true, models: DEFAULT_MODELS, opusEffort: "medium", dailyCapUsd: 3 };

/** A conversation that needed care stays on Opus this long after the last sensitive turn. */
export const STICKY_MS = 60 * 60_000;
/** Off-topic turns in a row before the next turn goes straight to Haiku. */
export const OFF_TOPIC_STREAK = 2;

// Lowercase substrings. Hebrew has no case; English is matched lowercased.
const EMOTIONAL = [
  "נשברתי", "התפרקתי", "הרסתי", "דפקתי הכל", "דפקתי את הכל", "שונאת את עצמי", "שונא את עצמי", "מגעילה", "מגעיל אותי",
  "בכיתי", "בוכה", "בולמוס", "זללתי", "הקאתי", "להקיא", "מיואשת", "מיואש", "נכשלתי", "אשמה", "מתביישת", "מתבייש",
  "דיכאון", "חרדה", "אין לי כח", "אין לי כוח", "רוצה למות", "להתאבד", "לפגוע בעצמי", "לא אכלתי כל היום", "מרגישה רע עם עצמי",
  "מרגיש רע עם עצמי", "binge", "purge", "threw up", "hate myself", "disgusting", "ruined everything", "i failed",
  "hopeless", "depressed", "anxious", "guilty", "ashamed", "kill myself", "hurt myself", "want to die", "gave up",
];

const MEDICAL = [
  "בדיקות דם", "בדיקת דם", "בדיקות הדם", "בדיקת הדם", "בדיקות מעבדה", "תוצאות בדיקה", "תוצאות הבדיק", "סיכום ביקור", "סיכום רפואי", "מכתב שחרור", "רופא", "רופאה",
  "דיאטנית", "דיאטן", "תרופה", "תרופות", "סוכרת", "כליות", "כולסטרול", "טריגליצרידים", "המוגלובין", "בלוטת התריס",
  "הריון", "בהריון", "מניקה", "ניתוח", "blood test", "lab results", "labs", "doctor", "dietitian", "medication",
  "diabetes", "kidney", "cholesterol", "triglycerides", "thyroid", "pregnan", "breastfeeding", "surgery",
];

// Short messages a fast model answers as well as a strong one: thanks, okay, water, a weight number.
const SIMPLE_PATTERNS: RegExp[] = [
  /^(תודה( רבה)?|סבבה|אוקיי?|אוקי|בסדר|יופי|מעולה|אחלה|מגניב|כן|לא|ok|okay|k|thanks|thank you|thx|great|cool|sure|yes|no)[\s!.🙏👍❤️💪🏽🙂😊]*$/i,
  /^[\s\p{Extended_Pictographic}\u200d\ufe0f\u{1F3FB}-\u{1F3FF}]+$/u,
  // Water only: "שתיתי 2 כוסות מים", "עוד כוס מים", "drank a glass of water".
  /^(שתיתי\s+)?(עוד\s+)?(\d+|כוס|שתי|שלוש|ארבע|חמש)?\s*(כוס|כוסות|בקבוק|בקבוקים)\s+(של\s+)?מים[\s!.💧💪🏽]*$/,
  /^(i\s+)?((drank|had)\s+)?(\d+|a|another|two|three|four|five)?\s*(glass|glasses|bottle|bottles)\s+of\s+water[\s!.💧]*$/i,
  // A weight on its own: "78.5", "שקלתי 78.5 קילו", "weighed 80kg".
  /^((שקלתי|נשקלתי|weighed|weight)\s*:?\s*)?\d{2,3}([.,]\d{1,2})?\s*(ק"?ג|קילו|kg|kgs)?[\s!.]*$/i,
];
const SIMPLE_MAX_CHARS = 60;

const has = (text: string, words: string[]) => {
  const t = text.toLowerCase();
  return words.some((w) => t.includes(w));
};

export function isEmotional(text: string) {
  return has(text, EMOTIONAL);
}
export function isMedical(text: string) {
  return has(text, MEDICAL);
}
export function isSimple(text: string) {
  const t = text.trim();
  if (!t || t.length > SIMPLE_MAX_CHARS) return false;
  return SIMPLE_PATTERNS.some((p) => p.test(t));
}

export interface RouteInput {
  user: UserRow;
  batch: InboxRow[];
  /** What the person sent, as text (voice notes transcribed). */
  text: string;
  /** This person's latest model calls, newest first. */
  recentCalls: ModelCall[];
  /** What this person's turns cost today so far, USD. */
  spentTodayUsd: number;
  now: Date;
}

export function route(cfg: RouterConfig, r: RouteInput): Route {
  const make = (tier: Tier, effort: Effort, reason: RouteReason): Route => ({ tier, model: cfg.models[tier], effort, reason });
  const opus = (reason: RouteReason, effort: Effort = "medium") => make("opus", effort, reason);

  if (!cfg.enabled) return opus("router_off", cfg.opusEffort);

  const hasImage = r.batch.some((b) => b.type === "image");
  const final = r.recentCalls.filter((c) => !c.superseded);

  // Sensitive moments: always the strong model, whatever the cost.
  if (!r.user.onboarding_done) return opus("onboarding");
  if (isEmotional(r.text)) return opus("emotional");
  const last = final[0];
  if (last?.sensitive && r.now.getTime() - new Date(last.created_at).getTime() < STICKY_MS) return opus("sensitive_followup");
  if (isMedical(r.text)) return opus("medical", hasImage ? "high" : "medium");

  // Flood guards: a generous daily cap, and repeated off-topic chat.
  if (r.spentTodayUsd >= cfg.dailyCapUsd) return make("haiku", "low", "daily_cap");
  if (final.length >= OFF_TOPIC_STREAK && final.slice(0, OFF_TOPIC_STREAK).every((c) => c.off_topic)) {
    return make("haiku", "low", "off_topic");
  }

  if (hasImage) return make("sonnet", "medium", "photo");
  if (r.batch.every((b) => b.type === "text" || b.type === "audio") && isSimple(r.text)) return make("haiku", "low", "simple");
  return make("sonnet", "low", "routine");
}

/** The route for redoing a turn on the strong model. */
export function escalate(cfg: RouterConfig, from: Route): Route {
  return { tier: "opus", model: cfg.models.opus, effort: from.effort === "low" ? "medium" : from.effort, reason: "escalated" };
}

// USD per million tokens, Anthropic list prices (Nov 2026). Cache writes are the 5-minute kind (1.25x input).
// Haiku's rate is for prompts up to 100K tokens; ours are far below that.
const PRICES: Record<string, { input: number; output: number; cacheRead: number }> = {
  "claude-opus-5-5": { input: 4, output: 20, cacheRead: 0.2 },
  "claude-sonnet-5-5": { input: 2, output: 10, cacheRead: 0.1 },
  "claude-haiku-5-5": { input: 0.1, output: 0.5, cacheRead: 0.01 },
  // Server-side fallback targets, in case a refusal moved the turn to one of them.
  "claude-opus-5": { input: 5, output: 25, cacheRead: 0.5 },
  "claude-opus-4-8": { input: 5, output: 25, cacheRead: 0.5 },
  "claude-sonnet-5": { input: 2, output: 10, cacheRead: 0.2 },
};

export interface Usage {
  input_tokens: number;
  output_tokens: number;
  cache_read_input_tokens: number;
  cache_creation_input_tokens: number;
}

/** Cost of one call in USD. Unknown models are priced as Opus 5.5, so cost is never under-reported. */
export function costUsd(model: string, u: Usage): number {
  const p = PRICES[model] ?? PRICES["claude-opus-5-5"];
  const usd = u.input_tokens * p.input + u.cache_creation_input_tokens * p.input * 1.25
    + u.cache_read_input_tokens * p.cacheRead + u.output_tokens * p.output;
  return usd / 1_000_000;
}
