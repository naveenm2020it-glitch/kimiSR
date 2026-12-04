# KimiSR quality review and handover

Review date: 4 December 2026  
Verified application revision: `a4f659bf0d808057e0d1ce1d78996a3863693fd2`  
Working branch: `fix/quant-data-backtest-correctness`  
Pull request: [#1 – Fix NSE data handling and backtest validation](https://github.com/naveenm2020it-glitch/kimiSR/pull/1)

## Correctness work completed

- The parser handles the current NSE UDiFF F&O ZIP, including `BizDt`, `LwPric`, `UndrlygPric`, and futures rows whose strike and option-type fields are blank. It also covers legacy `FUTIDX` / `XX` futures rows, malformed dates, invalid negative OI, ZIP corruption, and no-trade option rows with valid OI.
- CE and PE OI, OI change, and volume remain separate. Option expiries are never combined. Rising OI is not represented as proof that sellers initiated trades.
- Max-pain payout directions are corrected. An incomplete one-sided option chain is rejected rather than producing a misleading max-pain result.
- Option levels use the UDiFF underlying close. Futures OHLC is shifted by the same-session futures/underlying closing basis and remains an approximation, not official index OHLC.
- Live analysis and backtests use the same nearest-candidate selection and per-side candidate limits. The feature vector derives the strike interval from the selected expiry's observed strike grid, which handles MIDCPNIFTY's 25-point grid and FINNIFTY's different near-/mid-/far-month intervals.
- The built-in F&O calendar includes the 15 weekday holidays in NSE's 2026 F&O holiday circular and the Sunday 8 November 2026 Muhurat session. A failed expected trading-session fetch is treated as a data gap. Analysis no longer jumps over a failed previous session; backtests reject a missing latest session and refuse to silently run with fewer sessions than requested.
- Backtests use chronological train/validation/test partitions with purged dependency boundaries. Scaling is fit on training rows, model choice uses validation rows, and the test partition is used only for final evaluation and the activation gate. After that evaluation, the selected model architecture is refit on all completed labelled history for future inference.
- Saved models are instrument-specific. Schema version 7 validates parameter dimensions, feature names, dates, scaler values, model age and instrument. Models trained on future dates, older than seven calendar days, or from earlier schemas are rejected. The model is used only with the nearest expiry it was trained against.
- Analysis stops when previous-session data or its underlying close is missing. Async request cancellation protects displayed results and report persistence. CSV output includes selected S1/S2/R1/R2 ranks.
- PWA paths and offline navigation support GitHub Pages repository-subpath hosting. File storage uses IndexedDB transactions.

## Automated verification

The following workflows passed for revision `a4f659bf0d808057e0d1ce1d78996a3863693fd2`:

| Check | Push run | Pull-request run |
|---|---|---|
| Quality workflow | [47303448409](https://github.com/naveenm2020it-glitch/kimiSR/actions/runs/47303448409) | [47303454002](https://github.com/naveenm2020it-glitch/kimiSR/actions/runs/47303454002) |
| Clean `npm ci` | Passed | Passed |
| Dependency audit gate | Passed: 0 high, 0 critical | Passed: 0 high, 0 critical |
| Production dependency audit | Passed: 0 vulnerabilities | Passed: 0 vulnerabilities |
| ESLint | Passed | Passed |
| Parser, engine and backtest regression tests | Passed | Passed |
| TypeScript and Vite production build | Passed | Passed |
| Playwright browser end-to-end test | Passed | Passed |
| Production build artifact upload | Passed | Passed |

Regression tests cover UDiFF parsing, legacy and blank-field futures rows, ZIP and corrupt-proxy fallback, valid no-trade OI, negative OI rejection, real calendar-date validation, option-expiry isolation, max-pain direction, incomplete option chains, same-side OI/volume, futures/underlying basis adjustment, 2026 F&O holidays, the Muhurat special session, missing-session gaps, Tuesday expiry fixtures, MIDCPNIFTY/FINNIFTY strike intervals, nearest-candidate symmetry, train/validation/test purging, full-window download requirements, future/stale model rejection, malformed stored models and final model refitting.

The Playwright suite uses a synthetic UDiFF ZIP, not a live NSE download. It exercises a deliberately corrupt first proxy response followed by a valid second-proxy response, level generation, backtest flow, report view/delete, file save/delete, 375px mobile layout, PWA manifest scope and offline app-shell reload.

The GitHub Pages PR build [47303453963](https://github.com/naveenm2020it-glitch/kimiSR/actions/runs/47303453963) built and uploaded the Pages artifact successfully. Its deploy job was skipped as expected because the branch has not been merged into `main`.

Production build artifact: [kimiSR-production-build](https://github.com/naveenm2020it-glitch/kimiSR/actions/runs/47303454002/artifacts/15826000199)  
Artifact SHA-256: `ca8137b36d4a93fce89c8a2175abab486fb9e35f4e4d93b22fe210424d0c2c9b`  
Artifact expiry: 3 January 2027.

## Dependency security

The full dependency audit reports four moderate advisories and zero high or critical advisories. The production dependency audit reports zero vulnerabilities. The remaining advisories are in the PWA/build-tool dependency chain; no untested major-version downgrade was applied.

## Known limitations

- A live download from the official NSE archive through the free public CORS proxies remains unverified. Browser tests use synthetic UDiFF data; the corrupt-proxy test verifies fallback mechanics, not real NSE reachability.
- The embedded holiday/special-session calendar covers 2026 only. Other years do not have a verified holiday calendar in this version, and future sessions may require a calendar update.
- The app estimates the next known F&O session from the embedded calendar; it does not establish future schedules beyond that calendar.
- Futures OHLC basis adjustment is only a proxy for underlying index OHLC. Daily bars cannot establish intraday rejection, seller identity, execution quality or profitability.
- Model proxy-label accuracy is not a calibrated probability or evidence of trading profitability.
- Mobile verification is a 375px browser viewport test, not physical-device testing across Android/iOS browsers.

## NSE references used for validation

- [NSE F&O trading holidays for 2026, circular NSE/FAOP/71777](https://nsearchives.nseindia.com/content/circulars/FAOP71777.pdf)
- [NSE 2026 Muhurat session, circular NSE/FAOP/76940](https://archives.nseindia.com/content/circulars/FAOP76940.pdf)
- [NSE index-option strike intervals](https://nsearchives.nseindia.com/web/sites/default/files/inline-files/Strike%20Interval%20File.pdf)
- [NSE contract specifications and Tuesday expiry rules](https://betanseapi.nseindia.com/static/products-services/equity-derivatives-contract-specifications)

## Release state

PR #1 remains open and unmerged. The verified changes are isolated on `fix/quant-data-backtest-correctness`; `main` has not been changed. To publish on free GitHub Pages, configure **Settings → Pages → Build and deployment → Source: GitHub Actions**, then merge the reviewed PR into `main`.
