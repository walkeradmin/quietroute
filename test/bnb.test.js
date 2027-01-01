import test from 'node:test'; import assert from 'node:assert/strict';
import { createBnb, parseUnits, formatUnits, USDT } from '../src/bnb.js';
import { signTx, addressOf, checksum, isAddress, newKey } from '../src/sign.js';
import { MixnetError, RpcError } from '../src/router.js';
import { flows } from '../src/flows.js';

const me = `0x${'aa'.repeat(20)}`, you = `0x${'bb'.repeat(20)}`, hash = `0x${'cd'.repeat(32)}`, E18 = 10n ** 18n;
const W = n => BigInt(n).toString(16).padStart(64, '0');
const string = s => `0x${W(32)}${W(s.length)}${Buffer.from(s).toString('hex').padEnd(64, '0')}`;
function chain(over = {}) { // a fake router that records which flow carried which method
  const seen = [], reply = { eth_chainId: '0x61', eth_getBalance: '0xde0b6b3a7640000', eth_estimateGas: '0x5208', eth_gasPrice: '0x3b9aca00', eth_getTransactionCount: '0x7', eth_call: `0x${W(5n * E18)}`, pm_isSponsorable: { sponsorable: false }, ...over };
  return { seen, rpc: async (flow, method, params) => { seen.push([flow, method]); const v = reply[method]; const out = typeof v === 'function' ? v(params, seen) : v; if (out instanceof Error) throw out; return out; } };
}
const flowsOf = (r, m) => r.seen.filter(s => s[1] === m).map(s => s[0]);
const rpcError = message => new RpcError({ message });

test('amounts are exact and bad input is refused', () => {
  for (const [t, n] of [['0', 0n], ['1', E18], ['0.000000000000000001', 1n], ['1.5', 15n * 10n ** 17n], ['123456789.123456789123456789', 123456789123456789123456789n]]) { assert.equal(parseUnits(t), n); assert.equal(formatUnits(n), t); }
  assert.deepEqual([parseUnits('12.34', 2), formatUnits(1234n, 2), formatUnits(5n, 0), parseUnits('5', 0)], [1234n, '12.34', '5', 5n]);
  for (const bad of ['', '-1', '1e18', '1.', '.5', '0x10', '1,000', '1.0000000000000000001', ' ', 'NaN']) assert.throws(() => parseUnits(bad), RangeError, bad);
  assert.throws(() => parseUnits('0.5', 0), RangeError);
});

test('it signs like the EIP-155 reference and builds the right address', () => {
  const key = `0x${'46'.repeat(32)}`;
  assert.equal(addressOf(key), '0x9d8A62f656a8d1615C1294fd71e9CFb3E4855A4F');
  assert.equal(signTx({ chainId: 1, nonce: 9, gasPrice: 20000000000n, gas: 21000n, to: `0x${'35'.repeat(20)}`, value: E18 }, key).raw, '0xf86c098504a817c800825208943535353535353535353535353535353535353535880de0b6b3a76400008025a028ef61340bd939bc2195fe537567866003e1a15d3c71ff63e1590620aa636276a067cbe9d8997f761aecb703304b3800ccf555c9f3dc64214b297fb1966a3b6d83');
  const free = signTx({ chainId: 97, nonce: 0n, gasPrice: 0n, gas: 60000n, to: USDT, value: 0n, data: `0xa9059cbb${W(1)}${W(2)}` }, key);
  assert.match(free.raw, /^0xf8/); assert.match(free.hash, /^0x[0-9a-f]{64}$/);
  assert.notEqual(newKey(), newKey());
});

test('a mistyped checksum address is refused', async () => {
  const good = '0x9d8A62f656a8d1615C1294fd71e9CFb3E4855A4F';
  assert.ok(isAddress(good) && isAddress(good.toLowerCase()) && isAddress(checksum(me)) && isAddress(USDT));
  assert.ok(![good.replace('9d8A', '9d8a'), good.slice(0, -1), 'x', '', null].some(a => isAddress(a)));
  const b = createBnb(chain()); await assert.rejects(b.balance(good.replace('9d8A', '9d8a')), TypeError); await assert.rejects(b.prepareTransfer({ from: me, to: '0x12', value: 1n }), TypeError);
});

