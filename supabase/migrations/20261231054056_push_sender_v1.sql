-- Applied live 2026-12-31 as 20261231054056 (P84), with enabled = false. Runbook and rollback: docs/push-sender.md.
-- Push sender v1: an outbox for buddy and announcement pushes, filled by two statement triggers, and four
-- service_role-only functions used by the send-push Edge Function. Depends on app_notifications_v1.
-- Additive only: no existing function, table grant or policy changes. Creates no extension, cron job or secret,
-- and ships with enabled = false, so nothing is queued or sent until the owner turns it on.
-- PII rule: the outbox holds random ids, status and codes only. Warnings and errors carry no ids, tokens or text.
begin;
set local lock_timeout = '3s';

-- 1. Fail closed, before anything is created, if a reused piece is missing or a new name is already taken.
do $guard$
begin
  if to_regclass('private.connection_notifications') is null or to_regclass('private.connection_requests') is null
    or to_regclass('private.app_notifications') is null or to_regclass('private.announcements') is null
    or to_regclass('private.push_devices') is null or to_regclass('public.profiles') is null
    or to_regprocedure('private.connection_blocked(uuid,uuid)') is null
    or not exists (select 1 from pg_roles where rolname = 'service_role') then
    raise exception 'push sender prerequisites are missing';
  end if;
  if not has_function_privilege(current_user, 'private.connection_blocked(uuid,uuid)', 'execute') then
    raise exception 'push sender prerequisites are missing';
  end if;
  if to_regclass('private.push_settings') is not null or to_regclass('private.push_outbox') is not null
    or exists (select 1 from pg_proc p join pg_namespace n on n.oid = p.pronamespace
      where n.nspname in ('private','public') and p.proname in ('push_queue_buddy','push_queue_app','push_wake','push_tick',
        'push_health','push_claim_batch','push_finish_batch','push_claim_receipts','push_finish_receipts'))
    or exists (select 1 from pg_trigger where tgname in ('push_queue_buddy','push_queue_app')
      and tgrelid in ('private.connection_notifications'::regclass, 'private.app_notifications'::regclass)) then
    raise exception 'push sender objects already exist';
  end if;
end;
$guard$;

-- The triggers need this lock; take it once, up front, buddy table first.
lock table private.connection_notifications, private.app_notifications in share row exclusive mode;

-- 2. Tables. RLS on, no policies, no grants: only the owner and the functions below touch them.
create table private.push_settings (
  singleton boolean primary key default true check (singleton),
  enabled boolean not null default false,
  hold_until timestamptz,
  hold_code text
);
insert into private.push_settings default values;

-- No foreign keys, on purpose: a check could wait on a phone signing out or fail a whole broadcast.
-- Orphans are skipped at claim time.
create table private.push_outbox (
  id bigint generated always as identity primary key,
  source text not null check (source in ('buddy','app')),
  notification_id uuid not null,
  device_id uuid not null,
  status text not null default 'pending'
    check (status in ('pending','sending','ticketed','delivered','failed','unconfirmed','skipped')),
  attempts smallint not null default 0,
  due_at timestamptz not null default clock_timestamp(), -- pending: next try; sending: lease end; ticketed: next receipt check
  claim_id uuid,
  claimed_at timestamptz,
  ticket_id text,
  code text,
  created_at timestamptz not null default clock_timestamp(),
  finished_at timestamptz,
  unique (device_id, source, notification_id)
);
create index push_outbox_due on private.push_outbox(due_at) where status in ('pending','sending','ticketed');
create index push_outbox_finished on private.push_outbox(finished_at) where finished_at is not null;

alter table private.push_settings enable row level security;
alter table private.push_outbox enable row level security;

