// LOCAL ONLY: in-memory PGlite (scripts/lib/offline-db.mjs) with synthetic people. No hosted DSNs, credentials or environment files.
// Covers 20261231054056_push_sender_v1 (guard, untouched baseline, ACL, triggers, claim/finish/receipts, tick, health) and
// runs the SQL blocks of docs/push-sender.md. net, vault and cron are stand-ins: see the note printed at the end.
// The last part covers the claim's link from personal_announcements_v1.
import assert from 'node:assert/strict';
import { readFile, readdir } from 'node:fs/promises';
import { offlineDb, migrations, migrationDirectory } from './lib/offline-db.mjs';

const find = async suffix => (await readdir(migrationDirectory)).find(n => new RegExp(`^\\d{14}_${suffix}\\.sql$`).test(n));
const name = await find('push_sender_v1');
const appName = await find('app_notifications_v1');
assert.ok(name && appName && name > appName, 'push_sender_v1 is ordered after app_notifications_v1');
const sql = await readFile(new URL(name, migrationDirectory), 'utf8');
const runbook = await readFile(new URL('../docs/push-sender.md', import.meta.url), 'utf8');
const appRunbook = await readFile(new URL('../docs/app-notifications.md', import.meta.url), 'utf8');

const uid = n => `a1000000-0000-4000-8000-${String(n).padStart(12, '0')}`;
const rid = n => `a3000000-0000-4000-8000-${String(n).padStart(12, '0')}`;
const URL_OK = 'https://abcdefghij0123456789.supabase.co/functions/v1/send-push';
const SECRET = 'S'.repeat(40);
const SENTINEL = 'SENTINELvalue9c41e7';
const UUID = /[0-9a-f]{8}-[0-9a-f]{4}-/i;
let checks = 0;
const eq = (a, b, m) => { assert.deepEqual(a, b, m); checks++; };
const ok = (v, m) => { assert.ok(v, m); checks++; };

const supabaseDefaults = `alter default privileges in schema public, private grant all on tables to anon, authenticated, service_role;
  alter default privileges in schema public, private grant all on functions to anon, authenticated, service_role;
  alter default privileges in schema public, private grant all on sequences to anon, authenticated, service_role;`;
// Stand-ins: a net.http_post with the real signature that only records the call, and a plain vault view.
const standIns = `create schema net;
  create table net.calls(url text, body jsonb, params jsonb, headers jsonb, timeout_ms int);
  create table net._http_response(status_code int, timed_out boolean, created timestamptz default now());
  create table net.http_request_queue(id bigint, headers jsonb);
  create function net.http_post(url text, body jsonb default '{}', params jsonb default '{}', headers jsonb default '{}',
    timeout_milliseconds integer default 5000) returns bigint language sql as
    $$ insert into net.calls values (url, body, params, headers, timeout_milliseconds); select 1::bigint $$;
  create schema vault; create table vault.decrypted_secrets(name text, decrypted_secret text);
  insert into vault.decrypted_secrets values ('send_push_url', '${URL_OK}'), ('send_push_secret', '${SECRET}');
  create schema cron;
  create table cron.job(jobid serial, jobname text unique, schedule text, command text);
  create table cron.job_run_details(jobid int, status text, start_time timestamptz, end_time timestamptz);
  create function cron.schedule(n text, s text, c text) returns bigint language sql as
    $$ insert into cron.job(jobname, schedule, command) values (n, s, c) returning jobid::bigint $$;
  create function cron.unschedule(n text) returns boolean language sql as
    $$ with d as (delete from cron.job where jobname = n returning 1) select exists (select 1 from d) $$;`;

// Every object, grant, policy, trigger and membership in public/private/auth, one line each.
const catalog = async db => (await db.query(`
  select 'function ' || p.oid::regprocedure::text || ' ' || pg_get_userbyid(p.proowner) || ' ' || p.prosecdef || ' ' || p.provolatile::text
      || ' ' || coalesce(p.proconfig::text,'') || ' ' || coalesce(p.proacl::text,'') || ' ' || md5(p.prosrc) line
    from pg_proc p join pg_namespace n on n.oid=p.pronamespace where n.nspname in ('public','private','auth')
  union all select 'relation ' || c.oid::regclass::text || ' ' || pg_get_userbyid(c.relowner) || ' ' || c.relrowsecurity || ' ' || coalesce(c.relacl::text,'')
    from pg_class c join pg_namespace n on n.oid=c.relnamespace where n.nspname in ('public','private','auth')
  union all select 'column ' || a.attrelid::regclass::text || '.' || a.attname || ' ' || a.attacl::text
    from pg_attribute a join pg_class c on c.oid=a.attrelid join pg_namespace n on n.oid=c.relnamespace where n.nspname in ('public','private') and a.attacl is not null
  union all select 'policy ' || to_jsonb(p)::text from pg_policies p
  union all select 'trigger ' || tgrelid::regclass::text || ' ' || tgname || ' ' || tgenabled::text || ' ' || tgfoid::regprocedure::text from pg_trigger where not tgisinternal
  union all select 'role ' || rolname from pg_roles
  union all select 'member ' || roleid::regrole::text || ' ' || member::regrole::text || ' ' || admin_option || inherit_option || set_option from pg_auth_members
  union all select 'schema ' || nspname || ' ' || coalesce(nspacl::text,'') from pg_namespace where nspname in ('public','private','auth')
  order by 1`)).rows.map(r => r.line);

async function baseline() {
  const db = await offlineDb();
  await migrations(db, n => n < name);
  await db.exec(supabaseDefaults); // so the grant-stripping loops are really exercised
  return db;
}

