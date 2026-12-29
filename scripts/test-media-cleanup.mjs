// Offline tests with a fake client and synthetic paths. Never connects to a project.
import assert from 'node:assert/strict';
import test from 'node:test';
import { BUCKETS, findUnused, photoKey, readReferences, referenceKey, removeUnused, selectUnused } from './lib/media-cleanup.mjs';

const NOW = Date.parse('2027-01-31T00:00:00Z');
const OLD = '2027-01-01T00:00:00Z';
const RECENT = '2027-01-30T00:00:00Z';

function fake({ files = [], stops = [], covers = [], avatars = [], rowCap = 2, listCap = 2, fail = {} } = {}) {
  const row = column => (value, index) => ({ id: String(index).padStart(4, '0'), [column]: value });
  const tables = { journey_stops: stops.map(row('photo_path')), journeys: covers.map(row('cover_image_path')), profiles: avatars.map(row('avatar_path')) };
  const store = new Map(files.map(file => [`${file.bucket ?? 'journey-media'}/${file.name}`, { created: OLD, ...file }]));
  const calls = { removed: [] };
  const from = table => {
    let after = null, size = Infinity;
    const query = {
      select: () => query, order: () => query,
      limit: count => { size = count; return query; },
      gt: (_column, value) => { after = value; return query; },
      then: (resolve, reject) => Promise.resolve(fail.table === table ? { data: null, error: { message: 'x' } }
        : { data: tables[table].filter(item => after === null || item.id > after).slice(0, Math.min(size, rowCap)), error: null }).then(resolve, reject),
    };
    return query;
  };
  const storage = { from: bucket => ({
    async list(prefix, { limit, offset }) {
      if (fail.list === bucket) return { data: null, error: { message: 'x' } };
      const root = `${bucket}/${prefix ? `${prefix}/` : ''}`, entries = new Map();
      for (const [path, file] of store) {
        if (!path.startsWith(root)) continue;
        const [head, ...rest] = path.slice(root.length).split('/');
        entries.set(head, rest.length ? { name: head, id: null } : { name: head, id: path, metadata: { size: 1000 }, created_at: file.created, updated_at: file.updated ?? file.created });
      }
      return { data: [...entries.values()].sort((a, b) => a.name < b.name ? -1 : 1).slice(offset, offset + Math.min(limit, listCap)), error: null };
    },
    async remove(names) {
      if (fail.remove) return { data: null, error: { message: 'x' } };
      const data = names.filter(name => store.delete(`${bucket}/${name}`)).map(name => ({ name }));
      calls.removed.push(...data.map(item => `${bucket}/${item.name}`));
      return { data, error: null };
    },
  }) };
  return { client: { from, storage }, tables, store, calls };
}
const names = list => list.map(file => `${file.bucket}/${file.name}`).sort();

test('a saved full photo also protects its thumbnail', async () => {
  const { client } = fake({ files: [{ name: 'u/j/stops/s/a.full-v1.jpg' }, { name: 'u/j/stops/s/a.thumb-512-v1.jpg' }, { name: 'u/j/stops/s/b.full-v1.jpg' }, { name: 'u/j/stops/s/b.thumb-512-v1.jpg' }], stops: ['journey-media/u/j/stops/s/a.full-v1.jpg'] });
  assert.deepEqual(names((await findUnused(client, NOW)).unused), ['journey-media/u/j/stops/s/b.full-v1.jpg', 'journey-media/u/j/stops/s/b.thumb-512-v1.jpg']);
});

test('a photo used only by a copied journey is kept', async () => {
  const { client } = fake({ files: [{ name: 'deleted-user/deleted-journey/cover/a.jpg' }], covers: ['journey-media/deleted-user/deleted-journey/cover/a.jpg'] });
  assert.deepEqual((await findUnused(client, NOW)).unused, []);
});

test('avatars are matched in their own bucket', async () => {
  const { client } = fake({ files: [{ bucket: 'profile-avatars', name: 'u/a.jpg' }, { bucket: 'profile-avatars', name: 'u/b.jpg' }, { name: 'u/a.jpg' }], avatars: ['profile-avatars/u/a.jpg'] });
  assert.deepEqual(names((await findUnused(client, NOW)).unused), ['journey-media/u/a.jpg', 'profile-avatars/u/b.jpg']);
});

