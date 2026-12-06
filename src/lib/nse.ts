// NSE UDiFF archive URL construction and resilient client download strategy.
// The primary source is the allow-listed Render relay; short, concurrent public-proxy fallbacks are secondary.

export const NSE_BASE = 'https://archives.nseindia.com';
const NSE_ARCHIVE_MIRROR = 'https://nsearchives.nseindia.com';
const NSE_RELAY_BASE = ((import.meta as ImportMeta & { env?: Record<string, string | undefined> }).env?.VITE_NSE_RELAY_URL || 'https://kimi-sr-nse-relay.onrender.com').replace(/\/+$/, '');

import calendarData from '@/data/nse-fo-calendar.json';

interface CalendarYear {
  sourceCircular: string;
  sourceDate: string;
  amendmentCirculars?: string[];
  holidays: string[];
  specialSessions: string[];
}
const NSE_FO_CALENDAR = calendarData as {
  schemaVersion: number;
  segment: string;
  timezone: string;
  years: Record<string, CalendarYear>;
};
function calendarFor(dateISO: string): CalendarYear {
  const year = String(parseISODate(dateISO).getUTCFullYear());
  const calendar = NSE_FO_CALENDAR.years[year];
  if (!calendar) throw new RangeError(`Verified NSE F&O calendar for ${year} is not published in this app yet. Update src/data/nse-fo-calendar.json from the official NSE F&O circular; dates will not be guessed.`);
  return calendar;
}

function parseISODate(dateISO: string): Date {
  const match = dateISO.match(/^(\d{4})-(\d{2})-(\d{2})$/);
  if (!match) throw new RangeError(`Invalid calendar date: ${dateISO}`);
  const year = Number(match[1]), month = Number(match[2]), day = Number(match[3]);
  const date = new Date(Date.UTC(year, month - 1, day));
  if (date.getUTCFullYear() !== year || date.getUTCMonth() !== month - 1 || date.getUTCDate() !== day) throw new RangeError(`Invalid calendar date: ${dateISO}`);
  return date;
}

/** Calendar coverage is data-driven; adding a year requires only a sourced JSON entry. */
export function isNseFoCalendarCovered(dateISO: string): boolean {
  const date = parseISODate(dateISO);
  return Boolean(NSE_FO_CALENDAR.years[String(date.getUTCFullYear())]);
}

/** True only for dates covered by a verified, versioned NSE F&O calendar. */
export function isNseFoTradingSessionDate(dateISO: string): boolean {
  const date = parseISODate(dateISO);
  const calendar = calendarFor(dateISO);
  if (calendar.holidays.includes(dateISO)) return false;
  const day = date.getUTCDay();
  return (day !== 0 && day !== 6) || calendar.specialSessions.includes(dateISO);
}

export function isNseFoHoliday(dateISO: string): boolean {
  return calendarFor(dateISO).holidays.includes(dateISO);
}

export function isNseFoSpecialSession(dateISO: string): boolean {
  return calendarFor(dateISO).specialSessions.includes(dateISO);
}

/** Candidate URL for the official UDiFF F&O bhavcopy for one trading day. */
export function foBhavcopyUrls(dateISO: string): string[] {
  const ymd = dateISO.replaceAll('-', '');
  const path = `/content/fo/BhavCopy_NSE_FO_0_0_0_${ymd}_F_0000.csv.zip`;
  return [`${NSE_BASE}${path}`, `${NSE_ARCHIVE_MIRROR}${path}`];
}

export function reportFileName(dateISO: string, isZip = true): string {
  return `BhavCopy_NSE_FO_0_0_0_${dateISO.replaceAll('-', '')}_F_0000${isZip ? '.csv.zip' : '.CSV'}`;
}

const PROXY_BUILDERS: ((u: string) => string)[] = [
  (u) => `https://proxy.cors.dev/${u}`,
  (u) => `https://api.allorigins.win/raw?url=${encodeURIComponent(u)}`,
  (u) => `https://api.codetabs.com/v1/proxy?quest=${encodeURIComponent(u)}`,
];

export interface FetchOutcome {
  ok: boolean;
  bytes: ArrayBuffer | null;
  usedProxy: string;
  viaZip: boolean;
  error?: string;
}

const PROXY_TIMEOUT_MS = 12000;
const RELAY_TIMEOUT_MS = 150000;

async function fetchResourceWithTimeout(url: string, ms: number): Promise<{ response: Response; bytes: ArrayBuffer }> {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), ms);
  try {
    const response = await fetch(url, { cache: 'no-store', credentials: 'omit', signal: controller.signal });
    const bytes = response.ok ? await response.arrayBuffer() : new ArrayBuffer(0);
    return { response, bytes };
  } finally {
    clearTimeout(timer);
  }
}

function isZip(bytes: ArrayBuffer): boolean {
  if (bytes.byteLength < 512) return false;
  const head = new Uint8Array(bytes, 0, 4);
  return head[0] === 0x50 && head[1] === 0x4b &&
    (head[2] === 0x03 || head[2] === 0x05 || head[2] === 0x07);
}

