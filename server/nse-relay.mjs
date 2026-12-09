import { createServer } from 'node:http';
import { existsSync, readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { extname, join, resolve } from 'node:path';

const ARCHIVE_HOSTS = ['https://archives.nseindia.com', 'https://nsearchives.nseindia.com'];
function isOfficialNseHost(hostname) {
  return hostname === 'nseindia.com' || hostname.endsWith('.nseindia.com') ||
    hostname === 'nseindia.in' || hostname.endsWith('.nseindia.in');
}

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
  const iso = parseDate(date);
  const ymd = iso.replaceAll('-', '');
  if (iso >= '2024-07-08') {
    return host + '/content/fo/BhavCopy_NSE_FO_0_0_0_' + ymd + '_F_0000.csv.zip';
  }
  const d = new Date(iso + 'T00:00:00.000Z');
  const dd = iso.slice(8, 10);
  const yyyy = iso.slice(0, 4);
  const month = d.toLocaleString('en-US', { month: 'short', timeZone: 'UTC' }).toUpperCase();
  return host + '/content/historical/DERIVATIVES/' + yyyy + '/' + month + '/fo' + dd + month + yyyy + 'bhav.csv.zip';
}

export function nseDailyReportsUrl(segment = 'FO') {
  if (!['FO', 'CM'].includes(segment)) throw new RangeError('Unsupported NSE daily-report segment.');
  return 'https://www.nseindia.com/api/daily-reports?key=' + segment;
}

export function nseHolidayMasterUrl(year) {
  const numericYear = Number(year);
  if (!Number.isInteger(numericYear) || numericYear < 2013 || numericYear > 2099) {
    throw new RangeError('NSE holiday-master year must be between 2013 and 2099.');
  }
  return 'https://www.nseindia.com/api/holiday-master?type=trading&year=' + numericYear;
}

/** Read the official F&O segment holiday calendar; keep special-session descriptions intact. */
export async function fetchNseFoHolidayMaster(year, fetchImpl = fetch) {
  const url = nseHolidayMasterUrl(year);
  const controller = new AbortController();
  const timeout = setTimeout(() => controller.abort(), 15000);
  let response;
  try {
    response = await fetchImpl(url, {
      method: 'GET',
      redirect: 'follow',
      cache: 'no-store',
      signal: controller.signal,
      headers: {
        'User-Agent': 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 Chrome/130.0.0.0 Safari/537.36',
        'Accept': 'application/json, text/plain, */*',
        'Accept-Language': 'en-US,en;q=0.9',
        'Referer': 'https://www.nseindia.com/resources/exchange-communication-holidays',
        'Origin': 'https://www.nseindia.com',
      },
    });
  } finally {
    clearTimeout(timeout);
  }
  if (!response.ok) {
    const error = new Error('NSE F&O holiday-master returned HTTP ' + response.status + ' for ' + year + '.');
    error.code = 'NSE_HOLIDAY_CALENDAR_UNAVAILABLE';
    error.details = [url + ': HTTP ' + response.status];
    throw error;
  }
  let payload;
  try { payload = await response.json(); }
  catch {
    const error = new Error('NSE F&O holiday-master response was not valid JSON for ' + year + '.');
    error.code = 'NSE_HOLIDAY_CALENDAR_INVALID';
    throw error;
  }
  if (!Array.isArray(payload?.FO)) {
    const error = new Error('NSE holiday-master response did not contain an FO segment array for ' + year + '.');
    error.code = 'NSE_HOLIDAY_CALENDAR_INVALID';
    error.details = Object.keys(payload || {});
    throw error;
  }
  const holidays = payload.FO.map((item) => ({
    date: reportDateToISO(item?.tradingDate),
    description: String(item?.description || ''),
    weekDay: String(item?.weekDay || ''),
  })).filter((item) => item.date);
  return { year: Number(year), segment: 'FO', holidays, source: url, fetchedAt: Date.now() };
}

export function contractDeltaFileName(date) {
  const iso = parseDate(date);
  return 'Contract_Delta_' + iso.slice(8, 10) + iso.slice(5, 7) + iso.slice(0, 4) + '.csv';
}

