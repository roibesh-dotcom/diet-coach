-- Model routing (spec "אפיון: ניתוב הודעות למודל המתאים", 2026-12-21).
-- One row per model call: which model answered, why, what it cost, and the signals the coach returned.
-- No message text is stored here, and no phone numbers: rows are keyed by the hub's user_id.

create table if not exists model_calls (
  id                           bigserial primary key,
  user_id                      text not null references users(user_id) on delete cascade,
  created_at                   timestamptz not null default now(),
  tier                         text not null check (tier in ('haiku','sonnet','opus')),
  model                        text not null,
  effort                       text not null check (effort in ('low','medium','high')),
  reason                       text not null,
  input_tokens                 int not null default 0,
  output_tokens                int not null default 0,
  cache_read_input_tokens      int not null default 0,
  cache_creation_input_tokens  int not null default 0,
  cost_usd                     numeric(12,6) not null default 0,
  stop_reason                  text,
  superseded                   boolean not null default false,
  needs_stronger_model         boolean not null default false,
  sensitive                    boolean not null default false,
  off_topic                    boolean not null default false,
  correction_kind              text check (correction_kind in ('food_id','amount','fact','tone','other')),
  correction_note              text,
  corrects_call_id             bigint references model_calls(id) on delete set null
);
create index if not exists model_calls_user on model_calls (user_id, id desc);
create index if not exists model_calls_time on model_calls (created_at);

alter table model_calls enable row level security;

-- Daily cost and quality by model and reason, for the Supabase dashboard. Runs with the caller's rights,
-- so the table's row level security still applies.
-- corrections = how many later turns corrected an answer from this model and reason.
create or replace view model_daily with (security_invoker = true) as
select
  date_trunc('day', c.created_at at time zone 'Asia/Jerusalem')::date as day,
  c.tier,
  c.reason,
  count(*) filter (where not c.superseded)                        as answers,
  count(*) filter (where c.superseded)                            as redone,
  round(sum(c.cost_usd), 4)                                       as cost_usd,
  round(avg(c.cost_usd) filter (where not c.superseded), 5)       as avg_cost_usd,
  count(fix.id)                                                   as corrections
from model_calls c
left join model_calls fix on fix.corrects_call_id = c.id and not fix.superseded
group by 1, 2, 3
order by 1 desc, 2, 3;

grant all on model_calls to service_role;
grant all on sequence model_calls_id_seq to service_role;
grant select on model_daily to service_role;
revoke all on model_daily from anon, authenticated;
