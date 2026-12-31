# sites

The websites of the G.A.W. brands, one Bun workspace. It holds **gawdigital.cz** and **gawgroup.cz**, each built with
SvelteKit and deployed to its own Cloudflare Worker, and **gawstudio.cz**, which is being built (issue #29).

| Path | What it is |
|------|------------|
| `packages/gawdigital` | The gawdigital.cz site (SvelteKit 3, Svelte 5, `@sveltejs/adapter-cloudflare`) |
| `packages/gawgroup` | The gawgroup.cz site, the same stack and conventions |
| `packages/gawstudio` | The gawstudio.cz site: the same stack, its own colours, artwork and layout; the pages, the order pages and the admin on D1, and server modules no route uses yet; not deployed |
| `common/company` | What every site says about the company: its registered details and the list of brands, as data |
| `common/contact` | The contact form's server side: reading and validating a post, Turnstile, the rate limit, SMTP delivery; a site adds its own fields and message |
| `common/ui` | Shared components (header, footer, mobile menu, language switch, hatch), the themes (the default one and the group's gold one, `styles/gawgroup.css`) and their inline scripts, and the form spec: the fields, pills, verification box and form cards with their styles and scripts, in each site's colours |
| `common/i18n` | Locale routing (English unprefixed, `/de` and `/cs` prefixed), `hreflang` alternates, the language redirect's inline scripts |

## Commands

Bun 1.4.4 is the runtime and package manager (`bun install` writes `bun.lock`, which is committed). The scripts
run Vite, svelte-check and Wrangler with `bun --bun`, so Bun executes them rather than the Node their bin files
name; the one exception is `serve`, because `wrangler dev` cannot forward requests to the Worker under Bun
(oven-sh/bun#39247) and runs on Node. In production the site runs on Cloudflare Workers, not on Bun or Node.

| Command | Purpose |
|---------|---------|
| `bun install` | Install the workspace |
| `bun run dev` | Develop gawdigital.cz with Vite |
| `bun run --filter gawdigital dev:https` | The same over HTTPS on the local network (self-signed certificate), e.g. to try it on a phone |
| `bun run dev:gawgroup` | Develop gawgroup.cz with Vite |
| `bun run dev:gawstudio` | Develop gawstudio.cz with Vite |
| `bun run build` | Build every site for Cloudflare (`packages/<site>/.svelte-kit/cloudflare`) |
| `bun run check` | Type-check (svelte-check) |
| `bun run test` | Unit tests (`bun test`: the contact form's validation, locale routing, the language redirect's scripts) |
| `bun run --filter gawdigital serve` | Serve the build locally with `wrangler dev` (bindings included; needs Node) |
| `bunx --bun wrangler …` | Any other Wrangler command, from the site's package |

## gawdigital.cz

Every page is prerendered and ships no client framework (`csr = false`); the small inline scripts only add the
language redirect, the theme switch, the mobile menu, copy buttons, the form's in-page submit and the desktop
layout's scale. Everything works without JavaScript except Turnstile.

The desktop layout is drawn 1440 px wide. Up to 768 px the phone layout shows; between that and 1440 px the desktop
frame is scaled to the window by a transform (`common/ui/src/scripts/fit-head.js`), and without JavaScript by a
ladder of `zoom` steps (`common/ui/src/fit.ts`). The gutters shrink faster than the content: 120 px on screen at
1440, 32 px at 769, linearly, and the 1200 px column is scaled to fill the rest (`fitScale` in `fit.ts`). The
transform is the one to rely on: WebKit keeps zoomed text at 9 px or more while the layout around it goes on
shrinking.

The background hatch is pinned per page and language in `packages/gawdigital/src/lib/hatch.ts` (gawgroup.cz: the
`HatchPills` in its pages). Groups never sit on the centre line (the gap between two columns) one under another, as a
column: alternate them left and right of it (`hatch.test.ts` checks the desktop pins).

| Route | Page |
|-------|------|
| `/` | Home |
| `/apps/midi-control` | MIDI Control for Fireface |
| `/apps/midi-control/support` | Its support page and FAQ |
| `/web` | Web: the open-source projects (sveltekit-i18n, the Curly Message Format) and the partner projects (Cesta.cz) |
| `/support` | Support (`/support?product=midi-control#contact` preselects the product) |
| `/contact` | Contact and company details |
| `/privacy` | Privacy policy |
| `/support/{sent,invalid,verification,rate,failed}`, `/contact/…` | The form's result pages, `noindex` |
| `/api/contact` | The contact form endpoint (`POST`, the only route not prerendered) |

Each page exists in English at the bare path and in German and Czech under `/de` and `/cs`, with the same English
path segments. Pages carry `<html lang>`, a canonical link and `hreflang` alternates with `x-default`; the CS · EN · DE
switch links to the same page in the other locale. Unknown paths get a translated 404.

### Language

An inline script decides the language in the browser, before the page renders (`common/i18n/src/scripts`):

- On an unprefixed (English) page, a language chosen with the CS · EN · DE switch wins: a click on the switch stores
  its locale in localStorage `lang`, like the theme. Without one, the first of `navigator.languages` (or
  `navigator.language`) whose primary subtag is English, German or Czech decides. German or Czech replaces the page
  with the same page under `/de` or `/cs`, query and hash kept; anything else stays English.
- Prefixed pages never redirect. Without JavaScript nothing redirects and the bare paths stay English; crawlers
  follow the `hreflang` alternates.

Permanent (301) redirects from the old paths, also under `/de` and `/cs`:
`/midi-control` → `/apps/midi-control`, `/midi-control/support` → `/apps/midi-control/support`,
`/midi-control/privacy` → `/privacy`.

### Translations

All copy lives in `packages/gawdigital/src/lib/translations`: the shared strings in `{en,de,cs}.json`, each page's in
its folder. English is the approved design copy. The German and Czech texts have been checked by AI; **a native speaker's review is
still pending**, the privacy policy most of all. Company data is not translated.

Copy is written in normal case: English and Czech in sentence case, German with its nouns capitalised. Uppercase
comes only from CSS (`text-transform:uppercase` on the headings, labels, tags, pills, buttons and menus), never from
the text itself; acronyms and names keep their own case (MIDI, RME, USB, FAQ, EQ, IČO, FireWire, TotalMix, Fireface,
G.A.W., macOS). A string that must not be uppercased in its place gets `text-transform:none` there.

### Contact form

The form posts to `/api/contact`, which validates the fields, applies the rate limit, verifies Turnstile and sends the
message by SMTP (worker-mailer, port 587, STARTTLS), falling back to Cloudflare's `send_email`
binding. A plain form post is answered with a 303 to the form's result page; the inline script asks for JSON and
stays on the page. The visitor's address is the Reply-To; From is the SMTP account.

**No address of ours appears in this repository or on the site**, the SMTP server's included. Every address and
credential is a Cloudflare secret:

| Name | Kind | Purpose |
|------|------|---------|
| `TURNSTILE_SECRET_KEY` | secret | Turnstile secret key; without it every submission fails verification |
| `SMTP_HOST` | secret | The SMTP server; without it only the `send_email` fallback is tried |
| `SMTP_USER` | secret | SMTP login, and the From address |
| `SMTP_PASSWORD` | secret | SMTP password; without it only the `send_email` fallback is tried |
| `MAIL_TO` | secret | Where messages are delivered |
| `PUBLIC_TURNSTILE_SITE_KEY` | build variable | Turnstile site key, inlined at build time (a GitHub repository variable in CI); defaults to Cloudflare's test key |
| `CONTACT_LIMITER` | binding | Workers Rate Limiting, 5 messages a minute per IP (`wrangler.jsonc`) |
| `SEND_EMAIL` | binding | `send_email`, the fallback sender (`wrangler.jsonc`) |

Set the secrets with `bunx --bun wrangler secret put <NAME>` in `packages/gawdigital`. For `wrangler dev`, put them in
`packages/gawdigital/.dev.vars` (ignored by git), for example with Cloudflare's always-passing Turnstile test secret
`1x0000000000000000000000000000000AA`.

### CI and deployment

gawdigital and gawgroup are checked, tested, built and deployed by the same two workflows; gawstudio is checked,
tested and built, and gets a preview, but is not deployed yet.

- **Pull requests** (`.github/workflows/ci.yml`): install, check, test, build, then upload a preview version of each
  site with `bun --bun wrangler versions upload --preview-alias pr-<number>`; a comment on the pull request (updated
  on every push) and the step summary name the URLs. gawstudio's is an isolated preview instead (`wrangler preview
  --name pr-<number>`), which has its own secrets and bindings, see its owner steps; that command alone runs on the
  runner's Node, because Cloudflare refuses what it uploads under Bun. The uploads of gawgroup and gawstudio may fail without failing the run (the row in
  the comment then says so).
- **`main`** (`.github/workflows/deploy.yml`): the same checks, then `bun run deploy` (`bun --bun wrangler deploy`)
  for gawdigital and after it for gawgroup, so a failure of the second leaves the first deployed.

In both, `node` on the runner's PATH is a link to Bun, so install scripts run on Bun too.
Both need the repository secrets `CLOUDFLARE_API_TOKEN` (Workers edit rights) and `CLOUDFLARE_ACCOUNT_ID`.

### Owner steps (gawdigital.cz)

1. Add `CLOUDFLARE_API_TOKEN` and `CLOUDFLARE_ACCOUNT_ID` to the GitHub repository secrets, and
   `PUBLIC_TURNSTILE_SITE_KEY` to its variables.
2. Create a Turnstile widget for the domain; put its secret in `TURNSTILE_SECRET_KEY`.
3. Put `SMTP_HOST`, `SMTP_USER`, `SMTP_PASSWORD` and `MAIL_TO` into the Worker's secrets.
4. For the `send_email` fallback: enable Email Routing on the sender's domain and verify the `MAIL_TO` address as a
   destination.
5. When the app is live, replace the `#app-store` placeholder links with its Mac App Store URL.
6. Have the German and Czech texts reviewed by a native speaker (so far they have had an AI check only).

## gawstudio.cz

The recording studio's site, planned in issue #29. So far it is the five pages of the design (home, recording, mix,
mastering, contact), each service's form page (`/recording/book`, `/mix/order`, `/mastering/order`), the request for a free tour (`/recording/tour`) and the terms and
the privacy policy (`/terms`, `/privacy`), in English,
German and Czech: no client framework, and no script but the small inline ones the other sites have, the
fields' indicator and the sound sample's player. All are prerendered but the two order
pages, the booking (`/recording/book`), the tour (`/recording/tour`), the offer (`/offer`) and the admin, which the Worker renders from its database. Booking, orders, payments and accounts come in the issue's later phases.

- **Design**: the other sites' frame, header, footer, phone menu, type sizes, buttons and spacing come from
  `common/ui`, so they are changed there for all three. `src/lib/styles/site.css` over it holds only what is the
  studio's: its colours, the two columns under a claim and the cards with a picture; `src/lib/styles/form.css` does
  the same over the shared form spec. The dark shape behind the content is drawn taller than a short page: the frame
  clips it, so the page ends with its footer and its grain (`src/lib/frame.test.ts`).
- **Copy**: `packages/gawstudio/src/lib/translations`. The design's body copy is placeholder text, so every
  description is provisional, in all three languages, until the owner approves it.
- **Technicians**: who mixes and masters, how much they get through in a week and what they charge are rows in the
  D1 database (binding `DB`), edited at `/admin` without a deploy. `/mix/order` and `/mastering/order` show them on
  the next request; when the database cannot be read they answer 503, never an old price. A price is typed without
  or with VAT (a switch in the form) and the form shows the other one; the typed one is kept, so a round price with
  VAT stays round. Every price is
  set twice, in crowns and in euros, and nothing converts one to the other; the recording prices are at
  `/admin/recording`, and `/recording/book` shows those of a block and of a whole day (an hour's price is only kept), and of the
  same two without our technician, the rental for producers, with the deposit it takes; one without a price is not offered. What the services are, the VAT rate and add-ons are still code
  (`src/lib/server/README.md`).
- **Free times** at `/recording/book` are what the studio's iCloud calendar, the confirmed sessions and the slots being
  paid for leave of a day's two blocks and of the whole day, from a day ahead to 90 days. Every entry in the calendar
  takes its time, a tentative one too, with half an hour around it (one of no length takes none); a time that only
  something unconfirmed takes is shown hatched. The page is up to a minute behind the calendar. When it cannot read it
  whole within six seconds, it says so and offers no time, and does not ask again for half a minute (ten minutes when
  the sign-in is refused). The previews read the test calendar, only because its name is what their variables give: the
  account has both.
- **Calendars that block bookings** are ticked at `/admin/calendars`: any other calendar of the same iCloud account,
  each for the services it is to block (recording with our technician, the rental without, tours, mixing, mastering);
  at most five. The studio's own calendar blocks everything and is not in the form. The web only reads them. Public
  holidays are not left out by themselves: a calendar with those days does it. Mixing and mastering can be ordered all
  the time; a working day that a calendar takes from 9 to 18 does not count into the five of the delivery, and the
  order page then says the later date. When the calendars cannot be read, the order page says nothing of a date.
- **Free tours** at `/recording/tour`: the visitor picks a free half hour between 9:00 and 18:00 and leaves a name and an
  e-mail address. The time is at once an unconfirmed event in the studio's calendar, without anything about the visitor,
  and `MAIL_TO` gets a mail with a link. The link opens a page that shows the request; only its buttons confirm or
  decline it, once, so that a mail program that opens links decides nothing. Whoever has the link can. The visitor gets a mail either way: with the address, or
  asking them to pick another time, which is free again. When the calendar or the mail to the studio fails, the request
  is taken back and the form says so; what an outage left behind is removed with the next request or by the schedule. A
  request is only confirmed while its time is still its own: one whose event was deleted and the time taken is not, and
  one moved in the calendar shows its new time first. A decision whose mail did not go out can be sent again from the
  same page. A day has two tours at most, those waiting included (`DAILY`); after that it offers none. One address can have two tours to come, and twenty requests can wait at once. After a confirmed tour the visitor gets one mail with a link to the booking, unless its
  event was deleted from the calendar (by its time there, if it was moved); an hourly schedule of the Worker sends it and deletes requests 30 days after
  their time. The schedule does nothing until `LAUNCHED` (`src/lib/studio.ts`), and previews have none. The requests are in D1 (`tours`). Hours, lead time and
  horizon are constants (`tour-times.ts`, `DEFAULT_SETTINGS`), to be confirmed by the owner.
- **Prices on the pages** are with VAT, with the net price, the VAT and, for songs, the price of one under them. Page, payment
  and invoice compute them with the same functions; the rate is written once, `vatRateBp` in
  `src/lib/server/orders/rules.ts`.
- **Discounts** are rows in the same database, edited at `/admin/discounts` without a deploy: per cent, per cent by
  the number of songs, or an amount set in crowns, in euros or both; applied by itself, taken by the visitor, or by a code; for everyone or for
  chosen e-mail addresses; with a period, services, conditions and limits. One that was ever used is switched off,
  never deleted. How several of them meet is in `src/lib/server/README.md`.
- **The offer**: the sale card on the prerendered pages names no discount, so it cannot go stale. It leads to `/offer`
  (`noindex`), which reads the current one from the database and, when the visitor has to take it, does so with a plain
  form. What a visitor has taken, there or with a code on an order page, is in one strictly necessary cookie,
  `__Host-discounts` (httpOnly, 30 days, the discounts' ids and nothing else). Guessing codes is limited to 10 tries a
  minute per address (`CODE_LIMITER`).
- **Admin**: `/admin` has one address and no language switch: it speaks the browser's language (English, German or
  Czech, else English). Cloudflare Access stands in front of it, and the Worker checks Access's token itself on
  every request; without `ACCESS_TEAM_DOMAIN` and `ACCESS_AUD` it answers 403 to everyone. There is no way around
  that locally either.
- **Local database**: in `packages/gawstudio`, `bunx --bun wrangler d1 migrations apply gawstudio-preview --local`
  once, and after every new migration; until then the order pages and `/recording/book` answer 503 in `dev` and `serve`.
- **Sound samples**: `/recording`, `/mix` and `/mastering` each play one sample in two versions, before and after, and
  a switch between them (`src/lib/Player.svelte`, `src/lib/scripts/player.js`). Both files are fetched on the first
  press of play, decoded whole and started together, so a switch keeps the place in the song. The six files in
  `src/lib/audio` are **placeholders**, a tune synthesised by `scripts/samples.ts`; owner step 6 replaces them.
- **Contact form**: `/contact` has the studio's own: an address, a topic (Recording, Mix, Mastering or something
  else, which leads the mail's subject: `[gawstudio.cz] Mix`) and a message, with the result pages
  `/contact/{sent,invalid,verification,rate,failed}`. The endpoint `/api/contact`, its secrets and its bindings are
  the ones described for gawdigital.cz, on the Worker `gawstudio` (`.dev.vars` in `packages/gawstudio` locally), with
  a rate limit of its own. In production **it delivers nothing until owner step 7 is done**: the visitor reads that
  the verification did not go through.
- **The form in a preview** sends real mail, so that it can be tried before the launch: to the `MAIL_TO` of the
  "Previews Base" secrets, not to the studio's mailbox. Turnstile's documented test secret (`previews.vars` in
  `wrangler.jsonc`) belongs to the test site key the pages carry, and lets everybody through; what keeps strangers out is
  Cloudflare Access in front of every preview. To switch it off, remove `previews.vars`.
- **Terms and privacy policy**: linked in the footer. Their sections and order are in `src/lib/legal.ts`, their texts in
  `translations/terms` and `translations/privacy`, formal in every language. Until `LEGAL_FROM` in `src/lib/site.ts` names
  the day they are in force from, both say that they are drafts. They describe orders as they will work, so what the site
  does and what they say must be compared again when orders open (owner step 9).
- **Not wired yet**: the booking and order forms are only drawn (their button is disabled), so no discount is used up
  yet; the cart is only drawn.
- **Not launched**: the Worker has no route (gawstudio.cz still serves the old site) and is not in the deploy
  workflow; every page carries `noindex` until `LAUNCHED` in `src/lib/site.ts` is turned on. CI gives every pull
  request an isolated preview; the Worker `gawstudio` itself is on workers.dev only.

### Owner steps (gawstudio.cz)

1. Apply the migrations to the database, before the version that needs them is uploaded or deployed: in
   `packages/gawstudio`, `bunx --bun wrangler d1 migrations apply gawstudio-preview --remote`. No workflow does it.
   **Migration 0004 (discounts, prices with VAT) goes before the first version that has them**, previews included:
   without it the order pages, `/recording/book` and `/offer` answer 503 and the admin fails. The version before it goes on working with
   it, but takes every price as one without VAT and notes no change in `price_history`, from which the lowest price of
   30 days is worked out: **save no price in the admin until the new version is live everywhere**, previews included.
   **Migration 0005 (two price lists, recording prices) goes before the first version that has them** in the same way,
   and with the same consequence without it. The version before it cannot read a discount set in euros only, so **save
   no such discount until the new version is live everywhere**.
   **Migration 0006 (tours) goes before the first version that has `/recording/tour`**: without it that page sends no
   request. The version before it does not know the table. **Migration 0007 (how far a tour got) goes before the first
   version after it** in the same way.
   **Migration 0008 (blocking calendars, the rental's deposit) goes before the first version that has them**: without it
   `/recording/book` answers 503 and `/recording/tour` offers no times. The version before it knows neither table; saving
   the recording prices there leaves the deposit as it is.
   On a new database, the production one before the launch included, run the prices once after the migrations:
   `bunx --bun wrangler d1 execute <database> --remote --file src/lib/server/db/prices.sql` (`gawstudio-preview` has
   them, the rental without a technician too, at 2 200 and 4 400 Kč with VAT since 31 December 2026; a local one takes them with `--local`). Without them mixing and mastering have no price in crowns, recording
   has none in euros and Libor's mix is still 200 EUR instead of 250. It keeps every price changed in the admin. Never
   run it after the launch: it enters its prices as if they had always been so, and the lowest price of 30 days goes by
   that.
2. In Cloudflare Zero Trust, add a self-hosted Access application for the path `/admin` on every hostname that serves
   the Worker (its workers.dev and preview addresses included: `gawstudio.<account>.workers.dev/admin` and
   `*-gawstudio.<account>.workers.dev/admin`), with a policy naming who may enter. One application with several
   destinations, because the Worker accepts a single AUD tag. Until the launch a second application covers the whole of
   the same hostnames; `/admin` stays with the first, the more specific one. The previews need the second for as long as
   they can send mail (`previews.vars`), because nothing else keeps strangers from their contact form.
3. Put the team's domain (`<team>.cloudflareaccess.com`) and the application's AUD tag into the Worker's secrets
   `ACCESS_TEAM_DOMAIN` and `ACCESS_AUD`, in `packages/gawstudio`: `bunx --bun wrangler secret put <NAME>`.
4. Before launch, decide on the production database: deployments and previews are bound to the same one
   (`gawstudio-preview`), so an edit made on a preview changes both. The previews' binding is the one under
   `previews` in `wrangler.jsonc`.
5. The Worker has two sets of secrets, chosen by the switch above the list in Settings → Variables and secrets:
   **Production** for the deployed site and **Previews Base** for the pull requests' previews, which inherit nothing
   from the first. The names are the same in both. `R2_ACCESS_KEY_ID` and `R2_SECRET_ACCESS_KEY` differ: a key to
   the production bucket in the one, to the test bucket in the other. A changed base secret reaches new previews only:
   for a pull request that has one, `wrangler preview delete --name pr-<number>` and run its CI again. From the command
   line the base set is `wrangler preview base-config secret put <NAME>` (step 3's secrets belong in both).
6. Before launch, replace the placeholder sound samples. Deliver **six WAV files, a before and an after for each of
   recording, mix and mastering**, that the studio may publish. The two of a pair are exports of the same passage from
   the same project, with the same start and end: the switch does not align them. About 15 to 60 seconds each, because
   both are downloaded and held decoded in memory. Turn each into an MP3 with the same command,
   `ffmpeg -i mix-before.wav -ar 44100 -ac 2 -c:a libmp3lame -b:a 192k -map_metadata -1 mix-before.mp3`, and put it over
   the file of that name in `packages/gawstudio/src/lib/audio` (`recording-`, `mix-` and `mastering-`, each `before` and
   `after`). `bun run test` fails when a pair's lengths or formats differ; that they start together is for the ear.
7. The contact form's Turnstile widget exists: its public site key is the default of
   `PUBLIC_GAWSTUDIO_TURNSTILE_SITE_KEY` in `packages/gawstudio/src/env.ts`, its secret is the Worker's production secret
   `TURNSTILE_SECRET_KEY`. Previews run on Cloudflare's test pair: the site key in `ci.yml`, the secret in `previews.vars`
   of `wrangler.jsonc`. At launch leave gawstudio.cz as the widget's only hostname (it has the production Worker's
   workers.dev one until then), and remove the test pair: its secret accepts posts made without the page. Do not put `TURNSTILE_SECRET_KEY` into
   Previews Base.
8. `SMTP_HOST`, `SMTP_USER`, `SMTP_PASSWORD` and `MAIL_TO` are in both sets of secrets, each with its own recipient. For
   the `send_email` fallback, enable Email Routing on the sender's domain and verify the `MAIL_TO` address as a
   destination.
9. Before launch, have a lawyer check `/terms` and `/privacy`, then put the day they are in force from into `LEGAL_FROM`.
   They promise what the orders must bring with them: a function on the site for withdrawing from the contract, there for
   the whole period and confirmed by e-mail (Civil Code § 1830a, from 1 January 2027), the customer's express request to
   start within that period, payment in CZK or EUR as the customer
   chooses, deletion of the files 30 days after handover, and for a recording
   slot: moving it free of charge up to 48 hours before, all money back when cancelled more than 7 days before, half up to
   48 hours before, nothing after that. Ask the lawyer whether these cancellation terms hold towards a consumer.
10. `ICLOUD_USER` and `ICLOUD_APP_PASSWORD` are in both sets of secrets. At launch put `STUDIO_CALENDAR`, the exact name of
   the studio's calendar in that account, into `vars` of `wrangler.jsonc` (not of `previews`, which name the test one)
   and look at `/recording/book` and `/recording/tour`: until then they offer no times. Then ask for a tour, and confirm
   it and decline another one, to see that the calendar can be written to.

## gawgroup.cz

The group's own site: what G.A.W.Group is, its brands with links to their sites, and the company's contact. It
follows gawdigital.cz in everything above (prerendered, `csr = false`, the language redirect and switch, the theme
switch, the desktop frame's scale, English paths in every locale, `hreflang`, a translated 404); only its theme,
pages and copy are its own.

| Route | Page |
|-------|------|
| `/` | Home: the claim, the brands, who we are, and a card that opens the contact form with a topic chosen |
| `/contact` | Contact form and company details (`/contact?topic=studio` preselects the topic) |
| `/privacy` | Privacy policy |
| `/contact/{sent,invalid,verification,rate,failed}` | The form's result pages, `noindex` |
| `/api/contact` | The contact form endpoint (`POST`, the only route not prerendered) |

- **Shared with gawdigital.cz**: the company's details and the brand list (`common/company`), the contact endpoint
  (`common/contact`), the header, footer, menus, form spec, company rows, copy buttons, dividers, brand cards and
  hatched pills (`common/ui`). The gold theme is `common/ui/src/styles/gawgroup.css`, applied over the shared base.
- **Copy**: `packages/gawgroup/src/lib/translations`, as on gawdigital.cz: normal case, the uppercase from CSS.
  English is the approved design copy. German and Czech have been checked by AI and await a native speaker's
  review. The Czech home page claim ("Hraj a bude ti hráno.") is **provisional**: it is still open in issue #22.
- **Contact form**: the form asks for an address, a topic (Digital, Studio or General) and a message; the topic
  leads the mail's subject (`[gawgroup.cz] G.A.W.Studio`). The endpoint, its secrets and its bindings are the ones
  described for gawdigital.cz, set on the Worker `gawgroup` (`bunx --bun wrangler secret put <NAME>` in
  `packages/gawgroup`, `.dev.vars` locally). Its rate limit has its own namespace.
- **Turnstile**: gawgroup.cz has its own widget. Its public site key is the default of
  `PUBLIC_GAWGROUP_TURNSTILE_SITE_KEY` in `packages/gawgroup/src/env.ts` (a site key is printed in every page, so it
  is not a secret); the name differs from gawdigital's variable so one build of the workspace cannot mix them up. For
  a local build set Cloudflare's always-passing test key `1x00000000000000000000AA` in `packages/gawgroup/.env`.
  The widget only runs on the hostnames it is configured for, gawgroup.cz alone, so on a preview URL the form shows
  the widget's error. That is deliberate: a preview carries the production secrets, and no test build may send mail
  to our mailbox.

### Owner steps (gawgroup.cz)

1. The Worker `gawgroup` and the Turnstile widget exist, and `TURNSTILE_SECRET_KEY` is set. Put `SMTP_HOST`,
   `SMTP_USER`, `SMTP_PASSWORD` and `MAIL_TO` into the Worker's secrets.
2. Make the zone gawgroup.cz active on Cloudflare (switch the domain's nameservers). Until then the deploy of
   gawgroup on `main` fails at attaching `gawgroup.cz` and `www.gawgroup.cz`; gawdigital is deployed before it and is
   not affected. Keep the zone's mail records (MX, SPF, DKIM, DMARC) when moving it.
3. For the `send_email` fallback: enable Email Routing on the sender's domain and verify the `MAIL_TO` address as a
   destination.
4. Decide the Czech claim (issue #22) and have the German and Czech texts reviewed by a native speaker.
