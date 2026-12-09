// NSE UDiFF archive URL construction and resilient client download strategy.
// The primary source is the allow-listed Render relay; short, concurrent public-proxy fallbacks are secondary.

export const NSE_BASE = 'https://archives.nseindia.com';
const NSE_ARCHIVE_MIRROR = 'https://nsearchives.nseindia.com';
const NSE_RELAY_BASE = ((import.meta as ImportMeta & { env?: Record<string, string | undefined> }).env?.VITE_NSE_RELAY_URL || 'https://kimi-sr-nse-relay.onrender.com').replace(/\/+$/, '');

// NSE F&O trading calendar for 2026 from circular NSE/FAOP/71777 (12 Dec 2025).
const NSE_FO_HOLIDAYS_2026 = new Set([
  '2026-01-26', '2026-03-03', '2026-03-26', '2026-03-31', '2026-04-03',
  '2026-04-14', '2026-05-01', '2026-05-28', '2026-06-26', '2026-09-14',
  '2026-10-02', '2026-10-20', '2026-11-10', '2026-11-24', '2026-12-25',
]);
const NSE_FO_SPECIAL_SESSIONS_2026 = new Set(['2026-11-08']);

function parseISODate(dateISO: string): Date {
  const match = dateISO.match(/^(\d{4})-(\d{2})-(\d{2})$/);
  if (!match) throw new RangeError(`Invalid calendar date: ${dateISO}`);
  const year = Number(match[1]), month = Number(match[2]), day = Number(match[3]);
  const date = new Date(Date.UTC(year, month - 1, day));
  if (date.getUTCFullYear() !== year || date.getUTCMonth() !== month - 1 || date.getUTCDate() !== day) throw new RangeError(`Invalid calendar date: ${dateISO}`);
  return date;
}

/** The built-in official F&O holiday calendar currently covers 2026 only. */
export function isNseFoCalendarCovered(dateISO: string): boolean {
  return parseISODate(dateISO).getUTCFullYear() === 2026;
}

/** True only for dates known to be F&O trading sessions in the built-in 2026 calendar. */
export function isNseFoTradingSessionDate(dateISO: string): boolean {
  const date = parseISODate(dateISO);
  if (date.getUTCFullYear() !== 2026) throw new RangeError(`NSE F&O holiday calendar for ${date.getUTCFullYear()} is not available. Update the official calendar before using dates from this year.`);
  if (NSE_FO_HOLIDAYS_2026.has(dateISO)) return false;
  const day = date.getUTCDay();
  return (day !== 0 && day !== 6) || NSE_FO_SPECIAL_SESSIONS_2026.has(dateISO);
}

export function isNseFoHoliday(dateISO: string): boolean {
  parseISODate(dateISO);
  return NSE_FO_HOLIDAYS_2026.has(dateISO);
}

export function isNseFoSpecialSession(dateISO: string): boolean {
  parseISODate(dateISO);
  return NSE_FO_SPECIAL_SESSIONS_2026.has(dateISO);
}

/** Candidate URL for the official UDiFF F&O bhavcopy for one trading day. */
export function foBhavcopyUrls(dateISO: string): string[] {
  const ymd = dateISO.replaceAll('-', '');
  const path = `/content/fo/BhavCopy_NSE_FO_0_0_0_${ymd}_F_0000.csv.zip`;
  return [`${NSE_BASE}${path}`, `${NSE_ARCHIVE_MIRROR}${path}`];
}

export function contractDeltaFileName(dateISO: string): string {
  return `Contract_Delta_${dateISO.slice(8, 10)}${dateISO.slice(5, 7)}${dateISO.slice(0, 4)}.csv`;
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

export interface FetchTextOutcome {
  ok: boolean;
  text: string | null;
  usedProxy: string;
  error?: string;
}

/** Fetch the official NSE Clearing EOD Contract Delta report through the server relay.
 * The relay uses NSE Daily Reports metadata to obtain the exact, date-matched download URL.
 * The browser deliberately does not guess historical archive paths or use third-party proxies.
 */
export async function fetchOfficialContractDelta(
  dateISO: string,
  validate: (text: string) => void,
): Promise<FetchTextOutcome> {
  try {
    const relayUrl = NSE_RELAY_BASE + '/api/nse/contract-delta?date=' + encodeURIComponent(dateISO);
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), RELAY_TIMEOUT_MS);
    let response: Response;
    let bytes: ArrayBuffer;
    try {
      response = await fetch(relayUrl, { cache: 'no-store', credentials: 'omit', signal: controller.signal });
      bytes = await response.arrayBuffer();
    } finally {
      clearTimeout(timer);
    }
    if (!response.ok) {
      const detail = new TextDecoder('utf-8').decode(bytes).slice(0, 1500);
      let payload: { code?: string; details?: unknown; error?: string } | null = null;
      try { payload = JSON.parse(detail) as { code?: string; details?: unknown; error?: string }; } catch { /* non-JSON relay response */ }
      if (payload?.code === 'NSE_DELTA_NOT_LISTED') {
        const available = Array.isArray(payload.details)
          ? payload.details.filter((item): item is string => typeof item === 'string').join('; ')
          : 'No other report was listed by NSE.';
        throw new Error(
          'NSE has not published a Contract Delta report for your selected trading date ' + dateISO +
          '. Available report(s): ' + (available || 'none listed') +
          '. Select a date with a matching report. A later report cannot be used for this scan because it would introduce future data.',
        );
      }
      throw new Error('NSE Contract Delta relay HTTP ' + response.status + (payload?.error || detail ? ': ' + (payload?.error || detail) : ''));
    }
    const text = new TextDecoder('utf-8').decode(bytes);
    if (text.length < 100 || /^\\s*</.test(text)) throw new Error('Relay returned an empty or non-CSV response.');
    validate(text);
    return { ok: true, text, usedProxy: 'NSE Daily Reports relay' };
  } catch (error) {
    return {
      ok: false,
      text: null,
      usedProxy: '-',
      error: error instanceof Error ? error.message : String(error),
    };
  }
}

