# S1/S2 accuracy remediation — research only

Date: 7 December 2026

## Status

This branch is an engineering and evaluation candidate only. It is not merged, deployed, or validated as more accurate than the current production selector.

## Changes staged for controlled validation

- The score is made auditable and removes the separate OI-share-of-maximum weight because it is highly correlated with same-side OI dominance in the prior sample.
- The experimental score uses same-side OI concentration (35%), positive same-side OI change (25%), same-side option-volume share (20%), and proximity (20%). OI share-of-maximum remains diagnostic only. The score is a ranking heuristic, not a probability.
- Candidate evidence is restricted to the 2% publication range before selecting OI and volume maxima. A distant OI wall can no longer hide local evidence.
- The live pipeline and chronological backtest use the same guarded candidate-selection helper, including a documented same-side OI fallback when fewer than two separated candidates exist.
- Minimum separation is capped by the observed selected-expiry strike grid, including 25-point spacing.
- Basis-shifted futures OHLC is removed from the option-derived candidate set. It remains a clearly labelled range proxy for historical outcomes only.
- PE OI is used for support candidates and CE OI for resistance candidates. Aggregate OI and volume do not establish trader identity or trade initiation direction.

## Required validation before any production promotion

1. Rebuild the TypeScript engine bundle from this exact branch and replay the complete official NSE archive. Do not reuse results from a different source commit.
2. Compare the experimental score to the frozen production selector and same-session nearest-level baseline.
3. Report S1 and S2 separately. Include decisive touches, hold/break, no-touch, gap-through, ambiguous and invalid outcomes, paired differences, confidence intervals, and adverse penetration in ATR units.
4. Use a chronological untouched holdout with at least 100 independent signal/next-session pairs, preferably more, across multiple volatility and expiry regimes. Do not tune on the holdout.
5. Confirm that increased coverage does not come with a worse break/gap-through rate. A low-confidence S2 must be withheld rather than forced into the output.
6. Use verified underlying index OHLC for outcomes. Daily OHLC still cannot reconstruct intraday touch order or prove rejection/profitability; use verified intraday history for any intraday accuracy claim.

## Release decision

NO-GO for production accuracy claims, customer trading reliance, or merge at this stage. Keep ML and multi-session persistence disabled. The earlier 90-session replay used a different research-branch scorer and candidate path from the then-current main branch; its metrics must not be presented as validation of main. This branch must be replayed and independently reviewed before any promotion.
