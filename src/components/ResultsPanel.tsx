import type { AnalysisOutcome } from '@/lib/pipeline';
import type { LevelReport, ScoredLevel } from '@/types';
import { Card, CardContent, CardHeader, CardTitle } from '@/components/ui/card';
import { Badge } from '@/components/ui/badge';
import {
  Bar, CartesianGrid, ComposedChart, ResponsiveContainer, Tooltip, XAxis, YAxis, ReferenceLine, Legend,
} from 'recharts';
import { fmtDate, fmtNum } from '@/lib/nse';
import { ArrowDown, ArrowUp } from 'lucide-react';

interface Props {
  outcome: AnalysisOutcome | null;
}

function LevelCard({ level, close, big }: { level: ScoredLevel; close: number; big: boolean }) {
  const isS = level.side === 'S';
  const away = Math.abs(level.level - close);
  const e = level.eodEvidence;
  const positioningLabel: Record<string, string> = {
    POSSIBLE_WRITER_BUILD: 'Possible writer-build pattern',
    POSSIBLE_WRITER_UNWIND: 'Possible writer-unwind / short-cover pattern',
    POSSIBLE_OPTION_BUYING: 'Possible option-demand pattern',
    POSSIBLE_POSITION_REDUCTION: 'Position reduction; direction unclear',
    MIXED_OR_UNAVAILABLE: 'Mixed / unavailable',
  };
  const marketLabel: Record<string, string> = {
    APPROACHING_ZONE: 'Last-day move was toward this zone',
    MOVING_AWAY_FROM_ZONE: 'Last-day move was away from this zone',
    FLAT: 'Last-day move was broadly flat',
    UNAVAILABLE: 'Market context unavailable',
  };
  const pressureLabel: Record<string, string> = {
    ELEVATED: 'Elevated break-pressure proxy',
    MIXED: 'Mixed break-pressure evidence',
    LOWER: 'Lower break-pressure proxy',
    UNAVAILABLE: 'Break pressure unavailable',
  };
  const pct = (v: number | null | undefined) => v === null || v === undefined
    ? 'n/a' : `${v >= 0 ? '+' : ''}${v.toFixed(1)}%`;
  return (
    <div className={`rounded-md border p-3 space-y-2 ${
      isS ? 'border-emerald-500/30 bg-emerald-500/[0.06]' : 'border-red-500/30 bg-red-500/[0.06]'
    }`}>
      <div className="flex items-center justify-between">
        <span className={`text-[11px] font-semibold tracking-widest uppercase flex items-center gap-1 ${isS ? 'text-emerald-500' : 'text-red-400'}`}>
          {isS ? <ArrowDown className="h-3 w-3" /> : <ArrowUp className="h-3 w-3" />}
          {isS ? `S${level.rank}` : `R${level.rank}`} · {isS ? 'Support' : 'Resistance'}
        </span>
        <span className="text-[10px] text-muted-foreground tnum">{away.toFixed(1)} pts away</span>
      </div>
      <div className={`tnum font-semibold ${big ? 'text-2xl' : 'text-xl'}`}>{fmtNum(level.level)}</div>
      {e && (
        <div className="rounded border border-border/70 bg-background/50 p-2 space-y-1.5">
          <div className="flex items-center justify-between gap-2">
            <span className="text-[10px] uppercase tracking-wide text-muted-foreground">Reaction zone</span>
            <span className="tnum text-xs font-semibold">{fmtNum(e.zoneLow)} – {fmtNum(e.zoneHigh)}</span>
          </div>
          <div className="text-[10px] text-muted-foreground">
            {positioningLabel[e.positioningSignal]}
          </div>
          <div className="grid grid-cols-2 gap-2 text-[10px]">
            <div>
              <span className="text-muted-foreground">Same-side OI change</span>
              <div className="tnum font-medium">{pct(e.oiChangePct)}</div>
            </div>
            <div>
              <span className="text-muted-foreground">Option premium change</span>
              <div className="tnum font-medium">{pct(e.premiumChangePct)}</div>
            </div>
          </div>
          <div className="text-[10px] text-muted-foreground">{marketLabel[e.marketContext]}</div>
          <div className="text-[10px] font-medium">{pressureLabel[e.breakPressure]}</div>
        </div>
      )}
      <div className="text-[10px] text-muted-foreground">{level.source}</div>
    </div>
  );
}

