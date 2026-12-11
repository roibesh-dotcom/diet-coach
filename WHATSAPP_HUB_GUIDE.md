# Guide: connecting an app ("agent") to the WhatsApp hub

This guide is written for Claude Code (or a developer) building a new app, such as the dietary bot,
that talks to people on WhatsApp through the family WhatsApp hub.

**To use it in a new project:** copy `WHATSAPP_HUB_GUIDE.md` and `hub-client.ts` from this folder into
the project, and add this line to the project's `CLAUDE.md`:

> This app talks to WhatsApp only through the WhatsApp hub. Follow `WHATSAPP_HUB_GUIDE.md`.

---

## 1. What the hub is

The hub is a small server that owns the WhatsApp connection, so apps never touch Meta or WhatsApp directly.

- **Live address:** `https://whatsapp-hub-sigma.vercel.app` (health check: `/healthz`)
- **Code:** private GitHub repo `roibesh-dotcom/whatsapp-hub`, hosted on Vercel (account roi.besh), with a
  Supabase Postgres database. Pushing to `main` deploys it.

```
Person's WhatsApp ──► Meta ──► Hub ──(signed POST)──► Your app's /whatsapp
                                 ▲                         │
                                 └──── POST /v1/messages ◄─┘   (or a reply in the response)
```

**The hub does:** receive and send WhatsApp messages; keep a list of who has joined which app; the
JOIN / STOP / START words; WhatsApp's 24-hour rule and templates; retries (up to about 24 hours);
duplicate filtering; storing photos and voice notes for download; and signing everything it sends you.

**The hub does not:** schedule reminders, store your app's data, understand messages, call AI, or
transcribe voice notes. All of that belongs in your app.

## 2. Separation rules (must follow)

- Each app is a separate **agent** with its own key. An app can only see and message its own users.
- People are identified by `user_id`, which is **different in every app** for the same person. You never
  receive phone numbers. Don't ask people for them.
- Store and load **everything** by `user_id`: meals, settings, reminders, and AI conversation history.
  Never put two people's data in the same AI prompt or the same record.
- Don't share databases, tables or keys with other apps, including the hub's database.
- Keep the app to one job. **WhatsApp bans general-purpose AI assistants.** A diet bot that only
  talks about food, meals and the person's diet is fine. Politely decline unrelated requests.

## 3. Settings your app needs

Put these three in the app's `.env` (never commit them), and in its hosting settings:

```
HUB_URL=https://whatsapp-hub-sigma.vercel.app
HUB_API_KEY=...          # from the hub owner, see section 9
HUB_WEBHOOK_SECRET=...   # from the hub owner, see section 9
```

## 4. Receiving messages

Your app must have a public **https** address with a `POST` endpoint, by convention `/whatsapp`. The hub
sends one event per request.

1. Read the **raw** body text. Don't parse it first; the signature covers the exact text.
2. Call `verifyWebhook(rawBody, headers["x-hub-timestamp"], headers["x-hub-signature"], HUB_WEBHOOK_SECRET)`
   from `hub-client.ts`. If it returns `null`, answer **403** and stop.
3. Answer **200** within **60 seconds**. Either:
   - include a reply: `{"reply": "text to send back"}` (fastest and simplest), or
   - answer `{}`, then send messages later with `sendText` (section 5).
4. Any other status, or no answer in 60 seconds, counts as a failure. The hub retries the same event
   later, for up to about 24 hours, so a short outage loses nothing.

Signature details, if you can't use `hub-client.ts`: the signature is
`"sha256=" + hex(HMAC-SHA256(secret, timestamp + "." + rawBody))`. Reject timestamps more than 5 minutes old.

**Message event:**

```json
{
  "event": "message",
  "agent_id": "...",
  "user_id": "sub_...",
  "message_id": "msg_...",
  "type": "text",
  "text": "I had a salad for lunch",
  "media_id": null,
  "mime_type": null,
  "language": "en",
  "received_at": "2026-12-11T12:30:00.000Z"
}
```

- `type` is `text`, `image`, `audio` (voice note) or `unsupported` (stickers, video, location and so on;
  tell the person what you can handle).
- For `image`, `text` holds the photo's caption, if any.
- `language` is `en` or `he`: the person's preferred language as set in the hub (English unless set
  when they were added). It isn't detected from the message, so answer in the language the message is
  actually written in. Hebrew text arrives as normal UTF-8.

**Status event** (sent for messages your app sent):