test('nothing is asked on the wrong network', async () => {
  const r = chain({ eth_chainId: '0x38' }), b = createBnb(r);
  await assert.rejects(b.balance(me), /expected chain 97, got 56/); await assert.rejects(b.send({ raw: '0x', hash }), /wrong network/);
  assert.ok(r.seen.every(s => s[1] === 'eth_chainId'));
});

test('token details decode both string styles and reject a non-contract', async () => {
  const info = symbol => createBnb(chain({ eth_call: ([{ data }]) => data === '0x313ce567' ? `0x${W(6)}` : symbol })).tokenInfo(USDT);
  assert.deepEqual(await info(string('USDT')), { symbol: 'USDT', name: 'USDT', decimals: 6 });
  assert.equal((await info(`0x${Buffer.from('MKR').toString('hex').padEnd(64, '0')}`)).symbol, 'MKR');
  await assert.rejects(info('0x'), /no token contract/); await assert.rejects(info(`0x${W(32)}${W(999)}`), /bad string/);
});

test('a BNB transfer pays its own fee and says how much is missing', async () => {
  const r = chain(), tx = await createBnb(r).prepareTransfer({ from: me, to: you, value: E18 / 2n });
  assert.deepEqual([tx.gas, tx.gasPrice, tx.nonce, tx.sponsored, tx.chainId, flowsOf(r, 'pm_isSponsorable')], [25200n, 1000000000n, 7n, false, 97, []]);
  await assert.rejects(createBnb(chain()).prepareTransfer({ from: me, to: you, value: E18 }), /short by 0\.0000252/);
  await assert.rejects(createBnb(chain()).prepareTransfer({ from: me, to: you, value: 2n * E18 }), /not enough BNB: this needs 2 plus the fee, you have 1/);
});

test('a sponsored token transfer needs no BNB and only goes to the sponsor', async () => {
  for (const yes of [{ sponsorable: true, sponsorName: 'Zoro' }, { Sponsorable: true, SponsorPolicy: 'Zoro' }]) {
    const r = chain({ eth_getBalance: '0x0', pm_isSponsorable: yes, eth_sendRawTransaction: hash }), b = createBnb(r);
    const tx = await b.prepareTokenTransfer({ from: me, token: USDT, to: you, amount: E18 / 10n });
    assert.deepEqual([tx.gasPrice, tx.sponsored, tx.sponsorName, tx.to, tx.value], [0n, true, 'Zoro', USDT, 0n]);
    assert.equal(tx.data, `0xa9059cbb${W(BigInt(you))}${W(E18 / 10n)}`);
    assert.equal(await b.send({ raw: '0x01', hash, sponsored: tx.sponsored }), hash);
    assert.deepEqual([flowsOf(r, 'eth_sendRawTransaction'), flowsOf(r, 'eth_getBalance')], [['sponsor'], []]);
  }
  const down = chain({ eth_getBalance: '0x0', pm_isSponsorable: { sponsorable: true }, eth_sendRawTransaction: new RpcError({ message: 'policy' }) });
  await assert.rejects(createBnb(down).send({ raw: '0x01', hash, sponsored: true }), /policy/);
  assert.deepEqual(flowsOf(down, 'eth_sendRawTransaction'), ['sponsor']);
});

test('without a sponsor a token transfer pays a normal fee', async () => {
  for (const no of [{ sponsorable: false }, new MixnetError('down'), rpcError('nope'), null]) {
    const tx = await createBnb(chain({ pm_isSponsorable: no })).prepareTokenTransfer({ from: me, token: USDT, to: you, amount: 1n });
    assert.deepEqual([tx.sponsored, tx.gasPrice], [false, 1000000000n]);
  }
  await assert.rejects(createBnb(chain({ eth_getBalance: '0x0' })).prepareTokenTransfer({ from: me, token: USDT, to: you, amount: 1n }), /not enough BNB/);
  await assert.rejects(createBnb(chain()).prepareTokenTransfer({ from: me, token: USDT, to: you, amount: 6n * E18 }), /you have 5, short by 1/);
});

