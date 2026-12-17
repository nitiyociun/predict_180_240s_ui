# predict_fun_pulse

Bun HTTP server that receives live BTC prediction signals and places orders on [Predict.fun](https://predict.fun).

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

find src -type f -name "*.ts" | sort | while read f; do echo "===== $f ====="; cat "$f"; echo; done
find . \
  -type d \( -name node_modules -o -name .git \) -prune -o \
  -type f \
  ! -name ".DS_Store" \
  ! -name ".env" \
  ! -name "*.lock" \
  -print | sort | while read -r f; do
    echo ""
    echo "========================================"
    echo "===== $f ====="
    echo "========================================"
    cat "$f"
    echo ""
done

bun install
cp .env.example .env
bun start
```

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
| `bun run order UP 1`             | Place a manual UP order for 1 USDT |
| `bun run order DOWN 1`           | Place a manual DOWN order for 1 USDT |
| `bun run fix`                   | Auto-fix lint and format issues |
| `bun run check`                 | Check lint and format without writing |
| `npx prettier --write "**/*.{html,css,js}"` | Format all HTML files           |

## Routes

### `GET /`

Returns a Coming Soon page.

### `POST /order`

Receives a live prediction payload. Authenticate with `Authorization: Bearer <API_TOKEN>`; the token is configured in `.env`.

The request must use `snapshot_seconds` `180` or `240`, and `predict_direction` must be `UP` or `DOWN`. Both snapshots must meet `CONFIDENCE_THRESHOLD`. A 180s prediction must also be strictly above the configured 180s confidence floor. Duplicate orders for the same candle are rejected.

The app checks the active market and orderbook before placing an order. Gemini may review a candidate only when UT Bot conflicts with its direction or the candidate fails `MIN_EDGE`. An `ALLOW` can clear those two checks only. Confidence floors, `MAX_ENTRY_PRICE`, liquidity, and other execution checks remain enforced. If Gemini is unavailable or does not return `ALLOW`, the candidate stays skipped. A Gemini review does not guarantee an order; execution checks run again before placement.

```bash
curl -X POST http://localhost:3000/order \
  -H "Content-Type: application/json" \
  -H "Authorization: Bearer YOUR_API_TOKEN" \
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

**Common responses**

```json
{ "success": false, "error": "Unauthorized" }
```

```json
{ "success": false, "error": "Confidence 0.65 is below floor 0.7." }
```

## Gemini UT Bot review

When an accepted webhook conflicts with an active UT Bot signal or fails `MIN_EDGE`, the app can ask `gemini-3.5-flash-lite` to review the candidate using model confidence, current market, directional orderbook depth, entry estimate, expected return, and execution thresholds. Gemini may clear those two skips only. Confidence thresholds, `MAX_ENTRY_PRICE`, liquidity, and other execution checks remain enforced. For a minimum-edge approval, the execution expected return must be at least as strong as the reviewed estimate.

Put API keys in the ignored `.env.gemini.json` file at the project root:

```json
{
  "keys": [
    { "key": "YOUR_API_KEY_1", "daily_limit": 400 },
    { "key": "YOUR_API_KEY_2", "daily_limit": 400 }
  ]
}
```

## Environment

| Variable               | Description                                             |
| ---------------------- | ------------------------------------------------------- |
| `PORT`                 | Server port (default: `3000`)                           |
| `NETWORK`              | `mainnet` or `testnet` (default: `testnet`)             |
| `PREDICT_API_KEY`      | Required on mainnet                                     |
| `WALLET_PRIVATE_KEY`   | Signing wallet private key                              |
| `ORDER_AMOUNT_USDT`    | Order size in USDT (default: `1`)                       |
| `SERIES_SLUG`          | Market series slug (default: `btc-updown-5m`)           |
| `SLIPPAGE_BPS`         | Slippage in basis points (default: `100`)               |
| `CONFIDENCE_THRESHOLD` | Minimum confidence to place an order (default: `0.7`)   |
| `AUTO_APPROVE`         | Set `true` to auto-approve USDT allowance on-chain      |
| `DRY_RUN`             | Simulate orders without spending real USDT (default: `false`) |
| `UP_OUTCOME_NAME`      | Outcome name for UP (default: `UP`)                     |
| `DOWN_OUTCOME_NAME`    | Outcome name for DOWN (default: `DOWN`)                 |
| `DATABASE_URL`         | PostgreSQL connection string (e.g. `postgresql://user:pass@localhost:5432/predict_fun_pulse`) |

> **Insufficient allowance error?** Set `AUTO_APPROVE=true` in `.env` or manually approve USDT spend for your wallet on-chain.
