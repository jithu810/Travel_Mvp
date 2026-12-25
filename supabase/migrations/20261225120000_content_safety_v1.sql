-- LOCAL REVIEW PROPOSAL (P63). No live execution authorized; a live apply needs separate approval naming the project.
-- Content safety v1: report a journey or profile, list blocked users, accept terms, and block side effects on
-- profile connections. Depends on profile_connections_auth_identity and chat_v1.
-- PII rule: report details never appear in RAISE text or DETAIL; input is validated before any insert.
--
-- Advisory lock order (no cycle, so chat_mutate and connection_mutate cannot deadlock on these):
--   block:   'chat:<pair>' (chat_mutate) -> 'connection:<pair>' (chat_blocks trigger)
--   connect: 'connection:<pair>' -> 'connection-sender:<actor>' (connection_mutate, unchanged)
--   report:  'safety-actor:<actor>' only
-- connection_mutate never takes a chat lock, so nothing waits in the opposite direction.
-- This claim covers advisory locks only; a rare row-lock deadlock (for example mark-read against the block trigger)
-- is still possible, aborts one side cleanly, and the client retries.
--
-- A block is not revealed by an error: for a blocked pair, connection_mutate request, accept and follow-on run the
-- same validation and limits as for any pair, then return the current summary without writing.
-- Accepted weak signals to the blocked person (same approach as chat_v1):
--   * an existing buddy connection ends, their follow (and the other one) turns off and its revision advances,
--   * a pending request becomes cancelled and the pair's notifications disappear,
--   * public follower / following / friend counts drop,
--   * a new request or follow appears to succeed but the state stays unchanged,
--   * an unstored request does not count against the 20 per hour or 50 pending limits and its request_id stays
--     unused, so someone probing those limits could notice.
--
-- CHANGES EXISTING LIVE ROWS (section 11): for every pair already in private.chat_blocks (either direction) it
--   * deletes their row in private.connection_friendships,
--   * sets their 'accepted' requests to 'removed' and 'pending' ones to 'cancelled' (revision + 1),
--   * disables their enabled private.connection_follows rows in both directions (revision + 1),
--   * deletes their private.connection_notifications.
-- These changes are not restored by unblocking. Pairs without a block are not touched.
begin;
set local lock_timeout = '3s';

-- 1. Fail closed if connection_mutate is not the reviewed definition (checked before anything is created).
do $guard$
declare target oid; body text; owner_name name; definer boolean;
begin
  target := to_regprocedure('private.connection_mutate(uuid,text,uuid,integer,boolean,uuid[])');
  if target is null then raise exception 'Expected connection function missing'; end if;
  select p.prosrc, pg_get_userbyid(p.proowner), p.prosecdef into body, owner_name, definer from pg_proc p where p.oid = target;
  if md5(regexp_replace(body, '\s', '', 'g')) <> 'ffd9f9c36d7de3565b48fcd66c088f3e' or owner_name <> 'connection_rpc' or not definer
    or has_function_privilege('anon', target, 'execute') or not has_function_privilege('authenticated', target, 'execute')
    or exists (select 1 from pg_proc p cross join lateral aclexplode(coalesce(p.proacl, acldefault('f', p.proowner))) a
      where p.oid = target and a.grantee = 0 and a.privilege_type = 'EXECUTE') then
    raise exception 'connection_mutate differs from reviewed baseline';
  end if;
end;
$guard$;

-- 1b. Take every strong table lock now, in one order, in the strongest mode needed later (CREATE POLICY), so no
-- lock is upgraded halfway. journeys before profiles matches save_journey / copy_journey (the journey row, then the
-- profile FK check). chat_blocks before profiles matches chat_list and chat_mutate by conversation id. chat_mutate
-- by target id reads profiles first, so a rare deadlock or lock timeout is possible: the whole migration then rolls
-- back and can be run again. The connection tables need no explicit lock: connection_mutate reads profiles before
-- touching them, and the cleanup only needs ordinary row locks.
lock table public.journeys in access exclusive mode;
lock table private.chat_blocks in access exclusive mode;
lock table public.profiles in access exclusive mode;

