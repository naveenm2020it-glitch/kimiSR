// Backtest orchestration test: synthetic day provider -> runBacktest -> selection.
import { parseBhavcopy } from '../src/lib/bhavcopy';
import { runBacktest, loadStoredModel, createChronologicalSessionSplit, buildDataset, majorityClassBaseline } from '../src/lib/backtest';
import { classifyCandidateOutcome, labelCandidate, FEATURE_NAMES } from '../src/lib/levels';

const supportProbe = { level: 100, side: 'S', source: 'outcome classifier test' };
const resistanceProbe = { level: 100, side: 'R', source: 'outcome classifier test' };
const ohlc = (open, high, low, close) => ({ open, high, low, close, prevClose: 100, volume: 1, oi: 1, oiChg: 0 });
if (classifyCandidateOutcome(supportProbe, ohlc(102, 105, 99, 103)) !== 'INTRADAY_BREACH_CLOSE_BACK' || labelCandidate(supportProbe, ohlc(102, 105, 99, 103)) !== null) throw new Error('support intraday breach and recovery was incorrectly counted as a clean hold');
if (classifyCandidateOutcome(supportProbe, ohlc(102, 105, 100, 103)) !== 'TOUCH_CLOSE_HOLD_PROXY' || labelCandidate(supportProbe, ohlc(102, 105, 100, 103)) !== 1) throw new Error('clean support touch-and-hold proxy was misclassified');
if (classifyCandidateOutcome(supportProbe, ohlc(101, 103, 95, 97)) !== 'TOUCH_CLOSE_BREAK_PROXY' || labelCandidate(supportProbe, ohlc(101, 103, 95, 97)) !== 0) throw new Error('support touch-and-break proxy was misclassified');
if (classifyCandidateOutcome(supportProbe, ohlc(103, 108, 102, 105)) !== 'NO_TOUCH' || labelCandidate(supportProbe, ohlc(103, 108, 102, 105)) !== null) throw new Error('untouched support was incorrectly converted into a binary failure');
if (classifyCandidateOutcome(supportProbe, ohlc(95, 104, 94, 103)) !== 'GAP_THROUGH') throw new Error('support opening gap-through followed by recovery was incorrectly scored as an ordinary hold');
if (classifyCandidateOutcome(resistanceProbe, ohlc(105, 106, 96, 97)) !== 'GAP_THROUGH') throw new Error('resistance opening gap-through followed by recovery was incorrectly scored as an ordinary hold');
if (classifyCandidateOutcome(supportProbe, ohlc(95, 98, 90, 96)) !== 'GAP_THROUGH' || labelCandidate(supportProbe, ohlc(95, 98, 90, 96)) !== null) throw new Error('gap-through support was incorrectly converted into a binary failure');
if (classifyCandidateOutcome(resistanceProbe, ohlc(98, 101, 95, 97)) !== 'INTRADAY_BREACH_CLOSE_BACK' || labelCandidate(resistanceProbe, ohlc(98, 101, 95, 97)) !== null) throw new Error('resistance intraday breach and recovery was incorrectly counted as a clean hold');
if (classifyCandidateOutcome(resistanceProbe, ohlc(98, 100, 95, 97)) !== 'TOUCH_CLOSE_HOLD_PROXY' || labelCandidate(resistanceProbe, ohlc(98, 100, 95, 97)) !== 1) throw new Error('clean resistance touch-and-hold proxy was misclassified');
if (classifyCandidateOutcome(resistanceProbe, ohlc(99, 105, 97, 103)) !== 'TOUCH_CLOSE_BREAK_PROXY' || labelCandidate(resistanceProbe, ohlc(99, 105, 97, 103)) !== 0) throw new Error('resistance touch-and-break proxy was misclassified');
if (classifyCandidateOutcome(supportProbe, ohlc(100, 99, 101, 100)) !== 'INVALID_DATA') throw new Error('invalid OHLC was accepted by the outcome classifier');
if (classifyCandidateOutcome(supportProbe, ohlc(101, 102, 98, 100)) !== 'AMBIGUOUS_CLOSE_AT_LEVEL' || labelCandidate(supportProbe, ohlc(99, 102, 98, 100)) !== null) throw new Error('support close exactly at its level was incorrectly counted as a hold');
if (classifyCandidateOutcome(resistanceProbe, ohlc(99, 102, 98, 100)) !== 'AMBIGUOUS_CLOSE_AT_LEVEL' || labelCandidate(resistanceProbe, ohlc(99, 102, 98, 100)) !== null) throw new Error('resistance close exactly at its level was incorrectly counted as a hold');
if (classifyCandidateOutcome(supportProbe, ohlc(101, 102, 100, 100.01)) !== 'TOUCH_CLOSE_HOLD_PROXY') throw new Error('a close one paisa above support was incorrectly treated as exact-level ambiguity');
if (classifyCandidateOutcome(resistanceProbe, ohlc(99, 102, 98, 100.01)) !== 'TOUCH_CLOSE_BREAK_PROXY') throw new Error('a close one paisa above resistance was incorrectly treated as exact-level ambiguity');

