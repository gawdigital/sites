-- G.A.W.Studio, third schema (issue #29): the technicians and what each asks for a track. Same conventions as 0001.
-- From here on they are data, edited in the admin; the rows below are only where they start.

-- Technicians ----------------------------------------------------------------------------------------------------------

-- `id` is for good: orders (`order_lines.technician`, `order_work.technician`) and bookings (`technician_id`) keep it,
-- without a foreign key. So a technician is never deleted, only switched off (`active` 0): not offered any more, and
-- still named and scheduled where an order or a session refers to them. `weekly_capacity` is in load units, 1000 being
-- one plain mix track. `position` is the place in every list, ties by id. `revision` counts the writes to the row and
-- to the technician's prices: a write names the revision it read and does nothing when another came first.
CREATE TABLE technicians (
  id              TEXT    NOT NULL PRIMARY KEY,
  name            TEXT    NOT NULL,
  weekly_capacity INTEGER NOT NULL CHECK (weekly_capacity >= 0),
  position        INTEGER NOT NULL,
  active          INTEGER NOT NULL DEFAULT 1 CHECK (active IN (0, 1)),
  revision        INTEGER NOT NULL DEFAULT 0
);

-- The price of one track. No row: the technician does not offer the service in that currency. `service` is an id of
-- the services, which are still code (`../../orders/rules.ts`).
CREATE TABLE technician_prices (
  technician_id TEXT    NOT NULL REFERENCES technicians (id),
  service       TEXT    NOT NULL,
  currency      TEXT    NOT NULL,
  amount        INTEGER NOT NULL CHECK (amount > 0),
  PRIMARY KEY (technician_id, service, currency)
);

INSERT INTO technicians (id, name, weekly_capacity, position) VALUES
  ('libor', 'Libor', 6000, 1),
  ('nero', 'Nèro', 6000, 2),
  ('risto', 'Risto', 6000, 3);

INSERT INTO technician_prices (technician_id, service, currency, amount) VALUES
  ('libor', 'mix', 'EUR', 20000),
  ('libor', 'mix-preprocess', 'EUR', 40000),
  ('libor', 'mastering', 'EUR', 10000),
  ('libor', 'ai-mix', 'EUR', 5000),
  ('libor', 'ai-mastering', 'EUR', 2500),
  ('nero', 'mix', 'EUR', 30000),
  ('nero', 'mix-preprocess', 'EUR', 50000),
  ('risto', 'mastering', 'EUR', 18000);
