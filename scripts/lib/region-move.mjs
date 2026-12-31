// Backup, copy and comparison for moving the database to another Supabase project (docs/mumbai-move.md).
// Uses pg_dump and psql only. The source is only ever read.
import { spawn } from 'node:child_process';
import { mkdir, readFile, writeFile } from 'node:fs/promises';
import { join } from 'node:path';

export const OUR_SCHEMAS = ['public', 'private', 'supabase_migrations'];
export const AUTH_TABLES = ['auth.users', 'auth.identities']; // Not sessions or tokens: everyone logs in again.
const ours = "('public','private')";
const list = names => names.map(name => `'${name}'`).join(',');

/** connection: { host, port, user, database, password?, ca? }. With ca (certificate file) the server must prove who it is. The password goes through the environment, never the command line. */
export function runTool(bin, tool, connection, args, { input } = {}) {
  const clean = Object.fromEntries(Object.entries(process.env).filter(([key]) => !/^PG/i.test(key)));
  const env = { ...clean, PGCONNECT_TIMEOUT: '15', PGCLIENTENCODING: 'UTF8', ...(connection.ca ? { PGSSLMODE: 'verify-full', PGSSLROOTCERT: connection.ca, PGREQUIREAUTH: 'scram-sha-256' } : { PGSSLMODE: 'disable' }), PGPASSFILE: join(bin, 'no-password-file'), ...(connection.password ? { PGPASSWORD: connection.password } : {}) };
  const target = ['-h', connection.host, '-p', String(connection.port), '-U', connection.user, '-d', connection.database, '--no-password'];
  return new Promise((resolve, reject) => {
    const child = spawn(join(bin, `${tool}${process.platform === 'win32' ? '.exe' : ''}`), [...target, ...args], { stdio: ['pipe', 'pipe', 'pipe'], windowsHide: true, env });
    const out = []; let err = '';
    child.stdout.on('data', chunk => out.push(chunk)); child.stderr.on('data', chunk => { err += chunk; });
    child.stdin.on('error', () => {});
    child.on('error', reject);
    // Only the message lines, without rejected input: DETAIL and CONTEXT can quote row values such as emails.
    child.on('close', code => code === 0 ? resolve(Buffer.concat(out).toString('utf8')) : reject(new Error(`${tool} failed: ${err.split(/\r?\n/).filter(line => /^(ERROR|FATAL|psql|pg_dump):/.test(line)).map(line => line.replace(/((?:invalid input|malformed|out of range)[^:]*: ).*/, '$1(hidden)')).slice(0, 3).join(' | ') || `exit code ${code}`}`)));
    child.stdin.end(input ?? '');
  });
}
const psqlArgs = ['--no-psqlrc', '--quiet', '--tuples-only', '--no-align', '-v', 'ON_ERROR_STOP=1'];
export const readOnly = async (bin, connection, sql) => (await runTool(bin, 'psql', connection, psqlArgs, { input: `begin transaction isolation level repeatable read read only;\nset local search_path = '';\n${sql};\ncommit;\n` })).trim();
const readJson = async (bin, connection, sql) => JSON.parse(await readOnly(bin, connection, sql));

