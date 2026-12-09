import type { Candidate, CandidateHistoryEvidence, DayData, MarketSnapshot, Side, StrikeData } from '@/types';
import { buildSnapshot } from './levels';

const PRICE_HISTORY_SESSIONS = 10;
const OPTION_HISTORY_SESSIONS = 5;

function clamp01(value: number): number {
  return Math.max(0, Math.min(1, value));
}

function evidenceForLevel(
  side: Side,
  level: number,
  optionSnapshots: MarketSnapshot[],
  priceSnapshots: MarketSnapshot[],
): CandidateHistoryEvidence {
  let optionSessions = 0, strongOiSessions = 0, oiStrengthTotal = 0, volumeStrengthTotal = 0;
  let premiumObservations = 0, writerCompatibleSessions = 0;
  let priceTouches = 0, priceHoldSessions = 0, priceBreakSessions = 0, priceGapThrough = 0;

  // Same-side option evidence is expiry-specific and deliberately uses the latest five sessions.
  for (const snapshot of optionSnapshots) {
    const sideStrikes = snapshot.strikes.filter((strike) => Math.abs(strike.strike - level) / level <= 0.03);
    const oiAt = (strike: StrikeData) => side === 'S' ? strike.peOi : strike.ceOi;
    const oiChangeAt = (strike: StrikeData) => side === 'S' ? strike.peOiChg : strike.ceOiChg;
    const volumeAt = (strike: StrikeData) => side === 'S' ? strike.peVol : strike.ceVol;
    const closeAt = (strike: StrikeData) => side === 'S' ? strike.peClose : strike.ceClose;
    const previousCloseAt = (strike: StrikeData) => side === 'S' ? strike.pePrevClose : strike.cePrevClose;
    const row = sideStrikes.find((strike) => strike.strike === level);
    if (!row) continue;

    optionSessions++;
    const maxOi = Math.max(1, ...sideStrikes.map(oiAt));
    const maxVolume = Math.max(1, ...sideStrikes.map(volumeAt));
    const oiStrength = clamp01(oiAt(row) / maxOi);
    oiStrengthTotal += oiStrength;
    volumeStrengthTotal += clamp01(volumeAt(row) / maxVolume);
    if (oiStrength >= 0.55) strongOiSessions++;
    const optionClose = closeAt(row), optionPrevClose = previousCloseAt(row);
    const underlyingChange = snapshot.prevClose > 0 ? (snapshot.close - snapshot.prevClose) / snapshot.prevClose : 0;
    const favorableUnderlyingMove = side === 'S' ? underlyingChange > 0 : underlyingChange < 0;
    if (optionClose !== null && typeof optionPrevClose === 'number' && Number.isFinite(optionClose) &&
      Number.isFinite(optionPrevClose) && optionClose > 0 && optionPrevClose > 0) {
      premiumObservations++;
      if (oiChangeAt(row) > 0 && optionClose < optionPrevClose && favorableUnderlyingMove) writerCompatibleSessions++;
    }
  }

  // Daily price structure is independent of which option expiry was selected that day.
  for (const snapshot of priceSnapshots) {
    const { open, high, low, close } = snapshot.fut;
    const intersects = low <= level && high >= level;
    const openedBeyond = side === 'S' ? open < level : open > level;
    const stayedBeyond = side === 'S' ? high < level : low > level;
    if (intersects) priceTouches++;
    if (openedBeyond || stayedBeyond) priceGapThrough++;
    else if (intersects && (side === 'S' ? close > level : close < level)) priceHoldSessions++;
    else if (intersects) priceBreakSessions++;
  }

  const decisiveTouches = priceHoldSessions + priceBreakSessions;
  return {
    optionSessions,
    oiPersistence: optionSessions ? strongOiSessions / optionSessions : 0,
    averageOiStrength: optionSessions ? oiStrengthTotal / optionSessions : 0,
    writerCompatibleRate: premiumObservations ? writerCompatibleSessions / premiumObservations : 0,
    premiumObservations,
    averageVolumeStrength: optionSessions ? volumeStrengthTotal / optionSessions : 0,
    priceTouches, priceHoldSessions, priceBreakSessions, priceGapThrough,
    priceHoldRate: decisiveTouches ? priceHoldSessions / decisiveTouches : 0,
  };
}

