// Opt-in synthetic-only PostgreSQL 17 two-session tests for push_sender_v1. Target is pinned to the portable cluster in
// .local-tests (127.0.0.1 only). No environment files, hosted DSNs or pre-existing databases are touched: each run creates
// a NEW random-suffix database plus its own non-superuser installer role and drops both afterwards. The server is started
// only when it is not running, and stopped only if this script started it. A stale postmaster.pid is never removed here.
// net and vault are stand-ins. Do not run next to another native test (same role names).
import assert from 'node:assert/strict';
import { randomBytes } from 'node:crypto';
import { spawn, spawnSync } from 'node:child_process';
import { existsSync } from 'node:fs';
import { readFile, readdir } from 'node:fs/promises';
import { fileURLToPath } from 'node:url';
import { join, resolve } from 'node:path';
import { fixtureSql, migrationDirectory } from './lib/offline-db.mjs';

if (process.argv.length !== 3 || process.argv[2] !== '--run-synthetic-fixtures') {
  throw new Error('Usage: node scripts/test-push-sender-native.mjs --run-synthetic-fixtures');
}
const root = fileURLToPath(new URL('../.local-tests/customize-stops-pg', import.meta.url));
const identity = JSON.parse(await readFile(join(root, 'cluster-identity.json'), 'utf8'));
const port = String(identity.port);
const admin = 'journey_test_admin';
const bin = tool => join(root, 'pgsql/bin', `${tool}.exe`);
const dataDirectory = resolve(root, 'data');
assert.equal(identity.host, '127.0.0.1');
assert.equal(resolve(identity.dataDirectory).toLowerCase(), dataDirectory.toLowerCase(), 'data directory is inside .local-tests');
const environment = Object.fromEntries(Object.entries(process.env).filter(([k]) => !/^PG/i.test(k)));
const childEnv = { ...environment, PGCONNECT_TIMEOUT: '5', PGPASSFILE: join(root, 'no-password-file') };
const baseArgs = ['--no-psqlrc', '--no-password', '--quiet', '--tuples-only', '--no-align', '-h', '127.0.0.1', '-p', port, '-U', admin];

function run(db, sql, { file } = {}) {
  const child = spawn(bin('psql'), [...baseArgs, '-v', 'ON_ERROR_STOP=1', '-d', db, ...(file ? ['-f', file] : [])], { stdio: ['pipe', 'pipe', 'pipe'], windowsHide: true, env: childEnv });
  let out = '', err = '';
  child.stdout.on('data', b => { out += b; }); child.stderr.on('data', b => { err += b; });
  const done = new Promise((res, rej) => { child.on('error', rej); child.on('close', code => res({ code, out: out.trim(), err })); });
  child.stdin.on('error', () => {});
  if (sql !== undefined) child.stdin.write(`\\set VERBOSITY verbose\nset statement_timeout='30s';\n${sql}\n`);
  child.stdin.end();
  return done;
}
async function exec(db, sql) {
  const r = await run(db, sql);
  if (r.code !== 0) throw new Error(`Local SQL failed: ${r.err.replace(/\s+/g, ' ').slice(0, 600)}`);
  return r.out;
}
const json = async (db, sql) => JSON.parse(await exec(db, sql));

// A long-lived psql session; call() runs one statement and returns its SQLSTATE and output.
const sessions = [];
async function session(db, role) {
  const child = spawn(bin('psql'), [...baseArgs, '-v', 'ON_ERROR_STOP=0', '-d', db], { stdio: ['pipe', 'pipe', 'ignore'], windowsHide: true, env: childEnv });
  let buffer = '', seq = 0;
  const waiting = [];
  child.stdout.on('data', chunk => {
    buffer += String(chunk).replace(/\r/g, '');
    while (waiting.length) {
      const m = new RegExp(`^@@${waiting[0].id} (\\S+)\n`, 'm').exec(buffer);
      if (!m) break;
      const out = buffer.slice(0, m.index).trim();
      buffer = buffer.slice(m.index + m[0].length);
      waiting.shift().res({ state: m[1], out });
    }
  });
  child.stdin.on('error', () => {});
  const call = sql => new Promise((res, rej) => {
    const id = ++seq;
    const timer = setTimeout(() => rej(new Error(`session call timed out: ${sql.slice(0, 120)}`)), 20000);
    waiting.push({ id, res: v => { clearTimeout(timer); res(v); } });
    child.stdin.write(`${sql};\nselect '@@${id} ' || :'SQLSTATE';\n`);
  });
  const s = {
    call,
    ok: async sql => { const r = await call(sql); assert.equal(r.state, '00000', `${sql.slice(0, 120)} -> ${r.state}`); return r.out; },
    as: id => s.ok(`select set_config('request.jwt.claim.sub','${id}',false)`),
    close: () => new Promise(res => { child.once('close', res); child.stdin.end(); }),
  };
  sessions.push(s);
  await s.ok("set statement_timeout='15s'");
  s.pid = Number(await s.ok('select pg_backend_pid()'));
  if (role) await s.ok(`set role ${role}`);
  return s;
}

