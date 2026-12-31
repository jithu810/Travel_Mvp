// Backup, copy and comparison for moving the database to another Supabase project (docs/mumbai-move.md).
// Uses pg_dump and psql only. The source is only ever read.
import { spawn } from 'node:child_process';
import { mkdir, readFile, writeFile } from 'node:fs/promises';
import { join } from 'node:path';

export const OUR_SCHEMAS = ['public', 'private', 'supabase_migrations'];
export const AUTH_TABLES = ['auth.users', 'auth.identities']; // Not sessions or tokens: everyone logs in again.
const ours = "('public','private')";
const list = names => names.map(name => `'${name}'`).join(',');

/** connection: { host, port, user, database, password?, ssl? }. The password goes through the environment, never the command line. */
export function runTool(bin, tool, connection, args, { input } = {}) {
  const clean = Object.fromEntries(Object.entries(process.env).filter(([key]) => !/^PG/i.test(key)));
  const env = { ...clean, PGCONNECT_TIMEOUT: '15', PGCLIENTENCODING: 'UTF8', PGSSLMODE: connection.ssl ? 'require' : 'disable', PGPASSFILE: join(bin, 'no-password-file'), ...(connection.password ? { PGPASSWORD: connection.password } : {}) };
  const target = ['-h', connection.host, '-p', String(connection.port), '-U', connection.user, '-d', connection.database, '--no-password'];
  return new Promise((resolve, reject) => {
    const child = spawn(join(bin, `${tool}${process.platform === 'win32' ? '.exe' : ''}`), [...target, ...args], { stdio: ['pipe', 'pipe', 'pipe'], windowsHide: true, env });
    const out = []; let err = '';
    child.stdout.on('data', chunk => out.push(chunk)); child.stderr.on('data', chunk => { err += chunk; });
    child.stdin.on('error', () => {});
    child.on('error', reject);
    // Only the message lines: DETAIL and CONTEXT can quote row values such as emails.
    child.on('close', code => code === 0 ? resolve(Buffer.concat(out).toString('utf8')) : reject(new Error(`${tool} failed: ${err.split(/\r?\n/).filter(line => /(ERROR|FATAL|error):/.test(line)).slice(0, 3).join(' | ') || `exit code ${code}`}`)));
    child.stdin.end(input ?? '');
  });
}
const psqlArgs = ['--no-psqlrc', '--quiet', '--tuples-only', '--no-align', '-v', 'ON_ERROR_STOP=1'];
export const readOnly = async (bin, connection, sql) => (await runTool(bin, 'psql', connection, psqlArgs, { input: `begin transaction isolation level repeatable read read only;\nset local search_path = '';\n${sql};\ncommit;\n` })).trim();
const readJson = async (bin, connection, sql) => JSON.parse(await readOnly(bin, connection, sql));

