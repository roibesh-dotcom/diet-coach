-- diet-coach schema. Run in this app's own Supabase project (SQL editor or `supabase db push`).
-- Everything is keyed by the hub's user_id. No phone numbers are stored.
-- Only the server (service role key) reads and writes; RLS is on with no policies.

create table if not exists users (
  user_id            text primary key,
  created_at         timestamptz not null default now(),
  language           text not null default 'he' check (language in ('he','en')),
  coach              text check (coach in ('lia','lidor')),
  name               text,
  gender             text check (gender in ('female','male','other')),
  profile            jsonb not null default '{}'::jsonb,
  notes              text[] not null default '{}',
  plan               text,
  onboarding_done    boolean not null default false,
  reminders_enabled  boolean not null default true,
  is_admin           boolean not null default false,
  timezone           text not null default 'Asia/Jerusalem',
  last_inbound_at    timestamptz
);

-- Every incoming WhatsApp message. message_id is unique, which is how repeats are skipped.
create table if not exists inbox (
  id           bigserial primary key,
  user_id      text not null references users(user_id) on delete cascade,
  message_id   text not null unique,
  type         text not null,
  text         text,
  media_path   text,
  mime_type    text,
  transcript   text,
  received_at  timestamptz not null,
  status       text not null default 'pending'
               check (status in ('pending','new','processing','done','failed')),
  created_at   timestamptz not null default now()
);
create index if not exists inbox_user_status on inbox (user_id, status, id);

-- Conversation history sent to Claude (text only).
create table if not exists turns (
  id          bigserial primary key,
  user_id     text not null references users(user_id) on delete cascade,
  role        text not null check (role in ('user','assistant')),
  content     text not null,
  created_at  timestamptz not null default now()
);
create index if not exists turns_user on turns (user_id, id desc);

-- One row per person per local day.
create table if not exists day_logs (
  user_id        text not null references users(user_id) on delete cascade,
  day            date not null,
  meals          jsonb not null default '[]'::jsonb,
  water_glasses  int not null default 0,
  weight_kg      numeric(5,1),
  primary key (user_id, day)
);

-- Conversations the coach flagged for a human (Roi, for now).
create table if not exists flags (
  id          bigserial primary key,
  user_id     text not null references users(user_id) on delete cascade,
  severity    text not null check (severity in ('info','concern','urgent')),
  reason      text not null,
  excerpt     text,
  created_at  timestamptz not null default now()
);

-- Unprompted messages sent, so each slot goes out at most once a day.
create table if not exists nudges (
  user_id  text not null references users(user_id) on delete cascade,
  day      date not null,
  slot     text not null,
  sent_at  timestamptz not null default now(),
  primary key (user_id, day, slot)
);

alter table users    enable row level security;
alter table inbox    enable row level security;
alter table turns    enable row level security;
alter table day_logs enable row level security;
alter table flags    enable row level security;
alter table nudges   enable row level security;

-- Private bucket for food photos and voice notes (the hub doesn't keep media).
insert into storage.buckets (id, name, public)
values ('media', 'media', false)
on conflict (id) do nothing;

-- Newer Supabase projects don't grant the service role access to tables created in SQL.
grant usage on schema public to service_role;
grant all on all tables in schema public to service_role;
grant all on all sequences in schema public to service_role;
alter default privileges in schema public grant all on tables to service_role;
alter default privileges in schema public grant all on sequences to service_role;
