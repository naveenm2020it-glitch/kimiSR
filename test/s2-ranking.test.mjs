import { buildEodReactionEvidence, classifyCandidateOutcome, generateCandidates, generateLocalOiClusterCandidates, MAX_CANDIDATE_DISTANCE_PCT, MAX_PUBLISH_DISTANCE_RANGE_MULTIPLIER, MIN_SECONDARY_SCORE_RATIO, maximumPublishedLevelDistance, minimumLevelSeparation, scoreCandidateEvidence, selectCandidatesWithFallback, selectPublishedLevels } from '../src/lib/levels';

const closeTo = (actual, expected, message) => {
  if (!Number.isFinite(actual) || Math.abs(actual - expected) > 1e-12) {
    throw new Error(message + ': expected ' + expected + ', received ' + actual);
  }
};

const normal = scoreCandidateEvidence([0.5, 0.7, 0.5, 0.8, 0.6]);
closeTo(normal.oiShareOfMax, 0.7, 'OI share-of-maximum diagnostic');
closeTo(normal.oiConcentration, 0.8, 'OI concentration component');
closeTo(normal.oiChangeNormalized, 0.5, 'signed normalized OI change diagnostic');
closeTo(normal.positiveOiAddition, 0.5, 'positive OI addition component');
closeTo(normal.optionVolume, 0.6, 'option volume component');
closeTo(normal.proximity, 2 / 3, 'proximity component');
closeTo(normal.score, 0.35 * 0.8 + 0.25 * 0.5 + 0.20 * 0.6 + 0.20 * (2 / 3), 'combined score');

// Negative OI change must not earn a positive-addition contribution.
const negativeOi = scoreCandidateEvidence([0, 0.9, -0.75, 0.4, 0.3]);
closeTo(negativeOi.positiveOiAddition, 0, 'negative OI change clamp');
closeTo(negativeOi.proximity, 1, 'at-the-money proximity clamp');

// Extreme positive OI change is capped at one; far candidates receive zero proximity.
const capped = scoreCandidateEvidence([3, 1, 4, 0.5, 0.25]);
closeTo(capped.positiveOiAddition, 1, 'positive OI change upper clamp');
closeTo(capped.proximity, 0, 'far-distance proximity clamp');
closeTo(capped.score, 0.35 * 0.5 + 0.25 + 0.20 * 0.25, 'bounded combined score');

for (const bad of [
  [], [0, 0, 0, 0], [0, 0, NaN, 0, 0], [0, 0, 0, Infinity, 0],
  [0, -0.01, 0, 0, 0], [0, 1.01, 0, 0, 0],
  [0, 0, 0, -0.01, 0], [0, 0, 0, 1.01, 0], [0, 0, 0, 0, -0.01], [0, 0, 0, 0, 1.01],
]) {
  let rejected = false;
  try { scoreCandidateEvidence(bad); } catch (error) { rejected = error instanceof RangeError; }
  if (!rejected) throw new Error('invalid feature vector was not rejected');
}

// End-of-day option OI/premium patterns are clearly labelled as proxies, never probabilities.
const eodEvidenceSnapshot = {
  symbol: 'NIFTY',
  close: 10030,
  prevClose: 10000,
  strikes: [{
    strike: 9900, peOi: 120, peOiChg: 20, peClose: 8, pePrevClose: 10,
    ceOi: 80, ceOiChg: -20, ceClose: 12, cePrevClose: 10,
    peVol: 10, ceVol: 10,
  }],
};
const supportBuild = buildEodReactionEvidence({ level: 9900, side: 'S', source: 'test' }, eodEvidenceSnapshot);
if (supportBuild.positioningSignal !== 'POSSIBLE_WRITER_BUILD' ||
    supportBuild.marketContext !== 'MOVING_AWAY_FROM_ZONE' || supportBuild.breakPressure !== 'LOWER' ||
    supportBuild.zoneLow !== 9875 || supportBuild.zoneHigh !== 9925) {
  throw new Error('positive PE OI change plus falling PE premium was not labelled as a possible support-defence proxy: ' + JSON.stringify(supportBuild));
}
const supportUnwind = buildEodReactionEvidence({ level: 9900, side: 'S', source: 'test' }, {
  ...eodEvidenceSnapshot,
  close: 9950,
  strikes: [{ ...eodEvidenceSnapshot.strikes[0], peOi: 80, peOiChg: -20, peClose: 12, pePrevClose: 10 }],
});
if (supportUnwind.positioningSignal !== 'POSSIBLE_WRITER_UNWIND' ||
    supportUnwind.marketContext !== 'APPROACHING_ZONE' || supportUnwind.breakPressure !== 'ELEVATED') {
  throw new Error('falling PE OI plus rising PE premium was not labelled as a possible support-unwind risk: ' + JSON.stringify(supportUnwind));
}
const resistanceUnwind = buildEodReactionEvidence({ level: 10100, side: 'R', source: 'test' }, {
  ...eodEvidenceSnapshot,
  close: 9900,
  strikes: [{ ...eodEvidenceSnapshot.strikes[0], strike: 10100, ceOi: 80, ceOiChg: -20, ceClose: 12, cePrevClose: 10 }],
});
if (resistanceUnwind.positioningSignal !== 'POSSIBLE_WRITER_UNWIND' ||
    resistanceUnwind.marketContext !== 'MOVING_AWAY_FROM_ZONE') {
  throw new Error('CE writer-unwind proxy or resistance market-context direction was wrong');
}
const missingPremium = buildEodReactionEvidence({ level: 9900, side: 'S', source: 'test' }, {
  ...eodEvidenceSnapshot,
  strikes: [{ ...eodEvidenceSnapshot.strikes[0], peClose: null, pePrevClose: null }],
});
if (missingPremium.positioningSignal !== 'MIXED_OR_UNAVAILABLE' || missingPremium.premiumChangePct !== null) {
  throw new Error('missing option premium inputs were converted into a false positioning signal');
}

