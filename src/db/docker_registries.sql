CREATE TABLE docker_registries (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    name TEXT NOT NULL CHECK(length(name) BETWEEN 1 AND 128),
    download_url TEXT NOT NULL COLLATE NOCASE UNIQUE,
    protocol TEXT NOT NULL CHECK(protocol IN ('https', 'http')),
    auth_enabled INTEGER NOT NULL DEFAULT 0 CHECK(auth_enabled IN (0, 1)),
    username TEXT NOT NULL DEFAULT '',
    password_encrypted TEXT NOT NULL DEFAULT '' CHECK(password_encrypted = '' OR password_encrypted GLOB 'sealed1:*'),
    status TEXT NOT NULL DEFAULT 'unknown' CHECK(status IN ('unknown', 'online', 'failed')),
    last_checked_at INTEGER,
    created_at INTEGER NOT NULL DEFAULT (unixepoch()),
    updated_at INTEGER NOT NULL DEFAULT (unixepoch()),
    CHECK(auth_enabled OR (username = '' AND password_encrypted = ''))
);

INSERT INTO docker_registries (name, download_url, protocol)
VALUES ('Docker Hub', 'docker.io', 'https');