function OiChart({ outcome }: { outcome: AnalysisOutcome }) {
  const close = outcome.viz.close;
  const data = outcome.viz.strikes
    .filter((s) => Math.abs(s.strike - close) / close < 0.025 && s.strike % (close > 30000 ? 200 : close > 10000 ? 100 : 50) === 0 || Math.abs(s.strike - close) / close < 0.004)
    .map((s) => ({
      strike: s.strike,
      'Call OI': Math.round(s.ceOi / 1000),
      'Put OI': Math.round(s.peOi / 1000),
    }));
  return (
    <div className="h-56 w-full">
      <ResponsiveContainer width="100%" height="100%">
        <ComposedChart data={data} margin={{ top: 8, right: 8, bottom: 0, left: 0 }}>
          <CartesianGrid strokeDasharray="2 4" stroke="hsl(160 6% 15%)" vertical={false} />
          <XAxis dataKey="strike" tick={{ fontSize: 10, fill: 'hsl(0 0% 56%)' }} tickFormatter={(v: number) => v.toLocaleString('en-IN')} />
          <YAxis tick={{ fontSize: 10, fill: 'hsl(0 0% 56%)' }} width={44} />
          <Tooltip
            contentStyle={{ background: 'hsl(160 9% 6%)', border: '1px solid hsl(160 6% 15%)', fontSize: 12 }}
            formatter={(v: number) => [`${v.toLocaleString('en-IN')}k`, '']}
          />
          <Legend wrapperStyle={{ fontSize: 11 }} />
          <ReferenceLine x={Math.round(close)} stroke="hsl(217 100% 59%)" strokeDasharray="4 3" />
          <Bar dataKey="Call OI" fill="#fb2c36" opacity={0.85} />
          <Bar dataKey="Put OI" fill="#00bb7f" opacity={0.85} />
        </ComposedChart>
      </ResponsiveContainer>
    </div>
  );
}

function Stat({ label, value, tone }: { label: string; value: string; tone?: 'up' | 'down' }) {
  return (
    <div className="space-y-0.5">
      <div className="text-[10px] uppercase tracking-widest text-muted-foreground">{label}</div>
      <div className={`tnum text-sm font-medium ${tone === 'up' ? 'text-emerald-500' : tone === 'down' ? 'text-red-400' : ''}`}>{value}</div>
    </div>
  );
}

function MissingSecondaryCard({ rank, side }: { rank: 'S2' | 'R2'; side: 'Support' | 'Resistance' }) {
  return (
    <div className="rounded-md border border-dashed border-border p-3 space-y-1">
      <div className="text-[11px] font-semibold tracking-widest uppercase text-muted-foreground">{rank} · Secondary {side}</div>
      <div className="text-sm font-medium">Not published</div>
      <div className="text-[10px] text-muted-foreground">No second distinct same-side strike with positive OI was available inside the 2% candidate band. No distant level is forced.</div>
    </div>
  );
}

function ReportView({ report }: { report: LevelReport }) {
  const dr = report.dayRange;
  const chg = dr.prevClose > 0 ? ((report.close - dr.prevClose) / dr.prevClose) * 100 : 0;
  const levels = report.levels;
  const r2 = levels.find((l) => l.side === 'R' && l.rank === 2);
  const r1 = levels.find((l) => l.side === 'R' && l.rank === 1);
  const s1 = levels.find((l) => l.side === 'S' && l.rank === 1);
  const s2 = levels.find((l) => l.side === 'S' && l.rank === 2);
  return (
    <div className="space-y-4">
      <div className="grid grid-cols-2 sm:grid-cols-4 gap-3">
        <Stat label="Reference close" value={fmtNum(report.close)} />
        <Stat label="Day change" value={`${chg >= 0 ? '+' : ''}${chg.toFixed(2)}%`} tone={chg >= 0 ? 'up' : 'down'} />
        <Stat label="Futures range context · not a seller level" value={`${fmtNum(dr.low, 0)} – ${fmtNum(dr.high, 0)}`} />
        <Stat label="Expiry used" value={fmtDate(report.expiry)} />
      </div>
      <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
        {r2 ? <LevelCard level={r2} close={report.close} big={false} /> : <MissingSecondaryCard rank="R2" side="Resistance" />}
        {r1 && <LevelCard level={r1} close={report.close} big />}
        {s1 && <LevelCard level={s1} close={report.close} big />}
        {s2 ? <LevelCard level={s2} close={report.close} big={false} /> : <MissingSecondaryCard rank="S2" side="Support" />}
      </div>
      <p className="text-xs text-muted-foreground leading-relaxed">{report.snapshotNote}</p>
      <p className="text-xs text-muted-foreground leading-relaxed">S1/S2 are the nearest distinct unexpired selected-expiry PE OI-positive strikes below the reference close. R1/R2 are the nearest distinct unexpired selected-expiry CE OI-positive strikes above it. The shaded price band is a one-strike-wide zone around each level. OI-change and option-premium combinations are possible writer-build/unwind proxies only; they do not prove who traded, forced exits or seller panic.</p>
      <p className="text-xs text-amber-600 leading-relaxed">This is a next-session EOD assessment, not an intraday confirmation. An opening gap beyond the zone can invalidate the level before any reaction. Break-pressure tags are uncalibrated risk proxies, not reversal probabilities or trade instructions.</p>
      <div className="flex flex-wrap gap-2 text-[11px] text-muted-foreground">
        {levels.slice().sort((a, b) => b.level - a.level).map((l) => (
          <span key={`${l.side}${l.rank}`} className="rounded border border-border px-2 py-1">
            {l.side}{l.rank} reasons: {l.reasons.join(' · ')}
          </span>
        ))}
      </div>
    </div>
  );
}

