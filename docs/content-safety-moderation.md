# Content safety: moderation runbook

For the app owner. Run these in the Supabase dashboard SQL editor of the app's project. Steps 1 to 8 need the
`20261225043848_content_safety_v1` migration to be applied there; applying it is covered at the end. Never copy results (report text,
ids) into the repo, chats or tickets.

Each block is marked **READ ONLY** or **CHANGES LIVE DATA**. Replace `<...>` placeholders. Before a
change, run the matching read and check you have the right row.

## Daily check (during the test period)

Once a day, run steps 1 and 7. Act on every open report: check it, unpublish if needed, close it.

## 1. Open reports (READ ONLY)

```sql
select id, created_at, kind, reason, details, journey_id, reported_id, reporter_id
from private.content_reports
where status = 'open'
order by created_at;
```

- `details` is free text written by a user. It can contain personal data, and links in it are untrusted.
- `journey_id` is empty for profile reports, and also when a reported journey was since deleted.
- `reported_id` / `reporter_id` are empty when that account was since deleted.
- No copy of the reported content is kept in this version. If a journey is edited after the report, you
  see only the new text; if it is deleted, the report keeps only ids.

## 2. Check the reported journey (READ ONLY)

```sql
select id, user_id, title, description, status, published_at, cover_image_path
from public.journeys
where id = '<journey_id>';

select sequence, name, description, photo_path
from public.journey_stops
where journey_id = '<journey_id>'
order by sequence;

-- Copies made by other users. A published copy can show the same text and photos.
select id, user_id, title, status
from public.journeys
where copied_from_journey_id = '<journey_id>';
```

Photos: open the paths in Storage, bucket `journey-media`.

For a profile report:

```sql
select id, username, display_name, bio, avatar_path
from public.profiles
where id = '<reported_id>';
```

## 3. Unpublish a journey (CHANGES LIVE DATA)

```sql
update public.journeys
set status = 'draft', published_at = null
where id = '<journey_id>' and status = 'published'
returning id, status;
```

- One row returned means it worked. Others no longer see the journey; its owner still does.
- Photo links already handed out can keep working until they expire.
- The owner can publish it again. There is no lock in this version, so check again the next day.
- Check the copies from step 2 and unpublish any that have the same problem.

For someone who keeps breaking the rules, see step 8.

## 4. Close a report (CHANGES LIVE DATA)

```sql
update private.content_reports
set status = 'closed', closed_at = now()
where id = '<report_id>' and status = 'open'
returning id, status, closed_at;
```

## 5. Old reports: 90-day deletion

Reports older than 90 days (open or closed) are deleted automatically, but only when someone files a
new report of the same type (journey/profile, or chat). In a quiet period, delete them by hand.

Before any manual delete, look for reports still open after 80 days and deal with them first
(READ ONLY). They are deleted at 90 days whether or not you acted on them.

```sql
select id, created_at, kind, reason, journey_id, reported_id
from private.content_reports
where status = 'open' and created_at < now() - interval '80 days'
order by created_at;
```

Count (READ ONLY):

```sql
select count(*) from private.content_reports where created_at < now() - interval '90 days';
```

Delete (CHANGES LIVE DATA, cannot be undone):

```sql
delete from private.content_reports where created_at < now() - interval '90 days';
```

Chat reports (step 7) follow the same 90 days. They have no open/closed state, so look through the
ones older than 80 days first (READ ONLY):

```sql
select id, created_at, reason, reporter_id, reported_id
from private.chat_reports
where created_at < now() - interval '80 days'
order by created_at;
```

Count (READ ONLY):

```sql
select count(*) from private.chat_reports where created_at < now() - interval '90 days';
```

Delete (CHANGES LIVE DATA, cannot be undone):

```sql
delete from private.chat_reports where created_at < now() - interval '90 days';
```

## 6. Blocking

Users block each other in the app. A block ends their buddy connection and follows; unblocking does
not restore them. No owner action is needed.

## 7. Chat reports (READ ONLY)

Reports made from a chat are stored separately and have no open/closed state.

```sql
select id, created_at, reason, details, reporter_id, reported_id, conversation_id
from private.chat_reports
where created_at > now() - interval '7 days'
order by created_at desc;
```

The `snapshot` column holds private message text. Read it only when needed to judge one report:

```sql
select snapshot from private.chat_reports where id = '<report_id>';
```

## 8. A person who keeps breaking the rules

See what they have published (READ ONLY):

```sql
select id, title, published_at
from public.journeys
where user_id = '<reported_id>' and status = 'published'
order by published_at desc;
```

Unpublish all of it (CHANGES LIVE DATA):

```sql
update public.journeys
set status = 'draft', published_at = null
where user_id = '<reported_id>' and status = 'published'
returning id, status;
```

This does not stop them publishing again. To suspend their login, use the Supabase dashboard under
Authentication > Users. That is not covered by this migration.

## Applying and backing out

Applying or backing out changes the live project and needs your explicit approval each time.

Applying also ends the connections of people who had already blocked each other: friendship removed,
open requests closed, follows turned off, their notifications deleted. These are not restored.

### A. Before applying: what will change (READ ONLY)

