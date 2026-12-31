-- LOCAL REVIEW PROPOSAL (P82). No live execution authorized; a live apply needs separate approval naming the project.
-- App notifications v1: welcome and announcement notifications next to the existing buddy notifications, and
-- storage for push device tokens. Depends on profile_connections_auth_identity.
-- Additive only: no existing function, table, owner, grant or policy changes. Nothing sends push messages yet.
-- Operations and rollback: docs/app-notifications.md. Existing users get no welcome.
-- PII rule: device tokens and announcement text never appear in RAISE text.
begin;
set local lock_timeout = '3s';

-- 1. Fail closed, before anything is created, if the reused pieces differ or a new name is already taken.
do $guard$
declare target oid;
begin
  if not exists (select 1 from pg_roles where rolname = 'connection_rpc'
      and not rolcanlogin and not rolsuper and not rolinherit and not rolbypassrls) then
    raise exception 'connection_rpc differs from reviewed baseline';
  end if;
  target := to_regprocedure('private.connection_uid()');
  if target is null then raise exception 'connection_uid differs from reviewed baseline'; end if;
  if not exists (select 1 from pg_proc p where p.oid = target and p.prosecdef and pg_get_userbyid(p.proowner) = current_user
        and regexp_replace(p.prosrc, '\s', '', 'g') = 'selectauth.uid()')
    or not has_function_privilege('connection_rpc', target, 'execute')
    or has_function_privilege('anon', target, 'execute') or has_function_privilege('authenticated', target, 'execute') then
    raise exception 'connection_uid differs from reviewed baseline';
  end if;
  if exists (select 1 from pg_roles where rolname = 'push_rpc')
    or to_regclass('private.announcements') is not null or to_regclass('private.app_notifications') is not null
    or to_regclass('private.push_devices') is not null or to_regclass('private.announcement_test_recipient') is not null
    or exists (select 1 from pg_proc p join pg_namespace n on n.oid = p.pronamespace
      where (n.nspname = 'private' and p.proname in ('notification_list','notification_unread','notification_mark_read',
          'push_uid','push_device_register','push_device_unregister','welcome_new_profile','send_announcement'))
        or (n.nspname = 'public' and p.proname in ('list_notifications','get_unread_notifications','mark_notifications_read',
          'register_push_device','unregister_push_device')))
    or exists (select 1 from pg_trigger where tgrelid = 'public.profiles'::regclass and tgname = 'welcome_new_profile') then
    raise exception 'app notification objects already exist';
  end if;
end;
$guard$;

-- The foreign keys and the trigger need this lock; take it once, up front, so nothing is upgraded halfway.
lock table public.profiles in share row exclusive mode;

-- 2. Narrow owner role for device tokens. Membership and CREATE are migration-only and removed below.
create role push_rpc nologin noinherit nosuperuser nobypassrls;
grant usage on schema private to push_rpc;

