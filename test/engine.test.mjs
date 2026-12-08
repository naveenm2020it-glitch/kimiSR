// Engine smoke test: synthetic UDiFF bhavcopy -> parse -> snapshot -> candidates
// -> features -> labels -> models -> backtest. Run with node after esbuild bundling.
import { parseBhavcopy } from '../src/lib/bhavcopy';
import JSZip from 'jszip';
import { allExpiries, buildSnapshot, generateCandidates, generateNearestOiCandidates, MIN_SECONDARY_SCORE_RATIO, selectCandidatesWithFallback, selectNearestCandidates, rankCandidatesByProximity, selectPublishedLevels, extractFeatures, labelCandidate, underlyingPriceCoverage, minimumLevelSeparation } from '../src/lib/levels';
import { foBhavcopyUrls, NSE_BASE, recentWeekdays, nextWeekday, isNseFoCalendarCovered, isNseFoTradingSessionDate, isNseFoHoliday, isNseFoSpecialSession } from '../src/lib/nse';
import { makeModels, RidgeModel, fitScaler, applyScaler, accuracy } from '../src/lib/models';
import { buildDataset, scoreCandidate } from '../src/lib/backtest';

function synthDay(dateISO, close, drift) {
  const rows = [];
  const header = 'BizDt|Sgmt|Src|FinInstrmTp|FinInstrmId|ISIN|TckrSymb|XpryDt|FininstrmActlXpryDt|StrkPric|OptnTp|FinInstrmNm|OpnPric|HghPric|LwPric|ClsPric|LastPric|PrvsClsgPric|UndrlygPric|SttlmPric|OpnIntrst|ChngInOpnIntrst|TtlTradgVol|TtlTrfVal|TtlNbOfTxsExctd|SsnId|NewBrdLotQty|Rmks|Rsvd1|Rsvd2|Rsvd3|Rsvd4';
  rows.push(header);
  const prev = close - drift;
  // futures
  rows.push([dateISO, 'FO', 'NSE', 'IDF', 1, '', 'NIFTY', '2026-12-29', '2026-12-29', '', '', 'NIFTY FUT', close - 10, close + 30, close - 40, close, close, prev, close - 20, close, 100000, 5000, 200000, 1000000, 1000, '1', 25, '', '', '', '', ''].join('|'));
  for (let k = close - 400; k <= close + 400; k += 50) {
    const dist = Math.abs(k - close);
    const ceOi = Math.max(1000, 120000 - dist * 220 + (k % 100 === 0 ? 30000 : 0));
    const peOi = Math.max(1000, 110000 - dist * 200 + (k % 100 === 50 ? 25000 : 0));
    const ceChg = (k % 100 === 0 ? 12000 : -3000) + Math.round((close - k) / 10);
    const peChg = (k % 100 === 50 ? 11000 : -2500) + Math.round((k - close) / 10);
    const ceVol = Math.max(500, 60000 - dist * 80);
    const peVol = Math.max(500, 55000 - dist * 75);
    rows.push([dateISO, 'FO', 'NSE', 'IDO', 2, '', 'NIFTY', '2026-12-01', '2026-12-01', k, 'CE', `NIFTY ${k} CE`, 10, 20, 5, 12, 12, 11, close - 20, 12, Math.round(ceOi), ceChg, Math.round(ceVol), 50000, 400, '1', 25, '', '', '', '', ''].join('|'));
    rows.push([dateISO, 'FO', 'NSE', 'IDO', 3, '', 'NIFTY', '2026-12-01', '2026-12-01', k, 'PE', `NIFTY ${k} PE`, 10, 20, 5, 12, 12, 11, close - 20, 12, Math.round(peOi), peChg, Math.round(peVol), 50000, 400, '1', 25, '', '', '', '', ''].join('|'));
  }
  return new TextEncoder().encode(rows.join('\n')).buffer;
}

const enc = new TextEncoder();
globalThis.TextEncoder = TextEncoder;