// One database plus helpers.
function harness(db) {
  const notices = [];
  const onNotice = n => { notices.push(n); };
  const q = async (text, args = []) => (await db.query(text, args, { onNotice })).rows;
  const one = async (text, args = []) => (await q(text, args))[0];
  const exec = text => db.exec(text, { onNotice });
  const as = async (role, sub = '') => {
    await db.exec('reset role');
    await db.query("select set_config('request.jwt.claim.sub',$1,false)", [sub]);
    if (role) await db.exec(`set role ${role}`);
  };
  const root = async (text, args = []) => { await as(null); return q(text, args); };
  const count = async (from, args = []) => (await root(`select count(*)::int n from ${from}`, args))[0].n;
  let people = 0, requests = 0;
  const person = async ({ device = true } = {}) => {
    const n = ++people;
    await as(null);
    await exec(`insert into auth.users(id) values ('${uid(n)}')`);
    await q('update public.profiles set display_name=$2 where id=$1', [uid(n), `Synthetic ${n}`]);
    const p = { id: uid(n), name: `Synthetic ${n}`, token: `ExponentPushToken[synthetic-device-${n}]` };
    if (device) p.device = (await one("insert into private.push_devices(token,user_id,platform) values ($1,$2,'android') returning id", [p.token, p.id])).id;
    return p;
  };
  const rpcAs = async (who, text, args) => { await as('authenticated', who.id); try { return await q(text, args); } finally { await as(null); } };
  const connect = (who, target, action, request, revision = null) =>
    rpcAs(who, 'select public.mutate_profile_connection($1,$2,$3,$4)', [target.id, action, request, revision]);
  const request = async (from, to) => { const id = rid(++requests); await connect(from, to, 'request', id); return id; };
  const service = async (text, args = []) => { await as('service_role'); try { return (await one(`select ${text} r`, args)).r; } finally { await as(null); } };
  const claim = (limit = 100) => service('public.push_claim_batch($1)', [limit]);
  const finish = (claimId, results, hold = null) => service('public.push_finish_batch($1,$2::jsonb,$3)', [claimId, JSON.stringify(results), hold]);
  const claimReceipts = (limit = 1000) => service('public.push_claim_receipts($1)', [limit]);
  const finishReceipts = (results, hold = null) => service('public.push_finish_receipts($1::jsonb,$2)', [JSON.stringify(results), hold]);
  const outbox = () => root('select id::int, source, status, code, attempts, device_id, notification_id, ticket_id from private.push_outbox order by id');
  const calls = () => count('net.calls');
  const reset = async () => {
    await root('delete from private.push_outbox');
    await q("update private.push_settings set enabled=true, hold_until=null, hold_code=null");
    if ((await one("select to_regclass('net.calls') is not null x")).x) await q('delete from net.calls');
  };
  const announce = async (key, audience) => {
    await as(null);
    return (await one("select private.send_announcement($1,'Synthetic title','Synthetic body','/app-update',$2,false) r", [key, audience])).r;
  };
  const testRecipient = p => root('insert into private.announcement_test_recipient(user_id) values ($1) on conflict (singleton) do update set user_id=excluded.user_id', [p.id]);
  const ticket = n => `ticket-synthetic-${String(n).padStart(6, '0')}`;
  let tickets = 0;
  const ticketAll = async batch => {
    const results = batch.messages.map(m => ({ id: m.id, outcome: 'ticketed', ticketId: ticket(++tickets) }));
    await finish(batch.claimId, results);
    return results;
  };
  return { db, notices, q, one, exec, as, root, count, person, connect, request, rpcAs, service, claim, finish, claimReceipts, finishReceipts,
    outbox, calls, reset, announce, testRecipient, ticketAll };
}

