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
  const toISO = (year: number, month: number, day: number): string | null => {
    const date = new Date(Date.UTC(year, month - 1, day));
    if (date.getUTCFullYear() !== year || date.getUTCMonth() !== month - 1 || date.getUTCDate() !== day) return null;
    return `${String(year).padStart(4, '0')}-${String(month).padStart(2, '0')}-${String(day).padStart(2, '0')}`;
  };
  let m = t.match(/^(\d{4})-(\d{2})-(\d{2})(?:$|[T ])/);
  if (m) return toISO(Number(m[1]), Number(m[2]), Number(m[3]));
  m = t.match(/^(\d{1,2})-([A-Za-z]{3})-(\d{4})$/);
  if (m) {
    const month = 'JANFEBMARAPRMAYJUNJULAUGSEPOCTNOVDEC'.indexOf(m[2].toUpperCase()) / 3 + 1;
    if (Number.isInteger(month)) return toISO(Number(m[3]), month, Number(m[1]));
  }
  m = t.match(/^(\d{1,2})\/(\d{1,2})\/(\d{4})$/);
  if (m) return toISO(Number(m[3]), Number(m[2]), Number(m[1]));
  return null;
}
const OPTION_TYPES: OptType[] = ['CE', 'PE'];

function classifyType(optType: string, finType: string, strike: number): OptType | null {
  const ot = optType.trim().toUpperCase();
  if (OPTION_TYPES.includes(ot as OptType) && Number.isFinite(strike) && strike > 0) return ot as OptType;
  const ft = finType.trim().toUpperCase();
  if ((!ot || ot === 'XX') && (ft.includes('FUT') || ft === 'IDF' || ft === 'STF') && (!Number.isFinite(strike) || strike === 0)) return 'FUT';
  return null;
}

export interface ParseResult {
  day: DayData;
  rowCount: number;
  ignoredNonDerivativeRows: number;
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
    const entries = Object.values(zip.files).filter((f) => !f.dir && /\.(csv|dat|txt)$/i.test(f.name));
    if (entries.length !== 1) throw new Error(entries.length ? 'Zip contains multiple data files; refusing to choose one silently' : 'Zip contains no CSV/DAT file');
    text = await entries[0].async('string');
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
  const seenContracts = new Set<string>();
  let fileTradeDate: string | null = null;
  let ignoredNonDerivativeRows = 0;
  for (let i = 1; i < lines.length; i++) {
    const cells = lines[i].split(delimiter);
    const get = (k: string) => (col[k] !== undefined ? cells[col[k]] : undefined);
    const rawOpt = (get('optType') ?? '').trim().toUpperCase();
    const finType = (get('finType') ?? '').trim().toUpperCase();
    const rawExpiry = (get('expiry') ?? '').trim();
    const strikeValue = num(get('strike'));
    const knownDerivativeRow = OPTION_TYPES.includes(rawOpt as OptType) ||
      ['IDF', 'IDO', 'STF', 'STO'].includes(finType) || finType.includes('FUT');
    const derivativeLikeRow = knownDerivativeRow || rawOpt !== '' || rawExpiry !== '' ||
      (Number.isFinite(strikeValue) && strikeValue > 0);
    const dt = isoFromAnyDate(get('tradDt') ?? '');
    if (!dt) {
      if (derivativeLikeRow) throw new Error(`Invalid trade date in derivative-like contract row ${i + 1}.`);
      ignoredNonDerivativeRows++;
      continue;
    }
    fileTradeDate = fileTradeDate ?? dt;
    if (dt !== fileTradeDate) throw new Error(`Bhavcopy contains multiple trade dates: ${fileTradeDate} and ${dt}`);
    const type = classifyType(rawOpt, finType, strikeValue);
    if (!type) {
      if (derivativeLikeRow) throw new Error(`Could not classify derivative-like contract row ${i + 1} (type ${finType || 'unknown'}, option ${rawOpt || 'blank'}).`);
      ignoredNonDerivativeRows++;
      continue;
    }
    const strike = type === 'FUT' ? 0 : strikeValue;
    const oi = num(get('oi'));
    const oiChg = num(get('oiChg'));
    const volume = num(get('volume'));
    if (![oi, oiChg, volume].every(Number.isFinite) || oi < 0 || volume < 0) {
      throw new Error(`Invalid OI, OI change or volume in derivative contract row ${i + 1} (${get('ticker') ?? 'unknown'} ${rawOpt || finType}).`);
    }
    const expiry = isoFromAnyDate(get('expiry') ?? '');
    if (!expiry) throw new Error(`Invalid or missing expiry date in derivative contract row ${i + 1}.`);
    const symbol = (get('ticker') ?? '').trim().toUpperCase();
    if (!symbol) throw new Error(`Missing symbol in derivative contract row ${i + 1}.`);
    // No-trade option rows can still carry valid OI. Keep missing prices as NaN (unknown), never zero.
    const price = (key: string) => num(get(key));
    const closeValue = price('close');
    const lastValue = price('last');
    const close = Number.isFinite(closeValue) ? closeValue : lastValue;
    const turnover = price('turnover');
    const underlyingValue = num(get('underlying'));
    const underlying = Number.isFinite(underlyingValue) && underlyingValue > 0 ? underlyingValue : null;
    const contractKey = `${symbol}|${type}|${expiry}|${strike}`;
    if (seenContracts.has(contractKey)) throw new Error(`Duplicate contract row in NSE bhavcopy: ${contractKey}`);
    seenContracts.add(contractKey);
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
  return { day: { tradeDate: fileTradeDate, sourceName: fileName, contracts, ignoredNonDerivativeRows }, rowCount: contracts.length, ignoredNonDerivativeRows };
}

export const INDEX_SYMBOLS = ['NIFTY', 'BANKNIFTY', 'FINNIFTY', 'MIDCPNIFTY'] as const;