```sql
with pairs as (
  select distinct least(blocker_id, blocked_id) as l, greatest(blocker_id, blocked_id) as h
  from private.chat_blocks
)
select
  (select count(*) from pairs) as blocked_pairs,
  (select count(*) from private.connection_friendships f join pairs p on f.user_low = p.l and f.user_high = p.h) as friendships,
  (select count(*) from private.connection_requests r join pairs p
     on least(r.sender_id, r.recipient_id) = p.l and greatest(r.sender_id, r.recipient_id) = p.h
     where r.status in ('accepted', 'pending')) as requests,
  (select count(*) from private.connection_follows f join pairs p
     on least(f.follower_id, f.followed_id) = p.l and greatest(f.follower_id, f.followed_id) = p.h
     where f.enabled) as follows,
  (select count(*) from private.connection_notifications n join pairs p
     on least(n.recipient_id, n.actor_id) = p.l and greatest(n.recipient_id, n.actor_id) = p.h) as notifications;
```

Apply at a quiet time. If it stops with a lock timeout or deadlock, nothing was changed; run it again.

### B. After applying: every count must be 0 (READ ONLY)

```sql
with pairs as (
  select distinct least(blocker_id, blocked_id) as l, greatest(blocker_id, blocked_id) as h
  from private.chat_blocks
)
select
  (select count(*) from private.connection_friendships f join pairs p on f.user_low = p.l and f.user_high = p.h) as friendships,
  (select count(*) from private.connection_requests r join pairs p
     on least(r.sender_id, r.recipient_id) = p.l and greatest(r.sender_id, r.recipient_id) = p.h
     where r.status in ('accepted', 'pending')) as requests,
  (select count(*) from private.connection_follows f join pairs p
     on least(f.follower_id, f.followed_id) = p.l and greatest(f.follower_id, f.followed_id) = p.h
     where f.enabled) as follows,
  (select count(*) from private.connection_notifications n join pairs p
     on least(n.recipient_id, n.actor_id) = p.l and greatest(n.recipient_id, n.actor_id) = p.h) as notifications;
```

### C. Only if a count in B is not 0 (CHANGES LIVE DATA)

```sql
select private.safety_end_connections(p.l, p.h)
from (
  select distinct least(blocker_id, blocked_id) as l, greatest(blocker_id, blocked_id) as h
  from private.chat_blocks
  order by 1, 2
) p;
```

Then run B again.

### Changing or undoing only the required terms version (CHANGES LIVE DATA)

Don't use D for this. Add a new migration that replaces `private.safety_required_terms()`, as
`terms_version_2026_12_29` does. To undo that change, return `'2026-12-25'` again. Acceptances are kept;
anyone who accepted only the other version is asked again the next time the app checks.

### D. Back out (CHANGES LIVE DATA)

This **deletes all content reports and terms acceptances**; export them first if you need them. Rows
already changed by a block stay as they are. The app's report, blocked list and terms calls stop
working, so ship an app change first if needed.

Run it as one script. It goes in this order: stop the block trigger, restore `connection_mutate`,
remove the new functions, then the policies, tables, grants and role.

```sql
begin;
set local lock_timeout = '3s';

drop trigger chat_blocks_end_connections on private.chat_blocks;

grant connection_rpc to current_user with inherit true, set true;
do $restore$
declare target regprocedure := 'private.connection_mutate(uuid,text,uuid,integer,boolean,uuid[])';
begin
  execute regexp_replace(pg_get_functiondef(target), '\n[^\n]*private\.connection_blocked[^\n]*', '', 'g');
  if (select md5(regexp_replace(prosrc, '\s', '', 'g')) from pg_proc where oid = target) <> 'ffd9f9c36d7de3565b48fcd66c088f3e' then
    raise exception 'connection_mutate was not restored to the reviewed definition';
  end if;
end;
$restore$;
revoke connection_rpc from current_user;

drop function private.connection_blocked(uuid, uuid);
drop function private.safety_apply_block();
drop function private.safety_end_connections(uuid, uuid);
drop function public.report_content(text, uuid, text, text);
drop function public.list_blocked_users();
drop function public.get_terms_status();
drop function public.accept_terms(text);

grant safety_rpc to current_user with inherit true, set true;
drop function private.safety_report(text, uuid, text, text);
drop function private.safety_blocked_list();
drop function private.safety_terms_status();
drop function private.safety_accept_terms(text);
revoke safety_rpc from current_user;

drop policy chat_blocks_safety_own on private.chat_blocks;
drop policy profiles_safety_identity on public.profiles;
drop policy journeys_safety_published on public.journeys;
drop table private.content_reports;
drop table private.terms_acceptances;
drop function private.safety_prune_reports();
drop function private.safety_required_terms();
drop function private.safety_uid();

revoke select (blocker_id, blocked_id, created_at) on private.chat_blocks from safety_rpc;
revoke select (id, username, display_name) on public.profiles from safety_rpc;
revoke select (id, user_id, status) on public.journeys from safety_rpc;
revoke usage on schema public, private from safety_rpc;
drop role safety_rpc;
commit;
```

The project's migration history still lists the migration afterwards; record the back-out there too.
