# Paper exit-policy comparison

Apply `migrations/003_exit_policy_trials.sql` before starting the updated
application. It adds a table and a comparison view. For example, from the UI
project directory with the intended database in `.env`

```bash
docker run --rm --platform linux/arm64 --env-file .env \
  -v "$(pwd):/work:ro" postgres:19 \
  sh -c 'psql "$DATABASE_URL" -v ON_ERROR_STOP=1 -f /work/migrations/003_exit_policy_trials.sql'
```

`LIVE_ENTRIES_PAUSED` defaults to `true`. New signals are routed to paper
execution while paused, even when `DRY_RUN=false`. Setting it to `false`
explicitly permits live entries when `DRY_RUN=false`. New entries settle at
expiry. Existing pending positions retain their existing exit and settlement
recovery behavior. Review the risk of holding to expiry before permitting
live entries. Changing a local file does not change a running deployment.

A paper entry is compared against three policies using the same cost and net
shares.

- `hold` keeps the position until market resolution.
- `current` observes the existing price-level and candle-5 reversal rules.
- `confirmed_reversal` observes only confirmed candle-5 reversals, with no
  price-level exit.

The observer estimates sell proceeds from available bid depth and the market
fee at the trigger. These are simulated quotes, not guaranteed fills. A failed
quote produces no exit PnL. Missing feed coverage, long polling gaps, and
restarts mark a trial incomplete. The market outcome is still retrieved after
an early simulated exit. The comparison view includes only complete trials
with all three PnL values.

```sql
SELECT * FROM exit_policy_comparison ORDER BY policy;
SELECT coverage_incomplete, monitoring_finished, COUNT(*)
FROM exit_policy_trials GROUP BY 1, 2;
```

Run one prediction worker for the experiment. The dashboard process can run alongside it. Observers use database leases to avoid recording the same trial twice. A confirmed fifth one-minute candle normally
closes at the five-minute market expiry, so the confirmed-only policy may
behave like holding. Review trigger counts and coverage before drawing
conclusions. Compare fresh chronological batches and drawdown as well as
total PnL. No policy is automatically promoted to live execution.
