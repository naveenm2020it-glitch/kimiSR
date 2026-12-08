// S/R derivation engine. Everything is derived from NSE bhavcopy data:
// expiry-specific open interest, traded extremes and side-specific option volume.

import type {
  Candidate, ContractRow, DayData, EodReactionEvidence, FutData, MarketSnapshot, ScoredLevel, Side, StrikeData,
} from '@/types';

function mergeFut(rows: ContractRow[]): FutData | null {
  const valid = rows.filter((r) => [r.open, r.high, r.low, r.close, r.prevClose].every((v) => Number.isFinite(v) && v > 0) && r.high >= r.low && r.open >= r.low && r.open <= r.high && r.close >= r.low && r.close <= r.high && Number.isFinite(r.volume) && r.volume >= 0);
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

function nearestFutureExpiry(day: DayData, symbol: string): string | null {
  const expiries = [...new Set(day.contracts
    .filter((c) => c.symbol === symbol && c.type === 'FUT' && c.expiry > day.tradeDate)
    .map((c) => c.expiry))].sort();
  return expiries[0] ?? null;
}

function futuresForExpiry(day: DayData | null, symbol: string, expiry: string): FutData | null {
  if (!day) return null;
  return mergeFut(day.contracts.filter(
    (c) => c.symbol === symbol && c.type === 'FUT' && c.expiry === expiry,
  ));
}

/** Count complete UDiFF underlying-price coverage across every option row for an index. */
export function underlyingPriceCoverage(day: DayData | null, symbol: string): { total: number; valid: number; missing: number } {
  if (!day) return { total: 0, valid: 0, missing: 0 };
  const rows = day.contracts.filter((c) => c.symbol === symbol && (c.type === 'CE' || c.type === 'PE'));
  const valid = rows.filter((c) => typeof c.underlying === 'number' && Number.isFinite(c.underlying) && c.underlying > 0).length;
  return { total: rows.length, valid, missing: rows.length - valid };
}

/** Median UDiFF underlying close only when every option row has a valid price. */
function underlyingClose(day: DayData | null, symbol: string): number | null {
  if (!day) return null;
  const coverage = underlyingPriceCoverage(day, symbol);
  if (!coverage.total || coverage.missing) return null;
  const prices = day.contracts
    .filter((c) => c.symbol === symbol && (c.type === 'CE' || c.type === 'PE'))
    .map((c) => c.underlying as number)
    .sort((a, b) => a - b);
  if (prices.length === 0) return null;
  const mid = Math.floor(prices.length / 2);
  return prices.length % 2 ? prices[mid] : (prices[mid - 1] + prices[mid]) / 2;
}

/** Convert futures OHLC into the underlying's price scale using the same-session closing basis. */
function alignFutureToUnderlying(fut: FutData | null, underlying: number | null): FutData | null {
  if (!fut || underlying === null || !Number.isFinite(underlying) || underlying <= 0) return null;
  const basis = fut.close - underlying;
  const aligned = {
    ...fut,
    open: fut.open - basis,
    high: fut.high - basis,
    low: fut.low - basis,
    close: underlying,
    prevClose: fut.prevClose - basis,
  };
  if ([aligned.open, aligned.high, aligned.low, aligned.close].some((v) => !Number.isFinite(v) || v <= 0) || aligned.high < aligned.low || aligned.open < aligned.low || aligned.open > aligned.high || aligned.close < aligned.low || aligned.close > aligned.high) return null;
  return aligned;
}

/** Option expiries that remain valid for the next trading session; same-day expiry is excluded. */
export function allExpiries(day: DayData, symbol: string, afterDate: string): string[] {
  const set = new Set<string>();
  for (const c of day.contracts) {
    if (c.symbol === symbol && (c.type === 'CE' || c.type === 'PE') && c.expiry > afterDate) set.add(c.expiry);
  }
  return [...set].sort();
}

/** Build one-expiry option and futures snapshots; never combine contract expiries. */
export function buildSnapshot(
  day: DayData,
  prevDay: DayData | null,
  nextDay: DayData | null,
  symbol: string,
  expiry: string | null,
): MarketSnapshot | null {
  const expiries = allExpiries(day, symbol, day.tradeDate);
  const selectedExpiry = expiry ?? expiries[0];
  if (!selectedExpiry || selectedExpiry <= day.tradeDate || !expiries.includes(selectedExpiry)) return null;

  const futureExpiry = nearestFutureExpiry(day, symbol);
  if (!futureExpiry) return null;
  const rawFut = futuresForExpiry(day, symbol, futureExpiry);
  const spotClose = underlyingClose(day, symbol);
  if (!rawFut || spotClose === null) return null;
  const fut = alignFutureToUnderlying(rawFut, spotClose);
  if (!fut) return null;

  const opts = day.contracts.filter(
    (c) => c.symbol === symbol && (c.type === 'CE' || c.type === 'PE') && c.expiry === selectedExpiry,
  );
  const byStrike = new Map<number, StrikeData>();
  for (const c of opts) {
    if (c.strike <= 0) continue;
    let s = byStrike.get(c.strike);
    if (!s) {
      s = { strike: c.strike, ceOi: 0, peOi: 0, ceOiChg: 0, peOiChg: 0, ceVol: 0, peVol: 0, ceClose: null, peClose: null, cePrevClose: null, pePrevClose: null };
      byStrike.set(c.strike, s);
    }
    if (c.type === 'CE') {
      s.ceOi += c.oi; s.ceOiChg += c.oiChg; s.ceVol += c.volume; if (Number.isFinite(c.close)) s.ceClose = c.close; if (Number.isFinite(c.prevClose)) s.cePrevClose = c.prevClose;
    } else {
      s.peOi += c.oi; s.peOiChg += c.oiChg; s.peVol += c.volume; if (Number.isFinite(c.close)) s.peClose = c.close; if (Number.isFinite(c.prevClose)) s.pePrevClose = c.prevClose;
    }
  }
  const strikes = [...byStrike.values()].sort((a, b) => a.strike - b.strike);
  if (strikes.length === 0 || !strikes.some((s) => s.ceOi > 0) || !strikes.some((s) => s.peOi > 0)) return null;

  // Max pain = minimum total intrinsic payout to option holders at each settlement strike.
  let maxPain = strikes[0].strike;
  let best = Infinity;
  for (const settlement of strikes) {
    let payout = 0;
    for (const option of strikes) {
      if (option.strike < settlement.strike) payout += option.ceOi * (settlement.strike - option.strike);
      if (option.strike > settlement.strike) payout += option.peOi * (option.strike - settlement.strike);
    }
    if (payout < best) { best = payout; maxPain = settlement.strike; }
  }

  // Keep the same futures contract across the target and adjacent sessions.
  const prevUnderlying = underlyingClose(prevDay, symbol);
  const nextUnderlying = underlyingClose(nextDay, symbol);
  const prevFut = alignFutureToUnderlying(futuresForExpiry(prevDay, symbol, futureExpiry), prevUnderlying);
  const nextFut = alignFutureToUnderlying(futuresForExpiry(nextDay, symbol, futureExpiry), nextUnderlying);
  const prevClose = prevUnderlying ?? 0;
  const msPerDay = 86400000;
  const daysToExpiry = Math.max(0, Math.round((new Date(selectedExpiry).getTime() - new Date(day.tradeDate).getTime()) / msPerDay));

  return {
    tradeDate: day.tradeDate,
    symbol,
    expiry: selectedExpiry,
    fut,
    prevFut,
    nextFut,
    strikes,
    close: spotClose,
    prevClose,
    maxPain,
    daysToExpiry,
    availableExpiries: expiries,
  };
}

const round2 = (n: number) => Math.round(n * 100) / 100;

export const MAX_CANDIDATE_DISTANCE_PCT = 0.02;
// Relative heuristic gate only; this is not a calibrated probability.
export const MIN_SECONDARY_SCORE_RATIO = 0.5;

/** Generate option-chain candidates, optionally restricting evidence before ranking it. */
export function generateCandidates(snap: MarketSnapshot, maxDistancePct?: number): Candidate[] {
  const close = snap.close;
  if (!Number.isFinite(close) || close <= 0) throw new RangeError('Reference close must be a positive finite number.');
  if (maxDistancePct !== undefined && (!Number.isFinite(maxDistancePct) || maxDistancePct <= 0)) throw new RangeError('Candidate distance limit must be a positive finite number.');
  const inRange = (strike: number) => maxDistancePct === undefined || Math.abs(strike - close) / close < maxDistancePct;
  const out: Candidate[] = [];
  const push = (level: number | null | undefined, side: Side, source: string) => {
    if (level === null || level === undefined || !Number.isFinite(level) || level <= 0) return;
    if (side === 'S' && level >= close * 0.999) return;
    if (side === 'R' && level <= close * 1.001) return;
    out.push({ level: round2(level), side, source });
  };

  const below = snap.strikes.filter((s) => s.strike < close * 0.999 && inRange(s.strike));
  const above = snap.strikes.filter((s) => s.strike > close * 1.001 && inRange(s.strike));

  if (maxDistancePct !== undefined) {
    // Production discovers distinct local OI peaks. PE and CE remain isolated.
    for (const candidate of generateLocalOiClusterCandidates(snap, 'S', 1, 6, maxDistancePct)) {
      push(candidate.level, 'S', 'Put OI concentration cluster (writer unverified)');
    }
    for (const candidate of generateLocalOiClusterCandidates(snap, 'R', 1, 6, maxDistancePct)) {
      push(candidate.level, 'R', 'Call OI concentration cluster (writer unverified)');
    }
  } else {
    // Unbounded mode is retained for full-chain diagnostics only.
    if (below.length) {
      const sortedPe = below.filter((s) => s.peOi > 0).sort((a, b) => b.peOi - a.peOi || Math.abs(a.strike - close) - Math.abs(b.strike - close) || a.strike - b.strike);
      if (sortedPe.length) {
        push(sortedPe[0].strike, 'S', 'Put OI concentration (writer unverified)');
        const second = sortedPe.find((s) => Math.abs(s.strike - sortedPe[0].strike) / close > 0.003);
        if (second) push(second.strike, 'S', 'Secondary put OI concentration');
      }
    }
    if (above.length) {
      const sortedCe = above.filter((s) => s.ceOi > 0).sort((a, b) => b.ceOi - a.ceOi || Math.abs(a.strike - close) - Math.abs(b.strike - close) || a.strike - b.strike);
      if (sortedCe.length) {
        push(sortedCe[0].strike, 'R', 'Call OI concentration (writer unverified)');
        const second = sortedCe.find((s) => Math.abs(s.strike - sortedCe[0].strike) / close > 0.003);
        if (second) push(second.strike, 'R', 'Secondary call OI concentration');
      }
    }
  }

  // Positive OI change means new positions were added; bhavcopy cannot identify the seller.
  const peAdditions = below.filter((s) => s.peOi > 0 && s.peOiChg > 0);
  const ceAdditions = above.filter((s) => s.ceOi > 0 && s.ceOiChg > 0);
  if (peAdditions.length) push([...peAdditions].sort((a, b) => b.peOiChg - a.peOiChg || Math.abs(a.strike - close) - Math.abs(b.strike - close) || a.strike - b.strike)[0].strike, 'S', 'Put OI increase (initiator unknown)');
  if (ceAdditions.length) push([...ceAdditions].sort((a, b) => b.ceOiChg - a.ceOiChg || Math.abs(a.strike - close) - Math.abs(b.strike - close) || a.strike - b.strike)[0].strike, 'R', 'Call OI increase (initiator unknown)');

  // Keep put and call volume separate; CE and PE activity are not interchangeable.
  const putVolume = below.filter((s) => s.peVol > 0).sort((a, b) => b.peVol - a.peVol || Math.abs(a.strike - close) - Math.abs(b.strike - close) || a.strike - b.strike);
  const callVolume = above.filter((s) => s.ceVol > 0).sort((a, b) => b.ceVol - a.ceVol || Math.abs(a.strike - close) - Math.abs(b.strike - close) || a.strike - b.strike);
  if (putVolume.length) push(putVolume[0].strike, 'S', 'Put volume hotspot (trade direction unknown)');
  if (callVolume.length) push(callVolume[0].strike, 'R', 'Call volume hotspot (trade direction unknown)');

  // Futures OHLC is not index OHLC. Do not mix a basis-shifted proxy into the
  // published option-derived S/R candidate set.

  const deduped: Candidate[] = [];
  for (const c of out) {
    const duplicate = deduped.find((d) => d.level === c.level);
    if (!duplicate) deduped.push(c);
    else if (duplicate.level === c.level && !duplicate.source.split(' + ').includes(c.source)) duplicate.source += ` + ${c.source}`;
  }
  return deduped;
}

/**
 * Build the all-strike nearest-level baseline that performed best in the current
 * 90-session comparison. PE OI nominates support; CE OI nominates resistance.
 * Positive OI is an eligibility check, not proof that a seller opened a position.
 * Candidates are restricted to 2% of the official underlying close.
 */
export function generateNearestOiCandidates(snap: MarketSnapshot): Candidate[] {
  if (!Number.isFinite(snap.close) || snap.close <= 0) {
    throw new RangeError('Nearest-OI candidate discovery requires a positive finite reference close.');
  }
  const candidates: Candidate[] = [];
  for (const strike of snap.strikes) {
    if (!Number.isFinite(strike.strike) || strike.strike <= 0 ||
      Math.abs(strike.strike - snap.close) / snap.close >= MAX_CANDIDATE_DISTANCE_PCT) continue;
    if (strike.strike < snap.close * 0.999 && Number.isFinite(strike.peOi) && strike.peOi > 0) {
      candidates.push({ level: round2(strike.strike), side: 'S', source: 'Nearest PE OI-positive strike (writer unverified)' });
    }
    if (strike.strike > snap.close * 1.001 && Number.isFinite(strike.ceOi) && strike.ceOi > 0) {
      candidates.push({ level: round2(strike.strike), side: 'R', source: 'Nearest CE OI-positive strike (writer unverified)' });
    }
  }
  return candidates.sort((a, b) => a.side.localeCompare(b.side) || a.level - b.level);
}

/** Keep inference and backtest feature vectors on the same nearest-level candidate set. */
export function selectNearestCandidates(snap: MarketSnapshot, candidates: Candidate[], maxPerSide = 6): Candidate[] {
  if (!Number.isInteger(maxPerSide) || maxPerSide < 1) throw new RangeError('Candidate limit must be a positive integer.');
  const nearest = (side: Side) => candidates
    .filter((c) => c.side === side)
    .sort((a, b) => Math.abs(a.level - snap.close) - Math.abs(b.level - snap.close) || a.level - b.level)
    .slice(0, maxPerSide);
  return [...nearest('S'), ...nearest('R')];
}

/** Preserve the established candidate method; only scan all valid strikes when a side has fewer than two usable candidates. */
export function selectCandidatesWithFallback(
  snap: MarketSnapshot, maxPerSide = 6,
): { candidates: Candidate[]; diagnostics: { primarySupport: number; primaryResistance: number; fallbackSupport: number; fallbackResistance: number; finalSupport: number; finalResistance: number } } {
  const withinRange = (candidate: Candidate) => Math.abs(candidate.level - snap.close) / snap.close < 0.02;
  const primaryPool = generateCandidates(snap, MAX_CANDIDATE_DISTANCE_PCT).filter(withinRange);
  const primary = selectNearestCandidates(snap, primaryPool, maxPerSide);
  const minSep = minimumLevelSeparation(snap);
  const spacedCount = (items: Candidate[], side: Side) => {
    const chosen: number[] = [];
    const ordered = items.filter((candidate) => candidate.side === side)
      .sort((a, b) => Math.abs(a.level - snap.close) - Math.abs(b.level - snap.close) || a.level - b.level);
    for (const candidate of ordered) {
      if (chosen.every((level) => Math.abs(level - candidate.level) >= minSep)) chosen.push(candidate.level);
    }
    return chosen.length;
  };
  const primarySupport = spacedCount(primary, 'S');
  const primaryResistance = spacedCount(primary, 'R');
  const fallback: Candidate[] = [];

  const addFallback = (side: Side) => {
    const accepted = primary.filter((candidate) => candidate.side === side).map((candidate) => candidate.level);
    const rows = snap.strikes
      .filter((strike) => {
        const oi = side === 'S' ? strike.peOi : strike.ceOi;
        return Number.isFinite(strike.strike) && strike.strike > 0 && Number.isFinite(oi) && oi > 0 &&
          (side === 'S' ? strike.strike < snap.close * 0.999 : strike.strike > snap.close * 1.001);
      })
      .filter((strike) => Math.abs(strike.strike - snap.close) / snap.close < 0.02)
      // Fallback must be OI-strength-led, not merely the nearest strike.
      .sort((a, b) => {
        const oiA = side === 'S' ? a.peOi : a.ceOi;
        const oiB = side === 'S' ? b.peOi : b.ceOi;
        return oiB - oiA || Math.abs(a.strike - snap.close) - Math.abs(b.strike - snap.close) || a.strike - b.strike;
      });
    for (const strike of rows) {
      const level = round2(strike.strike);
      if (accepted.some((existing) => Math.abs(existing - level) < minSep)) continue;
      fallback.push({
        level,
        side,
        source: side === 'S' ? 'Fallback put OI strike (writer unverified)' : 'Fallback call OI strike (writer unverified)',
      });
      accepted.push(level);
      if (spacedCount([...primary, ...fallback], side) >= 2) break;
    }
  };

  if (primarySupport < 2) addFallback('S');
  if (primaryResistance < 2) addFallback('R');

  const combined = [...primary, ...fallback];
  const deduped = combined.filter((candidate, index) =>
    combined.findIndex((other) => other.side === candidate.side && other.level === candidate.level) === index,
  );
  // Select the nearest levels subject to the same minimum separation used by
  // publication. A plain nearest-N slice can otherwise discard every spaced
  // fallback candidate when several primary candidates are tightly clustered.
  const selectSpaced = (side: Side) => {
    const chosen: Candidate[] = [];
    const ordered = deduped.filter((candidate) => candidate.side === side)
      .sort((a, b) => Math.abs(a.level - snap.close) - Math.abs(b.level - snap.close) || a.level - b.level);
    for (const candidate of ordered) {
      if (chosen.every((item) => Math.abs(item.level - candidate.level) >= minSep)) chosen.push(candidate);
      if (chosen.length === maxPerSide) break;
    }
    return chosen;
  };
  const candidates = [...selectSpaced('S'), ...selectSpaced('R')];
  return {
    candidates,
    diagnostics: {
      primarySupport,
      primaryResistance,
      fallbackSupport: fallback.filter((candidate) => candidate.side === 'S').length,
      fallbackResistance: fallback.filter((candidate) => candidate.side === 'R').length,
      finalSupport: spacedCount(candidates, 'S'),
      finalResistance: spacedCount(candidates, 'R'),
    },
  };
}

/**
 * Local OI-cluster discovery used by bounded production candidate generation.
 * PE OI is used only for support; CE OI only for resistance. A live candidate
 * is not proof of an option writer or seller.
 */
export function generateLocalOiClusterCandidates(
  snap: MarketSnapshot, side: Side, radius = 2, maxCandidates = 6,
  maxDistancePct = MAX_CANDIDATE_DISTANCE_PCT,
): Candidate[] {
  if (!Number.isInteger(radius) || radius < 1 || radius > 2) {
    throw new RangeError('OI cluster radius must be one or two neighbouring strikes.');
  }
  if (!Number.isInteger(maxCandidates) || maxCandidates < 1 || maxCandidates > 20) {
    throw new RangeError('OI cluster candidate limit must be between one and twenty.');
  }
  if (!Number.isFinite(snap.close) || snap.close <= 0) {
    throw new RangeError('OI cluster discovery requires a positive finite reference close.');
  }
  if (!Number.isFinite(maxDistancePct) || maxDistancePct <= 0) {
    throw new RangeError('OI cluster distance limit must be a positive finite number.');
  }

  const inRange = snap.strikes
    .filter((strike) => Number.isFinite(strike.strike) && strike.strike > 0 &&
      Math.abs(strike.strike - snap.close) / snap.close < maxDistancePct &&
      (side === 'S' ? strike.strike < snap.close * 0.999 : strike.strike > snap.close * 1.001))
    .sort((a, b) => a.strike - b.strike);
  const oiAt = (strike: StrikeData) => side === 'S' ? strike.peOi : strike.ceOi;
  if (inRange.some((strike) => !Number.isFinite(oiAt(strike)) || oiAt(strike) < 0)) {
    throw new RangeError('OI cluster discovery received invalid same-side OI.');
  }
  // Keep zero-OI strikes in the grid: dropping them would make non-adjacent
  // listed strikes look like neighbours and inflate local cluster density.
  const rows = inRange;
  if (rows.filter((strike) => oiAt(strike) > 0).length < 2) return [];

  const step = strikeGridInterval(snap);
  // Use actual strike distance so missing rows cannot masquerade as neighbours.
  const density = rows.map((centre) => rows.reduce((total, neighbour) => {
    const distance = Math.abs(neighbour.strike - centre.strike);
    const steps = Math.round(distance / step);
    if (steps > radius || Math.abs(distance - steps * step) > Math.max(0.01, step * 0.01)) return total;
    return total + oiAt(neighbour) / (2 ** steps);
  }, 0));
  const minSeparation = minimumLevelSeparation(snap);
  const peaks = rows
    .map((strike, index) => ({ strike, density: density[index], index }))
    .filter(({ strike, index }) => oiAt(strike) > 0 &&
      density[index] >= (density[index - 1] ?? -Infinity) &&
      density[index] >= (density[index + 1] ?? -Infinity) &&
      (density[index] > (density[index - 1] ?? -Infinity) ||
        density[index] > (density[index + 1] ?? -Infinity)),
    )
    .sort((a, b) => b.density - a.density ||
      Math.abs(a.strike.strike - snap.close) - Math.abs(b.strike.strike - snap.close) ||
      a.strike.strike - b.strike.strike);

  const selected: Candidate[] = [];
  for (const peak of peaks) {
    if (selected.some((candidate) => Math.abs(candidate.level - peak.strike.strike) < minSeparation)) continue;
    selected.push({
      level: round2(peak.strike.strike),
      side,
      source: side === 'S' ? 'PE local OI cluster (writer unverified)' : 'CE local OI cluster (writer unverified)',
    });
    if (selected.length === maxCandidates) break;
  }
  return selected;
}

/** Assign S1/R1 to the nearest selected level and S2/R2 to the next level outward. */
export function rankCandidatesByProximity(candidates: ScoredLevel[], referenceClose: number): ScoredLevel[] {
  if (!Number.isFinite(referenceClose) || referenceClose <= 0) throw new RangeError('Reference close must be a positive finite number.');
  return candidates.slice()
    .sort((a, b) => Math.abs(a.level - referenceClose) - Math.abs(b.level - referenceClose) || a.level - b.level)
    .map((candidate, index) => ({ ...candidate, rank: index + 1 }));
}

/** Auditable score components used by the live selector and historical rank backtest. */
export function scoreCandidateEvidence(features: number[]): {
  oiShareOfMax: number; oiConcentration: number; oiChangeNormalized: number;
  positiveOiAddition: number; optionVolume: number; proximity: number; score: number;
} {
  if (features.length < 5 || features.some((value) => !Number.isFinite(value))) {
    throw new RangeError('Candidate scoring requires at least five finite feature values.');
  }
  const proximity = Math.max(0, 1 - Math.abs(features[0]) / 1.5);
  const oiShareOfMax = features[1];
  const oiChangeNormalized = features[2];
  const positiveOiAddition = Math.max(0, Math.min(1, oiChangeNormalized));
  const oiConcentration = features[3];
  const optionVolume = features[4];
  if ([oiShareOfMax, oiConcentration, optionVolume].some((value) => value < 0 || value > 1)) {
    throw new RangeError('Normalized OI shares and option-volume share must be between zero and one.');
  }
  const score = 0.35 * oiConcentration + 0.25 * positiveOiAddition + 0.20 * optionVolume + 0.20 * proximity;
  if (![oiConcentration, positiveOiAddition, optionVolume, proximity, score].every(Number.isFinite)) {
    throw new RangeError('Candidate score components must be finite.');
  }
  return { oiShareOfMax, oiConcentration, oiChangeNormalized, positiveOiAddition, optionVolume, proximity, score };
}

/** Exact production heuristic selection, shared by live analysis and rank-level backtesting. */
export function selectPublishedLevels(snap: MarketSnapshot, candidates: Candidate[]): { scored: ScoredLevel[]; selected: ScoredLevel[]; nearest: ScoredLevel[] } {
  const scored = candidates.map((candidate) => {
    const features = extractFeatures(candidate, snap, candidates);
    const breakdown = scoreCandidateEvidence(features);
    const score = breakdown.score;
    return {
      ...candidate,
      score,
      scoreBreakdown: {
        oiShareOfMax: breakdown.oiShareOfMax,
        oiConcentration: breakdown.oiConcentration,
        oiChangeNormalized: breakdown.oiChangeNormalized,
        positiveOiAddition: breakdown.positiveOiAddition,
        optionVolume: breakdown.optionVolume,
        proximity: breakdown.proximity,
        heuristicScore: score,
        finalScore: score,
      },
      rank: 0,
      reasons: [],
    };
  });
  const minSep = minimumLevelSeparation(snap);
  const maxDistance = maximumPublishedLevelDistance(snap);
  const pick = (pool: ScoredLevel[], byScore: boolean, applyDistanceCap: boolean) => {
    const eligible = pool.filter((candidate) =>
      (candidate.side === 'S' ? candidate.level < snap.close : candidate.level > snap.close) &&
      (!applyDistanceCap || Math.abs(candidate.level - snap.close) <= maxDistance),
    );
    const compareDistance = (a: ScoredLevel, b: ScoredLevel) =>
      Math.abs(a.level - snap.close) - Math.abs(b.level - snap.close) ||
      a.level - b.level ||
      a.source.localeCompare(b.source);
    // Keep the strongest evidence inside the publication distance cap, then
    // label the selected pair by proximity as S1/S2 and R1/R2.
    const ordered = eligible.sort((a, b) => (byScore ? b.score - a.score : 0) || compareDistance(a, b));
    const chosen: ScoredLevel[] = [];
    for (const candidate of ordered) {
      if (chosen.every((item) => Math.abs(item.level - candidate.level) >= minSep)) chosen.push(candidate);
      if (chosen.length === 2) break;
    }
    const ranked = rankCandidatesByProximity(chosen, snap.close);
    // Apply the secondary gate after assigning the displayed rank.
    if (byScore && ranked.length === 2 &&
      ranked[1].score < ranked[0].score * MIN_SECONDARY_SCORE_RATIO) ranked.pop();
    return ranked;
  };
  const selected = [...pick(scored.filter((item) => item.side === 'S'), true, true), ...pick(scored.filter((item) => item.side === 'R'), true, true)];
  // Keep the nearest baseline unfiltered so the evaluation denominator is
  // comparable and the guard does not silently remove baseline observations.
  const nearest = [...pick(scored.filter((item) => item.side === 'S'), false, false), ...pick(scored.filter((item) => item.side === 'R'), false, false)];
  return { scored, selected, nearest };
}

export const FEATURE_NAMES = [
  'distance from close (%)',
  'OI at strike (share of side max)',
  'OI change at strike (normalised)',
  'OI dominance (share of side total)',
  'same-side option volume share',
  'round-strike proximity',
  'day trend (%)',
  'day range (%)',
  'close position in range',
  'weeks to expiry',
  'candidate rank on its side',
] as const;

function integerGcd(a: number, b: number): number {
  let left = Math.abs(a), right = Math.abs(b);
  while (right) [left, right] = [right, left % right];
  return left;
}

function strikeGridInterval(snap: MarketSnapshot): number {
  const strikes = [...new Set(snap.strikes.map((s) => s.strike))].sort((a, b) => a - b);
  let intervalHundredths = 0;
  for (let i = 1; i < strikes.length; i++) {
    const gap = Math.round((strikes[i] - strikes[i - 1]) * 100);
    if (gap > 0) intervalHundredths = integerGcd(intervalHundredths, gap);
  }
  if (intervalHundredths > 0) return intervalHundredths / 100;
  return snap.symbol === 'BANKNIFTY' ? 100 : snap.symbol === 'MIDCPNIFTY' ? 25 : 50;
}

/**
 * Explain the selected strike using EOD option OI/premium sign patterns.
 * These are positioning proxies only: the bhavcopy cannot identify who initiated a trade.
 */
export function buildEodReactionEvidence(candidate: Candidate, snap: MarketSnapshot): EodReactionEvidence {
  const row = snap.strikes.find((strike) => strike.strike === candidate.level);
  const isSupport = candidate.side === 'S';
  const oi = row ? (isSupport ? row.peOi : row.ceOi) : null;
  const oiChange = row ? (isSupport ? row.peOiChg : row.ceOiChg) : null;
  const premiumClose = row ? (isSupport ? row.peClose : row.ceClose) : null;
  const premiumPrevClose = row ? (isSupport ? row.pePrevClose : row.cePrevClose) : null;
  const previousOi = oi !== null && oiChange !== null ? oi - oiChange : null;
  const oiChangePct = previousOi !== null && previousOi > 0 && oiChange !== null
    ? (oiChange / previousOi) * 100 : null;
  const premiumChangePct = premiumClose !== null && premiumPrevClose !== null && premiumPrevClose !== undefined &&
    Number.isFinite(premiumClose) && Number.isFinite(premiumPrevClose) &&
    premiumClose > 0 && premiumPrevClose > 0
    ? ((premiumClose - premiumPrevClose) / premiumPrevClose) * 100 : null;

  let positioningSignal: EodReactionEvidence['positioningSignal'] = 'MIXED_OR_UNAVAILABLE';
  if (oiChangePct !== null && premiumChangePct !== null) {
    if (oiChangePct > 0 && premiumChangePct < 0) positioningSignal = 'POSSIBLE_WRITER_BUILD';
    else if (oiChangePct < 0 && premiumChangePct > 0) positioningSignal = 'POSSIBLE_WRITER_UNWIND';
    else if (oiChangePct > 0 && premiumChangePct > 0) positioningSignal = 'POSSIBLE_OPTION_BUYING';
    else if (oiChangePct < 0 && premiumChangePct < 0) positioningSignal = 'POSSIBLE_POSITION_REDUCTION';
  }

  const marketMovePct = snap.prevClose > 0 && Number.isFinite(snap.prevClose) && snap.close > 0
    ? ((snap.close - snap.prevClose) / snap.prevClose) * 100 : null;
  let marketContext: EodReactionEvidence['marketContext'] = 'UNAVAILABLE';
  if (marketMovePct !== null) {
    // The previous close-to-close move says whether price was moving toward this side's zone.
    // It is an approach cue, not a verdict that the level will hold or break.
    if (Math.abs(marketMovePct) < 0.15) marketContext = 'FLAT';
    else if ((isSupport && marketMovePct < 0) || (!isSupport && marketMovePct > 0)) {
      marketContext = 'APPROACHING_ZONE';
    } else marketContext = 'MOVING_AWAY_FROM_ZONE';
  }

  let breakPressure: EodReactionEvidence['breakPressure'] = 'UNAVAILABLE';
  if (positioningSignal !== 'MIXED_OR_UNAVAILABLE' || marketContext !== 'UNAVAILABLE') {
    const positioningWarnsOfBreak = positioningSignal === 'POSSIBLE_WRITER_UNWIND' ||
      positioningSignal === 'POSSIBLE_OPTION_BUYING';
    if (positioningWarnsOfBreak && marketContext === 'APPROACHING_ZONE') breakPressure = 'ELEVATED';
    else if (positioningWarnsOfBreak || marketContext === 'APPROACHING_ZONE' ||
      (positioningSignal === 'POSSIBLE_WRITER_BUILD' && marketContext !== 'MOVING_AWAY_FROM_ZONE')) {
      breakPressure = 'MIXED';
    } else if (positioningSignal === 'POSSIBLE_WRITER_BUILD' && marketContext === 'MOVING_AWAY_FROM_ZONE') {
      breakPressure = 'LOWER';
    } else {
      breakPressure = 'MIXED';
    }
  }

  const strikeStep = strikeGridInterval(snap);
  const halfStep = strikeStep / 2;
  return {
    zoneLow: round2(candidate.level - halfStep),
    zoneHigh: round2(candidate.level + halfStep),
    strikeStep,
    oiChangePct,
    premiumChangePct,
    positioningSignal,
    marketMovePct,
    marketContext,
    breakPressure,
  };
}

/** Respect the observed strike grid while retaining the percentage separation cap. */
export function minimumLevelSeparation(snap: MarketSnapshot): number {
  if (!Number.isFinite(snap.close) || snap.close <= 0) throw new RangeError('Reference close must be a positive finite number.');
  const interval = strikeGridInterval(snap);
  if (!Number.isFinite(interval) || interval <= 0) throw new RangeError('Strike-grid interval must be a positive finite number.');
  return Math.min(snap.close * 0.0012, interval);
}

/**
 * Conservative distance cap for secondary levels. This uses the prior
 * completed session's basis-adjusted futures range as context, not ATR.
 */
export const MAX_PUBLISH_DISTANCE_RANGE_MULTIPLIER = 2;

export function maximumPublishedLevelDistance(snap: MarketSnapshot): number {
  if (!Number.isFinite(snap.close) || snap.close <= 0) throw new RangeError('Reference close must be a positive finite number.');
  const sessionRange = snap.fut.high - snap.fut.low;
  if (!Number.isFinite(sessionRange) || sessionRange <= 0) throw new RangeError('Prior-session range proxy must be positive and finite.');
  const gridFloor = strikeGridInterval(snap) * 2;
  return Math.min(
    snap.close * MAX_CANDIDATE_DISTANCE_PCT,
    Math.max(gridFloor, sessionRange * MAX_PUBLISH_DISTANCE_RANGE_MULTIPLIER),
  );
}

/** Feature vector for one candidate on one day. CE and PE inputs stay separate. */
export function extractFeatures(cand: Candidate, snap: MarketSnapshot, all: Candidate[]): number[] {
  const close = snap.close;
  const distPct = ((cand.level - close) / close) * 100;
  const sideStrikes = snap.strikes.filter((s) =>
    Math.abs(s.strike - close) / close < MAX_CANDIDATE_DISTANCE_PCT &&
    (cand.side === 'S' ? s.strike < close : s.strike > close),
  );
  const oiAt = (s: StrikeData) => (cand.side === 'S' ? s.peOi : s.ceOi);
  const chgAt = (s: StrikeData) => (cand.side === 'S' ? s.peOiChg : s.ceOiChg);
  const volAt = (s: StrikeData) => (cand.side === 'S' ? s.peVol : s.ceVol);
  const maxOi = Math.max(1, ...sideStrikes.map(oiAt));
  const maxChg = Math.max(1, ...sideStrikes.map((s) => Math.abs(chgAt(s))));
  const totOi = Math.max(1, sideStrikes.reduce((a, s) => a + oiAt(s), 0));
  const totVol = Math.max(1, sideStrikes.reduce((a, s) => a + volAt(s), 0));

  const strikeRow = sideStrikes.find((s) => s.strike === cand.level);
  const oiShare = strikeRow ? oiAt(strikeRow) / maxOi : 0;
  const chgNorm = strikeRow ? chgAt(strikeRow) / maxChg : 0;
  const dominance = strikeRow ? oiAt(strikeRow) / totOi : 0;
  const volShare = strikeRow ? volAt(strikeRow) / totVol : 0;

  // Derive the actual strike interval from this selected expiry (FINNIFTY intervals vary by month).
  const step = strikeGridInterval(snap);
  const offset = ((cand.level % step) + step) % step;
  const roundProx = Math.max(0, 1 - Math.min(offset, step - offset) / (step / 2));

  const trendPct = snap.prevClose > 0 ? ((close - snap.prevClose) / snap.prevClose) * 100 : 0;
  const rangePct = close > 0 ? ((snap.fut.high - snap.fut.low) / close) * 100 : 0;
  const closePos = snap.fut.high > snap.fut.low ? (close - snap.fut.low) / (snap.fut.high - snap.fut.low) : 0.5;
  const sideCands = all.filter((c) => c.side === cand.side).sort((a, b) => Math.abs(a.level - close) - Math.abs(b.level - close));
  const rank = Math.max(0, sideCands.findIndex((c) => c.level === cand.level)) / Math.max(1, sideCands.length - 1);

  return [
    distPct, oiShare, chgNorm, dominance, volShare, roundProx,
    trendPct, rangePct, closePos, snap.daysToExpiry / 7, Number.isFinite(rank) ? rank : 0,
  ];
}

export type CandidateOutcome =
  | 'NO_TOUCH'
  | 'GAP_THROUGH'
  | 'TOUCH_CLOSE_HOLD_PROXY'
  | 'TOUCH_CLOSE_BREAK_PROXY'
  | 'AMBIGUOUS_CLOSE_AT_LEVEL'
  | 'INVALID_DATA';

/**
 * Classify next-session daily OHLC evidence. A close-side proxy is not proof of
 * intraday rejection; no-touch and gap-through outcomes are not binary failures.
 */
export function classifyCandidateOutcome(cand: Candidate, nextFut: FutData): CandidateOutcome {
  const values = [cand.level, nextFut.open, nextFut.high, nextFut.low, nextFut.close];
  if (values.some((value) => !Number.isFinite(value) || value <= 0) ||
    nextFut.high < nextFut.low || nextFut.open < nextFut.low || nextFut.open > nextFut.high ||
    nextFut.close < nextFut.low || nextFut.close > nextFut.high ||
    (cand.side !== 'S' && cand.side !== 'R')) return 'INVALID_DATA';

  // An open beyond the level invalidates it even if price later reverses.
  const gapThroughAtOpen = cand.side === 'S'
    ? nextFut.open < cand.level - 0.005
    : nextFut.open > cand.level + 0.005;
  if (gapThroughAtOpen) return 'GAP_THROUGH';

  const touched = nextFut.low <= cand.level && nextFut.high >= cand.level;
  if (!touched) {
    if (cand.side === 'S' && nextFut.high < cand.level) return 'GAP_THROUGH';
    if (cand.side === 'R' && nextFut.low > cand.level) return 'GAP_THROUGH';
    return 'NO_TOUCH';
  }

  if (Math.abs(nextFut.close - cand.level) < 0.005) return 'AMBIGUOUS_CLOSE_AT_LEVEL';
  const held = cand.side === 'S' ? nextFut.close > cand.level : nextFut.close < cand.level;
  return held ? 'TOUCH_CLOSE_HOLD_PROXY' : 'TOUCH_CLOSE_BREAK_PROXY';
}

/** Binary ML target only for levels actually intersected by the next-session range. */
export function labelCandidate(cand: Candidate, nextFut: FutData): 0 | 1 | null {
  const outcome = classifyCandidateOutcome(cand, nextFut);
  if (outcome === 'TOUCH_CLOSE_HOLD_PROXY') return 1;
  if (outcome === 'TOUCH_CLOSE_BREAK_PROXY') return 0;
  return null;
}


/** Exploratory 50/50 blend of current ranking and prior same-expiry OI concentration. */
export function selectPublishedLevelsWithPersistence(
  snap: MarketSnapshot, candidates: Candidate[], historyDays: DayData[],
): { scored: ScoredLevel[]; selected: ScoredLevel[]; nearest: ScoredLevel[] } {
  if (!historyDays.length) throw new Error('OI persistence requires historical NSE sessions.');
  const historyDates = historyDays.map((day) => day.tradeDate);
  if (historyDates.some((date) => !/^\d{4}-\d{2}-\d{2}$/.test(date) || date >= snap.tradeDate) ||
    new Set(historyDates).size !== historyDates.length) {
    throw new Error('OI persistence history contains an invalid, duplicate or future session; future-data leakage was blocked.');
  }
  const base = selectPublishedLevels(snap, candidates);
  const maps = historyDays.map((day) => {
    const rows = day.contracts.filter((r) => r.symbol === snap.symbol && r.expiry === snap.expiry && (r.type === 'CE' || r.type === 'PE') && r.strike > 0 && Number.isFinite(r.oi) && r.oi > 0);
    const ce = rows.filter((r) => r.type === 'CE');
    const pe = rows.filter((r) => r.type === 'PE');
    if (!ce.length || !pe.length) throw new Error('Incomplete same-expiry CE/PE OI history on ' + day.tradeDate + '.');
    // Match buildSnapshot: aggregate duplicate contract rows by strike before normalization.
    const aggregateByStrike = (contracts: typeof rows) => {
      const totals = new Map<number, number>();
      for (const row of contracts) {
        if (!Number.isFinite(row.strike) || row.strike <= 0 || !Number.isFinite(row.oi) || row.oi < 0) {
          throw new Error('Invalid same-expiry strike/OI row on ' + day.tradeDate + '.');
        }
        totals.set(row.strike, (totals.get(row.strike) ?? 0) + row.oi);
      }
      return totals;
    };
    const ceTotals = aggregateByStrike(ce);
    const peTotals = aggregateByStrike(pe);
    const maxCe = Math.max(0, ...ceTotals.values());
    const maxPe = Math.max(0, ...peTotals.values());
    if (!Number.isFinite(maxCe) || maxCe <= 0 || !Number.isFinite(maxPe) || maxPe <= 0) {
      throw new Error('Invalid same-expiry OI normalization data on ' + day.tradeDate + '.');
    }
    return {
      CE: new Map([...ceTotals].map(([strike, oi]) => [strike, oi / maxCe])),
      PE: new Map([...peTotals].map(([strike, oi]) => [strike, oi / maxPe])),
    };
  });
  const scored = base.scored.map((candidate) => {
    const side = candidate.side === 'S' ? 'PE' : 'CE';
    const persistence = maps.reduce((sum, day) => sum + (day[side].get(candidate.level) ?? 0), 0) / maps.length;
    const score = 0.5 * candidate.score + 0.5 * persistence;
    if (!Number.isFinite(score)) throw new Error('OI persistence score is non-computable.');
    const scoreBreakdown = candidate.scoreBreakdown
      ? { ...candidate.scoreBreakdown, persistenceScore: persistence, finalScore: score }
      : undefined;
    return { ...candidate, score, ...(scoreBreakdown ? { scoreBreakdown } : {}) };
  });
  const minSep = minimumLevelSeparation(snap);
  const pick = (pool: ScoredLevel[]) => {
    const chosen: ScoredLevel[] = [];
    const sorted = pool.slice().sort((a, b) => b.score - a.score || Math.abs(a.level - snap.close) - Math.abs(b.level - snap.close) || a.level - b.level || a.source.localeCompare(b.source));
    for (const item of sorted) {
      if (chosen.every((old) => Math.abs(old.level - item.level) >= minSep)) chosen.push(item);
      if (chosen.length === 2) break;
    }
    return rankCandidatesByProximity(chosen, snap.close);
  };
  const selected = [...pick(scored.filter((x) => x.side === 'S')), ...pick(scored.filter((x) => x.side === 'R'))];
  return { scored, selected, nearest: base.nearest };
}
