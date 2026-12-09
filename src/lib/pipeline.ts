// High-level orchestration: fetch (cache-first) -> parse -> snapshot ->
// candidates -> model scoring -> final levels -> persisted report.

import type { Candidate, DayData, LevelReport, ScoredLevel, StoredFile, StoredReport, StrikeData } from '@/types';
import { parseBhavcopy } from './bhavcopy';
import { buildSnapshot, selectPublishedLevels, underlyingPriceCoverage } from './levels';
import { buildPersistentCandidates } from './persistent-oi';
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
  if (!isNseFoTradingSessionDate(dateISO)) throw new Error(`${dateISO} is not a scheduled NSE F&O trading session in the 2026 calendar.`);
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
      `The date passed the app's 2026 F&O calendar check. ` +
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
  if (!isNseFoTradingSessionDate(dateISO)) throw new Error(`${dateISO} is not a scheduled NSE F&O trading session in the 2026 calendar.`);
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

/** Fetch ten consecutive official sessions and never backfill gaps with older data. */
async function fetchRecentTradingDays(dateISO: string, count = 10): Promise<FetchDayResult[]> {
  const dates = recentWeekdays(dateISO, count).reverse();
  const results: FetchDayResult[] = [];
  for (const date of dates) {
    try { results.push(await fetchDay(date)); }
    catch (error) {
      throw new Error('Required NSE F&O history session ' + date + ' could not be loaded. ' +
        (error instanceof Error ? error.message : String(error)) +
        ' Import that official NSE ZIP/CSV and retry; the app will not substitute older or partial data.');
    }
  }
  return results;
}

