import type { ContractRow, DayData, MarketSnapshot, Side } from '@/types';
import { buildSnapshot } from './levels';
import { nextWeekday } from './nse';

export interface SellerFootprintObservation {
  date: string;
  openInterest: number;
  oiChange: number;
  premiumChangePct: number;
  volume: number;
  sellerCompatible: boolean;
}

export interface SellerFootprintZone {
  side: Side;
  rank: number;
  strike: number;
  low: number;
  high: number;
  score: number;
  confidence: 'HIGH' | 'MEDIUM' | 'LOW';
  persistence: number;
  observedSessions: number;
  netOiChange: number;
  observations: SellerFootprintObservation[];
  oiChange: number;
  premiumChangePct: number;
  volume: number;
  deltaFactor: number;
  deltaEquivalentOi: number;
  dailyReaction: 'REJECTION_PROXY' | 'NOT_CONFIRMED';
  evidence: string[];
}

export interface SellerFootprintReport {
  symbol: string;
  tradeDate: string;
  forDate: string;
  expiry: string;
  close: number;
  historySessions: number;
  usedSessions: string[];
  excludedSessions: { date: string; reason: string }[];
  deltaRows: number;
  deltaCoverage: { CE: number; PE: number };
  zones: SellerFootprintZone[];
  note: string;
}

type SideEvidence = {
  strike: number;
  side: Side;
  current: ContractRow;
  events: number;
  observed: number;
  deltaFactor: number;
  deltaEquivalentOi: number;
  volumeShare: number;
  premiumChangePct: number;
  reaction: boolean;
  score: number;
  activeToday: boolean;
  firstObservedOi: number;
  netOiChange: number;
  observations: SellerFootprintObservation[];
};

function nearestExpiry(day: DayData, symbol: string): string | null {
  const expiries = [...new Set(day.contracts
    .filter((row) => row.symbol === symbol && (row.type === 'CE' || row.type === 'PE') && row.expiry > day.tradeDate)
    .map((row) => row.expiry))].sort();
  return expiries[0] ?? null;
}

function median(values: number[]): number {
  if (!values.length) return 0;
  const sorted = values.slice().sort((a, b) => a - b);
  const mid = Math.floor(sorted.length / 2);
  return sorted.length % 2 ? sorted[mid] : (sorted[mid - 1] + sorted[mid]) / 2;
}

function percentile(values: number[], p: number): number {
  if (!values.length) return 0;
  const sorted = values.slice().sort((a, b) => a - b);
  return sorted[Math.min(sorted.length - 1, Math.floor((sorted.length - 1) * p))];
}

function strikeStep(snapshot: MarketSnapshot): number {
  const nearby = snapshot.strikes
    .map((row) => row.strike)
    .filter((strike) => Math.abs(strike - snapshot.close) / snapshot.close <= 0.04)
    .sort((a, b) => a - b);
  const gaps = nearby.slice(1).map((strike, index) => strike - nearby[index]).filter((gap) => gap > 0);
  return median(gaps) || (snapshot.symbol === 'BANKNIFTY' ? 100 : snapshot.symbol === 'MIDCPNIFTY' ? 25 : 50);
}

function optionRow(day: DayData, symbol: string, expiry: string, strike: number, type: 'CE' | 'PE'): ContractRow | undefined {
  return day.contracts.find((row) =>
    row.symbol === symbol && row.expiry === expiry && row.strike === strike && row.type === type,
  );
}

function deltaMap(day: DayData, symbol: string, expiry: string, type: 'CE' | 'PE'): Map<number, number> {
  const result = new Map<number, number>();
  for (const row of day.contractDeltas ?? []) {
    if (row.symbol === symbol && row.expiry === expiry && row.optionType === type) {
      result.set(row.strike, Math.abs(row.deltaFactor));
    }
  }
  return result;
}

function dailyReaction(side: Side, strike: number, snapshot: MarketSnapshot, step: number): boolean {
  // This is a daily OHLC proximity/close-side proxy, not proof of intraday seller defence.
  if (side === 'S') return snapshot.fut.low <= strike + step * 0.5 && snapshot.close > strike;
  return snapshot.fut.high >= strike - step * 0.5 && snapshot.close < strike;
}

/**
 * A second zone must be a separate peak in same-side delta-equivalent OI,
 * not merely another qualifying strike. The valley must fall at least 30%
 * below the weaker peak, and the peaks must have an intervening strike.
 */