const pidFile = join(dataDirectory, 'postmaster.pid');
let started = false;
async function ensureServer() {
  const probe = await run('postgres', 'select 1;');
  if (probe.code === 0) { console.log('server already running; it will be left running'); return; }
  if (existsSync(pidFile)) throw new Error(`Server not reachable but ${pidFile} exists. Check for a running postgres process; this script does not delete it.`);
  const r = spawnSync(bin('pg_ctl'), ['start', '-w', '-t', '30', '-D', dataDirectory, '-l', join(root, 'server.log')], { stdio: 'ignore', windowsHide: true, env: childEnv });
  assert.equal(r.status, 0, 'pg_ctl start failed; see .local-tests/customize-stops-pg/server.log');
  started = true;
  console.log('server started by this script');
}

const names = (await readdir(migrationDirectory)).filter(n => n.endsWith('.sql')).sort();
const find = suffix => names.find(n => new RegExp(`^\\d{14}_${suffix}\\.sql$`).test(n));
const chatName = find('chat_v1'), safetyName = find('content_safety_v1'), appName = find('app_notifications_v1'), name = find('push_sender_v1');
const sqlBlocks = async file => [...(await readFile(new URL(`../docs/${file}`, import.meta.url), 'utf8')).matchAll(/```sql\r?\n([\s\S]*?)```/g)].map(m => m[1]);
const pushRollback = (await sqlBlocks('push-sender.md')).find(b => b.includes('drop trigger'));
const appRollback = (await sqlBlocks('app-notifications.md')).find(b => b.includes('drop trigger welcome_new_profile'));
const uid = n => `a9000000-0000-4000-8000-${String(n).padStart(12, '0')}`;
const rid = n => `a8000000-0000-4000-8000-${String(n).padStart(12, '0')}`;
let checks = 0;
const eq = (a, b, m) => { assert.deepEqual(a, b, m); checks++; };
const ok = (v, m) => { assert.ok(v, m); checks++; };
const createdRoles = [];
const suffix = randomBytes(4).toString('hex');
const db = `journey_push_test_${suffix}`;
const installer = `push_installer_${suffix}`;
const began = Date.now();

const migrationFile = n => readFile(new URL(n, migrationDirectory), 'utf8');
const asInstaller = async sql => exec(db, `set role ${installer};\n${sql}`);

