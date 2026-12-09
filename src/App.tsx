import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { Toaster, toast } from 'sonner';
import { Activity } from 'lucide-react';
import { ControlsPanel } from '@/components/ControlsPanel';
import { ResultsPanel } from '@/components/ResultsPanel';
import { SellerFootprintPanel } from '@/components/SellerFootprintPanel';
import { LibraryPanel } from '@/components/LibraryPanel';
import type { AnalysisOutcome } from '@/lib/pipeline';
import { buildSellerFootprintReport, type SellerFootprintReport } from '@/lib/sellerFootprint';
import { analyze, fetchDay, fetchSellerContractDelta, importBhavcopyFile } from '@/lib/pipeline';
import { allExpiries } from '@/lib/levels';
import { loadStoredModel, runBacktest } from '@/lib/backtest';
import type { BacktestResult, DayData, StoredFile, StoredModel, StoredReport } from '@/types';
import {
  deleteDownloadedFile, deleteGeneratedReport, downloadBlob, downloadText, getFileBlob,
  listDownloadedFiles, listGeneratedReports, storageUsage,
} from '@/lib/storage';
import { fetchNseFoHolidayCalendar, fmtDate, isNseFoCalendarCovered, isNseFoTradingSessionDate, recentArchiveDates, NSE_UDIFF_START_DATE } from '@/lib/nse';