test('short pages from the server never hide files or references', async () => {
  const all = Array.from({ length: 9 }, (_, index) => `u/j/cover/${index}.jpg`);
  const { client } = fake({ files: [...all, 'u/j/cover/x.jpg'].map(name => ({ name })), stops: all.map(name => `journey-media/${name}`), rowCap: 2, listCap: 3 });
  const { files, unused } = await findUnused(client, NOW);
  assert.equal(files.length, 10);
  assert.deepEqual(names(unused), ['journey-media/u/j/cover/x.jpg']);
});

test('recent, recently updated and undated files are kept', () => {
  const file = (createdAt, updatedAt) => ({ bucket: 'journey-media', name: 'u/j/cover/a.jpg', createdAt, updatedAt });
  const keep = [file(RECENT, RECENT), file(OLD, RECENT), file(undefined, undefined), file('bad', OLD), file('2027-01-24T00:00:00Z', undefined)];
  assert.deepEqual(selectUnused(keep, new Set(), NOW), []);
  assert.equal(selectUnused([file(OLD, OLD), file(OLD, undefined)], new Set(), NOW).length, 2);
});

test('any failed read stops the run', async () => {
  const files = [{ name: 'u/j/cover/a.jpg' }];
  for (const table of ['journey_stops', 'journeys', 'profiles']) await assert.rejects(findUnused(fake({ files, stops: ['journey-media/z.jpg'], fail: { table } }).client, NOW), /Could not read/);
  for (const list of BUCKETS) await assert.rejects(findUnused(fake({ files, fail: { list } }).client, NOW), /Could not list/);
});

test('an empty reference list is treated as a fault', async () => {
  const { client, calls } = fake({ files: [{ name: 'u/j/cover/a.jpg' }] });
  await assert.rejects(findUnused(client, NOW), /looks wrong/);
  await assert.rejects(removeUnused(client, [{ bucket: 'journey-media', name: 'u/j/cover/a.jpg' }]), /looks wrong/);
  assert.deepEqual(calls.removed, []);
});

test('finding no files at all is an error, not a clean result', async () => {
  await assert.rejects(findUnused(fake().client, NOW), /secret key/);
});

test('unexpected saved formats stop the run, unrelated images do not', async () => {
  assert.throws(() => referenceKey('https://x.supabase.co/storage/v1/object/sign/journey-media/u/a.jpg?token=t'), /unexpected format/);
  assert.equal(referenceKey('/images/a.jpg'), null);
  assert.equal(referenceKey('https://example.com/a.jpg'), null);
  assert.equal(photoKey('journey-media/u/a.jpg'), 'journey-media/u/a.jpg');
  await assert.rejects(readReferences(fake({ stops: ['journey-media/ok.jpg', 'x/journey-media/secret.jpg'] }).client),
    error => /unexpected format/.test(error.message) && error.message.includes('journey_stops.photo_path for id 0001') && !error.message.includes('secret.jpg'));
});

test('deletes only the approved files and keeps one that came into use', async () => {
  const { client, calls, tables, store } = fake({ files: ['a', 'b', 'c', 'used'].map(name => ({ name: `u/j/cover/${name}.jpg` })), stops: ['journey-media/u/j/cover/used.jpg'] });
  const approved = (await findUnused(client, NOW)).unused.filter(file => !file.name.endsWith('c.jpg'));
  tables.journeys.push({ id: '9999', cover_image_path: 'journey-media/u/j/cover/b.jpg' });
  assert.deepEqual(await removeUnused(client, approved), { removed: 1, skipped: 1, missing: 0 });
  assert.deepEqual(calls.removed, ['journey-media/u/j/cover/a.jpg']);
  assert.equal(store.size, 3);
});

test('a failed or partial deletion is reported', async () => {
  const file = { bucket: 'journey-media', name: 'u/j/cover/gone.jpg' };
  await assert.rejects(removeUnused(fake({ stops: ['journey-media/z.jpg'], fail: { remove: true } }).client, [file]), /At least 0 files were deleted/);
  assert.deepEqual(await removeUnused(fake({ stops: ['journey-media/z.jpg'] }).client, [file]), { removed: 0, skipped: 0, missing: 1 });
});

test('large deletions are sent in batches', async () => {
  const files = Array.from({ length: 230 }, (_, index) => ({ bucket: 'journey-media', name: `u/j/cover/${index}.jpg` }));
  const { client, store } = fake({ files, stops: ['journey-media/z.jpg'] });
  assert.equal((await removeUnused(client, files)).removed, 230);
  assert.equal(store.size, 0);
});
