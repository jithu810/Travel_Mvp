// LOCAL ONLY: in-memory PGlite (scripts/lib/offline-db.mjs) with synthetic fixtures. No hosted DSNs, credentials or environment files.
// Covers 20261225043848_content_safety_v1 (guard/rollback, catalog/ACL, report, block side effects, blocked list, terms,
// retention, deletion) and executes every SQL block of docs/content-safety-moderation.md.
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { readFile, readdir } from 'node:fs/promises';
import { offlineDb, migrations, migrationDirectory } from './lib/offline-db.mjs';

const safetyName = (await readdir(migrationDirectory)).find(n => /^\d{14}_content_safety_v1\.sql$/.test(n));
assert.ok(safetyName && safetyName > '20261128032947', 'content_safety_v1 is ordered after chat_v1');
const safetySql = await readFile(new URL(safetyName, migrationDirectory), 'utf8');
const runbook = await readFile(new URL('../docs/content-safety-moderation.md', import.meta.url), 'utf8');

const SENTINEL = 'SENTINEL-details-9c41e7';
const uid = n => `81000000-0000-4000-8000-${String(n).padStart(12, '0')}`;
const jid = n => `82000000-0000-4000-8000-${String(n).padStart(12, '0')}`;
const rid = n => `83000000-0000-4000-8000-${String(n).padStart(12, '0')}`;
const mid = n => `84000000-0000-4000-8000-${String(n).padStart(12, '0')}`;
let checks = 0;
const eq = (a, b, m) => { assert.deepEqual(a, b, m); checks++; };
const ok = (v, m) => { assert.ok(v, m); checks++; };
const reject = async (p, code, message, m) => {
  await assert.rejects(p, e => {
    assert.equal(e.code, code, `${m ?? message}: ${e.message}`);
    if (message) assert.equal(e.message, message, m);
    assert.ok(![e.message, e.detail, e.hint, e.where].join(' ').includes(SENTINEL), 'error never carries user text');
    return true;
  }, m);
  checks++;
};

const db = await offlineDb();
const q = async (sql, args = []) => (await db.query(sql, args)).rows;
const one = async (sql, args = []) => (await q(sql, args))[0];
const count = async (from, args = []) => (await one(`select count(*)::int n from ${from}`, args)).n;
const admin = () => db.exec('reset role');
const as = async (role, user = '') => {
  await db.exec('reset role');
  await db.query("select set_config('request.jwt.claim.sub',$1,false)", [user]);
  await db.exec(`set role ${role}`);
};
const user = id => as('authenticated', id);
const root = async (sql, args = []) => { await admin(); return q(sql, args); };
const report = async (kind, target, reason = 'spam', details = null) => (await one('select public.report_content($1,$2,$3,$4) r', [kind, target, reason, details])).r;
const blocked = async () => (await one('select public.list_blocked_users() r')).r;
const terms = async () => (await one('select public.get_terms_status() r')).r;
const accept = async v => (await one('select public.accept_terms($1) r', [v])).r;
const chat = async (action, o = {}) => (await one('select public.mutate_chat($1,$2,$3,$4,$5) r', [action, o.conv ?? null, o.target ?? null, o.cid ?? null, o.body ?? null])).r;
const connect = async (target, action, o = {}) => (await one('select public.mutate_profile_connection($1,$2,$3,$4,$5,$6) r',
  [target, action, o.request ?? null, o.revision ?? null, o.enabled ?? null, o.ids ?? null])).r;
const befriend = async (a, b, n) => { await user(a); await connect(b, 'request', { request: rid(n) }); await user(b); await connect(a, 'accept', { request: rid(n), revision: 1 }); };
const follow = async (a, b, enabled = true, revision = 0) => { await user(a); return connect(b, 'follow', { enabled, revision }); };
const pairState = async (a, b) => {
  await admin();
  const pair = 'least($1::uuid,$2::uuid), greatest($1::uuid,$2::uuid)';
  return {
    friends: await count(`private.connection_friendships where (user_low,user_high) = (${pair})`, [a, b]),
    requests: (await q(`select status, revision from private.connection_requests where (least(sender_id,recipient_id),greatest(sender_id,recipient_id)) = (${pair}) order by id`, [a, b])).map(r => `${r.status}:${r.revision}`),
    follows: (await q(`select enabled, revision from private.connection_follows where (follower_id=$1 and followed_id=$2) or (follower_id=$2 and followed_id=$1) order by follower_id`, [a, b])).map(r => `${r.enabled}:${r.revision}`),
    notifications: await count(`private.connection_notifications where (recipient_id=$1 and actor_id=$2) or (recipient_id=$2 and actor_id=$1)`, [a, b]),
  };
};

const U = Array.from({ length: 60 }, (_, i) => uid(i + 1));

