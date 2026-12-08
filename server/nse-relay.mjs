import { createServer } from 'node:http';
import { spawn } from 'node:child_process';
import { existsSync, readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { extname, join, resolve } from 'node:path';

const ARCHIVE_HOSTS = ['https://archives.nseindia.com', 'https://nsearchives.nseindia.com'];
const MAX_ZIP_BYTES = 25 * 1024 * 1024;
const MAX_DELTA_CSV_BYTES = 16 * 1024 * 1024;
const CACHE_TTL_MS = 24 * 60 * 60 * 1000;
const DEFAULT_ORIGINS = [
  'https://kimi-sr-analyst.onrender.com',
  'http://localhost:3000',
  'http://127.0.0.1:3000',
  'http://127.0.0.1:8735',
];

function parseDate(date) {
  if (!/^\d{4}-\d{2}-\d{2}$/.test(date || '')) throw new Error('Date must use YYYY-MM-DD format.');
  const parsed = new Date(date + 'T00:00:00.000Z');
  if (!Number.isFinite(parsed.getTime()) || parsed.toISOString().slice(0, 10) !== date) {
    throw new Error('Date is not a valid calendar date.');
  }
  return date;
}

export function nseArchiveUrl(date, host = ARCHIVE_HOSTS[0]) {
  const ymd = parseDate(date).replaceAll('-', '');
  return host + '/content/fo/BhavCopy_NSE_FO_0_0_0_' + ymd + '_F_0000.csv.zip';
}

export function nseContractDeltaUrl(date, host = ARCHIVE_HOSTS[0]) {
  const ddmmyyyy = parseDate(date).slice(8, 10) + parseDate(date).slice(5, 7) + parseDate(date).slice(0, 4);
  return host + '/content/fo/Contract_Delta_' + ddmmyyyy + '.csv';
}

export function contractDeltaFileName(date) {
  const iso = parseDate(date);
  return 'Contract_Delta_' + iso.slice(8, 10) + iso.slice(5, 7) + iso.slice(0, 4) + '.csv';
}

function contractDeltaCsvIsValid(bytes) {
  if (!(bytes instanceof Uint8Array) || bytes.byteLength < 100 || bytes.byteLength > MAX_DELTA_CSV_BYTES) return false;
  const sample = new TextDecoder('utf-8').decode(bytes.subarray(0, Math.min(bytes.byteLength, 4096))).replace(/^\\uFEFF/, '');
  if (/^\\s*</.test(sample)) return false;
  const header = sample.split(/\\r?\\n/, 1)[0].toLowerCase().replace(/[^a-z0-9,;|]/g, '');
  const has = (...names) => names.some((name) => header.includes(name));
  return has('date') && has('symbol') && has('expiryday', 'expirydate') &&
    has('strikeprice') && has('optiontype') && has('deltafactor');
}

export async function fetchNseContractDelta(date, fetchImpl = fetch) {
  parseDate(date);
  const failures = [];
  for (const host of ARCHIVE_HOSTS) {
    const url = nseContractDeltaUrl(date, host);
    for (let attempt = 1; attempt <= 2; attempt++) {
      const controller = new AbortController();
      const timeout = setTimeout(() => controller.abort(), 18000);
      try {
        const response = await fetchImpl(url, {
          method: 'GET',
          redirect: 'follow',
          cache: 'no-store',
          signal: controller.signal,
          headers: {
            'User-Agent': 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 Chrome/130.0.0.0 Safari/537.36',
            'Accept': 'text/csv, text/plain, */*',
            'Accept-Language': 'en-US,en;q=0.9',
            'Referer': 'https://www.nseindia.com/',
            'Origin': 'https://www.nseindia.com',
          },
        });
        if (!response.ok) {
          const detail = host + ' returned HTTP ' + response.status + ' (attempt ' + attempt + '/2)';
          failures.push(detail);
          relayLog('nse_delta_upstream_failure', { date, host, attempt, status: response.status });
          if (response.status === 404 || response.status === 403 || response.status === 410 || attempt === 2 ||
            !(response.status === 408 || response.status === 429 || response.status >= 500)) break;
          await wait(retryDelay(response, attempt));
          continue;
        }
        const buffer = await response.arrayBuffer();
        const bytes = new Uint8Array(buffer);
        if (!contractDeltaCsvIsValid(bytes)) {
          failures.push(host + ' returned an invalid Contract Delta CSV response');
          relayLog('nse_delta_upstream_failure', { date, host, attempt, error: 'invalid Contract Delta CSV', responseBytes: bytes.byteLength });
          break;
        }
        relayLog('nse_delta_upstream_success', { date, host, attempt, csvBytes: bytes.byteLength });
        return { bytes, source: host, url, fetchedAt: Date.now() };
      } catch (error) {
        const message = error instanceof Error ? error.message : String(error);
        failures.push(host + ' ' + message + ' (attempt ' + attempt + '/2)');
        relayLog('nse_delta_upstream_failure', { date, host, attempt, error: message });
        if (attempt < 2) await wait(Math.min(4000, attempt * 1500));
      } finally {
        clearTimeout(timeout);
      }
    }
  }
  const error = new Error(failures.join('; ') || 'No NSE Contract Delta archive host responded.');
  error.code = 'NSE_DELTA_UNAVAILABLE';
  error.details = failures;
  throw error;
}

function zipIsValid(bytes) {
  return bytes instanceof Uint8Array && bytes.byteLength >= 512 &&
    bytes.byteLength <= MAX_ZIP_BYTES && bytes[0] === 0x50 && bytes[1] === 0x4b &&
    (bytes[2] === 0x03 || bytes[2] === 0x05 || bytes[2] === 0x07);
}

function wait(ms) {
  return new Promise((resolvePromise) => setTimeout(resolvePromise, ms));
}

function retryDelay(response, attempt) {
  const retryAfter = response?.headers?.get('retry-after');
  if (retryAfter) {
    const seconds = Number(retryAfter);
    const dateDelay = Number.isFinite(seconds) ? seconds * 1000 : Date.parse(retryAfter) - Date.now();
    if (Number.isFinite(dateDelay) && dateDelay >= 0) return Math.min(8000, dateDelay);
  }
  return Math.min(4000, attempt * 1500);
}

function relayLog(event, details) {
  process.stdout.write(JSON.stringify({ event, ...details, timestamp: new Date().toISOString() }) + String.fromCharCode(10));
}

export async function fetchNseArchive(date, fetchImpl = fetch) {
  parseDate(date);
  const failures = [];
  let notFoundHosts = 0;
  for (const host of ARCHIVE_HOSTS) {
    const url = nseArchiveUrl(date, host);
    for (let attempt = 1; attempt <= 2; attempt++) {
      const controller = new AbortController();
      const timeout = setTimeout(() => controller.abort(), 18000);
      try {
        const response = await fetchImpl(url, {
          method: 'GET',
          redirect: 'follow',
          cache: 'no-store',
          signal: controller.signal,
          headers: {
            'User-Agent': 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/130.0.0.0 Safari/537.36',
            'Accept': 'application/zip, application/octet-stream, */*',
            'Accept-Language': 'en-US,en;q=0.9',
            'Referer': 'https://www.nseindia.com/',
            'Origin': 'https://www.nseindia.com',
          },
        });
        if (!response.ok) {
          const detail = host + ' returned HTTP ' + response.status + ' (attempt ' + attempt + '/2)';
          failures.push(detail);
          relayLog('nse_upstream_failure', { date, host, attempt, status: response.status });
          if (response.status === 404 || response.status === 410) notFoundHosts++;
          if (response.status === 404 || response.status === 403 || response.status === 410 || attempt === 2 ||
            !(response.status === 408 || response.status === 429 || response.status >= 500)) break;
          await wait(retryDelay(response, attempt));
          continue;
        }
        const buffer = await response.arrayBuffer();
        const bytes = new Uint8Array(buffer);
        if (!zipIsValid(bytes)) {
          failures.push(host + ' returned a non-ZIP or invalid-size response');
          relayLog('nse_upstream_failure', { date, host, attempt, error: 'non-ZIP or invalid-size response', responseBytes: bytes.byteLength });
          break;
        }
        relayLog('nse_upstream_success', { date, host, attempt, zipBytes: bytes.byteLength });
        return { bytes, source: host, url, fetchedAt: Date.now() };
      } catch (error) {
        const message = error instanceof Error ? error.message : String(error);
        failures.push(host + ' ' + message + ' (attempt ' + attempt + '/2)');
        relayLog('nse_upstream_failure', { date, host, attempt, error: message });
        if (attempt < 2) await wait(Math.min(4000, attempt * 1500));
      } finally {
        clearTimeout(timeout);
      }
    }
  }
  const error = new Error(failures.join('; ') || 'No NSE archive host responded.');
  error.code = notFoundHosts === ARCHIVE_HOSTS.length ? 'NSE_ARCHIVE_NOT_FOUND' : 'NSE_UPSTREAM_UNAVAILABLE';
  error.details = failures;
  throw error;
}

export function createNseRelayServer(options = {}) {
  const fetchImpl = options.fetchImpl || fetch;
  const allowedOrigins = new Set(options.allowedOrigins || (
    process.env.ALLOWED_ORIGINS || DEFAULT_ORIGINS.join(',')
  ).split(',').map((origin) => origin.trim()).filter(Boolean));
  const staticRoot = options.staticRoot ? resolve(options.staticRoot) : null;
  const cache = new Map();
  const inFlight = new Map();
  let cacheBytes = 0;

  const server = createServer(async (request, response) => {
    const origin = request.headers.origin;
    response.setHeader('Vary', 'Origin');
    if (origin && !allowedOrigins.has(origin)) {
      response.writeHead(403, { 'Content-Type': 'application/json; charset=utf-8' });
      response.end(JSON.stringify({ error: 'Origin is not allowed.' }));
      return;
    }
    if (origin) {
      response.setHeader('Access-Control-Allow-Origin', origin);
      response.setHeader('Access-Control-Allow-Methods', 'GET, OPTIONS');
      response.setHeader('Access-Control-Allow-Headers', 'Content-Type');
      response.setHeader('Access-Control-Expose-Headers', 'Content-Disposition, X-NSE-Source');
    }
    if (request.method === 'OPTIONS') {
      response.writeHead(204);
      response.end();
      return;
    }

    const pathname = new URL(request.url || '/', 'http://localhost').pathname;
    if (request.method === 'GET' && pathname === '/healthz') {
      response.writeHead(200, { 'Content-Type': 'application/json; charset=utf-8', 'Cache-Control': 'no-store' });
      response.end(JSON.stringify({ status: 'ok', service: 'nse-archive-relay' }));
      return;
    }
    if (request.method === 'GET' && pathname === '/api/nse/contract-delta') {
      let date;
      try {
        date = parseDate(new URL(request.url || '/', 'http://localhost').searchParams.get('date'));
      } catch (error) {
        response.writeHead(400, { 'Content-Type': 'application/json; charset=utf-8', 'Cache-Control': 'no-store' });
        response.end(JSON.stringify({ error: error instanceof Error ? error.message : String(error), code: 'INVALID_DATE' }));
        return;
      }
      try {
        const report = await fetchNseContractDelta(date, fetchImpl);
        const filename = contractDeltaFileName(date);
        response.writeHead(200, {
          'Content-Type': 'text/csv; charset=utf-8',
          'Content-Length': String(report.bytes.byteLength),
          'Content-Disposition': 'attachment; filename="' + filename + '"',
          'Cache-Control': 'private, max-age=300',
          'X-NSE-Source': report.source,
        });
        response.end(Buffer.from(report.bytes));
      } catch (error) {
        response.writeHead(502, { 'Content-Type': 'application/json; charset=utf-8', 'Cache-Control': 'no-store' });
        relayLog('nse_delta_request_failed', { date, code: error?.code || 'NSE_DELTA_UNAVAILABLE', details: Array.isArray(error?.details) ? error.details : [] });
        response.end(JSON.stringify({
          error: error instanceof Error ? error.message : String(error),
          code: error?.code || 'NSE_DELTA_UNAVAILABLE',
          date,
          details: Array.isArray(error?.details) ? error.details : [],
        }));
      }
      return;
    }


    if (request.method === 'GET' && staticRoot && !pathname.startsWith('/api/')) {
      let decodedPath = pathname;
      try { decodedPath = decodeURIComponent(pathname); } catch { /* invalid escapes fall back to the app shell */ }
      const relativePath = decodedPath === '/' ? 'index.html' : decodedPath.startsWith('/') ? decodedPath.slice(1) : decodedPath;
      const requestedPath = resolve(staticRoot, relativePath);
      const insideRoot = requestedPath === staticRoot || requestedPath.startsWith(staticRoot + '/');
      const hasAssetExtension = Boolean(extname(decodedPath));
      const filePath = insideRoot && existsSync(requestedPath)
        ? requestedPath
        : !hasAssetExtension ? join(staticRoot, 'index.html') : null;
      if (filePath && existsSync(filePath)) {
        const extension = extname(filePath).toLowerCase();
        const contentType = ({
          '.html': 'text/html; charset=utf-8',
          '.js': 'application/javascript; charset=utf-8',
          '.mjs': 'application/javascript; charset=utf-8',
          '.css': 'text/css; charset=utf-8',
          '.json': 'application/json; charset=utf-8',
          '.webmanifest': 'application/manifest+json; charset=utf-8',
          '.svg': 'image/svg+xml',
          '.png': 'image/png',
          '.jpg': 'image/jpeg',
          '.jpeg': 'image/jpeg',
          '.ico': 'image/x-icon',
          '.woff': 'font/woff',
          '.woff2': 'font/woff2',
        })[extension] || 'application/octet-stream';
        response.writeHead(200, {
          'Content-Type': contentType,
          'Cache-Control': extension === '.html' ? 'no-cache' : 'public, max-age=31536000, immutable',
        });
        response.end(readFileSync(filePath));
        return;
      }
    }

    if (request.method !== 'GET' || pathname !== '/api/nse/bhavcopy') {
      response.writeHead(404, { 'Content-Type': 'application/json; charset=utf-8' });
      response.end(JSON.stringify({ error: 'Route not found.' }));
      return;
    }

    const params = new URL(request.url || '/', 'http://localhost').searchParams;
    let date;
    try {
      date = parseDate(params.get('date'));
    } catch (error) {
      response.writeHead(400, { 'Content-Type': 'application/json; charset=utf-8' });
      response.end(JSON.stringify({ error: error instanceof Error ? error.message : String(error), code: 'INVALID_DATE' }));
      return;
    }

    try {
      let archive = cache.get(date);
      if (archive && Date.now() - archive.fetchedAt > CACHE_TTL_MS) {
        cacheBytes -= archive.bytes.byteLength;
        cache.delete(date);
        archive = null;
      }
      if (!archive) {
        let pending = inFlight.get(date);
        if (!pending) {
          pending = fetchNseArchive(date, fetchImpl);
          inFlight.set(date, pending);
        }
        try {
          archive = await pending;
          if (!cache.has(date)) {
            while (cacheBytes + archive.bytes.byteLength > 30 * 1024 * 1024 && cache.size) {
              const oldestKey = cache.keys().next().value;
              if (!oldestKey) break;
              const oldest = cache.get(oldestKey);
              cacheBytes -= oldest?.bytes.byteLength || 0;
              cache.delete(oldestKey);
            }
            cache.set(date, archive);
            cacheBytes += archive.bytes.byteLength;
          }
        } finally {
          if (inFlight.get(date) === pending) inFlight.delete(date);
        }
      }
      const filename = 'BhavCopy_NSE_FO_0_0_0_' + date.replaceAll('-', '') + '_F_0000.csv.zip';
      response.writeHead(200, {
        'Content-Type': 'application/zip',
        'Content-Length': String(archive.bytes.byteLength),
        'Content-Disposition': 'attachment; filename="' + filename + '"',
        'Cache-Control': 'private, max-age=300',
        'X-NSE-Source': archive.source,
      });
      response.end(Buffer.from(archive.bytes));
    } catch (error) {
      const code = error?.code || 'NSE_UPSTREAM_UNAVAILABLE';
      const status = code === 'NSE_ARCHIVE_NOT_FOUND' ? 404 : 502;
      response.writeHead(status, { 'Content-Type': 'application/json; charset=utf-8', 'Cache-Control': 'no-store' });
      relayLog('nse_request_failed', { date, code, details: Array.isArray(error?.details) ? error.details : [] });
      response.end(JSON.stringify({
        error: error instanceof Error ? error.message : String(error),
        code,
        date,
        details: Array.isArray(error?.details) ? error.details : [],
      }));
    }
  });
  return server;
}

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  const port = Number(process.env.PORT || 10000);
  const dist = resolve(process.cwd(), 'dist');
  const indexPath = join(dist, 'index.html');
  const server = createNseRelayServer({ staticRoot: dist });
  server.listen(port, '0.0.0.0', () => {
    process.stdout.write('KimiSR app/relay service listening on port ' + port + '\\n');
  });

  if (!existsSync(indexPath)) {
    process.stdout.write('Building KimiSR preview assets in the background\\n');
    const buildEnv = { ...process.env, NODE_OPTIONS: '--max-old-space-size=320' };
    const build = spawn('npm', ['run', 'build'], { stdio: 'inherit', env: buildEnv });
    build.on('error', (error) => {
      process.stderr.write('KimiSR preview build could not start: ' + error.message + '\\n');
    });
    build.on('close', (code) => {
      if (code === 0 && existsSync(indexPath)) {
        process.stdout.write('KimiSR preview assets are ready\\n');
      } else {
        process.stderr.write('KimiSR preview build failed with exit code ' + code + '; NSE relay remains available\\n');
      }
    });
  }
}
