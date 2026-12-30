// The Worker itself: what the adapter builds answers the requests, and `scheduled` runs once an hour (`triggers` in
// `wrangler.jsonc`). It is outside `src` because the types of the build's output cannot be checked.
import site from './.svelte-kit/cloudflare/_worker.js';

import { scheduled } from './src/lib/server/scheduled.ts';

export default { fetch: site.fetch, scheduled };
