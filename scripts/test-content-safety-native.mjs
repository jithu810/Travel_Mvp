// Opt-in synthetic-only PostgreSQL 17 race tests for content_safety_v1. Target is pinned to the portable cluster in
// .local-tests (127.0.0.1 only). No environment files, hosted DSNs or pre-existing databases are touched: each run
// creates a NEW random-suffix database plus its own non-superuser installer role and drops both afterwards.
// The server is started only when it is not running, and stopped only if this script started it.
// A stale postmaster.pid is never removed here.
import assert from 'node:assert/strict';
import { randomBytes } from 'node:crypto';
import { spawn, spawnSync } from 'node:child_process';
import { existsSync } from 'node:fs';
import { readFile, readdir } from 'node:fs/promises';
import { fileURLToPath } from 'node:url';
import { join, resolve } from 'node:path';
import { fixtureSql, migrationDirectory } from './lib/offline-db.mjs';

if (process.argv.length !== 3 || process.argv[2] !== '--run-synthetic-fixtures') {
  throw new Error('Usage: node scripts/test-content-safety-native.mjs --run-synthetic-fixtures');
}
const root = fileURLToPath(new URL('../.local-tests/customize-stops-pg', import.meta.url));
const identity = JSON.parse(await readFile(join(root, 'cluster-identity.json'), 'utf8'));
const port = String(identity.port);
const admin = 'journey_test_admin';
const bin = name => join(root, 'pgsql/bin', `${name}.exe`);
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
async function session(db, user) {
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
  await s.ok("set statement_timeout='15s'");
  s.pid = Number(await s.ok('select pg_backend_pid()'));
  if (user !== null) await s.ok('set role authenticated');
  sessions.push(s);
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
const chatName = names.find(n => /^\d{14}_chat_v1\.sql$/.test(n));
const safetyName = names.find(n => /^\d{14}_content_safety_v1\.sql$/.test(n));
const uid = n => `91000000-0000-4000-8000-${String(n).padStart(12, '0')}`;
const jid = n => `92000000-0000-4000-8000-${String(n).padStart(12, '0')}`;
let checks = 0;
const eq = (a, b, m) => { assert.deepEqual(a, b, m); checks++; };
const ok = (v, m) => { assert.ok(v, m); checks++; };
const createdRoles = [];
const suffix = randomBytes(4).toString('hex');
const db = `journey_safety_test_${suffix}`;
const installer = `safety_installer_${suffix}`;
const began = Date.now();

async function install() {
  const existing = (await exec('postgres', "select string_agg(rolname, ',') from pg_roles;")).split(',');
  for (const r of ['chat_rpc', 'safety_rpc', 'connection_rpc']) assert.ok(!existing.includes(r), `no pre-existing ${r} in the cluster`);
  for (const r of ['anon', 'authenticated', 'service_role']) if (!existing.includes(r)) { await exec('postgres', `create role ${r} nologin;`); createdRoles.push(r); }
  createdRoles.push('chat_rpc', 'safety_rpc', 'connection_rpc', installer);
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
  let chatSql = await readFile(new URL(chatName, migrationDirectory), 'utf8');
  chatSql = chatSql.replace(/(create policy \w+ on realtime\.messages[^;]*;)/g, `reset role; $1 set role ${installer};`);
  await exec(db, `set role ${installer};\n${chatSql}`);
  await exec(db, `set role ${installer};\n${await readFile(new URL(safetyName, migrationDirectory), 'utf8')}`);
  checks++;
  console.log('installed chat_v1 + content_safety_v1 as a non-superuser installer');
  eq(await json(db, `select jsonb_build_object(
    'leftover', (select count(*) from pg_auth_members m where m.roleid in ('safety_rpc'::regrole,'connection_rpc'::regrole,'chat_rpc'::regrole) and (m.inherit_option or m.set_option)),
    'create', has_schema_privilege('safety_rpc','private','CREATE') or has_schema_privilege('connection_rpc','private','CREATE'),
    'owners', (select jsonb_object_agg(proname, pg_get_userbyid(proowner)) from pg_proc where proname in ('safety_report','safety_apply_block','connection_mutate','report_content')),
    'anon', has_function_privilege('anon','public.report_content(text,uuid,text,text)','execute'));`),
    { leftover: 0, create: false, owners: { safety_report: 'safety_rpc', safety_apply_block: installer, connection_mutate: 'connection_rpc', report_content: installer }, anon: false });
}

// Invariant over every block row: nothing that connects the two people survives.
const violations = () => json(db, `with b as (select distinct least(blocker_id,blocked_id) l, greatest(blocker_id,blocked_id) h from private.chat_blocks)
  select jsonb_build_object(
    'friendships', (select count(*) from b join private.connection_friendships f on (f.user_low,f.user_high)=(b.l,b.h)),
    'follows', (select count(*) from b join private.connection_follows f on f.enabled and least(f.follower_id,f.followed_id)=b.l and greatest(f.follower_id,f.followed_id)=b.h),
    'requests', (select count(*) from b join private.connection_requests r on r.status in ('pending','accepted') and least(r.sender_id,r.recipient_id)=b.l and greatest(r.sender_id,r.recipient_id)=b.h),
    'notifications', (select count(*) from b join private.connection_notifications n on least(n.recipient_id,n.actor_id)=b.l and greatest(n.recipient_id,n.actor_id)=b.h));`);
const clean = { friendships: 0, follows: 0, requests: 0, notifications: 0 };

let nextUser = 1000;
const newPairs = count => Array.from({ length: count }, () => [uid(nextUser++), uid(nextUser++)]);
const addUsers = ids => exec(db, `insert into auth.users(id) select unnest('{${ids.join(',')}}'::uuid[]);`);
const connectSql = (target, action, { request, revision, enabled, ids } = {}) =>
  `select public.mutate_profile_connection('${target}','${action}',${request ? `'${request}'` : 'null'},${revision ?? 'null'},${enabled ?? 'null'},${ids ? `'{${ids.join(',')}}'::uuid[]` : 'null'})`;
const blockSql = target => `select public.mutate_chat('block', null, '${target}')`;
const pendingRequest = (request, from, to) => exec(db, `insert into private.connection_requests(id,sender_id,recipient_id) values ('${request}','${from}','${to}');
  insert into private.connection_notifications(recipient_id,actor_id,request_id,kind) values ('${to}','${from}','${request}','friend_request');`);
let nextRequest = 1;
const requestId = () => `93000000-0000-4000-8000-${String(nextRequest++).padStart(12, '0')}`;

// Scenarios: blocker is pair[0]; `actor` runs the connection action against the other side.
const scenarios = {
  accept: async ([a, b]) => { const r = requestId(); await pendingRequest(r, a, b); return { actor: b, sql: connectSql(a, 'accept', { request: r, revision: 1 }) }; },
  'request by blocked': async ([a, b]) => ({ actor: b, sql: connectSql(a, 'request', { request: requestId() }) }),
  'request by blocker': async ([a, b]) => ({ actor: a, sql: connectSql(b, 'request', { request: requestId() }) }),
  'follow by blocked': async ([a, b]) => ({ actor: b, sql: connectSql(a, 'follow', { enabled: true, revision: 0 }) }),
  'follow by blocker': async ([a, b]) => ({ actor: a, sql: connectSql(b, 'follow', { enabled: true, revision: 0 }) }),
};

async function main() {
  await ensureServer();
  assert.equal(await exec('postgres', 'show listen_addresses;'), '127.0.0.1');
  assert.equal(resolve(await exec('postgres', 'show data_directory;')).toLowerCase(), dataDirectory.toLowerCase());
  await install();

  const monitor = await session(db, null);
  const [first, second] = [await session(db), await session(db)];
  const waitingOnLock = async pid => {
    for (let i = 0; i < 200; i++) {
      if (await monitor.ok(`select count(*) from pg_stat_activity where pid=${pid} and wait_event_type='Lock'`) === '1') return true;
      await new Promise(r => setTimeout(r, 10));
    }
    return false;
  };

  // Both statements are already queued behind an advisory-lock barrier, then released together (no client timers,
  // which are about 15 ms coarse on Windows). `swap` changes which session queues first. The block does more work than
  // the action before it reaches the pair lock, so one side can be held back by a server-side busy wait (microseconds).
  const spin = ms => `do $s$ declare t timestamptz := clock_timestamp() + interval '${ms.toFixed(3)} milliseconds'; begin while clock_timestamp() < t loop end loop; end $s$`;
  const race = async (sqlFirst, sqlSecond, swap, delayFirst = 0, delaySecond = 0) => {
    await monitor.ok('select pg_advisory_lock(4243)');
    const queue = (s, sql) => {
      const delay = s === first ? delayFirst : delaySecond;
      const gate = s.ok('select pg_advisory_lock_shared(4243)'), open = s.ok('select pg_advisory_unlock_shared(4243)');
      const held = delay > 0 ? s.ok(spin(delay)) : null, result = s.call(sql);
      return Promise.all([gate, open, held, result]).then(r => r[3]);
    };
    const jobs = swap ? [queue(second, sqlSecond), null] : [queue(first, sqlFirst), null];
    ok(await waitingOnLock(swap ? second.pid : first.pid), 'queued at the barrier');
    jobs[1] = swap ? queue(first, sqlFirst) : queue(second, sqlSecond);
    ok(await waitingOnLock(swap ? first.pid : second.pid), 'queued at the barrier');
    await monitor.ok('select pg_advisory_unlock(4243)');
    const [x, y] = await Promise.all(jobs);
    return swap ? [y, x] : [x, y];
  };

  // 1. Deterministic interleavings, both commit orders.
  for (const [label, prepare] of Object.entries(scenarios)) {
    for (const order of ['block first', 'action first']) {
      const [pair] = newPairs(1); await addUsers(pair);
      const { actor, sql } = await prepare(pair);
      await first.as(order === 'block first' ? pair[0] : actor); await second.as(order === 'block first' ? actor : pair[0]);
      await first.ok('begin');
      await first.ok(order === 'block first' ? blockSql(pair[1]) : sql);
      const later = second.call(order === 'block first' ? sql : blockSql(pair[1]));
      ok(await waitingOnLock(second.pid), `${label}, ${order}: the second transaction waits`);
      await first.ok('commit');
      eq((await later).state, '00000', `${label}, ${order}`); // a blocked write succeeds and stores nothing
      eq(await violations(), clean, `${label}, ${order}: invariant`);
    }
  }
  console.log('1. deterministic block vs accept/request/follow, both orders: done');

  // 2. Unforced races: both statements sent together, many fresh pairs.
  const TRIALS = 40;
  for (const [label, prepare] of Object.entries(scenarios)) {
    const pairs = newPairs(TRIALS); await addUsers(pairs.flat());
    const outcomes = {}, blockStates = {};
    for (let i = 0; i < pairs.length; i++) {
      const { actor, sql } = await prepare(pairs[i]);
      await first.as(pairs[i][0]); await second.as(actor);
      const [b, a] = await race(blockSql(pairs[i][1]), sql, i % 2 === 1, 0, (i % 10) * 0.6);
      outcomes[a.state] = (outcomes[a.state] ?? 0) + 1; blockStates[b.state] = (blockStates[b.state] ?? 0) + 1;
    }
    eq(blockStates, { '00000': TRIALS }, `${label}: every block succeeds`);
    eq(Object.keys(outcomes), ['00000'], `${label}: action is accepted-then-undone or stores nothing, never an error: ${JSON.stringify(outcomes)}`);
    console.log(`2. ${label}: ${TRIALS} races, action outcomes ${JSON.stringify(outcomes)}`);
  }
  eq(await violations(), clean, 'no friendship, follow, request or notification survives a block');

  // 2b. Both people block each other at once.
  { const pairs = newPairs(20); await addUsers(pairs.flat()); const states = new Set();
    for (const [a, b] of pairs) { await first.as(a); await second.as(b); for (const r of await Promise.all([first.call(blockSql(b)), second.call(blockSql(a))])) states.add(r.state); }
    eq([...states], ['00000'], 'mutual simultaneous block'); }

  // 3. Parallel reports. 12 sessions released together by an advisory-lock barrier.
  const [owner, ...reporters] = Array.from({ length: 30 }, (_, i) => uid(i + 1));
  await addUsers([owner, ...reporters]);
  await exec(db, `insert into public.journeys(id,user_id,title,duration_days,status,published_at)
    select ('92000000-0000-4000-8000-' || lpad(n::text,12,'0'))::uuid, '${owner}', 'synthetic', 1, 'published', now() from generate_series(1,48) n;`);
  const workers = [first, second];
  while (workers.length < 12) workers.push(await session(db));
  const reportSql = n => `select public.report_content('journey','${jid(n)}','spam')`;
  const released = async (actorFor, callsFor) => {
    for (let w = 0; w < workers.length; w++) await workers[w].as(actorFor(w));
    await monitor.ok('select pg_advisory_lock(4242)');
    const jobs = workers.map(async (s, w) => {
      const gate = s.ok('select pg_advisory_lock_shared(4242)').then(() => s.ok('select pg_advisory_unlock_shared(4242)'));
      await gate;
      const states = [];
      for (const sql of callsFor(w)) states.push((await s.call(sql)).state);
      return states;
    });
    for (const s of workers) ok(await waitingOnLock(s.pid), 'worker is at the barrier');
    await monitor.ok('select pg_advisory_unlock(4242)');
    return (await Promise.all(jobs)).flat();
  };
  const tally = states => states.reduce((m, s) => ({ ...m, [s]: (m[s] ?? 0) + 1 }), {});
  for (let round = 0; round < 3; round++) {
    const actor = reporters[round];
    eq(tally(await released(() => actor, w => [0, 1, 2, 3].map(k => reportSql(k * 12 + w + 1)))), { '00000': 10, '54000': 38 }, `round ${round}: exactly 10 of 48 parallel reports`);
    eq(await exec(db, `select count(*) from private.content_reports where reporter_id='${actor}' and created_at > clock_timestamp() - interval '1 hour';`), '10');
  }
  console.log('3. parallel reports: 3 rounds, exactly 10 rows per reporter');
  eq(tally(await released(() => reporters[3], () => [reportSql(1), reportSql(1)])), { '00000': 24 }, 'same target in parallel: all succeed');
  eq(await exec(db, `select count(*) from private.content_reports where reporter_id='${reporters[3]}';`), '1', 'and store one row');
  // Concurrent pruning of the same expired rows by different reporters.
  await exec(db, `insert into private.content_reports(reporter_id,kind,reason,created_at) select '${owner}','profile','spam', now() - interval '91 days' from generate_series(1,2000);`);
  eq(tally(await released(w => reporters[10 + w], w => [reportSql(w + 1)])), { '00000': 12 }, 'parallel prune: no errors');
  eq(await exec(db, `select count(*) from private.content_reports where created_at < now() - interval '90 days';`), '0');
  console.log('3b. duplicate and prune races: done');

  // 4a. Deterministic block vs read, both orders.
  for (const order of ['block first', 'read first']) {
    const [[a, b]] = newPairs(1); await addUsers([a, b]); const r = requestId(); await pendingRequest(r, b, a);
    const note = await monitor.ok(`select id from private.connection_notifications where recipient_id='${a}'`);
    const read = connectSql(b, 'read', { ids: [note] });
    await first.as(a); await second.as(a);
    await first.ok('begin'); await first.ok(order === 'block first' ? blockSql(b) : read);
    const later = second.call(order === 'block first' ? read : blockSql(b));
    ok(await waitingOnLock(second.pid), `${order}: the second transaction waits`);
    await first.ok('commit');
    eq((await later).state, '00000', `${order}: both succeed`);
    eq(await violations(), clean, order);
  }

  // 4. Block vs notification read. Each recipient gets many pair notifications so the multi-row update and the
  // trigger's multi-row delete overlap; ids are random, so index scan orders differ.
  const READ_TRIALS = 100, PER_SIDE = 25;
  const pairs = newPairs(READ_TRIALS); await addUsers(pairs.flat());
  const values = pairs.map(([a, b]) => `('${a}'::uuid,'${b}'::uuid)`).join(',');
  await exec(db, `with p(a,b) as (values ${values}), d as (select a s, b r from p union all select b, a from p),
      q as (insert into private.connection_requests(id,sender_id,recipient_id,status)
        select gen_random_uuid(), d.s, d.r, 'declined' from d, generate_series(1,${PER_SIDE}) order by random() returning id, sender_id, recipient_id)
    insert into private.connection_notifications(recipient_id,actor_id,request_id,kind,created_at)
      select recipient_id, sender_id, id, 'friend_request', now() - random() * interval '10 days' from q order by random();
    analyze private.connection_notifications; analyze private.connection_requests;`);
  const tallies = { reader: {}, block: {} };
  let trials = 0, deadlockRuns = 0;
  const readStart = Date.now();
  for (let i = 0; i < pairs.length && Date.now() - readStart < 20000; i++, trials++) {
    const [a, b] = pairs[i];
    // Alternate: the blocker reads on a second device / the blocked person reads.
    const reader = i % 2 ? a : b, peer = reader === a ? b : a;
    const ids = (await monitor.ok(`select string_agg(id::text, ',') from (select id from private.connection_notifications where recipient_id='${reader}' order by random()) x`)).split(',');
    await first.as(a); await second.as(reader);
    const [block, read] = await race(blockSql(b), connectSql(peer, 'read', { ids }), i % 4 < 2, i % 3 === 0 ? (i % 7) * 0.3 : 0, i % 3 === 1 ? (i % 11) * 0.5 : 0);
    tallies.block[block.state] = (tallies.block[block.state] ?? 0) + 1;
    tallies.reader[read.state] = (tallies.reader[read.state] ?? 0) + 1;
    if (block.state === '40P01' || read.state === '40P01') deadlockRuns++;
    // A block chosen as deadlock victim must leave nothing half-done.
    if (block.state !== '00000') {
      eq(await monitor.ok(`select (select count(*) from private.chat_blocks where blocker_id='${a}') || ':' || (select count(*) from private.connection_notifications where recipient_id in ('${a}','${b}'))`), `0:${PER_SIDE * 2}`, 'failed block rolled back completely');
    }
  }
  console.log(`4. block vs read: ${trials} races, deadlocks in ${deadlockRuns}; block states ${JSON.stringify(tallies.block)}; read states ${JSON.stringify(tallies.reader)}`);
  eq(Object.keys(tallies.block).filter(s => !['00000', '40P01'].includes(s)), [], 'block states');
  eq(Object.keys(tallies.reader).filter(s => !['00000', '42501', '40P01'].includes(s)), [], 'read states');
  eq(await violations(), clean, 'data stays consistent after block/read races');
}

try {
  await main();
  console.log(`test-content-safety-native: ${checks} checks passed in ${((Date.now() - began) / 1000).toFixed(1)}s`);
} finally {
  for (const s of sessions) await s.close();
  // Only the database and roles this run created are removed.
  if (createdRoles.length) {
    await exec('postgres', `drop database if exists ${db} with (force);`);
    for (const r of createdRoles.reverse()) await exec('postgres', `drop role if exists ${r};`).catch(e => console.error(`cleanup: ${e.message.slice(0, 200)}`));
    assert.ok(!(await exec('postgres', `select string_agg(datname, ',') from pg_database where datname like 'journey_safety_test_%';`)), 'no leftover test databases');
  }
  if (started) {
    const r = spawnSync(bin('pg_ctl'), ['stop', '-w', '-m', 'fast', '-D', dataDirectory], { stdio: 'ignore', windowsHide: true, env: childEnv });
    console.log(r.status === 0 ? 'server stopped (started by this script)' : `WARNING: pg_ctl stop exit ${r.status}`);
  }
}