console.log('ALL S2 SCORE BREAKDOWN TESTS PASSED');


// Experimental local OI cluster discovery must find distinct peaks and keep
// PE support evidence separate from CE resistance evidence.
const clusterSnap = {
  close: 10000,
  symbol: 'NIFTY',
  strikes: [
    { strike: 9900, peOi: 10, ceOi: 900, peOiChg: 0, ceOiChg: 0, peVol: 0, ceVol: 0 },
    { strike: 9910, peOi: 80, ceOi: 10, peOiChg: 0, ceOiChg: 0, peVol: 0, ceVol: 0 },
    { strike: 9920, peOi: 10, ceOi: 10, peOiChg: 0, ceOiChg: 0, peVol: 0, ceVol: 0 },
    { strike: 9930, peOi: 10, ceOi: 10, peOiChg: 0, ceOiChg: 0, peVol: 0, ceVol: 0 },
    { strike: 9940, peOi: 10, ceOi: 10, peOiChg: 0, ceOiChg: 0, peVol: 0, ceVol: 0 },
    { strike: 9950, peOi: 20, ceOi: 10, peOiChg: 0, ceOiChg: 0, peVol: 0, ceVol: 0 },
    { strike: 9960, peOi: 100, ceOi: 10, peOiChg: 0, ceOiChg: 0, peVol: 0, ceVol: 0 },
    { strike: 9970, peOi: 20, ceOi: 10, peOiChg: 0, ceOiChg: 0, peVol: 0, ceVol: 0 },
    { strike: 9980, peOi: 10, ceOi: 10, peOiChg: 0, ceOiChg: 0, peVol: 0, ceVol: 0 },
    { strike: 10010, peOi: 900, ceOi: 10, peOiChg: 0, ceOiChg: 0, peVol: 0, ceVol: 0 },
    { strike: 10020, peOi: 10, ceOi: 10, peOiChg: 0, ceOiChg: 0, peVol: 0, ceVol: 0 },
    { strike: 10030, peOi: 10, ceOi: 10, peOiChg: 0, ceOiChg: 0, peVol: 0, ceVol: 0 },
    { strike: 10040, peOi: 10, ceOi: 10, peOiChg: 0, ceOiChg: 0, peVol: 0, ceVol: 0 },
    { strike: 10050, peOi: 10, ceOi: 20, peOiChg: 0, ceOiChg: 0, peVol: 0, ceVol: 0 },
    { strike: 10060, peOi: 10, ceOi: 100, peOiChg: 0, ceOiChg: 0, peVol: 0, ceVol: 0 },
    { strike: 10070, peOi: 10, ceOi: 20, peOiChg: 0, ceOiChg: 0, peVol: 0, ceVol: 0 },
    { strike: 10080, peOi: 10, ceOi: 10, peOiChg: 0, ceOiChg: 0, peVol: 0, ceVol: 0 },
  ],
};
const supportClusters = generateLocalOiClusterCandidates(clusterSnap, 'S');
const resistanceClusters = generateLocalOiClusterCandidates(clusterSnap, 'R');
if (supportClusters.length < 2 || supportClusters[0].level !== 9960 || supportClusters[1].level !== 9910) {
  throw new Error('PE local OI cluster discovery failed to identify two distinct support peaks: ' + JSON.stringify(supportClusters));
}
if (resistanceClusters.length < 1 || resistanceClusters[0].level !== 10060 || resistanceClusters.some((candidate) => candidate.side !== 'R')) {
  throw new Error('CE local OI cluster discovery failed or mixed side evidence: ' + JSON.stringify(resistanceClusters));
}
for (const bad of [0, 3, 1.5, NaN]) {
  let rejected = false;
  try { generateLocalOiClusterCandidates(clusterSnap, 'S', bad); } catch (error) { rejected = error instanceof RangeError; }
  if (!rejected) throw new Error('invalid OI cluster radius was accepted');
}


