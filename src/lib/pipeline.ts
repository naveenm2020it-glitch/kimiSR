// High-level orchestration: fetch (cache-first) -> parse -> snapshot ->
// candidates -> model scoring -> final levels -> persisted report.

import type { Candidate, DayData, LevelReport, ScoredLevel, StoredFile, StoredReport, StrikeData } from '@/types';
import { parseBhavcopy } from './bhavcopy';
import { buildSnapshot, extractFeatures, selectCandidatesWithFallback, selectPublishedLevels, selectPublishedLevelsWithPersistence, underlyingPriceCoverage } from './levels';
import { fetchOfficialBhavcopy, foBhavcopyUrls, isNseFoCalendarCovered, isNseFoTradingSessionDate, nextWeekday, recentWeekdays, reportFileName, type FetchOutcome } from './nse';
import { loadStoredModel } from './backtest';
import {
  deleteDownloadedFile, deleteGeneratedReport, findFileByDate, getFileBlob, saveDownloadedFile, saveGeneratedReport,
} from './storage';

export interface FetchDayResult {
  day: DayData;
  fromCache: boolean;
  proxy: string;
}

/** Cache-first day fetcher: local store -> NSE relay -> bounded browser fallbacks. */
export async function fetchDay(dateISO: string): Promise<FetchDayResult> {
  if (!isNseFoCalendarCovered(dateISO)) throw new Error(`The official NSE F&O holiday calendar for ${dateISO.slice(0, 4)} is not included yet. Update the calendar before downloading or analysing this date.`);
  if (!isNseFoTradingSessionDate(dateISO)) throw new Error(`${dateISO} is not a scheduled NSE F&O trading session in the verified calendar.`);
  const cached = await findFileByDate(dateISO);
  if (cached) {
    const blob = await getFileBlob(cached.id);
    if (blob) {
      try {
        const { day } = await parseBhavcopy(await blob.arrayBuffer(), cached.name, dateISO);
        return { day, fromCache: true, proxy: 'local storage' };
      } catch {
        // A corrupt or obsolete local copy must not block a fresh NSE download.
        try { await deleteDownloadedFile(cached.id); } catch { /* the fresh write below can still replace it */ }
      }
    }
  }
  const sourceUrl = foBhavcopyUrls(dateISO)[0];
  const validationName = reportFileName(dateISO, true);
  const attempt = await fetchOfficialBhavcopy(dateISO, async (bytes) => {
    await parseBhavcopy(bytes, validationName, dateISO);
  });
  const outcome: FetchOutcome | null = attempt.ok && attempt.bytes ? attempt : null;
  if (!outcome || !outcome.bytes) {
    throw new Error(
      `Could not retrieve the official NSE UDiFF bhavcopy for ${dateISO}. ` +
      `The date passed the app's verified, year-specific F&O calendar check. ` +
      `Download diagnostics: ${attempt.error || 'no valid ZIP received'}. ` +
      `The app will not substitute another date or incomplete market data. ` +
      `You can still download the official ZIP directly and import it locally.`,
    );
  }
  const name = reportFileName(dateISO, outcome.viaZip);
  const { day } = await parseBhavcopy(outcome.bytes, name, dateISO);
  const meta: StoredFile = {
    id: `bhav-${dateISO}`,
    name,
    dateISO,
    kind: 'bhavcopy',
    size: outcome.bytes.byteLength,
    savedAt: Date.now(),
    url: sourceUrl,
  };
  await saveDownloadedFile(meta, new Blob([outcome.bytes]));
  return { day, fromCache: false, proxy: outcome.usedProxy };
}

/** Import a user-downloaded NSE-format bhavcopy without relying on public CORS proxies. */
export async function importBhavcopyFile(file: File, dateISO: string): Promise<DayData> {
  if (!isNseFoCalendarCovered(dateISO)) throw new Error(`The official NSE F&O holiday calendar for ${dateISO.slice(0, 4)} is not included yet.`);
  if (!isNseFoTradingSessionDate(dateISO)) throw new Error(`${dateISO} is not a scheduled NSE F&O trading session in the verified calendar.`);
  if (!file.size || file.size > 25 * 1024 * 1024) throw new Error('Choose a non-empty NSE ZIP/CSV file smaller than 25 MB.');
  const bytes = await file.arrayBuffer();
  const { day } = await parseBhavcopy(bytes, file.name, dateISO);
  const meta: StoredFile = {
    id: `bhav-${dateISO}`,
    name: file.name,
    dateISO,
    kind: 'bhavcopy',
    size: bytes.byteLength,
    savedAt: Date.now(),
    url: 'manual-import',
  };
  await saveDownloadedFile(meta, new Blob([bytes]));
  return day;
}

