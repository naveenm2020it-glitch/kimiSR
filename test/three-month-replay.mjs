import { appendFile, writeFile } from 'node:fs/promises';
import { parseBhavcopy } from '../src/lib/bhavcopy';
import { runBacktest } from '../src/lib/backtest';
import { buildSnapshot, classifyCandidateOutcome, selectPublishedLevels } from '../src/lib/levels';
import { buildPersistentCandidates } from '../src/lib/persistent-oi';
import { recentWeekdays } from '../src/lib/nse';

const END_DATE = '2026-12-08';
const SESSION_WINDOW = 65;
const RELAY_BASE = (process.env.NSE_RELAY_URL || 'https://kimi-sr-nse-relay.onrender.com').replace(/\/+$/, '');
const cache = new Map();
const localStore = new Map();
globalThis.localStorage = {
  getItem: (key) => localStore.has(key) ? localStore.get(key) : null,
  setItem: (key, value) => localStore.set(key, String(value)),
  removeItem: (key) => localStore.delete(key),
};

async function getOfficialSession(dateISO) {
  if (cache.has(dateISO)) return cache.get(dateISO);
  let lastError = 'No response';
  for (let attempt = 1; attempt <= 3; attempt++) {
    try {
      const response = await fetch(RELAY_BASE + '/api/nse/bhavcopy?date=' + encodeURIComponent(dateISO), {
        cache: 'no-store',
        signal: AbortSignal.timeout(180000),
      });
      if (!response.ok) {
        const detail = (await response.text()).slice(0, 500);
        if (response.status === 404 || response.status === 410) throw new Error('Official NSE archive missing for ' + dateISO + ': HTTP ' + response.status + ' ' + detail);
        throw new Error('NSE relay returned HTTP ' + response.status + ' for ' + dateISO + ': ' + detail);
      }
      const bytes = await response.arrayBuffer();
      const head = new Uint8Array(bytes, 0, Math.min(bytes.byteLength, 4));
      if (bytes.byteLength < 512 || head[0] !== 0x50 || head[1] !== 0x4b) throw new Error('Relay response is not a valid NSE ZIP for ' + dateISO);
      const parsed = await parseBhavcopy(bytes, 'NSE-UDiFF-' + dateISO + '.zip', dateISO);
      if (parsed.day.tradeDate !== dateISO || parsed.rowCount < 1) throw new Error('Parsed NSE session/date mismatch for ' + dateISO);
      cache.set(dateISO, parsed.day);
      process.stdout.write('NSE session loaded ' + dateISO + ' · ' + parsed.rowCount + ' contracts\n');
      return parsed.day;
    } catch (error) {
      lastError = error instanceof Error ? error.message : String(error);
      if (attempt < 3) await new Promise((resolve) => setTimeout(resolve, attempt * 1500));
    }
  }
  throw new Error('Could not load required official NSE session ' + dateISO + ' after three attempts. ' + lastError);
}

