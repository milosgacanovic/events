-- Old host URLs that permanently redirect to another host, written when
-- duplicate hosts are merged (scripts/mergeHosts). /hosts/<old_slug> answers
-- 301 → /hosts/<current slug of organizer_id>, only while no live host uses
-- that slug. Removing the target host drops its redirects (cascade).
create table if not exists host_slug_redirects (
  old_slug     text primary key,
  organizer_id uuid not null references organizers(id) on delete cascade,
  created_at   timestamptz not null default now()
);

create index if not exists host_slug_redirects_organizer_id_idx on host_slug_redirects (organizer_id);
