# Customer release gates

This document is the release checklist for customer-facing use. Passing CI is necessary but is not sufficient.

## Current release decision

**NO-GO for customer production claims or trading reliance.** The app may be demonstrated as an experimental research tool with its limitations visible. Do not describe its levels as proven, profitable, or confirmed seller positions.

## Existing diagnostic evidence

The December 6, 2026 S/R discovery audit recorded weak results for the existing ranker:

- On the 18-session October–November replay, S2 touched 1/18 times (1 hold, 0 breaks, 17 no-touch), while the nearest-level baseline touched 4/18 (2 holds, 2 breaks, 14 no-touch).
- On a separate 28-pair January–February diagnostic, S2 touched 9/28 versus 12/28 for nearest-level; R2 touched 0/28 versus 3/28.
- The 5/10/20-session persistence research reproduction did not improve S2 touch frequency over the one-day score (7/24 vs 9/24; 5/21 vs 6/21; 2/12 vs 3/12).
- The January–February replay had unverified index high/low fields and was not a production TypeScript replay. These are warning signals, not final performance estimates.

Therefore the current evidence does **not** support marketing S2 as a strong level or claiming persistence improves accuracy. The revised heuristic score has not yet been run through an equivalent verified production replay.

## Blocking gates

### 1. Official historical dataset

- [ ] Import official NSE UDiFF F&O bhavcopy ZIPs only; retain original files and source dates.
- [ ] Record a manifest with date, filename, byte size, SHA-256, parser result, row count, symbol/expiry coverage and missing-session reason.
- [ ] Verify all expected sessions against the versioned official NSE F&O calendar.
- [ ] Reject duplicate dates, malformed archives, unexpected schemas, partial underlying-price coverage and unexplained gaps.
- [ ] Do not silently replace missing sessions, synthesize observations, or use a different expiry to fill a gap.

### 2. Genuine underlying OHLC outcomes

- [ ] Integrate a separately sourced official NSE index OHLC series for the exact index and session date.
- [ ] Validate its source, schema, date, symbol and numeric OHLC invariants.
- [ ] Use official index high/low/close for touch, hold, break, gap-through and ambiguous outcome classification.
- [ ] Keep the existing futures-basis outcome series explicitly labelled as proxy-only until this gate passes.
- [ ] Do not describe daily OHLC as proof of intraday rejection or price path.

### 3. Published-rank validation

- [ ] Freeze the candidate generator, scoring weights, 2% boundary, minimum spacing, fallback rules and rank definitions before the holdout.
- [ ] Run chronological walk-forward evaluation with no future-data leakage.
- [ ] Compare S1, S2, R1 and R2 independently against the same-session nearest-level baseline.
- [ ] Report touched, held, broken, no-touch, gap-through, ambiguous and invalid outcomes separately.
- [ ] Report paired comparisons, sample sizes, session counts, coverage, uncertainty intervals and performance by instrument/expiry regime.
- [ ] Require the predeclared acceptance criteria to pass on an untouched holdout. Do not tune on the holdout and then reuse it as evidence.
- [ ] Do not claim S2 is superior unless S2 itself passes this comparison.

### 4. Seller attribution and language

- [ ] Keep wording neutral: OI concentration, OI increase and option volume are observable; trader identity and trade initiation direction are not.
- [ ] Do not call a strike a confirmed seller/writer position from aggregate UDiFF data.
- [ ] Any future participant-data feature must document its aggregation level and must not imply per-strike attribution without evidence.

### 5. Calendar coverage

- [ ] Add each new year only from the official NSE F&O holiday circular and amendments.
- [ ] Include special sessions from the applicable official circular.
- [ ] Keep unknown years fail-closed. Never extrapolate weekends/holidays or invent future dates.
- [ ] Add tests for year boundaries, holidays, special sessions and amendment changes.

### 6. Product and operational quality

- [ ] Keep ML disabled until a separate published-rank validation gate is met.
- [ ] Keep 5/10/20-session persistence labelled experimental until it independently beats baseline on the frozen holdout.
- [ ] Verify mobile layout, keyboard/accessibility basics, error recovery, local import/export and delete flows.
- [ ] Verify stale/corrupt cache recovery and explicit source/date/expiry provenance in every report.
- [ ] Verify relay cold-start, timeout, rate limiting, archive size limits and failure messaging.
- [ ] Verify browser storage quota failures do not silently lose or partially save user data.
- [ ] Run dependency audit, lint, unit/engine tests, production build and browser end-to-end tests on the exact release commit.
- [ ] Smoke-test the deployed build and relay separately after an explicitly approved release.

## Promotion rule

A change can be merged/deployed only after every relevant gate is supported by recorded evidence. A green CI run alone does not clear data-quality, statistical-validation, seller-attribution or operational gates. Keep the stable production branch and rollback reference intact until release approval.
