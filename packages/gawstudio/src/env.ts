import { defineEnvVars } from '@sveltejs/kit/env';

// Both live in Cloudflare only (`wrangler secret put …`, or `.dev.vars` locally, never committed). Each is optional
// here so that a build or a preview without them still starts: the admin answers 403 to everyone instead.
const optional = (value: string | undefined) => value || undefined;

export const variables = defineEnvVars({
  ACCESS_TEAM_DOMAIN: { schema: optional, description: "Cloudflare Access: the team's domain, <team>.cloudflareaccess.com." },
  ACCESS_AUD: { schema: optional, description: "Cloudflare Access: the audience (AUD) tag of the admin's application." },
});