/** Fetch the newest official NSE Contract Delta report published on or before a cutoff date. */
export async function fetchOfficialLatestContractDelta(
  notAfterISO: string,
  validate: (text: string, tradeDate: string) => void,
): Promise<FetchTextOutcome & { tradeDate?: string }> {
  try {
    const relayUrl = NSE_RELAY_BASE + '/api/nse/contract-delta/latest?date=' + encodeURIComponent(notAfterISO);
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), RELAY_TIMEOUT_MS);
    let response: Response;
    let bytes: ArrayBuffer;
    try {
      response = await fetch(relayUrl, { cache: 'no-store', credentials: 'omit', signal: controller.signal });
      bytes = await response.arrayBuffer();
    } finally {
      clearTimeout(timer);
    }
    if (!response.ok) {
      const detail = new TextDecoder('utf-8').decode(bytes).slice(0, 500);
      throw new Error('Latest NSE Contract Delta relay HTTP ' + response.status + (detail ? ': ' + detail : ''));
    }
    const text = new TextDecoder('utf-8').decode(bytes);
    if (text.length < 100 || /^\s*</.test(text)) throw new Error('Relay returned an empty or non-CSV Contract Delta response.');
    const headerDate = response.headers.get('X-NSE-Trade-Date') || '';
    const disposition = response.headers.get('Content-Disposition') || '';
    const fileMatch = disposition.match(/Contract_Delta_(\d{2})(\d{2})(\d{4})\.csv/i);
    const fileDate = fileMatch ? fileMatch[3] + '-' + fileMatch[2] + '-' + fileMatch[1] : '';
    const tradeDate = /^\d{4}-\d{2}-\d{2}$/.test(headerDate) ? headerDate : fileDate;
    if (!/^\d{4}-\d{2}-\d{2}$/.test(tradeDate) || tradeDate > notAfterISO) {
      throw new Error('NSE relay response did not expose a valid Contract Delta date header or filename on or before ' + notAfterISO + '.');
    }
    if (fileDate && fileDate !== tradeDate) {
      throw new Error('NSE Contract Delta response date mismatch: trade-date header says ' + tradeDate + ' but filename says ' + fileDate + '.');
    }
    validate(text, tradeDate);
    return { ok: true, text, usedProxy: 'NSE Daily Reports latest-report relay', tradeDate };
  } catch (error) {
    return { ok: false, text: null, usedProxy: '-', error: error instanceof Error ? error.message : String(error) };
  }
}

/** Most recent known F&O trading sessions, inclusive of the supplied date. */
export function recentWeekdays(fromISO: string, count: number): string[] {
  if (!Number.isInteger(count) || count < 0) throw new RangeError('Trading-session count must be a non-negative integer.');
  const d = parseISODate(fromISO);
  if (d.getUTCFullYear() !== 2026) throw new RangeError(`NSE F&O holiday calendar for ${d.getUTCFullYear()} is not available. Update the official calendar before using dates from this year.`);
  const out: string[] = [];
  while (out.length < count) {
    const iso = d.toISOString().slice(0, 10);
    if (isNseFoTradingSessionDate(iso)) out.push(iso);
    d.setUTCDate(d.getUTCDate() - 1);
  }
  return out;
}

/** Next known F&O trading session (includes the 2026 Muhurat Sunday session). */
export function nextWeekday(fromISO: string): string {
  const d = parseISODate(fromISO);
  if (d.getUTCFullYear() !== 2026) throw new RangeError(`NSE F&O holiday calendar for ${d.getUTCFullYear()} is not available. Update the official calendar before using dates from this year.`);
  do { d.setUTCDate(d.getUTCDate() + 1); } while (!isNseFoTradingSessionDate(d.toISOString().slice(0, 10)));
  return d.toISOString().slice(0, 10);
}

export function fmtDate(iso: string): string {
  const d = new Date(iso + 'T00:00:00Z');
  return d.toLocaleDateString('en-IN', { day: '2-digit', month: 'short', year: 'numeric', timeZone: 'UTC' });
}

export function fmtNum(n: number, dp = 2): string {
  return n.toLocaleString('en-IN', { minimumFractionDigits: dp, maximumFractionDigits: dp });
}