-- 3. Tables (private schema, RLS on, no client grants).
create table private.announcements (
  id uuid primary key default gen_random_uuid(),
  send_key text not null check (send_key ~ '^[a-z0-9][a-z0-9-]{2,63}$'),
  audience text not null check (audience in ('test','all')),
  title text not null check (char_length(title) between 1 and 80 and title ~ '\S' and title !~ '[\x01-\x1F\x7F-\x9F]'),
  body text not null check (char_length(body) between 1 and 500 and body ~ '\S' and body !~ '[\x01-\x09\x0B-\x1F\x7F-\x9F]'),
  link text check (link is null or (char_length(link) <= 120 and link ~ '^(/[a-z0-9][a-z0-9_-]*)+$')),
  status text not null default 'sent' check (status in ('sent','withdrawn')),
  recipient_count integer not null default 0 check (recipient_count >= 0),
  created_at timestamptz not null default clock_timestamp(),
  unique (send_key, audience)
);
create table private.app_notifications (
  id uuid primary key default gen_random_uuid(),
  recipient_id uuid not null references public.profiles(id) on delete cascade,
  kind text not null check (kind in ('welcome','announcement')),
  announcement_id uuid references private.announcements(id) on delete restrict,
  title text not null,
  body text not null,
  link text,
  read_at timestamptz,
  created_at timestamptz not null default clock_timestamp(),
  check ((kind = 'welcome') = (announcement_id is null)),
  unique (recipient_id, announcement_id)
);
create unique index app_notifications_one_welcome on private.app_notifications(recipient_id) where kind = 'welcome';
create index app_notifications_page on private.app_notifications(recipient_id, created_at desc, id desc);
create index app_notifications_unread on private.app_notifications(recipient_id) where read_at is null;
create index app_notifications_announcement on private.app_notifications(announcement_id);
create table private.push_devices (
  id uuid primary key default gen_random_uuid(),
  token text not null unique,
  user_id uuid not null references public.profiles(id) on delete cascade,
  platform text not null check (platform in ('android','ios')),
  created_at timestamptz not null default clock_timestamp(),
  updated_at timestamptz not null default clock_timestamp()
);
create index push_devices_user on private.push_devices(user_id, updated_at);
-- At most one row. Ships empty: the owner sets it before the first test send.
create table private.announcement_test_recipient (
  singleton boolean primary key default true check (singleton),
  user_id uuid not null references public.profiles(id) on delete cascade
);

alter table private.announcements enable row level security;
alter table private.app_notifications enable row level security;
alter table private.push_devices enable row level security;
alter table private.announcement_test_recipient enable row level security;

-- Supabase default privileges can grant new tables to client roles and service_role: strip every non-owner.
do $tacl$
declare tbl text; grantee_name name;
begin
  foreach tbl in array array['private.announcements','private.app_notifications','private.push_devices','private.announcement_test_recipient'] loop
    execute format('revoke all on table %s from public', tbl);
    for grantee_name in select distinct r.rolname from pg_class c cross join lateral aclexplode(coalesce(c.relacl, acldefault('r', c.relowner))) a
      join pg_roles r on r.oid = a.grantee where c.oid = tbl::regclass and a.grantee <> c.relowner loop
      execute format('revoke all on table %s from %I', tbl, grantee_name);
    end loop;
  end loop;
end;
$tacl$;
grant select, update (read_at) on private.app_notifications to connection_rpc;
grant select, insert, delete, update (user_id, platform, updated_at) on private.push_devices to push_rpc;

-- 4. Installer-owned helper. Null without a profile row, so a still-valid token of a deleted account gets
-- 'Sign in required', not a foreign key error.
create function private.push_uid() returns uuid language sql stable security definer set search_path='' as $$
  select p.id from public.profiles p where p.id = auth.uid()
$$;

-- 5. Row policies.
create policy app_notifications_own_select on private.app_notifications for select to connection_rpc
  using ((select private.connection_uid()) = recipient_id);
create policy app_notifications_own_update on private.app_notifications for update to connection_rpc
  using ((select private.connection_uid()) = recipient_id) with check ((select private.connection_uid()) = recipient_id);
-- A phone that changes account must be able to move its token: any row can be seen and taken over, but only
-- ever into the caller's own name. Clients never get this role; only the two device functions run as it.
create policy push_devices_select on private.push_devices for select to push_rpc using (true);
create policy push_devices_insert on private.push_devices for insert to push_rpc with check (user_id = (select private.push_uid()));
create policy push_devices_update on private.push_devices for update to push_rpc using (true) with check (user_id = (select private.push_uid()));
create policy push_devices_delete on private.push_devices for delete to push_rpc using (user_id = (select private.push_uid()));

