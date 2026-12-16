-- Upcoming = not yet ended, dates = the event's own local dates.
-- Two time-derived fields of a series, filtered on at query time so search
-- and the map drop an event the moment it ends (see seriesTimeFields.ts):
--   last_upcoming_end_ts: when the series' last not-ended occurrence ends.
--   listed_until_ts: until when the default listing shows the series
--     (an occurrence is listed until it ends or its local start day is over,
--     whichever is first).
-- upcoming_dates keeps its date[] type; it now holds event-local dates.
alter table event_series
  add column if not exists last_upcoming_end_ts timestamptz,
  add column if not exists listed_until_ts timestamptz;
