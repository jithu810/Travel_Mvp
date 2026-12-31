-- Applied live 2026-12-31 as 20261231081816 (P91). Runbook and rollback: docs/app-notifications.md section 9.
-- Personal announcements v1: {name} in an announcement becomes each recipient's own name, /journey/<id> links are
-- checked, and the push sender's claim also returns the notification's link. Depends on app_notifications_v1 and
-- push_sender_v1. Replaces two functions in place (same signature, so owner and grants stay); no new tables, grants or
-- extensions. Operations and rollback: docs/app-notifications.md section 9.
-- PII rule: names and announcement text never appear in RAISE text.
begin;
set local lock_timeout = '3s';

-- 1. Fail closed, before anything is replaced, if a reused piece is missing or a function is not the expected version.
do $guard$
begin
  if to_regclass('private.announcements') is null or to_regclass('private.app_notifications') is null
    or to_regclass('private.announcement_test_recipient') is null or to_regclass('private.push_outbox') is null
    or to_regclass('public.profiles') is null or to_regclass('public.journeys') is null then
    raise exception 'personal announcements prerequisites are missing';
  end if;
  if not exists (select 1 from pg_proc p where p.oid = to_regprocedure('private.send_announcement(text,text,text,text,text,boolean)')
        and not p.prosecdef and md5(replace(p.prosrc, chr(13), '')) = '6aa60f7af40fa6c8117ebc856196455f')
    or not exists (select 1 from pg_proc p where p.oid = to_regprocedure('public.push_claim_batch(integer)')
        and p.prosecdef and md5(replace(p.prosrc, chr(13), '')) = '7d13d3ca6b65a9536de88b30ee39c077') then
    raise exception 'announcement functions differ from reviewed baseline';
  end if;
end;
$guard$;

-- 2. Run by the owner in the SQL editor (docs/app-notifications.md). Dry run unless p_dry_run is false.
create or replace function private.send_announcement(p_key text, p_title text, p_body text, p_link text, p_audience text, p_dry_run boolean default true)
returns jsonb language plpgsql volatile security invoker set search_path='' as $$
declare
  v_dry boolean := coalesce(p_dry_run, true);
  v_title text := regexp_replace(p_title, '^\s+|\s+$', '', 'g');
  v_body text := regexp_replace(p_body, '^\s+|\s+$', '', 'g');
  v_existing private.announcements;
  v_test_sent boolean;
  v_id uuid;
  v_count integer;
  v_named boolean;
  v_preview jsonb;
  v_people jsonb := '[]'::jsonb;
  v_extra jsonb := '{}'::jsonb;
  -- The longest name a message can get, in characters. Length limits are checked with it, not per person.
  c_name_max constant integer := 30;
  -- Invisible and direction-changing format characters. U+200C, U+200D (Indic scripts, emoji) and the emoji tag
  -- characters (subdivision flags) are not listed, so they stay.
  c_format constant text := '[\u00AD\u0600-\u0605\u061C\u06DD\u070F\u0890\u0891\u08E2\u180E\u200B\u200E\u200F\u202A-\u202E'
    || '\u2060-\u2064\u2066-\u206F\uFEFF\uFFF9-\uFFFB\U000110BD\U000110CD\U00013430-\U0001343F\U0001BCA0-\U0001BCA3'
    || '\U0001D173-\U0001D17A\U000E0001]';
  -- Combining marks: general ones and the vowel signs and viramas of the Indic scripts from Devanagari to Malayalam.
  c_marks constant text := '\u0300-\u036F\u0900-\u0903\u093A-\u093C\u093E-\u094D\u0955-\u0957\u0962\u0963'
    || '\u0981-\u0983\u09BC\u09BE-\u09CD\u09D7\u09E2\u09E3\u0A01-\u0A03\u0A3C-\u0A4D\u0A70\u0A71\u0A81-\u0A83\u0ABC\u0ABE-\u0ACD\u0AE2\u0AE3'
    || '\u0B01-\u0B03\u0B3C\u0B3E-\u0B4D\u0B56\u0B57\u0B62\u0B63\u0B82\u0BBE-\u0BCD\u0BD7\u0C00-\u0C04\u0C3C\u0C3E-\u0C56\u0C62\u0C63'
    || '\u0C81-\u0C83\u0CBC\u0CBE-\u0CD6\u0CE2\u0CE3\u0D00-\u0D03\u0D3B\u0D3C\u0D3E-\u0D4D\u0D57\u0D62\u0D63\u20D0-\u20FF';
