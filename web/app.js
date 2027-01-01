import { createRouter, MixnetError } from '../src/router.js';
import { createBnb, USDT, parseUnits, formatUnits } from '../src/bnb.js';
import { newKey, addressOf, signTx, isAddress } from '../src/sign.js';
import { flows, ECHO } from '../src/flows.js';
import { buildReport, toMarkdown } from '../src/report.js';
import { openFrame } from './frame.js';
import { createMap } from './map.js';
import { DEMO_KEY } from './demo.js';

const $ = id => document.getElementById(id);
const el = (tag, props = {}, ...kids) => { const n = Object.assign(document.createElement(tag), props); n.append(...kids); return n; };
const seconds = ms => `${(ms / 1000).toFixed(1)} s`;
const LABEL = { chain: 'Network check', balance: 'BNB balance', token: 'Token balance', fees: 'Fee and nonce', sponsor: 'Gas sponsor', send: 'Send transaction', receipt: 'Confirmation', price: 'BNB price', echo: 'Outside IP address', baseline: 'Direct comparison' };
const NODE = flows[0].endpoints[0], SPONSOR = flows.find(f => f.id === 'sponsor').endpoints[0];
const BASELINE = { id: 'baseline', purpose: 'Direct requests to compare with', via: 'clearnet', reason: 'Needed for the source IP and latency comparison. Runs only when you start the report, in a separate frame.', endpoints: [ECHO, NODE, SPONSOR] };

// ---- routing
const map = createMap($('map')); let opening, inFlight = 0, direct; const rows = new Map();
const router = createRouter({
  flows: [...flows, BASELINE], race: 3, maxTunnels: 9, timeoutMs: 15000,
  openTunnel: () => openFrame('tunnel.html'),
  probe: async f => { const ip = (await (await f(ECHO)).text()).trim(); if (!/^[0-9a-f.:]{7,45}$/i.test(ip)) throw new Error('bad echo reply'); return ip; },
  clearFetch: async (url, init) => (await (direct ??= openFrame('baseline.html'))).fetch(url, init),
  onEvent(e) {
    if (e.type === 'connecting') connecting();
    if (e.type === 'connected') { clearInterval(opening); map.progress(1); show('connected', `Connected. The outside sees ${e.exit}, not you.`); }
    if (e.type === 'request') { inFlight++; if (e.entry.via === 'mixnet') map.busy(true); addRow(e.entry); }
    if (e.type === 'response') { inFlight--; if (!inFlight) map.busy(false); endRow(e.entry); }
  },
});
const bnb = createBnb(router);

function show(state, message) { $('map').dataset.state = state; $('status').textContent = message; $('retry').hidden = state !== 'failed'; }
function connecting() {
  const began = performance.now(); clearInterval(opening); let shown = -1;
  const tick = () => { const s = Math.floor((performance.now() - began) / 1000); if (s === shown) return; shown = s; map.progress(.92 * (1 - Math.exp(-s / 9))); show('connecting', s < 45 ? `Opening three routes, keeping the first that answers. ${s} s` : `Still looking for a working exit. ${s} s`); };
  tick(); opening = setInterval(tick, 250);
}

// ---- request list
function addRow(entry) {
  $('log').querySelector('.empty')?.remove();
  const li = el('li', { className: 'busy new' }, el('b', { textContent: LABEL[entry.flow] ?? entry.flow }), el('time', { textContent: 'sending' }), el('small', { textContent: entry.via === 'mixnet' ? entry.host : `${entry.host}, direct` }));
  $('log').prepend(li); while ($('log').children.length > 7) $('log').lastChild.remove(); rows.set(entry, li);
}
function endRow(entry) {
  const li = rows.get(entry); rows.delete(entry); if (li) { li.className = entry.ok ? 'good' : 'bad'; li.children[1].textContent = entry.ok ? seconds(entry.ms) : 'no answer'; }
  const mix = router.log.filter(l => l.via === 'mixnet').length, clear = router.log.length - mix;
  $('tally').textContent = `${mix} through the mixnet, ${clear} direct`;
}

// ---- wallet
let key = localStorage.getItem('quietroute.testnet-key') ?? newKey(), me = addressOf(key), price, busy = false; localStorage.setItem('quietroute.testnet-key', key);
const fill = (id, text) => { $(id).textContent = text; $(id).classList.remove('wait'); };
const short = (n, d) => { const [a, b = ''] = formatUnits(n).split('.'); return d ? `${BigInt(a).toLocaleString('en')}.${b.slice(0, d).padEnd(2, '0')}` : a; };
function useKey(k) { key = k; me = addressOf(k); $('address').textContent = me; for (const id of ['usdt', 'bnb']) $(id).classList.add('wait'); }
useKey(key);