function reportDateToISO(value) {
  const raw = String(value || '').trim();
  const match = raw.match(/^(\d{1,2})-([A-Za-z]{3})-(\d{4})$/);
  if (!match) {
    const numeric = raw.match(/^(\d{1,2})[-/](\d{1,2})[-/](\d{4})$/);
    if (!numeric) return null;
    const iso = numeric[3] + '-' + numeric[2].padStart(2, '0') + '-' + numeric[1].padStart(2, '0');
    const date = new Date(iso + 'T00:00:00Z');
    return Number.isFinite(date.getTime()) && date.toISOString().slice(0, 10) === iso ? iso : null;
  }
  const month = 'JANFEBMARAPRMAYJUNJULAUGSEPOCTNOVDEC'.indexOf(match[2].toUpperCase()) / 3 + 1;
  if (!Number.isInteger(month)) return null;
  const iso = match[3] + '-' + String(month).padStart(2, '0') + '-' + match[1].padStart(2, '0');
  const date = new Date(iso + 'T00:00:00Z');
  return Number.isFinite(date.getTime()) && date.toISOString().slice(0, 10) === iso ? iso : null;
}

function contractDeltaCsvIsValid(bytes) {
  if (!(bytes instanceof Uint8Array) || bytes.byteLength < 100 || bytes.byteLength > MAX_DELTA_CSV_BYTES) return false;
  let sample = new TextDecoder('utf-8').decode(bytes.subarray(0, Math.min(bytes.byteLength, 4096)));
  if (sample.charCodeAt(0) === 0xfeff) sample = sample.slice(1);
  if (/^\s*</.test(sample)) return false;
  const header = sample.split(/\r?\n/, 1)[0].toLowerCase().replace(/[^a-z0-9,;|]/g, '');
  const has = (...names) => names.some((name) => header.includes(name));
  return has('date') && has('symbol') && has('expiryday', 'expirydate') &&
    has('strikeprice') && has('optiontype') && has('deltafactor');
}

function contractDeltaCsvMatchesTradeDate(bytes, requestedDate) {
  const lines = new TextDecoder('utf-8').decode(bytes.subarray(0, Math.min(bytes.byteLength, 65536)))
    .replace(/^\uFEFF/, '').split(/\r?\n/).filter((line) => line.trim() !== '');
  if (lines.length < 2) return false;
  const header = lines[0];
  const delimiter = [',', '|', ';'].sort((a, b) => header.split(b).length - header.split(a).length)[0];
  const headers = header.split(delimiter).map((value) => value.trim().replace(/^"|"$/g, '').toLowerCase().replace(/[^a-z0-9]/g, ''));
  const dateIndex = headers.findIndex((value) => ['date', 'tradedate', 'positiontradedate', 'bizdt'].includes(value));
  if (dateIndex < 0) return false;
  const row = lines[1].split(delimiter).map((value) => value.trim().replace(/^"|"$/g, ''));
  const rawDate = row[dateIndex] || '';
  const isoDate = /^\d{4}-\d{2}-\d{2}$/.test(rawDate) ? rawDate : reportDateToISO(rawDate);
  return isoDate === requestedDate;
}

/** Official NSE Historical Reports API request for one exact Contract Delta date. */
export function nseHistoricalContractDeltaUrl(date) {
  const iso = parseDate(date);
  const parsed = new Date(iso + 'T00:00:00.000Z');
  const dateLabel = iso.slice(8, 10) + '-' +
    parsed.toLocaleString('en-US', { month: 'short', timeZone: 'UTC' }) + '-' + iso.slice(0, 4);
  const archives = [{
    name: 'F&O-NCL Contract Delta (csv)',
    type: 'archives',
    category: 'derivatives',
    section: 'equity',
  }];
  const url = new URL('https://www.nseindia.com/api/reports');
  url.searchParams.set('archives', JSON.stringify(archives));
  url.searchParams.set('date', dateLabel);
  url.searchParams.set('type', 'equity');
  url.searchParams.set('mode', 'single');
  return url.href;
}

