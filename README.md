# NSE S/R Analyst

A 100% free, browser-based app that downloads official NSE (National Stock Exchange of India)
F&O bhavcopy reports, derives **two support and two resistance levels near the previous close**
for the next trading day's intraday session, and **autonomously trains and selects an ML
model** through chronological validation and holdout testing. No paid data, no API keys, no server, no coding needed.

## What it does

1. **You pick a trading date** (and the instrument: NIFTY / BANKNIFTY / FINNIFTY / MIDCPNIFTY).
2. The app first tries to **download the official NSE F&O bhavcopy** through free public CORS proxies. If those proxies fail, open the direct NSE ZIP link in the app and import the downloaded `.zip` or `.csv` file (up to 25 MB). Imported and downloaded files are stored locally on your device and can be saved to disk or deleted.
3. The **nearest applicable option expiry is loaded automatically** — you can change it manually. Futures are selected separately and are never merged across expiries.
4. Candidate levels use the selected option expiry, its OI/volume, and the official UDiFF underlying close.
   Matching front-month futures OHLC is shifted by the same-session closing basis into the underlying price scale.
   **No pivot-point or standard formulas are used.**
5. A candidate-ranking model is evaluated over up to 90 trading sessions. It ranks levels only if it
   beats a simple baseline on the validation window with enough independent sessions; otherwise transparent heuristic
   ranking remains active. The separate holdout test is reported but never controls activation. The app picks up to two supports and two resistances near the close.
6. A **report is generated** (view in-app, download as `.txt` or `.csv`, delete when you like).

## How the ML part works (fully autonomous)

The app trains four candidate models on the same labelled dataset built from downloaded
historical bhavcopies: logistic regression, ridge regression, k-NN, and a small neural net.
A chronological 60% train / 20% validation / 20% test split is grouped by trading session and purges
boundary sessions. Each labelled sample uses previous-session features and next-session OHLC, so
no underlying session is shared between training, validation, and test dependencies. Scaling is fit on training data only;
models are selected using validation data only. The test window is reserved for final evaluation.
A model is activated only when validation accuracy beats the training-set majority baseline
by more than 5 percentage points, with at least 60 validation candidates across 10 independent sessions. The separate holdout test is used only for final reporting. This is a daily-OHLC proxy-label gate, not evidence of trading profitability.

The training label is only a daily-OHLC proxy: the next session's futures high/low range is shifted
using that session's closing futures/underlying basis, then tested for an intersection with the level
and a close on the expected side. This is not official underlying-index OHLC; the basis can vary
intraday. Daily data cannot prove an intraday rejection or the path price took. Model output is a relative ranking score on a 0–100 scale,
not a percentage probability or a trade signal.

## Data source

- NSE F&O bhavcopy (UDiFF format), free official archive:
  `https://nsearchives.nseindia.com/content/fo/BhavCopy_NSE_FO_0_0_0_YYYYMMDD_F_0000.csv.zip`
- NSE identifies the legacy F&O CSV bhavcopy as discontinued from July 8, 2024 and directs users to the UDiFF Common Bhavcopy Final ZIP. The parser recognises the UDiFF `LwPric` low-price and `UndrlygPric` underlying-price fields. Public CORS proxy availability is not guaranteed, so the app also supports direct manual ZIP/CSV import.
- Downloaded bhavcopies, generated reports and models are stored locally in your browser. The app uses free public CORS proxies to retrieve NSE archive files; those services can observe the request and your network address, but your saved files, reports and analysis are not uploaded.

## Deploy this repository to GitHub Pages (free)

This repository now includes a GitHub Actions deployment workflow. You do not need to create a
second repository, upload ZIP files, install a server, or pay for hosting.

1. Open this repository on GitHub and go to **Settings → Pages**.
2. Under **Build and deployment → Source**, select **GitHub Actions** and save.
3. Merge the reviewed changes into `main`. Every push to `main` then runs the
   **Deploy KimiSR to GitHub Pages** workflow automatically.
4. Open the repository's **Actions** tab. When that workflow is green, open its run summary and
   select the published `github-pages` URL.

GitHub Pages on GitHub Free requires a public repository. The first deployment happens only after
Pages is enabled and the changes have reached `main`.

## Run locally (optional, still no coding)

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