-- 3. Owner-only functions.
-- Asks the Edge Function to run. net and vault are resolved only when this runs; if they are missing the answer is
-- false with a warning. The queued request is sent by pg_net only after commit.
create function private.push_wake() returns boolean
language plpgsql volatile security invoker set search_path='' set lock_timeout='500ms' as $$
declare v_url text; v_secret text;
begin
  select s.decrypted_secret into v_url from vault.decrypted_secrets s where s.name = 'send_push_url';
  select s.decrypted_secret into v_secret from vault.decrypted_secrets s where s.name = 'send_push_secret';
  if v_url is null or v_url !~ '^https://[a-z0-9]{20}\.supabase\.co/functions/v1/send-push$'
    or v_secret is null or char_length(v_secret) < 32 then
    return false;
  end if;
  perform net.http_post(url := v_url, body := '{}'::jsonb, params := '{}'::jsonb,
    headers := jsonb_build_object('Content-Type', 'application/json', 'x-send-push-secret', v_secret),
    timeout_milliseconds := 5000);
  return true;
exception when others then
  raise warning 'push wake skipped (SQLSTATE %)', sqlstate;
  return false;
end;
$$;

-- 4. Triggers. Nothing here may fail or noticeably delay the action that caused it: short lock wait, every step in
-- its own exception block, warnings with the SQLSTATE only. A cancel (57014) is not catchable.
create function private.push_queue_buddy() returns trigger
language plpgsql volatile security definer set search_path='' set lock_timeout='500ms' as $$
declare v_hold timestamptz; v_count integer := 0;
begin
  begin
    select s.hold_until into v_hold from private.push_settings s where s.enabled;
    if not found then return null; end if;
    insert into private.push_outbox(source, notification_id, device_id)
      select 'buddy', n.id, d.id from new_rows n join private.push_devices d on d.user_id = n.recipient_id
      on conflict do nothing;
    get diagnostics v_count = row_count;
  exception when others then
    raise warning 'push queue skipped (SQLSTATE %)', sqlstate;
    return null;
  end;
  -- One wake-up per transaction. A rollback takes the rows, the request and this marker away together.
  if v_count > 0 and (v_hold is null or v_hold <= clock_timestamp())
    and current_setting('journey_push.woken', true) is distinct from '1' then
    begin
      if private.push_wake() then perform set_config('journey_push.woken', '1', true); end if;
    exception when others then
      raise warning 'push wake skipped (SQLSTATE %)', sqlstate;
    end;
  end if;
  return null;
end;
$$;

-- Announcements only: a welcome is never pushed.
create function private.push_queue_app() returns trigger
language plpgsql volatile security definer set search_path='' set lock_timeout='500ms' as $$
declare v_hold timestamptz; v_count integer := 0;
begin
  begin
    select s.hold_until into v_hold from private.push_settings s where s.enabled;
    if not found then return null; end if;
    insert into private.push_outbox(source, notification_id, device_id)
      select 'app', n.id, d.id from new_rows n join private.push_devices d on d.user_id = n.recipient_id
      where n.kind = 'announcement'
      on conflict do nothing;
    get diagnostics v_count = row_count;
  exception when others then
    raise warning 'push queue skipped (SQLSTATE %)', sqlstate;
    return null;
  end;
  if v_count > 0 and (v_hold is null or v_hold <= clock_timestamp())
    and current_setting('journey_push.woken', true) is distinct from '1' then
    begin
      if private.push_wake() then perform set_config('journey_push.woken', '1', true); end if;
    exception when others then
      raise warning 'push wake skipped (SQLSTATE %)', sqlstate;
    end;
  end if;
  return null;
end;
$$;

-- Run by cron every 5 minutes: expire, prune, and wake the sender only when something is due.
create function private.push_tick() returns void
language plpgsql volatile security invoker set search_path='' set lock_timeout='5s' as $$
declare v_now timestamptz := clock_timestamp();
begin
  update private.push_outbox o set status = 'failed', code = 'lease_expired', finished_at = v_now
    where o.status = 'sending' and o.due_at <= v_now and o.attempts >= 3;
  update private.push_outbox o set status = 'skipped', code = 'expired', finished_at = v_now
    where (o.status = 'pending' or (o.status = 'sending' and o.due_at <= v_now))
      and o.created_at < v_now - interval '24 hours';
  update private.push_outbox o set status = 'unconfirmed', finished_at = v_now
    where o.status = 'ticketed' and o.claimed_at < v_now - interval '24 hours';
  delete from private.push_outbox o where o.finished_at < v_now - interval '7 days';
  if exists (select 1 from private.push_settings s where s.enabled and (s.hold_until is null or s.hold_until <= v_now))
    and exists (select 1 from private.push_outbox o where o.status in ('pending','sending','ticketed') and o.due_at <= v_now) then
    perform private.push_wake();
  end if;
