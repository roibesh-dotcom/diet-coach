/** The structured output the coach returns each turn (Claude structured outputs, json_schema). */
import type { CorrectionKind } from "../types";

export const CORRECTION_KINDS = ["food_id", "amount", "fact", "tone", "other"] as const;

export const PROFILE_FIELDS = [
  "name", "sex", "age", "height_cm", "weight_kg", "goal_weight_kg", "goal_type", "goal_details", "event_date",
  "wants_weight_loss", "weight_history", "consent", "medical_conditions", "medications", "pregnancy",
  "eating_disorder_history", "professional_plan", "activity_level", "work_schedule", "household", "sleep",
  "coffee_alcohol", "keeps_shabbat", "kosher", "diet_style", "allergies", "dislikes", "favorites",
  "typical_day", "wanted_diet", "weigh_day", "other",
] as const;
export type ProfileField = (typeof PROFILE_FIELDS)[number];

export interface CoachOutput {
  messages: string[];
  coach: "lia" | "lidor" | null;
  address_as: "female" | "male" | null;
  profile_updates: { field: ProfileField; value: string }[];
  notes_add: string[];
  plan: string | null;
  onboarding_complete: boolean;
  meals: {
    meal: "breakfast" | "lunch" | "dinner" | "snack";
    description: string;
    calories_est: number | null;
    protein_g: number | null;
    on_plan: boolean;
  }[];
  water_glasses_add: number;
  weight_kg: number | null;
  flag: { severity: "info" | "concern" | "urgent"; reason: string } | null;
  reminders_enabled: boolean | null;
  delete_my_data: boolean;
  /** Routing signals (model routing spec). */
  needs_stronger_model: boolean;
  sensitive: boolean;
  off_topic: boolean;
  correction: { kind: CorrectionKind; note: string } | null;
}

const nullable = (schema: Record<string, unknown>) => ({ anyOf: [schema, { type: "null" }] });

export const COACH_OUTPUT_SCHEMA = {
  type: "object",
  additionalProperties: false,
  required: [
    "messages", "coach", "address_as", "profile_updates", "notes_add", "plan", "onboarding_complete",
    "meals", "water_glasses_add", "weight_kg", "flag", "reminders_enabled", "delete_my_data",
    "needs_stronger_model", "sensitive", "off_topic", "correction",
  ],
  properties: {
    messages: { type: "array", items: { type: "string" }, description: "1 to 3 WhatsApp messages to send, in order." },
    coach: nullable({ type: "string", enum: ["lia", "lidor"] }),
    address_as: { ...nullable({ type: "string", enum: ["female", "male"] }), description: "Set when you learn how to address the person." },
    profile_updates: {
      type: "array",
      description: "Facts learned this turn. Values are short plain text. Numbers without units (kg, cm, years).",
      items: {
        type: "object",
        additionalProperties: false,
        required: ["field", "value"],
        properties: {
          field: { type: "string", enum: [...PROFILE_FIELDS] },
          value: { type: "string" },
        },
      },
    },
    notes_add: { type: "array", items: { type: "string" }, description: "Lasting facts worth remembering that don't fit a profile field." },
    plan: { ...nullable({ type: "string" }), description: "The full plan text when it is created or changed, otherwise null." },
    onboarding_complete: { type: "boolean" },
    meals: {
      type: "array",
      items: {
        type: "object",
        additionalProperties: false,
        required: ["meal", "description", "calories_est", "protein_g", "on_plan"],
        properties: {
          meal: { type: "string", enum: ["breakfast", "lunch", "dinner", "snack"] },
          description: { type: "string" },
          calories_est: nullable({ type: "number" }),
          protein_g: nullable({ type: "number" }),
          on_plan: { type: "boolean" },
        },
      },
    },
    water_glasses_add: { type: "integer" },
    weight_kg: nullable({ type: "number" }),
    flag: nullable({
      type: "object",
      additionalProperties: false,
      required: ["severity", "reason"],
      properties: {
        severity: { type: "string", enum: ["info", "concern", "urgent"] },
        reason: { type: "string", description: "One line for the human reviewer, in English." },
      },
    }),
    reminders_enabled: nullable({ type: "boolean" }),
    delete_my_data: { type: "boolean" },
    needs_stronger_model: { type: "boolean", description: "Only when the context says escalation is available: true to have a stronger model redo this turn." },
    sensitive: { type: "boolean", description: "True when this turn needed emotional or medical care." },
    off_topic: { type: "boolean", description: "True when the person's message is not about food, diet, weight or the feelings around them." },
    correction: nullable({
      type: "object",
      additionalProperties: false,
      required: ["kind", "note"],
      properties: {
        kind: { type: "string", enum: [...CORRECTION_KINDS] },
        note: { type: "string", description: "One line in English: what the coach got wrong." },
      },
    }),
  },
} as const;

/** Defensive parse: the API enforces the schema, but never trust a cast blindly. */
export function parseCoachOutput(text: string): CoachOutput {
  const o = JSON.parse(text) as Partial<CoachOutput>;
  const messages = Array.isArray(o.messages) ? o.messages.filter((m) => typeof m === "string" && m.trim()) : [];
  if (!messages.length) throw new Error("coach returned no messages");
  return {
    messages,
    coach: o.coach === "lia" || o.coach === "lidor" ? o.coach : null,
    address_as: o.address_as === "female" || o.address_as === "male" ? o.address_as : null,
    profile_updates: Array.isArray(o.profile_updates)
      ? o.profile_updates.filter((u) => u && (PROFILE_FIELDS as readonly string[]).includes(u.field) && typeof u.value === "string")
      : [],
    notes_add: Array.isArray(o.notes_add) ? o.notes_add.filter((n) => typeof n === "string" && n.trim()) : [],
    plan: typeof o.plan === "string" && o.plan.trim() ? o.plan : null,
    onboarding_complete: o.onboarding_complete === true,
    meals: Array.isArray(o.meals) ? o.meals.filter((m) => m && typeof m.description === "string") : [],
    water_glasses_add: Number.isInteger(o.water_glasses_add) ? Math.max(0, Math.min(20, o.water_glasses_add!)) : 0,
    weight_kg: typeof o.weight_kg === "number" && o.weight_kg > 25 && o.weight_kg < 350 ? o.weight_kg : null,
    flag: o.flag && typeof o.flag.reason === "string" ? o.flag : null,
    reminders_enabled: typeof o.reminders_enabled === "boolean" ? o.reminders_enabled : null,
    delete_my_data: o.delete_my_data === true,
    needs_stronger_model: o.needs_stronger_model === true,
    sensitive: o.sensitive === true,
    off_topic: o.off_topic === true,
    correction: o.correction && (CORRECTION_KINDS as readonly string[]).includes(o.correction.kind)
      ? { kind: o.correction.kind, note: typeof o.correction.note === "string" ? o.correction.note.slice(0, 300) : "" }
      : null,
  };
}
