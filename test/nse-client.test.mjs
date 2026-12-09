import assert from 'node:assert/strict';
import { fetchOfficialLatestContractDelta } from '../src/lib/nse.ts';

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
  console.log('NSE client Contract Delta filename-date fallback test passed');
} finally {
  globalThis.fetch = originalFetch;
}
