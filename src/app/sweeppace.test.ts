import { describe, expect, it } from 'vitest';
import {
  freshSweepPace,
  SWEEP_INTERVAL_MS,
  sweepDue,
  type SweepPace,
} from './sweeppace';

const FRAME_MS = 16;

/** Plays frames against the pacing: each frame says how many snapshots have landed so far and whether a sweep is marked. */
function player() {
  let pace: SweepPace = freshSweepPace();
  let now = 10_000;
  let snapshots = 0;
  return {
    snapshot: () => {
      snapshots += 1;
    },
    /** One frame; returns whether the sweep ran in it. The sweep clears the mark, as the real one does. */
    frame: (marked: boolean, everything = false): boolean => {
      now += FRAME_MS;
      const result = sweepDue(pace, { snapshots, nowMs: now, marked, everything });
      pace = result.pace;
      return result.due;
    },
    idle: (ms: number) => {
      now += ms;
    },
    now: () => now,
  };
}

describe('sweepDue', () => {
  it("sweeps a mark on the first frame after the snapshot that made it, not in that snapshot's own frame", () => {
    const p = player();
    for (let i = 0; i < 10; i++) p.frame(false); // a city at rest
    p.snapshot();
    expect(p.frame(true)).toBe(false);
    expect(p.frame(true)).toBe(true);
  });

  it('does not make a road laid in a city at rest wait out the interval', () => {
    const p = player();
    for (let i = 0; i < 100; i++) p.frame(false);
    p.snapshot();
    let frames = 0;
    while (!p.frame(true)) frames += 1;
    expect(frames).toBe(1);
  });

  it('holds a second mark until the interval since the last sweep that did work has passed, then sweeps it with no new snapshot', () => {
    const p = player();
    p.snapshot();
    p.frame(true);
    expect(p.frame(true)).toBe(true);
    const sweptAt = p.now();
    p.snapshot();
    p.frame(true); // the snapshot's own frame
    let swept = false;
    while (!swept && p.now() - sweptAt < 3 * SWEEP_INTERVAL_MS) swept = p.frame(true);
    expect(swept).toBe(true);
    expect(p.now() - sweptAt).toBeGreaterThanOrEqual(SWEEP_INTERVAL_MS);
    expect(p.now() - sweptAt).toBeLessThan(SWEEP_INTERVAL_MS + 2 * FRAME_MS);
  });

  it("never moves the interval's clock on a frame with nothing marked", () => {
    const p = player();
    p.snapshot();
    p.frame(true);
    p.frame(true); // swept
    p.idle(SWEEP_INTERVAL_MS - FRAME_MS * 3);
    for (let i = 0; i < 5; i++) p.frame(false); // idle frames run past the interval's start
    p.snapshot();
    p.frame(true);
    // The last sweep that worked was about half a second ago, so this mark goes at once.
    expect(p.frame(true)).toBe(true);
  });

  it('sweeps every interval, and no more often, when a snapshot lands in every frame', () => {
    const p = player();
    let sweeps = 0;
    const frames = Math.round(10_000 / FRAME_MS);
    for (let i = 0; i < frames; i++) {
      p.snapshot();
      if (p.frame(true)) sweeps += 1;
    }
    const most = Math.ceil(10_000 / SWEEP_INTERVAL_MS);
    expect(sweeps).toBeGreaterThanOrEqual(most - 2);
    expect(sweeps).toBeLessThanOrEqual(most);
  });

  it('sweeps at most every interval while snapshots land on one frame in three', () => {
    const p = player();
    let sweeps = 0;
    const frames = Math.round(10_000 / FRAME_MS);
    for (let i = 0; i < frames; i++) {
      if (i % 3 === 0) p.snapshot();
      if (p.frame(true)) sweeps += 1;
    }
    expect(sweeps).toBeGreaterThan(0);
    expect(sweeps).toBeLessThanOrEqual(Math.ceil(10_000 / SWEEP_INTERVAL_MS));
  });

  it("sweeps at once when everything is asked for, in the snapshot's own frame and inside the interval", () => {
    const p = player();
    p.snapshot();
    p.frame(true);
    expect(p.frame(true)).toBe(true);
    p.snapshot();
    expect(p.frame(true, true)).toBe(true);
  });

  it('does not sweep when nothing is marked', () => {
    const p = player();
    p.snapshot();
    p.frame(false);
    expect(p.frame(false)).toBe(false);
    expect(p.frame(false)).toBe(false);
  });
});