-- 6. User functions. They are transferred to the narrow roles below.
-- One inbox over buddy and app notifications. Cursor format and clamping match private.connection_list.
create function private.notification_list(cursor text, page_limit integer) returns jsonb
language plpgsql stable security definer set search_path='' as $$
declare v_actor uuid := private.connection_uid(); v_time timestamptz; v_id uuid; v_take integer; v_result jsonb; v_last jsonb;
begin
  if v_actor is null or not exists (select 1 from public.profiles p where p.id = v_actor) then
    raise exception 'Sign in required' using errcode = '28000';
  end if;
  v_take := least(greatest(coalesce(page_limit, 20), 1), 50);
  if cursor is not null then
    if length(cursor) > 512 then raise exception 'Invalid cursor' using errcode = '22023'; end if;
    begin v_time := (cursor::jsonb->>'time')::timestamptz; v_id := (cursor::jsonb->>'id')::uuid;
    exception when others then raise exception 'Invalid cursor' using errcode = '22023'; end;
    if v_time is null or v_id is null then raise exception 'Invalid cursor' using errcode = '22023'; end if;
  end if;
  -- Each source applies the cursor and limit on its own index before the two are merged.
  with buddy as (
    select n.id, n.created_at, n.kind, n.read_at, n.request_id, r.revision, r.status, n.actor_id
    from private.connection_notifications n join private.connection_requests r on r.id = n.request_id
    where n.recipient_id = v_actor and (v_time is null or (n.created_at, n.id) < (v_time, v_id))
    order by n.created_at desc, n.id desc limit v_take + 1
  ), app as (
    select a.id, a.created_at, a.kind, a.read_at, a.title, a.body, a.link
    from private.app_notifications a
    where a.recipient_id = v_actor and (v_time is null or (a.created_at, a.id) < (v_time, v_id))
    order by a.created_at desc, a.id desc limit v_take + 1
  ), merged as (
    select b.id, b.created_at, jsonb_build_object('id', b.id, 'kind', b.kind, 'readAt', b.read_at, 'createdAt', b.created_at,
      'person', jsonb_build_object('id', b.actor_id, 'username', p.username,
        'displayName', coalesce(nullif(btrim(p.display_name), ''), nullif(btrim(p.username), ''), 'Traveler'), 'avatar', p.avatar_path),
      'requestId', b.request_id, 'revision', b.revision, 'status', b.status, 'title', null, 'body', null, 'link', null) item
    from buddy b join public.profiles p on p.id = b.actor_id
    union all
    select a.id, a.created_at, jsonb_build_object('id', a.id, 'kind', a.kind, 'readAt', a.read_at, 'createdAt', a.created_at,
      'person', null, 'requestId', null, 'revision', null, 'status', null, 'title', a.title, 'body', a.body, 'link', a.link)
    from app a
  ), page as (
    select m.* from merged m order by m.created_at desc, m.id desc limit v_take + 1
  )
  select coalesce(jsonb_agg(item order by created_at desc, id desc), '[]'::jsonb) into v_result from page;
  if jsonb_array_length(v_result) > v_take then
    v_result := v_result - v_take;
    v_last := v_result->(v_take - 1);
    return jsonb_build_object('items', v_result, 'nextCursor', jsonb_build_object('time', v_last->>'createdAt', 'id', v_last->>'id')::text);
  end if;
  return jsonb_build_object('items', v_result, 'nextCursor', null);
end;
$$;

create function private.notification_unread() returns jsonb language plpgsql stable security definer set search_path='' as $$
declare v_actor uuid := private.connection_uid();
begin
  if v_actor is null or not exists (select 1 from public.profiles p where p.id = v_actor) then
    raise exception 'Sign in required' using errcode = '28000';
  end if;
  return jsonb_build_object('unreadCount',
    (select count(*) from private.connection_notifications n where n.recipient_id = v_actor and n.read_at is null)
    + (select count(*) from private.app_notifications a where a.recipient_id = v_actor and a.read_at is null));
end;
$$;