/** Everything outside our own schemas that pg_dump does not include and does not mention. */
const extrasSql = `select pg_catalog.json_build_object(
  'roles', (select coalesce(json_agg(rolname order by rolname),'[]') from pg_roles where rolname ~ '_rpc$' and not rolcanlogin and not rolsuper and not rolbypassrls),
  'no_inherit', (select coalesce(json_agg(rolname order by rolname),'[]') from pg_roles where rolname ~ '_rpc$' and not rolinherit),
  'unexpected_roles', (select coalesce(json_agg(rolname order by rolname),'[]') from pg_roles where rolname ~ '_rpc$' and (rolcanlogin or rolsuper or rolbypassrls)),
  'unsupported', (select coalesce(json_agg(what),'[]') from (
    select 'role settings or memberships of ' || r.rolname what from pg_roles r where r.rolname ~ '_rpc$' and (r.rolconfig is not null or exists (select from pg_auth_members m where m.member = r.oid))
    union all select 'default permissions outside a schema' where exists (select from pg_default_acl where defaclnamespace = 0 and defaclrole = current_user::regrole)
    union all select 'trigger ' || t.tgname from pg_trigger t join pg_class c on c.oid = t.tgrelid join pg_namespace n on n.oid = c.relnamespace join pg_proc p on p.oid = t.tgfoid join pg_namespace pn on pn.oid = p.pronamespace
      where not t.tgisinternal and n.nspname in ${ours} and pn.nspname not in ('public','private','pg_catalog')) q),
  'policies', (select coalesce(json_agg(pg_catalog.format('create policy %I on %I.%I as %s for %s to %s%s%s;', policyname, schemaname, tablename, permissive, cmd,
      (select string_agg(case when r = 'public' then 'public' else quote_ident(r) end, ', ') from unnest(roles) r),
      case when qual is null then '' else ' using (' || qual || ')' end, case when with_check is null then '' else ' with check (' || with_check || ')' end) order by schemaname, tablename, policyname),'[]')
    from pg_policies where schemaname in ('storage','realtime','auth')),
  'triggers', (select coalesce(json_agg(pg_get_triggerdef(t.oid) || ';' order by t.tgname),'[]') from pg_trigger t join pg_class c on c.oid = t.tgrelid join pg_namespace n on n.oid = c.relnamespace
    join pg_proc p on p.oid = t.tgfoid join pg_namespace pn on pn.oid = p.pronamespace where not t.tgisinternal and n.nspname not in ${ours} and pn.nspname in ${ours}),
  'grants', (select coalesce(json_agg(g order by g),'[]') from (
    select pg_catalog.format('grant %s on schema %I to %I;', a.privilege_type, n.nspname, r.rolname) g from pg_namespace n, aclexplode(n.nspacl) a join pg_roles r on r.oid = a.grantee where r.rolname ~ '_rpc$' and n.nspname not in ${ours}
    union all select pg_catalog.format('grant %s on %I.%I to %I;', a.privilege_type, n.nspname, c.relname, r.rolname) from pg_class c join pg_namespace n on n.oid = c.relnamespace, aclexplode(c.relacl) a join pg_roles r on r.oid = a.grantee where r.rolname ~ '_rpc$' and n.nspname not in ${ours}
    union all select pg_catalog.format('grant %s (%I) on %I.%I to %I;', a.privilege_type, at.attname, n.nspname, c.relname, r.rolname) from pg_attribute at join pg_class c on c.oid = at.attrelid join pg_namespace n on n.oid = c.relnamespace, aclexplode(at.attacl) a join pg_roles r on r.oid = a.grantee where r.rolname ~ '_rpc$' and n.nspname not in ${ours}
    union all select pg_catalog.format('grant execute on function %s to %I;', p.oid::regprocedure, r.rolname) from pg_proc p join pg_namespace n on n.oid = p.pronamespace, aclexplode(p.proacl) a join pg_roles r on r.oid = a.grantee where r.rolname ~ '_rpc$' and n.nspname not in ${ours}) q)
)`;

/** Writes schema.sql, data.sql and extras.json. The folder then holds emails and password hashes. */
export async function backup(bin, source, folder) {
  await mkdir(folder, { recursive: true });
  const extras = await readJson(bin, source, extrasSql);
  if (extras.unexpected_roles.length) throw new Error(`These roles have more rights than expected; stop and check: ${extras.unexpected_roles.join(', ')}`);
  if (extras.unsupported.length) throw new Error(`The copy does not handle these; stop and check: ${extras.unsupported.join(', ')}`);
  await writeFile(join(folder, 'extras.json'), JSON.stringify(extras, null, 2), { flag: 'wx' });
  await runTool(bin, 'pg_dump', source, ['--schema-only', ...OUR_SCHEMAS.map(name => `--schema=${name}`), '-f', join(folder, 'schema.sql')]);
  await runTool(bin, 'pg_dump', source, ['--data-only', ...OUR_SCHEMAS.map(name => `--table=${name}.*`), ...AUTH_TABLES.map(name => `--table=${name}`), '-f', join(folder, 'data.sql')]);
  return extras;
}

