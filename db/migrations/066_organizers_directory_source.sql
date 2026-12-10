-- A "directory source" host stands for a listing site the importer scrapes
-- (e.g. the ecstaticdance.org directory), not a real organizer. The host
-- record and its event links stay, but the site stops presenting it as an
-- organizer: no "with {host}" in event titles/leads, no organizer/performer
-- in event JSON-LD, and its own page is noindex and left out of the hosts
-- sitemap. Set by an admin only; importer upserts never touch it.
alter table organizers add column if not exists is_directory_source boolean not null default false;

update organizers set is_directory_source = true
where slug = 'ecstatic-dance' and is_directory_source = false;
