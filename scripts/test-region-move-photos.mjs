// Offline tests for the photo copy and the guards of the region move: a made-up storage server on 127.0.0.1, synthetic files.
import assert from 'node:assert/strict';
import { createServer } from 'node:http';
import { mkdir, mkdtemp, readdir, rm, symlink, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test from 'node:test';
import { createClient } from '@supabase/supabase-js';
import { checkCopied, checkFolder, checkNotLive, checkTarget, databaseConnection, markLive, NEW_REGION, OLD_REGION, readSource, recordSource, recordTarget } from './lib/region-move-guards.mjs';
import { comparePhotos, copyPhotos, savePhotos } from './lib/region-move-photos.mjs';

const settings = { public: false, file_size_limit: 15728640, allowed_mime_types: ['image/webp', 'image/jpeg', 'image/png'] };
const OLD = 'a'.repeat(20), NEW = 'b'.repeat(20);

/** Speaks the parts of the Supabase storage API that the scripts use. Lists at most 2 entries at a time, to test paging. */
async function storage({ withBuckets = true, files = {} } = {}) {
  const state = { buckets: new Map(withBuckets ? ['journey-media', 'profile-avatars'].map(id => [id, { ...settings }]) : []), files: new Map(), writes: 0, failAfter: Infinity, denied: false };
  const put = (path, body, type = 'image/jpeg', cache = 'max-age=3600') => state.files.set(path, { body: Buffer.from(body), type, cache, at: '2027-01-01T00:00:00Z' });
  Object.entries(files).forEach(([path, body]) => put(path, body));
  const server = createServer(async (request, response) => {
    const chunks = []; for await (const chunk of request) chunks.push(chunk);
    const body = Buffer.concat(chunks), path = decodeURIComponent(new URL(request.url, 'http://x').pathname).replace('/storage/v1/', '');
    const json = (status, value) => { response.writeHead(status, { 'content-type': 'application/json' }); response.end(JSON.stringify(value)); };
    const missing = message => json(400, { statusCode: '404', error: message, message });
    if (state.denied) return json(400, { statusCode: '403', error: 'Unauthorized', message: 'Invalid Compact JWS' });
    if (path === 'bucket' && request.method === 'POST') { const { id, ...rest } = JSON.parse(body); state.buckets.set(id, { public: rest.public, file_size_limit: rest.file_size_limit, allowed_mime_types: rest.allowed_mime_types }); return json(200, { name: id }); }
    if (path.startsWith('bucket/')) { const id = path.slice(7), bucket = state.buckets.get(id); return bucket ? json(200, { id, name: id, ...bucket }) : missing('Bucket not found'); }
    if (path.startsWith('object/list/')) {
      const { prefix, limit, offset } = JSON.parse(body), root = `${path.slice(12)}/${prefix ? `${prefix}/` : ''}`, entries = new Map();
      for (const [name, file] of state.files) if (name.startsWith(root)) {
        const [head, ...rest] = name.slice(root.length).split('/');
        entries.set(head, rest.length ? { name: head, id: null } : { name: head, id: name, created_at: file.at, updated_at: file.at, metadata: { size: file.body.length, mimetype: file.type, cacheControl: file.cache } });
      }
      return json(200, [...entries.values()].sort((a, b) => a.name < b.name ? -1 : 1).slice(offset, offset + Math.min(limit, 2)));
    }
    const name = path.replace(/^object\//, '');
    if (request.method === 'POST') {
      if (state.writes >= state.failAfter) return json(500, { statusCode: '500', message: 'stopped' });
      if (state.files.has(name)) return json(400, { statusCode: '409', message: 'The resource already exists' });
      state.writes++; put(name, body, request.headers['content-type'], request.headers['cache-control']);
      return json(200, { Id: name, Key: name });
    }
    const file = state.files.get(name);
    if (!file) return missing('Object not found');
    response.writeHead(200, { 'content-type': file.type }); response.end(file.body);
  });
  await new Promise(resolve => server.listen(0, '127.0.0.1', resolve));
  const client = createClient(`http://127.0.0.1:${server.address().port}`, 'synthetic-key', { auth: { persistSession: false, autoRefreshToken: false } });
  return { state, put, client, close: () => new Promise(resolve => { server.closeAllConnections(); server.close(resolve); }) };
}
const photos = { 'journey-media/u1/j1/cover/a.jpg': 'aaaa', 'journey-media/u1/j1/cover/b.jpg': 'bbbbb', 'journey-media/u1/j1/stops/s 1/é.jpg': 'cc', 'journey-media/u2/d.jpg': 'dddddd', 'journey-media/u3/e.jpg': 'e', 'profile-avatars/u1/A.jpg': 'one', 'profile-avatars/u1/a.jpg': 'two' };

test('photos: saved, copied and compared, and each kind of loss is noticed', async t => {
  const home = await mkdtemp(join(tmpdir(), 'region-photos-')); t.after(() => rm(home, { recursive: true, force: true }));
  const old = await storage({ files: photos }), fresh = await storage({ withBuckets: false }); t.after(() => old.close()); t.after(() => fresh.close());
  old.put('journey-media/u4/.emptyFolderPlaceholder', '', 'application/octet-stream');
  assert.equal((await savePhotos(old.client, home)).length, 7);
  assert.equal((await readdir(join(home, 'photos'))).length, 7);

  fresh.state.failAfter = 3;
  await assert.rejects(copyPhotos(fresh.client, home), /Could not upload .*again/);
  assert.equal((await comparePhotos(fresh.client, home)).filter(line => line.endsWith('missing')).length, 4);
  fresh.state.failAfter = Infinity;
  assert.deepEqual(await copyPhotos(fresh.client, home), { uploaded: 4, already: 3 });
  assert.deepEqual(await comparePhotos(fresh.client, home), []);
  assert.deepEqual([...fresh.state.buckets.values()][0], { ...settings, allowed_mime_types: [...settings.allowed_mime_types].sort() });
  assert.deepEqual(await comparePhotos(old.client, home), []);

  const path = 'journey-media/u1/j1/cover/a.jpg';
  for (const [change, expected] of [
    [() => fresh.put(path, 'aaaX'), /content differs/], [() => fresh.put(path, 'aaaaa'), /size differs/],
    [() => fresh.put(path, 'aaaa', 'image/png'), /type differs/], [() => fresh.put(path, 'aaaa', 'image/jpeg', 'no-cache'), /cache time differs/],
    [() => fresh.state.files.delete(path), /missing/], [() => { fresh.put(path, 'aaaa'); fresh.put('journey-media/x.jpg', 'x'); }, /not in the backup/],
    [() => { fresh.state.files.delete('journey-media/x.jpg'); fresh.state.buckets.get('journey-media').public = true; }, /bucket settings differ/],
  ]) { change(); const found = await comparePhotos(fresh.client, home); assert.equal(found.length, 1); assert.match(found[0], expected); }
  await assert.rejects(copyPhotos(fresh.client, home), /other settings/);
  fresh.state.buckets.get('journey-media').public = false; fresh.put(path, 'longer');
  await assert.rejects(copyPhotos(fresh.client, home), /not overwritten/);
  assert.equal(fresh.state.files.get(path).body.toString(), 'longer');
});

test('photos: a wrong key or a damaged saved file stops the copy', async t => {
  const home = await mkdtemp(join(tmpdir(), 'region-photos-')); t.after(() => rm(home, { recursive: true, force: true }));
  const old = await storage({ files: photos }), fresh = await storage({ withBuckets: false }); t.after(() => old.close()); t.after(() => fresh.close());
  await assert.rejects(copyPhotos(fresh.client, home), /photos-save first/);
  old.state.denied = true; await assert.rejects(savePhotos(old.client, home), /secret key/); old.state.denied = false;
  await savePhotos(old.client, home);
  fresh.state.denied = true; await assert.rejects(copyPhotos(fresh.client, home), /secret key/); assert.equal(fresh.state.buckets.size, 0); fresh.state.denied = false;
  const names = await readdir(join(home, 'photos'));
  await Promise.all(names.map(name => writeFile(join(home, 'photos', name), 'damaged')));
  await assert.rejects(copyPhotos(fresh.client, home), /damaged/);
  assert.equal(fresh.state.files.size, 0);
});

test('guards: folder, region and old project', async t => {
  const home = await mkdtemp(join(tmpdir(), 'region-guard-')); t.after(() => rm(home, { recursive: true, force: true }));
  const env = { OneDriveConsumer: join(home, 'synced') };
  await mkdir(join(home, 'synced')); await mkdir(join(home, 'repo', '.git'), { recursive: true }); await mkdir(join(home, 'OneDrive - Work'));
  await symlink(join(home, 'synced'), join(home, 'link'), 'junction');
  assert.ok(checkFolder(join(home, 'fine', 'new'), env).endsWith('new'));
  for (const bad of ['synced', 'synced/deep/er', 'link/x', 'OneDrive - Work/x']) assert.throws(() => checkFolder(join(home, bad), env), /synced folder/, bad);
  assert.throws(() => checkFolder(join(home, 'repo', 'a', 'b'), env), /git repository/);
  assert.throws(() => checkFolder('backup', env), /full path/); assert.throws(() => checkFolder(undefined, env), /full path/);

  const ca = join(home, 'ca.crt'); await writeFile(ca, 'synthetic');
  assert.throws(() => databaseConnection(NEW, 'aws-1-ap-south-1.pooler.supabase.com', [NEW_REGION]), /--ca/);
  assert.deepEqual(databaseConnection(NEW, 'aws-1-ap-south-1.pooler.supabase.com', [NEW_REGION], ca), { host: 'aws-1-ap-south-1.pooler.supabase.com', port: 5432, user: `postgres.${NEW}`, database: 'postgres', ca });
  assert.throws(() => databaseConnection(OLD, 'aws-0-ap-northeast-2.pooler.supabase.com', [NEW_REGION]), /Nothing was changed/);
  assert.throws(() => databaseConnection(OLD, 'aws-0-ap-south-1.pooler.supabase.com', [OLD_REGION]), /Nothing was changed/);
  for (const host of [undefined, `db.${NEW}.supabase.co`, 'aws-1-ap-south-1.pooler.supabase.com.evil.test']) assert.throws(() => databaseConnection(NEW, host, [NEW_REGION]), /Session pooler/);
  assert.throws(() => databaseConnection('short', 'aws-1-ap-south-1.pooler.supabase.com', [NEW_REGION]), /20-character/);

  await assert.rejects(readSource(home), /no finished database backup/); await assert.rejects(checkTarget(home, NEW), /no finished/);
  await recordSource(home, OLD);
  await checkTarget(home, NEW); await assert.rejects(checkTarget(home, OLD), /never written to/); await assert.rejects(recordSource(home, NEW), /EEXIST/);
  await assert.rejects(checkCopied(home, NEW), /Run copy first/); await assert.rejects(recordTarget(home, OLD), /never written to/);
  await recordTarget(home, NEW); await recordTarget(home, NEW); await checkCopied(home, NEW);
  await assert.rejects(checkCopied(home, 'c'.repeat(20)), /another project/); await assert.rejects(recordTarget(home, 'c'.repeat(20)), /another project/);
  await checkNotLive(home, NEW); await assert.rejects(markLive(home, 'c'.repeat(20)), /another project/);
  await markLive(home, NEW); await assert.rejects(checkNotLive(home, NEW), /marked as live/);
});