// localStorage shim (browser API used for model persistence)
const store = new Map();
globalThis.localStorage = {
  getItem: (k) => (store.has(k) ? store.get(k) : null),
  setItem: (k, v) => store.set(k, String(v)),
  removeItem: (k) => store.delete(k),
};

function synthDay(dateISO, base, broadRange = false) {
  const rows = [];
  rows.push('TradDt|Sgmt|Src|FinInstrmTp|FinInstrmId|TckrSymb|XpryDt|StrkPric|OptnTp|OpnPric|HghPric|LwPric|ClsPric|LastPric|PrvsClsgPric|OpnIntrst|ChngInOpnIntrst|TtlTradgVol|TtlTrfVal|UndrlygPric');
  const close = base;
  const prev = base - 40 + (base % 90);
  // Fixed same listed expiry across the rolling ten-session evidence window.
  const expISO = '2026-12-31';
  const futureExpiry = '2026-12-31';
  const futHigh = broadRange ? close + 600 : close + 35;
  const futLow = broadRange ? close - 600 : close - 45;
  rows.push([dateISO, 'FO', 'NSE', 'IDF', 1, 'NIFTY', futureExpiry, '', '', close - 10, futHigh, futLow, close, close, prev, 100000, 5000, 200000, 1000000, close - 20].join('|'));
  for (let k = close - 500; k <= close + 500; k += 50) {
    const dist = Math.abs(k - close);
    const ceOi = Math.max(500, 150000 - dist * 260 + (k % 100 === 0 ? 40000 : 0));
    const peOi = Math.max(500, 140000 - dist * 240 + (k % 100 === 50 ? 35000 : 0));
    const ceChg = (k % 100 === 0 ? 15000 : -4000) + Math.round((close - k) / 8);
    const peChg = (k % 100 === 50 ? 14000 : -3500) + Math.round((k - close) / 8);
    const ceVol = Math.max(300, 70000 - dist * 90);
    const peVol = Math.max(300, 65000 - dist * 85);
    rows.push([dateISO, 'FO', 'NSE', 'IDO', 2, 'NIFTY', expISO, k, 'CE', 10, 20, 5, 12, 12, 11, Math.round(ceOi), ceChg, Math.round(ceVol), 50000, close - 20].join('|'));
    rows.push([dateISO, 'FO', 'NSE', 'IDO', 3, 'NIFTY', expISO, k, 'PE', 10, 20, 5, 12, 12, 11, Math.round(peOi), peChg, Math.round(peVol), 50000, close - 20].join('|'));
  }
  return new TextEncoder().encode(rows.join('\n')).buffer;
}

const gapDates = ['2026-10-23', '2026-10-26', '2026-10-27', '2026-10-28', '2026-10-30', '2026-11-02', '2026-11-03'];
const gapDays = [];
for (const dateISO of gapDates) {
  const base = 26000 + ((gapDays.length * 37) % 14) * 50;
  gapDays.push((await parseBhavcopy(synthDay(dateISO, base), `gap-${dateISO}.CSV`, dateISO)).day);
}
const gapDataset = buildDataset(gapDays, 'NIFTY', ['2026-10-29']);
const inferredGapDataset = buildDataset(gapDays, 'NIFTY');
if (inferredGapDataset.daysUsed.includes('2026-10-28') || inferredGapDataset.daysUsed.includes('2026-10-30')) throw new Error('dataset builder bridged a missing official session when unavailableDates was omitted');
let duplicateSessionRejected = false;
try { buildDataset([...gapDays, gapDays[0]], 'NIFTY'); } catch (e) { duplicateSessionRejected = String(e).includes('duplicate NSE session'); }
if (!duplicateSessionRejected) throw new Error('dataset builder accepted duplicate trading-session data');
if (gapDataset.daysUsed.includes('2026-10-28') || gapDataset.daysUsed.includes('2026-10-30')) throw new Error('backtest bridged an unavailable weekday as if it were a consecutive trading session');
const gapAffectedReason = (date) => gapDataset.excludedSessions.find((item) => item.date === date)?.reason ?? '';
if (['2026-10-26', '2026-11-02'].some((date) => gapAffectedReason(date).includes('scheduled NSE F&O session is missing'))) throw new Error('backtest incorrectly marked unaffected sessions as missing-session gaps');
if (!gapDataset.excludedSessions.some((item) => item.date === '2026-10-28') || !gapDataset.excludedSessions.some((item) => item.date === '2026-10-30')) throw new Error('gap-affected sessions were not exposed with explicit exclusion reasons');

