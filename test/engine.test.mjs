// Engine smoke test: synthetic UDiFF bhavcopy -> parse -> snapshot -> candidates
// -> features -> labels -> models -> backtest. Run with node after esbuild bundling.
import { parseBhavcopy } from '../src/lib/bhavcopy';
import { buildSnapshot, generateCandidates, extractFeatures, labelCandidate } from '../src/lib/levels';
import { makeModels, fitScaler, applyScaler, accuracy } from '../src/lib/models';
import { buildDataset } from '../src/lib/backtest';

function synthDay(dateISO, close, drift) {
  const rows = [];
  const header = 'TradDt|Sgmt|Src|FinInstrmTp|FinInstrmId|TckrSymbBbl?|TckrSymb|SctySrs|XpryDt|StrkPric|OptnTp|FinInstrmNm|OpnPric|HghPric|LwrPric|ClsPric|LastPric|PrvsClsgPric|OpnIntrst|ChngInOpnIntrst|TtlTradgVol|TtlTrfVal|TtlNbOfTxsExctd';
  rows.push(header);
  const prev = close - drift;
  // futures
  rows.push([dateISO, 'FO', 'NSE', 'IDF', 1, 'FUTIDX', 'NIFTY', 'XX', '2026-12-10', 0, 'XX', 'NIFTY FUT', prev, close + 30, close - 40, close, close, prev, 100000, 5000, 200000, 1000000, 1000].join('|'));
  for (let k = close - 400; k <= close + 400; k += 50) {
    const dist = Math.abs(k - close);
    const ceOi = Math.max(1000, 120000 - dist * 220 + (k % 100 === 0 ? 30000 : 0));
    const peOi = Math.max(1000, 110000 - dist * 200 + (k % 100 === 50 ? 25000 : 0));
    const ceChg = (k % 100 === 0 ? 12000 : -3000) + Math.round((close - k) / 10);
    const peChg = (k % 100 === 50 ? 11000 : -2500) + Math.round((k - close) / 10);
    const ceVol = Math.max(500, 60000 - dist * 80);
    const peVol = Math.max(500, 55000 - dist * 75);
    rows.push([dateISO, 'FO', 'NSE', 'IDO', 2, 'OPTIDX', 'NIFTY', 'XX', '2026-12-03', k, 'CE', `NIFTY ${k} CE`, 10, 20, 5, 12, 12, 11, Math.round(ceOi), ceChg, Math.round(ceVol), 50000, 400].join('|'));
    rows.push([dateISO, 'FO', 'NSE', 'IDO', 3, 'OPTIDX', 'NIFTY', 'XX', '2026-12-03', k, 'PE', `NIFTY ${k} PE`, 10, 20, 5, 12, 12, 11, Math.round(peOi), peChg, Math.round(peVol), 50000, 400].join('|'));
  }
  return new TextEncoder().encode(rows.join('\n')).buffer;
}

const enc = new TextEncoder();
globalThis.TextEncoder = TextEncoder;

async function main() {
  const d1 = await parseBhavcopy(synthDay('2026-11-27', 26000, 50), 'fo1.CSV', '2026-11-27');
  const d2 = await parseBhavcopy(synthDay('2026-11-28', 26100, 60), 'fo2.CSV', '2026-11-28');
  const d3 = await parseBhavcopy(synthDay('2026-12-01', 25950, -80), 'fo3.CSV', '2026-12-01');
  console.log('parsed rows:', d1.day.contracts.length, d2.day.contracts.length, d3.day.contracts.length);
  if (d1.day.contracts.length !== 35) throw new Error('row count mismatch');

  const snap = buildSnapshot(d2.day, d1.day, d3.day, 'NIFTY', null);
  if (!snap) throw new Error('snapshot null');
  console.log('close:', snap.close.toFixed(1), 'maxPain:', snap.maxPain, 'expiries:', snap.availableExpiries);

  const cands = generateCandidates(snap);
  console.log('candidates:', cands.map((c) => `${c.side}@${c.level}(${c.source})`).join(' '));
  if (cands.length < 4) throw new Error('too few candidates');
  if (!cands.some((c) => c.side === 'S') || !cands.some((c) => c.side === 'R')) throw new Error('missing sides');

  const f = extractFeatures(cands[0], snap, cands);
  if (f.length !== 13 || f.some((v) => !Number.isFinite(v))) throw new Error('bad features: ' + f);

  const lab = labelCandidate(cands[0], snap.nextFut);
  console.log('sample label:', lab);

  // model sanity: separable synthetic problem
  const X = [], y = [];
  for (let i = 0; i < 200; i++) {
    const a = Math.random() * 2 - 1, b = Math.random() * 2 - 1;
    X.push([a, b]); y.push(a + b > 0 ? 1 : 0);
  }
  const sc = fitScaler(X);
  const Xs = X.map((x) => applyScaler(x, sc));
  for (const m of makeModels()) {
    m.fit(Xs.slice(0, 150), y.slice(0, 150));
    const acc = accuracy(m, Xs.slice(150), y.slice(150));
    console.log(`${m.name}: separable acc = ${acc.toFixed(2)}`);
    if (acc < 0.7) throw new Error(`${m.name} failed separable sanity`);
  }

  // dataset builder over 3 days (tiny — just check it runs and shapes are right)
  const ds = buildDataset([d1.day, d2.day, d3.day], 'NIFTY');
  console.log('dataset samples:', ds.X.length, 'days used:', ds.daysUsed);
  if (ds.X.length === 0) throw new Error('empty dataset');
  if (ds.X[0].length !== 13) throw new Error('feature width mismatch');

  console.log('ALL ENGINE TESTS PASSED');
}

main().catch((e) => { console.error('FAIL:', e); process.exit(1); });
