import assert from 'node:assert/strict';
import { createServer } from 'node:http';
import { createNseRelayServer, fetchNseArchive, nseArchiveUrl } from '../server/nse-relay.mjs';

const zip = new Uint8Array(1024);
zip.set([0x50, 0x4b, 0x03, 0x04]);

assert.match(nseArchiveUrl('2026-12-03'), /20261203_F_0000\.csv\.zip$/);
assert.throws(() => nseArchiveUrl('2026-02-31'), /valid calendar date/);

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

const invalidFetch = async () => new Response('<html>blocked</html>', { status: 200 });
await assert.rejects(() => fetchNseArchive('2026-12-03', invalidFetch), /non-ZIP/);

const server = createNseRelayServer({
  fetchImpl: async () => new Response(zip, { status: 200 }),
  allowedOrigins: ['https://kimi-sr-analyst.onrender.com'],
});
await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
const address = server.address();
const base = 'http://127.0.0.1:' + address.port;
try {
  const health = await fetch(base + '/healthz');
  assert.equal(health.status, 200);
  assert.equal((await health.json()).status, 'ok');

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
} finally {
  await new Promise((resolve, reject) => server.close((error) => error ? reject(error) : resolve()));
}

console.log('NSE relay tests passed');