-- 2. Narrow owner role. Membership and CREATE are migration-only and removed below.
create role safety_rpc nologin noinherit nosuperuser nobypassrls;
grant usage on schema public, private to safety_rpc;
grant safety_rpc to current_user with inherit true, set true;
grant create on schema private to safety_rpc;

-- 3. Tables (private schema, RLS on, no client grants).
create table private.content_reports (
  id uuid primary key default gen_random_uuid(),
  reporter_id uuid references public.profiles(id) on delete set null,
  reported_id uuid references public.profiles(id) on delete set null,
  journey_id uuid references public.journeys(id) on delete set null,
  kind text not null check (kind in ('journey','profile')),
  reason text not null check (reason in ('spam','harassment','inappropriate','other')),
  details text check (details is null or char_length(details) <= 500),
  status text not null default 'open' check (status in ('open','closed')),
  created_at timestamptz not null default clock_timestamp(),
  closed_at timestamptz
);
create index content_reports_reporter on private.content_reports(reporter_id, created_at desc);
create index content_reports_reported on private.content_reports(reported_id);
create index content_reports_journey on private.content_reports(journey_id);
create index content_reports_created on private.content_reports(created_at);

create table private.terms_acceptances (
  user_id uuid not null references public.profiles(id) on delete cascade,
  version text not null,
  accepted_at timestamptz not null default clock_timestamp(),
  primary key (user_id, version)
);

alter table private.content_reports enable row level security;
alter table private.terms_acceptances enable row level security;

do $tacl$
declare tbl text; grantee_name name;
begin
  foreach tbl in array array['private.content_reports','private.terms_acceptances'] loop
    execute format('revoke all on table %s from public', tbl);
    for grantee_name in select distinct r.rolname from pg_class c cross join lateral aclexplode(coalesce(c.relacl, acldefault('r', c.relowner))) a
      join pg_roles r on r.oid = a.grantee where c.oid = tbl::regclass and a.grantee <> c.relowner loop
      execute format('revoke all on table %s from %I', tbl, grantee_name);
    end loop;
  end loop;
end;
$tacl$;
grant select, insert on private.content_reports to safety_rpc;
grant select, insert on private.terms_acceptances to safety_rpc;
grant select (blocker_id, blocked_id, created_at) on private.chat_blocks to safety_rpc;

-- 4. Installer-owned helpers.
-- Null without a profile row, so a still-valid token of a deleted account gets 'Sign in required', not an FK error.
create function private.safety_uid() returns uuid language sql stable security definer set search_path='' as $$
  select p.id from public.profiles p where p.id = auth.uid()
$$;

-- The one server-side place for the required terms version.
create function private.safety_required_terms() returns text language sql immutable security invoker set search_path='' as $$ select '2026-12-25'::text $$;

-- Report retention: 90 days, pruned on the report path. safety_rpc keeps no DELETE.
create function private.safety_prune_reports() returns void language sql volatile security definer set search_path='' as $$
  delete from private.content_reports r where r.created_at < clock_timestamp() - interval '90 days'
$$;

-- Used by connection_mutate so connection_rpc gets no read access to chat_blocks. VOLATILE so it sees a block
-- committed while the caller was waiting for the pair lock.
create function private.connection_blocked(p_a uuid, p_b uuid) returns boolean language sql volatile security definer set search_path='' as $$
  select exists (select 1 from private.chat_blocks b
    where (b.blocker_id = p_a and b.blocked_id = p_b) or (b.blocker_id = p_b and b.blocked_id = p_a))
$$;

