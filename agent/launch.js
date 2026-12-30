// The parent is the tunnel process. It starts the agent as a child with no network permission; the child reaches the chain only by asking over IPC.
// The parent does not trust the child: it checks every destination, and every transaction before it is signed.
import { spawn } from 'node:child_process';
import { tmpdir } from 'node:os';
import { fileURLToPath } from 'node:url';
import { flows, ECHO } from '../src/flows.js';
import { USDT, MAX_GAS, MAX_FEE, parseUnits, formatUnits } from '../src/bnb.js';

const root = fileURLToPath(new URL('..', import.meta.url));
// Never --allow-net. node:sqlite is off because it can create files outside the permitted folders.
export const childFlags = ['--permission', `--allow-fs-read=${root}*`, '--no-experimental-sqlite'];
const origins = list => new Set(list.flatMap(f => f.endpoints.map(u => new URL(u).origin)));
const allowed = origins(flows), readOnly = origins(flows.filter(f => f.id === 'price')); // price nodes are on mainnet
const MAX_TUNNELS = 6, MAX_REQUESTS = 8, MAX_REPLY = 1 << 20;

const within = (promise, ms, what) => {
  let timer;
  return Promise.race([promise, new Promise((_, no) => { timer = setTimeout(() => no(new Error(`${what} timed out`)), ms); })]).finally(() => clearTimeout(timer));
};
const shut = t => { try { Promise.resolve(t?.close()).catch(() => {}); } catch { /* already gone */ } };

// Signs only test USDT transfers on BNB testnet, within the limits. The transaction is rebuilt from the checked values.
export function guardSigner({ sign, limits = {}, onSigned, timeoutMs = 60000 }) {
  const perCall = parseUnits(limits.perCall ?? 1), total = parseUnits(limits.total ?? 5), big = v => typeof v === 'bigint' && v >= 0n;
  let used = 0n;
  return async tx => {
    const call = /^0xa9059cbb0{24}([0-9a-f]{40})([0-9a-f]{64})$/.exec(typeof tx?.data === 'string' ? tx.data.toLowerCase() : '');
    if (tx?.chainId !== 97 || String(tx.to).toLowerCase() !== USDT.toLowerCase() || tx.value !== 0n || !call) throw new Error('refused: only test USDT transfers on BNB testnet are signed');
    const { nonce, gas, gasPrice } = tx, amount = BigInt(`0x${call[2]}`);
    if (!big(nonce) || !big(gas) || !big(gasPrice) || gas > MAX_GAS || gas * gasPrice > MAX_FEE) throw new Error('refused: the fee is over the limit');
    if (amount <= 0n || amount > perCall || amount > total - used) throw new Error('refused: the amount is over the limit');
    used += amount; // before the first await, and never given back: a signed transfer can be sent at any time
    let signed;
    try { signed = await within(sign({ chainId: 97, nonce, gas, gasPrice, to: USDT, value: 0n, data: call[0] }), timeoutMs, 'signing'); } catch { throw new Error('signing failed'); }
    const { raw, hash } = signed ?? {};
    if (!/^0x[0-9a-f]+$/i.test(raw) || !/^0x[0-9a-f]{64}$/i.test(hash)) throw new Error('signing failed');
    onSigned({ hash, to: `0x${call[1]}`, amount: formatUnits(amount) });
    return { raw, hash };
  };
}

async function readReply(r) {
  const parts = [];
  let size = 0;
  if (r.body) for await (const part of r.body) {
    if ((size += part.length) > MAX_REPLY) throw new Error('refused: the reply is too large');
    parts.push(part);
  }
  return new Uint8Array(Buffer.concat(parts));
}

