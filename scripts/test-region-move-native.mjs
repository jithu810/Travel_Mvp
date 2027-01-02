// Opt-in, synthetic-only rehearsal of docs/mumbai-move.md. Starts its OWN temporary PostgreSQL 17 server on 127.0.0.1 with the
// portable programs in .local-tests and removes it afterwards; the shared test cluster, environment files and hosted databases
// are never touched. Two databases stand in for the old and the new project.
import assert from 'node:assert/strict';
import { randomBytes } from 'node:crypto';
import { spawnSync } from 'node:child_process';
import { createServer } from 'node:net';
import { mkdtemp, readFile, readdir, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { fixtureSql, migrationDirectory } from './lib/offline-db.mjs';
import { backup, copyInto, differences, emptyTarget, fingerprint, isPlatform, runTool } from './lib/region-move.mjs';

if (process.argv[2] !== '--run-synthetic-fixtures') throw new Error('Usage: node scripts/test-region-move-native.mjs --run-synthetic-fixtures');
const bin = fileURLToPath(new URL('../.local-tests/customize-stops-pg/pgsql/bin', import.meta.url));
const home = await mkdtemp(join(tmpdir(), 'region-move-test-')), data = join(home, 'data'), folder = join(home, 'backup');
const port = await new Promise((resolve, reject) => { const probe = createServer().once('error', reject).listen(0, '127.0.0.1', () => { const { port: free } = probe.address(); probe.close(() => resolve(free)); }); });
const suffix = randomBytes(4).toString('hex'), owner = `move_owner_${suffix}`, oldDb = `move_old_${suffix}`, newDb = `move_new_${suffix}`;
const at = (database, user = 'test_admin') => ({ host: '127.0.0.1', port, user, database });
const exec = async (database, input, user) => (await runTool(bin, 'psql', at(database, user), ['--no-psqlrc', '--quiet', '--tuples-only', '--no-align', '-v', 'ON_ERROR_STOP=1'], { input })).trim();
let checks = 0;
const ok = (value, message) => { assert.ok(value, message); checks++; };

try {
  const server = (tool, args) => assert.equal(spawnSync(join(bin, `${tool}.exe`), args, { stdio: 'ignore', windowsHide: true }).status, 0, `${tool} failed`);
  server('initdb', ['-D', data, '-U', 'test_admin', '--auth=trust', '-E', 'UTF8', '--locale=C', '--no-sync']);
  server('pg_ctl', ['start', '-w', '-t', '30', '-D', data, '-l', join(home, 'server.log'), '-o', `-p ${port} -h 127.0.0.1 -c fsync=off`]);
  for (const role of ['anon', 'authenticated', 'service_role']) await exec('postgres', `create role ${role} nologin`);
  // Like the hosted postgres role: not a superuser, may create roles and may switch triggers off while loading.
  await exec('postgres', `create role ${owner} login createrole nosuperuser; grant anon, authenticated, service_role to ${owner} with admin option; grant set on parameter session_replication_role to ${owner};`);
  const fixture = fixtureSql.replace(/create role \w+ nologin;/g, '').replace('create table auth.users(id uuid primary key,raw_user_meta_data jsonb);', `create table auth.users(id uuid primary key, email text, encrypted_password text, raw_user_meta_data jsonb default '{}', raw_app_meta_data jsonb default '{}', is_anonymous boolean default false, email_confirmed_at timestamptz, phone_confirmed_at timestamptz, confirmed_at timestamptz generated always as (least(email_confirmed_at, phone_confirmed_at)) stored);
    create table auth.identities(id uuid primary key default gen_random_uuid(), provider text, user_id uuid references auth.users, identity_data jsonb, email text generated always as (lower(identity_data->>'email')) stored);
    create table auth.sessions(id uuid primary key default gen_random_uuid(), user_id uuid);`);
  const own = `do $o$ declare r record; begin
    for r in select format('alter schema %I owner to ${owner}', nspname) s from pg_namespace where nspname in ('auth','storage','realtime') loop execute r.s; end loop;
    for r in select format('alter table %s owner to ${owner}', c.oid::regclass) s from pg_class c join pg_namespace n on n.oid = c.relnamespace where n.nspname in ('auth','storage','realtime') and c.relkind in ('r','p') loop execute r.s; end loop;
    for r in select format('alter function %s owner to ${owner}', p.oid::regprocedure) s from pg_proc p join pg_namespace n on n.oid = p.pronamespace where n.nspname in ('auth','storage','realtime') loop execute r.s; end loop; end $o$;`;
  for (const name of [oldDb, newDb]) { await exec('postgres', `create database ${name} owner ${owner}`); await exec(name, fixture); await exec(name, own); }
  // The new project starts with wider default permissions than the old one.
  await exec(newDb, `alter default privileges for role ${owner} in schema public grant all on tables to anon, authenticated, service_role; alter default privileges for role ${owner} in schema public grant all on functions to anon, authenticated, service_role;`);

  const names = (await readdir(migrationDirectory)).filter(name => name.endsWith('.sql')).sort();
  const skipped = [];
  for (const name of names) {
    try { await exec(oldDb, `begin;\n${await readFile(new URL(name, migrationDirectory), 'utf8').then(sql => sql.replace(/^\s*(begin|commit);\s*$/gim, ''))}\ncommit;`, owner); }
    catch (error) { skipped.push(`${name}: ${error.message.slice(0, 160)}`); }
  }
  console.log(`${names.length - skipped.length} of ${names.length} migrations installed in the stand-in for the old project`);
  skipped.forEach(line => console.log(`  not installed: ${line}`));
  await exec(oldDb, `create schema if not exists supabase_migrations; create table if not exists supabase_migrations.schema_migrations(version text primary key, name text); insert into supabase_migrations.schema_migrations values ('1','core') on conflict do nothing;`, owner);

  const id = n => `b1000000-0000-4000-8000-${String(n).padStart(12, '0')}`;
  await exec(oldDb, `insert into auth.users(id,email,encrypted_password,raw_user_meta_data,email_confirmed_at) select ('b1000000-0000-4000-8000-' || lpad(n::text,12,'0'))::uuid, 'person'||n||'@example.test', 'synthetic-hash-'||n, jsonb_build_object('display_name', 'Zoë O''Brien '||n), now() from generate_series(1,5) n;
    insert into auth.identities(provider,user_id,identity_data) select 'email', id, jsonb_build_object('email', upper(email)) from auth.users where email < 'person4';
    insert into auth.sessions(user_id) select id from auth.users;`, owner);
  await exec(oldDb, `insert into public.journeys(user_id,title,description,destination_slug,traveler_type,duration_days,status,published_at) select '${id(1)}', 'Trip '||n, E'Line one\\nTab\\there \\\\ slash; $q$ ""', 'goa', 'solo', 2, 'published', now() from generate_series(1,40) n;
    insert into public.journey_stops(journey_id,name,sequence) select id, 'Stop ☕', 1 from public.journeys;`, owner);
  const pushTable = await exec(oldDb, "select to_regclass('private.push_settings') is not null");
  if (pushTable === 't') await exec(oldDb, 'update private.push_settings set enabled = true', owner);

  await exec(oldDb, `do $x$ begin execute 'create function public.windows_lines() returns int language sql as ' || quote_literal('select 1' || chr(13) || chr(10) || '+ 1'); end $x$;`, owner);
  // Both databases share their roles here, so the setting is changed between the backup and the copy.
  const source = at(oldDb, owner), target = at(newDb, owner);
  const oldPrint = await fingerprint(bin, source);
  const extras = await backup(bin, source, folder);
  ok(extras.triggers.length >= 1, 'the sign-up trigger is captured');
  ok(extras.policies.some(sql => sql.includes('storage.objects')), 'storage rules are captured');
  await assert.rejects(backup(bin, source, folder), /EEXIST/, 'an existing backup is never overwritten'); checks++;

  // A failing copy leaves nothing behind.
  await exec(newDb, `create function public.refuse() returns trigger language plpgsql as $$ begin raise exception 'stop'; end $$; create table public.in_the_way(id int);`, owner);
  await exec('postgres', 'alter role journey_rpc inherit; alter role chat_rpc inherit');
  let recorded = 0;
  await assert.rejects(copyInto(bin, target, folder, () => { recorded++; }), /not empty/); ok(recorded === 0, 'a refused copy is not recorded');
  await assert.rejects(emptyTarget(bin, target), /does not look like our copy/); checks++;
  await exec(newDb, 'drop table public.in_the_way; drop function public.refuse();', owner);

  await copyInto(bin, target, folder, () => { recorded++; }); ok(recorded === 1, 'a started copy is recorded');
  ok(await exec('postgres', `select string_agg(rolname || rolinherit::text, ',' order by rolname) from pg_roles where rolname in ('chat_rpc','journey_rpc')`) === 'chat_rpcfalse,journey_rpcfalse', 'role settings are restored');
  const newPrint = await fingerprint(bin, target);
  const found = differences(oldPrint, newPrint);
  assert.deepEqual(found, [], `differences:\n${found.join('\n')}`); checks++;
  console.log('rows compared:', Object.values(newPrint.rows).reduce((sum, [n]) => sum + n, 0), 'in', Object.keys(newPrint.rows).length, 'tables');
  ok(await exec(newDb, 'select count(*) from auth.sessions') === '0', 'login sessions are not copied');
  if (pushTable === 't') ok(await exec(newDb, 'select bool_or(enabled) from private.push_settings') === 'f', 'push stays off');
  ok(await exec(newDb, `insert into auth.users(id,email,raw_user_meta_data) values ('${id(99)}','new@example.test','{}'); select count(*) from public.profiles where id = '${id(99)}'`, owner) === '1', 'a new sign-up gets a profile');
  await assert.rejects(copyInto(bin, target, folder), /not empty/, 'a second copy is refused'); checks++;

  // The comparison must notice each kind of loss.
  for (const [what, sql, expected] of [
    ['a changed row', `update public.journeys set title = 'changed' where ctid = (select min(ctid) from public.journeys)`, /rows: public\.journeys differs/],
    ['a wider permission', 'grant delete on public.journeys to anon', /tables: public\.journeys differs/],
    ['a missing storage rule', `do $d$ declare p text; begin select policyname into p from pg_policies where schemaname = 'storage' limit 1; execute format('drop policy %I on storage.objects', p); end $d$`, /policies: storage\.objects .* missing/],
    ['a missing trigger', 'drop trigger on_auth_user_created on auth.users', /triggers: auth\.users .* missing/],
  ]) { await exec(newDb, sql, owner); ok(differences(oldPrint, await fingerprint(bin, target)).some(line => expected.test(line)), `the comparison notices ${what}`); }
  for (const [what, sql, expected] of [
    ['a default permission outside a schema', `alter default privileges for role ${owner} revoke execute on functions from public`, /default_privileges: .*everywhere/],
    ['a role membership', `grant authenticated to journey_rpc`, /roles: journey_rpc differs/],
    ['access rules switched off', 'alter table storage.objects disable row level security', /platform_rls: storage\.objects differs/],
    ['a moved sequence', `select setval('private.push_outbox_id_seq', 9999)`, /sequences: private\.push_outbox_id_seq differs/],
  ]) { await exec(newDb, sql, owner); ok(differences(oldPrint, await fingerprint(bin, target)).some(line => expected.test(line) && !isPlatform(line)), `the comparison notices ${what}`); }
  await assert.rejects(backup(bin, target, join(home, 'other')), /does not handle these.*journey_rpc.*outside a schema/); checks++;
  await exec(newDb, `revoke authenticated from journey_rpc; alter default privileges for role ${owner} grant execute on functions to public; alter table storage.objects enable row level security`, owner);

  await exec(newDb, 'grant select on auth.users to anon', owner);
  ok(differences(oldPrint, await fingerprint(bin, target)).some(line => /platform_access: auth\.users WIDER added: anon SELECT/.test(line) && !isPlatform(line)), 'the comparison notices wider access to a Supabase schema');
  await exec(newDb, 'revoke select on auth.users from anon', owner);
  const access = rights => ({ platform_access: { x: rights } });
  ok(differences(access(['anon SELECT', 'anon INSERT']), access(['anon SELECT'])).every(isPlatform), 'narrower access is only shown');
  ok(!isPlatform(differences({ extensions: { a: [1] } }, { extensions: {} })[0]), 'a missing extension is a real difference');

  // Switch day: remove the first copy, then make a fresh one.
  await exec(newDb, 'update private.push_settings set enabled = true', owner);
  await assert.rejects(emptyTarget(bin, target), /looks live/); checks++;
  await exec(newDb, 'update private.push_settings set enabled = false', owner);
  await emptyTarget(bin, target);
  ok(await exec(newDb, 'select count(*) from auth.users') === '0', 'the accounts are removed');
  await exec(oldDb, `update auth.users set raw_user_meta_data = '{"display_name":"later"}' where id = '${id(1)}'`, owner);
  const laterPrint = await fingerprint(bin, source), fresh = join(home, 'backup-2');
  await backup(bin, source, fresh); await copyInto(bin, target, fresh);
  assert.deepEqual(differences(laterPrint, await fingerprint(bin, target)), []); checks++;

  // Error text never carries row values.
  await assert.rejects(runTool(bin, 'psql', target, ['-v', 'ON_ERROR_STOP=1'], { input: `select 'private@example.test'::uuid` }), error => /invalid input/.test(error.message) && !error.message.includes('private@')); checks++;
  console.log(`region move rehearsal passed: ${checks} checks`);
} finally {
  spawnSync(join(bin, 'pg_ctl.exe'), ['stop', '-w', '-m', 'immediate', '-D', data], { stdio: 'ignore', windowsHide: true });
  await rm(home, { recursive: true, force: true, maxRetries: 5, retryDelay: 300 });
}