-- A block ends every connection between the two people. Unblock restores nothing.
-- Follow rows are kept (disabled, revision advanced) because clients send expected_revision.
-- Installer only: runs from the block trigger and once for the blocks that existed before this migration.
create function private.safety_end_connections(p_a uuid, p_b uuid) returns void language plpgsql volatile security invoker set search_path='' as $$
declare v_low uuid := least(p_a, p_b); v_high uuid := greatest(p_a, p_b);
begin
  perform pg_catalog.pg_advisory_xact_lock(pg_catalog.hashtextextended('connection:' || v_low::text || ':' || v_high::text, 0));
  delete from private.connection_friendships f where f.user_low = v_low and f.user_high = v_high;
  update private.connection_requests r set status = case r.status when 'accepted' then 'removed' else 'cancelled' end,
      revision = r.revision + 1, updated_at = clock_timestamp()
    where least(r.sender_id, r.recipient_id) = v_low and greatest(r.sender_id, r.recipient_id) = v_high and r.status in ('accepted','pending');
  update private.connection_follows f set enabled = false, revision = f.revision + 1, updated_at = clock_timestamp()
    where f.enabled and ((f.follower_id = v_low and f.followed_id = v_high) or (f.follower_id = v_high and f.followed_id = v_low));
  delete from private.connection_notifications n
    where (n.recipient_id = v_low and n.actor_id = v_high) or (n.recipient_id = v_high and n.actor_id = v_low);
end;
$$;

create function private.safety_apply_block() returns trigger language plpgsql volatile security definer set search_path='' as $$
begin
  perform private.safety_end_connections(new.blocker_id, new.blocked_id);
  return null;
end;
$$;

-- 5. Row policies for safety_rpc.
create policy content_reports_own_select on private.content_reports for select to safety_rpc using ((select private.safety_uid()) = reporter_id);
create policy content_reports_own_insert on private.content_reports for insert to safety_rpc with check ((select private.safety_uid()) = reporter_id);
create policy terms_acceptances_own_select on private.terms_acceptances for select to safety_rpc using ((select private.safety_uid()) = user_id);
create policy terms_acceptances_own_insert on private.terms_acceptances for insert to safety_rpc with check ((select private.safety_uid()) = user_id);
create policy chat_blocks_safety_own on private.chat_blocks for select to safety_rpc using ((select private.safety_uid()) = blocker_id);

-- 6. safety_rpc-owned functions.
create function private.safety_report(p_kind text, p_target uuid, p_reason text, p_details text) returns jsonb
language plpgsql volatile security definer set search_path='' set lock_timeout='5s' as $$
declare v_actor uuid := private.safety_uid(); v_reported uuid; v_journey uuid; v_details text;
begin
  if v_actor is null then raise exception 'Sign in required' using errcode = '28000'; end if;
  if p_kind is null or p_kind not in ('journey','profile') or p_target is null
    or p_reason is null or p_reason not in ('spam','harassment','inappropriate','other') then
    raise exception 'Invalid report' using errcode = '22023';
  end if;
  if p_details ~ '\S' then
    if char_length(p_details) > 500 then raise exception 'Details are too long' using errcode = '22023'; end if;
    v_details := p_details;
  end if;

  if p_kind = 'journey' then
    select j.id, j.user_id into v_journey, v_reported from public.journeys j where j.id = p_target and j.status = 'published';
  else
    select p.id into v_reported from public.profiles p where p.id = p_target;
  end if;
  if v_reported is null then raise exception 'Content unavailable' using errcode = '42501'; end if;
  if v_reported = v_actor then raise exception 'Cannot report yourself' using errcode = '22023'; end if;

  -- Actor lock makes the duplicate check and hourly limit hold under concurrency.
  -- Only an OPEN report from the last 24 h is a duplicate: once the owner closes it, the same target can be reported again.
  perform pg_catalog.pg_advisory_xact_lock(pg_catalog.hashtextextended('safety-actor:' || v_actor::text, 0));
  perform private.safety_prune_reports();
  if exists (select 1 from private.content_reports r where r.reporter_id = v_actor and r.created_at > clock_timestamp() - interval '24 hours'
      and r.status = 'open' and r.kind = p_kind
      and case when p_kind = 'journey' then r.journey_id = v_journey else r.reported_id = v_reported end) then
    return jsonb_build_object('reported', true);
  end if;
  if (select count(*) from private.content_reports r where r.reporter_id = v_actor and r.created_at > clock_timestamp() - interval '1 hour') >= 10 then
    raise exception 'Too many reports. Please try later.' using errcode = '54000';
  end if;
  begin
    insert into private.content_reports(reporter_id, reported_id, journey_id, kind, reason, details)
      values (v_actor, v_reported, v_journey, p_kind, p_reason, v_details);
  exception when foreign_key_violation then
    -- The target was deleted while the report was being filed.
    raise exception 'Content unavailable' using errcode = '42501';
  end;
  return jsonb_build_object('reported', true);