function selectIndependentSideZones(
  candidates: SideEvidence[],
  sideRows: ContractRow[],
  delta: Map<number, number>,
  step: number,
  close: number,
): SideEvidence[] {
  const profile = sideRows
    .filter((row) => row.oi > 0 && Math.abs(row.strike - close) / close <= 0.02)
    .flatMap((row) => {
      const factor = delta.get(row.strike);
      return factor === undefined ? [] : [{ strike: row.strike, exposure: row.oi * Math.abs(factor) }];
    })
    .filter((row) => Number.isFinite(row.exposure) && row.exposure > 0)
    .sort((a, b) => a.strike - b.strike);
  const profileIndex = new Map(profile.map((row, index) => [row.strike, index] as const));
  const peaks = candidates.filter((candidate) => {
    const index = profileIndex.get(candidate.strike);
    if (index === undefined) return false;
    const exposure = profile[index].exposure;
    const left = profile[index - 1]?.exposure ?? 0;
    const right = profile[index + 1]?.exposure ?? 0;
    return exposure > Math.max(left, right) * 1.10;
  }).sort((a, b) =>
    b.score - a.score || b.deltaEquivalentOi - a.deltaEquivalentOi ||
    Math.abs(a.strike - close) - Math.abs(b.strike - close),
  );
  const rankedCandidates = candidates.slice().sort((a, b) =>
    b.score - a.score || b.deltaEquivalentOi - a.deltaEquivalentOi ||
    Math.abs(a.strike - close) - Math.abs(b.strike - close),
  );
  if (!rankedCandidates.length) return [];

  // Preserve one best qualified level even when the profile is monotonic or lacks
  // enough adjacent strikes to prove a local maximum. Never infer a second zone
  // from that weaker structural evidence.
  const primary = peaks[0] ?? rankedCandidates[0];
  const secondary = peaks.length ? peaks.slice(1).find((candidate) => {
    // A second zone must independently reach at least MEDIUM evidence.
    // A local peak with a LOW score is not sufficient to publish S2/R2.
    if (candidate.score < 0.55) return false;
    if (Math.abs(candidate.strike - primary.strike) < step * 2 - 1e-9) return false;
    const lower = Math.min(primary.strike, candidate.strike);
    const upper = Math.max(primary.strike, candidate.strike);
    const between = profile.filter((row) => row.strike > lower && row.strike < upper);
    if (!between.length) return false;
    const valley = Math.min(...between.map((row) => row.exposure));
    const weakerPeak = Math.min(primary.deltaEquivalentOi, candidate.deltaEquivalentOi);
    return weakerPeak > 0 && valley / weakerPeak <= 0.50;
  }) : undefined;

  return (secondary ? [primary, secondary] : [primary]).sort((a, b) =>
    Math.abs(a.strike - close) - Math.abs(b.strike - close) || a.strike - b.strike,
  );
}

/**
 * Detect persistent seller-compatible option positioning from the same listed expiry
 * across a chronological set of NSE UDiFF sessions. The latest Contract Delta file is
 * required and joined by symbol/expiry/strike/option type. It is a weighting input only:
 * neither report proves which party initiated a trade.
 */
