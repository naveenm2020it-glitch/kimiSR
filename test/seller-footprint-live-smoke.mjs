import { parseBhavcopy } from '../src/lib/bhavcopy.ts';
import { parseContractDelta } from '../src/lib/contractDelta.ts';
import { buildSellerFootprintReport } from '../src/lib/sellerFootprint.ts';

const base = (process.env.PREVIEW_URL || 'https://kimi-sr-contract-delta-relay-20261208.onrender.com').replace(/\/+$/, '');
const dates = [
  '2026-12-08', '2026-12-07', '2026-12-04', '2026-12-03', '2026-12-02',
  '2026-12-01', '2026-11-30', '2026-11-27', '2026-11-26', '2026-11-25',
];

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
  const nifty = parsed.day.contracts.filter((row) => row.symbol === 'NIFTY' && (row.type === 'CE' || row.type === 'PE'));
  if (!nifty.some((row) => row.type === 'CE') || !nifty.some((row) => row.type === 'PE')) {
    throw new Error('UDiFF ' + date + ' does not contain NIFTY CE and PE contracts.');
  }
  days.push(parsed.day);
  process.stdout.write(JSON.stringify({ date, bytes: bytes.byteLength, niftyOptionRows: nifty.length }) + '\n');
}

const deltaDate = dates[0];
const deltaResponse = await fetchOk(base + '/api/nse/contract-delta?date=' + encodeURIComponent(deltaDate), 'Contract Delta ' + deltaDate);
const deltaText = await deltaResponse.text();
const delta = parseContractDelta(
  deltaText,
  'Contract_Delta_' + deltaDate.slice(8, 10) + deltaDate.slice(5, 7) + deltaDate.slice(0, 4) + '.csv',
  deltaDate,
);
const latestExpiry = [...new Set(days[0].contracts.filter((row) => row.symbol === 'NIFTY' && (row.type === 'CE' || row.type === 'PE') && row.expiry > deltaDate).map((row) => row.expiry))].sort()[0];
const deltaNifty = delta.rows.filter((row) => row.symbol === 'NIFTY');
process.stdout.write(JSON.stringify({
  latestExpiry,
  deltaRows: delta.rows.length,
  deltaNiftyRows: deltaNifty.length,
  deltaExpirySamples: [...new Set(deltaNifty.map((row) => row.expiry))].slice(0, 10),
  deltaSample: deltaNifty.slice(0, 3),
}, null, 2) + '\\n');
days[0] = { ...days[0], contractDeltas: delta.rows };
const report = buildSellerFootprintReport(days, 'NIFTY');
process.stdout.write(JSON.stringify({
  result: 'PASS',
  tradeDate: report.tradeDate,
  forDate: report.forDate,
  expiry: report.expiry,
  sessionsUsed: report.historySessions,
  deltaRows: report.deltaRows,
  ceCoverage: report.deltaCoverage.CE,
  peCoverage: report.deltaCoverage.PE,
  supportZones: report.zones.filter((zone) => zone.side === 'S').length,
  resistanceZones: report.zones.filter((zone) => zone.side === 'R').length,
  zones: report.zones.map((zone) => ({ side: zone.side, rank: zone.rank, low: zone.low, high: zone.high, score: zone.score, persistence: zone.persistence })),
}, null, 2) + '\n');
