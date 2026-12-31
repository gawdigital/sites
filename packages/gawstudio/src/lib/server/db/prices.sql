-- The rest of both price lists: with the migrations alone the technicians are sold in euros only and recording in
-- crowns only, and the studio is not rented. Prices are data the admin edits, so this is no migration; it is run once on a new database, after all
-- of them (README, owner step 1). Without VAT, as the prices in 0003 and 0005, but for the rental
-- in crowns. The two AI-assisted services stay without a price in crowns.
--
-- Only a price with no history is added, so nothing the admin added, changed or removed is touched, and running it
-- again changes no price. The history of these starts at 0, as that of the first ones does in 0004 and 0005.

-- Libor's mix is 250 EUR; 0003 has the old store's 200 EUR. Only where that price was never changed (saving
-- the form with 200 in it is no change).
UPDATE technician_prices SET amount = 25000
  WHERE technician_id = 'libor' AND service = 'mix' AND currency = 'EUR' AND amount = 20000 AND includes_vat = 0
    AND NOT EXISTS (SELECT 1 FROM price_history WHERE technician_id = 'libor' AND service = 'mix' AND currency = 'EUR' AND at > 0);
UPDATE price_history SET amount = 25000
  WHERE technician_id = 'libor' AND service = 'mix' AND currency = 'EUR' AND amount = 20000 AND at = 0
    AND NOT EXISTS (SELECT 1 FROM price_history WHERE technician_id = 'libor' AND service = 'mix' AND currency = 'EUR' AND at > 0);

WITH added (technician_id, service, currency, amount) AS (VALUES
  ('libor', 'mix', 'CZK', 600000),
  ('libor', 'mix-preprocess', 'CZK', 960000),
  ('libor', 'mastering', 'CZK', 240000),
  ('nero', 'mix', 'CZK', 720000),
  ('nero', 'mix-preprocess', 'CZK', 1200000),
  ('risto', 'mastering', 'CZK', 430000)
)
INSERT INTO technician_prices (technician_id, service, currency, amount)
  SELECT technician_id, service, currency, amount FROM added
  WHERE NOT EXISTS (
    SELECT 1 FROM price_history AS past
    WHERE past.technician_id = added.technician_id AND past.service = added.service AND past.currency = added.currency
  )
  -- The prepared mix goes with a mix price of this file: the admin takes none without a mix, or below what it set.
  AND (service <> 'mix-preprocess' OR NOT EXISTS (
    SELECT 1 FROM price_history AS mix
    WHERE mix.technician_id = added.technician_id AND mix.service = 'mix' AND mix.currency = added.currency AND mix.at > 0
  ))
  ON CONFLICT DO NOTHING;
INSERT INTO price_history (technician_id, service, currency, amount, includes_vat, at)
  SELECT technician_id, service, currency, amount, includes_vat, 0 FROM technician_prices AS price
  WHERE NOT EXISTS (
    SELECT 1 FROM price_history AS past
    WHERE past.technician_id = price.technician_id AND past.service = price.service AND past.currency = price.currency
  );

WITH added (kind, currency, amount, includes_vat) AS (VALUES
  ('block', 'EUR', 13500, 0),
  ('day', 'EUR', 27000, 0),
  ('hour', 'EUR', 3500, 0),
  -- the studio without our technician; in crowns with VAT, so that the customer pays exactly that
  ('rental-block', 'CZK', 220000, 1),
  ('rental-block', 'EUR', 7500, 0),
  ('rental-day', 'CZK', 440000, 1),
  ('rental-day', 'EUR', 15000, 0)
)
INSERT INTO recording_prices (kind, currency, amount, includes_vat)
  SELECT kind, currency, amount, includes_vat FROM added
  WHERE NOT EXISTS (SELECT 1 FROM recording_price_history AS past WHERE past.kind = added.kind AND past.currency = added.currency)
  ON CONFLICT DO NOTHING;
INSERT INTO recording_price_history (kind, currency, amount, includes_vat, at)
  SELECT kind, currency, amount, includes_vat, 0 FROM recording_prices AS price
  WHERE NOT EXISTS (SELECT 1 FROM recording_price_history AS past WHERE past.kind = price.kind AND past.currency = price.currency);

-- So that a form of the admin opened before this cannot write the old lists back.
UPDATE technicians SET revision = revision + 1;
UPDATE price_lists SET revision = revision + 1 WHERE name = 'recording';
