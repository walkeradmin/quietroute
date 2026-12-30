import { build } from 'esbuild'; import fs from 'node:fs';
const out = 'site', origin = process.env.ORIGIN ?? 'http://localhost:8099';
fs.cpSync('public', out, { recursive: true });
for (const f of ['index.html', '_headers']) fs.writeFileSync(`${out}/${f}`, fs.readFileSync(`public/${f}`, 'utf8').replaceAll('__ORIGIN__', origin));
fs.writeFileSync('demo.js', `export const DEMO_KEY = ${JSON.stringify(process.env.DEMO_KEY ?? '')};\n`);
// The tunnel worker gets an in-memory IndexedDB, so nothing about the mixnet identity is written to disk.
const shim = await build({ stdin: { contents: "import 'fake-indexeddb/auto';", resolveDir: process.cwd() }, bundle: true, minify: true, format: 'iife', write: false });
fs.writeFileSync('memory-db.txt', shim.outputFiles[0].text);
await build({ entryPoints: ['app.js', 'tunnel.js', 'baseline.js'], bundle: true, minify: true, format: 'esm', target: 'es2022', outdir: out, logLevel: 'error', legalComments: 'linked' });
