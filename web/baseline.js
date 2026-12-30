// The only place that makes direct requests. It is loaded when you ask for a routing report, and its policy lists the hosts it may contact.
import { serve } from './frame.js';
serve({ open: async () => {}, fetch: (url, init) => fetch(url, { ...init, cache: 'no-store', credentials: 'omit', referrerPolicy: 'no-referrer' }) });
