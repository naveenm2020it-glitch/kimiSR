// Small, dependency-free ML models so the app stays 100% free and client-side.
// The backtester fits every model on the same data and picks the winner autonomously.

export interface Model {
  name: string;
  fit(X: number[][], y: number[]): void;
  predictProba(x: number[]): number;
  getParams(): unknown;
  setParams(p: unknown): void;
}

const sigmoid = (z: number) => 1 / (1 + Math.exp(-Math.max(-30, Math.min(30, z))));

// ---------- logistic regression ----------

interface LogisticParams { w: number[]; b: number; }

export class LogisticModel implements Model {
  name = 'Logistic regression';
  private w: number[] = [];
  private b = 0;

  fit(X: number[][], y: number[]): void {
    const n = X.length;
    const d = X[0].length;
    this.w = new Array(d).fill(0);
    this.b = 0;
    const lr = 0.4;
    for (let epoch = 0; epoch < 900; epoch++) {
      const gw = new Array(d).fill(0);
      let gb = 0;
      for (let i = 0; i < n; i++) {
        const p = sigmoid(X[i].reduce((a, x, j) => a + x * this.w[j], this.b));
        const err = p - y[i];
        for (let j = 0; j < d; j++) gw[j] += err * X[i][j];
        gb += err;
      }
      const decay = 1 / (1 + epoch * 0.004);
      for (let j = 0; j < d; j++) this.w[j] -= (lr * decay * (gw[j] / n + 0.01 * this.w[j]));
      this.b -= lr * decay * (gb / n);
    }
  }

  predictProba(x: number[]): number {
    return sigmoid(x.reduce((a, v, j) => a + v * (this.w[j] ?? 0), this.b));
  }

  getParams(): unknown { return { w: this.w, b: this.b }; }
  setParams(p: unknown): void {
    const q = p as LogisticParams;
    this.w = q.w; this.b = q.b;
  }
}

// ---------- ridge regression (closed form) ----------

interface RidgeParams { w: number[]; b: number; t: number; }

export class RidgeModel implements Model {
  name = 'Ridge regression';
  private w: number[] = [];
  private b = 0;
  private t = 0.5; // calibrated decision threshold on fitted values

  fit(X: number[][], y: number[]): void {
    const n = X.length;
    const d = X[0].length;
    const lam = 1.0;
    // augment with bias
    const A: number[][] = Array.from({ length: d + 1 }, () => new Array(d + 1).fill(0));
    const v: number[] = new Array(d + 1).fill(0);
    for (let i = 0; i < n; i++) {
      const xi = [...X[i], 1];
      for (let r = 0; r <= d; r++) {
        v[r] += xi[r] * y[i];
        for (let c = 0; c <= d; c++) A[r][c] += xi[r] * xi[c];
      }
    }
    for (let r = 0; r <= d; r++) A[r][r] += lam;
    // Gaussian elimination
    const m = d + 1;
    for (let col = 0; col < m; col++) {
      let piv = col;
      for (let r = col + 1; r < m; r++) if (Math.abs(A[r][col]) > Math.abs(A[piv][col])) piv = r;
      [A[col], A[piv]] = [A[piv], A[col]];
      [v[col], v[piv]] = [v[piv], v[col]];
      const div = A[col][col] || 1e-9;
      for (let c = col; c < m; c++) A[col][c] /= div;
      v[col] /= div;
      for (let r = 0; r < m; r++) {
        if (r === col) continue;
        const f = A[r][col];
        for (let c = col; c < m; c++) A[r][c] -= f * A[col][c];
        v[r] -= f * v[col];
      }
    }
    this.w = v.slice(0, d);
    this.b = v[d];
    // calibrate the decision threshold on the training set: choose the cut on
    // fitted values that maximises training accuracy
    const raws = X.map((x) => x.reduce((a, val, j) => a + val * this.w[j], this.b));
    const pairs = raws.map((r, i) => ({ r, y: y[i] })).sort((a, b2) => a.r - b2.r);
    const minMargin = Math.max(1, Math.abs(pairs[0].r) * 1e-9);
    const maxMargin = Math.max(1, Math.abs(pairs[pairs.length - 1].r) * 1e-9);
    const thresholds = [pairs[0].r - minMargin];
    for (let i = 1; i < pairs.length; i++) {
      if (pairs[i].r > pairs[i - 1].r) thresholds.push(pairs[i - 1].r + (pairs[i].r - pairs[i - 1].r) / 2);
    }
    thresholds.push(pairs[pairs.length - 1].r + maxMargin);
    let bestT = thresholds[0];
    let bestCorrect = -1;
    for (const threshold of thresholds) {
      const correct = pairs.reduce((sum, pair) => sum + ((pair.r >= threshold ? 1 : 0) === pair.y ? 1 : 0), 0);
      if (correct > bestCorrect) {
        bestCorrect = correct;
        bestT = threshold;
      }
    }
    this.t = bestT;
  }

  predictProba(x: number[]): number {
    const raw = x.reduce((a, v, j) => a + v * (this.w[j] ?? 0), this.b);
    return sigmoid((raw - this.t) * 8); // squash calibrated ranking into (0,1)
  }

  getParams(): unknown { return { w: this.w, b: this.b, t: this.t }; }
  setParams(p: unknown): void {
    const q = p as RidgeParams;
    this.w = q.w; this.b = q.b; this.t = q.t;
  }
}