const specialGapDates = ['2026-10-27', '2026-10-28', '2026-10-29', '2026-10-30', '2026-11-02', '2026-11-03', '2026-11-04', '2026-11-05', '2026-11-06', '2026-11-09', '2026-11-11', '2026-11-12', '2026-11-13', '2026-11-16', '2026-11-17', '2026-11-18', '2026-11-19', '2026-11-20', '2026-11-23', '2026-11-25'];
const specialGapDays = [];
for (const dateISO of specialGapDates) {
  const base = 26000 + ((specialGapDays.length * 37) % 14) * 50;
  specialGapDays.push((await parseBhavcopy(synthDay(dateISO, base), `special-gap-${dateISO}.CSV`, dateISO)).day);
}
const specialGapDataset = buildDataset(specialGapDays, 'NIFTY', ['2026-11-08']);
const specialGapReason = (date) => specialGapDataset.excludedSessions.find((item) => item.date === date)?.reason ?? '';
if (!specialGapReason('2026-11-09').includes('scheduled NSE F&O session is missing') || !specialGapReason('2026-11-11').includes('scheduled NSE F&O session is missing')) {
  throw new Error('backtest failed to quarantine rolling windows that still contain the missing Muhurat Sunday session');
}
if (specialGapReason('2026-11-23').includes('scheduled NSE F&O session is missing')) {
  throw new Error('backtest failed to resume rolling evidence once the missing Muhurat Sunday session left the 10-session window');
}

const knownValidationBaseline = majorityClassBaseline([1, 1, 1, 1, 0], [1, 0, 0, 0, 0]);
if (Math.abs(knownValidationBaseline - 0.2) > 1e-12) throw new Error('majority baseline must apply the training majority class to the validation labels, not report training prevalence');
const knownHoldoutBaseline = majorityClassBaseline([1, 1, 1, 1, 0], [1, 1, 0, 1, 0]);
if (Math.abs(knownHoldoutBaseline - 0.6) > 1e-12) throw new Error('holdout baseline must evaluate the same training-selected majority class on holdout labels');
let emptyBaselineRejected = false;
try { majorityClassBaseline([], [0, 1]); } catch { emptyBaselineRejected = true; }
if (!emptyBaselineRejected) throw new Error('majority baseline accepted an empty training partition');

const cache = new Map();
const provider = async (dateISO) => {
  if (cache.has(dateISO)) return cache.get(dateISO);
  const base = 26000 + ((cache.size * 37) % 14) * 50;
  const { day } = await parseBhavcopy(synthDay(dateISO, base, true), `fo${dateISO}.CSV`, dateISO);
  cache.set(dateISO, day);
  return day;
};

const split = createChronologicalSessionSplit(60);
const dependencies = (sessions) => new Set(sessions.flatMap((i) => [i - 1, i, i + 1]));
const trainDeps = dependencies(split.train);
const validationDeps = dependencies(split.validation);
const testDeps = dependencies(split.test);
const overlaps = (a, b) => [...a].some((x) => b.has(x));
if (overlaps(trainDeps, validationDeps) || overlaps(trainDeps, testDeps) || overlaps(validationDeps, testDeps)) {
  throw new Error('temporal dependency leakage remains across train/validation/test partitions');
}
if (![35, 36, 47, 48].every((i) => split.purged.includes(i))) throw new Error('expected embargo dates were not purged');

