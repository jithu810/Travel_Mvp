// All send-push logic. No Deno and no imports: every outside dependency is passed in, so it runs under Node 24.
// Nothing here may log or return tokens, names, message text, secrets, response bodies or exception messages.

const BATCH = 100;
const RECEIPT_BATCH = 1000;
const NO_NEW_BATCH_AFTER_MS = 45_000;
const STALE_CLAIM_MS = 60_000;
const PAUSE_BETWEEN_SENDS_MS = 500;
const MAX_EXTRA_CALLS = 40; // per run, for splitting refused batches
const EXPO_TIMEOUT_MS = 15_000;
const RPC_TIMEOUT_MS = 10_000;
const FINISH_RETRIES = 2;
const FINISH_RETRY_WAIT_MS = 1_000;
const NAME_MAX = 60;
const TICKET_ID = /^[A-Za-z0-9_-]{8,100}$/;
// The only announcement link a tap may open directly.
const JOURNEY_LINK = /^\/journey\/[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/;

const KINDS = {
  friend_request: {
    type: 'buddy_request', channelId: 'buddy-requests', priority: 'high',
    title: () => 'Buddy request', body: (item) => `${cleanName(item.name)} wants to be your travel buddy.`,
  },
  friend_accepted: {
    type: 'buddy_accepted', channelId: 'buddy-requests', priority: 'high',
    title: () => 'Buddy request accepted', body: (item) => `${cleanName(item.name)} accepted your buddy request.`,
  },
  announcement: {
    type: 'announcement', channelId: 'news-updates', priority: 'normal',
    title: (item) => item.title, body: (item) => item.body,
  },
};

// Invisible format characters except joiners (Indic scripts, emoji) and emoji tag characters (subdivision flags).
function keptFormat(char) {
  const point = char.codePointAt(0);
  return /\p{Join_Control}/u.test(char) || (point >= 0xe0020 && point <= 0xe007f);
}

// Control and format characters go, apart from the kept ones.
export function cleanName(value) {
  const text = String(value ?? '')
    .replace(/[\p{Cc}\p{Zl}\p{Zp}]/gu, ' ')
    .replace(/\p{Cf}/gu, (char) => (keptFormat(char) ? char : ''))
    .replace(/\s+/g, ' ')
    .trim();
  // At most 60 code points, never cutting inside one visible character.
  let out = '';
  let length = 0;
  for (const { segment } of new Intl.Segmenter().segment(text)) {
    length += [...segment].length;
    if (length > NAME_MAX) break;
    out += segment;
  }
  out = out.trim();
  // Blank-looking letters (the Hangul fillers are default-ignorable) and the blank Braille pattern are not a name.
  return /[^\s\p{Cf}\p{M}\p{Default_Ignorable_Code_Point}\u2800]/u.test(out) ? out : 'Traveler';
}

export function buildMessage(item) {
  const kind = KINDS[item.kind];
  return {
    to: item.token,
    title: kind.title(item),
    body: kind.body(item),
    channelId: kind.channelId,
    priority: kind.priority,
    ttl: 86400,
    tag: item.notificationId,
    // No link field (a database without personal_announcements_v1) means the list, as does any other link.
    data: { v: 1, type: kind.type, notificationId: item.notificationId,
      url: typeof item.link === 'string' && JOURNEY_LINK.test(item.link) ? item.link : '/notifications' },
  };
}

// env: (name) => string | undefined. Returns null when anything needed is missing or too short.
export function readConfig(env, expoUrl) {
  let apiKey;
  let legacy = false;
  try {
    apiKey = JSON.parse(env('SUPABASE_SECRET_KEYS') ?? '{}')?.default;
  } catch {
    apiKey = undefined;
  }
  if (typeof apiKey !== 'string' || !apiKey) {
    apiKey = env('SUPABASE_SERVICE_ROLE_KEY');
    legacy = true;
  }
  const config = {
    secret: env('SEND_PUSH_SECRET'),
    expoToken: env('EXPO_ACCESS_TOKEN'),
    projectName: env('EXPO_PROJECT_NAME'),
    supabaseUrl: env('SUPABASE_URL'),
    apiKey,
    legacy,
    expoUrl,
  };
  const complete = config.secret && config.secret.length >= 32 && config.expoToken && config.projectName
    && config.supabaseUrl && config.apiKey && config.expoUrl;
  return complete ? config : null;
}

class RpcError extends Error {
  constructor() {
    super('rpc failed');
    this.name = 'RpcError';
  }
}

// New secret keys go on the apikey header only; the legacy service_role JWT is also sent as Bearer.
export function createRpc({ fetch, config }) {
  return async (name, args) => {
    const headers = { apikey: config.apiKey, 'Content-Type': 'application/json' };
    if (config.legacy) headers.Authorization = `Bearer ${config.apiKey}`;
    const response = await fetch(`${config.supabaseUrl}/rest/v1/rpc/${name}`, {
      method: 'POST', headers, body: JSON.stringify(args), redirect: 'error', signal: AbortSignal.timeout(RPC_TIMEOUT_MS),
    });
    if (!response.ok) throw new RpcError();
    return response.json();
  };
}

// Returns { status, body } or { fault } when the outcome is unknown (network, timeout, broken connection).
async function callExpo({ fetch, config }, path, payload) {
  try {
    const response = await fetch(`${config.expoUrl}/${path}`, {
      method: 'POST',
      headers: { Authorization: `Bearer ${config.expoToken}`, 'Content-Type': 'application/json', Accept: 'application/json' },
      body: JSON.stringify(payload),
      redirect: 'error',
      signal: AbortSignal.timeout(EXPO_TIMEOUT_MS),
    });
    const text = await response.text();
    let body = null;
    try {
      body = JSON.parse(text);
    } catch {
      body = null;
    }
    return { status: response.status, body };
  } catch (error) {
    return { fault: error?.name === 'TimeoutError' || error?.name === 'AbortError' ? 'timeout' : 'network' };
  }
}

function requestFault({ fault, status, body }) {
  if (fault) return fault;
  const code = body?.errors?.[0]?.code;
  if (status === 401 || status === 403 || code === 'UNAUTHORIZED') return 'unauthorized';
  if (status === 429 || code === 'TOO_MANY_REQUESTS') return 'rate_limited';
  if (status >= 500) return 'server_error';
  return null;
}

// One Expo error entry (ticket or receipt) to what happens to the row. Only listed codes are passed on.
function errorOutcome(entry) {
  const code = entry?.details?.error;
  if (code === 'DeviceNotRegistered') return { outcome: 'drop', code };
  if (code === 'MessageRateExceeded') return { outcome: 'retry', code };
  // A problem of one phone or one project setup never pauses everyone.
  if (['InvalidCredentials', 'MessageTooBig', 'MismatchSenderId'].includes(code)) return { outcome: 'failed', code };
  return { outcome: 'failed', code: 'unknown_error' };
}

// One Expo call. Returns { results, hold, stop, refused } for the messages in it.
async function sendPart(deps, items) {
  const all = (outcome, code, extra = {}) => ({
    results: items.map((item) => ({ id: item.id, outcome, code })), hold: null, stop: null, ...extra,
  });
  const answer = await callExpo(deps, 'send', items.map(buildMessage));
  const fault = requestFault(answer);
  // A clear refusal: nothing was sent, so the caller may split it. Unsplit, it uses one attempt and the run goes on.
  if (fault === 'unauthorized') return all('retry', fault, { refused: true });
  if (fault) return all('retry', fault, { stop: 'expo_unavailable' });

  const { status, body } = answer;
  const code = body?.errors?.[0]?.code;
  if (code === 'PUSH_TOO_MANY_EXPERIENCE_IDS') {
    // Drop only when the answer clearly lists our project and names these tokens under another one.
    const map = body.errors[0].details;
    const ours = deps.config.projectName;
    const foreign = new Set(map && Array.isArray(map[ours])
      ? Object.entries(map).filter(([name, list]) => name !== ours && Array.isArray(list)).flatMap(([, list]) => list)
      : []);
    if (!items.some((item) => foreign.has(item.token))) return all('failed', code, { stop: 'expo_rejected' });
    return {
      results: items.map((item) => ({ id: item.id, outcome: foreign.has(item.token) ? 'drop' : 'release', code })),
      hold: null, stop: null,
    };
  }
  if (code === 'PUSH_TOO_MANY_NOTIFICATIONS') return all('failed', code, { hold: code, stop: 'hold' });
  if (status < 200 || status >= 300) return all('failed', 'request_rejected', { stop: 'expo_rejected' });
  if (!Array.isArray(body?.data) || body.data.length !== items.length) {
    return all('failed', 'ticket_mismatch', { stop: 'expo_rejected' });
  }

  const results = items.map((item, index) => {
    const ticket = body.data[index];
    if (ticket?.status === 'ok') {
      return typeof ticket.id === 'string' && TICKET_ID.test(ticket.id)
        ? { id: item.id, outcome: 'ticketed', ticketId: ticket.id }
        : { id: item.id, outcome: 'failed', code: 'bad_ticket' };
    }
    return { id: item.id, ...errorOutcome(ticket) };
  });
  return { results, hold: null, stop: null };
}

// The messages have already gone out, so recording the answer is worth retrying.
async function finish({ rpc, sleep }, name, args) {
  for (let attempt = 0; ; attempt += 1) {
    try {
      return await rpc(name, args);
    } catch (error) {
      if (attempt >= FINISH_RETRIES) throw error;
      await sleep(FINISH_RETRY_WAIT_MS);
    }
  }
}

const COUNTED = { ticketed: 'ticketed', retry: 'retried', release: 'released', failed: 'failed', drop: 'dropped', delivered: 'delivered' };

function tally(counts, results) {
  for (const { outcome } of results) counts[COUNTED[outcome]] += 1;
}

// Sends one claimed batch and records the answers. A refused part is split in halves, down to single messages, so
// that one foreign phone token cannot take the others with it. Returns the reason to end the run, or null.
// A phone refused on its own is dropped, but only when Expo accepted another message of the same batch after the whole
// batch was refused: that shows our access token works. Without that proof it is retried. Real phones register again
// when the app starts.
// Time: an extra call starts only within the run budget (45 s) and the stale-claim limit, and after it at most one
// call (15 s) and two finishes (32 s each) remain: about 124 s in all, inside the 150 s limit of an Edge Function on
// the free plan and the 3 minute lease.
async function deliver(deps, batch, limits, counts) {
  const record = async (results, hold = null) => {
    await finish(deps, 'push_finish_batch', { p_claim: batch.claimId, p_results: results, p_hold: hold });
    tally(counts, results);
  };
  const retry = (items, code) => items.map((item) => ({ id: item.id, outcome: 'retry', code }));
  const work = [batch.messages]; // grows while it is walked: larger parts first
  const later = []; // refused or never sent, recorded together at the end
  const alone = []; // refused as a single message
  let accepted = false;
  let stop = null;
  for (let index = 0; index < work.length; index += 1) {
    if (index > 0) {
      await deps.sleep(PAUSE_BETWEEN_SENDS_MS);
      if (limits.extraCalls >= MAX_EXTRA_CALLS || limits.expired()) {
        later.push(...retry(work.slice(index).flat(), 'unauthorized'));
        break;
      }
      limits.extraCalls += 1;
    }
    const part = work[index];
    const answer = await sendPart(deps, part);
    if (answer.refused) {
      if (part.length > 1 && limits.extraCalls < MAX_EXTRA_CALLS) {
        const half = Math.ceil(part.length / 2);
        work.push(part.slice(0, half), part.slice(half));
      } else {
        (part.length === 1 ? alone : later).push(...answer.results);
      }
      continue;
    }
    await record(answer.results, answer.hold);
    accepted ||= answer.results.some(({ outcome }) => outcome === 'ticketed');
    if (answer.stop) {
      // Unknown outcome or a fault of ours: send nothing more.
      stop = answer.stop;
      later.push(...retry(work.slice(index + 1).flat(), answer.results[0].code));
      break;
    }
  }
  later.push(...(accepted && !stop ? alone.map((result) => ({ ...result, outcome: 'drop' })) : alone));
  if (later.length) await record(later);
  return stop;
}

async function checkReceipts(deps, counts) {
  const items = (await deps.rpc('push_claim_receipts', { p_limit: RECEIPT_BATCH }))?.items ?? [];
  if (!items.length) return null;
  counts.receipts += items.length;
  const answer = await callExpo(deps, 'getReceipts', { ids: items.map((item) => item.ticketId) });
  const fault = requestFault(answer);
  if (fault === 'unauthorized') return 'expo_rejected';
  // Claiming moved the next check 15 minutes on, so there is nothing to undo.
  if (fault) return 'expo_unavailable';
  const data = answer.body?.data;
  if (answer.status < 200 || answer.status >= 300 || !data || typeof data !== 'object') return 'expo_rejected';

  const results = [];
  for (const { id, ticketId } of items) {
    const receipt = Object.hasOwn(data, ticketId) ? data[ticketId] : null;
    if (!receipt) continue;
    if (receipt.status === 'ok') {
      results.push({ id, ticketId, outcome: 'delivered' });
      continue;
    }
    results.push({ id, ticketId, ...errorOutcome(receipt) });
  }
  if (!results.length) return null;
  await finish(deps, 'push_finish_receipts', { p_results: results, p_hold: null });
  tally(counts, results);
  return null;
}

// deps: { fetch, rpc, now, sleep, log, config }. Logs one line and returns the same summary.
export async function run(deps) {
  const { rpc, now, sleep, log } = deps;
  const started = now();
  const counts = {
    claimed: 0, sent: 0, ticketed: 0, retried: 0, released: 0, failed: 0, dropped: 0, receipts: 0, delivered: 0,
  };
  let stop = 'done';
  let errorName;
  const outOfTime = () => now() - started >= NO_NEW_BATCH_AFTER_MS;
  let extraCalls = 0;
  try {
    let sentOnce = false;
    for (;;) {
      if (outOfTime()) {
        stop = 'time';
        break;
      }
      const claimedAt = now();
      const batch = await rpc('push_claim_batch', { p_limit: BATCH });
      if (!batch?.claimed) break;
      counts.claimed += batch.claimed;
      if (!batch.messages.length) continue;
      if (sentOnce) await sleep(PAUSE_BETWEEN_SENDS_MS);
      if (now() - claimedAt > STALE_CLAIM_MS) {
        const results = batch.messages.map((item) => ({ id: item.id, outcome: 'release' }));
        await finish(deps, 'push_finish_batch', { p_claim: batch.claimId, p_results: results, p_hold: null });
        tally(counts, results);
        stop = 'stale';
        break;
      }
      const limits = { extraCalls, expired: () => outOfTime() || now() - claimedAt > STALE_CLAIM_MS };
      sentOnce = true;
      counts.sent += batch.messages.length;
      const ended = await deliver(deps, batch, limits, counts);
      extraCalls = limits.extraCalls;
      if (ended) {
        stop = ended;
        break;
      }
    }
    if ((stop === 'done' || stop === 'time') && !outOfTime()) stop = (await checkReceipts(deps, counts)) ?? stop;
  } catch (error) {
    stop = 'error';
    errorName = /^[A-Za-z]{1,40}$/.test(error?.name) ? error.name : 'Error';
  }
  const summary = { event: 'send_push', stop, ms: now() - started, ...counts, ...(errorName && { error: errorName }) };
  log(JSON.stringify(summary));
  return summary;
}

async function sameSecret(given, expected) {
  const digest = async (value) => new Uint8Array(await crypto.subtle.digest('SHA-256', new TextEncoder().encode(value)));
  const [a, b] = await Promise.all([digest(given), digest(expected)]);
  let difference = 0;
  for (let index = 0; index < a.length; index += 1) difference |= a[index] ^ b[index];
  return difference === 0;
}

const reply = (status, body) => new Response(JSON.stringify(body), { status, headers: { 'Content-Type': 'application/json' } });

// deps: run()'s dependencies plus waitUntil(promise). The request body is never read.
export async function handleRequest(request, deps) {
  if (request.method !== 'POST') return reply(405, { error: 'method_not_allowed' });
  if (!deps.config) return reply(500, { error: 'not_configured' });
  if (!(await sameSecret(request.headers.get('x-send-push-secret') ?? '', deps.config.secret))) {
    return reply(401, { error: 'unauthorized' });
  }
  deps.waitUntil(run(deps));
  return reply(202, { accepted: true });
}
