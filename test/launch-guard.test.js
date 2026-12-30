// What a hostile child can and cannot get from the parent.
import test from 'node:test';
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { PassThrough } from 'node:stream';
import { text } from 'node:stream/consumers';
import { launch, childFlags, guardSigner } from '../agent/launch.js';
import { USDT } from '../src/bnb.js';

const E18 = 10n ** 18n, to = '22'.repeat(20), hash = `0x${'ab'.repeat(32)}`;
const data = (n, who = to) => `0xa9059cbb${'0'.repeat(24)}${who}${n.toString(16).padStart(64, '0')}`;
const good = { chainId: 97, from: `0x${'11'.repeat(20)}`, to: USDT, value: 0n, data: data(E18), gas: 60000n, gasPrice: 0n, nonce: 1n };
const guard = (o = {}) => { const seen = [], log = []; return { seen, log, sign: guardSigner({ sign: async tx => { seen.push(tx); return { raw: '0xf8', hash }; }, onSigned: s => log.push(s), ...o }) }; };

test('only small test USDT transfers on testnet are signed', async () => {
  const g = guard();
  for (const bad of [{ chainId: 56 }, { chainId: '97' }, { to: `0x${to}` }, { value: 1n }, { value: 0 }, { data: '0x' }, { data: data(E18) + '00' }, { data: data(E18).replace('a9059cbb', '095ea7b3') }, { data: [data(E18)] },
    { data: `0xa9059cbb${'f'.repeat(24)}${to}${'0'.repeat(63)}1` }, { data: data(E18 + 1n) }, { data: data(0n) }, { gas: 500001n }, { gas: 500000n, gasPrice: 10n ** 10n }, { gas: 60000 }, { nonce: -1n }])
    await assert.rejects(g.sign({ ...good, ...bad }), /refused/, JSON.stringify(bad, (_, v) => typeof v === 'bigint' ? `${v}` : v));
  await assert.rejects(g.sign(undefined), /refused/);
  assert.equal(g.seen.length, 0);
  assert.deepEqual(await g.sign({ ...good, extra: 'x' }), { raw: '0xf8', hash });
  assert.deepEqual(g.seen[0], { chainId: 97, nonce: 1n, gas: 60000n, gasPrice: 0n, to: USDT, value: 0n, data: data(E18) });
  assert.deepEqual(g.log, [{ hash, to: `0x${to}`, amount: '1' }]);
});

test('the total holds under parallel calls and is not given back when signing fails', async () => {
  const g = guard(), all = await Promise.allSettled(Array.from({ length: 9 }, () => g.sign(good)));
  assert.equal(all.filter(x => x.status === 'fulfilled').length, 5);
  const key = 'cd'.repeat(32), f = guard({ limits: { perCall: '1', total: '1' }, sign: async () => { throw new Error(`bad key ${key}`); } });
  await assert.rejects(f.sign(good), e => e.message === 'signing failed');
  await assert.rejects(f.sign(good), /over the limit/);
  await assert.rejects(guard({ sign: () => new Promise(() => {}), timeoutMs: 20 }).sign(good), /signing failed/);
});

// Runs `code` as the child. ask(message) resolves to the parent's reply.
async function hostile(code, { fetch, ...o } = {}) {
  const seen = [], output = new PassThrough(), out = text(output), closed = [];
  const pre = `let n = 0; const w = new Map(); process.on('message', m => w.get(m.id)?.(m)); const ask = m => new Promise(ok => { w.set(++n, ok); process.send({ ...m, id: n }); });`;
  const { done, child } = launch({ account: { address: good.from, sign: async () => ({ raw: '0xf8', hash }) }, onSigned() {}, input: new PassThrough(), output,
    openTunnel: async () => ({ close() { closed.push(1); return Promise.reject(new Error('x')); }, fetch: async (url, init) => { seen.push({ url, ...init }); return fetch ? fetch(url, init) : new Response('ok'); } }),
    args: ['-e', `${pre} (async () => { ${code} })().then(() => process.disconnect());`], ...o });
  const exit = await done; output.end();
  return { exit, seen, closed, out: (await out).trim(), child };
}

