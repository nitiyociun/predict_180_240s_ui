# predict_fun_pulse

Bun application that runs the independent Python BTC prediction CLI and places orders on [Predict.fun](https://predict.fun). The authenticated `POST /order` route remains available for external integrations.

## Setup

```bash
docker run --rm -it -v "$PWD:/workspace" -v "$HOME/.reverhost:/root/.reverhost" -w /workspace node:22-alpine sh

docker run --rm -it \
  -v "$PWD:/workspace" \
  -v "$HOME/.reverhost:/root/.reverhost" \
  -w /workspace \
  node:22-alpine sh -c \
  "npx ezhst deploy --project project-1d2aebe69f --app predict-fun-pulse-3a2935f1"
  
rever deploy --project project-1d2aebe69f --app predict-fun-pulse-v2-88a0c569

pgrep -af 'bun'
nohup bun run worker </dev/null > worker.log 2>&1 &
nohup bun run start </dev/null > server.log 2>&1 &

docker run --rm \
  --platform linux/arm64 \
  --env-file .env \
  -v "$(pwd):/output" \
  postgres:19 \
  sh -c 'psql "$DATABASE_URL" -v ON_ERROR_STOP=1 \
    -c "\copy orders TO /output/data/orders.csv CSV HEADER" \
    -c "\copy signals TO /output/data/signals.csv CSV HEADER" \
    -c "\copy exit_policy_trials TO /output/exit_policy_trials.csv CSV HEADER" \
    -c "\copy logs TO /output/data/logs.csv CSV HEADER"'

docker run --rm \
  --platform linux/arm64 \
  --env-file .env \
  -v "$(pwd)/data:/output" \
  postgres:19 \
  sh -c '
    DB_URL=$(printf "%s" "$DATABASE_URL" | sed "s/@localhost:/@host.docker.internal:/; s/@127.0.0.1:/@host.docker.internal:/; s/@0.0.0.0:/@host.docker.internal:/")
    psql "$DB_URL" -v ON_ERROR_STOP=1 \
      -c "\copy orders TO /output/orders.csv CSV HEADER" \
      -c "\copy signals TO /output/signals.csv CSV HEADER" \
      -c "\copy logs TO /output/logs.csv CSV HEADER"
  '

docker run --rm \
  -e TARGET_DATABASE_URL="$TARGET_DATABASE_URL" \
  -v "$PWD/data/backup:/backup:ro" \
  postgres:17.12 \
  pg_restore \
    --clean \
    --if-exists \
    --no-owner \
    --no-privileges \
    --exit-on-error \
    --verbose \
    -d "$TARGET_DATABASE_URL" \
    /backup/predict_db_dry_run-2026-12-13-1797177254.dump

find src -type f -name "*.ts" | sort | while read f; do echo "===== $f ====="; cat "$f"; echo; done
find . \
  \( -type d \( -name node_modules -o -name .git -o -name data \) -prune \) -o \
  \( -type f \
    ! -name ".DS_Store" \
    ! -name ".env" \
    ! -name ".env.*" \
    ! -name "*.lock" \
    ! -name "a.txt" \
    -print0 \) |
while IFS= read -r -d '' f; do
    printf '\n========================================\n'
    printf '===== %s =====\n' "$f"
    printf '========================================\n'
    cat -- "$f"
    printf '\n'
done

bun install
cp .env.example .env
bun start
```

### Python prediction integration

Set `PYTHON_PROJECT_PATH` to the Python repository root and `PYTHON_EXECUTABLE` to its virtual-environment interpreter. Both are required by `bun run worker`; if either is missing or blank, startup stops with an error naming the setting to add. Set `DATABASE_URL` separately in each project's `.env`: Bun uses its own database, while Python uses its own `.env` database. The worker removes Bun's `DATABASE_URL`, `PG*` variables, and any inherited values for keys declared in the Python project's `.env`, so Python loads its own settings. `bun run worker` starts `main.py live` with that project as its working directory and processes only valid prediction JSON lines from stdout. The Python process's stderr is discarded, so progress and diagnostic logs do not enter Bun logs. `bun run start` serves the dashboard and `/order` HTTP webhook but does not start Python, so it does not require these two settings.

The worker disables webhook delivery only for the Python process it launches, because the worker already consumes its stdout. Standalone Python runs can still use the configured webhook.

The Python payload is validated and passed to the existing order pipeline. An order is considered only when at least two model outputs are present and every model predicts the same `UP` or `DOWN` direction. Disagreement or `NO_TRADE` skips that snapshot. Existing gate checks, duplicate-candle protection, order execution, and PostgreSQL persistence remain in the shared order pipeline.

The `POST /order` receiver also accepts the multi-model `live_prediction.created` payload. Set `API_TOKEN` to a nonblank secret to enable the webhook, and include the matching `Authorization: Bearer <API_TOKEN>` header on each request. If `API_TOKEN` is unset or blank, the server still starts but `/order` is disabled and returns HTTP 503. Requests with a wrong or missing token when the webhook is enabled receive HTTP 401. The receiver reads predictions only from `predictions_by_model`, logs each allowed model as an individual log row, and ignores `models` and other extra fields. `LIVE_PREDICTIONS_MODEL_ALLOWLIST` is optional: set it to `classic_ta,stationary_flow` to accept only those `model_name` values; an empty value accepts all map entries. The same allowlist applies to Python CLI predictions. Trading still requires at least two allowed models to agree.

### Run trading services without an HTTP port

Use `bun run worker` to run the Python predictor, database persistence, UT Bot, settlement, and order execution without starting the Bun HTTP server. The worker does not bind `PORT` or accept `POST /order`; predictions reach trading directly from the Python CLI. Python may include both `models` and `predictions_by_model`; Bun reads `predictions_by_model` for consensus and ignores the extra array. Use `bun run start` separately when you also need the dashboard or inbound `/order` webhook. Running `start` and one `worker` together is supported: only the worker launches Python. If you accidentally start a second worker for the same project, it exits with a clear message instead of running another predictor/trader.

For a local background run, use `nohup bun run worker >> worker.log 2>&1 &`. In deployment, configure `bun run worker` as an always-on worker process with automatic restarts and no HTTP port or web health check. Use `bun start` when you need the dashboard or HTTP routes.

```bash
# Apply the schema to a fresh PostgreSQL database
psql "$DATABASE_URL" -f migrations/001_initial.sql

# Dump the database to a local SQL file
bash scripts/download-db.sh backup.sql
```


## Scripts

| Command                         | Description                    |
| ------------------------------- | ------------------------------ |
| `bun start`                     | Start the HTTP server          |
| `bun run worker`                | Run prediction and trading services without binding an HTTP port |
| `bun run order UP 1`             | Place a manual UP order for 1 USDT |
| `bun run order DOWN 1`           | Place a manual DOWN order for 1 USDT |
| `bun run fix`                   | Auto-fix lint and format issues |
| `bun run check`                 | Check lint and format without writing |
| `npx prettier --write "**/*.{html,css,js}"` | Format all HTML files           |

## Routes

### `GET /`

Returns a Coming Soon page.

### `POST /order`

Receives a live prediction payload. Places a market order if `predict_direction` is `UP` or `DOWN` and `confidence >= CONFIDENCE_THRESHOLD` (set in `.env`).

```bash
curl -X POST http://localhost:3000/order \
  -H "Content-Type: application/json" \
  -d '{
    "event": "live_prediction.created",
    "timestamp_utc": "2026-12-07T10:14:00.185331+00:00",
    "candle_open_ts": 1796638200000,
    "snapshot_seconds": 240,
    "predict_direction": "UP",
    "probability_up": 0.741,
    "confidence": 0.741,
    "threshold": 0.7,
    "model_type": "hist_gradient_boosting",
    "price_usdt": 47975.06,
    "snapshot_price_usdt": 47976.1,
    "candle_open_price": null
  }'
```

**Success**

```json
{ "success": true, "data": { "orderId": "...", "orderHash": "..." } }
```

**Skipped** (low confidence or invalid direction)

```json
{ "success": false, "error": "Confidence 0.65 is below threshold 0.7." }
```

## Environment

| Variable               | Description                                             |
| ---------------------- | ------------------------------------------------------- |
| `PORT`                 | Server port (default: `3000`)                           |
| `NETWORK`              | `mainnet` or `testnet` (default: `testnet`)             |
| `PREDICT_API_KEY`      | Mainnet API key; if blank, mainnet order execution and pending-order recovery are skipped (not required on testnet) |
| `WALLET_PRIVATE_KEY`   | Signing wallet key; if blank, predictions are logged but order execution and pending-order recovery are skipped |
| `ORDER_AMOUNT_USDT`    | Order size in USDT (default: `1`)                       |
| `SERIES_SLUG`          | Market series slug (default: `btc-updown-5m`)           |
| `SLIPPAGE_BPS`         | Slippage in basis points (default: `100`)               |
| `CONFIDENCE_THRESHOLD` | Minimum confidence to place an order (default: `0.7`)   |
| `AUTO_APPROVE`         | Set `true` to auto-approve USDT allowance on-chain      |
| `DRY_RUN`             | Simulate orders without spending real USDT (default: `false`) |
| `UP_OUTCOME_NAME`      | Outcome name for UP (default: `UP`)                     |
| `DOWN_OUTCOME_NAME`    | Outcome name for DOWN (default: `DOWN`)                 |
| `DATABASE_URL`         | PostgreSQL connection string (e.g. `postgresql://user:pass@localhost:5432/predict_fun_pulse`) |
| `API_TOKEN` | Optional Bearer token; if blank, `POST /order` is disabled with HTTP 503 |
| `PYTHON_PROJECT_PATH` | Absolute path to the independent Python prediction project |
| `PYTHON_EXECUTABLE` | Absolute path to that project's Python interpreter |
| `LIVE_PREDICTIONS_MODEL_ALLOWLIST` | Comma-separated model names to accept; blank accepts all |

> **Insufficient allowance error?** Set `AUTO_APPROVE=true` in `.env` or manually approve USDT spend for your wallet on-chain.
