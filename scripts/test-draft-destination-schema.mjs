import assert from 'node:assert/strict';
import { offlineDb, migrations, migrationDirectory } from './lib/offline-db.mjs';
import { readdir, readFile } from 'node:fs/promises';

// save_journey: a private draft may have no destination. Offline PGlite chain, synthetic ids only;
// no environment files, hosted databases or credentials.
const names = (await readdir(migrationDirectory)).filter(n => n.endsWith('.sql')).sort();
const THIS = names.find(n => n.endsWith('_draft_without_destination.sql'));
assert.ok(THIS, 'draft-without-destination migration exists');
const sql = await readFile(new URL(THIS, migrationDirectory), 'utf8');
const SIG = 'public.save_journey(jsonb)';

const owner = '10000000-0000-0000-0000-000000000001';
const other = '10000000-0000-0000-0000-000000000002';
const jid = n => `20000000-0000-0000-0000-${String(n).padStart(12, '0')}`;
const sid = n => `30000000-0000-0000-0000-${String(n).padStart(12, '0')}`;
const stop = n => ({ id: sid(n), sequence: 1, name: 'Cliff', description: '', latitude: 8.7,
  longitude: 76.7, mapbox_place_id: null, photo_path: null, rating: 4, day_number: 1 });
// No destination keys at all.
const input = n => ({ id: jid(n), title: 'Untitled route', description: '', traveler_type: 'solo',
  duration_days: 2, status: 'draft', updated_at: null, cover_image_path: null, stops: [stop(n)] });
const NONE = { destination_slug: null, destination_name: null, destination_latitude: null, destination_longitude: null };
const NAMED = { destination_slug: 'kyoto-japan', destination_name: 'Kyoto', destination_latitude: 35.0, destination_longitude: 135.77 };

let checks = 0;
async function rejects(promise, code) {
  await assert.rejects(promise, error => error.code === code, `expected ${code}`); checks++;
}
const ok = (actual, expected, message) => { assert.deepEqual(actual, expected, message); checks++; };

const functionState = async d => (await d.query(`select pg_get_userbyid(p.proowner) as owner, p.prosecdef as definer,
  p.proconfig as config, p.proacl::text as acl, replace(pg_get_functiondef(p.oid), chr(13), '') as def,
  md5(replace(pg_get_functiondef(p.oid), chr(13), '')) as md5 from pg_proc p where p.oid='${SIG}'::regprocedure`)).rows[0];
const memberships = async d => (await d.query(`select roleid::regrole::text as role, member::regrole::text as member,
  grantor::regrole::text as grantor, admin_option, inherit_option, set_option from pg_auth_members order by 1,2,3`)).rows;

// 1. Install: only the one branch changes; owner, ACL, config and memberships stay.
const db = await offlineDb();
let cur = ['anon', ''];
async function act(role, user = '') {
  cur = [role, user];
  await db.exec('reset role');
  await db.query("select set_config('request.jwt.claim.sub',$1,false)", [user]);
  await db.exec(`set role ${role}`);
}
async function admin(query, params = []) {
  await db.exec('reset role');
  try { return await db.query(query, params); } finally { await act(...cur); }
}
const save = async p => (await db.query('select public.save_journey($1::jsonb) as result', [JSON.stringify(p)])).rows[0].result;
const row = async id => (await admin(`select status, title, destination_slug, destination_name, destination_latitude,
  destination_longitude, published_at is not null as published from public.journeys where id=$1`, [id])).rows[0];
const destination = async id => {
  const r = await row(id);
  return { destination_slug: r.destination_slug, destination_name: r.destination_name,
    destination_latitude: r.destination_latitude, destination_longitude: r.destination_longitude };
};
const tagsOf = async id => (await admin('select tag_slug from public.journey_tags where journey_id=$1 order by 1', [id])).rows.map(r => r.tag_slug);
const snapshot = async id => JSON.stringify([
  (await admin('select * from public.journeys where id=$1', [id])).rows,
  (await admin('select * from public.journey_stops where journey_id=$1 order by sequence', [id])).rows,
  await tagsOf(id)]);
// A rejected save must leave the journey (or its absence) exactly as it was.
async function refused(payload, code = '22023') {
  const before = await snapshot(payload.id);
  await rejects(save({ ...payload, title: 'Must not persist' }), code);
  ok(await snapshot(payload.id), before, 'rejected save wrote nothing');
}