async function install() {
  const existing = (await exec('postgres', "select string_agg(rolname, ',') from pg_roles;")).split(',');
  for (const r of ['chat_rpc', 'safety_rpc', 'connection_rpc', 'push_rpc']) assert.ok(!existing.includes(r), `no pre-existing ${r} in the cluster`);
  for (const r of ['anon', 'authenticated', 'service_role']) if (!existing.includes(r)) { await exec('postgres', `create role ${r} nologin;`); createdRoles.push(r); }
  createdRoles.push('chat_rpc', 'safety_rpc', 'connection_rpc', 'push_rpc', installer);
  await exec('postgres', `create role ${installer} login createrole nosuperuser noinherit;`);
  await exec('postgres', `create database ${db} owner ${installer};`);
  await exec(db, fixtureSql.replace(/create role \w+ nologin;/g, ''));
  await exec(db, `grant usage on schema realtime to ${installer} with grant option; grant select, insert on realtime.messages to ${installer} with grant option;`);
  for (const n of names.filter(n => n < chatName && !/capture_customize_stops|legacy_media_review|rpc_integrity_hardening/.test(n))) {
    const r = await run(db, undefined, { file: fileURLToPath(new URL(n, migrationDirectory)) });
    assert.equal(r.code, 0, `${n}: ${r.err.replace(/\s+/g, ' ').slice(0, 300)}`);
  }
  // Hosted shape: the postgres role owns the objects and holds ADMIN (not INHERIT/SET) on the roles it created.
  await exec(db, `do $own$ declare r record; me oid := (select oid from pg_roles where rolname = current_user); begin
    for r in select format('alter schema %I owner to ${installer}', nspname) s from pg_namespace where nspname in ('public','private','auth','storage') loop execute r.s; end loop;
    for r in select format('alter %s %s owner to ${installer}', case c.relkind when 'S' then 'sequence' when 'v' then 'view' else 'table' end, c.oid::regclass) s
      from pg_class c join pg_namespace n on n.oid = c.relnamespace where n.nspname in ('public','private','auth','storage') and c.relkind in ('r','p','S','v') and c.relowner = me and not c.relispartition loop execute r.s; end loop;
    for r in select format('alter function %s owner to ${installer}', p.oid::regprocedure) s from pg_proc p join pg_namespace n on n.oid = p.pronamespace
      where n.nspname in ('public','private','auth','storage') and p.prokind = 'f' and p.proowner = me loop execute r.s; end loop;
  end $own$;
  grant connection_rpc to ${installer} with admin option, inherit false, set false;
  grant usage on schema auth to ${installer}; grant execute on function auth.uid() to ${installer};
  grant usage on schema public to service_role;
  alter default privileges for role ${installer} in schema public, private grant all on tables to anon, authenticated, service_role;
  alter default privileges for role ${installer} in schema public, private grant all on functions to anon, authenticated, service_role;
  alter default privileges for role ${installer} in schema public, private grant all on sequences to anon, authenticated, service_role;`);
  const chatSql = (await migrationFile(chatName)).replace(/(create policy \w+ on realtime\.messages[^;]*;)/g, `reset role; $1 set role ${installer};`);
  await asInstaller(chatSql);
  await asInstaller(await migrationFile(safetyName));
  await asInstaller(await migrationFile(appName));
  await asInstaller(await migrationFile(name));
  // Replaces two functions as their non-superuser owner; the sessions below run the new claim.
  await asInstaller(await migrationFile(find('personal_announcements_v1')));
  // Stand-ins, created after the migration so it is proven to install without them.
  await exec(db, `create schema net; create table net.calls(n bigint generated always as identity, url text);
    create function net.http_post(url text, body jsonb default '{}', params jsonb default '{}', headers jsonb default '{}',
      timeout_milliseconds integer default 5000) returns bigint language sql as $$ insert into net.calls(url) values (url); select 1::bigint $$;
    create schema vault; create table vault.decrypted_secrets(name text, decrypted_secret text);
    insert into vault.decrypted_secrets values ('send_push_url','https://abcdefghij0123456789.supabase.co/functions/v1/send-push'), ('send_push_secret', repeat('s', 40));
    grant usage on schema net, vault to ${installer}; grant insert on net.calls to ${installer};
    grant execute on all functions in schema net to ${installer}; grant select on vault.decrypted_secrets to ${installer};`);
  checks++;
  console.log('installed push_sender_v1 and personal_announcements_v1 as a non-superuser installer');
}

const state = () => json(db, `select jsonb_build_object(
  'owners', (select jsonb_agg(distinct pg_get_userbyid(proowner)) from pg_proc where proname like 'push\\_%' and proname ~ 'push_(queue|wake|tick|health|claim|finish)'),
  'service', (select count(*) from pg_proc p where p.pronamespace='public'::regnamespace and p.proname ~ '^push_(claim|finish)_' and has_function_privilege('service_role', p.oid, 'execute')),
  'clients', (select count(*) from pg_proc p where p.pronamespace='public'::regnamespace and p.proname ~ '^push_(claim|finish)_'
    and (has_function_privilege('anon', p.oid, 'execute') or has_function_privilege('authenticated', p.oid, 'execute'))),
  'triggers', (select count(*) from pg_trigger where tgname in ('push_queue_buddy','push_queue_app')),
  'enabled', (select enabled from private.push_settings));`);
