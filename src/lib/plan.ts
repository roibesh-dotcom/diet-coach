/**
 * Plan numbers come from formulas, never from the model's guess (design doc, "Plan generation").
 * A registered dietitian should review these formulas and floors before launch.
 */

export type Activity = "sedentary" | "light" | "moderate" | "active" | "very_active";
export type GoalType = "event" | "doctor" | "medical" | "feel_better" | "healthier" | "shape" | "maintain";

const ACTIVITY_FACTOR: Record<Activity, number> = {
  sedentary: 1.2, light: 1.375, moderate: 1.55, active: 1.725, very_active: 1.9,
};

/** Daily deficit as a share of maintenance, by goal. */
const DEFICIT: Record<GoalType, number> = {
  event: 0.22, doctor: 0.18, medical: 0, feel_better: 0.1, healthier: 0, shape: 0.15, maintain: 0,
};

export const FLOOR_KCAL = { female: 1200, male: 1500 } as const;

export interface PlanInput {
  sex: "female" | "male";
  age: number;
  heightCm: number;
  weightKg: number;
  goalWeightKg?: number | null;
  activity: Activity;
  goal: GoalType;
  wantsWeightLoss?: boolean; // for "healthier" / "feel_better", deficit only if they also want to lose weight
}

export interface PlanNumbers {
  bmr: number;
  maintenance: number;
  target: number;
  floorApplied: boolean;
  proteinG: number;
  weeklyLossKg: number; // expected, rough
}

/** Mifflin-St Jeor resting energy. */
export function bmr(sex: "female" | "male", age: number, heightCm: number, weightKg: number): number {
  return 10 * weightKg + 6.25 * heightCm - 5 * age + (sex === "male" ? 5 : -161);
}

export function computePlan(p: PlanInput): PlanNumbers {
  const rest = bmr(p.sex, p.age, p.heightCm, p.weightKg);
  const maintenance = rest * ACTIVITY_FACTOR[p.activity];
  let deficit = DEFICIT[p.goal];
  if ((p.goal === "healthier" || p.goal === "feel_better") && !p.wantsWeightLoss) deficit = 0;
  if ((p.goal === "healthier" || p.goal === "feel_better") && p.wantsWeightLoss) deficit = 0.15;
  const raw = maintenance * (1 - deficit);
  const floor = FLOOR_KCAL[p.sex];
  const target = Math.max(raw, deficit > 0 ? floor : 0);
  // Protein about 1.6 g per kg of goal weight (or current weight), capped.
  const refWeight = p.goalWeightKg && p.goalWeightKg > 30 ? p.goalWeightKg : p.weightKg;
  const proteinG = Math.min(1.6 * refWeight, p.sex === "male" ? 180 : 140);
  const weeklyLossKg = Math.max(0, ((maintenance - target) * 7) / 7700);
  return {
    bmr: Math.round(rest),
    maintenance: round50(maintenance),
    target: round50(target),
    floorApplied: deficit > 0 && raw < floor,
    proteinG: Math.round(proteinG / 5) * 5,
    weeklyLossKg: Math.round(weeklyLossKg * 10) / 10,
  };
}

function round50(n: number) {
  return Math.round(n / 50) * 50;
}

/** Reads the onboarding profile and returns plan numbers once enough is known. */
export function planFromProfile(profile: Record<string, string>, gender: string | null): PlanNumbers | null {
  const sex = (profile.sex || gender) === "male" ? "male" : (profile.sex || gender) === "female" ? "female" : null;
  const age = num(profile.age);
  const heightCm = num(profile.height_cm);
  const weightKg = num(profile.weight_kg);
  if (!sex || !age || !heightCm || !weightKg) return null;
  const activity = (["sedentary", "light", "moderate", "active", "very_active"] as const).find((a) => a === profile.activity_level) ?? "light";
  const goal = (["event", "doctor", "medical", "feel_better", "healthier", "shape", "maintain"] as const).find((g) => g === profile.goal_type) ?? "healthier";
  return computePlan({
    sex, age, heightCm, weightKg, activity, goal,
    goalWeightKg: num(profile.goal_weight_kg),
    wantsWeightLoss: /yes|true|כן/i.test(profile.wants_weight_loss ?? ""),
  });
}

function num(v: string | undefined): number | null {
  if (!v) return null;
  const n = Number(String(v).replace(/[^\d.]/g, ""));
  return Number.isFinite(n) && n > 0 ? n : null;
}
