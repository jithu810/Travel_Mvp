// LOCAL ONLY: supabase/functions/send-push (core.mjs, index.ts) against a fake Expo server on 127.0.0.1. Every other
// destination is refused by the fetch guard below. Synthetic data only. The last part runs core.mjs against the real
// migration in PGlite, with a small stand-in for the PostgREST /rest/v1/rpc layer.
import assert from 'node:assert/strict';
import { createServer } from 'node:http';
import { readdir } from 'node:fs/promises';
import { offlineDb, migrations, migrationDirectory } from './lib/offline-db.mjs';
import { buildMessage, cleanName, createRpc, handleRequest, readConfig, run } from '../supabase/functions/send-push/core.mjs';

const realFetch = globalThis.fetch;
globalThis.fetch = (input, options) => {
  const url = new URL(typeof input === 'string' ? input : input.url);
  if (url.hostname !== '127.0.0.1') throw new Error(`outside network refused: ${url.hostname}`);
  return realFetch(input, options);
};

let checks = 0;
const eq = (a, b, m) => { assert.deepEqual(a, b, m); checks++; };
const ok = (v, m) => { assert.ok(v, m); checks++; };

// Sentinels: none of these may ever reach a log line.
const S = { token: 'SENTTOKEN', name: 'SENTNAME', title: 'SENTTITLE', body: 'SENTBODY', secret: 'SENTSECRET', expo: 'SENTEXPO',
  key: 'SENTAPIKEY', message: 'SENTMESSAGE', thrown: 'SENTTHROWN' };
const logs = [];
const printed = [];
for (const k of ['log', 'warn', 'error', 'info', 'debug']) {
  const real = console[k].bind(console);
  console[k] = (...a) => { printed.push(a.map(String).join(' ')); real(...a); };
}

// Fake server: handler(path, body, headers) returns { status, body, raw, destroy, hang }.
let handler;
const requests = [];
const server = createServer((req, res) => {
  let text = '';
  req.on('data', c => { text += c; });
  req.on('end', async () => {
    try {
      const body = text ? JSON.parse(text) : null;
      requests.push({ path: req.url, method: req.method, headers: req.headers, body });
      const out = await handler(req.url, body, req.headers);
      if (out.destroy) return req.socket.destroy();
      if (out.hang) return;
      res.writeHead(out.status ?? 200, { 'Content-Type': 'application/json' });
      res.end(out.raw ?? JSON.stringify(out.body ?? {}));
    } catch (e) {
      console.error('fake server failed', e.message);
      res.writeHead(599);
      res.end();
    }
  });
});
await new Promise(r => server.listen(0, '127.0.0.1', r));
const base = `http://127.0.0.1:${server.address().port}`;

const nid = n => `a4000000-0000-4000-8000-${String(n).padStart(12, '0')}`;
const tokenOf = n => `ExponentPushToken[${S.token}-${n}]`;
const item = (n, kind = 'friend_request', over = {}) => ({ id: n, token: tokenOf(n), kind, notificationId: nid(n),
  name: kind === 'announcement' ? null : `${S.name} ${n}`, title: kind === 'announcement' ? S.title : null,
  body: kind === 'announcement' ? S.body : null, ...over });
let tickets = 0;
const ticketId = () => `ticket-synthetic-${String(++tickets).padStart(8, '0')}`;
const okSend = (_path, body) => ({ body: { data: body.map(() => ({ status: 'ok', id: ticketId() })) } });

const env = { SEND_PUSH_SECRET: `${S.secret}${'x'.repeat(32)}`, EXPO_ACCESS_TOKEN: S.expo, EXPO_PROJECT_NAME: '@synthetic/journey',
  SUPABASE_URL: base, SUPABASE_SECRET_KEYS: JSON.stringify({ default: S.key }) };
const configFor = over => readConfig(n => ({ ...env, ...over })[n], `${base}/push`);
const config = configFor({});

// Scripted database: claim answers from `batches`, receipts from `receipts`.
function fake({ batches = [], receipts = [], finishFailures = 0, over = {} } = {}) {
  let clock = 0;
  let claims = 0;
  const state = { rpcCalls: [], finishes: [], receiptFinishes: [], sleeps: [], waited: [], fetches: 0, finishFailures };
  const rpc = async (name, args) => {
    state.rpcCalls.push({ name, args });
    if (name === 'push_claim_batch') {
      const messages = batches.shift();
      if (!messages) return { claimId: null, claimed: 0, messages: [] };
      return { claimId: `claim-${++claims}`, claimed: messages.claimed ?? messages.length, messages: [...messages] };
    }
    if (name === 'push_claim_receipts') return { items: receipts };
    if (state.finishFailures > 0) { state.finishFailures -= 1; throw new Error(`${S.thrown} database`); }
    (name === 'push_finish_batch' ? state.finishes : state.receiptFinishes).push(args);
    return {};
  };
  const deps = { config, fetch: (...a) => { state.fetches += 1; return fetch(...a); }, rpc, now: () => clock,
    sleep: async ms => { state.sleeps.push(ms); clock += ms; }, log: line => logs.push(line),
    waitUntil: p => { state.waited.push(p); }, ...over };
  state.advance = ms => { clock += ms; };
  return { deps, state };
}

