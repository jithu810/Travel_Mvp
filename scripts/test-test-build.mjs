// Checks for scripts/lib/test-build.mjs in a throwaway git repo. Run: node scripts/test-test-build.mjs
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { canReuse, clearStamp, fingerprint, saveStamp } from './lib/test-build.mjs';

const root = mkdtempSync(join(tmpdir(), 'test-build-'));
const write = (file, text) => writeFileSync(join(root, file), text);
try {
  execFileSync('git', ['init', '-q'], { cwd: root });
  for (const dir of ['src', 'tests', 'docs', 'public', 'node_modules', 'dist']) mkdirSync(join(root, dir));
  write('.gitignore', 'node_modules\ndist\n');
  write('src/a.ts', '1'); write('next.config.ts', '1'); write('node_modules/.package-lock.json', '1');
  let variables = { NEXT_PUBLIC_X: '1' };
  let last = fingerprint(root, variables);
  const same = (why, act) => { act(); assert.equal(fingerprint(root, variables), last, why); };
  const changes = (why, act) => { act(); const now = fingerprint(root, variables); assert.notEqual(now, last, why); last = now; };
  same('no change', () => {});
  same('test file', () => write('tests/a.spec.ts', '1'));
  same('document', () => write('docs/a.md', '1'));
  same('test runner config', () => { write('playwright.config.ts', '1'); write('playwright.creation.config.ts', '1'); });
  same('generated next-env.d.ts', () => write('next-env.d.ts', '1'));
  same('unrelated and force variables', () => { variables = { ...variables, PATH: 'x', JOURNEY_TEST_REBUILD: '1' }; });
  changes('edited source', () => write('src/a.ts', '2'));
  changes('new untracked source', () => write('src/b.ts', '1'));
  changes('deleted source', () => rmSync(join(root, 'src/b.ts')));
  changes('public asset', () => write('public/a.svg', '1'));
  changes('config', () => write('next.config.ts', '2'));
  changes('build variable', () => { variables = { ...variables, NEXT_PUBLIC_X: '2' }; });
  changes('installed packages', () => write('node_modules/.package-lock.json', '2'));

  const dist = join(root, 'dist');
  assert.equal(canReuse(dist, last), false, 'no build yet');
  write('dist/BUILD_ID', 'one'); assert.equal(canReuse(dist, last), false, 'build without a stamp');
  saveStamp(dist, last); assert.equal(canReuse(dist, last), true, 'matching build');
  assert.equal(canReuse(dist, 'other'), false, 'other inputs');
  write('dist/BUILD_ID', 'two'); assert.equal(canReuse(dist, last), false, 'rebuilt by something else');
  saveStamp(dist, last); clearStamp(dist); assert.equal(canReuse(dist, last), false, 'cleared stamp');
  console.log('test-build checks passed');
} finally {
  rmSync(root, { recursive: true, force: true });
}
