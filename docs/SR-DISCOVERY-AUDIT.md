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
| High | The active heuristic score uses only OI dominance, OI share and distance from close. It does not directly use the OI-change or same-side volume features that create candidates. | OI-addition and volume candidates can be generated and displayed but are not directly rewarded by the fallback score. |
| High | Backtest labels a candidate 0 when the next session does not touch it. | NO_TOUCH is conflated with a failed/broken level, biasing the target and accuracy. |
| High | Backtest evaluates all candidate rows, not the four levels actually selected for output (S1/S2/R1/R2). | Candidate-level accuracy does not measure the quality of the levels users receive. |
| High | Backtest admits sessions with only one candidate on either side, while live analysis requires at least two per side. | Training/evaluation includes sessions the production pipeline would reject. |
| High | No minimum score/evidence-quality threshold is applied before selecting the top two levels. | Weak candidates can be promoted merely because two candidates exist. |
| High | PCR combines PE and CE OI and is included in both sides' feature vectors; max pain also combines CE/PE OI and can become a directional candidate. | This conflicts with the project's strict CE/PE separation rule unless explicitly treated as a separate neutral context signal. |
| Medium | Near-price deduplication drops a nearby candidate without merging its source evidence unless the prices are exactly equal. | A futures/range signal near an option strike can disappear from the evidence shown for that level. |
| Medium | Existing tests verify rank-by-distance, but do not test the active heuristic weights, weak-level rejection, NO_TOUCH handling, or per-rank outcomes. | The most accuracy-sensitive logic is not protected by regression tests. |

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
