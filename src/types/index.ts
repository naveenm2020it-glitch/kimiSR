// ---------- Core market data types ----------

export type OptType = 'FUT' | 'CE' | 'PE';

export interface ContractRow {
  symbol: string;
  type: OptType;
  expiry: string; // ISO yyyy-mm-dd
  strike: number; // 0 for futures
  open: number;
  high: number;
  low: number;
  close: number;
  prevClose: number;
  oi: number;
  oiChg: number;
  volume: number; // contracts
  turnover: number; // Rs lakhs (as published)
  underlying?: number | null; // UDiFF UndrlygPric: underlying index/asset close for the contract
}

/** One trading day of F&O bhavcopy data */
export interface DayData {
  tradeDate: string; // ISO yyyy-mm-dd (verified from inside the file)
  sourceName: string; // file name it was parsed from
  contracts: ContractRow[];
  ignoredNonDerivativeRows?: number; // parser-counted rows excluded because they are not recognised as derivatives
}

export interface StrikeData {
  strike: number;
  ceOi: number;
  peOi: number;
  ceOiChg: number;
  peOiChg: number;
  ceVol: number;
  peVol: number;
  ceClose: number | null;
  peClose: number | null;
  cePrevClose?: number | null;
  pePrevClose?: number | null;
}

export interface FutData {
  open: number;
  high: number;
  low: number;
  close: number;
  prevClose: number;
  volume: number;
  oi: number;
  oiChg: number;
}

export interface MarketSnapshot {
  tradeDate: string;
  symbol: string;
  expiry: string;
  fut: FutData; // spot-equivalent OHLC, futures OHLC adjusted by the same-day closing basis
  prevFut: FutData | null; // previous session spot-equivalent OHLC
  nextFut: FutData | null; // next session spot-equivalent OHLC (backtest label only)
  strikes: StrikeData[]; // sorted ascending
  close: number; // UDiFF underlying close (spot/index reference), not the futures close
  prevClose: number;
  maxPain: number;
  daysToExpiry: number;
  availableExpiries: string[];
}

export type Side = 'S' | 'R';

export interface Candidate {
  level: number;
  side: Side;
  source: string;
}

export interface ScoreBreakdown {
  oiShareOfMax: number;
  oiConcentration: number;
  oiChangeNormalized: number;
  positiveOiAddition: number;
  optionVolume: number;
  proximity: number;
  heuristicScore: number;
  persistenceScore?: number;
  finalScore: number;
}

export type EodPositioningSignal =
  | 'POSSIBLE_WRITER_BUILD'
  | 'POSSIBLE_WRITER_UNWIND'
  | 'POSSIBLE_OPTION_BUYING'
  | 'POSSIBLE_POSITION_REDUCTION'
  | 'MIXED_OR_UNAVAILABLE';

export type EodMarketContext = 'APPROACHING_ZONE' | 'MOVING_AWAY_FROM_ZONE' | 'FLAT' | 'UNAVAILABLE';
export type EodBreakPressure = 'ELEVATED' | 'MIXED' | 'LOWER' | 'UNAVAILABLE';

/** End-of-day positioning signs are proxies only; they are not proof of sellers or panic. */
export interface EodReactionEvidence {
  zoneLow: number;
  zoneHigh: number;
  strikeStep: number;
  oiChangePct: number | null;
  premiumChangePct: number | null;
  positioningSignal: EodPositioningSignal;
  marketMovePct: number | null;
  marketContext: EodMarketContext;
  breakPressure: EodBreakPressure;
}

export interface ScoredLevel extends Candidate {
  score: number; // relative model/heuristic ranking score (not a calibrated probability)
  rank: number;
  reasons: string[];
  scoreBreakdown?: ScoreBreakdown;
  eodEvidence?: EodReactionEvidence;
}

export interface LevelReport {
  id: string;
  createdAt: number;
  symbol: string;
  tradeDate: string; // analysis date (levels are FOR the day after)
  forDate: string; // next trading day
  expiry: string;
  close: number;
  levels: ScoredLevel[];
  modelName: string;
  modelTestAccuracy: number | null;
  snapshotNote: string;
  dayRange: { open: number; high: number; low: number; prevClose: number };
}

// ---------- Model / backtest types ----------

export interface ModelComparisonRow {
  name: string;
  trainAcc: number;
  valAcc: number;
  testAcc: number;
  overfitPenalty: number;
  score: number;
  chosen: boolean;
}

export interface SelectedRankMetric {
  rank: 'S1' | 'S2' | 'R1' | 'R2';
  selectedSessions: number;
  withheldSessions: number;
  nearestSessions: number;
  touched: number;
  holdProxy: number;
  breakProxy: number;
  noTouch: number;
  gapThrough: number;
  invalid: number;
  ambiguous: number;
  touchHoldRate: number | null;
  nearestTouched: number;
  nearestHoldProxy: number;
  nearestBreakProxy: number;
  nearestNoTouch: number;
  nearestGapThrough: number;
  nearestInvalid: number;
  nearestAmbiguous: number;
  nearestTouchHoldRate: number | null;
  pairedTouched: number;
  pairedSelectedHoldProxy: number;
  pairedNearestHoldProxy: number;
  pairedSelectedHoldRate: number | null;
  pairedNearestHoldRate: number | null;
  pairedDeltaTouchHoldRate: number | null;
}

export interface BacktestResult {
  rankStats: SelectedRankMetric[];
  modelEvaluationNote: string | null;
  nSamples: number;
  nDays: number;
  eligibleSessions: number;
  excludedSessions: { date: string; reason: string }[];
  validationBaseline: number | null; // training-majority classifier accuracy on validation labels
  testBaseline: number | null; // same fixed classifier accuracy on holdout labels
  rows: ModelComparisonRow[];
  chosenModel: string | null;
  chosenTestAcc: number | null;
  hasEdge: boolean; // validation beats its out-of-sample majority-class baseline by the required margin
  finishedAt: number;
  daysUsed: string[];
}

export interface StoredModel {
  version: 12;
  symbol: string;
  name: string;
  params: unknown;
  scaler: { mean: number[]; std: number[] };
  featureNames: string[];
  trainAcc: number;
  testAcc: number;
  validationBaseline: number;
  testBaseline: number;
  validationAcc: number;
  validationSamples: number;
  validationSessions: number;
  testSamples: number;
  testSessions: number;
  hasEdge: boolean;
  nSamples: number;
  trainedAt: number;
  trainedThrough: string; // latest trading session included in the training data
}

// ---------- Storage types ----------

export interface StoredFile {
  id: string;
  name: string;
  dateISO: string;
  kind: 'bhavcopy';
  size: number;
  savedAt: number;
  url: string;
}

export interface StoredReport {
  id: string;
  name: string;
  createdAt: number;
  content: string; // full text report
  csv: string; // csv block
  meta: LevelReport;
}
