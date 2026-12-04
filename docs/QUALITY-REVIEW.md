# KimiSR quality review and handover

Review date: 4 December 2026  
Working branch: `fix/quant-data-backtest-correctness`  
Pull request: [#1 – Fix NSE data handling and backtest validation](https://github.com/naveenm2020it-glitch/kimiSR/pull/1)

## What changed

- Option-chain calculations now use one selected option expiry; futures are selected separately and the same futures expiry is used for adjacent-session comparisons.
- Max-pain payout uses the intrinsic call and put payoff for each possible settlement strike.
- Call and put open interest, additions, and traded volume remain separate. An increase in OI is not described as proof that sellers initiated the trade.
- The UDiFF parser validates the required columns, rejects incomplete position fields, and retains valid open interest rows even when an option did not trade.
- The NSE download sequence prefers the current UDiFF ZIP archive, validates ZIP/error responses, and aborts a timed-out download.
- Backtests split by trading date, not by individual candidate rows. Feature scaling is fitted on training rows only. Model selection uses validation data; the test partition is reserved for final evaluation.
- ML affects level ranking only after at least 60 held-out candidates across 10 independent sessions and a test-accuracy lift greater than 5 percentage points over the training-majority baseline. Otherwise heuristic ranking remains active.
- Scores are described as relative ranking scores, not probabilities or confidence levels.
- Downloaded report metadata and file blobs are saved/deleted in a single IndexedDB transaction.
- PWA app-shell navigation and the relative favicon path were corrected.
- CI runs dependency checks, lint, unit/backtest tests, production build, and Playwright browser tests. It also publishes a production-build artifact.

## Automated verification

The GitHub Actions run for source revision `78fd0ad25a17b8d5612540ffdec64817959385dc` completed successfully on 4 December 2026:

| Check | Result |
|---|---|
| Dependency installation and non-breaking security fixes | Passed |
| Dependency audit gate | Passed: 0 high, 0 critical |
| Production dependency audit gate | Passed: 0 high, 0 critical |
| ESLint | Passed |
| Engine/parser/backtest regression tests | Passed |
| Production TypeScript/Vite build | Passed |
| Playwright browser end-to-end test | Passed |
| Production bundle upload | Passed |

The engine tests include synthetic UDiFF pipe-format data, ZIP archive parsing, retention of no-trade option OI, expiry isolation, max-pain calculation, feature generation, and backtest persistence/selection checks. The browser test covers the main analysis/report workflow, local save/delete actions, and a mobile-sized viewport.

The dependency audit after applying non-breaking updates reported 10 moderate advisories overall, including 4 moderate advisories in the production dependency tree. No high or critical advisories remained. The outstanding moderate findings are associated with the PWA/build-tool dependency chain; clearing them with npm's suggested forced change would downgrade the PWA plugin across a major version, so that breaking downgrade was not applied.

## Important limitations

- Browser tests use synthetic/mocked market data. A live download from the official NSE archive through the free public CORS proxies has **not** been verified in this review.
- Free proxy services can be unavailable or rate-limited; the app may need a retry when they fail.
- The app estimates the next weekday. It does not currently embed an authoritative NSE holiday/special-session calendar. Confirm the next actual NSE trading session before using a report.
- Training labels use next-session daily OHLC as a proxy. Daily data cannot prove an intraday rejection or the order in which price traded through a level.
- A model's proxy-label accuracy does not establish trading profitability, execution quality, or a calibrated probability. The app is an analytical aid, not a trade signal.
- The end-to-end test's mobile viewport check is not a physical-device test on every Android/iOS browser.

## Release state

Changes are on the working branch and pull request #1. The `main` branch has not been changed. The production build is available from the successful GitHub Actions run artifact named `kimiSR-production-build` (artifact retention: 30 days from upload).
