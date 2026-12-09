// High-level orchestration: fetch (cache-first) -> parse -> snapshot ->
// candidates -> model scoring -> final levels -> persisted report.

import type { Candidate, ContractDeltaRow, DayData, LevelReport, ScoredLevel, StoredFile, StoredReport, StrikeData } from '@/types';
import { parseBhavcopy } from './bhavcopy';
import { parseContractDelta } from './contractDelta';
import { buildSnapshot, generateCandidates, selectNearestCandidates, selectPublishedLevels, underlyingPriceCoverage } from './levels';
import { contractDeltaFileName, fetchOfficialBhavcopy, fetchOfficialContractDelta, fetchOfficialLatestContractDelta, foBhavcopyUrls, isNseFoCalendarCovered, isNseFoTradingSessionDate, nextWeekday, reportFileName, type FetchOutcome } from './nse';
import {
  deleteDownloadedFile, deleteGeneratedReport, findFileByDate, getFileBlob, listDownloadedFiles, saveDownloadedFile, saveGeneratedReport,
} from './storage';

export interface FetchDayResult {
  day: DayData;
  fromCache: boolean;
  proxy: string;
  deltaAvailable?: boolean;
  deltaStatus?: string;
}

/** Cache-first NSE Clearing delta loader. A missing report safely leaves the old resistance score active. */
async function loadContractDelta(dateISO: string): Promise<{ rows: ContractDeltaRow[] | null; status: string }> {
  const cached = await findFileByDate(dateISO, 'contract-delta');
  if (cached) {
    const blob = await getFileBlob(cached.id);
    if (blob) {
      try {
        const parsed = parseContractDelta(await blob.text(), cached.name, dateISO);
        return { rows: parsed.rows, status: 'NSE EOD Contract Delta loaded from local storage' };
      } catch {
        try { await deleteDownloadedFile(cached.id); } catch { /* a fresh archive can still be downloaded */ }
      }
    }
  }

  const fileName = contractDeltaFileName(dateISO);
  const attempt = await fetchOfficialContractDelta(dateISO, (text) => {
    parseContractDelta(text, fileName, dateISO);
  });
  if (!attempt.ok || !attempt.text) {
    return { rows: null, status: 'Contract Delta unavailable; original R1/R2 scoring used. ' + (attempt.error || 'No valid NSE CSV received.') };
  }
  const parsed = parseContractDelta(attempt.text, fileName, dateISO);
  const bytes = new TextEncoder().encode(attempt.text);
  const meta: StoredFile = {
    id: `delta-${dateISO}`,
    name: fileName,
    dateISO,
    kind: 'contract-delta',
    size: bytes.byteLength,
    savedAt: Date.now(),
    url: 'https://www.nseindia.com/all-reports-derivatives',
  };
  try {
    await saveDownloadedFile(meta, new Blob([bytes], { type: 'text/csv' }));
    return { rows: parsed.rows, status: 'NSE EOD Contract Delta downloaded and stored locally via ' + attempt.usedProxy };
  } catch (error) {
    return { rows: parsed.rows, status: 'NSE EOD Contract Delta downloaded and used; local browser storage failed (' + (error instanceof Error ? error.message : String(error)) + ')' };
  }
}