const expectedState = () => ({ owners: [installer], service: 4, clients: 0, triggers: 2, enabled: false });
const n = async from => Number(await exec(db, `select count(*) from ${from};`));
const addUsers = ids => exec(db, `insert into auth.users(id) select unnest('{${ids.join(',')}}'::uuid[]);`);
const addDevices = ids => exec(db, `insert into private.push_devices(token,user_id,platform)
  select 'ExponentPushToken[synthetic-' || id || ']', id, 'android' from unnest('{${ids.join(',')}}'::uuid[]) id;`);
let people = 0, requests = 0, keys = 0;
const person = async (count = 1) => {
  const ids = Array.from({ length: count }, () => uid(++people));
  await addUsers(ids); await addDevices(ids);
  return ids;
};
const requestSql = (to, id = rid(++requests)) => `select public.mutate_profile_connection('${to}','request','${id}')`;
const sendSql = (key, audience) => `select private.send_announcement('${key}','Hi {name}','Synthetic body for {name}',null,'${audience}',false)`;
const claimSql = (limit = 100) => `select public.push_claim_batch(${limit})`;
const finishSql = (claim, results) => `select public.push_finish_batch('${claim}','${JSON.stringify(results)}')`;
const outcome = (messages, value) => messages.map((m, i) => ({ id: m.id, outcome: value, ...(value === 'ticketed' && { ticketId: `ticket-synthetic-${m.id}-${i}` }) }));
const reset = () => exec(db, `delete from private.push_outbox; update private.push_settings set enabled=true, hold_until=null, hold_code=null; delete from net.calls;`);

