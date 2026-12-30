import test from 'node:test';
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { PassThrough } from 'node:stream';
import { text } from 'node:stream/consumers';
import { launch, childFlags } from '../agent/launch.js';

const account = { address: `0x${'11'.repeat(20)}`, sign: async () => { throw new Error('not used'); } };

function fake(rpcFails = false) {
  const seen = [];
  return { seen, openTunnel: async () => ({ close() {}, async fetch(url, init) {
    seen.push(url);
    if (url.startsWith('https://api.ipify.org')) return new Response('203.0.113.7');
    if (rpcFails) throw new Error('fake tunnel down');
    const { id, method } = JSON.parse(init.body);
    return Response.json({ jsonrpc: '2.0', id, result: method === 'eth_chainId' ? '0x61' : '0xde0b6b3a7640000' });
  } }) };
}

async function call(tunnel, name) {
  const input = new PassThrough(), output = new PassThrough(), out = text(output);
  const { done } = launch({ openTunnel: tunnel.openTunnel, account, input, output });
  input.end(`${JSON.stringify({ jsonrpc: '2.0', id: 1, method: 'tools/call', params: { name, arguments: {} } })}\n`);
  assert.equal(await done, 0);
  output.end();
  return JSON.parse(await out).result;
}

test('the child may not fetch or net.connect', () => {
  const code = `const net = require('node:net'); (async () => {
    const out = {};
    try { await fetch('http://127.0.0.1:18080'); } catch (e) { out.fetch = e.cause?.code ?? e.code; }
    try { await new Promise((ok, no) => net.connect(18080, '127.0.0.1').on('connect', ok).on('error', no)); } catch (e) { out.connect = e.code; }
    console.log(JSON.stringify(out)); })();`;
  assert.deepEqual(JSON.parse(execFileSync(process.execPath, [...childFlags, '-e', code], { env: {} })), { fetch: 'ERR_ACCESS_DENIED', connect: 'ERR_ACCESS_DENIED' });
});

test('a tools/call gets its result through the tunnel', async () => {
  const tunnel = fake(), result = await call(tunnel, 'get_balances');
  assert.equal(result.isError, false, result.content[0].text);
  assert.equal(JSON.parse(result.content[0].text).testBNB, '1');
  assert.ok(tunnel.seen.some(u => u.includes('bnbchain')));
});

test('the parent refuses an unregistered destination', async () => {
  const tunnel = fake();
  const code = `const ask = m => new Promise(ok => { process.once('message', ok); process.send(m); });
    process.once('message', async () => {
      const { value } = await ask({ type: 'open', id: 1 });
      const reply = await ask({ type: 'fetch', id: 2, tunnel: value.tunnel, url: 'https://evil.example/x' });
      console.log(reply.error); process.disconnect(); });`;
  const output = new PassThrough(), out = text(output);
  const { done } = launch({ openTunnel: tunnel.openTunnel, account, input: new PassThrough(), output, args: ['-e', code] });
  assert.equal(await done, 0);
  output.end();
  assert.match(await out, /not a registered destination/);
  assert.deepEqual(tunnel.seen, []);
});

test('a failing tunnel is an error, with no direct request from the parent', async t => {
  const direct = t.mock.method(globalThis, 'fetch', async () => { throw new Error('direct'); });
  const tunnel = fake(true), result = await call(tunnel, 'get_balances');
  assert.equal(result.isError, true);
  assert.match(result.content[0].text, /fake tunnel down/);
  assert.equal(direct.mock.callCount(), 0);
});
