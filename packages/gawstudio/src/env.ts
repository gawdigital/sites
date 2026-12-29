import { defineEnvVars } from '@sveltejs/kit/env';

// The secrets live in Cloudflare only (`wrangler secret put …`, or `.dev.vars` locally, never committed). Each is
// optional here so that a build or a preview without them still starts: the admin answers 403 to everyone instead, and
// the contact form tells the visitor that nothing was sent.
const optional = (value: string | undefined) => value || undefined;

export const variables = defineEnvVars({
  PUBLIC_GAWSTUDIO_TURNSTILE_SITE_KEY: {
    public: true,
    static: true,
    // gawstudio.cz has no Turnstile widget yet, so this is Cloudflare's documented test key, which passes in the page
    // and at the endpoint only in a preview (`previews.vars` in wrangler.jsonc). When the widget exists, its site key goes here, as gawgroup's is in its `env.ts`: it
    // is public, printed in every page. The name is this site's own, so one build of the workspace cannot mix them up.
    schema: (value) => value || '1x00000000000000000000AA',
    description: 'Turnstile site key of the contact form (a build-time variable, not a secret).',
  },
  TURNSTILE_SECRET_KEY: { schema: optional, description: 'Turnstile secret key, verified server-side.' },
  SMTP_HOST: { schema: optional, description: 'SMTP server (port 587, STARTTLS).' },
  SMTP_USER: { schema: optional, description: 'SMTP login; also the sender address.' },
  SMTP_PASSWORD: { schema: optional, description: 'SMTP password.' },
  MAIL_TO: { schema: optional, description: 'Where contact form messages are delivered.' },
  ACCESS_TEAM_DOMAIN: { schema: optional, description: "Cloudflare Access: the team's domain, <team>.cloudflareaccess.com." },
  ACCESS_AUD: { schema: optional, description: "Cloudflare Access: the audience (AUD) tag of the admin's application." },
});
