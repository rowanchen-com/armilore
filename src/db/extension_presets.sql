CREATE TABLE IF NOT EXISTS extension_presets (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    user_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
    name TEXT NOT NULL COLLATE NOCASE CHECK(length(name) BETWEEN 1 AND 64),
    extensions TEXT NOT NULL CHECK(json_valid(extensions) AND json_type(extensions)='array'),
    UNIQUE(user_id, name)
);