-- Unknown ids and other people's ids are skipped without an error, so the answer reveals nothing about them.
create function private.notification_mark_read(ids uuid[]) returns jsonb
language plpgsql volatile security definer set search_path='' set lock_timeout='5s' as $$
declare v_actor uuid := private.connection_uid(); v_read jsonb;
begin
  if v_actor is null or not exists (select 1 from public.profiles p where p.id = v_actor) then
    raise exception 'Sign in required' using errcode = '28000';
  end if;
  if ids is null or cardinality(ids) < 1 or cardinality(ids) > 50 or exists (select 1 from unnest(ids) i where i is null) then
    raise exception 'Invalid notifications' using errcode = '22023';
  end if;
  -- One fixed lock order (buddy rows, then app rows, each by id) so two calls cannot deadlock each other.
  perform 1 from private.connection_notifications n where n.id = any(ids) and n.recipient_id = v_actor order by n.id for no key update;
  perform 1 from private.app_notifications a where a.id = any(ids) and a.recipient_id = v_actor order by a.id for no key update;
  update private.connection_notifications n set read_at = clock_timestamp()
    where n.id = any(ids) and n.recipient_id = v_actor and n.read_at is null;
  update private.app_notifications a set read_at = clock_timestamp()
    where a.id = any(ids) and a.recipient_id = v_actor and a.read_at is null;
  select coalesce(jsonb_agg(q.id order by q.id), '[]'::jsonb) into v_read from (
    select n.id from private.connection_notifications n where n.id = any(ids) and n.recipient_id = v_actor and n.read_at is not null
    union all
    select a.id from private.app_notifications a where a.id = any(ids) and a.recipient_id = v_actor and a.read_at is not null
  ) q;
  return private.notification_unread() || jsonb_build_object('readIds', v_read);
end;
$$;

create function private.push_device_register(p_token text, p_platform text) returns jsonb
language plpgsql volatile security definer set search_path='' set lock_timeout='5s' as $$
declare v_actor uuid := private.push_uid();
begin
  if v_actor is null then raise exception 'Sign in required' using errcode = '28000'; end if;
  if p_token is null or p_token !~ '^(ExponentPushToken|ExpoPushToken)\[[A-Za-z0-9_-]{10,200}\]$'
    or p_platform is null or p_platform not in ('android','ios') then
    raise exception 'Invalid device' using errcode = '22023';
  end if;
  -- Per-user lock so two registrations at once cannot both leave more than 10 devices.
  perform pg_catalog.pg_advisory_xact_lock(pg_catalog.hashtextextended('push-user:' || v_actor::text, 0));
  insert into private.push_devices(token, user_id, platform) values (p_token, v_actor, p_platform)
    on conflict (token) do update set user_id = excluded.user_id, platform = excluded.platform, updated_at = clock_timestamp();
  delete from private.push_devices d where d.user_id = v_actor and d.id in (
    select o.id from private.push_devices o where o.user_id = v_actor order by o.updated_at desc, o.id desc offset 10);
  return jsonb_build_object('registered', true);
end;
$$;

-- The same answer whether or not a row was removed, so a token cannot be probed.
create function private.push_device_unregister(p_token text) returns jsonb
language plpgsql volatile security definer set search_path='' set lock_timeout='5s' as $$
declare v_actor uuid := private.push_uid();
begin
  if v_actor is null then raise exception 'Sign in required' using errcode = '28000'; end if;
  delete from private.push_devices d where d.token = p_token and d.user_id = v_actor;
  return jsonb_build_object('unregistered', true);
end;
$$;

-- 7. Public SECURITY INVOKER wrappers (authenticated only).
create function public.list_notifications(cursor text default null, page_limit integer default 20) returns jsonb
  language sql stable security invoker set search_path='' as $$ select private.notification_list(cursor, page_limit); $$;
create function public.get_unread_notifications() returns jsonb
  language sql stable security invoker set search_path='' as $$ select private.notification_unread(); $$;
create function public.mark_notifications_read(ids uuid[]) returns jsonb
  language sql volatile security invoker set search_path='' as $$ select private.notification_mark_read(ids); $$;
create function public.register_push_device(token text, platform text) returns jsonb
  language sql volatile security invoker set search_path='' as $$ select private.push_device_register(token, platform); $$;
