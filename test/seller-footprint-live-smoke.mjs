import { parseBhavcopy } from '../src/lib/bhavcopy.ts';
import { parseContractDelta } from '../src/lib/contractDelta.ts';
import { buildSellerFootprintReport } from '../src/lib/sellerFootprint.ts';
import { recentWeekdays } from '../src/lib/nse.ts';

const base = (process.env.PREVIEW_URL || 'https://kimi-sr-contract-delta-relay-20261208.onrender.com').replace(/\/+$/, '');
const tradeDate = process.env.SELLER_SCAN_DATE || '2026-12-08';
const selectedExpiry = process.env.SELLER_SCAN_EXPIRY || '2026-12-15';
const dates = recentWeekdays(tradeDate, 10);

async function fetchOk(url, label) {
  const response = await fetch(url, { cache: 'no-store' });
  if (!response.ok) {
    const body = (await response.text()).slice(0, 500);
    throw new Error(label + ' failed with HTTP ' + response.status + ': ' + body);
  }
  return response;
}

const days = [];
for (const date of dates) {
  const url = base + '/api/nse/bhavcopy?date=' + encodeURIComponent(date);
  const response = await fetchOk(url, 'UDiFF ' + date);
  const bytes = await response.arrayBuffer();
  const name = 'BhavCopy_NSE_FO_0_0_0_' + date.replaceAll('-', '') + '_F_0000.csv.zip';
  const parsed = await parseBhavcopy(bytes, name, date);
  const nifty = parsed.day.contracts.filter((row) => row.symbol === 'NIFTY' && row.expiry === selectedExpiry && (row.type === 'CE' || row.type === 'PE'));
  if (!nifty.some((row) => row.type === 'CE') || !nifty.some((row) => row.type === 'PE')) {
    throw new Error('UDiFF ' + date + ' does not contain both NIFTY CE and PE contracts for selected expiry ' + selectedExpiry + '.');
  }
  days.push(parsed.day);
  process.stdout.write(JSON.stringify({ date, bytes: bytes.byteLength, niftySelectedExpiryRows: nifty.length }) + '\n');
}

const unavailableResponse = await fetch(base + '/api/nse/contract-delta?date=2026-12-07', { cache: 'no-store' });
if (unavailableResponse.status !== 404) {
  throw new Error('Expected 404 for unavailable 07-Dec-2026 Contract Delta; received HTTP ' + unavailableResponse.status);
}
const unavailableBody = await unavailableResponse.json();
if (unavailableBody.code !== 'NSE_DELTA_NOT_LISTED' ||
    !unavailableBody.details?.some((item) => item.includes('Contract_Delta_08122026.csv'))) {
  throw new Error('The unavailable-date response did not explain that only the 08-Dec report is listed: ' + JSON.stringify(unavailableBody));
}

const deltaResponse = await fetchOk(
  base + '/api/nse/contract-delta?date=' + encodeURIComponent(tradeDate),
  'date-matched Contract Delta for ' + tradeDate,
);
const deltaHeaderDate = deltaResponse.headers.get('x-nse-trade-date');
if (deltaHeaderDate && deltaHeaderDate !== tradeDate) {
  throw new Error('Contract Delta date mismatch: expected ' + tradeDate + ', got ' + deltaHeaderDate);
}
const deltaText = await deltaResponse.text();
const delta = parseContractDelta(
  deltaText,
  'Contract_Delta_' + tradeDate.slice(8, 10) + tradeDate.slice(5, 7) + tradeDate.slice(0, 4) + '.csv',
  tradeDate,
);
days[0] = { ...days[0], contractDeltas: delta.rows };
const report = buildSellerFootprintReport(days, 'NIFTY', selectedExpiry);
if (report.tradeDate !== tradeDate) throw new Error('Engine ignored the user-selected trading date.');
if (report.expiry !== selectedExpiry) throw new Error('Engine ignored the user-selected expiry.');
if (!report.zones.some((zone) => zone.side === 'S')) throw new Error('No support zone was generated in the selected-input smoke test.');
if (!report.zones.some((zone) => zone.side === 'R')) throw new Error('No resistance zone was generated in the selected-input smoke test.');
process.stdout.write(JSON.stringify({
  result: 'PASS',
  requestedTradeDate: tradeDate,
  outputTradeDate: report.tradeDate,
  requestedExpiry: selectedExpiry,
  outputExpiry: report.expiry,
  forDate: report.forDate,
  sessionsUsed: report.historySessions,
  deltaRows: report.deltaRows,
  ceCoverage: report.deltaCoverage.CE,
  peCoverage: report.deltaCoverage.PE,
  supportZones: report.zones.filter((zone) => zone.side === 'S').length,
  resistanceZones: report.zones.filter((zone) => zone.side === 'R').length,
  zones: report.zones.map((zone) => ({ side: zone.side, rank: zone.rank, low: zone.low, high: zone.high, score: zone.score, persistence: zone.persistence })),
}, null, 2) + '\n');
