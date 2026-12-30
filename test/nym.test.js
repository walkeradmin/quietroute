import test from 'node:test';
import assert from 'node:assert/strict';
import { openTunnel } from '../agent/nym.js';

const fake = body => ({ args: ['--permission', '-e', `process.on('disconnect', () => process.exit()); process.on('message', m => { ${body} });`] });

test('a tunnel is a separate process without this process\'s environment', async () => {
  process.env.SECRET_FOR_TEST = 'x';
  const t = await openTunnel(fake("process.send(m.open ? { id: m.id } : { id: m.id, status: 200, headers: [['x-env', String(process.env.SECRET_FOR_TEST)]], body: JSON.stringify(m.init) })"));
  const r = await t.fetch('https://a.example', { method: 'POST', body: 'b' });
  assert.equal(r.headers.get('x-env'), 'undefined');
  assert.deepEqual(await r.json(), { method: 'POST', headers: {}, body: 'b', redirect: 'error' });
  t.close();
  await assert.rejects(t.fetch('https://a.example'), /tunnel closed/);
});

test('a failed set-up, a crash and a close all end waiting requests', async () => {
  await assert.rejects(openTunnel(fake("process.send({ id: m.id, error: 'no topology' })")), /no topology/);
  const dies = await openTunnel(fake('if (m.open) process.send({ id: m.id }); else process.exit(1)'));
  await assert.rejects(dies.fetch('https://a.example'), /tunnel closed/);
  const hangs = await openTunnel(fake('if (m.open) process.send({ id: m.id })')), waiting = hangs.fetch('https://a.example');
  hangs.close();
  await assert.rejects(waiting, /tunnel closed/);
});
