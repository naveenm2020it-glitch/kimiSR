// S/R derivation engine. Everything is derived from NSE's own bhavcopy data:
// open-interest distribution, intraday traded extremes and volume profile.
// No pivot-point formulas are used anywhere.

import type {
  Candidate, ContractRow, DayData, FutData, MarketSnapshot, Side, StrikeData,
} from '@/types';

function mergeFut(rows: ContractRow[]): FutData | null {
  const valid = rows.filter((r) => r.close > 0);
  if (valid.length === 0) return null;
  const totVol = valid.reduce((a, r) => a + r.volume, 0);
  const wClose = totVol > 0
    ? valid.reduce((a, r) => a + r.close * r.volume, 0) / totVol
    : valid.reduce((a, r) => a + r.close, 0) / valid.length;
  return {
    open: valid[0].open,
    high: Math.max(...valid.map((r) => r.high)),
    low: Math.min(...valid.map((r) => r.low)),
    close: wClose,
    prevClose: valid[0].prevClose,
    volume: totVol,
    oi: valid.reduce((a, r) => a + r.oi, 0),
    oiChg: valid.reduce((a, r) => a + r.oiChg, 0),
  };
}

export function allExpiries(day: DayData, symbol: string, onOrAfter: string): string[] {
  const set = new Set<string>();
  for (const c of day.contracts) {
    if (c.symbol === symbol && c.type !== 'FUT' && c.expiry >= onOrAfter) set.add(c.expiry);
  }
  return [...set].sort();
}

/** Build the analysis snapshot for a symbol/expiry from two adjacent bhavcopy days. */
export function buildSnapshot(
  day: DayData,
  prevDay: DayData | null,
  nextDay: DayData | null,
  symbol: string,
  expiry: string | null,
): MarketSnapshot | null {
  const futRows = day.contracts.filter((c) => c.symbol === symbol && c.type === 'FUT');
  const fut = mergeFut(futRows);
  if (!fut) return null;

  const opts = day.contracts.filter(
    (c) => c.symbol === symbol && c.type !== 'FUT' && (expiry === null || c.expiry === expiry),
  );
  const byStrike = new Map<number, StrikeData>();
  for (const c of opts) {
    if (c.strike <= 0) continue;
    let s = byStrike.get(c.strike);
    if (!s) {
      s = { strike: c.strike, ceOi: 0, peOi: 0, ceOiChg: 0, peOiChg: 0, ceVol: 0, peVol: 0, ceClose: 0, peClose: 0 };
      byStrike.set(c.strike, s);
    }
    if (c.type === 'CE') {
      s.ceOi += c.oi; s.ceOiChg += c.oiChg; s.ceVol += c.volume; s.ceClose = c.close || s.ceClose;
    } else {
      s.peOi += c.oi; s.peOiChg += c.oiChg; s.peVol += c.volume; s.peClose = c.close || s.peClose;
    }
  }
  const strikes = [...byStrike.values()].sort((a, b) => a.strike - b.strike);
  if (strikes.length === 0) return null;

  // max pain: strike minimising total intrinsic value over ALL outstanding OI
  let maxPain = strikes[0].strike;
  let best = Infinity;
  for (const k of strikes) {
    let cost = 0;
    for (const s of strikes) {
      if (s.strike > k.strike) cost += s.peOi * (k.strike - 0) * 0 + s.ceOi * (s.strike - k.strike);
      if (s.strike < k.strike) cost += s.peOi * (k.strike - s.strike);
    }
    if (cost < best) { best = cost; maxPain = k.strike; }
  }

  const prevFut = prevDay ? mergeFut(prevDay.contracts.filter((c) => c.symbol === symbol && c.type === 'FUT')) : null;
  const nextFut = nextDay ? mergeFut(nextDay.contracts.filter((c) => c.symbol === symbol && c.type === 'FUT')) : null;
  const expiries = allExpiries(day, symbol, day.tradeDate);

  const msPerDay = 86400000;
  const daysToExpiry = Math.max(0, Math.round((new Date(expiry ?? expiries[0]).getTime() - new Date(day.tradeDate).getTime()) / msPerDay));

  return {
    tradeDate: day.tradeDate,
    symbol,
    expiry: expiry ?? expiries[0] ?? '',
    fut,
    prevFut,
    nextFut,
    strikes,
    close: fut.close,
    prevClose: fut.prevClose,
    maxPain,
    daysToExpiry,
    availableExpiries: expiries,
  };
}

