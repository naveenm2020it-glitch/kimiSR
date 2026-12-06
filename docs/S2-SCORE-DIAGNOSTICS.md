# S2 score-component diagnostics

## Purpose

This note defines the auditable component breakdown exposed by `scoreCandidateEvidence`. The function is instrumentation for the existing heuristic; it does not change candidate discovery, weights, rank selection, or production activation.

## Feature mapping

The scorer consumes the feature vector produced by `extractFeatures`:

| Index | Feature | Scoring treatment |
| --- | --- | --- |
| 0 | Signed distance from reference close, in percent | Convert absolute distance to proximity: `max(0, 1 - abs(distance) / 1.5)` |
| 1 | OI at strike as share of same-side maximum | Diagnostic only; not added separately to avoid double-counting related OI concentration |
| 2 | Same-side OI change, normalized by maximum absolute same-side change | Clamp negative values to 0 and values above 1 to 1 for the positive-addition component |
| 3 | Same-side OI dominance, share of same-side total OI | Must be finite and within [0, 1] |
| 4 | Same-side option volume, share of same-side total volume | Must be finite and within [0, 1] |
| 5+ | Other context features | Validated as finite by the scorer; not directly weighted by this heuristic |

## Existing heuristic formula

`score = 0.35 × OI dominance + 0.25 × positive OI addition + 0.20 × option-volume share + 0.20 × proximity`

The score is a relative ranking value, not a calibrated probability. The weights are provisional engineering defaults and are not to be tuned using the final holdout.

## Safety and interpretation

- PE features are used for support candidates; CE features are used for resistance candidates. The two sides must not be pooled.
- OI increase and volume do not establish whether a buyer or seller initiated a trade, and do not identify a writer.
- OI share-of-maximum and OI dominance are related concentration measures. The former remains available for diagnostics but is not independently added to the current heuristic.
- Invalid or out-of-range normalized OI/volume shares fail closed rather than silently producing a score.
- A successful unit test proves deterministic implementation only. It does not prove S2 predictive accuracy.
- Any score-weight or rank-selection change requires a separate controlled historical comparison against the same-session nearest-level baseline, using verified official data and an untouched chronological holdout.
