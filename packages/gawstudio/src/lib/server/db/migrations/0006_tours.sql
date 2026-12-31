-- A tour of the studio somebody asked for: half an hour that waits until the studio confirms or declines it from the
-- link in the mail it gets. What keeps the time taken is the event in the studio's calendar (its booking id is `id`);
-- the row is what the decision and the mails need. Deleted 30 days after the tour.
CREATE TABLE tours (
  id             TEXT    NOT NULL PRIMARY KEY,
  token_hash     TEXT    NOT NULL UNIQUE,
  status         TEXT    NOT NULL,
  start_at       INTEGER NOT NULL,
  end_at         INTEGER NOT NULL,
  created_at     INTEGER NOT NULL,
  decided_at     INTEGER,
  followed_up_at INTEGER,
  name           TEXT    NOT NULL,
  email          TEXT    NOT NULL,
  message        TEXT    NOT NULL,
  locale         TEXT    NOT NULL
);
CREATE INDEX tours_start ON tours (start_at);