try {
  await migrations(db, n => n < THIS);
  const before = await functionState(db);
  const membersBefore = await memberships(db);
  ok(before.md5, '4550a26f13f8410a5884afdce6a717c7', 'pre-state is the recorded live definition');
  await db.exec(sql);
  await migrations(db, n => n > THIS);
  const after = await functionState(db);
  ok([after.owner, after.definer, after.config, after.acl], [before.owner, before.definer, before.config, before.acl], 'owner, ACL and config unchanged');
  ok([after.owner, after.definer], ['journey_rpc', true]);
  ok(await memberships(db), membersBefore, 'memberships restored');
  const oldBranch = "  elsif dest_name is null then raise exception 'Invalid destination' using errcode = '22023'; end if;\n";
  const newBranch = "  elsif dest_name is null and not (desired_status = 'draft' and payload->>'destination_slug' is null\n"
    + "    and payload->>'destination_latitude' is null and payload->>'destination_longitude' is null) then\n"
    + "    raise exception 'Invalid destination' using errcode = '22023'; end if;\n";
  ok(before.def.split(oldBranch).length, 2, 'old branch occurs once');
  ok(after.def, before.def.replace(oldBranch, newBranch), 'only the destination branch differs from recs v0');
  ok(sql.match(/--\s+public\.save_journey\(jsonb\)\s+([0-9a-f]{32})/)?.[1], after.md5, 'recorded md5 matches the installed definition');

  // 2. Behaviour ----------------------------------------------------------
  await db.query('insert into auth.users(id) values($1),($2)', [owner, other]);
  await act('anon');
  await rejects(save(input(1)), '42501');
  await act('authenticated', '');
  await rejects(save(input(1)), '28000');
  await act('authenticated', owner);

  // Draft without destination: keys absent, and keys present as JSON null.
  const first = await save(input(1));
  ok(first.status, 'draft');
  ok(await destination(jid(1)), NONE, 'all destination columns null');
  const explicit = await save({ ...input(2), ...NONE, stops: [] });
  ok(await destination(jid(2)), NONE);
  ok(explicit.status, 'draft');

  // Re-save with the returned version; stale or missing versions still conflict.
  const second = await save({ ...input(1), title: 'Renamed', updated_at: first.updated_at, tags: ['food', 'beach'] });
  ok((await row(jid(1))).title, 'Renamed');
  await refused({ ...input(1), updated_at: first.updated_at }, '40001');
  await refused(input(1), '40001');
  const third = await save({ ...input(1), updated_at: second.updated_at });
  ok(await tagsOf(jid(1)), ['beach', 'food'], 'absent tags key keeps tags');
  ok(await destination(jid(1)), NONE);

  // Publishing without a destination is refused, for a new and an existing journey.
  await refused({ ...input(3), status: 'published' });
  ok(await row(jid(3)), undefined, 'nothing created');
  await refused({ ...input(1), updated_at: third.updated_at, status: 'published' });
  await refused({ ...input(1), ...NONE, updated_at: third.updated_at, status: 'published' });

  // Half destinations stay invalid on drafts.
  for (const bad of [{ destination_slug: 'atlantis' }, { destination_slug: '' }, { destination_latitude: 10 },
    { destination_longitude: 76 }, { destination_latitude: 10, destination_longitude: 76 }, { destination_latitude: '' },
    { destination_slug: 'atlantis', destination_name: null }, { destination_name: '' }, { destination_name: 'Kyoto' },
    { ...NAMED, destination_slug: null }]) {
    await refused({ ...input(1), ...bad, updated_at: third.updated_at });
    await refused({ ...input(3), ...bad });
  }
  for (const status of [null, 'private', '']) await refused({ ...input(3), status });

  // Another user cannot save it, with or without its version.
  await act('authenticated', other);
  await refused({ ...input(1), updated_at: third.updated_at }, '40001');
  await refused(input(1), '23505');
  await act('authenticated', owner);

  // Later gains a destination and publishes; tags still kept.
  const named = await save({ ...input(1), ...NAMED, updated_at: third.updated_at });
  ok(await destination(jid(1)), NAMED);
  const published = await save({ ...input(1), ...NAMED, updated_at: named.updated_at, status: 'published' });
  ok([(await row(jid(1))).status, (await row(jid(1))).published], ['published', true]);
  ok(await tagsOf(jid(1)), ['beach', 'food']);
  await refused({ ...input(1), updated_at: published.updated_at, status: 'published' });

  // Known slug behaves as before (fixed coordinates, no name needed).
  await save({ ...input(4), destination_slug: 'goa', status: 'published' });
  ok(await destination(jid(4)), { destination_slug: 'goa', destination_name: 'Goa', destination_latitude: 15.49, destination_longitude: 73.83 });
  const goa = await save({ ...input(5), destination_slug: 'goa' });
  // A draft that has a destination can be saved with none.
  await save({ ...input(5), updated_at: goa.updated_at });
  ok(await destination(jid(5)), NONE);
  const live = await save({ ...input(6), ...NAMED, status: 'published' });
  ok(await destination(jid(6)), NAMED);

  // Public visibility (RLS listing as anon and as another user).
  const visible = async (role, user, id) => {
    await act(role, user);
    const n = (await db.query(`select (select count(*) from public.journeys where id=$1)::int as journeys,
      (select count(*) from public.journeys where status='published' and id=$1)::int as listed,
      (select count(*) from public.journey_stops where journey_id=$1)::int as stops`, [id])).rows[0];
    await act('authenticated', owner);
    return n;
  };
  const HIDDEN = { journeys: 0, listed: 0, stops: 0 };
  ok(await visible('anon', '', jid(6)), { journeys: 1, listed: 1, stops: 1 }, 'published journey is listed');
  const unpublished = await save({ ...input(6), updated_at: live.updated_at });
  ok(unpublished.status, 'draft');
  ok(await row(jid(6)), { status: 'draft', title: 'Untitled route', ...NONE, published: false }, 'unpublished, no destination');
  for (const [role, user] of [['anon', ''], ['authenticated', other]]) {
    ok(await visible(role, user, jid(6)), HIDDEN, 'no longer public');
    ok(await visible(role, user, jid(2)), HIDDEN, 'destinationless draft is private');
  }

  // Legacy published row without any destination (inserted as owner SQL; save_journey cannot produce it).
  await admin(`insert into public.journeys(id,user_id,title,traveler_type,duration_days,status,published_at)
    values($1,$2,'Legacy route','solo',2,'published',now())`, [jid(7), owner]);
  await admin(`insert into public.journey_stops(id,journey_id,sequence,name,latitude,longitude)
    values($1,$2,1,'Cliff',8.7,76.7)`, [sid(7), jid(7)]);
  await act('authenticated', other);
  const copied = (await db.query('select public.copy_journey($1) as id', [jid(7)])).rows[0].id;
  await rejects(db.query('select public.copy_journey_selected($1,$2::uuid[],$3)', [jid(7), [sid(7)], jid(8)]), '22023');
  ok(await row(copied), { status: 'draft', title: 'Legacy route', ...NONE, published: false }, 'copy is a private draft');
  ok(await visible('anon', '', copied), HIDDEN);
  await act('authenticated', owner);

  console.log(`PASS: draft without destination, rejections and unchanged function contract (${checks} checks, offline PGlite).`);
} finally { await db.close(); }

