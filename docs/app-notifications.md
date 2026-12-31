# App notifications: runbook

For the app owner. Run these in the Supabase dashboard SQL editor of the app's project. Sections 1 and 8 cover
applying the `20261231032722_app_notifications_v1` migration and backing it out; sections 2 to 7 need it applied.
Applying it, and every block marked **CHANGES LIVE DATA**, needs its own approval naming the project.

Each block is marked **READ ONLY** or **CHANGES LIVE DATA**. Run one block at a time and read its result before the
next; never paste sections 4 and 5 together, or everyone gets a text nobody has looked at. Replace `<...>` placeholders. Never copy results
(ids, usernames) into the repo, chats or tickets.

## What it does

- Every new profile gets one welcome notification. People who already had an account get none.
- The owner can send an announcement to one test account, then to everyone.
- The app reads buddy and app notifications through one list (`list_notifications`,
  `get_unread_notifications`, `mark_notifications_read`).
- Phones can store their push token (`register_push_device`, `unregister_push_device`). The push
  sender is separate and ships switched off: see [push-sender.md](push-sender.md).

## 1. Applying

Before (**READ ONLY**). Expected: `connection_uid` is true, everything else is false.

```sql
select to_regprocedure('private.connection_uid()') is not null as connection_uid,
  to_regclass('private.app_notifications') is not null as app_notifications,
  to_regclass('private.push_devices') is not null as push_devices,
  exists (select 1 from pg_roles where rolname = 'push_rpc') as push_role,
  to_regprocedure('public.list_notifications(text,integer)') is not null as list_rpc;
```

Then run the whole migration file (**CHANGES LIVE DATA**). It is one transaction and waits at most 3 seconds for
a lock: if it fails, nothing was created and it can be run again. A second run after success is refused. Sign-ups
wait while it runs, so pick a quiet moment.

Use the Supabase migration tool, not the SQL editor, so the project's migration history records it. If the project
gives it another version number, rename the local file to that version.

After (**READ ONLY**). Expected: `trigger_on` is true, `rls_tables` is 4, `client_rpcs` is 5, `anon_rpcs` is 0,
`leftover_memberships` is 0, `leftover_create` and `users_can_broadcast` are false.

```sql
select
  exists (select 1 from pg_trigger where tgname = 'welcome_new_profile' and tgenabled = 'O') as trigger_on,
  (select count(*) from pg_class where oid in ('private.announcements'::regclass, 'private.app_notifications'::regclass,
    'private.push_devices'::regclass, 'private.announcement_test_recipient'::regclass) and relrowsecurity) as rls_tables,
  (select count(*) from pg_proc p where p.pronamespace = 'public'::regnamespace and p.proname in
    ('list_notifications','get_unread_notifications','mark_notifications_read','register_push_device','unregister_push_device')
    and has_function_privilege('authenticated', p.oid, 'execute')) as client_rpcs,
  (select count(*) from pg_proc p where p.pronamespace = 'public'::regnamespace and p.proname in
    ('list_notifications','get_unread_notifications','mark_notifications_read','register_push_device','unregister_push_device')
    and has_function_privilege('anon', p.oid, 'execute')) as anon_rpcs,
  (select count(*) from pg_auth_members m where m.roleid in ('push_rpc'::regrole, 'connection_rpc'::regrole)
    and (m.inherit_option or m.set_option)) as leftover_memberships,
  has_schema_privilege('push_rpc', 'private', 'CREATE') or has_schema_privilege('connection_rpc', 'private', 'CREATE') as leftover_create,
  has_function_privilege('authenticated', 'private.send_announcement(text,text,text,text,text,boolean)', 'execute')
    or has_function_privilege('anon', 'private.send_announcement(text,text,text,text,text,boolean)', 'execute') as users_can_broadcast;
```

## 2. Set the test account (CHANGES LIVE DATA)

Use the username of your own account. One row returned means it is set; no row means the username was not found.

```sql
insert into private.announcement_test_recipient(user_id)
select id from public.profiles where lower(username) = lower('<username>')
on conflict (singleton) do update set user_id = excluded.user_id
returning user_id;
```

## 3. Dry run (READ ONLY)

`send_announcement(key, title, body, link, audience)` without the last argument writes nothing. It checks the
text and reports how many people would get it.

```sql
select private.send_announcement('<send_key>', 'Update released', 'A new version of Journey Buddy is ready.', '/app-update', 'test');
```

Rules:

