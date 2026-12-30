-- G.A.W.Studio, fifth schema (issue #29): two price lists, one in crowns and one in euros, each set by hand; nothing is
-- converted. Same conventions as 0001. The technicians' prices are per currency already. Here a fixed discount gets
-- its amount in euros, and the recording prices, code until now, become data edited in the admin.

-- Discounts ------------------------------------------------------------------------------------------------------------

-- A discount of the kind `amount` has `amount_czk`, `amount_eur` (in cents) or both, off the price with VAT; an order in
-- a currency without one does not get it. `discount_history` has such a discount from before as `{"amount": n}`, in
-- haléře, which is read as crowns.
ALTER TABLE discounts ADD COLUMN amount_eur INTEGER CHECK (amount_eur > 0);

-- Recording ------------------------------------------------------------------------------------------------------------

-- `kind` is `block`, `day` or `hour` (of a free window); how long a block and a day are is still code
-- (`../../orders/rules.ts`). No row: not sold in that currency. `amount` and `includes_vat` as in `technician_prices`.
CREATE TABLE recording_prices (
  kind         TEXT    NOT NULL,
  currency     TEXT    NOT NULL,
  amount       INTEGER NOT NULL CHECK (amount > 0),
  includes_vat INTEGER NOT NULL DEFAULT 0 CHECK (includes_vat IN (0, 1)),
  PRIMARY KEY (kind, currency)
);

-- One row for a price list that belongs to nobody, `recording` so far. `revision` counts its writes, as that of a
-- technician does: a write names the revision it read and does nothing when another came first.
CREATE TABLE price_lists (
  name     TEXT    NOT NULL PRIMARY KEY,
  revision INTEGER NOT NULL DEFAULT 0
);

-- As `price_history` is for the technicians' prices: one row for every change, only ever added to.
CREATE TABLE recording_price_history (
  kind         TEXT    NOT NULL,
  currency     TEXT    NOT NULL,
  amount       INTEGER CHECK (amount > 0),
  includes_vat INTEGER NOT NULL CHECK (includes_vat IN (0, 1)),
  at           INTEGER NOT NULL
);
CREATE INDEX recording_price_history_price ON recording_price_history (kind, currency, at);

INSERT INTO price_lists (name) VALUES ('recording');

-- What they were as code.
INSERT INTO recording_prices (kind, currency, amount) VALUES
  ('block', 'CZK', 320000),
  ('day', 'CZK', 640000),
  ('hour', 'CZK', 80000);

INSERT INTO recording_price_history (kind, currency, amount, includes_vat, at)
  SELECT kind, currency, amount, includes_vat, 0 FROM recording_prices;
