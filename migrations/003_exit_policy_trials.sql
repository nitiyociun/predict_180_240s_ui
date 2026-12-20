-- Paper-only exit comparisons. Apply before starting the updated UI worker.
CREATE TABLE IF NOT EXISTS exit_policy_trials (
  order_id TEXT PRIMARY KEY REFERENCES orders(id),
  market_id TEXT NOT NULL,
  candle_open_ts BIGINT NOT NULL,
  direction TEXT NOT NULL CHECK (direction IN ('UP', 'DOWN')),
  ends_at TIMESTAMPTZ NOT NULL,
  cost_usdt DOUBLE PRECISION NOT NULL CHECK (cost_usdt > 0),
  net_shares DOUBLE PRECISION NOT NULL CHECK (net_shares > 0),
  candle_open_price DOUBLE PRECISION,
  signal_price_btc DOUBLE PRECISION,
  exit_k DOUBLE PRECISION NOT NULL,
  initial_signal TEXT NOT NULL,
  started_at_ms BIGINT NOT NULL,
  current_exit JSONB,
  confirmed_exit JSONB,
  coverage_incomplete BOOLEAN NOT NULL DEFAULT FALSE,
  monitoring_finished BOOLEAN NOT NULL DEFAULT FALSE,
  observer_id TEXT,
  lease_until TIMESTAMPTZ,
  settlement_direction TEXT,
  hold_pnl DOUBLE PRECISION,
  current_pnl DOUBLE PRECISION,
  confirmed_pnl DOUBLE PRECISION,
  resolved_at TIMESTAMPTZ,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);
CREATE INDEX IF NOT EXISTS idx_exit_policy_trials_pending
  ON exit_policy_trials (ends_at) WHERE resolved_at IS NULL;

-- Each policy uses the same entry. Exclude incomplete observations and missing
-- quotes from comparisons; counts expose the amount of usable data.
CREATE OR REPLACE VIEW exit_policy_comparison AS
WITH paired AS (
  SELECT t.order_id, t.ends_at, p.policy, p.pnl
  FROM exit_policy_trials t
  CROSS JOIN LATERAL (VALUES
    ('hold', t.hold_pnl),
    ('current', t.current_pnl),
    ('confirmed_reversal', t.confirmed_pnl)
  ) p(policy, pnl)
  WHERE t.resolved_at IS NOT NULL AND NOT t.coverage_incomplete
    AND t.hold_pnl IS NOT NULL AND t.current_pnl IS NOT NULL
    AND t.confirmed_pnl IS NOT NULL
), equity AS (
  SELECT *, SUM(pnl) OVER (
    PARTITION BY policy ORDER BY ends_at, order_id ROWS UNBOUNDED PRECEDING
  ) AS balance
  FROM paired
), drawdowns AS (
  SELECT *, GREATEST(0, MAX(balance) OVER (
    PARTITION BY policy ORDER BY ends_at, order_id ROWS UNBOUNDED PRECEDING
  )) - balance AS drawdown
  FROM equity
)
SELECT policy, COUNT(*) AS trials, SUM(pnl) AS net_pnl_usdt,
       AVG(pnl) AS mean_pnl_usdt, MIN(pnl) AS worst_pnl_usdt,
       MAX(drawdown) AS max_drawdown_usdt,
       COUNT(*) FILTER (WHERE pnl < 0) AS losing_trials
FROM drawdowns GROUP BY policy;