try {
  await migrations(db, n => n < safetyName);
  // Supabase-like default privileges, so the grant-stripping loops of content_safety_v1 are really exercised.
  await db.exec(`alter default privileges in schema public, private grant all on tables to anon, authenticated, service_role;
    alter default privileges in schema public, private grant all on functions to anon, authenticated, service_role;
    alter default privileges in schema public, private grant all on sequences to anon, authenticated, service_role;`);
  await q('insert into auth.users(id) select unnest($1::uuid[])', [U]);

  // 0. Blocks made BEFORE the migration (chat_v1 block had no connection side effects).
  const [OA, OB, PA, PB, NA, NB, MA, MB, KA, KB] = U.slice(50);
  await befriend(OA, OB, 900); await follow(OA, OB); await follow(OB, OA); await user(OA); await chat('block', { target: OB }); // friends + follows
  await user(PA); await connect(PB, 'request', { request: rid(901) }); await follow(PA, PB); await user(PB); await chat('block', { target: PA }); // pending + follow
  await user(NA); await chat('block', { target: NB }); // no connections at all
  await befriend(MA, MB, 902); await follow(MB, MA); await user(MA); await chat('block', { target: MB }); await user(MB); await chat('block', { target: MA }); // both directions
  await befriend(KA, KB, 903); await follow(KA, KB); // control: never blocked
  const controlOld = await pairState(KA, KB);
  eq(await pairState(OA, OB), { friends: 1, requests: ['accepted:2'], follows: ['true:1', 'true:1'], notifications: 2 }, 'old block left the friendship');
  eq(await pairState(PA, PB), { friends: 0, requests: ['pending:1'], follows: ['true:1'], notifications: 1 });
  eq(await pairState(MA, MB), { friends: 1, requests: ['accepted:2'], follows: ['true:1'], notifications: 2 });
  await admin();

  // 1. Guard: any deviation of connection_mutate aborts the whole migration and leaves nothing behind.
  const SIG = 'private.connection_mutate(uuid,text,uuid,integer,boolean,uuid[])';
  const snapshot = async () => one(`select (select md5(prosrc) from pg_proc where oid=to_regprocedure('${SIG}')) body,
    (select proacl::text from pg_proc where oid=to_regprocedure('${SIG}')) acl,
    (select count(*)::int from pg_roles where rolname='safety_rpc') role,
    to_regclass('private.content_reports') is null no_reports, to_regclass('private.terms_acceptances') is null no_terms,
    to_regprocedure('public.report_content(text,uuid,text,text)') is null no_rpc,
    (select count(*)::int from pg_trigger where tgname='chat_blocks_end_connections') trg`);
  const original = (await one(`select pg_get_functiondef('${SIG}'::regprocedure) d`)).d;
  const aclBefore = (await one(`select proacl::text a from pg_proc where oid='${SIG}'::regprocedure`)).a;
  const guardAbort = async (label, mutate, restore, expected = 'connection_mutate differs from reviewed baseline') => {
    await admin(); await db.exec(mutate);
    const before = await snapshot();
    await assert.rejects(db.exec(safetySql), e => { assert.equal(e.message, expected, label); return true; });
    await db.exec('rollback');
    const after = await snapshot();
    eq(after, before, `${label}: rolled back`);
    eq([after.role, after.no_reports, after.no_terms, after.no_rpc, after.trg], [0, true, true, true, 0], `${label}: nothing created`);
    await db.exec(restore);
  };
  const changed = original.replace('Too many requests. Please try later.', 'Too many requests.');
  ok(changed !== original, 'body mutation applies');
  await guardAbort('changed body', changed, original);
  await guardAbort('anon execute', `grant execute on function ${SIG} to anon`, `revoke execute on function ${SIG} from anon`);
  await guardAbort('public execute', `grant execute on function ${SIG} to public`, `revoke execute on function ${SIG} from public`);
  await guardAbort('authenticated missing', `revoke execute on function ${SIG} from authenticated`, `grant execute on function ${SIG} to authenticated`);
  await guardAbort('security invoker', `alter function ${SIG} security invoker`, `alter function ${SIG} security definer`);
  const ownerName = (await one('select current_user u')).u;
  await guardAbort('wrong owner', `alter function ${SIG} owner to ${ownerName}`,
    `grant create on schema private to connection_rpc; alter function ${SIG} owner to connection_rpc; revoke create on schema private from connection_rpc;`);
  await guardAbort('missing function', `alter function ${SIG} rename to connection_mutate_x`,
    `alter function private.connection_mutate_x(uuid,text,uuid,integer,boolean,uuid[]) rename to connection_mutate`, 'Expected connection function missing');
  eq((await one(`select proacl::text a from pg_proc where oid='${SIG}'::regprocedure`)).a, aclBefore, 'guard variants restored the baseline ACL');

  await db.exec(safetySql);
  checks++;
  await assert.rejects(db.exec(safetySql), /connection_mutate differs/, 'a second run is refused by the guard'); await db.exec('rollback'); checks++;

  // 1b. The migration cleans the pairs that were already blocked, once each, and nothing else.
  eq(await pairState(OA, OB), { friends: 0, requests: ['removed:3'], follows: ['false:2', 'false:2'], notifications: 0 }, 'old friends block cleaned');
  eq(await pairState(PA, PB), { friends: 0, requests: ['cancelled:2'], follows: ['false:2'], notifications: 0 }, 'old pending block cleaned');
  eq(await pairState(NA, NB), { friends: 0, requests: [], follows: [], notifications: 0 }, 'block without connections creates nothing');
  eq(await pairState(MA, MB), { friends: 0, requests: ['removed:3'], follows: ['false:2'], notifications: 0 }, 'two-way block cleaned once');
  eq(await pairState(KA, KB), controlOld, 'unblocked pair untouched');
  eq(await count('private.chat_blocks'), 5, 'block rows are kept');

  // 1c. The block check is the only change to connection_mutate: without those lines it is the guarded definition.
  const baseline = /<> '([0-9a-f]{32})'/.exec(safetySql)[1];
  const source = (await one(`select prosrc from pg_proc where oid='${SIG}'::regprocedure`)).prosrc.replace(/\r/g, '');
  const kept = source.split('\n').filter(line => !line.includes('private.connection_blocked'));
  eq(source.split('\n').length - kept.length, 3, 'three added lines');
  eq(createHash('md5').update(kept.join('\n').replace(/\s/g, '')).digest('hex'), baseline, 'the rest is the reviewed definition');

  // 2. Catalog, ownership, ACL, role leftovers.
  const expected = { // name -> [owner, security definer, EXECUTE for authenticated]
    safety_uid: [ownerName, true, false], safety_required_terms: [ownerName, false, false], safety_prune_reports: [ownerName, true, false],
    connection_blocked: [ownerName, true, false], safety_apply_block: [ownerName, true, false], safety_end_connections: [ownerName, false, false],
    safety_report: ['safety_rpc', true, true], safety_blocked_list: ['safety_rpc', true, true], safety_terms_status: ['safety_rpc', true, true], safety_accept_terms: ['safety_rpc', true, true],
    report_content: [ownerName, false, true], list_blocked_users: [ownerName, false, true], get_terms_status: [ownerName, false, true], accept_terms: [ownerName, false, true] };
  const fns = await q(`select p.proname, p.oid::regprocedure::text fn, pg_get_userbyid(p.proowner) owner, p.prosecdef def, p.proconfig, p.proacl::text acl,
      has_function_privilege('anon',p.oid,'execute') anon, has_function_privilege('authenticated',p.oid,'execute') au,
      has_function_privilege('service_role',p.oid,'execute') sr, has_function_privilege('public',p.oid,'execute') pub
    from pg_proc p where p.proname = any($1::text[])`, [Object.keys(expected)]);
  eq(fns.length, 14);
  for (const f of fns) {
    ok(f.proconfig?.includes('search_path=""'), `${f.fn} pins search_path`);
    eq([f.anon, f.sr, f.pub], [false, false, false], `${f.fn}: no anon/service_role/public execute`);
    eq([f.owner, f.def, f.au], expected[f.proname], `${f.fn} owner / definer / authenticated EXECUTE`);
  }
  const grantees = async sig => (await q(`select case when a.grantee=0 then 'PUBLIC' else pg_get_userbyid(a.grantee) end g from pg_proc p cross join lateral aclexplode(p.proacl) a
    where p.oid=$1::regprocedure and a.grantee<>p.proowner order by 1`, [sig])).map(r => r.g);
  eq(await grantees('private.safety_apply_block()'), [], 'trigger function has no grantee');
  eq(await grantees('private.connection_blocked(uuid,uuid)'), ['connection_rpc']);
  eq(await grantees('private.safety_end_connections(uuid,uuid)'), [], 'cleanup helper has no grantee');
  for (const r of ['anon', 'authenticated', 'service_role', 'safety_rpc', 'connection_rpc', 'chat_rpc'])
    eq((await one(`select has_function_privilege($1,'private.safety_end_connections(uuid,uuid)','execute') x`, [r])).x, false, `${r} cannot run the cleanup helper`);
  for (const s of ['private.safety_uid()', 'private.safety_required_terms()', 'private.safety_prune_reports()']) eq(await grantees(s), ['safety_rpc'], s);
  eq((await one(`select proacl::text a from pg_proc where oid='${SIG}'::regprocedure`)).a, aclBefore, 'connection_mutate ACL unchanged');
  eq(await one(`select pg_get_userbyid(proowner) o, prosecdef d from pg_proc where oid='${SIG}'::regprocedure`), { o: 'connection_rpc', d: true });

  eq(await one(`select rolcanlogin,rolsuper,rolinherit,rolcreatedb,rolcreaterole,rolbypassrls from pg_roles where rolname='safety_rpc'`),
    { rolcanlogin: false, rolsuper: false, rolinherit: false, rolcreatedb: false, rolcreaterole: false, rolbypassrls: false });
  for (const r of ['safety_rpc', 'connection_rpc', 'chat_rpc']) {
    eq(await count(`pg_auth_members where (roleid=$1::regrole or member=$1::regrole) and (inherit_option or set_option)`, [r]), 0, `${r}: no INHERIT/SET membership left`);
    eq((await one(`select has_schema_privilege($1,'private','CREATE') c, has_schema_privilege($1,'public','CREATE') p`, [r])), { c: false, p: false }, `${r}: no CREATE`);
  }
  eq((await one(`select has_schema_privilege('safety_rpc','auth','USAGE') a`)).a, false, 'safety_rpc has no auth schema access');

  for (const t of ['content_reports', 'terms_acceptances']) {
    eq(await one(`select relrowsecurity rls, has_table_privilege('anon',oid,'SELECT,INSERT,UPDATE,DELETE') anon, has_table_privilege('authenticated',oid,'SELECT,INSERT,UPDATE,DELETE') au,
      has_table_privilege('service_role',oid,'SELECT,INSERT,UPDATE,DELETE') sr from pg_class where oid='private.${t}'::regclass`), { rls: true, anon: false, au: false, sr: false }, `${t} closed to clients`);
    eq(await one(`select has_table_privilege('safety_rpc','private.${t}','SELECT') s, has_table_privilege('safety_rpc','private.${t}','INSERT') i,
      has_table_privilege('safety_rpc','private.${t}','UPDATE') u, has_table_privilege('safety_rpc','private.${t}','DELETE') d`), { s: true, i: true, u: false, d: false }, `${t}: safety_rpc insert/select only`);
  }
  eq(await one(`select has_column_privilege('safety_rpc','private.chat_blocks','seen_seq','SELECT') seen, has_table_privilege('safety_rpc','private.chat_blocks','INSERT,UPDATE,DELETE') w,
    has_column_privilege('safety_rpc','public.journeys','title','SELECT') title, has_column_privilege('safety_rpc','public.profiles','bio','SELECT') bio`), { seen: false, w: false, title: false, bio: false }, 'column-narrow grants');
  eq((await one(`select has_column_privilege('connection_rpc','private.chat_blocks','blocker_id','SELECT') x`)).x, false, 'connection_rpc cannot read blocks');

  // 3. Clients: anon, service_role, no subject, direct access.
  const [A, B, C, D, E, F, G, H] = U;
  await root(`insert into public.journeys(id,user_id,title,duration_days,status,published_at) select ('82000000-0000-4000-8000-' || lpad(n::text,12,'0'))::uuid,
    ('81000000-0000-4000-8000-' || lpad('2',12,'0'))::uuid, 'synthetic ' || n, 1, 'published', now() from generate_series(1,15) n`);
  await q(`insert into public.journeys(id,user_id,title,duration_days,status) values ($1,$2,'synthetic draft',1,'draft')`, [jid(100), B]);
  await q(`insert into public.journeys(id,user_id,title,duration_days,status,published_at) values ($1,$2,'own',1,'published',now())`, [jid(101), A]);
  const rpcCalls = [() => report('profile', B), blocked, terms, () => accept('2026-12-25')];
  for (const role of ['anon', 'service_role']) { await as(role, A); for (const call of rpcCalls) await reject(call(), '42501', undefined, `${role} refused`); }
  await user(''); for (const call of rpcCalls) await reject(call(), '28000', 'Sign in required');
  await user(A);
  for (const sql of ['select * from private.content_reports', 'select * from private.terms_acceptances', 'select * from private.chat_blocks',
    'delete from private.content_reports', `insert into private.terms_acceptances(user_id,version) values ('${A}','2026-12-25')`,
    'select private.safety_uid()', 'select private.safety_required_terms()', 'select private.safety_prune_reports()', `select private.connection_blocked('${A}','${B}')`,
    'select private.safety_apply_block()', `select private.safety_end_connections('${A}','${B}')`]) await reject(q(sql), '42501', undefined, sql);

  // 4. Report: validation, targets, NULLs, details.
  await user(A);
  for (const args of [[null, B, 'spam'], ['stop', B, 'spam'], ['profile', null, 'spam'], ['profile', B, null], ['profile', B, 'bogus'], [null, null, null]])
    await reject(report(args[0], args[1], args[2], SENTINEL), '22023', 'Invalid report', JSON.stringify(args));
  await reject(report('profile', B, 'spam', SENTINEL + 'x'.repeat(500)), '22023', 'Details are too long');
  await reject(report('profile', B, 'spam', 'x'.repeat(501)), '22023', 'Details are too long');
  await reject(report('journey', jid(100), 'spam', SENTINEL), '42501', 'Content unavailable', 'draft journey');
  await reject(report('journey', jid(999), 'spam', SENTINEL), '42501', 'Content unavailable', 'unknown journey');
  await reject(report('journey', B, 'spam', SENTINEL), '42501', 'Content unavailable', 'profile id as journey');
  await reject(report('profile', uid(999), 'spam', SENTINEL), '42501', 'Content unavailable', 'unknown profile');
  await reject(report('profile', A, 'spam', SENTINEL), '22023', 'Cannot report yourself');
  await reject(report('journey', jid(101), 'spam', SENTINEL), '22023', 'Cannot report yourself');
  await admin(); eq(await count('private.content_reports'), 0, 'refused reports store nothing');

  await user(A);
  const unicode = '\u{1F600}'.repeat(500);
  eq(await report('profile', B, 'harassment', unicode), { reported: true }, '500 characters, counted as characters');
  eq(await report('journey', jid(1), 'inappropriate', ' \n\t '), { reported: true });
  eq(await report('journey', jid(2), 'other'), { reported: true });
  await admin();
  eq(await q('select kind, reason, details, journey_id, reported_id, reporter_id, status, closed_at from private.content_reports order by created_at'), [
    { kind: 'profile', reason: 'harassment', details: unicode, journey_id: null, reported_id: B, reporter_id: A, status: 'open', closed_at: null },
    { kind: 'journey', reason: 'inappropriate', details: null, journey_id: jid(1), reported_id: B, reporter_id: A, status: 'open', closed_at: null },
    { kind: 'journey', reason: 'other', details: null, journey_id: jid(2), reported_id: B, reporter_id: A, status: 'open', closed_at: null }]);

  // Duplicates within 24 h: success, no new row (even with another reason or details).
  await user(A);
  eq(await report('profile', B, 'spam', 'second try'), { reported: true }); eq(await report('journey', jid(1)), { reported: true });
  await admin(); eq(await count('private.content_reports'), 3);
  await user(C); await report('profile', B); await admin(); eq(await count('private.content_reports'), 4, 'another reporter is independent');
  await q(`update private.content_reports set created_at = clock_timestamp() - interval '25 hours' where reporter_id=$1 and journey_id=$2`, [A, jid(1)]);
  await user(A); await report('journey', jid(1)); await admin(); eq(await count('private.content_reports where journey_id=$1', [jid(1)]), 2, 'after 24 h a new row');
  await q(`update private.content_reports set status='closed', closed_at=now() where reporter_id=$1 and journey_id=$2`, [A, jid(2)]);
  await user(A); await report('journey', jid(2)); await admin(); eq(await count('private.content_reports where journey_id=$1', [jid(2)]), 2, 'a closed report does not suppress a new one');

  // Limit: 10 new per rolling hour; duplicates still succeed at the limit.
  await q('delete from private.content_reports');
  await user(D);
  for (let n = 1; n <= 10; n++) await report('journey', jid(n));
  await reject(report('journey', jid(11), 'spam', SENTINEL), '54000', 'Too many reports. Please try later.');
  await reject(report('profile', B), '54000', 'Too many reports. Please try later.');
  eq(await report('journey', jid(3)), { reported: true }, 'duplicate at the limit succeeds');
  await admin(); eq(await count('private.content_reports'), 10);
  await q(`update private.content_reports set created_at = clock_timestamp() - interval '61 minutes' where journey_id=$1`, [jid(1)]);
  await user(D); eq(await report('journey', jid(11)), { reported: true }, 'rolling window frees one slot');
  await reject(report('journey', jid(12)), '54000', 'Too many reports. Please try later.');

  // Isolation: safety_rpc only ever sees and writes the caller's own rows.
  await as('safety_rpc', D); eq(await count('private.content_reports'), 11);
  await as('safety_rpc', C); eq(await count('private.content_reports'), 0, 'other reporter sees nothing');
  await reject(q(`insert into private.content_reports(reporter_id,kind,reason) values ($1,'profile','spam')`, [D]), '42501', undefined, 'cannot write as another user');
  await reject(q(`insert into private.terms_acceptances(user_id,version) values ($1,'2026-12-25')`, [D]), '42501', undefined, 'cannot accept for another user');

  // 5. Retention: 90 days, pruned on the report path only.
  await admin();
  await q(`update private.content_reports set created_at = clock_timestamp() - interval '91 days' where journey_id in ($1,$2)`, [jid(1), jid(2)]);
  await q(`update private.content_reports set created_at = clock_timestamp() - interval '89 days' where journey_id=$1`, [jid(3)]);
  await q(`update private.content_reports set status='closed' where journey_id=$1`, [jid(1)]);
  await user(C); await terms(); await admin(); eq(await count('private.content_reports'), 11, 'reads do not prune');
  await user(C); await report('profile', E); await admin();
  eq(await count('private.content_reports where journey_id in ($1,$2)', [jid(1), jid(2)]), 0, '91 days: open and closed pruned');
  eq(await count('private.content_reports where journey_id=$1', [jid(3)]), 1, '89 days kept');

  // 6. Terms.
  await user(A);
  eq(await terms(), { requiredVersion: '2026-12-25', accepted: false });
  for (const v of [null, '', '2026-12-24', SENTINEL]) await reject(accept(v), '22023', 'Terms version changed');
  eq(await accept('2026-12-25'), { requiredVersion: '2026-12-25', accepted: true });
  eq(await accept('2026-12-25'), { requiredVersion: '2026-12-25', accepted: true }, 'idempotent');
  eq(await terms(), { requiredVersion: '2026-12-25', accepted: true });
  await user(B); eq((await terms()).accepted, false, "another user's acceptance is not visible");
  await as('safety_rpc', B); eq(await count('private.terms_acceptances'), 0);
  await admin(); eq(await count('private.terms_acceptances'), 1);

  // 7. Block side effects. A-B: friends, follow both ways (one disabled), plus A-C control relations.
  await befriend(A, B, 1); await follow(A, B); await follow(B, A); await follow(B, A, false, 1); await follow(B, A, true, 2);
  await befriend(A, C, 2); await follow(A, C); await follow(C, A);
  await befriend(B, C, 3);
  const controlAC = await pairState(A, C), controlBC = await pairState(B, C);
  eq(await pairState(A, B), { friends: 1, requests: ['accepted:2'], follows: ['true:1', 'true:3'], notifications: 2 });
  await user(A); await reject(chat('block'), '22023', 'Conversation required', 'NULL block target');
  await reject(chat('block', { target: A }), '22023', 'Cannot message yourself');
  await reject(connect(null, 'request', { request: rid(50) }), '22023', 'Profile unavailable');
  await reject(connect(B, null), '22023', 'Invalid action');
  eq((await chat('block', { target: B })).state, 'blocked');
  eq(await pairState(A, B), { friends: 0, requests: ['removed:3'], follows: ['false:2', 'false:4'], notifications: 0 });
  eq(await pairState(A, C), controlAC, 'A-C untouched'); eq(await pairState(B, C), controlBC, 'B-C untouched');
  await user(A); await chat('block', { target: B });
  eq(await pairState(A, B), { friends: 0, requests: ['removed:3'], follows: ['false:2', 'false:4'], notifications: 0 }, 'repeat block is a no-op');

  // Pending requests, blocker as recipient (E blocks D) and as sender (F blocks G), both closed.
  await user(D); await connect(E, 'request', { request: rid(10) });
  await user(F); await connect(G, 'request', { request: rid(11) });
  await user(E); await chat('block', { target: D });
  await user(F); await chat('block', { target: G });
  eq(await pairState(D, E), { friends: 0, requests: ['cancelled:2'], follows: [], notifications: 0 });
  eq(await pairState(F, G), { friends: 0, requests: ['cancelled:2'], follows: [], notifications: 0 });

  // Block through an existing chat conversation id fires the same trigger.
  await befriend(G, H, 12); await user(G);
  const conv = (await chat('send', { target: H, cid: mid(1), body: 'synthetic hello' })).conversationId;
  await user(H); await chat('block', { conv });
  eq(await pairState(G, H), { friends: 0, requests: ['removed:3'], follows: [], notifications: 0 });

  // Blocked pairs, both directions: validation errors are the ordinary ones, write actions succeed and store nothing.
  const rowsNow = async () => (await root(`select (select jsonb_agg(to_jsonb(r) order by r.id) from private.connection_requests r) r,
    (select jsonb_agg(to_jsonb(f) order by f.follower_id, f.followed_id) from private.connection_follows f) f,
    (select count(*) from private.connection_friendships) fr, (select count(*) from private.connection_notifications) n`))[0];
  const before = await rowsNow();
  let n = 60;
  for (const [me, other, old, rev, sentOld] of [[A, B, rid(1), 2, true], [B, A, rid(1), 4, false], [D, E, rid(10), 0, true], [E, D, rid(10), 0, false]]) {
    await user(me);
    eq((await connect(other, 'request', { request: rid(n++) })).friendStatus, 'none', 'new request is not stored');
    if (sentOld) {
      eq((await connect(other, 'request', { request: old })).friendStatus, 'none', 'replay of the old request');
      await reject(connect(other, 'accept', { request: old, revision: 1 }), '42501', 'Recipient required');
    } else {
      await reject(connect(other, 'request', { request: old }), '42501', 'Request unavailable');
      eq((await connect(other, 'accept', { request: old, revision: 1 })).friendStatus, 'none', 'nothing to accept');
    }
    eq((await connect(other, 'follow', { enabled: true, revision: rev })).following, false, 'follow is not stored');
    await reject(connect(other, 'follow', { enabled: true, revision: 99 }), '40001', 'Connection changed. Refresh before trying again.');
    eq((await connect(other, 'follow', { enabled: false, revision: rev })).following, false, 'unfollow still allowed');
    eq((await connect(other, 'remove', { request: old })).friendStatus, 'none', 'remove still allowed');
    await reject(connect(other, 'follow', { revision: rev }), '22023', 'Invalid follow', 'NULL enabled');
    await reject(connect(other, 'read'), '22023', 'Invalid notifications');
    eq(await rowsNow(), before, 'nothing written');
    await user(me);
  }
  // Even a pending row that should not exist is not accepted for a blocked pair.
  await admin(); await q(`insert into private.connection_requests(id,sender_id,recipient_id) values ($1,$2,$3)`, [rid(59), D, E]);
  await user(E); eq((await connect(D, 'accept', { request: rid(59), revision: 1 })).friendStatus, 'incoming');
  await admin(); eq(await count('private.connection_friendships where (user_low,user_high)=($1,$2)', [D, E]), 0);
  await q('delete from private.connection_requests where id=$1', [rid(59)]);
  await user(D); eq((await connect(E, 'cancel', { request: rid(10), revision: 1 })).friendStatus, 'none', 'cancel still allowed');
  await user(E); eq((await connect(D, 'decline', { request: rid(10), revision: 1 })).friendStatus, 'none', 'decline still allowed');
  // Read of an unrelated notification still works while blocked.
  await admin(); const note = (await one('select id from private.connection_notifications where recipient_id=$1 limit 1', [A])).id;
  await user(A); await connect(B, 'read', { ids: [note] }); await admin();
  eq(await count('private.connection_notifications where id=$1 and read_at is not null', [note]), 1, 'read allowed with a blocked target id');
  eq(await pairState(A, B), { friends: 0, requests: ['removed:3'], follows: ['false:2', 'false:4'], notifications: 0 }, 'refusals wrote nothing');

  // 8. Blocked list.
  await q(`update public.profiles set username='syn_b', display_name='  Synthetic B  ' where id=$1`, [B]);
  await q(`update public.profiles set username='syn_c', display_name='   ' where id=$1`, [C]);
  await q(`update public.profiles set username=null, display_name=null where id=$1`, [D]);
  await user(A); await chat('block', { target: C }); await chat('block', { target: D });
  let list = await blocked();
  eq(list.map(x => [x.id, x.username, x.displayName]), [[D, null, 'Traveler'], [C, 'syn_c', 'syn_c'], [B, 'syn_b', 'Synthetic B']], 'own blocks, newest first');
  eq(Object.keys(list[0]).sort(), ['blockedAt', 'displayName', 'id', 'username']);
  ok(list.every(x => !Number.isNaN(Date.parse(x.blockedAt))));
  await user(B); eq(await blocked(), [], 'the blocked person sees no entry');
  await user(E); eq((await blocked()).map(x => x.id), [D], 'only own');

  // Unblock restores nothing; new relations work again.
  await user(A); await chat('unblock', { target: B });
  eq((await blocked()).map(x => x.id), [D, C]);
  eq(await pairState(A, B), { friends: 0, requests: ['removed:3'], follows: ['false:2', 'false:4'], notifications: 0 });
  await user(A); eq((await connect(B, 'request', { request: rid(1) })).friendStatus, 'none', 'old request never resurrects');
  eq((await connect(B, 'request', { request: rid(80) })).friendStatus, 'outgoing');
  eq((await connect(B, 'follow', { enabled: true, revision: 2 })).following, true);
  // One-sided unblock of a mutual block still refuses.
  await user(B); await chat('block', { target: A }); await user(A); await chat('block', { target: B }); await chat('unblock', { target: B });
  eq((await connect(B, 'request', { request: rid(81) })).friendStatus, 'none', 'the other side still blocks');
  await admin(); eq(await count('private.connection_requests where id=$1', [rid(81)]), 0);

  // 8b. Parity: a blocked pair and an unblocked pair with the same history answer the same inputs the same way.
  const [BX, BY, CX, CY, T1, T2] = U.slice(30, 36);
  for (const [x, y, k] of [[BX, BY, 910], [CX, CY, 911]]) { await befriend(x, y, k); await follow(x, y); await follow(y, x); }
  await user(BX); await chat('block', { target: BY });
  // The control pair reaches the same stored state through ordinary actions.
  await user(CX); await connect(CY, 'remove', { request: rid(911) }); await follow(CX, CY, false, 1); await follow(CY, CX, false, 1);
  await admin(); await q('delete from private.connection_notifications where recipient_id in ($1,$2)', [CX, CY]);
  await user(T1); await connect(T2, 'request', { request: rid(912) });
  eq(await pairState(BX, BY), await pairState(CX, CY), 'same starting state');
  const blockedSide = { me: BX, other: BY, old: rid(910) }, controlSide = { me: CX, other: CY, old: rid(911) };
  const outcome = async (side, target, action, o) => {
    await user(side.me);
    try {
      const result = await connect(target, action, o);
      return { ok: { ...result, targetId: result.targetId === side.other ? 'peer' : result.targetId, requestId: result.requestId === side.old ? 'old' : result.requestId } };
    } catch (e) { return { code: e.code, message: e.message, detail: e.detail ?? null, hint: e.hint ?? null }; }
  };
  const probes = s => [
    ['follow', {}], ['follow', { enabled: true }], ['follow', { enabled: true, revision: -1 }], ['follow', { enabled: true, revision: 99 }],
    ['follow', { enabled: false, revision: 99 }], ['follow', { enabled: false, revision: 2 }],
    ['request', {}], ['request', { request: rid(912) }], ['request', { request: s.old }],
    ['accept', {}], ['accept', { request: rid(998) }], ['accept', { request: rid(912), revision: 1 }],
    ['accept', { request: s.old }], ['accept', { request: s.old, revision: 1 }], ['accept', { request: s.old, revision: 99 }],
    ['decline', { request: s.old, revision: 1 }], ['cancel', { request: s.old, revision: 1 }], ['remove', { request: s.old }], ['remove', {}],
    ['read', {}], ['read', { ids: [rid(997)] }], ['nope', {}], [null, {}],
  ];
  let errors = 0;
  for (const flip of [false, true]) {
    const [x, y] = [blockedSide, controlSide].map(s => flip ? { me: s.other, other: s.me, old: s.old } : s);
    const list = [probes(x), probes(y)];
    for (let i = 0; i < list[0].length; i++) {
      const got = await outcome(x, x.other, ...list[0][i]), want = await outcome(y, y.other, ...list[1][i]);
      eq(got, want, `parity ${flip ? 'blocked person' : 'blocker'}: ${list[0][i][0]} ${JSON.stringify(list[0][i][1])}`);
      if (got.code) errors++;
    }
    eq(await outcome(x, x.me, 'follow', { enabled: true, revision: 0 }), await outcome(y, y.me, 'follow', { enabled: true, revision: 0 }), 'self');
    eq(await outcome(x, uid(999), 'request', { request: rid(913) }), await outcome(y, uid(999), 'request', { request: rid(913) }), 'unknown target');
  }
  ok(errors > 20, 'error paths were exercised');
  // Limits are checked before the block: with 20 requests in the last hour both sides are refused alike.
  await admin();
  for (const me of [BY, CY]) await q(`insert into private.connection_requests(id,sender_id,recipient_id,status) select gen_random_uuid(),$1,$2,'declined' from generate_series(1,20)`, [me, T1]);
  const limited = { code: '54000', message: 'Too many requests. Please try later.', detail: null, hint: null };
  eq(await outcome({ me: BY, other: BX }, BX, 'request', { request: rid(914) }), limited);
  eq(await outcome({ me: CY, other: CX }, CX, 'request', { request: rid(915) }), limited);
  await admin(); await q('delete from private.connection_requests where recipient_id=$1 and sender_id in ($2,$3)', [T1, BY, CY]);
  // The write points: only the unblocked pair changes, both calls succeed.
  const stored = await pairState(BX, BY);
  for (const [me, other, base] of [[BX, BY, 920], [BY, BX, 960]]) {
    await user(me); eq((await connect(other, 'follow', { enabled: true, revision: 2 })).following, false);
    for (let i = 0; i < 25; i++) eq((await connect(other, 'request', { request: rid(base + i) })).friendStatus, 'none', 'unstored requests never hit the limit');
  }
  eq(await pairState(BX, BY), stored, 'blocked pair unchanged');
  await user(CX); eq((await connect(CY, 'follow', { enabled: true, revision: 2 })).following, true);
  eq((await connect(CY, 'request', { request: rid(990) })).friendStatus, 'outgoing');

  // 8c. A target deleted while the report is being filed gives the ordinary refusal, not a foreign key error.
  await admin();
  await q(`insert into public.journeys(id,user_id,title,duration_days,status,published_at) values ($1,$2,'synthetic',1,'published',now())`, [jid(150), B]);
  await db.exec(`create function private.test_vanish() returns trigger language plpgsql security definer as $$ begin delete from public.journeys where id = new.journey_id; return new; end $$;
    create trigger test_vanish before insert on private.content_reports for each row execute function private.test_vanish();`);
  await user(T2); await reject(report('journey', jid(150), 'spam', SENTINEL), '42501', 'Content unavailable', 'deleted mid-report');
  await db.exec('reset role; drop trigger test_vanish on private.content_reports; drop function private.test_vanish();');

  // 9. Account and journey deletion.
  await admin(); await q('delete from private.content_reports');
  await user(E); await report('journey', jid(4), 'spam', 'synthetic note'); await report('profile', F); await accept('2026-12-25');
  await user(F); await report('profile', E);
  await admin();
  await q('delete from public.journeys where id=$1', [jid(4)]);
  eq(await one('select journey_id, reported_id, reporter_id from private.content_reports where kind=$1', ['journey']), { journey_id: null, reported_id: B, reporter_id: E }, 'journey deletion keeps the report');
  await q('delete from auth.users where id=$1', [E]);
  eq(await count('private.terms_acceptances where user_id=$1', [E]), 0, 'terms cascade');
  eq(await count('private.content_reports'), 3, 'reports survive account deletion');
  eq(await count('private.content_reports where reporter_id=$1 or reported_id=$1', [E]), 0, 'account references nulled');
  await q('delete from auth.users where id=$1', [B]);
  eq(await count('private.content_reports'), 3, 'reported owner and their journeys deleted');
  await user(A); eq((await blocked()).map(x => x.id), [D, C]);
  await admin(); await q('delete from auth.users where id=$1', [C]); await user(A); eq((await blocked()).map(x => x.id), [D], 'deleted account leaves the list');

  // A still-valid token of a deleted account: all four calls ask to sign in; no FK error, nothing stored.
  await user(E);
  for (const call of [() => report('profile', F, 'spam', SENTINEL), blocked, terms, () => accept('2026-12-25')]) await reject(call(), '28000', 'Sign in required', 'deleted account');
  await admin(); eq(await count('private.content_reports'), 3); eq(await count('private.terms_acceptances where user_id=$1', [E]), 0);

  // 9b. Terms version 2026-12-29: earlier acceptances are kept but no longer count; owner and grants are unchanged.
  const termsName = (await readdir(migrationDirectory)).find(n => /^\d{14}_terms_version_2026_12_29\.sql$/.test(n));
  ok(termsName && termsName > safetyName, 'terms version is ordered after content_safety_v1');
  const termsSql = await readFile(new URL(termsName, migrationDirectory), 'utf8');
  const termsFunction = () => one(`select pg_get_userbyid(proowner) owner, proacl::text acl, prosecdef, provolatile, proconfig from pg_proc where oid='private.safety_required_terms()'::regprocedure`);
  const functionBefore = await termsFunction();
  await user(A); eq(await terms(), { requiredVersion: '2026-12-25', accepted: true }, 'accepted before the change');
  await admin(); await db.exec(termsSql);
  eq(await termsFunction(), functionBefore, 'owner, grants and settings unchanged');
  await assert.rejects(db.exec(termsSql), /safety_required_terms differs/, 'a second run is refused by the guard'); await db.exec('rollback'); checks++;
  await user(A); eq(await terms(), { requiredVersion: '2026-12-29', accepted: false }, 'asked again');
  await reject(accept('2026-12-25'), '22023', 'Terms version changed', 'the old version can no longer be accepted');
  eq(await accept('2026-12-29'), { requiredVersion: '2026-12-29', accepted: true });
  eq(await terms(), { requiredVersion: '2026-12-29', accepted: true });
  await admin(); eq((await q('select version from private.terms_acceptances where user_id=$1 order by version', [A])).map(r => r.version), ['2026-12-25', '2026-12-29'], 'history kept');

  // 10. Runbook: every SQL block runs as the owner, in order, against seeded synthetic rows.
  await admin();
  await q('delete from private.content_reports');
  const [R, S] = [U[20], U[21]];
  await q(`insert into public.journeys(id,user_id,title,description,duration_days,status,published_at) values ($1,$2,'synthetic','synthetic',1,'published',now())`, [jid(200), S]);
  await q(`insert into public.journeys(id,user_id,title,duration_days,status,copied_from_journey_id) values ($1,$2,'synthetic copy',1,'draft',$3)`, [jid(201), R, jid(200)]);
  await q(`insert into public.journey_stops(journey_id,sequence,name) values ($1,1,'synthetic stop')`, [jid(200)]);
  await q(`insert into public.journeys(id,user_id,title,duration_days,status,published_at) values ($1,$2,'synthetic other',1,'published',now())`, [jid(202), S]);
  await user(R); await report('journey', jid(200), 'spam', 'synthetic'); await report('profile', S);
  const chatConv = (await chat('send', { target: S, cid: mid(20), body: 'synthetic' })).conversationId;
  await user(S); await chat('send', { conv: chatConv, cid: mid(21), body: 'synthetic reply' });
  await user(R); await q(`select public.mutate_chat('report',$1,null,null,null,null,'spam')`, [chatConv]);
  await admin();
  const contentReport = (await one(`select id from private.content_reports where kind='journey'`)).id;
  const chatReport = (await one('select id from private.chat_reports order by created_at desc limit 1')).id;
  await q(`insert into private.chat_reports(reason,created_at) values ('spam', now() - interval '91 days')`);
  const sections = runbook.split(/^## /m).slice(1);
  const results = new Map();
  let statements = 0;
  for (const section of sections) {
    const number = /^(\d+)\./.exec(section)?.[1];
    if (!number) continue; // "Applying and backing out" is exercised separately below.
    for (const [, block] of section.matchAll(/```sql\r?\n([\s\S]*?)```/g)) {
      const reportId = number === '7' ? chatReport : contentReport;
      const sql = block.replaceAll('<journey_id>', jid(200)).replaceAll('<reported_id>', S).replaceAll('<report_id>', reportId).replace(/--.*$/gm, '');
      ok(!/<\w+>/.test(sql), `section ${number}: every placeholder is known`);
      if (number === '5' && /^\s*select[^;]*content_reports/i.test(sql)) await q(`update private.content_reports set created_at = now() - interval '91 days' where kind='profile'`);
      for (const statement of sql.split(';').map(s => s.trim()).filter(Boolean)) {
        const rows = await q(statement); statements++;
        results.set(number, [...(results.get(number) ?? []), rows]);
      }
    }
  }
  eq(statements, 17, 'all runbook statements executed');
  eq(results.get('1')[0].length, 2, 'section 1 lists open reports');
  eq(results.get('2').map(r => r.length), [1, 1, 1, 1], 'journey, stops, copies, profile');
  eq(results.get('3')[0], [{ id: jid(200), status: 'draft' }], 'unpublish');
  eq(results.get('4')[0].map(r => [r.id, r.status]), [[contentReport, 'closed']], 'close');
  eq(results.get('5')[0].length, 1, 'open reports older than 80 days are listed');
  eq(results.get('5')[1][0].count, 1, 'old reports counted');
  eq(await count('private.content_reports'), 1, 'section 5 deleted the old report');
  eq(results.get('5')[3].length, 1, 'old chat reports listed');
  eq(results.get('5')[4][0].count, 1, 'old chat reports counted');
  eq((await q('select id from private.chat_reports')).map(r => r.id), [chatReport], 'section 5 deleted only the old chat report');
  eq(results.get('8')[0].map(r => r.id), [jid(202)], 'published journeys of the person');
  eq(results.get('8')[1], [{ id: jid(202), status: 'draft' }], 'unpublish all');
  eq(await count(`public.journeys where user_id=$1 and status='published'`, [S]), 0);
  eq(results.get('7').map(r => r.length), [1, 1], 'chat report list and snapshot');
  await user(U[22]); await reject(report('journey', jid(200)), '42501', 'Content unavailable', 'unpublished journey can no longer be reported');
  eq(await count('public.journeys where id=$1', [jid(200)]), 0, 'others no longer see it');
  await user(S); eq(await count('public.journeys where id=$1', [jid(200)]), 1, 'the owner still does');

  // Blocking again on a pre-migration pair stays clean and changes nothing.
  const old = await pairState(OA, OB);
  await user(OA); await chat('block', { target: OB });
  eq(await pairState(OA, OB), old);
  // 11. Applying and backing out, on a fresh database: A before, the migration, B after, C remedy, then D.
  const applying = runbook.split(/^## Applying and backing out$/m)[1];
  const part = letter => /```sql\r?\n([\s\S]*?)```/.exec(applying.split(new RegExp(`^### ${letter}\\.`, 'm'))[1])[1];
  const fresh = await offlineDb();
  try {
    await migrations(fresh, name => name < safetyName);
    await fresh.query('insert into auth.users(id) select unnest($1::uuid[])', [[uid(1), uid(2)]]);
    const connectFresh = async (me, sql) => { await fresh.query("select set_config('request.jwt.claim.sub',$1,false)", [me]); await fresh.exec(`set role authenticated; ${sql}; reset role`); };
    await connectFresh(uid(1), `select public.mutate_profile_connection('${uid(2)}','request','${rid(1)}')`);
    await connectFresh(uid(2), `select public.mutate_profile_connection('${uid(1)}','accept','${rid(1)}',1)`);
    await connectFresh(uid(2), `select public.mutate_profile_connection('${uid(1)}','follow',null,0,true)`);
    await connectFresh(uid(1), `select public.mutate_chat('block',null,'${uid(2)}')`);
    const shape = async () => (await fresh.query(`select (select jsonb_agg(p.proname || ' ' || pg_get_userbyid(p.proowner) || ' ' || coalesce(p.proacl::text,'') order by 1) from pg_proc p join pg_namespace n on n.oid=p.pronamespace where n.nspname in ('public','private')) fns,
      (select jsonb_agg(c.relname || ' ' || coalesce(c.relacl::text,'') order by 1) from pg_class c join pg_namespace n on n.oid=c.relnamespace where n.nspname in ('public','private')) rels,
      (select jsonb_agg(to_jsonb(p) order by schemaname,tablename,policyname) from pg_policies p) policies,
      (select jsonb_agg(rolname order by 1) from pg_roles) roles,
      (select count(*)::int from pg_trigger where not tgisinternal) triggers,
      (select count(*)::int from pg_auth_members where inherit_option or set_option) members,
      (select jsonb_agg(nspname || ' ' || coalesce(nspacl::text,'') order by 1) from pg_namespace where nspname in ('public','private')) schemas`)).rows[0];
    const untouched = await shape();
    eq((await fresh.query(part('A'))).rows[0], { blocked_pairs: 1, friendships: 1, requests: 1, follows: 1, notifications: 2 }, 'A: pre-apply counts');
    await fresh.exec(safetySql);
    const zero = { friendships: 0, requests: 0, follows: 0, notifications: 0 };
    eq((await fresh.query(part('B'))).rows[0], zero, 'B: all zero after applying');
    await fresh.query('insert into private.connection_follows(follower_id,followed_id,enabled,revision) values ($1,$2,true,1)', [uid(1), uid(2)]);
    eq((await fresh.query(part('B'))).rows[0].follows, 1, 'B notices a leftover');
    await fresh.exec(part('C'));
    eq((await fresh.query(part('B'))).rows[0], zero, 'C clears it');
    await fresh.exec(part('D'));
    checks++;
    const sum = (await fresh.query(`select md5(regexp_replace(prosrc,'\\s','','g')) m from pg_proc where oid='private.connection_mutate(uuid,text,uuid,integer,boolean,uuid[])'::regprocedure`)).rows[0].m;
    eq(sum, /<> '([0-9a-f]{32})'/.exec(safetySql)[1], 'D: connection_mutate is back to the guarded checksum');
    eq(await shape(), untouched, 'D: functions, grants, policies, roles and triggers as before');
    await fresh.exec(safetySql); checks++; // and it can be applied again
  } finally {
    await fresh.close();
  }
  console.log(`test-content-safety-schema: ${checks} checks passed`);
} finally {
  await db.close();
}
