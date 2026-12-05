// LOCAL ONLY: in-memory PGlite (scripts/lib/offline-db.mjs) with synthetic fixtures. No hosted DSNs, credentials or environment files.
// Covers 20261205024929_profile_stats + 20261205090000_profile_stats_friends: public.get_profile_stats(uuid) counts, privacy, ACL and read-only behaviour.
import assert from 'node:assert/strict';
import { readdir } from 'node:fs/promises';
import { offlineDb, migrations, migrationDirectory, as } from './lib/offline-db.mjs';

const files = await readdir(migrationDirectory);
const name = files.find(n => /^\d{14}_profile_stats\.sql$/.test(n));
const friendsName = files.find(n => /^\d{14}_profile_stats_friends\.sql$/.test(n));
assert.ok(name && name > '20261102152400', 'profile_stats is ordered after the connection migrations');
assert.ok(friendsName && friendsName > name, 'profile_stats_friends sorts after profile_stats');

const uid = n => `71000000-0000-4000-8000-${String(n).padStart(12, '0')}`;
const [A, B, C, D, E] = [1, 2, 3, 4, 5].map(uid);
let checks = 0;
const eq = (a, b, m) => { assert.deepEqual(a, b, m); checks++; };
const ok = (v, m) => { assert.ok(v, m); checks++; };

