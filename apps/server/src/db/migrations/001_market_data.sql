-- Market data cache: the tradable universe (plus the FX series), its daily bars, and a log of provider fetches.

CREATE TABLE instruments (
  id              TEXT PRIMARY KEY,
  name            TEXT NOT NULL,
  -- 'fx' is the EUR/USD series: stored like an instrument, never tradable.
  asset_class     TEXT NOT NULL CHECK (asset_class IN ('stock_fr', 'stock_us', 'crypto', 'fx')),
  quote_ccy       TEXT NOT NULL CHECK (quote_ccy IN ('EUR', 'USD')),
  provider        TEXT NOT NULL,
  provider_symbol TEXT NOT NULL,
  exchange_tz     TEXT NOT NULL
) STRICT;

CREATE TABLE bars_daily (
  instrument_id TEXT NOT NULL REFERENCES instruments (id),
  -- Exchange-local calendar date, YYYY-MM-DD. Only finished days are stored.
  date          TEXT NOT NULL,
  o             REAL NOT NULL,
  h             REAL NOT NULL,
  l             REAL NOT NULL,
  c             REAL NOT NULL,
  volume        REAL NOT NULL,
  PRIMARY KEY (instrument_id, date)
) STRICT, WITHOUT ROWID;

-- One row per provider call. The successful rows double as the coverage map of the cache:
-- a date range that was fetched is known, including the days on which the market was closed.
CREATE TABLE fetch_log (
  id            INTEGER PRIMARY KEY AUTOINCREMENT,
  instrument_id TEXT NOT NULL REFERENCES instruments (id),
  provider      TEXT NOT NULL,
  from_date     TEXT NOT NULL,
  to_date       TEXT NOT NULL,
  fetched_at    TEXT NOT NULL,
  ok            INTEGER NOT NULL CHECK (ok IN (0, 1)),
  bar_count     INTEGER NOT NULL,
  error         TEXT
) STRICT;

CREATE INDEX fetch_log_coverage ON fetch_log (instrument_id, ok, from_date);
