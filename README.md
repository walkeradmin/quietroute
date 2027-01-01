# quietroute

Fail-closed [Nym mixnet](https://nym.com) routing for BNB Chain apps that have no network permission of their own.

Live on BNB testnet: https://quietroute.pages.dev · [88-second demo](https://quietroute.pages.dev/demo.mp4)

The app cannot open a connection. Only an isolated tunnel can. A request either goes through the mixnet or fails.

## Routing core

```js
import { createRouter } from './src/router.js';

const router = createRouter({
  flows: [{ id: 'chain', purpose: 'Read the chain', via: 'mixnet', endpoints: ['https://bsc-testnet.drpc.org'] }],
  openTunnel, // () => Promise<{ fetch, close, exit }>, a new tunnel on every call
  probe,      // (fetch) => Promise<exit label>, decides whether a new tunnel works
});
await router.start();
await router.rpc('chain', 'eth_blockNumber');
```

- Every outbound flow is registered with its purpose and destinations. Anything else throws `BlockedError` before a request is made.
- A mixnet flow never falls back to a direct request. Timeouts, dead exits and a closed tunnel throw `MixnetError`.
- A clearnet flow must state its reason, and the reason appears in the report.
- Several tunnels are opened at once. The first that passes the probe is kept and the rest are closed.
- Requests in one tunnel run one at a time. Two failures in a row move the app to a new tunnel, once per call.
- `rpc` tries the next node when one is down or rate-limits the shared exit. An error the node returns for your call is thrown as `RpcError`.
- `request` behaves like `fetch`: an HTTP error status is returned, not thrown. Redirects are refused.
- `router.log` holds one line per attempt. `src/report.js` turns it into a Nym Routing Report, which fails if any part is missing.

## Limits

- The browser policy lets the tunnel frame open a WebSocket to any host, because Nym gateways are only known at run time. A page can also always navigate away. The wallet page does neither.
- The tunnel itself contacts the Nym API and an entry gateway directly. They see your IP address, not your destinations.
- The mixnet hides where requests come from. It does not hide the addresses you look up from the node you ask, or your activity on chain.
- A request that timed out may still reach its destination.

Run the tests with `npm test`. They need no network.

## For AI agents

An MCP server over stdio. The agent process has no network permission at all: Node itself refuses fetch, TCP, UDP and DNS. Needs Node 25 or newer.

```sh
npm ci --ignore-scripts && (cd agent && npm ci --ignore-scripts)
```

```json
{ "mcpServers": { "quietroute": { "command": "node", "args": ["/path/to/quietroute/agent/main.js"], "env": { "QUIETROUTE_KEY": "0x…" } } } }
```

Use a key that only holds test coins. Without `QUIETROUTE_KEY` each run starts a new empty wallet. `QUIETROUTE_PER_TRANSFER` and `QUIETROUTE_TOTAL` change the limits (test USDT, 1 and 5 by default).

Three kinds of process:

| Process | Network | Key |
| --- | --- | --- |
| Agent (`agent/server.js`) | none, enforced by `node --permission` | never sees it |
| Parent (`agent/launch.js`) | makes no requests itself | signs |
| Tunnel (`agent/nym-worker.js`), one per Nym tunnel | open, it has to reach Nym | never sees it |

The first request waits for a tunnel: 39 to 63 seconds in four runs. Later requests took a few seconds. The Nym packages are pinned, but they are published without provenance, so nobody can confirm that their WebAssembly matches the public source.

To use your own tunnel, call `launch({ openTunnel, account: { address, sign } })`, where `openTunnel()` resolves to `{ fetch, close, exit? }`.

The parent does not trust the child:

- It signs only test USDT transfers on BNB testnet, with a fee cap, a cap per transfer and a cap for the whole run. It rebuilds the transaction from the checked values.
- It writes the hash of every signed transfer to stderr before the child gets the signature, so a crash leaves a record.
- Mainnet nodes receive nothing but price reads. Only the content type header is forwarded. Redirects are refused.
- Tunnels, parallel requests, reply size and time are bounded.

What it does not cover: the parent has normal network access and does not check that a custom `openTunnel` really is a mixnet. A hostile child can still stop the parent, send signals to your other processes and write one trace file in the temp folder. Code that runs in the parent, `@noble` included, can reach the key.

| Tool | Does |
| --- | --- |
| `wallet_address` | The wallet address |
| `get_balances` | Test BNB and test USDT |
| `get_token` | Name, symbol, decimals and balance of a token |
| `get_bnb_price` | BNB price in USD from the on-chain feed |
| `send_test_usdt` | `to`, `amount` (string), optional `wait` |
| `routing_status` | Exit IP, route per kind of traffic, successes and failures |

Limits:

- BNB testnet. The only thing that can be sent is test USDT.
- One transfer at a time, with a cap per transfer and for the whole run. The count lives in memory, so restarting the server resets it.
- If a transfer may have left, the reply says so (or, after a crash, stderr has the hash), gives the hash and keeps the amount counted. No second transfer is ever made. While waiting for confirmation the same signed transaction is broadcast again every 12 seconds or so, because the sponsor sometimes accepts one and drops it: same hash, so it counts once. A transfer that fails on chain stays counted too.
- Token names and symbols are cut to 32 characters and stripped of control characters. They are still unverified text written by whoever made the token.
- A tool that fails returns `isError: true` with one line of text.

Build the web wallet in a container: `cd web && npm ci --ignore-scripts && ORIGIN=https://your.host node build.mjs`. The host must apply `site/_headers`: without those headers the tunnel page can be opened outside its sandbox.