const round2 = (n: number) => Math.round(n * 100) / 100;

/**
 * Generate candidate levels purely from the data. Sources:
 *  - OI peaks (highest call/put open interest walls)
 *  - OI-change walls (fresh writing during the session)
 *  - volume-profile densest strike (most traded)
 *  - max pain
 *  - intraday traded extremes (futures high/low, previous day high/low)
 */
export function generateCandidates(snap: MarketSnapshot): Candidate[] {
  const close = snap.close;
  const out: Candidate[] = [];
  const push = (level: number | null | undefined, side: Side, source: string) => {
    if (level === null || level === undefined || !Number.isFinite(level) || level <= 0) return;
    if (side === 'S' && level >= close * 0.999) return; // support must sit below close
    if (side === 'R' && level <= close * 1.001) return; // resistance must sit above close
    out.push({ level: round2(level), side, source });
  };

  const below = snap.strikes.filter((s) => s.strike < close * 0.999);
  const above = snap.strikes.filter((s) => s.strike > close * 1.001);
  const byProximity = (a: StrikeData, b: StrikeData) =>
    Math.abs(a.strike - close) - Math.abs(b.strike - close);

  // 1) OI walls (largest wall + the next-largest wall at least 0.3% away)
  if (below.length) {
    const sortedPe = [...below].sort((a, b) => b.peOi - a.peOi);
    push(sortedPe[0].strike, 'S', 'Put OI wall');
    const second = sortedPe.find((s) => Math.abs(s.strike - sortedPe[0].strike) / close > 0.003);
    if (second) push(second.strike, 'S', 'Secondary put OI wall');
  }
  if (above.length) {
    const sortedCe = [...above].sort((a, b) => b.ceOi - a.ceOi);
    push(sortedCe[0].strike, 'R', 'Call OI wall');
    const second = sortedCe.find((s) => Math.abs(s.strike - sortedCe[0].strike) / close > 0.003);
    if (second) push(second.strike, 'R', 'Secondary call OI wall');
  }

  // 2) Fresh writing (OI change) walls — writing below = support, above = resistance
  const peWriters = below.filter((s) => s.peOiChg > 0);
  const ceWriters = above.filter((s) => s.ceOiChg > 0);
  if (peWriters.length) push([...peWriters].sort((a, b) => b.peOiChg - a.peOiChg)[0].strike, 'S', 'Fresh put writing');
  if (ceWriters.length) push([...ceWriters].sort((a, b) => b.ceOiChg - a.ceOiChg)[0].strike, 'R', 'Fresh call writing');

  // 3) Volume-profile densest strike (actual traded volume; proximity breaks ties)
  const byVol = (a: StrikeData, b: StrikeData) =>
    b.peVol + b.ceVol - (a.peVol + a.ceVol) || byProximity(a, b);
  if (below.length) push([...below].sort(byVol)[0].strike, 'S', 'Volume hotspot');
  if (above.length) push([...above].sort(byVol)[0].strike, 'R', 'Volume hotspot');

  // 4) Max pain (only on its natural side)
  push(snap.maxPain, snap.maxPain < close ? 'S' : 'R', 'Max pain');

  // 5) Traded extremes
  push(snap.fut.low, 'S', "Day's traded low");
  push(snap.fut.high, 'R', "Day's traded high");
  if (snap.prevFut) {
    push(snap.prevFut.low, 'S', 'Previous day low');
    push(snap.prevFut.high, 'R', 'Previous day high');
  }

  // de-duplicate levels closer than 0.06% of close
  const deduped: Candidate[] = [];
  for (const c of out) {
    if (!deduped.some((d) => Math.abs(d.level - c.level) < close * 0.0006)) deduped.push(c);
  }
  return deduped;
}

