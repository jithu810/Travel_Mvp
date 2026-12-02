import assert from 'node:assert/strict';
import { offlineDb, migrations, migrationDirectory } from './lib/offline-db.mjs';
import { readdir, readFile } from 'node:fs/promises';

// Recs v0 schema (interest tags, journey tags, editor picks, feed preferences) on the offline PGlite chain.
// Synthetic ids only; no environment files, hosted databases or credentials.
const names = (await readdir(migrationDirectory)).filter(n => n.endsWith('.sql')).sort();
const RECS = names.find(n => n.endsWith('_recs_v0_schema.sql'));
assert.ok(RECS, 'recs v0 migration exists');
assert.equal(names.at(-1) >= RECS, true);
const recsSql = await readFile(new URL(RECS, migrationDirectory), 'utf8');

const owner = '10000000-0000-0000-0000-000000000001';
const other = '10000000-0000-0000-0000-000000000002';
const third = '10000000-0000-0000-0000-000000000003';
const jid = n => `20000000-0000-0000-0000-${String(n).padStart(12, '0')}`;
const sid = n => `30000000-0000-0000-0000-${String(n).padStart(12, '0')}`;
const input = (n = 1) => ({ id: jid(n), title: 'Coastal route', description: '',
  destination_slug: 'varkala', traveler_type: 'solo', duration_days: 2,
  status: 'draft', updated_at: null, cover_image_path: null,
  stops: [{ id: sid(n), sequence: 1, name: 'Cliff', description: '', latitude: 8.7,
    longitude: 76.7, mapbox_place_id: null, photo_path: null, rating: 4, day_number: 1 }] });
const SLUGS = ['beach','mountains','nature-wildlife','trekking','adventure-sports','food','nightlife','culture-heritage',
  'spiritual-pilgrimage','backwaters-lakes','road-trip','city-break','budget','luxury','photography','festivals','wellness-relax','offbeat'];
let checks = 0;
async function rejects(promise, code) {
  await assert.rejects(promise, error => error.code === code, `expected ${code}`); checks++;
}
const ok = (actual, expected, message) => { assert.deepEqual(actual, expected, message); checks++; };

const db = await offlineDb();
let cur = ['anon', ''];
async function act(role, user = '') {
  cur = [role, user];
  await db.exec('reset role');
  await db.query("select set_config('request.jwt.claim.sub',$1,false)", [user]);
  await db.exec(`set role ${role}`);
}
// Owner-level query that restores the current test role afterwards.
async function admin(sql, params = []) {
  await db.exec('reset role');
  try { return await db.query(sql, params); } finally { await act(...cur); }
}
const save = async p => (await db.query('select public.save_journey($1::jsonb) as result', [JSON.stringify(p)])).rows[0].result;
const copy = async id => (await db.query('select public.copy_journey($1) as id', [id])).rows[0].id;
const tagsOf = async id => (await admin('select tag_slug, source from public.journey_tags where journey_id=$1 order by tag_slug', [id])).rows
  .map(r => `${r.tag_slug}:${r.source}`);
const titleOf = async id => (await admin('select title from public.journeys where id=$1', [id])).rows[0]?.title;
// A journey with a tracked version, so repeated saves stay valid.
const J = n => ({ p: input(n), v: null });
async function put(j, extra = {}, status) {
  const payload = { ...j.p, updated_at: j.v, ...extra };
  if (status) payload.status = status;
  const res = await save(payload);
  j.v = res.updated_at; return res;
}
async function badSave(j, extra, code = '22023') {
  const before = [await tagsOf(j.p.id), await titleOf(j.p.id)];
  await rejects(save({ ...j.p, updated_at: j.v, title: 'Must not persist', ...extra }), code);
  ok([await tagsOf(j.p.id), await titleOf(j.p.id)], before, 'rejected save wrote nothing');
}
const prefs = async () => (await db.query('select public.get_feed_preferences() as r')).rows[0].r;
const setPrefs = async (tags, type = null, skipped = false) =>
  (await db.query('select public.set_feed_preferences($1::text[], $2, $3) as r', [tags, type, skipped])).rows[0].r;
