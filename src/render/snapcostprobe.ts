/**
 * Dev-only: where the page's main-thread time goes while the sim runs.
 *
 * `begin` opens a span (a snapshot handler or a frame callback), `lap` closes the
 * stretch since the last lap into a named bucket of that span, and `end` files
 * the span. Callers sit behind `import.meta.env.DEV`, so a production build
 * carries none of it. A tool reads the spans, the browser's own long-frame and
 * long-task entries, and any user-timing measures through the `takeSimCost` hook.
 */

export interface CostSpan {
  kind: 'snapshot' | 'frame';
  /** performance.now() at the start, ms. */
  t0: number;
  /** Wall time of the whole span, ms. */
  ms: number;
  /** The span's time by named stretch, ms. */
  laps: Record<string, number>;
  /** Snapshot spans: which channels it carried and how many buildings it named. */
  info?: Record<string, number | string>;
}

export interface BrowserEntry {
  type: string;
  name: string;
  t0: number;
  ms: number;
  detail?: unknown;
}

const MAX_KEPT = 30000;
const spans: CostSpan[] = [];
const entries: BrowserEntry[] = [];
let open: CostSpan | null = null;
let mark = 0;
let snapshotCount = 0;
let observing = false;

/** Opens a span; a span left open is dropped. */
export function begin(kind: CostSpan['kind']): void {
  const now = performance.now();
  open = { kind, t0: now, ms: 0, laps: {} };
  mark = now;
}

/** Adds the time since the last lap (or the span's start) to `name`. */
export function lap(name: string): void {
  if (!open) return;
  const now = performance.now();
  open.laps[name] = (open.laps[name] ?? 0) + (now - mark);
  mark = now;
}

/** Files the open span. */
export function end(info?: CostSpan['info']): void {
  if (!open) return;
  const span = open;
  open = null;
  span.ms = performance.now() - span.t0;
  if (info) span.info = info;
  spans.push(span);
  if (spans.length > MAX_KEPT) spans.shift();
}

/** The channels a snapshot carried, as counts (1 for a present channel, the length for a delta list). */
export function describeSnapshot(
  snap: object,
  buildings: number[],
): Record<string, number | string> {
  const info: Record<string, number | string> = { n: ++snapshotCount };
  for (const [key, value] of Object.entries(snap)) {
    if (value === undefined || value === null) continue;
    info[key] = Array.isArray(value) ? value.length : 1;
  }
  info.added = buildings[0] ?? 0;
  info.updated = buildings[1] ?? 0;
  info.removed = buildings[2] ?? 0;
  return info;
}

/** Starts the browser's long-frame, long-task and user-timing observers (once). */
export function observeBrowser(): void {
  if (observing || typeof PerformanceObserver === 'undefined') return;
  observing = true;
  const watch = (type: string, shape: (e: PerformanceEntry) => unknown): void => {
    try {
      new PerformanceObserver((list) => {
        for (const e of list.getEntries()) {
          entries.push({ type, name: e.name, t0: e.startTime, ms: e.duration, detail: shape(e) });
        }
        if (entries.length > MAX_KEPT) entries.splice(0, entries.length - MAX_KEPT);
      }).observe({ type, buffered: false });
    } catch {
      // The browser lacks this entry type.
    }
  };
  watch('long-animation-frame', (e) => {
    const f = e as PerformanceEntry & {
      renderStart?: number;
      styleAndLayoutStart?: number;
      blockingDuration?: number;
      firstUIEventTimestamp?: number;
      scripts?: {
        invoker?: string;
        sourceFunctionName?: string;
        sourceURL?: string;
        startTime: number;
        duration: number;
        forcedStyleAndLayoutDuration?: number;
      }[];
    };
    return {
      renderStart: f.renderStart,
      styleAndLayoutStart: f.styleAndLayoutStart,
      blockingDuration: f.blockingDuration,
      scripts: (f.scripts ?? []).map((s) => ({
        invoker: s.invoker,
        fn: s.sourceFunctionName,
        url: s.sourceURL?.split('/').slice(-2).join('/'),
        t0: s.startTime,
        ms: s.duration,
        forced: s.forcedStyleAndLayoutDuration,
      })),
    };
  });
  watch('longtask', () => undefined);
  watch('measure', (e) => (e as PerformanceMeasure).detail ?? undefined);
}

/** Everything recorded since the last call. */
export function take(): { spans: CostSpan[]; entries: BrowserEntry[]; now: number } {
  const out = { spans: spans.slice(), entries: entries.slice(), now: performance.now() };
  spans.length = 0;
  entries.length = 0;
  return out;
}
