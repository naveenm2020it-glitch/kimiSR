// Autonomous backtesting with purged chronological train/validation/test splits.
// Each sample uses previous/current/next sessions, so adjacent partitions must not share sessions.

import type { BacktestResult, DayData, ModelComparisonRow, SelectedRankMetric, Side, StoredModel } from '@/types';
import { buildSnapshot, extractFeatures, generateCandidates, selectNearestCandidates, selectPublishedLevels, selectPublishedLevelsLegacy, classifyCandidateOutcome, FEATURE_NAMES, underlyingPriceCoverage } from './levels';
import { buildPersistentCandidates } from './persistent-oi';
import { accuracy, applyScaler, fitScaler, instantiateByName, makeModels, type Scaler } from './models';
import { isNseFoTradingSessionDate, recentWeekdays } from './nse';

const MODEL_KEY_PREFIX = 'nsr.chosenModel.v12';
const modelKey = (symbol: string) => `${MODEL_KEY_PREFIX}.${symbol}`;

export interface DayProvider {
  (dateISO: string): Promise<DayData | null>;
}

export interface BacktestProgress {
  phase: 'downloading' | 'training';
  done: number;
  total: number;
  message: string;
}

type RankKey = SelectedRankMetric['rank'];
type MutableRankCounts = { selectedSessions: number; touched: number; holdProxy: number; breakProxy: number; noTouch: number; gapThrough: number; ambiguous: number; invalid: number };
type MutableRankMetric = { rank: RankKey; selected: MutableRankCounts; nearest: MutableRankCounts; main: MutableRankCounts; pairedTouched: number; pairedSelectedHoldProxy: number; pairedNearestHoldProxy: number; pairedMainTouched: number; pairedSelectedHoldProxyMain: number; pairedMainHoldProxy: number };
const rankKeys: RankKey[] = ['S1', 'S2', 'R1', 'R2'];
const emptyRankCounts = (): MutableRankCounts => ({ selectedSessions: 0, touched: 0, holdProxy: 0, breakProxy: 0, noTouch: 0, gapThrough: 0, ambiguous: 0, invalid: 0 });
function recordRankOutcome(counts: MutableRankCounts, outcome: ReturnType<typeof classifyCandidateOutcome>): void {
  counts.selectedSessions++;
  if (outcome === 'TOUCH_CLOSE_HOLD_PROXY') { counts.touched++; counts.holdProxy++; }
  else if (outcome === 'TOUCH_CLOSE_BREAK_PROXY') { counts.touched++; counts.breakProxy++; }
  else if (outcome === 'NO_TOUCH') counts.noTouch++;
  else if (outcome === 'GAP_THROUGH') counts.gapThrough++;
  else if (outcome === 'AMBIGUOUS_CLOSE_AT_LEVEL' || outcome === 'INTRADAY_BREACH_CLOSE_BACK') counts.ambiguous++;
  else counts.invalid++;
}
function finishRankMetrics(metrics: MutableRankMetric[]): SelectedRankMetric[] {
  return metrics.map(({ rank, selected, nearest, main, pairedTouched, pairedSelectedHoldProxy, pairedNearestHoldProxy, pairedMainTouched, pairedSelectedHoldProxyMain, pairedMainHoldProxy }) => {
    const touchHoldRate = selected.touched ? selected.holdProxy / selected.touched : null;
    const nearestTouchHoldRate = nearest.touched ? nearest.holdProxy / nearest.touched : null;
    const pairedSelectedHoldRate = pairedTouched ? pairedSelectedHoldProxy / pairedTouched : null;
    const pairedNearestHoldRate = pairedTouched ? pairedNearestHoldProxy / pairedTouched : null;
    const mainTouchHoldRate = main.touched ? main.holdProxy / main.touched : null;
    const pairedSelectedMainHoldRate = pairedMainTouched ? pairedSelectedHoldProxyMain / pairedMainTouched : null;
    const pairedMainHoldRate = pairedMainTouched ? pairedMainHoldProxy / pairedMainTouched : null;
    return {
      rank, selectedSessions: selected.selectedSessions, touched: selected.touched,
      holdProxy: selected.holdProxy, breakProxy: selected.breakProxy, noTouch: selected.noTouch,
      gapThrough: selected.gapThrough, ambiguous: selected.ambiguous, invalid: selected.invalid, touchHoldRate,
      nearestTouched: nearest.touched, nearestHoldProxy: nearest.holdProxy,
      nearestBreakProxy: nearest.breakProxy, nearestNoTouch: nearest.noTouch,
      nearestGapThrough: nearest.gapThrough, nearestInvalid: nearest.invalid, nearestAmbiguous: nearest.ambiguous,
      nearestTouchHoldRate, pairedTouched, pairedSelectedHoldProxy, pairedNearestHoldProxy,
      pairedSelectedHoldRate, pairedNearestHoldRate,
      pairedDeltaTouchHoldRate: pairedSelectedHoldRate !== null && pairedNearestHoldRate !== null ? pairedSelectedHoldRate - pairedNearestHoldRate : null,
      mainSelectedSessions: main.selectedSessions, mainTouched: main.touched, mainHoldProxy: main.holdProxy,
      mainBreakProxy: main.breakProxy, mainNoTouch: main.noTouch, mainGapThrough: main.gapThrough,
      mainInvalid: main.invalid, mainAmbiguous: main.ambiguous, mainTouchHoldRate,
      pairedMainTouched, pairedSelectedHoldProxyMain, pairedMainHoldProxy,
      pairedSelectedMainHoldRate, pairedMainHoldRate,
      pairedDeltaMainTouchHoldRate: pairedSelectedMainHoldRate !== null && pairedMainHoldRate !== null ? pairedSelectedMainHoldRate - pairedMainHoldRate : null,
    };
  });
}