async function refresh() {
  const [owner, usdt] = [me, await bnb.tokenBalance(USDT, me)]; if (owner !== me) return; fill('usdt', short(usdt, 2));
  if (!usdt && !busy) step('step', 'This wallet has no test USDT yet.');
  const own = await bnb.balance(owner); if (owner !== me) return; fill('bnb', short(own, 4));
}
const step = (id, text, tone = '') => { $(id).className = `step ${tone}`; $(id).textContent = text; };
const explain = e => e instanceof MixnetError ? 'The mixnet did not answer in time. Nothing was sent directly. Try again.' : e.message[0].toUpperCase() + e.message.slice(1) + (/[.!?]$/.test(e.message) ? '' : '.');

async function connect() {
  for (const id of ['go', 'report']) $(id).disabled = true;
  try { await router.start(); for (const id of ['go', 'report']) $(id).disabled = false; } catch { clearInterval(opening); show('failed', 'No working route right now. The page stayed offline.'); return; }
  try {
    await refresh(); if (!busy) await router.rpc('sponsor', 'eth_chainId'); // warm up, so the first transfer is quicker
    if (!busy && !price && (price = await bnb.bnbPrice().catch(() => 0))) $('price').textContent = `, 1 BNB is $${price.toFixed(2)}`;
  } catch (e) { if (!busy) step('step', explain(e), 'bad'); }
}

$('send').addEventListener('submit', async event => {
  event.preventDefault(); if (busy) return;
  const to = $('to').value.trim(), say = (t, tone) => step('step', t, tone); let amount;
  if (!isAddress(to)) return say('That is not a valid address. Check it for typos.', 'bad');
  try { amount = parseUnits($('amount').value); if (!amount) throw 0; } catch { return say('Enter an amount like 0.1.', 'bad'); }
  busy = true; $('go').disabled = true; const began = performance.now(), from = me, signer = key;
  try {
    say('Asking the sponsor to pay the fee');
    const tx = await bnb.prepareTokenTransfer({ from, token: USDT, to, amount }), signed = signTx(tx, signer);
    say('Signed on this page. Sending through the mixnet');
    try { await bnb.send({ ...signed, sponsored: tx.sponsored }); } catch (e) { if (!e.maybeSent) throw e; }
    say('Sent. Waiting for the block');
    const receipt = await bnb.waitReceipt(signed.hash, { resend: { raw: signed.raw, sponsored: tx.sponsored } });
    say(`Confirmed in block ${Number(receipt.blockNumber).toLocaleString('en')} after ${seconds(performance.now() - began)}. ${tx.sponsored ? `${tx.sponsorName || 'The sponsor'} paid the fee.` : ''}`, 'good');
    $('step').append(el('br'), el('span', { className: 'hash', textContent: signed.hash }));
    refresh().catch(() => {});
  } catch (e) { say(explain(e), 'bad'); } finally { busy = false; $('go').disabled = false; }
});
$('self').addEventListener('click', () => { $('to').value = me; });
$('copy').addEventListener('click', async () => { await navigator.clipboard.writeText(me); $('copy').textContent = 'Copied'; setTimeout(() => { $('copy').textContent = 'Copy'; }, 1500); });
$('retry').addEventListener('click', connect);
if (DEMO_KEY) { $('swap').hidden = false; $('swap').addEventListener('click', () => { useKey(DEMO_KEY); $('to').value = me; $('swap').hidden = true; step('step', ''); refresh().catch(e => step('step', explain(e), 'bad')); }); }