const interestRows = async user => (await admin('select tag_slug, picked, learned from private.user_interests where user_id=$1 order by tag_slug', [user])).rows
  .map(r => `${r.tag_slug}:${r.picked}:${r.learned}`);

try {
  await migrations(db);
  await db.query('insert into auth.users(id) values($1),($2),($3)', [owner, other, third]);

  // 1. Tags schema -------------------------------------------------------
  assert.equal((await db.query('select count(*)::int as n from public.interest_tags where active')).rows[0].n, 18);
  ok((await db.query('select slug from public.interest_tags order by sort')).rows.map(r => r.slug), SLUGS, 'seed slugs in sort order');
  for (const role of ['anon', 'authenticated']) {
    await act(role, role === 'anon' ? '' : owner);
    assert.equal((await db.query('select count(*)::int as n from public.interest_tags')).rows[0].n, 18); checks++;
    await db.query('select count(*) from public.journey_tags');
    for (const sql of ["insert into public.interest_tags(slug,label,sort) values('x','X',1)", "update public.interest_tags set label='Z'",
      'delete from public.interest_tags', 'truncate public.interest_tags',
      `insert into public.journey_tags(journey_id,tag_slug,source) values('${jid(1)}','beach','creator')`,
      "update public.journey_tags set source='editor'", 'delete from public.journey_tags',
      'select * from private.editor_picks', 'select * from private.user_preferences', 'select * from private.user_interests',
      `insert into private.user_interests(user_id,tag_slug) values('${owner}','beach')`,
      `insert into private.user_preferences(user_id) values('${owner}')`,
      `insert into private.editor_picks(journey_id,rank) values('${jid(1)}',1)`,
      'select private.copy_journey_tags(null,null)', 'select private.rec_uid()',
      ...(role === 'anon' ? ['select private.get_feed_preferences()', "select private.set_feed_preferences('{beach}'::text[],null,false)"] : [])])
      await rejects(db.exec(sql), '42501');
  }
  // Execution roles: journey_rpc has no access to the private recs tables; rec_rpc none to journey_tags / editor_picks.
  await act('journey_rpc', owner);
  for (const t of ['private.editor_picks', 'private.user_preferences', 'private.user_interests'])
    await rejects(db.query(`select * from ${t}`), '42501');
  await act('rec_rpc', owner);
  for (const t of ['public.journey_tags', 'private.editor_picks']) await rejects(db.query(`select * from ${t}`), '42501');
  await rejects(db.query("update public.interest_tags set active=false"), '42501');
  await rejects(db.query('delete from private.user_preferences'), '42501');
  await rejects(db.query("insert into private.user_interests(user_id,tag_slug) values('" + other + "','beach')"), '42501'); // RLS: foreign user
  await act('customize_stops_rpc', owner);
  for (const t of ['public.journey_tags', 'public.interest_tags', 'private.editor_picks', 'private.user_interests'])
    await rejects(db.query(`select * from ${t}`), '42501');
  await act('anon');
  assert.equal((await db.query('select has_any_column_privilege($1,$2,$3) as b', ['customize_stops_rpc', 'public.journey_tags', 'SELECT,INSERT,UPDATE'])).rows[0].b, false);
  assert.equal((await db.query(`select count(*)::int as n from pg_policies where tablename='journey_tags' and 'customize_stops_rpc'=any(roles)`)).rows[0].n, 0);
  for (const t of ['public.interest_tags', 'public.journey_tags']) {
    const r = (await db.query(`select has_table_privilege('service_role',$1,'SELECT') as s,
      has_table_privilege('service_role',$1,'INSERT') or has_table_privilege('service_role',$1,'UPDATE') or has_table_privilege('service_role',$1,'DELETE')
      or has_table_privilege('service_role',$1,'TRUNCATE') or has_any_column_privilege('service_role',$1,'INSERT,UPDATE') as w`, [t])).rows[0];
    ok(r, { s: true, w: false }, `service_role read-only on ${t}`);
  }
  checks += 2;

  // 2. save_journey tags -------------------------------------------------
  // Valid-shaped save with no identity stops at the identity check.
  await act('authenticated', '');
  await rejects(save(input(50)), '28000');
  await act('authenticated', owner);
  const a = J(1);
  const first = await put(a); // no tags key on a new journey
  ok(Object.keys(first).sort(), ['id', 'status', 'updated_at'], 'save contract unchanged');
  ok(await tagsOf(a.p.id), [], 'new journey without tags key has no tags');
  await put(a, { tags: ['food', 'beach'] });
  ok(await tagsOf(a.p.id), ['beach:creator', 'food:creator']);
  await put(a, { title: 'Renamed, tags absent' });
  ok(await tagsOf(a.p.id), ['beach:creator', 'food:creator'], 'absent key keeps tags');
  await admin("insert into public.journey_tags(journey_id,tag_slug,source) values($1,'luxury','editor')", [a.p.id]);
  await put(a, { tags: [] });
  ok(await tagsOf(a.p.id), ['luxury:editor'], '[] clears creator rows only');
  await put(a, { tags: ['trekking', 'mountains'] });
  ok(await tagsOf(a.p.id), ['luxury:editor', 'mountains:creator', 'trekking:creator']);
  await put(a, { tags: ['photography'] });
  ok(await tagsOf(a.p.id), ['luxury:editor', 'photography:creator'], 'valid set replaces creator rows');
  await put(a, { tags: ['luxury'] }); // duplicate of editor tag
  ok(await tagsOf(a.p.id), ['luxury:editor'], 'editor row kept when creator repeats the slug');
  await put(a, { tags: [] });
  ok(await tagsOf(a.p.id), ['luxury:editor'], 'editor row survives a later clear');
  await put(a, { tags: SLUGS.slice(0, 5) });
  assert.equal((await tagsOf(a.p.id)).length, 6); checks++;
  await badSave(a, { tags: SLUGS.slice(0, 6) });
  for (const bad of [['beach', 'beach'], ['no-such-tag'], ['Beach'], [1], [null], [['beach']], [{}], 'beach', {}, null, true, 5])
    await badSave(a, { tags: bad });
  await admin("update public.interest_tags set active=false where slug='offbeat'");
  await badSave(a, { tags: ['offbeat'] });
  await admin("update public.interest_tags set active=true where slug='offbeat'");
  await put(a, { tags: ['offbeat'] }); // active again
  ok(await tagsOf(a.p.id), ['luxury:editor', 'offbeat:creator']);
  // Stale version still conflicts, with or without tags, and tags stay untouched.
  const stale = a.v;
  await put(a, { tags: ['food'] });
  await rejects(save({ ...a.p, updated_at: stale, tags: ['beach'] }), '40001');
  await rejects(save({ ...a.p, updated_at: stale }), '40001');
  ok(await tagsOf(a.p.id), ['food:creator', 'luxury:editor']);
  // Another user can neither change nor create over the owner's journey.
  await act('authenticated', other);
  await rejects(save({ ...a.p, updated_at: a.v, tags: [] }), '40001');
  await rejects(save({ ...a.p, updated_at: null, tags: [] }), '23505'); // id already exists: no overwrite path
  ok(await tagsOf(a.p.id), ['food:creator', 'luxury:editor'], 'foreign save left tags alone');
  // journey_rpc itself cannot write editor rows or touch foreign journeys, nor update.
  await act('journey_rpc', owner);
  await rejects(db.query("insert into public.journey_tags(journey_id,tag_slug,source) values($1,'beach','editor')", [a.p.id]), '42501');
  await rejects(db.query("update public.journey_tags set tag_slug='beach' where journey_id=$1", [a.p.id]), '42501');
  assert.equal((await db.query("delete from public.journey_tags where journey_id=$1 and source='editor'", [a.p.id])).affectedRows, 0); checks++; // policy hides editor rows from delete
  await act('journey_rpc', other);
  await rejects(db.query("insert into public.journey_tags(journey_id,tag_slug,source) values($1,'beach','creator')", [a.p.id]), '42501');
  ok(await tagsOf(a.p.id), ['food:creator', 'luxury:editor']);

  // Inactive tags: an already-stored creator tag stays saveable; nothing else may use an inactive slug.
  await act('authenticated', owner);
  await admin("update public.interest_tags set active=false where slug in ('food','luxury','offbeat')");
  await put(a, { tags: ['food'], title: 'Inactive tag kept' });
  ok(await tagsOf(a.p.id), ['food:creator', 'luxury:editor'], 'existing creator row with an inactive slug survives a re-save');
  await put(a, { tags: ['food'] });
  await badSave(a, { tags: ['offbeat'] });            // never stored: refused, nothing written
  await badSave(a, { tags: ['food', 'offbeat'] });
  await badSave(a, { tags: ['luxury'] });             // editor-only row with an inactive slug is not a creator row: refused (22023)
  await act('authenticated', other);
  const ob = J(4); await put(ob);
  await badSave(ob, { tags: ['food'] });              // another user cannot use the inactive slug
  ok(await tagsOf(ob.p.id), []);
  await rejects(save({ ...a.p, updated_at: a.v, tags: ['food'] }), '22023'); // ...nor ride on the owner's stored row (tag check runs before the ownership lookup)
  await act('authenticated', owner);
  await admin("update public.interest_tags set active=true where slug in ('food','luxury','offbeat')");
  ok(await tagsOf(a.p.id), ['food:creator', 'luxury:editor']);

  // Visibility: published tags are public, draft tags only the owner's.
  await act('authenticated', owner);
  const pub = J(2);
  await put(pub, { tags: ['beach', 'food'] });
  for (const [role, user, expected] of [['anon', '', 0], ['authenticated', other, 0], ['authenticated', owner, 2]]) {
    await act(role, user);
    assert.equal((await db.query('select count(*)::int as n from public.journey_tags where journey_id=$1', [pub.p.id])).rows[0].n, expected); checks++;
  }
  await act('authenticated', owner);
  await put(pub, { tags: ['beach', 'food'] }, 'published');
  await admin("insert into public.journey_tags(journey_id,tag_slug,source) values($1,'luxury','editor')", [pub.p.id]);
  for (const [role, user] of [['anon', ''], ['authenticated', other], ['authenticated', owner]]) {
    await act(role, user);
    assert.equal((await db.query('select count(*)::int as n from public.journey_tags where journey_id=$1', [pub.p.id])).rows[0].n, 3); checks++;
    assert.equal((await db.query('select count(*)::int as n from public.journey_tags where journey_id=$1', [a.p.id])).rows[0].n, role === 'authenticated' && user === owner ? 2 : 0); checks++;
  }

  // 3. Copies ------------------------------------------------------------
  await act('authenticated', other);
  const c1 = await copy(pub.p.id);
  ok(await tagsOf(c1), ['beach:creator', 'food:creator', 'luxury:creator'], 'copy_journey copies all tags as creator');
  const draftId = jid(70);
  const sel = (await db.query('select public.copy_journey_selected($1,$2::uuid[],$3) as id', [pub.p.id, [pub.p.stops[0].id], draftId])).rows[0].id;
  assert.equal(sel, draftId);
  ok(await tagsOf(sel), ['beach:creator', 'food:creator', 'luxury:creator'], 'selected copy copies all tags as creator');
  const replay = (await db.query('select public.copy_journey_selected($1,$2::uuid[],$3) as id', [pub.p.id, [pub.p.stops[0].id], draftId])).rows[0].id;
  assert.equal(replay, draftId);
  ok(await tagsOf(sel), ['beach:creator', 'food:creator', 'luxury:creator'], 'selected replay is idempotent');
  assert.equal((await admin('select count(*)::int as n from public.journeys where copied_from_journey_id=$1 and user_id=$2', [pub.p.id, other])).rows[0].n, 2);
  // Untagged source: copy still works and creates no tags.
  await act('authenticated', owner);
  const bare = J(3); await put(bare); await put(bare, {}, 'published');
  await act('authenticated', other);
  ok(await tagsOf(await copy(bare.p.id)), [], 'untagged source copies cleanly');
  // The helper is not callable by clients, and checks identity and ownership when run as its executors.
  for (const role of ['anon', 'authenticated'])
    for (const sql of [`select private.copy_journey_tags('${pub.p.id}','${c1}')`]) { await act(role, other); await rejects(db.exec(sql), '42501'); }
  await act('journey_rpc', other);
  await rejects(db.query('select private.copy_journey_tags($1,$2)', [pub.p.id, bare.p.id]), 'P0002'); // not a copy of that source, not the caller's
  await rejects(db.query('select private.copy_journey_tags($1,$2)', [pub.p.id, a.p.id]), 'P0002'); // foreign target
  await rejects(db.query('select private.copy_journey_tags(null,$1)', [c1]), 'P0002');
  await act('journey_rpc', '');
  await rejects(db.query('select private.copy_journey_tags($1,$2)', [pub.p.id, c1]), '28000');
  // Deleting a journey removes its tags (cascade); editor rows too.
  await act('authenticated', owner);
  await db.query('delete from public.journeys where id=$1', [pub.p.id]);
  ok(await tagsOf(pub.p.id), [], 'cascade on journey delete');
  ok(await tagsOf(c1), ['beach:creator', 'food:creator', 'luxury:creator'], 'copy keeps its own tags after the source is gone');

  // 4. Feed preferences --------------------------------------------------
  await act('authenticated', owner);
  const empty = { traveler_type: null, tags: [], onboarded_at: null, skipped_at: null };
  ok(await prefs(), empty, 'new user has empty preferences');
  const s1 = await setPrefs(['food', 'beach'], 'couple');
  ok(s1.tags, ['beach', 'food'], 'tags ordered by interest sort');
  assert.equal(s1.traveler_type, 'couple'); assert.ok(s1.onboarded_at); assert.equal(s1.skipped_at, null);
  const onboarded = s1.onboarded_at;
  ok(await interestRows(owner), ['beach:true:0', 'food:true:0']);
  await admin("update private.user_interests set learned=0.4 where user_id=$1 and tag_slug='beach'", [owner]);
  const s2 = await setPrefs(['food'], 'solo');
  ok(s2.tags, ['food']); assert.equal(s2.traveler_type, 'solo'); assert.equal(s2.onboarded_at, onboarded, 'onboarded_at kept on later saves');
  ok((await interestRows(owner)).map(r => r.replace(/:0\.4\d*$/, ':0.4')), ['beach:false:0.4', 'food:true:0'], 'unpicked tag keeps learned weight');
  const s3 = await setPrefs([], 'solo');
  ok(s3.tags, []);
  ok((await interestRows(owner)).map(r => r.replace(/:0\.4\d*$/, ':0.4')), ['beach:false:0.4'], 'picked=false & learned=0 rows deleted');
  const s4 = await setPrefs(['beach'], null);
  ok(s4.tags, ['beach']); assert.equal(s4.traveler_type, null);
  assert.ok(String((await interestRows(owner))[0]).startsWith('beach:true:0.4'), 'picking again keeps learned');
  await setPrefs(SLUGS.slice(0, 8), 'friends'); // eight is the maximum
  assert.equal((await prefs()).tags.length, 8); checks++;
  // Optional argument and null tag list.
  assert.deepEqual((await db.query("select public.set_feed_preferences('{food}'::text[], 'family') as r")).rows[0].r.tags, ['food']); checks++;
  ok((await db.query('select public.set_feed_preferences(null, null, false) as r')).rows[0].r.tags, [], 'null tag list = empty');
  // Skip.
  await setPrefs(['food', 'trekking'], 'family');
  const sk = await setPrefs([], null, true);
  assert.equal(sk.traveler_type, null); assert.equal(sk.onboarded_at, null); assert.ok(sk.skipped_at); ok(sk.tags, []);
  assert.ok((await interestRows(owner)).every(r => r.includes(':false:')), 'skip clears every pick'); checks++;
  const after = await setPrefs(['food'], 'solo');
  assert.equal(after.skipped_at, null); assert.ok(after.onboarded_at); checks++;
  // Invalid input changes nothing.
  const snapshot = async () => JSON.stringify([await prefs(), await interestRows(owner)]);
  const baseline = await snapshot();
  const sqlBad = [
    `select public.set_feed_preferences(array[${SLUGS.slice(0, 9).map(s => `'${s}'`).join(',')}]::text[], null, false)`,
    "select public.set_feed_preferences('{beach,beach}'::text[], null, false)",
    "select public.set_feed_preferences('{nope}'::text[], null, false)",
    "select public.set_feed_preferences('{beach}'::text[], 'robot', false)",
    "select public.set_feed_preferences(array['beach',null]::text[], null, false)",
    "select public.set_feed_preferences('{beach}'::text[], null, true)",
    "select public.set_feed_preferences('{}'::text[], 'solo', true)",
    "select public.set_feed_preferences('{{beach},{food}}'::text[], null, false)",
  ];
  for (const sql of sqlBad) await rejects(db.exec(sql), '22023');
  await admin("update public.interest_tags set active=false where slug='offbeat'");
  await rejects(db.exec("select public.set_feed_preferences('{offbeat}'::text[], null, false)"), '22023');
  await admin("update public.interest_tags set active=true where slug='offbeat'");
  assert.equal(await snapshot(), baseline, 'invalid preferences wrote nothing'); checks++;
  // Isolation.
  await act('authenticated', other);
  ok(await prefs(), empty, 'other user sees none of the owner prefs');
  await setPrefs(['nightlife'], 'friends');
  await act('authenticated', owner);
  assert.equal(JSON.stringify(await prefs()), JSON.stringify(JSON.parse(baseline)[0])); checks++;
  ok(await interestRows(other), ['nightlife:true:0']);
  // Identity checks.
  await act('anon');
  await rejects(db.query('select public.get_feed_preferences()'), '42501');
  await rejects(db.query("select public.set_feed_preferences('{beach}'::text[], null, false)"), '42501');
  await act('authenticated', '');
  await rejects(db.query('select public.get_feed_preferences()'), '28000');
  await rejects(db.query("select public.set_feed_preferences('{beach}'::text[], null, false)"), '28000');
  // Profile delete cascades both private tables.
  await act('authenticated', third); await setPrefs(['food'], 'solo');
  assert.equal((await admin('select count(*)::int as n from private.user_preferences where user_id=$1', [third])).rows[0].n, 1);
  await admin('delete from auth.users where id=$1', [third]);
  assert.equal((await admin('select count(*)::int as n from public.profiles where id=$1', [third])).rows[0].n, 0);
  for (const t of ['user_preferences', 'user_interests'])
    assert.equal((await admin(`select count(*)::int as n from private.${t} where user_id=$1`, [third])).rows[0].n, 0, `${t} cascaded`);
  checks += 3;

  // 5. ACL, ownership and drift (installed state) -------------------------
  await db.exec('reset role');
  const fnInfo = async sig => (await db.query(`select pg_get_userbyid(p.proowner) as owner, p.prosecdef as definer, p.proconfig @> array['search_path=""'] as pinned,
      (select coalesce(jsonb_agg(coalesce(r.rolname,'PUBLIC') || ':' || a.privilege_type || ':' || a.is_grantable order by r.rolname), '[]')
       from aclexplode(coalesce(p.proacl, acldefault('f', p.proowner))) a left join pg_roles r on r.oid=a.grantee where a.grantee <> p.proowner) as acl
    from pg_proc p where p.oid=$1::regprocedure`, [sig])).rows[0];
  const expected = [
    ['private.rec_uid()', 'postgres', true, ['rec_rpc:EXECUTE:false']],
    ['private.copy_journey_tags(uuid,uuid)', 'journey_rpc', true, ['customize_stops_rpc:EXECUTE:false']],
    ['private.get_feed_preferences()', 'rec_rpc', true, ['authenticated:EXECUTE:false']],
    ['private.set_feed_preferences(text[],text,boolean)', 'rec_rpc', true, ['authenticated:EXECUTE:false']],
    ['public.save_journey(jsonb)', 'journey_rpc', true, ['authenticated:EXECUTE:false']],
    ['public.copy_journey(uuid)', 'journey_rpc', true, ['authenticated:EXECUTE:false']],
    ['private.standalone_copy_journey_selected(uuid,uuid[],uuid)', 'customize_stops_rpc', true, ['authenticated:EXECUTE:false']],
    ['public.get_feed_preferences()', 'postgres', false, ['authenticated:EXECUTE:false']],
    ['public.set_feed_preferences(text[],text,boolean)', 'postgres', false, ['authenticated:EXECUTE:false']],
  ];
  for (const [sig, fnOwner, definer, acl] of expected) {
    const info = await fnInfo(sig);
    assert.equal(info.owner, fnOwner, `${sig} owner`); assert.equal(info.definer, definer, `${sig} security`);
    assert.equal(info.pinned, true, `${sig} search_path`);
    ok(info.acl, acl, `${sig} ACL`);
  }
  assert.equal((await db.query(`select count(*)::int as n from pg_proc where proowner in ('journey_rpc'::regrole,'rec_rpc'::regrole,'customize_stops_rpc'::regrole)
    and pg_get_functiondef(oid) ~* '"?\\mauth"?\\s*\\.\\s*"?uid"?\\s*\\('`)).rows[0].n, 0, 'execution-role bodies never name auth.uid()');
  ok((await db.query("select proconfig @> array['lock_timeout=5s'] as t from pg_proc where oid in ('public.save_journey(jsonb)'::regprocedure,'public.copy_journey(uuid)'::regprocedure,'private.set_feed_preferences(text[],text,boolean)'::regprocedure,'private.copy_journey_tags(uuid,uuid)'::regprocedure) order by oid")).rows.map(r => r.t).filter(Boolean).length >= 3, true);
  assert.equal((await db.query(`select count(*)::int as n from pg_auth_members m join pg_roles r on r.oid=m.member
    where m.roleid in ('journey_rpc'::regrole,'customize_stops_rpc'::regrole,'rec_rpc'::regrole)
      and (m.inherit_option or m.set_option or r.rolname in ('anon','authenticated','service_role'))`)).rows[0].n, 0, 'no leftover inherit/set memberships');
  assert.equal((await db.query(`select count(*)::int as n from pg_roles where rolname in ('rec_rpc','journey_rpc','customize_stops_rpc')
    and (rolcanlogin or rolinherit or rolsuper or rolcreatedb or rolcreaterole or rolbypassrls or rolreplication)`)).rows[0].n, 0);
  assert.equal((await db.query(`select has_schema_privilege('rec_rpc','private','CREATE') or has_schema_privilege('journey_rpc','private','CREATE')
    or has_schema_privilege('rec_rpc','public','CREATE') or has_schema_privilege('rec_rpc','auth','USAGE') as bad`)).rows[0].bad, false);
  ok((await db.query(`select c.relname, c.relrowsecurity as rls, pg_get_userbyid(c.relowner) as o from pg_class c
    where c.oid in ('public.interest_tags'::regclass,'public.journey_tags'::regclass,'private.editor_picks'::regclass,'private.user_preferences'::regclass,'private.user_interests'::regclass)
    order by c.relname`)).rows.map(r => `${r.relname}:${r.rls}:${r.o}`),
  ['editor_picks:true:postgres', 'interest_tags:true:postgres', 'journey_tags:true:postgres', 'user_interests:true:postgres', 'user_preferences:true:postgres']);
  assert.equal((await db.query('select count(*)::int as n from pg_proc where proowner=$1::regrole', ['rec_rpc'])).rows[0].n, 2); checks++;
  ok((await db.query("select oid::regprocedure::text as f from pg_proc where proowner='journey_rpc'::regrole order by 1")).rows.map(r => r.f),
    ['copy_journey(uuid)', 'private.copy_journey_tags(uuid,uuid)', 'private.journey_media_readable(text)', 'save_journey(jsonb)']);
  console.log(`PASS: recs v0 schema, save/copy tag semantics, feed preferences and ACLs (${checks} checks, offline PGlite).`);
} finally { await db.close(); }

