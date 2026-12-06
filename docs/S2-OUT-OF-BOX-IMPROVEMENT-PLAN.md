# S2 out-of-the-box improvement research plan

Date: 6 December 2026

Status: research plan only. No production S2 scoring or selection behaviour is changed by this document.

## Executive recommendation

Do not try to improve S2 by merely increasing the weight of OI, OI change, volume, or proximity. The evidence so far does not show a stable win from simple score-weight changes or average same-strike OI persistence.

The best next hypothesis is a **distinct defended OI cluster** method:

1. Discover all meaningful PE OI zones inside the publication range rather than only a small set of globally strongest strikes.
2. Aggregate OI across neighbouring strikes to identify a zone rather than trusting one isolated strike.
3. Select S1 and S2 as two distinct zones. S2 should be the strongest defensible lower zone after S1 is chosen, not simply the next item from an arbitrary small candidate list.
4. Add volatility-normalised distance and only pre-signal price-reaction evidence as independent quality checks.
5. Evaluate the complete method in the production TypeScript engine against the existing heuristic and nearest-level baseline.

This is a hypothesis to test, not a claim that S2 accuracy has improved.

## What the current engine is doing

The production selector currently:
- generates a small candidate set from the largest same-side OI walls, strongest OI addition, and largest same-side volume hotspot;
- computes a shared score from OI dominance, positive OI addition, same-side volume share, and proximity;
- selects two candidates by score, then labels the selected levels by distance from the close as S1/S2 (and R1/R2).

This creates a weakness for S2: it is a second level chosen from a narrow, partly overlapping candidate list. It is not a separate search for the strongest distinct support zone below S1.

The candidate-range fix in PR #14 is an important prerequisite because it selects OI evidence inside the 2% publication range before choosing local walls. However, PR #14 is a separate draft branch and is not included in PR #16's current main-based diff. Reconcile that branch before comparing new S2 discovery methods. Do not confuse the local-range correctness fix with evidence of higher accuracy.

## Evidence that should guide the work

### Persistence is not the answer by itself

The existing 5/10/20-session persistence experiment used a fixed same-day candidate pool and averaged the same-strike OI share over prior sessions. It did not beat the one-day heuristic on S2 conditional hold rates and should remain research-only.

The previous comparison also needs careful interpretation: raw touch counts favour nearer levels. From the five-session sample:
- one-day heuristic: 4 holds / 5 breaks = 44.4% hold rate among touched S2 levels;
- persistence: 3 holds / 4 breaks = 42.9%;
- nearest baseline: 6 holds / 9 breaks = 40.0%.

These are small-sample close-side daily-OHLC proxies, not proven intraday reactions or trading outcomes. The result does not prove the heuristic is better; it shows why touch totals alone are not an accuracy metric.

### Avoid double-counting OI

The earlier candidate audit found OI share-of-maximum and OI dominance were highly correlated (approximately 0.90 in that sample). Do not give both full independent score weights. A useful new feature should add different information, such as local cluster density relative to its neighbours, prior price defence, or volatility-normalised distance.

## Experiments, in priority order

### Experiment A — local OI cluster discovery (first)

For PE support candidates, work only with PE OI. Keep CE resistance calculations completely separate.

- Restrict the discovery universe to the same publication range as live output.
- Derive the strike interval from the selected expiry; do not hardcode one grid for every index.
- For each in-range strike, calculate a local OI density using a small neighbouring-strike kernel (initial diagnostic: centre weight 1.0, adjacent-strike weight 0.5, two-strike weight 0.25).
- Identify local peaks and apply non-maximum suppression so one broad OI wall cannot generate several duplicate levels.
- Keep the actual listed strike as the level; retain the cluster's weighted centre and member strikes as diagnostics.
- Rank candidate zones by local density and local contrast versus the nearby background, not by raw OI alone.
- Choose S1 first; then choose S2 from a different cluster below S1, subject to the observed strike grid and minimum separation.