create function public.unregister_push_device(token text) returns jsonb
  language sql volatile security invoker set search_path='' as $$ select private.push_device_unregister(token); $$;

-- 8. Owner-only functions.
-- A failed or slow welcome must not block sign-up: short lock wait, and errors are reduced to a warning
-- that carries the SQLSTATE only (the original message can contain the new user's id). Not catchable here: a
-- cancel (57014), for example when the sign-up itself has reached the statement timeout.
create function private.welcome_new_profile() returns trigger
language plpgsql volatile security definer set search_path='' set lock_timeout='500ms' as $$
begin
  begin
    insert into private.app_notifications(recipient_id, kind, title, body, link)
      values (new.id, 'welcome', 'Welcome to Journey Buddy', 'Explore journeys, save the ones you like and share your own.', '/discover')
      on conflict do nothing;
  exception when others then
    raise warning 'welcome notification skipped (SQLSTATE %)', sqlstate;
  end;
  return null;
end;
$$;

-- Run by the owner in the SQL editor (docs/app-notifications.md). Dry run unless p_dry_run is false.
create function private.send_announcement(p_key text, p_title text, p_body text, p_link text, p_audience text, p_dry_run boolean default true)
returns jsonb language plpgsql volatile security invoker set search_path='' as $$
declare
  v_dry boolean := coalesce(p_dry_run, true);
  v_title text := regexp_replace(p_title, '^\s+|\s+$', '', 'g');
  v_body text := regexp_replace(p_body, '^\s+|\s+$', '', 'g');
  v_existing private.announcements;
  v_test_sent boolean;
  v_id uuid;
  v_count integer;
begin
  if p_key is null or p_key !~ '^[a-z0-9][a-z0-9-]{2,63}$' then raise exception 'Invalid send key' using errcode = '22023'; end if;
  if v_title is null or char_length(v_title) not between 1 and 80 or v_title ~ '[\x01-\x1F\x7F-\x9F]' then
    raise exception 'Invalid title' using errcode = '22023';
  end if;
  -- Newline (\x0A) is the one control character a body may contain.
  if v_body is null or char_length(v_body) not between 1 and 500 or v_body ~ '[\x01-\x09\x0B-\x1F\x7F-\x9F]' then
    raise exception 'Invalid body' using errcode = '22023';
  end if;
  if p_link is not null and (char_length(p_link) > 120 or p_link !~ '^(/[a-z0-9][a-z0-9_-]*)+$') then
    raise exception 'Invalid link' using errcode = '22023';
  end if;
  if p_audience is null or p_audience not in ('test','all') then raise exception 'Invalid audience' using errcode = '22023'; end if;

  -- One real send at a time, so a double click cannot send twice.
  if not v_dry then perform pg_catalog.pg_advisory_xact_lock(pg_catalog.hashtextextended('announcement-send', 0)); end if;

  if exists (select 1 from private.announcements a where a.send_key = p_key
      and (a.title, a.body, a.link) is distinct from (v_title, v_body, p_link)) then
    raise exception 'Send key already used with different content' using errcode = '22023';
  end if;
  if exists (select 1 from private.announcements a where a.send_key = p_key and a.status = 'withdrawn') then
    raise exception 'Send key was withdrawn' using errcode = '55000';
  end if;
  v_test_sent := exists (select 1 from private.announcements a where a.send_key = p_key and a.audience = 'test' and a.status = 'sent');
  select a.* into v_existing from private.announcements a where a.send_key = p_key and a.audience = p_audience;
  if v_existing.id is not null then
    return jsonb_build_object('dryRun', v_dry, 'audience', p_audience, 'recipients', v_existing.recipient_count,
      'alreadySent', true, 'testSent', v_test_sent);
  end if;

  if p_audience = 'test' and not exists (select 1 from private.announcement_test_recipient) then
    raise exception 'Test recipient not configured' using errcode = '55000';
  end if;
  if v_dry then
    select count(*) into v_count from public.profiles p
      where p_audience = 'all' or p.id in (select t.user_id from private.announcement_test_recipient t);
    return jsonb_build_object('dryRun', true, 'audience', p_audience, 'recipients', v_count, 'alreadySent', false, 'testSent', v_test_sent);
  end if;
  if p_audience = 'all' and not v_test_sent then raise exception 'Send the test first' using errcode = '55000'; end if;

  insert into private.announcements(send_key, audience, title, body, link)
    values (p_key, p_audience, v_title, v_body, p_link) returning id into v_id;
  -- KEY SHARE: an account being deleted right now is waited for and then skipped, not a foreign key error.
  with targets as (
    select p.id from public.profiles p
    where p_audience = 'all' or p.id in (select t.user_id from private.announcement_test_recipient t)
    for key share of p
  )
  insert into private.app_notifications(recipient_id, kind, announcement_id, title, body, link)
    select t.id, 'announcement', v_id, v_title, v_body, p_link from targets t;
  get diagnostics v_count = row_count;
  update private.announcements a set recipient_count = v_count where a.id = v_id;
  return jsonb_build_object('dryRun', false, 'audience', p_audience, 'recipients', v_count, 'alreadySent', false,
    'testSent', v_test_sent or p_audience = 'test');
end;
$$;

-- 9. Ownership transfer, then final ACLs while the temporary membership is still held.
grant connection_rpc to current_user with inherit true, set true;
grant push_rpc to current_user with inherit true, set true;
grant create on schema private to connection_rpc, push_rpc;
alter function private.notification_list(text, integer) owner to connection_rpc;
alter function private.notification_unread() owner to connection_rpc;
alter function private.notification_mark_read(uuid[]) owner to connection_rpc;
alter function private.push_device_register(text, text) owner to push_rpc;
alter function private.push_device_unregister(text) owner to push_rpc;

do $acl$
declare item record; grantee_name name; grantee_list text;
begin
  for item in select * from (values
    ('private.push_uid()', array['push_rpc']),
    ('private.welcome_new_profile()', array[]::text[]),
    ('private.send_announcement(text,text,text,text,text,boolean)', array[]::text[]),
    ('private.notification_list(text,integer)', array['authenticated']),
    ('private.notification_unread()', array['authenticated']),
    ('private.notification_mark_read(uuid[])', array['authenticated']),
    ('private.push_device_register(text,text)', array['authenticated']),
    ('private.push_device_unregister(text)', array['authenticated']),
    ('public.list_notifications(text,integer)', array['authenticated']),
    ('public.get_unread_notifications()', array['authenticated']),
    ('public.mark_notifications_read(uuid[])', array['authenticated']),
    ('public.register_push_device(text,text)', array['authenticated']),
    ('public.unregister_push_device(text)', array['authenticated'])
  ) v(sig, grantees) loop
    if to_regprocedure(item.sig) is null then raise exception 'Expected notification function missing: %', item.sig; end if;
    execute format('revoke all on function %s from public', item.sig);
    for grantee_name in select distinct r.rolname from pg_proc p cross join lateral aclexplode(coalesce(p.proacl, acldefault('f', p.proowner))) a
      join pg_roles r on r.oid = a.grantee where p.oid = to_regprocedure(item.sig) and a.grantee <> p.proowner loop
      execute format('revoke all on function %s from %I', item.sig, grantee_name);
    end loop;
    select string_agg(quote_ident(g), ',') into grantee_list from unnest(item.grantees) g;
    if grantee_list is not null then execute format('grant execute on function %s to %s', item.sig, grantee_list); end if;
  end loop;
end;
$acl$;

-- 10. Trigger last, so it only fires once everything it writes to is in place.
create trigger welcome_new_profile after insert on public.profiles
  for each row execute function private.welcome_new_profile();

-- 11. Drop migration-only capabilities.
revoke create on schema private from connection_rpc, push_rpc;
revoke connection_rpc from current_user;
revoke push_rpc from current_user;
commit;
