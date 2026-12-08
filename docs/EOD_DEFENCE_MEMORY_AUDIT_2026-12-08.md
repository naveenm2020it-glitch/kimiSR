# EOD defence-memory experiment — 8 December 2026

## Release decision

**NO-GO for a live selector change.** Neither the historical-defence blend nor the repeated-failure veto demonstrated a reliable improvement. Keep the current production selector unchanged and keep this experiment research-only. The previous EOD preview branch is not approved for production.

## Verified data

- Official NSE F&O archive: 90 sessions, 28 July–4 December 2026.
- 360/360 raw source reports matched the archive manifest's SHA-256 and byte-size records.
- 165,700 option rows (82,065 CE and 83,635 PE), plus 270 futures rows.
- UDiFF underlying close matched the official NSE index-close summary on all 90 sessions within 0.02 points.
- 75 signal / next-session pairs after 14 warm-up sessions; 45 discovery and 30 chronological holdout pairs. Holdout starts 22 October 2026.
- The 30-session holdout has been inspected in earlier project research. It is not a fresh untouched holdout.

## Experiments

The actual preview selector was modelled as nearest positive same-side OI strikes inside the 2% band (PE for support, CE for resistance). Three experimental alternatives were evaluated:

1. Four-factor research proxy: 35% same-side OI concentration, 25% positive OI addition, 20% same-side volume share, 20% proximity.
2. Historical defence blend: 80% four-factor score + 20% Beta(2,2)-smoothed prior 20-session price hold/break score. Historical feature excludes the signal-day bar.
3. Repeated-failure veto: exclude a candidate only after at least two prior decisive daily-ONL tests and when prior failures equal or exceed prior holds.

The four-factor comparison is a Python research reproduction of the option-chain factors, **not a byte-for-byte replay of the deployed TypeScript main-branch candidate generator**. The nearest-OI baseline reproduces the preview's level-selection concept. These limits must be preserved in any later interpretation.

## 30-session chronological holdout

Conditional hold rate is holds / (holds + breaks); no-touch and gap-through are separate.

| Method | Rank | Holds / breaks | Conditional hold proxy | No-touch | Gap-through |
|---|---:|---:|---:|---:|---:|
| Nearest OI | S1 | 7 / 3 | 70.0% | 10 | 10 |
| Nearest OI | S2 | 10 / 5 | 66.7% | 12 | 2 |
| Nearest OI | R1 | 5 / 8 | 38.5% | 6 | 11 |
| Nearest OI | R2 | 4 / 8 | 33.3% | 10 | 8 |
| Four-factor | S1 | 8 / 6 | 57.1% | 12 | 4 |
| Four-factor | S2 | 5 / 1 | 83.3% | 23 | 0 |
| Four-factor | R1 | 4 / 7 | 36.4% | 9 | 10 |
| Four-factor | R2 | 0 / 7 | 0.0% | 21 | 2 |
| Four-factor + history | S1 | 7 / 6 | 53.8% | 13 | 4 |
| Four-factor + history | S2 | 5 / 1 | 83.3% | 23 | 0 |
| Four-factor + history | R1 | 4 / 7 | 36.4% | 9 | 10 |
| Four-factor + history | R2 | 1 / 5 | 16.7% | 21 | 3 |
| Repeated-failure veto | S1 | 7 / 5 | 58.3% | 14 | 3 |
| Repeated-failure veto | S2 | 5 / 3 | 62.5% | 22 | 0 |
| Repeated-failure veto | R1 | 3 / 7 | 30.0% | 12 | 8 |
| Repeated-failure veto | R2 | 0 / 7 | 0.0% | 21 | 2 |

The four-factor S2 83.3% is based on only six decisive touches and had 23 no-touch sessions. The defence blend did not improve S1/S2/R1 and weakened R2 relative to the four-factor comparator. The repeated-failure veto marginally changed S1 but reduced its published-level coverage and worsened S2/R1; it did not fix resistance. The nearest-OI baseline itself has weak resistance results. None of these is a dependable overall gain.

## Calculation and calibration reports

The reproducible test pack delivered separately contains:
- a replay script and nine automated tests;
- per-rank / per-method metrics with Wilson 95% intervals;
- per-session / per-rank signals;
- every eligible candidate's OI, OI change, volume, option-premium change, proximity, ATR distance and prior 5/10/20-session reaction counts;
- paired decisive-outcome comparisons;
- historical-score bins versus later hold outcomes, with sample sizes and Wilson intervals;
- a full machine-readable JSON report.

The historical score is an uncalibrated feature, not a next-session reversal probability. The calibration table is diagnostic only.

## Outcome definition and limitations

Next-session official NIFTY daily OHLC is used. A hold is a range intersection followed by a close on the expected side; a break is a range intersection followed by a close on the wrong side. An open beyond the level is classified as gap-through. This is a daily-close proxy only: it cannot identify intraday touch order, rejection sequence, actual seller identity, forced liquidation, panic, fills, or profitability. Aggregate per-strike OI and option premium do not identify who initiated a position.

## Final engineering decision

Do not change the published selector or enable ML from these results. Do not merge PR #23 or deploy its preview as a claimed accuracy improvement. The next valid accuracy test must use a new forward NSE period, exact TypeScript live/backtest parity, and enough independent sessions. Any intraday-reversal claim requires a separate verified intraday dataset.
