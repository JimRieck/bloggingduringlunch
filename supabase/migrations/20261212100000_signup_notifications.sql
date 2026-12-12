-- Tells the site admins, by email, when a new author signs up -- whether
-- they created an organization or joined one. One row here per new
-- author, sent by the send-signup-notifications Edge Function.
--
-- A queue rather than sending during signup: signup only ever adds a row
-- to a table (never waits on an email provider), a failed email is
-- retried, and one that never goes out is still on record and shown to
-- site admins on /admin.
--
-- Queued when the email address is confirmed, not at the signup form, so
-- mistyped, fake and bot addresses never reach anyone's inbox. That also
-- covers people an org owner invited by email: confirming is the moment
-- they accept.
create table public.signup_notifications (
  -- The primary key is what makes it one notification per signup.
  user_id uuid primary key references auth.users(id) on delete cascade,
  status text not null default 'pending' check (status in ('pending', 'sent', 'failed')),
  attempts int not null default 0,
  next_attempt_at timestamptz not null default now(),
  locked_at timestamptz,
  last_error text,
  created_at timestamptz not null default now(),
  sent_at timestamptz
);

create index signup_notifications_due_idx
  on public.signup_notifications (next_attempt_at)
  where status = 'pending';

alter table public.signup_notifications enable row level security;

create policy "Site admins can view signup notifications"
  on public.signup_notifications for select
  using (public.is_site_admin());

-- Nobody writes to it from the browser.
grant select on public.signup_notifications to authenticated;
grant select, insert, update, delete on public.signup_notifications to service_role;

-- Separate from handle_new_user on purpose: that runs at signup (before
-- the address is confirmed) and is kept minimal.
--
-- The inner begin/exception block is T-SQL's TRY/CATCH: whatever goes
-- wrong in here is logged as a warning, and confirming the account still
-- succeeds.
create function public.queue_signup_notification()
returns trigger
language plpgsql
security definer
set search_path = ''
as $$
begin
  begin
    insert into public.signup_notifications (user_id)
    select p.id from public.profiles p
    where p.id = new.id and p.user_type = 'author'
    on conflict (user_id) do nothing;
  exception when others then
    raise warning 'signup notification not queued for user %: %', new.id, sqlerrm;
  end;
  return null;
end;
$$;

revoke execute on function public.queue_signup_notification() from public, anon, authenticated;

create trigger on_auth_user_confirmed
  after update on auth.users
  for each row
  when (old.email_confirmed_at is null and new.email_confirmed_at is not null)
  execute function public.queue_signup_notification();

-- What the email (and the /admin notice) says about one new author. Read
-- when it's needed rather than copied into the queue, so there's one
-- source for it. Deliberately leaves out the invite code.
create function public.signup_details(p_user_id uuid)
returns table (
  username text,
  email text,
  role text,
  organization_name text,
  organization_slug text,
  created_organization boolean,
  signed_up_at timestamptz,
  confirmed_at timestamptz,
  -- Set when an org owner invited them by email; signed_up_at is then
  -- when the invitation was sent.
  invited_at timestamptz
)
language sql
stable
security definer
set search_path = ''
as $$
  select p.display_name, u.email::text, m.role::text, m.name, m.slug,
         coalesce(m.owner_id = u.id, false), u.created_at, u.email_confirmed_at, u.invited_at
  from auth.users u
  join public.profiles p on p.id = u.id
  left join lateral (
    select ms.role, o.name, o.slug, o.owner_id
    from public.memberships ms
    join public.organizations o on o.id = ms.organization_id
    where ms.user_id = u.id
    order by ms.created_at
    limit 1
  ) m on true
  where u.id = p_user_id;
$$;

revoke execute on function public.signup_details(uuid) from public, anon, authenticated;

-- Every active site admin with a confirmed address.
create function public.signup_notification_recipients()
returns table (email text)
language sql
stable
security definer
set search_path = ''
as $$
  select r.email
  from public.announcement_recipients() r
  join public.profiles p on p.id = r.user_id
  where p.is_site_admin;
$$;

revoke execute on function public.signup_notification_recipients() from public, anon, authenticated;
grant execute on function public.signup_notification_recipients() to service_role;

