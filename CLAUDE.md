# sites

Bun workspace with the G.A.W. websites, one Cloudflare Worker each (SvelteKit 3, Svelte 5, adapter-cloudflare):
`packages/gawdigital` is gawdigital.cz, `packages/gawgroup` is gawgroup.cz, `packages/gawstudio` is gawstudio.cz (the
others' frame and visual concept, its own colours and two columns; its booking and order forms are only drawn so far, not deployed:
issue #29). `common/ui` holds the shared components,
themes and form spec, `common/i18n` the locale routing and `hreflang` helper, `common/contact` the contact endpoint,
`common/company` the company details and brand list. See `README.md` for the routes, the contact form and the owner steps.

## Commands

`bun install` · `bun run dev` · `bun run build` · `bun run check` · `bun run test` · `bunx --bun wrangler …` (from
the site's package). Bun only: no npm, pnpm or yarn files, no `package-lock.json`. Tools run with `bun --bun`
so Bun, not Node, executes them; `serve` (`wrangler dev`) needs Node, since it cannot run under Bun, and so does
`wrangler preview` (gawstudio's previews, in CI).

## Rules

- **No e-mail address of ours, and no SMTP address, anywhere on the site or in the repository.** Placeholders such as
  `name@example.com` are fine. One exception, the owner's: gawstudio's legal pages show the studio's e-mail address
  and its terms the phone number too, which the law asks for before a distance contract (`REACH` in `src/lib/site.ts`).
- **Secrets live only in Cloudflare**, on each site's Worker (`wrangler secret put`, or `wrangler versions secret put`
  while the latest version is an undeployed preview; `.dev.vars` locally, never committed): `TURNSTILE_SECRET_KEY`,
  `SMTP_HOST`, `SMTP_USER`, `SMTP_PASSWORD`, `MAIL_TO`; gawstudio also has `ACCESS_TEAM_DOMAIN`, `ACCESS_AUD`,
  `R2_ACCESS_KEY_ID`, `R2_SECRET_ACCESS_KEY`, `ICLOUD_USER` and `ICLOUD_APP_PASSWORD`, and its previews their own set
  of them.
- Each site's Turnstile widget lists its production domain only, so previews cannot send mail (they carry the
  production secrets). gawstudio's previews are the exception until the form has been tried: they have secrets and a
  recipient of their own ("Previews Base"), Turnstile's public test key, and Cloudflare Access in front. Do not add
  `workers.dev` or other test hostnames to a widget.
- Every change goes through a pull request; CI checks, tests and builds it and uploads a preview. `main` deploys
  both sites.
- Commit message prefix = the area: `gawdigital:`, `gawgroup:`, `gawstudio:`, `common:`, `ci:`, `docs:`.
- English for every committed artifact. All page copy lives in the translation files (`en` is the approved
  design copy; `de` and `cs` are AI-checked, awaiting a native speaker's review).
- Uppercase comes from CSS `text-transform:uppercase`, never typed into the copy (acronyms and names excepted).
- Pages are prerendered with `csr = false`; behaviour comes from small inline scripts and must work without
  JavaScript (Turnstile excepted). `/api/contact` is the only server route. Exceptions, in gawstudio only: `/mix/order`,
  `/mastering/order`, `/recording/book`, `/recording/tour`, `/offer` and `/admin` are rendered on request from D1 (still `csr = false`); its technicians,
  their capacity, their prices and the discounts are data, edited in `/admin`, never constants in the code. A
  prerendered page names no discount, and no page or HTML outside `/admin` shows a discount code.
- English paths in every locale: `/de/contact`, never `/de/kontakt`. English is unprefixed.
- Background hatch groups never sit on the page's centre line (the gap between two columns) one under another: one
  on it is fine, two in a row look like a column. Alternate them left and right (see `hatch.ts`, `hatch.test.ts`).
- `src/params.ts` is loaded by the runtime directly: it must not import anything that pulls in CSS.
- The language redirect is an inline script in the `<head>` of the English pages (`common/i18n/src/scripts`); the
  switch's choice is kept in localStorage `lang`, like the theme. No cookie, no Worker of our own, no language bar.
- The one cookie is gawstudio's `__Host-discounts`: the ids of the discounts a visitor has taken, nothing else.
