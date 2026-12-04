// Bhavcopy parsing: sniffs the delimiter and column layout so it accepts the
// current UDiFF F&O bhavcopy (pipe-delimited) as well as user-uploaded files
// in older comma-delimited layouts. Header names are matched fuzzily.

import type { ContractRow, DayData, OptType } from '@/types';
import JSZip from 'jszip';

const num = (v: string | undefined): number => {
  if (v === undefined) return Number.NaN;
  const s = v.trim();
  if (s === '' || s === '-' || /^NA$/i.test(s) || /^NaN$/i.test(s)) return Number.NaN;
  const n = Number(s.replace(/,/g, ''));
  return Number.isFinite(n) ? n : Number.NaN;
};

function normalizeHeader(h: string): string {
  return h.trim().toLowerCase().replace(/[^a-z0-9]/g, '');
}

// accepted header spellings (normalized) per logical field
const FIELD_ALIASES: Record<string, string[]> = {
  tradDt: ['traddt', 'bizdt', 'date', 'date1', 'tradedate'],
  ticker: ['tckrsymb', 'ticker', 'symbol', 'security'],
  expiry: ['xprydt', 'expirydate', 'expiry'],
  strike: ['strkpric', 'strikeprice', 'strike'],
  optType: ['optntp', 'optiontype', 'optiontype1'],
  finType: ['fininstrmtp', 'instrument', 'instrumenttype'],
  open: ['opnpric', 'open', 'openprice'],
  high: ['hghpric', 'high', 'highprice'],
  low: ['lwpric', 'lwrpric', 'low', 'lowprice'],
  close: ['clspric', 'close', 'closeprice'],
  last: ['lastpric', 'last', 'lastprice'],
  prevClose: ['prvsclsgpric', 'prevclose', 'previousclose', 'prevcloseprice'],
  oi: ['opnintrst', 'oi', 'openinterest'],
  oiChg: ['chnginopnintrst', 'changeinoi', 'changeinopeninterest', 'oichange'],
  volume: ['ttltradgvol', 'volume', 'contracts', 'tradedqty', 'totaltradedquantity'],
  turnover: ['ttltrfval', 'turnover', 'totalturnover', 'tradedvalue'],
  underlying: ['undrlygpric', 'undrlyngpric', 'underlyingprice', 'underlyingvalue'],
};

function buildColMap(headerCells: string[]): Record<string, number> {
  const norm = headerCells.map(normalizeHeader);
  const map: Record<string, number> = {};
  for (const [field, aliases] of Object.entries(FIELD_ALIASES)) {
    const idx = norm.findIndex((h) => aliases.includes(h));
    if (idx >= 0) map[field] = idx;
  }
  return map;
}

function isoFromAnyDate(s: string): string | null {
  const t = s.trim();
  let m = t.match(/^(\d{4})-(\d{2})-(\d{2})/); // ISO
  if (m) return `${m[1]}-${m[2]}-${m[3]}`;
  m = t.match(/^(\d{2})-([A-Za-z]{3})-(\d{4})/); // dd-Mon-yyyy
  if (m) {
    const mon = 'JANFEBMARAPRMAYJUNJULAUGSEPOCTNOVDEC'.indexOf(m[2].toUpperCase()) / 3;
    if (mon >= 0 && Number.isInteger(mon)) {
      return `${m[3]}-${String(mon + 1).padStart(2, '0')}-${m[1]}`;
    }
  }
  m = t.match(/^(\d{2})\/(\d{2})\/(\d{4})/); // dd/mm/yyyy
  if (m) return `${m[3]}-${m[2]}-${m[1]}`;
  return null;
}

const OPTION_TYPES: OptType[] = ['CE', 'PE'];

function classifyType(optType: string, finType: string, strike: number): OptType | null {
  const ot = optType.trim().toUpperCase();
  if (OPTION_TYPES.includes(ot as OptType) && Number.isFinite(strike) && strike > 0) return ot as OptType;
  const ft = finType.trim().toUpperCase();
  if (!ot && (ft.includes('FUT') || ft === 'IDF' || ft === 'STF') && (!Number.isFinite(strike) || strike === 0)) return 'FUT';
  return null;
}

export interface ParseResult {
  day: DayData;
  rowCount: number;
}

