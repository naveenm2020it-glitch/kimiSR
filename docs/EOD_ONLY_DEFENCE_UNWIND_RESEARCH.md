# EOD-only support/resistance: defence and unwind evidence

Date: 8 December 2026  
Branch: `research/eod-defense-break-risk-2026-12-08`  
Purpose: improve next-session interpretation without a live feed.

## Data and evaluation boundary

The available research archive contains 90 official NSE F&O sessions from 28 July to 4 December 2026, with 165,700 option rows and 270 futures rows. After 14 warm-up sessions, 75 signal/next-session pairs remain: 45 discovery and 30 chronological holdout sessions.

The final 30-session window begins 22 October 2026. It has already been inspected in previous experiments and is **not a fresh untouched validation period**.

The outcome labels use official next-session NIFTY daily OHLC. A hold is a daily range intersection followed by a close on the expected side. A break is a range intersection followed by a close on the wrong side. A gap-through is identified first when the next open is already beyond the level. These labels cannot reveal intraday touch order, the rejection path, actual fills, or trading P&L.

## What the nearest-OI selector achieved

On the previously inspected 30-session holdout, selecting the two nearest same-side OI-positive strikes for each side produced:

| Rank | Holds | Breaks | Gap-through | No-touch |
|---|---:|---:|---:|---:|
| S1 | 7 | 3 | 10 | 10 |
| S2 | 11 | 5 | 2 | 12 |
| R1 | 5 | 8 | 11 | 6 |
| R2 | 4 | 8 | 8 | 10 |
| **All 120 rank slots** | **27** | **24** | **31** | **38** |

Resistance is still materially weaker than support. These observations do not establish future reversal probabilities.

## Why the ML probability is not displayed

The walk-forward two-stage experiment estimated candidate touch likelihood and hold likelihood on prior dates only. Side-separated stage-two AUC was weak (approximately 0.57 for support and 0.59 for resistance), and probability Brier scores were worse than the base-rate forecast. Selecting levels by predicted success did not improve the nearest-level holdout outcomes. The model is therefore not allowed to choose levels or display calibrated probabilities.

## OI-change / option-premium pattern experiment

For the two nearest selected levels per side in the same 30-session exploratory holdout, the following sign-pattern groups were observed:

| Side | EOD pattern proxy | n | Holds | Breaks | Gap-through | No-touch |
|---|---|---:|---:|---:|---:|---:|
| Support | Possible writer build (OI up, premium down) | 45 | 13 | 8 | 10 | 14 |
| Support | Possible option demand (OI up, premium up) | 12 | 4 | 0 | 1 | 7 |
| Support | Possible writer unwind (OI down, premium up) | 2 | 0 | 0 | 1 | 1 |
| Resistance | Possible writer build (OI up, premium down) | 30 | 3 | 8 | 11 | 8 |
| Resistance | Possible option demand (OI up, premium up) | 23 | 4 | 8 | 6 | 5 |
| Resistance | Possible writer unwind (OI down, premium up) | 5 | 1 | 0 | 2 | 2 |

The unwind groups are too small for reliable rate estimates. The writer-build and option-demand groups do not show a consistent improvement across support and resistance. These patterns are therefore **displayed as context only** and do not alter the selected levels.

The phrase “possible writer unwind / short-cover proxy” is intentional. Aggregate EOD OI and premium changes do not identify which participant opened or closed a position and cannot confirm seller panic or forced exits.

## Expiry correctness

The prior selector allowed an option expiry equal to the signal date, even though the report is for the following session. In this 75-pair sample, 16 signal dates had an option expiry on the signal date. The code now requires option expiry and the chosen futures expiry to be strictly after the signal date.

A local replay comparing inclusive and strict-next-expiry versions of the nearest-strike selector produced the same rank outcomes in this sample (53 holds, 61 breaks, 69 gap-throughs and 117 no-touches across 300 rank slots). This correction is a contract-validity fix, not a claimed accuracy gain.

## What the preview displays

- A reaction zone one observed strike interval wide, centred on each selected strike.
- Same-side option OI change and option premium change.
- One of the EOD sign-pattern labels: possible writer build, possible writer unwind, possible option demand, possible position reduction, or mixed/unavailable.
- Whether the previous close-to-close index move was toward or away from the zone. A 0.15% deadband labels small moves as flat.
- A qualitative break-pressure proxy, not a percentage probability.

These are next-session EOD diagnostics. The app has no intraday confirmation feed in this phase. The next-session open is unknown at report time; an opening gap beyond a level can invalidate it before any reaction.

## Release decision

Keep the nearest same-side OI selector as the level generator, keep ML disabled, and use the new EOD indicators as explanatory context only. The currently available holdout has been repeatedly inspected and cannot be used to claim a new accuracy gain. A new forward period is required before publishing reversal percentages or claiming improved S1/S2/R1/R2 accuracy.