try {
  // 17. 405, 500 and 401 touch nothing.
  {
    const request = (method, secret, body) => new Request('http://127.0.0.1/send-push', { method, body,
      headers: secret === undefined ? {} : { 'x-send-push-secret': secret } });
    const { deps, state } = fake({ batches: [[item(1)]] });
    for (const method of ['GET', 'PUT', 'DELETE', 'OPTIONS', 'PATCH']) eq((await handleRequest(request(method, config.secret), deps)).status, 405, method);
    for (const missing of ['SEND_PUSH_SECRET', 'EXPO_ACCESS_TOKEN', 'EXPO_PROJECT_NAME', 'SUPABASE_URL', 'SUPABASE_SECRET_KEYS']) {
      for (const value of [undefined, '']) {
        const broken = configFor({ [missing]: value });
        eq(broken, null, `${missing}=${value}`);
        const answer = await handleRequest(request('POST', env.SEND_PUSH_SECRET), { ...deps, config: broken });
        eq([answer.status, await answer.json()], [500, { error: 'not_configured' }]);
      }
    }
    eq(configFor({ SEND_PUSH_SECRET: 's'.repeat(31) }), null, 'secret under 32 characters');
    ok(configFor({ SEND_PUSH_SECRET: 's'.repeat(32) }), '32 is enough');
    for (const secret of [undefined, '', 'wrong', config.secret.slice(0, -1), `${config.secret}x`, config.secret.toUpperCase()]) {
      const answer = await handleRequest(request('POST', secret), deps);
      eq([answer.status, await answer.json()], [401, { error: 'unauthorized' }], `secret ${secret}`);
    }
    eq([state.rpcCalls.length, state.fetches, state.waited.length], [0, 0, 0], 'no database or Expo call');
    handler = okSend;
    const good = request('POST', config.secret, `not json ${S.body}`);
    const answer = await handleRequest(good, deps);
    eq([answer.status, await answer.json(), state.waited.length, good.bodyUsed], [202, { accepted: true }, 1, false], '202, work in the background, body ignored');
    eq((await state.waited[0]).stop, 'done');

    // Server key choice.
    const headersFor = async over => {
      handler = () => ({ body: { claimed: 0 } });
      requests.length = 0;
      const c = configFor(over);
      await createRpc({ fetch, config: c })('push_claim_batch', { p_limit: 100 });
      const r = requests[0];
      return [r.path, r.method, r.body, r.headers.apikey, r.headers.authorization];
    };
    eq(await headersFor({}), ['/rest/v1/rpc/push_claim_batch', 'POST', { p_limit: 100 }, S.key, undefined], 'new key: apikey only');
    for (const keys of [undefined, 'not json', '{}', '{"other":"x"}', 'null'])
      eq((await headersFor({ SUPABASE_SECRET_KEYS: keys, SUPABASE_SERVICE_ROLE_KEY: 'legacy-synthetic' })).slice(3), ['legacy-synthetic', 'Bearer legacy-synthetic'], `fallback for ${keys}`);
    handler = () => ({ status: 500, raw: S.message });
    await assert.rejects(createRpc({ fetch, config })('push_claim_batch', {}), e => !e.message.includes(S.message)); checks++;
  }

  // 18. 250 messages: 100/100/50, exact section 8 payload.
  {
    const kinds = ['friend_request', 'friend_accepted', 'announcement'];
    const all = Array.from({ length: 250 }, (_, i) => item(i + 1, kinds[i % 3]));
    const { deps, state } = fake({ batches: [all.slice(0, 100), all.slice(100, 200), all.slice(200)] });
    handler = okSend;
    requests.length = 0;
    const summary = await run(deps);
    eq(requests.map(r => [r.path, r.method, r.body.length]), [['/push/send', 'POST', 100], ['/push/send', 'POST', 100], ['/push/send', 'POST', 50]]);
    ok(requests.every(r => r.headers.authorization === `Bearer ${S.expo}` && r.headers['content-type'] === 'application/json'));
    const want = all.map(m => {
      const spec = {
        friend_request: ['buddy_request', 'buddy-requests', 'high', 'Buddy request', `${m.name} wants to be your travel buddy.`],
        friend_accepted: ['buddy_accepted', 'buddy-requests', 'high', 'Buddy request accepted', `${m.name} accepted your buddy request.`],
        announcement: ['announcement', 'news-updates', 'normal', S.title, S.body] }[m.kind];
      const [type, channelId, priority, title, body] = spec;
      return { to: m.token, title, body, channelId, priority, ttl: 86400, tag: m.notificationId,
        data: { v: 1, type, notificationId: m.notificationId, url: '/notifications' } };
    });
    eq(requests.flatMap(r => r.body), want);
    eq(state.rpcCalls.filter(c => c.name === 'push_claim_batch').map(c => c.args), Array(4).fill({ p_limit: 100 }));
    eq(state.finishes.map(f => [f.p_claim, f.p_results.length, f.p_hold]), [['claim-1', 100, null], ['claim-2', 100, null], ['claim-3', 50, null]]);
    eq(state.sleeps, [500, 500], '500 ms between sends');
    eq([summary.event, summary.stop, summary.claimed, summary.sent, summary.ticketed], ['send_push', 'done', 250, 250, 250]);
    eq(state.rpcCalls.at(-1), { name: 'push_claim_receipts', args: { p_limit: 1000 } }, 'receipts after the loop');
  }

  // 19. Tickets.
  const sendOnce = async (answer, count = 3, over) => {
    const items = Array.from({ length: count }, (_, i) => item(i + 1));
    const f = fake({ batches: [items, [item(99)]], over });
    let calls = 0;
    // Every request made only of first-batch messages (the batch or a part of it) gets the answer under test.
    const first = new Set(items.map(i => i.token));
    handler = (path, body) => { calls += 1; return body.every(m => first.has(m.to)) ? answer(body, items) : okSend(path, body); };
    const summary = await run(f.deps);
    return { summary, first: f.state.finishes[0], calls, state: f.state };
  };
  const errorTicket = code => ({ status: 'error', message: `${S.message} ${tokenOf(1)}`, details: code === undefined ? undefined : { error: code } });
  for (const [code, outcome, sentCode, hold] of [
    ['DeviceNotRegistered', 'drop', 'DeviceNotRegistered', null], ['MessageRateExceeded', 'retry', 'MessageRateExceeded', null],
    ['MessageTooBig', 'failed', 'MessageTooBig', null], ['MismatchSenderId', 'failed', 'MismatchSenderId', null],
    ['SomethingNew', 'failed', 'unknown_error', null], [`${S.message}`, 'failed', 'unknown_error', null], [undefined, 'failed', 'unknown_error', null],
    ['InvalidCredentials', 'failed', 'InvalidCredentials', null],
  ]) {
    const r = await sendOnce(() => ({ body: { data: [{ status: 'ok', id: ticketId() }, errorTicket(code), { status: 'ok', id: ticketId() }] } }));
    eq(r.first.p_results.map(x => x.outcome), ['ticketed', outcome, 'ticketed'], `ticket ${code}`);
    eq([r.first.p_results[1].code, r.first.p_hold, r.summary.stop, r.calls], [sentCode, hold, hold ? 'hold' : 'done', hold ? 1 : 2], `ticket ${code}: code, hold, stop`);
    ok(!JSON.stringify(r.first).includes(S.message) && !JSON.stringify(r.first).includes(S.token), 'Expo message and token never go back');
  }
  const requestError = (status, code, details) => () => ({ status, body: { errors: [{ code, message: `${S.message} ${tokenOf(1)}`, details }] } });
  const wholeBatch = async (label, answer, outcome, hold, stop, calls = stop === 'done' ? 2 : 1) => {
    const r = await sendOnce(answer);
    eq(r.first.p_results.map(x => [x.id, x.outcome]).sort(), [1, 2, 3].map(id => [id, outcome]), label);
    eq([r.first.p_hold, r.summary.stop, r.calls], [hold, stop, calls], `${label}: hold, stop, later batches`);
    ok(r.first.p_results.every(x => /^[A-Za-z_]{1,40}$/.test(x.code)), `${label}: code fits the database check`);
    if (stop !== 'done') eq(r.state.rpcCalls.filter(c => c.name === 'push_claim_receipts').length, 0, `${label}: run ends`);
  };
  // Refused credentials: the batch uses an attempt, nothing is held and the next batch still goes.
  for (const [label, answer] of [['401', requestError(401, 'UNAUTHORIZED')], ['403', requestError(403, 'ANY')], ['400 UNAUTHORIZED', requestError(400, 'UNAUTHORIZED')],
    ['401 with no JSON', () => ({ status: 401, raw: S.message })]]) {
    // 3 messages: the batch, 4 parts, then the other batch.
    await wholeBatch(label, answer, 'retry', null, 'done', 6);
    const r = await sendOnce(answer);
    eq([r.first.p_results.map(x => x.code), r.summary.retried, r.summary.ticketed, r.state.sleeps], [Array(3).fill('unauthorized'), 3, 1, Array(5).fill(500)], `${label}: code, and the other message still goes`);
  }
  // (a) A batch holding only one bad phone does not stop or delay the person in the next batch.
  for (const [label, first, outcome] of [['401', () => ({ status: 401, body: {} }), 'retry'],
    ['InvalidCredentials', () => ({ body: { data: [errorTicket('InvalidCredentials')] } }), 'failed']]) {
    const f = fake({ batches: [[item(1)], [item(2)]] });
    let calls = 0;
    handler = (path, body) => (++calls === 1 ? first() : okSend(path, body));
    requests.length = 0;
    const summary = await run(f.deps);
    eq(f.state.finishes.map(x => [x.p_results.map(r => [r.id, r.outcome]), x.p_hold]), [[[[1, outcome]], null], [[[2, 'ticketed']], null]], `only a bad phone: ${label}`);
    eq([summary.stop, summary.ticketed, f.state.sleeps, requests.map(r => r.body[0].to)], ['done', 1, [500], [tokenOf(1), tokenOf(2)]], `${label}: only the normal pacing`);
  }
  for (const status of [429, 500, 502, 503]) await wholeBatch(`HTTP ${status}`, () => ({ status, raw: `<html>${S.message}</html>` }), 'retry', null, 'expo_unavailable');
  await wholeBatch('TOO_MANY_REQUESTS', requestError(400, 'TOO_MANY_REQUESTS'), 'retry', null, 'expo_unavailable');
  await wholeBatch('connection dropped', () => ({ destroy: true }), 'retry', null, 'expo_unavailable');
  {
    const realTimeout = AbortSignal.timeout;
    const asked = [];
    AbortSignal.timeout = ms => { asked.push(ms); return realTimeout.call(AbortSignal, 250); };
    try {
      await wholeBatch('no answer', () => ({ hang: true }), 'retry', null, 'expo_unavailable');
      handler = () => ({ body: {} });
      await createRpc({ fetch, config })('push_claim_batch', {});
    } finally {
      AbortSignal.timeout = realTimeout;
    }
    eq(asked, [15000, 10000], 'Expo timeout 15 s, database timeout 10 s');
  }
  await wholeBatch('PUSH_TOO_MANY_NOTIFICATIONS', requestError(400, 'PUSH_TOO_MANY_NOTIFICATIONS'), 'failed', 'PUSH_TOO_MANY_NOTIFICATIONS', 'hold');
  await wholeBatch('other 4xx', requestError(400, 'VALIDATION_ERROR'), 'failed', null, 'expo_rejected');
  await wholeBatch('413', () => ({ status: 413, raw: S.message }), 'failed', null, 'expo_rejected');
  for (const [label, body] of [['too few tickets', { data: [{ status: 'ok', id: 'ticket-synthetic-x1' }] }], ['too many', { data: Array(4).fill({ status: 'ok', id: 'ticket-synthetic-x1' }) }], ['no data', {}]])
    await wholeBatch(label, () => ({ body }), 'failed', null, 'expo_rejected');
  await wholeBatch('200 that is not JSON', () => ({ raw: S.message }), 'failed', null, 'expo_rejected');
  {
    const r = await sendOnce(() => ({ body: { data: [{ status: 'ok' }, { status: 'ok', id: `${S.message} !` }, { status: 'ok', id: ticketId() }] } }));
    eq(r.first.p_results.map(x => x.outcome), ['failed', 'failed', 'ticketed'], 'unusable ticket ids are not stored');
  }
  {
    const ours = env.EXPO_PROJECT_NAME;
    const experience = details => sendOnce((_b, items) => requestError(400, 'PUSH_TOO_MANY_EXPERIENCE_IDS', details(items.map(i => i.token)))());
    let r = await experience(t => ({ [ours]: [t[0], t[2]], '@other/app': [t[1]] }));
    eq(r.first.p_results.map(x => x.outcome), ['release', 'drop', 'release'], 'drop only the other project');
    eq([r.first.p_hold, r.summary.stop, r.calls], [null, 'done', 2], 'the run goes on');
    for (const [label, details] of [['our project not listed', t => ({ '@other/app': t })], ['no details', () => undefined], ['empty', () => ({})],
      ['nothing foreign', t => ({ [ours]: t })], ['foreign tokens not in this batch', t => ({ [ours]: t, '@other/app': ['ExponentPushToken[synthetic-else]'] })],
      ['not lists', () => ({ [ours]: 'x', '@other/app': 'y' })]]) {
      r = await experience(details);
      eq(r.first.p_results.map(x => x.outcome), ['failed', 'failed', 'failed'], `unusable map (${label}): no token deleted`);
    }
  }

  // Round 2: a refused batch is split until only the refused messages are left.
  const foreignItem = n => item(n, 'friend_request', { token: `ExponentPushToken[${S.token}-foreign-${n}]` });
  const batchOf = (from, to, foreign = []) => Array.from({ length: to - from + 1 }, (_, i) => (foreign.includes(from + i) ? foreignItem(from + i) : item(from + i)));
  const idOf = m => Number(m.tag.slice(-12));
  const range = (from, to) => Array.from({ length: to - from + 1 }, (_, i) => from + i);
  // Like Expo: any request holding a foreign token is refused as a whole. hook(body, n) may answer call n instead.
  const splitRun = async (batches, { hook, failFinish, onCall } = {}) => {
    const f = fake({ batches: [...batches] });
    const calls = [], accepted = [], events = [];
    const inner = f.deps.rpc;
    let finishCalls = 0;
    f.deps.rpc = async (name, args) => {
      if (name === 'push_finish_batch') {
        events.push('finish');
        if (failFinish?.(++finishCalls)) throw new Error(S.thrown);
      }
      return inner(name, args);
    };
    handler = (path, body) => {
      if (!path.endsWith('/send')) return { body: { data: {} } };
      calls.push(body.map(idOf));
      onCall?.(f);
      const special = hook?.(body, calls.length - 1);
      if (special) return special;
      if (body.some(m => m.to.includes('foreign'))) { events.push('refused'); return { status: 401, body: { errors: [{ code: 'UNAUTHORIZED' }] } }; }
      events.push('accepted');
      accepted.push(...body.map(idOf));
      return okSend(path, body);
    };
    const summary = await run(f.deps);
    const results = f.state.finishes.flatMap(x => x.p_results);
    const ids = outcome => results.filter(r => r.outcome === outcome).map(r => r.id).sort((a, b) => a - b);
    eq(new Set(accepted).size, accepted.length, 'no message is ever accepted twice in one run');
    eq(new Set(results.map(r => r.id)).size, results.length, 'each row is recorded once');
    return { summary, calls, accepted, events, results, ids, state: f.state };
  };
  for (const foreign of [[1], [50], [51], [100], [1, 100], [50, 51], [25, 75], [10, 60]]) {
    const r = await splitRun([batchOf(1, 100, foreign)]);
    const good = range(1, 100).filter(n => !foreign.includes(n));
    eq([r.ids('ticketed'), r.ids('drop'), r.ids('retry')], [good, foreign, []], `100 with foreign ${foreign}: only those phones are dropped`);
    eq([...r.accepted].sort((a, b) => a - b), good, 'all others sent exactly once');
    ok(r.results.filter(x => x.outcome === 'drop').every(x => x.code === 'unauthorized'));
    ok(r.calls.length > 1 && r.calls.length <= 41, `${r.calls.length} calls`);
    eq([r.summary.stop, r.summary.ticketed, r.summary.dropped, r.state.sleeps], ['done', good.length, foreign.length, Array(r.calls.length - 1).fill(500)], 'paced');
    ok(r.events.every((e, i) => e !== 'accepted' || r.events[i + 1] === 'finish'), 'an accepted part is finished before anything else is sent');
    ok(r.state.finishes.every(x => x.p_claim === 'claim-1' && x.p_hold === null));
    console.log(`   foreign at ${foreign}: ${r.calls.length} calls`);
  }
  // All refused: bounded, nothing ticketed.
  for (const [batches, total, expectedCalls] of [[1, 100, 41], [3, 250, 43], [6, 600, 46]]) {
    const all = range(1, total).map(foreignItem);
    const r = await splitRun(range(0, batches - 1).map(i => all.slice(i * 100, (i + 1) * 100)));
    eq([r.calls.length, r.accepted.length, r.ids('ticketed').length, r.ids('retry').length, r.summary.stop], [expectedCalls, 0, 0, total, 'done'], `all refused, ${total}`);
  }
  // A refused phone is dropped only on proof from its own batch that our access token works.
  {
    let r = await splitRun([batchOf(1, 4), [foreignItem(5)], batchOf(6, 9)]);
    eq([r.ids('retry'), r.ids('drop'), r.summary.dropped], [[5], [], 0], 'alone in its batch: kept, whatever other batches did');
    r = await splitRun([batchOf(1, 4), batchOf(5, 8, [5, 6, 7, 8])]);
    eq([r.ids('retry'), r.ids('drop')], [[5, 6, 7, 8], []], 'a whole batch refused after an accepted one (access token revoked): all kept');
    // Accepted trade-off: the access token is revoked after one part of a refused batch was accepted.
    const refusal = { status: 401, body: {} };
    r = await splitRun([batchOf(1, 4, [1])], { hook: (_b, n) => (n > 2 ? refusal : null) });
    eq([r.ids('ticketed'), r.ids('drop'), r.ids('retry')], [[3, 4], [1, 2], []], 'access token revoked inside a batch: phones refused after that are dropped too');
    // Calls: 0 all, 1 1-2 (refused), 2 3-4, 3 1 (refused), 4 2.
    r = await splitRun([batchOf(1, 4, [1])], { hook: (body, n) => (n === 2 || n === 4
      ? { body: { data: body.map(() => ({ status: 'error', details: { error: 'MessageTooBig' } })) } } : null) });
    eq([r.ids('retry'), r.ids('drop'), r.ids('failed')], [[1], [], [2, 3, 4]], 'no ticket for anyone: kept');
    r = await splitRun([batchOf(1, 4, [1])], { hook: (_b, n) => (n === 4 ? { status: 500 } : null) });
    eq([r.ids('ticketed'), r.ids('retry'), r.ids('drop'), r.summary.stop], [[3, 4], [1, 2], [], 'expo_unavailable'], 'a fault later in the batch: kept');
  }
  // At most 40 extra calls per run over several batches; later refused batches are not split.
  {
    const batches = range(0, 5).map(i => batchOf(i * 100 + 1, i * 100 + 100, [i * 100 + 37]));
    const r = await splitRun(batches);
    eq([r.calls.length, r.results.length], [46, 600], '6 batches + 40 extra');
    eq(r.ids('ticketed').filter(n => n <= 200).length, 198, 'the first two batches are fully isolated');
    for (let i = 3; i < 6; i++) eq(r.calls.filter(c => c[0] > i * 100 && c[0] <= i * 100 + 100).map(c => c.length), [100], `batch ${i + 1} is sent once, not split`);
    eq(r.ids('retry').filter(n => n > 300), range(301, 600));
    eq(r.ids('ticketed'), [...r.accepted].sort((a, b) => a - b));
  }
  // A fault in the middle of splitting: its outcome is unknown, so nothing more is sent.
  // Calls: 0 all, 1 1-50 (refused), 2 51-100 (accepted), 3 1-25 (refused), 4 26-50 <- fault.
  const faults = [['timeout', { hang: true }, 'retry', 'timeout', 'expo_unavailable', null], ['500', { status: 500 }, 'retry', 'server_error', 'expo_unavailable', null],
    ['429', { status: 429 }, 'retry', 'rate_limited', 'expo_unavailable', null], ['dropped', { destroy: true }, 'retry', 'network', 'expo_unavailable', null],
    ['200 not JSON', { raw: 'x' }, 'failed', 'ticket_mismatch', 'expo_rejected', null], ['400', { status: 400, body: {} }, 'failed', 'request_rejected', 'expo_rejected', null],
    ['too many notifications', { status: 400, body: { errors: [{ code: 'PUSH_TOO_MANY_NOTIFICATIONS' }] } }, 'failed', 'PUSH_TOO_MANY_NOTIFICATIONS', 'hold', 'PUSH_TOO_MANY_NOTIFICATIONS']];
  for (const [label, answer, outcome, code, stop, hold] of faults) {
    const realTimeout = AbortSignal.timeout;
    if (label === 'timeout') AbortSignal.timeout = () => realTimeout.call(AbortSignal, 250);
    let r;
    try {
      r = await splitRun([batchOf(1, 100, [1]), batchOf(101, 200)], { hook: (_b, n) => (n === 4 ? answer : null) });
    } finally {
      AbortSignal.timeout = realTimeout;
    }
    eq([r.calls.length, r.calls[4], r.summary.stop], [5, range(26, 50), stop], `${label} mid split: nothing more is sent`);
    eq(r.ids('ticketed'), range(51, 100), `${label}: accepted parts stay ticketed`);
    eq(r.results.filter(x => x.id >= 26 && x.id <= 50).map(x => [x.outcome, x.code]), Array(25).fill([outcome, code]), `${label}: the part`);
    eq(r.results.filter(x => x.id <= 25).map(x => x.outcome), Array(25).fill('retry'), `${label}: parts not yet answered`);
    eq(r.state.finishes.map(x => x.p_hold).filter(Boolean), hold ? [hold] : [], `${label}: hold`);
    eq(r.state.rpcCalls.filter(c => c.name === 'push_claim_batch').length, 1, `${label}: no further batch`);
  }
  // Answers inside a split part are handled as usual and the splitting goes on.
  {
    let r = await splitRun([batchOf(1, 100, [1])], { hook: (body, n) => (n === 2
      ? { body: { data: body.map(m => (idOf(m) === 60 ? { status: 'error', details: { error: 'DeviceNotRegistered' } } : { status: 'ok', id: ticketId() })) } } : null) });
    eq([r.ids('drop'), r.ids('retry'), r.ids('ticketed').length, r.summary.stop], [[1, 60], [], 98, 'done'], 'DeviceNotRegistered inside a part');
    r = await splitRun([batchOf(1, 100, [1])], { hook: (body, n) => (n === 2
      ? { status: 400, body: { errors: [{ code: 'PUSH_TOO_MANY_EXPERIENCE_IDS', details: { [env.EXPO_PROJECT_NAME]: body.filter(m => idOf(m) !== 60).map(m => m.to),
        '@other/app': body.filter(m => idOf(m) === 60).map(m => m.to) } }] } } : null) });
    eq([r.ids('drop'), r.ids('release'), r.ids('retry'), r.summary.stop], [[1, 60], range(51, 100).filter(n => n !== 60), [], 'done'], 'mixed projects inside a part');
    eq(r.ids('ticketed'), range(2, 50), 'the other parts still go');
  }
  // Time budget: 10 s per call, so calls start at 0, 10.5, 21, 31.5 and 42 s only.
  {
    const r = await splitRun([batchOf(1, 100, [1]), batchOf(101, 200)], { onCall: f => f.state.advance(10000) });
    eq([r.calls.length, r.summary.stop, r.results.length], [5, 'time', 100], 'no extra call after 45 s');
    eq([r.ids('ticketed'), r.ids('retry')], [range(26, 100), range(1, 25)], 'answered parts stay, the rest retry');
  }
  // Slowest round: the last extra call starts just before 45 s and takes 15 s, and both finishes need every try of 10 s.
  {
    let sender, calls = 0, tries = 0;
    const r = await splitRun([batchOf(1, 100, [100])], {
      onCall: f => { sender = f; f.state.advance(++calls === 1 ? 44400 : 15000); },
      failFinish: () => { sender.state.advance(10000); return ++tries % 3 !== 0; },
    });
    eq([r.calls.length, tries, r.results.length], [2, 6, 100], 'slowest round: one extra call, everything recorded');
    ok(r.summary.ms > 120000 && r.summary.ms < 125000, `slowest round ends in time: ${r.summary.ms} ms`);
  }
  // Finish failures on one part: retried without re-sending; if it never works, nothing more is sent.
  {
    let r = await splitRun([batchOf(1, 100, [1])], { failFinish: n => n <= 2 });
    eq([r.summary.stop, r.accepted.length, r.results.length], ['done', 99, 100], 'finish of a part retried');
    r = await splitRun([batchOf(1, 100, [1])], { failFinish: () => true });
    eq([r.summary.stop, r.summary.error, r.results.length], ['error', 'Error', 0]);
    eq([r.calls.length, r.accepted], [3, range(51, 100)], 'nothing is sent after a part that cannot be recorded');
  }

  // 19. Receipts.
  const receiptItems = [1, 2, 3].map(n => ({ id: n, ticketId: `ticket-synthetic-r${n}` }));
  const receiptRun = async answer => {
    const f = fake({ receipts: receiptItems });
    requests.length = 0;
    handler = answer;
    const summary = await run(f.deps);
    return { summary, sent: f.state.receiptFinishes, state: f.state };
  };
  const receiptsWith = second => () => ({ body: { data: { 'ticket-synthetic-r1': { status: 'ok' }, 'ticket-synthetic-r2': second } } });
  for (const [code, outcome, sentCode, hold] of [
    ['DeviceNotRegistered', 'drop', 'DeviceNotRegistered', null], ['MessageRateExceeded', 'retry', 'MessageRateExceeded', null],
    ['MessageTooBig', 'failed', 'MessageTooBig', null], ['MismatchSenderId', 'failed', 'MismatchSenderId', null],
    ['SomethingNew', 'failed', 'unknown_error', null], ['InvalidCredentials', 'failed', 'InvalidCredentials', null],
  ]) {
    const r = await receiptRun(receiptsWith(errorTicket(code)));
    eq(r.sent, [{ p_results: [{ id: 1, ticketId: 'ticket-synthetic-r1', outcome: 'delivered' },
      { id: 2, ticketId: 'ticket-synthetic-r2', outcome, code: sentCode }], p_hold: hold }], `receipt ${code}; the missing third receipt is left alone`);
    eq([r.summary.stop, r.summary.receipts, r.summary.delivered], [hold ? 'hold' : 'done', 3, 1]);
    eq(requests.map(q => [q.path, q.body]), [['/push/getReceipts', { ids: receiptItems.map(i => i.ticketId) }]]);
  }
  eq((await receiptRun(() => ({ body: { data: {} } }))).sent, [], 'no receipt yet: nothing written (unconfirmed after 24 h is the database part)');
  for (const status of [401, 403]) {
    const r = await receiptRun(() => ({ status, body: {} }));
    eq([r.sent, r.summary.stop, r.state.rpcCalls.filter(c => c.name.startsWith('push_finish')).length], [[], 'expo_rejected', 0], `receipts ${status}: no finish call`);
  }
  for (const [label, answer, stop] of [['429', () => ({ status: 429 }), 'expo_unavailable'], ['503', () => ({ status: 503 }), 'expo_unavailable'],
    ['dropped', () => ({ destroy: true }), 'expo_unavailable'], ['400', () => ({ status: 400, raw: S.message }), 'expo_rejected'],
    ['not JSON', () => ({ raw: S.message }), 'expo_rejected']]) {
    const r = await receiptRun(answer);
    eq([r.sent, r.summary.stop], [[], stop], `receipts ${label}`);
  }

  // 20. Time budget, pacing, stale claim, finish retry.
  {
    handler = okSend;
    // Each send takes 20 s: batches start at 0, 20.5 and 41 s, none at 61.5 s.
    const batches = Array.from({ length: 6 }, (_, i) => [item(i + 1)]);
    const f = fake({ batches, receipts: receiptItems });
    handler = (path, body) => { f.state.advance(20000); return okSend(path, body); };
    let summary = await run(f.deps);
    eq([summary.stop, summary.sent, f.state.finishes.length, batches.length], ['time', 3, 3, 3], 'no new batch after 45 s');
    eq(f.state.sleeps, [500, 500]);
    // Exactly at the limit.
    for (const [at, sent] of [[44999, 2], [45000, 1]]) {
      const g = fake({ batches: [[item(1)], [item(2)]] });
      handler = (path, body) => { if (body.length && body[0].tag === nid(1)) g.state.advance(at); return okSend(path, body); };
      eq((await run(g.deps)).sent, sent, `after ${at} ms`);
    }
    // All rows of a claim skipped: claim again at once, without pacing.
    handler = okSend;
    const empty = []; empty.claimed = 100;
    const h = fake({ batches: [empty, [item(1)]] });
    summary = await run(h.deps);
    eq([summary.claimed, summary.sent, h.state.sleeps], [101, 1, []], 'loop ends only at claimed = 0');

    // A claim older than 60 s is released, not sent.
    for (const [delay, stale] of [[60001, true], [59000, false]]) {
      const g = fake({ batches: [[item(1), item(2)]] });
      const inner = g.deps.rpc;
      g.deps.rpc = async (name, args) => { const out = await inner(name, args); if (name === 'push_claim_batch') g.state.advance(delay); return out; };
      requests.length = 0;
      summary = await run(g.deps);
      if (stale) {
        eq([summary.stop, summary.sent, summary.released, requests.length], ['stale', 0, 2, 0]);
        eq(g.state.finishes, [{ p_claim: 'claim-1', p_results: [{ id: 1, outcome: 'release' }, { id: 2, outcome: 'release' }], p_hold: null }]);
      } else eq(summary.sent, 2, 'not stale yet');
    }

    for (const [failures, attempts, stop] of [[1, 2, 'done'], [2, 3, 'done'], [3, 3, 'error'], [99, 3, 'error']]) {
      const g = fake({ batches: [[item(1)]], finishFailures: failures });
      requests.length = 0;
      summary = await run(g.deps);
      eq([g.state.rpcCalls.filter(c => c.name === 'push_finish_batch').length, summary.stop, requests.length], [attempts, stop, 1], `finish fails ${failures} times: never re-sends`);
      if (stop === 'error') eq(summary.error, 'Error', 'error name only');
    }
    const g = fake({ receipts: receiptItems, finishFailures: 2 });
    handler = receiptsWith({ status: 'ok' });
    eq([(await run(g.deps)).stop, g.state.receiptFinishes.length], ['done', 1], 'receipt finish is retried too');
    const bad = fake();
    bad.deps.rpc = async () => { const e = new Error(S.thrown); e.name = `${S.thrown} name with spaces`; throw e; };
    eq((await run(bad.deps)).error, 'Error');
  }

  // 22. Names.
  {
    const cp = (...n) => String.fromCodePoint(...n);
    const zwj = cp(0x200d), zwnj = cp(0x200c);
    const family = [0x1f468, 0x1f469, 0x1f467].map(n => cp(n)).join(zwj);
    const malayalam = cp(0x0d28, 0x0d4d) + zwj; // chillu form written with a joiner
    const persian = `${cp(0x645, 0x6cc)}${zwnj}${cp(0x62e, 0x648)}`;
    eq(cleanName(family), family, 'emoji joiners stay');
    eq(cleanName(malayalam), malayalam, 'Indic joiner stays');
    eq(cleanName(persian), persian, 'non-joiner stays');
    for (const n of [0x061c, 0x200e, 0x200f, 0x202a, 0x202b, 0x202c, 0x202d, 0x202e, 0x2066, 0x2067, 0x2068, 0x2069])
      eq(cleanName(`ab${cp(n)}cd`), 'abcd', `direction character U+${n.toString(16)}`);
    for (const n of [0, 7, 9, 10, 13, 0x7f, 0x85, 0x9f, 0x2028, 0x2029]) eq(cleanName(`ab${cp(n)}cd`), 'ab cd', `control U+${n.toString(16)}`);
    for (const empty of ['', '   ', null, undefined, zwj, `${zwj}${zwnj} `, cp(0x202e), '\n\t']) eq(cleanName(empty), 'Traveler', JSON.stringify(empty));
    eq(cleanName('x'.repeat(60)), 'x'.repeat(60));
    eq(cleanName('x'.repeat(61)), 'x'.repeat(60));
    const face = cp(0x1f600);
    eq(cleanName(face.repeat(80)), face.repeat(60), '60 code points, no broken surrogate');
    eq(cleanName(`${'x'.repeat(58)}${family}`), 'x'.repeat(58), 'never cuts inside one visible character');
    ok(cleanName(family.repeat(40)).length > 0 && [...cleanName(family.repeat(40))].length <= 60);
    eq(cleanName(`${'x'.repeat(59)} y`), 'x'.repeat(59), 'no trailing space');
    eq(buildMessage(item(1, 'friend_request', { name: `${cp(0x202e)}${'n'.repeat(90)}` })).body, `${'n'.repeat(60)} wants to be your travel buddy.`);
    eq(buildMessage(item(1, 'friend_accepted', { name: null })).body, 'Traveler accepted your buddy request.');
    // Blank-looking letters and the blank Braille pattern are not a name.
    for (const n of [0x2800, 0x3164, 0x115f, 0x1160, 0xffa0]) {
      for (const value of [cp(n), cp(n).repeat(70), ` ${cp(n)} ${cp(n)}${zwj} `]) eq(cleanName(value), 'Traveler', `blank U+${n.toString(16)}`);
      eq(cleanName(`a${cp(n)}b`), `a${cp(n)}b`, 'kept next to real letters');
    }
    // (d) Invisible-only names use the fallback; joiners, emoji and flag tags survive.
    for (const n of [0x00ad, 0x034f, 0x115f, 0x1160, 0x17b4, 0x180e, 0x200b, 0x2060, 0x2064, 0x206a, 0x3164, 0xfe0f, 0xfeff, 0xffa0, 0xe0001, 0xe0061, 0xe007f, 0x0301, 0x0d4d]) {
      eq(cleanName(cp(n)), 'Traveler', `only U+${n.toString(16)}`);
      eq(cleanName(` ${cp(n)}${zwj} ${cp(n)} `), 'Traveler', `U+${n.toString(16)} with joiners and spaces`);
    }
    for (const n of [0x00ad, 0x200b, 0x2060, 0x206a, 0xfeff, 0xfff9, 0xe0001]) eq(cleanName(`ab${cp(n)}cd`), 'abcd', `format U+${n.toString(16)} removed`);
    const flag = cp(0x1f3f4, 0xe0067, 0xe0062, 0xe0073, 0xe0063, 0xe0074, 0xe007f);
    const heart = cp(0x2764, 0xfe0f);
    for (const [label, value] of [['subdivision flag', flag], ['heart with selector', heart], ['name and emoji', `Asha ${family}${flag}`],
      ['Malayalam chillu', `${cp(0x0d05, 0x0d28, 0x0d3f, 0x0d32, 0x0d4d)}${zwj}`], ['Devanagari joiner', cp(0x0915, 0x094d, 0x200d, 0x0937)], ['Hindi', cp(0x0906, 0x0936, 0x093e)]])
      eq(cleanName(value), value, label);
  }

  // (c) Redirects from Expo or the database are refused; nothing reaches the other address.
  {
    const elsewhere = [];
    const other = createServer((req, res) => { elsewhere.push(req.url); res.end('{}'); });
    await new Promise(r => other.listen(0, '127.0.0.1', r));
    const target = `http://127.0.0.1:${other.address().port}/elsewhere`;
    const redirect = status => (req, res) => { res.writeHead(status, { Location: target }); res.end(); };
    let status;
    const hop = createServer((req, res) => redirect(status)(req, res));
    await new Promise(r => hop.listen(0, '127.0.0.1', r));
    const hopBase = `http://127.0.0.1:${hop.address().port}`;
    try {
      for (status of [301, 302, 303, 307, 308]) {
        const f = fake({ batches: [[item(1)], [item(2)]] });
        f.deps.config = { ...config, expoUrl: `${hopBase}/push` };
        const summary = await run(f.deps);
        eq([summary.stop, f.state.finishes.map(x => x.p_results.map(r => [r.outcome, r.code]))], ['expo_unavailable', [[['retry', 'network']]]], `Expo ${status}`);
        const g = fake({ receipts: [{ id: 1, ticketId: 'ticket-synthetic-r1' }] });
        g.deps.config = f.deps.config;
        eq([(await run(g.deps)).stop, g.state.receiptFinishes], ['expo_unavailable', []], `receipts ${status}`);
        for (const legacy of [false, true]) {
          const rpcConfig = { ...config, supabaseUrl: hopBase, legacy };
          await assert.rejects(createRpc({ fetch, config: rpcConfig })('push_claim_batch', { p_limit: 100 })); checks++;
          const h = fake();
          h.deps.rpc = createRpc({ fetch, config: rpcConfig });
          eq((await run(h.deps)).stop, 'error', `database ${status}`);
        }
      }
      eq(elsewhere, [], 'nothing was forwarded');
    } finally {
      for (const s of [hop, other]) { s.closeAllConnections(); s.close(); }
    }
  }

  // data.url is the link only for a journey; a claim without a link field (old database) still works.
  {
    const journey = '/journey/b1000000-0000-4000-8000-00000000000a';
    const url = over => buildMessage(item(1, 'announcement', over)).data.url;
    eq(url({ link: journey }), journey);
    for (const link of [undefined, null, '', 42, [journey], '/journey', '/journey/', '/journey/abc', '/discover', '/app-update', `${journey}/`,
      `${journey}\n`, `${journey}?a=1`, `x${journey}`, `https://example.test${journey}`, `//example.test${journey}`,
      journey.toUpperCase(), '/journey/B1000000-0000-4000-8000-00000000000A', journey.replace('b1', 'g1')])
      eq(url({ link }), '/notifications', `link ${JSON.stringify(link)}`);
    const withLink = buildMessage(item(1, 'announcement', { link: journey }));
    eq({ ...withLink, data: { ...withLink.data, url: '/notifications' } }, buildMessage(item(1, 'announcement')), 'nothing else changes');
    eq(Object.keys(withLink.data), ['v', 'type', 'notificationId', 'url']);
  }

  // (a) and (g) against the real functions in PGlite.
  {
    const db = await offlineDb();
    try {
      const name = (await readdir(migrationDirectory)).find(n => /^\d{14}_push_sender_v1\.sql$/.test(n));
      await migrations(db, n => n <= name);
      const q = async (text, args = []) => (await db.query(text, args)).rows;
      const add = async (from, to) => {
        await db.exec(`insert into auth.users(id) select ('a1000000-0000-4000-8000-' || lpad(i::text, 12, '0'))::uuid from generate_series(${from},${to}) i`);
        await q(`insert into private.push_devices(token,user_id,platform) select 'ExponentPushToken[${S.token}-' || right(id::text, 3) || ']', id, 'android'
          from public.profiles p where not exists (select 1 from private.push_devices d where d.user_id=p.id)`);
      };
      await add(1, 2);
      await q('insert into private.announcement_test_recipient(user_id) select id from public.profiles order by id limit 1');
      await q('update private.push_settings set enabled=true');
      const announce = async key => {
        for (const audience of ['test', 'all']) {
          await q(`select private.send_announcement($1,'${S.title}','${S.body}',null,$2,false)`, [key, audience]);
          if (audience === 'test') await q('delete from private.push_outbox');
        }
      };
      const real = limit => async (fn, args) => {
        const sent = fn === 'push_claim_batch' && limit ? { p_limit: limit } : args;
        const keys = Object.keys(sent);
        const values = keys.map(k => (k === 'p_results' ? JSON.stringify(sent[k]) : sent[k]));
        await db.exec('set role service_role');
        try { return (await q(`select public.${fn}(${keys.map((k, i) => `${k} => $${i + 1}`).join(',')}) r`, values))[0].r; } finally { await db.exec('reset role'); }
      };
      const deps = limit => ({ config, fetch, rpc: real(limit), now: Date.now, sleep: async () => {}, log: l => logs.push(l) });
      const state = () => q('select status, code, attempts::int, count(*)::int n from private.push_outbox group by 1,2,3 order by 1,2,3');
      const held = async () => (await q('select hold_until, hold_code from private.push_settings'))[0];

      for (const [label, first, bad] of [['401', () => ({ status: 401, body: {} }), { status: 'pending', code: 'unauthorized' }],
        ['InvalidCredentials', () => ({ body: { data: [errorTicket('InvalidCredentials')] } }), { status: 'failed', code: 'InvalidCredentials' }]]) {
        await q('delete from private.push_outbox');
        await announce(`bad-${label.toLowerCase()}`);
        let calls = 0;
        handler = (path, body) => (++calls === 1 ? first() : okSend(path, body));
        const summary = await run(deps(1));
        eq([summary.stop, summary.sent, summary.ticketed], ['done', 2, 1], `real functions, ${label}: the next batch goes in the same run`);
        eq(await state(), [{ ...bad, attempts: 1, n: 1 }, { status: 'ticketed', code: null, attempts: 1, n: 1 }].sort((x, y) => x.status.localeCompare(y.status)));
        eq(await held(), { hold_until: null, hold_code: null }, `${label}: no hold`);
        eq((await q('select count(*)::int n from private.push_devices'))[0].n, 2, 'token kept');
      }

      // (g) Every answer is 401: three attempts per row, and each run ends by itself.
      await add(3, 250);
      await q('delete from private.push_outbox');
      await announce('always-401');
      handler = () => ({ status: 401, body: {} });
      const runs = [];
      for (let i = 0; i < 4; i++) {
        requests.length = 0;
        const summary = await run(deps());
        runs.push([summary.stop, requests.length, summary.sent]);
        if (i === 0) eq(await state(), [{ status: 'pending', code: 'unauthorized', attempts: 1, n: 250 }]);
        eq((await run(deps())).sent, 0, 'not due again straight away');
        await q("update private.push_outbox set due_at = clock_timestamp() - interval '1 second' where status='pending'");
      }
      eq(runs, [['done', 43, 250], ['done', 43, 250], ['done', 43, 250], ['done', 0, 0]], 'bounded: 3 batches and 40 extra calls');
      eq(await state(), [{ status: 'failed', code: 'unauthorized', attempts: 3, n: 250 }]);
      eq(await held(), { hold_until: null, hold_code: null });
      eq((await q('select count(*)::int n from private.push_devices'))[0].n, 250);

      // One foreign phone (refused) and one of another project (mixed-project error) among 250.
      await q('delete from private.push_outbox');
      await announce('one-foreign');
      const accepted = [];
      handler = (path, body) => {
        if (!path.endsWith('/send')) return { body: { data: {} } };
        if (body.some(m => m.to.endsWith('-003]'))) return { status: 401, body: {} };
        const other = body.filter(m => m.to.endsWith('-120]'));
        if (other.length) return { status: 400, body: { errors: [{ code: 'PUSH_TOO_MANY_EXPERIENCE_IDS',
          details: { [env.EXPO_PROJECT_NAME]: body.filter(m => !other.includes(m)).map(m => m.to), '@other/app': other.map(m => m.to) } }] } };
        accepted.push(...body.map(m => m.to));
        return okSend(path, body);
      };
      const [{ id: foreignId }] = await q("select id from private.push_devices where token like '%-003]'");
      const summary = await run(deps());
      eq([summary.stop, await q('select status, code, attempts::int from private.push_outbox where device_id = $1', [foreignId])],
        ['done', [{ status: 'failed', code: 'unauthorized', attempts: 1 }]], 'foreign row: not tried again');
      eq(await q("select id from private.push_devices where token like '%-003]' or token like '%-120]'"), [], 'both foreign phones are gone');
      await q("update private.push_outbox set due_at = clock_timestamp() - interval '1 second' where status='pending'");
      requests.length = 0;
      eq([(await run(deps())).sent, requests.filter(r => r.path === '/push/send').length], [0, 0], 'nothing left to send');
      eq([accepted.length, new Set(accepted).size], [248, 248], 'everyone else exactly once');
      eq(await q('select status, count(*)::int n from private.push_outbox group by status order by status'), [{ status: 'failed', n: 2 }, { status: 'ticketed', n: 248 }]);
      eq((await q('select count(*)::int n from private.push_devices'))[0].n, 248, 'only the refused and the other-project phone are dropped');
    } finally {
      await db.close();
    }
  }

  // index.ts wiring, with stand-in Deno globals and a captured fetch (nothing leaves this process).
  {
    let serve, waited;
    globalThis.Deno = { env: { get: n => ({ ...env, SUPABASE_URL: 'http://127.0.0.1:1' })[n] }, serve: h => { serve = h; } };
    globalThis.EdgeRuntime = { waitUntil: p => { waited = p; } };
    let imported = false;
    try {
      await import('../supabase/functions/send-push/index.ts');
      imported = true;
    } catch (e) {
      if (e.code !== 'ERR_UNKNOWN_FILE_EXTENSION') throw e;
      console.log('SKIPPED index.ts wiring: this Node version does not load TypeScript');
    }
    if (imported) {
      const guarded = globalThis.fetch;
      const seen = [];
      let claimed = false;
      globalThis.fetch = async (url, options) => {
        seen.push(url);
        let body = { items: [] };
        if (url.endsWith('push_claim_batch')) { body = claimed ? { claimed: 0 } : { claimId: 'c', claimed: 1, messages: [item(1)] }; claimed = true; }
        if (url.endsWith('/send')) { body = { data: [{ status: 'ok', id: 'ticket-synthetic-index' }] }; assert.equal(options.headers.Authorization, `Bearer ${S.expo}`); }
        return new Response(JSON.stringify(body));
      };
      const realLog = console.log;
      let line;
      console.log = l => { line = l; logs.push(l); };
      try {
        const answer = await serve(new Request('http://127.0.0.1/', { method: 'POST', headers: { 'x-send-push-secret': env.SEND_PUSH_SECRET } }));
        eq(answer.status, 202);
        await waited;
      } finally {
        console.log = realLog;
        globalThis.fetch = guarded;
      }
      eq(seen.filter(u => !u.startsWith('http://127.0.0.1:1/rest/v1/rpc/')), ['https://exp.host/--/api/v2/push/send'], 'the Expo address is fixed');
      eq(JSON.parse(line).stop, 'done');
    }
  }

  // 23. End to end: core.mjs, the real functions in PGlite, the fake server, two overlapping runs.
  const db = await offlineDb();
  try {
    const name = (await readdir(migrationDirectory)).find(n => /^\d{14}_push_sender_v1\.sql$/.test(n));
    await migrations(db, n => n <= name || n.endsWith('_personal_announcements_v1.sql'));
    const q = async (text, args = []) => (await db.query(text, args)).rows;
    const uid = n => `a1000000-0000-4000-8000-${String(n).padStart(12, '0')}`;
    await db.exec(`insert into auth.users(id) select ('a1000000-0000-4000-8000-' || lpad(i::text, 12, '0'))::uuid from generate_series(1,250) i`);
    await q(`insert into private.push_devices(token,user_id,platform)
      select 'ExponentPushToken[${S.token}-' || right(id::text, 3) || ']', id, 'android' from public.profiles`);
    await q(`update public.profiles set display_name = '${S.name} ' || right(id::text, 3)`);
    await q('insert into private.announcement_test_recipient(user_id) values ($1)', [uid(1)]);
    await q('update private.push_settings set enabled=true');
    const journey = 'b1000000-0000-4000-8000-00000000000a';
    await q(`insert into public.journeys(id,user_id,title,status,published_at) values ($1,$2,'Synthetic trip','published',now())`, [journey, uid(1)]);
    for (const audience of ['test', 'all']) await q(`select private.send_announcement('e2e-1','${S.title} {name}','${S.body}',$2,$1,false)`, [audience, `/journey/${journey}`]);
    await q(`delete from private.push_outbox o using private.app_notifications a, private.announcements s
      where o.notification_id=a.id and a.announcement_id=s.id and s.audience='test'`);
    await db.query("select set_config('request.jwt.claim.sub',$1,false)", [uid(2)]);
    await db.exec('set role authenticated');
    await q('select public.mutate_profile_connection($1,$2,$3)', [uid(3), 'request', 'a3000000-0000-4000-8000-000000000001']);
    await db.exec('reset role');

    // One connection, so the stand-in runs one call at a time, each as service_role like the API.
    let queue = Promise.resolve();
    const exclusive = work => { const next = queue.then(work); queue = next.catch(() => {}); return next; };
    const receiptsFor = new Map();
    const delivered = [];
    handler = async (path, body, headers) => {
      if (path.startsWith('/rest/v1/rpc/')) {
        if (headers.apikey !== S.key) return { status: 401 };
        const fn = path.slice('/rest/v1/rpc/'.length);
        assert.match(fn, /^push_(claim|finish)_(batch|receipts)$/);
        const keys = Object.keys(body);
        const values = keys.map(k => (k === 'p_results' ? JSON.stringify(body[k]) : body[k]));
        const rows = await exclusive(async () => {
          await db.exec('set role service_role');
          try { return await q(`select public.${fn}(${keys.map((k, i) => `${k} => $${i + 1}`).join(',')}) r`, values); } finally { await db.exec('reset role'); }
        });
        return { body: rows[0].r };
      }
      if (path === '/push/send') {
        await new Promise(r => setTimeout(r, 40)); // lets the second run claim while the first is sending
        return { body: { data: body.map(m => {
          delivered.push(m);
          const id = ticketId();
          receiptsFor.set(id, m.to.endsWith('-010]') ? errorTicket('DeviceNotRegistered') : { status: 'ok' });
          return { status: 'ok', id };
        }) } };
      }
      return { body: { data: Object.fromEntries(body.ids.map(i => [i, receiptsFor.get(i)])) } };
    };
    const works = [];
    const deps = { config, fetch, rpc: createRpc({ fetch, config }), now: Date.now, sleep: ms => new Promise(r => setTimeout(r, Math.min(ms, 5))),
      log: l => logs.push(l), waitUntil: p => works.push(p) };
    const post = () => new Request('http://127.0.0.1/', { method: 'POST', headers: { 'x-send-push-secret': config.secret } });
    requests.length = 0;
    eq((await Promise.all([handleRequest(post(), deps), handleRequest(post(), deps)])).map(r => r.status), [202, 202]);
    const summaries = await Promise.all(works);
    eq(summaries.map(s => s.stop), ['done', 'done']);
    ok(summaries.every(s => s.sent > 0), `both runs sent: ${summaries.map(s => s.sent)}`);
    eq(summaries[0].sent + summaries[1].sent, 251);
    eq(delivered.length, 251);
    const news = delivered.filter(m => m.data.type === 'announcement');
    ok(news.every(m => m.data.url === `/journey/${journey}`), 'journey link in every announcement');
    ok(news.every(m => m.title === `${S.title} ${S.name} ${m.to.slice(-4, -1)}`), 'each phone gets its own name');
    eq(new Set(delivered.map(m => `${m.tag} ${m.to}`)).size, 251, 'nothing sent twice');
    eq(delivered.filter(m => m.data.type === 'buddy_request').map(m => m.body), [`${S.name} 002 wants to be your travel buddy.`]);
    eq(await q('select status, count(*)::int n from private.push_outbox group by status'), [{ status: 'ticketed', n: 251 }]);
    await q("update private.push_outbox set due_at = clock_timestamp() - interval '1 second'");
    const last = await run(deps);
    eq([last.stop, last.receipts, last.delivered, last.dropped], ['done', 251, 250, 1]);
    eq((await q('select status, count(*)::int n from private.push_outbox group by status order by status')), [{ status: 'delivered', n: 250 }, { status: 'failed', n: 1 }]);
    eq((await q('select count(*)::int n from private.push_devices'))[0].n, 249, 'the dead phone is gone');
  } finally {
    await db.close();
  }

  // 21. Nothing sensitive in any log line or console output of the whole suite.
  {
    ok(logs.length > 60, `${logs.length} log lines captured`);
    const everything = [...logs, ...printed].join('\n');
    for (const [label, value] of Object.entries(S)) ok(!everything.includes(value), `no ${label} in logs`);
    ok(!/ExponentPushToken|[0-9a-f]{8}-[0-9a-f]{4}-|wants to be|accepted your|claim-\d/.test(everything), 'no token, id or message text');
    const allowed = ['event', 'stop', 'ms', 'claimed', 'sent', 'ticketed', 'retried', 'released', 'failed', 'dropped', 'receipts', 'delivered', 'error'];
    for (const line of logs) {
      const entry = JSON.parse(line);
      assert.ok(Object.keys(entry).every(k => allowed.includes(k)), line);
      assert.ok(['done', 'time', 'stale', 'hold', 'expo_unavailable', 'expo_rejected', 'error'].includes(entry.stop), line);
    }
    checks++;
  }
  console.log(`test-send-push: ${checks} checks passed`);
  console.log('NOT PROVEN here: the Deno runtime, EdgeRuntime.waitUntil, the real Expo and PostgREST answers.');
} finally {
  server.closeAllConnections();
  server.close();
}
