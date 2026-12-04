// High-level orchestration: fetch (cache-first) -> parse -> snapshot ->
// candidates -> model scoring -> final levels -> persisted report.

import type { Candidate, DayData, LevelReport, ScoredLevel, StrikeData, StoredFile, StoredReport } from '@/types';
import { parseBhavcopy } from './bhavcopy';
import { buildSnapshot, extractFeatures, generateCandidates } from './levels';
import { fetchViaProxies, foBhavcopyUrls, nextWeekday, reportFileName } from './nse';
import { loadStoredModel, scoreCandidate } from './backtest';
import {
  findFileByDate, getFileBlob, saveDownloadedFile, saveGeneratedReport,
} from './storage';

export interface FetchDayResult {
  day: DayData;
  fromCache: boolean;
  proxy: string;
}

/** Cache-first day fetcher: local store -> NSE archives via proxy. */
export async function fetchDay(dateISO: string): Promise<FetchDayResult> {
  const cached = await findFileByDate(dateISO);
  if (cached) {
    const blob = await getFileBlob(cached.id);
    if (blob) {
      const { day } = await parseBhavcopy(await blob.arrayBuffer(), cached.name, dateISO);
      return { day, fromCache: true, proxy: 'local storage' };
    }
  }
  const outcome = await fetchViaProxies(foBhavcopyUrls(dateISO)[0]);
  if (!outcome.ok || !outcome.bytes) {
    throw new Error(
      `Could not download the NSE bhavcopy for ${dateISO}. ` +
      `Reason: ${outcome.error ?? 'unknown'}. This date may be a holiday, or all free data proxies are temporarily busy — retry in a minute.`,
    );
  }
  const name = reportFileName(dateISO) + (outcome.viaZip ? '.zip' : '');
  const { day } = await parseBhavcopy(outcome.bytes, name, dateISO);
  const meta: StoredFile = {
    id: `bhav-${dateISO}`,
    name,
    dateISO,
    kind: 'bhavcopy',
    size: outcome.bytes.byteLength,
    savedAt: Date.now(),
    url: foBhavcopyUrls(dateISO)[0],
  };
  await saveDownloadedFile(meta, new Blob([outcome.bytes]));
  return { day, fromCache: false, proxy: outcome.usedProxy };
}

/** Walk backwards/forwards over weekdays until a fetchable trading day is found. */
async function fetchNearestTradingDay(dateISO: string, direction: -1 | 1, attempts = 6): Promise<DayData | null> {
  const d = new Date(dateISO + 'T00:00:00Z');
  for (let i = 0; i < attempts; i++) {
    do { d.setUTCDate(d.getUTCDate() + direction); } while (d.getUTCDay() === 0 || d.getUTCDay() === 6);
    const iso = d.toISOString().slice(0, 10);
    try {
      return (await fetchDay(iso)).day;
    } catch {
      // holiday / unavailable — keep walking
    }
  }
  return null;
}

function heuristicScore(feats: number[]): number {
  // pre-model fallback: blend proximity, OI dominance and OI share
  const proximity = Math.max(0, 1 - Math.abs(feats[0]) / 1.5);
  return 0.45 * feats[3] + 0.35 * feats[1] + 0.2 * proximity;
}

function reasonFor(cand: Candidate, prob: number): string[] {
  const reasons: string[] = [`Source pattern: ${cand.source}`];
  if (prob >= 0.62) reasons.push('High model confidence');
  else if (prob >= 0.5) reasons.push('Moderate model confidence');
  else reasons.push('Low model confidence — treat as weak');
  if (cand.source.includes('OI wall')) reasons.push('Large outstanding open interest absorbs moves near this strike');
  if (cand.source.includes('writing')) reasons.push('Fresh option writing during the session marks a defended zone');
  if (cand.source.includes('Volume')) reasons.push('Heaviest intraday trading occurred at this strike');
  if (cand.source.includes('Max pain')) reasons.push('Options expiry pull towards this strike');
  if (cand.source.includes('traded') || cand.source.includes('day')) reasons.push('Actual traded extreme of the session');
  return reasons;
}

export interface AnalysisOutcome {
  report: LevelReport;
  stored: StoredReport;
  dataDate: string;
  fetchedVia: { day: string; proxy: string; fromCache: boolean };
  candidates: ScoredLevel[];
  viz: { strikes: StrikeData[]; close: number };
}

