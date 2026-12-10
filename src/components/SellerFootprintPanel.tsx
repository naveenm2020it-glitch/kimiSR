import type { SellerFootprintReport, SellerFootprintZone } from '@/lib/sellerFootprint';
import { Badge } from '@/components/ui/badge';
import { Button } from '@/components/ui/button';
import { Card, CardContent, CardHeader, CardTitle } from '@/components/ui/card';
import { Loader2, Radar } from 'lucide-react';

interface Props {
  symbol: string;
  tradeDate: string;
  expiry: string | null;
  canRun: boolean;
  loading: boolean;
  progress: string;
  error: string | null;
  report: SellerFootprintReport | null;
  onRun: () => void;
}

function ZoneCard({ zone }: { zone: SellerFootprintZone }) {
  const support = zone.side === 'S';
  return (
    <div className="rounded-md border border-border bg-muted/20 p-3 space-y-2">
      <div className="flex items-center justify-between gap-2">
        <span className={support ? 'text-sm font-semibold text-emerald-400' : 'text-sm font-semibold text-red-400'}>
          {support ? 'SUPPORT' : 'RESISTANCE'} {zone.side}{zone.rank}
        </span>
        <Badge variant="outline">{zone.confidence} evidence</Badge>
      </div>
      <div className="tnum text-xl font-semibold">
        {zone.low.toLocaleString('en-IN', { maximumFractionDigits: 2 })} – {zone.high.toLocaleString('en-IN', { maximumFractionDigits: 2 })}
      </div>
      <div className="text-xs text-muted-foreground">
        Strike {zone.strike.toLocaleString('en-IN')} · evidence rank {(zone.score * 100).toFixed(0)}/100 ·
        persistence {zone.persistence.toLocaleString('en-IN', { style: 'percent', maximumFractionDigits: 0 })}
      </div>
      <div className="grid grid-cols-2 gap-2 text-xs">
        <div>OI change <span className="tnum text-foreground">{zone.oiChange.toLocaleString('en-IN')}</span></div>
        <div>Premium change <span className="tnum text-foreground">{zone.premiumChangePct.toFixed(2)}%</span></div>
        <div>Delta factor <span className="tnum text-foreground">{zone.deltaFactor.toFixed(4)}</span></div>
        <div>Delta-equivalent OI <span className="tnum text-foreground">{Math.round(zone.deltaEquivalentOi).toLocaleString('en-IN')}</span></div>
        <div>Net OI growth <span className="tnum text-foreground">{zone.netOiChange.toLocaleString('en-IN')}</span></div>
        <div>Seller-compatible days <span className="tnum text-foreground">{Math.round(zone.persistence * zone.observedSessions)} / {zone.observedSessions}</span></div>
      </div>
      <div className="space-y-1.5">
        <div className="text-[11px] font-semibold text-muted-foreground">Session-by-session evidence · oldest to selected date</div>
        <div className="overflow-x-auto rounded border border-border">
          <table className="w-full min-w-[560px] text-[11px]">
            <thead className="bg-muted/40 text-muted-foreground">
              <tr><th className="p-2 text-left">Date</th><th className="p-2 text-right">OI</th><th className="p-2 text-right">Δ OI</th><th className="p-2 text-right">Premium</th><th className="p-2 text-right">Volume</th><th className="p-2 text-left">Pattern</th></tr>
            </thead>
            <tbody>
              {zone.observations.map((item) => (
                <tr key={item.date} className="border-t border-border/70">
                  <td className="p-2 tnum">{item.date}</td>
                  <td className="p-2 text-right tnum">{item.openInterest.toLocaleString('en-IN')}</td>
                  <td className="p-2 text-right tnum">{item.oiChange.toLocaleString('en-IN')}</td>
                  <td className="p-2 text-right tnum">{item.premiumChangePct.toFixed(2)}%</td>
                  <td className="p-2 text-right tnum">{item.volume.toLocaleString('en-IN')}</td>
                  <td className="p-2">{item.sellerCompatible ? <span className="text-emerald-400">OI up · premium down</span> : <span className="text-muted-foreground">No match</span>}</td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      </div>
      <ul className="list-disc pl-4 space-y-1 text-[11px] text-muted-foreground">
        {zone.evidence.map((item, index) => <li key={index}>{item}</li>)}
      </ul>
    </div>
  );
}

export function SellerFootprintPanel(p: Props) {
  return (
    <Card className="min-h-[420px]">
      <CardHeader className="pb-3">
        <div className="flex items-center justify-between gap-2">
          <CardTitle className="text-sm font-semibold tracking-wide uppercase">Seller footprint zones</CardTitle>
          <Badge variant="outline">10-session · NSE EOD</Badge>
        </div>
        <p className="text-xs text-muted-foreground">
          Uses the trading date and expiry selected in sections 1 and 2. Select a date from 15-Jul-2024 onward; its UDiFF bhavcopy loads automatically and fills the available expiries. The scan fetches the exact-date NSE Contract Delta and up to ten earlier official sessions for that same expiry. PE support and CE resistance remain separate.
        </p>
      </CardHeader>
      <CardContent className="space-y-4">
        <Button className="w-full" onClick={p.onRun} disabled={p.loading || !p.canRun}>
          {p.loading ? <><Loader2 className="mr-2 h-4 w-4 animate-spin" />Scanning NSE reports…</> : <><Radar className="mr-2 h-4 w-4" />Find seller footprint zones</>}
        </Button>
        {!p.canRun && <p className="text-xs text-muted-foreground">Select a supported past date. The UDiFF report loads automatically; choose any expiry listed for that date, then run Seller Footprint.</p>}
        {p.loading && <p className="text-xs text-muted-foreground">{p.progress}</p>}
        {p.error && <p className="text-xs text-destructive leading-relaxed">{p.error}</p>}
        <p className="text-[11px] text-muted-foreground">Selected scan inputs · Trading date: {p.tradeDate} · Expiry: {p.expiry ?? 'load NSE data to choose'}</p>
        {p.report && (
          <>
            <div className="grid grid-cols-2 sm:grid-cols-4 gap-2 text-xs">
              <div><div className="text-muted-foreground">Reference close</div><div className="tnum font-semibold">{p.report.close.toLocaleString('en-IN', { maximumFractionDigits: 2 })}</div></div>
              <div><div className="text-muted-foreground">Expiry</div><div className="tnum font-semibold">{p.report.expiry}</div></div>
              <div><div className="text-muted-foreground">History used</div><div className="tnum font-semibold">{p.report.historySessions} sessions</div></div>
              <div><div className="text-muted-foreground">Delta rows</div><div className="tnum font-semibold">{p.report.deltaRows.toLocaleString('en-IN')}</div></div>
            </div>
            <div className="text-xs text-muted-foreground">{p.report.symbol} · Signal date {p.report.tradeDate} · Next session {p.report.forDate}</div>
            <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
              {p.report.zones.length ? p.report.zones.map((zone) => <ZoneCard key={zone.side + zone.rank} zone={zone} />) :
                <div className="sm:col-span-2 rounded-md border border-dashed border-border p-4 text-sm text-muted-foreground">
                  No zones passed the minimum seller-compatible evidence rules. The engine will not force weak levels into the output.
                </div>}
            </div>
            {!p.report.zones.some((zone) => zone.side === "R") && <p className="text-xs text-muted-foreground">CE side: no resistance zone met the seller evidence rules; no level was forced.</p>}
            {!p.report.zones.some((zone) => zone.side === "S") && <p className="text-xs text-muted-foreground">PE side: no support zone met the seller evidence rules; no level was forced.</p>}
            <div className="text-[11px] text-muted-foreground leading-relaxed">
              <p>{p.report.note}</p>
              <p className="mt-1">Delta coverage: CE {(p.report.deltaCoverage.CE * 100).toFixed(1)}% · PE {(p.report.deltaCoverage.PE * 100).toFixed(1)}%</p>
              <p className="mt-1">Sessions used: {p.report.usedSessions.join(', ')}</p>
            </div>
          </>
        )}
      </CardContent>
    </Card>
  );
}