const db = await baseline();
try {
  const h = harness(db);
  const { q, one, exec, as, root, count, person, connect, request, rpcAs, claim, finish, claimReceipts, finishReceipts, outbox, calls, reset,
    announce, testRecipient, ticketAll, notices } = h;

  // Data from before the migration, so "unchanged" also means unchanged behaviour.
  const [OA, OB] = [await person({ device: false }), await person({ device: false })];
  await request(OB, OA);
  const oldRpc = () => rpcAs(OA, "select public.list_profile_connections('inbox') r");
  const oldBefore = await oldRpc();
  await as(null);
  const before = await catalog(db);

  // Guard: a missing prerequisite or a taken name creates nothing.
  for (const [label, mutate, restore, message] of [
    ['missing push_devices', 'alter table private.push_devices rename to push_devices_x', 'alter table private.push_devices_x rename to push_devices', 'push sender prerequisites are missing'],
    ['missing connection_blocked', 'alter function private.connection_blocked(uuid,uuid) rename to cb_x', 'alter function private.cb_x(uuid,uuid) rename to connection_blocked', 'push sender prerequisites are missing'],
    ['table taken', 'create table private.push_outbox(x int)', 'drop table private.push_outbox', 'push sender objects already exist'],
    ['function taken', 'create function public.push_claim_batch() returns int language sql as $$ select 1 $$', 'drop function public.push_claim_batch()', 'push sender objects already exist'],
  ]) {
    await db.exec(mutate);
    const start = await catalog(db);
    await assert.rejects(db.exec(sql), e => { assert.equal(e.message, message, label); return true; });
    await db.exec('rollback');
    eq(await catalog(db), start, `${label}: nothing created`);
    await db.exec(restore);
  }
  eq(await catalog(db), before);

  // 1. Installs with no net, vault or cron.
  await db.exec(sql); checks++;
  await assert.rejects(db.exec(sql), e => e.message === 'push sender objects already exist'); await db.exec('rollback'); checks++;
  eq((await one("select count(*)::int n from pg_namespace where nspname in ('net','vault','cron')")).n, 0);
  eq(await one('select enabled, hold_until, hold_code from private.push_settings'), { enabled: false, hold_until: null, hold_code: null }, 'ships off');

  // 10. Additive only: every earlier function, grant, table, policy and trigger line is identical.
  const after = await catalog(db);
  eq(before.filter(l => !after.includes(l)), [], 'no existing object, body, owner or grant changed');
  eq(after.filter(l => !before.includes(l) && !/push_(queue|wake|tick|health|claim|finish|outbox|settings)/.test(l)), [], 'only push objects were added');
  eq(await oldRpc(), oldBefore, 'old RPC output unchanged');

  // ACL, owners, definer, search_path, lock_timeout.
  const me = (await one('select current_user u')).u;
  const expected = { // name -> [definer, lock_timeout, grantees]
    push_wake: [false, '500ms', []], push_queue_buddy: [true, '500ms', []], push_queue_app: [true, '500ms', []],
    push_tick: [false, '5s', []], push_health: [false, null, []],
    push_claim_batch: [true, '5s', ['service_role']], push_finish_batch: [true, '5s', ['service_role']],
    push_claim_receipts: [true, '5s', ['service_role']], push_finish_receipts: [true, '5s', ['service_role']] };
  const functions = await q(`select p.proname, pg_get_userbyid(p.proowner) owner, p.prosecdef def, p.proconfig config,
      (select coalesce(array_agg(case when a.grantee=0 then 'PUBLIC' else pg_get_userbyid(a.grantee)::text end order by 1), '{}')
        from aclexplode(coalesce(p.proacl, acldefault('f', p.proowner))) a where a.grantee<>p.proowner) grantees
    from pg_proc p where p.proname = any($1::text[])`, [Object.keys(expected)]);
  eq(functions.length, 9);
  for (const f of functions) {
    ok(f.config?.includes('search_path=""'), `${f.proname} pins search_path`);
    const lock = f.config.find(c => c.startsWith('lock_timeout='))?.split('=')[1] ?? null;
    eq([f.owner, f.def, lock, f.grantees], [me, ...expected[f.proname]], f.proname);
  }
  const privileges = 'SELECT,INSERT,UPDATE,DELETE,TRUNCATE,REFERENCES,TRIGGER';
  for (const t of ['push_settings', 'push_outbox']) eq(await one(`select relrowsecurity rls, (select count(*)::int from pg_policies where tablename='${t}') policies,
    has_table_privilege('anon',oid,'${privileges}') anon, has_table_privilege('authenticated',oid,'${privileges}') au,
    has_table_privilege('service_role',oid,'${privileges}') sr from pg_class where oid='private.${t}'::regclass`), { rls: true, policies: 0, anon: false, au: false, sr: false }, t);
  eq((await one("select has_schema_privilege('service_role','private','USAGE') u")).u, false, 'service_role gets no USAGE on private');
  eq(await one(`select has_sequence_privilege('service_role', pg_get_serial_sequence('private.push_outbox','id'), 'USAGE,SELECT,UPDATE') s,
    has_sequence_privilege('authenticated', pg_get_serial_sequence('private.push_outbox','id'), 'USAGE,SELECT,UPDATE') a`), { s: false, a: false });
  eq((await one("select count(*)::int n from pg_constraint where conrelid='private.push_outbox'::regclass and contype='f'")).n, 0, 'no foreign keys');
  eq((await q("select column_name c from information_schema.columns where table_schema='private' and table_name='push_outbox' order by 1")).map(r => r.c),
    ['attempts', 'claim_id', 'claimed_at', 'code', 'created_at', 'device_id', 'due_at', 'finished_at', 'id', 'notification_id', 'source', 'status', 'ticket_id'], 'no token, name, text or user id column');

  // 1 (continued). Without net/vault/cron every action works, enabled or not.
  await testRecipient(OA);
  for (const enabled of [false, true]) {
    await root('update private.push_settings set enabled=$1', [enabled]);
    notices.length = 0;
    const [a, b] = [await person(), await person()];
    const id = await request(a, b);
    eq(await count('private.connection_requests where id=$1', [id]), 1, `request works (enabled=${enabled})`);
    await connect(b, a, 'accept', id, 1);
    eq(await count('private.connection_notifications where request_id=$1', [id]), 2, 'accept works');
    await rpcAs(a, "select public.mutate_chat('block', null, $1)", [b.id]);
    eq(await count('private.connection_notifications where request_id=$1', [id]), 0, 'block works');
    await testRecipient(a);
    eq((await announce(`nonet-${enabled}`, 'test')).recipients, 1);
    eq((await announce(`nonet-${enabled}`, 'all')).alreadySent, false, 'broadcast works');
    ok((await person({ device: false })).id, 'sign-up works');
    const messages = notices.filter(n => n.severity === 'WARNING').map(n => n.message);
    if (enabled) {
      ok(messages.length > 0 && messages.every(m => /^push wake skipped \(SQLSTATE (3F000|42P01|42883)\)$/.test(m)), `only SQLSTATE warnings: ${[...new Set(messages)]}`);
      ok(await count('private.push_outbox') > 0, 'a failed wake-up keeps the queued rows');
    } else {
      eq(messages, [], 'disabled: silent');
      eq(await count('private.push_outbox'), 0, 'disabled: nothing queued');
    }
  }
  eq((await one('select private.push_wake() w')).w, false, 'no net/vault: false');
  await db.exec(standIns);

  // 2. Disabled queues nothing; a welcome never queues.
  await reset();
  await root('update private.push_settings set enabled=false');
  {
    const [a, b] = [await person(), await person()];
    await request(a, b);
    await testRecipient(a); await announce('off-1', 'test');
    eq([await count('private.push_outbox'), await calls()], [0, 0], 'disabled: no rows, no wake-up');
    await reset();
    eq(await count('private.push_outbox'), 0, 'enabling later does not queue the past');
    // A welcome inserted while the person already has a phone.
    await q('delete from private.app_notifications where recipient_id=$1', [b.id]);
    await q("insert into private.app_notifications(recipient_id,kind,title,body,link) values ($1,'welcome','Welcome','Body','/discover')", [b.id]);
    eq([await count('private.push_outbox'), await calls()], [0, 0], 'welcome is never pushed');
  }

  // push_wake arguments and refusals.
  {
    eq((await one('select private.push_wake() w')).w, true);
    eq(await q('select * from net.calls'), [{ url: URL_OK, body: {}, params: {}, headers: { 'Content-Type': 'application/json', 'x-send-push-secret': SECRET }, timeout_ms: 5000 }]);
    const set = (n, v) => root('update vault.decrypted_secrets set decrypted_secret=$2 where name=$1', [n, v]);
    for (const [n, v, restore] of [
      ...['http://abcdefghij0123456789.supabase.co/functions/v1/send-push', 'https://evil.example/functions/v1/send-push',
        'https://abcdefghij0123456789.supabase.co.evil.example/functions/v1/send-push', `${URL_OK}?x=1`, `${URL_OK}\n`, 'https://short.supabase.co/functions/v1/send-push', null]
        .map(v => ['send_push_url', v, URL_OK]),
      ...['s'.repeat(31), '', null].map(v => ['send_push_secret', v, SECRET]),
    ]) {
      await set(n, v); await q('delete from net.calls');
      eq([(await one('select private.push_wake() w')).w, await calls()], [false, 0], `${n}=${JSON.stringify(v)} refused`);
      await set(n, restore);
    }
  }

  // 3. One row per device; one wake-up per transaction; rollback leaves nothing.
  await reset();
  {
    const [a, b, c] = [await person(), await person(), await person()];
    await root("insert into private.push_devices(token,user_id,platform) values ('ExponentPushToken[synthetic-second-phone]',$1,'ios')", [b.id]);
    await request(a, b);
    eq([(await outbox()).map(r => [r.source, r.status, r.attempts]), await calls()], [[['buddy', 'pending', 0], ['buddy', 'pending', 0]], 1], 'one row per device, one wake-up');
    await reset();
    await as(null);
    await exec('begin');
    await testRecipient(c); await announce('tx-1', 'test'); await request(a, c);
    await exec('commit');
    eq([await count('private.push_outbox'), await calls()], [2, 1], 'two inserts in one transaction: one wake-up');
    await reset();
    await as(null); await exec('begin'); await request(c, b); await exec('rollback');
    eq([await count('private.push_outbox'), await calls()], [0, 0], 'rollback leaves no row and no request');
    await as(null); await exec('begin'); await exec('savepoint s'); await announce('tx-2', 'test'); await exec('rollback to savepoint s');
    await announce('tx-3', 'test'); await exec('commit');
    eq([await count('private.push_outbox'), await calls()], [1, 1], 'a rolled-back savepoint does not swallow the next wake-up');
    // Calls in separate transactions each wake.
    await reset(); await announce('tx-4', 'test'); await announce('tx-5', 'test');
    eq(await calls(), 2);
  }

  // 4. Forced errors: the action succeeds and the warning carries only the SQLSTATE.
  await reset();
  {
    const warnings = () => notices.filter(n => n.severity === 'WARNING');
    const noIds = () => { for (const w of warnings()) for (const k of ['message', 'detail', 'hint', 'where']) ok(!UUID.test(w[k] ?? '') && !String(w[k] ?? '').includes(SENTINEL), `warning ${k} has no id`); };
    await root(`create function private.test_fail() returns trigger language plpgsql as $$ begin raise exception '${SENTINEL} %', new.device_id; end $$;
      `).catch(async () => exec(`create function private.test_fail() returns trigger language plpgsql as $$ begin raise exception '${SENTINEL} %', new.device_id; end $$`));
    await exec('create trigger test_fail before insert on private.push_outbox for each row execute function private.test_fail()');
    const [a, b] = [await person(), await person()];
    notices.length = 0;
    const id = await request(a, b);
    await testRecipient(a); await announce('boom-1', 'test');
    eq(warnings().map(w => w.message), ['push queue skipped (SQLSTATE P0001)', 'push queue skipped (SQLSTATE P0001)']);
    noIds();
    eq([await count('private.connection_requests where id=$1', [id]), await count('private.push_outbox'), await calls()], [1, 0, 0]);
    await exec('drop trigger test_fail on private.push_outbox; drop function private.test_fail()');
    await exec('alter function net.http_post(text,jsonb,jsonb,jsonb,integer) rename to http_post_ok');
    await exec(`create function net.http_post(url text, body jsonb default '{}', params jsonb default '{}', headers jsonb default '{}',
      timeout_milliseconds integer default 5000) returns bigint language plpgsql as $$ begin raise exception '${SENTINEL} ${uid(1)}'; end $$`);
    notices.length = 0;
    const [c, d] = [await person(), await person()];
    const id2 = await request(c, d);
    eq(warnings().map(w => w.message), ['push wake skipped (SQLSTATE P0001)']);
    noIds();
    eq([await count('private.connection_requests where id=$1', [id2]), await count('private.push_outbox')], [1, 1], 'failed wake keeps the rows');
    await exec('drop function net.http_post(text,jsonb,jsonb,jsonb,integer); alter function net.http_post_ok(text,jsonb,jsonb,jsonb,integer) rename to http_post');
  }

  // 5. Every skip code.
  const skipped = async (label, code) => {
    const batch = await claim();
    eq([batch.claimed, batch.messages], [1, []], `${label}: counted as claimed, no message`);
    ok(batch.claimId !== null);
    eq((await outbox()).filter(r => r.status === 'skipped').map(r => r.code), [code], label);
    await reset();
  };
  const sends = async (label, n = 1) => {
    const batch = await claim();
    eq(batch.messages.length, n, `${label}: still sent`);
    await reset();
    return batch;
  };
  const pair = async () => { await reset(); const a = await person(), b = await person(); const id = await request(a, b); return { a, b, id }; };
  {
    let p = await pair(); await root('delete from private.push_devices where id=$1', [p.b.device]); await skipped('device removed', 'gone');
    p = await pair(); await root('delete from private.connection_notifications where request_id=$1', [p.id]); await skipped('notification removed', 'gone');
    p = await pair(); await rpcAs(p.a, "select public.mutate_chat('block', null, $1)", [p.b.id]); await skipped('real block', 'gone');
    p = await pair(); await rpcAs(p.a, "select public.register_push_device($1,'android')", [p.b.token]);
    eq((await one('select id from private.push_devices where token=$1', [p.b.token])).id, p.b.device, 'the phone row follows the account');
    await skipped('phone moved', 'moved');
    p = await pair(); await rpcAs(p.b, 'select public.mark_notifications_read(array(select (i->>\'id\')::uuid from jsonb_array_elements((public.list_notifications())->\'items\') i where i->>\'kind\'=\'friend_request\'))'); await skipped('read', 'read');
    p = await pair(); await connect(p.a, p.b, 'cancel', p.id, 1); await skipped('cancelled', 'answered');
    p = await pair(); await connect(p.b, p.a, 'decline', p.id, 1); await skipped('declined', 'answered');
    p = await pair(); await reset(); await connect(p.b, p.a, 'accept', p.id, 1); await connect(p.a, p.b, 'remove', p.id); await skipped('accepted then removed', 'answered');
    // A block that has not (yet) removed the notification.
    p = await pair();
    await root('alter table private.chat_blocks disable trigger chat_blocks_end_connections');
    await q('insert into private.chat_blocks(blocker_id,blocked_id) values ($1,$2)', [p.b.id, p.a.id]);
    await q('alter table private.chat_blocks enable trigger chat_blocks_end_connections');
    await skipped('blocked', 'blocked');

    // Announcements.
    await reset();
    const t = await person();
    await testRecipient(t);
    await announce('wd-1', 'test');
    await root("update private.announcements set status='withdrawn' where send_key='wd-1'");
    await skipped('withdrawn', 'withdrawn');

    // duplicate: only when the test twin already has a ticket on this phone.
    let keys = 0;
    const twin = async status => {
      await reset();
      const key = `dup-${++keys}`;
      await announce(key, 'test');
      const batch = await claim();
      eq(batch.messages.length, 1);
      if (status === 'pending') await finish(batch.claimId, [{ id: batch.messages[0].id, outcome: 'release' }]);
      else if (status === 'failed') await finish(batch.claimId, [{ id: batch.messages[0].id, outcome: 'failed', code: 'unknown_error' }]);
      else if (status !== 'sending') {
        const [r] = await ticketAll(batch);
        if (status === 'delivered') await root("update private.push_outbox set status='delivered', finished_at=now() where id=$1", [r.id]);
        if (status === 'unconfirmed') await root("update private.push_outbox set status='unconfirmed', finished_at=now() where id=$1", [r.id]);
      }
      // Keep only the test account's row from the full send.
      await announce(key, 'all');
      await root('delete from private.push_outbox where device_id<>$1', [t.device]);
      const second = await claim();
      return { second, codes: (await outbox()).map(r => r.code) };
    };
    for (const status of ['ticketed', 'delivered', 'unconfirmed']) {
      const { second, codes } = await twin(status);
      eq([second.messages.length, codes.filter(c => c === 'duplicate').length], [0, 1], `duplicate: twin ${status}`);
    }
    for (const status of ['sending', 'pending', 'failed']) {
      const { second, codes } = await twin(status);
      ok(second.messages.length >= 1 && !codes.includes('duplicate'), `no duplicate: twin ${status} has no ticket`);
    }

    // repeat: the same person again within 24 h (request, cancel, request).
    const again = async (status, age = null) => {
      const p = await pair();
      const batch = await claim();
      const id = batch.messages[0].id;
      if (status === 'failed') await finish(batch.claimId, [{ id, outcome: 'failed', code: 'unknown_error' }]);
      else if (status !== 'sending') await ticketAll(batch);
      if (['delivered', 'unconfirmed'].includes(status)) await root('update private.push_outbox set status=$2, finished_at=now() where id=$1', [id, status]);
      if (age) await root('update private.push_outbox set claimed_at=now()-$2::interval where id=$1', [id, age]);
      await connect(p.a, p.b, 'cancel', p.id, 1);
      await request(p.a, p.b);
      const second = await claim();
      return { p, second, code: (await outbox()).at(-1).code };
    };
    for (const status of ['sending', 'ticketed', 'delivered', 'unconfirmed']) eq((await again(status)).code, 'repeat', `repeat after ${status}`);
    eq((await again('ticketed', '23 hours')).code, 'repeat');
    eq((await again('ticketed', '25 hours')).second.messages.length, 1, 'after 24 h it may buzz again');
    eq((await again('failed')).second.messages.length, 1, 'a push that never went out does not count');
    // Someone else, and an acceptance from the same person, are not repeats.
    let r = await pair(); await ticketAll(await claim());
    const other = await person(); await request(other, r.b);
    eq((await claim()).messages.length, 1, 'another person still gets through');
    r = await pair(); await ticketAll(await claim());
    await connect(r.a, r.b, 'cancel', r.id, 1);
    const back = await request(r.b, r.a); await ticketAll(await claim());
    await connect(r.a, r.b, 'accept', back, 1);
    eq((await claim()).messages.map(m => m.kind), ['friend_accepted'], 'an acceptance is never a repeat');

    p = await pair(); await root("update private.push_outbox set created_at=now()-interval '24 hours 1 minute'"); await skipped('expired', 'expired');
    p = await pair(); await root("update private.push_outbox set created_at=now()-interval '23 hours 59 minutes'"); await sends('under 24 h');
  }

  // Claim shape, order, limit, bounds.
  await reset();
  {
    const [a, b] = [await person(), await person()];
    await testRecipient(b);
    await announce('shape-1', 'test');
    await request(a, b);
    let batch = await claim(1);
    eq(batch.messages.map(m => [m.kind, m.token, m.name, m.title, m.body]), [['friend_request', b.token, a.name, null, null]], 'buddy rows first even when queued later');
    eq(Object.keys(batch.messages[0]).sort(), ['body', 'id', 'kind', 'name', 'notificationId', 'title', 'token']);
    batch = await claim(1);
    eq(batch.messages.map(m => [m.kind, m.name, m.title, m.body]), [['announcement', null, 'Synthetic title', 'Synthetic body']]);
    eq(await claim(), { claimId: null, claimed: 0, messages: [] }, 'nothing left');
    const lease = await one("select bool_and(status='sending' and attempts=1 and claim_id is not null and due_at between claimed_at+interval '3 minutes' and claimed_at+interval '3 minutes') x from private.push_outbox");
    eq(lease.x, true, '3 minute lease');
    // Name fallback as in the in-app list.
    for (const [display, username, want] of [['  ', 'syn_user', 'syn_user'], [null, null, 'Traveler'], [' Padded ', 'x_y', 'Padded']]) {
      const p = await pair();
      await root('update public.profiles set display_name=$2, username=$3 where id=$1', [p.a.id, display, username]);
      eq((await claim()).messages[0].name, want, `name fallback ${want}`);
    }
  }

  // 6. Backoff, three attempts, release, lease, hold, expiry, pruning.
  const row = async () => (await root(`select status, code, attempts::int, ticket_id, finished_at is not null done,
    round(extract(epoch from due_at - clock_timestamp())/60)::int mins from private.push_outbox`))[0];
  const due = () => root("update private.push_outbox set due_at=clock_timestamp()-interval '1 second' where status in ('pending','sending','ticketed')");
  const only = batch => batch.messages[0].id;
  {
    await pair();
    let batch = await claim();
    await finish(batch.claimId, [{ id: only(batch), outcome: 'retry', code: 'server_error' }]);
    eq(await row(), { status: 'pending', code: 'server_error', attempts: 1, ticket_id: null, done: false, mins: 5 });
    eq((await claim()).claimed, 0, 'not before the backoff ends');
    await due(); batch = await claim();
    await finish(batch.claimId, [{ id: only(batch), outcome: 'release', code: 'UNAUTHORIZED' }]);
    eq(await row(), { status: 'pending', code: 'UNAUTHORIZED', attempts: 1, ticket_id: null, done: false, mins: 0 }, 'release does not count');
    batch = await claim();
    await finish(batch.claimId, [{ id: only(batch), outcome: 'retry', code: 'timeout' }]);
    eq([(await row()).attempts, (await row()).mins], [2, 30]);
    await due(); batch = await claim();
    eq(await finish(batch.claimId, [{ id: only(batch), outcome: 'retry', code: 'timeout' }]), { applied: 1, ignored: 0, dropped: 0 });
    eq(await row().then(r => [r.status, r.attempts, r.done]), ['failed', 3, true], 'no fourth attempt');
    await due(); eq((await claim()).claimed, 0);

    // Lease runs out: reclaimed below three attempts, failed at three.
    await pair(); const first = await claim(); await due();
    const second = await claim();
    eq([only(second), second.claimId !== first.claimId, (await row()).attempts], [only(first), true, 2]);
    eq(await finish(first.claimId, [{ id: only(first), outcome: 'failed', code: 'unknown_error' }]), { applied: 0, ignored: 1, dropped: 0 }, 'late finish ignored');
    await due(); await claim(); await due();
    eq((await claim()).claimed, 0);
    eq(await row().then(r => [r.status, r.code, r.attempts, r.done]), ['failed', 'lease_expired', 3, true]);
    await pair(); await claim(); await root('update private.push_outbox set attempts=3'); await due(); await q('select private.push_tick()');
    eq(await row().then(r => [r.status, r.code]), ['failed', 'lease_expired'], 'tick closes it too');

    // Hold: stops claims, receipts and wake-ups; lasts 30 minutes; never shortened; queueing goes on.
    await pair(); batch = await claim(); await ticketAll(batch); await due();
    const c = await person(), d = await person(); await request(c, d);
    const e = await person(), f = await person(); await request(e, f);
    batch = await claim(1);
    await finish(batch.claimId, [{ id: only(batch), outcome: 'failed', code: 'PUSH_TOO_MANY_NOTIFICATIONS' }], 'PUSH_TOO_MANY_NOTIFICATIONS');
    const hold = async () => (await root("select hold_code, round(extract(epoch from hold_until-clock_timestamp())/60)::int mins from private.push_settings"))[0];
    eq(await hold(), { hold_code: 'PUSH_TOO_MANY_NOTIFICATIONS', mins: 30 });
    eq([(await claim()).claimed, (await claimReceipts()).items], [0, []], 'held');
    await q('delete from net.calls'); await root('select private.push_tick()');
    const g = await person(), i = await person(); await request(g, i);
    eq([await count("private.push_outbox where status='pending'"), await calls()], [2, 0], 'held: queued, no wake-up');
    await root("update private.push_settings set hold_until=now()+interval '2 hours'");
    await finishReceipts([], 'PUSH_TOO_MANY_NOTIFICATIONS');
    eq(await hold(), { hold_code: 'PUSH_TOO_MANY_NOTIFICATIONS', mins: 120 }, 'a longer hold is kept');
    await root("update private.push_settings set hold_until=now()-interval '1 second'");
    eq((await claim()).messages.length, 2, 'resumes when the hold ends');

    // Receipts.
    await pair(); batch = await claim(); let [t] = await ticketAll(batch);
    eq(await row(), { status: 'ticketed', code: null, attempts: 1, ticket_id: t.ticketId, done: false, mins: 15 });
    eq((await claimReceipts()).items, [], 'not due yet');
    await due();
    eq((await claimReceipts()).items, [{ id: t.id, ticketId: t.ticketId }]);
    eq([(await row()).mins, (await claimReceipts()).items], [15, []], 'moved 15 minutes on');
    eq(await finishReceipts([{ id: t.id, ticketId: 'ticket-synthetic-wrong', outcome: 'delivered' }]), { applied: 0, ignored: 1, dropped: 0 }, 'ticket must match');
    eq(await finishReceipts([{ id: t.id, ticketId: t.ticketId, outcome: 'retry', code: 'MessageRateExceeded' }]), { applied: 1, ignored: 0, dropped: 0 });
    eq(await row(), { status: 'pending', code: 'MessageRateExceeded', attempts: 1, ticket_id: null, done: false, mins: 5 }, 'receipt retry resends');
    await due(); batch = await claim(); eq(batch.messages.length, 1); [t] = await ticketAll(batch);
    eq(await finishReceipts([{ id: t.id, ticketId: t.ticketId, outcome: 'delivered' }]), { applied: 1, ignored: 0, dropped: 0 });
    eq(await row().then(r => [r.status, r.done, r.code]), ['delivered', true, null]);
    eq(await finishReceipts([{ id: t.id, ticketId: t.ticketId, outcome: 'failed', code: 'unknown_error' }]), { applied: 0, ignored: 1, dropped: 0 }, 'finished rows stay');
    await pair(); batch = await claim(); [t] = await ticketAll(batch);
    await root('update private.push_outbox set attempts=3');
    await finishReceipts([{ id: t.id, ticketId: t.ticketId, outcome: 'retry', code: 'MessageRateExceeded' }]);
    eq((await row()).status, 'failed', 'no fourth attempt from a receipt');
    for (const how of ['select public.push_claim_receipts(10)', 'select private.push_tick()']) {
      await pair(); await ticketAll(await claim());
      await root("update private.push_outbox set claimed_at=now()-interval '24 hours 1 minute'");
      await q(how);
      eq(await row().then(r => [r.status, r.done]), ['unconfirmed', true], `receipt missing after 24 h: ${how}`);
    }
    // Disabled: no receipts.
    await pair(); await ticketAll(await claim()); await due(); await root('update private.push_settings set enabled=false');
    eq((await claimReceipts()).items, []);

    // Expiry and pruning by the tick, which also runs while disabled.
    await pair(); await root("update private.push_outbox set created_at=now()-interval '25 hours'"); await root('update private.push_settings set enabled=false');
    await q('delete from net.calls'); await q('select private.push_tick()');
    eq(await row().then(r => [r.status, r.code, r.done]), ['skipped', 'expired', true]);
    eq(await calls(), 0);
    await q("update private.push_outbox set finished_at=now()-interval '6 days 23 hours'"); await q('select private.push_tick()');
    eq(await count('private.push_outbox'), 1, 'kept under 7 days');
    await q("update private.push_outbox set finished_at=now()-interval '7 days 1 minute'"); await q('select private.push_tick()');
    eq(await count('private.push_outbox'), 0, 'pruned after 7 days');

    // The tick wakes only when something is due and sending is possible.
    const tickWakes = async () => { await root('delete from net.calls'); await q('select private.push_tick()'); return calls(); };
    await pair(); eq(await tickWakes(), 1, 'due pending row');
    await root("update private.push_outbox set due_at=now()+interval '1 minute'"); eq(await tickWakes(), 0, 'nothing due');
    await due(); await ticketAll(await claim()); eq(await tickWakes(), 0, 'receipt not due');
    await due(); eq(await tickWakes(), 1, 'receipt due');
    await root('update private.push_settings set enabled=false'); eq(await tickWakes(), 0, 'disabled');
    await reset(); eq(await tickWakes(), 0, 'empty');
  }

  // 7. drop fails the row and deletes the phone, unless it registered again after the claim.
  for (const via of ['ticket', 'receipt']) for (const again of [false, true]) {
    const p = await pair();
    const batch = await claim();
    let t;
    if (via === 'receipt') [t] = await ticketAll(batch);
    if (again) await rpcAs(p.b, "select public.register_push_device($1,'android')", [p.b.token]);
    const answer = via === 'ticket'
      ? await finish(batch.claimId, [{ id: only(batch), outcome: 'drop', code: 'DeviceNotRegistered' }])
      : await finishReceipts([{ id: t.id, ticketId: t.ticketId, outcome: 'drop', code: 'DeviceNotRegistered' }]);
    eq(answer, { applied: 1, ignored: 0, dropped: again ? 0 : 1 }, `${via} drop, re-registered=${again}`);
    eq(await count('private.push_devices where id=$1', [p.b.device]), again ? 1 : 0);
    eq(await row().then(r => [r.status, r.code]), ['failed', 'DeviceNotRegistered']);
  }

  // 8. Who may call what.
  {
    await reset();
    const u = await person();
    const rpcs = ['select public.push_claim_batch(10)', `select public.push_finish_batch('${uid(1)}','[]')`,
      'select public.push_claim_receipts(10)', `select public.push_finish_receipts('[]')`];
    const owner = ['select private.push_wake()', 'select private.push_tick()', 'select private.push_health()',
      'select * from private.push_outbox', 'delete from private.push_outbox', 'select * from private.push_settings', 'update private.push_settings set enabled=true'];
    const refused = async (role, text) => { await assert.rejects(q(text), e => e.code === '42501', `${role}: ${text}`); checks++; };
    for (const role of ['anon', 'authenticated']) { await as(role, u.id); for (const t of [...rpcs, ...owner]) await refused(role, t); }
    await as('service_role'); for (const t of rpcs) { await q(t); checks++; } for (const t of owner) await refused('service_role', t);
    await as(null);
  }

  // 9. Bad input is refused with a fixed text.
  {
    const bad = async (text, args, label) => {
      await as('service_role');
      await assert.rejects(q(text, args), e => {
        assert.equal(e.code, '22023', `${label}: ${e.code} ${e.message}`);
        assert.equal(e.message, 'Invalid push input', label);
        assert.ok(![e.message, e.detail, e.hint, e.where].join(' ').includes(SENTINEL), `${label}: echoed`);
        return true;
      });
      checks++;
      await as(null);
    };
    for (const limit of [null, 0, -1, 101]) await bad('select public.push_claim_batch($1)', [limit], `claim limit ${limit}`);
    for (const limit of [null, 0, -1, 1001]) await bad('select public.push_claim_receipts($1)', [limit], `receipt limit ${limit}`);
    const ok1 = { id: 1, outcome: 'ticketed', ticketId: 'ticket-synthetic-000001' };
    const items = [SENTINEL, [SENTINEL], { id: '1', outcome: 'failed' }, { id: 1.5, outcome: 'failed' }, { id: -1, outcome: 'failed' }, { outcome: 'failed' },
      { id: 1 }, { id: 1, outcome: SENTINEL }, { id: 1, outcome: 'failed', code: `${SENTINEL} x` }, { id: 1, outcome: 'failed', code: 'x'.repeat(41) },
      { id: 1, outcome: 'failed', code: '' }];
    for (const item of [...items, { id: 1, outcome: 'delivered' }, { id: 1, outcome: 'ticketed' }, { ...ok1, ticketId: `${SENTINEL} !` }, { ...ok1, ticketId: 'short' }])
      await bad('select public.push_finish_batch($1,$2::jsonb)', [uid(1), JSON.stringify([item])], `batch ${JSON.stringify(item)}`);
    for (const item of [...items, { ...ok1, outcome: 'ticketed' }, { ...ok1, outcome: 'release' }, { id: 1, outcome: 'delivered' }, { id: 1, outcome: 'delivered', ticketId: `${SENTINEL} !` }])
      await bad('select public.push_finish_receipts($1::jsonb)', [JSON.stringify([item])], `receipt ${JSON.stringify(item)}`);
    for (const value of [null, '{}', `"${SENTINEL}"`, 'null']) {
      await bad('select public.push_finish_batch($1,$2::jsonb)', [uid(1), value], `batch array ${value}`);
      await bad('select public.push_finish_receipts($1::jsonb)', [value], `receipt array ${value}`);
    }
    await bad('select public.push_finish_batch(null,$1::jsonb)', ['[]'], 'no claim id');
    await bad('select public.push_finish_batch($1,$2::jsonb,$3)', [uid(1), '[]', `${SENTINEL} !`], 'bad hold');
    await bad('select public.push_finish_receipts($1::jsonb,$2)', ['[]', 'x'.repeat(41)], 'bad receipt hold');
    for (const hold of ['UNAUTHORIZED', 'unauthorized', 'InvalidCredentials', 'MessageRateExceeded', 'push_too_many_notifications', 'PUSH_TOO_MANY_NOTIFICATIONS ', '']) {
      await bad('select public.push_finish_batch($1,$2::jsonb,$3)', [uid(1), '[]', hold], `hold ${JSON.stringify(hold)}`);
      await bad('select public.push_finish_receipts($1::jsonb,$2)', ['[]', hold], `receipt hold ${JSON.stringify(hold)}`);
    }
    eq(await one('select hold_until, hold_code from private.push_settings'), { hold_until: null, hold_code: null }, 'refused holds change nothing');
    const many = n => JSON.stringify(Array.from({ length: n }, (_, i) => ({ id: i + 1, outcome: 'failed', ticketId: 'ticket-synthetic-000001' })));
    await bad('select public.push_finish_batch($1,$2::jsonb)', [uid(1), many(101)], '101 results');
    await bad('select public.push_finish_receipts($1::jsonb)', [many(1001)], '1001 receipts');
    eq((await finish(uid(1), JSON.parse(many(100)))).ignored, 100);
    eq((await finishReceipts(JSON.parse(many(1000)))).ignored, 1000);
    // A refused call changes nothing, even with one good item in front.
    await pair(); const batch = await claim();
    await bad('select public.push_finish_batch($1,$2::jsonb)', [batch.claimId, JSON.stringify([{ id: only(batch), outcome: 'failed' }, { id: 1, outcome: 'nope' }])], 'mixed');
    eq((await row()).status, 'sending');
  }

  // Health.
  {
    await reset();
    const health = async () => (await root('select private.push_health() h'))[0].h;
    const devices = await count('private.push_devices');
    eq(await health(), { enabled: true, holdUntil: null, holdCode: null, last24h: [], oldestPendingSeconds: null, devices });
    await pair(); await root("update private.push_outbox set created_at=now()-interval '100 seconds'");
    const h1 = await health();
    eq([h1.last24h, h1.oldestPendingSeconds >= 100 && h1.oldestPendingSeconds < 160], [[{ status: 'pending', code: null, count: 1 }], true]);
    ok(!UUID.test(JSON.stringify(h1)) && !JSON.stringify(h1).includes('ExponentPushToken'), 'health carries no ids or tokens');
  }

  // 3 (scale). A 3,000-row broadcast makes one wake-up.
  {
    await root('delete from private.push_devices');
    await exec(`insert into auth.users(id) select ('a5000000-0000-4000-8000-9' || lpad(i::text, 11, '0'))::uuid from generate_series(1,3000) i`);
    await exec(`insert into private.push_devices(token,user_id,platform)
      select 'ExponentPushToken[synthetic-bulk-' || id || ']', id, 'android' from auth.users where id::text like 'a5000000%'`);
    await testRecipient({ id: 'a5000000-0000-4000-8000-900000000001' });
    await reset();
    await announce('bulk-1', 'test');
    await reset();
    const started = Date.now();
    await announce('bulk-1', 'all');
    console.log(`3,000-row broadcast took ${Date.now() - started} ms (PGlite, including the push trigger)`);
    eq([await count('private.push_outbox'), await calls()], [3000, 1]);
    eq((await claim()).claimed, 100, 'at most 100 per claim');
  }

  // Runbook: every SQL block, in order, on a fresh database with its own stand-ins.
  const fresh = await baseline();
  try {
    const f = harness(fresh);
    const owner = await f.person();
    await f.testRecipient(owner);
    await f.as(null);
    const untouched = await catalog(fresh);
    const blocks = [...runbook.matchAll(/```sql\r?\n([\s\S]*?)```/g)].map(m => m[1]);
    eq(blocks.length, 16, 'every runbook block is accounted for');
    const run = async text => (await fresh.exec(text)).at(-1).rows;
    const pick = (part, index = 0) => { const found = blocks.filter(b => b.includes(part)); assert.ok(found[index], part); return found[index]; };
    const used = new Set();
    const block = (part, index = 0) => { const b = pick(part, index); used.add(b); return run(b); };
    eq(await block('as p82'), [{ p82: true, outbox: false, settings: false }]);
    await fresh.exec(sql);
    eq(await block('as enabled,'), [{ enabled: false, triggers_on: 2, rls_tables: 2, service_functions: 4, client_functions: 0 }]);
    used.add(pick('create extension')); // step 2 needs the real extensions: not run
    await fresh.exec(standIns);
    // (f) The pg_net privilege check: closed stand-in, then a deliberately open one, then the documented revoke.
    const access = (net, queue, response) => ['anon', 'authenticated'].map(role => ({ role, net_usage: net, queue_access: queue, response_access: response }));
    eq(await block('has_schema_privilege'), access(false, false, false), 'closed: the documented result');
    await fresh.exec('grant usage on schema net to anon, authenticated; grant select on net.http_request_queue to anon, authenticated; grant insert on net._http_response to public');
    eq(await block('has_schema_privilege'), access(true, true, true), 'open: the check reports it');
    const revoke = /`(revoke all on net\.http_request_queue[^`]*)`/.exec(runbook)[1].replace(/\s+/g, ' ');
    await fresh.exec(revoke);
    eq(await block('has_schema_privilege'), access(true, false, true), 'the revoke does not undo a grant to PUBLIC');
    await fresh.exec('revoke all on net._http_response from public; revoke usage on schema net from anon, authenticated');
    eq(await block('has_schema_privilege'), access(false, false, false));
    eq(await block('as queued'), [{ queued: true }]);
    await fresh.exec('insert into net._http_response(status_code, timed_out) values (202, false)');
    eq((await block('limit 5;'))[0].status_code, 202);
    await block('cron.schedule(');
    eq(await run('select jobname, schedule, command from cron.job order by jobid'), [
      { jobname: 'send-push', schedule: '*/5 * * * *', command: 'select private.push_tick()' },
      { jobname: 'send-push-log-prune', schedule: '17 3 * * 0', command: "delete from cron.job_run_details where end_time < now() - interval '7 days'" }]);
    for (const job of await run('select command from cron.job order by jobid')) await fresh.exec(job.command);
    checks++;
    await block('set enabled = true');
    eq((await run('select enabled from private.push_settings'))[0].enabled, true);
    await f.announce('runbook-1', 'test');
    eq(await f.count('private.push_outbox'), 1, 'the test announcement queues the owner phone');
    await block('set enabled = false where', 0); // pause
    eq((await f.claim()).claimed, 0, 'pause takes effect at the next claim');
    await f.announce('runbook-2', 'test');
    eq(await f.count('private.push_outbox'), 1, 'events during a pause are never queued');
    await block('set enabled = true');
    eq((await f.claim()).messages.length, 1, 'rows queued before the pause are sent on resume');
    await f.root("update private.push_settings set hold_until=now()+interval '30 minutes', hold_code='PUSH_TOO_MANY_NOTIFICATIONS'");
    await f.as(null);
    await block('set hold_until = null, hold_code = null where');
    eq(await run('select hold_until, hold_code from private.push_settings'), [{ hold_until: null, hold_code: null }]);
    eq((await block('push_health'))[0].push_health.enabled, true);
    await block('limit 20;', 0);
    await fresh.exec("insert into cron.job_run_details values (1,'succeeded',now(),now())");
    eq((await block('cron.job_run_details d'))[0].jobname, 'send-push');
    await block('set enabled = false where', 1); // back-out step 1
    await block('cron.unschedule');
    eq((await run('select count(*)::int n from cron.job'))[0].n, 0);
    await block('drop trigger');
    eq(blocks.filter(b => !used.has(b)), [], 'all blocks exercised');
    await fresh.exec('drop schema net cascade; drop schema vault cascade; drop schema cron cascade');
    eq(await catalog(fresh), untouched, 'push rollback restores the catalog');
    await fresh.exec(sql); checks++;
    await fresh.exec(blocks.find(b => b.includes('drop trigger'))); checks++;

    // Documented full back-out order: push rollback first, then the app notifications rollback.
    await fresh.exec(/```sql\r?\n([\s\S]*?)```/.exec(appRunbook.split(/^## 8\. /m)[1])[1]);
    eq((await run("select to_regclass('private.app_notifications') is null a, to_regclass('private.push_outbox') is null o"))[0], { a: true, o: true });
    const x = await f.person({ device: false }), y = await f.person({ device: false });
    f.notices.length = 0;
    await f.request(x, y);
    eq(f.notices.filter(n => n.severity === 'WARNING'), [], 'right order: buddy requests stay quiet');
  } finally {
    await fresh.close();
  }

  // (e) The push rollback block also works after the app notifications rollback ran first.
  const wrong = await baseline();
  try {
    await wrong.exec(sql);
    await wrong.exec(/```sql\r?\n([\s\S]*?)```/.exec(appRunbook.split(/^## 8\. /m)[1])[1]);
    await wrong.exec([...runbook.matchAll(/```sql\r?\n([\s\S]*?)```/g)].map(m => m[1]).find(b => b.includes('drop trigger')));
    eq((await wrong.query(`select (select count(*)::int from pg_proc where proname ~ '^push_(queue|wake|tick|health|claim|finish)') f,
      (select count(*)::int from pg_class where relname in ('push_settings','push_outbox')) t,
      (select count(*)::int from pg_trigger where tgname like 'push\\_queue%') g`)).rows, [{ f: 0, t: 0, g: 0 }], 'wrong order: recovery is complete');
  } finally {
    await wrong.close();
  }

  // personal_announcements_v1: the claim also returns the link; nothing else about it changes.
  const linked = await baseline();
  try {
    const personalName = await find('personal_announcements_v1');
    await linked.exec(sql);
    const f = harness(linked);
    const [a, b] = [await f.person(), await f.person()];
    await f.testRecipient(a);
    const journey = 'b1000000-0000-4000-8000-00000000000a';
    await f.root(`insert into public.journeys(id,user_id,title,status,published_at) values ($1,$2,'Synthetic trip','published',now())`, [journey, a.id]);
    await linked.exec(await readFile(new URL(personalName, migrationDirectory), 'utf8'));
    await f.root('update private.push_settings set enabled=true');
    await f.request(b, a);
    await f.as(null);
    await f.q(`select private.send_announcement('linked-1','Hi {name}','Trip for {name}',$1,'test',false)`, [`/journey/${journey}`]);
    const batch = await f.claim();
    eq(batch.messages.map(m => [m.kind, m.title, m.body, m.link]),
      [['friend_request', null, null, null], ['announcement', `Hi ${a.name}`, `Trip for ${a.name}`, `/journey/${journey}`]]);
    for (const m of batch.messages) eq(Object.keys(m).sort(), ['body', 'id', 'kind', 'link', 'name', 'notificationId', 'title', 'token']);
    await f.as('authenticated', a.id);
    await assert.rejects(f.q('select public.push_claim_batch(1)'), e => e.code === '42501'); checks++;
    await f.as(null);
  } finally {
    await linked.close();
  }

  console.log(`test-push-sender-schema: ${checks} checks passed`);
  console.log('NOT PROVEN here (stand-ins for net, vault and cron): real pg_net delivery, Vault permissions, cron timing,');
  console.log('create extension, the API layer (PostgREST roles) and the Deno entry. Live steps 5 to 7 cover those.');
} finally {
  await db.close();
}
