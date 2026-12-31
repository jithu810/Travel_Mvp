// Saves, copies and compares the uploaded photos for the region move (docs/mumbai-move.md). Each step can be run again and
// continues where it stopped. Nothing is ever overwritten or deleted in a project.
import { createHash } from 'node:crypto';
import { mkdir, readFile, rename, stat, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { BUCKETS, listFiles } from './media-cleanup.mjs';

const sha = value => createHash('sha256').update(value).digest('hex');
const pathOf = file => `${file.bucket}/${file.name}`;
const manifestPath = folder => join(folder, 'photos.json');
// Never the uploaded name: hashed names cannot leave the folder or clash on Windows. A replaced photo gets a new name.
const localName = file => sha(`${pathOf(file)}\n${file.updatedAt}`);
const failed = (what, file, error) => new Error(`Could not ${what} ${pathOf(file)} (${error?.statusCode ?? error?.status ?? error?.name ?? 'no answer'}). Run the same step again to continue.`);

async function listAll(client) {
  const files = [];
  for (const bucket of BUCKETS) files.push(...await listFiles(client, bucket));
  return files.filter(file => !file.name.endsWith('.emptyFolderPlaceholder')); // Made by the dashboard, not a photo.
}
async function download(client, file) {
  const { data, error } = await client.storage.from(file.bucket).download(file.name);
  if (error || !data) throw failed('download', file, error);
  const bytes = Buffer.from(await data.arrayBuffer());
  if (bytes.length !== file.size) throw failed('download all of', file);
  return bytes;
}
async function bucketSettings(client, name) {
  const { data, error } = await client.storage.getBucket(name);
  if (error || !data) return { error };
  return { settings: { public: data.public, fileSizeLimit: data.file_size_limit ?? null, allowedMimeTypes: data.allowed_mime_types ? [...data.allowed_mime_types].sort() : null } };
}
const same = (a, b) => JSON.stringify(a) === JSON.stringify(b);

export async function savePhotos(client, folder, progress = () => {}) {
  const buckets = {};
  for (const name of BUCKETS) {
    const { settings } = await bucketSettings(client, name);
    if (!settings) throw new Error(`Could not read the settings of ${name}. Check the project ref and that you used the secret key.`);
    buckets[name] = settings;
  }
  const files = await listAll(client);
  // A key without full access gets empty lists instead of an error.
  if (!files.length) throw new Error('No photos were found. Check the project ref and that you used the secret key.');
  await mkdir(join(folder, 'photos'), { recursive: true });
  const saved = [];
  for (const [index, file] of files.entries()) {
    const local = localName(file), path = join(folder, 'photos', local);
    let bytes;
    if ((await stat(path).catch(() => null))?.size === file.size) bytes = await readFile(path);
    else {
      bytes = await download(client, file);
      await writeFile(`${path}.part`, bytes);
      await rename(`${path}.part`, path); // A stopped download never looks finished.
    }
    saved.push({ bucket: file.bucket, name: file.name, size: file.size, type: file.type, cacheControl: file.cacheControl, sha256: sha(bytes), local });
    progress(index + 1, files.length);
  }
  await writeFile(manifestPath(folder), JSON.stringify({ buckets, files: saved }, null, 2));
  return saved;
}

export async function readManifest(folder) {
  return JSON.parse(await readFile(manifestPath(folder), 'utf8').catch(() => { throw new Error('This folder holds no finished photo backup. Run photos-save first.'); }));
}

export async function copyPhotos(client, folder, progress = () => {}) {
  const { buckets, files } = await readManifest(folder);
  for (const [name, settings] of Object.entries(buckets)) {
    const current = await bucketSettings(client, name);
    if (current.settings) {
      if (!same(current.settings, settings)) throw new Error(`${name} already exists in the new project with other settings. Nothing was uploaded.`);
      continue;
    }
    // Only a clear "not found" may lead to creating one; a wrong key or a network fault must stop here.
    if (!/not.?found/i.test(current.error?.message ?? '')) throw new Error(`Could not read the settings of ${name} in the new project. Check the project ref and the secret key.`);
    const { error } = await client.storage.createBucket(name, settings);
    if (error) throw new Error(`Could not create ${name} (${error.statusCode ?? error.status ?? error.name}).`);
  }
  const present = new Map((await listAll(client)).map(file => [pathOf(file), file]));
  let uploaded = 0;
  for (const [index, file] of files.entries()) {
    const there = present.get(pathOf(file));
    if (there && there.size !== file.size) throw new Error(`${pathOf(file)} is already in the new project with another size. It was not overwritten.`);
    if (!there) {
      const bytes = await readFile(join(folder, 'photos', file.local));
      if (sha(bytes) !== file.sha256) throw new Error(`The saved copy of ${pathOf(file)} is damaged. Run photos-save again into a new folder.`);
      const seconds = /max-age=(\d+)/.exec(file.cacheControl ?? '')?.[1] ?? '3600';
      const { error } = await client.storage.from(file.bucket).upload(file.name, bytes, { contentType: file.type, cacheControl: seconds, upsert: false });
      if (error) throw failed('upload', file, error);
      uploaded++;
    }
    progress(index + 1, files.length);
  }
  return { uploaded, already: files.length - uploaded };
}

/** Reads every photo back and compares it with the backup. Works for the new project, and for the old one to see what changed since. */
export async function comparePhotos(client, folder, progress = () => {}) {
  const { buckets, files } = await readManifest(folder);
  const found = [];
  for (const [name, settings] of Object.entries(buckets)) if (!same((await bucketSettings(client, name)).settings, settings)) found.push(`${name}: bucket settings differ or could not be read`);
  const present = new Map((await listAll(client)).map(file => [pathOf(file), file]));
  for (const [index, file] of files.entries()) {
    const there = present.get(pathOf(file));
    present.delete(pathOf(file));
    if (!there) found.push(`${pathOf(file)}: missing`);
    else if (there.size !== file.size) found.push(`${pathOf(file)}: size differs`);
    else if (there.type !== file.type) found.push(`${pathOf(file)}: file type differs`);
    else if (there.cacheControl !== file.cacheControl) found.push(`${pathOf(file)}: cache time differs`);
    else if (sha(await download(client, there)) !== file.sha256) found.push(`${pathOf(file)}: content differs`);
    progress(index + 1, files.length);
  }
  for (const path of present.keys()) found.push(`${path}: not in the backup`);
  return found;
}
