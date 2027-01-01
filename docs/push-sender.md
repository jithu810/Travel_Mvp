# Push sender: runbook

For the app owner. It sends phone notifications (Expo push) for buddy requests, accepted requests and
announcements. Run SQL in the Supabase dashboard SQL editor of the app's project, one block at a time. Each block is
marked **READ ONLY** or **CHANGES LIVE DATA**; every live step needs its own approval naming the project. Never copy
results (ids, tokens) into the repo, chats or tickets.

## What it does

- A new buddy or announcement notification adds one row per phone to `private.push_outbox`, only while
  `private.push_settings.enabled` is true. Welcome notifications are never pushed.
- The database then wakes the Edge Function `send-push` through `pg_net`. A cron job repeats this every 5 minutes
  while something is due.
- The function claims rows, sends them to Expo (100 at a time), and about 15 minutes later checks the receipts.
- A push problem never breaks a buddy request, accept, block, sign-up or broadcast. A statement that has already
  used up the database's statement time limit is the exception: PostgreSQL cancels it as a whole.
- Statuses: `pending`, `sending`, `ticketed`, then `delivered`, `failed` or `unconfirmed`; or `skipped`.
  `delivered` means Google or Apple accepted the message, not that the phone showed it.
- A push is tried at most 3 times (again after 5 and 30 minutes) and is dropped 24 hours after it was queued. It can
  arrive twice when the answer to a send was lost.
- The outbox holds random ids, status and codes only. Finished rows are deleted after 7 days (by the cron job).

Why a row was `skipped`: `gone` (notification or phone no longer exists), `moved` (the phone belongs to another
account now), `read`, `answered`, `blocked`, `withdrawn`, `duplicate` (the test account already got this message as
the test), `repeat` (the same person already caused a request push on this phone within 24 hours), `expired`.

## Live steps

Do them in this order. Each is safe on its own: nothing is sent before step 7.

### 1. Migration

Before (**READ ONLY**). Expected: `p82` is true, `outbox` and `settings` are false.

```sql
select to_regclass('private.push_devices') is not null and to_regclass('private.app_notifications') is not null as p82,
  to_regclass('private.push_outbox') is not null as outbox,
  to_regclass('private.push_settings') is not null as settings;
```

Apply the whole `*_push_sender_v1.sql` file with the Supabase migration tool (**CHANGES LIVE DATA**), then rename the
local file to the version the project records. It is one transaction and waits at most 3 seconds for a lock: after a
failure nothing was created and it can be run again.

After (**READ ONLY**). Expected: `enabled` false, `triggers_on` 2, `rls_tables` 2, `service_functions` 4,
`client_functions` 0.

```sql
select
  (select enabled from private.push_settings) as enabled,
  (select count(*) from pg_trigger where tgname in ('push_queue_buddy','push_queue_app') and tgenabled = 'O') as triggers_on,
  (select count(*) from pg_class where oid in ('private.push_settings'::regclass, 'private.push_outbox'::regclass)
    and relrowsecurity) as rls_tables,
  (select count(*) from pg_proc p where p.pronamespace = 'public'::regnamespace
    and p.proname in ('push_claim_batch','push_finish_batch','push_claim_receipts','push_finish_receipts')
    and has_function_privilege('service_role', p.oid, 'execute')) as service_functions,
  (select count(*) from pg_proc p where p.pronamespace = 'public'::regnamespace
    and p.proname in ('push_claim_batch','push_finish_batch','push_claim_receipts','push_finish_receipts')
    and (has_function_privilege('anon', p.oid, 'execute') or has_function_privilege('authenticated', p.oid, 'execute'))) as client_functions;
```

### 2. Extensions (CHANGES LIVE DATA)

```sql
create extension if not exists pg_net with schema extensions;
create extension if not exists pg_cron;
```

Back out with `drop extension` only if nothing else uses them.

Then, before entering any Vault value, check who can reach the `pg_net` tables, which will hold the send secret
(**READ ONLY**). Expected: `queue_access` and `response_access` false for both roles.

