import { verifyWebhook } from "./hub-client";
import type { Deps } from "./deps";
import { ingest, respond } from "./process";

export interface WebhookResult {
  status: number;
  body: unknown;
  /** Work to finish after answering the hub (Next.js `after`). */
  background?: () => Promise<void>;
}

/**
 * Handles one signed event from the WhatsApp hub. Answers fast with `{}`; the reply is sent later
 * with sendText, so slow model calls never hit the hub's 60-second limit.
 */
export async function handleWebhook(
  deps: Deps,
  rawBody: string,
  timestamp: string | null,
  signature: string | null,
): Promise<WebhookResult> {
  const event = verifyWebhook(rawBody, timestamp, signature, deps.webhookSecret);
  if (!event) return { status: 403, body: { error: "bad signature" } };

  if (event.event === "status") {
    if (event.status === "failed") deps.log("hub reports a failed send", { user: event.user_id, error: event.error });
    return { status: 200, body: {} };
  }
  if (event.event !== "message") return { status: 200, body: {} };

  const { store } = deps;
  const { user } = await store.ensureUser(event.user_id, event.language);
  const row = await store.insertInbox({
    user_id: event.user_id,
    message_id: event.message_id,
    type: event.type,
    text: event.text,
    media_path: null,
    mime_type: event.mime_type,
    transcript: null,
    received_at: event.received_at,
  });
  if (!row) return { status: 200, body: {} }; // a repeat of a message already handled

  return {
    status: 200,
    body: {},
    background: async () => {
      await ingest(deps, event, row);
      await respond(deps, user.user_id, row.id);
    },
  };
}