let latestSessionRejected = false;
try {
  await runBacktest('BANKNIFTY', '2026-11-30', 30, async (dateISO) => dateISO === '2026-11-30' ? null : provider(dateISO), () => {});
} catch (e) {
  latestSessionRejected = String(e).includes('Required NSE F&O session 2026-11-30 returned no data') && String(e).includes('without replacing it with an older date');
}
if (!latestSessionRejected) throw new Error('backtest silently moved past a failed latest selected trading session');

let mismatchedProviderDateRejected = false;
try {
  await runBacktest('BANKNIFTY', '2026-11-30', 30, async () => provider('2026-11-27'), () => {});
} catch (e) {
  mismatchedProviderDateRejected = String(e).includes('returned 2026-11-27 for requested session 2026-11-30');
}
if (!mismatchedProviderDateRejected) throw new Error('backtest accepted a provider response for the wrong trading date');

let shortWindowCalls = 0;
let shortWindowRejected = false;
try {
  await runBacktest('BANKNIFTY', '2026-11-30', 30, async (dateISO) => {
    shortWindowCalls++;
    if (shortWindowCalls > 1 && shortWindowCalls <= 14) return null;
    return provider(dateISO);
  }, () => {});
} catch (e) {
  shortWindowRejected = String(e).includes('Required NSE F&O session 2026-11-27 returned no data') && String(e).includes('without replacing it with an older date');
}
if (!shortWindowRejected || shortWindowCalls !== 2) throw new Error('backtest silently replaced a missing requested session with older history');

let holidayEndDateRejected = false;
let holidayEndDateCalls = 0;
try {
  await runBacktest('NIFTY', '2026-11-29', 30, async (dateISO) => {
    holidayEndDateCalls++;
    return provider(dateISO);
  }, () => {});
} catch (e) {
  holidayEndDateRejected = String(e).includes('2026-11-29 is not a verified NSE F&O trading session');
}
if (!holidayEndDateRejected || holidayEndDateCalls !== 0) throw new Error('backtest silently moved its end date off a non-trading day');

const res = await runBacktest('NIFTY', '2026-11-30', 30, provider, () => {});
console.log('days:', res.nDays, 'samples:', res.nSamples, 'ML note:', res.modelEvaluationNote);
for (const r of res.rows) {
  console.log(`${r.chosen ? '*' : ' '} ${r.name}: train ${(r.trainAcc * 100).toFixed(1)} val ${(r.valAcc * 100).toFixed(1)} test ${(r.testAcc * 100).toFixed(1)} score ${r.score.toFixed(3)}`);
}
console.log('chosen:', res.chosenModel, 'hasEdge:', res.hasEdge);
if (res.rankStats.length !== 4 || res.rankStats.some((metric) => metric.selectedSessions < 1)) throw new Error('backtest did not independently evaluate all four published ranks');
if (res.rankStats.some((metric) => metric.mainSelectedSessions > metric.selectedSessions || metric.pairedMainTouched > Math.min(metric.touched, metric.mainTouched))) throw new Error('frozen Main baseline counts do not reconcile');
if (res.rankStats.some((metric) => metric.mainSelectedSessions !== metric.mainTouched + metric.mainNoTouch + metric.mainGapThrough + metric.mainAmbiguous + metric.mainInvalid)) throw new Error('frozen Main outcome counts do not reconcile');
if (res.rankStats.some((metric) => metric.pairedDeltaMainTouchHoldRate !== null && Math.abs(metric.pairedDeltaMainTouchHoldRate - ((metric.pairedSelectedHoldProxyMain - metric.pairedMainHoldProxy) / metric.pairedMainTouched)) > 1e-12)) throw new Error('paired Main comparison was not computed on the same touched sessions');
if (res.rankStats.some((metric) => metric.touched !== metric.holdProxy + metric.breakProxy || metric.selectedSessions !== metric.touched + metric.noTouch + metric.gapThrough + metric.ambiguous + metric.invalid)) throw new Error('selected-rank outcome counts do not reconcile');
if (res.rankStats.some((metric) => metric.pairedTouched > Math.min(metric.touched, metric.nearestTouched) || metric.pairedSelectedHoldProxy > metric.pairedTouched || metric.pairedNearestHoldProxy > metric.pairedTouched)) throw new Error('paired comparison includes dates where one of the two levels was not touched');
if (res.rankStats.some((metric) => metric.pairedDeltaTouchHoldRate !== null && Math.abs(metric.pairedDeltaTouchHoldRate - ((metric.pairedSelectedHoldProxy - metric.pairedNearestHoldProxy) / metric.pairedTouched)) > 1e-12)) throw new Error('paired rank difference was not calculated on the same touched sessions');
if (res.hasEdge) throw new Error('candidate-level model metrics must never activate ML before selected-rank validation');
if (!res.modelEvaluationNote?.includes('ML model evaluation skipped') || res.rows.length || res.validationBaseline !== null || res.testBaseline !== null || res.chosenModel !== null) throw new Error('backtest did not safely skip ML when strict intraday labels left too few samples');

