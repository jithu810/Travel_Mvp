// LOCAL ONLY: in-memory PGlite (scripts/lib/offline-db.mjs) with synthetic people. No hosted DSNs, credentials or environment files.
// Covers 20261231032722_app_notifications_v1 (guard, untouched baseline, catalog/ACL, welcome, inbox, mark read, devices,
// announcements, deletion) and executes every SQL block of docs/app-notifications.md, including the rollback.
// Also covers personal_announcements_v1 ({name}, preview, journey links) with section 9 of the same runbook.
import assert from 'node:assert/strict';
import { readFile, readdir } from 'node:fs/promises';
import { offlineDb, migrations, migrationDirectory } from './lib/offline-db.mjs';

const name = (await readdir(migrationDirectory)).find(n => /^\d{14}_app_notifications_v1\.sql$/.test(n));
assert.ok(name && name > '20261229101738', 'app_notifications_v1 is ordered after the existing migrations');
const sql = await readFile(new URL(name, migrationDirectory), 'utf8');
const runbook = await readFile(new URL('../docs/app-notifications.md', import.meta.url), 'utf8');

const uid = n => `a1000000-0000-4000-8000-${String(n).padStart(12, '0')}`;
const rid = n => `a3000000-0000-4000-8000-${String(n).padStart(12, '0')}`;
const nid = n => `a4000000-0000-4000-8000-${String(n).padStart(12, '0')}`;
const SENTINEL = 'SENTINELtoken9c41e7';
const token = (tag, prefix = 'ExponentPushToken') => `${prefix}[${SENTINEL}${tag}]`;
let checks = 0;
const eq = (a, b, m) => { assert.deepEqual(a, b, m); checks++; };
const ok = (v, m) => { assert.ok(v, m); checks++; };
const reject = async (p, code, message, m) => {
  await assert.rejects(p, e => {
    assert.equal(e.code, code, `${m ?? message}: ${e.message}`);
    if (message) assert.equal(e.message, message, m);
    assert.ok(![e.message, e.detail, e.hint, e.where].join(' ').includes(SENTINEL), 'error never carries the token or text');
    return true;
  }, m);
  checks++;
};

// Everything in public/private plus roles and memberships, one line per object, so before/after can be compared.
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
const supabaseDefaults = `alter default privileges in schema public, private grant all on tables to anon, authenticated, service_role;
  alter default privileges in schema public, private grant all on functions to anon, authenticated, service_role;
  alter default privileges in schema public, private grant all on sequences to anon, authenticated, service_role;`;
async function baseline() {
  const db = await offlineDb();
  await migrations(db, n => n < name);
  await db.exec(supabaseDefaults); // so the grant-stripping loops are really exercised
  return db;
}

const db = await baseline();
const q = async (text, args = []) => (await db.query(text, args)).rows;
const one = async (text, args = []) => (await q(text, args))[0];
const count = async (from, args = []) => (await one(`select count(*)::int n from ${from}`, args)).n;
const admin = () => db.exec('reset role');
const as = async (role, user = '') => {
  await db.exec('reset role');
  await db.query("select set_config('request.jwt.claim.sub',$1,false)", [user]);
  await db.exec(`set role ${role}`);
};
const user = id => as('authenticated', id);
const root = async (text, args = []) => { await admin(); return q(text, args); };
const call = async (text, args = []) => (await one(`select ${text} r`, args)).r;
const list = (cursor = null, limit = 20) => call('public.list_notifications($1,$2)', [cursor, limit]);
const unread = async () => (await call('public.get_unread_notifications()')).unreadCount;
const mark = ids => call('public.mark_notifications_read($1)', [ids]);
const register = (t, platform = 'android') => call('public.register_push_device($1,$2)', [t, platform]);
const unregister = t => call('public.unregister_push_device($1)', [t]);
const connect = (target, action, o = {}) => call('public.mutate_profile_connection($1,$2,$3,$4,$5,$6)',
  [target, action, o.request ?? null, o.revision ?? null, o.enabled ?? null, o.ids ?? null]);
const send = async (o = {}) => {
  await admin();
  const a = { key: 'update-1', title: 'Update released', body: 'A new version is ready.', link: '/app-update', audience: 'test', dry: false, ...o };
  return call('private.send_announcement($1,$2,$3,$4,$5,$6)', [a.key, a.title, a.body, a.link, a.audience, a.dry]);
};
const signUp = async (id, options) => { await admin(); await db.exec(`insert into auth.users(id) values ('${id}')`, options); };

