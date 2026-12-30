// Runs in a sandboxed frame with its own opaque origin: it carries requests, but cannot read the wallet page, its storage or its keys.
import { setupMixTunnel, mixFetch } from '@nymproject/mix-fetch';
import memoryDb from './memory-db.txt';
import { serve } from './frame.js';
const NativeBlob = Blob; // browser storage is denied here, so prepend the in-memory store to the worker that Nym starts
globalThis.Blob = class extends NativeBlob { constructor(parts, o) { super(o?.type === 'application/javascript' ? [memoryDb, '\n', ...parts] : parts, o); } };
serve({ open: o => setupMixTunnel(o), fetch: mixFetch });
