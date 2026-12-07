# Nearest same-side OI selector — controlled research results

Date: 7 December 2026  
Branch: `research/nearest-oi-selector-2026-12-07`  
Pull request: #22 (draft; not merged)

## Method under test

- Support candidates are PE strikes below the official UDiFF underlying close with positive selected-expiry PE OI.
- Resistance candidates are CE strikes above the close with positive selected-expiry CE OI.
- Search band: strictly within 2% of the close.
- Two levels per side are selected by proximity, with the existing observed strike-grid spacing.
- The former weighted score is shown only as a diagnostic and is not used to choose the displayed levels.
- No inference is made that positive OI proves a participant is a seller or writer.

## Data and evaluation

The replay uses 90 accepted official NSE F&O sessions from 28 July through 4 December 2026. After a 14-session warm-up, 75 signal/next-session pairs remain: 45 discovery and 30 chronological holdout sessions. The 30-session holdout begins 22 October 2026 and has already been inspected in previous research; it is therefore not a fresh untouched forward test.

Outcome labels use the next session's official NIFTY index daily OHLC: a hold means the daily range intersects the candidate and the close finishes on the expected side. This is a daily-close proxy only. It does not reveal intraday touch order, the rejection path, executable fills, or profitability.

## Final 30-session holdout

Conditional hold rate = holds / (holds + breaks). Wilson 95% confidence intervals are shown.

| Rank | Previous weighted selector | Nearest same-side OI selector |
|---|---:|---:|
| S1 | 6 holds / 4 breaks = 60.0% (31.3–83.2%) | 7 / 3 = 70.0% (39.7–89.2%) |
| S2 | 3 / 3 = 50.0% (18.8–81.2%) | 10 / 5 = 66.7% (41.7–84.8%) |
| R1 | 5 / 8 = 38.5% (17.7–64.5%) | 5 / 8 = 38.5% (17.7–64.5%) |
| R2 | 0 / 4 = 0.0% (0.0–49.0%) | 4 / 8 = 33.3% (13.8–60.9%) |

Across the 120 requested rank slots:

| Outcome | Previous weighted selector | Nearest same-side OI selector |
|---|---:|---:|
| Hold proxies | 14 | 26 |
| Break proxies | 19 | 24 |
| No-touch | 59 | 38 |
| Gap-through | 15 | 31 |
| Ambiguous close | 1 | 1 |
| Withheld / invalid rank slot | 12 | 0 |

The new method delivered 12 more successful daily-close hold proxies and 17 more decisive touches (holds + breaks). It also produced 16 more gap-through outcomes and 5 more breaks. It does not solve the resistance problem: R1 remains 38.5% and R2 is 33.3% among decisive touches, both with wide confidence intervals.

## Decision

The nearest same-side OI selector is the best simple candidate found in the available historical replay and is the method used by this test branch. This is a research selection, not proof of a robust predictive edge. The historical holdout has already been examined and must not be reused for further tuning.

Keep ML disabled. Do not merge or deploy to the production `main` services until a genuinely new forward period demonstrates improvement. The in-app browser backtest uses the existing basis-adjusted futures daily OHLC proxy, whereas this offline replay used official NIFTY index daily OHLC; those measurements must not be mixed or described as identical.

## Limits

- Daily OHLC cannot validate intraday rejection or order of touch.
- Aggregate per-strike OI cannot identify actual seller/writer identity or trade initiator.
- A gap-through can invalidate a level before a later recovery; next-session open cannot be known from the prior EOD file.
- The holdout is only 30 sessions, so uncertainty remains high.