const db = await offlineDb();
try {
  // Supabase-like default privileges first, so the explicit revoke is really exercised.
  await migrations(db, n => n < name);
  await db.exec(`alter default privileges in schema public, private grant all on functions to anon, authenticated, service_role;`);
  await migrations(db, n => n >= name && n < friendsName);
  // v1 behaviour first (before the friends migration), then the upgrade.
  eq(Object.keys((await db.query('select public.get_profile_stats(null) r')).rows[0].r).sort(), ['followers', 'following'], 'v1 has two keys');
  await migrations(db, n => n >= friendsName);

  await db.query('insert into auth.users(id) select unnest($1::uuid[])', [[A, B, C, D, E]]);
  const profiles = (await db.query('select count(*)::int n from public.profiles where id = any($1::uuid[])', [[A, B, C, D, E]])).rows[0].n;
  eq(profiles, 5, 'synthetic profiles exist');
  // B, C, D follow A (D disabled); A follows B (enabled) and C (disabled).
  await db.query(`insert into private.connection_follows(follower_id,followed_id,enabled) values
    ($2,$1,true),($3,$1,true),($4,$1,false),($1,$2,true),($1,$3,false)`, [A, B, C, D]);

  const stats = async id => (await db.query('select public.get_profile_stats($1) r', [id])).rows[0].r;
  // Friendships (user_low < user_high): A-B, C-A (A is high side), D-E (unrelated to A).
  const fr = (x, y) => (x < y ? [x, y] : [y, x]);
  const ids = [[A, B], [A, C], [D, E]].map(([x, y]) => fr(x, y));
  for (const [lo, hi] of ids) {
    const req = (await db.query(`insert into private.connection_requests(id,sender_id,recipient_id,status) values (gen_random_uuid(),$1,$2,'accepted') returning id`, [lo, hi])).rows[0].id;
    await db.query('insert into private.connection_friendships(user_low,user_high,request_id) values ($1,$2,$3)', [lo, hi, req]);
  }
  const expected = { followers: 2, following: 1, friends: 2 };

  await as(db, 'anon'); eq(await stats(A), expected, 'anon sees counts');
  await as(db, 'authenticated', E); eq(await stats(A), expected, 'other authenticated user sees the same counts');
  await as(db, 'authenticated', A); eq(await stats(A), expected, 'owner sees the same counts');
  eq(await stats(B), { followers: 1, following: 1, friends: 1 }, 'B: followed by A, follows A');
  eq(await stats(C), { followers: 0, following: 1, friends: 1 }, 'A->C is disabled so C has no followers');
  eq(await stats(D), { followers: 0, following: 0, friends: 1 }, 'a disabled follow does not count for the follower either');
  eq(await stats(uid(999)), { followers: 0, following: 0, friends: 0 }, 'unknown id gives zeros');
  eq((await db.query('select public.get_profile_stats(null) r')).rows[0].r, { followers: 0, following: 0, friends: 0 }, 'null id gives zeros');
  eq(Object.keys(await stats(A)).sort(), ['followers', 'following', 'friends'], 'exactly the three keys');
  ok(typeof (await stats(A)).followers === 'number', 'counts are numbers');

  eq((await stats(E)).friends, 1, 'E counts only the D-E friendship');
  eq((await stats(uid(999))).friends, 0, 'friendships of others are not counted for unknown ids');

  // No direct access to the table from client roles; lists stay private.
  for (const [role, user] of [['anon', ''], ['authenticated', A]]) {
    await as(db, role, user);
    await assert.rejects(db.query('select * from private.connection_friendships'), e => e.code === '42501', `${role} cannot read friendships`); checks++;
    await assert.rejects(db.query('select * from private.connection_follows'), e => e.code === '42501', `${role} cannot read the table`); checks++;
  }

  // Catalog: read-only, definer, pinned search_path, ACL.
  await db.exec('reset role');
  const f = (await db.query(`select p.provolatile v, p.prosecdef d, p.proconfig c, p.proacl::text acl from pg_proc p where p.oid = 'public.get_profile_stats(uuid)'::regprocedure`)).rows[0];
  eq([f.v, f.d], ['s', true], 'STABLE (cannot write) and security definer');
  ok(f.c.some(c => c === 'search_path=""'), 'search_path pinned to empty');
  ok(!/(^|[{,])=/.test(f.acl), 'no PUBLIC grant');
  const priv = r => db.query(`select has_function_privilege($1,'public.get_profile_stats(uuid)','EXECUTE') x`, [r]).then(x => x.rows[0].x);
  eq([await priv('anon'), await priv('authenticated')], [true, true], 'anon and authenticated have EXECUTE');
  eq((await db.query(`select has_function_privilege('public','public.get_profile_stats(uuid)','EXECUTE') x`)).rows[0].x, false, 'PUBLIC has no EXECUTE');

  // Owner is the narrow role (PGlite runs as superuser, so check the catalog, not behaviour).
  const owner = (await db.query(`select r.rolname, r.rolsuper, r.rolbypassrls, r.rolcanlogin from pg_proc p join pg_roles r on r.oid = p.proowner where p.oid = 'public.get_profile_stats(uuid)'::regprocedure`)).rows[0];
  eq([owner.rolname, owner.rolsuper, owner.rolbypassrls, owner.rolcanlogin], ['profile_stats_rpc', false, false, false], 'owned by the narrow no-login, no-bypass role');
  const writes = (await db.query(`select count(*)::int n from information_schema.role_table_grants where grantee = 'profile_stats_rpc' and privilege_type <> 'SELECT'`)).rows[0].n;
  eq(writes, 0, 'owner role has no write grants');
  // PGlite-only expectation: hosted Supabase keeps one admin-only (no INHERIT/SET) membership granted by supabase_admin.
  // What matters everywhere is that no membership with SET or INHERIT is left behind.
  const members = (await db.query(`select count(*)::int n from pg_auth_members m join pg_roles r on r.oid = m.roleid where r.rolname = 'profile_stats_rpc' and (m.set_option or m.inherit_option)`)).rows[0].n;
  const createPriv = (await db.query(`select has_schema_privilege('profile_stats_rpc','public','CREATE') x`)).rows[0].x;
  eq(createPriv, false, 'temporary CREATE on public was revoked');
  eq(members, 0, 'temporary membership was revoked');
  eq((await db.query('select count(*)::int n from private.connection_follows')).rows[0].n, 5, 'calls left the follows table unchanged');
  console.log(`test-profile-stats-schema: ${checks} checks passed`);
} finally {
  await db.close();
}