/** Find the immediately preceding known F&O session; never skip an unexplained weekday download failure. */
async function fetchNearestTradingDay(dateISO: string, direction: -1 | 1): Promise<DayData | null> {
  const d = new Date(dateISO + 'T00:00:00Z');
  if (!Number.isFinite(d.getTime()) || d.toISOString().slice(0, 10) !== dateISO) return null;
  for (let i = 0; i < 15; i++) {
    d.setUTCDate(d.getUTCDate() + direction);
    const iso = d.toISOString().slice(0, 10);
    if (!isNseFoTradingSessionDate(iso)) continue;
    try {
      return (await fetchDay(iso)).day;
    } catch (e) {
      throw new Error(
        `Required previous NSE F&O session data for ${iso} could not be loaded. ` +
        `${e instanceof Error ? e.message : String(e)} ` +
        `Set the app's trading date to ${iso}, import that session's official NSE ZIP/CSV, ` +
        `then restore the analysis date and retry.`,
      );
    }
  }
  return null;
}

function reasonFor(cand: Candidate, score: number, snap: Parameters<typeof extractFeatures>[1], candidates: Candidate[]): string[] {
  const features = extractFeatures(cand, snap, candidates);
  const proximity = Math.max(0, 1 - Math.abs(features[0]) / 1.5);
  const reasons: string[] = [
    `Source pattern: ${cand.source}`,
    `Same-side OI concentration: ${(features[3] * 100).toFixed(1)}% of OI below/above spot`,
    `Positive OI addition component: ${(Math.max(0, features[2]) * 100).toFixed(1)}% of largest absolute same-side OI change`,
    `Same-side traded volume: ${(features[4] * 100).toFixed(1)}% of volume below/above spot`,
    `Proximity component: ${(proximity * 100).toFixed(1)}%`,
  ];
  if (score >= 0.62) reasons.push('Higher relative evidence score; not a calibrated probability');
  else if (score >= 0.5) reasons.push('Mid-range relative evidence score; not a calibrated probability');
  else reasons.push('Lower relative evidence score — weaker evidence, not a probability');
  reasons.push('OI and volume do not identify whether buyers or sellers initiated trades; writer identity is unverified');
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

export type PersistenceWindow = 'baseline' | '5' | '10' | '20';

export async function analyze(
  symbol: string,
  tradeDateISO: string,
  expiryOverride: string | null,
  isCurrent: () => boolean = () => true,
  persistenceWindow: PersistenceWindow = 'baseline',
): Promise<AnalysisOutcome> {
  const main = await fetchDay(tradeDateISO);
  const prevDay = await fetchNearestTradingDay(tradeDateISO, -1);
  if (!prevDay) throw new Error('The previous trading session data could not be loaded. Analysis was stopped rather than using incomplete day-to-day features. Retry when NSE data access is available.');
  const mainCoverage = underlyingPriceCoverage(main.day, symbol);
  if (mainCoverage.total && mainCoverage.missing) {
    throw new Error(`Incomplete UDiFF underlying close coverage for ${symbol} on ${tradeDateISO}: ${mainCoverage.valid} of ${mainCoverage.total} option rows are valid. The app will not calculate the spot reference from a partial chain.`);
  }
  const previousCoverage = underlyingPriceCoverage(prevDay, symbol);
  if (previousCoverage.total && previousCoverage.missing) {
    throw new Error(`Incomplete UDiFF underlying close coverage for ${symbol} on the previous session ${prevDay.tradeDate}: ${previousCoverage.valid} of ${previousCoverage.total} option rows are valid. The app will not calculate day-to-day features from a partial chain.`);
  }
  const snap = buildSnapshot(main.day, prevDay, null, symbol, expiryOverride);
  if (!snap) {
    const hasOptions = main.day.contracts.some((c) => c.symbol === symbol && (c.type === 'CE' || c.type === 'PE'));
    const hasUnderlying = main.day.contracts.some((c) => c.symbol === symbol && (c.type === 'CE' || c.type === 'PE') && typeof c.underlying === 'number' && Number.isFinite(c.underlying) && c.underlying > 0);
    if (hasOptions && !hasUnderlying) throw new Error('This bhavcopy does not contain a valid UDiFF underlying close (UndrlygPric). The app will not compare index option strikes with unadjusted futures prices.');
    throw new Error(`No usable F&O data for ${symbol} on ${tradeDateISO}. Try another date or instrument.`);
  }
  if (snap.prevClose <= 0) throw new Error('The previous trading session has no valid UDiFF underlying close. Analysis was stopped rather than substituting zero for missing data.');

  // Keep the 2% safety boundary. Only scan all same-side OI strikes when the
  // established generator cannot supply two candidates on that side.
  const candidateSelection = selectCandidatesWithFallback(snap);
  const cands = candidateSelection.candidates;
  console.debug('[S/R candidate diagnostics]', {
    date: tradeDateISO,
    symbol,
    expiry: snap.expiry,
    close: snap.close,
    ...candidateSelection.diagnostics,
  });
  if (candidateSelection.diagnostics.finalSupport < 2 || candidateSelection.diagnostics.finalResistance < 2) {
    const d = candidateSelection.diagnostics;
    throw new Error(
      `Not enough distinct valid levels within 2% of close for ${symbol} ${snap.expiry} (close ${snap.close.toFixed(2)}). ` +
      `Support: ${d.primarySupport} primary + ${d.fallbackSupport} fallback = ${d.finalSupport}/2. ` +
      `Resistance: ${d.primaryResistance} primary + ${d.fallbackResistance} fallback = ${d.finalResistance}/2. ` +
      'No artificial levels were created. Try another expiry or trading date.',
    );
  }

  const historyDays: DayData[] = [];
  if (persistenceWindow !== 'baseline') {
    const required = Number(persistenceWindow);
    const dates = recentWeekdays(tradeDateISO, required + 1).slice(1);
    for (const date of dates) {
      if (!isCurrent()) throw new Error('Analysis cancelled because the selected inputs changed.');
      let historical: DayData;
      try { historical = (await fetchDay(date)).day; }
      catch (error) { throw new Error('OI persistence requires ' + required + ' previous official NSE sessions. Missing ' + date + ': ' + (error instanceof Error ? error.message : String(error)) + ' Import that official NSE ZIP/CSV and retry. No baseline fallback was used.'); }
      const rows = historical.contracts.filter((r) => r.symbol === symbol && r.expiry === snap.expiry && (r.type === 'CE' || r.type === 'PE') && r.strike > 0 && r.oi > 0);
      if (!rows.some((r) => r.type === 'CE') || !rows.some((r) => r.type === 'PE')) throw new Error('Same-expiry CE and PE OI are unavailable for ' + date + ' (' + snap.expiry + '). No baseline fallback was used.');
      historyDays.push(historical);
    }
    if (historyDays.length !== required) throw new Error('OI persistence requires exactly ' + required + ' prior sessions.');
  }
  const storedModel = loadStoredModel(symbol, tradeDateISO);
  // Candidate-level proxy-label accuracy does not validate the published S1/S2/R1/R2 ranks.
  // Keep ML out of production scoring until selected-rank validation is implemented and passes.
  const selection = persistenceWindow === 'baseline' ? selectPublishedLevels(snap, cands) : selectPublishedLevelsWithPersistence(snap, cands, historyDays);
  const scored: ScoredLevel[] = selection.scored.map((candidate) => ({
    ...candidate,
    reasons: [...reasonFor(candidate, candidate.score, snap, cands), ...(persistenceWindow === 'baseline' ? [] : ['Experimental ' + persistenceWindow + '-session OI persistence blend (50/50); not validated'])],
  }));
  const selected = selection.selected.map((candidate) => ({
    ...candidate,
    reasons: reasonFor(candidate, candidate.score, snap, cands),
  }));
  const supports = selected.filter((candidate) => candidate.side === 'S');
  const resistances = selected.filter((candidate) => candidate.side === 'R');
  if (supports.length < 2 || resistances.length < 2) {
    throw new Error('Could not find two distinct levels on each side of the close.');
  }

  const levelReport: LevelReport = {
    id: `lvl-${crypto.randomUUID()}`,
    createdAt: Date.now(),
    symbol,
    tradeDate: tradeDateISO,
    forDate: nextWeekday(tradeDateISO),
    expiry: snap.expiry,
    close: snap.close,
    levels: [...supports, ...resistances].sort((a, b) => b.level - a.level),
    modelName: persistenceWindow === 'baseline' ? (storedModel?.hasEdge ? 'Baseline heuristic ranking (ML disabled pending selected-rank validation)' : storedModel ? 'Baseline heuristic ranking (ML disabled; candidate-level scores are informational only)' : 'Baseline heuristic ranking (no recent trained ML model)') : 'EXPERIMENT: ' + persistenceWindow + '-session OI persistence (50/50 blend; unvalidated; ML disabled)',
    modelTestAccuracy: null,
    snapshotNote: `Levels estimated for the next verified F&O session (${nextWeekday(tradeDateISO)}); calendar dates are loaded from year-versioned NSE circular data. Derived from ${symbol} ${tradeDateISO} data (${snap.strikes.length} option strikes at ${snap.expiry} expiry). Reference is the UDiFF underlying close: ${snap.close.toFixed(2)}.${persistenceWindow === 'baseline' ? '' : ' Experimental ranking used exactly ' + historyDays.length + ' prior same-expiry sessions; this score blend is unvalidated.'} Published candidates use option-chain evidence only; no basis-shifted futures OHLC is used to create S/R levels. Futures OHLC remains only a clearly labelled close-basis proxy for historical touch/hold classification, not official index OHLC.` ,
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
  if (!isCurrent()) throw new Error('Analysis cancelled because the selected index, date or expiry changed.');
  await saveGeneratedReport(stored);
  if (!isCurrent()) {
    await deleteGeneratedReport(stored.id);
    throw new Error('Analysis cancelled because the selected index, date or expiry changed.');
  }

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
    `  ${s.side}${s.rank}  ${s.level.toFixed(2)}  (${s.side === 'S' ? 'SUPPORT' : 'RESISTANCE'})  ranking score ${(s.score * 100).toFixed(0)}/100  [${s.source}]`;

  const lines: string[] = [
    bar,
    '  NSE SUPPORT / RESISTANCE LEVEL REPORT',
    `  Symbol: ${report.symbol}    Generated: ${new Date(report.createdAt).toLocaleString('en-IN')}`,
    bar,
    `  Analysis date (NSE data) : ${report.tradeDate}`,
    `  Expected next F&O session : ${report.forDate} (verified year-versioned NSE calendar)`,
    `  Expiry used              : ${report.expiry}`,
    `  Reference close          : ${report.close.toFixed(2)}`,
    `  Model                    : ${report.modelName}` +
      (report.modelTestAccuracy !== null ? `  (test accuracy on daily-OHLC proxy labels ${(report.modelTestAccuracy * 100).toFixed(1)}%)` : ''),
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
      .map((c) => {
        const b = c.scoreBreakdown;
        const pct = (value?: number) => value === undefined ? '—' : (value * 100).toFixed(0) + '%';
        return `  ${c.level.toFixed(2).padStart(10)}  ${c.side === 'S' ? 'SUP' : 'RES'}  ${(c.score * 100).toFixed(0).padStart(3)}/100  OImax ${pct(b?.oiShareOfMax)}  OIdom ${pct(b?.oiConcentration)}  OIΔ ${pct(b?.oiChangeNormalized)}  +OI ${pct(b?.positiveOiAddition)}  Vol ${pct(b?.optionVolume)}  Near ${pct(b?.proximity)}  Persist ${pct(b?.persistenceScore)}  ${c.source}`;
      }),
    '',
    bar,
    '  Method: selected-expiry OI walls/additions, side-specific option volume,',
    '  and proximity. OI concentration is not proof of seller identity.',
    '  Max pain is a neutral reference only, not directional S/R evidence. Basis-adjusted',
    '  futures OHLC shifted by closing basis is only a proxy, not official index OHLC. Daily proxy labels',
    '  cannot prove intraday rejection. Model scores',
    '  are relative ranking scores, not calibrated probabilities. Not advice.',
    bar,
    '',
  );
  const csvRows = [
    'level,side,rank,oi_share_of_side_max_pct,oi_concentration_pct,oi_change_normalized_pct,positive_oi_addition_pct,option_volume_pct,proximity_pct,persistence_pct,heuristic_score_0_100,final_score_0_100,picked,source',
    ...all
      .slice()
      .sort((a, b) => b.level - a.level)
      .map((c) => {
        const picked = report.levels.find((p) => p.side === c.side && p.level === c.level);
        const b = c.scoreBreakdown;
        const pct = (value?: number) => value === undefined ? '' : (value * 100).toFixed(1);
        return `${c.level.toFixed(2)},${c.side === 'S' ? 'SUPPORT' : 'RESISTANCE'},${picked?.rank ?? ''},${pct(b?.oiShareOfMax)},${pct(b?.oiConcentration)},${pct(b?.oiChangeNormalized)},${pct(b?.positiveOiAddition)},${pct(b?.optionVolume)},${pct(b?.proximity)},${pct(b?.persistenceScore)},${pct(b?.heuristicScore)},${(c.score * 100).toFixed(1)},${picked ? 'YES' : 'no'},"${c.source}"`;
      }),
  ];
  return { text: lines.join('\n'), csv: csvRows.join('\n') };
}