/** A new project has these already, so the copy must not create them again. */
export const prepareSchema = sql => sql
  .replace(/^CREATE SCHEMA (public|supabase_migrations);$/gm, 'CREATE SCHEMA IF NOT EXISTS $1;')
  .replace(/^ALTER SCHEMA public OWNER TO .*;$/gm, '').replace(/^COMMENT ON SCHEMA public IS .*;$/gm, '')
  // Rules for objects that Supabase's own admin role creates; only that role may set them.
  .replace(/^ALTER DEFAULT PRIVILEGES FOR ROLE "?supabase_admin"? .*;$/gm, '');

/** One transaction: it either copies everything or changes nothing. Push stays off in the new project. onEmpty runs once the project is known to be empty. */
export async function copyInto(bin, target, folder, onEmpty = () => {}) {
  const empty = await readJson(bin, target, `select json_build_object('tables', (select count(*) from pg_class c join pg_namespace n on n.oid = c.relnamespace where n.nspname in ${ours} and c.relkind in ('r','p')), 'accounts', (select count(*) from auth.users))`);
  if (empty.tables || empty.accounts) throw new Error(`The new project is not empty (${empty.tables} tables, ${empty.accounts} accounts). Nothing was changed.`);
  await onEmpty();
  const extras = JSON.parse(await readFile(join(folder, 'extras.json'), 'utf8'));
  const schema = prepareSchema(await readFile(join(folder, 'schema.sql'), 'utf8')), data = await readFile(join(folder, 'data.sql'), 'utf8');
  const me = '"' + target.user.split('.')[0].replaceAll('"', '""') + '"', roles = extras.roles;
  if (roles.some(role => !/^[a-z_]+_rpc$/.test(role))) throw new Error('Unexpected role name in the backup.');
  const kinds = ['tables', 'sequences', 'functions'];
  const script = [
    'begin;',
    ...roles.map(role => `do $r$ begin if not exists (select from pg_roles where rolname = '${role}') then create role ${role} nologin; end if; end $r$;`),
    ...roles.map(role => `alter role ${role} ${(extras.no_inherit ?? []).includes(role) ? 'noinherit' : 'inherit'};`),
    // Needed only while handing functions to their owners; taken back below.
    ...roles.map(role => `grant ${role} to ${me} with inherit true, set true;`),
    ...kinds.map(kind => `alter default privileges for role ${me} in schema public revoke all on ${kind} from anon, authenticated, service_role;`),
    ...(roles.length ? [`grant create on schema public to ${roles.join(', ')};`] : []),
    // The private schema is created by the dump; its new owners need the same short permission.
    schema.replace(/^(CREATE SCHEMA private;)$/m, roles.length ? `$1\ngrant create on schema private to ${roles.join(', ')};` : '$1'),
    'set local session_replication_role = replica;', // No triggers while loading: no welcome messages, no pushes, no second profile.
    data,
    'set local session_replication_role = origin;', "set local search_path = '';", 'reset row_security;',
    `do $p$ begin if to_regclass('private.push_settings') is not null then update private.push_settings set enabled = false; end if; end $p$;`,
    ...extras.grants, ...extras.policies, ...extras.triggers,
    ...(roles.length ? [`revoke create on schema public, private from ${roles.join(', ')};`] : []),
    ...roles.map(role => `revoke ${role} from ${me} granted by ${me};`),
    'commit;',
  ].join('\n');
  await runTool(bin, 'psql', target, psqlArgs, { input: script });
}