end;
$$;

create function private.push_health() returns jsonb
language sql stable security invoker set search_path='' as $$
  select jsonb_build_object('enabled', s.enabled, 'holdUntil', s.hold_until, 'holdCode', s.hold_code,
    'last24h', coalesce((select jsonb_agg(jsonb_build_object('status', g.status, 'code', g.code, 'count', g.n)
        order by g.status, g.code)
      from (select o.status, o.code, count(*) n from private.push_outbox o
        where o.created_at > now() - interval '24 hours' group by o.status, o.code) g), '[]'::jsonb),
    'oldestPendingSeconds', (select floor(extract(epoch from clock_timestamp() - min(o.created_at)))::bigint
      from private.push_outbox o where o.status = 'pending'),
    'devices', (select count(*) from private.push_devices))
  from private.push_settings s;
$$;

-- 5. Sender functions (service_role only). A row belongs to a run through claim_id while status = 'sending'.
create function public.push_claim_batch(p_limit integer) returns jsonb
language plpgsql volatile security definer set search_path='' set lock_timeout='5s' as $$
declare
  v_now timestamptz := clock_timestamp();
  v_claim uuid := gen_random_uuid();
  v_claimed integer := 0;
  v_messages jsonb := '[]'::jsonb;
  item private.push_outbox;
  v_skip text;
  v_token text;
  v_owner uuid;
  v_recipient uuid;
  v_actor uuid;
  v_kind text;
  v_read timestamptz;
  v_request text;
  v_announcement text;
  v_audience text;
  v_key text;
  v_name text;
  v_title text;
  v_body text;