/** Use the newest valid locally saved official Delta first; only call the relay when none is available. */
export async function fetchLatestSellerContractDelta(notAfterISO: string): Promise<{ tradeDate: string; rows: ContractDeltaRow[]; status: string }> {
  const localFiles = (await listDownloadedFiles())
    .filter((file) => file.kind === 'contract-delta' && file.dateISO === notAfterISO)
    .sort((a, b) => b.dateISO.localeCompare(a.dateISO));
  for (const file of localFiles) {
    const blob = await getFileBlob(file.id);
    if (!blob) continue;
    try {
      const parsed = parseContractDelta(await blob.text(), file.name, file.dateISO);
      return {
        tradeDate: file.dateISO,
        rows: parsed.rows,
        status: 'Mandatory NSE Contract Delta loaded from local storage: ' + file.name + ' (' + file.dateISO + ')',
      };
    } catch {
      // Ignore invalid local copies and continue to the next eligible official report.
    }
  }
  const attempt = await fetchOfficialLatestContractDelta(notAfterISO, (text, tradeDate) => {
    parseContractDelta(text, contractDeltaFileName(tradeDate), tradeDate);
  });
  if (!attempt.ok || !attempt.text || !attempt.tradeDate) {
    throw new Error('Latest NSE Contract Delta report is mandatory. ' + (attempt.error || 'No valid official report was returned.'));
  }
  const parsed = parseContractDelta(attempt.text, contractDeltaFileName(attempt.tradeDate), attempt.tradeDate);
  const bytes = new TextEncoder().encode(attempt.text);
  const meta: StoredFile = {
    id: 'delta-' + attempt.tradeDate,
    name: contractDeltaFileName(attempt.tradeDate),
    dateISO: attempt.tradeDate,
    kind: 'contract-delta',
    size: bytes.byteLength,
    savedAt: Date.now(),
    url: 'https://www.nseindia.com/all-reports-derivatives',
  };
  let storageNote = 'downloaded and validated';
  try {
    await saveDownloadedFile(meta, new Blob([bytes], { type: 'text/csv' }));
  } catch (error) {
    storageNote += '; local browser storage unavailable (' + (error instanceof Error ? error.message : String(error)) + ')';
  }
  return {
    tradeDate: attempt.tradeDate,
    rows: parsed.rows,
    status: 'Mandatory NSE Contract Delta ' + storageNote + ': ' + meta.name + ' (' + attempt.tradeDate + ')',
  };
}

