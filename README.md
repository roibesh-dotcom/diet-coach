# Lia & Lidor: WhatsApp diet coach

Two coach personas, Lia (female) and Lidor (male), with one coaching brain on Claude. Hebrew and English.
The app talks to WhatsApp only through the WhatsApp hub (`WHATSAPP_HUB_GUIDE.md`).

```
Person ─ WhatsApp ─ Meta ─ Hub ──signed POST──► /whatsapp ──► inbox (Supabase)
                                                     │  after(): download photo / transcribe voice
                                                     │  wait 4 s for more messages, then one coach turn
                                                     ▼
                     router ──► Claude Haiku / Sonnet / Opus 5.5 (structured JSON output)
                                                     │  reply + profile, meals, water, weight, flags
                                                     ▼
                              Supabase (users, day_logs, turns, flags)  ──► hub.sendText()
Supabase pg_cron every 15 min ──► /api/cron/nudges ──► morning / evening / night / miss-you messages
```

## What's in v1

- **Onboarding** as a conversation: coach choice, consent, the "why", body, medical screening, lifestyle,
  food, a diet they want reviewed, the plan, the rules, kickoff (`src/lib/coach/prompt.ts`).
- **Plan numbers by formula** (Mifflin-St Jeor, activity, goal deficit, 1,200 / 1,500 kcal floors,
  protein from goal weight) in `src/lib/plan.ts`. The model explains them in portions.
- **Daily coaching** in the Lidor voice: meal replies, "שבעת?", water, slips ("הכל בסדר" first),
  weekends, weigh-ins. Meals, water and weight are logged per day.
- **Photos** (food, menus, scales, photos of documents) go to Claude as images and are deleted after.
- **Voice notes** are transcribed and the audio is never stored.
- **Safety**: stop-and-refer rules, crisis numbers, and flags sent to the admin on WhatsApp.
- **Reminders**: at most 3 a day, none 22:00-08:00, none on Shabbat for people who keep it, none if
  the person wrote in the last 90 minutes, with the `meal_reminder` template when the 24-hour window is closed.
- **Commands**: "delete my data" (real delete), stop reminders, `admin <code>`, `/reset` (testing),
  `עלויות` / `/cost` (admin: the last 7 days of model spend and corrections).

## Model routing

Each turn goes to the cheapest model that fits (`src/lib/coach/router.ts`, spec "אפיון: ניתוב הודעות
למודל המתאים"):

| Turn | Model | Effort |
| --- | --- | --- |
| Onboarding not done, emotional slip or distress, medical text or document, the hour after a sensitive turn | Opus | medium (medical photo: high) |
| Food photo | Sonnet | medium |
| Routine message (meal report, food question) | Sonnet | low |
| Short simple message (thanks, okay, water, a weight number); off-topic floods; past the daily cap | Haiku | low |

A cheaper model can set `needs_stronger_model`, and the turn is redone on Opus. A failed cheaper turn is
redone on Opus; a Haiku refusal is retried on Sonnet. Every call is logged in `model_calls` with its cost
and the coach's signals (`sensitive`, `off_topic`, and `correction` when the person says the previous
answer was wrong, linked to that answer). The `model_daily` view sums cost and corrections per day, model
and reason. `COACH_ROUTER=off` sends everything back to Opus.

Not yet: PDF files (the hub only passes text, photos and voice; documents arrive as "unsupported",
so the coach asks for a photo or screenshot), plan PDF, holiday calendar, weekly weigh-in reminder,
Telegram.

## Setup

1. **Supabase**: create a new project (not the hub's). In the SQL editor run
   `supabase/migrations/0001_init.sql`, then `0002_model_calls.sql`. Copy the project URL and the `service_role` key.
2. **Vercel**: import this repo as a new project. Add the settings from `.env.example`.
   Under Settings > Deployment Protection, turn protection off for production, or the hub gets a login page.
3. **Hub** (in the hub project):
   ```
   npm run hub -- agent create diet --webhook https://<this-app>.vercel.app/whatsapp
   npm run hub -- channel add diet --phone-number-id <id>
   npm run hub -- template add diet meal_reminder --wa-name meal_reminder --lang en
   npm run hub -- template add diet meal_reminder --wa-name meal_reminder_he --lang he
   npm run hub -- invite diet
   ```
   Put the printed `HUB_API_KEY` and `HUB_WEBHOOK_SECRET` into Vercel and redeploy.
4. **Templates** in Meta's WhatsApp Manager, category Utility:
   - `meal_reminder` (English): `Reminder: it's time to tell me about your {{1}}. Reply with what you ate.`
   - `meal_reminder_he` (Hebrew): `תזכורת: זה הזמן לעדכן אותי על {{1}}. שלחו לי מה אכלתם.`
5. **Reminders**: after deploying, run `supabase/cron.sql` (with your URL and `CRON_SECRET`) in Supabase.
6. **Admin**: join with an invite code, then send `admin <ADMIN_CLAIM_CODE>` to the bot. Flags come to you.

## Develop

```
npm install
npm test          # fake signed hub events: Hebrew text, photo, voice, status, repeat, bad signature
npm run typecheck
npm run dev       # needs .env.local
```