const modelStorageKey = 'nsr.chosenModel.v12.NIFTY';
if (store.has(modelStorageKey)) throw new Error('rank-only backtest persisted an unvalidated model');
if (loadStoredModel('BANKNIFTY') !== null) throw new Error('NIFTY model leaked into BANKNIFTY');
const stored = {
  version: 12, symbol: 'NIFTY', name: 'Logistic regression',
  params: { w: new Array(FEATURE_NAMES.length).fill(0), b: 0 },
  scaler: { mean: new Array(FEATURE_NAMES.length).fill(0), std: new Array(FEATURE_NAMES.length).fill(1) },
  featureNames: [...FEATURE_NAMES], trainAcc: 0.5, testAcc: 0.5,
  validationBaseline: 0.5, testBaseline: 0.5, validationAcc: 0.5,
  validationSamples: 5, validationSessions: 3, testSamples: 5, testSessions: 3,
  hasEdge: false, nSamples: 50, trainedAt: Date.now(), trainedThrough: '2026-11-30',
};
store.set(modelStorageKey, JSON.stringify(stored));
if (!loadStoredModel('NIFTY')) throw new Error('valid stored model was rejected');
if (!loadStoredModel('NIFTY', '2026-11-30')) throw new Error('model should be available for its training-through date');
if (!loadStoredModel('NIFTY', '2026-12-01')) throw new Error('recent model should remain usable within seven calendar days');
if (loadStoredModel('NIFTY', '2026-11-26') !== null) throw new Error('model trained on future data was accepted');
if (loadStoredModel('NIFTY', '2026-12-08') !== null) throw new Error('model older than seven calendar days was accepted');
const originalStoredModel = store.get(modelStorageKey);
store.set(modelStorageKey, JSON.stringify({ ...stored, params: null }));
if (loadStoredModel('NIFTY') !== null) throw new Error('null model parameters should be rejected');
const malformedParams = { w: [], b: 0 };
store.set(modelStorageKey, JSON.stringify({ ...stored, params: malformedParams }));
if (loadStoredModel('NIFTY') !== null) throw new Error('model with malformed parameter dimensions should be rejected');
store.set(modelStorageKey, JSON.stringify({ ...stored, featureNames: ['wrong-feature', ...stored.featureNames.slice(1)] }));
if (loadStoredModel('NIFTY') !== null) throw new Error('model with incompatible feature names should be rejected');
store.set(modelStorageKey, originalStoredModel);
if (!loadStoredModel('NIFTY')) throw new Error('valid stored model did not recover after bad-record checks');
const oldModelKey = 'nsr.chosenModel.v11.NIFTY';
store.set(oldModelKey, JSON.stringify({ ...stored, version: 8 }));
store.delete(modelStorageKey);
if (loadStoredModel('NIFTY') !== null) throw new Error('obsolete v6 model was accepted under the new schema');
store.set(modelStorageKey, originalStoredModel);
if (!loadStoredModel('NIFTY')) throw new Error('v7 model did not reload after old-schema rejection');
let stillCurrent = true;
let cancelledFetches = 0;
try {
  await runBacktest('BANKNIFTY', '2026-11-30', 30, async () => {
    cancelledFetches++;
    stillCurrent = false;
    return null;
  }, () => {}, () => stillCurrent);
  throw new Error('cancelled backtest unexpectedly completed');
} catch (e) {
  if (!String(e).includes('cancelled')) throw e;
}
if (cancelledFetches !== 1 || loadStoredModel('BANKNIFTY') !== null) {
  throw new Error('cancelled backtest continued or persisted a partial model');
}
console.log('stored-model validation OK; rank-only replay correctly skipped ML training');
console.log('ALL BACKTEST TESTS PASSED');