// Local OI walls outside 2% must not suppress useful evidence inside the range.
const rangeRows = [
  { strike: 24000, peOi: 1000000, peOiChg: 90000, peVol: 900000, ceOi: 0, ceOiChg: 0, ceVol: 0 },
  { strike: 25800, peOi: 400000, peOiChg: 40000, peVol: 400000, ceOi: 0, ceOiChg: 0, ceVol: 0 },
  { strike: 25900, peOi: 500000, peOiChg: 50000, peVol: 500000, ceOi: 0, ceOiChg: 0, ceVol: 0 },
  { strike: 26100, peOi: 0, peOiChg: 0, peVol: 0, ceOi: 500000, ceOiChg: 50000, ceVol: 500000 },
  { strike: 26200, peOi: 0, peOiChg: 0, peVol: 0, ceOi: 400000, ceOiChg: 40000, ceVol: 400000 },
  { strike: 28000, peOi: 0, peOiChg: 0, peVol: 0, ceOi: 1000000, ceOiChg: 90000, ceVol: 900000 },
];
const rangeSnap = { close: 26000, symbol: 'NIFTY', strikes: rangeRows };
const globalRangeCandidates = generateCandidates(rangeSnap);
const localRangeCandidates = generateCandidates(rangeSnap, MAX_CANDIDATE_DISTANCE_PCT);
if (!globalRangeCandidates.some((candidate) => candidate.side === 'S' && candidate.level === 24000) ||
    !localRangeCandidates.some((candidate) => candidate.side === 'S' && candidate.level === 25900) ||
    localRangeCandidates.some((candidate) => candidate.level === 24000 || candidate.level === 28000) ||
    !localRangeCandidates.some((candidate) => candidate.side === 'R' && candidate.level === 26100)) {
  throw new Error('local-first candidate filtering failed to exclude distant OI walls and retain local PE/CE evidence');
}

// Fallback should fill a second level only from valid same-side OI strikes inside the range.
const fallbackRows = [
  { strike: 9880, peOi: 150, peOiChg: 0, peVol: 0, ceOi: 0, ceOiChg: 0, ceVol: 0 },
  { strike: 9900, peOi: 200, peOiChg: 10, peVol: 50, ceOi: 0, ceOiChg: 0, ceVol: 0 },
  { strike: 10100, peOi: 0, peOiChg: 0, peVol: 0, ceOi: 200, ceOiChg: 10, ceVol: 50 },
  { strike: 10120, peOi: 0, peOiChg: 0, peVol: 0, ceOi: 150, ceOiChg: 0, ceVol: 0 },
];
const fallbackSnap = {
  tradeDate: '2026-12-01', symbol: 'NIFTY', expiry: '2026-12-31',
  close: 10000, prevClose: 9980, daysToExpiry: 30, strikes: fallbackRows,
  fut: { open: 10000, high: 10050, low: 9950, close: 10000, prevClose: 9980, volume: 100, oi: 1000, oiChg: 0 },
};
const fallback = selectCandidatesWithFallback(fallbackSnap);
if (fallback.diagnostics.primarySupport !== 1 || fallback.diagnostics.primaryResistance !== 1 ||
    fallback.diagnostics.finalSupport !== 2 || fallback.diagnostics.finalResistance !== 2 ||
    !fallback.candidates.some((candidate) => candidate.source.includes('Fallback put OI')) ||
    !fallback.candidates.some((candidate) => candidate.source.includes('Fallback call OI'))) {
  throw new Error('guarded OI fallback failed to add a second distinct same-side level');
}
const fallbackPublished = selectPublishedLevels(fallbackSnap, fallback.candidates);
if (fallbackPublished.selected.length < 2 || fallbackPublished.selected.length > 4 || fallbackPublished.nearest.length !== 4) {
  throw new Error('shared selector must preserve both primary levels, apply the secondary quality gate, and retain all nearest baselines');
}
for (const side of ['S', 'R']) {
  const picked = fallbackPublished.selected.filter((candidate) => candidate.side === side);
  if (picked.length < 1 || picked.length > 2 || picked[0].rank !== 1 ||
      (picked.length === 2 && (picked[1].rank !== 2 || picked[1].score < picked[0].score * MIN_SECONDARY_SCORE_RATIO))) {
    throw new Error('shared selector published an invalid primary/secondary rank for ' + side);
  }
}