begin
  if p_limit is null or p_limit < 1 or p_limit > 100 then
    raise exception 'Invalid push input' using errcode = '22023';
  end if;
  if not exists (select 1 from private.push_settings s where s.enabled and (s.hold_until is null or s.hold_until <= v_now)) then
    return jsonb_build_object('claimId', null, 'claimed', 0, 'messages', v_messages);
  end if;
  -- A lease that ran out on the last attempt is not tried again.
  update private.push_outbox o set status = 'failed', code = 'lease_expired', finished_at = v_now
    where o.id in (select x.id from private.push_outbox x
      where x.status = 'sending' and x.due_at <= v_now and x.attempts >= 3 for update skip locked);

  for item in
    select o.* from private.push_outbox o
    where o.status in ('pending','sending') and o.due_at <= v_now and (o.status = 'pending' or o.attempts < 3)
    order by (o.source <> 'buddy'), o.due_at, o.id
    limit p_limit
    for update skip locked
  loop
    v_claimed := v_claimed + 1;
    v_skip := null; v_token := null; v_owner := null; v_recipient := null; v_actor := null; v_kind := null;
    v_read := null; v_request := null; v_announcement := null; v_audience := null; v_key := null;
    v_name := null; v_title := null; v_body := null;

    select d.token, d.user_id into v_token, v_owner from private.push_devices d where d.id = item.device_id;
    if item.source = 'buddy' then
      select n.recipient_id, n.actor_id, n.kind, n.read_at, r.status,
          coalesce(nullif(btrim(p.display_name), ''), nullif(btrim(p.username), ''), 'Traveler')
        into v_recipient, v_actor, v_kind, v_read, v_request, v_name
        from private.connection_notifications n
        join private.connection_requests r on r.id = n.request_id
        join public.profiles p on p.id = n.actor_id
        where n.id = item.notification_id;
    else
      select a.recipient_id, a.kind, a.read_at, a.title, a.body, s.status, s.audience, s.send_key
        into v_recipient, v_kind, v_read, v_title, v_body, v_announcement, v_audience, v_key
        from private.app_notifications a
        join private.announcements s on s.id = a.announcement_id
        where a.id = item.notification_id;
    end if;

    if v_recipient is null or v_token is null then v_skip := 'gone';
    elsif v_owner <> v_recipient then v_skip := 'moved';
    elsif v_read is not null then v_skip := 'read';
    elsif (v_kind = 'friend_request' and v_request <> 'pending')
      or (v_kind = 'friend_accepted' and v_request <> 'accepted') then v_skip := 'answered';
    elsif item.source = 'buddy' and private.connection_blocked(v_recipient, v_actor) then v_skip := 'blocked';
    elsif item.source = 'app' and v_announcement <> 'sent' then v_skip := 'withdrawn';
    -- The test account is also part of 'all': do not buzz that phone twice for one message.
    elsif v_audience = 'all' and exists (select 1 from private.announcements t
        join private.app_notifications ta on ta.announcement_id = t.id and ta.recipient_id = v_recipient
        join private.push_outbox x on x.source = 'app' and x.notification_id = ta.id and x.device_id = item.device_id
        where t.send_key = v_key and t.audience = 'test' and x.ticket_id is not null
          and x.status in ('ticketed','delivered','unconfirmed')) then v_skip := 'duplicate';
    elsif v_kind = 'friend_request' and exists (select 1 from private.push_outbox x
        join private.connection_notifications n on n.id = x.notification_id
        where x.device_id = item.device_id and x.source = 'buddy' and x.id <> item.id
          and x.status in ('sending','ticketed','delivered','unconfirmed') and x.claimed_at > v_now - interval '24 hours'
          and n.actor_id = v_actor and n.kind = 'friend_request') then v_skip := 'repeat';
    elsif item.created_at < v_now - interval '24 hours' then v_skip := 'expired';
    end if;

    if v_skip is not null then
      update private.push_outbox o set status = 'skipped', code = v_skip, finished_at = v_now where o.id = item.id;
    else
      update private.push_outbox o set status = 'sending', attempts = o.attempts + 1, claim_id = v_claim,
        claimed_at = v_now, due_at = v_now + interval '3 minutes', ticket_id = null, code = null
        where o.id = item.id;
      v_messages := v_messages || jsonb_build_array(jsonb_build_object('id', item.id, 'token', v_token, 'kind', v_kind,
        'notificationId', item.notification_id, 'name', v_name, 'title', v_title, 'body', v_body));
    end if;
  end loop;

  return jsonb_build_object('claimId', case when v_claimed > 0 then v_claim end, 'claimed', v_claimed, 'messages', v_messages);
end;
$$;

create function public.push_finish_batch(p_claim uuid, p_results jsonb, p_hold text default null) returns jsonb
language plpgsql volatile security definer set search_path='' set lock_timeout='5s' as $$
declare
  v_now timestamptz := clock_timestamp();
  result record;
  item private.push_outbox;
  v_applied integer := 0;
  v_ignored integer := 0;
  v_dropped integer := 0;
