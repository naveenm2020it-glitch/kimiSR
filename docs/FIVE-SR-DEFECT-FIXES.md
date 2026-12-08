# Five S/R defect fixes — isolated validation only

## Branch and release boundary

- All changes are on `fix/sr-full-validation-2026-12-07`.
- This branch is not merged into `main`; production remains unchanged.
- The preview frontend and NSE relay auto-deploy from this branch.
- ML and multi-session OI persistence remain disabled.

## Implemented engineering changes

1. **Wrong OI level selection:** bounded production discovery now uses separate local PE OI peaks for support and CE OI peaks for resistance, weighted by actual strike-grid distances. An isolated large raw-OI strike no longer automatically wins over a stronger local cluster.
2. **Duplicate evidence weighting:** OI share-of-side-maximum remains diagnostic only. The live score counts OI concentration once, plus positive same-side OI additions, same-side volume and proximity. The UI, text report and CSV identify which components are diagnostic versus scored.
3. **S2/R2 too far:** rank selection is proximity-first among distinct candidates and is bounded by the smaller of the 2% publication band and two prior-session range-proxy units (with a two-strike grid floor). Secondary levels must also meet the 50% primary-score gate. If not, they are withheld. The nearest-level baseline remains uncapped for evaluation.
4. **Opening gap-through:** the next-session OHLC outcome classifier now checks the opening price first. If the open is already beyond support/resistance, it records GAP_THROUGH even if price later returns across the level. The UI explains that EOD data cannot know the future opening price; users must invalidate a level when the market opens through it.
5. **Futures shown as option-seller levels:** candidate levels are sourced from the selected-expiry option chain only (PE for support, CE for resistance). Futures OHLC is range context only and cannot create a candidate. Reports/UI now label the futures range as context and explicitly state aggregate OI does not prove an option seller or writer.

## Regression coverage added

- OI max diagnostic changes do not change the score.
- Production discovery detects local PE/CE peaks against an isolated larger OI print.
- S1/S2/R1/R2 stay within the distance cap and are proximity-ranked.
- Opening gap-through cannot be counted as a later touch/hold.
- Changing futures OHLC cannot change option-chain candidate levels.
- Existing selector, backtest, fallback, and strike-grid tests remain in the quality suite.

## Additional correctness audit — 8 December 2026

- Excluded option and futures contracts expiring on the signal date from next-session analysis.
- Rejected an explicit same-day option expiry override.
- Added an expiry-day regression fixture proving the next listed weekly option expiry and next unexpired futures contract are selected.
- This is a date-boundary correctness fix; it is not an accuracy uplift claim.

## Verification limits

A passing CI run verifies compilation and tests, not predictive accuracy. EOD NSE data cannot predict or prevent an opening gap and cannot establish actual intraday rejection or option-writer identity. The range cap is a conservative engineering filter using a basis-adjusted futures range proxy, not official spot ATR or a calibrated probability.

Do not merge until the exact final branch passes quality/replay workflows and a new independent forward period validates S1/S2/R1/R2 separately.