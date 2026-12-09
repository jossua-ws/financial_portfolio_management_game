-- Custom and quick games next to the presets, what the list of games shows of each, and the refund of
-- an erased game.
--
-- `sessions` is referenced by other tables and migrations run inside a transaction with foreign keys
-- on, so it cannot be rebuilt: its columns are added, and replaced, one by one.

-- What the list of games shows of the period and of the instruments, copied from the scenario so that
-- listing games never has to parse one. The period is public: the player knows it from the start.
ALTER TABLE sessions ADD COLUMN start_date TEXT;
ALTER TABLE sessions ADD COLUMN end_date TEXT;
-- The instruments as the client sees them: a JSON array of { id, name, assetClass, quoteCcy }.
ALTER TABLE sessions ADD COLUMN instruments_json TEXT;

-- The games stored so far are all presets: their period is the playable part of their scenario.
UPDATE sessions SET
  start_date = (
    SELECT json_extract(scenario.scenario_json, '$.days[' || sessions.start_index || ']')
    FROM session_scenarios AS scenario WHERE scenario.session_id = sessions.id
  ),
  end_date = (
    SELECT json_extract(scenario.scenario_json, '$.days[#-1]')
    FROM session_scenarios AS scenario WHERE scenario.session_id = sessions.id
  ),
  instruments_json = (
    SELECT json_extract(scenario.scenario_json, '$.instruments')
    FROM session_scenarios AS scenario WHERE scenario.session_id = sessions.id
  );

-- A custom or a quick game has no preset: the column loses its NOT NULL by being replaced.
ALTER TABLE sessions RENAME COLUMN preset_id TO preset_id_not_null;
ALTER TABLE sessions ADD COLUMN preset_id TEXT;
UPDATE sessions SET preset_id = preset_id_not_null;
ALTER TABLE sessions DROP COLUMN preset_id_not_null;

-- Added last, so that its check can hold the rules of the columns above: a preset game names its
-- preset and the other kinds do not, and no game is stored without its period and its instruments.
ALTER TABLE sessions ADD COLUMN kind TEXT NOT NULL DEFAULT 'preset' CHECK (
  kind IN ('preset', 'custom', 'quick')
  AND (kind = 'preset') = (preset_id IS NOT NULL)
  AND start_date IS NOT NULL
  AND end_date IS NOT NULL
  AND instruments_json IS NOT NULL
);

-- The ledger gains the kind 'refund': the stake of an erased game, given back in full.
-- An erased game is deleted and its two lines (stake, refund) stay, so `session_id` no longer
-- references `sessions`: it names a game that may be gone. Nothing references the ledger, so this
-- table can be rebuilt.
CREATE TABLE wallet_ledger_rebuilt (
  id         INTEGER PRIMARY KEY AUTOINCREMENT,
  kind       TEXT NOT NULL CHECK (kind IN ('welcome', 'topup', 'stake', 'payout', 'refund', 'live_buy', 'live_sell')),
  -- Signed: positive credits the wallet, negative debits it.
  amount_eur REAL NOT NULL,
  at         TEXT NOT NULL,
  session_id TEXT
) STRICT;

INSERT INTO wallet_ledger_rebuilt (id, kind, amount_eur, at, session_id)
SELECT id, kind, amount_eur, at, session_id FROM wallet_ledger ORDER BY id;

DROP TABLE wallet_ledger;
ALTER TABLE wallet_ledger_rebuilt RENAME TO wallet_ledger;

-- A game is staked once, and its stake is closed once: by the payout of the game or by its refund.
CREATE UNIQUE INDEX wallet_ledger_once_per_session ON wallet_ledger (session_id, kind) WHERE kind IN ('stake', 'payout', 'refund');
CREATE UNIQUE INDEX wallet_ledger_single_closing ON wallet_ledger (session_id) WHERE kind IN ('payout', 'refund');
CREATE UNIQUE INDEX wallet_ledger_single_welcome ON wallet_ledger (kind) WHERE kind = 'welcome';
