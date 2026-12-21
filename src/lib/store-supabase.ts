import { createClient, type SupabaseClient } from "@supabase/supabase-js";
import { emptyDayLog, type NewAgreement, type NewModelCall, type Store } from "./store";
import type { Agreement, DayLog, Flag, InboxRow, InboxStatus, Lang, ModelCall, Turn, UserRow } from "./types";

const BUCKET = "media";

function check<T>(res: { data: T; error: { message: string; code?: string } | null }): T {
  if (res.error) throw new Error(`supabase: ${res.error.message}`);
  return res.data;
}

export class SupabaseStore implements Store {
  #db: SupabaseClient;

  constructor(url: string, serviceRoleKey: string) {
    this.#db = createClient(url, serviceRoleKey, { auth: { persistSession: false, autoRefreshToken: false } });
  }

  async getUser(userId: string) {
    return check(await this.#db.from("users").select("*").eq("user_id", userId).maybeSingle()) as UserRow | null;
  }
  async ensureUser(userId: string, language: Lang) {
    const inserted = await this.#db.from("users").insert({ user_id: userId, language }).select("*").maybeSingle();
    if (!inserted.error && inserted.data) return { user: inserted.data as UserRow, created: true };
    if (inserted.error && inserted.error.code !== "23505") throw new Error(`supabase: ${inserted.error.message}`);
    const user = await this.getUser(userId);
    if (!user) throw new Error("supabase: user vanished");
    return { user, created: false };
  }
  async updateUser(userId: string, patch: Partial<UserRow>) {
    check(await this.#db.from("users").update(patch).eq("user_id", userId));
  }
  async listUsers() {
    return check(await this.#db.from("users").select("*")) as UserRow[];
  }
  async deleteUser(userId: string) {
    const rows = check(await this.#db.from("inbox").select("media_path").eq("user_id", userId).not("media_path", "is", null)) as { media_path: string }[];
    if (rows.length) await this.#db.storage.from(BUCKET).remove(rows.map((r) => r.media_path));
    check(await this.#db.from("users").delete().eq("user_id", userId)); // cascades
  }

  async insertInbox(row: Omit<InboxRow, "id" | "status">) {
    const res = await this.#db.from("inbox").insert({ ...row, status: "pending" }).select("*").single();
    if (res.error?.code === "23505") return null; // message_id already seen
    return check(res) as InboxRow;
  }
  async updateInbox(id: number, patch: Partial<InboxRow>) {
    check(await this.#db.from("inbox").update(patch).eq("id", id));
  }
  async hasNewerOpen(userId: string, id: number) {
    const res = await this.#db.from("inbox").select("id", { count: "exact", head: true })
      .eq("user_id", userId).gt("id", id).in("status", ["pending", "new"]);
    if (res.error) throw new Error(`supabase: ${res.error.message}`);
    return (res.count ?? 0) > 0;
  }
  async hasProcessing(userId: string) {
    // A batch stuck in 'processing' for 5 minutes is treated as dead, so it can't block the person forever.
    const since = new Date(Date.now() - 5 * 60_000).toISOString();
    const res = await this.#db.from("inbox").select("id", { count: "exact", head: true })
      .eq("user_id", userId).eq("status", "processing").gt("created_at", since);
    if (res.error) throw new Error(`supabase: ${res.error.message}`);
    return (res.count ?? 0) > 0;
  }
  async claimNew(userId: string) {
    // A single UPDATE ... WHERE status = 'new' RETURNING is atomic, so two workers can't claim the same row.
    const rows = check(await this.#db.from("inbox").update({ status: "processing" })
      .eq("user_id", userId).eq("status", "new").select("*")) as InboxRow[];
    return rows.sort((a, b) => a.id - b.id);
  }
  async setInboxStatus(ids: number[], status: InboxStatus) {
    if (ids.length) check(await this.#db.from("inbox").update({ status }).in("id", ids));
  }

  async recentTurns(userId: string, limit: number) {
    const rows = check(await this.#db.from("turns").select("role, content").eq("user_id", userId)
      .order("id", { ascending: false }).limit(limit)) as Turn[];
    return rows.reverse();
  }
  async addTurns(userId: string, turns: Turn[]) {
    if (turns.length) check(await this.#db.from("turns").insert(turns.map((t) => ({ ...t, user_id: userId }))));
  }

  async getDayLog(userId: string, day: string) {
    const row = check(await this.#db.from("day_logs").select("*").eq("user_id", userId).eq("day", day).maybeSingle()) as DayLog | null;
    return row ? { ...row, weight_kg: row.weight_kg == null ? null : Number(row.weight_kg) } : emptyDayLog(userId, day);
  }
  async saveDayLog(log: DayLog) {
    check(await this.#db.from("day_logs").upsert(log, { onConflict: "user_id,day" }));
  }
  async recentDayLogs(userId: string, fromDay: string) {
    const rows = check(await this.#db.from("day_logs").select("*").eq("user_id", userId).gte("day", fromDay).order("day")) as DayLog[];
    return rows.map((r) => ({ ...r, weight_kg: r.weight_kg == null ? null : Number(r.weight_kg) }));
  }

  async addFlag(userId: string, flag: Flag) {
    check(await this.#db.from("flags").insert({ ...flag, user_id: userId }));
  }

  async addModelCall(call: NewModelCall) {
    const row = check(await this.#db.from("model_calls").insert(call).select("id").single()) as { id: number };
    return Number(row.id);
  }
  async markSuperseded(id: number) {
    check(await this.#db.from("model_calls").update({ superseded: true }).eq("id", id));
  }
  async recentModelCalls(userId: string, limit: number) {
    const rows = check(await this.#db.from("model_calls").select("*").eq("user_id", userId)
      .order("id", { ascending: false }).limit(limit)) as ModelCall[];
    return rows.map(numericCall);
  }
  async modelCallsSince(sinceIso: string, userId?: string) {
    let q = this.#db.from("model_calls").select("*").gte("created_at", sinceIso);
    if (userId) q = q.eq("user_id", userId);
    const rows = check(await q.order("id").limit(50_000)) as ModelCall[];
    return rows.map(numericCall);
  }

  async claimNudge(userId: string, day: string, slot: string) {
    const res = await this.#db.from("nudges").insert({ user_id: userId, day, slot });
    if (res.error?.code === "23505") return false;
    check(res);
    return true;
  }
  async releaseNudge(userId: string, day: string, slot: string) {
    check(await this.#db.from("nudges").delete().eq("user_id", userId).eq("day", day).eq("slot", slot));
  }
  async countNudges(userId: string, day: string) {
    const res = await this.#db.from("nudges").select("slot", { count: "exact", head: true }).eq("user_id", userId).eq("day", day);
    if (res.error) throw new Error(`supabase: ${res.error.message}`);
    return res.count ?? 0;
  }
  async countNudgesSince(userId: string, sinceIso: string) {
    const res = await this.#db.from("nudges").select("slot", { count: "exact", head: true }).eq("user_id", userId).gt("sent_at", sinceIso);
    if (res.error) throw new Error(`supabase: ${res.error.message}`);
    return res.count ?? 0;
  }

  async listAgreements(userId: string) {
    const rows = check(await this.#db.from("agreements").select("*").eq("user_id", userId)
      .in("status", ["active", "paused"]).order("id")) as Agreement[];
    return rows.map(numericAgreement);
  }
  async addAgreement(a: NewAgreement) {
    return numericAgreement(check(await this.#db.from("agreements").insert(a).select("*").single()) as Agreement);
  }
  async updateAgreement(id: number, patch: Partial<Agreement>) {
    check(await this.#db.from("agreements").update(patch).eq("id", id));
  }
  async agreementsCreatedSince(userId: string, sinceIso: string) {
    const rows = check(await this.#db.from("agreements").select("*").eq("user_id", userId).gte("created_at", sinceIso)) as Agreement[];
    return rows.map(numericAgreement);
  }

  async putMedia(path: string, data: Buffer, mimeType: string) {
    const res = await this.#db.storage.from(BUCKET).upload(path, data, { contentType: mimeType, upsert: true });
    if (res.error) throw new Error(`supabase storage: ${res.error.message}`);
  }
  async getMedia(path: string) {
    const res = await this.#db.storage.from(BUCKET).download(path);
    if (res.error || !res.data) throw new Error(`supabase storage: ${res.error?.message ?? "no data"}`);
    return Buffer.from(await res.data.arrayBuffer());
  }
  async deleteMedia(paths: string[]) {
    if (!paths.length) return;
    const res = await this.#db.storage.from(BUCKET).remove(paths);
    if (res.error) throw new Error(`supabase storage: ${res.error.message}`);
  }
}

/** Postgres bigint and numeric come back as strings. */
function numericCall(c: ModelCall): ModelCall {
  return {
    ...c, id: Number(c.id), cost_usd: Number(c.cost_usd),
    corrects_call_id: c.corrects_call_id == null ? null : Number(c.corrects_call_id),
  };
}

function numericAgreement(a: Agreement): Agreement {
  return { ...a, id: Number(a.id), days: (a.days ?? []).map(Number), silent_hours: a.silent_hours == null ? null : Number(a.silent_hours) };
}
