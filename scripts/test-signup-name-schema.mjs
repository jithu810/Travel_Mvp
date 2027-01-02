// LOCAL ONLY: in-memory PGlite with synthetic accounts. No hosted DSNs, credentials or environment files.
// Covers signup_display_name: the typed name is stored at sign-up, a Google name is not, and no input stops a sign-up.
import assert from 'node:assert/strict';
import { readdir, readFile } from 'node:fs/promises';
import { migrationDirectory, migrations, offlineDb } from './lib/offline-db.mjs';

const THIS = (await readdir(migrationDirectory)).find(name => name.endsWith('_signup_display_name.sql'));
assert.ok(THIS, 'migration exists');
const sql = await readFile(new URL(THIS, migrationDirectory), 'utf8');
let checks = 0;
const eq = (actual, expected, message) => { assert.deepEqual(actual, expected, message); checks++; };
const uid = n => `72000000-0000-4000-8000-${String(n).padStart(12, '0')}`;
const username = id => 'traveler_' + id.replaceAll('-', '').slice(-21);

const db = await offlineDb();
try {
  const meta = async () => (await db.query(`select pg_get_userbyid(proowner) owner, prosecdef, proconfig, proacl::text acl,
    (select json_agg(json_build_array(tgname, tgrelid::regclass::text, tgenabled)) from pg_trigger where tgfoid = p.oid) triggers
    from pg_proc p where oid = 'public.handle_new_user()'::regprocedure`)).rows[0];
  const signUp = (n, data) => db.query('insert into auth.users(id, raw_user_meta_data) values ($1, $2::jsonb)', [uid(n), data === undefined ? null : JSON.stringify(data)]);
  const profile = async n => (await db.query('select username, display_name from public.profiles where id = $1', [uid(n)])).rows[0];

  await migrations(db, name => name < THIS);
  const before = await meta();
  await signUp(1, { display_name: 'Early User' });
  await db.exec(sql);
  eq(await meta(), before, 'owner, security, grants and trigger stay');
  eq((await profile(1)).display_name, null, 'existing profiles are not changed');

  const cases = [
    [{ display_name: 'Asha Example' }, 'Asha Example', 'typed name'],
    [{ display_name: '  Asha  ' }, 'Asha', 'trimmed'],
    [{ full_name: 'Google Name', name: 'Google Name', avatar_url: 'https://example.test/a.jpg' }, null, 'a Google name stays private'],
    [{ display_name: '   ' }, null, 'blank'], [{ display_name: null }, null, 'null'], [{}, null, 'no name'], [undefined, null, 'no metadata'],
    [{ display_name: 'x'.repeat(500) }, 'x'.repeat(80), 'long name is cut, the sign-up works'],
    [{ display_name: 'x'.repeat(79) + ' tail' }, 'x'.repeat(79), 'no space is left at the cut'],
    [{ display_name: '🌍'.repeat(90) }, '🌍'.repeat(80), 'characters, not bytes'],
    [{ display_name: 'Typed', full_name: 'Google Name' }, 'Typed', 'both keys: only the typed name'],
    [{ display_name: { a: 1 } }, null, 'an object'], [{ display_name: 42 }, null, 'a number'],
    [{ display_name: String.fromCodePoint(9, 10, 0xa0, 0x200b, 0x3000) }, null, 'only invisible characters'],
    [{ display_name: 'Asha' + String.fromCodePoint(10, 0xa0) + 'Example' }, 'Asha Example', 'a line break becomes one space'],
    [{ display_name: String.fromCodePoint(0x1f468, 0x200d, 0x1f467) }, String.fromCodePoint(0x1f468, 0x200d, 0x1f467), 'a joined emoji stays whole'],
    [[1, 2], null, 'metadata that is not an object'],
  ];
  for (const [index, [data, expected, message]] of cases.entries()) {
    const n = index + 10;
    await signUp(n, data);
    eq(await profile(n), { username: username(uid(n)), display_name: expected }, message);
  }
  eq((await db.query('select count(*)::int n from private.app_notifications where recipient_id = $1', [uid(10)])).rows[0].n, 1, 'the welcome message is still sent');
  await assert.rejects(db.exec(sql), /reviewed baseline/); checks++;
} finally { await db.close(); }
console.log(`signup display name: ${checks} checks passed`);