test('a resend that the node already knows counts as sent', async () => {
  for (const m of ['already known', 'nonce too low']) {
    assert.equal(await createBnb(chain({ eth_sendRawTransaction: rpcError(m), eth_getTransactionByHash: { hash } })).send({ raw: '0x01', hash }), hash);
    await assert.rejects(createBnb(chain({ eth_sendRawTransaction: rpcError(m), eth_getTransactionByHash: null })).send({ raw: '0x01', hash }), RpcError);
  }
  await assert.rejects(createBnb(chain({ eth_sendRawTransaction: new MixnetError('timed out'), eth_getTransactionByHash: null })).send({ raw: '0x01', hash }), e => e.maybeSent === true);
  await assert.rejects(createBnb(chain({ eth_sendRawTransaction: `0x${'00'.repeat(32)}` })).send({ raw: '0x01', hash }), /different transaction hash/);
});

test('waiting repeats the same signed bytes to the sponsor, and survives its errors', async () => {
  let clock = 0, sent = []; const mined = { status: '0x1' };
  const router = { rpc: async (flow, method, params) => {
    if (method === 'eth_chainId') return '0x61';
    if (method === 'eth_sendRawTransaction') { sent.push([flow, params[0]]); if (sent.length === 1) throw new RpcError('already known'); return hash; }
    return sent.length === 2 ? mined : null;
  } };
  assert.equal(await createBnb(router).waitReceipt(hash, { resend: { raw: '0x0a', sponsored: true }, now: () => clock, sleep: async ms => { clock += ms; } }), mined);
  assert.deepEqual(sent, [['sponsor', '0x0a'], ['sponsor', '0x0a']]);
  assert.equal(clock, 24000);
});

test('failed and not-yet-confirmed are told apart', async () => {
  let clock = 0; const wait = r => createBnb(r).waitReceipt(hash, { timeoutMs: 9000, now: () => clock, sleep: async ms => { clock += ms; } });
  let n = 0; const ok = chain({ eth_getTransactionReceipt: () => [null, new MixnetError('slow'), { status: '0x1', blockNumber: '0x5' }][n++] });
  assert.equal((await wait(ok)).blockNumber, '0x5');
  await assert.rejects(wait(chain({ eth_getTransactionReceipt: { status: '0x0' } })), /failed on chain/);
  await assert.rejects(wait(chain({ eth_getTransactionReceipt: null })), /not confirmed yet/);
});

test('every flow goes through the mixnet and the price comes from chain data', async () => {
  assert.ok(flows.every(f => f.via === 'mixnet' && f.purpose && f.endpoints.length));
  assert.equal(await createBnb(chain({ eth_call: `0x${W(61234000000n)}` })).bnbPrice(), 612.34);
});

test('a refusal after a lost answer still counts as maybe sent', async () => {
  const { createRouter } = await import('../src/router.js'); let sent = 0;
  const fetch = async (url, init) => { const { id, method } = JSON.parse(init.body); if (method === 'eth_sendRawTransaction') { if (!sent++) throw new Error('timed out'); return Response.json({ id, error: { code: -32000, message: 'txpool is full' } }); } return Response.json({ id, result: method === 'eth_chainId' ? '0x61' : null }); };
  const router = createRouter({ flows, race: 1, openTunnel: async () => ({ fetch, close() {} }) }); await router.start();
  await assert.rejects(createBnb(router).send({ raw: '0x01', hash }), e => e instanceof RpcError && e.maybeSent === true);
});

test('a node cannot talk the wallet into a huge fee', async () => {
  await assert.rejects(createBnb(chain({ eth_gasPrice: '0x24e160300000' })).prepareTransfer({ from: me, to: you, value: 1n }), /fee of .* more than the limit of 0\.002/);
  await assert.rejects(createBnb(chain({ eth_estimateGas: '0x989680' })).prepareTransfer({ from: me, to: you, value: 1n }), /more than the limit of 500000/);
});
