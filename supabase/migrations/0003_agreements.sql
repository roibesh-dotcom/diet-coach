-- Proactive messages (spec "איפיון: הודעות יזומות של המאמן", approved 2026-12-21).
-- Every unprompted message comes from an agreement the person accepted, or an announced one-off
-- check-in they didn't object to. Keyed by the hub's user_id; no phone numbers.

create table if not exists agreements (
  id              bigserial primary key,
  user_id         text not null references users(user_id) on delete cascade,
  created_at      timestamptz not null default now(),
  kind            text not null check (kind in ('at_time','if_no_meal','once','if_silent')),
  consent         text not null check (consent in ('explicit','announced')),
  status          text not null default 'active' check (status in ('active','paused','cancelled','done')),
  time            text not null check (time ~ '^([01][0-9]|2[0-3]):[0-5][0-9]$'),
  days            int[] not null default '{}',
  date            date,
  meal            text check (meal in ('breakfast','lunch','dinner','snack','any')),
  silent_hours    int,
  label           text not null,
  purpose         text not null,
  fallback_text   text not null,
  language        text not null default 'he' check (language in ('he','en')),
  template        text not null check (template in ('agreed_reminder','meal_checkin','weigh_in_reminder')),
  template_param  text not null default '',
  paused_until    date,
  last_sent_at    timestamptz
);
create index if not exists agreements_user on agreements (user_id, status);

alter table agreements enable row level security;

-- The scheduler counts unanswered proactive messages by when they were sent.
create index if not exists nudges_user_sent on nudges (user_id, sent_at);

grant all on agreements to service_role;
grant all on sequence agreements_id_seq to service_role;
