import { spawn } from 'node:child_process';
import { canReuse, clearStamp, fingerprint, saveStamp } from './lib/test-build.mjs';
const env = { ...process.env,JOURNEY_CREATION_TEST: '1',NEXT_PUBLIC_SITE_URL: 'https://journey.example',NEXT_PUBLIC_SUPABASE_URL: 'http://127.0.0.1:54329',NEXT_PUBLIC_SUPABASE_PUBLISHABLE_KEY: 'test-public-key',NEXT_PUBLIC_SUPABASE_ANON_KEY: '' };
const next = 'node_modules/next/dist/bin/next';
const dist = '.next-creation-tests'; // same as distDir in next.config.ts
const before = fingerprint('.',env);
if (process.env.JOURNEY_TEST_REBUILD !== '1' && canReuse(dist,before)) {
  console.log('Reusing the test build: its inputs have not changed. Set JOURNEY_TEST_REBUILD=1 to force a build.');
} else {
  clearStamp(dist);
  const build = spawn(process.execPath,[next,'build'],{ env,stdio: 'inherit' });
  const result = await new Promise(resolve => build.on('exit',resolve));
  if (result !== 0) process.exit(result || 1);
  // A file edited during the build may or may not be in it, so that build is not reused.
  if (fingerprint('.',env) === before) saveStamp(dist,before);
}
const server = spawn(process.execPath,[next,'start','-p','3200'],{ env,stdio: 'inherit' });
for (const signal of ['SIGTERM','SIGINT']) process.on(signal,() => { server.kill(signal); process.exit(); });
server.on('exit',code => process.exit(code || 0));