export async function analyze(
  symbol: string,
  tradeDateISO: string,
  expiryOverride: string | null,
): Promise<AnalysisOutcome> {
  const main = await fetchDay(tradeDateISO);
  const prevDay = await fetchNearestTradingDay(tradeDateISO, -1);
  const snap = buildSnapshot(main.day, prevDay, null, symbol, expiryOverride);
  if (!snap) {
    throw new Error(`No F&O data for ${symbol} on ${tradeDateISO}. Try another date or instrument.`);
  }

  // keep candidates near the previous close (requirement), relax if needed
  let cands = generateCandidates(snap).filter(
    (c) => Math.abs(c.level - snap.close) / snap.close <= 0.012,
  );
  if (cands.filter((c) => c.side === 'S').length < 2 || cands.filter((c) => c.side === 'R').length < 2) {
    cands = generateCandidates(snap).filter(
      (c) => Math.abs(c.level - snap.close) / snap.close <= 0.02,
    );
  }
  if (cands.length < 2) throw new Error('Not enough option data near the close to derive levels.');

  const model = loadStoredModel();
  const feats = new Map<Candidate, number[]>();
  for (const c of cands) feats.set(c, extractFeatures(c, snap, cands));

  const scored: ScoredLevel[] = cands.map((c) => {
    const f = feats.get(c)!;
    const probability = model ? scoreCandidate(model, f) : heuristicScore(f);
    return { ...c, probability, rank: 0, reasons: reasonFor(c, probability) };
  });

  // pick top-2 per side, enforcing minimum separation
  const minSep = snap.close * 0.0012;
  const pick = (side: 'S' | 'R') => {
    const sorted = scored.filter((s) => s.side === side).sort((a, b) => b.probability - a.probability);
    const chosen: ScoredLevel[] = [];
    for (const s of sorted) {
      if (chosen.every((c) => Math.abs(c.level - s.level) >= minSep)) chosen.push(s);
      if (chosen.length === 2) break;
    }
    return chosen;
  };
  const supports = pick('S').map((s, i) => ({ ...s, rank: i + 1 }));
  const resistances = pick('R').map((s, i) => ({ ...s, rank: i + 1 }));
  if (supports.length === 0 || resistances.length === 0) {
    throw new Error('Could not find two distinct levels on each side of the close.');
  }

  const levelReport: LevelReport = {
    id: `lvl-${Date.now()}`,
    createdAt: Date.now(),
    symbol,
    tradeDate: tradeDateISO,
    forDate: nextWeekday(tradeDateISO),
    expiry: snap.expiry,
    close: snap.close,
    levels: [...supports, ...resistances].sort((a, b) => b.level - a.level),
    modelName: model?.name ?? 'Heuristic pre-model scoring (run backtest to train ML)',
    modelTestAccuracy: model?.testAcc ?? null,
    snapshotNote: `Levels derived for ${nextWeekday(tradeDateISO)} intraday session, from ${symbol} ${tradeDateISO} data (${snap.strikes.length} option strikes at ${snap.expiry} expiry). Previous close reference: ${snap.close.toFixed(2)}.`,
    dayRange: { open: snap.fut.open, high: snap.fut.high, low: snap.fut.low, prevClose: snap.prevClose },
  };

  const { text, csv } = buildReportText(levelReport, scored);
  const stored: StoredReport = {
    id: levelReport.id,
    name: `SR-${symbol}-${levelReport.forDate}.txt`,
    createdAt: levelReport.createdAt,
    content: text,
    csv,
    meta: levelReport,
  };
  await saveGeneratedReport(stored);

  return {
    report: levelReport,
    stored,
    dataDate: tradeDateISO,
    fetchedVia: { day: tradeDateISO, proxy: main.proxy, fromCache: main.fromCache },
    candidates: scored,
    viz: { strikes: snap.strikes, close: snap.close },
  };
}

export function buildReportText(report: LevelReport, all: ScoredLevel[]): { text: string; csv: string } {
  const bar = '======================================================================';
  const thin = '----------------------------------------------------------------------';
  const l = (s: ScoredLevel) =>
    `  ${s.side}${s.rank}  ${s.level.toFixed(2)}  (${s.side === 'S' ? 'SUPPORT' : 'RESISTANCE'})  confidence ${(s.probability * 100).toFixed(0)}%  [${s.source}]`;

  const lines: string[] = [
    bar,
    '  NSE SUPPORT / RESISTANCE LEVEL REPORT',
    `  Symbol: ${report.symbol}    Generated: ${new Date(report.createdAt).toLocaleString('en-IN')}`,
    bar,
    `  Analysis date (NSE data) : ${report.tradeDate}`,
    `  Levels valid for session : ${report.forDate} (next trading day, intraday)`,
    `  Expiry used              : ${report.expiry}`,
    `  Reference close          : ${report.close.toFixed(2)}`,
    `  Model                    : ${report.modelName}` +
      (report.modelTestAccuracy !== null ? `  (backtest hit-rate ${(report.modelTestAccuracy * 100).toFixed(1)}%)` : ''),
    '',
    '  DERIVED LEVELS (near previous close, no pivot formulas used)',
    thin,
    ...report.levels
      .slice()
      .sort((a, b) => b.level - a.level)
      .map(l),
    thin,
    '',
    '  REASONING',
    thin,
  ];
  for (const s of report.levels.slice().sort((a, b) => b.level - a.level)) {
    lines.push(`  ${s.side}${s.rank} @ ${s.level.toFixed(2)}:`);
    for (const r of s.reasons) lines.push(`     - ${r}`);
  }
  lines.push(
    '',
    '  ALL CANDIDATES CONSIDERED (model-scored)',
    thin,
    ...all
      .slice()
      .sort((a, b) => b.level - a.level)
      .map(
        (c) =>
          `  ${c.level.toFixed(2).padStart(10)}  ${c.side === 'S' ? 'SUP' : 'RES'}  ${(c.probability * 100).toFixed(0).padStart(3)}%  ${c.source}`,
      ),
    '',
    bar,
    '  Method: candidate levels are derived purely from NSE bhavcopy data',
    '  (open-interest walls, fresh writing, volume hotspots, max pain and',
    '  traded extremes). A machine-learning model trained by in-app',
    '  backtesting ranks the candidates. Not investment advice.',
    bar,
    '',
  );
  const csvRows = [
    'level,side,rank,confidence_pct,picked,source',
    ...all
      .slice()
      .sort((a, b) => b.level - a.level)
      .map((c) => {
        const picked = report.levels.some((p) => p.side === c.side && p.level === c.level);
        return `${c.level.toFixed(2)},${c.side === 'S' ? 'SUPPORT' : 'RESISTANCE'},,${(c.probability * 100).toFixed(1)},${picked ? 'YES' : 'no'},"${c.source}"`;
      }),
  ];
  return { text: lines.join('\n'), csv: csvRows.join('\n') };
}
