import test from 'node:test'; import assert from 'node:assert/strict';
import { createRouter, BlockedError, MixnetError, RpcError } from '../src/router.js';

const A = 'https://a.example', B = 'https://b.example:8545';
const flow = (over = {}) => ({ id: 'chain', purpose: 'Read the chain', via: 'mixnet', endpoints: [A, B], ...over });
const answer = (result, status = 200) => (url, init) => new Response(JSON.stringify({ jsonrpc: '2.0', id: JSON.parse(init.body).id, result }), { status });
const never = () => new Promise(() => {});
function tunnels(...handlers) { // one handler per tunnel; the last one repeats
  const made = [];
  const open = async () => { const i = made.length, h = handlers[Math.min(i, handlers.length - 1)]; const t = { calls: [], closed: 0, exit: `exit${i}` }; made.push(t); if (h instanceof Error) throw h; t.fetch = async (url, init) => { t.calls.push(url); return h(url, init, t); }; t.close = () => { t.closed++; }; return t; };
  return { made, open };
}
const make = (t, over = {}) => createRouter({ flows: [flow()], openTunnel: t.open, race: 1, timeoutMs: 40, sleep: async () => {}, ...over });

test('flows are checked when the router is created', () => {
  const bad = f => assert.throws(() => createRouter({ flows: [].concat(f), openTunnel: never, clearFetch: never }), TypeError);
  bad(flow({ via: 'clearnet' })); bad(flow({ via: 'clearnet', reason: '  ' })); bad([flow(), flow()]); bad(flow({ endpoints: ['http://a.example'] })); bad(flow({ endpoints: [] })); bad(flow({ via: 'auto' })); bad(flow({ purpose: '' }));
  assert.throws(() => createRouter({ flows: [flow({ via: 'clearnet', reason: 'x' })], openTunnel: never }), /clearFetch/);
});

test('an unregistered flow or destination is refused before any request', async () => {
  const t = tunnels(answer(1)), r = make(t); await r.start();
  await assert.rejects(r.request('other', A), BlockedError);
  await assert.rejects(r.request('chain', 'https://evil.example/'), BlockedError);
  await assert.rejects(r.request('chain', 'https://a.example:444/'), BlockedError);
  await assert.rejects(r.rpc('other', 'x'), BlockedError);
  assert.deepEqual([t.made[0].calls, r.log], [[], []]);
});

test('a mixnet flow never falls back to a direct request', async () => {
  const direct = []; const clearFetch = async u => { direct.push(u); return new Response('leak'); };
  const real = globalThis.fetch; globalThis.fetch = clearFetch;
  try {
    const dead = createRouter({ flows: [flow()], openTunnel: async () => { throw new Error('no gateway'); }, clearFetch, race: 2, maxTunnels: 4 });
    await assert.rejects(dead.rpc('chain', 'x'), MixnetError); // tunnel never opened
    await assert.rejects(dead.start(), /no working tunnel after 4 attempts: no gateway/);
    await assert.rejects(dead.rpc('chain', 'x'), MixnetError);
    const answers502 = () => new Response('nope', { status: 502 });
    for (const h of [never, () => { throw new Error('reset'); }, answers502]) {
      const t = tunnels(h), r = make(t, { clearFetch }); await r.start();
      await assert.rejects(r.rpc('chain', 'x'), e => e instanceof MixnetError && e.message.includes('a.example') && e.message.includes('b.example'));
      assert.equal(t.made.length, 2, 'it moved to a second tunnel once');
      // Like fetch, request() hands back an HTTP error status. It still came through the tunnel.
      if (h === answers502) assert.equal((await r.request('chain', A)).status, 502); else await assert.rejects(r.request('chain', A), MixnetError);
    }
  } finally { globalThis.fetch = real; }
  assert.deepEqual(direct, []);
});

test('a clearnet flow uses clearFetch only', async () => {
  const direct = [], t = tunnels(answer(1));
  const r = make(t, { flows: [flow({ id: 'base', via: 'clearnet', reason: 'latency baseline' })], clearFetch: async (u, i) => { direct.push([u, i.redirect]); return new Response('hi'); } });
  assert.equal(await (await r.request('base', `${A}/x`, { redirect: 'follow' })).text(), 'hi');
  assert.deepEqual([direct, t.made.length, r.log[0].via], [[[`${A}/x`, 'error']], 0, 'clearnet']);
});

