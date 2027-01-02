CREATE TABLE IF NOT EXISTS schedule_library (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    name TEXT NOT NULL UNIQUE,
    revision INTEGER NOT NULL DEFAULT 1,
    payload TEXT NOT NULL DEFAULT ''
);
CREATE TABLE IF NOT EXISTS schedule_delivery (
    schedule_id INTEGER PRIMARY KEY REFERENCES schedules(id) ON DELETE CASCADE,
    retries INTEGER NOT NULL CHECK(retries BETWEEN 0 AND 5)
);
CREATE TABLE IF NOT EXISTS schedule_mirrors (
    schedule_id INTEGER NOT NULL REFERENCES schedules(id) ON DELETE CASCADE,
    target_id INTEGER NOT NULL REFERENCES backup_targets(id),
    PRIMARY KEY(schedule_id,target_id)
);
CREATE TABLE IF NOT EXISTS backup_mirrors (
    record_id INTEGER NOT NULL REFERENCES backup_records(id) ON DELETE CASCADE,
    target_id INTEGER NOT NULL REFERENCES backup_targets(id),
    remote TEXT NOT NULL DEFAULT '',
    PRIMARY KEY(record_id,target_id)
);
