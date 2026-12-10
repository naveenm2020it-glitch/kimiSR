import assert from 'node:assert/strict';
import { buildSellerFootprintReport } from '../src/lib/sellerFootprint.ts';

function makeDay(date, index, premiumFalls = true, expiry = '2026-12-31') {
  const close = 26050;
  const contracts = [{
    symbol: 'NIFTY', type: 'FUT', expiry, strike: 0,
    open: 26000, high: 26170, low: 25850, close: 26070, prevClose: 26020,
    oi: 100000, oiChg: 1000, volume: 500000, turnover: 1, underlying: close,
  }];
  for (const [strike, type, baseOi] of [
    [25900, 'PE', 100000], [25800, 'PE', 70000],
    [26100, 'CE', 120000], [26200, 'CE', 80000],
  ]) {
    const premium = premiumFalls ? 55 - index * 1.5 : 45 + index * 1.5;
    contracts.push({
      symbol: 'NIFTY', type, expiry, strike,
      open: premium + 1, high: premium + 2, low: premium - 2,
      close: premium, prevClose: premiumFalls ? premium + 1.5 : premium - 1.5,
      oi: baseOi + index * 5000, oiChg: 5000, volume: 50000 + index * 1000,
      turnover: 1, underlying: close,
    });
  }
  if (index === 4) {
    for (const type of ['CE', 'PE']) contracts.push({
      symbol: 'NIFTY', type, expiry: date, strike: type === 'CE' ? 26100 : 25900,
      open: 2, high: 3, low: 1, close: 1.5, prevClose: 2,
      oi: 999999, oiChg: 90000, volume: 900000, turnover: 1, underlying: close,
    });
  }
  const contractDeltas = index === 4
    ? [25900, 25800, 26100, 26200].flatMap((strike) => ['CE', 'PE'].map((optionType) => ({
      date, symbol: 'NIFTY', expiry, strike, optionType, deltaFactor: optionType === 'CE' ? 0.45 : -0.42,
    })))
    : undefined;
  return { tradeDate: date, sourceName: 'fixture', contracts, contractDeltas };
}

const dates = ['2026-12-02', '2026-12-03', '2026-12-04', '2026-12-07', '2026-12-08'];

function makeMiddleProfileDays(putMiddleOi, callMiddleOi) {
  return dates.map((date, index) => {
    const day = makeDay(date, index);
    const premium = 55 - index * 1.5;
    for (const [strike, type, baseOi] of [
      [25850, 'PE', putMiddleOi], [26150, 'CE', callMiddleOi],
    ]) {
      day.contracts.push({
        symbol: 'NIFTY', type, expiry: '2026-12-31', strike,
        open: premium + 1, high: premium + 2, low: premium - 2,
        close: premium, prevClose: premium + 1.5,
        oi: baseOi + index * 5000, oiChg: 5000, volume: 50000 + index * 1000,
        turnover: 1, underlying: 26050,
      });
    }
    if (day.contractDeltas) {
      day.contractDeltas.push(
        { date, symbol: 'NIFTY', expiry: '2026-12-31', strike: 25850, optionType: 'PE', deltaFactor: -0.42 },
        { date, symbol: 'NIFTY', expiry: '2026-12-31', strike: 26150, optionType: 'CE', deltaFactor: 0.45 },
      );
    }
    return day;
  });
}
const days = dates.map((date, index) => makeDay(date, index));
const report = buildSellerFootprintReport(days, 'NIFTY', '2026-12-31');
assert.equal(report.tradeDate, '2026-12-08', 'the selected signal date must be used');
assert.throws(() => buildSellerFootprintReport(days, 'NIFTY', '2027-01-28'), /Selected expiry .* is not available/);
assert.equal(report.historySessions, 5);
assert.equal(report.expiry, '2026-12-31', 'expiry-day contracts must be excluded from next-session analysis');
assert.equal(report.deltaCoverage.CE, 1);
assert.equal(report.deltaCoverage.PE, 1);
assert.ok(report.zones.some((zone) => zone.side === 'S'));
assert.ok(report.zones.some((zone) => zone.side === 'R'));
assert.ok(report.zones.every((zone) => zone.low < zone.strike && zone.high > zone.strike));
assert.ok(report.zones.every((zone) => zone.persistence === 1));
assert.ok(report.zones.every((zone) => zone.netOiChange > 0));
assert.ok(report.zones.every((zone) => zone.observations.length === zone.observedSessions));
assert.ok(report.zones.every((zone) => zone.observations.at(-1).date === report.tradeDate));
assert.equal(report.forDate, '2026-12-09');

