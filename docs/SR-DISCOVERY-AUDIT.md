# Support / Resistance discovery audit

Audit date: 6 December 2026  
Repository: `naveenm2020it-glitch/kimiSR`  
Audit base: `main` at `248d299307558376b5bc8ea0975f012fbc0d1579`  
Working branch: `fix/sr-grid-spacing-function-audit`

## Executive verdict

The NSE parsing and chronological backtest infrastructure have substantial safeguards, but the current Support/Resistance discovery method is **not yet validated as a reliable S1/S2/R1/R2 method**. Existing automated tests are mainly synthetic correctness/smoke tests. They do not establish historical level quality.

## Confirmed findings

| Severity | Finding | Why it matters |
|---|---|---|
| High | Live discovery builds its option-chain snapshot from one analysis session. It does not aggregate the agreed 10 completed sessions with recency weighting. | A single-day OI wall can be temporary; persistence and decay are absent. |
| High | The active heuristic score is `0.45 × OI dominance + 0.35 × OI share + 0.20 × proximity`. OI dominance and OI share both measure the same strike's OI concentration, so the same underlying signal is counted twice; OI change and same-side volume are omitted. | The fallback score overweights one OI quantity and does not directly reward the OI-addition/volume evidence that creates candidates. |
| High | Backtest previously labelled a candidate 0 when the next session did not touch it. | Fixed on the audit branch: NO_TOUCH and GAP_THROUGH are now separate outcomes and are excluded from the binary touch-response target. |
| High | Backtest previously evaluated all candidate rows, not the four published levels. | Fixed on this branch: live analysis and backtest now call the same scoring/selection helper; S1/S2/R1/R2 are evaluated independently against a nearest-level baseline. |
| High | Backtest previously admitted sessions where two candidates existed per side but the live minimum-spacing rule still prevented publishing two levels per side. | Fixed on this branch: rank evaluation excludes sessions unless the shared production selector returns all four published ranks. |
| High | No minimum score/evidence-quality threshold is applied before selecting the top two levels. | Weak candidates can be promoted merely because two candidates exist. |
| High | PCR combines PE and CE OI and was included in both sides' feature vectors; max pain also combines CE/PE OI and could become a directional candidate. | This conflicts with the project's strict CE/PE separation rule unless explicitly treated as a separate neutral context signal. |
| Medium | Near-price deduplication previously dropped a nearby candidate without merging its source evidence. | Fixed on the audit branch: only exact-price candidates are merged; nearby distinct prices remain separately traceable and output selection applies its separate minimum-spacing rule. |
| Medium | The previous fixed minimum separation was `0.12%` of the reference close, which could reject adjacent 25-point FINNIFTY strikes near 26,000. | Fixed on `fix/sr-grid-spacing-function-audit`: the threshold is now capped by the observed selected-expiry strike interval, with regression coverage for 25-point spacing and invalid reference prices. |
| Medium | Existing tests verify rank-by-distance, but do not validate the heuristic's predictive edge or weak-level rejection. | Added regression tests for shared S1/S2/R1/R2 selection and per-rank outcome accounting; no evidence-quality threshold or score tuning has been validated yet. |
| High | OI walls, OI additions and volume hotspots were selected from the full option chain before the live 2% distance filter. A dominant far-away strike could therefore hide all useful local evidence on that side. | Fixed on `fix/local-range-candidate-discovery`: option evidence is now ranked inside the 2% publication range, with a regression test for out-of-range global walls. |
| Medium | The agreed 5/10/20-session comparison is absent; the 30/60/90-session windows currently train ML models rather than compare multi-session S/R discovery methods. | The app has not tested the agreed recency-window alternatives. |

## Implemented on the audit branch

