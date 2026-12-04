// Bhavcopy parsing: sniffs the delimiter and column layout so it accepts the
// current UDiFF F&O bhavcopy (pipe-delimited) as well as user-uploaded files
// in older comma-delimited layouts. Header names are matched fuzzily.

import type { ContractRow, DayData, OptType } from '@/types';
import JSZip from 'jszip';

const num = (v: string | undefined): number => {
  if (v === undefined) return 0;
  const s = v.trim();
  if (s === '' || s === '-' || s === 'NA' || s === 'NaN') return 0;
  const n = Number(s.replace(/,/g, ''));
  return Number.isFinite(n) ? n : 0;
};

function normalizeHeader(h: string): string {
  return h.trim().toLowerCase().replace(/[^a-z0-9]/g, '');
}

// accepted header spellings (normalized) per logical field
const FIELD_ALIASES: Record<string, string[]> = {
  tradDt: ['traddt', 'date', 'date1', 'tradedate'],
  ticker: ['tckrsymb', 'ticker', 'symbol', 'security'],
  expiry: ['xprydt', 'expirydate', 'expiry'],
  strike: ['strkpric', 'strikeprice', 'strike'],
  optType: ['optntp', 'optiontype', 'optiontype1'],
  finType: ['fininstrmtp', 'instrument', 'instrumenttype'],
  open: ['opnpric', 'open', 'openprice'],
  high: ['hghpric', 'high', 'highprice'],
  low: ['lwrpric', 'low', 'lowprice'],
  close: ['clspric', 'close', 'closeprice'],
  last: ['lastpric', 'last', 'lastprice'],
  prevClose: ['prvsclsgpric', 'prevclose', 'previousclose', 'prevcloseprice'],
  oi: ['opnintrst', 'oi', 'openinterest'],
  oiChg: ['chnginopnintrst', 'changeinoi', 'changeinopeninterest', 'oichange'],
  volume: ['ttltradgvol', 'volume', 'contracts', 'tradedqty', 'totaltradedquantity'],
  turnover: ['ttltrfval', 'turnover', 'totalturnover', 'tradedvalue'],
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
  if (OPTION_TYPES.includes(ot as OptType)) return ot as OptType;
  const ft = finType.toUpperCase();
  if (ft.includes('FUT') || ft === 'IDF' || ft === 'STF' || (strike === 0 && ft !== '')) return 'FUT';
  if (ft.endsWith('CE') || ft.endsWith('PE')) return ft.slice(-2) as OptType;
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
  if (col.tradDt === undefined || col.ticker === undefined || col.close === undefined) {
    throw new Error('Unrecognised bhavcopy column layout');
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
    const strike = num(get('strike'));
    let type = classifyType(rawOpt, get('finType') ?? '', strike);
    if (type === 'CE' && rawOpt === 'PE') type = 'PE';
    if (!type) continue;
    const expiry = isoFromAnyDate(get('expiry') ?? '');
    if (!expiry) continue;
    contracts.push({
      symbol: (get('ticker') ?? '').trim().toUpperCase(),
      type,
      expiry,
      strike,
      open: num(get('open')),
      high: num(get('high')),
      low: num(get('low')),
      close: num(get('close')) || num(get('last')),
      prevClose: num(get('prevClose')),
      oi: num(get('oi')),
      oiChg: num(get('oiChg')),
      volume: num(get('volume')),
      turnover: num(get('turnover')),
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