/** Everything outside our own schemas that pg_dump does not include and does not mention. */
const extrasSql = `select pg_catalog.json_build_object(
  'roles', (select coalesce(json_agg(rolname order by rolname),'[]') from pg_roles where rolname ~ '_rpc$' and not rolcanlogin and not rolsuper and not rolbypassrls),
  'unexpected_roles', (select coalesce(json_agg(rolname order by rolname),'[]') from pg_roles where rolname ~ '_rpc$' and (rolcanlogin or rolsuper or rolbypassrls)),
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

/** One transaction: it either copies everything or changes nothing. Push stays off in the new project. */
export async function copyInto(bin, target, folder) {
  const empty = await readJson(bin, target, `select json_build_object('tables', (select count(*) from pg_class c join pg_namespace n on n.oid = c.relnamespace where n.nspname in ${ours} and c.relkind in ('r','p')), 'accounts', (select count(*) from auth.users))`);
  if (empty.tables || empty.accounts) throw new Error(`The new project is not empty (${empty.tables} tables, ${empty.accounts} accounts). Nothing was changed.`);
  const extras = JSON.parse(await readFile(join(folder, 'extras.json'), 'utf8'));
  const schema = prepareSchema(await readFile(join(folder, 'schema.sql'), 'utf8')), data = await readFile(join(folder, 'data.sql'), 'utf8');
  const me = '"' + target.user.split('.')[0].replaceAll('"', '""') + '"', roles = extras.roles;
  if (roles.some(role => !/^[a-z_]+_rpc$/.test(role))) throw new Error('Unexpected role name in the backup.');
  const kinds = ['tables', 'sequences', 'functions'];
  const script = [
    'begin;',
    ...roles.map(role => `do $r$ begin if not exists (select from pg_roles where rolname = '${role}') then create role ${role} nologin; end if; end $r$;`),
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

const fingerprintSql = `select pg_catalog.json_build_object(
  'tables', (select json_object_agg(n.nspname || '.' || c.relname, json_build_object('owner', pg_get_userbyid(c.relowner), 'rls', c.relrowsecurity, 'force', c.relforcerowsecurity, 'acl', (select json_agg(x order by x) from unnest(coalesce(c.relacl, acldefault(case c.relkind when 'S' then 's' else 'r' end::"char", c.relowner))::text[]) x),
      'columns', (select json_agg(json_build_array(a.attname, format_type(a.atttypid, a.atttypmod), a.attnotnull, a.attgenerated, a.attidentity, pg_get_expr(d.adbin, d.adrelid), a.attacl::text) order by a.attname) from pg_attribute a left join pg_attrdef d on d.adrelid = a.attrelid and d.adnum = a.attnum where a.attrelid = c.oid and a.attnum > 0 and not a.attisdropped)))
    from pg_class c join pg_namespace n on n.oid = c.relnamespace where n.nspname in ${ours} and c.relkind in ('r','p','v','m','S')),
  'constraints', (select json_object_agg(c.conrelid::regclass || ' ' || c.conname, translate(pg_get_constraintdef(c.oid), '()', '') || c.convalidated) from pg_constraint c join pg_namespace n on n.oid = c.connamespace where n.nspname in ${ours} and c.conrelid <> 0),
  'indexes', (select json_object_agg(schemaname || '.' || indexname, indexdef) from pg_indexes where schemaname in ${ours}),
  'functions', (select json_object_agg(p.oid::regprocedure, json_build_array(md5(pg_get_functiondef(p.oid)), pg_get_userbyid(p.proowner), (select json_agg(x order by x) from unnest(coalesce(p.proacl, acldefault('f', p.proowner))::text[]) x))) from pg_proc p join pg_namespace n on n.oid = p.pronamespace where n.nspname in ${ours} and p.prokind in ('f','p')),
  'policies', (select json_object_agg(schemaname || '.' || tablename || ' ' || policyname, json_build_array(permissive, (select json_agg(r order by r) from unnest(roles) r), cmd, qual, with_check)) from pg_policies where schemaname in ('public','private','storage','realtime','auth')),
  'triggers', (select json_object_agg(c.oid::regclass || ' ' || t.tgname, pg_get_triggerdef(t.oid) || t.tgenabled::text) from pg_trigger t join pg_class c on c.oid = t.tgrelid join pg_proc p on p.oid = t.tgfoid join pg_namespace pn on pn.oid = p.pronamespace where not t.tgisinternal and pn.nspname in ${ours}),
  'types', (select json_object_agg(t.oid::regtype, (select json_agg(e.enumlabel order by e.enumsortorder) from pg_enum e where e.enumtypid = t.oid)) from pg_type t join pg_namespace n on n.oid = t.typnamespace where n.nspname in ${ours} and t.typtype in ('e','d')),
  'schemas', (select json_object_agg(nspname, (select json_agg(x order by x) from unnest(nspacl::text[]) x)) from pg_namespace where nspname in ${ours}),
  'default_privileges', (select json_object_agg(pg_get_userbyid(d.defaclrole) || ' ' || n.nspname || ' ' || d.defaclobjtype::text, (select json_agg(x order by x) from unnest(d.defaclacl::text[]) x)) from pg_default_acl d join pg_namespace n on n.oid = d.defaclnamespace where n.nspname in ${ours}),
  'roles', (select json_object_agg(r.rolname, json_build_array(r.rolcanlogin, r.rolsuper, r.rolbypassrls, r.rolinherit, r.rolcreaterole, r.rolcreatedb, (select json_agg(json_build_array(pg_get_userbyid(m.member), m.admin_option, m.inherit_option, m.set_option) order by 1::text) from pg_auth_members m where m.roleid = r.oid))) from pg_roles r where r.rolname ~ '_rpc$'),
  'extra_grants', (${extrasSql})::json->'grants',
  'extensions', (select json_object_agg(extname, json_build_array(extnamespace::regnamespace, extversion)) from pg_extension)
)`;

/** Constraints are compared without brackets: PostgreSQL drops redundant ones when a dump is loaded. */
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

/** Names of what differs, never the values. Extension versions are reported apart: a new project may be newer. */
export function differences(before, after) {
  const found = [];
  for (const area of new Set([...Object.keys(before), ...Object.keys(after)])) {
    const a = before[area] ?? {}, b = after[area] ?? {};
    for (const key of new Set([...Object.keys(a), ...Object.keys(b)])) {
      if (JSON.stringify(a[key]) === JSON.stringify(b[key])) continue;
      const label = Array.isArray(a) || Array.isArray(b) ? `${a[key] ?? '-'} / ${b[key] ?? '-'}` : key;
      const counts = area === 'rows' ? ` (${a[key]?.[0] ?? 'missing'} -> ${b[key]?.[0] ?? 'missing'} rows)` : '';
      found.push(`${area}: ${label}${!(key in a) ? ' only in the new project' : !(key in b) ? ' missing in the new project' : ' differs'}${counts}`);
    }
  }
  return found.sort();
}
