import assert from 'node:assert/strict';
import { parseContractDelta } from '../src/lib/contractDelta';
import { contractDeltaOiShare, selectPublishedLevels } from '../src/lib/levels';

const report = [
  'Date,Symbol,Expiry Day,Strike Price,Option Type,Delta Factor',
  '08-12-2026,NIFTY,31-12-2026,105,CE,0.05',
  '08-12-2026,NIFTY,31-12-2026,110,CE,0.90',
  '08-12-2026,NIFTY,31-12-2026,115,CE,0.95',
  '08-12-2026,NIFTY,31-12-2026,105,PE,-0.95',
  '08-12-2026,NIFTY,31-12-2026,110,PE,-0.90',
  '08-12-2026,NIFTY,31-12-2026,115,PE,-0.05',
  '08-12-2026,NIFTY,31-12-2026,0,FF,1.00',
].join('\n');

const parsed = parseContractDelta(report, 'Contract_Delta_08122026.csv', '2026-12-08');
assert.equal(parsed.tradeDate, '2026-12-08');
assert.equal(parsed.rows.length, 6, 'FF futures rows are ignored; CE/PE rows are retained');
assert.equal(parsed.rows.find((row) => row.optionType === 'CE' && row.strike === 110)?.deltaFactor, 0.9);

assert.throws(
  () => parseContractDelta(report, 'wrong-date.csv', '2026-12-09'),
  /not requested/,
  'stale or wrong-date NSE files must be rejected',
);
assert.throws(
  () => parseContractDelta(report.replace(',0.90\n', ',1.90\n'), 'bad-delta.csv', '2026-12-08'),
  /invalid strike or delta factor/,
  'delta factors outside the documented [-1, 1] range must be rejected',
);
assert.throws(
  () => parseContractDelta(report.replace(
    '08-12-2026,NIFTY,31-12-2026,115,CE,0.95',
    '08-12-2026,NIFTY,31-12-2026,110,CE,0.95',
  ), 'duplicate.csv', '2026-12-08'),
  /duplicate contract/,
  'duplicate contract rows must be rejected',
);

const base = {
  tradeDate: '2026-12-08',
  symbol: 'NIFTY',
  expiry: '2026-12-31',
  fut: { open: 100, high: 105, low: 95, close: 100, prevClose: 99, volume: 1000, oi: 5000, oiChg: 100 },
  prevFut: null,
  nextFut: null,
  strikes: [
    { strike: 90, ceOi: 0, peOi: 1000, ceOiChg: 0, peOiChg: 100, ceVol: 0, peVol: 500, ceClose: null, peClose: 4 },
    { strike: 95, ceOi: 0, peOi: 800, ceOiChg: 0, peOiChg: 50, ceVol: 0, peVol: 400, ceClose: null, peClose: 6 },
    { strike: 105, ceOi: 1000, peOi: 0, ceOiChg: 100, peOiChg: 0, ceVol: 500, peVol: 0, ceClose: 6, peClose: null },
    { strike: 110, ceOi: 1500, peOi: 0, ceOiChg: 200, peOiChg: 0, ceVol: 700, peVol: 0, ceClose: 4, peClose: null },
    { strike: 115, ceOi: 900, peOi: 0, ceOiChg: 50, peOiChg: 0, ceVol: 300, peVol: 0, ceClose: 2, peClose: null },
  ],
  close: 100,
  prevClose: 99,
  maxPain: 100,
  daysToExpiry: 23,
  availableExpiries: ['2026-12-31'],
};

const candidates = [
  { level: 95, side: 'S', source: 'Put OI wall' },
  { level: 90, side: 'S', source: 'Secondary put OI wall' },
  { level: 105, side: 'R', source: 'Call OI wall' },
  { level: 110, side: 'R', source: 'Secondary call OI wall' },
  { level: 115, side: 'R', source: 'Call OI addition' },
];
const baseline = selectPublishedLevels(base, candidates);
const deltaSnapshot = {
  ...base,
  deltaCoverage: { eligible: 3, matched: 3, complete: true },
  strikes: base.strikes.map((strike) => {
    const row = parsed.rows.find((item) => item.optionType === 'CE' && item.strike === strike.strike);
    return row ? { ...strike, ceDeltaFactor: Math.abs(row.deltaFactor), ceDeltaOi: strike.ceOi * Math.abs(row.deltaFactor) } : strike;
  }),
};
const withDelta = selectPublishedLevels(deltaSnapshot, candidates);
const support95Before = baseline.scored.find((row) => row.side === 'S' && row.level === 95)?.score;
const support95After = withDelta.scored.find((row) => row.side === 'S' && row.level === 95)?.score;
assert.equal(support95After, support95Before, 'S1/S2 support scores must remain unchanged by call-side delta data');

const resistance110Before = baseline.scored.find((row) => row.side === 'R' && row.level === 110)?.score;
const resistance110After = withDelta.scored.find((row) => row.side === 'R' && row.level === 110)?.score;
assert.notEqual(resistance110After, resistance110Before, 'R1/R2 resistance scores must use official delta OI when coverage is complete');
assert.ok(contractDeltaOiShare(candidates[3], deltaSnapshot) > 0);
assert.equal(contractDeltaOiShare(candidates[0], deltaSnapshot), null, 'support candidates must never consume call-side delta');
assert.equal(contractDeltaOiShare(candidates[3], { ...deltaSnapshot, deltaCoverage: { eligible: 3, matched: 2, complete: false } }), null, 'incomplete delta coverage must fall back to the base resistance score');

console.log('Contract Delta parser and R1/R2-only scoring tests passed');