/** Historical Reports API first; exact-date archive URL checks are secondary. */
export async function fetchNseHistoricalContractDelta(date, fetchImpl = fetch) {
  const requestedDate = parseDate(date);
  const fileName = contractDeltaFileName(requestedDate);
  const historicalUrl = nseHistoricalContractDeltaUrl(requestedDate);
  const failures = [];
  let notFound = 0;
  const requestHeaders = {
    'User-Agent': 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 Chrome/130.0.0.0 Safari/537.36',
    'Accept': 'text/csv, application/octet-stream, */*',
    'Accept-Language': 'en-US,en;q=0.9',
    'Referer': 'https://www.nseindia.com/all-reports-derivatives',
    'Origin': 'https://www.nseindia.com',
  };
  const historicalController = new AbortController();
  const historicalTimeout = setTimeout(() => historicalController.abort(), 18000);
  try {
    const response = await fetchImpl(historicalUrl, {
      method: 'GET',
      redirect: 'follow',
      cache: 'no-store',
      signal: historicalController.signal,
      headers: requestHeaders,
    });
    if (response.url) {
      const finalUrl = new URL(response.url);
      if (finalUrl.protocol !== 'https:' || !isOfficialNseHost(finalUrl.hostname)) {
        failures.push('NSE Historical Reports API redirected outside the official NSE domain');
      }
    }
    if (response.ok && (!response.url || isOfficialNseHost(new URL(response.url).hostname))) {
      const bytes = new Uint8Array(await response.arrayBuffer());
      if (contractDeltaCsvIsValid(bytes) && contractDeltaCsvMatchesTradeDate(bytes, requestedDate)) {
        relayLog('nse_delta_historical_api_success', {
          date: requestedDate, fileName, url: response.url || historicalUrl, bytes: bytes.byteLength,
        });
        return { bytes, source: 'www.nseindia.com/api/reports', url: response.url || historicalUrl, fetchedAt: Date.now(), tradeDate: requestedDate };
      }
      failures.push('NSE Historical Reports API returned a non-CSV response or a CSV not dated ' + requestedDate);
    }
    if (!response.ok) {
      if (response.status === 404 || response.status === 410) notFound++;
      else failures.push('NSE Historical Reports API returned HTTP ' + response.status);
    }
  } catch (error) {
    failures.push('NSE Historical Reports API ' + (error instanceof Error ? error.message : String(error)));
  } finally {
    clearTimeout(historicalTimeout);
  }

  const hosts = ['nsearchives.nseindia.com', 'nsearchives.nseindia.in', 'archives.nseindia.com'];
  const folders = ['content/nsccl/', 'content/fo/'];
  for (const folder of folders) {
    for (const hostname of hosts) {
      const url = 'https://' + hostname + '/' + folder + fileName;
      const controller = new AbortController();
      const timeout = setTimeout(() => controller.abort(), 8000);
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
            'Referer': 'https://www.nseindia.com/all-reports-derivatives',
            'Origin': 'https://www.nseindia.com',
          },
        });
        if (response.url) {
          const finalUrl = new URL(response.url);
          if (finalUrl.protocol !== 'https:' || !isOfficialNseHost(finalUrl.hostname)) {
            failures.push(hostname + '/' + folder + ' redirected outside the official NSE archive');
            continue;
          }
        }
        if (!response.ok) {
          if (response.status === 404 || response.status === 410) {
            notFound++;
            relayLog('nse_delta_archive_not_found', { date: requestedDate, host: hostname, folder, status: response.status });
          } else {
            failures.push(hostname + '/' + folder + ' returned HTTP ' + response.status);
          }
          continue;
        }
        const bytes = new Uint8Array(await response.arrayBuffer());
        if (!contractDeltaCsvIsValid(bytes)) {
          failures.push(hostname + '/' + folder + ' returned an invalid Contract Delta CSV');
          continue;
        }
        if (!contractDeltaCsvMatchesTradeDate(bytes, requestedDate)) {
          failures.push(hostname + '/' + folder + ' returned a CSV whose first data row is not dated ' + requestedDate);
          continue;
        }
        relayLog('nse_delta_archive_success', { date: requestedDate, host: hostname, folder, fileName, bytes: bytes.byteLength });
        return { bytes, source: hostname, url, fetchedAt: Date.now(), tradeDate: requestedDate };
      } catch (error) {
        failures.push(hostname + '/' + folder + ' ' + (error instanceof Error ? error.message : String(error)));
      } finally {
        clearTimeout(timeout);
      }
    }
  }
  const error = new Error(failures.length
    ? 'Official historical Contract Delta archive could not be verified: ' + failures.join('; ')
    : fileName + ' was not found in the official NSE historical archive locations.');
  error.code = notFound === hosts.length * folders.length + 1 && failures.length === 0
    ? 'NSE_DELTA_NOT_LISTED'
    : 'NSE_DELTA_ARCHIVE_UNAVAILABLE';
  error.details = failures.length ? failures : [fileName + ' not found in NSE Historical Reports API or official archive locations'];
  throw error;
}

