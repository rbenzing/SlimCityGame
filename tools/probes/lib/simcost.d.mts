export const SLOW_MS: number;
export const STALL_MS: number;
export const CAUSE_MIN_MS: number;

export interface CostSpan {
  kind: 'frame' | 'snapshot';
  t0: number;
  ms: number;
  laps: Record<string, number>;
  info?: Record<string, number | string>;
}

export interface BrowserEntry {
  type: string;
  name: string;
  t0: number;
  ms: number;
  detail?: unknown;
}

export interface GcEvent {
  t0: number;
  ms: number;
  major: boolean;
  name?: string;
}

export function mean(list: number[]): number;
export function percentile(sorted: number[], q: number): number;
export function spread(values: number[]): {
  mean: number;
  sd: number;
  min: number;
  max: number;
  runs: number;
};
export function frameStats(deltas: number[]): {
  frames: number;
  mean: number;
  p50: number;
  p95: number;
  max: number;
  over33: number;
  over100: number;
};
export function lapGroup(name: string): string;
export function lapTotals(
  spans: CostSpan[],
  kind: CostSpan['kind'],
): { spans: number; totalMs: number; laps: Record<string, number> };
export function groupTotals(laps: Record<string, number>): Record<string, number>;
export function frameSplit(spans: CostSpan[]): {
  frames: number;
  snapshots: number;
  intervalMs: number;
  frameCallbackMs: number;
  renderMs: number;
  snapshotHandlersMs: number;
  restMs: number;
  frameLapsMs: Record<string, number>;
  snapshotLapsMs: Record<string, number>;
  snapshotMeanMs: number;
};

export interface LongFrameRow {
  at: number;
  dt: number;
  snapshots: number;
  snapshotMs: number;
  added: number;
  updated: number;
  parts: Record<string, number>;
  flags: string[];
  dominant: string;
  dominantMs: number;
  pipelines: number;
}
export function longFrames(
  spans: CostSpan[],
  entries: BrowserEntry[],
  gc: GcEvent[],
  limit?: number,
  pipelines?: { at: number }[],
): {
  count: number;
  rows: LongFrameRow[];
  byFlag: Record<string, number>;
  byDominant: Record<string, number>;
};

export interface WorkerLog {
  ticks: { at: number; ms: number }[];
  pumps: { at: number; ms: number; ticks: number }[];
  snaps: {
    n: number;
    at: number;
    buildMs: number;
    postMs: number;
    bytes: number;
    transferred: number;
    fields: Record<string, number>;
  }[];
}
export function workerSummary(
  log: WorkerLog,
  seconds: number,
): {
  ticks: number;
  ticksPerSecond: number;
  tickMs: { mean: number; p95: number; max: number };
  pumpMs: { mean: number; p95: number; max: number };
  snapshots: number;
  snapshotsPerSecond: number;
  buildMs: { mean: number; p95: number; max: number };
  postMs: { mean: number; p95: number; max: number };
  kB: { mean: number; p95: number; max: number };
  transferredKB: { mean: number; p95: number; max: number };
  withBuildings: number;
  fieldShare: Record<string, number>;
};

export function gcFromTrace(
  events: { name: string; ph?: string; ts: number; dur?: number; pid?: number; tid?: number }[],
  syncName: string,
  pageNowAtSync: number,
): GcEvent[];

export function summariseProfile(
  profile: {
    nodes: {
      id: number;
      callFrame: { functionName: string; url: string; lineNumber: number };
      children?: number[];
    }[];
    samples: number[];
    timeDeltas: number[];
  },
  rootName?: string,
  topSelf?: number,
  topTotal?: number,
): {
  sampledMs: number;
  idleMs: number;
  busyMs: number;
  gcMs: number;
  underSnapshotMs: number;
  topSelf: [string, number][];
  topTotalUnderSnapshot: [string, number][];
};

export interface CpuProfile {
  nodes: {
    id: number;
    callFrame: { functionName: string; url: string; lineNumber: number };
    children?: number[];
  }[];
  samples: number[];
  timeDeltas: number[];
}

export function profileTotals(
  profile: CpuProfile,
  top?: number,
): { total: [string, number][]; self: [string, number][] };

export type ProfileNode = [string, number, ProfileNode[]];
export function profileTree(
  profile: CpuProfile,
  rootName?: string,
  depth?: number,
  minMs?: number,
): ProfileNode[];

export interface SlowFrameRow {
  dt: number;
  at: number;
  snapshots: number;
  restMs: number;
  pipelines: number;
  pipelineLabels: string[];
  laps: [string, number][];
}
export function slowFrames(
  rec: {
    cost: { spans: CostSpan[] };
    gpu: { pipelines: { at: number; label: string }[] };
    sync: number;
  },
  limit?: number,
  minMs?: number,
): SlowFrameRow[];

export function gpuSummary(
  log: {
    pipelines: { at: number; kind: string; label: string; buffers: number; signature: string }[];
    modules: { at: number; code: string; length: number }[];
    writes: { calls: number; bytes: number; ms: number };
  },
  seconds: number,
  spans?: CostSpan[],
): {
  pipelines: number;
  perSecond: number;
  uniqueLabels: number;
  uniqueSignatures: number;
  repeatsOfSameLabelAndSignature: number;
  topMaterials: [string, number][];
};
export function labelStem(label: string): string;