// A date with only one option side must not inflate the same-expiry history window.
const sixDays = [...dates.map((date, index) => makeDay(date, index)), makeDay('2026-12-09', 5)];
sixDays[2].contracts = sixDays[2].contracts.filter((row) => row.type !== 'PE');
sixDays[5].contractDeltas = days[4].contractDeltas.map((row) => ({ ...row, date: '2026-12-09' }));
const sideCompleteReport = buildSellerFootprintReport(sixDays, 'NIFTY', '2026-12-31');
assert.equal(sideCompleteReport.historySessions, 5, 'incomplete CE/PE session must be excluded');
assert.ok(sideCompleteReport.excludedSessions.some((session) => session.date === dates[2]));
assert.ok(sideCompleteReport.zones.every((zone) => zone.observations.length === 5));

// Persistent CE seller evidence remains eligible when the latest session has no fresh premium decline.
const persistentCe = dates.map((date, index) => makeDay(date, index));
for (const row of persistentCe[4].contracts) {
  if (row.type === 'CE') row.close = row.prevClose * 1.02;
}
const persistentReport = buildSellerFootprintReport(persistentCe, 'NIFTY', '2026-12-31');
assert.ok(persistentReport.zones.some((zone) => zone.side === 'R'), 'persistent CE seller footprint should produce resistance even without a fresh final-day premium decline');

// The same signal date can contain multiple live expiries; the chosen expiry must be isolated.
const multiExpiryDays = dates.map((date, index) => {
  const near = makeDay(date, index, true, '2027-01-28');
  const far = makeDay(date, index, true, '2027-02-25');
  return { ...near, contracts: [...near.contracts, ...far.contracts] };
});
multiExpiryDays[4].contractDeltas = [
  ...(multiExpiryDays[4].contractDeltas ?? []),
  ...[25900, 25800, 26100, 26200].flatMap((strike) => ['CE', 'PE'].map((optionType) => ({
    date: dates[4], symbol: 'NIFTY', expiry: '2027-02-25', strike, optionType,
    deltaFactor: optionType === 'CE' ? 0.45 : -0.42,
  }))),
];
const farExpiryReport = buildSellerFootprintReport(multiExpiryDays, 'NIFTY', '2027-02-25');
assert.equal(farExpiryReport.expiry, '2027-02-25');
assert.equal(farExpiryReport.tradeDate, dates[4]);
assert.ok(farExpiryReport.zones.some((zone) => zone.side === 'S'));
assert.ok(farExpiryReport.zones.some((zone) => zone.side === 'R'));
assert.equal(farExpiryReport.deltaCoverage.CE, 1);
assert.equal(farExpiryReport.deltaCoverage.PE, 1);

// A sparse two-strike chain must not be forced into two zones per side.
assert.equal(report.zones.filter((zone) => zone.side === 'S').length, 1);
assert.equal(report.zones.filter((zone) => zone.side === 'R').length, 1);

// Two real peaks separated by a deep same-side delta-OI valley may publish two zones.
const separatedReport = buildSellerFootprintReport(makeMiddleProfileDays(10000, 10000), 'NIFTY', '2026-12-31');
assert.equal(separatedReport.zones.filter((zone) => zone.side === 'S').length, 2);
assert.equal(separatedReport.zones.filter((zone) => zone.side === 'R').length, 2);
assert.ok(separatedReport.zones.some((zone) => zone.side === 'S' && zone.rank === 2));
assert.ok(separatedReport.zones.some((zone) => zone.side === 'R' && zone.rank === 2));

// A high OI bridge between strikes is one broad cluster, not two independent zones.
const bridgedReport = buildSellerFootprintReport(makeMiddleProfileDays(65000, 65000), 'NIFTY', '2026-12-31');
assert.equal(bridgedReport.zones.filter((zone) => zone.side === 'S').length, 1);
assert.equal(bridgedReport.zones.filter((zone) => zone.side === 'R').length, 1);

// Rising option premiums are not classified as seller-compatible, even with positive OI change.
const longBuildUp = dates.map((date, index) => makeDay(date, index, false));
assert.equal(buildSellerFootprintReport(longBuildUp, 'NIFTY').zones.length, 0);

// Incomplete/missing delta data must fail closed; no old OI-only fallback is permitted.
const missingDelta = days.map((day) => ({ ...day, contractDeltas: undefined }));
assert.throws(() => buildSellerFootprintReport(missingDelta, 'NIFTY'), /Contract Delta is mandatory/);

console.log('Seller footprint tests passed');