```sql
select r.rolname as role,
  has_schema_privilege(r.rolname, 'net', 'USAGE') as net_usage,
  has_table_privilege(r.rolname, to_regclass('net.http_request_queue'), 'SELECT, INSERT, UPDATE, DELETE') as queue_access,
  has_table_privilege(r.rolname, to_regclass('net._http_response'), 'SELECT, INSERT, UPDATE, DELETE') as response_access
from pg_roles r where r.rolname in ('anon', 'authenticated') order by r.rolname;
```

Also check in the dashboard (API settings, exposed schemas) that `net` is **not** listed.

- `net` is exposed: remove it from the list, save, and check again. Do not continue while it is listed.
- A role has access to a table: stop before step 4. With a separate approval, run
  `revoke all on net.http_request_queue, net._http_response from anon, authenticated;` and repeat the check. If
  access remains (the extension's owner granted it), decide before continuing: the API cannot reach a schema that
  is not exposed, but the secret would be readable to anything that can run SQL as those roles.
- Access that comes through `PUBLIC` needs its own decision: revoking it from `PUBLIC` can break `private.push_wake()`
  unless `postgres` has a grant of its own. Check that first, and run the smoke test (step 5) after any revoke.

Repeat this check after every `pg_net` upgrade.

### 3. Deploy the function

Deploy `supabase/functions/send-push` (both files). **Every deploy, also every later one, must have JWT
verification off** (`verify_jwt` false); the function checks its own secret header.
With no secrets set it always answers 500 `not_configured` and touches nothing. Back out by deleting the function.

### 4. Secrets (the owner types them in the dashboard)

| Where | Name | Value |
|---|---|---|
| Edge Function secrets | `SEND_PUSH_SECRET` | a new random string, at least 32 characters |
| Edge Function secrets | `EXPO_ACCESS_TOKEN` | Expo access token (enhanced push security) |
| Edge Function secrets | `EXPO_PROJECT_NAME` | `@owner/slug` of the mobile app's Expo project |
| Vault | `send_push_url` | `https://<project-ref>.supabase.co/functions/v1/send-push` |
| Vault | `send_push_secret` | the same value as `SEND_PUSH_SECRET` |

`SUPABASE_URL` and the server key are provided by Supabase; do not copy them anywhere. Never paste a secret into a
chat, ticket, file or SQL block. Note that `pg_net` keeps the request headers, including this secret, in its own
tables (responses for about 6 hours); only database administrators should read them.

### 5. Smoke test (CHANGES LIVE DATA)

```sql
select private.push_wake() as queued;
```

`queued` must be true. A few seconds later (**READ ONLY**), the newest row should show status 202. 202 only means
the call was accepted: the step passes only when the function's log also shows a line with `"stop":"done"`.

```sql
select status_code, timed_out, created from net._http_response order by created desc limit 5;
```

401: the two secrets differ, or JWT verification was turned on again (check the deploy). 500: a function secret is
missing. `queued` false: a Vault value is missing or the URL has another shape. `"stop":"error"`: the function
cannot call the database. This test sends nothing, so it does not prove the Expo access token; step 7 does.

### 6. Cron jobs (CHANGES LIVE DATA)

While sending is disabled the job only expires and prunes rows.

```sql
select cron.schedule('send-push', '*/5 * * * *', 'select private.push_tick()');
select cron.schedule('send-push-log-prune', '17 3 * * 0',
  $$delete from cron.job_run_details where end_time < now() - interval '7 days'$$);
```

### 7. Turn it on (CHANGES LIVE DATA)

Only after an app build with push support has registered the owner's phone.

```sql
update private.push_settings set enabled = true, hold_until = null, hold_code = null where singleton;
```

Then send a `test` announcement (section 4 of [app-notifications.md](app-notifications.md)). This is the first
proof of the Expo access token: `select private.push_health();` should show the row as `ticketed`, and as
`delivered` 15 to 20 minutes later. `unauthorized` means the token is wrong.

## Pause and resume

Pause (**CHANGES LIVE DATA**). It takes effect at the next claim, so at most the batch in flight still goes out.
Events during a pause are never queued. Receipt checks pause too.

```sql
update private.push_settings set enabled = false where singleton;
```

Resume with the block in step 7. Rows queued before the pause and less than 24 hours old are checked again and sent.

### Automatic hold

Only one thing stops sending for everyone: `PUSH_TOO_MANY_NOTIFICATIONS`, a bug in the sender. It holds for 30
minutes and records `holdCode`. Fix the cause, then resume at once (**CHANGES LIVE DATA**):

```sql
update private.push_settings set hold_until = null, hold_code = null where singleton;
```

Other setup problems do not hold; they show as codes in `private.push_health()`:

- `unauthorized`: Expo refused the call. A refused batch is split in halves until the refused messages are alone
  (at most 40 extra calls per run), so:
  - a **few** `unauthorized` rows among delivered ones: those phones hold a foreign token (another Expo project);
  - **many but not all** rows: probably several foreign phones, and the 40 extra calls ran out before they were all
    isolated. Real phones in those batches show `unauthorized` too;
  - **all** rows `unauthorized`: our access token is wrong.
  A phone refused on its own is removed, and its row is `failed` at once, when Expo accepted another message of the
  same batch after the whole batch was refused. Real phones register again when the app starts. Without that proof
  the phone is kept and the row is tried 3 times (about 35 minutes), then `failed`.
- `InvalidCredentials`: the push credentials of the Expo project are wrong for that message. It is `failed` at once
  and the phone's token is kept.

Failed pushes are not sent again; the in-app list still has the items.

## Health

All **READ ONLY**. `enabled`, hold, counts by status and code for 24 hours, age of the oldest waiting row (seconds)
and the number of registered phones:

```sql
select private.push_health();
```

Calls to the function (status only, never select headers or bodies):

```sql
select status_code, timed_out, created from net._http_response order by created desc limit 20;
```

Cron runs:

```sql
select j.jobname, d.status, d.start_time
from cron.job_run_details d join cron.job j using (jobid)
order by d.start_time desc limit 20;
```

The function writes one log line per run: counts, duration and a `stop` reason (`done`, `time`, `stale`, `hold`,
`expo_unavailable`, `expo_rejected`, `error`). Database warnings read `push queue skipped (SQLSTATE ...)` or
`push wake skipped (SQLSTATE ...)`.

## Secret rotation

- **Send secret:** change `SEND_PUSH_SECRET` and the Vault value `send_push_secret`. Calls in between get 401 and
  the rows wait for the next cron run.
- **Expo access token:** rotate without a gap:
  1. create the new token and set it as `EXPO_ACCESS_TOKEN`;
  2. redeploy the function (JWT verification **off**);
  3. send a `test` announcement and see it `ticketed`;
  4. wait at least 3 minutes, so that runs still using the old token end;
  5. only then delete the old token, and send one more `test` announcement.

  With a broken token, rows fail after 3 attempts (about 35 minutes) and `private.push_health()` shows
  `unauthorized` on all of them.

## Rollback

Full back-out order: **the personal announcements rollback (section 9 of [app-notifications.md](app-notifications.md))
if it is applied, disable, unschedule, this rollback, then** the app notifications rollback (section 8 of the same
runbook). PostgreSQL does not stop the wrong order: buddy requests would still
work, but each one would log a warning while sending is enabled. The block in point 3 also works after the app
notifications rollback.

1. Disable (**CHANGES LIVE DATA**):

```sql
update private.push_settings set enabled = false where singleton;
```

2. Unschedule, if step 6 was done (**CHANGES LIVE DATA**):

```sql
select cron.unschedule('send-push');
select cron.unschedule('send-push-log-prune');
```

3. Remove the database objects (**CHANGES LIVE DATA**). Waits at most 3 seconds for a lock; run it again after a
   lock timeout.

```sql
begin;
set local lock_timeout = '3s';
drop trigger if exists push_queue_buddy on private.connection_notifications;
drop trigger if exists push_queue_app on private.app_notifications;
drop function public.push_claim_batch(integer), public.push_finish_batch(uuid, jsonb, text),
  public.push_claim_receipts(integer), public.push_finish_receipts(jsonb, text);
drop function private.push_queue_buddy(), private.push_queue_app(), private.push_tick(), private.push_wake(),
  private.push_health();
drop table private.push_outbox, private.push_settings;
commit;
```

4. Delete the Edge Function, its secrets and the two Vault values. Drop `pg_net` and `pg_cron` only if nothing else
uses them. Record the back-out in the migration history.

## Known limits

- The test account can get an announcement twice on its phone: when the `test` and the `all` row are both claimed
  before the test has a ticket (for example both queued during a hold, or `all` sent within seconds of the test).
- A foreign phone that is alone in its batch, or in a batch where every message is refused, is not removed: nothing
  proves that our access token works. A later batch with an accepted message removes it.
- Many foreign phones at once can still delay or fail other people's pushes. Isolating one in a batch of 100 takes up
  to about 14 extra calls and a run has 40, so later batches are not split and every message in them uses an attempt.
  Removed phones can also be registered again by a script, which costs one more round at the next notification.
- Real phones can be removed by mistake if Expo refuses them by a passing fault while accepting others, or if our
  access token is revoked while a refused batch is being split. They miss that push and later ones until the app is
  started again; the in-app list still has the items.
- The slowest round takes about 124 seconds. Supabase stops a function worker after 150 seconds on the free plan
  ([limits](https://supabase.com/docs/guides/functions/limits), read 2026-12-31). One worker can serve several
  requests, so a round that starts on a used worker can still be cut off. Its rows are sent again after the 3 minute
  lease, so a push can then arrive twice.
- A successful answer (200) from Expo that is not readable JSON marks the batch `failed` (`ticket_mismatch`); it is
  not retried, because the messages may already have gone out.

## Contract with the mobile app (P85)

```json
{ "to": "ExponentPushToken[...]", "title": "Buddy request",
  "body": "<name> wants to be your travel buddy.",
  "channelId": "buddy-requests", "priority": "high", "ttl": 86400,
  "tag": "<notificationId>",
  "data": { "v": 1, "type": "buddy_request", "notificationId": "<uuid>", "url": "/notifications" } }
```

| `data.type` | `channelId` (channel name) | priority | title / body |
|---|---|---|---|
| `buddy_request` | `buddy-requests` ("Buddy requests") | high | "Buddy request" / "`<name>` wants to be your travel buddy." |
| `buddy_accepted` | `buddy-requests` | high | "Buddy request accepted" / "`<name>` accepted your buddy request." |
| `announcement` | `news` ("News and updates") | high | the announcement's own title and body |

- **A channel missing on the phone means the message is not shown.** Create both channels before registering the
  token, at every start. Never rename the ids.
- Both channels have high importance, so messages drop down as a banner. An app cannot raise the importance of a channel
  that is already on the phone: that needs a new id. `news` replaced `news-updates` (normal importance) in January 2027.
  Install an app build that creates `news` before deploying a sender that uses it.
- `data.url` is `/notifications`, except for an announcement whose link is exactly `/journey/<lower-case uuid>`:
  then it is that link. No other link is put in the payload; it is followed from the list.
- An app version that follows `data.url` must accept only those two shapes and open `/notifications` for anything
  else, including an unknown `type` or `v`. Older app versions ignore `data.url`: every tap opens `/notifications`.
- The journey link needs `personal_announcements_v1` ([app-notifications.md](app-notifications.md) section 9) and
  this function version. They can be deployed in either order; until both are, `data.url` is `/notifications`.
- An announcement with `{name}` arrives already filled in with the recipient's own name.
- Tokens must come from the one Expo project in `EXPO_PROJECT_NAME`. Dropped tokens return through registration at
  each start.
- A phone that is offline for more than 24 hours gets no push; the in-app list still has the item.

## Local tests

`npm run test:push` runs the in-memory schema test, the sender test with a fake Expo server, and the two-session
test on the portable PostgreSQL in `.local-tests` (synthetic data only). The stand-ins for `net` and `vault` do not
prove real `pg_net` delivery, Vault permissions, cron timing or the Edge runtime: live steps 5 to 7 cover those.