// 3. Refusals: each on its own database at the previous state; nothing changes.
async function migrationRejects(setupSql, pattern) {
  const g = await offlineDb();
  try {
    await migrations(g, n => n < THIS);
    if (setupSql) await g.exec(setupSql);
    await g.exec('reset role');
    const state = async () => [await functionState(g), await memberships(g)];
    const before = await state();
    if (setupSql?.includes('set role other_admin')) await g.exec('set role other_admin');
    await assert.rejects(g.exec(sql), pattern); checks++;
    await g.exec('rollback'); await g.exec('reset role');
    ok(await state(), before, 'function and memberships untouched');
  } finally { await g.close(); }
}
await migrationRejects(`alter function ${SIG} set statement_timeout = '7s'`, /Function drift/);
await migrationRejects('create role other_admin nologin superuser; set role other_admin', /Run this migration as the owner of public\.journeys/);
await migrationRejects('grant journey_rpc to current_user', /Membership drift/);
await migrationRejects(`grant execute on function ${SIG} to anon`, /Draft destination drift/);
// 4. Live-style installer: NOSUPERUSER owner of public.journeys, holding journey_rpc only through a superuser-granted
// admin row (inherit false, set false), as read from the live project.
async function installer(holdsJourneyRpc) {
  const g = await offlineDb();
  await migrations(g, n => n < THIS);
  await g.exec(`create role installer nologin nosuperuser nocreatedb createrole nobypassrls;
    alter table public.journeys owner to installer;
    grant usage, create on schema public to installer;
    grant authenticated to installer with inherit false, set true;`);
  if (holdsJourneyRpc) await g.exec('grant journey_rpc to installer with admin true, inherit false, set false');
  return g;
}
const live = await installer(true);
try {
  const before = await functionState(live);
  const membersBefore = await memberships(live);
  ok(membersBefore.filter(m => m.member === 'installer' && m.role === 'journey_rpc')
    .map(m => [m.grantor, m.admin_option, m.inherit_option, m.set_option]), [['postgres', true, false, false]], 'live membership shape');
  await live.exec('set session authorization installer');
  ok((await live.query(`select current_user as name, rolsuper as super, pg_has_role('journey_rpc','USAGE') as inherits
    from pg_roles where rolname=current_user`)).rows[0], { name: 'installer', super: false, inherits: false });
  await live.exec(sql);
  ok((await live.query('select current_user as name')).rows[0].name, 'installer', 'role restored after the smoke test');
  await live.exec('reset session authorization');
  const after = await functionState(live);
  ok([after.owner, after.definer, after.config, after.acl], [before.owner, before.definer, before.config, before.acl]);
  ok(after.owner, 'journey_rpc');
  ok(after.md5, '7ce6a0f8973f1eb400acb530cb655023');
  ok(await memberships(live), membersBefore, 'membership rows unchanged');
} finally { await live.close(); }
// Control: without that row the same installer cannot install, so the run above does not rely on superuser rights.
const bare = await installer(false);
try {
  await bare.exec('set session authorization installer');
  await rejects(bare.exec(sql), '42501');
} finally { await bare.close(); }
console.log(`PASS: non-superuser installer with the live membership shape (${checks} checks).`);

const twice = await offlineDb();
try {
  await migrations(twice);
  await assert.rejects(twice.exec(sql), /Function drift/); checks++;
} finally { await twice.close(); }
console.log(`PASS: migration aborts on function drift, non-owner run, membership or ACL drift and re-run (${checks} checks).`);