export const FEATURE_NAMES = [
  'distance from close (%)',
  'OI at strike (share of side max)',
  'OI change at strike (normalised)',
  'OI dominance (share of side total)',
  'volume share of strike',
  'round-strike proximity',
  'day trend (%)',
  'day range (%)',
  'close position in range',
  'PCR near close',
  'distance from max pain (%)',
  'weeks to expiry',
  'candidate rank on its side',
] as const;

/** Feature vector for one candidate on one day. Pure function of NSE data. */
export function extractFeatures(cand: Candidate, snap: MarketSnapshot, all: Candidate[]): number[] {
  const close = snap.close;
  const distPct = ((cand.level - close) / close) * 100;
  const sideStrikes = snap.strikes.filter((s) =>
    cand.side === 'S' ? s.strike < close : s.strike > close,
  );
  const oiAt = (s: StrikeData) => (cand.side === 'S' ? s.peOi : s.ceOi);
  const chgAt = (s: StrikeData) => (cand.side === 'S' ? s.peOiChg : s.ceOiChg);
  const maxOi = Math.max(1, ...sideStrikes.map(oiAt));
  const maxChg = Math.max(1, ...sideStrikes.map((s) => Math.abs(chgAt(s))));
  const totOi = Math.max(1, sideStrikes.reduce((a, s) => a + oiAt(s), 0));
  const totVol = Math.max(1, sideStrikes.reduce((a, s) => a + s.peVol + s.ceVol, 0));

  const strikeRow = sideStrikes.find((s) => s.strike === cand.level);
  const oiShare = strikeRow ? oiAt(strikeRow) / maxOi : 0;
  const chgNorm = strikeRow ? chgAt(strikeRow) / maxChg : 0;
  const dominance = strikeRow ? oiAt(strikeRow) / totOi : 0;
  const volShare = strikeRow ? (strikeRow.peVol + strikeRow.ceVol) / totVol : 0;

  // round-number pull: NIFTY strikes step 50, BANKNIFTY 100
  const step = snap.symbol === 'BANKNIFTY' ? 100 : 50;
  const roundProx = strikeRow ? Math.max(0, 1 - Math.abs((cand.level % step) - step / 2) / (step / 2)) : 0;

  const trendPct = snap.prevClose > 0 ? ((close - snap.prevClose) / snap.prevClose) * 100 : 0;
  const rangePct = close > 0 ? ((snap.fut.high - snap.fut.low) / close) * 100 : 0;
  const closePos = snap.fut.high > snap.fut.low ? (close - snap.fut.low) / (snap.fut.high - snap.fut.low) : 0.5;
  const near = snap.strikes.filter((s) => Math.abs(s.strike - close) / close < 0.015);
  const pcr = Math.max(0.01, near.reduce((a, s) => a + s.peOi, 0)) / Math.max(0.01, near.reduce((a, s) => a + s.ceOi, 0));
  const mpDist = ((cand.level - snap.maxPain) / close) * 100;

  const sideCands = all.filter((c) => c.side === cand.side).sort((a, b) => Math.abs(a.level - close) - Math.abs(b.level - close));
  const rank = Math.max(0, sideCands.findIndex((c) => c.level === cand.level)) / Math.max(1, sideCands.length - 1);

  return [
    distPct, oiShare, chgNorm, dominance, volShare, roundProx,
    trendPct, rangePct, closePos, pcr, mpDist, snap.daysToExpiry / 7, Number.isFinite(rank) ? rank : 0,
  ];
}

/**
 * Did the level react during the next session?
 * Reaction = price travelled to within 0.1% of the level AND respected it
 * (support: closed back above; resistance: closed back below).
 */
export function labelCandidate(cand: Candidate, nextFut: FutData): 0 | 1 {
  const lvl = cand.level;
  const span = Math.max(1e-9, nextFut.close);
  const touched =
    Math.abs(nextFut.low - lvl) / span < 0.001 ||
    Math.abs(nextFut.high - lvl) / span < 0.001 ||
    (nextFut.low <= lvl && nextFut.high >= lvl);
  if (!touched) return 0;
  if (cand.side === 'S') return nextFut.close >= lvl * 0.999 ? 1 : 0;
  return nextFut.close <= lvl * 1.001 ? 1 : 0;
}
