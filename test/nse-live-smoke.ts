import { parseBhavcopy } from '../src/lib/bhavcopy';
import { fetchOfficialBhavcopy, foBhavcopyUrls, reportFileName } from '../src/lib/nse';

export async function runLiveNseSmoke(dateISO = '2026-11-27') {
  const url = foBhavcopyUrls(dateISO)[0];
  if (!url) throw new Error(`No official NSE F&O archive URL was generated for ${dateISO}.`);

  let parsedSummary: Record<string, unknown> | null = null;
  const outcome = await fetchOfficialBhavcopy(dateISO, async (bytes) => {
    const parsed = await parseBhavcopy(bytes, reportFileName(dateISO, true), dateISO);
    const nifty = parsed.day.contracts.filter((row) => row.symbol === 'NIFTY');
    const ceRows = nifty.filter((row) => row.type === 'CE');
    const peRows = nifty.filter((row) => row.type === 'PE');
    const futuresRows = nifty.filter((row) => row.type === 'FUT');
    const validUnderlyingRows = [...ceRows, ...peRows].filter(
      (row) => typeof row.underlying === 'number' && Number.isFinite(row.underlying) && row.underlying > 0,
    );
    const optionExpiries = [...new Set([...ceRows, ...peRows].map((row) => row.expiry))].sort();
    const futuresExpiries = [...new Set(futuresRows.map((row) => row.expiry))].sort();

    if (!ceRows.length || !peRows.length || !futuresRows.length) {
      throw new Error(
        `Parsed file lacks required NIFTY contract types: CE=${ceRows.length}, PE=${peRows.length}, FUT=${futuresRows.length}.`,
      );
    }
    if (!validUnderlyingRows.length) {
      throw new Error('NIFTY option rows contain no valid UDiFF underlying close (UndrlygPric).');
    }
    if (!optionExpiries.length || !futuresExpiries.length) {
      throw new Error('NIFTY option or futures expiry dates are missing after parsing.');
    }

    parsedSummary = {
      tradeDate: parsed.day.tradeDate,
      parsedRows: parsed.rowCount,
      niftyContracts: nifty.length,
      ceRows: ceRows.length,
      peRows: peRows.length,
      futuresRows: futuresRows.length,
      validUnderlyingRows: validUnderlyingRows.length,
      optionExpiries,
      futuresExpiries,
    };
  });

  if (!outcome.ok || !outcome.bytes || !parsedSummary) {
    throw new Error(`NSE live archive smoke test failed: ${outcome.error ?? 'no usable parsed data'}`);
  }

  return {
    status: 'passed',
    requestedDate: dateISO,
    sourceUrl: url,
    fetchedThrough: outcome.usedProxy,
    zipBytes: outcome.bytes.byteLength,
    ...parsedSummary,
  };
}
