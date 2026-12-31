// Finds and removes uploaded photos that no journey, stop or profile uses.
// Every read must be complete: a missed reference would delete a photo that is still shown.
export const BUCKETS = ['journey-media', 'profile-avatars'];
export const MIN_AGE_DAYS = 7;
const DAY = 86_400_000;
const PAGE = 500;
const REMOVE_BATCH = 100;

// The database has no foreign key to storage, so list each column that can hold an uploaded path.
// Add new ones here before a feature starts saving photo paths anywhere else.
export const REFERENCES = [
  { table: 'journey_stops', column: 'photo_path' },
  { table: 'journeys', column: 'cover_image_path' },
  { table: 'profiles', column: 'avatar_path' },
];

// A full photo and its thumbnail share one key, so one saved path protects both files.
export const photoKey = path => path.replace(/\.(?:full-v1|thumb-512-v1)\.[a-z0-9]+$/i, '');

export function referenceKey(value) {
  for (const bucket of BUCKETS) if (value.startsWith(`${bucket}/`)) return photoKey(value);
  // A signed URL or other unexpected form still names a file we must keep. Stop instead of guessing.
  if (BUCKETS.some(bucket => value.includes(bucket))) throw new Error('A saved photo path has an unexpected format. Nothing was deleted.');
  return null;
}

export async function readReferences(client) {
  const keys = new Set();
  for (const { table, column } of REFERENCES) {
    let last = null;
    for (;;) {
      let query = client.from(table).select(`id,${column}`).order('id').limit(PAGE);
      if (last !== null) query = query.gt('id', last);
      const { data, error } = await query;
      if (error || !Array.isArray(data)) throw new Error(`Could not read ${table}. Nothing was deleted.`);
      // Stop only on an empty page: the server may cap pages below the requested size.
      if (!data.length) break;
      for (const row of data) {
        let key = null;
        try { key = row[column] ? referenceKey(row[column]) : null; }
        catch (error) { throw new Error(`${error.message} Check ${table}.${column} for id ${row.id}.`); }
        if (key) keys.add(key);
      }
      last = data[data.length - 1].id;
    }
  }
  return keys;
}

export async function listFiles(client, bucket, prefix = '') {
  const files = [];
  for (let offset = 0; ;) {
    const { data, error } = await client.storage.from(bucket).list(prefix, { limit: PAGE, offset, sortBy: { column: 'name', order: 'asc' } });
    if (error || !Array.isArray(data)) throw new Error(`Could not list ${bucket}. Nothing was deleted.`);
    if (!data.length) return files;
    for (const item of data) {
      const name = prefix ? `${prefix}/${item.name}` : item.name;
      if (item.id === null) files.push(...await listFiles(client, bucket, name));
      else files.push({ bucket, name, size: Number(item.metadata?.size) || 0, type: item.metadata?.mimetype, cacheControl: item.metadata?.cacheControl, createdAt: item.created_at, updatedAt: item.updated_at });
    }
    offset += data.length;
  }
}

export function selectUnused(files, keys, now) {
  const cutoff = now - MIN_AGE_DAYS * DAY;
  return files.filter(file => {
    // An unreadable date gives NaN, which fails the comparison and keeps the file.
    const newest = Math.max(Date.parse(file.createdAt), Date.parse(file.updatedAt ?? file.createdAt));
    return newest < cutoff && !keys.has(photoKey(`${file.bucket}/${file.name}`));
  });
}

export async function findUnused(client, now = Date.now()) {
  // List files first: a photo saved while this runs is then seen by the later reference read.
  const files = [];
  for (const bucket of BUCKETS) files.push(...await listFiles(client, bucket));
  // A key without full access gets empty lists instead of an error, which would look like a clean result.
  if (!files.length) throw new Error('No files were found. Check the project ref and that you used the secret key.');
  const keys = await readReferences(client);
  if (!keys.size) throw new Error('No photo is in use according to the database, which looks wrong. Nothing was deleted.');
  return { files, unused: selectUnused(files, keys, now) };
}

export async function removeUnused(client, approved) {
  // Check again after the wait for approval, and never go beyond the approved list.
  const keys = await readReferences(client);
  if (!keys.size) throw new Error('No photo is in use according to the database, which looks wrong. Nothing was deleted.');
  const targets = approved.filter(file => !keys.has(photoKey(`${file.bucket}/${file.name}`)));
  let removed = 0;
  for (const bucket of BUCKETS) {
    const names = targets.filter(file => file.bucket === bucket).map(file => file.name);
    for (let start = 0; start < names.length; start += REMOVE_BATCH) {
      const { data, error } = await client.storage.from(bucket).remove(names.slice(start, start + REMOVE_BATCH));
      if (error || !Array.isArray(data)) throw new Error(`Deletion stopped. At least ${removed} files were deleted, and the last batch may have been too. Run the list again to see what is left.`);
      removed += data.length;
    }
  }
  return { removed, skipped: approved.length - targets.length, missing: targets.length - removed };
}
