import { MixnetError, RpcError } from './router.js';
import { isAddress } from './sign.js';

export const USDT = '0x337610d27c682E347C9cD60BD4b3b107C9d34dDd'; // official test USDT on BNB testnet
const PRICE_FEED = '0x0567F2323251f0Aab15c8dFb1967E4e8A7D42aeE'; // Chainlink BNB/USD on BNB Smart Chain mainnet
// The node suggests the fee, and a hostile node could suggest your whole balance.
export const MAX_GAS = 500000n, MAX_FEE = 2n * 10n ** 15n; // 0.002 BNB
const hex = n => `0x${BigInt(n).toString(16)}`;
const word = v => BigInt(v).toString(16).padStart(64, '0');
const must = a => { if (!isAddress(a)) throw new TypeError(`not a valid address: ${String(a).slice(0, 60)}`); return a; };

export function parseUnits(text, decimals = 18) {
  const m = /^(\d+)(?:\.(\d+))?$/.exec(String(text).trim());
  if (!m || (m[2] ?? '').length > decimals) throw new RangeError(`not a valid amount with up to ${decimals} decimals: ${String(text).slice(0, 60)}`);
  return BigInt(m[1] + (m[2] ?? '').padEnd(decimals, '0'));
}
export function formatUnits(n, decimals = 18) {
  const s = BigInt(n).toString().padStart(decimals + 1, '0'), cut = s.length - decimals, rest = s.slice(cut).replace(/0+$/, '');
  return s.slice(0, cut) + (rest && `.${rest}`);
}
function text(data) { // ABI string, or the bytes32 that old tokens use
  const b = Uint8Array.from(data.slice(2).match(/../g) ?? [], x => parseInt(x, 16));
  if (b.length === 32) return new TextDecoder().decode(b).replace(/\0+$/, '');
  const at = Number(BigInt(`0x${data.slice(2, 66)}`)), n = Number(BigInt(`0x${data.slice(2 + at * 2, 66 + at * 2) || 0}`));
  if (at + 32 + n > b.length) throw new Error('bad string in token reply');
  return new TextDecoder().decode(b.slice(at + 32, at + 32 + n));
}

