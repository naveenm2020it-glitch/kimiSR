# Final S/R remediation notes

## Scope

This change set addresses the S2 ranking concern, calendar-year handling, duplicated OI evidence, unsupported seller attribution, and basis-shifted futures OHLC misuse.

## S2 and ranking

- S1/S2 and R1/R2 continue to be selected by the same production selector used by the backtest.
- Rank labels are assigned by distance from the reference close after the score-based selection. S2 is therefore the farther of the two selected support levels, not necessarily the second-highest raw score.
- The ranking score now uses four distinct evidence families: same-side OI concentration (35%), positive same-side OI change (25%), same-side traded option volume (20%), and proximity (20%).
- The old score counted both OI share-of-maximum and OI share-of-total. Those are correlated concentration measures and are no longer both counted.
- These weights are transparent provisional defaults, not statistically optimized weights. They must be frozen before an untouched holdout comparison; no claim of improved S2 hit rate is made without official NSE history.

## Year-versioned NSE F&O calendar

- Calendar dates live in `src/data/nse-fo-calendar.json`, separated by year and carrying the official circular references.
- Calendar functions resolve the requested year from the data file. The code no longer contains a 2026-only date check.
- Adding a year requires adding the official F&O holiday dates, special sessions, source circular and amendments to the JSON file. This is a data-only update; the TypeScript calendar logic does not need a year-specific code edit.
- Unknown years fail closed. The app does not infer festival holidays or assume every weekday is a trading session.
- 2027 is not populated until NSE publishes the official 2027 F&O calendar circular. The code is year-dynamic; the exchange's future holiday dates cannot be safely invented.

## OI signal independence

- OI share-of-maximum is retained as a feature for research/model diagnostics, but it is no longer double-counted with OI dominance in the production heuristic.
- Positive OI change is treated as evidence of new positions, not proof of writing.
- CE and PE evidence remain separate.

## Seller attribution

- Aggregate UDiFF OI and volume do not identify which side initiated a trade or whether the initiator was a buyer or seller.
- UI/report reasoning now explicitly states that writer identity is unverified. Labels avoid presenting put/call OI as confirmed seller activity.
- This is a data limitation, not something a scoring formula can repair. Stronger attribution would require appropriate participant-level data, which is not available per strike from the current source.

## Futures OHLC approximation

- Basis-shifted futures OHLC has been removed from the published S/R candidate generator. Published candidate levels now come from option-chain evidence only.
- The shifted futures range remains only as a clearly named proxy for historical touch/close-side classification because the current UDiFF source supplies underlying close, not official underlying index OHLC.
- The UI and report label this as a futures range proxy. It must not be described as actual index intraday range or proof of a level rejection.
- A true OHLC backtest requires a separately sourced official index OHLC series, joined by exact symbol and session date. Until then the existing outcome labels remain proxies and cannot establish trading edge.

## Verification boundary

Synthetic tests can verify deterministic scoring, candidate exclusion, date handling, parser behaviour and outcome classification. They cannot validate predictive quality. Real S1/S2/R1/R2 comparisons against the nearest-level baseline still require a complete, verified official NSE history archive and a chronological holdout. ML remains disabled.
