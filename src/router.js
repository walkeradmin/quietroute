// Every outbound flow is registered up front. A mixnet flow either goes through the tunnel or fails: there is no path from here to a direct request.
export class BlockedError extends Error { name = 'BlockedError'; }
export class MixnetError extends Error { name = 'MixnetError'; }
export class RpcError extends Error { name = 'RpcError'; constructor({ message, code, data }) { super(message ?? 'RPC error'); this.code = code; this.data = data; } }

const say = e => String(e?.message ?? e).split('\n')[0].slice(0, 160);
const within = (work, ms, what) => { let t; return Promise.race([work, new Promise((_, no) => { t = setTimeout(() => no(new Error(`${what} timed out after ${ms} ms`)), ms); })]).finally(() => clearTimeout(t)); };

function register(flows, clearFetch) {
  const byId = new Map();
  for (const f of flows) {
    const fail = why => { throw new TypeError(`flow ${f.id}: ${why}`); };
    if (!f.id || !f.purpose) fail('id and purpose are required');
    if (byId.has(f.id)) fail('duplicate id');
    if (f.via !== 'mixnet' && f.via !== 'clearnet') fail('via must be mixnet or clearnet');
    if (f.via === 'clearnet' && !f.reason?.trim()) fail('a clearnet flow needs a reason');
    if (f.via === 'clearnet' && !clearFetch) fail('no clearFetch was given');
    const urls = (f.endpoints ?? []).map(u => new URL(u));
    if (!urls.length || urls.some(u => u.protocol !== 'https:')) fail('endpoints must be https URLs');
    byId.set(f.id, { ...f, urls });
  }
  return byId;
}

