# G.A.W.Studio server groundwork

The server side of gawstudio.cz (issue #29), as modules of plain TypeScript with their tests beside them. Wired to the
site so far: the technicians, their prices and the discounts, and the recording prices, from D1 to the order and booking pages, `/offer` and the admin; and what is free, from the studio's iCloud calendar
and the booking tables, to `/recording/book`; and the free tours, from `/recording/tour` to the calendar and the mails. The rest has no route, no binding and no mail yet. Every module takes what it needs from outside (`fetch`, the clock, a
store) as an argument, so each runs under `bun test` as it is.

Conventions throughout: instants are epoch milliseconds (the orders keep ISO strings), money is a whole number of
minor units beside its currency, failures a caller is expected to handle are returned as values, and anything the
vendor documentation did not settle is marked `UNVERIFIED` where it matters.

## Modules

| Module      | What it does                                                                                                                                                                                                 |
| ----------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| `shared`    | What two modules must agree on: money arithmetic (`lineAmount`, `documentTotals`, rounding half away from zero) and the technician id (`TechnicianId`, `technicianProblems`).                                |
| `orders`    | The catalogue, the discounts (`discounts.ts`), what an order page shows of both (`offerOf`, `priceListOf`), the lowest price before a discount (`price-history.ts`), the quote (`quote`), the order's lifecycle per flow (`transition`: classic, recording, AI) and the technicians' queue with delivery dates.                                                    |
| `booking`   | The studio's day: offered slots (`availability`), and the pure state machine of holds and sessions (`hold`, `confirm`, `confirmLate`, `expire`, `release`). `testing.ts` is its testing entry.               |
| `calendars` | The shared calendars behind one interface: iCloud over CalDAV, Google Calendar, an iCalendar reader, the conflict report, a fake.                                                                            |
| `payments`  | `PaymentProvider`, the Comgate adapter, `FakeProvider`, and `applyPaymentEvent`, which turns a provider's event into "confirm" or "release" at most once.                                                    |
| `invoicing` | `InvoicingProvider`, the Fakturoid adapter (invoice, payment, correction, e-mail), `FakeInvoicing`, and `expectedTotal`.                                                                                     |
| `auth`      | Accounts without passwords: magic links, Google and Apple sign-in, sessions in an HttpOnly cookie, behind `AuthStore`; for the admin, Cloudflare Access's token (`accessFailure`).                                                                                       |
| `files`     | Order files on R2: presigned multipart uploads and downloads, the upload plan, pasted links, retention and the deletion plan.                                                                                |
| `checkout`  | The use cases that put the above together: `startCheckout`, `handlePaymentNotification`, `sweep`, and `checkoutReport`. Side effects leave as data (`Effect`).                                               |
| `admin`     | The admin's four pages, load and actions (`adminPage`, `recordingPage`, `calendarsPage`, `discountsPage`), their forms in human units, the discounts' templates, and the headers of every answer under `/admin`. |
| `db`        | D1: the schema (`migrations/`), the prices a new database gets once (`prices.sql`), `CatalogueRepository`, `RecordingRepository`, `BlockingRepository`, `DiscountRepository`, `D1AuthStore`, `D1CheckoutStore`, and repositories for orders, payments, invoices, bookings and uploads. `testing.ts` puts `bun:sqlite` with the real migrations behind D1's shape. |

Beside them stand `platform.ts` (the Worker's bindings), `order-page.ts` (the load of the order pages, and the code's action),
`booking-page.ts` (the load of `/recording/book`: the same, and the days and times that are free), `studio-calendar.ts` (what the
studio's calendar and the blocking ones say is taken, and writing into the first), `taken.ts` (that and the booking tables together, for each
service), `delivery.ts` (when a mix ordered now is done, if later than usual), `tours.ts` (asking for a tour, deciding
on it and what follows it), `tour-page.ts` (its two pages), `tour-mails.ts`, `scheduled.ts` (the hourly run, which `worker.js` in the package's root wraps around the built site),
`offer-page.ts` (`/offer`), `visitor.ts` (what those pages read before anybody orders) and `discount-cookie.ts`.

### The catalogue: what is data and what is code

`Catalogue` is put together (`catalogueOf`) from:

- **Data, in D1** (`technicians`, `technician_prices`; migration 0003): each technician's id, name, weekly capacity in
  load units (1000 = one plain mix), place in the list, whether they are switched on, and one price per service
  and currency, in minor units, as it was typed: `includes_vat` (migration 0004) says whether with VAT.
  `CatalogueRepository` reads and writes them, notes every change in `price_history`, and once `db/prices.sql` has run the admin
  is their only editor.
- **Data, in D1** (`recording_prices`; migration 0005): what a block, a day and an hour of a free window cost, in each
  currency. One list with one `revision` (`price_lists`), its changes in `recording_price_history`;
  `RecordingRepository` reads and writes it for the admin, with the rental's deposit (`rental_deposit`, migration 0008),
  which is no price: no VAT, no discount, no history.
- **Data, in D1** (`blocking_calendars`; migration 0008): which calendars block which services.
- **Data, in D1** (`discounts` and the tables named after it; migrations 0004 and 0005): see below.
- **Code, in `orders/rules.ts`** (`STUDIO_RULES`): the services and their weights in the queue, the VAT rate, add-ons
  and how many hours a block and a day are. Changing them is a deploy.

There are two price lists, one in crowns and one in euros, and nothing converts between them: each price is set by
hand in both, and what has none in a currency cannot be ordered in it. The order pages and `/recording/book` carry both lists and show one;
the visitor chooses it, the address's language decides before that (Czech crowns, otherwise euros), and the browser
remembers the choice (`localStorage`, `currency`).

`CatalogueRepository.read()` holds active technicians only, so nobody who is switched off can be ordered, be
"anyone's" choice or set a "from" price. A row is never deleted: orders and queued work name it by its id, which is
why the id cannot be changed either. Every write names the `revision` it was made from and answers `conflict` when
the row has moved on. The preparation surcharge an order page shows is the difference between the technician's
`mix-preprocess` and `mix` prices, so the first is refused without the second in the same currency.

`EXAMPLE_CATALOGUE` is the tests' fixture and nothing the site shows. A test holds it to the migration's seed.

### Discounts

A `Discount` is what it takes off (per cent, per cent by the number of tracks of a line, or an amount set for each currency), how it
comes to apply (`automatic`, `offer`: the visitor takes it, `code`), for whom, when, for which services, under which
conditions and within which limits. `quote(catalogue, request, buyer)` is the only place that prices them; the order
pages call it for each number of songs, `/recording/book` for a block and a day (`priceListOf`), the checkout for the order.

- **Order.** Tiers first, then per cents from the reduced price, then amounts: 5 % and 20 % give 24 %. The base is the
  services without add-ons, and VAT is counted once, from the sum after discounts. At least `LEAST_TO_PAY` stays.
- **Which.** The quantity discount (tiers marked `stackable`) goes with every other. Beside it applies either one
  discount that is not `stackable`, or all those that are; the lowest total wins.
- **Conditions.** `minTracks` and `requires` look at the whole order, `minAmount` at the discounted services' price
  with VAT before discounts, in the order's currency (a discount with none in that currency does not apply). An
  amount applies to orders in the currencies it is set in. What is sold in which currency follows from the prices
  (`soldIn`), so a discount that can take nothing from any of its services as they are sold is on no page, `/offer`
  included, and its code is answered as an unknown one; one that can take from some of them names only those (`asSold`),
  and one that applies in a single currency says so.
- **What cannot be stored.** `discountProblems` refuses a discount no order could have: one that needs services never
  ordered together (`ORDERED_TOGETHER`), counts the songs of a recording, or is an amount with no currency in common
  with its least order. It also refuses one for a first order that applies by itself: a page does not know whose order it is, so
  the offer page would promise what no order page shows. And one on the offer page for chosen customers: that page shows
  only what everyone can have.
- **Price with VAT.** When any price was typed with VAT, or an amount comes off, the whole quote is counted from
  prices with VAT, so round ones stay exact; the net and the VAT are then derived. Otherwise from net prices.
- **Uses.** A row in `discount_uses` is written in one batch with the order, by a statement that fails the batch when
  a limit is reached or the discount was deleted meanwhile (`DiscountSpent`; the checkout then prices the order again,
  from `deps.readCatalogue()`). A use counts while its order is neither
  cancelled nor refunded, so whatever cancels an order returns it. Limits per customer and "first order" go by the
  order's e-mail address (`normaliseEmail`); an order made anonymous counts only towards the total.
- **What was shown.** The order pages cannot know who is ordering, so they take a condition on the buyer as met for
  what the visitor has taken, and say so. The checkout judges again and, given `expectedTotal`, answers
  `price-changed` with the new quote instead of charging more than the page showed.
- **The visitor's.** `__Host-discounts` holds the id of the offer taken and of the discount a code belongs to. The id
  of a discount with a code is random and as good as the code: only whoever has given the code gets it, in their cookie
  and in the pages made for them, and the admin has it. So a new code does not take the discount from those who have
  activated it with the old one; for that it is switched off and another is added. A discount that was open cannot be
  given a code later, since its id has been public.
- **Lowest price of 30 days.** Worked out from `price_history`, `recording_price_history` and `discount_history`, and shown when a discount open
  to everybody is in the price (not for tiers, codes, chosen customers or a first order).

### The admin

`/admin` lists the technicians, adds, edits and switches them off and on, with plain forms; `/admin/recording` sets the
recording prices and the rental's deposit; `/admin/calendars` says which calendars block which services; `/admin/discounts` does the same for the discounts, starts a new one from a template (`admin/templates.ts`), and deletes one that no order has. Cloudflare Access is in
front of it, and `accessFailure` checks its `Cf-Access-Jwt-Assertion` again on every load and every action: the
signature against the team's certs, audience, issuer, expiry and start. Anything short of that is a 403 with no data:
a missing setting, certs that cannot be fetched, a cookie without the header. The certs are fetched for each request,
since the keys rotate and an admin is used rarely.

Beside every price stand its fields in both currencies, and the lists mark a price that one of them lacks. What the
other currency would be by the Czech National Bank's rate is a hint only (`admin/cnb.ts`): the rate is asked for once
an hour, with a short timeout, and when the bank does not answer the hint is missing and all else works.

### Where the modules meet

- **Money.** A quote's line amounts and totals and an invoice's expected total come from the same functions in
  `shared/money.ts` (VAT once per rate on the sum of the lines), so the amount charged and the amount invoiced
  agree by construction. The checkout's `invoice-total-mismatch` alert remains only as a guard on the invoicing
  provider's own arithmetic.
- **Technicians.** The catalogue's and the booking's technician records share `TechnicianRef`;
  `technicianProblems` reports ids that disagree.
- **Recording hours.** `recordingProblems` (booking) checks that the hours the catalogue sells a block and a day
  for are the hours the booking's blocks last.
- **Payment expiry and hold.** A slot is held for `holdMinutes` (10); Comgate cannot make a payment expire sooner
  than 30 minutes (`PaymentProvider.expiryMinutes`). Neither default is changed; `checkoutReport` states the gap.
- **One check.** `checkoutReport(deps, context)` gathers all of the above with the booking's own
  `settingsProblems` into `{ problems, notices, expiry }`. Run it where settings are saved and before going live.

## How a checkout runs

1. **Start** (`startCheckout`). The request is validated, a recording slot is looked up in what the booking offers
   at that instant and priced by its kind, tracks are priced from the catalogue. The slot is held under the
   order's id, the order is stored as `awaiting-payment` (before the payment exists, so no event can name an
   unknown order), the payment is created and the customer is sent to `redirectUrl`. The order id is the
   idempotency key: the same form sent again returns the same payment page, and one sent twice at once is never answered
   with a new price for an order it has placed.
2. **Notification** (`handlePaymentNotification`). The provider's POST is authenticated and, for Comgate,
   confirmed by asking for the status. `applyPaymentEvent` decides what the event means.
   - _paid_: the hold becomes a session (`confirmLate`), the order moves on (`paid`, or `awaiting-files` for
     tracks), the account is ensured, the invoice is issued, marked paid and e-mailed, and the confirmation with
     the order's magic link is returned as an effect, with `order-paid` for the calendar.
   - _paid after the hold ran out_: late acceptance. `confirmLate` gives the slot if it is still free by the rules
     (lead time and horizon are not asked again). If it is not, no invoice is issued, the payment is refunded and
     the order goes from `awaiting-payment` straight to `refunded`; while the refund is pending or left to a
     person the order stays `awaiting-payment` and is not offered for payment again.
   - _cancelled_: the order is cancelled, the hold released, the customer told.
   - _paid for an order that was closed before_ (cancelled by hand, say): the payment is recorded, and one alert
     (`closed-order-paid`) asks the studio to decide. Nothing is confirmed, booked, invoiced or refunded.
   Each step writes its marker in a versioned save, so a notification delivered again (or twice at once) repeats
   nothing and takes up whatever an earlier delivery could not finish. The calls to the invoicing provider and
   the refund are made under a claim (`workClaim`), saved before each of them: a notification or sweep that meets
   a fresh one answers `busy` (or lists the order as `skipped`), one older than `WORK_CLAIM_MS` (2 minutes) is
   taken over, and the run that lost it stops at its next step.
3. **Sweep** (`sweep`, scheduled). Clears holds that ran out, cancels their payments at the provider (or learns
   they were paid after all), retries invoices and refunds, and reports refunds left to a person and overdue
   orders. An error in one order is reported (`failed`, for the log) and does not stop the others.
   It also asks about payments whose notification may be lost: the one behind an order cancelled by hand is closed
   at the provider (when its next question is due, which can be up to a day after the cancelling), the one for tracks is only asked about, first after 15 minutes and then ever more rarely, up to
   a day apart (`paymentAskedAt`). One pass asks about 20 payments at most (`ASKS_PER_RUN`). An order for tracks
   whose payment was never opened is cancelled after a day (`UNOPENED_MS`), without a word to the customer.

A refund that is refused after an attempt nobody heard back from may have been made already: its alert asks the
person to look the payment up before returning the money by hand.

The caller sends the effects (e-mails as template and data; the studio's address is the caller's `MAIL_TO`), and
should queue them before answering the provider. **Every result carries them, a refused one included** (`busy`,
`failed`): the step they belong to is stored and will not ask for them again. A step stores its effects in the same
save (`outbox`), hands them out once that save is known to be stored, and strikes them out with a second one. So a
step that was not stored hands out nothing, and what a run stored and did not hand out, because it died or lost the
database, comes with the next notification or sweep. The order's sign-in token is not in the outbox: a confirmation
handed out later gets a new one. An effect can come twice, when the striking out failed; its `id` is then the same.
An alert's `id` names the payment it is about. A request that is killed between striking its effects out and the
caller's queue still loses them; for a sweep that is the whole pass, since it returns its effects at the end.

`CheckoutStore` has two implementations, and the checkout's behaviour tests run on both: `MemoryCheckoutStore`
and `D1CheckoutStore`. On D1 the order and quote live in the `orders` tables, the checkout's version is the
order's `revision`, the booking state goes through `BookingRepository`, and the rest is one row in `checkouts`.
The uses of discounts are stored with the order (`insert(checkout, claims)`), and `history` tells what a customer has used.

`OrderRepository.anonymise` (and `D1CheckoutStore.anonymise`, the same) clears the order's row and the checkout's
in one batch and answers `anonymised`, `not-found`, or `unfinished`: refused, with nothing changed, while the
payment is awaited or can still arrive, or the invoice, an e-mail or the refund is owed. From the checkout go the
name, the fingerprint, the account, the customer's id at the invoicing provider, and the links to the public invoice
and to the payment page; the amounts, the payment's id and the invoice's id stay. An address the studio put on a
discount (`discount_customers`) is not touched: it is taken off in the admin.

## Not wired yet

- No route takes an order: only the two order pages, `/recording/book`, `/offer` and `/admin` are rendered on request, and only for the
  catalogue and the discounts. The order forms stay disabled, and nothing calls the checkout, booking, payments, files or sign-in.
- Whatever takes the order passes `startCheckout` what the visitor has taken (`unlockedBy(takenOf(cookies))` as
  `unlocked`) and the total the page showed (`expectedTotal`). A discount that needs mix and mastering together shows on
  the order pages as a condition only, until there is a cart.
- The upload route has to keep the storage from being used by anyone but paying customers. It asks `acceptsSources`
  when an upload starts, when more parts are signed and when it completes (a refund can come in between); checks
  `validateUpload` and stores the record in one step, so that two starts at once cannot share the same room; signs
  each part with its planned length; and uses `PREVIEW_FILE_SETTINGS` unless it is told it is production. An upload
  refused when it completes is aborted at R2. To settle: an order sent back for new files still counts the old ones
  in its cap, so either they are deleted then or the customer can remove them.
- Nothing says "the files are complete" yet, the step from `awaiting-files` to `in-queue` (classic) or `ai-draft`
  (AI). It must wait until no upload of the order is running.
- No R2 binding in `wrangler.jsonc`, and its hourly cron looks after the tours alone; no mail
  sender for the effects; no translations for the
  e-mail templates.
- `deps.booking()` (settings, calendar busy time, technicians) has no implementation: only `/recording/book` and `/recording/tour` read the
  calendar, to show what is free, and may be a minute behind; a hold needs a fresh reading. The form offers the two blocks and
  the whole day, not the other free windows of a day broken by a rehearsal, and does not ask who is free to record.
  The checkout knows no rental without a technician yet either (`quote` prices one: `rental-block`, `rental-day`): it
  needs nobody free and nobody's confirmation.
  `order-paid` does not write the session to a calendar either. Whatever
  does must treat a reading with `problems` as incomplete, not as free.
- A hold must also count the tours asked for in the last minutes (`tours`, status not `declined`): a request is a row a moment
  before it is an event, and stores itself only while `booking_revision` is what it read, so a hold has to raise it.
- The studio's shared calendar must stay on iCloud (CalDAV). Every entry in it blocks the studio, also one marked
  "free"; Google's free/busy leaves those out, so `GoogleCalendar.busy` cannot vouch for a calendar of ours.
- Over CalDAV a booking's event has one UID per calendar (`uidInCalendar`), made from the booking id and the
  path of the calendar's URL. Store that URL and keep it: under another path the events already written are no
  longer found by `update` and `remove`, and a second `write` adds a second event.
- Booking, order and checkout settings, and the catalogue's rules (above), are constants; the admin does not hold them.
- The booking's technicians (who can be asked for at a recording) are a setting of their own, not read from the
  table; `technicianProblems` reports an id the catalogue does not have, one that is switched off included.
- The `payments` and `invoices` tables and their repositories are not used by `D1CheckoutStore`, which keeps the
  payment's record and the invoice's id inside the checkout row. Mirror them if they are wanted as rows.
- Account deletion: `deleteAccount` returns a plan; nothing carries it out (`OrderRepository.anonymise` exists for
  it). An order it answers `unfinished` for has to be remembered and tried again, or the deletion refused.
- File retention: `deletionPlan` exists; no job runs it. Uploads are not tied to the order's lifecycle yet.
- Refunds happen only for a lost slot. A refund asked for by the customer or the studio, and the corrective
  document for an invoiced order (`issueCorrection`), have no use case.
- `exchangeRate` for invoices in EUR has no source.

## Owner decisions

- **Prices.** The seeds of migrations 0003 and 0005 are a starting point, completed for both currencies by
  `db/prices.sql`, which is run once by hand (Libor's mix is 250 EUR there, not the old 200): recording 800 Kč an hour net, the old store's EUR
  prices taken as net, no add-on prices.
  The two AI services (`ai-mix`, `ai-mastering`) are placeholders: prices, queue
  weights and who curates them.
- **Discounts.** The seed of migration 0004 is a starting point too: 5 % from 5 songs, and 10 % for a first order. How
  the lowest price of 30 days is worded and when it is shown should be checked by whoever advises on consumer law.
- **Booking.** Lead time (24 h), horizon, opening hours and "every day of the week" are placeholders.
- **Hold against payment expiry.** Keep the 10-minute hold and accept that a Comgate payment can outlive it by
  20 minutes or more (late acceptance, or a refund), or hold for 30 minutes. Also whether to set
  `paymentExpiryMinutes` at all.
- **Late acceptance** ignores the lead time and the horizon, and refuses a slot that has begun. Confirm.
- **A paid order that lost its slot** is never `paid`: it stays `awaiting-payment` until refunded and then is
  `refunded`. It shows as overdue in the sweep's report while a refund waits for a person.
- **Money for an order that was cancelled before it came** is neither refunded nor accepted by the code: a person
  decides, on the alert. There is no use case for either yet, and the order can be anonymised meanwhile.
- **Order deadlines** per state (`EXAMPLE_SETTINGS`) are placeholders; file retention is the specification's 30
  days.
- **Auth.** Lifetimes of links and sessions, above all the order link's (`auth/settings.ts`).
- **Checkout.** The payment label, the invoice tag and note, the invoice's payment method, and whether Fakturoid
  e-mails the invoice itself (`DEFAULT_CHECKOUT_SETTINGS`).
- **Anonymisation.** Which fields of an order and an invoice may be removed when an account is deleted is the
  owner's and the accountant's call; the code removes everything that names the customer.
  The invoice at Fakturoid and the payment at Comgate are not touched, and stay reachable by the ids that are kept.
- **Apple sign-in** needs the developer membership; leave it off the page until there is a key.

## UNVERIFIED

Each is marked in the code where it matters, with what the code does instead.

- **Comgate** (`payments/comgate.ts`): the body of a non-2xx answer; the body expected in the notification's
  answer; whether several partial refunds may follow each other; whether notifications can arrive out of order;
  whether a Worker's outgoing addresses can go on the allowed-IP list; whether `method` in a status answer
  becomes the method the payer chose (the sample shows `ALL`, which is not reported); the default expiry when
  none is sent; whether a request that ended in HTTP 5xx or a fault code (1100, 1200, 1399, 1500) was carried
  out, so its outcome counts as unknown (`transport`). Documented, not unverified: Comgate reports no refund
  state at all, so a refund is recorded only when our own refund call succeeds (`noteRefund`).
- **Fakturoid** (`invoicing/fakturoid.ts`, `token.ts`): the sign of a correction's lines; whether
  `exchange_rate` is defaulted; whether `custom_id` is unique and matched exactly; whether a negative
  `unit_price` is accepted; the status for wrong client credentials; and that its rounding matches ours (the
  mismatch alert watches this).
- **R2** (`files/r2.ts`, `retention.ts`): `response-content-disposition` on GetObject; custom metadata on multipart uploads; whether a multipart object's age
  counts from completion.
- **D1** (`db/d1.ts`): the values `bind()` takes; `ON CONFLICT` and partial indexes (core SQLite, not named in
  D1's pages). `wrangler d1 migrations apply --local` settles the second.
- **iCloud CalDAV** (`calendars/caldav.ts`), tried on 2026-12-30 from a Worker with the test calendar: discovery, the
  query with `<C:expand>` honoured, a write, an overwrite and a removal work, and an ETag comes on a PUT and on a
  PROPFIND of a single event. Not tried: how a redirect to the partition host answers, a refused `If-Match`, request
  limits. Reported by python-caldav's compatibility list, not tried by us: a UID is refused (bare 412) while another
  calendar of the account holds it, and `If-Match: *` works backwards. The code relies on neither: one UID per
  calendar, a real ETag in `If-Match` (a server that sends no strong ETag gets an unconditional PUT).
- **Google Calendar** (`calendars/google.ts`): 409 on inserting an existing or deleted id; 410 or 404 on delete;
  the format of `X-Goog-Channel-Expiration`; the longest channel lifetime and free/busy window.

## Wiring it up

Changes to `wrangler.jsonc` and the dashboard, in the order they unblock things. Account ids, bucket names and
credentials never go into the repository.

1. **D1.** Bound as `DB` to `gawstudio-preview` in `packages/gawstudio/wrangler.jsonc`. Apply the migrations with
   `bunx --bun wrangler d1 migrations apply gawstudio-preview --local`, then `--remote`, before the version that
   needs them is uploaded: without migrations 0003 to 0005 the order pages and `/recording/book` answer 503, and without 0006 and 0007 `/recording/tour` sends nothing; without 0008 `/recording/book` answers 503 and `/recording/tour` offers no times. Save no
   price until the version that came with 0004 is live everywhere: the one before it writes no `price_history`, so the
   lowest price of 30 days would be wrong. Likewise save no fixed discount until the version that came with 0005 is
   live everywhere: the one before it cannot read an amount in euros alone, and where there are both it changes only
   the crowns. Migrations are append-only: add
   the next number, `0009_….sql`, never edit an applied file. Before launch, choose the production database: the binding is the same
   for deployments and previews.
2. **R2.** Two buckets, one for production and one for the previews, each with an R2 API token of its own (in the `eu`
   jurisdiction if wanted; it cannot be changed later). The keys have the same secret names in the Worker's
   Production and Previews Base sets. Give the previews a database of their own first (`previews` in
   `wrangler.jsonc`): the `uploads` table says what a bucket holds, so two buckets cannot share one. Set CORS on
   each bucket: the origins that upload to it (for production the site's, and the deployed Worker's workers.dev
   address while it is in use; for the other the previews' addresses), methods `PUT` and `GET`, and `ETag` among
   the exposed headers (the browser needs each part's ETag). Add the two lifecycle rules described in
   `files/retention.ts` as a backstop.
3. **Secrets**, with `wrangler secret put` on the gawstudio Worker (`.dev.vars` locally, never committed). The
   contact form's are `TURNSTILE_SECRET_KEY`, `SMTP_HOST`, `SMTP_USER`, `SMTP_PASSWORD`, `MAIL_TO`. This
   groundwork needs `ACCESS_TEAM_DOMAIN` and `ACCESS_AUD` for the admin (the team's domain and the AUD tag of the
   Access application for `/admin`; 403 to everyone until both are set), `R2_ACCESS_KEY_ID` and
   `R2_SECRET_ACCESS_KEY`, and, under names still to be chosen: the R2 account id; the Comgate merchant id and
   secret; the Fakturoid client id, client secret, account slug and User-Agent contact; the Google OAuth client id
   and secret; the Apple team id, key id, Services ID and private key; Google Calendar access. The calendar's names are chosen: `ICLOUD_USER` and `ICLOUD_APP_PASSWORD`, beside the
   variable `STUDIO_CALENDAR`, the calendar's exact name in that account. The previews' is the test calendar
   (`previews.vars` in `wrangler.jsonc`), so that no preview reads or writes the studio's own; production's is set at
   launch, and until then its `/recording/book` and `/recording/tour` offer no times.
4. **Comgate portal.** Set the result URL to the notification route, enable the card method (Apple Pay and
   Google Pay follow), and settle the allowed-IP question above before relying on API calls from a Worker.
5. **Routes.** A checkout endpoint (`startCheckout`), the provider's notification endpoint
   (`handlePaymentNotification`; queue the effects either way, then answer with `acknowledge`, or with `status`
   when `ok` is false, and log the `detail` of a `failed` one), sign-in callbacks, and upload endpoints. Build `CheckoutDeps` once per request from the bindings, with
   `new D1CheckoutStore(env.DB)` and `new D1AuthStore(env.DB)`.
6. **Scheduled sweep.** Make the cron trigger in `wrangler.jsonc` run every few minutes (it is hourly for the tours) and `scheduled.ts` call `sweep`, sends its effects,
   logs what `failed`, purges expired auth rows and, later, runs the files' deletion plan.
7. **Before opening.** Run `checkoutReport` against the live settings and resolve every problem; read its
   notices. Keep `acceptTestPayments` off outside Comgate's test mode.
