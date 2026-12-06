# NSE S/R Analyst

A free, browser-based app that downloads official NSE (National Stock Exchange of India)
F&O bhavcopy reports and derives **two option-chain-evidence support and two resistance candidates**
near the reference close for the next verified F&O session. The production ranking is a transparent
heuristic; ML is deliberately disabled because candidate-level proxy-label metrics have not yet
validated published S1/S2/R1/R2 performance. It uses a small free download relay for NSE's archive
because browsers cannot reliably read cross-origin archive files directly. This is a research tool,
not a trade signal or a verified seller-identification product.

## What it does

1. **You pick a trading date** (and the instrument: NIFTY / BANKNIFTY / FINNIFTY / MIDCPNIFTY).
2. The app first requests the **official NSE F&O UDiFF bhavcopy** through the NSE-only download relay. The relay tries both official NSE archive hosts, validates the ZIP response, retries transient failures, and briefly caches the public archive in memory. If the relay cannot reach NSE, the browser tries three public CORS-proxy fallbacks concurrently with short timeouts. You can always open the official NSE ZIP link in the app and import the downloaded `.zip` or `.csv` file (up to 25 MB). Imported and downloaded files are stored locally on your device and can be saved to disk or deleted.
3. The **nearest applicable option expiry is loaded automatically** — you can change it manually. CE and PE contracts remain separated by side and expiry.
4. Candidate levels use selected-expiry option OI, OI change, side-specific option volume, and the official UDiFF underlying close. Published S/R candidates are not created from futures OHLC or max pain.
5. The production selector uses a transparent heuristic ranking score. S1/S2 and R1/R2 are the nearer/farther ranks among the selected candidates; the score is not a probability. Multi-session OI persistence is experimental and must not be treated as validated production evidence. ML remains disabled.
6. A **report is generated** (view in-app, download as `.txt` or `.csv`, delete when you like).

## Ranking and validation status

The production heuristic combines four provisional evidence families: same-side OI concentration (35%),
positive same-side OI change (25%), same-side traded option volume (20%), and proximity (20%).
These weights are engineering defaults, not statistically optimized parameters. OI concentration and
positive OI change do not prove that a seller initiated a position. Aggregate UDiFF OI/volume cannot
identify buyer-versus-seller initiation or the writer.

ML is disabled. Earlier candidate-level model metrics did not validate the published rank ordering.
The app's historical touch/close-side evaluation still uses a basis-shifted futures OHLC proxy, not
official NIFTY index OHLC; it cannot establish intraday rejection, path, or trading profitability.
Do not interpret the relative 0–100 score as a calibrated probability.

OI-persistence windows (5/10/20 sessions) are experimental. They require exactly the requested number
of prior official sessions for the same expiry and fail rather than silently falling back to baseline.
No persistence setting should be promoted until a predeclared chronological holdout comparison beats
the baseline on independent sessions with adequate sample size.

## Release limitations

- The versioned calendar currently contains verified 2026 dates only. An unlisted year fails closed;
  do not invent 2027 holidays or treat every weekday as a trading session.
- Historical S1/S2/R1/R2 performance has not passed a complete official-data validation gate.
- Historical touch/hold labels are futures-range proxies until an official index OHLC series is integrated.
- Seller/writer identity is not observable from aggregate per-strike UDiFF OI and volume.
- The free Render relay may sleep when idle; initial downloads can be delayed. Manual official ZIP/CSV import remains available.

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
