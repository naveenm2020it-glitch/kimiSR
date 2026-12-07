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


## Exact-branch replay result — 7 December 2026

A fresh bundle and replay were built from this remediation branch (workflow run 47770360149; bundle SHA-256 verified locally as `efc93bd274b1a23310c6b1b2863ab10535692aff9a4bf5fa56efef6cc21985b6`). The corrected report labels this as `research_4factor_base`, not production.

- Backfill: 90/90 accepted sessions, 165,700 option rows, no excluded signal sessions.
- Signals: 75 signal/next-session pairs after 14 warm-up sessions; 45 discovery and 30 chronological holdout pairs. Holdout begins 22 October 2026.
- Outcomes: official next-session NIFTY index daily OHLC. These are daily-range/close-side proxies, not intraday rejection or P&L labels.

| Holdout metric | Research four-factor base | Nearest same-side OI strike baseline |
|---|---:|---:|
| S1 decisive holds / breaks | 7 / 6 | 11 / 6 |
| S1 conditional hold rate | 53.8% (95% CI 29.1–76.8%) | 64.7% (41.3–82.7%) |
| S1 touched / 30 sessions | 14 / 30 | 17 / 30 |
| S2 decisive holds / breaks | 6 / 0 | 11 / 6 |
| S2 conditional hold rate | 100.0% (95% CI 61.0–100.0%) | 64.7% (41.3–82.7%) |
| S2 touched / 30 sessions | 6 / 30 | 18 / 30 |

Across all 75 pairs, research S1 was 12/37 = 32.4% conditional hold (32 no-touch, 5 gap-through, 1 ambiguous) versus 17/40 = 42.5% for the nearest baseline. Research S2 was 13/17 = 76.5% (57 no-touch, 1 gap-through) versus 19/41 = 46.3% for the nearest baseline.

**Interpretation:** S1 is not good enough and is below the nearest-strike benchmark in this sample. S2's 6/6 holdout result is interesting but sparse: it touched on only 20% of holdout sessions, and its 95% interval is wide. The nearest S2 baseline touched 60% of holdout sessions and had six decisive breaks. This does not establish a statistically reliable S2 accuracy gain. Cluster augmentation did not improve the holdout result enough to promote.

This replay compares the research branch with a nearest-strike baseline. It is **not** a same-code comparison against the deployed main-branch scorer. No production accuracy claim is supported.

## Remaining release blockers

- Main-branch production scoring still needs a matched, identical-data replay before claiming an improvement over current production.
- The 30-session holdout is far below the required 100+ independent holdout pairs.
- Intraday touch order and actual rejection behaviour are not observable in daily OHLC. Obtain verified intraday history before claiming intraday rejection accuracy.
- A score-confidence/abstention gate for weak S2 candidates is not yet implemented. Do not force a weak S2 in customer-facing output.
- Current CI passing proves code quality and test behaviour, not market predictive accuracy.

## Required validation before any production promotion

1. Rebuild the TypeScript engine bundle from this exact branch and replay the complete official NSE archive. Do not reuse results from a different source commit.
2. Compare the experimental score to the frozen production selector and same-session nearest-level baseline.
3. Report S1 and S2 separately. Include decisive touches, hold/break, no-touch, gap-through, ambiguous and invalid outcomes, paired differences, confidence intervals, and adverse penetration in ATR units.
4. Use a chronological untouched holdout with at least 100 independent signal/next-session pairs, preferably more, across multiple volatility and expiry regimes. Do not tune on the holdout.
5. Confirm that increased coverage does not come with a worse break/gap-through rate. A low-confidence S2 must be withheld rather than forced into the output.
6. Use verified underlying index OHLC for outcomes. Daily OHLC still cannot reconstruct intraday touch order or prove rejection/profitability; use verified intraday history for any intraday accuracy claim.

## Release decision

NO-GO for production accuracy claims, customer trading reliance, or merge at this stage. Keep ML and multi-session persistence disabled. The earlier 90-session replay used a different research-branch scorer and candidate path from the then-current main branch; its metrics must not be presented as validation of main. This branch must be replayed and independently reviewed before any promotion.


## Staging integration update — 7 December 2026

The isolated validation branch `fix/sr-full-validation-2026-12-07` combines this research implementation with Case 1's secondary-level abstention and rank-aware reporting. Specifically, the staging branch adds the 50% relative-score gate after proximity rank assignment, allows S1/R1 to publish when S2/R2 is withheld, and reconciles selected-rank outcomes using separate nearest-baseline denominators.

This threshold is a conservative engineering rule, not a calibrated probability or a proven accuracy improvement. The local OI-cluster generator remains an experimental candidate source and is not wired into the default live candidate path. OI persistence and ML remain disabled.

The integration must be validated as one exact source branch. Earlier replay metrics on this research branch do not validate the combined staging branch. Rebuild and replay the exact combined TypeScript bundle before any production decision. No merge or deployment to `main` is authorized by this addendum.


## Five-defect implementation update — 7 December 2026

This addendum supersedes earlier staging notes that described local OI clusters as research-only or not wired into bounded production discovery.

- The bounded candidate generator now uses strike-grid-aware local PE OI peaks for support and CE OI peaks for resistance. The local cluster generator is part of the live validation branch path.
- The max-OI share remains diagnostic only; the score does not apply a separate max-OI weight on top of OI concentration.
- Selected ranks are chosen from the scored candidate pool inside a conservative distance cap: the smaller of the 2% candidate band and two prior-session basis-adjusted futures-range units, with a two-strike grid floor. A weak/distant S2/R2 is withheld. The nearest-level baseline remains uncapped.
- Backtest outcome classification checks the next-session aligned futures open before intraday range touches. A gap beyond a support/resistance is labelled GAP_THROUGH even if price later returns across it. This is a futures-open proxy, not official spot/index intraday data.
- Rank backtests now report withheldSessions separately from selected outcomes so an unpublished S2/R2 is not treated as a failed level or hidden in the denominator.
- Futures OHLC never generates an S/R candidate. It remains clearly labelled range context; PE option-chain rows create support and CE option-chain rows create resistance.

This is engineering correction, not proof of a predictive-accuracy increase. The distance cap uses a basis-adjusted futures range proxy, not official spot ATR. EOD bhavcopy cannot know the future opening price, prove intraday rejection, or identify the option trade initiator/writer. Keep the branch unmerged; require exact final-commit CI/replay and a new independent forward period before considering main.