- **Key:** 3 to 64 characters, lower-case letters, digits and `-`. It names this message; use a new one for each.
- **Title:** 1 to 80 characters. **Body:** 1 to 500; new lines allowed, no tabs or other control characters.
- **Link:** `null`, or a path inside the app such as `/discover` (at most 120 characters, no web addresses).
  `/app-update` is reserved: the app will open its store page for it. `/journey/<id>` is checked (section 9).
- Everyone who receives it can read the text. Do not type personal data into it. Use `{name}` for the reader's own
  name (section 9).

The result has `recipients`, `alreadySent` and `testSent`.

## 4. Send the test (CHANGES LIVE DATA)

```sql
select private.send_announcement('<send_key>', 'Update released', 'A new version of Journey Buddy is ready.', '/app-update', 'test', false);
```

Open the app with the test account and check the text and the link.

## 5. Send to everyone (CHANGES LIVE DATA)

Dry run first (**READ ONLY**): `testSent` must be true and `recipients` should match what you expect.

```sql
select private.send_announcement('<send_key>', 'Update released', 'A new version of Journey Buddy is ready.', '/app-update', 'all');
```

Then send (**CHANGES LIVE DATA**). Key, title, body and link must be exactly as in the test. Running it again
writes nothing and answers `alreadySent: true`.

```sql
select private.send_announcement('<send_key>', 'Update released', 'A new version of Journey Buddy is ready.', '/app-update', 'all', false);
```

Accounts created after the send do not get it. `recipients` counts accounts, not active people. The test account
gets the message twice: once as the test and once with everyone.

Sent announcements (**READ ONLY**):

```sql
select send_key, audience, status, recipient_count, title, created_at
from private.announcements
order by created_at desc
limit 50;
```

## 6. Withdraw (CHANGES LIVE DATA)

Removes the message from everyone's list, test and full send. Run it after the send has finished. A withdrawn
key cannot be sent again; a corrected message needs a new key.

```sql
with withdrawn as (
  update private.announcements set status = 'withdrawn' where send_key = '<send_key>' returning id
), removed as (
  delete from private.app_notifications where announcement_id in (select id from withdrawn) returning 1
)
select (select count(*) from withdrawn) as announcements, (select count(*) from removed) as notifications;
```

## 7. Stop the welcome notification (CHANGES LIVE DATA)

Sign-up keeps working. Existing welcome notifications stay. Both blocks wait at most 3 seconds for a lock, so a busy
moment cannot hold up sign-ups; after a lock timeout nothing has changed and the block can be run again.

```sql
begin;
set local lock_timeout = '3s';
alter table public.profiles disable trigger welcome_new_profile;
commit;
```

Turn it on again (people who signed up in between get none):

```sql
begin;
set local lock_timeout = '3s';
alter table public.profiles enable trigger welcome_new_profile;
commit;
```

A welcome that could not be written does not block sign-up; the database log shows
`welcome notification skipped (SQLSTATE ...)`. The one exception is a sign-up that has already used up the database's
own statement time limit: PostgreSQL cancels it as a whole.

## 8. Rollback (CHANGES LIVE DATA)

**Deletes all app notifications, announcements and stored device tokens.** Buddy notifications are not touched.
Release an app build that no longer calls these functions first.

If the [push sender](push-sender.md) is installed, back it out first: disable it, unschedule its cron jobs, run its
rollback, and only then run the block below.

```sql
begin;
set local lock_timeout = '3s';
drop trigger welcome_new_profile on public.profiles;
grant connection_rpc to current_user with inherit true, set true;
grant push_rpc to current_user with inherit true, set true;
drop function public.list_notifications(text, integer), public.get_unread_notifications(), public.mark_notifications_read(uuid[]),
  public.register_push_device(text, text), public.unregister_push_device(text);
drop function private.notification_mark_read(uuid[]), private.notification_list(text, integer), private.notification_unread(),
  private.push_device_register(text, text), private.push_device_unregister(text), private.welcome_new_profile(),
  private.send_announcement(text, text, text, text, text, boolean);
drop table private.app_notifications, private.announcements, private.push_devices, private.announcement_test_recipient;
drop function private.push_uid();
revoke connection_rpc from current_user;
revoke push_rpc from current_user;
revoke usage on schema private from push_rpc;
drop role push_rpc;
commit;
```

The project's migration history still lists the migration afterwards; record the back-out there too.

## 9. Names and journey links

Needs the `*_personal_announcements_v1` migration (the version in its file name is provisional). It replaces
`private.send_announcement` and `public.push_claim_batch`; signatures, owners and grants stay the same.

### `{name}`

