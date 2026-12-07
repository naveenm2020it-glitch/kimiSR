# NSE S/R Analyst

A free, browser-based app that downloads official NSE (National Stock Exchange of India)
F&O bhavcopy reports and derives **two support and two resistance levels near the previous close**
for the next trading session. The live selector uses the nearest qualifying positive-OI PE strikes
for support and CE strikes for resistance. ML remains disabled; candidate-level models are informational
only until rank-level forward validation proves an improvement. It uses a small free download relay
for NSE's archive because browsers cannot reliably read cross-origin archive files directly.

## What it does

1. **You pick a trading date** (and the instrument: NIFTY / BANKNIFTY / FINNIFTY / MIDCPNIFTY).
2. The app first requests the **official NSE F&O UDiFF bhavcopy** through the NSE-only download relay. The relay tries both official NSE archive hosts, validates the ZIP response, retries transient failures, and briefly caches the public archive in memory. If the relay cannot reach NSE, the browser tries three public CORS-proxy fallbacks concurrently with short timeouts. You can always open the official NSE ZIP link in the app and import the downloaded `.zip` or `.csv` file (up to 25 MB). Imported and downloaded files are stored locally on your device and can be saved to disk or deleted.
3. The **nearest applicable option expiry is loaded automatically** — you can change it manually. Futures are selected separately and are never merged across expiries.
4. Candidate levels use the selected option expiry and official UDiFF underlying close. PE OI-positive strikes below the close nominate support; CE OI-positive strikes above the close nominate resistance. Only strikes within 2% of the close are eligible. The two nearest distinct strikes on each side are selected using observed strike-grid spacing. Futures OHLC is shown only as range context.
5. A four-factor evidence score remains visible for diagnostics, but it does **not** choose the published levels. Candidate-level ML comparisons are available for research; ML cannot change the selector until independent S1/S2/R1/R2 forward validation demonstrates added value over the previous method. **No pivot-point or standard formulas are used.**
6. A **report is generated** (view in-app, download as `.txt` or `.csv`, delete when you like).

## Model evaluation (research only; not used to select levels)

The app can train four candidate models on a labelled dataset built from downloaded
historical bhavcopies: logistic regression, ridge regression, k-NN, and a small neural net. These models do not select live levels.
A chronological 60% train / 20% validation / 20% test split is grouped by trading session and purges
boundary sessions. Each labelled sample uses previous-session features and next-session OHLC, so
no underlying session is shared between training, validation, and test dependencies. Scaling is fit on training data only;
models are selected using validation data only. The test window is reserved for final evaluation.
Candidate-level validation cannot activate ML. Published-rank validation must independently beat the previous weighted selector on new forward sessions before ML can be considered. This is a daily-OHLC proxy-label process, not evidence of intraday rejection or trading profitability.

The training label is only a daily-OHLC proxy: the next session's futures high/low range is shifted
using that session's closing futures/underlying basis, then tested for an intersection with the level
and a close on the expected side. This is not official underlying-index OHLC; the basis can vary
intraday. Daily data cannot prove an intraday rejection or the path price took. Any model score is a relative ranking score, not a percentage probability or a trade signal. The live four-factor evidence score is diagnostic only and is not used to select the nearest-OI levels.

## Data source

- NSE F&O bhavcopy (UDiFF format), free official archive:
  `https://nsearchives.nseindia.com/content/fo/BhavCopy_NSE_FO_0_0_0_YYYYMMDD_F_0000.csv.zip`
- NSE's reports page marks the legacy F&O CSV report discontinued from July 8, 2024 and identifies the UDiFF Common Bhavcopy Final ZIP as the supported report. The parser recognises the UDiFF `LwPric` low-price and `UndrlygPric` underlying-price fields.
- Downloaded bhavcopies, generated reports and models are stored locally in your browser. The relay only fetches the requested public NSE archive and keeps a short-lived in-memory copy; it does not store user reports, models, or analysis. If the relay is unavailable, fallback proxy providers can observe the archive request and network address. The app also supports direct manual ZIP/CSV import.

## Live hosting (Render)

**Open the live app:** https://kimi-sr-analyst.onrender.com

The frontend is a **free Render Static Site**. A separate **free Render web service** fetches only allow-listed NSE UDiFF archive URLs for the frontend. Neither service stores user analysis data.

- Frontend: branch `main`, build `npm ci && npm run build`, publish directory `dist`.
- Download relay: branch `main`, build `npm ci`, start `node server/nse-relay.mjs`.
- The relay's browser CORS allowlist is limited to the live app and local test/development origins; it exposes only a fixed NSE archive route and is not a general-purpose URL proxy.
- Render free web services spin down after 15 minutes without traffic, so the first download after idle may take longer while the relay wakes. This is a hosting limitation, not a change in NSE data.
- Both services automatically deploy when their configured branch receives a commit.

Frontend dashboard: https://dashboard.render.com/static/srv-dc997fjrjlhs73bla3mg


## Run locally (optional)

Install Node.js (free) from https://nodejs.org, then in this folder run:

```bash
npm install
npm run dev
```

Open http://localhost:3000 in your browser. Run the automated engine and backtest checks with
`npm test`. GitHub Actions also runs lint, production build and browser end-to-end tests.
To create a production build manually, run `npm run build` (output in `dist/`).

## Privacy

All saved data lives in your browser (IndexedDB / localStorage). Clearing site data removes
downloaded or imported bhavcopies, generated reports and the trained model.

## Disclaimer

Levels are statistical estimates for research and education, not investment advice.
Trading in F&O involves substantial risk.