test('several tunnels race, the first good one wins and the others are closed', async () => {
  const t = tunnels(() => { throw new Error('dead exit'); }, async (u, i) => { await new Promise(r => setTimeout(r, 5)); return new Response('ok'); }, async () => { await new Promise(r => setTimeout(r, 25)); return new Response('slow'); });
  const r = make(t, { race: 3, probe: async f => (await f(A)).text() });
  await Promise.all([r.start(), r.start()]); await new Promise(y => setTimeout(y, 40));
  assert.deepEqual([t.made.length, r.exit, t.made.map(x => x.closed)], [3, 'ok', [1, 0, 1]]);
  r.close(); assert.equal(t.made[1].closed, 1);
  await assert.rejects(r.start(), MixnetError); await assert.rejects(r.rpc('chain', 'x'), MixnetError);
});

test('a tunnel that opens too late is still closed', async () => {
  let late; const t = { fetch: never, closed: 0, close() { this.closed++; } };
  const r = createRouter({ flows: [flow()], openTunnel: () => new Promise(y => { late = () => y(t); }), openMs: 5, race: 1, maxTunnels: 1 });
  await assert.rejects(r.start(), /tunnel setup timed out/); late(); await new Promise(y => setTimeout(y, 5)); assert.equal(t.closed, 1);
});

test('it waits when Nym is rotating its node list, then tries again', async () => {
  const waits = [], t = tunnels(new Error('client start error: the current network topology seem to be insufficient'), answer('0x61'));
  const r = make(t, { sleep: async ms => { waits.push(ms); } }); await r.start();
  assert.deepEqual([waits, await r.rpc('chain', 'eth_chainId')], [[15000], '0x61']);
});

test('mixnet requests run one at a time and one failure does not block the next', async () => {
  let live = 0, most = 0; const t = tunnels(async (u, i) => { most = Math.max(most, ++live); await new Promise(r => setTimeout(r, 3)); live--; const b = JSON.parse(i.body); if (b.method === 'bad') return new Response('x'); return answer(b.method)(u, i); });
  const r = make(t); await r.start();
  const out = await Promise.allSettled(['a', 'bad', 'c', 'd'].map(m => r.rpc('chain', m)));
  assert.deepEqual([most, out.map(o => o.value ?? 'failed')], [1, ['a', 'failed', 'c', 'd']]);
});

test('rpc moves to the next node, remembers the good one and reports node errors as answers', async () => {
  const bodies = { [`${A}/`]: () => new Response('<html>', { status: 200 }), [`${B}/`]: answer('0x1') };
  const t = tunnels((u, i) => bodies[u](u, i)), r = make(t); await r.start();
  assert.equal(await r.rpc('chain', 'm'), '0x1'); await r.rpc('chain', 'm');
  assert.deepEqual(t.made[0].calls, [`${A}/`, `${B}/`, `${B}/`]);
  bodies[`${B}/`] = (u, i) => Response.json({ id: JSON.parse(i.body).id, error: { code: 3, message: 'execution reverted', data: '0x08' } });
  await assert.rejects(r.rpc('chain', 'm'), e => e instanceof RpcError && e.code === 3 && e.data === '0x08');
  bodies[`${B}/`] = (u, i) => Response.json({ id: 999, result: 'stale' }); bodies[`${A}/`] = answer('fresh');
  assert.equal(await r.rpc('chain', 'm'), 'fresh');
  bodies[`${A}/`] = (u, i) => Response.json({ id: JSON.parse(i.body).id, error: { code: -32005, message: 'limit exceeded' } }); bodies[`${B}/`] = answer('other node');
  assert.equal(await r.rpc('chain', 'm'), 'other node');
  assert.equal(t.made.length, 1);
});

test('a result that arrives after the timeout is dropped', async () => {
  const r = make(tunnels(async (u, i) => { const b = JSON.parse(i.body); if (b.method === 'slow') await new Promise(y => setTimeout(y, 60)); return answer(b.method)(u, i); }), { failuresBeforeSwitch: 9 }); await r.start();
  const slow = r.rpc('chain', 'slow'), next = r.rpc('chain', 'next');
  await assert.rejects(slow, /timed out/); assert.equal(await next, 'next'); await new Promise(y => setTimeout(y, 70));
  assert.deepEqual(r.log.map(l => l.ok), [false, false, true]);
});
