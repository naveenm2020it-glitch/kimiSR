# KimiSR quality review and handover

Review date: 4 December 2026  
Verified application source revision (before this documentation-only update): `a07ceaf7a2017217a5ce0d8613375e268580901f`  
Working branch: `fix/quant-data-backtest-correctness`  
Pull request: [#1 – Fix NSE data handling and backtest validation](https://github.com/naveenm2020it-glitch/kimiSR/pull/1)

## What changed in this review

- Option-chain calculations use one selected option expiry; futures are selected separately and the same futures expiry is used for adjacent-session comparisons.
- Max-pain is computed as the minimum total intrinsic payout to option holders: call payoff is `max(settlement - strike, 0)`; put payoff is `max(strike - settlement, 0)`. A regression fixture makes the incorrect put-payoff direction produce a different expected settlement.
- Call and put open interest, additions, and traded volume remain separate. OI increases are not described as proof that sellers initiated a trade.
- The UDiFF parser recognises the current `BizDt`, `LwPric`, and `UndrlygPric` fields, validates required columns, and retains valid open-interest rows even when an option did not trade. Futures rows are classified from `FinInstrmTp` before strike validation, because UDiFF leaves both `StrkPric` and `OptnTp` blank on futures contracts.
- The downloader requests the current official UDiFF F&O ZIP archive and checks ZIP signatures and error responses.
- Option levels are referenced to the UDiFF underlying close. Futures OHLC is shifted by its same-session closing basis into the underlying price scale; this remains an approximation, not official index OHLC.
- Backtests use chronological train/validation/test sessions with purged boundaries because samples depend on previous-, current-, and next-session data. Scaling is fitted on training rows; model selection uses validation only.
- A saved ML model is isolated per instrument, validated against its feature schema and parameters, and activated only after the held-out edge gate passes. Cancelled or stale runs cannot save a model/report after the selected instrument or date changes.
- Ranking scores are displayed as relative 0–100 scores, not calibrated probabilities.
- Corrupt cached bhavcopy files are discarded and fetched again rather than blocking analysis.
- The PWA manifest uses relative start URL/scope for repository-subpath hosting. A GitHub Pages build/deploy workflow has been added.
- Quality CI uses read-only repository permissions and tests the committed lockfile without silently running dependency mutations.

## Automated verification

GitHub Actions run [47292653473](https://github.com/naveenm2020it-glitch/kimiSR/actions/runs/47292653473) completed successfully for application source revision `a07ceaf7a2017217a5ce0d8613375e268580901f` on 4 December 2026.

| Check | Result |
|---|---|
| Clean dependency installation from the committed lockfile | Passed |
| Full dependency audit | Passed gate: 0 high, 0 critical; 4 moderate remain |
| Production dependency audit | Passed: 0 vulnerabilities |
| ESLint | Passed |
| Parser/engine/max-pain/backtest regression tests | Passed |
| TypeScript and Vite production build | Passed |
| Playwright browser end-to-end test | Passed |
| Production build artifact upload | Passed |

The engine tests cover UDiFF pipe-format parsing, ZIP parsing, valid no-trade option OI, expiry isolation, underlying/futures basis alignment, max-pain payoff direction, option-wall exclusions for empty OI/volume, feature extraction, and backtest persistence. Backtest tests cover temporal dependency purging, model selection/persistence, per-instrument model isolation, invalid saved-model rejection, and cancellation without partial model persistence.

The browser test uses a synthetic, current-layout UDiFF ZIP (not a real NSE download), including futures rows whose strike and option-type cells are blank. It verifies the PWA manifest's relative scope/start URL, four rendered support/resistance cards, backtest completion, report view/delete, downloaded-file save/delete, a 375px mobile viewport without horizontal overflow, and offline app-shell navigation.

## Dependency security

The verified lockfile reports 4 moderate advisories overall and 0 production dependency advisories. The remaining audit findings belong to the PWA/build-tool dependency chain (`glob`, `minimatch`, `vite-plugin-pwa`, and `workbox-build`). npm's suggested automatic resolution would downgrade `vite-plugin-pwa` across a major version; that breaking change was not applied. The PWA plugin is now correctly classified as a development dependency because it runs during the Vite build, not in browser runtime code.

## Important limitations

- Browser tests use synthetic/mock data. A live download from the official NSE archive through the free public CORS proxies has **not** been verified in this review.
- Free proxy services can be unavailable or rate-limited; the app may need a retry.
- The app estimates the next weekday; it does not include an authoritative NSE holiday/special-session calendar. Confirm the next actual NSE trading session before using a report.
- Training labels use a daily-OHLC proxy, including futures OHLC basis-adjusted to the underlying price scale. This cannot prove intraday rejection or the order in which price traded through a level.
- Model proxy-label accuracy does not establish trading profitability, execution quality, or calibrated probability. The app is an analytical aid, not a trade signal.
- The mobile check is a browser viewport test, not a physical-device test on every Android/iOS browser.

## Release state

PR #1 is open and ready for review. All changes remain on `fix/quant-data-backtest-correctness`; `main` has not been changed. The production bundle artifact is `kimiSR-production-build` from run 47290299104 (artifact retention through 3 January 2027). The GitHub Pages workflow [47292661254](https://github.com/naveenm2020it-glitch/kimiSR/actions/runs/47292661254) built and uploaded the Pages artifact successfully for the latest application revision; its deploy job is intentionally skipped until the changes are merged into `main` and the repository Pages source is configured as **GitHub Actions**.
