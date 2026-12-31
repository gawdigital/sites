-- G.A.W.Studio, eighth schema (issue #29): the calendars that block single services, and the deposit of the rental. Same
-- conventions as 0001.

-- Calendars of the studio's account beside its own (`STUDIO_CALENDAR`), which blocks everything and is not here. `id` is
-- the last part of the calendar's address: the rest of it names the account. `name` is the one it had when it was
-- saved. A service's column is 1 when the calendar's entries take its time (`recording` with our technician, `rental`
-- without, `tour`) or do not count into its delivery (`mix`, `mastering`). One that blocks nothing has no row.
CREATE TABLE blocking_calendars (
  id        TEXT    NOT NULL PRIMARY KEY,
  name      TEXT    NOT NULL,
  recording INTEGER NOT NULL DEFAULT 0 CHECK (recording IN (0, 1)),
  rental    INTEGER NOT NULL DEFAULT 0 CHECK (rental IN (0, 1)),
  tour      INTEGER NOT NULL DEFAULT 0 CHECK (tour IN (0, 1)),
  mix       INTEGER NOT NULL DEFAULT 0 CHECK (mix IN (0, 1)),
  mastering INTEGER NOT NULL DEFAULT 0 CHECK (mastering IN (0, 1)),
  CHECK (recording + rental + tour + mix + mastering > 0)
);

-- The one form they are edited in: a write names the revision it read and does nothing when another came first.
CREATE TABLE blocking_revision (
  id       INTEGER NOT NULL PRIMARY KEY CHECK (id = 1),
  revision INTEGER NOT NULL
);
INSERT INTO blocking_revision (id, revision) VALUES (1, 0);

-- What is held on the customer's card while the studio is rented without our technician, and let go afterwards. No row:
-- no deposit in that currency. It is no price, so no VAT. Edited with the recording prices, under their revision.
CREATE TABLE rental_deposit (
  currency TEXT    NOT NULL PRIMARY KEY,
  amount   INTEGER NOT NULL CHECK (amount > 0)
);
INSERT INTO rental_deposit (currency, amount) VALUES ('CZK', 1000000), ('EUR', 40000);
