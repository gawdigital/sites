-- G.A.W.Studio, fourth schema (issue #29): the discounts, their uses, prices set with VAT, and what prices were
-- before. Same conventions as 0001. From here on the discounts are data, edited in the admin; the rows below are only
-- where they start, and replace the quantity discount that was code.

-- Prices ---------------------------------------------------------------------------------------------------------------

-- `amount` is the price as it was typed, and `includes_vat` says which way: a price set with VAT is kept with VAT, so
-- that it stays round. 0 for the prices from before, which are all without.
ALTER TABLE technician_prices ADD COLUMN includes_vat INTEGER NOT NULL DEFAULT 0 CHECK (includes_vat IN (0, 1));

-- One row for every change of a price, `at` being when it became so; `amount` NULL: not offered any more. Only ever
-- added to. The lowest price of the 30 days before a public discount is worked out from it and from
-- `discount_history`. The prices of today are entered as having always been (`at` 0): nothing older is known.
CREATE TABLE price_history (
  technician_id TEXT    NOT NULL REFERENCES technicians (id),
  service       TEXT    NOT NULL,
  currency      TEXT    NOT NULL,
  amount        INTEGER CHECK (amount > 0),
  includes_vat  INTEGER NOT NULL CHECK (includes_vat IN (0, 1)),
  at            INTEGER NOT NULL
);
CREATE INDEX price_history_price ON price_history (service, currency, technician_id, at);

INSERT INTO price_history (technician_id, service, currency, amount, includes_vat, at)
  SELECT technician_id, service, currency, amount, 0, 0 FROM technician_prices;

-- Discounts ------------------------------------------------------------------------------------------------------------

-- `kind` is `percent` (then `rate_bp`, basis points), `tiers` (then rows of `discount_tiers`) or `amount` (then
-- `amount_czk`, off the price with VAT, in haléře; an order in another currency does not get it). `application` is
-- `automatic`, `offer` (the visitor takes it on the page behind the sale card) or `code` (then `code`, in capitals).
-- `audience` is `everyone` or `customers` (then rows of `discount_customers`). `valid_from` and `valid_to` are epoch
-- milliseconds, `valid_to` the first moment it no longer applies and NULL for no end. The conditions are NULL (or 0)
-- when there is none; the two least amounts are with VAT, one per currency. `id` is random for a discount added in the
-- admin: a visitor who has given a code holds the id in a cookie, so it must not be guessable. A discount that was
-- ever used is never deleted, only switched off (`active` 0): `discount_uses` refers to it. `revision` counts the
-- writes to the row and to the rows that belong to it.
CREATE TABLE discounts (
  id             TEXT    NOT NULL PRIMARY KEY,
  name_en        TEXT    NOT NULL,
  name_de        TEXT    NOT NULL,
  name_cs        TEXT    NOT NULL,
  kind           TEXT    NOT NULL,
  rate_bp        INTEGER CHECK (rate_bp BETWEEN 1 AND 10000),
  amount_czk     INTEGER CHECK (amount_czk > 0),
  application    TEXT    NOT NULL,
  code           TEXT    UNIQUE,
  audience       TEXT    NOT NULL,
  valid_from     INTEGER NOT NULL,
  valid_to       INTEGER CHECK (valid_to > valid_from),
  min_tracks     INTEGER CHECK (min_tracks > 0),
  min_czk        INTEGER CHECK (min_czk > 0),
  min_eur        INTEGER CHECK (min_eur > 0),
  first_order    INTEGER NOT NULL DEFAULT 0 CHECK (first_order IN (0, 1)),
  customer_limit INTEGER CHECK (customer_limit > 0),
  total_limit    INTEGER CHECK (total_limit > 0),
  stackable      INTEGER NOT NULL DEFAULT 0 CHECK (stackable IN (0, 1)),
  active         INTEGER NOT NULL DEFAULT 1 CHECK (active IN (0, 1)),
  created_at     INTEGER NOT NULL,
  revision       INTEGER NOT NULL DEFAULT 0
);

-- `rate_bp` off an order line of at least `min_tracks` tracks; the highest tier a line reaches applies.
CREATE TABLE discount_tiers (
  discount_id TEXT    NOT NULL REFERENCES discounts (id) ON DELETE CASCADE,
  min_tracks  INTEGER NOT NULL CHECK (min_tracks > 0),
  rate_bp     INTEGER NOT NULL CHECK (rate_bp BETWEEN 1 AND 10000),
  PRIMARY KEY (discount_id, min_tracks)
);

-- `role` is `discounted` (the discount takes from the service) or `required` (the service must be in the order).
CREATE TABLE discount_services (
  discount_id TEXT NOT NULL REFERENCES discounts (id) ON DELETE CASCADE,
  role        TEXT NOT NULL,
  service     TEXT NOT NULL,
  PRIMARY KEY (discount_id, role, service)
);

-- The chosen customers, by normalised address. Personal data: read for the admin and for the customer at the checkout,
-- never for a page.
CREATE TABLE discount_customers (
  discount_id TEXT NOT NULL REFERENCES discounts (id) ON DELETE CASCADE,
  email       TEXT NOT NULL,
  PRIMARY KEY (discount_id, email)
);
CREATE INDEX discount_customers_email ON discount_customers (email);

-- One row per order and discount in its price, written in one batch with the order. A use counts while its order is
-- neither cancelled nor refunded, so a payment that does not arrive returns it by itself. Whose it is, is the order's
-- `email`: an order made anonymous keeps its use and no longer says whose. `used_at` is NOT NULL on purpose: the
-- statement that adds a use computes NULL when a limit is reached, which undoes the whole batch, the order too.
CREATE TABLE discount_uses (
  order_id    TEXT    NOT NULL REFERENCES orders (id) ON DELETE CASCADE,
  discount_id TEXT    NOT NULL REFERENCES discounts (id),
  used_at     INTEGER NOT NULL,
  PRIMARY KEY (order_id, discount_id)
);
CREATE INDEX discount_uses_discount ON discount_uses (discount_id);

-- What a discount said after every write, as JSON of the `Discount` (`../../orders/discounts.ts`), so without its code
-- and its customers. Only ever added to, and kept when a discount is deleted: it is what was public once.
CREATE TABLE discount_history (
  discount_id TEXT    NOT NULL,
  data        TEXT    NOT NULL,
  at          INTEGER NOT NULL
);
CREATE INDEX discount_history_discount ON discount_history (discount_id, at);

-- 1767222000000 is 1 January 2026, 0:00 in Prague.
INSERT INTO discounts (id, name_en, name_de, name_cs, kind, rate_bp, application, audience, valid_from, first_order, customer_limit, stackable, created_at) VALUES
  ('quantity-5', 'Quantity discount', 'Mengenrabatt', 'Množstevní sleva', 'tiers', NULL, 'automatic', 'everyone', 1767222000000, 0, NULL, 1, 1767222000000),
  ('first-order', 'First order discount', 'Rabatt auf die erste Bestellung', 'Sleva na první objednávku', 'percent', 1000, 'offer', 'everyone', 1767222000000, 1, 1, 0, 1767222000000);

INSERT INTO discount_tiers (discount_id, min_tracks, rate_bp) VALUES ('quantity-5', 5, 500);

INSERT INTO discount_services (discount_id, role, service) VALUES
  ('quantity-5', 'discounted', 'mix'),
  ('quantity-5', 'discounted', 'mastering'),
  ('first-order', 'discounted', 'mix'),
  ('first-order', 'discounted', 'mastering'),
  ('first-order', 'discounted', 'ai-mix'),
  ('first-order', 'discounted', 'ai-mastering'),
  ('first-order', 'discounted', 'recording');

INSERT INTO discount_history (discount_id, at, data) VALUES
  ('quantity-5', 1767222000000, '{"id":"quantity-5","names":{"en":"Quantity discount","de":"Mengenrabatt","cs":"Množstevní sleva"},"value":{"kind":"tiers","tiers":[{"minTracks":5,"rateBp":500}]},"application":"automatic","audience":"everyone","validFrom":1767222000000,"services":["mix","mastering"],"requires":[],"firstOrder":false,"stackable":true,"active":true}'),
  ('first-order', 1767222000000, '{"id":"first-order","names":{"en":"First order discount","de":"Rabatt auf die erste Bestellung","cs":"Sleva na první objednávku"},"value":{"kind":"percent","rateBp":1000},"application":"offer","audience":"everyone","validFrom":1767222000000,"services":["mix","mastering","ai-mix","ai-mastering","recording"],"requires":[],"firstOrder":true,"customerLimit":1,"stackable":false,"active":true}');