begin
  -- Fixed error text: input is never echoed. Separate checks, because SQL does not promise to stop at the first.
  if p_claim is null or p_results is null or jsonb_typeof(p_results) <> 'array'
    or (p_hold is not null and p_hold <> 'PUSH_TOO_MANY_NOTIFICATIONS') then
    raise exception 'Invalid push input' using errcode = '22023';
  end if;
  if jsonb_array_length(p_results) > 100 or exists (select 1 from jsonb_array_elements(p_results) e(v) where not coalesce(
      jsonb_typeof(v) = 'object' and jsonb_typeof(v->'id') = 'number' and v->>'id' ~ '^[0-9]{1,18}$'
      and v->>'outcome' in ('ticketed','retry','release','failed','drop')
      and (v->>'code' is null or v->>'code' ~ '^[A-Za-z_]{1,40}$')
      and (v->>'outcome' <> 'ticketed' or v->>'ticketId' ~ '^[A-Za-z0-9_-]{8,100}$'), false)) then
    raise exception 'Invalid push input' using errcode = '22023';
  end if;

  for result in
    select (v->>'id')::bigint id, v->>'outcome' outcome, v->>'ticketId' ticket, v->>'code' code
    from jsonb_array_elements(p_results) e(v) order by 1
  loop
    select o.* into item from private.push_outbox o
      where o.id = result.id and o.claim_id = p_claim and o.status = 'sending' for update;
    if not found then
      v_ignored := v_ignored + 1;
      continue;
    end if;
    v_applied := v_applied + 1;
    if result.outcome = 'ticketed' then
      update private.push_outbox o set status = 'ticketed', ticket_id = result.ticket, code = null,
        due_at = v_now + interval '15 minutes' where o.id = item.id;
    elsif result.outcome = 'release' then
      update private.push_outbox o set status = 'pending', attempts = greatest(o.attempts - 1, 0), code = result.code,
        due_at = v_now where o.id = item.id;
    elsif result.outcome = 'retry' and item.attempts < 3 then
      update private.push_outbox o set status = 'pending', code = result.code,
        due_at = v_now + case when item.attempts <= 1 then interval '5 minutes' else interval '30 minutes' end
        where o.id = item.id;
    else
      update private.push_outbox o set status = 'failed', code = result.code, finished_at = v_now where o.id = item.id;
      if result.outcome = 'drop' then
        -- A phone that registered again after the claim is kept. A busy row is left for the next time, not waited for.
        perform 1 from private.push_devices d where d.id = item.device_id and d.updated_at <= item.claimed_at
          for update skip locked;
        if found then
          delete from private.push_devices d where d.id = item.device_id;
          v_dropped := v_dropped + 1;
        end if;
      end if;
    end if;
  end loop;

  if p_hold is not null then
    update private.push_settings s set hold_until = greatest(s.hold_until, v_now + interval '30 minutes'), hold_code = p_hold
      where s.singleton;
  end if;
  return jsonb_build_object('applied', v_applied, 'ignored', v_ignored, 'dropped', v_dropped);
end;
$$;

create function public.push_claim_receipts(p_limit integer) returns jsonb
language plpgsql volatile security definer set search_path='' set lock_timeout='5s' as $$
declare v_now timestamptz := clock_timestamp(); v_items jsonb;
begin
  if p_limit is null or p_limit < 1 or p_limit > 1000 then
    raise exception 'Invalid push input' using errcode = '22023';
  end if;
  if not exists (select 1 from private.push_settings s where s.enabled and (s.hold_until is null or s.hold_until <= v_now)) then
    return jsonb_build_object('items', '[]'::jsonb);
  end if;
  update private.push_outbox o set status = 'unconfirmed', finished_at = v_now
    where o.id in (select x.id from private.push_outbox x
      where x.status = 'ticketed' and x.claimed_at < v_now - interval '24 hours' for update skip locked);
  with due as (
    select o.id from private.push_outbox o where o.status = 'ticketed' and o.due_at <= v_now
    order by o.due_at, o.id limit p_limit for update skip locked
  ), moved as (
    update private.push_outbox o set due_at = v_now + interval '15 minutes' from due where o.id = due.id
    returning o.id, o.ticket_id
  )
  select coalesce(jsonb_agg(jsonb_build_object('id', m.id, 'ticketId', m.ticket_id) order by m.id), '[]'::jsonb)
    into v_items from moved m;
  return jsonb_build_object('items', v_items);
end;
$$;

create function public.push_finish_receipts(p_results jsonb, p_hold text default null) returns jsonb
language plpgsql volatile security definer set search_path='' set lock_timeout='5s' as $$
declare
  v_now timestamptz := clock_timestamp();
  result record;
  item private.push_outbox;
  v_applied integer := 0;
  v_ignored integer := 0;
  v_dropped integer := 0;
