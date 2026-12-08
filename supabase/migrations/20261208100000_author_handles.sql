-- Author links: /blog/<blog>?author=<handle> shows only that author's
-- posts in that blog, so a company can link its own site to just one
-- person's writing. Shown, with a copy button, on the author's My posts.
--
-- The handle is made once from the author's display name (e.g.
-- "jim-rieck"), unique across the site, and never changes afterwards --
-- not even when they rename themselves -- because a link to it may
-- already be embedded somewhere else. Same rule as a post's address once
-- it's been published (20261023100000_post_autosave.sql).

alter table public.profiles add column author_handle text;

-- The handle for a name: lowercase words joined by dashes, at most 40
-- characters, with a number added when someone already has it. A display
-- name that looks like an email address only contributes the part before
-- the @, so a handle never spells out someone's email domain.
create function public.author_handle_for(p_name text, p_profile_id uuid)
returns text
language plpgsql
stable
set search_path = public
as $$
declare
  base text;
  candidate text;
  suffix int := 0;
begin
  base := split_part(coalesce(p_name, ''), '@', 1);
  base := trim(both '-' from lower(regexp_replace(base, '[^a-zA-Z0-9]+', '-', 'g')));
  base := trim(both '-' from left(base, 40));
  if base = '' then
    base := 'author';
  end if;

  candidate := base;
  while exists (
    select 1 from public.profiles
    where author_handle = candidate and id is distinct from p_profile_id
  ) loop
    suffix := suffix + 1;
    candidate := base || '-' || suffix;
  end loop;
  return candidate;
end;
$$;

-- Existing authors, oldest account first, so the earliest gets the
-- plain handle when two names clash. One at a time (not one UPDATE), so
-- each sees the handles already given out.
do $$
declare
  p record;
begin
  for p in select id, display_name from public.profiles order by created_at, id loop
    update public.profiles
    set author_handle = public.author_handle_for(p.display_name, p.id)
    where id = p.id;
  end loop;
end;
$$;

alter table public.profiles alter column author_handle set not null;
alter table public.profiles add constraint profiles_author_handle_key unique (author_handle);

-- New accounts get theirs as the profile is created. The lock makes two
-- signups with the same name take turns, rather than both picking the
-- same free handle and one failing on the unique constraint.
create function public.set_author_handle()
returns trigger
language plpgsql
set search_path = public
as $$
begin
  perform pg_advisory_xact_lock(hashtext('profiles.author_handle'));
  new.author_handle := public.author_handle_for(new.display_name, new.id);
  return new;
end;
$$;

create trigger set_author_handle
  before insert on public.profiles
  for each row execute function public.set_author_handle();

-- And it never changes: the profile's owner can update their own row
-- (display name, avatar), but not this.
create function public.keep_author_handle()
returns trigger
language plpgsql
as $$
begin
  new.author_handle := old.author_handle;
  return new;
end;
$$;

create trigger keep_author_handle
  before update on public.profiles
  for each row execute function public.keep_author_handle();

-- Readers resolve ?author=<handle> through the existing public view.
-- New column at the end, so CREATE OR REPLACE keeps the view's grants.
create or replace view public.public_profiles as
select id, display_name, avatar_url, author_handle
from public.profiles;
