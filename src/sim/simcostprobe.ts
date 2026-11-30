/**
 * Dev-only: what the sim worker spends its time on and what it sends the page.
 *
 * `instrument` wraps a sim's tick, pump and snapshot builder in timers and
 * `timedPost` times the structured clone of each snapshot message. A tool asks
 * for the log with a `simcostTake` message and gets a `simcost` message back.
 * The worker bootstrap calls both behind `import.meta.env.DEV`, so a production
 * build carries none of it. Times are ms; stamps are epoch ms (timeOrigin + now),
 * which the page can read on its own clock.
 */

export interface TickLog {
  at: number;
  ms: number;
}

export interface PumpLog {
  at: number;
  ms: number;
  ticks: number;
}

export interface SnapshotLog {
  /** The snapshot's position in the worker's sends, from 1. */
  n: number;
  at: number;
  /** Time to gather the snapshot (everything in the snapshot builder but the post). */
  buildMs: number;
  /** Time inside postMessage: the structured clone and the hand-over. */
  postMs: number;
  /** Estimate of the whole payload: typed-array bytes, 8 a number, 2 a character, 2 a key tag. */
  bytes: number;
  /** Bytes of the buffers on the transfer list (moved, not copied). */
  transferred: number;
  /** Channels present, as counts (1 for a present channel, the length for a list). */
  fields: Record<string, number>;
}

const MAX_KEPT = 30000;
const ticks: TickLog[] = [];
const pumps: PumpLog[] = [];
const snaps: SnapshotLog[] = [];
let sent = 0;
let lastPost = { ms: 0, bytes: 0, transferred: 0, fields: {} as Record<string, number> };
let ticksInPump = 0;

const epoch = (): number => performance.timeOrigin + performance.now();

const keep = <T>(list: T[], item: T): void => {
  list.push(item);
  if (list.length > MAX_KEPT) list.shift();
};

/** A rough byte count of a message as structured clone writes it. */
export function approxBytes(value: unknown): number {
  if (value === null || value === undefined) return 1;
  if (typeof value === 'number') return 8;
  if (typeof value === 'boolean') return 1;
  if (typeof value === 'string') return 2 * value.length;
  if (ArrayBuffer.isView(value)) return value.byteLength;
  if (value instanceof ArrayBuffer) return value.byteLength;
  if (Array.isArray(value)) {
    let n = 2;
    for (const v of value) n += approxBytes(v);
    return n;
  }
  if (typeof value === 'object') {
    let n = 2;
    for (const [k, v] of Object.entries(value)) n += 2 * k.length + approxBytes(v);
    return n;
  }
  return 0;
}

/** Wraps the worker's post so each snapshot's clone is timed and sized. */
export function timedPost(
  post: (msg: { type: string; snap?: object }, transfer?: Transferable[]) => void,
): (msg: { type: string; snap?: object }, transfer?: Transferable[]) => void {
  return (msg, transfer) => {
    if (msg.type !== 'snapshot' || !msg.snap) {
      post(msg, transfer);
      return;
    }
    const fields: Record<string, number> = {};
    for (const [key, value] of Object.entries(msg.snap)) {
      if (value === undefined || value === null) continue;
      fields[key] = Array.isArray(value) ? value.length : 1;
    }
    const bytes = approxBytes(msg.snap);
    let transferred = 0;
    for (const t of transfer ?? []) transferred += (t as ArrayBuffer).byteLength ?? 0;
    const start = performance.now();
    post(msg, transfer);
    lastPost = { ms: performance.now() - start, bytes, transferred, fields };
  };
}

interface SimLike {
  pump(elapsedMs: number): void;
}

/** Wraps the sim's tick, pump and snapshot builder in timers. */
export function instrument(sim: SimLike): void {
  const patchable = sim as unknown as Record<string, (...args: unknown[]) => unknown>;
  const wrap = (name: string, on: (ms: number) => void): void => {
    const original = patchable[name]!;
    patchable[name] = function (this: unknown, ...args: unknown[]): unknown {
      const start = performance.now();
      try {
        return original.apply(this, args);
      } finally {
        on(performance.now() - start);
      }
    };
  };
  wrap('tick', (ms) => {
    ticksInPump += 1;
    keep(ticks, { at: epoch(), ms });
  });
  wrap('pump', (ms) => {
    keep(pumps, { at: epoch(), ms, ticks: ticksInPump });
    ticksInPump = 0;
  });
  wrap('postSnapshot', (ms) => {
    sent += 1;
    keep(snaps, {
      n: sent,
      at: epoch(),
      buildMs: ms - lastPost.ms,
      postMs: lastPost.ms,
      bytes: lastPost.bytes,
      transferred: lastPost.transferred,
      fields: lastPost.fields,
    });
  });
}

/** The log since the last call. */
export function takeLog(): {
  type: 'simcost';
  ticks: TickLog[];
  pumps: PumpLog[];
  snaps: SnapshotLog[];
} {
  const out = {
    type: 'simcost' as const,
    ticks: ticks.slice(),
    pumps: pumps.slice(),
    snaps: snaps.slice(),
  };
  ticks.length = 0;
  pumps.length = 0;
  snaps.length = 0;
  return out;
}