// ---------- k-nearest neighbours ----------

interface KnnParams { X: number[][]; y: number[]; }

export class KnnModel implements Model {
  name = 'k-NN (k=7)';
  private X: number[][] = [];
  private y: number[] = [];
  private k = 7;

  fit(X: number[][], y: number[]): void { this.X = X; this.y = y; }

  predictProba(x: number[]): number {
    const dists = this.X.map((xi, i) => ({
      d: Math.sqrt(xi.reduce((a, v, j) => a + (v - x[j]) ** 2, 0)),
      y: this.y[i],
    })).sort((a, b) => a.d - b.d).slice(0, this.k);
    const wsum = dists.reduce((a, t) => a + 1 / (t.d + 1e-6), 0);
    return dists.reduce((a, t) => a + t.y / (t.d + 1e-6), 0) / wsum;
  }

  getParams(): unknown { return { X: this.X, y: this.y }; }
  setParams(p: unknown): void {
    const q = p as KnnParams;
    this.X = q.X; this.y = q.y;
  }
}

// ---------- tiny MLP (11 -> 12 -> 1) ----------

interface MlpParams { W1: number[][]; b1: number[]; W2: number[]; b2: number; }

export class MlpModel implements Model {
  name = 'Neural net (11-12-1)';
  private W1: number[][] = [];
  private b1: number[] = [];
  private W2: number[] = [];
  private b2 = 0;
  private hidden = 12;

  fit(X: number[][], y: number[]): void {
    const n = X.length;
    const d = X[0].length;
    const h = this.hidden;
    const rand = mulberry32(42);
    this.W1 = Array.from({ length: h }, () => Array.from({ length: d }, () => (rand() - 0.5) * 0.5));
    this.b1 = new Array(h).fill(0);
    this.W2 = Array.from({ length: h }, () => (rand() - 0.5) * 0.5);
    this.b2 = 0;
    const lr = 0.25;
    for (let epoch = 0; epoch < 500; epoch++) {
      const decay = 1 / (1 + epoch * 0.006);
      for (let i = 0; i < n; i++) {
        // forward
        const z1 = this.W1.map((row, r) => row.reduce((a, v, j) => a + v * X[i][j], this.b1[r]));
        const a1 = z1.map((z) => Math.tanh(z));
        const z2 = a1.reduce((a, v, r) => a + v * this.W2[r], this.b2);
        const p = sigmoid(z2);
        // backward
        const dz2 = p - y[i];
        const gW2 = a1.map((v) => dz2 * v);
        const gb2 = dz2;
        const gz1 = this.W2.map((w, r) => dz2 * w * (1 - a1[r] ** 2));
        const gW1 = gz1.map((g) => X[i].map((v) => g * v));
        for (let r = 0; r < h; r++) {
          this.W2[r] -= lr * decay * gW2[r];
          this.b1[r] -= lr * decay * gz1[r];
          for (let j = 0; j < d; j++) this.W1[r][j] -= lr * decay * gW1[r][j];
        }
        this.b2 -= lr * decay * gb2;
      }
    }
  }

  predictProba(x: number[]): number {
    const a1 = this.W1.map((row, r) => Math.tanh(row.reduce((a, v, j) => a + v * x[j], this.b1[r])));
    return sigmoid(a1.reduce((a, v, i) => a + v * this.W2[i], this.b2));
  }

  getParams(): unknown { return { W1: this.W1, b1: this.b1, W2: this.W2, b2: this.b2 }; }
  setParams(p: unknown): void {
    const q = p as MlpParams;
    this.W1 = q.W1; this.b1 = q.b1; this.W2 = q.W2; this.b2 = q.b2;
  }
}

function mulberry32(seed: number): () => number {
  let a = seed;
  return () => {
    a |= 0; a = (a + 0x6d2b79f5) | 0;
    let t = Math.imul(a ^ (a >>> 15), 1 | a);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

export function makeModels(): Model[] {
  return [new LogisticModel(), new RidgeModel(), new KnnModel(), new MlpModel()];
}

export function instantiateByName(name: string): Model {
  const all = makeModels();
  const found = all.find((m) => m.name === name);
  if (!found) throw new Error(`Unknown model ${name}`);
  return found;
}

// ---------- feature scaling ----------

export interface Scaler {
  mean: number[];
  std: number[];
}

export function fitScaler(X: number[][]): Scaler {
  const d = X[0].length;
  const mean = new Array(d).fill(0);
  const std = new Array(d).fill(0);
  for (const x of X) for (let j = 0; j < d; j++) mean[j] += x[j];
  for (let j = 0; j < d; j++) mean[j] /= X.length;
  for (const x of X) for (let j = 0; j < d; j++) std[j] += (x[j] - mean[j]) ** 2;
  for (let j = 0; j < d; j++) std[j] = Math.sqrt(std[j] / X.length) || 1;
  return { mean, std };
}

export function applyScaler(x: number[], s: Scaler): number[] {
  return x.map((v, j) => (v - s.mean[j]) / s.std[j]);
}

export function accuracy(model: Model, X: number[][], y: number[]): number {
  if (X.length === 0) return 0;
  let ok = 0;
  for (let i = 0; i < X.length; i++) {
    if ((model.predictProba(X[i]) >= 0.5 ? 1 : 0) === y[i]) ok++;
  }
  return ok / X.length;
}