export function createBnb(router, { chainId = 97 } = {}) {
  let checked;
  const check = () => checked ??= router.rpc('chain', 'eth_chainId').then(id => { if (Number(id) !== chainId) throw new Error(`wrong network: expected chain ${chainId}, got ${Number(id)}`); }).catch(e => { checked = undefined; throw e; });
  const ask = async (flow, method, params) => { await check(); return router.rpc(flow, method, params); };
  const call = async (flow, to, data) => { const r = await ask(flow, 'eth_call', [{ to: must(to), data }, 'latest']); if (r === '0x') throw new Error(`no token contract at ${to}`); return r; };
  const balance = async a => BigInt(await ask('balance', 'eth_getBalance', [must(a), 'latest']));
  const tokenBalance = async (token, owner) => BigInt(await call('token', token, `0x70a08231${word(must(owner))}`));
  const estimate = async tx => { const gas = BigInt(await ask('fees', 'eth_estimateGas', [tx])) * 6n / 5n; if (gas > MAX_GAS) throw new Error(`the node asks for ${gas} gas, more than the limit of ${MAX_GAS}`); return gas; };
  const nonce = async a => BigInt(await ask('fees', 'eth_getTransactionCount', [a, 'pending']));

  async function sponsor(tx) {
    const r = await ask('sponsor', 'pm_isSponsorable', [tx]);
    return { sponsorable: (r?.sponsorable ?? r?.Sponsorable) === true, name: String(r?.sponsorName ?? r?.SponsorPolicy ?? r?.sponsorPolicy ?? '') };
  }
  async function ownGas(from, value, gas) {
    const gasPrice = BigInt(await ask('fees', 'eth_gasPrice', [])), need = value + gas * gasPrice, have = await balance(from);
    if (gas * gasPrice > MAX_FEE) throw new Error(`the node asks for a fee of ${formatUnits(gas * gasPrice)} BNB, more than the limit of ${formatUnits(MAX_FEE)}`);
    if (have < need) throw new Error(`not enough BNB: this needs ${formatUnits(need)}, you have ${formatUnits(have)}, short by ${formatUnits(need - have)}`);
    return gasPrice;
  }

  return {
    check, balance, tokenBalance, sponsor,
    async tokenInfo(token) { return { symbol: text(await call('token', token, '0x95d89b41')), name: text(await call('token', token, '0x06fdde03')), decimals: Number(BigInt(await call('token', token, '0x313ce567'))) }; },
    async bnbPrice() { return Number(BigInt(await router.rpc('price', 'eth_call', [{ to: PRICE_FEED, data: '0x50d25bcd' }, 'latest']))) / 1e8; },
    async prepareTransfer({ from, to, value }) {
      must(from); must(to); value = BigInt(value);
      const have = await balance(from);
      if (have < value) throw new Error(`not enough BNB: this needs ${formatUnits(value)} plus the fee, you have ${formatUnits(have)}`);
      const gas = await estimate({ from, to, value: hex(value) }), gasPrice = await ownGas(from, value, gas);
      return { chainId, from, to, value, data: '0x', gas, gasPrice, nonce: await nonce(from), sponsored: false, sponsorName: '' };
    },
    async prepareTokenTransfer({ from, token, to, amount, decimals = 18 }) {
      must(from); must(to); amount = BigInt(amount);
      const have = await tokenBalance(token, from);
      if (have < amount) throw new Error(`not enough tokens: you have ${formatUnits(have, decimals)}, short by ${formatUnits(amount - have, decimals)}`);
      const tx = { from, to: token, value: '0x0', data: `0xa9059cbb${word(to)}${word(amount)}` }, gas = await estimate(tx);
      let paid = { sponsorable: false, name: '' };
      try { paid = await sponsor({ ...tx, gas: hex(gas) }); } catch (e) { if (!(e instanceof MixnetError || e instanceof RpcError)) throw e; /* no sponsor means a normal fee */ }
      return { chainId, from, to: token, value: 0n, data: tx.data, gas, gasPrice: paid.sponsorable ? 0n : await ownGas(from, 0n, gas), nonce: await nonce(from), sponsored: paid.sponsorable, sponsorName: paid.name };
    },
    // A zero-fee transaction is only ever mined through the sponsor, so it never goes to an ordinary node.
    async send({ raw, hash, sponsored = false }) {
      try {
        const got = await ask(sponsored ? 'sponsor' : 'send', 'eth_sendRawTransaction', [raw]);
        if (String(got).toLowerCase() !== hash.toLowerCase()) throw Object.assign(new Error('the node answered with a different transaction hash'), { unclear: true });
        return hash;
      } catch (e) {
        const known = e instanceof RpcError && /already known|known transaction|nonce too low/i.test(e.message);
        const unclear = known || e.unclear || e instanceof MixnetError;
        if (unclear && await ask('receipt', 'eth_getTransactionByHash', [hash]).catch(() => null)) return hash;
        if (unclear) e.maybeSent = true; // it may have left before the timeout: keep waiting for the receipt
        throw e;
      }
    },
    // The sponsor sometimes accepts a transaction and never passes it on. `resend` repeats the same signed bytes: same hash, so it can only count once.
    async waitReceipt(hash, { resend, resendEvery = 4, timeoutMs = 120000, pollMs = 3000, now = Date.now, sleep = ms => new Promise(r => setTimeout(r, ms)) } = {}) {
      for (let until = now() + timeoutMs, n = 1; ; n++) {
        const r = await ask('receipt', 'eth_getTransactionReceipt', [hash]).catch(e => { if (!(e instanceof MixnetError)) throw e; return null; });
        if (r?.status === '0x1') return r;
        if (r) throw new Error(`the transaction failed on chain: ${hash}`);
        if (now() >= until) throw new Error(`not confirmed yet, it may still go through: ${hash}`);
        await sleep(pollMs);
        if (resend && n % resendEvery === 0) await ask(resend.sponsored ? 'sponsor' : 'send', 'eth_sendRawTransaction', [resend.raw]).catch(() => {});
      }
    },
  };
}
