/** Copy this file into a new app. It has no dependencies beyond Node. */
import { createHmac, timingSafeEqual } from "node:crypto";

export interface HubMessage {
  event: "message";
  agent_id: string;
  user_id: string;
  message_id: string;
  type: "text" | "image" | "audio" | "unsupported";
  text: string | null;
  media_id: string | null;
  mime_type: string | null;
  language: "en" | "he";
  received_at: string;
}
export interface HubStatus {
  event: "status";
  agent_id: string;
  user_id: string;
  message_id: string;
  status: "delivered" | "read" | "failed";
  error: string | null;
}
export interface Template {
  name: string;
  params: string[];
}

/** Returns the event, or null if it did not really come from the hub. Pass the raw body text. */
export function verifyWebhook(
  rawBody: string,
  timestamp: string | null | undefined,
  signature: string | null | undefined,
  secret: string,
): HubMessage | HubStatus | null {
  if (!timestamp || !signature || !secret) return null;
  if (!(Math.abs(Date.now() / 1000 - Number(timestamp)) < 300)) return null;
  const expected = Buffer.from("sha256=" + createHmac("sha256", secret).update(`${timestamp}.${rawBody}`).digest("hex"));
  const actual = Buffer.from(signature);
  return expected.length === actual.length && timingSafeEqual(expected, actual) ? JSON.parse(rawBody) : null;
}

export class HubClient {
  #url: string;
  #key: string;

  constructor(url: string, apiKey: string) {
    this.#url = url.replace(/\/$/, "");
    this.#key = apiKey;
  }

  async #call(path: string, init: { method?: string; body?: string; headers?: Record<string, string> } = {}): Promise<Response> {
    const res = await fetch(this.#url + path, {
      ...init,
      headers: { ...init.headers, authorization: `Bearer ${this.#key}`, "content-type": "application/json" },
    });
    if (!res.ok) throw new Error(`hub ${res.status}: ${((await res.json().catch(() => ({}))) as any).error ?? "unknown"}`);
    return res;
  }

  /** The fallback template is used when the person has been silent for 24 hours. */
  async sendText(
    userId: string,
    text: string,
    opts: { fallback?: Template; language?: "en" | "he"; idempotencyKey?: string } = {},
  ) {
    const res = await this.#call("/v1/messages", {
      method: "POST",
      headers: opts.idempotencyKey ? { "idempotency-key": opts.idempotencyKey } : {},
      body: JSON.stringify({ user_id: userId, text, fallback_template: opts.fallback, language: opts.language }),
    });
    return (await res.json()) as { message_id: string; status: string };
  }

  async users() {
    const res = await this.#call("/v1/subscriptions");
    return ((await res.json()) as any).subscriptions as
      { user_id: string; status: string; language: "en" | "he"; window_open: boolean }[];
  }

  async downloadMedia(mediaId: string): Promise<{ data: Buffer; mimeType: string }> {
    const res = await this.#call(`/v1/media/${encodeURIComponent(mediaId)}`);
    return { data: Buffer.from(await res.arrayBuffer()), mimeType: res.headers.get("content-type") ?? "" };
  }
}
