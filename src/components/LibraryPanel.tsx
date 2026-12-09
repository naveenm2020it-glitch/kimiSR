import { useState } from 'react';
import type { StoredFile, StoredReport, BacktestResult, StoredModel } from '@/types';
import { Tabs, TabsContent, TabsList, TabsTrigger } from '@/components/ui/tabs';
import { Button } from '@/components/ui/button';
import { Badge } from '@/components/ui/badge';
import { Progress } from '@/components/ui/progress';
import { fmtDate } from '@/lib/nse';
import {
  Trash2, HardDriveDownload, FileText, FileSpreadsheet, Eye, EyeOff, FlaskConical, Loader2, RefreshCw,
} from 'lucide-react';

interface Props {
  files: StoredFile[];
  reports: StoredReport[];
  usageBytes: number;
  model: StoredModel | null;
  btRunning: boolean;
  btMessage: string;
  btProgress: number; // 0-100
  btResult: BacktestResult | null;
  btError: string | null;
  windowDays: number;
  setWindowDays: (n: number) => void;
  symbol: string;
  onRunBacktest: () => void;
  onRefresh: () => void;
  onSaveFile: (f: StoredFile) => void;
  onDeleteFile: (id: string) => void;
  onDownloadReport: (r: StoredReport, kind: 'txt' | 'csv') => void;
  onDeleteReport: (id: string) => void;
}

const MB = (n: number) => `${(n / 1048576).toFixed(1)} MB`;