/** Try all public fallbacks concurrently with a short timeout; never serialize long proxy waits. */
export async function fetchViaProxies(url: string, validate?: (bytes: ArrayBuffer) => Promise<void>): Promise<FetchOutcome> {
  const targets = PROXY_BUILDERS.map((build) => ({ full: build(url), via: new URL(build(url)).host }));
  const controllers = targets.map(() => new AbortController());
  const attempts = targets.map(async (target, index) => {
    const controller = controllers[index];
    const timer = setTimeout(() => controller.abort(), PROXY_TIMEOUT_MS);
    try {
      const response = await fetch(target.full, {
        cache: 'no-store', credentials: 'omit', signal: controller.signal,
      });
      if (!response.ok) throw new Error(`HTTP ${response.status}`);
      const bytes = await response.arrayBuffer();
      if (!isZip(bytes)) throw new Error('response was not a valid ZIP archive');
      if (validate) await validate(bytes);
      return { ok: true, bytes, usedProxy: target.via, viaZip: true } satisfies FetchOutcome;
    } finally {
      clearTimeout(timer);
    }
  });
  try {
    return await Promise.any(attempts);
  } catch (error) {
    const failures = error instanceof AggregateError
      ? error.errors.map((item, i) => targets[i].via + ': ' + (item instanceof Error ? item.message : String(item)))
      : [error instanceof Error ? error.message : String(error)];
    return { ok: false, bytes: null, usedProxy: '-', viaZip: false, error: failures.join('; ') };
  } finally {
    controllers.forEach((controller) => controller.abort());
  }
}

/** Prefer the controlled server-side NSE relay; use short CORS-proxy attempts only as a fallback. */
export async function fetchOfficialBhavcopy(dateISO: string, validate?: (bytes: ArrayBuffer) => Promise<void>): Promise<FetchOutcome> {
    let relayError = 'relay did not respond';
  try {
    const relayUrl = NSE_RELAY_BASE + '/api/nse/bhavcopy?date=' + encodeURIComponent(dateISO);
    const { response, bytes } = await fetchResourceWithTimeout(relayUrl, RELAY_TIMEOUT_MS);
    if (!response.ok) {
      let detail = '';
      try { detail = (await response.text()).slice(0, 400); } catch { /* no response body */ }
      throw new Error('HTTP ' + response.status + (detail ? ': ' + detail : ''));
    }
    if (!isZip(bytes)) throw new Error('relay returned an invalid ZIP archive');
    if (validate) await validate(bytes);
    return { ok: true, bytes, usedProxy: 'NSE archive relay', viaZip: true };
  } catch (error) {
    relayError = error instanceof Error ? error.message : String(error);
  }

  const fallbackAttempts = foBhavcopyUrls(dateISO).map(async (officialUrl) => {
    const result = await fetchViaProxies(officialUrl, validate);
    if (!result.ok) throw new Error(new URL(officialUrl).host + ': ' + (result.error || 'all proxy requests failed'));
    return result;
  });
  try {
    return await Promise.any(fallbackAttempts);
  } catch (error) {
    const failures = error instanceof AggregateError
      ? error.errors.map((item) => item instanceof Error ? item.message : String(item))
      : [error instanceof Error ? error.message : String(error)];
    return {
      ok: false,
      bytes: null,
      usedProxy: '-',
      viaZip: false,
      error: 'NSE relay: ' + relayError + '. Official archive host fallbacks: ' + failures.join(' | '),
    };
  }
}

/** Most recent verified F&O sessions, inclusive; year boundaries require each year's circular data. */
export function recentWeekdays(fromISO: string, count: number): string[] {
  if (!Number.isInteger(count) || count < 0) throw new RangeError('Trading-session count must be a non-negative integer.');
  const d = parseISODate(fromISO);
  const out: string[] = [];
  while (out.length < count) {
    const iso = d.toISOString().slice(0, 10);
    if (isNseFoTradingSessionDate(iso)) out.push(iso);
    d.setUTCDate(d.getUTCDate() - 1);
  }
  return out;
}

/** Next verified F&O session; checks the official calendar when crossing a year. */
export function nextWeekday(fromISO: string): string {
  const d = parseISODate(fromISO);
  do {
    d.setUTCDate(d.getUTCDate() + 1);
    const iso = d.toISOString().slice(0, 10);
    if (isNseFoTradingSessionDate(iso)) return iso;
  } while (true);
}

export function fmtDate(iso: string): string {
  const d = new Date(iso + 'T00:00:00Z');
  return d.toLocaleDateString('en-IN', { day: '2-digit', month: 'short', year: 'numeric', timeZone: 'UTC' });
}

export function fmtNum(n: number, dp = 2): string {
  return n.toLocaleString('en-IN', { minimumFractionDigits: dp, maximumFractionDigits: dp });
}
