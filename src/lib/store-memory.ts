import { emptyDayLog, type NewModelCall, type Store } from "./store";
import type { DayLog, Flag, InboxRow, InboxStatus, Lang, ModelCall, Turn, UserRow } from "./types";

/** In-memory Store for tests and local experiments. */
export class MemoryStore implements Store {
  users = new Map<string, UserRow>();
  inbox: InboxRow[] = [];
  turns = new Map<string, Turn[]>();
  logs = new Map<string, DayLog>();
  flags: (Flag & { user_id: string })[] = [];
  nudges = new Set<string>();
  media = new Map<string, Buffer>();
  modelCalls: ModelCall[] = [];
  /** Clock for created_at on model calls; tests can move it. */
  clock: () => Date = () => new Date();
  #nextId = 1;
  #nextCallId = 1;

  async getUser(userId: string) {
    return this.users.get(userId) ?? null;
  }
  async ensureUser(userId: string, language: Lang) {
    const existing = this.users.get(userId);
    if (existing) return { user: existing, created: false };
    const user: UserRow = {
      user_id: userId, created_at: new Date().toISOString(), language, coach: null, name: null, gender: null,
      profile: {}, notes: [], plan: null, onboarding_done: false, reminders_enabled: true, is_admin: false,
      timezone: "Asia/Jerusalem", last_inbound_at: null,
    };
    this.users.set(userId, user);
    return { user, created: true };
  }
  async updateUser(userId: string, patch: Partial<UserRow>) {
    const u = this.users.get(userId);
    if (u) this.users.set(userId, { ...u, ...patch });
  }
  async listUsers() {
    return [...this.users.values()];
  }
  async deleteUser(userId: string) {
    this.users.delete(userId);
    this.inbox = this.inbox.filter((r) => r.user_id !== userId);
    this.turns.delete(userId);
    for (const k of [...this.logs.keys()]) if (k.startsWith(userId + "|")) this.logs.delete(k);
    this.flags = this.flags.filter((f) => f.user_id !== userId);
    this.modelCalls = this.modelCalls.filter((c) => c.user_id !== userId);
  }

  async insertInbox(row: Omit<InboxRow, "id" | "status">) {
    if (this.inbox.some((r) => r.message_id === row.message_id)) return null;
    const full: InboxRow = { ...row, id: this.#nextId++, status: "pending" };
    this.inbox.push(full);
    return { ...full };
  }
  async updateInbox(id: number, patch: Partial<InboxRow>) {
    const r = this.inbox.find((x) => x.id === id);
    if (r) Object.assign(r, patch);
  }
  async hasNewerOpen(userId: string, id: number) {
    return this.inbox.some((r) => r.user_id === userId && r.id > id && (r.status === "pending" || r.status === "new"));
  }
  async hasProcessing(userId: string) {
    return this.inbox.some((r) => r.user_id === userId && r.status === "processing");
  }
  async claimNew(userId: string) {
    const rows = this.inbox.filter((r) => r.user_id === userId && r.status === "new").sort((a, b) => a.id - b.id);
    rows.forEach((r) => (r.status = "processing"));
    return rows.map((r) => ({ ...r }));
  }
  async setInboxStatus(ids: number[], status: InboxStatus) {
    for (const r of this.inbox) if (ids.includes(r.id)) r.status = status;
  }

  async recentTurns(userId: string, limit: number) {
    return (this.turns.get(userId) ?? []).slice(-limit);
  }
  async addTurns(userId: string, turns: Turn[]) {
    this.turns.set(userId, [...(this.turns.get(userId) ?? []), ...turns]);
  }

  async getDayLog(userId: string, day: string) {
    return structuredClone(this.logs.get(`${userId}|${day}`) ?? emptyDayLog(userId, day));
  }
  async saveDayLog(log: DayLog) {
    this.logs.set(`${log.user_id}|${log.day}`, structuredClone(log));
  }
  async recentDayLogs(userId: string, fromDay: string) {
    return [...this.logs.values()].filter((l) => l.user_id === userId && l.day >= fromDay).sort((a, b) => a.day.localeCompare(b.day));
  }

  async addFlag(userId: string, flag: Flag) {
    this.flags.push({ ...flag, user_id: userId });
  }

  async addModelCall(call: NewModelCall) {
    const id = this.#nextCallId++;
    this.modelCalls.push({ ...call, id, created_at: this.clock().toISOString() });
    return id;
  }
  async markSuperseded(id: number) {
    const c = this.modelCalls.find((x) => x.id === id);
    if (c) c.superseded = true;
  }
  async recentModelCalls(userId: string, limit: number) {
    return this.modelCalls.filter((c) => c.user_id === userId).slice(-limit).reverse().map((c) => ({ ...c }));
  }
  async modelCallsSince(sinceIso: string, userId?: string) {
    return this.modelCalls.filter((c) => c.created_at >= sinceIso && (!userId || c.user_id === userId)).map((c) => ({ ...c }));
  }

  async claimNudge(userId: string, day: string, slot: string) {
    const k = `${userId}|${day}|${slot}`;
    if (this.nudges.has(k)) return false;
    this.nudges.add(k);
    return true;
  }
  async releaseNudge(userId: string, day: string, slot: string) {
    this.nudges.delete(`${userId}|${day}|${slot}`);
  }
  async countNudges(userId: string, day: string) {
    return [...this.nudges].filter((k) => k.startsWith(`${userId}|${day}|`)).length;
  }

  async putMedia(path: string, data: Buffer) {
    this.media.set(path, data);
  }
  async getMedia(path: string) {
    const d = this.media.get(path);
    if (!d) throw new Error(`media not found: ${path}`);
    return d;
  }
  async deleteMedia(paths: string[]) {
    for (const p of paths) this.media.delete(p);
  }
}