async function main() {
  if (!isNseFoCalendarCovered('2026-12-31') || isNseFoCalendarCovered('2027-01-01')) throw new Error('NSE F&O calendar coverage range is incorrect');
  let unverifiedYearRejected = false;
  try { recentWeekdays('2027-01-01', 30); } catch (e) { unverifiedYearRejected = String(e).includes('holiday calendar for 2027 is not available'); }
  if (!unverifiedYearRejected) throw new Error('backtest guessed sessions for an unverified calendar year');
  let unverifiedSessionRejected = false;
  try { isNseFoTradingSessionDate('2027-01-01'); } catch { unverifiedSessionRejected = true; }
  if (!unverifiedSessionRejected) throw new Error('unverified calendar year was treated as a confirmed NSE session');
  let nextYearBoundaryRejected = false;
  try { nextWeekday('2026-12-31'); } catch { nextYearBoundaryRejected = true; }
  if (!nextYearBoundaryRejected) throw new Error('next session was guessed beyond the 2026 holiday calendar');
  if (!isNseFoHoliday('2026-11-24') || isNseFoHoliday('2026-11-25')) throw new Error('NSE F&O holiday calendar is incorrect');
  if (!isNseFoSpecialSession('2026-11-08')) throw new Error('2026 Muhurat F&O special session was not marked as a trading session');
  const recentTradingDates = recentWeekdays('2026-11-25', 3);
  if (recentTradingDates.join(',') !== '2026-11-25,2026-11-23,2026-11-20') throw new Error(`F&O backtest dates included a holiday or missed the right sessions: ${recentTradingDates}`);
  if (nextWeekday('2026-11-23') !== '2026-11-25') throw new Error('next F&O session did not skip the 24-Nov holiday');
  if (nextWeekday('2026-11-06') !== '2026-11-08') throw new Error('next F&O session skipped the Muhurat Sunday session');
  if (nextWeekday('2026-12-24') !== '2026-12-28') throw new Error('next F&O session did not skip the Christmas holiday/weekend');
  let invalidCountRejected = false;
  try { recentWeekdays('2026-11-25', -1); } catch { invalidCountRejected = true; }
  if (!invalidCountRejected) throw new Error('negative trading-session count was accepted');

  const nseUrls = foBhavcopyUrls('2026-12-04');
  const expectedNseUrl = `${NSE_BASE}/content/fo/BhavCopy_NSE_FO_0_0_0_20261204_F_0000.csv.zip`;
  const expectedMirrorUrl = `https://nsearchives.nseindia.com/content/fo/BhavCopy_NSE_FO_0_0_0_20261204_F_0000.csv.zip`;
  if (nseUrls.length !== 2 || nseUrls[0] !== expectedNseUrl || nseUrls[1] !== expectedMirrorUrl) throw new Error('fetcher must target both official UDiFF F&O archive hosts in priority order');
  const d1 = await parseBhavcopy(synthDay('2026-11-27', 26000, 50), 'fo1.CSV', '2026-11-27');
  const d2 = await parseBhavcopy(synthDay('2026-11-30', 26100, 60), 'fo2.CSV', '2026-11-30');
  const d3 = await parseBhavcopy(synthDay('2026-12-01', 25950, -80), 'fo3.CSV', '2026-12-01');
  console.log('parsed rows:', d1.day.contracts.length, d2.day.contracts.length, d3.day.contracts.length);
  if (d1.day.contracts.length !== 35) throw new Error('row count mismatch');
  if (d1.day.contracts.filter((c) => c.type === 'FUT').length !== 1) throw new Error('blank UDiFF futures strike/option type was not parsed');

  const archive = new JSZip();
  archive.file('BhavCopy.csv', new TextDecoder().decode(synthDay('2026-11-27', 26000, 50)));
  const zipBytes = await archive.generateAsync({ type: 'arraybuffer' });
  const zippedDay = await parseBhavcopy(zipBytes, 'BhavCopy_NSE_FO.zip', '2026-11-27');
  if (zippedDay.rowCount !== 35) throw new Error('official ZIP parsing row count mismatch');
  const bizDateDay = await parseBhavcopy(synthDay('2026-11-27', 26000, 50), 'biz-date.CSV', '2026-11-27');
  if (bizDateDay.rowCount !== 35) throw new Error('official BizDt header was not accepted');
  const unrelatedRows = new TextDecoder().decode(synthDay('2026-11-27', 26000, 50)).split('\n');
  const unrelatedCells = new Array(unrelatedRows[0].split('|').length).fill('');
  unrelatedCells[0] = '2026-11-27'; unrelatedCells[3] = 'EQ'; unrelatedCells[6] = 'RELIANCE';
  unrelatedRows.push(unrelatedCells.join('|'));
  const withUnrelated = await parseBhavcopy(new TextEncoder().encode(unrelatedRows.join('\n')).buffer, 'unrelated-row.CSV', '2026-11-27');
  if (withUnrelated.ignoredNonDerivativeRows !== 1 || withUnrelated.day.ignoredNonDerivativeRows !== 1) {
    throw new Error('ignored non-derivative rows were not explicitly counted on parsed day data');
  }
  const multiFileZip = new JSZip();
  multiFileZip.file('first.csv', new TextDecoder().decode(synthDay('2026-11-27', 26000, 50)));
  multiFileZip.file('second.csv', new TextDecoder().decode(synthDay('2026-11-27', 26000, 50)));
  const multiFileZipBytes = await multiFileZip.generateAsync({ type: 'arraybuffer' });
  let ambiguousZipRejected = false;
  try { await parseBhavcopy(multiFileZipBytes, 'ambiguous.zip', '2026-11-27'); } catch (e) {
    ambiguousZipRejected = String(e).includes('multiple data files');
  }
  if (!ambiguousZipRejected) throw new Error('ZIP with multiple data files was silently reduced to the first file');

  const duplicateContractRows = new TextDecoder().decode(synthDay('2026-11-27', 26000, 50)).split('\n');
  duplicateContractRows.push(duplicateContractRows[1]);
  let duplicateContractRejected = false;
  try { await parseBhavcopy(new TextEncoder().encode(duplicateContractRows.join('\n')).buffer, 'duplicate-contract.CSV', '2026-11-27'); }
  catch (e) { duplicateContractRejected = String(e).includes('Duplicate contract row'); }
  if (!duplicateContractRejected) throw new Error('duplicate contract rows were accepted and could inflate OI/volume');

  const mixedSessionRows = new TextDecoder().decode(synthDay('2026-11-27', 26000, 50)).split('\n');
  const mixedSessionCells = mixedSessionRows[1].split('|');
  mixedSessionCells[0] = '2026-11-30';
  mixedSessionRows[1] = mixedSessionCells.join('|');
  let mixedSessionRejected = false;
  try { await parseBhavcopy(new TextEncoder().encode(mixedSessionRows.join('\n')).buffer, 'mixed-session.CSV', '2026-11-27'); }
  catch (e) { mixedSessionRejected = String(e).includes('multiple trade dates'); }
  if (!mixedSessionRejected) throw new Error('mixed-session bhavcopy rows were silently discarded');

  const legacyRows = new TextDecoder().decode(synthDay('2026-11-27', 26000, 50)).split('\n');
  const legacyFutureIndex = legacyRows.findIndex((line) => line.split('|')[3] === 'IDF');
  const legacyFutureCells = legacyRows[legacyFutureIndex].split('|');
  legacyFutureCells[3] = 'FUTIDX'; legacyFutureCells[9] = '0'; legacyFutureCells[10] = 'XX';
  legacyRows[legacyFutureIndex] = legacyFutureCells.join('|');
  const legacyFuture = await parseBhavcopy(new TextEncoder().encode(legacyRows.join('\n')).buffer, 'legacy-futures.CSV', '2026-11-27');
  if (legacyFuture.day.contracts.filter((c) => c.type === 'FUT').length !== 1) throw new Error('legacy FUTIDX/XX futures row was not recognised');

  const monthNameRows = new TextDecoder().decode(synthDay('2026-11-27', 26000, 50)).replaceAll('2026-11-27', '27-Nov-2026');
  const monthNameDate = await parseBhavcopy(new TextEncoder().encode(monthNameRows).buffer, 'month-name-date.CSV', '2026-11-27');
  if (monthNameDate.day.tradeDate !== '2026-11-27') throw new Error('dd-Mon-yyyy trade date was not normalised');

  const invalidDateRows = new TextDecoder().decode(synthDay('2026-11-27', 26000, 50)).replaceAll('2026-11-27', '2026-02-31');
  let invalidDateRejected = false;
  try { await parseBhavcopy(new TextEncoder().encode(invalidDateRows).buffer, 'invalid-date.CSV', '2026-02-31'); } catch { invalidDateRejected = true; }
  if (!invalidDateRejected) throw new Error('impossible calendar date was accepted');

  const rawRows = new TextDecoder().decode(synthDay('2026-11-27', 26000, 50)).split('\n');
  const illiquid = rawRows.findIndex((line) => line.split('|')[10] === 'CE');
  if (illiquid < 0) throw new Error('synthetic option row not found');
  const illiquidCells = rawRows[illiquid].split('|');
  illiquidCells[12] = ''; illiquidCells[13] = ''; illiquidCells[14] = '';
  illiquidCells[15] = ''; illiquidCells[16] = '';
  rawRows[illiquid] = illiquidCells.join('|');
  const withNoTrade = await parseBhavcopy(new TextEncoder().encode(rawRows.join('\n')).buffer, 'illiquid.CSV', '2026-11-27');
  const noTradeRow = withNoTrade.day.contracts.find((c) => c.type === 'CE' && c.strike === Number(illiquidCells[9]));
  if (!noTradeRow || noTradeRow.oi <= 0) throw new Error('valid open interest without a traded price was discarded');
  if (![noTradeRow.open, noTradeRow.high, noTradeRow.low, noTradeRow.close].every(Number.isNaN)) {
    throw new Error('missing no-trade prices were silently converted to zero');
  }

  const corruptRows = new TextDecoder().decode(synthDay('2026-11-27', 26000, 50)).split('\n');
  const corruptOptionIndex = corruptRows.findIndex((line) => line.split('|')[10] === 'CE');
  const corruptOptionCells = corruptRows[corruptOptionIndex].split('|');
  const corruptStrike = Number(corruptOptionCells[9]);
  corruptOptionCells[20] = '-10';
  corruptRows[corruptOptionIndex] = corruptOptionCells.join('|');
  let negativeOiRejected = false;
  try { await parseBhavcopy(new TextEncoder().encode(corruptRows.join('\n')).buffer, 'negative-oi.CSV', '2026-11-27'); }
  catch (e) { negativeOiRejected = String(e).includes('Invalid OI, OI change or volume'); }
  if (!negativeOiRejected) throw new Error('negative open interest row was silently dropped instead of rejecting incomplete data');
  const missingOiRows = new TextDecoder().decode(synthDay('2026-11-27', 26000, 50)).split('\n');
  const missingOiIndex = missingOiRows.findIndex((line) => line.split('|')[10] === 'PE');
  const missingOiCells = missingOiRows[missingOiIndex].split('|');
  missingOiCells[20] = '';
  missingOiRows[missingOiIndex] = missingOiCells.join('|');
  let missingOiRejected = false;
  try { await parseBhavcopy(new TextEncoder().encode(missingOiRows.join('\n')).buffer, 'missing-oi.CSV', '2026-11-27'); }
  catch (e) { missingOiRejected = String(e).includes('Invalid OI, OI change or volume'); }
  if (!missingOiRejected) throw new Error('missing OI row was silently dropped instead of rejecting incomplete data');

  const unknownDerivativeRows = new TextDecoder().decode(synthDay('2026-11-27', 26000, 50)).split('\n');
  const unknownDerivativeIndex = unknownDerivativeRows.findIndex((line) => line.split('|')[10] === 'CE');
  const unknownDerivativeCells = unknownDerivativeRows[unknownDerivativeIndex].split('|');
  unknownDerivativeCells[3] = 'NEWOPT';
  unknownDerivativeCells[10] = 'XX';
  unknownDerivativeRows[unknownDerivativeIndex] = unknownDerivativeCells.join('|');
  let unknownDerivativeRejected = false;
  try { await parseBhavcopy(new TextEncoder().encode(unknownDerivativeRows.join('\n')).buffer, 'unknown-derivative.CSV', '2026-11-27'); }
  catch (e) { unknownDerivativeRejected = String(e).includes('derivative-like contract row'); }
  if (!unknownDerivativeRejected) throw new Error('unrecognised derivative-like row was silently ignored');

  const snap = buildSnapshot(d2.day, d1.day, d3.day, 'NIFTY', null);
  if (!snap) throw new Error('snapshot null');
  const confluenceLevel = snap.strikes.filter((s) => s.strike < snap.close * 0.999).sort((a, b) => b.strike - a.strike)[0]?.strike;
  const confluenceSnap = {
    ...snap,
    strikes: snap.strikes.map((s) => ({
      ...s,
      peOi: s.strike === confluenceLevel ? 500000 : s.strike < snap.close ? 1000 : s.peOi,
      peOiChg: s.strike === confluenceLevel ? 50000 : s.strike < snap.close ? -100 : s.peOiChg,
      peVol: s.strike === confluenceLevel ? 500000 : s.strike < snap.close ? 100 : s.peVol,
    })),
  };
  const confluenceCandidate = generateCandidates(confluenceSnap).find((c) => c.side === 'S' && c.level === confluenceLevel);
  if (!confluenceCandidate || !confluenceCandidate.source.includes('Put OI concentration') ||
    !confluenceCandidate.source.includes('Put OI increase') || !confluenceCandidate.source.includes('Put volume hotspot')) {
    throw new Error('candidate deduplication hid corroborating same-strike OI, OI-change or volume signals');
  }
  const nearbyEvidenceLevel = confluenceLevel - 100;
  const nearbyEvidenceSnap = {
    ...confluenceSnap,
    strikes: confluenceSnap.strikes.map((strike) => strike.strike === nearbyEvidenceLevel
      ? { ...strike, peOi: 400000, peOiChg: 40000, peVol: 400000 }
      : strike),
  };
  const nearbyEvidenceCandidates = generateCandidates(nearbyEvidenceSnap);
  if (!nearbyEvidenceCandidates.some((candidate) => candidate.level === confluenceLevel) ||
    !nearbyEvidenceCandidates.some((candidate) => candidate.level === nearbyEvidenceLevel)) {
    throw new Error('nearby but distinct candidate evidence was silently discarded instead of remaining separately traceable');
  }
  // Regression: global OI walls outside the 2% publication range must not hide stronger local evidence.
  const rangeSnap = {
    ...snap,
    strikes: [
      { ...snap.strikes[0], strike: 24000, ceOi: 0, peOi: 1000000, ceOiChg: 0, peOiChg: 1000, ceVol: 0, peVol: 10000 },
      { ...snap.strikes[0], strike: 25000, ceOi: 0, peOi: 900000, ceOiChg: 0, peOiChg: 900, ceVol: 0, peVol: 9000 },
      { ...snap.strikes[0], strike: 25900, ceOi: 0, peOi: 400000, ceOiChg: 0, peOiChg: 400, ceVol: 0, peVol: 4000 },
      { ...snap.strikes[0], strike: 26000, ceOi: 0, peOi: 500000, ceOiChg: 0, peOiChg: 500, ceVol: 0, peVol: 5000 },
      { ...snap.strikes[0], strike: 26150, ceOi: 500000, peOi: 0, ceOiChg: 500, peOiChg: 0, ceVol: 5000, peVol: 0 },
      { ...snap.strikes[0], strike: 26200, ceOi: 400000, peOi: 0, ceOiChg: 400, peOiChg: 0, ceVol: 4000, peVol: 0 },
      { ...snap.strikes[0], strike: 26300, ceOi: 300000, peOi: 0, ceOiChg: 300, peOiChg: 0, ceVol: 3000, peVol: 0 },
      { ...snap.strikes[0], strike: 28000, ceOi: 1000000, peOi: 0, ceOiChg: 1000, peOiChg: 0, ceVol: 10000, peVol: 0 },
    ],
  };
  const globalRangeCandidates = generateCandidates(rangeSnap);
  const localRangeCandidates = generateCandidates(rangeSnap, 0.02);
  if (!globalRangeCandidates.some((candidate) => candidate.side === 'S' && candidate.level === 24000 && candidate.source.includes('Put OI concentration'))) {
    throw new Error('global candidate fixture did not reproduce the out-of-range put OI wall');
  }
  if (!localRangeCandidates.some((candidate) => candidate.side === 'S' && candidate.level === 26000 && candidate.source.includes('Put OI concentration')) ||
    !localRangeCandidates.some((candidate) => candidate.side === 'R' && candidate.level === 26150 && candidate.source.includes('Call OI concentration'))) {
    throw new Error('candidate discovery did not select the strongest OI walls inside the publication range');
  }
  let invalidCandidateRangeRejected = false;
  try { generateCandidates(rangeSnap, 0); } catch { invalidCandidateRangeRejected = true; }
  if (!invalidCandidateRangeRejected) throw new Error('candidate discovery accepted a zero distance limit');

  console.log('spot close:', snap.close.toFixed(1), 'maxPain:', snap.maxPain, 'expiries:', snap.availableExpiries);
  if (snap.close !== 26080 || snap.prevClose !== 25980) throw new Error('underlying spot reference was not used');
  if (snap.fut.high !== 26110 || snap.fut.low !== 26040) throw new Error('futures OHLC was not adjusted to the underlying price scale');
  const partialUnderlyingDay = {
    ...d2.day,
    contracts: d2.day.contracts.map((c, i) => c.type === 'PE' && i === d2.day.contracts.findIndex((row) => row.type === 'PE') ? { ...c, underlying: null } : c),
  };
  const partialCoverage = underlyingPriceCoverage(partialUnderlyingDay, 'NIFTY');
  if (partialCoverage.missing !== 1 || partialCoverage.valid !== partialCoverage.total - 1) throw new Error('partial UDiFF underlying coverage was not counted');
  if (buildSnapshot(partialUnderlyingDay, d1.day, d3.day, 'NIFTY', null) !== null) throw new Error('snapshot accepted a partial option-row underlying close and silently used a median');
  const midcpCandidate = { level: 26025, side: 'S', source: 'MIDCPNIFTY strike-spacing test' };
  const midcpGrid = Array.from({ length: 9 }, (_, i) => ({ ...snap.strikes[0], strike: 26000 + i * 25 }));
  const midcpFeature = extractFeatures(midcpCandidate, { ...snap, symbol: 'MIDCPNIFTY', strikes: midcpGrid }, [midcpCandidate]);
  if (midcpFeature[5] !== 1) throw new Error(`MIDCPNIFTY 25-point strike proximity was miscalculated: ${midcpFeature[5]}`);
  const finniftyCandidate = { level: 26150, side: 'R', source: 'FINNIFTY far-expiry spacing test' };
  const finniftyGrid = Array.from({ length: 5 }, (_, i) => ({ ...snap.strikes[0], strike: 26000 + i * 100 }));
  const finniftyFeature = extractFeatures(finniftyCandidate, { ...snap, symbol: 'FINNIFTY', strikes: finniftyGrid }, [finniftyCandidate]);
  if (finniftyFeature[5] !== 0) throw new Error(`FINNIFTY 100-point far-expiry strike spacing was miscalculated: ${finniftyFeature[5]}`);
  const finniftyNearCandidate = { level: 26150, side: 'R', source: 'FINNIFTY near-expiry spacing test' };
  const finniftyNearGrid = Array.from({ length: 9 }, (_, i) => ({ ...snap.strikes[0], strike: 26000 + i * 50 }));
  const finniftyNearFeature = extractFeatures(finniftyNearCandidate, { ...snap, symbol: 'FINNIFTY', strikes: finniftyNearGrid }, [finniftyNearCandidate]);
  if (finniftyNearFeature[5] !== 1) throw new Error(`FINNIFTY 50-point near-expiry strike spacing was miscalculated: ${finniftyNearFeature[5]}`);

  const futRow = d2.day.contracts.find((c) => c.type === 'FUT');
  const otherExpiry = [
    { symbol: 'NIFTY', type: 'CE', expiry: '2026-12-31', strike: 28000, open: 10, high: 20, low: 5, close: 12, prevClose: 11, oi: 999999999, oiChg: 100, volume: 999999, turnover: 1, underlying: 26080 },
    { symbol: 'NIFTY', type: 'PE', expiry: '2026-12-31', strike: 28000, open: 10, high: 20, low: 5, close: 12, prevClose: 11, oi: 999999999, oiChg: 100, volume: 999999, turnover: 1, underlying: 26080 },
    { ...futRow, expiry: '2026-12-31', open: 40000, high: 40100, low: 39900, close: 40000, prevClose: 40000, volume: 999999999 },
  ];
  const expirySnap = buildSnapshot({ ...d2.day, contracts: [...d2.day.contracts, ...otherExpiry] }, d1.day, d3.day, 'NIFTY', null);
  if (!expirySnap || expirySnap.strikes.some((s) => s.strike === 28000)) throw new Error('default snapshot mixed option expiries');
  if (Math.abs(expirySnap.close - snap.close) > 0.01) throw new Error('snapshot mixed futures expiries');

  // An expiry-day signal must roll to the next listed option series for the forecast session.
  const nextWeeklyOptions = d2.day.contracts
    .filter((c) => c.symbol === 'NIFTY' && (c.type === 'CE' || c.type === 'PE'))
    .map((c) => ({ ...c, expiry: '2026-12-08' }));
  const sameDayExpiryFuture = { ...futRow, expiry: '2026-12-01', open: 30000, high: 30300, low: 29900, close: 30050, prevClose: 30000, volume: 999999999 };
  const expiryDayData = {
    ...d2.day,
    tradeDate: '2026-12-01',
    contracts: [...d2.day.contracts, sameDayExpiryFuture, ...nextWeeklyOptions],
  };
  const nextSessionExpiries = allExpiries(expiryDayData, 'NIFTY', expiryDayData.tradeDate);
  if (nextSessionExpiries.includes('2026-12-01') || nextSessionExpiries[0] !== '2026-12-08') {
    throw new Error('same-day option expiry was not excluded from next-session expiry choices: ' + nextSessionExpiries);
  }
  const expiryDaySnapshot = buildSnapshot(expiryDayData, d2.day, null, 'NIFTY', null);
  if (!expiryDaySnapshot || expiryDaySnapshot.expiry !== '2026-12-08' || expiryDaySnapshot.daysToExpiry !== 7) {
    throw new Error('expiry-day analysis did not roll to the next unexpired option series');
  }
  if (Math.abs(expiryDaySnapshot.fut.close - snap.close) > 0.01 || expiryDaySnapshot.fut.high >= 26200) {
    throw new Error('expiry-day analysis used the same-day expiring futures contract instead of the next unexpired future');
  }
  if (buildSnapshot(expiryDayData, d2.day, null, 'NIFTY', '2026-12-01') !== null) {
    throw new Error('explicit same-day option expiry override was accepted for a next-session forecast');
  }

  const painStrikes = [26000, 26100, 26200];
  const painContracts = [
    futRow,
    ...painStrikes.flatMap((strike) => [
      { symbol: 'NIFTY', type: 'CE', expiry: '2026-12-01', strike, open: 10, high: 20, low: 5, close: 12, prevClose: 11, oi: strike === 26000 ? 1000 : 0, oiChg: 0, volume: 1, turnover: 1, underlying: 26080 },
      { symbol: 'NIFTY', type: 'PE', expiry: '2026-12-01', strike, open: 10, high: 20, low: 5, close: 12, prevClose: 11, oi: strike === 26200 ? 100000 : 0, oiChg: 0, volume: 1, turnover: 1, underlying: 26080 },
    ]),
  ];
  const painSnap = buildSnapshot({ ...d2.day, contracts: painContracts }, null, null, 'NIFTY', '2026-12-01');
  if (!painSnap || painSnap.maxPain !== 26200) throw new Error(`max-pain payout direction is wrong: ${painSnap?.maxPain}`);


  const emptyOiSnapshot = {
    ...snap,
    strikes: snap.strikes.map((strike) => ({ ...strike, ceOi: 0, peOi: 0, ceOiChg: 0, peOiChg: 0, ceVol: 0, peVol: 0 })),
  };
  const emptyOiCandidates = generateCandidates(emptyOiSnapshot);
  if (emptyOiCandidates.some((c) => /OI wall|OI addition|volume hotspot/i.test(c.source))) {
    throw new Error('zero-OI/zero-volume strikes must not create option-wall candidates');
  }
  const noOiDay = { ...d2.day, contracts: d2.day.contracts.map((c) => c.type === 'FUT' ? c : { ...c, oi: 0, oiChg: 0, volume: 0 }) };
  if (buildSnapshot(noOiDay, d1.day, d3.day, 'NIFTY', null) !== null) throw new Error('snapshot accepted an option chain with no open interest');
  const oneSidedDay = { ...d2.day, contracts: d2.day.contracts.filter((c) => c.type !== 'PE') };
  if (buildSnapshot(oneSidedDay, d1.day, d3.day, 'NIFTY', null) !== null) throw new Error('max pain was computed from an incomplete one-sided option chain');

  const candidatePool = [
    ...Array.from({ length: 10 }, (_, i) => ({ level: snap.close - (i + 1) * 50, side: 'S', source: `synthetic support ${i}` })),
    ...Array.from({ length: 10 }, (_, i) => ({ level: snap.close + (i + 1) * 50, side: 'R', source: `synthetic resistance ${i}` })),
  ];
  const nearestPool = selectNearestCandidates(snap, candidatePool, 3);
  if (nearestPool.length !== 6 || nearestPool.filter((c) => c.side === 'S').length !== 3 || nearestPool.filter((c) => c.side === 'R').length !== 3) throw new Error('nearest-candidate selection did not enforce a per-side limit');
  if (nearestPool.some((c, i) => Math.abs(c.level - snap.close) !== (i % 3 + 1) * 50)) throw new Error('nearest-candidate selection order is inconsistent');

  // S1/R1 must always be nearest to the reference close; rank must not depend on the score order.
  const rankedSupports = rankCandidatesByProximity([
    { level: snap.close - 200, side: 'S', source: 'farther support', score: 0.9, rank: 0, reasons: [] },
    { level: snap.close - 100, side: 'S', source: 'nearer support', score: 0.3, rank: 0, reasons: [] },
  ], snap.close);
  if (rankedSupports[0].level !== snap.close - 100 || rankedSupports[0].rank !== 1 || rankedSupports[1].level !== snap.close - 200 || rankedSupports[1].rank !== 2) {
    throw new Error('S1/S2 labels followed score order instead of nearest-to-farthest support distance');
  }
  const rankedResistances = rankCandidatesByProximity([
    { level: snap.close + 200, side: 'R', source: 'farther resistance', score: 0.9, rank: 0, reasons: [] },
    { level: snap.close + 100, side: 'R', source: 'nearer resistance', score: 0.3, rank: 0, reasons: [] },
  ], snap.close);
  if (rankedResistances[0].level !== snap.close + 100 || rankedResistances[0].rank !== 1 || rankedResistances[1].level !== snap.close + 200 || rankedResistances[1].rank !== 2) {
    throw new Error('R1/R2 labels followed score order instead of nearest-to-farthest resistance distance');
  }

  // Regression: a percentage-only 0.12% gap incorrectly rejects adjacent 25-point FINNIFTY strikes near 26,000.
  const fineGridSnap = {
    ...snap,
    symbol: 'FINNIFTY',
    strikes: Array.from({ length: 17 }, (_, i) => ({
      ...snap.strikes[0],
      strike: 25880 + i * 25,
      ceOi: 50000 + i * 100,
      peOi: 52000 + i * 100,
      ceOiChg: 1000 + i * 10,
      peOiChg: 1200 + i * 10,
      ceVol: 4000 + i * 20,
      peVol: 4500 + i * 20,
    })),
  };
  const fineGridCandidates = [
    { level: 26050, side: 'S', source: 'adjacent FINNIFTY support 1' },
    { level: 26025, side: 'S', source: 'adjacent FINNIFTY support 2' },
    { level: 26100, side: 'R', source: 'adjacent FINNIFTY resistance 1' },
    { level: 26125, side: 'R', source: 'adjacent FINNIFTY resistance 2' },
  ];
  if (minimumLevelSeparation(fineGridSnap) !== 25) throw new Error('minimum level separation did not use the observed 25-point FINNIFTY grid');
  let invalidSpacingRejected = false;
  try { minimumLevelSeparation({ ...fineGridSnap, close: 0 }); } catch { invalidSpacingRejected = true; }
  if (!invalidSpacingRejected) throw new Error('minimum level separation accepted a non-positive reference close');
  const fineGridPublished = selectPublishedLevels(fineGridSnap, fineGridCandidates);
  if (fineGridPublished.selected.length !== 4) throw new Error('published-level spacing rejected valid adjacent 25-point FINNIFTY strikes');
  if (fineGridPublished.selected.some((candidate, index, all) => index > 0 && candidate.side === all[index - 1].side && Math.abs(candidate.level - all[index - 1].level) < 25)) {
    throw new Error('published-level spacing allowed levels closer than one FINNIFTY strike interval');
  }

  const cands = selectCandidatesWithFallback(snap).candidates;
  console.log('candidates:', cands.map((c) => `${c.side}@${c.level}(${c.source})`).join(' '));
  const nearestOiCandidates = generateNearestOiCandidates(snap);
  if (nearestOiCandidates.length < 4) throw new Error('nearest-OI candidate generator returned too few eligible strikes');
  if (nearestOiCandidates.some((candidate) => {
    const row = snap.strikes.find((strike) => strike.strike === candidate.level);
    return !row || Math.abs(candidate.level - snap.close) / snap.close >= 0.02 ||
      (candidate.side === 'S' ? candidate.level >= snap.close * 0.999 || row.peOi <= 0 : candidate.level <= snap.close * 1.001 || row.ceOi <= 0);
  })) throw new Error('nearest-OI candidate generator included an invalid side, zero-OI, near-ATM or out-of-band strike');
  const nearestOiPublication = selectPublishedLevels(snap, nearestOiCandidates).nearest;
  if (nearestOiPublication.length !== 4) throw new Error('nearest-OI selector did not provide two distinct supports and resistances');
  for (const side of ['S', 'R']) {
    const eligible = nearestOiCandidates.filter((candidate) => candidate.side === side)
      .sort((a, b) => Math.abs(a.level - snap.close) - Math.abs(b.level - snap.close) || a.level - b.level);
    const expected = [];
    for (const candidate of eligible) {
      if (expected.every((item) => Math.abs(item.level - candidate.level) >= minimumLevelSeparation(snap))) expected.push(candidate);
      if (expected.length === 2) break;
    }
    const actual = nearestOiPublication.filter((candidate) => candidate.side === side);
    if (expected.length !== 2 || actual.length !== 2 || actual.some((candidate, i) => candidate.level !== expected[i].level)) {
      throw new Error('nearest-OI selector did not return the two nearest distinct same-side levels for ' + side);
    }
    if (actual[0].rank !== 1 || actual[1].rank !== 2 || Math.abs(actual[0].level - snap.close) >= Math.abs(actual[1].level - snap.close)) {
      throw new Error('nearest-OI primary/secondary ranks are not ordered by proximity for ' + side);
    }
  }
  const reverseNearest = selectPublishedLevels(snap, [...nearestOiCandidates].reverse()).nearest;
  if (JSON.stringify(reverseNearest.map(({ side, level, rank }) => ({ side, level, rank }))) !==
    JSON.stringify(nearestOiPublication.map(({ side, level, rank }) => ({ side, level, rank })))) {
    throw new Error('nearest-OI selection changed when candidate input order was reversed');
  }
  const published = selectPublishedLevels(snap, cands);
  if (published.selected.length < 2 || published.selected.length > 4 || published.nearest.length !== 4) throw new Error('shared selector must publish both primary sides, at most two levels per side, and all nearest baselines');
  for (const side of ['S', 'R']) {
    const picked = published.selected.filter((candidate) => candidate.side === side);
    const nearest = published.nearest.filter((candidate) => candidate.side === side);
    if (picked.length < 1 || picked.length > 2 || picked[0].rank !== 1 || (picked.length === 2 && picked[1].rank !== 2) ||
      nearest.length !== 2 || nearest[0].rank !== 1 || nearest[1].rank !== 2) throw new Error(`rank ordering is invalid for ${side}`);
    if (picked.length === 2 && picked[1].score < picked[0].score * MIN_SECONDARY_SCORE_RATIO) throw new Error(`weak ${side} secondary passed the relative-score quality gate`);
    if (picked.length === 2 && Math.abs(picked[0].level - snap.close) > Math.abs(picked[1].level - snap.close)) throw new Error(`ranked ${side}1 is not closer than ${side}2`);
  }

  // A weak far secondary must be omitted, while a secondary retaining at least
  // half the primary's heuristic score must remain eligible.
  const weakSecondarySnap = {
    ...snap,
    close: 26000,
    strikes: [
      { ...snap.strikes[0], strike: 25500, ceOi: 0, peOi: 1000, ceOiChg: 0, peOiChg: 0, ceVol: 0, peVol: 0 },
      { ...snap.strikes[0], strike: 25900, ceOi: 0, peOi: 1000000, ceOiChg: 0, peOiChg: 0, ceVol: 0, peVol: 0 },
      { ...snap.strikes[0], strike: 26100, ceOi: 1000000, peOi: 0, ceOiChg: 0, peOiChg: 0, ceVol: 0, peVol: 0 },
      { ...snap.strikes[0], strike: 26500, ceOi: 1000, peOi: 0, ceOiChg: 0, peOiChg: 0, ceVol: 0, peVol: 0 },
    ],
  };
  const weakSecondary = selectPublishedLevels(weakSecondarySnap, [
    { level: 25500, side: 'S', source: 'weak secondary support' },
    { level: 25900, side: 'S', source: 'primary support' },
    { level: 26100, side: 'R', source: 'primary resistance' },
    { level: 26500, side: 'R', source: 'weak secondary resistance' },
  ]);
  if (weakSecondary.selected.length !== 2 || weakSecondary.selected.some((candidate) => candidate.rank !== 1) || weakSecondary.nearest.length !== 4) {
    throw new Error('weak S2/R2 levels were not omitted while preserving primary and nearest-baseline levels');
  }
  const strongSecondarySnap = {
    ...weakSecondarySnap,
    fut: { ...weakSecondarySnap.fut, high: 26050, low: 25950 },
    strikes: [
      { ...snap.strikes[0], strike: 25900, ceOi: 0, peOi: 1000000, ceOiChg: 0, peOiChg: 0, ceVol: 0, peVol: 0 },
      { ...snap.strikes[0], strike: 25950, ceOi: 0, peOi: 800000, ceOiChg: 0, peOiChg: 0, ceVol: 0, peVol: 0 },
      { ...snap.strikes[0], strike: 26100, ceOi: 1000000, peOi: 0, ceOiChg: 0, peVol: 0, ceVol: 0 },
      { ...snap.strikes[0], strike: 26150, ceOi: 800000, peOi: 0, ceOiChg: 0, peOiChg: 0, ceVol: 0, peVol: 0 },
    ],
  };
  const strongSecondary = selectPublishedLevels(strongSecondarySnap, [
    { level: 25900, side: 'S', source: 'primary support' },
    { level: 25950, side: 'S', source: 'strong secondary support' },
    { level: 26100, side: 'R', source: 'primary resistance' },
    { level: 26150, side: 'R', source: 'strong secondary resistance' },
  ]);
  if (strongSecondary.selected.length !== 4 || strongSecondary.selected.some((candidate) => candidate.rank < 1 || candidate.rank > 2)) {
    throw new Error('secondary levels with at least 50% relative score were incorrectly removed');
  }
  if (published.scored.length !== cands.length || published.scored.some((candidate) => !Number.isFinite(candidate.score))) throw new Error('shared production selector returned missing or invalid scores');
  if (cands.length < 4) throw new Error('too few candidates');
  if (!cands.some((c) => c.side === 'S') || !cands.some((c) => c.side === 'R')) throw new Error('missing sides');
  const tiedSnap = { ...snap, strikes: snap.strikes.map((strike) => ({ ...strike,
    peOi: strike.strike < snap.close ? 50000 : strike.peOi,
    ceOi: strike.strike > snap.close ? 50000 : strike.ceOi,
    peOiChg: strike.strike < snap.close ? 1000 : strike.peOiChg,
    ceOiChg: strike.strike > snap.close ? 1000 : strike.ceOiChg,
    peVol: strike.strike < snap.close ? 1000 : strike.peVol,
    ceVol: strike.strike > snap.close ? 1000 : strike.ceVol,
  })) };
  const tiedForward = generateCandidates(tiedSnap);
  const tiedReverse = generateCandidates({ ...tiedSnap, strikes: [...tiedSnap.strikes].reverse() });
  if (JSON.stringify(tiedForward) !== JSON.stringify(tiedReverse)) throw new Error('candidate generation changed when equal OI/OI-change/volume rows arrived in a different order');
  if (tiedForward.some((candidate) => candidate.source.includes('underlying-equivalent'))) throw new Error('basis-adjusted futures OHLC must not become an option-derived S/R candidate');
  const reversePublished = selectPublishedLevels(snap, [...cands].reverse());
  const selectionKey = (result) => JSON.stringify({ selected: result.selected.map(({ side, level, rank, score }) => ({ side, level, rank, score })), nearest: result.nearest.map(({ side, level, rank }) => ({ side, level, rank })) });
  if (selectionKey(published) !== selectionKey(reversePublished)) throw new Error('published S/R selection changed when the same candidate set arrived in a different order');

  const f = extractFeatures(cands[0], snap, cands);
  if (f.length !== 11 || f.some((v) => !Number.isFinite(v))) throw new Error('bad features: ' + f);
  if (cands.some((candidate) => candidate.source.includes('Max pain'))) throw new Error('combined CE/PE max pain must not be promoted as directional S/R evidence');
  const supportCandidate = cands.find((candidate) => candidate.side === 'S');
  const resistanceCandidate = cands.find((candidate) => candidate.side === 'R');
  const cePerturbed = { ...snap, maxPain: snap.maxPain + 500, strikes: snap.strikes.map((strike) => ({ ...strike, ceOi: strike.ceOi * 3, ceOiChg: strike.ceOiChg + 90000, ceVol: strike.ceVol * 4 })) };
  const pePerturbed = { ...snap, maxPain: snap.maxPain - 500, strikes: snap.strikes.map((strike) => ({ ...strike, peOi: strike.peOi * 3, peOiChg: strike.peOiChg - 90000, peVol: strike.peVol * 4 })) };
  if (JSON.stringify(extractFeatures(supportCandidate, snap, cands)) !== JSON.stringify(extractFeatures(supportCandidate, cePerturbed, cands))) throw new Error('support feature vector changed when only CE-side evidence changed');
  if (JSON.stringify(extractFeatures(resistanceCandidate, snap, cands)) !== JSON.stringify(extractFeatures(resistanceCandidate, pePerturbed, cands))) throw new Error('resistance feature vector changed when only PE-side evidence changed');
  const invalidScoreModel = {
    name: 'Logistic regression',
    params: { w: new Array(11).fill(0), b: 0 },
    scaler: { mean: new Array(11).fill(0), std: new Array(11).fill(1) },
  };
  let nonFiniteScoreRejected = false;
  try { scoreCandidate(invalidScoreModel, [...new Array(10).fill(0), Number.NaN]); }
  catch (e) { nonFiniteScoreRejected = String(e).includes('non-finite score'); }
  if (!nonFiniteScoreRejected) throw new Error('non-finite model score was silently replaced with a neutral score');

  const lab = labelCandidate(cands[0], snap.nextFut);
  console.log('sample label:', lab);

  // Ridge threshold calibration must include the all-negative and all-positive classifiers.
  const allNegativeRidge = new RidgeModel();
  allNegativeRidge.fit([[0], [1], [2], [3]], [0, 0, 0, 0]);
  if ([[0], [1], [2], [3]].some((x) => allNegativeRidge.predictProba(x) >= 0.5)) throw new Error('ridge threshold calibration failed to consider the all-negative classifier');
  const allPositiveRidge = new RidgeModel();
  allPositiveRidge.fit([[0], [1], [2], [3]], [1, 1, 1, 1]);
  if ([[0], [1], [2], [3]].some((x) => allPositiveRidge.predictProba(x) < 0.5)) throw new Error('ridge threshold calibration failed to consider the all-positive classifier');

  // model sanity: separable synthetic problem
  const X = [], y = [];
  let seed = 20261204;
  const random = () => { seed = (seed * 1664525 + 1013904223) >>> 0; return seed / 4294967296; };
  for (let i = 0; i < 200; i++) {
    const a = random() * 2 - 1, b = random() * 2 - 1;
    X.push([a, b]); y.push(a + b > 0 ? 1 : 0);
  }
  const sc = fitScaler(X);
  const Xs = X.map((x) => applyScaler(x, sc));
  for (const m of makeModels()) {
    m.fit(Xs.slice(0, 150), y.slice(0, 150));
    const acc = accuracy(m, Xs.slice(150), y.slice(150));
    console.log(`${m.name}: separable acc = ${acc.toFixed(2)}`);
    if (acc < 0.7) throw new Error(`${m.name} failed separable sanity`);
  }

  // Dataset fixture includes an actual in-session touch after a safe open.
  // The earlier synthetic d3 close gap-through all d2 support candidates, so
  // the stricter opening-gap classifier correctly produced no binary samples.
  const datasetNextDay = {
    ...d3.day,
    contracts: d3.day.contracts.map((c) => c.type === 'FUT'
      ? { ...c, open: 26080, high: 26220, low: 26000, close: 26120, prevClose: 26100 }
      : { ...c, underlying: 26100 }),
  };
  // Dataset builder over 3 days (tiny — just check it runs and shapes are right).
  const ds = buildDataset([d1.day, d2.day, datasetNextDay], 'NIFTY');
  const noPreviousFuturesDay = { ...d1.day, contracts: d1.day.contracts.filter((c) => c.type !== 'FUT') };
  const noPreviousFuturesDs = buildDataset([noPreviousFuturesDay, d2.day, datasetNextDay], 'NIFTY');
  if (noPreviousFuturesDs.excludedSessions.some((item) => item.reason.includes('previous-session OHLC'))) {
    throw new Error('backtest excluded a session that live analysis can still publish without previous-day futures-range candidates');
  }
  const partialDs = buildDataset([d1.day, partialUnderlyingDay, datasetNextDay], 'NIFTY');
  if (!partialDs.excludedSessions.some((item) => item.reason.includes('Incomplete UDiFF underlying-price coverage'))) {
    throw new Error('backtest did not record partial underlying-price coverage as an explicit exclusion');
  }
  console.log('dataset samples:', ds.X.length, 'days used:', ds.daysUsed);
  if (ds.X.length === 0) throw new Error('empty dataset');
  if (ds.rankStats.length !== 4 ||
      ds.rankStats.filter((metric) => metric.rank === 'S1' || metric.rank === 'R1').some((metric) => metric.selectedSessions < 1) ||
      ds.rankStats.filter((metric) => metric.rank === 'S2' || metric.rank === 'R2').some((metric) => metric.selectedSessions + metric.withheldSessions < 1)) {
    throw new Error('dataset builder did not calculate primary outcomes and secondary withheld-session statistics independently');
  }
  if (ds.rankStats.some((metric) => metric.selectedSessions !== metric.touched + metric.noTouch + metric.gapThrough + metric.invalid)) throw new Error('rank outcome counts do not reconcile to selected sessions');
  if (ds.X[0].length !== 11) throw new Error('feature width mismatch');
  if (ds.rowDates.length !== ds.X.length || ds.rowSessionIndexes.length !== ds.X.length || ds.daysUsed.length !== 1) throw new Error('dataset session grouping metadata mismatch');
  if (ds.sessionDates[ds.rowSessionIndexes[0]] !== ds.rowDates[0]) throw new Error('candidate row mapped to the wrong trading session');

  console.log('ALL ENGINE TESTS PASSED');
}

main().catch((e) => { console.error('FAIL:', e); process.exit(1); });