export function createRouter({ flows, openTunnel, clearFetch, probe, timeoutMs = 20000, openMs = 45000, maxTunnels = 6, race = 2, failuresBeforeSwitch = 2, now = Date.now, onEvent = () => {}, sleep = ms => new Promise(r => setTimeout(r, ms)) }) {
  const registry = register(flows, clearFetch), log = [], tunnels = [];
  let tunnel, starting, closed = false, failures = 0, tail = Promise.resolve(), nextId = 0;

  const flowFor = (id, url) => {
    const flow = registry.get(id);
    if (!flow) throw new BlockedError(`flow ${id} is not registered`);
    if (url && !flow.urls.some(u => u.origin === url.origin)) throw new BlockedError(`${url.origin} is not an endpoint of flow ${id}`);
    return flow;
  };

  // Single tunnels often land on a dead exit, so open a few at once, keep the first that answers the probe and close the rest.
  async function connect() {
    const errors = [];
    onEvent({ type: 'connecting' });
    for (let opened = 0; opened < maxTunnels;) {
      let won = false, rotating = false;
      const batch = Array.from({ length: Math.min(race, maxTunnels - opened) }, async () => {
        const began = now(), work = Promise.resolve().then(openTunnel); let t;
        try {
          t = await within(work, openMs, 'tunnel setup');
          if (won || closed) throw new Error('not needed');
          const exit = await within(Promise.resolve(probe?.(t.fetch)), timeoutMs, 'probe');
          if (won || closed) throw new Error('not needed');
          won = true; tunnels.push({ ok: true, ms: now() - began, exit });
          return { fetch: t.fetch, close: t.close, exit: exit ?? t.exit };
        } catch (e) {
          t ? t.close() : work.then(x => x.close(), () => {});
          if (!won && !closed) { errors.push(say(e)); tunnels.push({ ok: false, ms: now() - began, error: say(e) }); rotating ||= /topology/i.test(String(e?.message)); }
          throw e;
        }
      });
      opened += batch.length;
      try { return await Promise.any(batch); } catch { /* the whole batch failed */ }
      if (closed) break;
      // Nym replaces its node list every hour. For a few seconds no tunnel can be built.
      if (rotating && opened < maxTunnels) await sleep(15000);
    }
    throw new MixnetError(closed ? 'router is closed' : `no working tunnel after ${errors.length} attempts: ${[...new Set(errors)].join('; ')}`);
  }

  const start = () => {
    if (closed) return Promise.reject(new MixnetError('router is closed'));
    if (tunnel) return Promise.resolve();
    starting ??= connect().then(t => { if (closed) { t.close(); throw new MixnetError('router is closed'); } tunnel = t; failures = 0; onEvent({ type: 'connected', exit: t.exit }); }).finally(() => { starting = undefined; });
    return starting;
  };
  const drop = () => { tunnel?.close(); tunnel = undefined; };

  async function attempt(flow, url, init, read) {
    const mix = flow.via === 'mixnet', via = tunnel;
    if (mix && !via) throw new MixnetError(closed ? 'router is closed' : 'tunnel is not open');
    const entry = { flow: flow.id, host: url.host, via: flow.via, ok: false, ms: 0, at: now() };
    if (mix && via.exit) entry.exit = via.exit;
    onEvent({ type: 'request', entry });
    try {
      // A redirect could lead to a host that is not registered.
      const value = await within((async () => read(await (mix ? via.fetch : clearFetch)(url.href, { ...init, redirect: 'error' })))(), timeoutMs, url.host);
      entry.ok = true; if (mix) failures = 0;
      return value;
    } catch (e) {
      entry.error = say(e); if (mix && !(e instanceof RpcError)) failures++;
      if (e instanceof RpcError) { entry.ok = true; if (mix) failures = 0; throw e; }
      throw mix ? new MixnetError(`${url.host}: ${say(e)}`) : e;
    } finally { entry.ms = now() - entry.at; log.push(entry); onEvent({ type: 'response', entry }); }
  }

  async function rounds(flow, urls, init, read) {
    const tried = [];
    for (let round = 0; ; round++) {
      for (const url of urls()) {
        try { return await attempt(flow, url, init, read); } catch (e) {
          // An earlier node may have acted on the request even though its answer was lost, so a later refusal is not the whole story.
          if (e instanceof RpcError && tried.length) e.unclear = true;
          if (e instanceof RpcError || (flow.via === 'mixnet' && !tunnel)) throw e; tried.push(say(e));
        }
      }
      if (round || closed || flow.via !== 'mixnet' || failures < failuresBeforeSwitch) break;
      drop(); await start();
    }
    const why = `flow ${flow.id} failed: ${tried.join('; ')}`;
    throw flow.via === 'mixnet' ? new MixnetError(why) : new Error(why);
  }

  // Parallel requests in one tunnel time out in practice, so mixnet work runs one at a time.
  const queued = (flow, job) => { if (flow.via !== 'mixnet') return job(); const p = tail.then(job); tail = p.catch(() => {}); return p; };

  const copy = async r => new Response([101, 204, 205, 304].includes(r.status) ? null : await r.arrayBuffer(), { status: r.status, headers: r.headers });

  return {
    log, tunnels, start,
    get exit() { return tunnel?.exit; },
    get flows() { return [...registry.values()].map(({ urls, ...f }) => f); },
    async request(id, url, init = {}) { const u = new URL(url), flow = flowFor(id, u); return queued(flow, () => rounds(flow, () => [u], init, copy)); },
    async rpc(id, method, params = []) {
      const flow = flowFor(id), n = ++nextId;
      const read = url => async r => {
        const text = await r.text(); let j;
        try { j = JSON.parse(text); } catch { throw new Error(`HTTP ${r.status}, not JSON`); }
        if (j?.id !== n || !(j.error || 'result' in j)) throw new Error(`HTTP ${r.status}, unexpected reply`);
        // Mixnet exits are shared, so public nodes rate-limit them. That is a reason to try the next node, not an answer.
        if (j.error && (j.error.code === -32005 || r.status === 429 || /rate limit|too many requests/i.test(j.error.message))) throw new Error(`rate limited: ${say(j.error.message)}`);
        if (j.error) throw new RpcError(j.error);
        if (r.status !== 200) throw new Error(`HTTP ${r.status}`);
        flow.urls = [url, ...flow.urls.filter(u => u !== url)];
        return j.result;
      };
      const init = { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ jsonrpc: '2.0', id: n, method, params }) };
      let current; const urls = function* () { for (const u of [...flow.urls]) { current = u; yield u; } };
      return queued(flow, () => rounds(flow, urls, init, r => read(current)(r)));
    },
    close() { closed = true; drop(); },
  };
}