// openTunnel() resolves to { fetch, close, exit? }. account is { address, sign }: sign stays in this process.
// onSigned runs before the child gets the signature, so a hash is on record even if everything stops right after.
export function launch({ openTunnel, account, limits, input = process.stdin, output = process.stdout, args = [fileURLToPath(import.meta.url), '--child'],
  onSigned = s => process.stderr.write(`quietroute: signed ${s.amount} test USDT to ${s.to}, hash ${s.hash}. If no reply follows, check this hash before sending again.\n`), requestMs = 60000, openMs = 44000, graceMs = 180000 }) {
  if (!process.allowedNodeEnvironmentFlags.has('--allow-net')) throw new Error('Node 25 or newer is required: older versions do not block network access');
  process.on('SIGUSR1', ignore); // otherwise the child could open this process's debugger port
  const child = spawn(process.execPath, [...childFlags, ...args], { stdio: ['pipe', 'pipe', 'inherit', 'ipc'], serialization: 'advanced', env: {}, cwd: tmpdir() }); // tracing can write a log file to the working directory
  const tunnels = new Map(), sign = guardSigner({ sign: tx => account.sign(tx), limits, onSigned });
  let next = 0, opening = 0, running = 0, over = false;

  const work = {
    async open() {
      if (tunnels.size + opening >= MAX_TUNNELS) throw new Error('refused: too many tunnels');
      opening++;
      let late = false;
      const opened = Promise.resolve(openTunnel()).then(t => { if (late || over) { shut(t); throw new Error('closed'); } return t; });
      try {
        const t = await within(opened, openMs, 'opening the tunnel');
        tunnels.set(++next, t);
        return { tunnel: next, exit: t.exit };
      } finally { late = true; opening--; }
    },
    close({ tunnel }) { shut(tunnels.get(tunnel)); tunnels.delete(tunnel); },
    async fetch({ tunnel, url, method = 'GET', headers, body }) {
      const to = new URL(url);
      if (!allowed.has(to.origin) || to.username || to.password) throw new Error(`refused: ${to.origin} is not a registered destination`);
      if (method !== 'GET' && method !== 'POST' || (body != null && typeof body !== 'string')) throw new Error('refused: unsupported request');
      if (readOnly.has(to.origin)) {
        const q = method === 'POST' && JSON.parse(body);
        if (q?.method !== 'eth_call') throw new Error('refused: this node is only for reading the price');
        body = JSON.stringify({ jsonrpc: '2.0', id: q.id, method: 'eth_call', params: q.params });
      }
      const t = tunnels.get(tunnel), type = new Headers(headers).get('content-type');
      if (!t) throw new Error('tunnel is not open');
      if (running >= MAX_REQUESTS) throw new Error('refused: too many requests at once');
      running++;
      const go = async () => {
        const r = await t.fetch(to.href, { method, headers: type ? { 'content-type': type } : {}, body: body ?? undefined, redirect: 'error' });
        if (r.redirected || (r.url && new URL(r.url).origin !== to.origin)) throw new Error('refused: the request was redirected');
        return { status: r.status, headers: [...(r.headers ?? [])], body: await readReply(r) };
      };
      try { return await within(go(), requestMs, 'the request'); }
      catch (e) { if (/timed out|too large/.test(e?.message)) work.close({ tunnel }); throw e; } // stops what is still running in it
      finally { running--; }
    },
    sign: ({ tx }) => sign(tx),
  };

  const send = m => { if (child.connected) child.send(m, () => {}); };
  child.on('message', async m => {
    try {
      if (!Object.hasOwn(work, m?.type)) throw new Error('unknown request');
      send({ id: m.id, value: await work[m.type](m) });
    } catch (e) { send({ id: m?.id, error: String(e?.message ?? e).split('\n')[0].slice(0, 160) }); }
  });
  send({ type: 'init', address: account.address, limits });

  let killer;
  const killIn = ms => { clearTimeout(killer); killer = setTimeout(() => child.kill('SIGKILL'), ms); };
  const leaving = () => { child.stdin.end(); killIn(graceMs); }; // the client is gone: let a transfer in progress finish
  const gone = () => { child.stdout.unpipe(output); child.stdout.resume(); leaving(); };
  child.stdin.on('error', () => {});
  child.stdout.on('error', () => {});
  child.on('disconnect', () => killIn(5000));
  input.on('end', leaving);
  output.on('error', gone);
  input.pipe(child.stdin);
  child.stdout.pipe(output, { end: false });

  const done = new Promise((ok, no) => {
    const end = () => {
      over = true; clearTimeout(killer); process.off('SIGUSR1', ignore);
      input.unpipe(child.stdin); input.off('end', leaving);
      for (const t of tunnels.values()) shut(t);
      tunnels.clear();
    };
    child.on('error', e => { end(); no(e); });
    child.on('close', code => { end(); ok(code); });
  });
  return { child, done };
}
function ignore() {}

async function runChild() {
  const [{ createRouter }, { createBnb }, { createServer, serve }] = await Promise.all([import('../src/router.js'), import('../src/bnb.js'), import('./server.js')]);
  const waiting = new Map();
  let next = 0, init;
  const ready = new Promise(ok => { init = ok; });
  process.on('message', m => {
    if (m.type === 'init') return init(m);
    const w = waiting.get(m.id); waiting.delete(m.id);
    if (w) 'error' in m ? w.no(new Error(m.error)) : w.ok(m.value);
  });
  const ask = (type, data) => new Promise((ok, no) => { waiting.set(++next, { ok, no }); process.send({ ...data, type, id: next }, e => { if (e) no(e); }); });

  const openTunnel = async () => {
    const { tunnel, exit } = await ask('open');
    return {
      exit,
      close: () => { ask('close', { tunnel }).catch(() => {}); },
      async fetch(url, { method, headers, body } = {}) {
        const r = await ask('fetch', { tunnel, url: String(url), method, headers, body });
        return new Response([101, 204, 205, 304].includes(r.status) ? null : r.body, { status: r.status, headers: r.headers });
      },
    };
  };
  const probe = async fetch => { const r = await fetch(ECHO); if (!r.ok) throw new Error(`HTTP ${r.status}`); return (await r.text()).trim().slice(0, 64); };

  const { address, limits } = await ready;
  const router = createRouter({ flows, openTunnel, probe, race: 3, maxTunnels: 9, timeoutMs: 15000 });
  const server = createServer({ bnb: createBnb(router), router, limits, account: { address, sign: tx => ask('sign', { tx }) } });
  await serve(server, process.stdin, process.stdout);
  router.close();
  process.disconnect();
}

if (process.argv[2] === '--child') await runChild();