async function main() {
  await ensureServer();
  assert.equal(await exec('postgres', 'show listen_addresses;'), '127.0.0.1');
  assert.equal(resolve(await exec('postgres', 'show data_directory;')).toLowerCase(), dataDirectory.toLowerCase());
  await install();
  eq(await state(), expectedState());
  eq(await exec(db, `select pg_get_userbyid(proowner) || ' ' || has_function_privilege('authenticated', oid, 'execute')
    from pg_proc where proname = 'send_announcement';`), `${installer} false`, 'owner and ACL kept');

  const monitor = await session(db);
  const waitingOnLock = async pid => {
    for (let i = 0; i < 200; i++) {
      if (await monitor.ok(`select count(*) from pg_stat_activity where pid=${pid} and wait_event_type='Lock'`) === '1') return true;
      await new Promise(r => setTimeout(r, 10));
    }
    return false;
  };
  const timed = async work => { const at = performance.now(); const value = await work; return [value, Math.round(performance.now() - at)]; };
  const owner = await session(db, installer);
  const app = await session(db, 'authenticated');
  const [a, b, holder] = [await session(db, 'service_role'), await session(db, 'service_role'), await session(db)];
  const claim = async (s, limit) => JSON.parse(await s.ok(claimSql(limit)));
  const [test] = await person();
  await exec(db, `insert into private.announcement_test_recipient(user_id) values ('${test}');`);
  const crowd = await person(249);
  await reset();
  const broadcast = async () => {
    const key = `native-${++keys}`;
    await owner.ok(sendSql(key, 'test'));
    await exec(db, 'delete from private.push_outbox;');
    await owner.ok(sendSql(key, 'all'));
  };

  // 11. Overlapping claims share no rows.
  await broadcast();
  eq([await n('private.push_outbox'), await n('net.calls')], [250, 2], 'one row per device; one wake-up per transaction');
  {
    await a.ok('begin');
    const first = await claim(a);
    const [second, ms] = await timed(claim(b));
    const third = await claim(await session(db, 'service_role'));
    ok(ms < 3000, `the second claim does not wait (${ms} ms)`);
    eq([first.messages.length, second.messages.length, third.messages.length], [100, 100, 50]);
    eq(new Set([...first.messages, ...second.messages, ...third.messages].map(m => m.id)).size, 250, 'no shared rows');
    // Inserting while a claim holds its rows is not delayed.
    const [from] = await person();
    await app.as(from);
    const [, requestMs] = await timed(app.ok(requestSql(test)));
    ok(requestMs < 400, `a request during a claim is not delayed (${requestMs} ms)`);
    await a.ok('commit');
    // Receipt claims do not overlap either.
    await a.ok(finishSql(first.claimId, outcome(first.messages, 'ticketed')));
    await b.ok(finishSql(second.claimId, outcome(second.messages, 'ticketed')));
    await exec(db, "update private.push_outbox set due_at=clock_timestamp()-interval '1 second' where status='ticketed';");
    await a.ok('begin');
    const one = JSON.parse(await a.ok('select public.push_claim_receipts(150)')).items;
    const two = JSON.parse(await b.ok('select public.push_claim_receipts(150)')).items;
    await a.ok('commit');
    eq([one.length, two.length, new Set([...one, ...two].map(i => i.id)).size], [150, 50, 200], 'receipt claims share no rows');
  }
  console.log('11. overlapping claims: done');

  // 12. An expired lease is reclaimed, and the late finish is ignored, even while the reclaim is uncommitted.
  await reset();
  {
    const [from] = await person();
    await app.as(from); await app.ok(requestSql(test));
    const old = await claim(a);
    eq((await claim(b)).claimed, 0, 'leased rows are not taken');
    await exec(db, "update private.push_outbox set due_at=clock_timestamp()-interval '1 second';");
    await b.ok('begin');
    const fresh = await claim(b);
    eq([fresh.messages[0].id, fresh.claimId !== old.claimId], [old.messages[0].id, true]);
    const late = a.call(finishSql(old.claimId, outcome(old.messages, 'failed')));
    ok(await waitingOnLock(a.pid), 'the late finish waits for the reclaim');
    await b.ok('commit');
    const answer = await late;
    eq([answer.state, JSON.parse(answer.out)], ['00000', { applied: 0, ignored: 1, dropped: 0 }]);
    eq(await json(db, "select jsonb_build_object('status', status, 'attempts', attempts) from private.push_outbox;"), { status: 'sending', attempts: 2 });
    eq(JSON.parse(await b.ok(finishSql(fresh.claimId, outcome(fresh.messages, 'ticketed')))).applied, 1);
  }
  console.log('12. expired lease: done');

  // 13. A locked outbox (or settings row) delays a buddy request by about 500 ms, and it succeeds.
  await reset();
  for (const table of ['push_outbox', 'push_settings', 'push_devices']) {
    const [from, to] = await person(2);
    await reset();
    await app.as(from);
    const [, baseline] = await timed(app.ok(requestSql((await person())[0])));
    await reset();
    await holder.ok('begin'); await holder.ok(`lock table private.${table} in access exclusive mode`);
    const [result, ms] = await timed(app.call(requestSql(to)));
    // A second one through a fresh psql, to read the warning.
    const [other, target] = [uid(++people), uid(++people)];
    await holder.ok('commit');
    await addUsers([other, target]); await addDevices([other, target]);
    await reset();
    await holder.ok('begin'); await holder.ok(`lock table private.${table} in access exclusive mode`);
    const warned = await run(db, `set role authenticated; select set_config('request.jwt.claim.sub','${other}',false); ${requestSql(target)};`);
    await holder.ok('commit');
    eq([result.state, warned.code], ['00000', 0], `${table} locked: the request succeeds`);
    ok(ms >= 450 && ms < 1500, `${table} locked: about 500 ms (${ms} ms, unlocked ${baseline} ms)`);
    ok(/WARNING:\s+01000: push queue skipped \(SQLSTATE 55P03\)/.test(warned.err), `warning: ${warned.err.slice(0, 200)}`);
    ok(![other, target].some(id => warned.err.includes(id)), 'warning has no id');
    eq([await n(`private.connection_notifications where recipient_id in ('${to}','${target}')`), await n('private.push_outbox'), await n('net.calls')], [2, 0, 0]);
    console.log(`   ${table}: request ${ms} ms while locked, ${baseline} ms unlocked`);
  }
  {
    // The wake-up has its own short wait too, and the queued rows are kept.
    const [from, to] = await person(2);
    await reset();
    await app.as(from);
    await holder.ok('begin'); await holder.ok('lock table vault.decrypted_secrets in access exclusive mode');
    const [result, ms] = await timed(app.call(requestSql(to)));
    await holder.ok('commit');
    eq([result.state, await n('private.push_outbox'), await n('net.calls')], ['00000', 1, 0]);
    ok(ms >= 450 && ms < 1500, `locked vault: about 500 ms (${ms} ms)`);
  }
  console.log('13. locked tables: done');

  // 14. A phone deleted, or its token moved, during a broadcast.
  const unregister = id => `select public.unregister_push_device('ExponentPushToken[synthetic-${id}]')`;
  const register = id => `select public.register_push_device('ExponentPushToken[synthetic-${id}]','android')`;
  {
    const [gone, moved, goneFirst, taker] = [crowd[0], crowd[1], crowd[2], crowd[3]];
    await reset();
    await owner.ok(sendSql('phones-1', 'test')); await reset();
    await owner.ok('begin'); await owner.ok(sendSql('phones-1', 'all'));
    await app.as(gone);
    const [, ms] = await timed(app.ok(unregister(gone)));
    await app.as(taker); await app.ok(register(moved));
    ok(ms < 1000, `signing out does not wait for the broadcast (${ms} ms)`);
    await owner.ok('commit');
    const skippedCodes = () => json(db, "select coalesce(jsonb_object_agg(code, c), '{}') from (select code, count(*) c from private.push_outbox where status='skipped' group by code) x;");
    let messages = [];
    for (let batch = await claim(a); batch.claimed; batch = await claim(a)) messages.push(...batch.messages);
    eq(await skippedCodes(), { gone: 1, moved: 1 });
    ok(!messages.some(m => m.token.includes(gone) || m.token.includes(moved)));
    // The other order: the deletion is still open while the broadcast runs.
    await reset();
    await owner.ok(sendSql('phones-2', 'test')); await reset();
    await app.as(goneFirst);
    await app.ok('begin'); await app.ok(unregister(goneFirst));
    const [sent, sendMs] = await timed(owner.call(sendSql('phones-2', 'all')));
    await app.ok('commit');
    eq(sent.state, '00000', 'the broadcast succeeds');
    ok(sendMs < 3000, `and does not wait (${sendMs} ms)`);
    for (let batch = await claim(a); batch.claimed; batch = await claim(a));
    eq(await skippedCodes(), { gone: 1 });

    // A phone registering again races the drop: it is kept in both orders of commit.
    for (const holderFirst of ['register', 'drop']) {
      const [from, to] = await person(2);
      await reset();
      await app.as(from); await app.ok(requestSql(to));
      const batch = await claim(a);
      await app.as(to);
      const drop = finishSql(batch.claimId, outcome(batch.messages, 'drop'));
      if (holderFirst === 'register') {
        await app.ok('begin'); await app.ok(register(to));
        const [dropping, ms] = await timed(a.call(drop));
        await app.ok('commit');
        ok(ms < 400, `the drop does not wait for the registration (${ms} ms)`);
        eq(JSON.parse(dropping.out).dropped, 0, 'a phone registered again is kept');
        eq(await n(`private.push_devices where user_id='${to}'`), 1);
      } else {
        await a.ok('begin'); eq(JSON.parse(await a.ok(drop)).dropped, 1);
        const registering = app.call(register(to));
        ok(await waitingOnLock(app.pid), 'the registration waits for the drop');
        await a.ok('commit');
        eq((await registering).state, '00000');
        eq(await n(`private.push_devices where user_id='${to}'`), 1, 'the new registration survives');
      }
    }
    // Real block between queueing and claiming.
    const [from, to] = await person(2);
    await reset();
    await app.as(from); await app.ok(requestSql(to));
    await app.as(to); await app.ok(`select public.mutate_chat('block', null, '${from}')`);
    eq([(await claim(a)).messages.length, await exec(db, 'select code from private.push_outbox;')], [0, 'gone']);
  }
  {
    // An account being deleted while a message with names goes out: waited for, then left out.
    const [leaving, staying] = await person(2);
    await reset();
    await owner.ok(sendSql('names-leaving', 'test'));
    await holder.ok('begin'); await holder.ok(`delete from auth.users where id='${leaving}'`);
    const sending = owner.call(sendSql('names-leaving', 'all'));
    ok(await waitingOnLock(owner.pid), 'the broadcast waits for the deletion');
    await holder.ok('commit');
    eq((await sending).state, '00000', 'the broadcast with names succeeds');
    const got = id => n(`private.app_notifications a join private.announcements s on s.id=a.announcement_id
      where s.send_key='names-leaving' and s.audience='all' and a.recipient_id='${id}' and a.title like 'Hi _%' and a.title not like '%{name}%'`);
    eq([await got(leaving), await got(staying)], [0, 1], 'only the remaining account gets it, with a name');
  }
  console.log('14. phones changing during a broadcast: done');

  // (b) Drop while an account deletion holds the phone row: no wait, no deadlock; both dead phones, opposite orders.
  for (const via of ['ticket', 'receipt']) {
    const [one, two] = await person(2);
    await reset();
    await owner.ok(sendSql(`dead-${via}`, 'test')); await reset();
    await app.as(one); await app.ok(requestSql(two));
    const [from] = await person(); await app.as(from); await app.ok(requestSql(one));
    const batch = await claim(a);
    eq(batch.messages.length, 2);
    let drop = finishSql(batch.claimId, outcome(batch.messages, 'drop'));
    if (via === 'receipt') {
      const sent = outcome(batch.messages, 'ticketed');
      await a.ok(finishSql(batch.claimId, sent));
      drop = `select public.push_finish_receipts('${JSON.stringify(sent.map(r => ({ id: r.id, ticketId: r.ticketId, outcome: 'drop' })))}')`;
    }
    await holder.ok('begin'); await holder.ok(`delete from auth.users where id='${one}'`);
    await a.ok('begin');
    const [answer, ms] = await timed(a.call(drop));
    ok(ms < 400, `${via}: the drop does not wait for the deletion (${ms} ms)`);
    eq([answer.state, JSON.parse(answer.out)], ['00000', { applied: 2, ignored: 0, dropped: 1 }], `${via}: the free phone is dropped, the busy one left`);
    // Now the deletion wants the phone the drop holds: it may wait, but must not deadlock.
    const deleting = holder.call(`delete from auth.users where id='${two}'`);
    ok(await waitingOnLock(holder.pid), 'the deletion waits for the drop');
    await a.ok('commit');
    eq((await deleting).state, '00000', 'no deadlock');
    await holder.ok('commit');
    eq([await n(`auth.users where id in ('${one}','${two}')`), await n(`private.push_devices where user_id in ('${one}','${two}')`)], [0, 0], `${via}: the deletion succeeds`);
    eq(await exec(db, "select string_agg(distinct status, ',') from private.push_outbox;"), 'failed');
  }
  {
    // Two finishes, each holding one dead phone and then reaching for the other one's.
    const [one, two] = await person(2);
    await reset();
    const [x, y] = await person(2);
    for (const [from, to] of [[x, one], [x, two], [y, one], [y, two]]) { await app.as(from); await app.ok(requestSql(to)); }
    const batch = await claim(a);
    eq(batch.messages.length, 4);
    const rows = id => batch.messages.filter(m => m.token.includes(id));
    const dropOf = m => finishSql(batch.claimId, outcome([m], 'drop'));
    await a.ok('begin'); await b.ok('begin');
    eq(JSON.parse(await a.ok(dropOf(rows(one)[0]))).dropped, 1);
    eq(JSON.parse(await b.ok(dropOf(rows(two)[0]))).dropped, 1);
    const [[first, firstMs], [second, secondMs]] = await Promise.all([timed(a.call(dropOf(rows(two)[1]))), timed(b.call(dropOf(rows(one)[1])))]);
    ok(firstMs < 800 && secondMs < 800, `neither waits (${firstMs}, ${secondMs} ms)`);
    eq([first.state, second.state, JSON.parse(first.out).dropped, JSON.parse(second.out).dropped], ['00000', '00000', 0, 0]);
    await a.ok('commit'); await b.ok('commit');
    eq(await n(`private.push_devices where user_id in ('${one}','${two}')`), 0);
  }
  console.log('(b) drop against account deletion and opposite orders: done');

  // 15. A pause between two batches.
  await reset();
  await broadcast();
  {
    const total = await n('private.push_outbox');
    const first = await claim(a);
    await exec(db, 'update private.push_settings set enabled=false;');
    eq(await claim(b), { claimId: null, claimed: 0, messages: [] }, 'the pause takes effect at the next claim');
    eq(JSON.parse(await a.ok(finishSql(first.claimId, outcome(first.messages, 'ticketed')))).applied, 100, 'the batch in flight is recorded');
    const [from] = await person();
    await app.as(from); await app.ok(requestSql(test));
    eq(await n('private.push_outbox'), total, 'events during a pause are never queued');
    await exec(db, 'update private.push_settings set enabled=true;');
    eq((await claim(a)).messages.length, 100, 'rows queued before the pause are sent on resume');
  }
  console.log('15. pause between batches: done');

  // 16. Rollback, re-apply, lock timeouts and the wrong back-out order.
  for (const s of sessions.splice(0)) await s.close();
  const pushObjects = () => exec(db, `select (select count(*) from pg_proc where proname ~ '^push_(queue|wake|tick|health|claim|finish)')
    || '/' || (select count(*) from pg_class where relname in ('push_settings','push_outbox')) || '/' || (select count(*) from pg_trigger where tgname like 'push\\_queue%');`);
  {
    const lockHolder = await session(db);
    const blockedRun = async (sql, label) => {
      await lockHolder.ok('begin'); await lockHolder.ok('lock table private.connection_notifications in row exclusive mode');
      const at = Date.now();
      const r = await run(db, `set role ${installer};\n${sql}`);
      await lockHolder.ok('commit');
      const ms = Date.now() - at;
      ok(r.code !== 0 && /55P03/.test(r.err) && ms >= 2900 && ms < 10000, `${label}: gives up after about 3 s (${ms} ms)`);
    };
    await blockedRun(pushRollback, 'rollback');
    eq(await pushObjects(), '9/2/2', 'nothing removed');
    await asInstaller(pushRollback);
    eq(await pushObjects(), '0/0/0', 'rollback removes everything it added');
    const [from, to] = [uid(++people), uid(++people)];
    await addUsers([from, to]); await addDevices([from, to]);
    const quiet = await run(db, `set role authenticated; select set_config('request.jwt.claim.sub','${from}',false); ${requestSql(to)};`);
    eq([quiet.code, /WARNING/.test(quiet.err)], [0, false], 'buddy requests work without the sender');
    await blockedRun(await migrationFile(name), 'migration');
    eq(await pushObjects(), '0/0/0', 'nothing created');
    await asInstaller(await migrationFile(name));
    eq(await state(), expectedState(), 'applied again');

    // Wrong order: app notifications rolled back while the sender is installed and enabled.
    await exec(db, 'update private.push_settings set enabled=true;');
    await asInstaller(appRollback); checks++;
    const [c, d] = [uid(++people), uid(++people)];
    await addUsers([c, d]);
    const noisy = await run(db, `set role authenticated; select set_config('request.jwt.claim.sub','${c}',false); ${requestSql(d)};`);
    eq(noisy.code, 0, 'buddy requests still work');
    ok(/push queue skipped \(SQLSTATE 42P01\)/.test(noisy.err) && !noisy.err.includes(c) && !noisy.err.includes(d), 'each one logs a warning with no ids');
    eq(await n(`private.connection_notifications where recipient_id='${d}'`), 1);
    const recovery = await run(db, `set role ${installer};\n${pushRollback}`);
    eq([recovery.code, /ERROR/.test(recovery.err)], [0, false], 'the push rollback block still works after the wrong order');
    eq(await pushObjects(), '0/0/0', 'and removes everything');
  }
  console.log('16. rollback, re-apply and wrong order: done');
}

try {
  await main();
  console.log(`test-push-sender-native: ${checks} checks passed in ${((Date.now() - began) / 1000).toFixed(1)}s`);
  console.log('NOT PROVEN here (stand-ins for net and vault): real pg_net delivery, Vault permissions, cron timing, the API layer.');
} finally {
  for (const s of sessions) await s.close();
  // Only the database and roles this run created are removed.
  if (createdRoles.length) {
    await exec('postgres', `drop database if exists ${db} with (force);`);
    for (const r of createdRoles.reverse()) await exec('postgres', `drop role if exists ${r};`).catch(e => console.error(`cleanup: ${e.message.slice(0, 200)}`));
    assert.ok(!(await exec('postgres', `select string_agg(datname, ',') from pg_database where datname like 'journey_push_test_%';`)), 'no leftover test databases');
  }
  if (started) {
    const r = spawnSync(bin('pg_ctl'), ['stop', '-w', '-m', 'fast', '-D', dataDirectory], { stdio: 'ignore', windowsHide: true, env: childEnv });
    console.log(r.status === 0 ? 'server stopped (started by this script)' : `WARNING: pg_ctl stop exit ${r.status}`);
  }
}