// Drift / atomicity gates, each on its own database at the pre-recs state.
const FUNCS = ['public.save_journey(jsonb)', 'public.copy_journey(uuid)', 'private.standalone_copy_journey_selected(uuid,uuid[],uuid)'];
async function recsRejects(setupSql, pattern, { roleStays = false, skipMembers = false } = {}) {
  const g = await offlineDb();
  try {
    await migrations(g, n => n < RECS);
    if (setupSql) await g.exec(setupSql);
    const defs = async () => (await g.query(`select ${FUNCS.map(f => `md5(pg_get_functiondef('${f}'::regprocedure))`).join(',')}`)).rows[0];
    const before = await defs();
    await assert.rejects(g.exec(recsSql), pattern); checks++;
    await g.exec('rollback'); await g.exec('reset role');
    assert.deepEqual(await defs(), before, 'replaced functions rolled back');
    assert.equal((await g.query("select count(*)::int as n from pg_roles where rolname='rec_rpc'")).rows[0].n, roleStays ? 1 : 0, 'rec_rpc role rolled back');
    assert.equal((await g.query(`select to_regclass('public.interest_tags') is null and to_regclass('public.journey_tags') is null
      and to_regclass('private.user_preferences') is null and to_regclass('private.user_interests') is null and to_regclass('private.editor_picks') is null
      and to_regprocedure('private.copy_journey_tags(uuid,uuid)') is null and to_regprocedure('public.get_feed_preferences()') is null
      and to_regprocedure('private.rec_uid()') is null as clean`)).rows[0].clean, true, 'nothing created');
    if (!skipMembers) assert.equal((await g.query(`select count(*)::int as n from pg_auth_members where roleid in ('journey_rpc'::regrole,'customize_stops_rpc'::regrole)
      and (inherit_option or set_option) and member not in ('anon'::regrole,'authenticated'::regrole)`)).rows[0].n, 0, 'temporary memberships rolled back');
  } finally { await g.close(); }
}
for (const f of FUNCS)
  await recsRejects(`alter function ${f} set statement_timeout = '7s'`, /Function drift/);
