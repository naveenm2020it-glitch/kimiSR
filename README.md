# NSE S/R Analyst

A 100% free, browser-based app that downloads official NSE (National Stock Exchange of India)
F&O bhavcopy reports, derives **two support and two resistance levels near the previous close**
for the next trading day's intraday session, and **autonomously trains and selects the best ML
model** through walk-forward backtesting. No paid data, no API keys, no server, no coding needed.

## What it does

1. **You pick a trading date** (and the instrument: NIFTY / BANKNIFTY / FINNIFTY / MIDCPNIFTY).
2. The app **downloads the official NSE F&O bhavcopy** for that date free of charge and stores
   it locally on your device (you can save it to disk or delete it at any time).
3. The **nearest applicable expiry is loaded automatically** — you can change it manually.
4. Candidate levels are derived **purely from the NSE data** — open-interest walls, fresh
   option writing, volume hotspots, max pain and actual traded extremes.
   **No pivot-point or standard formulas are used.**
5. A machine-learning model (chosen by fully automatic backtesting over up to 90 trading days)
   scores every candidate and picks the **two best supports and two best resistances**, each
   near the previous day's close.
6. A **report is generated** (view in-app, download as `.txt` or `.csv`, delete when you like).

## How the ML part works (fully autonomous)

The app trains four candidate models on the same labelled dataset built from downloaded
historical bhavcopies: logistic regression, ridge regression, k-NN, and a small neural net.
A chronological walk-forward split (60% train / 20% validation / 20% test) scores each model
with an overfit penalty; **the best performer is kept automatically** and used for all future
level scoring. You never choose a model — if the winner only matches the naive baseline the
app says so honestly.

A "reaction" is defined as: on the next trading day, price trades to within 0.1% of the level
**and** respects it (support: closes back above; resistance: closes back below).

## Data source

- NSE F&O bhavcopy (UDiFF format), free official archive:
  `https://nsearchives.nseindia.com/content/fo/BhavCopy_NSE_FO_0_0_0_YYYYMMDD_F_0000.CSV`
- The browser reaches NSE through free public CORS proxies (with automatic fallbacks).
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

and open http://localhost:3000. To create a production build: `npm run build` (output in `dist/`).

## Privacy

All data lives in your browser (IndexedDB / localStorage). Clearing site data removes
downloaded reports, generated reports and the trained model.

## Disclaimer

Levels are statistical estimates for research and education, not investment advice.
Trading in F&O involves substantial risk.
