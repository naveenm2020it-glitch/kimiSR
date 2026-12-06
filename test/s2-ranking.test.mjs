import { generateLocalOiClusterCandidates, scoreCandidateEvidence } from '../src/lib/levels';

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