Run a radius sensitivity check (one and two neighbouring strikes) as separate pre-registered variants. Do not optimize dozens of kernels against the final holdout.

### Experiment B — volatility-normalised distance

Compute an ATR-style range from preceding completed sessions only. Express candidate distance as a multiple of ATR, not just a percentage of spot.

First report outcomes in fixed distance buckets (for example, below 0.5 ATR, 0.5–1 ATR, 1–1.5 ATR, 1.5–2 ATR, and above 2 ATR). Only consider an S2 selection rule after these buckets show a stable relationship with hold/break outcomes on training/validation data.

Do not assume that farther is better or that closer is better. S2 must be meaningfully distinct from S1 while remaining a plausible next downside zone.

### Experiment C — prior price-zone defence / failure memory

For each candidate S2 level, inspect only sessions before the signal date. Using the same clearly labelled underlying-equivalent OHLC proxy as the production path:
- count distinct tests of the candidate zone;
- count tests followed by a close back above support;
- count closes through support;
- track how recently the last failure occurred;
- track whether the zone later regained evidence after a failure.

Use a smoothed estimate rather than raw percentages so one historic touch cannot dominate. Example diagnostic prior: Beta(2,2), with the number of prior tests shown alongside the estimate. Keep this feature non-computable when prior OHLC coverage is missing; never silently treat missing history as zero.

Daily OHLC cannot prove intraday rejection. Describe these as historical close-side defence proxies only.

### Experiment D — option-premium / OI confirmation (later)

Explore same-contract option premium changes using the UDiFF previous-close field, selected expiry, strike, and side. Compare premium/time-value movement with similar-moneyness contracts to reduce the effect of broad market movement and volatility changes.

Only score this when the prior premium is valid and the contract mapping is exact. Missing or zero previous premium must be NON_COMPUTABLE, not a zero return. Treat the result as a weak positioning proxy; it cannot identify the trade initiator or confirm an option writer. Do not add this feature until its data quality and standalone value are established.

## Evaluation protocol

Use the same production TypeScript candidate generation, scoring, rank assignment, and next-session outcome code for every variant. Do not rely on a separate Python reproduction for the final comparison.

Report S2 separately and retain S1/R1/R2 guardrails.

Primary metrics:
1. Touch-conditional hold rate, with holds and breaks shown as counts.
2. Paired hold-rate difference against the nearest-level S2 on the same sessions where both levels were touched.
3. Break rate, gap-through rate, no-touch rate, and invalid/ambiguous counts per eligible signal session.
4. Adverse penetration below S2 in ATR units and close recovery above S2, clearly labelled as daily-OHLC proxies.

Do not use raw touch count as the primary accuracy metric. A level that is closer will naturally be touched more often.

Use chronological train / validation / untouched holdout splits with purged boundaries. Pre-register the features and thresholds before the holdout is opened. Compare variants on identical signal dates and expiry eligibility. Report sample sizes, confidence intervals, missing sessions, and results by volatility regime. The current 12–28-signal experiments are diagnostic only; seek at least 100 independent holdout signal sessions before considering a production decision, and preferably more.

## Acceptance gates

An S2 variant may be considered for production only if:
- it improves paired touch-conditional hold performance over both the current heuristic and nearest baseline on the untouched holdout;
- the improvement is not achieved by increasing break or gap-through risk;
- it remains stable across separate date blocks, volatility regimes, and valid expiry cohorts;
- S1, R1, and R2 do not materially regress;
- all data-quality, unit-test, lint, build, and browser tests pass;
- the same algorithm in the live engine and backtest is exercised.

A better hold rate with a tiny sample is not enough. If the holdout is inconclusive, keep the current production method and continue collecting data.

## Current decision

- Keep current production scoring weights unchanged.
- Keep 5/10/20-session average OI persistence disabled.
- Reconcile PR #14's local-range fix before new candidate-discovery comparisons.
- Prototype Experiment A first, then test B and C as independent additions.
- Treat premium/OI confirmation as a later research branch.
- Keep machine learning disabled until selected-rank validation passes a separate gate.