interface Dataset {
  X: number[][];
  y: number[];
  rowDates: string[];
  rowSessionIndexes: number[];
  sessionDates: string[];
  daysUsed: string[];
  nDays: number;
  excludedSessions: { date: string; reason: string }[];
  outcomeCounts: { holdProxy: number; breakProxy: number; noTouch: number; gapThrough: number; ambiguous: number; invalid: number };
  rankStats: SelectedRankMetric[];
}

/** Detect any missing scheduled session between two downloaded sessions. */
function hasMissingTradingSessionBetween(startDate: string, endDate: string, availableDates: Set<string>): boolean {
  const date = new Date(startDate + 'T00:00:00Z');
  date.setUTCDate(date.getUTCDate() + 1);
  while (date.toISOString().slice(0, 10) < endDate) {
    const iso = date.toISOString().slice(0, 10);
    if (isNseFoTradingSessionDate(iso) && !availableDates.has(iso)) return true;
    date.setUTCDate(date.getUTCDate() + 1);
  }
  return false;
}

/** Build feature/label rows from consecutive trading days; all rows retain their source session date. */
export function buildDataset(days: DayData[], symbol: string, unavailableDates: string[] = []): Dataset {
  const sorted = [...days].sort((a, b) => a.tradeDate.localeCompare(b.tradeDate));
  const available = new Set<string>();
  for (const day of sorted) {
    if (!isNseFoTradingSessionDate(day.tradeDate)) throw new Error(`Backtest data contains a date that is not a verified NSE F&O session: ${day.tradeDate}`);
    if (available.has(day.tradeDate)) throw new Error(`Backtest data contains a duplicate NSE session: ${day.tradeDate}`);
    available.add(day.tradeDate);
  }
  for (const date of unavailableDates) {
    if (!isNseFoTradingSessionDate(date)) throw new Error(`Unavailable-date list contains a non-session or unverified date: ${date}`);
    if (available.has(date)) throw new Error(`Backtest date is marked both available and unavailable: ${date}`);
  }
  const X: number[][] = [];
  const y: number[] = [];
  const rowDates: string[] = [];
  const rowSessionIndexes: number[] = [];
  const daysUsed: string[] = [];
  const excludedSessions: { date: string; reason: string }[] = [];
  const outcomeCounts = { holdProxy: 0, breakProxy: 0, noTouch: 0, gapThrough: 0, ambiguous: 0, invalid: 0 };
  const rankMetrics: MutableRankMetric[] = rankKeys.map((rank) => ({ rank, selected: emptyRankCounts(), nearest: emptyRankCounts(), main: emptyRankCounts(), pairedTouched: 0, pairedSelectedHoldProxy: 0, pairedNearestHoldProxy: 0, pairedMainTouched: 0, pairedSelectedHoldProxyMain: 0, pairedMainHoldProxy: 0 }));
  for (let i = 0; i < Math.min(9, sorted.length); i++) excludedSessions.push({ date: sorted[i].tradeDate, reason: 'Ten consecutive sessions are required for the persistent evidence window; warm-up only.' });
  if (sorted.length) excludedSessions.push({ date: sorted[sorted.length - 1].tradeDate, reason: 'No following session is available to build the next-session outcome label.' });
  for (let i = 9; i < sorted.length - 1; i++) {
    const day = sorted[i];
    const prevDay = sorted[i - 1];
    const nextDay = sorted[i + 1];
    const historyDays = sorted.slice(i - 9, i + 1);
    const coverageIssues = [
      ...historyDays.map((historyDay) => ({ date: historyDay.tradeDate, coverage: underlyingPriceCoverage(historyDay, symbol) })),
      { date: nextDay.tradeDate, coverage: underlyingPriceCoverage(nextDay, symbol) },
    ].filter((item) => item.coverage.total > 0 && item.coverage.missing > 0);
    if (coverageIssues.length) {
      excludedSessions.push({
        date: day.tradeDate,
        reason: 'Incomplete UDiFF underlying-price coverage: ' + coverageIssues.map((item) =>
          `${item.date} has ${item.coverage.valid} of ${item.coverage.total} CE/PE rows with valid underlying prices`,
        ).join('; ') + '. Session excluded rather than using a partial-chain median.',
      });
      continue;
    }
    const missingHistorySession = historyDays.some((historyDay, index) =>
      index > 0 && hasMissingTradingSessionBetween(historyDays[index - 1].tradeDate, historyDay.tradeDate, available),
    );
    if (missingHistorySession || hasMissingTradingSessionBetween(day.tradeDate, nextDay.tradeDate, available)) {
      excludedSessions.push({ date: day.tradeDate, reason: 'A scheduled NSE F&O session is missing within the 10-session evidence window or before the outcome session.' });
      continue;
    }
    const snap = buildSnapshot(day, prevDay, nextDay, symbol, null);
    if (!snap) {
      excludedSessions.push({ date: day.tradeDate, reason: 'Required option-chain, underlying-close or futures snapshot is incomplete.' });
      continue;
    }
    if (!snap.nextFut) {
      excludedSessions.push({ date: day.tradeDate, reason: 'The matching futures contract has no valid next-session OHLC; an outcome label cannot be computed.' });
      continue;
    }
    if (snap.prevClose <= 0) {
      excludedSessions.push({ date: day.tradeDate, reason: 'Previous-session underlying close is unavailable.' });
      continue;
    }
    let cands;
    try { cands = buildPersistentCandidates(historyDays, snap); }
    catch (error) {
      excludedSessions.push({ date: day.tradeDate, reason: 'Persistent evidence window rejected: ' + (error instanceof Error ? error.message : String(error)) });
      continue;
    }
    if (cands.filter((c) => c.side === 'S').length < 2 || cands.filter((c) => c.side === 'R').length < 2) {
      excludedSessions.push({ date: day.tradeDate, reason: 'Ten-session evidence did not produce two candidates on each side; weak levels were not fabricated.' });
      continue;
    }
    let publication: ReturnType<typeof selectPublishedLevels> | null = null;
    try { publication = selectPublishedLevels(snap, cands); }
    catch (error) {
      excludedSessions.push({ date: day.tradeDate, reason: `The shared live selector rejected this session: ${error instanceof Error ? error.message : String(error)}` });
      continue;
    }
    if (!publication || publication.selected.length !== 4 || publication.nearest.length !== 4) {
      const sideDiagnostic = (side: Side) => {
        const raw = publication?.scored.filter((candidate) => candidate.side === side) ?? [];
        const eligible = publication?.eligible.filter((candidate) => candidate.side === side) ?? [];
        const leading = raw.slice().sort((a, b) => b.score - a.score).slice(0, 3).map((candidate) => {
          const h = candidate.history;
          return candidate.level.toFixed(0) + '(opt=' + (h?.optionSessions ?? 0) +
            ',oi=' + (h ? Math.round(h.oiPersistence * 100) : 0) +
            ',writer=' + (h ? Math.round(h.writerCompatibleRate * 100) : 0) +
            ',touch=' + (h?.priceTouches ?? 0) +
            ',hold=' + (h ? Math.round(h.priceHoldRate * 100) : 0) + ')';
        }).join(',');
        return side + ' raw=' + raw.length + ' eligible=' + eligible.length + ' top=' + (leading || 'none');
      };
      excludedSessions.push({
        date: day.tradeDate,
        reason: 'Live selector could not publish two separated levels on each side. ' +
          sideDiagnostic('S') + '; ' + sideDiagnostic('R') + '.',
      });
      continue;
    }
    const selectedByRank = new Map(publication.selected.map((candidate) => [candidate.side + candidate.rank as RankKey, candidate]));
    const nearestByRank = new Map(publication.nearest.map((candidate) => [candidate.side + candidate.rank as RankKey, candidate]));
    const mainCandidates = selectNearestCandidates(snap, generateCandidates(snap).filter((candidate) => Math.abs(candidate.level - snap.close) / snap.close < 0.02));
    let mainPublication: ReturnType<typeof selectPublishedLevelsLegacy> | null = null;
    try { mainPublication = selectPublishedLevelsLegacy(snap, mainCandidates); } catch { mainPublication = null; }
    const mainByRank = new Map((mainPublication?.selected ?? []).map((candidate) => [candidate.side + candidate.rank as RankKey, candidate]));
    for (const metric of rankMetrics) {
      const selectedCandidate = selectedByRank.get(metric.rank);
      const nearestCandidate = nearestByRank.get(metric.rank);
      if (!selectedCandidate || !nearestCandidate) throw new Error('Selected-rank backtest is missing ' + metric.rank + ' for ' + day.tradeDate + '.');
      const selectedOutcome = classifyCandidateOutcome(selectedCandidate, snap.nextFut);
      const nearestOutcome = classifyCandidateOutcome(nearestCandidate, snap.nextFut);
      recordRankOutcome(metric.selected, selectedOutcome);
      recordRankOutcome(metric.nearest, nearestOutcome);
      const mainCandidate = mainByRank.get(metric.rank);
      const mainOutcome = mainCandidate ? classifyCandidateOutcome(mainCandidate, snap.nextFut) : null;
      if (mainOutcome) recordRankOutcome(metric.main, mainOutcome);
      const selectedTouched = selectedOutcome === 'TOUCH_CLOSE_HOLD_PROXY' || selectedOutcome === 'TOUCH_CLOSE_BREAK_PROXY';
      const nearestTouched = nearestOutcome === 'TOUCH_CLOSE_HOLD_PROXY' || nearestOutcome === 'TOUCH_CLOSE_BREAK_PROXY';
      if (selectedTouched && nearestTouched) {
        metric.pairedTouched++;
        if (selectedOutcome === 'TOUCH_CLOSE_HOLD_PROXY') metric.pairedSelectedHoldProxy++;
        if (nearestOutcome === 'TOUCH_CLOSE_HOLD_PROXY') metric.pairedNearestHoldProxy++;
      }
      const mainTouched = mainOutcome === 'TOUCH_CLOSE_HOLD_PROXY' || mainOutcome === 'TOUCH_CLOSE_BREAK_PROXY';
      if (selectedTouched && mainTouched) {
        metric.pairedMainTouched++;
        if (selectedOutcome === 'TOUCH_CLOSE_HOLD_PROXY') metric.pairedSelectedHoldProxyMain++;
        if (mainOutcome === 'TOUCH_CLOSE_HOLD_PROXY') metric.pairedMainHoldProxy++;
      }
    }
    const sessionRows: { features: number[]; label: number }[] = [];
    let invalidFeature = false;
    for (const c of cands) {
      const outcome = classifyCandidateOutcome(c, snap.nextFut);
      if (outcome === 'NO_TOUCH') { outcomeCounts.noTouch++; continue; }
      if (outcome === 'GAP_THROUGH') { outcomeCounts.gapThrough++; continue; }
      if (outcome === 'AMBIGUOUS_CLOSE_AT_LEVEL' || outcome === 'INTRADAY_BREACH_CLOSE_BACK') { outcomeCounts.ambiguous++; continue; }
      if (outcome === 'INVALID_DATA') { outcomeCounts.invalid++; continue; }
      const features = extractFeatures(c, snap, cands);
      if (features.some((v) => !Number.isFinite(v))) {
        invalidFeature = true;
        break;
      }
      const label = outcome === 'TOUCH_CLOSE_HOLD_PROXY' ? 1 : 0;
      if (label === 1) outcomeCounts.holdProxy++;
      else outcomeCounts.breakProxy++;
      sessionRows.push({ features, label });
    }
    if (invalidFeature) {
      excludedSessions.push({ date: day.tradeDate, reason: 'One or more candidate feature vectors were non-computable; the session was excluded as a whole.' });
      continue;
    }
    if (!sessionRows.length) {
      excludedSessions.push({ date: day.tradeDate, reason: 'No candidate was touched by the next-session range; excluded from binary model rows, but included in selected-rank outcome statistics.' });
      continue;
    }
    daysUsed.push(day.tradeDate);
    for (const row of sessionRows) {
      X.push(row.features);
      y.push(row.label);
      rowDates.push(day.tradeDate);
      rowSessionIndexes.push(i);
    }
  }
  return { X, y, rowDates, rowSessionIndexes, sessionDates: sorted.map((d) => d.tradeDate), daysUsed, nDays: daysUsed.length, excludedSessions, outcomeCounts, rankStats: finishRankMetrics(rankMetrics) };
}

