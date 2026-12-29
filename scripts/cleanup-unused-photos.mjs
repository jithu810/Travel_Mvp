// Lists uploaded photos that nothing uses. Deletes them only with --delete and a typed confirmation.
//   node scripts/cleanup-unused-photos.mjs --project <project-ref> [--delete]
// Asks for the project's secret (service role) key without showing it. The key is never saved or printed.
import readline from 'node:readline';
import { Writable } from 'node:stream';
import { parseArgs } from 'node:util';
import { createClient } from '@supabase/supabase-js';
import { findUnused, MIN_AGE_DAYS, removeUnused } from './lib/media-cleanup.mjs';

function ask(question, hidden = false) {
  const output = hidden ? new Writable({ write: (_chunk, _encoding, done) => done() }) : process.stdout;
  if (hidden) process.stdout.write(question);
  const prompt = readline.createInterface({ input: process.stdin, output, terminal: true });
  return new Promise((resolve, reject) => {
    let answered = false;
    prompt.on('close', () => { if (!answered) reject(new Error('Cancelled. Nothing was deleted.')); });
    prompt.question(hidden ? '' : question, answer => {
      answered = true;
      prompt.close();
      if (hidden) process.stdout.write('\n');
      resolve(answer.trim());
    });
  });
}

async function main() {
  const { values } = parseArgs({ options: { project: { type: 'string' }, delete: { type: 'boolean', default: false } } });
  if (!/^[a-z0-9]{20}$/.test(values.project ?? '')) throw new Error('Add --project followed by the 20-character Supabase project ref.');
  if (!process.stdin.isTTY) throw new Error('Run this yourself in a terminal: it asks for the key and a confirmation.');
  const key = await ask('Supabase secret key (hidden): ', true);
  if (!key) throw new Error('No key entered.');
  const client = createClient(`https://${values.project}.supabase.co`, key, {
    auth: { persistSession: false, autoRefreshToken: false },
    global: { fetch: (input, init) => fetch(input, { ...init, signal: AbortSignal.timeout(30_000) }) },
  });

  const { files, unused } = await findUnused(client);
  for (const file of unused) console.log(`${file.createdAt.slice(0, 10)}  ${String(Math.ceil(file.size / 1024)).padStart(6)} KB  ${file.bucket}/${file.name}`);
  const megabytes = (unused.reduce((sum, file) => sum + file.size, 0) / 1e6).toFixed(1);
  console.log(`${unused.length} of ${files.length} files are unused and older than ${MIN_AGE_DAYS} days (${megabytes} MB).`);
  if (!unused.length) return;
  if (!values.delete) { console.log('Nothing was deleted. Add --delete to remove them.'); return; }

  const phrase = `delete ${unused.length}`;
  if (await ask(`This cannot be undone. Type "${phrase}" to continue: `) !== phrase) { console.log('Not confirmed. Nothing was deleted.'); return; }
  const { removed, skipped, missing } = await removeUnused(client, unused);
  console.log(`Deleted ${removed} files.`);
  if (skipped) console.log(`Kept ${skipped} that came into use meanwhile.`);
  if (missing) { console.log(`${missing} were not confirmed as deleted. Run the list again.`); process.exitCode = 1; }
}

main().catch(error => { console.error(error.message); process.exitCode = 1; });
