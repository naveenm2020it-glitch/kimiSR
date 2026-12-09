import assert from 'node:assert/strict';
import { createServer } from 'node:http';
import { mkdtemp, writeFile, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { createNseRelayServer, fetchNseArchive, fetchNseContractDelta, fetchNseHistoricalContractDelta, fetchNseFoHolidayMaster, nseHolidayMasterUrl, nseHistoricalContractDeltaUrl, nseArchiveUrl, nseDailyReportsUrl, contractDeltaFileName } from '../server/nse-relay.mjs';

const latestDeltaCsv = [
  'date,symbol,expiryday,strikeprice,optiontype,deltafactor',
  '2026-12-08,NIFTY,2026-12-15,26000,CE,0.50',
  '2026-12-08,NIFTY,2026-12-15,26000,PE,-0.50',
].join('\\n') + '\\n';
const holidayUrl = new URL(nseHolidayMasterUrl(2026));
assert.equal(holidayUrl.origin, 'https://www.nseindia.com');
assert.equal(holidayUrl.pathname, '/api/holiday-master');
assert.equal(holidayUrl.searchParams.get('type'), 'trading');
assert.equal(holidayUrl.searchParams.get('year'), '2026');
const calendar = await fetchNseFoHolidayMaster(2026, async (url) => {
  assert.equal(String(url), nseHolidayMasterUrl(2026));
  return new Response(JSON.stringify({
    CM: [{ tradingDate: '15-Jan-2026', description: 'CM-only holiday' }],
    FO: [
      { tradingDate: '26-Jan-2026', weekDay: 'Monday', description: 'Republic Day' },
      { tradingDate: '08-Nov-2026', weekDay: 'Sunday', description: 'Diwali Laxmi Pujan Special Trading' },
    ],
  }), { status: 200, headers: { 'Content-Type': 'application/json' } });
});
assert.equal(calendar.segment, 'FO');
assert.deepEqual(calendar.holidays.map((item) => item.date), ['2026-01-26', '2026-11-08']);
assert.match(calendar.holidays[1].description, /Special Trading/);
await assert.rejects(
  () => fetchNseFoHolidayMaster(2026, async () => new Response(JSON.stringify({ CM: [] }), { status: 200 })),
  /did not contain an FO segment array/,
);
const historicalUrl = new URL(nseHistoricalContractDeltaUrl('2026-12-07'));
assert.equal(historicalUrl.origin, 'https://www.nseindia.com');
assert.equal(historicalUrl.pathname, '/api/reports');
assert.equal(historicalUrl.searchParams.get('date'), '07-Dec-2026');
assert.equal(historicalUrl.searchParams.get('type'), 'equity');
assert.equal(historicalUrl.searchParams.get('mode'), 'single');
assert.deepEqual(JSON.parse(historicalUrl.searchParams.get('archives')), [{
  name: 'F&O-NCL Contract Delta (csv)', type: 'archives', category: 'derivatives', section: 'equity',
}]);

const historicalDeltaCsv = [
  'date,symbol,expiryday,strikeprice,optiontype,deltafactor',
  '2026-12-07,NIFTY,2026-12-15,26000,CE,0.50',
  '2026-12-07,NIFTY,2026-12-15,26000,PE,-0.50',
  '2026-12-07,NIFTY,2026-12-29,26100,CE,0.42',
  '2026-12-07,NIFTY,2026-12-29,26100,PE,-0.58',
].join('\n') + '\n';
const numericDateDeltaCsv = [
  'Date,Symbol,Expiry Date,Strike Price,Option Type,Delta Factor',
  '07-12-2026,NIFTY,15-12-2026,26000,CE,0.50',
  '07-12-2026,NIFTY,15-12-2026,26000,PE,-0.50',
].join('\n') + '\n';
const numericDateDelta = await fetchNseHistoricalContractDelta('2026-12-07', async (url) => {
  if (String(url).startsWith('https://www.nseindia.com/api/reports?')) return new Response('not found', { status: 404 });
  if (String(url) === 'https://nsearchives.nseindia.com/content/nsccl/Contract_Delta_07122026.csv') {
    return new Response(numericDateDeltaCsv, { status: 200, headers: { 'content-type': 'text/csv' } });
  }
  return new Response('not found', { status: 404 });
});
assert.equal(numericDateDelta.tradeDate, '2026-12-07', 'DD-MM-YYYY trade dates must validate');

const metadataDownFallback = await fetchNseContractDelta('2026-12-07', async (url) => {
  if (String(url) === nseDailyReportsUrl('FO')) return new Response('upstream unavailable', { status: 503 });
  if (String(url).startsWith('https://www.nseindia.com/api/reports?')) return new Response('not found', { status: 404 });
  if (String(url) === 'https://nsearchives.nseindia.com/content/nsccl/Contract_Delta_07122026.csv') {
    return new Response(historicalDeltaCsv, { status: 200, headers: { 'content-type': 'text/csv' } });
  }
  return new Response('not found', { status: 404 });
});
assert.equal(metadataDownFallback.tradeDate, '2026-12-07', 'historical archive must work when Daily Reports metadata is unavailable');

const historicalApiSuccess = await fetchNseHistoricalContractDelta('2026-12-07', async (url) => {
  assert.equal(String(url), nseHistoricalContractDeltaUrl('2026-12-07'));
  return new Response(historicalDeltaCsv, {
    status: 200,
    headers: { 'content-type': 'text/csv' },
  });
});
assert.equal(historicalApiSuccess.tradeDate, '2026-12-07');
assert.equal(historicalApiSuccess.source, 'www.nseindia.com/api/reports');
assert.equal(new TextDecoder().decode(historicalApiSuccess.bytes), historicalDeltaCsv);

const historicalCalls = [];
const historicalDelta = await fetchNseHistoricalContractDelta('2026-12-07', async (url) => {
  historicalCalls.push(String(url));
  if (String(url).startsWith('https://www.nseindia.com/api/reports?')) return new Response('not found', { status: 404 });
  if (String(url) === 'https://nsearchives.nseindia.com/content/nsccl/Contract_Delta_07122026.csv') {
    return new Response(historicalDeltaCsv, { status: 200, headers: { 'content-type': 'text/csv' } });
  }
  return new Response('not found', { status: 404 });
});
assert.equal(historicalDelta.tradeDate, '2026-12-07');
assert.equal(new TextDecoder().decode(historicalDelta.bytes), historicalDeltaCsv);
assert.equal(historicalCalls.length, 2, 'historical Reports API miss should fall back to the exact-date official archive');

const wrongDateCalls = [];
await assert.rejects(
  () => fetchNseHistoricalContractDelta('2026-12-07', async (url) => {
    wrongDateCalls.push(String(url));
    if (String(url).startsWith('https://www.nseindia.com/api/reports?')) return new Response('not found', { status: 404 });
    if (String(url) === 'https://nsearchives.nseindia.com/content/nsccl/Contract_Delta_07122026.csv') {
      return new Response(latestDeltaCsv, { status: 200, headers: { 'content-type': 'text/csv' } });
    }
    return new Response('not found', { status: 404 });
  }),
  (error) => error.code === 'NSE_DELTA_ARCHIVE_UNAVAILABLE' && /not dated 2026-12-07/.test(error.message),
);
assert.equal(wrongDateCalls.length, 7, 'a wrong-date archive copy must never be accepted');

const historicalMissing = await fetchNseHistoricalContractDelta('2026-12-07', async () =>
  new Response('not found', { status: 404 }),
).then(() => null, (error) => error);
assert.equal(historicalMissing.code, 'NSE_DELTA_NOT_LISTED');

const exactFallbackCalls = [];
const exactFallback = await fetchNseContractDelta('2026-12-07', async (url) => {
  exactFallbackCalls.push(String(url));
  if (String(url) === nseDailyReportsUrl('FO')) {
    return new Response(JSON.stringify({
      CurrentDay: [{ displayName: 'F&O-NCL Contract Delta (csv)', fileActlName: 'Contract_Delta_08122026.csv', filePath: 'https://nsearchives.nseindia.com/content/nsccl/', tradingDate: '08-Dec-2026' }],
      PreviousDay: [],
    }), { status: 200 });
  }
  if (String(url).startsWith('https://www.nseindia.com/api/reports?')) return new Response('not found', { status: 404 });
  if (String(url) === 'https://nsearchives.nseindia.com/content/nsccl/Contract_Delta_07122026.csv') {
    return new Response(historicalDeltaCsv, { status: 200, headers: { 'content-type': 'text/csv' } });
  }
  return new Response('not found', { status: 404 });
});
assert.equal(exactFallback.tradeDate, '2026-12-07');
assert.equal(new TextDecoder().decode(exactFallback.bytes), historicalDeltaCsv);
assert.ok(exactFallbackCalls.some((url) => url.endsWith('/Contract_Delta_07122026.csv')));

const latestDelta = await fetchNseContractDelta('2026-12-09', async (url) => {
  if (String(url) === nseDailyReportsUrl('FO')) return new Response(JSON.stringify({
    CurrentDay: [{ displayName: 'F&O-NCL Contract Delta (csv)', fileActlName: 'Contract_Delta_08122026.csv', filePath: 'https://nsearchives.nseindia.com/content/fo/', tradingDate: '08-Dec-2026' }],
    PreviousDay: [],
  }), { status: 200 });
  return new Response(latestDeltaCsv, { status: 200, headers: { 'content-type': 'text/csv' } });
}, true);
assert.equal(latestDelta.tradeDate, '2026-12-08');
assert.equal(new TextDecoder().decode(latestDelta.bytes), latestDeltaCsv);

const zip = new Uint8Array(1024);
zip.set([0x50, 0x4b, 0x03, 0x04]);

assert.match(nseArchiveUrl('2026-12-03'), /20261203_F_0000\.csv\.zip$/);
assert.match(nseArchiveUrl('2024-07-08'), /20240708_F_0000\.csv\.zip$/);
assert.match(nseArchiveUrl('2024-07-05'), /DERIVATIVES\/2024\/JUL\/fo05JUL2024bhav\.csv\.zip$/);
assert.throws(() => nseArchiveUrl('2026-02-31'), /valid calendar date/);
assert.equal(nseDailyReportsUrl('FO'), 'https://www.nseindia.com/api/daily-reports?key=FO');
assert.equal(contractDeltaFileName('2026-12-03'), 'Contract_Delta_03122026.csv');

const hostCalls = [];
const fakeFetch = async (url) => {
  hostCalls.push(String(url));
  if (String(url).startsWith('https://archives.nseindia.com')) {
    return new Response('not found', { status: 404 });
  }
  return new Response(zip, { status: 200, headers: { 'content-type': 'application/zip' } });
};
const archive = await fetchNseArchive('2026-12-03', fakeFetch);
assert.equal(archive.bytes.byteLength, 1024);
assert.equal(archive.source, 'https://nsearchives.nseindia.com');
assert.equal(hostCalls.length, 2);

let transientAttempts = 0;
const retriedArchive = await fetchNseArchive('2026-12-03', async () => {
  transientAttempts++;
  if (transientAttempts === 1) return new Response('temporarily unavailable', { status: 503, headers: { 'retry-after': '0' } });
  return new Response(zip, { status: 200 });
});
assert.equal(retriedArchive.source, 'https://archives.nseindia.com');
assert.equal(transientAttempts, 2);

const deltaCsv = [
  'Date,Symbol,Expiry Day,Strike Price,Option Type,Delta Factor',
  '03-12-2026,NIFTY,31-12-2026,26000,CE,0.51',
  '03-12-2026,NIFTY,31-12-2026,26000,PE,-0.49',
  '03-12-2026,NIFTY,31-12-2026,26100,CE,0.43',
  '03-12-2026,NIFTY,31-12-2026,26100,PE,-0.57',
].join('\n');
const deltaMetadata = {
  CurrentDay: [{
    displayName: 'F&O-NCL Contract Delta (csv)',
    fileActlName: 'Contract_Delta_08122026.csv',
    filePath: 'https://nsearchives.nseindia.com/content/nsccl/',
    tradingDate: '08-Dec-2026',
  }],
  PreviousDay: [{
    displayName: 'F&O-NCL Contract Delta (csv)',
    fileActlName: 'Contract_Delta_03122026.csv',
    filePath: 'https://nsearchives.nseindia.in/content/nsccl/',
    tradingDate: '03-Dec-2026',
  }],
  FutureDay: [],
};
const deltaCalls = [];
const deltaReport = await fetchNseContractDelta('2026-12-03', async (url) => {
  deltaCalls.push(String(url));
  if (String(url) === nseDailyReportsUrl('FO')) return new Response(JSON.stringify(deltaMetadata), { status: 200 });
  if (String(url) === 'https://nsearchives.nseindia.in/content/nsccl/Contract_Delta_03122026.csv') {
    return new Response(String(url).includes('08122026') ? latestDeltaCsv : deltaCsv, { status: 200, headers: { 'content-type': 'text/csv' } });
  }
  return new Response('not found', { status: 404 });
});
assert.equal(deltaReport.bytes.byteLength, Buffer.byteLength(deltaCsv));
assert.equal(deltaReport.source, 'nsearchives.nseindia.in');
assert.deepEqual(deltaCalls, [
  nseDailyReportsUrl('FO'),
  'https://nsearchives.nseindia.in/content/nsccl/Contract_Delta_03122026.csv',
]);
await assert.rejects(
  () => fetchNseContractDelta('2026-12-03', async (url) =>
    String(url) === nseDailyReportsUrl('FO')
      ? new Response(JSON.stringify({ CurrentDay: [], PreviousDay: [] }), { status: 200 })
      : new Response('<html>blocked</html>', { status: 200 })),
  /no Daily Reports entry for Contract_Delta_03122026.csv/,
);
await assert.rejects(
  () => fetchNseContractDelta('2026-12-03', async (url) =>
    String(url) === nseDailyReportsUrl('FO')
      ? new Response(JSON.stringify(deltaMetadata), { status: 200 })
      : new Response('<html>blocked</html>', { status: 200 })),
  /invalid Contract Delta CSV/,
);

const invalidFetch = async () => new Response('<html>blocked</html>', { status: 200 });
await assert.rejects(() => fetchNseArchive('2026-12-03', invalidFetch), /non-ZIP/);

const staticRoot = await mkdtemp(join(tmpdir(), 'kimi-sr-preview-'));
await writeFile(join(staticRoot, 'index.html'), '<!doctype html><title>KimiSR preview</title>');
await writeFile(join(staticRoot, 'app.js'), 'window.kimiSRPreview = true;');
await writeFile(join(staticRoot, 'sw.js'), 'self.kimiSRWorker = true;');
await writeFile(join(staticRoot, 'registerSW.js'), 'window.kimiSRRegister = true;');
await writeFile(join(staticRoot, 'manifest.webmanifest'), '{}');
const server = createNseRelayServer({
  fetchImpl: async (url) => String(url) === nseHolidayMasterUrl(2026)
    ? new Response(JSON.stringify({
      CM: [{ tradingDate: '15-Jan-2026', description: 'CM-only holiday' }],
      FO: [
        { tradingDate: '26-Jan-2026', weekDay: 'Monday', description: 'Republic Day' },
        { tradingDate: '08-Nov-2026', weekDay: 'Sunday', description: 'Diwali Laxmi Pujan Special Trading' },
      ],
    }), { status: 200 })
    : String(url) === nseDailyReportsUrl('FO')
      ? new Response(JSON.stringify(deltaMetadata), { status: 200 })
    : String(url).startsWith('https://www.nseindia.com/api/reports?')
      ? new Response('not found', { status: 404 })
    : String(url).includes('Contract_Delta_08122026')
      ? new Response(latestDeltaCsv, { status: 200, headers: { 'content-type': 'text/csv' } })
      : String(url).includes('Contract_Delta_03122026')
        ? new Response(deltaCsv, { status: 200, headers: { 'content-type': 'text/csv' } })
        : String(url).includes('Contract_Delta_07122026')
          ? new Response('not found', { status: 404 })
          : new Response(zip, { status: 200 }),
  allowedOrigins: ['https://kimi-sr-analyst.onrender.com'],
  staticRoot,
});
await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
const address = server.address();
const base = 'http://127.0.0.1:' + address.port;
try {
  const health = await fetch(base + '/healthz');
  assert.equal(health.status, 200);
  assert.equal((await health.json()).status, 'ok');

  const appShell = await fetch(base + '/');
  assert.equal(appShell.status, 200);
  assert.equal(appShell.headers.get('cache-control'), 'no-cache, no-store, must-revalidate');
  assert.match(await appShell.text(), /KimiSR preview/);
  for (const asset of ['sw.js', 'registerSW.js', 'manifest.webmanifest']) {
    const response = await fetch(base + '/' + asset);
    assert.equal(response.headers.get('cache-control'), 'no-cache, no-store, must-revalidate', asset + ' must revalidate after deploy');
  }

  const appAsset = await fetch(base + '/app.js');
  assert.equal(appAsset.status, 200);
  assert.match(await appAsset.text(), /kimiSRPreview/);

  const appRoute = await fetch(base + '/reports');
  assert.equal(appRoute.status, 200);
  assert.match(await appRoute.text(), /KimiSR preview/);

  const holidayResponse = await fetch(base + '/api/nse/holiday-master?year=2026', {
    headers: { Origin: 'https://kimi-sr-analyst.onrender.com' },
  });
  assert.equal(holidayResponse.status, 200);
  assert.equal(holidayResponse.headers.get('access-control-allow-origin'), 'https://kimi-sr-analyst.onrender.com');
  const holidayPayload = await holidayResponse.json();
  assert.equal(holidayPayload.year, 2026);
  assert.equal(holidayPayload.segment, 'FO');
  assert.deepEqual(holidayPayload.holidays.map((item) => item.date), ['2026-01-26', '2026-11-08']);

  const invalidHolidayYear = await fetch(base + '/api/nse/holiday-master?year=2012');
  assert.equal(invalidHolidayYear.status, 400);

  const badDate = await fetch(base + '/api/nse/bhavcopy?date=2026-02-31', {
    headers: { Origin: 'https://kimi-sr-analyst.onrender.com' },
  });
  assert.equal(badDate.status, 400);

  const blocked = await fetch(base + '/api/nse/bhavcopy?date=2026-12-03', {
    headers: { Origin: 'https://not-allowed.example' },
  });
  assert.equal(blocked.status, 403);

  const downloaded = await fetch(base + '/api/nse/bhavcopy?date=2026-12-03', {
    headers: { Origin: 'https://kimi-sr-analyst.onrender.com' },
  });
  assert.equal(downloaded.status, 200);
  assert.equal(downloaded.headers.get('content-type'), 'application/zip');
  assert.equal(downloaded.headers.get('access-control-allow-origin'), 'https://kimi-sr-analyst.onrender.com');
  assert.deepEqual(new Uint8Array(await downloaded.arrayBuffer()), zip);

  const deltaDownloaded = await fetch(base + '/api/nse/contract-delta?date=2026-12-03', {
    headers: { Origin: 'https://kimi-sr-analyst.onrender.com' },
  });
  assert.equal(deltaDownloaded.status, 200);
  assert.match(deltaDownloaded.headers.get('content-type'), /text\/csv/);
  assert.equal(deltaDownloaded.headers.get('content-disposition'), 'attachment; filename="Contract_Delta_03122026.csv"');
  assert.equal(await deltaDownloaded.text(), deltaCsv);

  const latestDeltaDownloaded = await fetch(base + '/api/nse/contract-delta/latest?date=2026-12-09', {
    headers: { Origin: 'https://kimi-sr-analyst.onrender.com' },
  });
  assert.equal(latestDeltaDownloaded.status, 200);
  assert.equal(latestDeltaDownloaded.headers.get('x-nse-trade-date'), '2026-12-08');
  assert.equal(latestDeltaDownloaded.headers.get('content-disposition'), 'attachment; filename="Contract_Delta_08122026.csv"');
  assert.equal(await latestDeltaDownloaded.text(), latestDeltaCsv);

  const missingSelectedDelta = await fetch(base + '/api/nse/contract-delta?date=2026-12-07', {
    headers: { Origin: 'https://kimi-sr-analyst.onrender.com' },
  });
  assert.equal(missingSelectedDelta.status, 404);
  const missingDeltaBody = await missingSelectedDelta.json();
  assert.equal(missingDeltaBody.code, 'NSE_DELTA_NOT_LISTED');
  assert.match(missingDeltaBody.error, /no Daily Reports entry for Contract_Delta_07122026.csv/);
  assert.match(missingDeltaBody.details.join('; '), /Contract_Delta_08122026.csv/);

  const badDeltaDate = await fetch(base + '/api/nse/contract-delta?date=2026-02-31', {
    headers: { Origin: 'https://kimi-sr-analyst.onrender.com' },
  });
  assert.equal(badDeltaDate.status, 400);
} finally {
  await new Promise((resolve, reject) => server.close((error) => error ? reject(error) : resolve()));
  await rm(staticRoot, { recursive: true, force: true });
}

console.log('NSE relay tests passed');
