// openTunnel for the launcher: starts a tunnel process and hands back a fetch that goes through it.
import { spawn } from 'node:child_process';
import { tmpdir } from 'node:os';
import { fileURLToPath } from 'node:url';

const here = fileURLToPath(new URL('.', import.meta.url));

export async function openTunnel({ args = ['--permission', '--allow-net', `--allow-fs-read=${here}*`, '--no-experimental-sqlite', `${here}nym-worker.js`] } = {}) {
  // No environment and no terminal: the library logs to stdout, which belongs to the MCP client.
  const child = spawn(process.execPath, args, { stdio: ['ignore', 'ignore', 'ignore', 'ipc'], serialization: 'advanced', env: {}, cwd: tmpdir() });
  const waiting = new Map();
  let n = 0, over = false;
  const close = () => { if (over) return; over = true; child.kill('SIGKILL'); for (const w of waiting.values()) w.no(new Error('tunnel closed')); waiting.clear(); };
  child.on('error', close);
  child.on('exit', close);
  child.on('message', m => { const w = waiting.get(m?.id); waiting.delete(m?.id); if (w) 'error' in m ? w.no(new Error(m.error)) : w.ok(m); });
  const ask = m => new Promise((ok, no) => {
    if (over) return no(new Error('tunnel closed'));
    waiting.set(++n, { ok, no });
    child.send({ ...m, id: n }, e => { if (e) close(); });
  });
  try { await ask({ open: true }); } catch (e) { close(); throw e; }
  return {
    close,
    async fetch(url, { method = 'GET', headers = {}, body } = {}) {
      const r = await ask({ url, init: { method, headers, body, redirect: 'error' } });
      return new Response([101, 204, 205, 304].includes(r.status) ? null : r.body, { status: r.status, headers: r.headers });
    },
  };
}