-- Takes the next due notifications and locks them, so two overlapping
-- runs can't send the same one (same shape as claim_due_social_posts). A
-- lock older than 10 minutes is a crashed run and can be taken over.
-- The attempt is counted here, so a run that crashes every time still
-- runs out of attempts.
create function public.claim_signup_notifications(max_rows int default 10)
returns table (
  user_id uuid,
  username text,
  email text,
  role text,
  organization_name text,
  organization_slug text,
  created_organization boolean,
  signed_up_at timestamptz,
  confirmed_at timestamptz,
  invited_at timestamptz
)
language sql
security definer
set search_path = ''
as $$
  with claimed as (
    update public.signup_notifications n
    set locked_at = now(), attempts = n.attempts + 1
    where n.user_id in (
      select q.user_id from public.signup_notifications q
      where q.status = 'pending'
        and q.attempts < 6
        and q.next_attempt_at <= now()
        and (q.locked_at is null or q.locked_at < now() - interval '10 minutes')
      order by q.next_attempt_at
      limit max_rows
      for update skip locked
    )
    returning n.user_id
  )
  select c.user_id, d.*
  from claimed c
  cross join lateral public.signup_details(c.user_id) d;
$$;

-- Records how a claimed notification went. After a failure it waits 5
-- minutes, then 30, 3 hours, 12 hours and a day -- long enough to
-- outlast an outage or Resend's daily sending cap -- then gives up.
create function public.complete_signup_notification(p_user_id uuid, p_ok boolean, p_error text default null)
returns void
language sql
security definer
set search_path = ''
as $$
  update public.signup_notifications
  set status = case when p_ok then 'sent' when attempts >= 6 then 'failed' else 'pending' end,
      sent_at = case when p_ok then now() end,
      last_error = case when p_ok then null else left(p_error, 500) end,
      next_attempt_at = now() + case
        -- 0 when "Try again" reset the count while this was being sent.
        when attempts <= 1 then interval '5 minutes'
        when attempts = 2 then interval '30 minutes'
        when attempts = 3 then interval '3 hours'
        when attempts = 4 then interval '12 hours'
        else interval '1 day'
      end,
      locked_at = null
  where user_id = p_user_id and status = 'pending';
$$;

revoke execute on function public.claim_signup_notifications(int) from public, anon, authenticated;
revoke execute on function public.complete_signup_notification(uuid, boolean, text) from public, anon, authenticated;
grant execute on function public.claim_signup_notifications(int) to service_role;
grant execute on function public.complete_signup_notification(uuid, boolean, text) to service_role;

-- For the notice on /admin: new authors nobody has been emailed about,
-- because it failed for good or is still waiting after 15 minutes (which
-- also catches the cron job not running at all). Site admins only -- no
-- rows for anyone else.
create function public.undelivered_signup_notifications()
returns table (
  user_id uuid,
  username text,
  email text,
  organization_name text,
  created_organization boolean,
  confirmed_at timestamptz,
  status text,
  last_error text
)
language sql
stable
security definer
set search_path = ''
as $$
  select n.user_id, d.username, d.email, d.organization_name, d.created_organization,
         d.confirmed_at, n.status, n.last_error
  from public.signup_notifications n
  cross join lateral public.signup_details(n.user_id) d
  where public.is_site_admin()
    and (n.status = 'failed' or (n.status = 'pending' and n.created_at < now() - interval '15 minutes'))
  order by n.created_at desc;
$$;

-- "Try again" on that notice: puts them back at the front of the queue.
-- Leaves locked_at alone, so one being sent right now isn't sent twice.
create function public.retry_signup_notifications()
returns void
language plpgsql
security definer
set search_path = ''
as $$
begin
  if not public.is_site_admin() then
    raise exception 'not_a_site_admin' using errcode = '42501';
  end if;
  update public.signup_notifications
  set status = 'pending', attempts = 0, next_attempt_at = now()
  where status <> 'sent';
end;
$$;

revoke execute on function public.undelivered_signup_notifications() from public, anon;
revoke execute on function public.retry_signup_notifications() from public, anon;
grant execute on function public.undelivered_signup_notifications() to authenticated;
grant execute on function public.retry_signup_notifications() to authenticated;

-- Every minute, but only when something is due. Same plumbing as the
-- LinkedIn job (20260921100000_linkedin_scheduled_posts.sql): the
-- functions_base_url Vault secret says where the functions live (nothing
-- happens until it's set), and social_cron_secret proves to the function
-- that the call comes from this database.
select cron.schedule(
  'send-signup-notifications',
  '* * * * *',
  $job$
    select net.http_post(
      url := (select decrypted_secret from vault.decrypted_secrets where name = 'functions_base_url')
             || '/send-signup-notifications',
      headers := jsonb_build_object(
        'Content-Type', 'application/json',
        'Authorization', 'Bearer ' || (select decrypted_secret from vault.decrypted_secrets where name = 'social_cron_secret')
      ),
      body := '{}'::jsonb,
      timeout_milliseconds := 30000
    )
    where exists (select 1 from vault.decrypted_secrets where name = 'functions_base_url')
      and exists (
        select 1 from public.signup_notifications
        where status = 'pending' and attempts < 6 and next_attempt_at <= now()
          and (locked_at is null or locked_at < now() - interval '10 minutes')
      );
  $job$
);
