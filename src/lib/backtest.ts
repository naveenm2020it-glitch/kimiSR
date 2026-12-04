// Autonomous backtesting: builds a labelled dataset from downloaded NSE
// bhavcopies, trains every candidate model walk-forward (chronological
// train/val/test), scores them with an overfit penalty, and persists the
// winner. No human model-selection decisions anywhere.

import type { BacktestResult, DayData, ModelComparisonRow, StoredModel } from '@/types';
import { buildSnapshot, extractFeatures, generateCandidates, labelCandidate, FEATURE_NAMES } from './levels';
import { accuracy, applyScaler, fitScaler, instantiateByName, makeModels, type Scaler } from './models';
import { recentWeekdays } from './nse';

const MODEL_KEY = 'nsr.chosenModel.v1';
const MAX_CANDS_PER_SIDE = 6;

export interface DayProvider {
  (dateISO: string): Promise<DayData | null>;
}

export interface BacktestProgress {
  phase: 'downloading' | 'training';
  done: number;
  total: number;
  message: string;
}

interface Dataset {
  X: number[][];
  y: number[];
  daysUsed: string[];
  nDays: number;
}

/** Build feature/label rows from consecutive trading days (needs prev+next day context). */
export function buildDataset(days: DayData[], symbol: string): Dataset {
  const sorted = [...days].sort((a, b) => (a.tradeDate < b.tradeDate ? -1 : 1));
  const X: number[][] = [];
  const y: number[] = [];
  const daysUsed: string[] = [];
  for (let i = 1; i < sorted.length - 1; i++) {
    const day = sorted[i];
    const snap = buildSnapshot(day, sorted[i - 1], sorted[i + 1], symbol, null);
    if (!snap || !snap.nextFut) continue;
    const cands = generateCandidates(snap)
      .filter((c) => Math.abs(c.level - snap.close) / snap.close < 0.02)
      .slice(0, MAX_CANDS_PER_SIDE * 2);
    if (cands.length < 3) continue;
    if (!cands.some((c) => c.side === 'S') || !cands.some((c) => c.side === 'R')) continue;
    daysUsed.push(day.tradeDate);
    for (const c of cands) {
      X.push(extractFeatures(c, snap, cands));
      y.push(labelCandidate(c, snap.nextFut!));
    }
  }
  return { X, y, daysUsed, nDays: daysUsed.length };
}

function rowsToComparison(rows: ModelComparisonRow[]): ModelComparisonRow[] {
  return [...rows].sort((a, b) => b.score - a.score);
}

export async function runBacktest(
  symbol: string,
  endDateISO: string,
  windowDays: number,
  provideDay: DayProvider,
  onProgress: (p: BacktestProgress) => void,
): Promise<BacktestResult> {
  const dates = recentWeekdays(endDateISO, windowDays + 12); // extra: absorbs holidays/weekends
  const days: DayData[] = [];
  let failures = 0;
  for (let i = 0; i < dates.length; i++) {
    const d = dates[i];
    onProgress({ phase: 'downloading', done: i + 1, total: dates.length, message: `Fetching ${d}` });
    try {
      const day = await provideDay(d);
      if (day) days.push(day);
      else failures++;
    } catch {
      failures++;
    }
    if (days.length >= windowDays) break;
    if (failures > 15 && days.length < 15) {
      throw new Error('Too many download failures — NSE archives may be unreachable right now. Try again later.');
    }
  }
  if (days.length < 20) {
    throw new Error(`Only ${days.length} usable trading days fetched (need at least 20). Check your connection and try again.`);
  }

  onProgress({ phase: 'training', done: 0, total: 1, message: 'Building labelled dataset…' });
  const ds = buildDataset(days, symbol);
  if (ds.X.length < 40) {
    throw new Error(`Dataset too small (${ds.X.length} samples). Try a longer window.`);
  }

  const scaler = fitScaler(ds.X);
  const Xs = ds.X.map((x) => applyScaler(x, scaler));
  const n = Xs.length;
  const iVal = Math.floor(n * 0.6);
  const iTest = Math.floor(n * 0.8);
  const Xtr = Xs.slice(0, iVal), ytr = ds.y.slice(0, iVal);
  const Xva = Xs.slice(iVal, iTest), yva = ds.y.slice(iVal, iTest);
  const Xte = Xs.slice(iTest), yte = ds.y.slice(iTest);

  const baseline = Math.max(
    yte.reduce((a, v) => a + v, 0) / yte.length,
    1 - yte.reduce((a, v) => a + v, 0) / yte.length,
  );

  onProgress({ phase: 'training', done: 1, total: 2, message: 'Training and evaluating 4 candidate models…' });
  const rows: ModelComparisonRow[] = [];
  const fitted: { name: string; params: unknown }[] = [];
  for (const m of makeModels()) {
    m.fit(Xtr, ytr);
    const trainAcc = accuracy(m, Xtr, ytr);
    const valAcc = accuracy(m, Xva, yva);
    const testAcc = accuracy(m, Xte, yte);
    const overfit = Math.max(0, trainAcc - Math.max(valAcc, testAcc));
    const score = testAcc - 0.5 * overfit + 0.1 * valAcc;
    rows.push({ name: m.name, trainAcc, valAcc, testAcc, overfitPenalty: 0.5 * overfit, score, chosen: false });
    fitted.push({ name: m.name, params: m.getParams() });
  }

  const ranked = rowsToComparison(rows);
  const winnerName = ranked[0].name;
  const hasEdge = ranked[0].testAcc > baseline + 0.03;
  const finalRows = rows.map((r) => ({ ...r, chosen: r.name === winnerName }));

  // persist winner
  const winnerParams = fitted.find((f) => f.name === winnerName)!.params;
  const stored: StoredModel = {
    version: 1,
    name: winnerName,
    params: winnerParams,
    scaler,
    featureNames: [...FEATURE_NAMES],
    trainAcc: ranked[0].trainAcc,
    testAcc: ranked[0].testAcc,
    nSamples: n,
    trainedAt: Date.now(),
  };
  localStorage.setItem(MODEL_KEY, JSON.stringify(stored));

  return {
    nSamples: n,
    nDays: ds.nDays,
    baseline,
    rows: finalRows,
    chosenModel: winnerName,
    chosenTestAcc: ranked[0].testAcc,
    hasEdge,
    finishedAt: Date.now(),
    daysUsed: ds.daysUsed,
  };
}

export function loadStoredModel(): StoredModel | null {
  try {
    const raw = localStorage.getItem(MODEL_KEY);
    if (!raw) return null;
    const parsed = JSON.parse(raw) as StoredModel;
    return parsed.version === 1 ? parsed : null;
  } catch {
    return null;
  }
}

export function clearStoredModel(): void {
  localStorage.removeItem(MODEL_KEY);
}

/** Score one candidate's reaction probability with the stored winner model. */
export function scoreCandidate(stored: StoredModel, rawFeatures: number[]): number {
  const model = instantiateByName(stored.name);
  model.setParams(stored.params);
  const scaler: Scaler = stored.scaler;
  return model.predictProba(applyScaler(rawFeatures, scaler));
}