async function main() {
  const expectedDates = recentWeekdays(END_DATE, SESSION_WINDOW);
  if (expectedDates.length !== SESSION_WINDOW || expectedDates[0] !== END_DATE) throw new Error('NSE calendar did not produce the required 65-session replay window.');
  process.stdout.write('Starting official NSE three-month replay: ' + expectedDates[expectedDates.length - 1] + ' through ' + END_DATE + ' (' + SESSION_WINDOW + ' sessions).\n');
  const result = await runBacktest('NIFTY', END_DATE, SESSION_WINDOW, getOfficialSession, (progress) => {
    process.stdout.write(progress.phase + ' ' + progress.done + '/' + progress.total + ' · ' + progress.message + '\n');
  });
  const ranks = result.rankStats;
  const orderedDays = expectedDates.map((date) => cache.get(date));
  const analysisIndex = expectedDates.indexOf('2026-12-07');
  if (analysisIndex < 1 || analysisIndex + 9 >= orderedDays.length) throw new Error('Could not assemble the 10-session forecast window and 2026-12-08 outcome.');
  const analysisDay = orderedDays[analysisIndex];
  const analysisPrevDay = orderedDays[analysisIndex + 1];
  const outcomeDay = orderedDays[analysisIndex - 1];
  const historyDays = orderedDays.slice(analysisIndex, analysisIndex + 10).sort((a, b) => a.tradeDate.localeCompare(b.tradeDate));
  const forecastSnapshot = buildSnapshot(analysisDay, analysisPrevDay, outcomeDay, 'NIFTY', null);
  if (!forecastSnapshot?.nextFut) throw new Error('Could not build the 2026-12-08 NIFTY forecast snapshot.');
  const forecastCandidates = buildPersistentCandidates(historyDays, forecastSnapshot);
  const forecastPublication = selectPublishedLevels(forecastSnapshot, forecastCandidates);
  const forecastForRank = (candidate) => ({
    rank: candidate.rank, side: candidate.side === 'S' ? 'Support' : 'Resistance',
    level: candidate.level, score: Number(candidate.score.toFixed(4)), source: candidate.source,
    evidence: candidate.history, outcome: classifyCandidateOutcome(candidate, forecastSnapshot.nextFut),
  });
  const targetForecast = {
    analysisDate: '2026-12-07', outcomeDate: '2026-12-08',
    analysisClose: forecastSnapshot.close,
    alignedOutcomeOHLC: {
      open: forecastSnapshot.nextFut.open, high: forecastSnapshot.nextFut.high,
      low: forecastSnapshot.nextFut.low, close: forecastSnapshot.nextFut.close,
    },
    selected: forecastPublication.selected.map(forecastForRank),
    nearest: forecastPublication.nearest.map(forecastForRank),
    eligibleCounts: {
      support: forecastPublication.eligible.filter((candidate) => candidate.side === 'S').length,
      resistance: forecastPublication.eligible.filter((candidate) => candidate.side === 'R').length,
    },
  };
  if (!ranks || ranks.length !== 4) throw new Error('Backtest did not return independent S1/S2/R1/R2 statistics.');
  const exclusionCounts = new Map();
  for (const item of result.excludedSessions) {
    const reason = item.reason.split(':')[0].trim();
    exclusionCounts.set(reason, (exclusionCounts.get(reason) || 0) + 1);
  }
  const excludedSummary = [...exclusionCounts.entries()].sort((a, b) => b[1] - a[1])
    .map(([reason, count]) => ({ reason, count }));
  const sum = (key) => ranks.reduce((total, rank) => total + (rank[key] || 0), 0);
  const pairedSessions = sum('pairedMainTouched');
  const pairedNewHolds = sum('pairedSelectedHoldProxyMain');
  const pairedMainHolds = sum('pairedMainHoldProxy');
  const pairedNewRate = pairedSessions ? pairedNewHolds / pairedSessions : null;
  const pairedMainRate = pairedSessions ? pairedMainHolds / pairedSessions : null;
  const pairedNearestHolds = sum('pairedNearestHoldProxy');
  const pairedNearestRate = pairedSessions ? pairedNearestHolds / pairedSessions : null;
  const pairedDelta = pairedNewRate === null || pairedMainRate === null ? null : pairedNewRate - pairedMainRate;
  const pairedDeltaNearest = pairedNewRate === null || pairedNearestRate === null ? null : pairedNewRate - pairedNearestRate;
  const newSelected = sum('selectedSessions');
  const newTouches = sum('touched');
  const mainSelected = sum('mainSelectedSessions');
  const mainTouches = sum('mainTouched');
  const newTouchRate = newSelected ? newTouches / newSelected : null;
  const mainTouchRate = mainSelected ? mainTouches / mainSelected : null;
  const rankResults = ranks.map((rank) => ({
    rank: rank.rank,
    sessions: rank.selectedSessions,
    touched: rank.touched,
    touchRate: rank.selectedSessions ? rank.touched / rank.selectedSessions : null,
    holdRateWhenTouched: rank.touchHoldRate,
    nearestTouched: rank.nearestTouched,
    nearestTouchRate: rank.selectedSessions ? rank.nearestTouched / rank.selectedSessions : null,
    nearestHoldRateWhenTouched: rank.nearestTouchHoldRate,
    pairedNearestTouched: rank.pairedTouched,
    pairedDeltaNearestHoldRate: rank.pairedDeltaTouchHoldRate,
    oldMainSessions: rank.mainSelectedSessions,
    oldMainTouched: rank.mainTouched,
    oldMainTouchRate: rank.mainSelectedSessions ? rank.mainTouched / rank.mainSelectedSessions : null,
    oldMainHoldRateWhenTouched: rank.mainTouchHoldRate,
    pairedSessions: rank.pairedMainTouched,
    pairedDeltaHoldRate: rank.pairedDeltaMainTouchHoldRate,
    noTouch: rank.noTouch,
    gapThrough: rank.gapThrough,
    ambiguous: rank.ambiguous,
    invalid: rank.invalid,
  }));
  const report = {
    method: '10-session persistent OI / premium / price evidence',
    baseline: 'Frozen Main branch candidate generator and score selector, both evaluated with identical next-session OHLC outcome labels',
    symbol: 'NIFTY',
    endDate: END_DATE,
    windowSessions: SESSION_WINDOW,
    firstSession: expectedDates[expectedDates.length - 1],
    lastSession: END_DATE,
    downloadedSessions: cache.size,
    eligibleSessions: result.eligibleSessions,
    excludedSessions: result.excludedSessions,
    excludedReasonCounts: excludedSummary,
    newTouchRate,
    oldMainTouchRate: mainTouchRate,
    pairedTouchedRankObservations: pairedSessions,
    pairedNewHoldRate: pairedNewRate,
    pairedMainHoldRate: pairedMainRate,
    pairedHoldRateDelta: pairedDelta,
    pairedNearestHoldRate: pairedNearestRate,
    pairedHoldRateDeltaVsNearest: pairedDeltaNearest,
    ranks: rankResults,
    candidateMlNote: result.modelEvaluationNote,
    targetForecast,
  };
  await writeFile('three-month-replay.json', JSON.stringify(report, null, 2) + '\n');
  const summary = [
    '## KimiSR official NSE three-month replay',
    '',
    '### 8 Dec 2026 forecast from 7 Dec close',
    '- Analysis close: ' + targetForecast.analysisClose,
    '- Engine-aligned 8 Dec OHLC: ' + JSON.stringify(targetForecast.alignedOutcomeOHLC),
    '- Selected levels: ' + JSON.stringify(targetForecast.selected),
    '',
    '- Window: ' + report.firstSession + ' to ' + END_DATE + ' (' + cache.size + '/' + SESSION_WINDOW + ' sessions downloaded)',
    '- Eligible sessions: ' + result.eligibleSessions,
    '- Excluded sessions: ' + result.excludedSessions.length,
    '- Exclusion reasons: ' + excludedSummary.map((x) => x.reason + ' (' + x.count + ')').join('; '),
    '- New touch rate: ' + (newTouchRate === null ? 'n/a' : (newTouchRate * 100).toFixed(1) + '%'),
    '- Frozen Main touch rate: ' + (mainTouchRate === null ? 'n/a' : (mainTouchRate * 100).toFixed(1) + '%'),
    '- Paired hold proxy: new ' + (pairedNewRate === null ? 'n/a' : (pairedNewRate * 100).toFixed(1) + '%') + ' vs Main ' + (pairedMainRate === null ? 'n/a' : (pairedMainRate * 100).toFixed(1) + '%'),
    '- Paired hold-rate delta vs Main: ' + (pairedDelta === null ? 'n/a' : (pairedDelta > 0 ? '+' : '') + (pairedDelta * 100).toFixed(1) + ' percentage points'),
    '- Paired hold-rate delta vs nearest candidate: ' + (pairedDeltaNearest === null ? 'n/a' : (pairedDeltaNearest > 0 ? '+' : '') + (pairedDeltaNearest * 100).toFixed(1) + ' percentage points'),
    '',
    '| Rank | New touch | Main touch | Nearest touch | New hold | Main hold | Nearest hold | Δ vs Main | Δ vs nearest |',
    '|---|---:|---:|---:|---:|---:|---:|---:|---:|',
    ...rankResults.map((r) => '| ' + r.rank + ' | ' + (r.touchRate === null ? 'n/a' : (r.touchRate * 100).toFixed(1) + '%') + ' | ' + (r.oldMainTouchRate === null ? 'n/a' : (r.oldMainTouchRate * 100).toFixed(1) + '%') + ' | ' + (r.nearestTouchRate === null ? 'n/a' : (r.nearestTouchRate * 100).toFixed(1) + '%') + ' | ' + (r.holdRateWhenTouched === null ? 'n/a' : (r.holdRateWhenTouched * 100).toFixed(1) + '%') + ' | ' + (r.oldMainHoldRateWhenTouched === null ? 'n/a' : (r.oldMainHoldRateWhenTouched * 100).toFixed(1) + '%') + ' | ' + (r.nearestHoldRateWhenTouched === null ? 'n/a' : (r.nearestHoldRateWhenTouched * 100).toFixed(1) + '%') + ' | ' + (r.pairedDeltaHoldRate === null ? 'n/a' : (r.pairedDeltaHoldRate * 100).toFixed(1) + 'pp') + ' | ' + (r.pairedDeltaNearestHoldRate === null ? 'n/a' : (r.pairedDeltaNearestHoldRate * 100).toFixed(1) + 'pp') + ' |'),
    '',
    'Daily OHLC hold is a proxy, not proof of intraday rejection or seller identity.'
  ].join('\n') + '\n';
  if (process.env.GITHUB_STEP_SUMMARY) await appendFile(process.env.GITHUB_STEP_SUMMARY, summary);
  process.stdout.write(summary);
  process.stdout.write('Exclusion detail: ' + JSON.stringify(excludedSummary) + '\\n');
  if (cache.size !== SESSION_WINDOW) throw new Error('Three-month replay did not download every required official session.');
  if (pairedSessions < 20) process.stdout.write('WARNING: fewer than 20 paired touch observations; predictive comparison is underpowered.\n');
  if (pairedDelta !== null && pairedDelta <= 0) process.stdout.write('ACCURACY GATE: not improved over frozen Main on paired hold proxy. Do not promote this algorithm.\n');
  else if (pairedDelta !== null) process.stdout.write('ACCURACY GATE: positive paired hold-proxy delta observed versus frozen Main; validate the independent holdout and touch coverage before promotion.\n');
}

main().catch((error) => {
  process.stderr.write('THREE-MONTH REPLAY FAILED: ' + (error instanceof Error ? error.stack || error.message : String(error)) + '\n');
  process.exitCode = 1;
});