function localDateISO(d: Date): string {
  return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`;
}

function latestWeekday(): string {
  const d = new Date();
  d.setDate(d.getDate() - 1); // yesterday by default (yesterday's data is usually published)
  if (!isNseFoCalendarCovered(localDateISO(d))) return localDateISO(d);
  while (!isNseFoTradingSessionDate(localDateISO(d))) d.setDate(d.getDate() - 1);
  return localDateISO(d);
}

export default function App() {
  const [symbol, setSymbol] = useState('NIFTY');
  const [tradeDate, setTradeDate] = useState(latestWeekday);
  const [loadedDay, setLoadedDay] = useState<DayData | null>(null);
  const [loadingData, setLoadingData] = useState(false);
  const [importingData, setImportingData] = useState(false);
  const [dataInfo, setDataInfo] = useState('');
  const [statusError, setStatusError] = useState<string | null>(null);
  const [expiry, setExpiry] = useState<string | null>(null);
  const [expiryTouched, setExpiryTouched] = useState(false);
  const [outcome, setOutcome] = useState<AnalysisOutcome | null>(null);
  const [analyzing, setAnalyzing] = useState(false);
  const [sellerReport, setSellerReport] = useState<SellerFootprintReport | null>(null);
  const [sellerLoading, setSellerLoading] = useState(false);
  const [sellerProgress, setSellerProgress] = useState('');
  const [sellerError, setSellerError] = useState<string | null>(null);

  const [files, setFiles] = useState<StoredFile[]>([]);
  const [reports, setReports] = useState<StoredReport[]>([]);
  const [usage, setUsage] = useState(0);
  const [model, setModel] = useState<StoredModel | null>(() => loadStoredModel('NIFTY', tradeDate));
  const symbolRef = useRef(symbol);
  const loadRequestRef = useRef(0);
  const analysisRequestRef = useRef(0);
  const backtestRequestRef = useRef(0);
  const sellerRequestRef = useRef(0);
  useEffect(() => { symbolRef.current = symbol; setModel(loadStoredModel(symbol, tradeDate)); }, [symbol, tradeDate]);

  const [windowDays, setWindowDays] = useState(60);
  const [btRunning, setBtRunning] = useState(false);
  const [btMessage, setBtMessage] = useState('');
  const [btProgress, setBtProgress] = useState(0);
  const [btResult, setBtResult] = useState<BacktestResult | null>(null);
  const [btError, setBtError] = useState<string | null>(null);

  const refreshLibrary = useCallback(async () => {
    const [f, r, u] = await Promise.all([listDownloadedFiles(), listGeneratedReports(), storageUsage()]);
    setFiles(f);
    setReports(r);
    setUsage(u);
  }, []);

  useEffect(() => { refreshLibrary(); }, [refreshLibrary]);

  const expiries = useMemo(
    () => (loadedDay ? allExpiries(loadedDay, symbol, loadedDay.tradeDate) : []),
    [loadedDay, symbol],
  );

  // auto-select nearest expiry whenever fresh expiries arrive, unless user overrode it
  useEffect(() => {
    if (expiries.length === 0) return;
    if (!expiryTouched || !expiry || !expiries.includes(expiry)) {
      setExpiry(expiries[0]);
      setExpiryTouched(false);
    }
  }, [expiries, expiry, expiryTouched]);

  const loadDataForDate = async (requestedDate: string) => {
    const request = ++loadRequestRef.current;
    setLoadingData(true);
    setStatusError(null);
    setOutcome(null);
    try {
      const calendar = await fetchNseFoHolidayCalendar(Number(requestedDate.slice(0, 4)));
      if (!isNseFoTradingSessionDate(requestedDate, calendar.holidays)) {
        throw Object.assign(
          new Error(requestedDate + ' is not an NSE F&O trading session according to the official holiday calendar. Choose an actual trading date.'),
          { code: 'NSE_NON_TRADING_SESSION' },
        );
      }
      const res = await fetchDay(requestedDate);
      if (request !== loadRequestRef.current) return;
      setLoadedDay(res.day);
      setDataInfo(
        `NSE F&O bhavcopy loaded · ${res.day.contracts.length.toLocaleString('en-IN')} contracts · ` +
        (res.fromCache ? 'from your local storage' : `downloaded via ${res.proxy} and stored locally`) + ` · ${res.day.ignoredNonDerivativeRows ?? 0} unrelated rows ignored`,
      );
      setOutcome(null);
    } catch (e) {
      if (request !== loadRequestRef.current) return;
      setLoadedDay(null);
      setDataInfo('');
      setStatusError(e instanceof Error ? e.message : String(e));
    } finally {
      if (request === loadRequestRef.current) setLoadingData(false);
      refreshLibrary();
    }
  };

  const handleLoadData = async () => loadDataForDate(tradeDate);

  const handleImportFile = async (file: File) => {
    const request = ++loadRequestRef.current;
    const requestedDate = tradeDate;
    setImportingData(true);
    setStatusError(null);
    setOutcome(null);
    try {
      const day = await importBhavcopyFile(file, requestedDate);
      if (request !== loadRequestRef.current) return;
      setLoadedDay(day);
      setDataInfo(`NSE-format bhavcopy imported locally · ${day.contracts.length.toLocaleString('en-IN')} contracts · ${day.ignoredNonDerivativeRows ?? 0} unrelated rows ignored · ${file.name}`);
      setOutcome(null);
    } catch (e) {
      if (request !== loadRequestRef.current) return;
      setLoadedDay(null);
      setDataInfo('');
      setStatusError(e instanceof Error ? e.message : String(e));
    } finally {
      if (request === loadRequestRef.current) setImportingData(false);
      refreshLibrary();
    }
  };

  const handleAnalyze = async () => {
    const request = ++analysisRequestRef.current;
    const requestSymbol = symbol;
    setAnalyzing(true);
    setStatusError(null);
    try {
      const res = await analyze(requestSymbol, tradeDate, expiryTouched ? expiry : null, () => request === analysisRequestRef.current && symbolRef.current === requestSymbol);
      if (request !== analysisRequestRef.current) return;
      setOutcome(res);
      toast.success(`Levels generated for next trading session ${fmtDate(res.report.forDate)}`, {
        description: `Based on ${fmtDate(res.report.tradeDate)} NSE data: ${res.report.symbol} S1/R1 derived from ${res.candidates.length} data-driven candidates.`,
      });
    } catch (e) {
      if (request !== analysisRequestRef.current) return;
      setStatusError(e instanceof Error ? e.message : String(e));
      toast.error('Analysis failed', { description: e instanceof Error ? e.message : String(e) });
    } finally {
      if (request === analysisRequestRef.current) setAnalyzing(false);
      refreshLibrary();
    }
  };

  const handleRunSellerFootprint = async () => {
    const request = ++sellerRequestRef.current;
    const runSymbol = symbol;
    const requestedDate = tradeDate;
    const requestedExpiry = expiry;
    const selectedDay = loadedDay?.tradeDate === requestedDate ? loadedDay : null;
    setSellerLoading(true);
    setSellerError(null);
    setSellerReport(null);
    try {
      if (!selectedDay) {
        throw new Error('First download or import the NSE UDiFF report for the selected trading date in section 1. The expiry selector must be populated before running seller footprints.');
      }
      if (!expiry) {
        throw new Error('Select an expiry in section 2 before running seller footprints.');
      }
      setSellerProgress('Downloading the official NSE Contract Delta report for selected date ' + requestedDate + '…');
      const delta = await fetchSellerContractDelta(requestedDate);
      if (delta.tradeDate !== requestedDate) throw new Error('Contract Delta date mismatch. Expected ' + requestedDate + ', received ' + delta.tradeDate + '.');
      const candidateDates = recentArchiveDates(requestedDate, 45);
      const days: DayData[] = [{ ...selectedDay, contractDeltas: delta.rows }];
      const hasSelectedExpiry = (day: DayData) => {
        const rows = day.contracts.filter((row) =>
          row.symbol === runSymbol && row.expiry === requestedExpiry && (row.type === 'CE' || row.type === 'PE'),
        );
        return rows.some((row) => row.type === 'CE') && rows.some((row) => row.type === 'PE');
      };
      let selectedExpirySessions = hasSelectedExpiry(selectedDay) ? 1 : 0;
      for (const date of candidateDates) {
        if (date >= requestedDate) continue;
        if (date < NSE_UDIFF_START_DATE) break;
        if (selectedExpirySessions >= 10) break;
        const calendar = await fetchNseFoHolidayCalendar(Number(date.slice(0, 4)));
        // NSE's FO holiday-master includes ordinary holidays and special-session descriptions.
        if (!isNseFoTradingSessionDate(date, calendar.holidays)) continue;
        if (request !== sellerRequestRef.current || symbolRef.current !== runSymbol) return;
        try {
          const result = await fetchDay(date);
          days.push(result.day);
          if (hasSelectedExpiry(result.day)) selectedExpirySessions++;
          setSellerProgress(
            'Selected date ' + requestedDate + ' · expiry ' + requestedExpiry +
            ' · accepted matching-expiry session ' + date + ' (' + selectedExpirySessions + '/10) · exact-date Contract Delta matched',
          );
        } catch (historyError) {
          if ((historyError as Error & { code?: string }).code === 'NSE_NON_TRADING_SESSION') continue;
          throw historyError;
        }
      }
      if (selectedExpirySessions < 5) {
        throw new Error('Only ' + selectedExpirySessions + ' prior/signal sessions contain both CE and PE contracts for expiry ' + requestedExpiry +
          ' ending on ' + requestedDate + '. At least five matching-expiry sessions are required. The scan checked ' + days.length + ' official archive dates.');
      }
      if (request !== sellerRequestRef.current || symbolRef.current !== runSymbol) return;
      const report = buildSellerFootprintReport(days, runSymbol, requestedExpiry);
      setSellerReport(report);
      setSellerProgress('Completed · selected date ' + report.tradeDate + ' · selected expiry ' + report.expiry +
        ' · ' + report.historySessions + ' same-expiry sessions checked · date-matched Contract Delta loaded');
      toast.success('Seller footprint scan completed', { description: report.zones.length + ' evidence-qualified zones found.' });
    } catch (e) {
      if (request === sellerRequestRef.current) {
        setSellerError(e instanceof Error ? e.message : String(e));
        setSellerProgress('');
        toast.error('Seller footprint scan failed', { description: e instanceof Error ? e.message : String(e) });
      }
    } finally {
      if (request === sellerRequestRef.current) setSellerLoading(false);
      refreshLibrary();
    }
  };

  const handleRunBacktest = async () => {
    const request = ++backtestRequestRef.current;
    const runSymbol = symbol;
    setBtRunning(true);
    setBtError(null);
    setBtResult(null);
    setBtProgress(0);
    try {
      const end = loadedDay ? loadedDay.tradeDate : tradeDate;
      const result = await runBacktest(
        runSymbol,
        end,
        windowDays,
        async (d) => (await fetchDay(d)).day,
        (p) => {
          if (request !== backtestRequestRef.current || symbolRef.current !== runSymbol) return;
          if (p.phase === 'downloading') {
            setBtProgress(Math.round((p.done / p.total) * 70));
            setBtMessage(p.message);
          } else {
            setBtProgress(85);
            setBtMessage(p.message);
          }
        },
        () => request === backtestRequestRef.current && symbolRef.current === runSymbol,
      );
      if (request !== backtestRequestRef.current || symbolRef.current !== runSymbol) return;
      setBtResult(result);
      setBtProgress(100);
      setModel(loadStoredModel(runSymbol, end));
      toast.success('Backtest complete — selected-rank results available', {
        description: result.modelEvaluationNote ?? `Candidate-level model comparison completed; ML remains disabled pending independent S1/S2/R1/R2 validation.`,
      });
    } catch (e) {
      if (request === backtestRequestRef.current && symbolRef.current === runSymbol) setBtError(e instanceof Error ? e.message : String(e));
    } finally {
      if (request === backtestRequestRef.current) setBtRunning(false);
      refreshLibrary();
    }
  };

  const handleSaveFile = async (f: StoredFile) => {
    const blob = await getFileBlob(f.id);
    if (blob) downloadBlob(f.name, blob);
  };

  return (
    <div className="min-h-dvh bg-background text-foreground">
      <header className="border-b border-border sticky top-0 z-10 bg-background/90 backdrop-blur">
        <div className="max-w-[1600px] mx-auto px-4 h-12 flex items-center gap-3">
          <Activity className="h-4 w-4 text-emerald-500" />
          <h1 className="text-sm font-bold tracking-widest uppercase">NSE S/R Analyst</h1>
          <span className="text-[10px] text-muted-foreground hidden sm:inline">
            free · local · data-driven levels from official NSE reports
          </span>
          <div className="ml-auto flex items-center gap-2 text-[10px]">
            <span className={`rounded border px-2 py-0.5 ${model?.hasEdge ? 'border-emerald-500/30 text-emerald-500 bg-emerald-500/10' : 'border-border text-muted-foreground'}`}>
              {model?.hasEdge ? `ML validation gate passed: ${model.name}` : model ? 'ML: no validated edge' : 'ML: no date-matched model'}
            </span>
            <span className="rounded border border-border text-muted-foreground px-2 py-0.5 hidden md:inline">
              {(usage / 1048576).toFixed(1)} MB local
            </span>
          </div>
        </div>
      </header>

      <main className="max-w-[1600px] mx-auto p-4 grid grid-cols-1 lg:grid-cols-[290px_minmax(0,1fr)_350px] gap-4 items-start">
        <ControlsPanel
          symbol={symbol}
          setSymbol={(s) => { setSymbol(s); analysisRequestRef.current++; backtestRequestRef.current++; sellerRequestRef.current++; setSellerLoading(false); setSellerReport(null); setSellerError(null); setSellerProgress(''); setOutcome(null); setExpiry(null); setExpiryTouched(false); setStatusError(null); setAnalyzing(false); setBtResult(null); setBtError(null); setBtRunning(false); }}
          tradeDate={tradeDate}
          setTradeDate={(d) => {
            if (!isNseFoCalendarCovered(d)) {
              setStatusError('Choose a valid date within the NSE F&O historical archive range.');
              return;
            }
            setTradeDate(d); analysisRequestRef.current++; backtestRequestRef.current++; sellerRequestRef.current++; setSellerLoading(false); setSellerReport(null); setSellerError(null); setSellerProgress(''); setLoadingData(false); setImportingData(false); setAnalyzing(false); setBtRunning(false); setLoadedDay(null); setDataInfo(''); setStatusError(null); setOutcome(null); setExpiryTouched(false); setBtResult(null); setBtError(null);
            void loadDataForDate(d);
          }}
          loadingData={loadingData}
          importingData={importingData}
          dataLoaded={loadedDay !== null}
          dataInfo={dataInfo}
          expiries={expiries}
          expiry={expiry}
          setExpiry={(e) => { setExpiry(e); setExpiryTouched(true); analysisRequestRef.current++; sellerRequestRef.current++; setSellerLoading(false); setSellerReport(null); setSellerError(null); setSellerProgress(''); setAnalyzing(false); setOutcome(null); setStatusError(null); }}
          onLoadData={handleLoadData}
          onImportFile={handleImportFile}
          analyzing={analyzing}
          canAnalyze={loadedDay !== null}
          onAnalyze={handleAnalyze}
          statusError={statusError}
        />
        <div className="space-y-4">
          <SellerFootprintPanel symbol={symbol} tradeDate={tradeDate} expiry={expiry} canRun={Boolean(loadedDay && loadedDay.tradeDate === tradeDate && expiry)} loading={sellerLoading} progress={sellerProgress} error={sellerError} report={sellerReport} onRun={handleRunSellerFootprint} />
          <ResultsPanel outcome={outcome} />
        </div>
        <LibraryPanel
          files={files}
          reports={reports}
          usageBytes={usage}
          model={model}
          btRunning={btRunning}
          btMessage={btMessage}
          btProgress={btProgress}
          btResult={btResult}
          btError={btError}
          windowDays={windowDays}
          setWindowDays={(days) => {
            if (days === windowDays) return;
            setWindowDays(days);
            backtestRequestRef.current++;
            setBtRunning(false);
            setBtResult(null);
            setBtError(null);
          }}
          symbol={symbol}
          onRunBacktest={handleRunBacktest}
          onRefresh={refreshLibrary}
          onSaveFile={handleSaveFile}
          onDeleteFile={async (id) => { await deleteDownloadedFile(id); refreshLibrary(); }}
          onDownloadReport={(r, kind) =>
            kind === 'txt'
              ? downloadText(r.name, r.content)
              : downloadText(r.name.replace(/\.txt$/, '.csv'), r.csv, 'text/csv')
          }
          onDeleteReport={async (id) => { await deleteGeneratedReport(id); refreshLibrary(); }}
        />
      </main>

      <footer className="max-w-[1600px] mx-auto px-4 pb-6 text-[10px] text-muted-foreground leading-relaxed">
        Seller zones are statistical estimates derived from NSE UDiFF and Contract Delta reports (multi-session OI/premium patterns,
        separate CE/PE volume, max pain and basis-adjusted futures ranges) and are not investment advice. Data source:
        National Stock Exchange of India free archives. Selected trading date: {fmtDate(tradeDate)}.
      </footer>
      <Toaster theme="dark" position="bottom-right" />
    </div>
  );
}
