-- Migration 001: initial schema for predict_fun_pulse (PostgreSQL)
-- Run once against an empty database:
--   psql "$DATABASE_URL" -f migrations/001_initial.sql

CREATE TABLE IF NOT EXISTS orders (
  id                    TEXT             PRIMARY KEY,
  event                 TEXT             NOT NULL,
  candle_open_ts        BIGINT           NOT NULL,
  snapshot_seconds      INTEGER          NOT NULL,
  direction             TEXT             NOT NULL,
  probability_up        DOUBLE PRECISION NOT NULL,
  confidence            DOUBLE PRECISION NOT NULL,
  threshold             DOUBLE PRECISION NOT NULL,
  order_amount_usdt     TEXT             NOT NULL,
  order_id              TEXT             NOT NULL,
  order_hash            TEXT             NOT NULL,
  execution_data        TEXT             NOT NULL,
  dry_run               INTEGER          NOT NULL DEFAULT 0,
  entry_price_per_share TEXT,
  shares_bought         TEXT,
  market_ends_at        TEXT,
  market_id             TEXT,
  result_status         TEXT,
  resolved_outcome      TEXT,
  gross_payout_usdt     TEXT,
  fee_usdt              TEXT,
  net_pnl_usdt          TEXT,
  roi_pct               TEXT,
  created_at            TEXT             NOT NULL,
  resolved_at           TEXT,
  model_type            TEXT,
  price_usdt            DOUBLE PRECISION,
  snapshot_price_usdt   DOUBLE PRECISION,
  candle_open_price     DOUBLE PRECISION,
  best_ask              DOUBLE PRECISION,
  best_bid              DOUBLE PRECISION,
  ask_liquidity_usdt    DOUBLE PRECISION,
  expected_return       DOUBLE PRECISION,
  signal_age_ms         INTEGER,
  book_fetch_ms         INTEGER,
  process_ms            INTEGER,
  config_json           TEXT,
  actual_price          DOUBLE PRECISION,
  actual_shares         DOUBLE PRECISION,
  actual_fee_usdt       DOUBLE PRECISION,
  actual_tx_hash        TEXT,
  slippage_pct          DOUBLE PRECISION,
  actual_match_json     TEXT
);

CREATE TABLE IF NOT EXISTS logs (
  id      BIGSERIAL        PRIMARY KEY,
  ts      TEXT             NOT NULL,
  tag     TEXT             NOT NULL,
  message TEXT             NOT NULL,
  data    TEXT,
  ref     TEXT,
  dry_run INTEGER,
  candle_open_ts BIGINT,
  snapshot_seconds INTEGER,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE INDEX IF NOT EXISTS idx_logs_tag_id  ON logs (tag, id);
CREATE INDEX IF NOT EXISTS idx_logs_ref     ON logs (ref, id);
CREATE INDEX IF NOT EXISTS idx_logs_dry_run ON logs (dry_run, id);

CREATE TABLE IF NOT EXISTS signals (
  id                  TEXT             PRIMARY KEY,
  created_at          TEXT             NOT NULL,
  candle_open_ts      BIGINT,
  snapshot_seconds    INTEGER,
  direction           TEXT,
  probability_up      DOUBLE PRECISION,
  confidence          DOUBLE PRECISION,
  model_type          TEXT,
  price_usdt          DOUBLE PRECISION,
  snapshot_price_usdt DOUBLE PRECISION,
  candle_open_price   DOUBLE PRECISION,
  outcome             TEXT             NOT NULL,
  reason              TEXT,
  order_row_id        TEXT,
  dry_run             INTEGER,
  market_id           TEXT,
  market_ends_at      TEXT,
  amount_usdt         DOUBLE PRECISION,
  entry_price         DOUBLE PRECISION,
  net_shares          DOUBLE PRECISION,
  fee_usdt            DOUBLE PRECISION,
  expected_return     DOUBLE PRECISION,
  shadow_status       TEXT,
  shadow_net_pnl      DOUBLE PRECISION,
  shadow_resolved_at  TEXT
);

CREATE INDEX IF NOT EXISTS idx_signals_created ON signals (created_at);
CREATE INDEX IF NOT EXISTS idx_signals_candle  ON signals (candle_open_ts);
