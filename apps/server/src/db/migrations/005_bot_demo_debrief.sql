-- Milestone 2: a bot beside the player, the commented demonstration, a richer result, and the
-- analysis an AI may write at the end of a game.
--
-- Everything here is added: no existing column and no existing row is rewritten.

-- The opponent of a game: NULL for a game played alone, else the parameters of its bot (the engine's
-- `BotProfile`, its `id` included) as JSON. They are frozen here when the game is created: the bot's
-- play is recomputed from the scenario and from these numbers, never stored, so a later retuning of
-- the profiles must not change the curve of a game in progress.
ALTER TABLE sessions ADD COLUMN opponent_json TEXT CHECK (opponent_json IS NULL OR json_valid(opponent_json));
-- The opponent's return over the days played, in percent, written when the game ends: the list of
-- games shows it without replaying the bot. NULL before, without opponent, and for a void game.
ALTER TABLE sessions ADD COLUMN opponent_return_pct REAL;

-- What a finished game reveals beyond its figures, as JSON: the player's final positions, every
-- order, the buy-and-hold benchmark, the opponent's play and the findings of the detectors. Written
-- with the result, in the transaction that ends the game, so that it never changes afterwards.
-- NULL for the games finished before this migration: theirs is computed when it is asked for.
ALTER TABLE results ADD COLUMN details_json TEXT CHECK (details_json IS NULL OR json_valid(details_json));

-- The commented demonstration: the bot plays a fixed period and the player watches.
-- A demonstration is not a game: it stakes nothing, never touches the wallet, is not listed, and can
-- run beside a game in progress. That is why it has its own table: nothing that reads `sessions`
-- (the one-game-at-a-time rule, the top-up lock, the list of games) can ever take it for a game.
-- There is at most one row: starting a demonstration deletes the previous one.
CREATE TABLE demos (
  id            TEXT PRIMARY KEY,
  -- The period being shown: an id of the catalogue (sessions/demos.ts).
  demo_id       TEXT NOT NULL,
  title         TEXT NOT NULL,
  -- The bot's parameters (engine `BotProfile`), frozen like those of an opponent.
  profile_json  TEXT NOT NULL CHECK (json_valid(profile_json)),
  -- What the bot starts with. Taken from nowhere.
  stake_eur     REAL NOT NULL,
  status        TEXT NOT NULL CHECK (status IN ('active', 'finished')),
  -- Index of the current day. The bot's books on that day are recomputed, never stored.
  day           INTEGER NOT NULL,
  -- The ids of the last commands applied, oldest first, as a JSON array of texts. One of them sent
  -- again (a lost answer, a reconnection) is answered with the snapshot instead of being applied
  -- twice. Only the last few are kept (sessions/demoGames.ts): a retry is always a recent command.
  recent_cmd_ids TEXT NOT NULL CHECK (json_valid(recent_cmd_ids) AND json_type(recent_cmd_ids) = 'array'),
  created_at    TEXT NOT NULL,
  -- The frozen scenario (engine `Scenario`), future included: it never leaves the server as is.
  scenario_json TEXT NOT NULL
) STRICT;

-- The analysis an AI wrote, or is writing, for a finished game. A game without a row has only the
-- analysis written by rules, which is computed and never stored.
CREATE TABLE debriefs (
  session_id   TEXT PRIMARY KEY REFERENCES sessions (id),
  -- pending: asked, not answered yet. done: `content_json` holds it. failed: `failure` says why.
  state        TEXT NOT NULL CHECK (state IN ('pending', 'done', 'failed')),
  -- Who was asked: 'anthropic' or 'openai_compatible'.
  provider     TEXT NOT NULL,
  -- The model that was asked, then the one that answered.
  model        TEXT,
  -- The protocol's `DebriefContent`, as JSON.
  content_json TEXT CHECK (content_json IS NULL OR json_valid(content_json)),
  -- A code of the protocol's `AiFailure`. Never the provider's own words.
  failure      TEXT,
  requested_at TEXT NOT NULL,
  updated_at   TEXT NOT NULL,
  CHECK ((state = 'done') = (content_json IS NOT NULL)),
  CHECK ((state = 'failed') = (failure IS NOT NULL))
) STRICT, WITHOUT ROWID;