```json
{ "event": "status", "agent_id": "...", "user_id": "sub_...", "message_id": "msg_...",
  "status": "delivered", "error": null }
```

`status` is `delivered`, `read` or `failed`. Answer 200 with `{}`. Replies to status events are ignored.

**Duplicates:** the same event can arrive more than once. Keep the `message_id`s you've handled and skip
repeats, ideally in the same database transaction as the work.

## 5. Sending messages

```ts
import { HubClient } from "./hub-client.ts";
const hub = new HubClient(process.env.HUB_URL!, process.env.HUB_API_KEY!);

await hub.sendText(userId, "Time for lunch! What are you having?", {
  fallback: { name: "meal_reminder", params: ["lunch"] }, // used if the 24-hour window is closed
  idempotencyKey: `lunch-reminder:${userId}:2026-12-11`,   // makes retries safe
});
```

Raw HTTP: `POST {HUB_URL}/v1/messages` with `Authorization: Bearer {HUB_API_KEY}` and JSON
`{"user_id", "text", "fallback_template": {"name", "params"}, "language"}`. An optional
`Idempotency-Key` header makes a repeated request return the first result instead of sending twice.

- Answer **202** `{"message_id", "status": "queued"}`. Sending happens in the background; a `status`
  event follows.
- Text is at most 4096 characters. WhatsApp formatting works: `*bold*`, `_italic_`, `~strike~`.
- Text only for now: the hub can't send pictures, buttons or lists.

**Errors** (thrown by `HubClient` as `hub <status>: <error>`):

| Status | error | Meaning |
|---|---|---|
| 400 | `invalid_text`, `invalid_template`, `invalid_language`, `user_id_required`, `text_or_template_required` | Fix the request |
| 400 | `unknown_template` | That template isn't registered for this app (section 7) |
| 401 | `unauthorized` | Wrong or missing `HUB_API_KEY` |
| 404 | `user_not_found` | Not one of this app's users |
| 409 | `window_closed` | 24 hours of silence and no `fallback` given |
| 409 | `opted_out` / `disabled` | The person sent STOP or was removed. Don't retry; stop scheduling for them |
| 409 | `no_number` | The app has no WhatsApp number yet (section 9) |
| 409 | `idempotency_key_reused` | The same key was used for another person |

## 6. Other hub calls

- `hub.users()` → `GET /v1/subscriptions`: the app's people, with `user_id`, `status`
  (`active`, `opted_out`, `disabled`), `language` and `window_open` (whether free text can be sent now).
  Use it to know who to remind, and whether a reminder needs its template.
- `hub.downloadMedia(media_id)` → `GET /v1/media/{media_id}`: returns the photo or voice-note bytes and
  their type. **Download promptly**: the hub doesn't keep media, it fetches it from WhatsApp, which
  deletes it after a while. Store anything you need long-term yourself.
- `POST /v1/invites` → `{"code", "expires_at"}`: a fresh join code (valid 7 days) to give a new person.
  They send `JOIN <code>` to the app's WhatsApp number.

## 7. WhatsApp's 24-hour rule and templates

- Free text can only be sent within **24 hours of the person's last message**.
- After that, WhatsApp only allows **pre-approved templates**. Templates are created by the hub owner in
  Meta's WhatsApp Manager (category **Utility**, one per language: English and Hebrew), approved by Meta,
  then registered in the hub (section 9).
- Template text is fixed. Only the `{{1}}`, `{{2}}`... values change, and they're filled from `params` in
  order. Params can't contain line breaks.
- Design reminders so they work as a template, for example: "Reminder: it's time to log your {{1}}.
  Reply with what you ate." A person's reply reopens the 24-hour window.
- Always pass a `fallback` with scheduled messages. The hub uses free text when the window is open and
  the template when it's closed.
- Templates beyond Meta's free allowance cost money, so keep scheduled messages few and useful.

## 8. Joining, stopping and languages (handled by the hub)

- A person joins by sending `JOIN <code>` to the app's number; the hub confirms in English and Hebrew.
  Your app doesn't see JOIN messages. Its first event for that person is their next message, so greet
  new `user_id`s and set them up then.
- `STOP` / `הסר` stops all messages from that app; `START` / `התחל` resumes. The hub answers these itself.
  After STOP, sends fail with `409 opted_out`.
- Messages from people who haven't joined never reach the app.

## 9. Adding a new app to the hub (done in the hub project, not the app)

These commands run from the hub's own project folder, which holds the hub's private settings. Ask the
hub owner (or the Claude session working on the hub) to run them:

