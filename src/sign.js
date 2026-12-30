import { secp256k1 } from '@noble/curves/secp256k1.js';
import { keccak_256 } from '@noble/hashes/sha3.js';
import { bytesToHex, hexToBytes, concatBytes, utf8ToBytes } from '@noble/hashes/utils.js';

const bytes = hex => hexToBytes(hex.replace(/^0x/, ''));
const int = n => { const h = BigInt(n).toString(16); return n == 0 ? new Uint8Array() : hexToBytes(h.length % 2 ? `0${h}` : h); };
const size = (n, base) => n < 56 ? Uint8Array.of(base + n) : concatBytes(Uint8Array.of(base + 55 + int(n).length), int(n));
const rlp = v => Array.isArray(v) ? (b => concatBytes(size(b.length, 0xc0), b))(concatBytes(...v.map(rlp))) : v.length === 1 && v[0] < 0x80 ? v : concatBytes(size(v.length, 0x80), v);

export function checksum(address) {
  const a = address.slice(2).toLowerCase(), h = bytesToHex(keccak_256(utf8ToBytes(a)));
  return `0x${[...a].map((c, i) => parseInt(h[i], 16) > 7 ? c.toUpperCase() : c).join('')}`;
}
// Mixed-case addresses carry a checksum. A wrong one means a typo.
export function isAddress(text) { return /^0x[0-9a-fA-F]{40}$/.test(text) && (/^0x([0-9a-f]+|[0-9A-F]+)$/.test(text) || checksum(text) === text); }
export const newKey = () => `0x${bytesToHex(secp256k1.utils.randomSecretKey())}`;
export const addressOf = key => checksum(`0x${bytesToHex(keccak_256(secp256k1.getPublicKey(bytes(key), false).slice(1)).slice(-20))}`);

export function signTx({ chainId, nonce, gasPrice, gas, to, value, data = '0x' }, key) {
  const body = [int(nonce), int(gasPrice), int(gas), bytes(to), int(value), bytes(data)];
  const sig = secp256k1.sign(keccak_256(rlp([...body, int(chainId), int(0), int(0)])), bytes(key), { prehash: false, format: 'recovered' });
  const num = b => int(BigInt(`0x${bytesToHex(b)}`));
  const raw = rlp([...body, int(BigInt(chainId) * 2n + 35n + BigInt(sig[0])), num(sig.slice(1, 33)), num(sig.slice(33))]);
  return { raw: `0x${bytesToHex(raw)}`, hash: `0x${bytesToHex(keccak_256(raw))}` };
}
