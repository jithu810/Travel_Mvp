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
  `/app-update` is reserved: the app will open its store page for it.
- Everyone who receives it can read the text. Do not put personal data in it.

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

## Local tests

`npm run test:notifications` runs the in-memory schema test, then the two-session test on the portable
PostgreSQL in `.local-tests` (synthetic people only; it creates and drops its own database). Do not run it at the
same time as `test:safety`: both create the same database roles.
