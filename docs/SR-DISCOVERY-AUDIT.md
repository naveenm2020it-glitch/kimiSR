# Support / Resistance discovery audit

Audit date: 5 December 2026  
Repository: `naveenm2020it-glitch/kimiSR`  
Audit base: `main` at `62502dcf804627ad75c838ce065ee8dc3452d891`  
Working branch: `fix/sr-discovery-rank-validation`

## Executive verdict

The NSE parsing and chronological backtest infrastructure have substantial safeguards, but the current Support/Resistance discovery method is **not yet validated as a reliable S1/S2/R1/R2 method**. Existing automated tests are mainly synthetic correctness/smoke tests. They do not establish historical level quality.

## Confirmed findings

| Severity | Finding | Why it matters |
|---|---|---|
| High | Live discovery builds its option-chain snapshot from one analysis session. It does not aggregate the agreed 10 completed sessions with recency weighting. | A single-day OI wall can be temporary; persistence and decay are absent. |
| High | The active heuristic score is `0.45 × OI dominance + 0.35 × OI share + 0.20 × proximity`. OI dominance and OI share both measure the same strike's OI concentration, so the same underlying signal is counted twice; OI change and same-side volume are omitted. | The fallback score overweights one OI quantity and does not directly reward the OI-addition/volume evidence that creates candidates. |
| High | Backtest previously labelled a candidate 0 when the next session did not touch it. | Fixed on the audit branch: NO_TOUCH and GAP_THROUGH are now separate outcomes and are excluded from the binary touch-response target. |
| High | Backtest evaluates all candidate rows, not the four levels actually selected for output (S1/S2/R1/R2). | Candidate-level accuracy does not measure the quality of the levels users receive. ML activation is now disabled in the live pipeline until selected-rank validation is implemented. |
| High | Backtest admits sessions with only one candidate on either side, while live analysis requires at least two per side. | Training/evaluation includes sessions the production pipeline would reject. |
| High | No minimum score/evidence-quality threshold is applied before selecting the top two levels. | Weak candidates can be promoted merely because two candidates exist. |
| High | PCR combines PE and CE OI and was included in both sides' feature vectors; max pain also combines CE/PE OI and could become a directional candidate. | This conflicts with the project's strict CE/PE separation rule unless explicitly treated as a separate neutral context signal. |
| Medium | Near-price deduplication previously dropped a nearby candidate without merging its source evidence. | Fixed on the audit branch: only exact-price candidates are merged; nearby distinct prices remain separately traceable and output selection applies its separate minimum-spacing rule. |
| Medium | The fixed minimum separation is `0.12%` of the reference close, and the tests do not compare it against each instrument's actual strike interval. | A fixed distance may discard a valid nearby strike or retain a level that is too close, depending on the instrument and session. |
| Medium | Existing tests verify rank-by-distance, but do not test the active heuristic weights, weak-level rejection, NO_TOUCH handling, or per-rank outcomes. | The most accuracy-sensitive logic is not protected by regression tests. |
| Medium | The agreed 5/10/20-session comparison is absent; the 30/60/90-session windows currently train ML models rather than compare multi-session S/R discovery methods. | The app has not tested the agreed recency-window alternatives. |

## Implemented on the audit branch

- Added explicit next-session outcome classes: `NO_TOUCH`, `GAP_THROUGH`, `TOUCH_CLOSE_HOLD_PROXY`, `TOUCH_CLOSE_BREAK_PROXY`, and `INVALID_DATA`.
- Binary training labels now include only touched levels: hold proxy = 1, break proxy = 0. No-touch and gap-through observations are excluded instead of being counted as failures.
- Added outcome counters to the dataset builder and explicit insufficient-sample diagnostics.
- Bumped stored-model schema/key to v10 for the label change, then v11 after removing combined PCR/max-pain features; older models are rejected.
- Disabled ML scoring in the live pipeline until the backtest evaluates the exact published S1/S2/R1/R2 levels. The heuristic remains the live fallback; no heuristic weights were changed.
- Removed combined PCR and max-pain distance from directional model features, and stopped turning max pain into a directional support/resistance candidate. Max pain remains a neutral snapshot statistic only.
- Candidate deduplication now merges only exact same-price sources; nearby but distinct levels are retained rather than silently discarded.
- Backtest session eligibility now requires at least two support and two resistance candidates, matching the live pipeline's minimum candidate count.
- Added synthetic regression cases for support and resistance touch/hold, touch/break, no-touch, gap-through and invalid OHLC.

These are correctness safeguards, not evidence of improved prediction accuracy. CI execution and the broader ranking/history fixes remain outstanding.

## Tester challenge / constraints

- Do not change weights simply to improve a small historical sample. That would risk overfitting.
- Daily OHLC cannot prove intraday touch order or seller identity. Outcomes must be named as OHLC proxies, not confirmed rejections.
- Keep PE-derived support evidence and CE-derived resistance evidence separate. A combined PCR/max-pain metric must not silently influence either side's score.
- A level that is not touched is not automatically a failed level. Report NO_TOUCH separately.
- Evaluate S1, S2, R1 and R2 independently and compare them with a distance-matched nearest-level baseline.
- Compare 5-, 10- and 20-session history windows as previously agreed; only choose recency weights after out-of-sample comparison.
- Do not enable ML based on all-candidate accuracy when the live output is four selected levels.

## Acceptance criteria before calling the method validated

1. Historical discovery uses the agreed multi-session window, with expiry continuity and CE/PE separation enforced.
2. Candidate evidence and score components are visible and traceable; weak candidates are rejected rather than forced into the report.
3. Backtest outcomes distinguish NO_TOUCH, gap-through, close-side hold proxy, close-side break proxy, inside-zone/ambiguous and missing data.
4. S1/S2/R1/R2 metrics are calculated independently for support and resistance, with per-session counts and a distance-matched baseline.
5. 5/10/20-session alternatives are compared on chronological, non-leaking data; thresholds/weights are fixed before the final holdout.
6. Synthetic unit tests, production build, lint, browser tests and real NSE ZIP validation pass.
7. ML remains inactive until its validation is aligned with the actual selected-level output and clears the pre-agreed independent-session gate.

## Verification boundary

The existing quality workflow passed on the latest main commit. That proves the current automated checks pass; it does not prove S/R accuracy. No real NSE multi-session backtest has yet been run as part of this audit, and no accuracy improvement is claimed.