// Validate observed 25-point spacing and ensure a neighbouring listed strike can remain S2/R2.
const fineGridSnap = {
  close: 26050, symbol: 'FINNIFTY', daysToExpiry: 10, prevClose: 26025,
  fut: { high: 26125, low: 25975 },
  strikes: Array.from({ length: 17 }, (_, index) => ({
    strike: 25880 + index * 25,
    ceOi: 50000 + index * 100, peOi: 52000 + index * 100,
    ceOiChg: 1000 + index * 10, peOiChg: 1200 + index * 10,
    ceVol: 4000 + index * 20, peVol: 4500 + index * 20,
  })),
};
closeTo(minimumLevelSeparation(fineGridSnap), 25, 'observed FINNIFTY grid separation');
const fineGridCandidates = [
  { level: 26025, side: 'S', source: 'adjacent FINNIFTY support 1' },
  { level: 26000, side: 'S', source: 'adjacent FINNIFTY support 2' },
  { level: 26075, side: 'R', source: 'adjacent FINNIFTY resistance 1' },
  { level: 26100, side: 'R', source: 'adjacent FINNIFTY resistance 2' },
];
const fineGridPublished = selectPublishedLevels(fineGridSnap, fineGridCandidates);
if (fineGridPublished.selected.length !== 4) {
  throw new Error('minimum spacing rejected valid adjacent 25-point FINNIFTY levels');
}
let invalidSpacingRejected = false;
try { minimumLevelSeparation({ ...fineGridSnap, close: 0 }); } catch (error) { invalidSpacingRejected = error instanceof RangeError; }
if (!invalidSpacingRejected) throw new Error('minimum spacing accepted a non-positive reference close');


// OI share-of-maximum is diagnostic only; changing it cannot change the score.
const sameEvidenceLowOiMax = scoreCandidateEvidence([0.5, 0.1, 0.5, 0.8, 0.6]);
const sameEvidenceHighOiMax = scoreCandidateEvidence([0.5, 0.99, 0.5, 0.8, 0.6]);
closeTo(sameEvidenceLowOiMax.score, sameEvidenceHighOiMax.score, 'OI max diagnostic must not be counted a second time');

// Bounded production discovery must identify local PE/CE cluster peaks instead
// of automatically selecting only the globally largest isolated OI print.
const localPeakRows = clusterSnap.strikes.map((row) => ({
  ...row,
  peOi: row.strike === 9900 ? 600 : row.strike === 9950 || row.strike === 9970 ? 350 : row.strike === 9960 ? 500 : 10,
  ceOi: row.strike === 10050 || row.strike === 10070 ? 350 : row.strike === 10060 ? 500 : 10,
}));
const localPeakSnap = {
  ...clusterSnap,
  prevClose: 9990,
  daysToExpiry: 10,
  fut: { open: 10000, high: 10050, low: 9950, close: 10000, prevClose: 9990, volume: 100, oi: 1000, oiChg: 0 },
  strikes: localPeakRows,
};
const localPeakCandidates = generateCandidates(localPeakSnap, MAX_CANDIDATE_DISTANCE_PCT);
if (!localPeakCandidates.some((candidate) => candidate.side === 'S' && candidate.level === 9960 && candidate.source.includes('Put OI concentration cluster')) ||
    !localPeakCandidates.some((candidate) => candidate.side === 'R' && candidate.level === 10060 && candidate.source.includes('Call OI concentration cluster'))) {
  throw new Error('bounded discovery did not return the PE/CE local OI cluster centres');
}
const localPeakSelection = selectPublishedLevels(localPeakSnap, localPeakCandidates);
if (localPeakSelection.selected.find((candidate) => candidate.side === 'S' && candidate.rank === 1)?.level !== 9960) {
  throw new Error('isolated raw OI spike displaced the nearest compact local PE OI cluster from S1');
}

