# NSE S/R Analyst

A 100% free, browser-based app that downloads official NSE (National Stock Exchange of India)
F&O bhavcopy reports, derives **two support and two resistance levels near the previous close**
for the next trading day's intraday session, and **autonomously trains and selects the best ML
model** through walk-forward backtesting. No paid data, no API keys, no server, no coding needed.

## What it does

1. **You pick a trading date** (and the instrument: NIFTY / BANKNIFTY / FINNIFTY / MIDCPNIFTY).
2. The app **downloads the official NSE F&O bhavcopy** for that date free of charge and stores
   it locally on your device (you can save it to disk or delete it at any time).
3. The **nearest applicable option expiry is loaded automatically** — you can change it manually. Futures are selected separately and are never merged across expiries.
4. Candidate levels use the selected option expiry, its OI/volume, and the official UDiFF underlying close.
   Matching front-month futures OHLC is shifted by the same-session closing basis into the underlying price scale.
   **No pivot-point or standard formulas are used.**
5. A candidate-ranking model is evaluated over up to 90 trading sessions. It ranks levels only if it
   beats a simple baseline on a separate held-out test window; otherwise transparent heuristic
   ranking remains active. The app picks up to two supports and two resistances near the close.
6. A **report is generated** (view in-app, download as `.txt` or `.csv`, delete when you like).

## How the ML part works (fully autonomous)

The app trains four candidate models on the same labelled dataset built from downloaded
historical bhavcopies: logistic regression, ridge regression, k-NN, and a small neural net.
A chronological 60% train / 20% validation / 20% test split is grouped by trading session and purges
boundary sessions. Each labelled sample uses previous-session features and next-session OHLC, so
no underlying session is shared between training, validation, and test dependencies. Scaling is fit on training data only;
models are selected using validation data only. The test window is reserved for final evaluation.
A model is activated only when the held-out test accuracy beats the training-set majority baseline
by more than 5 percentage points, with at least 60 test candidates across 10 independent sessions. This is a daily-OHLC proxy-label gate, not evidence of trading profitability.

The training label is only a daily-OHLC proxy: the next session's futures high/low range is shifted
using that session's closing futures/underlying basis, then tested for an intersection with the level
and a close on the expected side. This is not official underlying-index OHLC; the basis can vary
intraday. Daily data cannot prove an intraday rejection or the path price took. Model output is a relative ranking score on a 0–100 scale,
not a percentage probability or a trade signal.

## Data source

- NSE F&O bhavcopy (UDiFF format), free official archive:
  `https://nsearchives.nseindia.com/content/fo/BhavCopy_NSE_FO_0_0_0_YYYYMMDD_F_0000.csv.zip`
- NSE identifies the legacy F&O CSV bhavcopy as discontinued from July 8, 2024 and directs users to the UDiFF Common Bhavcopy Final ZIP. The parser recognises the UDiFF `LwPric` low-price and `UndrlygPric` underlying-price fields. The browser reaches the archive through free public CORS proxies; proxy availability is not guaranteed.
- Raw files are stored in your browser's IndexedDB — nothing is uploaded anywhere.

## Deploy it yourself (no coding — 5 steps)

1. Create a GitHub account at https://github.com (free).
2. Click **New repository**, name it `nse-sr-analyst`, keep it **Public**, and create it.
3. On the repo page click **uploading an existing file**, then drag the **contents of this
   folder** (or upload the ZIP and use *Extract* — GitHub's web UI accepts a ZIP upload of
   the project files). Commit.
4. In the repo, go to **Settings → Pages**, and under *Build and deployment* choose
   **GitHub Actions** as the source.
5. Open the **Actions** tab, watch the *Build and deploy to GitHub Pages* workflow finish,
   then visit the URL it prints (e.g. `https://<your-username>.github.io/nse-sr-analyst/`).

From then on, every change pushed to `main` redeploys automatically.

## Run locally (optional, still no coding)

Install Node.js (free) from https://nodejs.org, then in this folder:

```bash
npm install
npm run dev
```

Run the automated engine and backtest checks with `npm test`. The CI workflow also runs lint,
production build and browser end-to-end tests.

and open http://localhost:3000. To create a production build: `npm run build` (output in `dist/`).

## Privacy

All data lives in your browser (IndexedDB / localStorage). Clearing site data removes
downloaded reports, generated reports and the trained model.

## Disclaimer

Levels are statistical estimates for research and education, not investment advice.
Trading in F&O involves substantial risk.