```text
Title: Hi {name}, it's weekend time!
```

- `{name}` may appear any number of times in the title and body. Any other `{` or `}` is refused
  (`Only the {name} placeholder is allowed`), so `{Name}` or `{nme}` never goes out.
- Each person gets: their display name; else their username, unless it is an automatic one (`traveler_` followed by
  digits, or by the 21 characters given at sign-up); else `there`.
- Display names are cleaned first: control characters and line breaks become spaces, invisible and direction marks
  are removed (joiners used by Indic scripts and emoji stay), spaces are collapsed. A name that looks blank counts as
  no name. At most 30 characters are used.
- Limits are checked as if every name had 30 characters: title 80, body 500 (`Title too long with a name`,
  `Body too long with a name`). Each `{name}` therefore costs 30 characters.
- The name is filled in when the announcement is sent. A later profile change does not alter messages already sent.
- `private.announcements` keeps the text with `{name}`, so the key rules work as before: the test and the full send
  must use exactly the same text.

### Dry run

The result also has `preview`: the title and body for three made-up people (a display name, a username, no name). With
`{name}` it also has `nameCounts`: how many recipients get each of the three. It never contains real names or ids.

### Journey link

A link starting with `/journey/` must be `/journey/<id>` in lower case (`Invalid journey link`), and that journey must
be published (`Journey not found or not published`). This is checked in the dry run and again in each send. A journey
unpublished or deleted later is not noticed: the link then leads to a missing page, so withdraw the announcement
(section 6). The phone notification carries the link once the matching sender function is deployed
([push-sender.md](push-sender.md)).

Dry run (**READ ONLY**), with the id of a published journey:

```sql
select private.send_announcement('<send_key>', 'Hi {name}, it''s weekend time!', 'Here is a trip for your weekend.', '/journey/<journey_id>', 'test');
```

### Applying

Needs app notifications and the push sender to be installed. Before (**READ ONLY**), both must be true:

```sql
select md5(replace((select prosrc from pg_proc where oid = 'private.send_announcement(text,text,text,text,text,boolean)'::regprocedure), chr(13), ''))
    = '6aa60f7af40fa6c8117ebc856196455f' as send_expected,
  md5(replace((select prosrc from pg_proc where oid = 'public.push_claim_batch(integer)'::regprocedure), chr(13), ''))
    = '7d13d3ca6b65a9536de88b30ee39c077' as claim_expected;
```

Run the whole migration file with the Supabase migration tool (**CHANGES LIVE DATA**), then rename the local file to
the version the project records. It is one transaction: it refuses to run if either function differs, so a second run
is refused too.

After (**READ ONLY**). Expected: `names_on` and `link_on` true, `users_can_broadcast` false, `sender_can_claim` true.

```sql
select
  (select position('{name}' in prosrc) > 0 from pg_proc where oid = 'private.send_announcement(text,text,text,text,text,boolean)'::regprocedure) as names_on,
  (select position('v_link' in prosrc) > 0 from pg_proc where oid = 'public.push_claim_batch(integer)'::regprocedure) as link_on,
  has_function_privilege('authenticated', 'private.send_announcement(text,text,text,text,text,boolean)', 'execute')
    or has_function_privilege('anon', 'private.send_announcement(text,text,text,text,text,boolean)', 'execute') as users_can_broadcast,
  has_function_privilege('service_role', 'public.push_claim_batch(integer)', 'execute') as sender_can_claim;
```

Deploy `send-push` as in step 3 of [push-sender.md](push-sender.md), before or after the migration.

### Rollback

Restore the two previous definitions (**CHANGES LIVE DATA**). In one transaction with `set local lock_timeout = '3s'`,
run `private.send_announcement` as written in `*_app_notifications_v1.sql` and `public.push_claim_batch` as written in
`*_push_sender_v1.sql`, each with `create function` changed to `create or replace function`. Run only those two
statements, not the files. Messages already sent keep their names. After the rollback `{name}` is not replaced and
would be sent as typed. The sender function can stay: without a link it opens `/notifications`.

To back out the push sender too, run this rollback **first**. After applying `*_push_sender_v1.sql` again, apply the
personal announcements migration again as well: otherwise pushes lose the journey link. If the push sender was backed
out first, restore `private.send_announcement` as above before applying the migration again, or it refuses to run.

## Local tests

`npm run test:notifications` runs the in-memory schema test, then the two-session test on the portable
PostgreSQL in `.local-tests` (synthetic people only; it creates and drops its own database). Do not run it at the
same time as `test:safety`: both create the same database roles.
