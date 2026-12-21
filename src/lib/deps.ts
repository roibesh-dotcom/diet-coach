import type { Coach } from "./coach/engine";
import type { Writer } from "./coach/writer";
import type { RouterConfig } from "./coach/router";
import type { Store } from "./store";
import type { Transcriber } from "./transcribe";
import type { Template } from "./hub-client";

/** The hub calls the app makes. HubClient fits this; tests pass a fake. */
export interface Hub {
  sendText(
    userId: string,
    text: string,
    opts?: { fallback?: Template; language?: "en" | "he"; idempotencyKey?: string },
  ): Promise<{ message_id: string; status: string }>;
  downloadMedia(mediaId: string): Promise<{ data: Buffer; mimeType: string }>;
  users(): Promise<{ user_id: string; status: string; language: "en" | "he"; window_open: boolean }[]>;
}

export interface Deps {
  store: Store;
  hub: Hub;
  coach: Coach;
  /** Writes proactive messages at send time with a cheap model. Without it, the fixed text is sent. */
  writer?: Writer;
  /** Which model answers which turn (model routing spec). */
  router: RouterConfig;
  transcribe: Transcriber;
  webhookSecret: string;
  adminClaimCode?: string;
  allowReset?: boolean;
  /** How long to wait for more messages from the same person before answering. */
  debounceMs: number;
  sleep: (ms: number) => Promise<void>;
  now: () => Date;
  log: (msg: string, extra?: unknown) => void;
}
