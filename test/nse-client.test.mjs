import assert from 'node:assert/strict';
import { fetchOfficialContractDelta, fetchOfficialLatestContractDelta, fetchNseFoHolidayCalendar, recentArchiveDates, isNseFoCalendarCovered, isNseFoTradingSessionDate, MIN_SELLER_FOOTPRINT_DATE } from '../src/lib/nse.ts';

const csv = [
  'date,symbol,expiryday,strikeprice,optiontype,deltafactor',
  '2026-12-08,NIFTY,2026-12-15,26000,CE,0.50',
  '2026-12-08,NIFTY,2026-12-15,26000,PE,-0.50',
].join('\\n') + '\\n';

assert.equal(MIN_SELLER_FOOTPRINT_DATE, '2024-07-15');
assert.equal(isNseFoCalendarCovered('2024-07-14'), false);
assert.equal(isNseFoCalendarCovered('2024-07-15'), true);
assert.deepEqual(recentArchiveDates('2026-12-07', 4), [
  '2026-12-07', '2026-12-06', '2026-12-05', '2026-12-04',
], 'archive history must inspect calendar days so special weekend sessions can be discovered');

const originalFetch = globalThis.fetch;
try {
  globalThis.fetch = async (url) => {
    assert.match(String(url), /\\/api\\/nse\\/holiday-master\\?year=2024$/);
    return new Response(JSON.stringify({
      year: 2024,
      segment: 'FO',
      holidays: [
        { date: '2024-01-26', description: 'Republic Day', weekDay: 'Friday' },
        { date: '2024-03-02', description: 'Special Live Trading Session', weekDay: 'Saturday' },
      ],
      source: 'https://www.nseindia.com/api/holiday-master?type=trading&year=2024',
    }), { status: 200, headers: { 'Content-Type': 'application/json' } });
  };
  const foCalendar = await fetchNseFoHolidayCalendar(2024);
  assert.equal(isNseFoTradingSessionDate('2024-01-26', foCalendar.holidays), false);
  assert.equal(isNseFoTradingSessionDate('2024-01-25', foCalendar.holidays), true);
  assert.equal(isNseFoTradingSessionDate('2024-01-27', foCalendar.holidays), false);
  assert.equal(isNseFoTradingSessionDate('2024-03-02', foCalendar.holidays), true, 'special Saturday must be retained');
} finally {
  globalThis.fetch = originalFetch;
}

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
  globalThis.fetch = async () => new Response(JSON.stringify({
    error: 'NSE historical Contract Delta archive could not verify Contract_Delta_07122026.csv.',
    code: 'NSE_DELTA_ARCHIVE_UNAVAILABLE',
    date: '2026-12-07',
    details: ['nsearchives.nseindia.com/content/nsccl/Contract_Delta_07122026.csv returned HTTP 403'],
  }), { status: 502, headers: { 'Content-Type': 'application/json' } });
  const archiveUnavailable = await fetchOfficialContractDelta('2026-12-07', () => {
    throw new Error('archive errors must not reach CSV validation');
  });
  assert.equal(archiveUnavailable.ok, false);
  assert.match(archiveUnavailable.error, /could not verify the official historical Contract Delta archive for 2026-12-07/);
  assert.match(archiveUnavailable.error, /No later report was substituted/);
  console.log('NSE client exact-date missing-report and historical archive error tests passed');

} finally {
  globalThis.fetch = originalFetch;
}