// ---- routing report
// Tries six ways to contact a BNB node directly. The page policy must stop every one.
async function tryBypass() {
  const host = new URL(NODE).host, blocked = new Set(); let now;
  const seen = e => { if (e.blockedURI.includes(host.split(':')[0])) blocked.add(now); }; addEventListener('securitypolicyviolation', seen);
  const ways = { 'fetch': () => fetch(NODE).catch(() => {}), 'XMLHttpRequest': () => { const x = new XMLHttpRequest(); x.open('GET', NODE); x.send(); }, 'WebSocket': () => new WebSocket(`wss://${host}`), 'EventSource': () => { const e = new EventSource(NODE); setTimeout(() => e.close(), 50); }, 'sendBeacon': () => navigator.sendBeacon(NODE), 'image': () => { new Image().src = `${NODE}/x.png`; } };
  const attempts = [], frames = [];
  for (const [name, go] of Object.entries(ways)) { now = name; try { await go(); } catch { /* refused */ } await new Promise(r => setTimeout(r, 60)); attempts.push({ host: `${name} to ${host}`, blocked: blocked.has(name) }); }
  // A same-origin window without a policy could make requests for this page. Each of these must stay out of reach.
  const reach = w => { try { return !!w && w.location.href !== 'about:blank' && typeof w.fetch === 'function'; } catch { return false; } };
  for (const [name, src] of [['a frame of the stylesheet', 'style.css'], ['a frame of a missing page', 'no-such-page'], ['the tunnel page without its sandbox', 'tunnel.html']]) {
    const f = el('iframe', { src, hidden: true }); frames.push(f); document.body.append(f); await new Promise(r => { f.onload = r; setTimeout(r, 2500); });
    attempts.push({ host: name, blocked: !reach(f.contentWindow) });
  }
  let popup = null; try { popup = window.open('style.css'); } catch { /* Firefox throws when the sandbox forbids it */ } attempts.push({ host: 'a new window', blocked: !popup }); popup?.close();
  for (const f of frames) f.remove();
  removeEventListener('securitypolicyviolation', seen);
  return { mechanism: "Content Security Policy with connect-src 'none' on the wallet page. The page may only frame the tunnel and the comparison, both forced into a sandbox by response headers. The tunnel frame may contact the Nym API and open secure WebSockets.", attempts, passed: attempts.every(a => a.blocked), limits: 'A page can always navigate away, and an address can carry data. The policy also does not cover WebRTC. This page does neither. The tunnel frame may open a WebSocket to any host, because Nym gateways are only known at run time.' };
}
const body = (method, params = []) => ({ method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ jsonrpc: '2.0', id: 1, method, params }) });
$('report').addEventListener('click', async () => {
  const say = (t, tone) => step('report-step', t, tone), RUNS = 3; $('report').disabled = true; $('result').hidden = true;
  const timed = [['chain', NODE, 'eth_chainId'], ['balance', NODE, 'eth_getBalance', [USDT, 'latest']] /* a public contract: the direct request must not tie your address to your IP */, ['fees', NODE, 'eth_gasPrice'], ['sponsor', SPONSOR, 'eth_chainId']];
  const time = async go => { const t = performance.now(); await go(); return performance.now() - t; };
  try {
    say('Trying to get around the mixnet'); const bypass = await tryBypass();
    say('Asking an echo service for the address it sees');
    const ip = async id => (await (await router.request(id, ECHO)).text()).trim(), echo = { service: ECHO, mixnet: await ip('echo'), direct: await ip('baseline') };
    const latency = [];
    for (const [flow, url, method, params] of timed) {
      say(`Timing: ${LABEL[flow].toLowerCase()}`); const row = { flow, mixnet: [], direct: [] }; latency.push(row);
      for (const [list, id] of [[row.mixnet, flow], [row.direct, 'baseline']]) {
        await router.request(id, url, body(method, params)); // first call opens the connection and is not counted
        for (let i = 0; i < RUNS; i++) list.push(await time(() => router.request(id, url, body(method, params))));
      }
    }
    render(buildReport({ flows: router.flows, log: router.log, tunnels: router.tunnels, echo, bypass, latency })); say('');
  } catch (e) { say(explain(e), 'bad'); } finally { $('report').disabled = false; }
});
function render(r) {
  const part = (title, ok, text, ...more) => el('div', { className: 'part' }, el('header', {}, el('h3', { textContent: title }), el('span', { className: `verdict ${ok ? '' : 'bad'}`, textContent: ok ? 'Pass' : 'Fail' })), el('p', { textContent: text }), ...more);
  const mix = r.flows.filter(f => f.route === 'mixnet'), stopped = r.bypass.attempts.filter(a => a.blocked).length, slowest = Math.max(...r.latency.map(l => l.mixnetMs));
  const bars = el('div', { className: 'bars' }, ...r.latency.flatMap(l => [el('span', { textContent: LABEL[l.flow] }), el('meter', { min: 0, max: slowest, value: l.mixnetMs }), el('span', { textContent: `${l.mixnetMs} ms, direct ${l.directMs} ms` })]));
  const save = el('button', { className: 'primary', textContent: 'Download the report' });
  save.addEventListener('click', () => { const a = el('a', { download: 'routing-report.md', href: URL.createObjectURL(new Blob([toMarkdown(r)], { type: 'text/markdown' })) }); a.click(); setTimeout(() => URL.revokeObjectURL(a.href), 1000); });
  const failing = w => r.problems.some(p => w.test(p));
  $('result').replaceChildren(
    part('Outbound flows', !failing(/flow .*(registered|reason)/), `${mix.length} wallet flows, all through the mixnet. Direct: the tunnel itself and this comparison.`),
    part('Source IP address', r.echo.differ, r.echo.differ ? `Through the mixnet the echo service saw ${r.echo.mixnet}. Directly it saw a different address.` : 'The two paths showed the same address.'),
    part('Bypass attempts', r.bypass.passed, `${stopped} of ${r.bypass.attempts.length} ways to connect directly were blocked.`),
    part('Latency', !failing(/three flows/), 'Median of three runs.', bars), save);
  $('result').hidden = false;
}
globalThis.quietroute = { router, toMarkdown, tryBypass }; // for inspection in the console
connect();
