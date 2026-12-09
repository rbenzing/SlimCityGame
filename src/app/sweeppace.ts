/**
 * The whole-city sweeps run no more often than this, in ms, counted from the last sweep that did
 * work. A mark that has waited this long is swept even in a frame a snapshot landed in: when
 * frames are slower than snapshots arrive, no frame is ever free of one.
 */
export const SWEEP_INTERVAL_MS = 500;

/** What the pacing remembers between frames. */
export interface SweepPace {
  /** Snapshots taken as of the previous frame. */
  snapshotsSeen: number;
  /** When the last sweep that did work ran, in ms. */
  workedAtMs: number;
  /** When the frame that first saw the standing mark ran, in ms; null while nothing is marked. */
  markedAtMs: number | null;
}

export const freshSweepPace = (): SweepPace => ({
  snapshotsSeen: 0,
  workedAtMs: Number.NEGATIVE_INFINITY,
  markedAtMs: null,
});

/**
 * Whether the sweeps a snapshot marked run in this frame, and the pacing to carry to the next.
 *
 * A mark runs on the first frame after the one its snapshot landed in, or once it has waited
 * `SWEEP_INTERVAL_MS` for such a frame, and no sooner than `SWEEP_INTERVAL_MS` after the last
 * sweep that did work. A frame with nothing marked never moves that clock. `everything` runs at once, for a reader of the scene outside the frame loop.
 */
export function sweepDue(
  pace: SweepPace,
  frame: { snapshots: number; nowMs: number; marked: boolean; everything: boolean },
): { due: boolean; pace: SweepPace } {
  const landed = frame.snapshots !== pace.snapshotsSeen;
  const markedAtMs = frame.marked ? (pace.markedAtMs ?? frame.nowMs) : null;
  const waited = markedAtMs === null ? 0 : frame.nowMs - markedAtMs;
  const due =
    frame.marked &&
    (frame.everything ||
      (frame.nowMs - pace.workedAtMs >= SWEEP_INTERVAL_MS &&
        (!landed || waited >= SWEEP_INTERVAL_MS)));
  return {
    due,
    pace: {
      snapshotsSeen: frame.snapshots,
      workedAtMs: due ? frame.nowMs : pace.workedAtMs,
      markedAtMs: due ? null : markedAtMs,
    },
  };
}
