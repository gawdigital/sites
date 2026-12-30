-- How far a tour's request and its decision got, so that what an outage or a stopped Worker cut short is told from what
-- is done: finished later, or taken back. `announced_at`: the studio's mail with the link went out; until then the
-- request does not count. `told_at`: the calendar has the decision and the visitor's mail about it went out.
ALTER TABLE tours ADD COLUMN announced_at INTEGER;
ALTER TABLE tours ADD COLUMN told_at INTEGER;
