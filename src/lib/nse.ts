// NSE report URL construction + free CORS-proxy fetch chain.
// All data comes from NSE's official free archives (no API key, no login).

export const NSE_BASE = 'https://nsearchives.nseindia.com';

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
  return [
    `${NSE_BASE}/content/fo/BhavCopy_NSE_FO_0_0_0_${ymd}_F_0000.csv.zip`,
  ];
}

export function reportFileName(dateISO: string, isZip = true): string {
  return `BhavCopy_NSE_FO_0_0_0_${dateISO.replaceAll('-', '')}_F_0000${isZip ? '.csv.zip' : '.CSV'}`;
}

const PROXY_BUILDERS: ((u: string) => string)[] = [
  (u) => `https://corsproxy.io/?url=${encodeURIComponent(u)}`,
  (u) => `https://api.allorigins.win/raw?url=${encodeURIComponent(u)}`,
  (u) => `https://api.codetabs.com/v1/proxy?quest=${encodeURIComponent(u)}`,
];

export interface FetchOutcome {
  ok: boolean;
  bytes: ArrayBuffer | null;
  usedProxy: string; // 'direct' | proxy host
  viaZip: boolean;
  error?: string;
}

const TIMEOUT_MS = 45000;

async function fetchResourceWithTimeout(url: string, ms: number): Promise<{ response: Response; bytes: ArrayBuffer }> {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), ms);
  try {
    const response = await fetch(url, { cache: 'no-store', signal: controller.signal });
    const bytes = response.ok ? await response.arrayBuffer() : new ArrayBuffer(0);
    return { response, bytes };
  } finally {
    clearTimeout(timer);
  }
}

/** Try to fetch a binary resource through the chain of free CORS proxies. */
export async function fetchViaProxies(url: string, validate?: (bytes: ArrayBuffer) => Promise<void>): Promise<FetchOutcome> {
  const targets: { full: string; via: string; expectsZip: boolean }[] = [];
  const candidates = /\.zip$/i.test(url) ? [url] : [url, `${url}.zip`];
  for (const build of PROXY_BUILDERS) {
    for (const candidate of candidates) {
      targets.push({ full: build(candidate), via: new URL(build(candidate)).host, expectsZip: /\.zip$/i.test(candidate) });
    }
  }
  let lastErr = 'all proxies failed';
  const failures: string[] = [];
  for (const t of targets) {
    try {
      const { response: res, bytes: buf } = await fetchResourceWithTimeout(t.full, TIMEOUT_MS);
      if (!res.ok) { lastErr = `HTTP ${res.status} via ${t.via}`; failures.push(lastErr); continue; }
      if (buf.byteLength < 500) { lastErr = `empty/too-small reply via ${t.via}`; failures.push(lastErr); continue; }
      // A proxy error page can also be >500 bytes; check zip magic or text header.
      const head = new Uint8Array(buf.slice(0, 4));
      const isZip = head[0] === 0x50 && head[1] === 0x4b;
      const isText = !isZip;
      if (t.expectsZip && !isZip) { lastErr = `expected zip via ${t.via}`; failures.push(lastErr); continue; }
      if (isText) {
        const sample = new TextDecoder().decode(buf.slice(0, 512));
        if (/<html|<!doctype|error|denied|blocked|forbidden|cloudflare|attention required/i.test(sample)) {
          lastErr = `proxy error page via ${t.via}`; failures.push(lastErr); continue;
        }
      }
      if (validate) await validate(buf);
      return { ok: true, bytes: buf, usedProxy: t.via, viaZip: isZip };
    } catch (e) {
      lastErr = `${t.via}: ${e instanceof Error ? e.message : String(e)}`;
      failures.push(lastErr);
    }
  }
  return { ok: false, bytes: null, usedProxy: '-', viaZip: false, error: failures.length ? failures.join('; ') : lastErr };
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