/** Removes an earlier copy so a fresh one can be made. One transaction. Refuses a project that is in use: there push is on. */
export async function emptyTarget(bin, target) {
  const notOurs = (catalog, id) => `not exists (select from pg_depend d where d.classid = '${catalog}'::regclass and d.objid = ${id} and d.deptype = 'e')`; // Not part of an extension.
  await runTool(bin, 'psql', target, psqlArgs, { input: `begin;
    do $e$ declare statements text[]; s text; live boolean; begin
      if to_regclass('private.push_settings') is not null then
        lock table private.push_settings in share mode;
        select coalesce(bool_or(enabled), false) into live from private.push_settings;
        if live then raise exception 'Push is on in this project, so it looks live. Nothing was removed.'; end if;
      elsif exists (select from pg_class c where c.relnamespace = 'public'::regnamespace and c.relkind in ('r','p') and ${notOurs('pg_class', 'c.oid')}) or exists (select from auth.users) then
        raise exception 'This project does not look like our copy. Nothing was removed.';
      end if;
      -- Names are collected first: dropping one thing can remove another.
      select array_agg(q.s order by q.step) into statements from (
        select 1 step, format('drop policy if exists %I on %I.%I', policyname, schemaname, tablename) s from pg_policies where schemaname in ('storage','realtime')
        union all select case c.relkind when 'S' then 3 else 2 end, format('drop %s if exists %s cascade', case c.relkind when 'v' then 'view' when 'm' then 'materialized view' when 'S' then 'sequence' else 'table' end, c.oid::regclass)
          from pg_class c where c.relnamespace = 'public'::regnamespace and c.relkind in ('r','p','v','m','S') and ${notOurs('pg_class', 'c.oid')}
        union all select 4, format('drop routine if exists %s cascade', p.oid::regprocedure) from pg_proc p where p.pronamespace = 'public'::regnamespace and ${notOurs('pg_proc', 'p.oid')}
        union all select 5, format('drop type if exists %s cascade', t.oid::regtype) from pg_type t left join pg_class c on c.oid = t.typrelid
          where t.typnamespace = 'public'::regnamespace and (t.typtype in ('e','d','r') or c.relkind = 'c') and ${notOurs('pg_type', 't.oid')}) q;
      foreach s in array coalesce(statements, '{}') loop execute s; end loop;
    end $e$;
    drop schema if exists private cascade; drop schema if exists supabase_migrations cascade;
    delete from auth.identities; delete from auth.users;
    commit;` });
}