/** Parse raw bhavcopy bytes (plain CSV text or a zip wrapping it). */
export async function parseBhavcopy(
  bytes: ArrayBuffer,
  fileName: string,
  requestedDateISO: string,
): Promise<ParseResult> {
  let text: string;
  const head = new Uint8Array(bytes.slice(0, 4));
  if (head[0] === 0x50 && head[1] === 0x4b) {
    const zip = await JSZip.loadAsync(bytes);
    const entry = Object.values(zip.files).find((f) => !f.dir && /\.(csv|dat|txt)$/i.test(f.name));
    if (!entry) throw new Error('Zip contains no CSV/DAT file');
    text = await entry.async('string');
  } else {
    text = new TextDecoder('utf-8').decode(bytes);
  }

  // strip BOM, split lines
  const lines = text.replace(/^\uFEFF/, '').split(/\r?\n/).filter((l) => l.trim() !== '');
  if (lines.length < 2) throw new Error('File appears empty');

  // detect delimiter from the header line
  const firstLine = lines[0];
  const delimiter = (firstLine.match(/\|/g) || []).length >= 3 ? '|' : ',';
  const headerCells = firstLine.split(delimiter);
  const col = buildColMap(headerCells);
  const requiredFields = ['tradDt', 'ticker', 'expiry', 'strike', 'optType', 'finType', 'open', 'high', 'low', 'close', 'prevClose', 'oi', 'oiChg', 'volume'];
  const missingFields = requiredFields.filter((field) => col[field] === undefined);
  if (missingFields.length) {
    throw new Error(`Bhavcopy is missing required columns: ${missingFields.join(', ')}`);
  }

  const contracts: ContractRow[] = [];
  let fileTradeDate: string | null = null;
  for (let i = 1; i < lines.length; i++) {
    const cells = lines[i].split(delimiter);
    const get = (k: string) => (col[k] !== undefined ? cells[col[k]] : undefined);
    const dt = isoFromAnyDate(get('tradDt') ?? '');
    if (!dt) continue;
    fileTradeDate = fileTradeDate ?? dt;
    if (dt !== fileTradeDate) continue; // defensive: keep one session per file
    const rawOpt = (get('optType') ?? '').trim().toUpperCase();
    const strikeValue = num(get('strike'));
    const type = classifyType(rawOpt, get('finType') ?? '', strikeValue);
    if (!type) continue;
    const strike = type === 'FUT' ? 0 : strikeValue;
    const oi = num(get('oi'));
    const oiChg = num(get('oiChg'));
    const volume = num(get('volume'));
    if (![oi, oiChg, volume].every(Number.isFinite)) continue;
    const expiry = isoFromAnyDate(get('expiry') ?? '');
    if (!expiry) continue;
    const symbol = (get('ticker') ?? '').trim().toUpperCase();
    if (!symbol) continue;
    // No-trade option rows can still carry valid OI. Missing prices are unknown, not a reason to discard the position.
    const price = (key: string, fallback = 0) => {
      const value = num(get(key));
      return Number.isFinite(value) ? value : fallback;
    };
    const close = price('close', price('last'));
    const turnover = price('turnover');
    const underlyingValue = num(get('underlying'));
    const underlying = Number.isFinite(underlyingValue) && underlyingValue > 0 ? underlyingValue : null;
    contracts.push({
      symbol,
      type,
      expiry,
      strike,
      open: price('open'),
      high: price('high'),
      low: price('low'),
      close,
      prevClose: price('prevClose'),
      oi,
      oiChg,
      volume,
      turnover,
      underlying,
    });
  }

  if (contracts.length === 0) throw new Error('No usable rows found in file');
  if (fileTradeDate !== requestedDateISO) {
    throw new Error(
      `NSE served a stale file dated ${fileTradeDate ?? 'unknown'} (requested ${requestedDateISO}). ` +
        'That date was probably a holiday — pick the previous trading day.',
    );
  }
  return { day: { tradeDate: fileTradeDate, sourceName: fileName, contracts }, rowCount: contracts.length };
}

export const INDEX_SYMBOLS = ['NIFTY', 'BANKNIFTY', 'FINNIFTY', 'MIDCPNIFTY'] as const;
