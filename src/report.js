// Builds the four-part Nym Routing Report from what actually happened. Anything missing or inconsistent makes it fail.
const median = a => { const s = [...a].sort((x, y) => x - y), m = s.length >> 1; return s.length ? Math.round(s.length % 2 ? s[m] : (s[m - 1] + s[m]) / 2) : null; };
const TUNNEL = [
  { id: 'nym-api', purpose: 'Network topology and exit discovery', hosts: ['validator.nymtech.net'], route: 'clearnet', reason: 'The tunnel itself: the client needs the node list before it can send a packet into the mixnet.' },
  { id: 'entry-gateway', purpose: 'Carries the mixnet packets', hosts: ['the chosen Nym entry gateway (wss)'], route: 'clearnet', reason: 'The tunnel itself: the gateway sees your IP address but not where your requests go.' },
];

export function buildReport({ flows, log, tunnels = [], echo = {}, bypass = {}, latency = [], now = Date.now }) {
  const problems = [], known = new Map(flows.map(f => [f.id, f]));
  const rows = flows.map(f => {
    const seen = log.filter(l => l.flow === f.id);
    return { id: f.id, purpose: f.purpose, hosts: f.endpoints.map(u => new URL(u).host), route: f.via, reason: f.reason ?? '', ok: seen.filter(l => l.ok).length, failed: seen.filter(l => !l.ok).length };
  });
  for (const f of flows) if (f.via === 'clearnet' && !f.reason?.trim()) problems.push(`clearnet flow ${f.id} has no reason`);
  for (const id of new Set(log.filter(l => !known.has(l.flow)).map(l => l.flow))) problems.push(`flow ${id} was used but is not registered`);
  for (const id of new Set(log.filter(l => known.has(l.flow) && known.get(l.flow).via !== l.via).map(l => l.flow))) problems.push(`flow ${id} did not take its registered route`);
  if (!echo.mixnet || !echo.direct) problems.push('the source IP check is incomplete');
  else if (echo.mixnet === echo.direct) problems.push('the echo service saw the same IP address on both paths');
  if (!bypass.passed) problems.push('the bypass check did not pass');
  const timed = latency.map(l => ({ flow: l.flow, mixnetMs: median(l.mixnet ?? []), directMs: median(l.direct ?? []), runs: Math.min(l.mixnet?.length ?? 0, l.direct?.length ?? 0) }));
  if (timed.filter(l => l.runs > 0).length < 3) problems.push('fewer than three flows were timed on both paths');
  const up = tunnels.filter(t => t.ok);
  return { ok: !problems.length, problems, at: new Date(now()).toISOString(), setupMs: up.length ? up.at(-1).ms : null, tunnelsTried: tunnels.length, flows: [...rows, ...TUNNEL], echo: { service: echo.service, mixnet: echo.mixnet ?? null, differ: !!echo.mixnet && !!echo.direct && echo.mixnet !== echo.direct }, bypass, latency: timed };
}

const cell = v => String(v ?? '').replace(/\|/g, '\\|').replace(/\s+/g, ' ');
const table = (head, rows) => [head, head.map(() => '---'), ...rows].map(r => `| ${r.map(cell).join(' | ')} |`).join('\n');
const verdict = (ok, why) => `Result: ${ok ? 'PASS' : 'FAIL'}, ${why}`;

// The direct address belongs to a real person, so the report only says whether it differed.
export const toMarkdown = r => `# Routing Report

${r.ok ? 'PASS' : `FAIL: ${r.problems.join('; ')}`}. Generated ${r.at}. Tunnel ready after ${r.setupMs ?? 'n/a'} ms, ${r.tunnelsTried} tunnel${r.tunnelsTried === 1 ? '' : 's'} tried.

## 1. Outbound flows

${table(['Flow', 'Purpose', 'Destination', 'Route', 'OK', 'Failed', 'Reason for clearnet'], r.flows.map(f => [f.id, f.purpose, f.hosts.join(', '), f.route, f.ok ?? '-', f.failed ?? '-', f.reason]))}

## 2. Source IP seen by ${r.echo.service ?? 'an echo service'}

${table(['Path', 'IP'], [['Mixnet', r.echo.mixnet ?? 'none'], ['Direct', 'hidden on purpose']])}

${verdict(r.echo.differ, r.echo.differ ? 'the two addresses differ' : 'no proof that the addresses differ')}

## 3. Bypass check

Mechanism: ${r.bypass.mechanism ?? 'none'}

${table(['Direct request tried', 'Outcome'], (r.bypass.attempts ?? []).map(a => [a.host, a.blocked ? 'blocked' : 'NOT blocked']))}

${verdict(!!r.bypass.passed, r.bypass.passed ? 'every direct request was stopped' : 'a direct request got through or the check did not run')}
Limits: ${r.bypass.limits ?? 'not stated'}

## 4. Latency (median)

${table(['Flow', 'Mixnet ms', 'Direct ms', 'Runs'], r.latency.map(l => [l.flow, l.mixnetMs ?? '-', l.directMs ?? '-', l.runs]))}
`;
