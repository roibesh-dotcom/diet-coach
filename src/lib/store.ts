import type { Agreement, DayLog, Flag, InboxRow, InboxStatus, Lang, ModelCall, Turn, UserRow } from "./types";

export type NewModelCall = Omit<ModelCall, "id" | "created_at">;
export type NewAgreement = Omit<Agreement, "id" | "created_at" | "status" | "paused_until" | "last_sent_at">;

/** Everything the app keeps, always by the hub's user_id. Supabase in production, memory in tests. */
export interface Store {
  getUser(userId: string): Promise<UserRow | null>;
  /** Creates the person on first contact. Returns the row and whether it is new. */
  ensureUser(userId: string, language: Lang): Promise<{ user: UserRow; created: boolean }>;
  updateUser(userId: string, patch: Partial<Omit<UserRow, "user_id">>): Promise<void>;
  listUsers(): Promise<UserRow[]>;
  /** Removes all of one person's data (inbox, history, logs, flags, media rows). Testing only. */
  deleteUser(userId: string): Promise<void>;

  /** Returns null when message_id was seen before (a repeat from the hub). */
  insertInbox(row: Omit<InboxRow, "id" | "status">): Promise<InboxRow | null>;
  updateInbox(id: number, patch: Partial<Pick<InboxRow, "status" | "media_path" | "transcript" | "text">>): Promise<void>;
  /** True when a later message from the same person is still waiting to be handled. */
  hasNewerOpen(userId: string, id: number): Promise<boolean>;
  hasProcessing(userId: string): Promise<boolean>;
  /** Atomically moves every 'new' message of the person to 'processing' and returns them, oldest first. */
  claimNew(userId: string): Promise<InboxRow[]>;
  setInboxStatus(ids: number[], status: InboxStatus): Promise<void>;

  recentTurns(userId: string, limit: number): Promise<Turn[]>;
  addTurns(userId: string, turns: Turn[]): Promise<void>;

  getDayLog(userId: string, day: string): Promise<DayLog>;
  saveDayLog(log: DayLog): Promise<void>;
  recentDayLogs(userId: string, fromDay: string): Promise<DayLog[]>;

  addFlag(userId: string, flag: Flag): Promise<void>;

  /** Logs one model call (cost, routing, correction signals). Returns its id. */
  addModelCall(call: NewModelCall): Promise<number>;
  /** Marks a call whose answer was thrown away because the turn was redone. */
  markSuperseded(id: number): Promise<void>;
  /** The person's latest calls, newest first. */
  recentModelCalls(userId: string, limit: number): Promise<ModelCall[]>;
  /** All calls since a time, oldest first; one person's when userId is given. */
  modelCallsSince(sinceIso: string, userId?: string): Promise<ModelCall[]>;

  /** Records an unprompted message slot. False if it was already sent that day. */
  claimNudge(userId: string, day: string, slot: string): Promise<boolean>;
  releaseNudge(userId: string, day: string, slot: string): Promise<void>;
  countNudges(userId: string, day: string): Promise<number>;
  /** Unprompted messages sent to the person after a time (to spot ones that went unanswered). */
  countNudgesSince(userId: string, sinceIso: string): Promise<number>;

  /** The person's agreements that are active or paused, oldest first. */
  listAgreements(userId: string): Promise<Agreement[]>;
  addAgreement(a: NewAgreement): Promise<Agreement>;
  updateAgreement(id: number, patch: Partial<Pick<Agreement, "status" | "paused_until" | "last_sent_at" | "time" | "days" | "date" | "meal" | "silent_hours" | "label" | "purpose" | "fallback_text" | "template" | "template_param">>): Promise<void>;
  /** Agreements of one person created since a time, any status (for the announced-per-day limit). */
  agreementsCreatedSince(userId: string, sinceIso: string): Promise<Agreement[]>;

  putMedia(path: string, data: Buffer, mimeType: string): Promise<void>;
  getMedia(path: string): Promise<Buffer>;
  deleteMedia(paths: string[]): Promise<void>;
}

export function emptyDayLog(userId: string, day: string): DayLog {
  return { user_id: userId, day, meals: [], water_glasses: 0, weight_kg: null };
}
