# Support / Resistance discovery audit

Audit date: 6 December 2026  
Repository: `naveenm2020it-glitch/kimiSR`  
Audit base: `main` at `248d299307558376b5bc8ea0975f012fbc0d1579`  
Working branch: `fix/local-range-candidate-discovery`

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
| High | Historical replays show the current score-selected secondary levels underperform the nearest-level baseline, especially S2/R2. OI share and OI dominance are highly correlated (r≈0.90). | No score weights changed. The sample is still too small and partly uses unverified index high/low fields; extend the holdout before changing the score. |
| High | OI walls, OI additions and volume hotspots were selected from the full option chain before the live 2% distance filter. A dominant far-away strike could therefore hide all useful local evidence on that side. | Fixed on `fix/local-range-candidate-discovery`: option evidence is now ranked inside the 2% publication range, with a regression test for out-of-range global walls. |
| Medium | The agreed 5/10/20-session history-window comparison is still absent; recent work only evaluates the one-day method over 5/10/20-signal samples. | No multi-session OI persistence or recency-weighted discovery method has been implemented or validated. |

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

These are correctness safeguards and a more faithful test harness, not evidence of improved prediction accuracy. The latest Quality workflow run passed dependency audits, lint, engine/backtest tests, production build and browser E2E. Preliminary historical replays now exist, but the agreed multi-session persistence comparison and a larger independent holdout remain outstanding.

## Preliminary historical replay (diagnostic only)

- Official October–November sample: 20 F&O sessions (23 Oct–19 Nov 2026). UDiFF underlying closes matched official NIFTY 50 index closes on all 20 sessions. The local-range candidate fix increased four-level publication from 16/20 to 20/20 sessions. Eighteen interior sessions had next-session official index OHLC labels.
- Secondary January–February sample: Run 4 + Run 5 contain 40 sessions and 63,066 option rows. The earlier verification report retains 28 signal/next-session pairs after excluding eight unverified index dates and affected next sessions. This replay uses the backfill's index OHLC fields; high/low values were not independently re-verified, and the option-only data does not reproduce the production futures path.
- On the 28-signal secondary sample, local-range candidate discovery produced four levels on 28/28 signals versus 24/28 with full-chain-first candidate selection.
- The current heuristic's S2 touched 9/28 times versus 12/28 for the nearest-level baseline; R2 touched 0/28 versus 3/28. R1 also had fewer touches than the nearest baseline. In the separate official October–November sample, S2 touched 1/18 versus 4/18 for nearest-level selection.
- OI share and OI dominance correlated at approximately 0.90 across 155 local candidates, confirming that the current score double-counts related OI concentration. Simple score variants did not demonstrate a stable improvement over the nearest baseline.
- A separate OI-persistence diagnostic was run on the January–February artifacts. It used the same exact expiry and exact strike across each 5/10/20-session lookback, with PE and CE OI kept separate; the persistence score was the average daily same-side OI share at that strike. The one-day and persistence methods ranked the same current-session candidate pool, isolating ranking rather than changing candidate discovery.\n- After the lookback and verification exclusions, the experiment had 24 five-session, 21 ten-session and 12 twenty-session signal/next-session pairs. S2 touches were 7/24, 5/21 and 2/12 for persistence versus 9/24, 6/21 and 3/12 for the one-day heuristic. R1 persistence also had fewer touches than one-day (5/24, 5/21 and 3/12 versus 8/24, 8/21 and 5/12). R2 had no touches under either OI-ranking method; the nearest-level baseline touched 6/24, 6/21 and 4/12.\n- S1 was unchanged at 5/10 sessions. At 20 sessions persistence produced 6 touches versus 5, but the additional touch was a break rather than a hold improvement (3 holds / 3 breaks versus 3 holds / 2 breaks). No tested window showed a convincing improvement in hold outcomes.\n- This persistence replay is diagnostic only: it is a research Python reproduction, not an execution of the production TypeScript engine; it uses daily index OHLC proxies rather than the exact production futures-derived OHLC path; index high/low fields were not independently verified; and candidate pools were held constant to isolate ranking. The shrinking samples and data limitations do not justify changing live weights or enabling persistence.

These results identify a weak secondary-level ranking rule; they do not establish a profitable trading edge. The Jan–Feb sample's index high/low verification limitation and the small sample sizes prevent final score selection.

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

The latest Quality workflow run on the candidate-range branch passed dependency security audits, lint, engine/backtest tests, production build and browser E2E. This verifies code and UI behaviour, not S/R accuracy. Preliminary single-day heuristic replays used real NSE option data, but the agreed multi-session OI-persistence backtest has not yet been run and no accuracy improvement is claimed. User-selected non-nearest expiry overrides are not yet replayed.