end;
$$;

create function private.safety_blocked_list() returns jsonb language plpgsql stable security definer set search_path='' as $$
declare v_actor uuid := private.safety_uid(); v_result jsonb;
begin
  if v_actor is null then raise exception 'Sign in required' using errcode = '28000'; end if;
  select coalesce(jsonb_agg(jsonb_build_object('id', q.id, 'username', q.username,
      'displayName', coalesce(nullif(btrim(q.display_name), ''), nullif(btrim(q.username), ''), 'Traveler'),
      'blockedAt', q.created_at) order by q.created_at desc, q.id desc), '[]'::jsonb) into v_result
  from (select p.id, p.username, p.display_name, b.created_at from private.chat_blocks b
    join public.profiles p on p.id = b.blocked_id where b.blocker_id = v_actor
    order by b.created_at desc, p.id desc limit 500) q;
  return v_result;
end;
$$;

create function private.safety_terms_status() returns jsonb language plpgsql stable security definer set search_path='' as $$
declare v_actor uuid := private.safety_uid(); v_required text := private.safety_required_terms();
begin
  if v_actor is null then raise exception 'Sign in required' using errcode = '28000'; end if;
  return jsonb_build_object('requiredVersion', v_required,
    'accepted', exists (select 1 from private.terms_acceptances t where t.user_id = v_actor and t.version = v_required));
end;
$$;

create function private.safety_accept_terms(p_version text) returns jsonb language plpgsql volatile security definer set search_path='' set lock_timeout='5s' as $$
declare v_actor uuid := private.safety_uid(); v_required text := private.safety_required_terms();
begin
  if v_actor is null then raise exception 'Sign in required' using errcode = '28000'; end if;
  if p_version is distinct from v_required then raise exception 'Terms version changed' using errcode = '22023'; end if;
  insert into private.terms_acceptances(user_id, version) values (v_actor, v_required) on conflict do nothing;
  return jsonb_build_object('requiredVersion', v_required, 'accepted', true);
end;
$$;

-- 7. Public SECURITY INVOKER wrappers (authenticated only).
create function public.report_content(kind text, target_id uuid, reason text, details text default null) returns jsonb
  language sql volatile security invoker set search_path='' as $$ select private.safety_report(kind, target_id, reason, details); $$;
create function public.list_blocked_users() returns jsonb
  language sql stable security invoker set search_path='' as $$ select private.safety_blocked_list(); $$;
create function public.get_terms_status() returns jsonb
  language sql stable security invoker set search_path='' as $$ select private.safety_terms_status(); $$;
create function public.accept_terms(version text) returns jsonb
  language sql volatile security invoker set search_path='' as $$ select private.safety_accept_terms(version); $$;

-- 8. Ownership transfer, then final ACLs while the temporary membership is still held.
alter function private.safety_report(text, uuid, text, text) owner to safety_rpc;
alter function private.safety_blocked_list() owner to safety_rpc;
alter function private.safety_terms_status() owner to safety_rpc;
alter function private.safety_accept_terms(text) owner to safety_rpc;

do $acl$
declare item record; grantee_name name; grantee_list text;
begin
  for item in select * from (values
    ('private.safety_uid()', array['safety_rpc']),
    ('private.safety_required_terms()', array['safety_rpc']),
    ('private.safety_prune_reports()', array['safety_rpc']),
    ('private.connection_blocked(uuid,uuid)', array['connection_rpc']),
    ('private.safety_end_connections(uuid,uuid)', array[]::text[]),
    ('private.safety_apply_block()', array[]::text[]),
    ('private.safety_report(text,uuid,text,text)', array['authenticated']),
    ('private.safety_blocked_list()', array['authenticated']),
    ('private.safety_terms_status()', array['authenticated']),
    ('private.safety_accept_terms(text)', array['authenticated']),
    ('public.report_content(text,uuid,text,text)', array['authenticated']),
    ('public.list_blocked_users()', array['authenticated']),
    ('public.get_terms_status()', array['authenticated']),
    ('public.accept_terms(text)', array['authenticated'])
  ) v(sig, grantees) loop
    if to_regprocedure(item.sig) is null then raise exception 'Expected safety function missing: %', item.sig; end if;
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

