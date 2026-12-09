import type { Candidate, CandidateHistoryEvidence, DayData, MarketSnapshot, Side, StrikeData } from '@/types';
import { buildSnapshot } from './levels';

const HISTORY_SESSIONS = 10;
const MIN_VALID_EXPIRY_SESSIONS = 8;

function clamp01(value: number): number {
  return Math.max(0, Math.min(1, value));
}

function evidenceForLevel(side: Side, level: number, snapshots: MarketSnapshot[]): CandidateHistoryEvidence {
  let optionSessions = 0, strongOiSessions = 0, oiStrengthTotal = 0, volumeStrengthTotal = 0;
  let premiumObservations = 0, writerCompatibleSessions = 0;
  let priceTouches = 0, priceHoldSessions = 0, priceBreakSessions = 0, priceGapThrough = 0;

  for (const snapshot of snapshots) {
    // Follow the same option side and strike through time. A PE remains PE evidence
    // even if the underlying later moves below that strike; historical moneyness must
    // not silently erase its open-interest history.
    const sideStrikes = snapshot.strikes.filter((strike) =>
      Math.abs(strike.strike - level) / level <= 0.03,
    );
    const oiAt = (s: StrikeData) => side === 'S' ? s.peOi : s.ceOi;
    const oiChangeAt = (s: StrikeData) => side === 'S' ? s.peOiChg : s.ceOiChg;
    const volumeAt = (s: StrikeData) => side === 'S' ? s.peVol : s.ceVol;
    const closeAt = (s: StrikeData) => side === 'S' ? s.peClose : s.ceClose;
    const previousCloseAt = (s: StrikeData) => side === 'S' ? s.pePrevClose : s.cePrevClose;
    const row = sideStrikes.find((s) => s.strike === level);

    if (row) {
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

/** Same-expiry, same-side evidence over ten consecutive NSE sessions; shared by live and backtest. */
export function buildPersistentCandidates(historyDays: DayData[], current: MarketSnapshot): Candidate[] {
  if (historyDays.length !== HISTORY_SESSIONS) {
    throw new RangeError('Persistent OI analysis requires exactly 10 consecutive NSE sessions; received ' + historyDays.length + '.');
  }
  const ordered = [...historyDays].sort((a, b) => a.tradeDate.localeCompare(b.tradeDate));
  if (ordered[ordered.length - 1]?.tradeDate !== current.tradeDate) {
    throw new Error('Persistent OI history must end on the current analysis session.');
  }
  for (let i = 1; i < ordered.length; i++) {
    if (ordered[i - 1].tradeDate === ordered[i].tradeDate) throw new Error('Persistent OI history contains a duplicate NSE session.');
  }
  const snapshots = ordered.map((day, index) => day.tradeDate === current.tradeDate
    ? current : buildSnapshot(day, index > 0 ? ordered[index - 1] : null, null, current.symbol, current.expiry),
  ).filter((item): item is MarketSnapshot => item !== null);
  if (snapshots.length < MIN_VALID_EXPIRY_SESSIONS) {
    throw new Error('Selected expiry ' + current.expiry + ' is valid in only ' + snapshots.length + ' of 10 history sessions; at least 8 are required.');
  }

  const candidates = new Map<string, Candidate>();
  const add = (rawLevel: number, side: Side, source: string) => {
    if (!Number.isFinite(rawLevel) || rawLevel <= 0 ||
      Math.abs(rawLevel - current.close) / current.close >= 0.02 ||
      (side === 'S' ? rawLevel >= current.close * 0.999 : rawLevel <= current.close * 1.001)) return;
    const level = Math.round(rawLevel * 100) / 100;
    const key = side + ':' + level.toFixed(2);
    const evidence = evidenceForLevel(side, level, snapshots);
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
    const history = evidenceForLevel(side, strike.strike, snapshots);
    if (oi <= 0 && history.oiPersistence < 0.20 && history.priceTouches < 2) continue;
    const tags = [side === 'S' ? 'Put strike' : 'Call strike'];
    if (history.oiPersistence >= 0.30) tags.push('persistent OI');
    if (history.writerCompatibleRate >= 0.30 && history.premiumObservations >= 3) tags.push('writer-compatible OI/premium');
    if (history.priceTouches >= 2 && history.priceHoldRate >= 0.50) tags.push('historical price confluence');
    if (oiChange > 0) tags.push('current OI addition');
    if (volume > 0) tags.push('current-side volume');
    add(strike.strike, side, tags.join(' + '));
  }
  for (const snapshot of snapshots) {
    add(snapshot.fut.low, 'S', 'underlying-equivalent session low ' + snapshot.tradeDate);
    add(snapshot.fut.high, 'R', 'underlying-equivalent session high ' + snapshot.tradeDate);
  }
  return [...candidates.values()].sort((a, b) =>
    a.side.localeCompare(b.side) ||
    Math.abs(a.level - current.close) - Math.abs(b.level - current.close) || a.level - b.level,
  );
}