const fingerprintSql = `select pg_catalog.json_build_object(
  'tables', (select json_object_agg(n.nspname || '.' || c.relname, json_build_object('owner', pg_get_userbyid(c.relowner), 'rls', c.relrowsecurity, 'force', c.relforcerowsecurity, 'acl', (select json_agg(x order by x) from unnest(coalesce(c.relacl, acldefault(case c.relkind when 'S' then 's' else 'r' end::"char", c.relowner))::text[]) x),
      'columns', (select json_agg(json_build_array(a.attname, format_type(a.atttypid, a.atttypmod), a.attnotnull, a.attgenerated, a.attidentity, pg_get_expr(d.adbin, d.adrelid), a.attacl::text) order by a.attname) from pg_attribute a left join pg_attrdef d on d.adrelid = a.attrelid and d.adnum = a.attnum where a.attrelid = c.oid and a.attnum > 0 and not a.attisdropped)))
    from pg_class c join pg_namespace n on n.oid = c.relnamespace where n.nspname in ${ours} and c.relkind in ('r','p','v','m','S')),
  'constraints', (select json_object_agg(c.conrelid::regclass || ' ' || c.conname, translate(pg_get_constraintdef(c.oid), '()', '') || c.convalidated) from pg_constraint c join pg_namespace n on n.oid = c.connamespace where n.nspname in ${ours} and c.conrelid <> 0),
  'indexes', (select json_object_agg(schemaname || '.' || indexname, indexdef) from pg_indexes where schemaname in ${ours}),
  'functions', (select json_object_agg(p.oid::regprocedure, json_build_array(md5(replace(pg_get_functiondef(p.oid), chr(13), '')), pg_get_userbyid(p.proowner), (select json_agg(x order by x) from unnest(coalesce(p.proacl, acldefault('f', p.proowner))::text[]) x))) from pg_proc p join pg_namespace n on n.oid = p.pronamespace where n.nspname in ${ours} and p.prokind in ('f','p')),
  'policies', (select json_object_agg(schemaname || '.' || tablename || ' ' || policyname, json_build_array(permissive, (select json_agg(r order by r) from unnest(roles) r), cmd, qual, with_check)) from pg_policies where schemaname in ('public','private','storage','realtime','auth')),
  'triggers', (select json_object_agg(c.oid::regclass || ' ' || t.tgname, pg_get_triggerdef(t.oid) || t.tgenabled::text) from pg_trigger t join pg_class c on c.oid = t.tgrelid join pg_proc p on p.oid = t.tgfoid join pg_namespace pn on pn.oid = p.pronamespace join pg_namespace n on n.oid = c.relnamespace where not t.tgisinternal and (pn.nspname in ${ours} or n.nspname in ${ours})),
  'types', (select json_object_agg(t.oid::regtype, (select json_agg(e.enumlabel order by e.enumsortorder) from pg_enum e where e.enumtypid = t.oid)) from pg_type t join pg_namespace n on n.oid = t.typnamespace where n.nspname in ${ours} and t.typtype in ('e','d')),
  'schemas', (select json_object_agg(nspname, (select json_agg(x order by x) from unnest(nspacl::text[]) x)) from pg_namespace where nspname in ${ours}),
  'default_privileges', (select json_object_agg(pg_get_userbyid(d.defaclrole) || ' ' || coalesce(n.nspname, '(everywhere)') || ' ' || d.defaclobjtype::text, (select json_agg(x order by x) from unnest(d.defaclacl::text[]) x)) from pg_default_acl d left join pg_namespace n on n.oid = d.defaclnamespace where n.nspname in ${ours} or d.defaclnamespace = 0),
  'roles', (select json_object_agg(r.rolname, json_build_array(r.rolcanlogin, r.rolsuper, r.rolbypassrls, r.rolinherit, r.rolcreaterole, r.rolcreatedb, r.rolconfig, (select json_agg(pg_get_userbyid(m.roleid) order by pg_get_userbyid(m.roleid)) from pg_auth_members m where m.member = r.oid), (select json_agg(json_build_array(pg_get_userbyid(m.member), m.admin_option, m.inherit_option, m.set_option) order by pg_get_userbyid(m.member), m.grantor) from pg_auth_members m where m.roleid = r.oid))) from pg_roles r where r.rolname ~ '_rpc$'),
  'views', (select json_object_agg(c.oid::regclass, json_build_array(md5(pg_get_viewdef(c.oid)), c.reloptions)) from pg_class c join pg_namespace n on n.oid = c.relnamespace where n.nspname in ${ours} and c.relkind in ('v','m')),
  'sequences', (select json_object_agg(schemaname || '.' || sequencename, last_value) from pg_sequences where schemaname in ${ours}),
  'platform_rls', (select json_object_agg(name, (select c.relrowsecurity from pg_class c where c.oid = to_regclass(name))) from unnest(array['storage.objects','storage.buckets','realtime.messages','auth.users']) name),
  'event_triggers', (select json_object_agg(evtname, json_build_array(evtevent, evtenabled)) from pg_event_trigger),
  'platform_access', (select json_object_agg(name, access) from (
    select name, json_agg(who || ' ' || privilege order by who, privilege) access from (
      select n.nspname::text name, case a.grantee when 0 then 'everyone' else pg_get_userbyid(a.grantee) end::text who, a.privilege_type privilege from pg_namespace n, aclexplode(n.nspacl) a where n.nspname in ('auth','storage','realtime','vault','net','cron','extensions')
      union all select n.nspname || '.' || c.relname, case a.grantee when 0 then 'everyone' else pg_get_userbyid(a.grantee) end::text, a.privilege_type from pg_class c join pg_namespace n on n.oid = c.relnamespace, aclexplode(c.relacl) a
        where n.nspname in ('auth','storage','realtime','vault','net','cron','extensions') and c.relkind in ('r','p','v') and not c.relispartition) x
    where who in ('everyone','anon','authenticated','service_role') group by name) y),
  'extra_grants', (${extrasSql})::json->'grants',
  'extensions', (select json_object_agg(extname, json_build_array(extnamespace::regnamespace, extversion)) from pg_extension)
)`;

