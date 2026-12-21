import type { ModelCall } from "./types";
import type { Tier } from "./coach/router";

const TIERS: Tier[] = ["opus", "sonnet", "haiku"];
const NAMES: Record<Tier, string> = { opus: "Opus", sonnet: "Sonnet", haiku: "Haiku" };

const usd = (n: number) => `$${n < 1 ? n.toFixed(3) : n.toFixed(2)}`;

/**
 * The admin's cost report (spec phase 0): spend by model, redone turns, and how often people corrected
 * each model, so a model that misreads (say, food photos on Sonnet) shows up in the numbers.
 */
export function costReport(calls: ModelCall[], days: number): string {
  if (!calls.length) return `📊 אין קריאות למודל ב-${days} הימים האחרונים.`;
  const byId = new Map(calls.map((c) => [c.id, c]));
  const answers = calls.filter((c) => !c.superseded);
  const total = calls.reduce((s, c) => s + c.cost_usd, 0);
  const corrections = answers.filter((c) => c.correction_kind);

  const lines = [
    `📊 *עלויות, ${days} ימים אחרונים*`,
    `סה"כ ${usd(total)} · ${answers.length} תשובות · ממוצע ${usd(total / Math.max(1, answers.length))} לתשובה`,
    "",
    "*לפי מודל*",
  ];
  for (const t of TIERS) {
    const mine = calls.filter((c) => c.tier === t);
    if (!mine.length) continue;
    const cost = mine.reduce((s, c) => s + c.cost_usd, 0);
    const n = mine.filter((c) => !c.superseded).length;
    const fixed = corrections.filter((c) => c.corrects_call_id != null && byId.get(c.corrects_call_id)?.tier === t).length;
    const rate = n ? Math.round((fixed / n) * 100) : 0;
    lines.push(`• ${NAMES[t]}: ${n} תשובות, ${usd(cost)} (${Math.round((cost / (total || 1)) * 100)}%) · תוקן ${fixed} (${rate}%)`);
  }

  const reasons = new Map<string, number>();
  for (const c of answers) reasons.set(`${c.tier}/${c.reason}`, (reasons.get(`${c.tier}/${c.reason}`) ?? 0) + 1);
  lines.push("", "*למה נבחר המודל*", [...reasons].sort((a, b) => b[1] - a[1]).map(([k, v]) => `${k} ${v}`).join(" · "));

  const escalated = answers.filter((c) => c.reason === "escalated").length;
  const retried = answers.filter((c) => c.reason === "refusal_retry").length;
  lines.push("", `הסלמות ל-Opus: ${escalated} · ניסיון חוזר אחרי סירוב: ${retried}`);

  if (corrections.length) {
    const kinds = new Map<string, number>();
    for (const c of corrections) kinds.set(c.correction_kind!, (kinds.get(c.correction_kind!) ?? 0) + 1);
    lines.push("", `*תיקונים מהמשתמשים: ${corrections.length}*`, [...kinds].map(([k, v]) => `${k} ${v}`).join(" · "));
    for (const c of corrections.slice(-3)) {
      const was = c.corrects_call_id != null ? byId.get(c.corrects_call_id) : undefined;
      lines.push(`- ${was ? `${NAMES[was.tier]}/${was.reason}` : "?"}: ${c.correction_note ?? ""}`);
    }
  }

  const perUser = new Map<string, number>();
  for (const c of calls) perUser.set(c.user_id, (perUser.get(c.user_id) ?? 0) + c.cost_usd);
  const top = [...perUser].sort((a, b) => b[1] - a[1]).slice(0, 3);
  lines.push("", "*לפי משתמש*", top.map(([u, v]) => `…${u.slice(-6)} ${usd(v)}`).join(" · "));
  return lines.join("\n");
}
