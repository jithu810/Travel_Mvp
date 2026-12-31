# Moving the Supabase project from Seoul to Mumbai

Status: **plan approved 2026-12-31, step 0 (local scripts and tests) in progress. Nothing live has been created, copied or changed.** Backlog item: P104.

Every step marked **LIVE** needs its own approval naming the project. Passwords, keys and tokens are typed by the owner
into the dashboards or into the script's own window. They never go into chat, the repo or a ticket.

## Goal

The first release is in India. The database is in Seoul (`ap-northeast-2`) and moves to Mumbai (`ap-south-1`). Supabase
cannot change the region of a project, so this is a new project plus a copy. Do it before the Android build and the Play
closed test, because the database address is built into the app.

## What is there today (read from the live project, 2026-12-31)

| Item | Amount |
|---|---|
| Accounts | 19: 7 with a password, 3 Google sign-ins, 11 sample users that cannot log in |
| Journeys / stops / travel tracks | 68 / 239 / 11 |
| Photos | 350 files, 91 MB: 335 in `journey-media`, 15 in `profile-avatars` (both private) |
| Database | 18 MB, PostgreSQL 17, 27 migrations |
| Our own database roles | 8, none can log in |
| Access rules | 34 on `public`, 5 on `storage.objects`, 3 on `realtime.messages` (chat) |
| Extra permission | `journey_rpc` may read two columns of `storage.objects` |
| Trigger on `auth.users` | `on_auth_user_created` |
| Scheduled jobs | `send-push` (every 5 minutes), `send-push-log-prune` (weekly) |
| Vault entries | `send_push_url`, `send_push_secret` |
| Edge Functions | `registration-email-check`, `send-push` (both with JWT verification off) |
| Realtime tables, MFA | none |
| Stored rows or functions containing the old address | none found in cover, stop photo and avatar paths or in functions |

Row counts marked by the statistics view are estimates; the real comparison in step 5 uses exact counts.

Free plan: 1 of 2 active projects used. Mumbai could be selected in the New project form on 2026-12-31 under
"Need a specific region?".

## Decisions in this plan

1. **Copy everything, clean up afterwards in Mumbai.** The old project then stays a complete backup, and a mistake in the
   cleanup can be repaired. The agreed cleanup list is kept outside this repo.
2. **Do not copy login sessions.** Everyone logs in again once. Accounts, ids and password hashes are copied.
3. **Use the PostgreSQL 17.11 tools already on the PC** (in the git-ignored test cluster folder). Supabase's documented
   method uses its CLI, which needs Docker; neither is installed. Supabase does not document the plain-tool method for
   hosted projects, so step 4 is a full rehearsal and nothing is switched until it passes. Fallback: install both
   (separate approval).
4. **Push stays off in Mumbai until the switch**, so nobody gets a message twice.
5. **The switch is the production deploy.** New Vercel settings only take effect in a new deployment, so the live site
   stays on Seoul until then.

## Steps

### 0. Before starting
- Web speed work (P96) is merged and live, and measured, so that two changes are not mixed.
- Web change on its own branch: `vercel.json` region `icn1` to `bom1`, and the Supabase address added to the key of the
  shared cache in `src/lib/public-cache.ts`. Vercel can keep that cache across deployments; without this the new site
  could show journeys and photo links from Seoul for up to 30 minutes.
- Compare the live code of `registration-email-check` with `backend/email-registration/index.js` in the mobile repo, and
  note the names of its secrets.
- The Buddy chat backend uses the Supabase address and public key too (`SUPABASE_URL`, `SUPABASE_PUBLISHABLE_KEY`); it is in the settings list.
- Practice run: `node scripts/test-region-move-native.mjs --run-synthetic-fixtures` (own temporary database, made-up data).
- Write and test the copy, compare and photo scripts against the local test database with made-up data.

### 1. Create the project (LIVE, owner)
- Same organization, region **South Asia (Mumbai)** chosen by name, never "Asia-Pacific".
- The owner chooses the database password and keeps it in a password manager.
- Leave "Grant API access to new tables automatically" unticked. Step 5 compares the real permissions.

### 2. Back up Seoul (reads only; the owner runs the script)
- The script asks for the database password in its own window and does not print or save it.
- It saves the structure, the data and all photos.
- The backup holds emails, password hashes and private photos. Keep it **outside OneDrive and outside every repo**, and
  delete it when the old project is retired.

### 3. Prepare Mumbai (LIVE)
- Enable `pg_net` (schema `extensions`) and `pg_cron`; compare the other extensions.
- Create the 8 roles with the same memberships.

### 4. Copy (LIVE, writes to Mumbai only; the owner runs the script)
1. Structure of `public` and `private`, and the migration history.
2. Data with triggers switched off: `auth.users`, `auth.identities`, `public`, `private`. Not sessions, tokens or logs.
3. The `on_auth_user_created` trigger, the 5 storage rules, the 3 realtime rules and the extra storage permission, which
   a normal copy leaves out without a warning.
