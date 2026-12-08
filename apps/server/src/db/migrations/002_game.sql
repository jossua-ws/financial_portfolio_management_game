-- Game state: replay sessions, their command journal, their results, and the wallet ledger.

CREATE TABLE sessions (
  id            TEXT PRIMARY KEY,
  preset_id     TEXT NOT NULL,
  title         TEXT NOT NULL,
  status        TEXT NOT NULL CHECK (status IN ('active', 'finished')),
  stake_eur     REAL NOT NULL,
  -- Copied from the scenario and the state so that listing games never has to parse them.
  start_index   INTEGER NOT NULL,
  -- Length of the scenario calendar, warm-up history included.
  day_count     INTEGER NOT NULL,
  -- Index of the current day: the last one the player may see.
  day           INTEGER NOT NULL,
  -- Equity at the close of the current day.
  equity_eur    REAL NOT NULL,
  created_at    TEXT NOT NULL,
  finished_at   TEXT,
  -- The current state (engine `SessionState`), as JSON. Rewritten by every command.
  state_json    TEXT NOT NULL
) STRICT;

-- At most one game in progress.
CREATE UNIQUE INDEX sessions_single_active ON sessions (status) WHERE status = 'active';

CREATE INDEX sessions_created_at ON sessions (created_at);

-- The frozen scenario of a session (engine `Scenario`), as JSON: written once, never updated.
-- It holds the whole period, future included, and never leaves the server as is.
-- Kept out of `sessions` because it weighs hundreds of kilobytes and that row is rewritten by every command.
CREATE TABLE session_scenarios (
  session_id    TEXT PRIMARY KEY REFERENCES sessions (id),
  scenario_json TEXT NOT NULL
) STRICT;

-- Every command applied to a session, in order. The unique key is what makes a command idempotent:
-- a `cmd_id` that is already here is never applied again.
CREATE TABLE commands (
  id           INTEGER PRIMARY KEY AUTOINCREMENT,
  session_id   TEXT NOT NULL REFERENCES sessions (id),
  cmd_id       TEXT NOT NULL,
  type         TEXT NOT NULL CHECK (type IN ('place', 'cancel', 'advance', 'finish')),
  -- The engine `Command`, as JSON.
  payload_json TEXT NOT NULL,
  applied_at   TEXT NOT NULL,
  UNIQUE (session_id, cmd_id)
) STRICT;

-- Written once, in the transaction that finishes the session.
CREATE TABLE results (
  session_id       TEXT PRIMARY KEY REFERENCES sessions (id),
  final_equity_eur REAL NOT NULL,
  -- What went back to the wallet: the final equity rounded to the cent.
  payout_eur       REAL NOT NULL,
  metrics_json     TEXT NOT NULL,
  equity_json      TEXT NOT NULL,
  fills_json       TEXT NOT NULL
) STRICT;

-- Append-only. The balance is never stored: it is the sum of the amounts.
CREATE TABLE wallet_ledger (
  id         INTEGER PRIMARY KEY AUTOINCREMENT,
  kind       TEXT NOT NULL CHECK (kind IN ('welcome', 'topup', 'stake', 'payout', 'live_buy', 'live_sell')),
  -- Signed: positive credits the wallet, negative debits it.
  amount_eur REAL NOT NULL,
  at         TEXT NOT NULL,
  session_id TEXT REFERENCES sessions (id)
) STRICT;

-- A game is staked once and paid out once; the welcome gift is given once.
CREATE UNIQUE INDEX wallet_ledger_once_per_session ON wallet_ledger (session_id, kind) WHERE kind IN ('stake', 'payout');
CREATE UNIQUE INDEX wallet_ledger_single_welcome ON wallet_ledger (kind) WHERE kind = 'welcome';
