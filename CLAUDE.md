# diet-coach

Lia and Lidor, a Hebrew and English diet coach on WhatsApp.

This app talks to WhatsApp only through the WhatsApp hub. Follow `WHATSAPP_HUB_GUIDE.md`.

- `src/lib/hub-client.ts` is copied from the hub project. Don't edit it here; copy a new version over it.
- Everything is stored by the hub's `user_id`. Never ask for or store phone numbers.
- Stay single-purpose: food, meals, diet, weight and the feelings around them. Decline anything else.
- The coach's voice and rules live in `src/lib/coach/prompt.ts`. Keep changes there in line with the
  design doc (Lido and Lia: design doc) and the Lidor persona analysis.
- Run `npm test` and `npm run typecheck` before pushing.