begin
  if p_key is null or p_key !~ '^[a-z0-9][a-z0-9-]{2,63}$' then raise exception 'Invalid send key' using errcode = '22023'; end if;
  if v_title is null or char_length(v_title) not between 1 and 80 or v_title ~ '[\x01-\x1F\x7F-\x9F]' then
    raise exception 'Invalid title' using errcode = '22023';
  end if;
  -- Newline (\x0A) is the one control character a body may contain.
  if v_body is null or char_length(v_body) not between 1 and 500 or v_body ~ '[\x01-\x09\x0B-\x1F\x7F-\x9F]' then
    raise exception 'Invalid body' using errcode = '22023';
  end if;
  -- {name} is the only placeholder. Any other brace is refused, so a mistyped one never goes out.
  if replace(v_title, '{name}', '') ~ '[{}]' or replace(v_body, '{name}', '') ~ '[{}]' then
    raise exception 'Only the {name} placeholder is allowed' using errcode = '22023';
  end if;
  -- The app refuses a whole notification page over these limits.
  if char_length(replace(v_title, '{name}', repeat('x', c_name_max))) > 80 then
    raise exception 'Title too long with a name' using errcode = '22023';
  end if;
  if char_length(replace(v_body, '{name}', repeat('x', c_name_max))) > 500 then
    raise exception 'Body too long with a name' using errcode = '22023';
  end if;
  v_named := position('{name}' in v_title) > 0 or position('{name}' in v_body) > 0;
  if p_link like '/journey/%' and p_link !~ '^/journey/[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$' then
    raise exception 'Invalid journey link' using errcode = '22023';
  end if;
  if p_link is not null and (char_length(p_link) > 120 or p_link !~ '^(/[a-z0-9][a-z0-9_-]*)+$') then
    raise exception 'Invalid link' using errcode = '22023';
  end if;
  if p_audience is null or p_audience not in ('test','all') then raise exception 'Invalid audience' using errcode = '22023'; end if;

  -- One real send at a time, so a double click cannot send twice.
  if not v_dry then perform pg_catalog.pg_advisory_xact_lock(pg_catalog.hashtextextended('announcement-send', 0)); end if;

  -- Made-up people only: the preview never shows a real name.
  if v_dry then
    select jsonb_build_object('preview', jsonb_agg(jsonb_build_object('example', e.example,
        'title', replace(v_title, '{name}', e.name), 'body', replace(v_body, '{name}', e.name)) order by e.n))
      into v_preview
      from (values (1, 'displayName', 'Asha Example'), (2, 'username', 'asha_example'), (3, 'noName', 'there')) e(n, example, name);
    v_extra := v_preview;
  end if;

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
      'alreadySent', true, 'testSent', v_test_sent) || v_extra;
  end if;

  if p_audience = 'test' and not exists (select 1 from private.announcement_test_recipient) then
    raise exception 'Test recipient not configured' using errcode = '55000';
  end if;
  if p_link like '/journey/%' and not exists (select 1 from public.journeys j
      where j.id = substr(p_link, 10)::uuid and j.status = 'published') then
    raise exception 'Journey not found or not published' using errcode = '22023';
  end if;
  -- One name per recipient: the cleaned display name, else the username unless it is an automatic one, else 'there'.
  if v_named then
    select coalesce(jsonb_agg(jsonb_build_object('id', p.id,
        'kind', case when d.name is not null then 'displayName' when u.name is not null then 'username' else 'noName' end,
        'name', coalesce(d.name, u.name, 'there'))), '[]'::jsonb)
      into v_people
      from public.profiles p
      -- Control and line separators become spaces, format characters go, then all white space is collapsed.
      -- offset 0: cleaned once per person, not again for every position looked at below.
      cross join lateral (select btrim(regexp_replace(regexp_replace(regexp_replace(p.display_name,
          '[\u0001-\u001F\u007F-\u009F\u2028\u2029]', ' ', 'g'), c_format, '', 'g'),
          '[\s\u00A0\u1680\u2000-\u200A\u202F\u205F\u3000]+', ' ', 'g'), ' ') as text offset 0) c
      -- At most c_name_max characters, never cut between a character and what belongs to it (mark, joiner, variation
      -- selector, skin tone, tag, second half of a flag).
      cross join lateral (select btrim(left(c.text, max(n)), ' ') as text
        from generate_series(1, least(char_length(c.text), c_name_max)) n
        where substr(c.text, n, 1) !~ '[\u200C\u200D]'
          and substr(c.text, n + 1, 1) !~ ('[' || c_marks || '\u200C\u200D\uFE00-\uFE0F\U0001F3FB-\U0001F3FF\U000E0020-\U000E007F]')
          and not (substr(c.text, n + 1, 1) ~ '[\U0001F1E6-\U0001F1FF]'
            and char_length(coalesce(substring(left(c.text, n) from '[\U0001F1E6-\U0001F1FF]+$'), '')) % 2 = 1)) t
      -- Nothing but spaces, joiners, marks, fillers or the blank Braille pattern is not a name.
      cross join lateral (select case when regexp_replace(t.text, '[ ' || c_marks
          || '\u034F\u115F\u1160\u17B4\u17B5\u180B-\u180F\u200C\u200D\u2800\u3164\uFE00-\uFE0F\uFFA0\U000E0000-\U000E0FFF]',
          '', 'g') <> '' then t.text end as name) d
      -- Automatic usernames: traveler_ and digits, or the 21 hex characters given at sign-up.
      cross join lateral (select case when p.username !~* '^traveler_([0-9]+|[0-9a-f]{21})$' then p.username end as name) u
      where p_audience = 'all' or p.id in (select t2.user_id from private.announcement_test_recipient t2);
  end if;
  if v_dry then
    if v_named then
      select v_extra || jsonb_build_object('nameCounts', jsonb_build_object(
          'displayName', count(*) filter (where x.kind = 'displayName'),
          'username', count(*) filter (where x.kind = 'username'),
          'noName', count(*) filter (where x.kind = 'noName')))
        into v_extra from jsonb_to_recordset(v_people) x(kind text);
    end if;
    select count(*) into v_count from public.profiles p
      where p_audience = 'all' or p.id in (select t.user_id from private.announcement_test_recipient t);
    return jsonb_build_object('dryRun', true, 'audience', p_audience, 'recipients', v_count, 'alreadySent', false, 'testSent', v_test_sent)
      || v_extra;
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
    -- replace() is literal and runs once, so a name holding {name}, a backslash or $ goes in as it is. The stored
    -- announcement keeps the template, for the send key checks.
    select t.id, 'announcement', v_id, replace(v_title, '{name}', coalesce(x.name, 'there')),
      replace(v_body, '{name}', coalesce(x.name, 'there')), p_link
    from targets t left join jsonb_to_recordset(v_people) x(id uuid, name text) on x.id = t.id;
  get diagnostics v_count = row_count;
  update private.announcements a set recipient_count = v_count where a.id = v_id;
  return jsonb_build_object('dryRun', false, 'audience', p_audience, 'recipients', v_count, 'alreadySent', false,
    'testSent', v_test_sent or p_audience = 'test');
end;
$$;

-- 3. As in push_sender_v1, plus 'link' in each message (null for buddy items).
create or replace function public.push_claim_batch(p_limit integer) returns jsonb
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
  v_link text;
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
    v_name := null; v_title := null; v_body := null; v_link := null;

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
      select a.recipient_id, a.kind, a.read_at, a.title, a.body, a.link, s.status, s.audience, s.send_key
        into v_recipient, v_kind, v_read, v_title, v_body, v_link, v_announcement, v_audience, v_key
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
        'notificationId', item.notification_id, 'name', v_name, 'title', v_title, 'body', v_body, 'link', v_link));
    end if;
  end loop;

  return jsonb_build_object('claimId', case when v_claimed > 0 then v_claim end, 'claimed', v_claimed, 'messages', v_messages);
end;
$$;
commit;