/**
 * Fetch the real NSE EOD Contract Delta filename from the official Daily Reports
 * metadata endpoint, then download only that metadata-listed file. NSE's API
 * exposes CurrentDay and PreviousDay; older dates fail closed and use the app's
 * original resistance scoring fallback.
 */
export async function fetchNseContractDelta(date, fetchImpl = fetch, latestAvailable = false) {
  const requestedDate = parseDate(date);
  const expectedName = contractDeltaFileName(requestedDate);
  const metadataUrl = nseDailyReportsUrl('FO');
  const metadataController = new AbortController();
  const metadataTimeout = setTimeout(() => metadataController.abort(), 20000);
  let metadataResponse;
  try {
    metadataResponse = await fetchImpl(metadataUrl, {
      method: 'GET',
      redirect: 'follow',
      cache: 'no-store',
      signal: metadataController.signal,
      headers: {
        'User-Agent': 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 Chrome/130.0.0.0 Safari/537.36',
        'Accept': 'application/json, text/plain, */*',
        'Accept-Language': 'en-US,en;q=0.9',
        'Referer': 'https://www.nseindia.com/all-reports-derivatives',
        'Origin': 'https://www.nseindia.com',
      },
    });
  } catch (metadataError) {
    if (!latestAvailable) {
      try { return await fetchNseHistoricalContractDelta(requestedDate, fetchImpl); }
      catch (archiveError) {
        const error = new Error('NSE Daily Reports metadata could not be reached, and the official historical archive could not verify ' + expectedName + '. ' +
          (archiveError instanceof Error ? archiveError.message : String(archiveError)));
        error.code = archiveError?.code || 'NSE_DELTA_ARCHIVE_UNAVAILABLE';
        error.details = Array.isArray(archiveError?.details) ? archiveError.details : [String(metadataError)];
        throw error;
      }
    }
    throw metadataError;
  } finally {
    clearTimeout(metadataTimeout);
  }
  if (!metadataResponse.ok) {
    if (!latestAvailable) {
      try { return await fetchNseHistoricalContractDelta(requestedDate, fetchImpl); }
      catch (archiveError) {
        const error = new Error('NSE Daily Reports metadata returned HTTP ' + metadataResponse.status + ', and the official historical archive could not verify ' + expectedName + '. ' +
          (archiveError instanceof Error ? archiveError.message : String(archiveError)));
        error.code = archiveError?.code || 'NSE_DELTA_ARCHIVE_UNAVAILABLE';
        error.details = Array.isArray(archiveError?.details) ? archiveError.details : [metadataUrl + ': HTTP ' + metadataResponse.status];
        throw error;
      }
    }
    const error = new Error('NSE Daily Reports metadata returned HTTP ' + metadataResponse.status + '.');
    error.code = 'NSE_DELTA_METADATA_UNAVAILABLE';
    error.details = [metadataUrl + ': HTTP ' + metadataResponse.status];
    throw error;
  }

  let metadata;
  try {
    metadata = await metadataResponse.json();
  } catch (metadataError) {
    if (!latestAvailable) {
      try { return await fetchNseHistoricalContractDelta(requestedDate, fetchImpl); }
      catch (archiveError) {
        const error = new Error('NSE Daily Reports metadata was invalid, and the official historical archive could not verify ' + expectedName + '. ' +
          (archiveError instanceof Error ? archiveError.message : String(archiveError)));
        error.code = archiveError?.code || 'NSE_DELTA_ARCHIVE_UNAVAILABLE';
        error.details = Array.isArray(archiveError?.details) ? archiveError.details : [String(metadataError)];
        throw error;
      }
    }
    const error = new Error('NSE Daily Reports metadata was not valid JSON.');
    error.code = 'NSE_DELTA_METADATA_INVALID';
    throw error;
  }
  const reports = [
    ...(Array.isArray(metadata?.CurrentDay) ? metadata.CurrentDay : []),
    ...(Array.isArray(metadata?.PreviousDay) ? metadata.PreviousDay : []),
  ];
  const eligibleReports = reports.filter((item) =>
    String(item?.displayName || '').toLowerCase().includes('contract delta') &&
    reportDateToISO(item?.tradingDate) &&
    reportDateToISO(item?.tradingDate) <= requestedDate &&
    typeof item?.filePath === 'string' && typeof item?.fileActlName === 'string',
  ).sort((a, b) => reportDateToISO(b.tradingDate).localeCompare(reportDateToISO(a.tradingDate)));
  const report = latestAvailable
    ? eligibleReports[0]
    : reports.find((item) =>
      String(item?.fileActlName || '').toLowerCase() === expectedName.toLowerCase() &&
      reportDateToISO(item?.tradingDate) === requestedDate,
    );
  const reportTradeDate = report ? reportDateToISO(report.tradingDate) : null;
  if (!report) {
    const available = reports
      .filter((item) => String(item?.displayName || '').toLowerCase().includes('contract delta'))
      .map((item) => String(item?.fileActlName || '') + ' (' + String(item?.tradingDate || 'date unknown') + ')');
    if (!latestAvailable) {
      try {
        return await fetchNseHistoricalContractDelta(requestedDate, fetchImpl);
      } catch (archiveError) {
        const error = new Error(
          'NSE has no Daily Reports entry for ' + expectedName + ' and the official historical archive did not return a date-matched file. ' +
          'Daily Reports available: ' + (available.join(', ') || 'none') + '. ' +
          (archiveError instanceof Error ? archiveError.message : String(archiveError)),
        );
        error.code = archiveError?.code || 'NSE_DELTA_ARCHIVE_UNAVAILABLE';
        error.details = archiveError?.code === 'NSE_DELTA_NOT_LISTED'
          ? available
          : [...available, ...(Array.isArray(archiveError?.details) ? archiveError.details : [])];
        throw error;
      }
    }
    const error = new Error(
      'NSE Daily Reports has no Contract Delta report on or before ' + requestedDate + '. Available Contract Delta reports: ' + (available.join(', ') || 'none') + '.',
    );
    error.code = 'NSE_DELTA_NOT_LISTED';
    error.details = available;
    throw error;
  }

  if (typeof report.filePath !== 'string' || typeof report.fileActlName !== 'string') {
    const error = new Error('NSE metadata entry is missing filePath or fileActlName.');
    error.code = 'NSE_DELTA_METADATA_INVALID';
    throw error;
  }
  // NSE's own daily-report downloader builds the URL by concatenating
  // filePath + fileActlName. A leading slash in fileActlName must not replace
  // the official metadata host as URL(base, relative) would do.
  const metadataFileUrl = String(report.filePath).trim() + String(report.fileActlName).trim();
  let url;
  try {
    url = new URL(metadataFileUrl);
  } catch {
    const error = new Error('NSE metadata returned an invalid file URL: ' + metadataFileUrl);
    error.code = 'NSE_DELTA_METADATA_INVALID';
    error.details = [metadataFileUrl];
    throw error;
  }
  if (!['http:', 'https:'].includes(url.protocol) ||
      !['nsearchives.nseindia.com', 'nsearchives.nseindia.in', 'archives.nseindia.com'].includes(url.hostname)) {
    const error = new Error('NSE metadata returned a file URL outside the official archive allow-list.');
    error.code = 'NSE_DELTA_UNTRUSTED_URL';
    error.details = [
      'filePath=' + String(report.filePath),
      'fileActlName=' + String(report.fileActlName),
      'resolved=' + url.href,
    ];
    throw error;
  }
  url.protocol = 'https:';
  relayLog('nse_delta_metadata_selected', {
    date: requestedDate,
    displayName: String(report.displayName || ''),
    fileName: report.fileActlName,
    filePath: String(report.filePath),
    hostname: url.hostname,
    pathname: url.pathname,
  });

  const failures = [];
  for (let attempt = 1; attempt <= 2; attempt++) {
    const controller = new AbortController();
    const timeout = setTimeout(() => controller.abort(), 45000);
    try {
      const response = await fetchImpl(url.href, {
        method: 'GET',
        redirect: 'follow',
        cache: 'no-store',
        signal: controller.signal,
        headers: {
          'User-Agent': 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/130.0.0.0 Safari/537.36',
          'Accept': 'text/csv, text/plain, */*',
          'Accept-Language': 'en-US,en;q=0.9',
          'Referer': 'https://www.nseindia.com/all-reports-derivatives',
          'Origin': 'https://www.nseindia.com',
        },
      });
      if (response.url) {
        const finalUrl = new URL(response.url);
        if (finalUrl.protocol !== 'https:' || !isOfficialNseHost(finalUrl.hostname)) {
          failures.push('NSE file redirected outside the official NSE domain allow-list');
          break;
        }
      }
      if (!response.ok) {
        failures.push(url.hostname + ' returned HTTP ' + response.status + ' (attempt ' + attempt + '/2)');
        relayLog('nse_delta_file_failure', { date: requestedDate, host: url.hostname, attempt, status: response.status });
        if (response.status === 403 || response.status === 404 || response.status === 410 || attempt === 2 ||
          !(response.status === 408 || response.status === 429 || response.status >= 500)) break;
        await wait(retryDelay(response, attempt));
        continue;
      }
      const bytes = new Uint8Array(await response.arrayBuffer());
      if (!contractDeltaCsvIsValid(bytes)) {
        failures.push(url.hostname + ' returned an invalid Contract Delta CSV response');
        relayLog('nse_delta_file_failure', { date: requestedDate, host: url.hostname, attempt, error: 'invalid CSV', responseBytes: bytes.byteLength });
        break;
      }
      relayLog('nse_delta_upstream_success', {
        date: requestedDate,
        host: url.hostname,
        fileName: report.fileActlName,
        bytes: bytes.byteLength,
        attempt,
      });
      return { bytes, source: url.hostname, url: url.href, fetchedAt: Date.now(), tradeDate: reportTradeDate };
    } catch (error) {
      failures.push(url.hostname + ' ' + (error instanceof Error ? error.message : String(error)) + ' (attempt ' + attempt + '/2)');
      relayLog('nse_delta_file_failure', { date: requestedDate, host: url.hostname, attempt, error: error instanceof Error ? error.message : String(error) });
      if (attempt < 2) await wait(Math.min(4000, attempt * 1500));
    } finally {
      clearTimeout(timeout);
    }
  }

  const error = new Error(failures.join('; ') || 'NSE Contract Delta download failed.');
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
  const holidayCalendarCache = new Map();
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
      response.setHeader('Access-Control-Expose-Headers', 'Content-Disposition, X-NSE-Source, X-NSE-Trade-Date');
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
    if (request.method === 'GET' && pathname === '/api/nse/holiday-master') {
      const yearValue = new URL(request.url || '/', 'http://localhost').searchParams.get('year');
      const year = Number(yearValue);
      if (!/^\\d{4}$/.test(yearValue || '') || !Number.isInteger(year) || year < 2013 || year > 2099) {
        response.writeHead(400, { 'Content-Type': 'application/json; charset=utf-8', 'Cache-Control': 'no-store' });
        response.end(JSON.stringify({ error: 'A valid NSE holiday-master year (2013–2099) is required.', code: 'INVALID_YEAR' }));
        return;
      }
      try {
        const cached = holidayCalendarCache.get(year);
        const calendar = cached && Date.now() - cached.fetchedAt < 6 * 60 * 60 * 1000
          ? cached
          : await fetchNseFoHolidayMaster(year, fetchImpl);
        holidayCalendarCache.set(year, calendar);
        response.writeHead(200, {
          'Content-Type': 'application/json; charset=utf-8',
          'Cache-Control': 'private, max-age=21600',
        });
        response.end(JSON.stringify(calendar));
      } catch (error) {
        const status = error?.code === 'NSE_HOLIDAY_CALENDAR_UNAVAILABLE' ? 502 : 502;
        response.writeHead(status, { 'Content-Type': 'application/json; charset=utf-8', 'Cache-Control': 'no-store' });
        response.end(JSON.stringify({
          error: error instanceof Error ? error.message : String(error),
          code: error?.code || 'NSE_HOLIDAY_CALENDAR_UNAVAILABLE',
          details: Array.isArray(error?.details) ? error.details : [],
        }));
      }
      return;
    }
    if (request.method === 'GET' && (pathname === '/api/nse/contract-delta' || pathname === '/api/nse/contract-delta/latest')) {
      let date;
      try {
        date = parseDate(new URL(request.url || '/', 'http://localhost').searchParams.get('date'));
      } catch (error) {
        response.writeHead(400, { 'Content-Type': 'application/json; charset=utf-8', 'Cache-Control': 'no-store' });
        response.end(JSON.stringify({ error: error instanceof Error ? error.message : String(error), code: 'INVALID_DATE' }));
        return;
      }
      try {
        const latestAvailable = pathname.endsWith('/latest');
        const report = await fetchNseContractDelta(date, fetchImpl, latestAvailable);
        const outputDate = report.tradeDate || date;
        const filename = contractDeltaFileName(outputDate);
        response.writeHead(200, {
          'Content-Type': 'text/csv; charset=utf-8',
          'Content-Length': String(report.bytes.byteLength),
          'Content-Disposition': 'attachment; filename="' + filename + '"',
          'Cache-Control': 'private, max-age=300',
          'X-NSE-Source': report.source,
          'X-NSE-Trade-Date': outputDate,
        });
        response.end(Buffer.from(report.bytes));
      } catch (error) {
        const statusCode = error?.code === 'NSE_DELTA_NOT_LISTED' ? 404 : 502;
        response.writeHead(statusCode, { 'Content-Type': 'application/json; charset=utf-8', 'Cache-Control': 'no-store' });
        relayLog('nse_delta_request_failed', { date, status: statusCode, code: error?.code || 'NSE_DELTA_UNAVAILABLE', details: Array.isArray(error?.details) ? error.details : [] });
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
          'Cache-Control': extension === '.html' || ['sw.js', 'registerSW.js', 'manifest.webmanifest'].includes(relativePath)
            ? 'no-cache, no-store, must-revalidate'
            : 'public, max-age=31536000, immutable',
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
      const parsedDate = new Date(date + 'T00:00:00.000Z');
      const dd = date.slice(8, 10);
      const yyyy = date.slice(0, 4);
      const month = parsedDate.toLocaleString('en-US', { month: 'short', timeZone: 'UTC' }).toUpperCase();
      const filename = date < '2024-07-08'
        ? 'fo' + dd + month + yyyy + 'bhav.csv.zip'
        : 'BhavCopy_NSE_FO_0_0_0_' + date.replaceAll('-', '') + '_F_0000.csv.zip';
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
  const previewAssets = resolve(process.cwd(), 'preview-dist');
  const server = createNseRelayServer({ staticRoot: previewAssets });
  server.listen(port, '0.0.0.0', () => {
    process.stdout.write('KimiSR app/relay service listening on port ' + port + '\\n');
    process.stdout.write((existsSync(join(previewAssets, 'index.html'))
      ? 'Prebuilt KimiSR preview assets are available\\n'
      : 'Preview assets are not built yet; NSE relay remains available\\n'));
  });
}
