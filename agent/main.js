#!/usr/bin/env node
// MCP server over stdio for a BNB testnet wallet that reaches the chain only through the Nym mixnet.
import { launch } from './launch.js';
import { openTunnel } from './nym.js';
import { addressOf, newKey, signTx } from '../src/sign.js';

const { QUIETROUTE_KEY, QUIETROUTE_PER_TRANSFER: perCall, QUIETROUTE_TOTAL: total } = process.env;
delete process.env.QUIETROUTE_KEY;
if (!QUIETROUTE_KEY) process.stderr.write('quietroute: no QUIETROUTE_KEY, using a new empty wallet for this run\n');
let address, key = QUIETROUTE_KEY || newKey();
try { address = addressOf(key); } catch { process.stderr.write('quietroute: QUIETROUTE_KEY is not a valid key\n'); process.exit(1); }
process.stderr.write(`quietroute: BNB testnet wallet ${address}\n`);
const { done } = launch({ openTunnel, account: { address, sign: tx => signTx(tx, key) }, limits: { perCall, total } });
process.exit(await done ?? 1);