export function buildSellerFootprintReport(daysNewestFirst: DayData[], symbol: string, selectedExpiry: string | null = null): SellerFootprintReport {
  if (daysNewestFirst.length < 5) throw new Error('At least five accepted NSE sessions are required for footprint analysis.');
  const days = daysNewestFirst.slice().sort((a, b) => a.tradeDate.localeCompare(b.tradeDate));
  const latest = days[days.length - 1];
  const previous = days.length > 1 ? days[days.length - 2] : null;
  if (!previous) throw new Error('Previous NSE session is missing.');
  const expiry = selectedExpiry ?? nearestExpiry(latest, symbol);
  if (!expiry) throw new Error('No listed option expiry is available for the selected index.');
  const availableExpiries = [...new Set(latest.contracts
    .filter((row) => row.symbol === symbol && (row.type === 'CE' || row.type === 'PE') && row.expiry >= latest.tradeDate)
    .map((row) => row.expiry))];
  if (!availableExpiries.includes(expiry)) {
    throw new Error('Selected expiry ' + expiry + ' is not available for ' + symbol + ' on ' + latest.tradeDate + '. Reload the selected date and choose an expiry listed by NSE.');
  }
  const snapshot = buildSnapshot(latest, previous, null, symbol, expiry);
  if (!snapshot) throw new Error('Latest UDiFF data cannot produce a complete underlying reference snapshot.');

  const latestRows = latest.contracts.filter((row) =>
    row.symbol === symbol && row.expiry === expiry && (row.type === 'CE' || row.type === 'PE'),
  );
  const ceDelta = deltaMap(latest, symbol, expiry, 'CE');
  const peDelta = deltaMap(latest, symbol, expiry, 'PE');
  const countCoverage = (type: 'CE' | 'PE') => {
    const eligible = latestRows.filter((row) => row.type === type && row.oi > 0);
    const matched = eligible.filter((row) => (type === 'CE' ? ceDelta : peDelta).has(row.strike)).length;
    return eligible.length ? matched / eligible.length : 0;
  };
  const deltaCoverage = { CE: countCoverage('CE'), PE: countCoverage('PE') };
  if (!latest.contractDeltas?.length || deltaCoverage.CE < 0.90 || deltaCoverage.PE < 0.90) {
    throw new Error(
      'NSE Contract Delta is mandatory for this engine, but the latest report is missing or incomplete. ' +
      'CE coverage: ' + (deltaCoverage.CE * 100).toFixed(1) + '%, PE coverage: ' +
      (deltaCoverage.PE * 100).toFixed(1) + '%. No fallback S/R levels will be published.',
    );
  }

  const hasBothOptionSides = (day: DayData) => {
    const rows = day.contracts.filter((row) =>
      row.symbol === symbol && row.expiry === expiry && (row.type === 'CE' || row.type === 'PE'),
    );
    return rows.some((row) => row.type === 'CE') && rows.some((row) => row.type === 'PE');
  };
  const usedDays = days.filter(hasBothOptionSides);
  const excludedSessions = days
    .filter((day) => !usedDays.includes(day))
    .map((day) => ({ date: day.tradeDate, reason: 'Selected expiry did not contain both CE and PE contracts; excluded to preserve side-complete history.' }));
  if (usedDays.length < 5) throw new Error('Fewer than five sessions contain both CE and PE contracts for the same selected expiry. No incomplete or expiry-mixed footprint will be calculated.');

  const step = strikeStep(snapshot);
  const allEvidence: SideEvidence[] = [];
  for (const side of ['S', 'R'] as Side[]) {
    const type = side === 'S' ? 'PE' : 'CE';
    const delta = type === 'CE' ? ceDelta : peDelta;
    const latestCandidates = latestRows.filter((row) =>
      row.type === type && row.oi > 0 && row.volume > 0 &&
      (side === 'S' ? row.strike < snapshot.close : row.strike > snapshot.close) &&
      Math.abs(row.strike - snapshot.close) / snapshot.close <= 0.02,
    );
    const oiChanges = latestCandidates.map((row) => Math.max(0, row.oiChg));
    const premiumDrops = latestCandidates.map((row) =>
      row.prevClose > 0 ? Math.max(0, (row.prevClose - row.close) / row.prevClose * 100) : 0,
    );
    const volumes = latestCandidates.map((row) => row.volume);
    const maxOiChange = Math.max(1, percentile(oiChanges, 0.90));
    const maxPremiumDrop = Math.max(0.25, percentile(premiumDrops, 0.90));
    const maxVolume = Math.max(1, percentile(volumes, 0.90));
    const maxDeltaOi = Math.max(1, ...latestCandidates.map((row) => row.oi * (delta.get(row.strike) ?? 0)));
    const sideTotalVolume = Math.max(1, latestCandidates.reduce((sum, row) => sum + row.volume, 0));

    for (const current of latestCandidates) {
      // Seller-compatible daily pattern: OI expands while option premium contracts.
      // It is a proxy; theta, IV and underlying movement can also reduce option premium.
      const premiumChangePct = current.prevClose > 0
        ? (current.close - current.prevClose) / current.prevClose * 100
        : 0;
      const activeToday = current.oiChg > 0 && premiumChangePct <= -0.25;
      let events = 0;
      let observed = 0;
      let firstObservedOi = 0;
      const observations: SellerFootprintObservation[] = [];
      for (const day of usedDays) {
        const row = optionRow(day, symbol, expiry, current.strike, type);
        if (!row || row.prevClose <= 0 || row.oi <= 0) continue;
        observed++;
        if (firstObservedOi === 0) firstObservedOi = row.oi;
        const changePct = (row.close - row.prevClose) / row.prevClose * 100;
        const sellerCompatible = row.oiChg > 0 && changePct <= -0.25;
        if (sellerCompatible) events++;
        observations.push({
          date: day.tradeDate, openInterest: row.oi, oiChange: row.oiChg,
          premiumChangePct: changePct, volume: row.volume, sellerCompatible,
        });
      }
      if (observed < 5 || events < 2 || firstObservedOi <= 0 || current.oi <= firstObservedOi) continue;
      const netOiChange = current.oi - firstObservedOi;

      const deltaFactor = delta.get(current.strike) ?? 0;
      const deltaEquivalentOi = current.oi * deltaFactor;
      const oiScore = Math.min(1, current.oiChg / maxOiChange);
      const premiumScore = Math.min(1, Math.max(0, -premiumChangePct) / maxPremiumDrop);
      const volumeShare = current.volume / sideTotalVolume;
      const volumeScore = Math.min(1, current.volume / maxVolume);
      const deltaScore = Math.min(1, deltaEquivalentOi / maxDeltaOi);
      const persistenceScore = events / observed;
      const reaction = dailyReaction(side, current.strike, snapshot, step);
      const reactionScore = reaction ? 1 : 0;
      const currentSignalScore = activeToday ? 1 : 0;
      const score = 0.25 * persistenceScore + 0.20 * oiScore + 0.15 * premiumScore +
        0.10 * volumeScore + 0.10 * deltaScore + 0.10 * reactionScore + 0.10 * currentSignalScore;

      allEvidence.push({
        strike: current.strike, side, current, events, observed, deltaFactor,
        deltaEquivalentOi, volumeShare, premiumChangePct, reaction, score, activeToday,
        firstObservedOi, netOiChange, observations,
      });
    }
  }

  const zones: SellerFootprintZone[] = [];
  for (const side of ['S', 'R'] as Side[]) {
    const type = side === 'S' ? 'PE' : 'CE';
    const delta = type === 'CE' ? ceDelta : peDelta;
    const sideRows = latestRows.filter((row) =>
      row.type === type && (side === 'S' ? row.strike < snapshot.close : row.strike > snapshot.close),
    );
    const candidates = allEvidence.filter((row) => row.side === side);
    const selected = selectIndependentSideZones(candidates, sideRows, delta, step, snapshot.close);
    selected.forEach((row, index) => {
      const confidence = row.score >= 0.75 && row.events >= 4 ? 'HIGH'
        : row.score >= 0.55 && row.events >= 3 ? 'MEDIUM' : 'LOW';
      zones.push({
        side, rank: index + 1, strike: row.strike,
        low: Math.round((row.strike - step * 0.5) * 100) / 100,
        high: Math.round((row.strike + step * 0.5) * 100) / 100,
        score: row.score, confidence, persistence: row.events / row.observed,
        observedSessions: row.observed, netOiChange: row.netOiChange,
        observations: row.observations, oiChange: row.current.oiChg,
        premiumChangePct: row.premiumChangePct, volume: row.current.volume,
        deltaFactor: row.deltaFactor, deltaEquivalentOi: row.deltaEquivalentOi,
        dailyReaction: row.reaction ? 'REJECTION_PROXY' : 'NOT_CONFIRMED',
        evidence: [
          row.activeToday ? 'OI increased while option premium fell on the signal session.' : 'Current session did not add a fresh OI-up/premium-down signal; the zone qualifies from persistent multi-session evidence and net OI growth.',
          row.events + ' seller-compatible sessions out of ' + row.observed + ' observed sessions in the same expiry; net OI grew by ' + Math.round(row.netOiChange).toLocaleString('en-IN') + ' from the first to the signal session.',
          'NSE delta-equivalent OI: ' + Math.round(row.deltaEquivalentOi).toLocaleString('en-IN') + '.',
          row.reaction ? 'Underlying daily range/close is consistent with a rejection proxy.' : 'No daily rejection proxy at this zone on the signal session.',
          'This is seller-compatible positioning, not proof of seller identity or aggressor side.',
        ],
      });
    });
  }

  const usedSessions = usedDays.map((day) => day.tradeDate);
  return {
    symbol, tradeDate: latest.tradeDate, forDate: nextWeekday(latest.tradeDate),
    expiry, close: snapshot.close, historySessions: usedDays.length, usedSessions,
    excludedSessions, deltaRows: latest.contractDeltas?.length ?? 0,
    deltaCoverage, zones,
    note: 'Zones are based on same-expiry multi-session UDiFF OI/premium patterns plus NSE EOD Contract Delta. A second zone is shown only when it forms a separate same-side delta-equivalent OI peak with an intervening valley at least 30% below the weaker peak; otherwise the engine shows one zone. The score is a relative evidence rank, not a probability. Daily OHLC can only provide a rejection proxy; it cannot prove intraday defence or identify individual sellers.',
  };
}
