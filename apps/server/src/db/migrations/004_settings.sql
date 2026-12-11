-- The player's preferences: who writes the end-of-game analysis, and how a game starts.
--
-- One row per setting, its value as JSON. A setting without a row has its default, which lives in the
-- code (settings/service.ts): changing a default never needs a migration.
--
-- The API keys of the AI providers are NOT stored here. This file gets copied (trials, backups) and
-- can be shared; the keys stay in a separate file on the player's machine (settings/secretStore.ts).
CREATE TABLE settings (
  key        TEXT PRIMARY KEY,
  value_json TEXT NOT NULL CHECK (json_valid(value_json)),
  updated_at TEXT NOT NULL
) STRICT, WITHOUT ROWID;