try {
  // Existing people and buddy data from before the migration.
  const [OA, OB, OC] = [uid(1), uid(2), uid(3)];
  for (const id of [OA, OB, OC]) await signUp(id);
  await user(OB); await connect(OA, 'request', { request: rid(1) });
  await user(OC); await connect(OA, 'request', { request: rid(2) });
  const oldRpc = async () => {
    await user(OA);
    return { inbox: await call("public.list_profile_connections('inbox')"), summary: await call('public.get_profile_connections($1)', [OB]) };
  };
  const oldBefore = await oldRpc();
  await admin();
  const before = await catalog(db);

  // 1. A failed guard leaves nothing behind.
  const uidDefinition = (await one(`select pg_get_functiondef('private.connection_uid()'::regprocedure) d`)).d;
  const guardAbort = async (label, mutate, restore, message) => {
    await admin(); await db.exec(mutate);
    const start = await catalog(db);
    await assert.rejects(db.exec(sql), e => { assert.equal(e.message, message, label); return true; });
    await db.exec('rollback');
    eq(await catalog(db), start, `${label}: nothing created`);
    await db.exec(restore);
  };
  const uidDiffers = 'connection_uid differs from reviewed baseline';
  const taken = 'app notification objects already exist';
  await guardAbort('uid open to authenticated', 'grant execute on function private.connection_uid() to authenticated', 'revoke execute on function private.connection_uid() from authenticated', uidDiffers);
  await guardAbort('uid body', `create or replace function private.connection_uid() returns uuid language sql stable security definer set search_path='' as $$ select null::uuid $$`, uidDefinition, uidDiffers);
  await guardAbort('uid invoker', 'alter function private.connection_uid() security invoker', 'alter function private.connection_uid() security definer', uidDiffers);
  await guardAbort('role inherits', 'alter role connection_rpc inherit', 'alter role connection_rpc noinherit', 'connection_rpc differs from reviewed baseline');
  await guardAbort('role taken', 'create role push_rpc', 'drop role push_rpc', taken);
  await guardAbort('table taken', 'create table private.push_devices(x int)', 'drop table private.push_devices', taken);
  await guardAbort('rpc taken', 'create function public.register_push_device() returns int language sql as $$ select 1 $$', 'drop function public.register_push_device()', taken);
  eq(await catalog(db), before, 'guard variants restored the baseline');

  await db.exec(sql); checks++;
  await assert.rejects(db.exec(sql), e => e.message === taken); await db.exec('rollback'); checks++;

  // 2. Additive only: every earlier object, grant, policy and membership line is still there unchanged.
  const after = await catalog(db);
  const changed = before.filter(line => !after.includes(line));
  eq(changed.filter(l => !l.startsWith('schema private ')), [], 'existing functions, tables, policies and triggers untouched');
  ok(changed.length <= 1, 'only the private schema ACL gains the push_rpc entry');
  eq(await oldRpc(), oldBefore, 'old RPC output unchanged');
  await admin(); eq(await count('private.app_notifications'), 0, 'existing users get no welcome');

  // 3. Owners, ACL, search_path, roles.
  const me = (await one('select current_user u')).u;
  const expected = { // name -> [owner, definer, volatility, grantees]
    notification_list: ['connection_rpc', true, 's', ['authenticated']], notification_unread: ['connection_rpc', true, 's', ['authenticated']],
    notification_mark_read: ['connection_rpc', true, 'v', ['authenticated']], push_device_register: ['push_rpc', true, 'v', ['authenticated']],
    push_device_unregister: ['push_rpc', true, 'v', ['authenticated']], push_uid: [me, true, 's', ['push_rpc']],
    welcome_new_profile: [me, true, 'v', []], send_announcement: [me, false, 'v', []],
    list_notifications: [me, false, 's', ['authenticated']], get_unread_notifications: [me, false, 's', ['authenticated']],
    mark_notifications_read: [me, false, 'v', ['authenticated']], register_push_device: [me, false, 'v', ['authenticated']],
    unregister_push_device: [me, false, 'v', ['authenticated']] };
  const functions = await q(`select p.proname, pg_get_userbyid(p.proowner) owner, p.prosecdef def, p.provolatile v, p.proconfig config,
      (select coalesce(array_agg(case when a.grantee=0 then 'PUBLIC' else pg_get_userbyid(a.grantee)::text end order by 1), '{}')
        from aclexplode(coalesce(p.proacl, acldefault('f', p.proowner))) a where a.grantee<>p.proowner) grantees
    from pg_proc p where p.proname = any($1::text[])`, [Object.keys(expected)]);
  eq(functions.length, 13);
  for (const f of functions) {
    ok(f.config?.includes('search_path=""'), `${f.proname} pins search_path`);
    eq([f.owner, f.def, f.v, f.grantees], expected[f.proname], f.proname);
  }
  for (const f of ['notification_mark_read', 'push_device_register', 'push_device_unregister'])
    ok(functions.find(x => x.proname === f).config.includes('lock_timeout=5s'), `${f} lock_timeout`);
  ok(functions.find(x => x.proname === 'welcome_new_profile').config.includes('lock_timeout=500ms'));
  eq(await one(`select rolcanlogin,rolsuper,rolinherit,rolcreatedb,rolcreaterole,rolbypassrls from pg_roles where rolname='push_rpc'`),
    { rolcanlogin: false, rolsuper: false, rolinherit: false, rolcreatedb: false, rolcreaterole: false, rolbypassrls: false });
  for (const role of ['push_rpc', 'connection_rpc']) {
    eq(await count(`pg_auth_members where (roleid=$1::regrole or member=$1::regrole) and (inherit_option or set_option)`, [role]), 0, `${role}: no membership left`);
    eq(await one(`select has_schema_privilege($1,'private','CREATE') c, has_schema_privilege($1,'public','CREATE') p`, [role]), { c: false, p: false }, `${role}: no CREATE`);
  }
  const tables = ['announcements', 'app_notifications', 'push_devices', 'announcement_test_recipient'];
  const privileges = 'SELECT,INSERT,UPDATE,DELETE,TRUNCATE,REFERENCES,TRIGGER';
  for (const t of tables) eq(await one(`select relrowsecurity rls, has_table_privilege('anon',oid,'${privileges}') anon, has_table_privilege('authenticated',oid,'${privileges}') au,
    has_table_privilege('service_role',oid,'${privileges}') sr from pg_class where oid='private.${t}'::regclass`), { rls: true, anon: false, au: false, sr: false }, `${t} closed to clients`);
  eq(await one(`select has_column_privilege('connection_rpc','private.app_notifications','read_at','UPDATE') r,
    has_column_privilege('connection_rpc','private.app_notifications','title','UPDATE') t,
    has_table_privilege('connection_rpc','private.app_notifications','INSERT,DELETE') w,
    has_column_privilege('push_rpc','private.push_devices','token','UPDATE') tk,
    has_table_privilege('push_rpc','private.app_notifications','SELECT') n,
    has_table_privilege('connection_rpc','private.push_devices','SELECT') d`), { r: true, t: false, w: false, tk: false, n: false, d: false }, 'narrow grants');

  // 4. Welcome: one profile and one welcome per sign-up.
  const A = uid(10);
  await signUp(A);
  eq(await count('public.profiles where id=$1', [A]), 1);
  eq(await q('select kind, announcement_id, title, body, link, read_at from private.app_notifications where recipient_id=$1', [A]),
    [{ kind: 'welcome', announcement_id: null, title: 'Welcome to Journey Buddy', body: 'Explore journeys, save the ones you like and share your own.', link: '/discover', read_at: null }]);
  eq(await count('private.app_notifications'), 1, 'only the new account');
  // Delete and re-create the profile (profiles policies allow it): still exactly one welcome.
  await user(A); await q('delete from public.profiles where id=$1', [A]);
  await q(`insert into public.profiles(id) values ($1)`, [A]);
  await admin(); eq(await count(`private.app_notifications where recipient_id=$1 and kind='welcome'`, [A]), 1, 're-insert gives one welcome');
  // A failing welcome never blocks sign-up, and the warning carries only the SQLSTATE.
  const F = uid(11);
  await db.exec(`create function private.test_fail() returns trigger language plpgsql as $$ begin raise exception 'boom %', new.recipient_id; end $$;
    create trigger test_fail before insert on private.app_notifications for each row execute function private.test_fail();`);
  const notices = [];
  await signUp(F, { onNotice: n => notices.push(n) });
  eq(notices.map(n => [n.severity, n.message]), [['WARNING', 'welcome notification skipped (SQLSTATE P0001)']]);
  ok(!JSON.stringify(notices).includes(F), 'warning has no id');
  eq([await count('public.profiles where id=$1', [F]), await count('private.app_notifications where recipient_id=$1', [F])], [1, 0]);
  await db.exec('drop trigger test_fail on private.app_notifications; drop function private.test_fail();');

  // 5. Who may call what.
  const rpcs = [() => list(), unread, () => mark([nid(1)]), () => register(token('x')), () => unregister(token('x'))];
  for (const role of ['anon', 'service_role']) { await as(role, A); for (const rpc of rpcs) await reject(rpc(), '42501', undefined, `${role} refused`); }
  await user(''); for (const rpc of rpcs) await reject(rpc(), '28000', 'Sign in required', 'no subject');
  await user(uid(999)); for (const rpc of rpcs) await reject(rpc(), '28000', 'Sign in required', 'no profile');
  for (const role of ['anon', 'authenticated', 'service_role']) {
    await as(role, A);
    for (const t of tables) for (const text of [`select * from private.${t}`, `delete from private.${t}`]) await reject(q(text), '42501', undefined, `${role}: ${text}`);
    await reject(q('select private.push_uid()'), '42501');
    await reject(q(`select private.send_announcement('abc','t','b',null,'all',false)`), '42501', undefined, `${role} cannot broadcast`);
    await reject(q('select private.welcome_new_profile()'), '42501');
  }
  for (const role of ['connection_rpc', 'push_rpc']) { await as(role, A); await reject(q(`select private.send_announcement('abc','t','b',null,'all',false)`), '42501', undefined, `${role} cannot broadcast`); }
  // The row policy itself, not only the filters inside the functions, must hide rows when nobody is signed in.
  await admin(); ok(await count('private.app_notifications') > 0, 'rows exist for the policy check');
  await as('connection_rpc'); eq(await count('private.app_notifications'), 0, 'select policy hides every row without a subject');
  await admin();

  // 6. Mixed list: shapes, order, equal timestamps, paging.
  const [B, C] = [uid(12), uid(13)];
  await signUp(B); await signUp(C);
  await root(`update public.profiles set username='syn_b', display_name='  Synthetic B ' where id=$1`, [B]);
  await root(`update public.profiles set username='syn_c', display_name='  ' where id=$1`, [C]);
  await user(B); await connect(A, 'request', { request: rid(10) });
  await user(C); await connect(A, 'request', { request: rid(11) });
  await user(A);
  let page = await list();
  eq(page.nextCursor, null);
  eq(page.items.map(i => i.kind), ['friend_request', 'friend_request', 'welcome'], 'newest first across both tables');
  const keys = ['body', 'createdAt', 'id', 'kind', 'link', 'person', 'readAt', 'requestId', 'revision', 'status', 'title'];
  for (const item of page.items) eq(Object.keys(item).sort(), keys);
  const [fromC, fromB, welcome] = page.items;
  eq(fromB.person, { id: B, username: 'syn_b', displayName: 'Synthetic B', avatar: null });
  eq(fromC.person, { id: C, username: 'syn_c', displayName: 'syn_c', avatar: null });
  eq([fromB.requestId, fromB.revision, fromB.status, fromB.title, fromB.body, fromB.link, fromB.readAt], [rid(10), 1, 'pending', null, null, null, null]);
  eq([welcome.person, welcome.requestId, welcome.revision, welcome.status, welcome.title, welcome.link], [null, null, null, null, 'Welcome to Journey Buddy', '/discover']);
  eq(fromB, { ...fromB, ...(await call("public.list_profile_connections('inbox')")).items.find(i => i.id === fromB.id) }, 'same buddy fields as the old inbox');
  eq(await unread(), 3);
  eq((await call('public.get_profile_connections($1)', [B])).unreadCount, 2, 'old count stays buddy-only');

  // Rows in both tables that share one timestamp, plus a spread of older ones.
  await admin();
  for (let i = 0; i < 60; i++) {
    const at = i < 8 ? "'2026-01-02T00:00:00.000001Z'" : `'2026-01-01T00:00:00Z'::timestamptz - interval '${i} seconds'`;
    if (i % 2) {
      await q(`insert into private.connection_requests(id,sender_id,recipient_id,status) values ($1,$2,$3,'declined')`, [rid(100 + i), B, A]);
      await q(`insert into private.connection_notifications(id,recipient_id,actor_id,request_id,kind,created_at) values ($1,$2,$3,$4,'friend_request',${at})`, [nid(i), A, B, rid(100 + i)]);
    } else {
      await q(`insert into private.announcements(send_key,audience,title,body) values ($1,'test','t','b')`, [`seed-${i}`]);
      await q(`insert into private.app_notifications(id,recipient_id,kind,announcement_id,title,body,created_at)
        select $1,$2,'announcement',id,'t','b',${at} from private.announcements where send_key=$3`, [nid(i), A, `seed-${i}`]);
    }
  }
  const order = (await q(`select id from (select id, created_at from private.connection_notifications where recipient_id=$1
    union all select id, created_at from private.app_notifications where recipient_id=$1) x order by created_at desc, id desc`, [A])).map(r => r.id);
  eq(order.length, 63);
  await user(A);
  const walk = async (limit, cursor = null) => {
    const ids = [];
    do { const p = await list(cursor, limit); ok(p.items.length <= limit); ids.push(...p.items.map(i => i.id)); cursor = p.nextCursor; } while (cursor);
    return ids;
  };
  for (const limit of [1, 2, 3, 7, 50]) eq(await walk(limit), order, `no gaps or duplicates at limit ${limit}`);
  eq((await list(null, 0)).items.length, 1); eq((await list(null, -5)).items.length, 1);
  eq((await list(null, null)).items.length, 20); eq((await list(null, 51)).items.length, 50);
  eq((await call('public.list_notifications()')).items.length, 20, 'defaults');
  eq((await list(null, 63)).items.length, 50, 'clamped');
  // A new item between two pages neither shifts nor repeats the rest.
  const first = await list(null, 5);
  await send({ key: 'seed-0', title: 't', body: 'b', link: null, audience: 'all', dry: true });
  await root(`insert into private.announcements(send_key,audience,title,body) values ('later-1','test','t','b')`);
  await q(`insert into private.app_notifications(id,recipient_id,kind,announcement_id,title,body) select $1,$2,'announcement',id,'t','b' from private.announcements where send_key='later-1'`, [nid(500), A]);
  await user(A);
  eq([...first.items.map(i => i.id), ...await walk(5, first.nextCursor)], order);
  eq((await list(null, 1)).items[0].id, nid(500));
  for (const bad of ['', 'x', '{}', '[]', 'null', '{"time":"x","id":"y"}', `{"time":"2026-01-01T00:00:00Z"}`, `{"id":"${nid(1)}"}`, ' '.repeat(513)])
    await reject(list(bad), '22023', 'Invalid cursor', JSON.stringify(bad));
  await user(B); eq((await list()).items.map(i => i.kind), ['welcome'], 'only own rows');

  // 7. Mark read.
  await admin(); await q('delete from private.app_notifications where id=$1', [nid(500)]);
  const foreignId = (await one('select id from private.app_notifications where recipient_id=$1', [B])).id;
  await user(A);
  const start = await unread();
  eq(start, 63);
  for (const bad of [null, [], [null], [welcome.id, null], Array.from({ length: 51 }, (_, i) => nid(700 + i))])
    await reject(mark(bad), '22023', 'Invalid notifications', JSON.stringify(bad)?.slice(0, 60));
  let marked = await mark([welcome.id, fromB.id, foreignId, nid(999)]);
  eq(marked, { unreadCount: start - 2, readIds: [welcome.id, fromB.id].sort() }, 'mixed own, foreign and missing');
  eq(await mark([foreignId]), { unreadCount: start - 2, readIds: [] }, 'foreign');
  eq(await mark([nid(999)]), { unreadCount: start - 2, readIds: [] }, 'missing answers the same way');
  const readAt = () => root(`select read_at::text r from private.app_notifications where id=$1 union all select read_at::text from private.connection_notifications where id=$2`, [welcome.id, fromB.id]);
  const firstRead = await readAt();
  await user(A);
  eq(await mark([welcome.id, welcome.id, fromB.id, fromB.id]), { unreadCount: start - 2, readIds: [welcome.id, fromB.id].sort() }, 'duplicates and repeat');
  eq(await readAt(), firstRead, 'first read time kept');
  await admin(); eq(await count('private.app_notifications where id=$1 and read_at is null', [foreignId]), 1, 'foreign row untouched');
  await user(A); eq((await mark(order.slice(0, 50))).readIds.length, 50, 'fifty at once');
  ok((await list(null, 50)).items.every(i => i.readAt !== null));

  // 8. Blocking removes buddy items and keeps app items.
  const appBefore = await root('select id from private.app_notifications where recipient_id=$1 order by id', [A]);
  await user(A); await call("public.mutate_chat('block', null, $1)", [B]);
  eq(await root('select id from private.app_notifications where recipient_id=$1 order by id', [A]), appBefore);
  await user(A);
  const afterBlock = await walk(50);
  ok(afterBlock.includes(welcome.id) && !afterBlock.includes(fromB.id), 'buddy items from B gone, app items kept');
  eq(afterBlock.length, appBefore.length + 1, 'only the request from C remains');

  // 9. Announcements.
  await admin();
  await q('delete from private.app_notifications where announcement_id is not null');
  await q('delete from private.announcements');
  const rows = async () => (await root(`select (select count(*)::int from private.announcements) a, (select count(*)::int from private.app_notifications) n`))[0];
  const empty = await rows();
  await reject(send(), '55000', 'Test recipient not configured');
  await reject(send({ dry: true }), '55000', 'Test recipient not configured');
  eq(await send({ audience: 'all', dry: true }), { dryRun: true, audience: 'all', recipients: await count('public.profiles'), alreadySent: false, testSent: false }, 'all dry run reports testSent');
  await reject(send({ audience: 'all' }), '55000', 'Send the test first');
  await root('insert into private.announcement_test_recipient(user_id) values ($1)', [A]);
  await reject(q('insert into private.announcement_test_recipient(singleton,user_id) values (false,$1)', [B]), '23514');
  await reject(q('insert into private.announcement_test_recipient(user_id) values ($1)', [B]), '23505');
  eq(await send({ dry: true }), { dryRun: true, audience: 'test', recipients: 1, alreadySent: false, testSent: false });
  eq(await send({ dry: null }), { dryRun: true, audience: 'test', recipients: 1, alreadySent: false, testSent: false }, 'null is a dry run');
  eq(await call(`private.send_announcement('update-1','Update released','A new version is ready.','/app-update','test')`), { dryRun: true, audience: 'test', recipients: 1, alreadySent: false, testSent: false }, 'default is a dry run');
  eq(await rows(), empty, 'dry runs write nothing');

  const emoji = String.fromCodePoint(0x1F600);
  const invalid = [
    [{ key: null }, 'Invalid send key'], [{ key: 'ab' }, 'Invalid send key'], [{ key: 'a'.repeat(65) }, 'Invalid send key'], [{ key: '-abc' }, 'Invalid send key'],
    [{ key: 'Abc' }, 'Invalid send key'], [{ key: 'abc\n' }, 'Invalid send key'], [{ key: 'a_bc' }, 'Invalid send key'],
    [{ title: null }, 'Invalid title'], [{ title: '  \n ' }, 'Invalid title'], [{ title: 'x'.repeat(81) }, 'Invalid title'], [{ title: emoji.repeat(81) }, 'Invalid title'],
    [{ title: 'a\nb' }, 'Invalid title'], [{ title: 'a\tb' }, 'Invalid title'], [{ title: `a${String.fromCharCode(0x85)}b` }, 'Invalid title'], [{ title: 'a\x7Fb' }, 'Invalid title'],
    [{ body: null }, 'Invalid body'], [{ body: '' }, 'Invalid body'], [{ body: 'x'.repeat(501) }, 'Invalid body'], [{ body: 'a\r\nb' }, 'Invalid body'],
    [{ body: 'a\tb' }, 'Invalid body'], [{ body: 'a\x01b' }, 'Invalid body'], [{ body: 'a\x1Fb' }, 'Invalid body'], [{ body: `a${String.fromCharCode(0x9F)}b` }, 'Invalid body'],
    ...['', '/', '//discover', '/discover/', '/..', '/a/../b', 'https://example.test', 'https:', '//example.test', 'discover', '/Discover', '/a?b=1', '/a#b',
      '/discover\n', '/-a', `/${'a'.repeat(120)}`].map(link => [{ link }, 'Invalid link']),
    [{ audience: null }, 'Invalid audience'], [{ audience: 'everyone' }, 'Invalid audience'],
  ];
  for (const [o, message] of invalid) for (const dry of [true, false]) await reject(send({ ...o, dry }), '22023', message, JSON.stringify(o));
  eq(await rows(), empty, 'refused input writes nothing');
  // The table checks repeat the limits.
  for (const [column, value] of [['send_key', 'ab'], ['title', ' '], ['title', 'a\nb'], ['body', 'a\tb'], ['link', '//x'], ['audience', 'x'], ['status', 'x']]) {
    const v = { send_key: 'direct-1', audience: 'test', title: 't', body: 'b', link: null, status: 'sent', [column]: value };
    await admin(); await reject(q('insert into private.announcements(send_key,audience,title,body,link,status) values ($1,$2,$3,$4,$5,$6)', Object.values(v)), '23514', undefined, column);
  }

  // Limits that are allowed.
  for (const [i, o] of [{ title: emoji.repeat(80), body: emoji.repeat(500), link: null }, { title: 'x', body: 'line one\nline two', link: `/${'a'.repeat(119)}` },
    { title: 'x', body: 'x'.repeat(500), link: '/a/b_c-1/d' }, { key: `k${'-'.repeat(63)}`, title: 'x'.repeat(80), link: '/discover' }].entries())
    eq((await send({ key: `limits-${i}`, ...o, dry: true })).dryRun, true);

  const total = await (async () => { await admin(); return count('public.profiles'); })();
  eq(await send({ title: '  Update released \n' }), { dryRun: false, audience: 'test', recipients: 1, alreadySent: false, testSent: true });
  eq(await root(`select recipient_id, title, body, link, kind from private.app_notifications where announcement_id is not null`),
    [{ recipient_id: A, title: 'Update released', body: 'A new version is ready.', link: '/app-update', kind: 'announcement' }], 'only the test account, trimmed');
  const tested = await rows();
  eq(await send(), { dryRun: false, audience: 'test', recipients: 1, alreadySent: true, testSent: true }, 'repeat test');
  for (const o of [{ title: 'Other' }, { body: 'Other' }, { link: null }])
    for (const audience of ['test', 'all']) await reject(send({ ...o, audience }), '22023', 'Send key already used with different content');
  eq(await send({ audience: 'all', dry: true }), { dryRun: true, audience: 'all', recipients: total, alreadySent: false, testSent: true });
  eq(await rows(), tested, 'nothing written');
  eq(await send({ audience: 'all' }), { dryRun: false, audience: 'all', recipients: total, alreadySent: false, testSent: true });
  await admin(); eq(await count(`private.app_notifications where announcement_id is not null`), total + 1);
  eq(await one(`select recipient_count c from private.announcements where send_key='update-1' and audience='all'`), { c: total });
  const sent = await rows();
  await signUp(uid(14));
  eq(await send({ audience: 'all' }), { dryRun: false, audience: 'all', recipients: total, alreadySent: true, testSent: true }, 'repeat keeps the stored count');
  eq((await send({ audience: 'all', dry: true })).alreadySent, true);
  eq((await rows()).n, sent.n + 1, 'only the welcome of the new account');
  await user(B); eq((await list()).items.map(i => i.kind), ['announcement', 'welcome']);
  eq((await call('public.get_profile_connections($1)', [C])).unreadCount, 0, 'old summary ignores app rows');
  await admin();
  await assert.rejects(q(`delete from private.announcements where send_key='update-1'`), e => ['23001','23503'].includes(e.code), 'sent announcements cannot be deleted'); checks++;
  // The old buddy RPCs still answer as before while app rows exist.
  await root('delete from private.announcement_test_recipient');
  await q('insert into private.announcement_test_recipient(user_id) values ($1)', [OA]);
  await send({ key: 'old-rpc-check' });
  eq(await oldRpc(), oldBefore, 'old RPC output unchanged with app rows present');

  // Withdrawn keys are never sent again.
  await admin();
  await q(`update private.announcements set status='withdrawn' where send_key='update-1'`);
  for (const audience of ['test', 'all']) for (const dry of [true, false]) await reject(send({ audience, dry }), '55000', 'Send key was withdrawn');

  // 10. Devices.
  const devices = () => root('select token, user_id, platform from private.push_devices order by token');
  const [D, E] = [uid(20), uid(21)];
  await signUp(D); await signUp(E);
  await user(D);
  for (const [t, platform] of [[null, 'android'], ['', 'android'], [SENTINEL, 'android'], [`ExponentPushToken[${'a'.repeat(9)}]`, 'android'],
    [`ExponentPushToken[${'a'.repeat(201)}]`, 'android'], [`${token('a')}\n`, 'android'], [`x${token('a')}`, 'ios'], [token('a b'), 'ios'],
    [token('a', 'FcmToken'), 'ios'], [token('a'), 'web'], [token('a'), null], [token('a'), 'Android']])
    await reject(register(t, platform), '22023', 'Invalid device', `${platform}`);
  eq(await devices(), []);
  await user(D);
  eq(await register(`ExponentPushToken[${'a'.repeat(10)}]`), { registered: true });
  eq(await register(`ExpoPushToken[${'b'.repeat(200)}]`, 'ios'), { registered: true });
  await admin(); await q('delete from private.push_devices');
  await user(D);
  await register(token('a')); await register(token('a'), 'ios'); await register(token('a'), 'ios');
  eq(await devices(), [{ token: token('a'), user_id: D, platform: 'ios' }], 'repeat keeps one row');
  await user(E); await register(token('a'));
  eq(await devices(), [{ token: token('a'), user_id: E, platform: 'android' }], 'the token follows the account on the phone');
  await user(D); eq(await unregister(token('a')), { unregistered: true }, 'foreign unregister answers the same');
  eq(await unregister(token('never')), { unregistered: true }); eq(await unregister(null), { unregistered: true });
  eq((await devices()).length, 1, "another account's token is kept");
  await user(E); eq(await unregister(token('a')), { unregistered: true });
  eq(await devices(), []);
  await user(D);
  const tag = i => token(String(i).padStart(2, '0'));
  for (let i = 1; i <= 10; i++) await register(tag(i));
  await register(tag(1)); // refreshed, so number 2 is now the oldest
  await register(tag(11));
  eq((await devices()).map(r => r.token), [1, 3, 4, 5, 6, 7, 8, 9, 10, 11].map(tag), '11th device drops the oldest');
  // The narrow role cannot write in another name.
  await as('push_rpc', E);
  await reject(q(`insert into private.push_devices(token,user_id,platform) values ($1,$2,'ios')`, [token('z'), D]), '42501');
  await reject(q(`update private.push_devices set user_id=$1 where token=$2`, [D, tag(1)]), '42501');
  await reject(q(`update private.push_devices set token=$1`, [token('z')]), '42501');
  await q('delete from private.push_devices'); eq((await devices()).length, 10, 'cannot delete for another account');

  // 11. Account deletion removes everything personal and leaves the announcement records.
  await root('delete from private.announcement_test_recipient');
  await q('insert into private.announcement_test_recipient(user_id) values ($1)', [D]);
  await send({ key: 'delete-check' });
  const announcements = (await rows()).a;
  await q('delete from auth.users where id=$1', [D]);
  eq([await count('private.app_notifications where recipient_id=$1', [D]), await count('private.push_devices'), await count('private.announcement_test_recipient')], [0, 0, 0]);
  eq((await rows()).a, announcements);
  await user(D); for (const rpc of rpcs) await reject(rpc(), '28000', 'Sign in required', 'deleted account');
  await reject(send({ key: 'delete-check-2' }), '55000', 'Test recipient not configured');
  eq((await send({ key: 'delete-check' })).alreadySent, true);

  // 12. Runbook on a fresh database, every SQL block in order, then rollback and re-apply.
  const fresh = await baseline();
  try {
    const run = async text => (await fresh.exec(text)).at(-1).rows;
    await fresh.exec(`insert into auth.users(id) values ('${uid(30)}'), ('${uid(31)}'); update public.profiles set username='syn_owner' where id='${uid(30)}';`);
    const untouched = await catalog(fresh);
    const sections = new Map(runbook.split(/^## /m).slice(1).map(s => [/^(\d+)\./.exec(s)?.[1],
      [...s.matchAll(/```sql\r?\n([\s\S]*?)```/g)].map(m => m[1].replaceAll('<username>', 'Syn_Owner').replaceAll('<send_key>', 'runbook-1').replaceAll('<journey_id>', uid(61)))]).filter(([k]) => k));
    eq([...sections].map(([k, blocks]) => `${k}:${blocks.length}`), ['1:2', '2:1', '3:1', '4:1', '5:3', '6:1', '7:2', '8:1', '9:3'], 'every runbook block is covered'); // section 9 runs in part 14
    ok([...sections.values()].flat().every(b => !/<\w+>/.test(b)), 'every placeholder is known');
    const block = (section, i = 0) => run(sections.get(section)[i]);
    eq(await block('1'), [{ connection_uid: true, app_notifications: false, push_devices: false, push_role: false, list_rpc: false }]);
    await fresh.exec(sql);
    eq(await block('1', 1), [{ trigger_on: true, rls_tables: 4, client_rpcs: 5, anon_rpcs: 0, leftover_memberships: 0, leftover_create: false, users_can_broadcast: false }]);
    eq(await block('2'), [{ user_id: uid(30) }]);
    const answer = async (section, i = 0) => (await block(section, i))[0].send_announcement;
    eq(await answer('3'), { dryRun: true, audience: 'test', recipients: 1, alreadySent: false, testSent: false });
    eq(await answer('4'), { dryRun: false, audience: 'test', recipients: 1, alreadySent: false, testSent: true });
    eq(await answer('5'), { dryRun: true, audience: 'all', recipients: 2, alreadySent: false, testSent: true });
    eq(await answer('5', 1), { dryRun: false, audience: 'all', recipients: 2, alreadySent: false, testSent: true });
    eq((await block('5', 2)).map(r => [r.send_key, r.audience, r.recipient_count]), [['runbook-1', 'all', 2], ['runbook-1', 'test', 1]]);
    eq(await block('6'), [{ announcements: 2, notifications: 3 }]);
    eq((await run('select count(*)::int n from private.app_notifications'))[0].n, 0);
    const welcomes = async () => (await run(`select count(*)::int n from private.app_notifications where kind='welcome'`))[0].n;
    await block('7'); await fresh.exec(`insert into auth.users(id) values ('${uid(32)}')`); eq(await welcomes(), 0, 'welcome stopped');
    await block('7', 1); await fresh.exec(`insert into auth.users(id) values ('${uid(33)}')`); eq(await welcomes(), 1, 'welcome back on');
    await block('8'); checks++;
    eq(await catalog(fresh), untouched, 'rollback restores the catalog');
    await fresh.exec(`insert into auth.users(id) values ('${uid(34)}')`);
    await fresh.exec(sql); checks++;
    await fresh.exec(`insert into auth.users(id) values ('${uid(35)}')`); eq(await welcomes(), 1, 'works after re-apply');
  } finally {
    await fresh.close();
  }
  // 13. personal_announcements_v1: {name}, preview, journey links.
  const personalName = (await readdir(migrationDirectory)).find(n => /^\d{14}_personal_announcements_v1\.sql$/.test(n));
  const pushName = (await readdir(migrationDirectory)).find(n => /^\d{14}_push_sender_v1\.sql$/.test(n));
  ok(personalName && personalName > pushName, 'ordered after the push sender');
  const personalSql = await readFile(new URL(personalName, migrationDirectory), 'utf8');
  const personal = await offlineDb();
  try {
    const pq = async (text, args = []) => (await personal.query(text, args)).rows;
    await migrations(personal, n => n < pushName);
    await personal.exec(supabaseDefaults);
    const refused = async (message, label) => {
      const start = await catalog(personal);
      await assert.rejects(personal.exec(personalSql), e => { assert.equal(e.message, message, label); return true; });
      await personal.exec('rollback');
      eq(await catalog(personal), start, `${label}: nothing changed`);
    };
    await refused('personal announcements prerequisites are missing', 'without the push sender');
    await migrations(personal, n => n === pushName);
    const definition = async signature => (await pq('select pg_get_functiondef($1::regprocedure) d', [signature]))[0].d;
    const SEND = 'private.send_announcement(text,text,text,text,text,boolean)';
    const CLAIM = 'public.push_claim_batch(integer)';
    const originals = [await definition(SEND), await definition(CLAIM)];
    const differs = 'announcement functions differ from reviewed baseline';
    for (const [i, signature] of [SEND, CLAIM].entries()) {
      const changed = originals[i].replace(/(\r?\n)begin(\r?\n)/, '$1begin$2  -- changed$2');
      ok(changed !== originals[i]);
      await personal.exec(changed);
      await refused(differs, `${signature} changed`);
      // A definition stored with Windows line ends is still the expected version.
      await personal.exec(originals[i].replace(/\r?\n/g, '\r\n'));
    }
    const snapshot = await catalog(personal);
    await personal.exec(personalSql); checks++;
    await refused(differs, 'second run');
    // Only the two bodies change: same owners, ACL, definer, volatility and settings; nothing else added.
    const bare = lines => lines.map(l => l.replace(/^(function .*) [0-9a-f]{32}$/, '$1')).sort();
    const installed = await catalog(personal);
    eq(bare(installed), bare(snapshot), 'owner and ACL unchanged, no new objects');
    eq(installed.filter(l => !snapshot.includes(l)).length, 2, 'two bodies replaced');
    for (const role of ['anon', 'authenticated', 'service_role']) {
      await personal.exec(`set role ${role}`);
      await reject(pq(`select private.send_announcement('abc','{name}','b',null,'all',false)`), '42501', undefined, `${role} cannot broadcast`);
      await personal.exec('reset role');
    }

    const chars = (...points) => String.fromCodePoint(...points);
    const flag = chars(0x1F1EE, 0x1F1F3);
    const couple = chars(0x1F468, 0x200D, 0x1F469);
    const hindi = chars(0x915, 0x94D, 0x200D, 0x937);
    const matra = chars(0x928, 0x93F);
    const malayalam = chars(0xD05, 0xD28, 0xD41);
    const subdivision = chars(0x1F3F4, 0xE0067, 0xE0062, 0xE0073, 0xE0063, 0xE0074, 0xE007F);
    const family = chars(0x1F468, 0x200D, 0x1F469, 0x200D, 0x1F467);
    const literal = 'A {name} \\ \\1 \\& $1 $& .*';
    // [display name, username (undefined keeps the automatic one from sign-up), expected name, kind]
    const cases = [
      ['Asha Synthetic', 'syn_asha', 'Asha Synthetic', 'displayName'],
      [null, 'syn_user', 'syn_user', 'username'],
      ['   ', undefined, 'there', 'noName'],
      [null, 'traveler_1043', 'there', 'noName'],
      [null, 'Traveler_2', 'there', 'noName'],
      [null, 'traveler_joe', 'traveler_joe', 'username'],
      [null, null, 'there', 'noName'],
      [`${malayalam} ${hindi}`, 'syn_indic', `${malayalam} ${hindi}`, 'displayName'],
      [`${family} ${subdivision}`, 'syn_emoji', `${family} ${subdivision}`, 'displayName'],
      [`${chars(0x202E)}ab${chars(0x200B)}c${chars(0x2066)}d${chars(0xFEFF)}`, 'syn_bidi', 'abcd', 'displayName'],
      [`  a\n\tb${chars(0x2028)}c${chars(0x2029, 0x85, 0xA0, 0x3000)}d  `, 'syn_space', 'a b c d', 'displayName'],
      [chars(0x2800, 0x3164, 0x200D), 'syn_blank', 'syn_blank', 'username'],
      [chars(0x202E, 0x200B), undefined, 'there', 'noName'],
      [literal, 'syn_literal', literal, 'displayName'],
      ['x'.repeat(80), 'syn_long', 'x'.repeat(30), 'displayName'],
      [`${'a'.repeat(29)} bcd`, 'syn_word', 'a'.repeat(29), 'displayName'],
      [`${'a'.repeat(29)}${matra}`, 'syn_matra', `${'a'.repeat(29)}`, 'displayName'],
      [`${'a'.repeat(28)}${matra}z`, 'syn_matra_in', `${'a'.repeat(28)}${matra}`, 'displayName'],
      [`${'a'.repeat(29)}${flag}`, 'syn_flag', 'a'.repeat(29), 'displayName'],
      [`${'a'.repeat(28)}${flag}z`, 'syn_flag_in', `${'a'.repeat(28)}${flag}`, 'displayName'],
      [`${'a'.repeat(28)}${couple}`, 'syn_couple', 'a'.repeat(28), 'displayName'],
      [emoji.repeat(40), 'syn_many', emoji.repeat(30), 'displayName'],
    ];
    const people = cases.map((_, i) => uid(400 + i));
    await personal.exec(`insert into auth.users(id) values ${people.map(id => `('${id}')`).join(',')}`);
    for (const [i, [display, username]] of cases.entries()) {
      if (username === undefined) await pq('update public.profiles set display_name=$2 where id=$1', [people[i], display]);
      else await pq('update public.profiles set display_name=$2, username=$3 where id=$1', [people[i], display, username]);
    }
    await pq('insert into private.announcement_test_recipient(user_id) values ($1)', [people[0]]);
    const published = 'b1000000-0000-4000-8000-00000000000a';
    const draft = 'b1000000-0000-4000-8000-00000000000b';
    const missing = 'b1000000-0000-4000-8000-00000000000c';
    await pq(`insert into public.journeys(id,user_id,title,status,published_at) values ($1,$3,'Synthetic trip','published',now()), ($2,$3,'Synthetic draft','draft',null)`,
      [published, draft, people[0]]);

    const announce = async (o = {}) => {
      const a = { key: 'hi-1', title: 'Hi {name}!', body: '{name}, it is the weekend. Bye {name}', link: null, audience: 'test', dry: true, ...o };
      return (await pq('select private.send_announcement($1,$2,$3,$4,$5,$6) r', [a.key, a.title, a.body, a.link, a.audience, a.dry]))[0].r;
    };
    const stored = async () => (await pq(`select (select count(*)::int from private.announcements) a,
      (select count(*)::int from private.app_notifications where kind='announcement') n`))[0];

    // Placeholders and length limits, in the dry run and in the real send.
    const only = 'Only the {name} placeholder is allowed';
    const bad = [
      ...['{Name}', '{nme}', '{', '}', '{}', '{{name}}', '{na{name}me}', '{ name }', 'name}'].flatMap(text => [
        [{ title: text }, only], [{ body: `ok {name} ${text}` }, only]]),
      [{ title: `${'x'.repeat(51)}{name}` }, 'Title too long with a name'],
      [{ title: `${'x'.repeat(21)}{name}{name}` }, 'Title too long with a name'],
      [{ body: `${'x'.repeat(471)}{name}` }, 'Body too long with a name'],
      [{ title: `${'x'.repeat(75)}{name}` }, 'Invalid title'],
    ];
    for (const [o, message] of bad) for (const dry of [true, false]) await reject(announce({ ...o, dry }), '22023', message, JSON.stringify(o));
    for (const link of ['/journey/', '/journey/abc', `/journey/${published.toUpperCase()}`, `/journey/${published}/x`,
      `/journey/${published}\n`, `/journey/${published.replaceAll('-', '')}`])
      for (const dry of [true, false]) await reject(announce({ link, dry }), '22023', 'Invalid journey link', JSON.stringify(link));
    for (const link of [`/journey/${draft}`, `/journey/${missing}`])
      for (const dry of [true, false]) await reject(announce({ link, dry }), '22023', 'Journey not found or not published', link);
    eq(await stored(), { a: 0, n: 0 }, 'refused input writes nothing');
    for (const o of [{ title: `${'x'.repeat(50)}{name}` }, { title: `${'x'.repeat(20)}{name}{name}` }, { body: `${'x'.repeat(470)}{name}` },
      { link: '/journey' }, { link: '/journeys/abc' }, { link: '/discover' }]) eq((await announce(o)).dryRun, true, JSON.stringify(o));

    // Preview: made-up people only.
    const preview = (title, body) => [['displayName', 'Asha Example'], ['username', 'asha_example'], ['noName', 'there']]
      .map(([example, who]) => ({ example, title: title.replaceAll('{name}', who), body: body.replaceAll('{name}', who) }));
    const counted = kind => cases.filter(c => c[3] === kind).length;
    const link = `/journey/${published}`;
    const dry = await announce({ link, audience: 'all' });
    eq(dry, { dryRun: true, audience: 'all', recipients: cases.length, alreadySent: false, testSent: false,
      preview: preview('Hi {name}!', '{name}, it is the weekend. Bye {name}'),
      nameCounts: { displayName: counted('displayName'), username: counted('username'), noName: counted('noName') } });
    ok(!/Synthetic|syn_|a1000000-/.test(JSON.stringify(dry)), 'no real name or id in the dry run');
    eq((await announce({ link })).nameCounts, { displayName: 1, username: 0, noName: 0 }, 'test audience');
    eq((await announce({ title: 'Hi', body: '{name}' })).nameCounts.displayName, 1, 'name in the body only');
    const plain = await announce({ key: 'plain-1', title: 'Hi', body: 'All' });
    eq(Object.keys(plain).sort(), ['alreadySent', 'audience', 'dryRun', 'preview', 'recipients', 'testSent'], 'no counts without {name}');
    eq(await stored(), { a: 0, n: 0 }, 'dry runs write nothing');

    // Test first, then everyone; each person gets their own name; the announcement keeps the template.
    await reject(announce({ link, audience: 'all', dry: false }), '55000', 'Send the test first');
    eq(await announce({ link, dry: false }), { dryRun: false, audience: 'test', recipients: 1, alreadySent: false, testSent: true });
    await pq(`update public.journeys set status='draft', published_at=null where id=$1`, [published]);
    for (const d of [true, false]) await reject(announce({ link, audience: 'all', dry: d }), '22023', 'Journey not found or not published', 'unpublished after the test');
    eq((await announce({ link, dry: false })).alreadySent, true, 'a repeat of what was sent still answers');
    await pq(`update public.journeys set status='published', published_at=now() where id=$1`, [published]);
    eq(await announce({ link, audience: 'all', dry: false }), { dryRun: false, audience: 'all', recipients: cases.length, alreadySent: false, testSent: true });
    const delivered = await pq(`select n.recipient_id id, n.title, n.body, n.link from private.app_notifications n
      join private.announcements s on s.id=n.announcement_id where s.send_key='hi-1' and s.audience='all'`);
    eq(delivered.length, cases.length);
    for (const [i, [, , who]] of cases.entries()) {
      const row = delivered.find(r => r.id === people[i]);
      eq([row.title, row.body, row.link], [`Hi ${who}!`, `${who}, it is the weekend. Bye ${who}`, link], `case ${i}`);
      ok([...row.title].length <= 80 && [...row.body].length <= 500);
    }
    eq(await pq(`select distinct title, body, link from private.announcements where send_key='hi-1'`),
      [{ title: 'Hi {name}!', body: '{name}, it is the weekend. Bye {name}', link }]);
    eq((await announce({ link, audience: 'all', dry: false })).alreadySent, true);
    const again = await announce({ link, audience: 'all' });
    eq([again.alreadySent, again.preview.length, again.nameCounts], [true, 3, undefined], 'dry run of a sent key');
    for (const o of [{ title: 'Hi Asha Synthetic!' }, { body: 'Other {name}' }, { link: null }])
      await reject(announce({ link, ...o }), '22023', 'Send key already used with different content');

    // Real sends at both limits, to a person whose name is cut to the full 30 characters.
    const longest = cases.findIndex(c => c[0] === 'x'.repeat(80));
    for (const audience of ['test', 'all'])
      await announce({ key: 'limit-1', title: `${'t'.repeat(50)}{name}`, body: `${'b'.repeat(470)}{name}`, audience, dry: false });
    const lengths = await pq(`select n.recipient_id id, char_length(n.title) t, char_length(n.body) b from private.app_notifications n
      join private.announcements s on s.id=n.announcement_id where s.send_key='limit-1' and s.audience='all'`);
    eq(lengths.find(r => r.id === people[longest]), { id: people[longest], t: 80, b: 500 }, 'stored at exactly both limits');
    ok(lengths.length === cases.length && lengths.every(r => r.t <= 80 && r.b <= 500), 'nobody is over a limit');

    // Texts without {name} are stored and delivered exactly as typed.
    for (const audience of ['test', 'all'])
      await announce({ key: 'plain-1', title: 'Hi $1 \\1', body: 'All & all', audience, dry: false });
    eq(await pq(`select distinct n.title, n.body from private.app_notifications n join private.announcements s on s.id=n.announcement_id where s.send_key='plain-1'`),
      [{ title: 'Hi $1 \\1', body: 'All & all' }]);
  } finally {
    await personal.close();
  }

  // 14. Runbook section 9 blocks, then the documented rollback to the two previous definitions.
  const nine = await offlineDb();
  try {
    await migrations(nine, n => n < personalName);
    const before9 = await catalog(nine);
    const blocks = [...runbook.split(/^## 9\. /m)[1].split(/^## /m)[0].matchAll(/```sql\r?\n([\s\S]*?)```/g)].map(m => m[1]);
    eq(blocks.length, 3);
    const run = async text => (await nine.exec(text)).at(-1).rows;
    const [dryBlock, beforeBlock, afterBlock] = blocks;
    eq(await run(beforeBlock), [{ send_expected: true, claim_expected: true }]);
    await nine.exec(personalSql);
    eq(await run(beforeBlock), [{ send_expected: false, claim_expected: false }]);
    eq(await run(afterBlock), [{ names_on: true, link_on: true, users_can_broadcast: false, sender_can_claim: true }]);
    const journey = 'b1000000-0000-4000-8000-00000000000d';
    await nine.exec(`insert into auth.users(id) values ('${uid(60)}');
      insert into private.announcement_test_recipient(user_id) values ('${uid(60)}');
      insert into public.journeys(id,user_id,title,status,published_at) values ('${journey}','${uid(60)}','Synthetic trip','published',now());`);
    const answer = (await run(dryBlock.replaceAll('<send_key>', 'runbook-9').replaceAll('<journey_id>', journey)))[0].send_announcement;
    eq([answer.dryRun, answer.recipients, answer.preview[2].title], [true, 1, `Hi there, it's weekend time!`]);
    const previous = async (file, head) => {
      const text = await readFile(new URL(file, migrationDirectory), 'utf8');
      const statement = text.slice(text.indexOf(`create function ${head}`));
      const end = /\r?\n\$\$;/.exec(statement);
      return statement.slice(0, end.index + end[0].length).replace('create function', 'create or replace function');
    };
    await nine.exec(`begin; set local lock_timeout = '3s'; ${await previous(name, 'private.send_announcement(')}
      ${await previous(pushName, 'public.push_claim_batch(')} commit;`);
    eq(await catalog(nine), before9, 'rollback restores the previous catalog');
    await nine.exec(personalSql);
    eq(await run(afterBlock), [{ names_on: true, link_on: true, users_can_broadcast: false, sender_can_claim: true }], 'applies again after a rollback');
  } finally {
    await nine.close();
  }
  console.log(`test-app-notifications-schema: ${checks} checks passed`);
} finally {
  await db.close();
}
