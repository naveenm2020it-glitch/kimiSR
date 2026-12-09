import { parseBhavcopy } from '../src/lib/bhavcopy.ts';
import { parseContractDelta } from '../src/lib/contractDelta.ts';
import { buildSellerFootprintReport } from '../src/lib/sellerFootprint.ts';
import { recentArchiveDates, isNseFoTradingSessionDate, NSE_UDIFF_START_DATE } from '../src/lib/nse.ts';

const base = (process.env.PREVIEW_URL || 'https://kimi-sr-contract-delta-relay-20261208.onrender.com').replace(/\/+$/, '');
const tradeDate = process.env.SELLER_SCAN_DATE || '2026-12-07';
const selectedExpiry = process.env.SELLER_SCAN_EXPIRY || '2026-12-15';
const candidateDates = recentArchiveDates(tradeDate, 45);

async function fetchResponse(url, label) {
  const response = await fetch(url, { cache: 'no-store' });
  if (!response.ok && response.status !== 404) {
    const body = (await response.text()).slice(0, 800);
    throw new Error(label + ' failed with HTTP ' + response.status + ': ' + body);
  }
  return response;
}

const calendarCache = new Map();
async function loadFoCalendar(year) {
  if (!calendarCache.has(year)) {
    const response = await fetchResponse(
      base + '/api/nse/holiday-master?year=' + encodeURIComponent(String(year)),
      'official NSE F&O holiday calendar ' + year,
    );
    if (!response.ok) throw new Error('Could not fetch official F&O holiday calendar for ' + year);
    const payload = await response.json();
    if (payload.segment !== 'FO' || payload.year !== year || !Array.isArray(payload.holidays)) {
      throw new Error('NSE relay returned invalid F&O holiday calendar for ' + year);
    }
    calendarCache.set(year, payload);
  }
  return calendarCache.get(year);
}

const days = [];
for (const date of candidateDates) {
  if (date < NSE_UDIFF_START_DATE || days.length >= 10) break;
  const calendar = await loadFoCalendar(Number(date.slice(0, 4)));
  if (!isNseFoTradingSessionDate(date, calendar.holidays)) {
    process.stdout.write(JSON.stringify({ date, skipped: 'NSE FO holiday calendar confirms no session' }) + '\\n');
    continue;
  }
  const response = await fetchResponse(
    base + '/api/nse/bhavcopy?date=' + encodeURIComponent(date),
    'UDiFF ' + date,
  );
  if (response.status === 404) {
    process.stdout.write(JSON.stringify({ date, skipped: 'NSE archive has no session file' }) + '\\n');
    continue;
  }
  const bytes = await response.arrayBuffer();
  const disposition = response.headers.get('content-disposition') || '';
  const fileMatch = disposition.match(/filename="?([^"]+)"?/i);
  const name = fileMatch?.[1] || 'BhavCopy_NSE_FO_0_0_0_' + date.replaceAll('-', '') + '_F_0000.csv.zip';
  const parsed = await parseBhavcopy(bytes, name, date);
  const nifty = parsed.day.contracts.filter((row) =>
    row.symbol === 'NIFTY' && row.expiry === selectedExpiry && (row.type === 'CE' || row.type === 'PE'),
  );
  const hasCalls = nifty.some((row) => row.type === 'CE');
  const hasPuts = nifty.some((row) => row.type === 'PE');
  if (!hasCalls || !hasPuts) {
    process.stdout.write(JSON.stringify({ date, skipped: 'selected expiry not listed', expiry: selectedExpiry }) + '\\n');
    continue;
  }
  days.push(parsed.day);
  process.stdout.write(JSON.stringify({ date, bytes: bytes.byteLength, niftySelectedExpiryRows: nifty.length }) + '\\n');
}
if (days.length < 5 || days[0]?.tradeDate !== tradeDate) {
  throw new Error('Need the selected signal date plus at least four earlier official sessions for expiry ' + selectedExpiry + '. Accepted: ' + days.map((day) => day.tradeDate).join(', '));
}

const unavailableResponse = await fetchResponse(
  base + '/api/nse/contract-delta?date=2026-12-06',
  'non-trading 06-Dec-2026 Contract Delta probe',
);
if (unavailableResponse.status !== 404) {
  throw new Error('Expected exact-date 404 for Sunday 06-Dec-2026 Contract Delta; got HTTP ' + unavailableResponse.status);
}
const unavailableBody = await unavailableResponse.json();
if (unavailableBody.code !== 'NSE_DELTA_NOT_LISTED') {
  throw new Error('The non-trading date was not classified as an absent report: ' + JSON.stringify(unavailableBody));
}

const deltaResponse = await fetchResponse(
  base + '/api/nse/contract-delta?date=' + encodeURIComponent(tradeDate),
  'exact-date Contract Delta for ' + tradeDate,
);
if (deltaResponse.status !== 200) {
  throw new Error('NSE has not exposed an exact-date Contract Delta for ' + tradeDate + ': ' + JSON.stringify(await deltaResponse.json()));
}
const deltaHeaderDate = deltaResponse.headers.get('x-nse-trade-date');
if (deltaHeaderDate !== tradeDate) {
  throw new Error('Contract Delta trade-date header mismatch: expected ' + tradeDate + ', got ' + deltaHeaderDate);
}
const disposition = deltaResponse.headers.get('content-disposition') || '';
const expectedFile = 'Contract_Delta_' + tradeDate.slice(8, 10) + tradeDate.slice(5, 7) + tradeDate.slice(0, 4) + '.csv';
if (!disposition.includes(expectedFile)) throw new Error('Delta filename does not match selected date: ' + disposition);
const deltaText = await deltaResponse.text();
const delta = parseContractDelta(deltaText, expectedFile, tradeDate);
days[0] = { ...days[0], contractDeltas: delta.rows };

const report = buildSellerFootprintReport(days, 'NIFTY', selectedExpiry);
if (report.tradeDate !== tradeDate) throw new Error('Engine ignored the user-selected trading date.');
if (report.expiry !== selectedExpiry) throw new Error('Engine ignored the user-selected expiry.');
if (report.historySessions < 5) throw new Error('Engine used fewer than five same-expiry history sessions.');
if (report.deltaCoverage.CE < 0.90 || report.deltaCoverage.PE < 0.90) {
  throw new Error('Selected expiry Delta coverage is incomplete: ' + JSON.stringify(report.deltaCoverage));
}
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
  acceptedDates: report.usedSessions,
  deltaRows: report.deltaRows,
  ceCoverage: report.deltaCoverage.CE,
  peCoverage: report.deltaCoverage.PE,
  supportZones: report.zones.filter((zone) => zone.side === 'S').length,
  resistanceZones: report.zones.filter((zone) => zone.side === 'R').length,
  zones: report.zones.map((zone) => ({ side: zone.side, rank: zone.rank, low: zone.low, high: zone.high, score: zone.score, persistence: zone.persistence })),
}, null, 2) + '\\n');
