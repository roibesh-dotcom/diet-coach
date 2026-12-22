/** The structured output the coach returns each turn (Claude structured outputs, json_schema). */
import type { AgreementConsent, AgreementKind, AgreementMeal, AgreementTemplate, CorrectionKind } from "../types";

export const AGREEMENT_ACTIONS = ["create", "update", "pause", "resume", "cancel"] as const;
export const AGREEMENT_KINDS = ["at_time", "if_no_meal", "once", "if_silent"] as const;
export const AGREEMENT_TEMPLATES = ["agreed_reminder", "meal_checkin", "weigh_in_reminder"] as const;
export const AGREEMENT_MEALS = ["breakfast", "lunch", "dinner", "snack", "any"] as const;

/** A change to the person's agreements (proactive messages), as the coach returns it. */
export interface AgreementChange {
  action: (typeof AGREEMENT_ACTIONS)[number];
  /** The agreement's number from the context, for anything but create. */
  id: number | null;
  kind: AgreementKind | null;
  consent: AgreementConsent | null;
  time: string | null;
  days: number[] | null;
  date: string | null;
  meal: AgreementMeal | null;
  silent_hours: number | null;
  label: string | null;
  purpose: string | null;
  fallback_text: string | null;
  template: AgreementTemplate | null;
  template_param: string | null;
  pause_days: number | null;
}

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
  /** Proactive-message agreements to create or change this turn. */
  agreements: AgreementChange[];
}

const nullable = (schema: Record<string, unknown>) => ({ anyOf: [schema, { type: "null" }] });

export const COACH_OUTPUT_SCHEMA = {
  type: "object",
  additionalProperties: false,
  required: [
    "messages", "coach", "address_as", "profile_updates", "notes_add", "plan", "onboarding_complete",
    "meals", "water_glasses_add", "weight_kg", "flag", "reminders_enabled", "delete_my_data",
    "needs_stronger_model", "sensitive", "off_topic", "correction", "agreements",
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
    agreements: {
      type: "array",
      description: "Changes to the person's proactive-message agreements this turn. Usually empty.",
      items: {
        type: "object",
        additionalProperties: false,
        required: [
          "action", "id", "kind", "consent", "time", "days", "date", "meal", "silent_hours", "label", "purpose",
          "fallback_text", "template", "template_param", "pause_days",
        ],
        properties: {
          // Only "days" may be null: the API allows at most 16 nullable (anyOf) fields in the whole schema, so the
          // others use "none", "" or 0 for "not set". parseCoachOutput turns those back into null.
          action: { type: "string", enum: [...AGREEMENT_ACTIONS] },
          id: { type: "integer", description: "The agreement's number from the context. 0 for create." },
          kind: { type: "string", enum: [...AGREEMENT_KINDS, "none"], description: "\"none\" when not set." },
          consent: { type: "string", enum: ["explicit", "announced", "none"], description: "\"none\" when not set." },
          time: { type: "string", description: "Local time HH:MM (24h), or \"\" when not set." },
          days: { ...nullable({ type: "array", items: { type: "integer" } }), description: "Weekdays, 0 = Sunday. Empty for every day. Null when not changing." },
          date: { type: "string", description: "Local date YYYY-MM-DD, for once. \"\" when not set." },
          meal: { type: "string", enum: [...AGREEMENT_MEALS, "none"], description: "\"none\" when not set." },
          silent_hours: { type: "integer", description: "Hours of silence for if_silent. 0 when not set." },
          label: { type: "string", description: "A few words in the person's language, e.g. 'חלון האכילה נפתח'. \"\" when not set." },
          purpose: { type: "string", description: "One line in English: what the check-in is for and what to ask. \"\" when not set." },
          fallback_text: { type: "string", description: "A complete short message in the coach's voice and the person's language. \"\" when not set." },
          template: { type: "string", enum: [...AGREEMENT_TEMPLATES, "none"], description: "\"none\" when not set." },
          template_param: { type: "string", description: "A few words filling the template's blank, no line breaks. \"\" when not set." },
          pause_days: { type: "integer", description: "Days to pause. 0 means until they resume." },
        },
      },
    },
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
    agreements: Array.isArray(o.agreements)
      ? o.agreements.filter((a) => a && (AGREEMENT_ACTIONS as readonly string[]).includes(a.action)).slice(0, 5).map(unsetToNull)
      : [],
  };
}

/** The schema says "not set" with "none", "" or 0 (see the agreements schema); the app uses null. */
function unsetToNull(a: AgreementChange): AgreementChange {
  const str = <T extends string>(v: T | null | undefined) => (typeof v === "string" && v !== "" && v !== "none" ? v : null);
  const num = (v: number | null | undefined) => (typeof v === "number" && v > 0 ? v : null);
  return {
    action: a.action,
    id: num(a.id),
    kind: str(a.kind),
    consent: str(a.consent),
    time: str(a.time),
    days: Array.isArray(a.days) ? a.days : null,
    date: str(a.date),
    meal: str(a.meal),
    silent_hours: num(a.silent_hours),
    label: str(a.label),
    purpose: str(a.purpose),
    fallback_text: str(a.fallback_text),
    template: str(a.template),
    template_param: str(a.template_param),
    pause_days: num(a.pause_days),
  };
}