/**
 * Purge one session at each boundary. A sample on session i depends on:
 * previous-session OHLC (i-1), current-session features (i), and next-session
 * OHLC for its label (i+1). Adjacent partitions must not share any of these
 * sessions, otherwise a boundary label can leak into the next partition.
 */
export function createChronologicalSessionSplit(sessionCount: number): {
  train: number[];
  validation: number[];
  test: number[];
  purged: number[];
} {
  const trainEnd = Math.floor(sessionCount * 0.6);
  const valEnd = Math.floor(sessionCount * 0.8);
  const range = (start: number, end: number) => Array.from({ length: Math.max(0, end - start) }, (_, i) => start + i);
  const train = range(1, trainEnd - 1);
  const validation = range(trainEnd + 1, valEnd - 1);
  const test = range(valEnd + 1, sessionCount - 1);
  const used = new Set([...train, ...validation, ...test]);
  const purged = range(0, sessionCount).filter((i) => !used.has(i));
  return { train, validation, test, purged };
}

function rowsToComparison(rows: ModelComparisonRow[]): ModelComparisonRow[] {
  return [...rows].sort((a, b) => b.score - a.score);
}

/** Evaluate a fixed majority-class predictor chosen only from training labels on a held-out partition. */
export function majorityClassBaseline(trainLabels: number[], evaluationLabels: number[]): number {
  if (!trainLabels.length || !evaluationLabels.length) throw new RangeError('Majority baseline requires non-empty training and evaluation labels.');
  if ([...trainLabels, ...evaluationLabels].some((label) => label !== 0 && label !== 1)) throw new RangeError('Majority baseline labels must be binary (0 or 1).');
  const positiveCount = trainLabels.reduce((sum, label) => sum + label, 0);
  const majorityLabel = positiveCount >= trainLabels.length / 2 ? 1 : 0;
  return evaluationLabels.filter((label) => label === majorityLabel).length / evaluationLabels.length;
}

