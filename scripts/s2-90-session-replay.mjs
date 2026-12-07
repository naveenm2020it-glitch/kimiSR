#!/usr/bin/env node
/**
 * Replays the actual TypeScript S/R engine over the frozen official NSE backfill.
 * Labels use next-session official NIFTY index daily OHLC, not basis-shifted futures.
 * This is a daily-OHLC hold/break proxy, not intraday rejection or profitability.
 */
import fs from 'node:fs';
import path from 'node:path';
import os from 'node:os';
import { pathToFileURL } from 'node:url';
import { gunzipSync } from 'node:zlib';

const root = process.argv[2] ?? 's2_90d_out';
const outputDir = process.argv[3] ?? 's2_90d_replay';
const SYMBOL = 'NIFTY';

function parseCsv(text) {
  const rows = [];
  let row = [], field = '', quoted = false;
  for (let i = 0; i < text.length; i++) {
    const ch = text[i];
    if (quoted) {
      if (ch === '"' && text[i + 1] === '"') { field += '"'; i++; }
      else if (ch === '"') quoted = false;
      else field += ch;
    } else if (ch === '"' && field.length === 0) quoted = true;
    else if (ch === ',') { row.push(field); field = ''; }
    else if (ch === '\n') { row.push(field.replace(/\r$/, '')); if (row.some(v => v !== '')) rows.push(row); row = []; field = ''; }
    else field += ch;
  }
  if (quoted) throw new Error('Malformed CSV: unterminated quoted field');
  if (field.length || row.length) { row.push(field.replace(/\r$/, '')); if (row.some(v => v !== '')) rows.push(row); }
  if (!rows.length) throw new Error('CSV is empty');
  const headers = rows[0];
  if (new Set(headers).size !== headers.length) throw new Error('CSV has duplicate headers');
  return rows.slice(1).map((cells, i) => {
    if (cells.length !== headers.length) throw new Error('Malformed CSV row ' + (i + 2) + ': expected ' + headers.length + ' fields, got ' + cells.length);
    return Object.fromEntries(headers.map((key, j) => [key, cells[j]]));
  });
}
function readCsv(file) { return parseCsv(fs.readFileSync(file, 'utf8')); }
function readGzipCsv(file) { return parseCsv(gunzipSync(fs.readFileSync(file)).toString('utf8')); }
function n(value, field) {
  const result = Number(value);
  if (!Number.isFinite(result)) throw new Error('Invalid numeric field ' + field + ': ' + value);
  return result;
}
function csvEscape(value) {
  const text = value === null || value === undefined ? '' : String(value);
  return /[",\r\n]/.test(text) ? '"' + text.replace(/"/g, '""') + '"' : text;
}
function writeCsv(file, rows, fields) {
  fs.mkdirSync(path.dirname(file), { recursive: true });
  const lines = [fields.join(',')];
  for (const row of rows) lines.push(fields.map(field => csvEscape(row[field])).join(','));
  fs.writeFileSync(file, lines.join('\n') + '\n');
}
function mean(values) { return values.length ? values.reduce((a, b) => a + b, 0) / values.length : null; }

async function loadEngine() {
  const bundled = path.resolve(process.env.S2_ENGINE_BUNDLE || 's2-levels.bundle.mjs');
  if (fs.existsSync(bundled)) return import(pathToFileURL(bundled).href);
  const { build } = await import('esbuild');
  const temporary = path.join(os.tmpdir(), 'kimi-s2-levels-' + process.pid + '.mjs');
  await build({ entryPoints: ['src/lib/levels.ts'], bundle: true, platform: 'node', format: 'esm', outfile: temporary, sourcemap: false, logLevel: 'silent' });
  const module = await import(pathToFileURL(temporary).href);
  fs.rmSync(temporary, { force: true });
  return module;
}

function makeDays() {
  const options = readGzipCsv(path.join(root, 'option_rows.csv.gz'));
  const futures = readGzipCsv(path.join(root, 'futures_rows.csv.gz'));
  const dailyRows = readCsv(path.join(root, 'daily_summary.csv'));
  if (dailyRows.length !== 90) throw new Error('Expected 90 daily summaries; found ' + dailyRows.length);
  const daily = new Map(dailyRows.map(row => [row.trade_date, row]));
  const groups = new Map(dailyRows.map(row => [row.trade_date, []]));
  const add = (row, type) => {
    const target = groups.get(row.trade_date);
    if (!target) throw new Error('Contract date not in official daily calendar: ' + row.trade_date);
    target.push({
      symbol: SYMBOL, type, expiry: row.expiry,
      strike: type === 'FUT' ? 0 : n(row.strike, 'strike'),
      open: n(row.open, 'open'), high: n(row.high, 'high'), low: n(row.low, 'low'),
      close: n(row.close, 'close'), prevClose: n(row.prev_close, 'prev_close'),
      oi: n(row.oi_raw, 'oi_raw'), oiChg: n(type === 'FUT' ? row.change_oi_raw : row.change_oi_raw, 'change_oi_raw'),
      volume: n(row.volume_raw, 'volume_raw'), turnover: 0,
      underlying: n(row.underlying, 'underlying'),
    });
  };
  for (const row of options) {
    if (row.opt_type !== 'CE' && row.opt_type !== 'PE') throw new Error('Unexpected option side: ' + row.opt_type);
    add(row, row.opt_type);
  }
  for (const row of futures) add(row, 'FUT');
  const days = [...groups.entries()].sort((a, b) => a[0].localeCompare(b[0])).map(([date, contracts]) => ({
    tradeDate: date, sourceName: 'official-NSE-backfill', contracts,
  }));
  const ceCount = options.filter(row => row.opt_type === 'CE').length;
  const peCount = options.filter(row => row.opt_type === 'PE').length;
  if (!options.length || !futures.length || !ceCount || !peCount) throw new Error('Empty option/futures side in backfill');
  for (const day of days) {
    if (!day.contracts.some(row => row.type === 'CE') || !day.contracts.some(row => row.type === 'PE') || !day.contracts.some(row => row.type === 'FUT')) {
      throw new Error('A session lacks CE, PE or NIFTY futures: ' + day.tradeDate);
    }
  }
  return { days, daily, dataCounts: { sessions: days.length, optionRows: options.length, ceRows: ceCount, peRows: peCount, futuresRows: futures.length } };
}

function allStrikeCandidates(snap, side) {
  return snap.strikes
    .filter(strike => Math.abs(strike.strike - snap.close) / snap.close < 0.02 &&
      (side === 'S' ? strike.strike < snap.close * 0.999 && strike.peOi > 0 : strike.strike > snap.close * 1.001 && strike.ceOi > 0))
    .map(strike => ({ level: Math.round(strike.strike * 100) / 100, side, source: side === 'S' ? 'Nearest PE OI baseline' : 'Nearest CE OI baseline' }));
}
function dedupeCandidates(candidates) {
  const unique = new Map();
  for (const candidate of candidates) {
    const key = candidate.side + '|' + candidate.level.toFixed(2);
    if (!unique.has(key)) unique.set(key, candidate);
    else {
      const old = unique.get(key);
      old.source = old.source.includes(candidate.source) ? old.source : old.source + ' + ' + candidate.source;
    }
  }
  return [...unique.values()];
}
function selectBandNormalized(engine, snap, candidates) {
  const scored = candidates.map(candidate => {
    const features = engine.extractFeatures(candidate, snap, candidates);
    const local = snap.strikes.filter(strike =>
      Math.abs(strike.strike - snap.close) / snap.close < 0.02 &&
      (candidate.side === 'S' ? strike.strike < snap.close : strike.strike > snap.close));
    const oiAt = strike => candidate.side === 'S' ? strike.peOi : strike.ceOi;
    const changeAt = strike => candidate.side === 'S' ? strike.peOiChg : strike.ceOiChg;
    const volumeAt = strike => candidate.side === 'S' ? strike.peVol : strike.ceVol;
    const row = local.find(strike => strike.strike === candidate.level);
    const maxOi = Math.max(1, ...local.map(oiAt));
    const maxChange = Math.max(1, ...local.map(strike => Math.abs(changeAt(strike))));
    const totalOi = Math.max(1, local.reduce((sum, strike) => sum + oiAt(strike), 0));
    const totalVolume = Math.max(1, local.reduce((sum, strike) => sum + volumeAt(strike), 0));
    features[1] = row ? oiAt(row) / maxOi : 0;
    features[2] = row ? changeAt(row) / maxChange : 0;
    features[3] = row ? oiAt(row) / totalOi : 0;
    features[4] = row ? volumeAt(row) / totalVolume : 0;
    const breakdown = engine.scoreCandidateEvidence(features);
    return { ...candidate, score: breakdown.score, rank: 0, reasons: [] };
  });
  const minimumSeparation = snap.close * 0.0012;
  const pick = side => {
    const chosen = [];
    const ordered = scored.filter(item => item.side === side).sort((a, b) =>
      b.score - a.score ||
      Math.abs(a.level - snap.close) - Math.abs(b.level - snap.close) ||
      a.level - b.level || a.source.localeCompare(b.source));
    for (const candidate of ordered) {
      if (chosen.every(item => Math.abs(item.level - candidate.level) >= minimumSeparation)) chosen.push(candidate);
      if (chosen.length === 2) break;
    }
    return engine.rankCandidatesByProximity(chosen, snap.close);
  };
  return [...pick('S'), ...pick('R')];
}

function selectAtrNormalized(engine, snap, candidates, atr) {
  if (!Number.isFinite(atr) || atr <= 0 || !Number.isFinite(snap.close) || snap.close <= 0) {
    throw new Error('ATR-normalized scoring requires a positive finite signal-day ATR.');
  }
  const atrPercent = (atr / snap.close) * 100;
  const scored = candidates.map(candidate => {
    const features = engine.extractFeatures(candidate, snap, candidates);
    features[0] = (features[0] / atrPercent) * 1.5;
    const breakdown = engine.scoreCandidateEvidence(features);
    return { ...candidate, score: breakdown.score, rank: 0, reasons: [] };
  });
  const minimumSeparation = snap.close * 0.0012;
  const pick = side => {
    const chosen = [];
    const ordered = scored.filter(item => item.side === side).sort((a, b) =>
      b.score - a.score ||
      Math.abs(a.level - snap.close) - Math.abs(b.level - snap.close) ||
      a.level - b.level || a.source.localeCompare(b.source));
    for (const candidate of ordered) {
      if (chosen.every(item => Math.abs(item.level - candidate.level) >= minimumSeparation)) chosen.push(candidate);
      if (chosen.length === 2) break;
    }
    return engine.rankCandidatesByProximity(chosen, snap.close);
  };
  return [...pick('S'), ...pick('R')];
}

function makeVariants(engine, snap, atr) {
  const basePool = engine.selectCandidatesWithFallback(snap).candidates;
  const clusters = [
    ...engine.generateLocalOiClusterCandidates(snap, 'S', 2, 8),
    ...engine.generateLocalOiClusterCandidates(snap, 'R', 2, 8),
  ];
  const clusterAugmented = dedupeCandidates([...basePool, ...clusters]);
  const clusterOnly = dedupeCandidates(clusters);
  const nearest = dedupeCandidates([...allStrikeCandidates(snap, 'S'), ...allStrikeCandidates(snap, 'R')]);
  const variants = [
    { name: 'research_4factor_base', pool: basePool, band: false },
    { name: 'four_factor_band', pool: basePool, band: true },
    { name: 'cluster_augmented', pool: clusterAugmented, band: false },
    { name: 'cluster_augmented_band', pool: clusterAugmented, band: true },
    { name: 'cluster_only', pool: clusterOnly, band: false },
    { name: 'cluster_only_band', pool: clusterOnly, band: true },
    { name: 'four_factor_atr', pool: basePool, atr: true },
    { name: 'cluster_augmented_atr', pool: clusterAugmented, atr: true },
    { name: 'cluster_only_atr', pool: clusterOnly, atr: true },
    { name: 'nearest_all_strikes', pool: nearest, band: false, nearest: true },
  ];
  return variants.map(({ name, pool, band, atr: useAtr, nearest: isNearest }) => {
    if (!pool.length) return { name, scored: [], selected: [], error: 'empty candidate pool' };
    try {
      const result = engine.selectPublishedLevels(snap, pool);
      const selected = isNearest ? result.nearest : useAtr ? selectAtrNormalized(engine, snap, pool, atr) : band ? selectBandNormalized(engine, snap, pool) : result.selected;
      return { name, scored: result.scored, selected, error: null };
    } catch (error) {
      return { name, scored: [], selected: [], error: String(error?.message ?? error) };
    }
  });
}
function indexRange(row) {
  const open = n(row.idx_open, 'idx_open'), high = n(row.idx_high, 'idx_high');
  const low = n(row.idx_low, 'idx_low'), close = n(row.idx_close, 'idx_close');
  if (Math.min(open, high, low, close) <= 0 || high < low || open < low || open > high || close < low || close > high) {
    throw new Error('Invalid official NIFTY index OHLC for ' + row.trade_date);
  }
  return { open, high, low, close, prevClose: close, volume: 0, oi: 0, oiChg: 0 };
}
function atrAt(dailyRows, index, period = 14) {
  const start = Math.max(1, index - period + 1), ranges = [];
  for (let i = start; i <= index; i++) {
    const current = dailyRows[i], previous = dailyRows[i - 1];
    const high = n(current.idx_high, 'idx_high'), low = n(current.idx_low, 'idx_low');
    const priorClose = n(previous.idx_close, 'prior index close');
    ranges.push(Math.max(high - low, Math.abs(high - priorClose), Math.abs(low - priorClose)));
  }
  return mean(ranges);
}
function buildSignals(engine, days, daily) {
  const dailyRows = [...daily.values()].sort((a, b) => a.trade_date.localeCompare(b.trade_date));
  const signals = [], excluded = [];
  // Fourteen prior/including-signal true-range observations are required before any signal is evaluated.
  // Every strategy shares the same warm-up and the same signal dates.
  for (let index = 14; index < days.length - 1; index++) {
    const day = days[index], previous = days[index - 1], next = days[index + 1];
    const dailyNow = daily.get(day.tradeDate), dailyNext = daily.get(next.tradeDate);
    if (!dailyNow || !dailyNext) { excluded.push({ date: day.tradeDate, reason: 'missing official index daily row' }); continue; }
    try {
      const expiries = engine.allExpiries(day, SYMBOL, day.tradeDate);
      if (!expiries.length) throw new Error('no listed expiry');
      // Keep target-session data out of the feature snapshot; use it only below for outcome labels.
      const snapshot = engine.buildSnapshot(day, previous, null, SYMBOL, expiries[0]);
      if (!snapshot) throw new Error('research branch snapshot returned null');
      if (!Number.isFinite(snapshot.close) || snapshot.close <= 0 || snapshot.prevClose <= 0) throw new Error('invalid snapshot reference close');
      // ATR uses only information known by the signal close; never include the next-session range.
      const atr = atrAt(dailyRows, index);
      const variants = makeVariants(engine, snapshot, atr);
      const actualIndexOHLC = indexRange(dailyNext);
      for (const variant of variants) {
        for (const side of ['S', 'R']) for (const rank of [1, 2]) {
          const candidate = variant.selected.find(item => item.side === side && item.rank === rank);
          const rankName = side + rank;
          if (!candidate) {
            signals.push({ date: day.tradeDate, forDate: next.tradeDate, variant: variant.name, rank: rankName,
              outcome: 'INVALID_DATA', level: null, atr, adverseAtr: null, note: variant.error ?? 'rank not selected' });
            continue;
          }
          const outcome = engine.classifyCandidateOutcome(candidate, actualIndexOHLC);
          const adversePoints = side === 'S' ? Math.max(0, candidate.level - actualIndexOHLC.low) : Math.max(0, actualIndexOHLC.high - candidate.level);
          signals.push({ date: day.tradeDate, forDate: next.tradeDate, variant: variant.name, rank: rankName,
            outcome, level: candidate.level, atr, adverseAtr: Number.isFinite(atr) && atr > 0 ? adversePoints / atr : null, note: candidate.source });
        }
      }
    } catch (error) {
      excluded.push({ date: day.tradeDate, reason: String(error?.message ?? error) });
    }
  }
  return { signals, excluded };
}
function fmtPct(value) { return value === null ? 'n/a' : (value * 100).toFixed(1) + '%'; }
function meanOf(values) { return values.length ? values.reduce((a, b) => a + b, 0) / values.length : null; }
function wilson95(successes, total) {
  if (!total) return { lower: null, upper: null };
  const z = 1.96, p = successes / total, z2 = z * z;
  const denominator = 1 + z2 / total;
  const center = (p + z2 / (2 * total)) / denominator;
  const margin = z * Math.sqrt((p * (1 - p) / total) + (z2 / (4 * total * total))) / denominator;
  return { lower: Math.max(0, center - margin), upper: Math.min(1, center + margin) };
}
function pairedExactBinomialP(wins, losses) {
  const total = wins + losses;
  if (!total) return null;
  const tail = Math.min(wins, losses);
  let probability = Math.pow(0.5, total), cumulative = probability;
  for (let i = 0; i < tail; i++) {
    probability *= (total - i) / (i + 1);
    cumulative += probability;
  }
  return Math.min(1, 2 * cumulative);
}
function makeReport(dataCounts, signals, excluded, daily) {
  const uniqueDates = [...new Set(signals.filter(row => row.variant === 'research_4factor_base').map(row => row.date))].sort();
  if (!uniqueDates.length) throw new Error('No usable backtest signals');
  const splitIndex = Math.floor(uniqueDates.length * 0.60);
  const splitDate = uniqueDates[splitIndex] ?? uniqueDates[uniqueDates.length - 1];
  const metrics = [], ranks = ['S1', 'S2', 'R1', 'R2'];
  const methods = ['research_4factor_base', 'four_factor_band', 'cluster_augmented', 'cluster_augmented_band', 'cluster_only', 'cluster_only_band', 'four_factor_atr', 'cluster_augmented_atr', 'cluster_only_atr', 'nearest_all_strikes'];
  const sets = [
    ['all', row => true],
    ['discovery_first_60pct', row => row.date < splitDate],
    ['chronological_holdout_last_40pct', row => row.date >= splitDate],
  ];
  for (const [period, include] of sets) for (const method of methods) for (const rank of ranks) {
    const rows = signals.filter(row => row.variant === method && row.rank === rank && include(row));
    const count = name => rows.filter(row => row.outcome === name).length;
    const holds = count('TOUCH_CLOSE_HOLD_PROXY'), breaks = count('TOUCH_CLOSE_BREAK_PROXY');
    const noTouch = count('NO_TOUCH'), gapThrough = count('GAP_THROUGH');
    const ambiguous = count('AMBIGUOUS_CLOSE_AT_LEVEL'), invalid = count('INVALID_DATA');
    const decisive = holds + breaks, touched = decisive + ambiguous;
    const adverse = rows.filter(row => row.adverseAtr !== null && row.outcome.startsWith('TOUCH_')).map(row => row.adverseAtr);
    const holdInterval = wilson95(holds, decisive);
    metrics.push({
      period, method, rank, selectedSessions: rows.length, touched, holds, breaks, noTouch, gapThrough, ambiguous, invalid,
      touchRate: rows.length ? touched / rows.length : null,
      conditionalHoldRate: decisive ? holds / decisive : null,
      conditionalHoldRateLower95: holdInterval.lower,
      conditionalHoldRateUpper95: holdInterval.upper,
      averageAdverseAtrOnTouched: meanOf(adverse),
    });
  }
  const byKey = new Map(signals.map(row => [row.date + '|' + row.rank + '|' + row.variant, row]));
  const paired = [];
  for (const [period, include] of sets) for (const variant of ['four_factor_band','cluster_augmented','cluster_augmented_band','cluster_only','cluster_only_band','four_factor_atr','cluster_augmented_atr','cluster_only_atr','nearest_all_strikes']) for (const rank of ranks) {
    let comparable = 0, variantBetter = 0, baseBetter = 0, ties = 0;
    let bothTouched = 0, variantOnlyTouched = 0, baseOnlyTouched = 0;
    let variantOnlyHold = 0, baseOnlyHold = 0;
    for (const row of signals.filter(item => item.variant === variant && item.rank === rank && include(item))) {
      const baseline = byKey.get(row.date + '|' + rank + '|research_4factor_base');
      if (!baseline) continue;
      const touched = outcome => outcome === 'TOUCH_CLOSE_HOLD_PROXY' || outcome === 'TOUCH_CLOSE_BREAK_PROXY' || outcome === 'AMBIGUOUS_CLOSE_AT_LEVEL';
      const decisive = outcome => outcome === 'TOUCH_CLOSE_HOLD_PROXY' || outcome === 'TOUCH_CLOSE_BREAK_PROXY';
      const variantTouch = touched(row.outcome), baseTouch = touched(baseline.outcome);
      if (variantTouch && baseTouch) bothTouched++;
      else if (variantTouch) variantOnlyTouched++;
      else if (baseTouch) baseOnlyTouched++;
      if (row.outcome === 'TOUCH_CLOSE_HOLD_PROXY' && !baseTouch) variantOnlyHold++;
      if (baseline.outcome === 'TOUCH_CLOSE_HOLD_PROXY' && !variantTouch) baseOnlyHold++;
      if (!decisive(row.outcome) || !decisive(baseline.outcome)) continue;
      comparable++;
      if (row.outcome === baseline.outcome) ties++;
      else if (row.outcome === 'TOUCH_CLOSE_HOLD_PROXY') variantBetter++;
      else baseBetter++;
    }
    paired.push({
      period, variant, rank, pairedDecisiveTouches: comparable, variantBetter, baseBetter, ties,
      bothTouched, variantOnlyTouched, baseOnlyTouched, variantOnlyHold, baseOnlyHold,
      pairedWinShare: comparable ? variantBetter / comparable : null,
      exactBinomialP: pairedExactBinomialP(variantBetter, baseBetter),
    });
  }
  return {
    meta: {
      source: 'Official NSE UDiFF F&O bhavcopy + official NSE index close report',
      outcomeDefinition: 'Next-session official NIFTY index daily OHLC intersection and close-side proxy; it does not prove intraday rejection or price path.',
      dateRange: [uniqueDates[0], [...daily.keys()].sort().at(-1)],
      signalSessions: uniqueDates.length,
      chronologicalDiscoverySessions: splitIndex,
      chronologicalHoldoutSessions: uniqueDates.length - splitIndex,
      holdoutStartSignalDate: splitDate,
      warmupSessions: 14,
      selectionRules: 'This is NOT the deployed main-branch production scorer. It replays the validation branch four-factor heuristic (35% same-side OI concentration, 25% positive same-side OI change, 20% same-side option-volume share, 20% proximity), with local-first 2% candidate filtering, guarded same-side OI fallback, observed strike-grid spacing, and the Case 1 publication guard: after assigning S1/S2 and R1/R2 by proximity, a secondary rank is withheld when its score is below 50% of its primary rank. The research_4factor_base and cluster_augmented variants use the shared selector and therefore this guard; INVALID_DATA on S2/R2 indicates a deliberately unpublished secondary, not a missing source row. Band-normalized and ATR-normalized variants use separate experimental rankers and are not the exact live publication path. Research variants test radius=2 local OI clusters and alternative distance normalization. This report is not a validation of the main-branch production score.',
      baseline: 'Nearest two distinct same-side OI-positive strikes within the fixed 2% publication band.',
      exclusions: excluded,
      ...dataCounts,
    },
    metrics, pairedComparisons: paired, signals,
  };
}
function renderMarkdown(report) {
  const meta = report.meta;
  const lines = [
    '# S1/S2 90-session replay — official NSE data', '',
    '- Expected/accepted sessions: ' + meta.sessions + '/90',
    '- Official option rows: ' + meta.optionRows + ' (CE ' + meta.ceRows + ', PE ' + meta.peRows + '); futures rows ' + meta.futuresRows,
    '- Signal/next-session pairs: ' + meta.signalSessions + '; chronological holdout ' + meta.chronologicalHoldoutSessions + ' sessions beginning ' + meta.holdoutStartSignalDate,
    '- Outcome data: official NIFTY index daily OHLC; not an intraday rejection test.',
    '- Candidate variant: ' + meta.selectionRules,
    '- Warm-up: ' + meta.warmupSessions + ' sessions excluded from every variant for comparable 14-period ATR.',
    '',
    '## Conditional hold rate and coverage', '',
    '| Period | Method | Rank | Sessions | Touched | Touch rate | Holds | Breaks | Hold rate among decisive touches | Wilson 95% CI | No touch | Gap-through | Ambiguous | Invalid | Mean adverse ATR when touched |',
    '|---|---|---:|---:|---:|---:|---:|---:|---:|---:|---:|---:|---:|---:|---:|',
  ];
  for (const row of report.metrics) {
    lines.push('| ' + [row.period,row.method,row.rank,row.selectedSessions,row.touched,fmtPct(row.touchRate),row.holds,row.breaks,
      fmtPct(row.conditionalHoldRate),
      row.conditionalHoldRateLower95 === null ? 'n/a' : fmtPct(row.conditionalHoldRateLower95) + '–' + fmtPct(row.conditionalHoldRateUpper95),
      row.noTouch,row.gapThrough,row.ambiguous,row.invalid,
      row.averageAdverseAtrOnTouched === null ? 'n/a' : row.averageAdverseAtrOnTouched.toFixed(3)].join(' | ') + ' |');
  }
  lines.push('', '## Paired comparisons against the research four-factor base', '',
    '| Period | Alternative | Rank | Both decisive | Both touched | Alternative-only touches | Base-only touches | Alternative-only holds | Base-only holds | Alternative better | Base better | Ties | Alternative paired win share | Exact paired p (exploratory) |',
    '|---|---|---:|---:|---:|---:|---:|---:|---:|---:|---:|---:|---:|---:|');
  for (const row of report.pairedComparisons) {
    lines.push('| ' + [row.period,row.variant,row.rank,row.pairedDecisiveTouches,row.bothTouched,row.variantOnlyTouched,row.baseOnlyTouched,row.variantOnlyHold,row.baseOnlyHold,row.variantBetter,row.baseBetter,row.ties,fmtPct(row.pairedWinShare),row.exactBinomialP === null ? 'n/a' : row.exactBinomialP.toFixed(4)].join(' | ') + ' |');
  }
  lines.push('', '## Interpretation guardrails', '',
    '- A no-touch level is not counted as a hold or a break. Touch coverage is shown separately.',
    '- A hold is a next-session OHLC touch followed by a close on the expected side. It is a daily-close proxy only.',
    '- A gap-through means the full next-session range remained beyond the level.',
    '- Conditional hold rate excludes ambiguous closes at the level.',
    '- The sample window is exploratory, not a robust multi-regime proof of future accuracy.',
    '- No model weights or score thresholds were tuned using the chronological holdout.',
    '- Wilson intervals describe binomial uncertainty; paired p-values are exploratory and unadjusted for multiple comparisons.',
    '- Aggregate OI does not prove a seller or writer initiated the position.', '');
  return lines.join('\n');
}

const integrity = JSON.parse(fs.readFileSync(path.join(root, 'backfill_integrity.json'), 'utf8'));
if (integrity.expected_sessions !== 90 || integrity.accepted_sessions !== 90 || integrity.raw_reports !== 360 || integrity.raw_file_sha256_verified !== true) {
  throw new Error('NSE backfill integrity gate did not pass');
}
const { days, daily, dataCounts } = makeDays();
const engine = await loadEngine();
const built = buildSignals(engine, days, daily);
const report = makeReport(dataCounts, built.signals, built.excluded, daily);
fs.mkdirSync(outputDir, { recursive: true });
fs.writeFileSync(path.join(outputDir, 's2-90-replay-report.json'), JSON.stringify(report, null, 2) + '\n');
fs.writeFileSync(path.join(outputDir, 's2-90-replay-report.md'), renderMarkdown(report));
writeCsv(path.join(outputDir, 's2-90-replay-signals.csv'), report.signals, ['date','forDate','variant','rank','outcome','level','atr','adverseAtr','note']);
writeCsv(path.join(outputDir, 's2-90-replay-metrics.csv'), report.metrics, ['period','method','rank','selectedSessions','touched','holds','breaks','noTouch','gapThrough','ambiguous','invalid','touchRate','conditionalHoldRate','conditionalHoldRateLower95','conditionalHoldRateUpper95','averageAdverseAtrOnTouched']);
writeCsv(path.join(outputDir, 's2-90-replay-paired.csv'), report.pairedComparisons, ['period','variant','rank','pairedDecisiveTouches','bothTouched','variantOnlyTouched','baseOnlyTouched','variantOnlyHold','baseOnlyHold','variantBetter','baseBetter','ties','pairedWinShare','exactBinomialP']);
console.log(renderMarkdown(report));
console.log('Excluded signal dates:', JSON.stringify(built.excluded));
