// Opt-in synthetic-only PostgreSQL 17 two-session tests for app_notifications_v1. Target is pinned to the portable
// cluster in .local-tests (127.0.0.1 only). No environment files, hosted DSNs or pre-existing databases are touched:
// each run creates a NEW random-suffix database plus its own non-superuser installer role and drops both afterwards.
// The server is started only when it is not running, and stopped only if this script started it.
// A stale postmaster.pid is never removed here. Do not run next to test-content-safety-native (same role names).
import assert from 'node:assert/strict';
import { randomBytes } from 'node:crypto';
import { spawn, spawnSync } from 'node:child_process';
import { existsSync } from 'node:fs';
import { readFile, readdir } from 'node:fs/promises';
import { fileURLToPath } from 'node:url';
import { join, resolve } from 'node:path';
import { fixtureSql, migrationDirectory } from './lib/offline-db.mjs';

if (process.argv.length !== 3 || process.argv[2] !== '--run-synthetic-fixtures') {
  throw new Error('Usage: node scripts/test-app-notifications-native.mjs --run-synthetic-fixtures');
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
const chatName = find('chat_v1'), safetyName = find('content_safety_v1'), name = find('app_notifications_v1');
const runbook = await readFile(new URL('../docs/app-notifications.md', import.meta.url), 'utf8');
const uid = n => `a9000000-0000-4000-8000-${String(n).padStart(12, '0')}`;
const token = tag => `ExponentPushToken[synthetic-${tag}]`;
let checks = 0;
const eq = (a, b, m) => { assert.deepEqual(a, b, m); checks++; };
const ok = (v, m) => { assert.ok(v, m); checks++; };
const createdRoles = [];
const suffix = randomBytes(4).toString('hex');
const db = `journey_notify_test_${suffix}`;
const installer = `notify_installer_${suffix}`;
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
  alter default privileges for role ${installer} in schema public, private grant all on tables to anon, authenticated, service_role;
  alter default privileges for role ${installer} in schema public, private grant all on functions to anon, authenticated, service_role;
  alter default privileges for role ${installer} in schema public, private grant all on sequences to anon, authenticated, service_role;`);
  const chatSql = (await migrationFile(chatName)).replace(/(create policy \w+ on realtime\.messages[^;]*;)/g, `reset role; $1 set role ${installer};`);
  await asInstaller(chatSql);
  await asInstaller(await migrationFile(safetyName));
  await asInstaller(await migrationFile(name));
  checks++;
  console.log('installed app_notifications_v1 as a non-superuser installer');
}

const state = () => json(db, `select jsonb_build_object(
  'leftover', (select count(*) from pg_auth_members m where m.roleid in ('push_rpc'::regrole,'connection_rpc'::regrole) and (m.inherit_option or m.set_option)),
  'create', has_schema_privilege('push_rpc','private','CREATE') or has_schema_privilege('connection_rpc','private','CREATE'),
  'owners', (select jsonb_object_agg(proname, pg_get_userbyid(proowner)) from pg_proc
    where proname in ('notification_list','push_device_register','welcome_new_profile','send_announcement')),
  'anon', has_function_privilege('anon','public.list_notifications(text,integer)','execute'));`);
const expectedState = () => ({ leftover: 0, create: false, anon: false,
  owners: { notification_list: 'connection_rpc', push_device_register: 'push_rpc', welcome_new_profile: installer, send_announcement: installer } });

const addUsers = ids => exec(db, `insert into auth.users(id) select unnest('{${ids.join(',')}}'::uuid[]);`);
const sendSql = (key, audience) => `select private.send_announcement('${key}','Synthetic title','Synthetic body','/app-update','${audience}',false)`;
const n = async from => Number(await exec(db, `select count(*) from ${from};`));

async function main() {
  await ensureServer();
  assert.equal(await exec('postgres', 'show listen_addresses;'), '127.0.0.1');
  assert.equal(resolve(await exec('postgres', 'show data_directory;')).toLowerCase(), dataDirectory.toLowerCase());
  await install();
  eq(await state(), expectedState());

  const monitor = await session(db);
  const waitingOnLock = async pid => {
    for (let i = 0; i < 200; i++) {
      if (await monitor.ok(`select count(*) from pg_stat_activity where pid=${pid} and wait_event_type='Lock'`) === '1') return true;
      await new Promise(r => setTimeout(r, 10));
    }
    return false;
  };

  // 1. Sign-up while app_notifications is locked: it succeeds after the short wait, without a welcome.
  const holder = await session(db);
  await holder.ok('begin'); await holder.ok('lock table private.app_notifications in access exclusive mode');
  const blocked = uid(1);
  const before = Date.now();
  const signUp = await run(db, `insert into auth.users(id) values ('${blocked}');`);
  const waited = Date.now() - before;
  await holder.ok('commit');
  eq(signUp.code, 0, 'sign-up succeeds');
  ok(waited >= 500 && waited < 10000, `waited for the lock, then gave up (${waited} ms)`);
  ok(/welcome notification skipped \(SQLSTATE 55P03\)/.test(signUp.err), 'warning names the SQLSTATE');
  ok(!signUp.err.includes(blocked), 'warning has no id');
  eq([await n(`public.profiles where id='${blocked}'`), await n(`private.app_notifications where recipient_id='${blocked}'`)], [1, 0]);
  console.log('1. sign-up with a locked table: done');

  // 2. The same key sent twice at once.
  const people = Array.from({ length: 20 }, (_, i) => uid(100 + i));
  await addUsers(people);
  await exec(db, `insert into private.announcement_test_recipient(user_id) values ('${people[0]}');`);
  const [first, second] = [await session(db, installer), await session(db, installer)];
  for (const audience of ['test', 'all']) {
    const total = audience === 'test' ? 1 : await n('public.profiles');
    await first.ok('begin');
    const sent = JSON.parse(await first.ok(sendSql('twice-1', audience)));
    const later = second.call(sendSql('twice-1', audience));
    ok(await waitingOnLock(second.pid), `${audience}: the second send waits`);
    await first.ok('commit');
    const result = await later;
    eq(result.state, '00000', audience);
    const repeat = JSON.parse(result.out);
    eq([sent.alreadySent, sent.recipients, repeat.alreadySent, repeat.recipients], [false, total, true, total], audience);
    eq(await n(`private.app_notifications a join private.announcements s on s.id=a.announcement_id where s.send_key='twice-1' and s.audience='${audience}'`), total);
  }
  console.log('2. same key twice at once: done');

  // 3. An account deleted while a broadcast runs, both orders.
  const deleter = await session(db);
  await first.ok(sendSql('delete-1', 'test'));
  await first.ok(sendSql('delete-2', 'test'));
  {
    const total = await n('public.profiles');
    await deleter.ok('begin'); await deleter.ok(`delete from auth.users where id='${people[1]}'`);
    const sending = first.call(sendSql('delete-1', 'all'));
    ok(await waitingOnLock(first.pid), 'the broadcast waits for the deletion');
    await deleter.ok('commit');
    const result = await sending;
    eq(result.state, '00000', 'no foreign key error');
    eq(JSON.parse(result.out).recipients, total - 1, 'the deleted account is skipped');
  }
  {
    const total = await n('public.profiles');
    await first.ok('begin');
    eq(JSON.parse(await first.ok(sendSql('delete-2', 'all'))).recipients, total);
    const deleting = deleter.call(`delete from auth.users where id='${people[2]}'`);
    ok(await waitingOnLock(deleter.pid), 'the deletion waits for the broadcast');
    await first.ok('commit');
    eq((await deleting).state, '00000');
    eq([await n('public.profiles'), await n(`private.app_notifications where recipient_id='${people[2]}'`)], [total - 1, 0]);
  }
  console.log('3. deletion during a broadcast: done');

  // 4. Two accounts claiming one token, and two registrations at the device limit.
  const [a, b] = [people[3], people[4]];
  const [one, two] = [await session(db, 'authenticated'), await session(db, 'authenticated')];
  const register = t => `select public.register_push_device('${t}','android')`;
  await one.as(a); await two.as(b);
  await one.ok('begin'); await one.ok(register(token('shared')));
  const claim = two.call(register(token('shared')));
  ok(await waitingOnLock(two.pid), 'the second claim waits');
  await one.ok('commit');
  eq((await claim).state, '00000', 'no unique violation');
  eq(await exec(db, `select string_agg(user_id::text, ',') from private.push_devices where token='${token('shared')}';`), b, 'one row, the later account');
  await two.as(a);
  for (let i = 0; i < 10; i++) await one.ok(register(token(`limit-${i}`)));
  await one.ok('begin'); await one.ok(register(token('limit-first')));
  const eleventh = two.call(register(token('limit-second')));
  ok(await waitingOnLock(two.pid), 'same account registrations take turns');
  await one.ok('commit');
  eq((await eleventh).state, '00000');
  eq(await n(`private.push_devices where user_id='${a}'`), 10, 'never more than 10');
  console.log('4. token and device limit races: done');

  // 5. The documented rollback and a re-apply work for a non-superuser owner.
  for (const s of sessions.splice(0)) await s.close();
  const rollback = /```sql\r?\n([\s\S]*?)```/.exec(runbook.split(/^## 8\. /m)[1])[1];
  await asInstaller(rollback);
  eq(await json(db, `select jsonb_build_object('role', exists (select 1 from pg_roles where rolname='push_rpc'),
    'table', to_regclass('private.app_notifications') is not null, 'fn', to_regprocedure('private.push_uid()') is not null,
    'member', (select count(*) from pg_auth_members m where m.roleid='connection_rpc'::regrole and (m.inherit_option or m.set_option)));`),
    { role: false, table: false, fn: false, member: 0 });
  await addUsers([uid(200)]);
  await asInstaller(await migrationFile(name));
  eq(await state(), expectedState(), 'applied again');
  await addUsers([uid(201)]);
  eq(await n('private.app_notifications'), 1);
  console.log('5. rollback and re-apply: done');
}

try {
  await main();
  console.log(`test-app-notifications-native: ${checks} checks passed in ${((Date.now() - began) / 1000).toFixed(1)}s`);
} finally {
  for (const s of sessions) await s.close();
  // Only the database and roles this run created are removed.
  if (createdRoles.length) {
    await exec('postgres', `drop database if exists ${db} with (force);`);
    for (const r of createdRoles.reverse()) await exec('postgres', `drop role if exists ${r};`).catch(e => console.error(`cleanup: ${e.message.slice(0, 200)}`));
    assert.ok(!(await exec('postgres', `select string_agg(datname, ',') from pg_database where datname like 'journey_notify_test_%';`)), 'no leftover test databases');
  }
  if (started) {
    const r = spawnSync(bin('pg_ctl'), ['stop', '-w', '-m', 'fast', '-D', dataDirectory], { stdio: 'ignore', windowsHide: true, env: childEnv });
    console.log(r.status === 0 ? 'server stopped (started by this script)' : `WARNING: pg_ctl stop exit ${r.status}`);
  }
}
