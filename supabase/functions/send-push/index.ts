// Edge Function send-push: wiring only, the logic is in core.mjs. Deploy with verify_jwt off; the function checks
// its own x-send-push-secret header. Runbook: docs/push-sender.md.
import { createRpc, handleRequest, readConfig } from './core.mjs';

// The few Edge runtime globals used here, declared so the web app's type check can read this file.
declare const Deno: {
  env: { get(name: string): string | undefined };
  serve(handler: (request: Request) => Promise<Response>): void;
};
declare const EdgeRuntime: { waitUntil(promise: Promise<unknown>): void };

const EXPO_PUSH_URL = 'https://exp.host/--/api/v2/push';

Deno.serve((request) => {
  const config = readConfig((name: string) => Deno.env.get(name), EXPO_PUSH_URL);
  return handleRequest(request, {
    config,
    fetch,
    rpc: config && createRpc({ fetch, config }),
    now: () => Date.now(),
    sleep: (ms: number) => new Promise((resolve) => setTimeout(resolve, ms)),
    log: (line: string) => console.log(line),
    waitUntil: (promise: Promise<unknown>) => EdgeRuntime.waitUntil(promise),
  });
});
