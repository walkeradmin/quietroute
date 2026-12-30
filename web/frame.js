const limit = (work, ms, what) => { let t; return Promise.race([work, new Promise((_, no) => { t = setTimeout(() => no(new Error(`${what} timed out`)), ms); })]).finally(() => clearTimeout(t)); };

// Inside the frame: answer the page over a private channel.
export function serve({ open, fetch }) {
  let port;
  addEventListener('message', e => {
    if (e.source !== parent || port || !e.ports[0]) return;
    port = e.ports[0];
    port.onmessage = async ({ data: { id, open: options, url, init } }) => {
      try {
        if (options) { await open(options); return port.postMessage({ id }); }
        const r = await fetch(url, init); port.postMessage({ id, status: r.status, headers: [...r.headers], body: await r.text() });
      } catch (x) { port.postMessage({ id, error: String(x?.message ?? x).slice(0, 300) }); }
    };
    port.postMessage({ ready: true });
  });
  parent.postMessage('quietroute-frame', '*');
}

// In the page: one frame is one connection. A closed Nym tunnel cannot be reused, so a new route means a new frame.
export async function openFrame(src, options = {}) {
  const frame = document.createElement('iframe'), { port1, port2 } = new MessageChannel(), waiting = new Map(); let n = 0, hello;
  frame.sandbox = 'allow-scripts'; frame.hidden = true; frame.title = 'network tunnel'; frame.src = src;
  const close = () => { removeEventListener('message', hello); frame.remove(); port1.close(); for (const w of waiting.values()) w.no(new Error('connection closed')); waiting.clear(); };
  const call = m => new Promise((yes, no) => { const id = ++n; waiting.set(id, { yes, no }); port1.postMessage({ ...m, id }); });
  try {
    await limit(new Promise(yes => {
      hello = e => { if (e.source === frame.contentWindow && e.data === 'quietroute-frame') { removeEventListener('message', hello); frame.contentWindow.postMessage('port', '*', [port2]); } };
      addEventListener('message', hello);
      port1.onmessage = ({ data }) => { if (data.ready) return yes(); const w = waiting.get(data.id); waiting.delete(data.id); if (w) data.error ? w.no(new Error(data.error)) : w.yes(data); };
      document.body.append(frame);
    }), 20000, 'loading the tunnel');
    await limit(call({ open: options }), 35000, 'tunnel setup');
  } catch (e) { close(); throw e; }
  return { close, fetch: async (url, { method = 'GET', headers = {}, body, redirect } = {}) => { const r = await call({ url, init: { method, headers, body, redirect } }); return new Response([204, 205, 304].includes(r.status) ? null : r.body, { status: r.status, headers: r.headers }); } };
}