/** Cache-first day fetcher: local store -> NSE relay -> bounded browser fallbacks. */
export async function fetchDay(dateISO: string, includeContractDelta = false): Promise<FetchDayResult> {
  if (!isNseFoCalendarCovered(dateISO)) throw new Error(`The official NSE F&O holiday calendar for ${dateISO.slice(0, 4)} is not included yet. Update the calendar before downloading or analysing this date.`);
  if (!isNseFoTradingSessionDate(dateISO)) throw new Error(`${dateISO} is not a scheduled NSE F&O trading session in the 2026 calendar.`);
  const cached = await findFileByDate(dateISO, 'bhavcopy');
  if (cached) {
    const blob = await getFileBlob(cached.id);
    if (blob) {
      try {
        const { day } = await parseBhavcopy(await blob.arrayBuffer(), cached.name, dateISO);
        if (!includeContractDelta) return { day, fromCache: true, proxy: 'local storage' };
        const delta = await loadContractDelta(dateISO);
        return { day: delta.rows ? { ...day, contractDeltas: delta.rows } : day, fromCache: true, proxy: 'local storage', deltaAvailable: delta.rows !== null, deltaStatus: delta.status };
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
  if (!includeContractDelta) return { day, fromCache: false, proxy: outcome.usedProxy };
  const delta = await loadContractDelta(dateISO);
  return { day: delta.rows ? { ...day, contractDeltas: delta.rows } : day, fromCache: false, proxy: outcome.usedProxy, deltaAvailable: delta.rows !== null, deltaStatus: delta.status };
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

function reasonFor(cand: Candidate, score: number, snap?: ReturnType<typeof buildSnapshot>): string[] {
  const reasons: string[] = [`Source pattern: ${cand.source}`];
  if (score >= 0.62) reasons.push('Higher relative ranking score; this is not a calibrated probability');
  else if (score >= 0.5) reasons.push('Mid-range relative ranking score; this is not a calibrated probability');
  else reasons.push('Lower relative ranking score — treat as a weaker candidate');
  if (cand.source.includes('OI wall')) reasons.push('Large outstanding open interest is concentrated at this strike');
  if (cand.source.includes('OI addition')) reasons.push('Open interest increased; bhavcopy does not identify whether buyers or sellers initiated the positions');
  if (cand.source.includes('volume hotspot')) reasons.push('High traded option volume on this side occurred at this strike');
  if (cand.source.includes('underlying-equivalent')) reasons.push('Futures daily OHLC shifted into the underlying price scale using the session closing basis; this is an approximation, not official index OHLC');
  if (cand.side === 'R' && snap?.deltaCoverage?.complete) {
    const row = snap.strikes.find((strike) => strike.strike === cand.level);
    if (row && typeof row.ceDeltaFactor === 'number' && typeof row.ceDeltaOi === 'number') {
      reasons.push(`NSE Clearing EOD Contract Delta: CE delta factor ${row.ceDeltaFactor.toFixed(4)}; futures-equivalent OI ${Math.round(row.ceDeltaOi).toLocaleString('en-IN')} (15% secondary resistance-ranking blend)`);
    }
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
  const main = await fetchDay(tradeDateISO, true);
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

  // keep candidates near the previous close (requirement), relax if needed
  const cands = selectNearestCandidates(snap, generateCandidates(snap).filter(
    (c) => Math.abs(c.level - snap.close) / snap.close < 0.02,
  ));
  if (cands.filter((c) => c.side === 'S').length < 2 || cands.filter((c) => c.side === 'R').length < 2) throw new Error('Not enough distinct support and resistance candidates within 2% of the close for this expiry. Try a different expiry or trading date.');

  // Candidate-level proxy-label accuracy does not validate the published S1/S2/R1/R2 ranks.
  // Keep ML out of production scoring until selected-rank validation is implemented and passes.
  const selection = selectPublishedLevels(snap, cands);
  const scored: ScoredLevel[] = selection.scored.map((candidate) => ({
    ...candidate,
    reasons: reasonFor(candidate, candidate.score, snap),
  }));
  const selected = selection.selected.map((candidate) => ({
    ...candidate,
    reasons: reasonFor(candidate, candidate.score, snap),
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
    modelName: snap.deltaCoverage?.complete
      ? 'Heuristic ranking (NSE EOD Contract Delta blended into R1/R2 only; S1/S2 unchanged; ML disabled)'
      : 'Heuristic ranking (NSE Contract Delta unavailable/incomplete; original R1/R2 fallback; ML disabled)',
    modelTestAccuracy: null,
    snapshotNote: `Levels estimated for the next known F&O session (${nextWeekday(tradeDateISO)}); the built-in holiday/special-session calendar covers 2026 only. Derived from ${symbol} ${tradeDateISO} data (${snap.strikes.length} option strikes at ${snap.expiry} expiry). Reference is the UDiFF underlying close: ${snap.close.toFixed(2)}. ${snap.deltaCoverage?.complete ? `NSE Clearing EOD Contract Delta loaded (${snap.deltaCoverage.matched}/${snap.deltaCoverage.eligible} active CE strikes matched); a 15% delta-equivalent OI component affects R1/R2 ranking only. S1/S2 remain unchanged.` : 'NSE Clearing EOD Contract Delta was unavailable or below 95% strike coverage; original R1/R2 scoring was retained.'} Futures OHLC is shifted by the same-session closing basis to approximate the underlying's daily range; this is not official index OHLC.${snap.prevFut ? '' : ' Previous-session same-expiry futures OHLC was unavailable, so previous-day range candidates were omitted.'}` ,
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
    '  Method: selected-expiry OI walls/additions and side-specific option volume.',
    '  R1/R2 optionally use a 15% NSE EOD Contract Delta-equivalent OI blend',
    '  when at least 95% of active CE strikes match; S1/S2 use unchanged PE logic.',
    '  Futures OHLC is shifted to the underlying scale using closing basis.',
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
