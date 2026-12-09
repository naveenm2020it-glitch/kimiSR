import { useRef } from 'react';
import { Button } from '@/components/ui/button';
import { Card, CardContent, CardHeader, CardTitle } from '@/components/ui/card';
import { Badge } from '@/components/ui/badge';
import { Separator } from '@/components/ui/separator';
import { INDEX_SYMBOLS } from '@/lib/bhavcopy';
import { fmtDate, foBhavcopyUrls, MIN_SELLER_FOOTPRINT_DATE } from '@/lib/nse';
import { Download, Play, Loader2, Upload } from 'lucide-react';

interface Props {
  symbol: string;
  setSymbol: (s: string) => void;
  tradeDate: string;
  setTradeDate: (d: string) => void;
  loadingData: boolean;
  importingData: boolean;
  dataLoaded: boolean;
  dataInfo: string;
  expiries: string[];
  expiry: string | null;
  setExpiry: (e: string) => void;
  onLoadData: () => void;
  onImportFile: (file: File) => void;
  analyzing: boolean;
  canAnalyze: boolean;
  onAnalyze: () => void;
  statusError: string | null;
}

const todayISO = () => { const d = new Date(); return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`; };

const selectCls =
  'w-full h-9 rounded-md border border-input bg-background px-3 text-sm text-foreground focus-visible:outline-none focus-visible:ring-1 focus-visible:ring-ring';

export function ControlsPanel(p: Props) {
  const fileInputRef = useRef<HTMLInputElement>(null);
  return (
    <div className="space-y-4">
      <Card>
        <CardHeader className="pb-3">
          <CardTitle className="text-sm font-semibold tracking-wide text-muted-foreground uppercase">
            1 · Trading date
          </CardTitle>
        </CardHeader>
        <CardContent className="space-y-3">
          <label className="block space-y-1.5">
            <span className="text-xs text-muted-foreground">
              Choose a past NSE trading date from 15-Jul-2024 onward. The official bhavcopy loads automatically; expiries listed for that date appear below.
            </span>
            <input
              type="date"
              className={selectCls}
              value={p.tradeDate}
              min={MIN_SELLER_FOOTPRINT_DATE}
              max={todayISO()}
              onChange={(e) => {
                if (e.target.value) p.setTradeDate(e.target.value);
              }}
            />
          </label>
          <label className="block space-y-1.5">
            <span className="text-xs text-muted-foreground">Instrument</span>
            <select className={selectCls} value={p.symbol} onChange={(e) => p.setSymbol(e.target.value)}>
              {INDEX_SYMBOLS.map((s) => (
                <option key={s} value={s}>{s}</option>
              ))}
            </select>
          </label>
          <Button
            className="w-full"
            onClick={p.onLoadData}
            disabled={p.loadingData || p.importingData}
            variant="secondary"
          >
            {p.loadingData ? (
              <><Loader2 className="mr-2 h-4 w-4 animate-spin" /> Downloading NSE report…</>
            ) : (
              <><Download className="mr-2 h-4 w-4" /> Download NSE report for {fmtDate(p.tradeDate)}</>
            )}
          </Button>
          <Button
            className="w-full"
            variant="outline"
            onClick={() => fileInputRef.current?.click()}
            disabled={p.loadingData || p.importingData}
          >
            {p.importingData ? (
              <><Loader2 className="mr-2 h-4 w-4 animate-spin" /> Importing local file…</>
            ) : (
              <><Upload className="mr-2 h-4 w-4" /> Import downloaded NSE ZIP/CSV</>
            )}
          </Button>
          <input
            ref={fileInputRef}
            id="nse-manual-import"
            type="file"
            accept=".zip,.csv"
            className="hidden"
            onChange={(e) => {
              const file = e.currentTarget.files?.[0];
              if (file) p.onImportFile(file);
              e.currentTarget.value = '';
            }}
          />
          <a className="block text-xs text-primary underline underline-offset-2" href={foBhavcopyUrls(p.tradeDate)[0]} target="_blank" rel="noreferrer">
            Download official NSE ZIP directly
          </a>
          {p.dataLoaded && (
            <Badge variant="outline" className="text-emerald-500 border-emerald-500/30 bg-emerald-500/10 w-full justify-start px-2 py-1 font-normal">
              {p.dataInfo}
            </Badge>
          )}
          {p.statusError && (
            <p className="text-xs text-destructive leading-relaxed">{p.statusError}</p>
          )}
        </CardContent>
      </Card>

      <Card>
        <CardHeader className="pb-3">
          <CardTitle className="text-sm font-semibold tracking-wide text-muted-foreground uppercase">
            2 · Expiry
          </CardTitle>
        </CardHeader>
        <CardContent className="space-y-3">
          <label className="block space-y-1.5">
            <span className="text-xs text-muted-foreground">
              Nearest applicable expiry is loaded automatically — change it if you want another series.
            </span>
            <select
              className={selectCls}
              value={p.expiry ?? ''}
              disabled={!p.dataLoaded}
              onChange={(e) => p.setExpiry(e.target.value)}
            >
              {p.expiries.map((e) => (
                <option key={e} value={e}>
                  {fmtDate(e)}{e === p.expiries[0] ? ' (nearest)' : ''}
                </option>
              ))}
            </select>
          </label>
          <Separator />
          <Button className="w-full" onClick={p.onAnalyze} disabled={!p.canAnalyze || p.analyzing}>
            {p.analyzing ? (
              <><Loader2 className="mr-2 h-4 w-4 animate-spin" /> Deriving levels…</>
            ) : (
              <><Play className="mr-2 h-4 w-4" /> Generate S/R levels</>
            )}
          </Button>
          <p className="text-[11px] leading-relaxed text-muted-foreground">
            The app automatically retrieves the official UDiFF bhavcopy and NSE Clearing EOD Contract Delta.
            Contract Delta is used only for R1/R2 when at least 95% of active call strikes match; otherwise
            the original resistance ranking is retained. Your downloaded reports stay in this browser.
          </p>
        </CardContent>
      </Card>
    </div>
  );
}
