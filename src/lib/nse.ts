// NSE report URL construction + free CORS-proxy fetch chain.
// All data comes from NSE's official free archives (no API key, no login).

export const NSE_BASE = 'https://nsearchives.nseindia.com';

/** Candidate URLs for the F&O bhavcopy of a given trading day (new UDiFF format). */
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
  for (const t of targets) {
    try {
      const { response: res, bytes: buf } = await fetchResourceWithTimeout(t.full, TIMEOUT_MS);
      if (!res.ok) { lastErr = `HTTP ${res.status} via ${t.via}`; continue; }
      if (buf.byteLength < 500) { lastErr = `empty/too-small reply via ${t.via}`; continue; }
      // A proxy error page can also be >500 bytes; check zip magic or text header.
      const head = new Uint8Array(buf.slice(0, 4));
      const isZip = head[0] === 0x50 && head[1] === 0x4b;
      const isText = !isZip;
      if (t.expectsZip && !isZip) { lastErr = `expected zip via ${t.via}`; continue; }
      if (isText) {
        const sample = new TextDecoder().decode(buf.slice(0, 512));
        if (/<html|<!doctype|error|denied|blocked|forbidden|cloudflare|attention required/i.test(sample)) {
          lastErr = `proxy error page via ${t.via}`; continue;
        }
      }
      if (validate) await validate(buf);
      return { ok: true, bytes: buf, usedProxy: t.via, viaZip: isZip };
    } catch (e) {
      lastErr = e instanceof Error ? e.message : String(e);
    }
  }
  return { ok: false, bytes: null, usedProxy: '-', viaZip: false, error: lastErr };
}

/** List of weekday dates going back `count` calendar days (most recent first). */
export function recentWeekdays(fromISO: string, count: number): string[] {
  const out: string[] = [];
  const d = new Date(fromISO + 'T00:00:00Z');
  while (out.length < count) {
    const dow = d.getUTCDay();
    if (dow !== 0 && dow !== 6) out.push(d.toISOString().slice(0, 10));
    d.setUTCDate(d.getUTCDate() - 1);
  }
  return out;
}

/** Next calendar weekday after a date (candidate next trading day). */
export function nextWeekday(fromISO: string): string {
  const d = new Date(fromISO + 'T00:00:00Z');
  do { d.setUTCDate(d.getUTCDate() + 1); } while (d.getUTCDay() === 0 || d.getUTCDay() === 6);
  return d.toISOString().slice(0, 10);
}

export function fmtDate(iso: string): string {
  const d = new Date(iso + 'T00:00:00Z');
  return d.toLocaleDateString('en-IN', { day: '2-digit', month: 'short', year: 'numeric', timeZone: 'UTC' });
}

export function fmtNum(n: number, dp = 2): string {
  return n.toLocaleString('en-IN', { minimumFractionDigits: dp, maximumFractionDigits: dp });
}