function reasonFor(cand: Candidate, score: number): string[] {
  const reasons: string[] = [`Source pattern: ${cand.source}`];
  if (score >= 0.62) reasons.push('Higher relative ranking score; this is not a calibrated probability');
  else if (score >= 0.5) reasons.push('Mid-range relative ranking score; this is not a calibrated probability');
  else reasons.push('Lower relative ranking score — treat as a weaker candidate');
  if (cand.source.includes('OI wall')) reasons.push('Large outstanding open interest is concentrated at this strike');
  if (cand.source.includes('OI addition')) reasons.push('Open interest increased; bhavcopy does not identify whether buyers or sellers initiated the positions');
  if (cand.source.includes('volume hotspot')) reasons.push('High traded option volume on this side occurred at this strike');
  if (cand.source.includes('underlying-equivalent')) reasons.push('Futures daily OHLC shifted into the underlying price scale using the session closing basis; this is an approximation, not official index OHLC');
  if (cand.history) {
    if (cand.history.optionSessions) reasons.push('5-session same-expiry OI persistence: ' + Math.round(cand.history.oiPersistence * 100) + '%; normalized OI strength ' + Math.round(cand.history.averageOiStrength * 100) + '%.');
    if (cand.history.premiumObservations) reasons.push('OI addition plus falling option premium with favorable underlying movement: ' + Math.round(cand.history.writerCompatibleRate * 100) + '% of ' + cand.history.premiumObservations + ' observations; this does not prove seller identity.');
    if (cand.history.priceTouches) reasons.push('Historical daily-range interactions: ' + cand.history.priceTouches + ' touches, ' + cand.history.priceHoldSessions + ' close-side holds, ' + cand.history.priceBreakSessions + ' breaks and ' + cand.history.priceGapThrough + ' gap-throughs.');
  }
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
  isCurrent: () => boolean = () => true,
): Promise<AnalysisOutcome> {
  const historyResults = await fetchRecentTradingDays(tradeDateISO, 10);
  const historyDays = historyResults.map((result) => result.day);
  const main = historyResults[historyResults.length - 1];
  const prevDay = historyDays[historyDays.length - 2] ?? null;
  if (!prevDay) throw new Error('The previous trading session data could not be loaded. Analysis was stopped rather than using incomplete day-to-day features. Retry when NSE data access is available.');
  const mainCoverage = underlyingPriceCoverage(main.day, symbol);
  if (mainCoverage.total && mainCoverage.missing) {
    throw new Error(`Incomplete UDiFF underlying close coverage for ${symbol} on ${tradeDateISO}: ${mainCoverage.valid} of ${mainCoverage.total} option rows are valid. The app will not calculate the spot reference from a partial chain.`);
  }
  for (const historyDay of historyDays) {
    const coverage = underlyingPriceCoverage(historyDay, symbol);
    if (coverage.total && coverage.missing) {
      throw new Error('Incomplete UDiFF underlying close coverage for ' + symbol + ' on history session ' + historyDay.tradeDate +
        ': ' + coverage.valid + ' of ' + coverage.total + ' option rows are valid. Persistent evidence will not use partial chains.');
    }
  }
  const snap = buildSnapshot(main.day, prevDay, null, symbol, expiryOverride);
  if (!snap) {
    const hasOptions = main.day.contracts.some((c) => c.symbol === symbol && (c.type === 'CE' || c.type === 'PE'));
    const hasUnderlying = main.day.contracts.some((c) => c.symbol === symbol && (c.type === 'CE' || c.type === 'PE') && typeof c.underlying === 'number' && Number.isFinite(c.underlying) && c.underlying > 0);
    if (hasOptions && !hasUnderlying) throw new Error('This bhavcopy does not contain a valid UDiFF underlying close (UndrlygPric). The app will not compare index option strikes with unadjusted futures prices.');
    throw new Error(`No usable F&O data for ${symbol} on ${tradeDateISO}. Try another date or instrument.`);
  }
  if (snap.prevClose <= 0) throw new Error('The previous trading session has no valid UDiFF underlying close. Analysis was stopped rather than substituting zero for missing data.');

  const cands = buildPersistentCandidates(historyDays, snap);
  if (cands.filter((c) => c.side === 'S').length < 2 || cands.filter((c) => c.side === 'R').length < 2) {
    throw new Error('Not enough 10-session persistent OI / premium / price-confirmed levels on both sides. Weak levels are not fabricated.');
  }

  const storedModel = loadStoredModel(symbol, tradeDateISO);
  // Candidate-level proxy-label accuracy does not validate the published S1/S2/R1/R2 ranks.
  // Keep ML out of production scoring until selected-rank validation is implemented and passes.
  const selection = selectPublishedLevels(snap, cands);
  const scored: ScoredLevel[] = selection.scored.map((candidate) => ({
    ...candidate,
    reasons: reasonFor(candidate, candidate.score),
  }));
  const selected = selection.selected.map((candidate) => ({
    ...candidate,
    reasons: reasonFor(candidate, candidate.score),
  }));
  const supports = selected.filter((candidate) => candidate.side === 'S');
  const resistances = selected.filter((candidate) => candidate.side === 'R');
  if (supports.length < 2 || resistances.length < 2) {
    const diagnostic = (side: 'S' | 'R') => {
      const scoredSide = selection.scored.filter((candidate) => candidate.side === side);
      const eligibleSide = selection.eligible.filter((candidate) => candidate.side === side);
      const detail = scoredSide.slice().sort((a, b) => b.score - a.score).slice(0, 4).map((candidate) => {
        const h = candidate.history;
        return candidate.level.toFixed(0) + '(opt=' + (h?.optionSessions ?? 0) +
          ',oi=' + (h ? Math.round(h.oiPersistence * 100) : 0) +
          ',writer=' + (h ? Math.round(h.writerCompatibleRate * 100) : 0) +
          ',touch=' + (h?.priceTouches ?? 0) +
          ',hold=' + (h ? Math.round(h.priceHoldRate * 100) : 0) + ')';
      }).join(',');
      return side + ' eligible=' + eligibleSide.length + '/' + scoredSide.length +
        ' selected=' + selection.selected.filter((candidate) => candidate.side === side).length +
        ' top=' + (detail || 'none');
    };
    throw new Error('Could not find two distinct levels on each side of the close after evidence validation. ' +
      diagnostic('S') + '; ' + diagnostic('R') + '.');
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
    modelName: storedModel?.hasEdge ? 'Heuristic ranking (ML disabled pending selected-rank validation)' : storedModel ? 'Heuristic ranking (ML disabled; candidate-level scores are informational only)' : 'Heuristic ranking (no recent trained ML model)',
    modelTestAccuracy: null,
    snapshotNote: `Levels estimated for the next known F&O session (${nextWeekday(tradeDateISO)}); the built-in holiday/special-session calendar covers 2026 only. Derived from ${symbol} ${tradeDateISO} and the preceding 9 verified NSE sessions (${snap.strikes.length} option strikes at ${snap.expiry} expiry); CE and PE evidence remain separate. Reference is the UDiFF underlying close: ${snap.close.toFixed(2)}. Futures OHLC is shifted by the same-session closing basis to approximate the underlying's daily range; this is not official index OHLC.${snap.prevFut ? '' : ' Previous-session same-expiry futures OHLC was unavailable, so previous-day range candidates were omitted.'}` ,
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
    `  Expected next F&O session : ${report.forDate} (built-in holiday calendar covers 2026 only)`,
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
      .map(
        (c) =>
          `  ${c.level.toFixed(2).padStart(10)}  ${c.side === 'S' ? 'SUP' : 'RES'}  ${(c.score * 100).toFixed(0).padStart(3)}/100  ${c.source}`,
      ),
    '',
    bar,
    '  Method: 5-session same-expiry OI persistence plus 10-session price structure,',
    '  side-specific volume, historical price interaction and basis-adjusted futures OHLC.',
    '  OI and premium data do not identify the initiating seller or buyer.',
    '  Max pain is a neutral reference only, not directional S/R evidence. Basis-adjusted',
    '  futures OHLC is not official index OHLC. Daily proxy labels',
    '  cannot prove intraday rejection. Model scores',
    '  are relative ranking scores, not calibrated probabilities. Not advice.',
    bar,
    '',
  );
  const csvRows = [
    'level,side,rank,ranking_score_0_100,picked,source',
    ...all
      .slice()
      .sort((a, b) => b.level - a.level)
      .map((c) => {
        const picked = report.levels.find((p) => p.side === c.side && p.level === c.level);
        return `${c.level.toFixed(2)},${c.side === 'S' ? 'SUPPORT' : 'RESISTANCE'},${picked?.rank ?? ''},${(c.score * 100).toFixed(1)},${picked ? 'YES' : 'no'},"${c.source}"`;
      }),
  ];
  return { text: lines.join('\n'), csv: csvRows.join('\n') };
}