-- 9. connection_mutate: same signature, owner and ACL. The only change is one added line at each of the three write
-- points (follow on, new request, accept), all after the pair lock and after the existing validation and limits.
-- Removing the lines that call private.connection_blocked gives back the reviewed definition.
-- A blocked new request is inserted and rolled back in a subtransaction, so an id already used by another pair fails
-- exactly as it does for an unblocked pair.
grant connection_rpc to current_user with inherit true, set true;
create or replace function private.connection_mutate(target_id uuid,action text,request_id uuid,expected_revision integer,enabled boolean,notification_ids uuid[]) returns jsonb language plpgsql volatile security definer set search_path='' as $$
declare actor uuid:=private.connection_uid(); req private.connection_requests; prior_revision integer; prior_enabled boolean; low_id uuid; high_id uuid;
begin
  if actor is null then raise exception 'Sign in required' using errcode='28000'; end if;
  if target_id is null or not exists(select 1 from public.profiles where id=target_id) then raise exception 'Profile unavailable' using errcode='22023'; end if;
  if action is null or action not in ('request','accept','decline','cancel','remove','follow','read') then raise exception 'Invalid action' using errcode='22023'; end if;
  if action='read' then
    if notification_ids is null or cardinality(notification_ids)>50 or cardinality(notification_ids)<1 then raise exception 'Invalid notifications' using errcode='22023'; end if;
    if exists(select 1 from unnest(notification_ids) i where i is null or not exists(select 1 from private.connection_notifications n where n.id=i and n.recipient_id=actor)) then raise exception 'Notification unavailable' using errcode='42501'; end if;
    update private.connection_notifications n set read_at=coalesce(n.read_at,clock_timestamp()) where n.id=any(notification_ids) and n.recipient_id=actor;
    return private.connection_summary(target_id);
  end if;
  if actor=target_id then raise exception 'Cannot connect to yourself' using errcode='22023'; end if;
  low_id:=least(actor,target_id); high_id:=greatest(actor,target_id);
  -- Every pair mutation takes this same transaction lock, including missing rows.
  perform pg_catalog.pg_advisory_xact_lock(pg_catalog.hashtextextended('connection:'||low_id::text||':'||high_id::text,0));
  if action='follow' then
    if enabled is null or expected_revision is null or expected_revision<0 then raise exception 'Invalid follow' using errcode='22023'; end if;
    select f.revision,f.enabled into prior_revision,prior_enabled from private.connection_follows f where f.follower_id=actor and f.followed_id=target_id;
    if coalesce(prior_revision,0)<>expected_revision then raise exception 'Connection changed. Refresh before trying again.' using errcode='40001'; end if;
    if enabled and private.connection_blocked(actor,target_id) then return private.connection_summary(target_id); end if;
    if coalesce(prior_enabled,false)<>enabled then
      insert into private.connection_follows(follower_id,followed_id,enabled,revision) values(actor,target_id,enabled,1)
      on conflict(follower_id,followed_id) do update set enabled=excluded.enabled,revision=connection_follows.revision+1,updated_at=clock_timestamp();
    end if;
    return private.connection_summary(target_id);
  end if;
  if request_id is null then raise exception 'Request ID required' using errcode='22023'; end if;
  select r.* into req from private.connection_requests r where r.id=request_id;
  if action='request' then
    if req.id is not null then
      if req.sender_id<>actor or req.recipient_id<>target_id then raise exception 'Request unavailable' using errcode='42501'; end if;
      return private.connection_summary(target_id); -- terminal replay never resurrects
    end if;
    if exists(select 1 from private.connection_friendships where user_low=low_id and user_high=high_id)
      or exists(select 1 from private.connection_requests where least(sender_id,recipient_id)=low_id and greatest(sender_id,recipient_id)=high_id and status='pending') then
      return private.connection_summary(target_id); -- opposite request never autoaccepts
    end if;
    -- Actor lock makes limits hold even for simultaneous requests to distinct peers.
    perform pg_catalog.pg_advisory_xact_lock(pg_catalog.hashtextextended('connection-sender:'||actor::text,0));
    if (select count(*) from private.connection_requests where sender_id=actor and created_at>clock_timestamp()-interval '1 hour')>=20
      or (select count(*) from private.connection_requests where sender_id=actor and status='pending')>=50 then raise exception 'Too many requests. Please try later.' using errcode='54000'; end if;
    if private.connection_blocked(actor,target_id) then begin insert into private.connection_requests(id,sender_id,recipient_id) values(request_id,actor,target_id); raise sqlstate 'BLK01'; exception when sqlstate 'BLK01' then return private.connection_summary(target_id); end; end if;
    insert into private.connection_requests(id,sender_id,recipient_id) values(request_id,actor,target_id);
    insert into private.connection_notifications(recipient_id,actor_id,request_id,kind) values(target_id,actor,request_id,'friend_request') on conflict do nothing;
    return private.connection_summary(target_id);
  end if;
  if req.id is null or least(req.sender_id,req.recipient_id)<>low_id or greatest(req.sender_id,req.recipient_id)<>high_id then raise exception 'Request unavailable' using errcode='42501'; end if;
  if action in ('accept','decline') and req.recipient_id<>actor then raise exception 'Recipient required' using errcode='42501'; end if;
  if action='cancel' and req.sender_id<>actor then raise exception 'Sender required' using errcode='42501'; end if;
  if action='remove' then
    if req.status='accepted' then
      delete from private.connection_friendships where connection_friendships.request_id=req.id and user_low=low_id and user_high=high_id;
      update private.connection_requests set status='removed',revision=revision+1,updated_at=clock_timestamp() where id=req.id;
    end if;
    return private.connection_summary(target_id);
  end if;
  if expected_revision is null or expected_revision<1 then raise exception 'Revision required' using errcode='22023'; end if;
  if req.status<>'pending' then return private.connection_summary(target_id); end if;
  if req.revision<>expected_revision then raise exception 'Request changed. Refresh before trying again.' using errcode='40001'; end if;
  if action='accept' and private.connection_blocked(actor,target_id) then return private.connection_summary(target_id); end if;
  update private.connection_requests set status=case action when 'accept' then 'accepted' when 'decline' then 'declined' else 'cancelled' end,revision=revision+1,updated_at=clock_timestamp() where id=req.id;
  if action='accept' then
    insert into private.connection_friendships(user_low,user_high,request_id) values(low_id,high_id,req.id) on conflict do nothing;
    insert into private.connection_notifications(recipient_id,actor_id,request_id,kind) values(req.sender_id,actor,req.id,'friend_accepted') on conflict do nothing;
  end if;
  return private.connection_summary(target_id);
end; $$;
revoke connection_rpc from current_user;

-- 10. Trigger and public table access (the tables involved were locked in section 1b).
create trigger chat_blocks_end_connections after insert on private.chat_blocks
  for each row execute function private.safety_apply_block();
grant select (id, username, display_name) on public.profiles to safety_rpc;
create policy profiles_safety_identity on public.profiles for select to safety_rpc using (true);
grant select (id, user_id, status) on public.journeys to safety_rpc;
create policy journeys_safety_published on public.journeys for select to safety_rpc using (status = 'published');

-- 11. Blocks made before this migration (see header). chat_blocks has been locked since section 1b and the trigger
-- exists, so no block can fall between this cleanup and the trigger.
do $existing$
declare pair record;
begin
  for pair in select distinct least(b.blocker_id, b.blocked_id) as low_id, greatest(b.blocker_id, b.blocked_id) as high_id
    from private.chat_blocks b order by 1, 2 loop
    perform private.safety_end_connections(pair.low_id, pair.high_id);
  end loop;
end;
$existing$;

-- 12. Drop migration-only capabilities last.
revoke create on schema private from safety_rpc;
revoke safety_rpc from current_user;
commit;
