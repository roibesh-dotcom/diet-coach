-- Calls the app's reminder route every 5 minutes, from this app's own Supabase project.
-- Run once in the SQL editor after the app is deployed. Replace the two placeholders first.
-- Needs the pg_cron and pg_net extensions (Database > Extensions in the Supabase dashboard).

create extension if not exists pg_cron;
create extension if not exists pg_net;

select cron.schedule(
  'diet-coach-nudges',
  '*/5 * * * *',
  $$
  select net.http_post(
    url := 'https://<your-app>.vercel.app/api/cron/nudges',
    headers := jsonb_build_object('authorization', 'Bearer <CRON_SECRET>')
  );
  $$
);

-- To stop it, or before re-running this file to change the schedule: select cron.unschedule('diet-coach-nudges');