export function ResultsPanel({ outcome }: Props) {
  if (!outcome) {
    return (
      <Card className="h-full min-h-[420px] flex flex-col">
        <CardHeader>
          <CardTitle className="text-sm font-semibold tracking-wide text-muted-foreground uppercase">
            Levels for next trading day
          </CardTitle>
        </CardHeader>
        <CardContent className="flex-1 flex items-center justify-center">
          <div className="text-center space-y-2 max-w-sm">
            <p className="text-sm text-muted-foreground leading-relaxed">
              Pick a trading date and instrument on the left, download the official NSE report,
              then press <span className="text-foreground font-medium">Generate S/R levels</span>.
            </p>
            <p className="text-xs text-muted-foreground">
              Levels are selected by proximity from positive same-side OI strikes: PE below the close for support,
              CE above the close for resistance. The legacy four-factor score is diagnostic only, not the selector.
              OI cannot confirm seller identity; futures OHLC is range context, not official index OHLC.
            </p>
          </div>
        </CardContent>
      </Card>
    );
  }

  const report = outcome.report;
  return (
    <div className="space-y-4">
      <Card>
        <CardHeader className="pb-3 flex flex-row items-center justify-between space-y-0">
          <div className="min-w-0">
            <CardTitle className="text-sm font-semibold tracking-wide text-muted-foreground uppercase">
              {report.symbol} · levels for {fmtDate(report.forDate)}
            </CardTitle>
            <p className="mt-1 text-[11px] text-muted-foreground">Source data: {fmtDate(report.tradeDate)} · Target session: {fmtDate(report.forDate)}</p>
          </div>
          <Badge variant="outline" className="tnum font-normal">
            {outcome.fetchedVia.fromCache ? 'data: local copy' : `data: NSE via ${outcome.fetchedVia.proxy}`}
          </Badge>
        </CardHeader>
        <CardContent>
          <ReportView report={report} />
        </CardContent>
      </Card>

      <Card>
        <CardHeader className="pb-2">
          <CardTitle className="text-sm font-semibold tracking-wide text-muted-foreground uppercase">
            Open-interest profile near close (thousands of contracts)
          </CardTitle>
        </CardHeader>
        <CardContent>
          <OiChart outcome={outcome} />
        </CardContent>
      </Card>

      <Card>
        <CardHeader className="pb-2">
          <CardTitle className="text-sm font-semibold tracking-wide text-muted-foreground uppercase">
            All eligible option strikes (diagnostic scores do not select levels)
          </CardTitle>
        </CardHeader>
        <CardContent>
          <div className="overflow-x-auto">
            <table className="w-full text-xs">
              <thead>
                <tr className="text-left text-muted-foreground border-b border-border">
                  <th className="py-1.5 pr-4 font-medium">Level</th>
                  <th className="py-1.5 pr-4 font-medium">Side</th>
                  <th className="py-1.5 pr-4 font-medium">OI max · diag</th>
                  <th className="py-1.5 pr-4 font-medium">OI dom. · diag</th>
                  <th className="py-1.5 pr-4 font-medium">+OI · diag</th>
                  <th className="py-1.5 pr-4 font-medium">Volume · diag</th>
                  <th className="py-1.5 pr-4 font-medium">Proximity · diag</th>
                  <th className="py-1.5 pr-4 font-medium">Diagnostic score</th>
                  <th className="py-1.5 pr-4 font-medium">Pattern source</th>
                  <th className="py-1.5 font-medium">Picked</th>
                </tr>
              </thead>
              <tbody>
                {outcome.candidates
                  .slice()
                  .sort((a, b) => b.level - a.level)
                  .map((c, i) => {
                    const picked = report.levels.some((l) => l.side === c.side && l.level === c.level);
                    const pct = (value?: number) => value === undefined ? '—' : `${(value * 100).toFixed(0)}%`;
                    return (
                      <tr key={i} className="border-b border-border/50">
                        <td className="py-1.5 pr-4 tnum">{fmtNum(c.level)}</td>
                        <td className={`py-1.5 pr-4 ${c.side === 'S' ? 'text-emerald-500' : 'text-red-400'}`}>
                          {c.side === 'S' ? 'Support' : 'Resistance'}
                        </td>
                        <td className="py-1.5 pr-4 tnum">{pct(c.scoreBreakdown?.oiShareOfMax)}</td>
                        <td className="py-1.5 pr-4 tnum">{pct(c.scoreBreakdown?.oiConcentration)}</td>
                        <td className="py-1.5 pr-4 tnum">{pct(c.scoreBreakdown?.positiveOiAddition)}</td>
                        <td className="py-1.5 pr-4 tnum">{pct(c.scoreBreakdown?.optionVolume)}</td>
                        <td className="py-1.5 pr-4 tnum">{pct(c.scoreBreakdown?.proximity)}</td>
                        <td className="py-1.5 pr-4 tnum">{(c.score * 100).toFixed(0)}/100</td>
                        <td className="py-1.5 pr-4 text-muted-foreground">{c.source}</td>
                        <td className="py-1.5">{picked ? 'Yes' : <span className="text-muted-foreground">—</span>}</td>
                      </tr>
                    );
                  })}
              </tbody>
            </table>
          </div>
        </CardContent>
      </Card>
    </div>
  );
}