/** Five-session same-expiry option evidence plus ten-session price history, shared by live and backtest. */
export function buildPersistentCandidates(historyDays: DayData[], current: MarketSnapshot): Candidate[] {
  if (historyDays.length !== PRICE_HISTORY_SESSIONS) {
    throw new RangeError('Persistent OI analysis requires exactly 10 consecutive NSE sessions; received ' + historyDays.length + '.');
  }
  const ordered = [...historyDays].sort((a, b) => a.tradeDate.localeCompare(b.tradeDate));
  if (ordered[ordered.length - 1]?.tradeDate !== current.tradeDate) {
    throw new Error('Persistent OI history must end on the current analysis session.');
  }
  for (let i = 1; i < ordered.length; i++) {
    if (ordered[i - 1].tradeDate === ordered[i].tradeDate) throw new Error('Persistent OI history contains a duplicate NSE session.');
  }
  const priceSnapshots = ordered.map((day, index) => day.tradeDate === current.tradeDate
    ? current : buildSnapshot(day, index > 0 ? ordered[index - 1] : null, null, current.symbol, null),
  ).filter((item): item is MarketSnapshot => item !== null);
  if (priceSnapshots.length < 8) {
    throw new Error('Only ' + priceSnapshots.length + ' of 10 sessions have valid futures/price structure; at least 8 are required.');
  }
  const optionSnapshots = ordered.slice(-OPTION_HISTORY_SESSIONS).map((day, index) => {
    const orderedIndex = ordered.length - OPTION_HISTORY_SESSIONS + index;
    return day.tradeDate === current.tradeDate
      ? current : buildSnapshot(day, orderedIndex > 0 ? ordered[orderedIndex - 1] : null, null, current.symbol, current.expiry);
  }).filter((item): item is MarketSnapshot => item !== null);

  const candidates = new Map<string, Candidate>();
  const add = (rawLevel: number, side: Side, source: string) => {
    if (!Number.isFinite(rawLevel) || rawLevel <= 0 ||
      Math.abs(rawLevel - current.close) / current.close >= 0.02 ||
      (side === 'S' ? rawLevel >= current.close * 0.999 : rawLevel <= current.close * 1.001)) return;
    const level = Math.round(rawLevel * 100) / 100;
    const key = side + ':' + level.toFixed(2);
    const evidence = evidenceForLevel(side, level, optionSnapshots, priceSnapshots);
    const existing = candidates.get(key);
    if (existing) {
      if (!existing.source.split(' + ').includes(source)) existing.source += ' + ' + source;
      existing.history = evidence;
    } else candidates.set(key, { level, side, source, history: evidence });
  };

  for (const strike of current.strikes) {
    const side: Side | null = strike.strike < current.close * 0.999 ? 'S'
      : strike.strike > current.close * 1.001 ? 'R' : null;
    if (!side) continue;
    const oi = side === 'S' ? strike.peOi : strike.ceOi;
    const oiChange = side === 'S' ? strike.peOiChg : strike.ceOiChg;
    const volume = side === 'S' ? strike.peVol : strike.ceVol;
    const history = evidenceForLevel(side, strike.strike, optionSnapshots, priceSnapshots);
    if (oi <= 0 && history.oiPersistence < 0.20 && history.priceTouches < 2) continue;
    const tags = [side === 'S' ? 'Put strike' : 'Call strike'];
    if (history.oiPersistence >= 0.30) tags.push('persistent OI');
    if (history.writerCompatibleRate >= 0.30 && history.premiumObservations >= 3) tags.push('writer-compatible OI/premium');
    if (history.priceTouches >= 2 && history.priceHoldRate >= 0.50) tags.push('historical price confluence');
    if (oiChange > 0) tags.push('current OI addition');
    if (volume > 0) tags.push('current-side volume');
    add(strike.strike, side, tags.join(' + '));
  }
  for (const snapshot of priceSnapshots) {
    add(snapshot.fut.low, 'S', 'underlying-equivalent session low ' + snapshot.tradeDate);
    add(snapshot.fut.high, 'R', 'underlying-equivalent session high ' + snapshot.tradeDate);
  }
  return [...candidates.values()].sort((a, b) =>
    a.side.localeCompare(b.side) ||
    Math.abs(a.level - current.close) - Math.abs(b.level - current.close) || a.level - b.level,
  );
}
