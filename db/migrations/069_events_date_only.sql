-- dateOnly: the event has calendar dates but no clock times. Start is the
-- first day 00:00 and end the last day 23:59 in event_timezone (last day
-- inclusive); every surface shows dates only. Existing events are unaffected.
alter table events
  add column if not exists date_only boolean not null default false;

-- Carried from the canonical sibling so search cards and the map can show
-- dates only.
alter table event_series
  add column if not exists date_only boolean not null default false;
