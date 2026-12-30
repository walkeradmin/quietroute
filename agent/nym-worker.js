// One process is one Nym tunnel: a closed tunnel cannot be opened again in the same process. It sees requests, never the key.
import { setupMixTunnel, mixFetch } from '@nymproject/mix-fetch';

const MAX_REPLY = 1 << 20;
process.on('disconnect', () => process.exit(0)); // Nym leaves timers running for hours
process.on('message', async ({ id, open, url, init }) => {
  let reply;
  try {
    if (open) { await setupMixTunnel(); reply = { id }; }
    else {
      const r = await mixFetch(url, init), body = await r.text();
      if (body.length > MAX_REPLY) throw new Error('the reply is too large');
      reply = { id, status: r.status, headers: [...r.headers], body };
    }
  } catch (e) { reply = { id, error: String(e?.message ?? e).split('\n')[0].slice(0, 200) }; }
  if (process.connected) process.send(reply);
});