```
npm run hub -- agent create diet --webhook https://<diet-app>.vercel.app/whatsapp
npm run hub -- channel add diet --phone-number-id <id>
npm run hub -- template add diet meal_reminder --wa-name meal_reminder --lang en
npm run hub -- template add diet meal_reminder --wa-name meal_reminder_he --lang he
npm run hub -- invite diet
```

- `agent create` prints `HUB_API_KEY` and `HUB_WEBHOOK_SECRET` **once**. Put them straight into the app's
  `.env` and hosting settings.
- Change the address later with `agent set-webhook diet --webhook <url>`. Replace a leaked key with
  `agent rotate-key diet`.
- Watch traffic with `logs diet`. Add a person directly with `user add diet <phone> --lang he`.

**WhatsApp numbers:** each app has its own number, and each number belongs to one app. That's what keeps
conversations separate. Right now the only number is Meta's **test number** (+1 555 630 8687), which can
message at most 5 people. It's attached to the built-in `echo` test bot, so it has to be moved to the
diet app first. Meta allows 2 numbers until the business is verified, then 20. A real number (a spare SIM
or virtual number that isn't already on WhatsApp) is needed before inviting more family members.

## 10. Reminders and other scheduled messages

The hub doesn't schedule. The app decides when to message whom and calls `sendText` at that time:

- Keep each person's reminder times and time zone (Israel: `Asia/Jerusalem`) in the app's database,
  by `user_id`.
- On Vercel, use **Vercel Schedules** (or a minutely job) to call a protected route that sends due
  reminders. Vercel Hobby's classic cron jobs run only once a day. Another option is a database
  scheduler such as Supabase `pg_cron` in the app's **own** database.
- Use an `idempotencyKey` per reminder (for example `reminder:<user_id>:<date>:<slot>`), so a retried job
  never sends twice.
- Skip people whose status isn't `active`.

## 11. Photos and voice notes

- **Photos:** download with `downloadMedia`, then send the bytes to a vision-capable AI model (for food:
  what's in the meal and roughly how much). Confirm with the person rather than guessing silently.
- **Voice notes:** WhatsApp sends `audio/ogg` (Opus). Transcribe with an online speech-to-text service
  that supports Hebrew and English; Vercel functions can't run a local speech model. Then treat the
  transcript like a text message.
- These AI services cost money per use. Set a monthly spending cap with the provider.

## 12. Testing

- **Locally:** run the app and send it fake signed events. Build the body, then sign
  `timestamp + "." + body` with `HUB_WEBHOOK_SECRET` as in section 4. Test with Hebrew text, an image
  event, an audio event, a status event, a duplicate `message_id`, and a bad signature (must be 403).
- **For real:** deploy, have the hub owner register the address (section 9), join with an invite code from
  a phone, and message the number. `logs diet` in the hub project shows each message and its status.
- The app's address must be public. Turn off Vercel deployment protection for the production address,
  or the hub's requests get a login page.

## 13. Costs and limits

- The hub (Vercel Hobby + Supabase free) is free.
- WhatsApp: replies inside the 24-hour window are free up to 1,000 per number per month. Templates and
  anything beyond that may be charged.
- Supabase's free plan may pause the hub's database after about a week of low activity. If the bot goes
  quiet, resume it in the Supabase dashboard.
- AI (understanding meals, photos and voice notes) will be the main cost. Choose a sensible model and set
  a monthly cap.

## 14. Minimal example (Node, no framework)

```ts
import { createServer } from "node:http";
import { verifyWebhook } from "./hub-client.ts";

const secret = process.env.HUB_WEBHOOK_SECRET ?? "";

createServer(async (req, res) => {
  let body = "";
  req.setEncoding("utf8");
  for await (const chunk of req) body += chunk;
  const event = verifyWebhook(body, req.headers["x-hub-timestamp"] as string,
    req.headers["x-hub-signature"] as string, secret);
  if (!event) return void res.writeHead(403).end();
  res.setHeader("content-type", "application/json");
  if (event.event !== "message") return void res.end("{}");
  // Look up this person's data by event.user_id only, skip repeated event.message_id, then:
  const reply = event.language === "he" ? "קיבלתי!" : "Got it!";
  res.end(JSON.stringify({ reply }));
}).listen(Number(process.env.PORT || 4000));
```

With Hono or Next.js the steps are the same: read the raw body with `await request.text()`, verify, then
return JSON.