await recsRejects('create role rec_rpc nologin', /Role rec_rpc already exists/, { roleStays: true });
await recsRejects('create role other_admin nologin superuser; set role other_admin;', /Run this migration as the owner of public\.journeys/);
// Membership guard: a row granted by the migration role to itself already exists.
for (const r of ['journey_rpc', 'customize_stops_rpc'])
  await recsRejects(`grant ${r} to current_user`, /Membership drift/, { skipMembers: true });
await recsRejects('grant journey_rpc to anon', /Recs drift: execution role attributes, membership/); // late verification failure
await recsRejects('grant customize_stops_rpc to authenticated', /Recs drift: execution role attributes, membership/);
console.log(`PASS: migration aborts atomically on function drift, existing rec_rpc, non-owner run and late verification drift (${checks} checks).`);

// Supabase-style default privileges must not leak onto the new tables or functions.
const defaults = await offlineDb();
try {
  await migrations(defaults, n => n < RECS);
  await defaults.exec(`alter default privileges in schema public grant all on tables to anon, authenticated, service_role;
    alter default privileges in schema public grant execute on functions to anon, authenticated, service_role;
    alter default privileges in schema private grant all on tables to anon, authenticated, service_role;
    alter default privileges in schema private grant execute on functions to anon, authenticated, service_role;`);
  await defaults.exec(recsSql);
  const q = async sql => (await defaults.query(sql)).rows[0].v;
  assert.equal(await q(`select bool_or(has_table_privilege(r,t,'INSERT,UPDATE,DELETE,TRUNCATE,REFERENCES,TRIGGER')) as v
    from unnest(array['anon','authenticated','service_role']) r cross join unnest(array['public.interest_tags','public.journey_tags']) t`), false);
  assert.equal(await q(`select bool_or(has_any_column_privilege(r,t,'SELECT,INSERT,UPDATE')) as v
    from unnest(array['anon','authenticated','service_role']) r cross join unnest(array['private.editor_picks','private.user_preferences','private.user_interests']) t`), false);
  assert.equal(await q(`select bool_or(has_function_privilege(r,f,'EXECUTE')) as v from unnest(array['anon','service_role']) r
    cross join unnest(array['public.get_feed_preferences()','public.set_feed_preferences(text[],text,boolean)','private.get_feed_preferences()','private.rec_uid()','private.copy_journey_tags(uuid,uuid)']) f`), false);
  assert.equal(await q(`select has_function_privilege('authenticated','private.rec_uid()','EXECUTE') or has_function_privilege('authenticated','private.copy_journey_tags(uuid,uuid)','EXECUTE') as v`), false);
  console.log('PASS: Supabase-style default privileges are stripped from the recs tables and functions.');
} finally { await defaults.close(); }