- Added explicit next-session outcome classes: `NO_TOUCH`, `GAP_THROUGH`, `TOUCH_CLOSE_HOLD_PROXY`, `TOUCH_CLOSE_BREAK_PROXY`, `AMBIGUOUS_CLOSE_AT_LEVEL`, and `INVALID_DATA`.
- Binary training labels now include only touched levels: hold proxy = 1, break proxy = 0. No-touch and gap-through observations are excluded instead of being counted as failures.
- Added outcome counters to the dataset builder and explicit insufficient-sample diagnostics.
- Bumped stored-model schema/key to v12 after outcome-label, feature and ML-activation changes; older models are rejected.
- Disabled ML scoring in the live pipeline until the backtest evaluates the exact published S1/S2/R1/R2 levels. The heuristic remains the live fallback; no heuristic weights were changed.
- Removed combined PCR and max-pain distance from directional model features, and stopped turning max pain into a directional support/resistance candidate. Max pain remains a neutral snapshot statistic only.
- Candidate deduplication now merges only exact same-price sources; nearby but distinct levels are retained rather than silently discarded.
- Backtest session eligibility now requires the shared production selector to successfully publish all four separated levels, not merely two candidates per side.
- Extracted the exact production heuristic scoring, score ordering, minimum-spacing filter and distance rank assignment into one shared selector used by live analysis and backtesting.
- Added separate S1/S2/R1/R2 outcome counts, no-touch/gap-through rates and a nearest-level baseline.
- Added paired hold-proxy comparisons restricted to sessions where both the selected level and nearest baseline were touched, avoiding a misleading comparison across different samples.
- Candidate discovery and published-level tie-breakers are deterministic under shuffled input rows; regression coverage verifies candidate and rank-order invariance.
- Corrected published-level minimum separation to respect the selected expiry's observed strike interval. The prior 0.12%-only threshold could require more than one 25-point FINNIFTY strike step and incorrectly prevent a valid second level from being published.
- Candidate discovery now applies the same 2% close-distance limit before selecting OI walls, OI additions and same-side volume hotspots; live analysis and backtesting use the same shared range constant. This prevents a dominant far-away strike from suppressing usable local evidence.
- Quality workflow triggers cover stacked PRs targeting `fix/**` and test-branch pushes, preventing the selected-rank branch from bypassing CI.
- Backtest now returns selected-rank results even when there are too few binary candidate samples or independent sessions to evaluate ML; it no longer discards the useful rank results with an ML-only error.
- Bumped stored-model schema to v12 and hard-blocked candidate-level ML activation; candidate-level model metrics are now informational only.
- Added synthetic regression cases for support and resistance touch/hold, touch/break, no-touch, gap-through and invalid OHLC.

These are correctness safeguards and a more faithful test harness, not evidence of improved prediction accuracy. The latest Quality workflow run on this branch passed dependency audits, lint, engine/backtest tests, production build and browser E2E. Real NSE historical backtesting remains outstanding.

## Tester challenge / constraints

- Do not change weights simply to improve a small historical sample. That would risk overfitting.
- Daily OHLC cannot prove intraday touch order or seller identity. Outcomes must be named as OHLC proxies, not confirmed rejections.
- Keep PE-derived support evidence and CE-derived resistance evidence separate. A combined PCR/max-pain metric must not silently influence either side's score.
- A level that is not touched is not automatically a failed level. Report NO_TOUCH separately. A daily close exactly on the level is ambiguous, not a successful hold.
- Evaluate S1, S2, R1 and R2 independently and compare them with a distance-matched nearest-level baseline.
- Compare 5-, 10- and 20-session history windows as previously agreed; only choose recency weights after out-of-sample comparison.
- Do not enable ML based on all-candidate accuracy when the live output is four selected levels.

## Acceptance criteria before calling the method validated

1. Historical discovery uses the agreed multi-session window, with expiry continuity and CE/PE separation enforced.
2. Candidate evidence and score components are visible and traceable; weak candidates are rejected rather than forced into the report.
3. Backtest outcomes distinguish NO_TOUCH, gap-through, close-side hold proxy, close-side break proxy, inside-zone/ambiguous and missing data.
4. S1/S2/R1/R2 metrics are calculated independently using the exact production selector, with per-session outcomes, no-touch/gap-through/ambiguous counts, paired touched-session comparisons and a nearest-level baseline.
5. 5/10/20-session alternatives are compared on chronological, non-leaking data; thresholds/weights are fixed before the final holdout.
6. Synthetic unit tests, production build, lint, browser tests and real NSE ZIP validation pass.
7. ML remains inactive until its validation is aligned with the actual selected-level output and clears the pre-agreed independent-session gate.

## Verification boundary

The latest Quality workflow run on the selected-rank branch passed dependency security audits, lint, engine/backtest tests, production build and browser E2E. This verifies code and UI behaviour, not S/R accuracy. No real NSE multi-session backtest has yet been run as part of this audit, and no accuracy improvement is claimed. The current backtest uses the nearest expiry; user-selected non-nearest expiry overrides are not yet replayed.
