// Checks that run before the region move touches anything (docs/mumbai-move.md).
import { existsSync, realpathSync } from 'node:fs';
import { readFile, writeFile } from 'node:fs/promises';
import { basename, dirname, isAbsolute, join, relative, resolve } from 'node:path';

export const OLD_REGION = 'ap-northeast-2', NEW_REGION = 'ap-south-1';

/** The backup holds emails, password hashes and private photos: never in a synced folder or a repository. */
export function checkFolder(folder, env = process.env) {
  if (!folder || !isAbsolute(folder)) throw new Error('Add --folder followed by a full path, for example C:\\region-move-backup.');
  let existing = resolve(folder);
  const missing = [];
  while (!existsSync(existing)) {
    if (dirname(existing) === existing) throw new Error('That drive does not exist.');
    missing.unshift(basename(existing));
    existing = dirname(existing);
  }
  const real = join(realpathSync.native(existing), ...missing); // Follows links, so a link into OneDrive is noticed.
  const synced = Object.entries(env).filter(([key, value]) => /^onedrive/i.test(key) && value).map(([, value]) => existsSync(value) ? realpathSync.native(value) : resolve(value));
  const inside = parent => { const path = relative(parent, real); return !path.startsWith('..') && !isAbsolute(path); };
  if (real.split(/[\\/]/).some(part => /^(onedrive|dropbox|google drive|icloud ?drive)/i.test(part)) || synced.some(inside)) throw new Error('The backup folder is inside a synced folder such as OneDrive. Choose another place.');
  for (let path = real; ; path = dirname(path)) {
    if (existsSync(join(path, '.git'))) throw new Error('The backup folder is inside a git repository. Choose another place.');
    if (dirname(path) === path) return real;
  }
}

export function checkProject(ref) {
  if (!/^[a-z0-9]{20}$/.test(ref ?? '')) throw new Error('Add --project followed by the 20-character Supabase project ref.');
  return ref;
}

/** Session pooler only: the direct address needs IPv6 and the transaction pooler (6543) cannot run a dump. */
export function databaseConnection(ref, host, regions, ca) {
  checkProject(ref);
  const region = /^aws-\d+-([a-z0-9-]+)\.pooler\.supabase\.com$/.exec(host ?? '')?.[1];
  if (!region) throw new Error('Add --host followed by the "Session pooler" host from the Connect window, for example aws-1-ap-south-1.pooler.supabase.com.');
  if (!regions.includes(region)) throw new Error(`This step works on a project in ${regions.join(' or ')}, but the host is in ${region}. Nothing was changed.`);
  if (!ca || !existsSync(ca)) throw new Error('Add --ca followed by the certificate file. Download it in Supabase: Database, Settings, SSL configuration.');
  return { host, port: 5432, user: `postgres.${ref}`, database: 'postgres', ca: resolve(ca) };
}

const targetPath = folder => join(folder, 'target.json');
const livePath = folder => join(folder, 'live.json');
const recordPath = folder => join(folder, 'source.json');
/** The backup remembers which project it came from; that project can never be written to. */
export const recordSource = (folder, ref) => writeFile(recordPath(folder), JSON.stringify({ ref }), { flag: 'wx' });
export async function readSource(folder) {
  const text = await readFile(recordPath(folder), 'utf8').catch(() => { throw new Error('This folder holds no finished database backup. Run the backup step first.'); });
  return checkProject(JSON.parse(text).ref);
}
export async function checkTarget(folder, ref) {
  if (checkProject(ref) === await readSource(folder)) throw new Error('This is the old project. It is never written to. Nothing was changed.');
}
/** A backup folder belongs to one new project. Photos and the empty step work only on that one. */
export async function recordTarget(folder, ref) {
  await checkTarget(folder, ref);
  await writeFile(targetPath(folder), JSON.stringify({ ref }), { flag: 'wx' }).catch(async error => { if (error.code !== 'EEXIST') throw error; await checkCopied(folder, ref); });
}
export async function checkCopied(folder, ref) {
  await checkTarget(folder, ref);
  const text = await readFile(targetPath(folder), 'utf8').catch(() => { throw new Error('This backup was not copied to a project yet. Run copy first.'); });
  if (JSON.parse(text).ref !== ref) throw new Error('This backup was copied to another project. Nothing was changed.');
}
/** Written just before the switch. From then on this folder can never be used to empty the project. */
export async function markLive(folder, ref) {
  await checkCopied(folder, ref);
  await writeFile(livePath(folder), JSON.stringify({ ref }));
}
export async function checkNotLive(folder, ref) {
  await checkCopied(folder, ref);
  if (existsSync(livePath(folder))) throw new Error('This project was marked as live. It is never emptied. Nothing was removed.');
}
