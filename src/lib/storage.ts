// Browser-local persistence. Downloaded NSE reports and generated level
// reports are stored in IndexedDB on the user's own device — nothing is
// uploaded anywhere. Users can download them to disk or delete them at will.

import type { StoredFile, StoredReport } from '@/types';

const DB_NAME = 'nse-sr-analyst';
const DB_VER = 1;

function openDb(): Promise<IDBDatabase> {
  return new Promise((resolve, reject) => {
    const req = indexedDB.open(DB_NAME, DB_VER);
    req.onupgradeneeded = () => {
      const db = req.result;
      if (!db.objectStoreNames.contains('files')) {
        db.createObjectStore('files', { keyPath: 'id' });
      }
      if (!db.objectStoreNames.contains('reports')) {
        db.createObjectStore('reports', { keyPath: 'id' });
      }
      if (!db.objectStoreNames.contains('blobs')) {
        db.createObjectStore('blobs', { keyPath: 'id' });
      }
    };
    req.onsuccess = () => resolve(req.result);
    req.onerror = () => reject(req.error);
  });
}

function tx<T>(store: string, mode: IDBTransactionMode, fn: (s: IDBObjectStore) => IDBRequest<T>): Promise<T> {
  return openDb().then((db) => new Promise<T>((resolve, reject) => {
    const t = db.transaction(store, mode);
    const req = fn(t.objectStore(store));
    let result: T;
    req.onsuccess = () => { result = req.result; };
    req.onerror = () => reject(req.error ?? new Error('IndexedDB request failed'));
    t.oncomplete = () => { db.close(); resolve(result); };
    t.onerror = () => { db.close(); reject(t.error ?? new Error('IndexedDB transaction failed')); };
    t.onabort = () => { db.close(); reject(t.error ?? new Error('IndexedDB transaction aborted')); };
  }));
}

function writeDownloadedFile(meta: StoredFile, blob: Blob, remove = false): Promise<void> {
  return openDb().then((db) => new Promise<void>((resolve, reject) => {
    const t = db.transaction(['files', 'blobs'], 'readwrite');
    const files = t.objectStore('files');
    const blobs = t.objectStore('blobs');
    if (remove) {
      files.delete(meta.id);
      blobs.delete(meta.id);
    } else {
      files.put(meta);
      blobs.put({ id: meta.id, blob });
    }
    t.oncomplete = () => { db.close(); resolve(); };
    t.onerror = () => { db.close(); reject(t.error ?? new Error('IndexedDB transaction failed')); };
    t.onabort = () => { db.close(); reject(t.error ?? new Error('IndexedDB transaction aborted')); };
  }));
}

export async function saveDownloadedFile(meta: StoredFile, blob: Blob): Promise<void> {
  await writeDownloadedFile(meta, blob);
}

export async function listDownloadedFiles(): Promise<StoredFile[]> {
  const all = (await tx('files', 'readonly', (s) => s.getAll())) as StoredFile[];
  return all.sort((a, b) => (a.dateISO < b.dateISO ? 1 : -1));
}

export async function getFileBlob(id: string): Promise<Blob | null> {
  const rec = (await tx('blobs', 'readonly', (s) => s.get(id))) as { id: string; blob: Blob } | undefined;
  return rec?.blob ?? null;
}

export async function deleteDownloadedFile(id: string): Promise<void> {
  await writeDownloadedFile({ id, name: '', dateISO: '', kind: 'bhavcopy', size: 0, savedAt: 0, url: '' }, new Blob(), true);
}

export async function findFileByDate(dateISO: string): Promise<StoredFile | null> {
  const all = (await tx('files', 'readonly', (s) => s.getAll())) as StoredFile[];
  return all.find((f) => f.dateISO === dateISO) ?? null;
}

export async function saveGeneratedReport(report: StoredReport): Promise<void> {
  await tx('reports', 'readwrite', (s) => s.put(report));
}

export async function listGeneratedReports(): Promise<StoredReport[]> {
  const all = (await tx('reports', 'readonly', (s) => s.getAll())) as StoredReport[];
  return all.sort((a, b) => b.createdAt - a.createdAt);
}

export async function deleteGeneratedReport(id: string): Promise<void> {
  await tx('reports', 'readwrite', (s) => s.delete(id));
}

/** Total bytes used by stored blobs + reports (for the storage meter). */
export async function storageUsage(): Promise<number> {
  if (navigator.storage?.estimate) {
    const est = await navigator.storage.estimate();
    return est.usage ?? 0;
  }
  return 0;
}

/** Trigger a browser download of arbitrary text content. */
export function downloadText(filename: string, text: string, mime = 'text/plain'): void {
  const blob = new Blob([text], { type: mime });
  const url = URL.createObjectURL(blob);
  const a = document.createElement('a');
  a.href = url;
  a.download = filename;
  document.body.appendChild(a);
  a.click();
  a.remove();
  setTimeout(() => URL.revokeObjectURL(url), 5000);
}

export function downloadBlob(filename: string, blob: Blob): void {
  const url = URL.createObjectURL(blob);
  const a = document.createElement('a');
  a.href = url;
  a.download = filename;
  document.body.appendChild(a);
  a.click();
  a.remove();
  setTimeout(() => URL.revokeObjectURL(url), 5000);
}