// S1/S2/R1/R2 must be nearest-first and stay within a recent-range distance cap.
const distanceSnap = {
  close: 10000,
  prevClose: 9990,
  daysToExpiry: 15,
  symbol: 'NIFTY',
  fut: { open: 10000, high: 10050, low: 9950, close: 10000, prevClose: 9990, volume: 100, oi: 1000, oiChg: 0 },
  strikes: Array.from({ length: 31 }, (_, index) => {
    const strike = 9850 + index * 10;
    const peOi = strike === 9990 ? 500 : strike === 9980 ? 400 : 10;
    const ceOi = strike === 10010 ? 500 : strike === 10020 ? 400 : 10;
    const peOiChg = strike === 9990 ? 100 : strike === 9980 ? 80 : 0;
    const ceOiChg = strike === 10010 ? 100 : strike === 10020 ? 80 : 0;
    const peVol = strike === 9990 ? 100 : strike === 9980 ? 80 : 0;
    const ceVol = strike === 10010 ? 100 : strike === 10020 ? 80 : 0;
    return { strike, peOi, ceOi, peOiChg, ceOiChg, peVol, ceVol };
  }),
};
closeTo(maximumPublishedLevelDistance(distanceSnap), Math.min(
  distanceSnap.close * MAX_CANDIDATE_DISTANCE_PCT,
  Math.max(minimumLevelSeparation(distanceSnap) * 2, (distanceSnap.fut.high - distanceSnap.fut.low) * MAX_PUBLISH_DISTANCE_RANGE_MULTIPLIER),
), 'range-based maximum publication distance');
const distanceCandidates = [
  { level: 9990, side: 'S', source: 'near PE cluster' },
  { level: 9980, side: 'S', source: 'second PE cluster' },
  { level: 9700, side: 'S', source: 'distant PE wall' },
  { level: 10010, side: 'R', source: 'near CE cluster' },
  { level: 10020, side: 'R', source: 'second CE cluster' },
  { level: 10300, side: 'R', source: 'distant CE wall' },
];
const distanceSelection = selectPublishedLevels(distanceSnap, distanceCandidates);
if (distanceSelection.selected.some((candidate) => Math.abs(candidate.level - distanceSnap.close) > maximumPublishedLevelDistance(distanceSnap)) ||
    distanceSelection.selected.some((candidate) => candidate.level === 9700 || candidate.level === 10300)) {
  throw new Error('published level exceeded the recent-range cap');
}
for (const [side, rank, expected] of [['S', 1, 9990], ['S', 2, 9980], ['R', 1, 10010], ['R', 2, 10020]]) {
  if (distanceSelection.selected.find((candidate) => candidate.side === side && candidate.rank === rank)?.level !== expected) {
    throw new Error('wrong proximity rank for ' + side + rank);
  }
}

// Opening-gap-through must take priority over a later intraday cross/recovery.
const supportOpenGap = classifyCandidateOutcome({ level: 100, side: 'S', source: 'test' }, {
  open: 98, high: 104, low: 97, close: 103,
});
if (supportOpenGap !== 'GAP_THROUGH') throw new Error('support opening gap was incorrectly counted as a touch/hold');
const resistanceOpenGap = classifyCandidateOutcome({ level: 100, side: 'R', source: 'test' }, {
  open: 102, high: 104, low: 98, close: 99,
});
if (resistanceOpenGap !== 'GAP_THROUGH') throw new Error('resistance opening gap was incorrectly counted as a touch/hold');
const normalSupportTouch = classifyCandidateOutcome({ level: 100, side: 'S', source: 'test' }, {
  open: 101, high: 104, low: 99, close: 103,
});
if (normalSupportTouch !== 'TOUCH_CLOSE_HOLD_PROXY') throw new Error('normal in-session support touch was misclassified');

// Futures OHLC is context only; changing it must not alter option-derived candidates.
const optionOnlyCandidates = generateCandidates(localPeakSnap, MAX_CANDIDATE_DISTANCE_PCT);
const mutatedFuturesCandidates = generateCandidates({
  ...localPeakSnap,
  fut: { ...localPeakSnap.fut, open: 15000, high: 16000, low: 14000, close: 15000 },
}, MAX_CANDIDATE_DISTANCE_PCT);
if (JSON.stringify(optionOnlyCandidates) !== JSON.stringify(mutatedFuturesCandidates)) {
  throw new Error('futures OHLC contaminated option-derived S/R candidate discovery');
}

console.log('ALL S1/S2 PARITY AND RANGE REGRESSION TESTS PASSED');