begin
  if p_results is null or jsonb_typeof(p_results) <> 'array' or (p_hold is not null and p_hold <> 'PUSH_TOO_MANY_NOTIFICATIONS') then
    raise exception 'Invalid push input' using errcode = '22023';
  end if;
  if jsonb_array_length(p_results) > 1000 or exists (select 1 from jsonb_array_elements(p_results) e(v) where not coalesce(
      jsonb_typeof(v) = 'object' and jsonb_typeof(v->'id') = 'number' and v->>'id' ~ '^[0-9]{1,18}$'
      and v->>'outcome' in ('delivered','retry','failed','drop')
      and (v->>'code' is null or v->>'code' ~ '^[A-Za-z_]{1,40}$')
      and v->>'ticketId' ~ '^[A-Za-z0-9_-]{8,100}$', false)) then
    raise exception 'Invalid push input' using errcode = '22023';
  end if;

  for result in
    select (v->>'id')::bigint id, v->>'outcome' outcome, v->>'ticketId' ticket, v->>'code' code
    from jsonb_array_elements(p_results) e(v) order by 1
  loop
    select o.* into item from private.push_outbox o
      where o.id = result.id and o.ticket_id = result.ticket and o.status = 'ticketed' for update;
    if not found then
      v_ignored := v_ignored + 1;
      continue;
    end if;
    v_applied := v_applied + 1;
    if result.outcome = 'delivered' then
      update private.push_outbox o set status = 'delivered', code = null, finished_at = v_now where o.id = item.id;
    elsif result.outcome = 'retry' and item.attempts < 3 then
      -- Not delivered: send again after the same backoff, with every claim-time check repeated.
      update private.push_outbox o set status = 'pending', ticket_id = null, code = result.code,
        due_at = v_now + case when item.attempts <= 1 then interval '5 minutes' else interval '30 minutes' end
        where o.id = item.id;
    else
      update private.push_outbox o set status = 'failed', code = result.code, finished_at = v_now where o.id = item.id;
      if result.outcome = 'drop' then
        perform 1 from private.push_devices d where d.id = item.device_id and d.updated_at <= item.claimed_at
          for update skip locked;
        if found then
          delete from private.push_devices d where d.id = item.device_id;
          v_dropped := v_dropped + 1;
        end if;
      end if;
    end if;
  end loop;

  if p_hold is not null then
    update private.push_settings s set hold_until = greatest(s.hold_until, v_now + interval '30 minutes'), hold_code = p_hold
      where s.singleton;
  end if;
  return jsonb_build_object('applied', v_applied, 'ignored', v_ignored, 'dropped', v_dropped);
end;
$$;

-- 6. Strip every non-owner grant (Supabase default privileges add them), then grant the four sender functions.
do $acl$
declare item record; grantee_name name;
begin
  for item in select * from (values ('table','private.push_settings','r'), ('table','private.push_outbox','r'),
      ('sequence', pg_get_serial_sequence('private.push_outbox', 'id'), 's')) v(objtype, objname, acltype) loop
    execute format('revoke all on %s %s from public', item.objtype, item.objname);
    for grantee_name in select distinct r.rolname from pg_class c
      cross join lateral aclexplode(coalesce(c.relacl, acldefault(item.acltype::"char", c.relowner))) a
      join pg_roles r on r.oid = a.grantee where c.oid = item.objname::regclass and a.grantee <> c.relowner loop
      execute format('revoke all on %s %s from %I', item.objtype, item.objname, grantee_name);
    end loop;
  end loop;
  for item in select * from (values
    ('private.push_wake()', false),
    ('private.push_queue_buddy()', false),
    ('private.push_queue_app()', false),
    ('private.push_tick()', false),
    ('private.push_health()', false),
    ('public.push_claim_batch(integer)', true),
    ('public.push_finish_batch(uuid,jsonb,text)', true),
    ('public.push_claim_receipts(integer)', true),
    ('public.push_finish_receipts(jsonb,text)', true)
  ) v(sig, service) loop
    execute format('revoke all on function %s from public', item.sig);
    for grantee_name in select distinct r.rolname from pg_proc p
      cross join lateral aclexplode(coalesce(p.proacl, acldefault('f', p.proowner))) a
      join pg_roles r on r.oid = a.grantee where p.oid = to_regprocedure(item.sig) and a.grantee <> p.proowner loop
      execute format('revoke all on function %s from %I', item.sig, grantee_name);
    end loop;
    if item.service then execute format('grant execute on function %s to service_role', item.sig); end if;
  end loop;
end;
$acl$;

-- 7. Triggers last, so they only fire once everything they use is in place.
create trigger push_queue_buddy after insert on private.connection_notifications
  referencing new table as new_rows for each statement execute function private.push_queue_buddy();
create trigger push_queue_app after insert on private.app_notifications
  referencing new table as new_rows for each statement execute function private.push_queue_app();
commit;
