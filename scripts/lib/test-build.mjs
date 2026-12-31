// Decides whether the creation test build can be reused. When in doubt it says no:
// a slow rebuild is better than tests passing against old code.
// Local settings files that git ignores are deliberately not read. After changing one,
// set JOURNEY_TEST_REBUILD=1 for the next run.
import { execFileSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { existsSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';

// Everything else in the repo counts as a build input, so new files are covered by default.
const NOT_INPUTS = [/^\./, /^(docs|supabase|tests)\//, /^playwright\.[^/]*config\.ts$|^playwright\.config\.ts$/, /\.md$/, /^next-env\.d\.ts$/];
const BUILD_VARIABLES = /^(NEXT_|JOURNEY_(?!TEST_REBUILD)|VERCEL|NODE_|TURBOPACK)/;
const STAMP = 'test-build.json';

const sha = path => existsSync(path) ? createHash('sha256').update(readFileSync(path)).digest('hex') : 'missing';

export function fingerprint(root, variables) {
  const hash = createHash('sha256');
  const add = (...parts) => hash.update(JSON.stringify(parts) + '\n');
  // Rendered pages may contain the date, so a build is never reused on another day.
  add('runtime', process.version, process.platform, process.arch, new Date().toDateString());
  for (const name of Object.keys(variables).filter(name => BUILD_VARIABLES.test(name)).sort()) add('variable', name, variables[name]);
  const files = execFileSync('git', ['ls-files', '-z', '--cached', '--others', '--exclude-standard'], { cwd: root, encoding: 'utf8', maxBuffer: 64 * 1024 * 1024 }).split('\0');
  for (const file of [...new Set(files)].filter(Boolean).sort()) {
    if (!NOT_INPUTS.some(pattern => pattern.test(file))) add('file', file, sha(join(root, file)));
  }
  // Written by npm on every install, so it follows what is really installed.
  add('installed', sha(join(root, 'node_modules/.package-lock.json')));
  return hash.digest('hex');
}

const buildId = dist => readFileSync(join(dist, 'BUILD_ID'), 'utf8').trim();

export function canReuse(dist, current) {
  try {
    const stamp = JSON.parse(readFileSync(join(dist, STAMP), 'utf8'));
    return stamp.fingerprint === current && stamp.buildId === buildId(dist);
  } catch {
    return false;
  }
}

export function clearStamp(dist) {
  rmSync(join(dist, STAMP), { force: true });
}

export function saveStamp(dist, current) {
  writeFileSync(join(dist, STAMP), JSON.stringify({ fingerprint: current, buildId: buildId(dist) }));
}