export function LibraryPanel(p: Props) {
  const [viewing, setViewing] = useState<string | null>(null);
  const viewingReport = p.reports.find((r) => r.id === viewing) ?? null;
  const btHasEdge = p.btResult?.hasEdge ?? false;

  return (
    <Tabs defaultValue="files" className="w-full">
      <TabsList className="w-full grid grid-cols-3">
        <TabsTrigger value="files">NSE files</TabsTrigger>
        <TabsTrigger value="reports">My reports</TabsTrigger>
        <TabsTrigger value="model">Model</TabsTrigger>
      </TabsList>

      <TabsContent value="files" className="space-y-2 mt-3">
        <div className="flex items-center justify-between text-[11px] text-muted-foreground">
          <span>{p.files.length} report{p.files.length === 1 ? '' : 's'} stored · {MB(p.usageBytes)} used</span>
          <Button variant="ghost" size="sm" className="h-7 px-2" onClick={p.onRefresh}>
            <RefreshCw className="h-3.5 w-3.5" />
          </Button>
        </div>
        {p.files.length === 0 && (
          <p className="text-xs text-muted-foreground leading-relaxed pt-4 text-center">
            No NSE reports stored yet. Downloaded bhavcopies appear here — save them to your
            device or delete them at any time.
          </p>
        )}
        <ul className="space-y-1.5 max-h-[520px] overflow-y-auto pr-1">
          {p.files.map((f) => (
            <li key={f.id} className="rounded-md border border-border px-2.5 py-2 flex items-center gap-2">
              <div className="flex-1 min-w-0">
                <div className="text-xs font-medium tnum">{fmtDate(f.dateISO)}</div>
                <div className="text-[10px] text-muted-foreground truncate">{f.name} · {MB(f.size)}</div>
              </div>
              <button
                title="Save to device"
                className="p-1.5 rounded hover:bg-accent text-muted-foreground hover:text-foreground cursor-pointer"
                onClick={() => p.onSaveFile(f)}
              >
                <HardDriveDownload className="h-3.5 w-3.5" />
              </button>
              <button
                title="Delete"
                className="p-1.5 rounded hover:bg-accent text-muted-foreground hover:text-destructive cursor-pointer"
                onClick={() => p.onDeleteFile(f.id)}
              >
                <Trash2 className="h-3.5 w-3.5" />
              </button>
            </li>
          ))}
        </ul>
      </TabsContent>

      <TabsContent value="reports" className="space-y-2 mt-3">
        {p.reports.length === 0 && (
          <p className="text-xs text-muted-foreground leading-relaxed pt-4 text-center">
            Generated S/R reports appear here. Download them to your device or delete them whenever you want.
          </p>
        )}
        <ul className="space-y-1.5 max-h-[300px] overflow-y-auto pr-1">
          {p.reports.map((r) => (
            <li key={r.id} className="rounded-md border border-border px-2.5 py-2">
              <div className="flex items-center gap-2">
                <div className="flex-1 min-w-0">
                  <div className="text-xs font-medium truncate">{r.name}</div>
                  <div className="text-[10px] text-muted-foreground">
                    {new Date(r.createdAt).toLocaleString('en-IN')} · {r.meta.symbol} · for {fmtDate(r.meta.forDate)}
                  </div>
                </div>
                <button
                  title="View / hide"
                  className="p-1.5 rounded hover:bg-accent text-muted-foreground hover:text-foreground cursor-pointer"
                  onClick={() => setViewing(viewing === r.id ? null : r.id)}
                >
                  {viewing === r.id ? <EyeOff className="h-3.5 w-3.5" /> : <Eye className="h-3.5 w-3.5" />}
                </button>
                <button
                  title="Download as text"
                  className="p-1.5 rounded hover:bg-accent text-muted-foreground hover:text-foreground cursor-pointer"
                  onClick={() => p.onDownloadReport(r, 'txt')}
                >
                  <FileText className="h-3.5 w-3.5" />
                </button>
                <button
                  title="Download as CSV"
                  className="p-1.5 rounded hover:bg-accent text-muted-foreground hover:text-foreground cursor-pointer"
                  onClick={() => p.onDownloadReport(r, 'csv')}
                >
                  <FileSpreadsheet className="h-3.5 w-3.5" />
                </button>
                <button
                  title="Delete"
                  className="p-1.5 rounded hover:bg-accent text-muted-foreground hover:text-destructive cursor-pointer"
                  onClick={() => p.onDeleteReport(r.id)}
                >
                  <Trash2 className="h-3.5 w-3.5" />
                </button>
              </div>
              {viewingReport?.id === r.id && (
                <pre className="mt-2 max-h-64 overflow-auto rounded bg-black/60 border border-border p-2 text-[10px] leading-relaxed whitespace-pre-wrap font-mono">
                  {r.content}
                </pre>
              )}
            </li>
          ))}
        </ul>
      </TabsContent>

      <TabsContent value="model" className="space-y-3 mt-3">
        {p.model ? (
          <div className="rounded-md border border-border px-3 py-2.5 space-y-1">
            <div className="flex items-center gap-2">
              <Badge className={p.model.hasEdge ? "bg-emerald-500/15 text-emerald-500 border-emerald-500/30 font-normal" : "font-normal"}>{p.model.hasEdge ? "Validation gate passed" : "Validation gate not passed"}</Badge>
              <span className="text-xs font-medium">{p.model.name}</span>
            </div>
            <div className="text-[11px] text-muted-foreground tnum">
              {p.model.nSamples} final-fit samples · validation {(p.model.validationAcc * 100).toFixed(1)}% ({p.model.validationSamples} candidates / {p.model.validationSessions} sessions) · holdout test {(p.model.testAcc * 100).toFixed(1)}% ({p.model.testSamples} candidates / {p.model.testSessions} sessions) · validation baseline {(p.model.validationBaseline * 100).toFixed(1)}% · holdout baseline {(p.model.testBaseline * 100).toFixed(1)}% · data through {fmtDate(p.model.trainedThrough)} · trained{' '}
              {new Date(p.model.trainedAt).toLocaleString('en-IN')}
            </div>
            <p className="text-[10px] text-muted-foreground">These are candidate-level proxy-label metrics only. They do not validate S1/S2/R1/R2 and cannot activate ML. Production remains on heuristic ranking until selected-rank testing passes.</p>
            {!p.model.hasEdge && <p className="text-[10px] text-muted-foreground">Candidate-level validation cannot activate ML. Production continues using heuristic ranking until independent S1/S2/R1/R2 backtesting demonstrates an out-of-sample edge over the nearest-level baseline.</p>}
          </div>
        ) : (
          <p className="text-xs text-muted-foreground leading-relaxed">
            No saved model yet — levels use transparent heuristic ranking. Run the autonomous backtest below to compare four models on separate chronological trading-day groups. Candidate-level model comparison is informational only. ML remains disabled until independent S1/S2/R1/R2 backtesting demonstrates an out-of-sample edge over a nearest-level baseline. Daily OHLC proxy labels do not prove intraday rejection or seller identity.
          </p>
        )}

        <div className="rounded-md border border-border p-3 space-y-3">
          <div className="flex items-center gap-2">
            <FlaskConical className="h-4 w-4 text-primary" />
            <span className="text-xs font-semibold uppercase tracking-wide">Autonomous backtest</span>
          </div>
          <label className="block space-y-1">
            <span className="text-[11px] text-muted-foreground">History window for {p.symbol}</span>
            <select
              className="w-full h-8 rounded-md border border-input bg-background px-2 text-xs"
              value={p.windowDays}
              onChange={(e) => p.setWindowDays(Number(e.target.value))}
              disabled={p.btRunning}
            >
              <option value={30}>30 trading days</option>
              <option value={60}>60 trading days</option>
              <option value={65}>3 months (~65 trading sessions)</option>
              <option value={90}>90 trading days</option>
            </select>
          </label>
          <Button className="w-full" size="sm" onClick={p.onRunBacktest} disabled={p.btRunning}>
            {p.btRunning ? <><Loader2 className="mr-2 h-3.5 w-3.5 animate-spin" /> Running…</> : 'Run backtest & evaluate models'}
          </Button>
          {p.btRunning && (
            <div className="space-y-1">
              <Progress value={p.btProgress} className="h-1.5" />
              <p className="text-[10px] text-muted-foreground truncate">{p.btMessage}</p>
            </div>
          )}
          {p.btError && <p className="text-[11px] text-destructive leading-relaxed">{p.btError}</p>}
          {p.btResult && (
            <div className="space-y-2">
              <div className="text-[11px] text-muted-foreground tnum">
                {p.btResult.rankStats[0]?.selectedSessions ?? 0} sessions with all four ranks · {p.btResult.nSamples} touched candidate-levels · validation baseline {p.btResult.validationBaseline === null ? 'not evaluated' : `${(p.btResult.validationBaseline * 100).toFixed(1)}%`} · holdout baseline {p.btResult.testBaseline === null ? 'not evaluated' : `${(p.btResult.testBaseline * 100).toFixed(1)}%`}
              </div>
              {p.btResult.excludedSessions.length > 0 && (
                <div className="rounded-md border border-amber-500/30 bg-amber-500/[0.06] p-2 space-y-1">
                  <p className="text-[10px] font-medium text-amber-600">Explicitly excluded sessions ({p.btResult.excludedSessions.length})</p>
                  <ul className="space-y-1">
                    {p.btResult.excludedSessions.map((item) => (
                      <li key={item.date} className="text-[10px] text-muted-foreground">
                        <span className="font-medium text-foreground">{fmtDate(item.date)}:</span> {item.reason}
                      </li>
                    ))}
                  </ul>
                </div>
              )}
              <div className="rounded-md border border-border p-2 space-y-2">
                <p className="text-[10px] font-semibold uppercase tracking-wide">10-session ranks vs frozen Main baseline</p>
<p className="text-[10px] text-muted-foreground">Main is replayed using the exact old Main candidate generator and score. New is the persistent OI engine. Hold rates are close-side proxies among touched sessions. Paired differences compare only dates where both algorithms touched the same rank. No-touch, gap-through and exact-close ambiguity remain separate outcomes. Daily OHLC cannot prove intraday rejection.</p>
<div className="overflow-x-auto">
  <table className="w-full text-[10px]">
    <thead><tr className="text-left text-muted-foreground border-b border-border"><th className="py-1">Rank</th><th className="py-1 text-right">Old Main hold</th><th className="py-1 text-right">New hold</th><th className="py-1 text-right">Nearest hold</th><th className="py-1 text-right">Paired Δ vs Main</th><th className="py-1 text-right">Paired Δ vs nearest</th></tr></thead>
    <tbody>{p.btResult.rankStats.map((r) => (
      <tr key={r.rank} className="border-b border-border/50">
        <td className="py-1 font-medium">{r.rank}</td>
        <td className="py-1 text-right tnum">{r.mainTouchHoldRate === null ? "n/a" : `${(r.mainTouchHoldRate * 100).toFixed(1)}%`}<div className="text-[9px] text-muted-foreground">T {r.mainTouched}/{r.mainSelectedSessions} · H {r.mainHoldProxy} · B {r.mainBreakProxy}</div></td>
        <td className="py-1 text-right tnum">{r.touchHoldRate === null ? "n/a" : `${(r.touchHoldRate * 100).toFixed(1)}%`}<div className="text-[9px] text-muted-foreground">T {r.touched}/{r.selectedSessions} · H {r.holdProxy} · B {r.breakProxy}</div></td>
        <td className="py-1 text-right tnum">{r.nearestTouchHoldRate === null ? "n/a" : `${(r.nearestTouchHoldRate * 100).toFixed(1)}%`}<div className="text-[9px] text-muted-foreground">T {r.nearestTouched}/{r.selectedSessions} · H {r.nearestHoldProxy} · B {r.nearestBreakProxy}</div></td>
        <td className="py-1 text-right tnum">{r.pairedDeltaMainTouchHoldRate === null ? "n/a" : `${r.pairedDeltaMainTouchHoldRate > 0 ? "+" : ""}${(r.pairedDeltaMainTouchHoldRate * 100).toFixed(1)}pp`}<div className="text-[9px] text-muted-foreground">n={r.pairedMainTouched}</div></td>
        <td className="py-1 text-right tnum">{r.pairedDeltaTouchHoldRate === null ? "n/a" : `${r.pairedDeltaTouchHoldRate > 0 ? "+" : ""}${(r.pairedDeltaTouchHoldRate * 100).toFixed(1)}pp`}<div className="text-[9px] text-muted-foreground">n={r.pairedTouched}</div></td>
      </tr>
    ))}</tbody>
  </table>
</div></div>
              {p.btResult.modelEvaluationNote && <p className="text-[10px] text-muted-foreground">{p.btResult.modelEvaluationNote}</p>}
              <table className="w-full text-[11px]">
                <thead>
                  <tr className="text-left text-muted-foreground border-b border-border">
                    <th className="py-1 pr-2 font-medium">Model</th>
                    <th className="py-1 pr-2 font-medium text-right">Train</th>
                    <th className="py-1 pr-2 font-medium text-right">Val</th>
                    <th className="py-1 pr-2 font-medium text-right">Test</th>
                    <th className="py-1 font-medium text-right">Verdict</th>
                  </tr>
                </thead>
                <tbody>
                  {p.btResult.rows.map((r) => (
                    <tr key={r.name} className={`border-b border-border/50 ${r.chosen ? 'text-emerald-500' : ''}`}>
                      <td className="py-1 pr-2">{r.name}</td>
                      <td className="py-1 pr-2 text-right tnum">{(r.trainAcc * 100).toFixed(1)}%</td>
                      <td className="py-1 pr-2 text-right tnum">{(r.valAcc * 100).toFixed(1)}%</td>
                      <td className="py-1 pr-2 text-right tnum">{(r.testAcc * 100).toFixed(1)}%</td>
                      <td className="py-1 text-right">{r.chosen ? (btHasEdge ? 'SELECTED' : 'selected (no validated edge)') : ''}</td>
                    </tr>
                  ))}
                </tbody>
              </table>
              {p.btResult.rows.length === 0 && <p className="text-[10px] text-muted-foreground">Model comparison was not run; selected-rank outcomes above are still valid for the available sessions.</p>}
              {!p.btResult.hasEdge && p.btResult.rows.length > 0 && (
                <p className="text-[10px] text-muted-foreground leading-relaxed">
                  Note: no candidate model cleared the validation-based activation gate. The untouched test window is reported separately and does not decide activation. Reports continue using heuristic ranking.
                </p>
              )}
            </div>
          )}
        </div>
      </TabsContent>
    </Tabs>
  );
}
