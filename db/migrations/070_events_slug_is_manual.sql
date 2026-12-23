-- Event slugs follow the title until the event is first published, unless
-- someone has set the slug by hand. slug_is_manual records that hand edit;
-- from then on the slug is never regenerated from the title. Existing events
-- are unaffected (false), and published events keep their slugs anyway.
alter table events
  add column if not exists slug_is_manual boolean not null default false;
