# KimiSR quality review and handover

Review date: 4 December 2026  
Verified application source revision: `76d26281f0b6edb4d99894a91ded045508481c4f`  
Working branch: `fix/quant-data-backtest-correctness`  
Pull request: [#1 – Fix NSE data handling and backtest validation](https://github.com/naveenm2020it-glitch/kimiSR/pull/1)

## Development and correctness review

- The UDiFF parser recognises `BizDt`, `LwPric`, and `UndrlygPric`; it classifies futures using `FinInstrmTp` before validating strike values because UDiFF futures rows may have blank `StrkPric` and `OptnTp`.
- The parser retains valid option open interest when an option had no trade price, rejects malformed files, and reads the official F&O ZIP format.
- CE and PE open interest, OI changes, and volume remain separate. Option expiries are not mixed. Rising OI is not treated as proof that sellers initiated positions.
- Max-pain uses the correct call and put intrinsic-payoff directions.
- Index levels use the UDiFF underlying close. Futures OHLC is shifted using same-session closing basis and is explicitly an approximation, not official index OHLC.
- Backtests use chronological train/validation/test splits, purged temporal boundaries, training-only feature scaling, and validation-only model selection. The held-out test partition is reserved for final evaluation and the ML activation gate.
- Backtest rows are selected from the six nearest support candidates and six nearest resistance candidates, rather than depending on source-generation order.
- A failed weekday data fetch is tracked. Samples whose previous/current/next-day dependency crosses that missing weekday are excluded instead of treating non-adjacent sessions as consecutive. This is conservative: an unavailable weekday may be an exchange holiday or a network/proxy failure.
- Saved models are isolated by instrument and schema version. Version 4 records the latest data date used; a model trained on a future date or older than seven calendar days is rejected. A model is applied only to the nearest expiry it was trained against.
- Analysis stops when the previous session or its underlying close is unavailable; it does not silently substitute a zero previous close.
- CSV output now includes the selected S1/S2/R1/R2 rank values.
- Changing instrument or expiry cancels stale analysis, clears stale displayed levels, and resets loading state so the UI cannot remain stuck on a cancelled analysis.
- Stale async requests cannot overwrite current results. IndexedDB file save/delete operations are transactional.
- PWA manifest paths and offline navigation are configured for GitHub Pages repository-subpath hosting.

## Automated verification

The following checks passed for the exact application source revision `76d26281f0b6edb4d99894a91ded045508481c4f`:

| Check | Push run | Pull-request run |
|---|---|---|
| Quality workflow | [47295237040](https://github.com/naveenm2020it-glitch/kimiSR/actions/runs/47295237040) | [47295244983](https://github.com/naveenm2020it-glitch/kimiSR/actions/runs/47295244983) |
| Clean `npm ci` | Passed | Passed |
| Dependency audit gate | Passed: 0 high, 0 critical | Passed |
| Production dependency audit | Passed: 0 vulnerabilities | Passed |
| ESLint | Passed | Passed |
| Parser, engine, and backtest tests | Passed | Passed |
| TypeScript and Vite production build | Passed | Passed |
| Playwright browser end-to-end test | Passed | Passed |
| Build artifact upload | Passed | Passed |

Regression coverage includes current-layout UDiFF parsing, ZIP handling, blank futures strike/option-type cells, valid no-trade option OI, expiry isolation, futures/underlying basis alignment, max-pain payoff direction, empty OI/volume filtering, model persistence, instrument isolation, corrupt model rejection, temporal-boundary purging, missing-weekday gaps, future-dated model rejection, and seven-day model freshness.

The Playwright run uses a synthetic UDiFF ZIP, not a live NSE download. It exercises level generation, backtest flow, report view/delete, file save/delete, 375px mobile layout, PWA manifest scope, and offline app-shell navigation.

The GitHub Pages PR workflow [47295245201](https://github.com/naveenm2020it-glitch/kimiSR/actions/runs/47295245201) built and uploaded the Pages artifact successfully. Its deploy job was skipped as expected because this change is still a pull request and has not been merged into `main`.

Production build artifact: [kimiSR-production-build](https://github.com/naveenm2020it-glitch/kimiSR/actions/runs/47295244983/artifacts/15821614714)  
Artifact SHA-256: `f5e0264f79a2a29f085e3cec1c434ae685914207ff29f2f52bc9f448de7b8e13`  
Artifact expiry: 3 January 2027.

## Dependency security

The full dependency audit has four moderate advisories and zero high or critical advisories. The production dependency audit reports zero vulnerabilities. Remaining advisories are in the PWA/build-tool dependency chain. The suggested automatic fix would require a major-version downgrade of the PWA plugin, so it was not applied without compatibility testing.

## Known limitations

- A live download from the official NSE archive through the free public CORS proxies has not been verified. These proxies can be unavailable or rate-limited.
- The app skips weekends but does not embed an authoritative NSE holiday or special-session calendar. It estimates the next weekday, not a guaranteed next NSE trading session.
- A failed weekday fetch is conservatively treated as a data gap even when that weekday was an exchange holiday; this can reduce backtest sample counts.
- Basis-adjusted futures OHLC is only a proxy for underlying index OHLC. Daily bars cannot prove intraday rejection, seller identity, execution quality, or profitability.
- Model proxy-label accuracy is not a calibrated probability or evidence of trading profitability.
- Mobile verification is a 375px browser viewport test, not physical-device testing across all Android/iOS browsers.

## Release state

PR #1 remains open and ready for review. The verified application changes are on `fix/quant-data-backtest-correctness`; `main` remains unchanged. To publish on free GitHub Pages, configure **Settings → Pages → Build and deployment → Source: GitHub Actions**, then merge the reviewed PR into `main`. No deployment to a live Pages site has been performed from this unmerged branch.
