import test from 'node:test'; import assert from 'node:assert/strict';
import { buildReport, toMarkdown } from '../src/report.js';
const flows = ['chain', 'balance', 'send'].map(id => ({ id, purpose: `Do ${id}`, via: 'mixnet', endpoints: ['https://node.example:8545'] })).concat({ id: 'base', purpose: 'Baseline', via: 'clearnet', reason: 'latency | baseline', endpoints: ['https://node.example:8545'] });
const good = () => ({ flows, log: [...flows.map(f => ({ flow: f.id, via: f.via, ok: true })), { flow: 'chain', via: 'mixnet', ok: false }], tunnels: [{ ok: false }, { ok: true, ms: 8758 }], echo: { service: 'https://api.ipify.org', mixnet: '198.51.100.24', direct: '203.0.113.7' }, bypass: { mechanism: 'CSP', attempts: [{ host: 'node.example', blocked: true }], passed: true, limits: 'none known' }, latency: ['chain', 'balance', 'send'].map(flow => ({ flow, mixnet: [3000, 1000, 2000], direct: [100, 300] })), now: () => 0 });

test('a complete run passes', () => {
  const r = buildReport(good()), m = toMarkdown(r);
  assert.deepEqual([r.ok, r.problems, r.setupMs, r.tunnelsTried, r.echo.differ], [true, [], 8758, 2, true]);
  assert.deepEqual(r.flows[0], { id: 'chain', purpose: 'Do chain', hosts: ['node.example:8545'], route: 'mixnet', reason: '', ok: 1, failed: 1 });
  assert.deepEqual(r.latency[0], { flow: 'chain', mixnetMs: 2000, directMs: 200, runs: 2 });
  for (const s of ['nym-api', 'entry-gateway', 'latency \\| baseline', '198.51.100.24', 'every direct request was stopped', '8758 ms, 2 tunnels tried']) assert.ok(m.includes(s), s);
});
test('the direct address is never published', () => { const r = buildReport(good()); assert.ok(!(toMarkdown(r) + JSON.stringify(r)).includes('203.0.113.7')); });
test('every gap makes the report fail', () => {
  const cases = [
    [x => { x.echo.direct = x.echo.mixnet; }, /same IP/], [x => { x.echo.mixnet = undefined; }, /incomplete/], [x => { x.echo = undefined; }, /incomplete/],
    [x => { x.bypass.passed = false; }, /bypass/], [x => { x.latency.pop(); }, /three flows/], [x => { x.latency[0].direct = []; }, /three flows/],
    [x => { x.log[0].via = 'clearnet'; }, /chain did not take/], [x => { x.log.push({ flow: 'ghost', via: 'mixnet', ok: true }); }, /ghost was used/],
    [x => { x.flows = [...flows.slice(0, 3), { ...flows[3], reason: '' }]; }, /no reason/],
  ];
  for (const [change, why] of cases) { const x = good(); change(x); const r = buildReport(x); assert.equal(r.ok, false); assert.match(r.problems.join('; '), why); assert.match(toMarkdown(r), /FAIL/); }
});