export async function runBacktest(
  symbol: string,
  endDateISO: string,
  windowDays: number,
  provideDay: DayProvider,
  onProgress: (p: BacktestProgress) => void,
  isCurrent: () => boolean = () => true,
): Promise<BacktestResult> {
  const ensureCurrent = () => { if (!isCurrent()) throw new Error('Backtest cancelled because its selected index or settings changed.'); };
  ensureCurrent();
  if (![30, 60, 65, 90].includes(windowDays)) throw new RangeError('Backtest history window must be 30, 60, 65 or 90 trading sessions.');
  if (!isNseFoTradingSessionDate(endDateISO)) throw new Error(`Backtest end date ${endDateISO} is not a verified NSE F&O trading session. Select an actual trading date; the app will not silently move the window backwards.`);
  const dates = recentWeekdays(endDateISO, windowDays);
  const days: DayData[] = [];
  for (let i = 0; i < dates.length; i++) {
    ensureCurrent();
    const d = dates[i];
    onProgress({ phase: 'downloading', done: i + 1, total: windowDays, message: `Fetching ${d}` });
    let day: DayData | null = null;
    try { day = await provideDay(d); } catch (error) {
      const reason = error instanceof Error ? error.message : String(error);
      throw new Error(`Required NSE F&O session ${d} could not be loaded. Backtest stopped without replacing it with an older date. ${reason}`);
    }
    ensureCurrent();
    if (!day) throw new Error(`Required NSE F&O session ${d} returned no data. Backtest stopped without replacing it with an older date.`);
    if (day.tradeDate !== d) throw new Error(`Backtest provider returned ${day.tradeDate} for requested session ${d}.`);
    days.push(day);
  }
  if (days.length !== windowDays) throw new Error(`Backtest data coverage mismatch: received ${days.length} of ${windowDays} requested sessions.`);

  ensureCurrent();
  onProgress({ phase: 'training', done: 0, total: 1, message: 'Building labelled dataset…' });
  const ds = buildDataset(days, symbol);
  const rankSessions = ds.rankStats[0]?.selectedSessions ?? 0;
  const rankOnlyResult = (note: string): BacktestResult => ({
    rankStats: ds.rankStats, modelEvaluationNote: note,
    nSamples: ds.X.length, nDays: rankSessions, eligibleSessions: rankSessions,
    excludedSessions: ds.excludedSessions, validationBaseline: null, testBaseline: null,
    rows: [], chosenModel: null, chosenTestAcc: null, hasEdge: false,
    finishedAt: Date.now(), daysUsed: ds.daysUsed,
  });
  if (ds.X.length < 40) {
    return rankOnlyResult(`ML model evaluation skipped: only ${ds.X.length} touched-candidate samples remain after excluding no-touch/gap-through outcomes. Selected-rank outcomes are still reported independently.`);
  }

  const split = createChronologicalSessionSplit(ds.sessionDates.length);
  const trainSessionSet = new Set(split.train);
  const validationSessionSet = new Set(split.validation);
  const testSessionSet = new Set(split.test);
  const trainIdx: number[] = [], valIdx: number[] = [], testIdx: number[] = [];
  ds.rowSessionIndexes.forEach((sessionIndex, rowIndex) => {
    if (trainSessionSet.has(sessionIndex)) trainIdx.push(rowIndex);
    else if (validationSessionSet.has(sessionIndex)) valIdx.push(rowIndex);
    else if (testSessionSet.has(sessionIndex)) testIdx.push(rowIndex);
  });
  const datesForRows = (idx: number[]) => new Set(idx.map((i) => ds.rowDates[i]));
  const trainDays = datesForRows(trainIdx);
  const valDays = datesForRows(valIdx);
  const testDays = datesForRows(testIdx);
  if (trainDays.size < 5 || valDays.size < 3 || testDays.size < 3) {
    return rankOnlyResult(`ML model evaluation skipped: not enough independent labelled sessions after purging temporal boundaries (train ${trainDays.size}, validation ${valDays.size}, test ${testDays.size}). Selected-rank outcomes are still reported.`);
  }
  const rows = (idx: number[]) => idx.map((i) => ds.X[i]);
  const labels = (idx: number[]) => idx.map((i) => ds.y[i]);
  const XtrRaw = rows(trainIdx), ytr = labels(trainIdx);
  const XvaRaw = rows(valIdx), yva = labels(valIdx);
  const XteRaw = rows(testIdx), yte = labels(testIdx);
  if (XtrRaw.length < 20 || XvaRaw.length < 5 || XteRaw.length < 5) {
    return rankOnlyResult('ML model evaluation skipped: train, validation or holdout partition has too few labelled candidates. Selected-rank outcomes are still reported.');
  }

  // Fit scaling on training rows only. Validation/test data never influences feature scaling.
  const scaler = fitScaler(XtrRaw);
  const Xtr = XtrRaw.map((x) => applyScaler(x, scaler));
  const Xva = XvaRaw.map((x) => applyScaler(x, scaler));
  const Xte = XteRaw.map((x) => applyScaler(x, scaler));
  const validationBaseline = majorityClassBaseline(ytr, yva);
  const testBaseline = majorityClassBaseline(ytr, yte);

  onProgress({ phase: 'training', done: 1, total: 2, message: 'Training and evaluating 4 candidate models…' });
  const rowsOut: ModelComparisonRow[] = [];
  for (const m of makeModels()) {
    ensureCurrent();
    m.fit(Xtr, ytr);
    const trainAcc = accuracy(m, Xtr, ytr);
    const valAcc = accuracy(m, Xva, yva);
    const testAcc = accuracy(m, Xte, yte);
    const overfit = Math.max(0, trainAcc - valAcc);
    // Test accuracy is displayed for reporting only and is not part of the model-selection score.
    const score = valAcc - 0.5 * overfit;
    rowsOut.push({ name: m.name, trainAcc, valAcc, testAcc, overfitPenalty: 0.5 * overfit, score, chosen: false });
  }

  const ranked = rowsToComparison(rowsOut);
  const winnerName = ranked[0].name;
  const winnerTestAcc = ranked[0].testAcc;
  // Keep the holdout test untouched: activation is decided from validation data only.
  // This is a proxy-label ranking gate, not evidence of trading profitability.
  const winnerValAcc = ranked[0].valAcc;
  // Candidate-level labels are not rank-level validation; ML activation stays blocked.
  const hasEdge = false;
  const finalRows = rowsOut.map((r) => ({ ...r, chosen: r.name === winnerName }));

  // After the untouched test evaluation, refit the selected architecture on all completed labelled sessions for future use.
  ensureCurrent();
  const finalScaler = fitScaler(ds.X);
  const finalX = ds.X.map((x) => applyScaler(x, finalScaler));
  const finalModel = instantiateByName(winnerName);
  finalModel.fit(finalX, ds.y);
  const latestTrainingSession = Math.max(...ds.rowSessionIndexes) + 1;
  const trainedThrough = ds.sessionDates[latestTrainingSession];
  if (!trainedThrough) throw new Error('The final model training date could not be verified.');
  const stored: StoredModel = {
    version: 12,
    symbol,
    name: winnerName,
    params: finalModel.getParams(),
    scaler: finalScaler,
    featureNames: [...FEATURE_NAMES],
    trainAcc: accuracy(finalModel, finalX, ds.y),
    testAcc: winnerTestAcc,
    validationBaseline,
    testBaseline,
    validationAcc: winnerValAcc,
    validationSamples: valIdx.length,
    validationSessions: valDays.size,
    testSamples: testIdx.length,
    testSessions: testDays.size,
    hasEdge,
    nSamples: finalX.length,
    trainedAt: Date.now(),
    trainedThrough,
  };
  ensureCurrent();
  try {
    localStorage.setItem(modelKey(symbol), JSON.stringify(stored));
  } catch {
    throw new Error('Backtest completed but the selected model could not be saved in browser storage. Free some device storage and retry.');
  }

  return {
    rankStats: ds.rankStats,
    modelEvaluationNote: 'Candidate-level model metrics are informational only. ML remains disabled until selected-rank validation passes its own predeclared gate.',
    nSamples: trainIdx.length + valIdx.length + testIdx.length,
    nDays: trainDays.size + valDays.size + testDays.size,
    eligibleSessions: ds.nDays,
    excludedSessions: ds.excludedSessions,
    validationBaseline,
    testBaseline,
    rows: finalRows,
    chosenModel: winnerName,
    chosenTestAcc: winnerTestAcc,
    hasEdge,
    finishedAt: Date.now(),
    daysUsed: [...trainDays, ...valDays, ...testDays].sort(),
  };
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

function isFiniteVector(value: unknown, length: number): value is number[] {
  return Array.isArray(value) && value.length === length && value.every((v) => typeof v === 'number' && Number.isFinite(v));
}

function validModelParams(name: string, value: unknown): boolean {
  if (!isRecord(value)) return false;
  if (name === 'Logistic regression') return isFiniteVector(value.w, FEATURE_NAMES.length) && typeof value.b === 'number' && Number.isFinite(value.b);
  if (name === 'Ridge regression') return isFiniteVector(value.w, FEATURE_NAMES.length) && typeof value.b === 'number' && Number.isFinite(value.b) && typeof value.t === 'number' && Number.isFinite(value.t);
  if (name === 'k-NN (k=7)') return Array.isArray(value.X) && value.X.length >= 7 && value.X.every((row) => isFiniteVector(row, FEATURE_NAMES.length)) && Array.isArray(value.y) && value.y.length === value.X.length && value.y.every((v) => v === 0 || v === 1);
  if (name === 'Neural net (11-12-1)') return Array.isArray(value.W1) && value.W1.length === 12 && value.W1.every((row) => isFiniteVector(row, FEATURE_NAMES.length)) && isFiniteVector(value.b1, 12) && isFiniteVector(value.W2, 12) && typeof value.b2 === 'number' && Number.isFinite(value.b2);
  return false;
}

export function loadStoredModel(symbol: string, asOfDate?: string): StoredModel | null {
  try {
    const raw = localStorage.getItem(modelKey(symbol));
    if (!raw) return null;
    const parsed = JSON.parse(raw) as StoredModel;
    const trainedDate = new Date(parsed.trainedThrough + 'T00:00:00Z');
    const targetDate = asOfDate ? new Date(asOfDate + 'T00:00:00Z') : null;
    const validTrainedDate = /^\d{4}-\d{2}-\d{2}$/.test(parsed.trainedThrough) && Number.isFinite(trainedDate.getTime()) && trainedDate.toISOString().slice(0, 10) === parsed.trainedThrough;
    const validTargetDate = !asOfDate || (/^\d{4}-\d{2}-\d{2}$/.test(asOfDate) && targetDate !== null && Number.isFinite(targetDate.getTime()) && targetDate.toISOString().slice(0, 10) === asOfDate);
    const modelAgeDays = targetDate && validTrainedDate ? (targetDate.getTime() - trainedDate.getTime()) / 86400000 : null;
    if (parsed.version !== 12 || parsed.symbol !== symbol || !validTrainedDate || !validTargetDate ||
      (modelAgeDays !== null && (modelAgeDays < 0 || modelAgeDays > 7)) || !Array.isArray(parsed.featureNames) ||
      parsed.featureNames.length !== FEATURE_NAMES.length || parsed.featureNames.some((name, i) => name !== FEATURE_NAMES[i]) ||
      typeof parsed.hasEdge !== 'boolean' || !Number.isFinite(parsed.validationBaseline) || parsed.validationBaseline < 0 || parsed.validationBaseline > 1 ||
      !Number.isFinite(parsed.testBaseline) || parsed.testBaseline < 0 || parsed.testBaseline > 1 ||
      !Number.isFinite(parsed.validationAcc) || parsed.validationAcc < 0 || parsed.validationAcc > 1 ||
      !Number.isInteger(parsed.validationSamples) || parsed.validationSamples < 0 ||
      !Number.isInteger(parsed.validationSessions) || parsed.validationSessions < 0 ||
      !Number.isInteger(parsed.testSamples) || parsed.testSamples < 0 ||
      !Number.isInteger(parsed.testSessions) || parsed.testSessions < 0 ||
      parsed.hasEdge !== false ||
      !Number.isFinite(parsed.trainAcc) || parsed.trainAcc < 0 || parsed.trainAcc > 1 ||
      !Number.isFinite(parsed.testAcc) || parsed.testAcc < 0 || parsed.testAcc > 1 ||
      !Number.isFinite(parsed.nSamples) || parsed.nSamples < 1 || !Number.isFinite(parsed.trainedAt) || parsed.trainedAt <= 0) return null;
    if (!Array.isArray(parsed.scaler?.mean) || !Array.isArray(parsed.scaler?.std) ||
      parsed.scaler.mean.length !== FEATURE_NAMES.length || parsed.scaler.std.length !== FEATURE_NAMES.length ||
      !parsed.scaler.mean.every(Number.isFinite) || !parsed.scaler.std.every((v) => Number.isFinite(v) && v > 0)) return null;
    if (!validModelParams(parsed.name, parsed.params)) return null;
    const validator = instantiateByName(parsed.name);
    validator.setParams(parsed.params);
    const probeScore = validator.predictProba(new Array(FEATURE_NAMES.length).fill(0));
    if (!Number.isFinite(probeScore) || probeScore < 0 || probeScore > 1) return null;
    return parsed;
  } catch {
    return null;
  }
}

export function clearStoredModel(symbol: string): void {
  localStorage.removeItem(modelKey(symbol));
  localStorage.removeItem(`nsr.chosenModel.v11.${symbol}`);
  localStorage.removeItem(`nsr.chosenModel.v10.${symbol}`);
  localStorage.removeItem(`nsr.chosenModel.v8.${symbol}`);
  localStorage.removeItem(`nsr.chosenModel.v7.${symbol}`);
  localStorage.removeItem(`nsr.chosenModel.v6.${symbol}`);
  localStorage.removeItem(`nsr.chosenModel.v5.${symbol}`);
  localStorage.removeItem(`nsr.chosenModel.v4.${symbol}`);
  localStorage.removeItem(`nsr.chosenModel.v3.${symbol}`);
}

/** Score a candidate with the stored ranking model (not a calibrated probability). */
export function scoreCandidate(stored: StoredModel, rawFeatures: number[]): number {
  const model = instantiateByName(stored.name);
  model.setParams(stored.params);
  const scaler: Scaler = stored.scaler;
  const score = model.predictProba(applyScaler(rawFeatures, scaler));
  if (!Number.isFinite(score)) throw new Error('Stored model produced a non-finite score; candidate ranking was stopped instead of assigning a neutral fallback.');
  return Math.max(0, Math.min(1, score));
}