test('mainnet nodes only answer price reads, and only the content type is forwarded', async () => {
  const r = await hostile(`const { value: { tunnel } } = await ask({ type: 'open' });
    const go = (url, method, body, headers) => ask({ type: 'fetch', tunnel, url, method, body, headers }).then(x => console.log(x.error ?? 'ok'));
    const M = 'https://bsc-dataseed.bnbchain.org';
    await go(M, 'POST', '{"method":"eth_sendRawTransaction","params":["0x"]}');
    await go(M, 'POST', '[{"method":"eth_call"}]');
    await go(M, 'GET');
    await go('https://bsc-testnet.drpc.org', 'PUT', 'x');
    await go(M, 'POST', '{"id":1,"method":"eth_call","Method":"eth_sendRawTransaction","params":[]}', { host: 'evil.example', cookie: 'a', 'content-type': 'application/json' });`);
  assert.equal(r.exit, 0);
  assert.deepEqual(r.out.split('\n').map(x => x.slice(0, 8)), ['refused:', 'refused:', 'refused:', 'refused:', 'ok']);
  assert.equal(r.seen.length, 1);
  assert.deepEqual([r.seen[0].headers, r.seen[0].body, r.seen[0].redirect], [{ 'content-type': 'application/json' }, '{"jsonrpc":"2.0","id":1,"method":"eth_call","params":[]}', 'error']);
});

test('tunnels, requests, reply size and time are bounded', async () => {
  const many = await hostile(`const t = await Promise.all(Array.from({ length: 50 }, () => ask({ type: 'open' }))); console.log(t.filter(x => x.value).length);
    const { tunnel } = t.find(x => x.value).value;
    const f = await Promise.all(Array.from({ length: 50 }, () => ask({ type: 'fetch', tunnel, url: 'https://api.ipify.org' }))); console.log(f.filter(x => !/too many/.test(x.error)).length);`,
  { fetch: () => new Promise(() => {}), requestMs: 100 });
  assert.equal(many.out, '6\n8');
  assert.equal(many.closed.length >= 6, true);
  const big = await hostile(`const { value: { tunnel } } = await ask({ type: 'open' }); console.log((await ask({ type: 'fetch', tunnel, url: 'https://api.ipify.org' })).error);`,
    { fetch: () => new Response(new ReadableStream({ pull(c) { c.enqueue(new Uint8Array(1 << 18)); } })) });
  assert.match(big.out, /too large/);
});

test('the hash is on record before the child gets the signature, even if the child dies', async () => {
  const log = [];
  const r = await hostile(`await ask({ type: 'sign', tx: { chainId: 97, to: '${USDT}', value: 0n, data: '${data(E18)}', gas: 60000n, gasPrice: 0n, nonce: 1n } }); process.exit(7);`, { onSigned: s => log.push(s.hash) });
  assert.deepEqual([r.exit, log], [7, [hash]]);
});

test('a child that will not leave is stopped, and a client that disappears does not crash the parent', async () => {
  const input = new PassThrough(), output = new PassThrough();
  const { done } = launch({ account: { address: good.from }, openTunnel: async () => {}, input, output, graceMs: 100, args: ['-e', 'setInterval(() => console.log("x"), 5)'] });
  output.once('data', () => output.destroy(new Error('EPIPE')));
  assert.equal(await done, null);
});

test('the child cannot use sqlite to write files, and cannot open the debugger port of the parent', async () => {
  assert.throws(() => execFileSync(process.execPath, [...childFlags, '-e', "require('node:sqlite')"], { env: {}, stdio: 'pipe' }), /No such built-in module/);
  const { url } = await import('node:inspector');
  const r = await hostile("process.kill(process.ppid, 'SIGUSR1'); await new Promise(ok => setTimeout(ok, 300));");
  assert.deepEqual([r.exit, url()], [0, undefined]);
});
