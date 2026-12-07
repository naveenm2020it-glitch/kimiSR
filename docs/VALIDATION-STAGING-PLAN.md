# S/R validation staging plan

Date: 7 December 2026

## Branch / release boundary

- Validation branch: `fix/sr-full-validation-2026-12-07`
- Production branch: `main` (must remain unchanged until all release gates pass)
- Case 1 local-first candidate discovery and secondary-rank abstention are combined with the audited four-factor selector and guarded same-side OI fallback.
- The local OI-cluster generator is included for controlled experiments only. It is not wired into default live selection.
- ML and multi-session persistence remain disabled.

## Engineering cases included in this validation build

1. Local-first option-evidence discovery inside the 2% publication band.
2. Four-factor score diagnostics: OI concentration, positive OI addition, same-side volume and proximity. OI share-of-maximum remains diagnostic to avoid double-counting correlated OI concentration.
3. PE-only support and CE-only resistance evidence; futures OHLC is not inserted as an option-derived candidate.
4. Strike-grid-aware minimum separation and guarded same-side OI fallback.
5. S1/R1 primary publication with a 50% relative-score gate for distance-ranked S2/R2. This is a conservative engineering abstention rule, not a statistically validated probability threshold.
6. Live/backtest selector parity, separate selected/nearest denominators, and outcome reconciliation when a secondary rank is omitted.
7. Auditable candidate score breakdown and experimental local OI-cluster discovery tests.

## Validation gates

- GitHub Actions: dependency security audits, lint, TypeScript build, engine/backtest tests, relay tests and browser end-to-end tests.
- Historical replay: run the exact compiled TypeScript engine over official NSE UDiFF data; compare S1/S2/R1/R2 separately to frozen production and same-session nearest baselines.
- Data integrity: verify official underlying-index OHLC independently; do not call futures basis-shifted daily OHLC official index OHLC.
- Sample integrity: preserve chronological, untouched holdout; report holds, breaks, no-touch, gap-through, ambiguous, invalid, paired differences, confidence intervals and adverse penetration.
- Deployment: separate Render static frontend and relay, on this branch only. Do not change production services or their environment variables.
- Promotion: only consider main after all engineering, data-integrity, historical and forward-session gates pass. An inconclusive replay means no merge.

## Known limitations / blockers

- Daily OHLC cannot establish intraday touch order, rejection behaviour, seller identity or profitability.
- The previous S2 holdout sample was small and sparse; its 6/6 hold result occurred on only six touched sessions out of 30 and is not reliable proof.
- The 50% secondary score threshold is not calibrated and needs untouched out-of-sample evaluation.
- The current one-session option-chain pipeline still needs a separately designed multi-session test. The 5/10/20 persistence experiment did not demonstrate a stable win and stays disabled.
- The 2026 F&O holiday calendar must be extended from an official NSE circular before using 2027 trading dates.

## Deployment note

A Render link checks that the browser app, archive relay, UI, local storage, report generation and download path work together. It does not validate predictive accuracy. Production promotion is a separate decision and is blocked until the above gates pass.
