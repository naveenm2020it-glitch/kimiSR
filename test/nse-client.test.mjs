import assert from 'node:assert/strict';
import { fetchOfficialContractDelta, fetchOfficialLatestContractDelta } from '../src/lib/nse.ts';

const csv = [
  'date,symbol,expiryday,strikeprice,optiontype,deltafactor',
  '2026-12-08,NIFTY,2026-12-15,26000,CE,0.50',
  '2026-12-08,NIFTY,2026-12-15,26000,PE,-0.50',
].join('\\n') + '\\n';

const originalFetch = globalThis.fetch;
try {
  globalThis.fetch = async () => new Response(csv, {
    status: 200,
    headers: {
      'Content-Type': 'text/csv',
      'Content-Disposition': 'attachment; filename="Contract_Delta_08122026.csv"',
    },
  });
  let validatedDate = '';
  const result = await fetchOfficialLatestContractDelta('2026-12-09', (text, tradeDate) => {
    assert.equal(text, csv);
    validatedDate = tradeDate;
  });
  assert.equal(result.ok, true);
  assert.equal(result.tradeDate, '2026-12-08');
  assert.equal(validatedDate, '2026-12-08');

  globalThis.fetch = async () => new Response(JSON.stringify({
    error: 'NSE Daily Reports does not currently list Contract_Delta_07122026.csv for 2026-12-07.',
    code: 'NSE_DELTA_NOT_LISTED',
    date: '2026-12-07',
    details: ['Contract_Delta_08122026.csv (08-Dec-2026)'],
  }), { status: 404, headers: { 'Content-Type': 'application/json' } });
  const unavailable = await fetchOfficialContractDelta('2026-12-07', () => {
    throw new Error('A missing report must not reach the CSV validator');
  });
  assert.equal(unavailable.ok, false);
  assert.match(unavailable.error, /has not published a Contract Delta report for your selected trading date 2026-12-07/);
  assert.match(unavailable.error, /Contract_Delta_08122026.csv \(08-Dec-2026\)/);
  assert.match(unavailable.error, /later report cannot be used/);
  console.log('NSE client exact-date missing-report message test passed');

} finally {
  globalThis.fetch = originalFetch;
}