4. Set `private.push_settings.enabled` to false immediately.
5. The two buckets with the same limits and file types, then the photos with the same paths.

If it fails, Mumbai is emptied or recreated (separate approval) and Seoul is untouched.

### 5. Compare Seoul and Mumbai (reads only)
All must match before going on:
- exact row count per table, and accounts per sign-in type
- functions: definition, owner and who may run them; access rules; triggers; table permissions; default privileges
- photos: number, size, path and **owner** per file. Uploading with a server key can lose the owner, and rules may use it
- Supabase security advisor: no new warnings
- `net` is not in the exposed schemas, and `anon` / `authenticated` cannot read its tables (see `push-sender.md`)

### 6. Settings (LIVE, owner, with the list open side by side)

| Where | What |
|---|---|
| Supabase Mumbai, Authentication | email confirmation and password rules as in Seoul, Site URL, redirect addresses (website, local, preview, app scheme) |
| Supabase Mumbai, email | Zoho sender details, `docs/email-templates/confirm-sign-up.html` and any other changed text, rate limits |
| Google Cloud | **add** `https://<new-ref>.supabase.co/auth/v1/callback`; keep the old one until Seoul is retired |
| Supabase Mumbai, Google provider | the existing client id and secret. If the secret can no longer be viewed, create a second one in Google |
| Supabase Mumbai, functions | deploy both with JWT verification off; type the secrets listed in `push-sender.md` |
| Supabase Mumbai, Vault | `send_push_url` with the new address, `send_push_secret` with a new value |
| Vercel, **Preview** only | new `NEXT_PUBLIC_SUPABASE_URL` and public key |
| This PC, mobile app | the same two values (the web copy on this PC has no Supabase settings today) |
| Buddy chat backend | the same two values |

Unchanged: Mapbox, domain, email mailboxes, Expo project, Play account.

### 7. Test on Mumbai before anyone is switched
Use the web preview and the mobile dev app with a test account:
- log in with an **old password**, with Google, and as a new sign-up with its email; reset a password
- Discover, Explore, a journey with photos, Saved, Profile
- create a private draft with a photo, edit it, delete it
- buddy request, chat, report
- one test push to the owner's phone (push on for the test, then off again)
- page times compared with Seoul

### 8. Switch (LIVE; quiet time, about 30 to 60 minutes)
1. Ask the testers not to use the app. Turn push off in Seoul.
2. Compare Seoul with the backup. If anything changed, repeat steps 2, 4 and 5 for a fresh copy.
3. Put the new values in Vercel **Production** and in the Expo build settings.
4. Merge `develop` into `main`: **this is the production deploy and the switch**.
5. Check the live site, then turn push and the two scheduled jobs on in Mumbai.
6. Pause Seoul once the checks pass, so an old app build cannot save data there. It can be restored for up to 1 year.

### 9. Afterwards
- Cleanup in Mumbai: show the current list, get a final yes, delete (LIVE).
- Android build with the new address (separate approval). Older builds stop working and must be replaced.
- Update the project address in the runbooks and in the broadcast and preflight notes.
- After a few weeks: delete Seoul, the old Google address and the local backup (LIVE, cannot be undone).

## Going back

| When | How |
|---|---|
| Before step 8 | Nothing to undo: the live site and app still use Seoul |
| After the switch | Restore Seoul if paused, put the old values back, deploy again. Anything saved in Mumbai since the switch would have to be copied back, so decide on the first day |

## Risks

| Risk | How it is handled |
|---|---|
| Something is silently left out (rules, triggers, jobs, secrets) | Listed above and compared one by one in step 5 |
| Old passwords do not work | Tested in step 7 before the switch |
| Table permissions become wider than today | Permissions and default privileges compared; security advisor |
| Data saved in Seoul during the switch is lost | Quiet time, second comparison, Seoul paused |
| Free projects pause after about 7 quiet days | Watch for Supabase's warning email; decide on a paid plan before the public launch |
| Free plan has no backups we can rely on | Regular own backup, as a separate backlog item if wanted |

## Work and approvals

Estimate: **Large**, about 250-450k tokens, 2-4 hours in total including roughly 45-60 minutes of owner setup. It can be
split over two sittings: steps 0-7, then the switch. Biggest unknown: whether the plain PostgreSQL tools copy the login
tables cleanly.

Who: Lead and `backend-dev` (scripts), then `tester` and `reviewer` before step 4.

Separate approvals: creating the project; copying into it; each settings change made by Claude; push of the web branch
and its merge; the production deploy; pausing Seoul; the cleanup; the Android build; deleting Seoul.

## Sources (read 2026-12-31)
- https://supabase.com/docs/guides/platform/migrating-within-supabase/backup-restore
- https://supabase.com/docs/guides/self-hosting/restore-from-platform (what a copy leaves out)
- https://supabase.com/docs/guides/platform/free-project-pausing
- https://supabase.com/docs/guides/platform/billing-faq
