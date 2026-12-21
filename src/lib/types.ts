export type Lang = "he" | "en";
export type CoachId = "lia" | "lidor";
export type Gender = "female" | "male" | "other";
export type InboxStatus = "pending" | "new" | "processing" | "done" | "failed";

export interface UserRow {
  user_id: string;
  created_at: string;
  language: Lang;
  coach: CoachId | null;
  name: string | null;
  gender: Gender | null;
  profile: Record<string, string>;
  notes: string[];
  plan: string | null;
  onboarding_done: boolean;
  reminders_enabled: boolean;
  is_admin: boolean;
  timezone: string;
  last_inbound_at: string | null;
}

export interface InboxRow {
  id: number;
  user_id: string;
  message_id: string;
  type: "text" | "image" | "audio" | "unsupported";
  text: string | null;
  media_path: string | null;
  mime_type: string | null;
  transcript: string | null;
  received_at: string;
  status: InboxStatus;
}

export interface Meal {
  meal: "breakfast" | "lunch" | "dinner" | "snack";
  description: string;
  calories_est: number | null;
  protein_g: number | null;
  on_plan: boolean;
  logged_at: string;
}

export interface DayLog {
  user_id: string;
  day: string; // YYYY-MM-DD, person's local date
  meals: Meal[];
  water_glasses: number;
  weight_kg: number | null;
}

export interface Turn {
  role: "user" | "assistant";
  content: string;
}

export interface Flag {
  severity: "info" | "concern" | "urgent";
  reason: string;
  excerpt: string | null;
}

export type CorrectionKind = "food_id" | "amount" | "fact" | "tone" | "other";

/** One model call: what it cost and what it was for (spec phase 0). No message text is kept here. */
export interface ModelCall {
  id: number;
  user_id: string;
  created_at: string;
  tier: "haiku" | "sonnet" | "opus";
  model: string;
  effort: "low" | "medium" | "high";
  reason: string;
  input_tokens: number;
  output_tokens: number;
  cache_read_input_tokens: number;
  cache_creation_input_tokens: number;
  cost_usd: number;
  stop_reason: string | null;
  /** True when this call's answer was thrown away and the turn redone (escalation or refusal retry). */
  superseded: boolean;
  /** The model asked for a stronger model on this turn. */
  needs_stronger_model: boolean;
  /** The turn needed emotional or medical care; the next hour stays on Opus. */
  sensitive: boolean;
  off_topic: boolean;
  /** The person corrected the previous answer in this turn. */
  correction_kind: CorrectionKind | null;
  correction_note: string | null;
  /** The call whose answer was corrected. */
  corrects_call_id: number | null;
}
