# KimiSR quality review and handover

Review date: 4 December 2026  
Verified code revision: `5714e6e3f317eec05936bb344a8fe79c7c02cd87`  
Working branch: `fix/quant-data-backtest-correctness`  
Pull request: [#1 – Fix NSE data handling and backtest validation](https://github.com/naveenm2020it-glitch/kimiSR/pull/1)

## Correctness work completed

- The parser handles the current NSE UDiFF F&O ZIP, including `BizDt`, `LwPric`, `UndrlygPric`, and futures rows whose strike and option-type fields are blank. It also covers legacy `FUTIDX` / `XX` futures rows, malformed dates, invalid negative OI, ZIP corruption, and no-trade option rows with valid OI. Mixed-session files and duplicate contract rows are now rejected rather than silently dropped or double-counted.
- CE and PE OI, OI change, and volume remain separate. Option expiries are never combined. Rising OI is not represented as proof that sellers initiated trades.
- Max-pain payout directions are corrected. An incomplete one-sided option chain is rejected rather than producing a misleading max-pain result.
- Option levels use the UDiFF underlying close. Futures OHLC is shifted by the same-session futures/underlying closing basis and remains an approximation, not official index OHLC.
- Live analysis and backtests use the same nearest-candidate selection and per-side candidate limits. The feature vector derives the strike interval from the selected expiry's observed strike grid, covering MIDCPNIFTY 25-point intervals and FINNIFTY's different near-/mid-/far-month intervals.
- The built-in F&O calendar includes the 15 weekday holidays in NSE circular NSE/FAOP/71777 and the Sunday 8 November 2026 Muhurat session confirmed in NSE circular NSE/FAOP/76940. Downloads/backtests for dates outside the covered 2026 calendar now fail clearly instead of guessing weekdays. The UI still opens in a later year without crashing, but requires the calendar to be updated before downloading or analysis.
- Failed expected-session downloads are treated as data gaps. Analysis no longer jumps over a failed previous session; backtests reject a missing latest session and refuse to silently run with fewer sessions than requested.
- Backtests use chronological train/validation/test partitions with purged dependency boundaries. Scaling is fit on training rows, model choice uses validation rows, and the validation partition selects the model and controls the activation gate; the separate test partition is used only for final reporting and never controls activation. Missing scheduled sessions are inferred from the verified calendar even if the caller omits its unavailable-date list; duplicate dates and provider responses for the wrong requested date are rejected. After evaluation, the selected model architecture is refit on all completed labelled history for future inference.
- Saved models are instrument-specific. Schema version 8 validates parameter dimensions, feature names, dates, scaler values, model age and instrument, and persists validation-gate and holdout-test sample/session counts separately. Models trained on future dates, older than seven calendar days, or from earlier schemas are rejected. Ridge threshold calibration now considers both all-positive and all-negative classifiers and evaluates only valid boundaries between distinct fitted values. The model is used only with the nearest expiry it was trained against.
- Analysis stops when previous-session data or its underlying close is missing. Async request cancellation protects displayed results and report persistence. Starting a new download or manual import clears stale analysis results. CSV output includes selected S1/S2/R1/R2 ranks.
- If the public CORS proxies fail, users can open the official NSE ZIP URL and import a `.zip` or `.csv` file up to 25 MB. The parser validates the selected session and saves the imported file in IndexedDB for cache-first analysis and later deletion.
- PWA paths and offline navigation support GitHub Pages repository-subpath hosting. File storage uses IndexedDB transactions.

## Automated verification

Pull-request quality workflow passed for code revision `5714e6e3f317eec05936bb344a8fe79c7c02cd87` (the workflow regenerates and tests the patched lockfile before `npm ci`):

| Check | Result |
|---|---|
| Clean `npm ci` | Passed |
| Full dependency audit gate | Passed: 0 vulnerabilities after the Workbox `glob` override and lockfile regeneration |
| Production dependency audit | Passed: 0 vulnerabilities |
| ESLint | Passed |
| Parser, engine and backtest regression tests | Passed |
| TypeScript and Vite production build | Passed |
| Playwright browser end-to-end test | Passed |
| Production build artifact upload | Passed |

Quality workflow: [Pull-request run #377](https://github.com/naveenm2020it-glitch/kimiSR/actions/runs/47312394345)  
GitHub Pages PR build: [Run #124](https://github.com/naveenm2020it-glitch/kimiSR/actions/runs/47312394352). The build and Pages artifact upload passed; deployment was skipped because this change is still an unmerged PR.

Regression tests cover UDiFF parsing, legacy and blank-field futures rows, ZIP and corrupt-proxy fallback, valid no-trade OI, negative OI rejection, duplicate contract rejection, mixed-session file rejection, real calendar-date validation, option-expiry isolation, max-pain direction, incomplete option chains, same-side OI/volume, futures/underlying basis adjustment, 2026 F&O holidays, the Muhurat special session, rejection of unsupported calendar years, missing-session gaps, Tuesday expiry fixtures, MIDCPNIFTY/FINNIFTY strike intervals, nearest-candidate symmetry, train/validation/test purging, full-window download requirements, future/stale model rejection, malformed stored models, ridge all-positive/all-negative threshold calibration and final model refitting.

The Playwright suite uses synthetic UDiFF ZIPs, not a live NSE download. It exercises a deliberately corrupt first proxy response followed by a valid second-proxy response, manual ZIP import, cache-first reload and level generation, backtest flow, report view/delete, file save/delete, 375px mobile layout, PWA manifest scope and offline app-shell reload.

Production build artifact: [kimiSR-production-build](https://github.com/naveenm2020it-glitch/kimiSR/actions/runs/47305440443/artifacts/15826096729)  
Artifact SHA-256: `ca5d15dd117fc8ac673e7843bd774a5f2f733d2d748493f8786c2fce75c00f50`  
Artifact expiry: 3 January 2027.

## Dependency security

The full and production dependency audits both report zero vulnerabilities after overriding only Workbox's transitive `glob` dependency to patched `14.0.7`; the regenerated lockfile resolves `minimatch` to patched `11.0.10`. `vite-plugin-pwa` was not downgraded. The CI gate now fails on any vulnerability severity, including moderate and low findings.

## Known limitations

- A live download from the official NSE archive through the free public CORS proxies remains unverified. Chromium live-smoke run [#47312021614](https://github.com/naveenm2020it-glitch/kimiSR/actions/runs/47312021614) failed before parsing: `proxy.cors.dev` returned HTTP 520, AllOrigins returned HTTP 408, and CodeTabs failed at fetch. The live smoke workflow is now manually dispatched so intermittent third-party proxy failures do not make the normal PR quality gate red. Manual ZIP import, local cache reload and analysis pass synthetic browser tests; verify a real NSE ZIP download/import on an actual device before relying on automatic retrieval.
- The embedded holiday/special-session calendar covers 2026 only. On 4 December 2026, the official NSE holiday page showed the 2026 holiday schedule and I found no authoritative 2027 F&O holiday circular. Do not infer 2027 closures from weekdays or secondary calendars; unsupported years remain deliberately rejected until NSE publishes the official F&O calendar. See [NSE holiday page](https://www.nseindia.in/resources/exchange-communication-holidays) and [2026 F&O circular NSE/FAOP/71777](https://nsearchives.nseindia.com/content/circulars/FAOP71777.pdf).
- Futures OHLC basis adjustment is only a proxy for underlying index OHLC. Daily bars cannot establish intraday rejection, seller identity, execution quality or profitability.
- Model proxy-label accuracy is not a calibrated probability or evidence of trading profitability.
- Mobile verification is a 375px browser viewport test, not physical-device testing across Android/iOS browsers.

## NSE references used for validation

- [NSE F&O trading holidays for 2026, circular NSE/FAOP/71777](https://nsearchives.nseindia.com/content/circulars/FAOP71777.pdf)
- [NSE 2026 Muhurat session, circular NSE/FAOP/76940](https://archives.nseindia.com/content/circulars/FAOP76940.pdf)
- [NSE index-option strike intervals](https://nsearchives.nseindia.com/web/sites/default/files/inline-files/Strike%20Interval.pdf)
- [NSE contract specifications and Tuesday expiry rules](https://betanseapi.nseindia.com/static/products-services/equity-derivatives-contract-specifications)

## Release state

PR #1 remains open and unmerged. The verified changes are isolated on `fix/quant-data-backtest-correctness`; `main` has not been changed. Do not merge until the live NSE retrieval limitation is accepted or the official ZIP download/import path is verified on a real user device. The GitHub Pages PR build produces an artifact but does not deploy while the PR is unmerged.