/** Constraints are compared without brackets: PostgreSQL drops redundant ones when a dump is loaded. Functions without Windows line ends: psql drops those. */
/** Structure, permissions, and an exact count plus checksum for every table. Holds no row values. */
export async function fingerprint(bin, connection) {
  const structure = await readJson(bin, connection, fingerprintSql);
  const tables = await readJson(bin, connection, `select coalesce(json_agg(n.nspname || '.' || quote_ident(c.relname) order by 1), '[]') from pg_class c join pg_namespace n on n.oid = c.relnamespace where n.nspname in (${list(OUR_SCHEMAS)}) and c.relkind = 'r'`);
  const rows = {};
  // Compared after the push switch, which the copy turns off on purpose, is left out.
  const body = table => table === 'private.push_settings' ? "(to_jsonb(t) - 'enabled')::text" : 'to_jsonb(t)::text';
  const queries = [...tables, ...AUTH_TABLES].map(table => `select '${table}' as name, count(*) as n, coalesce(md5(string_agg(md5(${body(table)}), '' order by md5(${body(table)}))), '') as sum from ${table} t`);
  for (const row of await readJson(bin, connection, `select json_agg(q) from (${queries.join('\nunion all ')}) q`)) rows[row.name] = [row.n, row.sum];
  return { ...structure, rows };
}

/** Supabase manages these itself and a newer project may differ, so a person must judge them. Never something lost, or access that became wider. */
export const isPlatform = line => /^(extensions|event_triggers|platform_access): |^default_privileges: supabase_admin /.test(line) && !/ is missing| WIDER/.test(line);

/** Names of what differs, never the values. */
export function differences(before, after) {
  const found = [];
  for (const area of new Set([...Object.keys(before), ...Object.keys(after)])) {
    const a = before[area] ?? {}, b = after[area] ?? {};
    for (const key of new Set([...Object.keys(a), ...Object.keys(b)])) {
      if (JSON.stringify(a[key]) === JSON.stringify(b[key])) continue;
      if (area === 'platform_access') {
        const added = (b[key] ?? []).filter(right => !(a[key] ?? []).includes(right)), removed = (a[key] ?? []).filter(right => !(b[key] ?? []).includes(right));
        found.push(`${area}: ${key}${added.some(right => !right.startsWith('service_role ')) ? ' WIDER' : ''}${added.length ? ` added: ${added.join(', ')}` : ''}${removed.length ? ` removed: ${removed.join(', ')}` : ''}`);
        continue;
      }
      const label = Array.isArray(a) || Array.isArray(b) ? `${a[key] ?? '-'} / ${b[key] ?? '-'}` : key;
      const counts = area === 'rows' ? ` (${a[key]?.[0] ?? 'missing'} -> ${b[key]?.[0] ?? 'missing'} rows)` : '';
      found.push(`${area}: ${label}${!(key in a) ? ' is not in the backup' : !(key in b) ? ' is missing' : ' differs'}${counts}`);
    }
  }
  return found.sort();
}
