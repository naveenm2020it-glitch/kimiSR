import type { ContractDeltaRow } from '@/types';

function normalise(value: string): string {
  return value.trim().replace(/^\uFEFF/, '').toLowerCase().replace(/[^a-z0-9]/g, '');
}

function splitCsv(line: string, delimiter: string): string[] {
  const fields: string[] = [];
  let value = '';
  let quoted = false;
  for (let i = 0; i < line.length; i++) {
    const ch = line[i];
    if (ch === '"') {
      if (quoted && line[i + 1] === '"') { value += '"'; i++; }
      else quoted = !quoted;
    } else if (ch === delimiter && !quoted) {
      fields.push(value.trim());
      value = '';
    } else value += ch;
  }
  fields.push(value.trim());
  return fields;
}

function dateISO(value: string): string | null {
  const raw = value.trim();
  let match = raw.match(/^(\d{4})-(\d{2})-(\d{2})$/);
  if (match) {
    const iso = raw;
    const date = new Date(iso + 'T00:00:00Z');
    return Number.isFinite(date.getTime()) && date.toISOString().slice(0, 10) === iso ? iso : null;
  }
  match = raw.match(/^(\d{2})[/-](\d{2})[/-](\d{4})$/);
  if (match) {
    const iso = match[3] + '-' + match[2] + '-' + match[1];
    const date = new Date(iso + 'T00:00:00Z');
    return Number.isFinite(date.getTime()) && date.toISOString().slice(0, 10) === iso ? iso : null;
  }
  match = raw.match(/^(\d{1,2})-([A-Za-z]{3})-(\d{4})$/);
  if (match) {
    const month = 'JANFEBMARAPRMAYJUNJULAUGSEPOCTNOVDEC'.indexOf(match[2].toUpperCase()) / 3 + 1;
    if (!Number.isInteger(month)) return null;
    const iso = match[3] + '-' + String(month).padStart(2, '0') + '-' + match[1].padStart(2, '0');
    const date = new Date(iso + 'T00:00:00Z');
    return Number.isFinite(date.getTime()) && date.toISOString().slice(0, 10) === iso ? iso : null;
  }
  return null;
}

const ALIASES = {
  date: ['date', 'tradedate', 'positiontradedate', 'bizdt'],
  symbol: ['symbol', 'tckrsymb', 'underlyingsymbol'],
  expiry: ['expiryday', 'expirydate', 'xprydt', 'expiry'],
  strike: ['strikeprice', 'strkpric', 'strike'],
  optionType: ['optiontype', 'optntp', 'opttype'],
  deltaFactor: ['deltafactor', 'deltfactor', 'delta', 'futeqdelta'],
} as const;

export interface ContractDeltaParseResult {
  tradeDate: string;
  rows: ContractDeltaRow[];
}

/** Parse the official NSE Clearing EOD Contract_Delta_DDMMYYYY.csv report. */
export function parseContractDelta(text: string, fileName: string, requestedDateISO: string): ContractDeltaParseResult {
  const lines = text.replace(/^\uFEFF/, '').split(/\r?\n/).filter((line) => line.trim() !== '');
  if (lines.length < 2) throw new Error(fileName + ' is empty or incomplete.');

  let delimiter = ',';
  let headerIndex = -1;
  let columns: Record<string, number> = {};
  for (let i = 0; i < Math.min(lines.length, 10); i++) {
    const line = lines[i];
    const selected = [',', '|', ';'].sort((a, b) => line.split(b).length - line.split(a).length)[0];
    const headers = splitCsv(line, selected).map(normalise);
    const mapped: Record<string, number> = {};
    for (const [field, aliases] of Object.entries(ALIASES)) {
      const index = headers.findIndex((header) => (aliases as readonly string[]).includes(header));
      if (index >= 0) mapped[field] = index;
    }
    if (Object.keys(ALIASES).every((field) => mapped[field] !== undefined)) {
      delimiter = selected;
      headerIndex = i;
      columns = mapped;
      break;
    }
  }
  if (headerIndex < 0) throw new Error(fileName + ' has an unrecognised NSE Contract Delta header.');

  const rows: ContractDeltaRow[] = [];
  const seen = new Set<string>();
  let fileDate: string | null = null;
  for (let i = headerIndex + 1; i < lines.length; i++) {
    const cells = splitCsv(lines[i], delimiter);
    const get = (field: keyof typeof ALIASES) => cells[columns[field]] ?? '';
    const rowDate = dateISO(get('date'));
    const symbol = get('symbol').trim().toUpperCase();
    const expiry = dateISO(get('expiry'));
    const strike = Number(get('strike').replace(/,/g, ''));
    const optionType = get('optionType').trim().toUpperCase();
    const rawDelta = get('deltaFactor').replace(/,/g, '').trim();
    const deltaFactor = Number(rawDelta);
    if (!rowDate || !symbol || !expiry || !Number.isFinite(strike)) {
      throw new Error(fileName + ' contains an invalid contract identity on row ' + (i + 1) + '.');
    }
    fileDate = fileDate ?? rowDate;
    if (rowDate !== fileDate) throw new Error(fileName + ' contains multiple trade dates.');
    if (optionType === 'FF') continue;
    if (optionType !== 'CE' && optionType !== 'PE') {
      throw new Error(fileName + ' contains an unsupported option type "' + optionType + '" on row ' + (i + 1) + '.');
    }
    if (strike <= 0 || !Number.isFinite(deltaFactor) || Math.abs(deltaFactor) > 1.001) {
      throw new Error(fileName + ' contains an invalid strike or delta factor on row ' + (i + 1) + '.');
    }
    const key = symbol + '|' + expiry + '|' + strike + '|' + optionType;
    if (seen.has(key)) throw new Error(fileName + ' contains a duplicate contract: ' + key + '.');
    seen.add(key);
    rows.push({ date: rowDate, symbol, expiry, strike, optionType, deltaFactor });
  }
  if (fileDate !== requestedDateISO) {
    throw new Error(fileName + ' trade date is ' + (fileDate ?? 'unknown') + ', not requested ' + requestedDateISO + '.');
  }
  if (rows.length === 0) throw new Error(fileName + ' contains no usable CE/PE delta rows.');
  return { tradeDate: fileDate, rows };
}
