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
Supabase pg_cron every 5 min ──► /api/cron/nudges ──► check-ins the person agreed to (agreements)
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
- **Proactive check-ins (agreements)**: the coach only messages first through agreements the person
  accepted in chat (eating-window times, "if no lunch by 13:30", weigh day, "check on me after two days"),
  or a one-off check-in it announced and they didn't cancel ("I'll ask how the event went tomorrow").
  Every change is checked in code (`src/lib/agreements.ts`). At send time a cheap model writes the message,
  with the agreement's fixed text as the fallback. At most 10 a day, none 22:00-08:00 unless the person
  asked for that time, none on Shabbat for people who keep it, and everything pauses after 3 unanswered
  check-ins and a day of silence.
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
   `supabase/migrations/0001_init.sql`, then `0002_model_calls.sql`, then `0003_agreements.sql`. Copy the project URL and the `service_role` key.
2. **Vercel**: import this repo as a new project. Add the settings from `.env.example`.
   Under Settings > Deployment Protection, turn protection off for production, or the hub gets a login page.
3. **Hub** (in the hub project):
   ```
   npm run hub -- agent create diet --webhook https://<this-app>.vercel.app/whatsapp
   npm run hub -- channel add diet --phone-number-id <id>
   npm run hub -- template add diet meal_reminder --wa-name meal_reminder --lang en
   npm run hub -- template add diet meal_reminder --wa-name meal_reminder_he --lang he
   npm run hub -- template add diet agreed_reminder --wa-name agreed_reminder --lang en
   npm run hub -- template add diet agreed_reminder --wa-name agreed_reminder_he --lang he
   npm run hub -- template add diet meal_checkin --wa-name meal_checkin --lang en
   npm run hub -- template add diet meal_checkin --wa-name meal_checkin_he --lang he
   npm run hub -- template add diet weigh_in_reminder --wa-name weigh_in_reminder --lang en
   npm run hub -- template add diet weigh_in_reminder --wa-name weigh_in_reminder_he --lang he
   npm run hub -- invite diet
   ```
   Put the printed `HUB_API_KEY` and `HUB_WEBHOOK_SECRET` into Vercel and redeploy.
4. **Templates** in Meta's WhatsApp Manager, category Utility:
   - `meal_reminder` (English): `Reminder: it's time to tell me about your {{1}}. Reply with what you ate.`
   - `meal_reminder_he` (Hebrew): `תזכורת: זה הזמן לעדכן אותי על {{1}}. שלחו לי מה אכלתם.`
   - `agreed_reminder` (English): `A reminder we agreed on: {{1}}. You can reply to me here.`
   - `agreed_reminder_he` (Hebrew): `תזכורת שסיכמנו עליה: {{1}}. אפשר לענות לי כאן.`
   - `meal_checkin` (English): `You asked me to check in if your {{1}} wasn't logged by now. Reply here with what you had.`
   - `meal_checkin_he` (Hebrew): `ביקשת שאבדוק אם {{1}} לא עודכנה עד עכשיו. אפשר לענות לי כאן מה אכלת.`
   - `weigh_in_reminder` (English, no blanks): `As we set, today is your weigh-in day. Send me the number when you can.`
   - `weigh_in_reminder_he` (Hebrew, no blanks): `כמו שקבענו, היום יום השקילה שלך. אפשר לשלוח לי את המספר כשנוח.`

   Meta flagged the first meal_checkin wording ("you haven't told me yet") as Marketing; wording that says the
   person asked for the check-in passed as Utility. Keep that framing in new templates.

   Until the three new ones are approved and registered, check-ins fall back to `meal_reminder` when the
   24-hour window is closed, so nothing breaks in the meantime.
5. **Reminders**: after deploying, run `supabase/cron.sql` (with your URL and `CRON_SECRET`) in Supabase. It runs
   every 5 minutes; if you scheduled the older 15-minute job, unschedule it first (see the end of the file).
6. **Admin**: join with an invite code, then send `admin <ADMIN_CLAIM_CODE>` to the bot. Flags come to you.

## Develop

```
npm install
npm test          # fake signed hub events: Hebrew text, photo, voice, status, repeat, bad signature
npm run typecheck
npm run dev       # needs .env.local
```
