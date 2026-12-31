// Moves the database and photos to another Supabase project. The plan and the order of the steps: docs/mumbai-move.md
//   node scripts/region-move.mjs <step> --project <project-ref> --folder <backup folder> [--host <session pooler host> --ca <certificate file>]
// Steps, in order:
//   backup          old project -> folder: database (reads only)
//   photos-save     old project -> folder: photos (reads only)
//   copy            folder -> new project: database (typed confirmation)
//   photos-copy     folder -> new project: photos (typed confirmation)
//   compare         folder against a project's database (reads only; also shows whether the old one changed since the backup)
//   photos-compare  folder against a project's photos (reads only)
//   empty           new project: removes an earlier copy before a fresh one (typed confirmation; photos stay)
//   mark-live       folder only: just before the switch, for every backup folder; from then on empty refuses
// Asks for the database password or the secret key without showing it. Neither is saved or printed.
// If pasting does not work: copy the value, then add --clipboard. It is read from there and the clipboard is cleared.
import { existsSync } from 'node:fs';
import { readFile, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { parseArgs } from 'node:util';
import { createClient } from '@supabase/supabase-js';
import { ask } from './lib/ask.mjs';
import { takeFromClipboard } from './lib/clipboard.mjs';
import { backup, copyInto, differences, emptyTarget, fingerprint, isPlatform } from './lib/region-move.mjs';
import { checkCopied, checkFolder, checkNotLive, checkProject, checkTarget, databaseConnection, markLive, NEW_REGION, OLD_REGION, readSource, recordSource, recordTarget } from './lib/region-move-guards.mjs';
import { comparePhotos, copyPhotos, readManifest, savePhotos } from './lib/region-move-photos.mjs';

const bin = fileURLToPath(new URL('../.local-tests/customize-stops-pg/pgsql/bin', import.meta.url));
async function secret(question, clipboard) {
  // With --clipboard: a typed answer counts, and only an empty one means "take it from the clipboard".
  const typed = await ask(clipboard ? `${question.replace(' (hidden): ', '')}. Type it (hidden) and press Enter, or copy it and press only Enter: ` : question, { hidden: true });
  const value = typed || (clipboard ? takeFromClipboard() : '');
  if (!value) throw new Error('Nothing was entered.');
  return value;
}
const progress = (done, total) => { if (done % 25 === 0 || done === total) console.log(`  ${done} of ${total}`); };

async function report(found, what, everything = 'everything') {
  if (!found.length) { console.log(`${what}: ${everything} matches the backup.`); return; }
  found.slice(0, 40).forEach(line => console.log(`  ${line}`));
  if (found.length > 40) console.log(`  and ${found.length - 40} more`);
  console.log(`${what}: ${found.length} differences. Do not go on before each one is explained.`);
  process.exitCode = 1;
}
async function confirm(phrase, message) {
  console.log(message);
  if (await ask(`Type "${phrase}" to continue: `) !== phrase) throw new Error('Not confirmed. Nothing was changed.');
}

async function main() {
  const { values, positionals: [step, ...rest] } = parseArgs({ allowPositionals: true, options: { project: { type: 'string' }, folder: { type: 'string' }, host: { type: 'string' }, ca: { type: 'string' }, clipboard: { type: 'boolean', default: false } } });
  const steps = ['backup', 'photos-save', 'copy', 'photos-copy', 'compare', 'photos-compare', 'empty', 'mark-live'];
  if (!steps.includes(step) || rest.length) throw new Error(`Name one step: ${steps.join(', ')}.`);
  const ref = checkProject(values.project), folder = checkFolder(values.folder);
  if (step === 'mark-live') { await markLive(folder, ref); console.log(`Project ${ref} is marked as live for this folder.`); return; }
  if (!process.stdin.isTTY) throw new Error('Run this yourself in a terminal: it asks for a password or key.');

  if (step.startsWith('photos-')) {
    const source = await readSource(folder);
    if (step === 'photos-save' && ref !== source) throw new Error('The database backup in this folder came from another project.');
    if (step === 'photos-copy') {
      await checkCopied(folder, ref);
      const { files } = await readManifest(folder);
      await confirm(`photos ${ref.slice(0, 4)}`, `${files.length} photos will be uploaded to project ${ref}.`);
    }
    const key = await secret(`Secret key of project ${ref} (hidden): `, values.clipboard);
    if (!/^(sb_secret_|eyJ)/.test(key)) throw new Error('That is not a secret key. It starts with sb_secret_ (older projects: the service_role key, which starts with eyJ). Copy it with the copy button.');
    const client = createClient(`https://${ref}.supabase.co`, key, {
      auth: { persistSession: false, autoRefreshToken: false },
      global: { fetch: (input, init) => fetch(input, { ...init, signal: AbortSignal.timeout(60_000) }) },
    });
    console.log('Key received. Reading the list of photos first; this can take a few minutes without any output.');
    if (step === 'photos-save') console.log(`Saved ${(await savePhotos(client, folder, progress)).length} photos.`);
    if (step === 'photos-copy') { const { uploaded, already } = await copyPhotos(client, folder, progress); console.log(`Uploaded ${uploaded} photos; ${already} were already there. Now run photos-compare.`); }
    if (step === 'photos-compare') await report(await comparePhotos(client, folder, progress), `Photos of ${ref}`);
    return;
  }

  if (!existsSync(bin)) throw new Error('The PostgreSQL programs are missing from .local-tests.');
  const connection = databaseConnection(ref, values.host, { backup: [OLD_REGION], copy: [NEW_REGION], compare: [OLD_REGION, NEW_REGION], empty: [NEW_REGION] }[step], values.ca);
  if (step === 'backup' && existsSync(folder)) throw new Error('The backup folder already exists. Name a new one: a backup is never overwritten.');
  if (step === 'copy') {
    await checkTarget(folder, ref);
    await confirm(`copy ${ref.slice(0, 4)}`, `The database backup will be copied into project ${ref} in ${NEW_REGION}. It must be empty.`);
  }
  if (step === 'compare') await readSource(folder);
  if (step === 'empty') {
    await checkNotLive(folder, ref);
    await confirm(`empty ${ref}`, `EVERYTHING in the database of project ${ref} in ${NEW_REGION} will be removed, accounts included. This cannot be undone. Never do this after the switch.`);
  }
  connection.password = await secret(`Database password of project ${ref} (hidden): `, values.clipboard);

  if (step === 'backup') {
    const before = await fingerprint(bin, connection);
    await backup(bin, connection, folder);
    // The structure and the rows are read one after the other, so a change in between would make a mixed backup.
    const changed = differences(before, await fingerprint(bin, connection));
    if (changed.length) throw new Error(`The project changed during the backup (${changed.slice(0, 5).join('; ')}). Delete this folder and run the backup again.`);
    await writeFile(join(folder, 'fingerprint.json'), JSON.stringify(before), { flag: 'wx' });
    await recordSource(folder, ref); // Last: without it the folder does not count as a finished backup.
    console.log(`Backed up ${Object.keys(before.rows).length} tables, ${Object.values(before.rows).reduce((sum, [count]) => sum + count, 0)} rows. The folder holds emails and password hashes: keep it private.`);
  }
  if (step === 'empty') { await emptyTarget(bin, connection); console.log('Emptied. Photos, functions and settings are still there. Now run copy with a fresh backup.'); }
  if (step === 'copy') { await copyInto(bin, connection, folder, () => recordTarget(folder, ref)); console.log('Copied. Push is off in the new project. Now run compare.'); }
  if (step === 'compare') {
    const found = differences(JSON.parse(await readFile(join(folder, 'fingerprint.json'), 'utf8')), await fingerprint(bin, connection)), platform = found.filter(isPlatform);
    if (platform.length) { console.log('Managed by Supabase; a newer project may differ. Read these and judge them:'); platform.forEach(line => console.log(`  ${line}`)); }
    await report(found.filter(line => !isPlatform(line)), `Database of ${ref} (${values.host})`, platform.length ? 'everything else' : 'everything');
    console.log('Not checked here: function and column rights inside Supabase\'s own schemas (see the security advisor), scheduled jobs, Vault entries, functions, login settings, realtime publications, and whether push is on.');
  }
}

main().catch(error => { console.error(error.message); process.exitCode = 1; });
