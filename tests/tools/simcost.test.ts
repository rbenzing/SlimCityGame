import { describe, expect, it } from 'vitest';
import {
  frameSplit,
  frameStats,
  gcFromTrace,
  lapGroup,
  longFrames,
  profileTotals,
  profileTree,
  slowFrames,
  spread,
  summariseProfile,
  workerSummary,
  type WorkerLog,
} from '../../tools/probes/lib/simcost.mjs';

interface Span {
  kind: 'frame' | 'snapshot';
  t0: number;
  ms: number;
  laps: Record<string, number>;
  info?: Record<string, number>;
}

const frame = (t0: number, dt: number, laps: Record<string, number> = {}): Span => ({
  kind: 'frame',
  t0,
  ms: Object.values(laps).reduce((a, b) => a + b, 0),
  laps,
  info: { dt },
});

const snapshot = (
  t0: number,
  laps: Record<string, number>,
  info: Record<string, number> = {},
): Span => ({
  kind: 'snapshot',
  t0,
  ms: Object.values(laps).reduce((a, b) => a + b, 0),
  laps,
  info,
});

describe('frameStats', () => {
  it('counts the frames over 33 and over 100 ms, strictly', () => {
    const s = frameStats([16.7, 33, 34, 100, 101, 230]);
    expect(s.over33).toBe(4);
    expect(s.over100).toBe(2);
    expect(s.max).toBe(230);
  });

  it('reads an empty run as zeros rather than NaN', () => {
    expect(frameStats([])).toMatchObject({ frames: 0, mean: 0, p95: 0, max: 0, over33: 0 });
  });
});

describe('spread', () => {
  it('gives the mean, the sample sd and the range of one number per run', () => {
    const s = spread([10, 12, 14]);
    expect(s.mean).toBe(12);
    expect(s.sd).toBeCloseTo(2);
    expect([s.min, s.max]).toEqual([10, 14]);
    expect(spread([5]).sd).toBe(0);
  });
});

describe('lapGroup', () => {
  it('names the rows the tickets asks for', () => {
    expect(lapGroup('bld.lots')).toBe('lots');
    expect(lapGroup('bld.parkedCars')).toBe('parkedCars');
    expect(lapGroup('bld.massing')).toBe('buildings');
    expect(lapGroup('roads.mesh')).toBe('roads');
    expect(lapGroup('ui.stats')).toBe('ui');
    expect(lapGroup('defer.trees')).toBe('trees');
    expect(lapGroup('render')).toBe('render');
    expect(lapGroup('somethingNew')).toBe('other');
  });
});

describe('frameSplit', () => {
  it('leaves what the spans do not cover as the rest of the interval', () => {
    const spans = [
      frame(0, 20, { render: 4, vehicles: 1 }),
      frame(20, 20, { render: 4, vehicles: 1 }),
      snapshot(10, { 'bld.lots': 6, 'ui.stats': 2 }),
    ];
    const split = frameSplit(spans);
    expect(split.intervalMs).toBe(20);
    expect(split.frameCallbackMs).toBe(5);
    expect(split.snapshotHandlersMs).toBe(4);
    expect(split.restMs).toBe(11);
    expect(split.renderMs).toBe(4);
  });
});

describe('longFrames', () => {
  const quiet = (t0: number): Span => frame(t0, 17, { render: 1 });

  it('names a snapshot with building work and its lot rebuild as the cause of the long frame it fell in', () => {
    const spans = [
      quiet(0),
      frame(100, 100, { render: 1 }),
      snapshot(120, { 'bld.lots': 60, 'bld.massing': 20 }, { added: 3, updated: 1 }),
      frame(320, 220, { render: 1 }),
    ];
    const found = longFrames(spans, [], []);
    expect(found.count).toBe(1);
    const row = found.rows[0]!;
    expect(row.flags).toEqual(
      expect.arrayContaining([
        'a snapshot arriving',
        'a building appearing or changing',
        'a lot rebuild',
      ]),
    );
    expect(row.dominant).toBe('snapshot: lots');
    expect(found.byFlag['a lot rebuild']).toBe(1);
  });

  it('puts a collection in the window under its own cause, and calls an unexplained frame so', () => {
    const spans = [quiet(0), frame(100, 17), frame(200, 150, {}), frame(500, 120, {})];
    const gc = [{ t0: 150, ms: 40, major: true }];
    const found = longFrames(spans, [], gc);
    expect(found.count).toBe(2);
    expect(found.rows[0]!.flags).toContain('a major collection');
    expect(found.rows[0]!.dominant).toBe('garbage collection');
    expect(found.rows[1]!.flags).toEqual([]);
    expect(found.byFlag['nothing identified']).toBe(1);
    expect(found.byDominant['none found']).toBe(1);
  });

  it('does not count a frame at the limit', () => {
    expect(longFrames([quiet(0), frame(100, 100)], [], []).count).toBe(0);
  });

  it('counts the work React did, and not the time it spent blocked or the components inside it', () => {
    const spans = [quiet(0), frame(300, 300)];
    const measure = (name: string) => ({ type: 'measure', name, t0: 50, ms: 80 });
    const blocked = longFrames(spans, [measure('Update Blocked'), measure('​MainDock')], []);
    expect(blocked.rows[0]!.flags).not.toContain('a React commit');
    const worked = longFrames(spans, [measure('Update')], []);
    expect(worked.rows[0]!.flags).toContain('a React commit');
  });

  it('names render pipelines made in the window, or one frame time before it, as the cause', () => {
    // The window runs 0 to 260; a frame time (260) before it opens at -260.
    const spans = [quiet(0), frame(260, 260, { render: 4 })];
    const made = (at: number[]) => at.map((t) => ({ at: t }));
    const inWindow = longFrames(spans, [], [], 100, made([10, 11, 12]));
    expect(inWindow.rows[0]!.flags).toContain('render pipelines being made');
    expect(inWindow.rows[0]!.dominant).toBe('render pipelines being made');
    const before = longFrames(spans, [], [], 100, made([-200, -199, -198]));
    expect(before.rows[0]!.flags).toContain('render pipelines being made');
    const tooEarly = longFrames(spans, [], [], 100, made([-300, -299, -298]));
    expect(tooEarly.rows[0]!.flags).toEqual([]);
    const few = longFrames(spans, [], [], 100, made([10, 11]));
    expect(few.rows[0]!.flags).not.toContain('render pipelines being made');
  });

  it('keeps a bigger cause in front of the pipelines when one fills the frame', () => {
    const spans = [
      quiet(0),
      snapshot(20, { 'bld.lots': 150 }, { added: 1 }),
      frame(260, 260, { render: 4 }),
    ];
    const found = longFrames(spans, [], [], 100, [{ at: 5 }, { at: 6 }, { at: 7 }]);
    expect(found.rows[0]!.dominant).toBe('snapshot: lots');
  });
});

describe('slowFrames', () => {
  const rec = (spans: Span[], pipelines: { at: number; label: string }[] = []) => ({
    cost: { spans },
    gpu: { pipelines },
    sync: 0,
  });

  it('lists every frame over the limit with the stretches that ran in its interval, largest first', () => {
    const spans = [
      frame(0, 17, { render: 2 }),
      // A snapshot runs after the first frame began; the next frame's interval is stamped from vsync, so it reaches back over it.
      snapshot(30, { heightPatches: 70, yards: 40, small: 1 }),
      frame(200, 190, { render: 5, 'defer.trees': 3 }),
      frame(217, 17, {}),
    ];
    const rows = slowFrames(rec(spans));
    expect(rows).toHaveLength(1);
    expect(rows[0]!.dt).toBe(190);
    expect(rows[0]!.snapshots).toBe(1);
    expect(rows[0]!.laps.map(([name]) => name)).toEqual([
      'snap:heightPatches',
      'snap:yards',
      'frame:render',
    ]);
  });

  it('counts the frames over a given limit only, and drops stretches under the minimum', () => {
    const spans = [
      frame(0, 17, { render: 1 }),
      frame(100, 100, { render: 1 }),
      frame(200, 101, {}),
    ];
    expect(slowFrames(rec(spans), 100).map((r) => r.dt)).toEqual([101]);
    expect(slowFrames(rec(spans), 33)[0]!.laps).toEqual([]);
  });

  it('names the pipelines made while the frame was held up', () => {
    const spans = [frame(0, 17, {}), frame(260, 260, { render: 4 })];
    const rows = slowFrames(
      rec(spans, [
        { at: 10, label: 'renderPipeline_RoadMaterial_12' },
        { at: 11, label: 'renderPipeline_RoadMaterial_13' },
        { at: -500, label: 'renderPipeline_Old_1' },
      ]),
    );
    expect(rows[0]!.pipelines).toBe(2);
    expect(rows[0]!.pipelineLabels).toEqual(['RoadMaterial']);
  });
});

describe('profileTotals', () => {
  // main -> a -> b, main -> a -> c; b holds 30 ms, c 10 ms, a 5 ms of its own, main 5 ms, idle 20 ms.
  const profile = {
    nodes: [
      { id: 1, callFrame: { functionName: '(root)', url: '', lineNumber: 0 }, children: [2, 6] },
      {
        id: 2,
        callFrame: { functionName: 'main', url: 'x/main.ts', lineNumber: 3 },
        children: [3],
      },
      { id: 3, callFrame: { functionName: 'a', url: 'x/a.ts', lineNumber: 7 }, children: [4, 5] },
      { id: 4, callFrame: { functionName: 'b', url: 'x/b.ts', lineNumber: 1 } },
      { id: 5, callFrame: { functionName: 'c', url: 'x/c.ts', lineNumber: 2 } },
      { id: 6, callFrame: { functionName: '(idle)', url: '', lineNumber: 0 } },
    ],
    samples: [2, 3, 4, 5, 6],
    timeDeltas: [5000, 5000, 30000, 10000, 20000],
  };

  it('ranks functions by total and self time, idle excluded, a function once per stack', () => {
    const { total, self } = profileTotals(profile);
    expect(total.filter(([k]) => !k.startsWith('(root)'))).toEqual([
      ['main x/main.ts:3', 50],
      ['a x/a.ts:7', 45],
      ['b x/b.ts:1', 30],
      ['c x/c.ts:2', 10],
    ]);
    expect(self[0]).toEqual(['b x/b.ts:1', 30]);
    expect(total.some(([k]) => k.startsWith('(idle)'))).toBe(false);
  });

  it('keeps each function under its caller in the call tree and drops the small ones', () => {
    const tree = profileTree(profile, 'main', 6, 15);
    expect(tree).toEqual([
      ['main x/main.ts:3', 50, [['a x/a.ts:7', 45, [['b x/b.ts:1', 30, []]]]]],
    ]);
  });
});

describe('workerSummary', () => {
  it('reports rates over the window and which snapshots carried buildings', () => {
    const log: WorkerLog = {
      ticks: [
        { at: 0, ms: 2 },
        { at: 1, ms: 4 },
      ],
      pumps: [{ at: 0, ms: 3, ticks: 1 }],
      snaps: [
        {
          n: 1,
          at: 0,
          buildMs: 1,
          postMs: 2,
          bytes: 2048,
          transferred: 1024,
          fields: { stats: 1, buildings: 2 },
        },
        {
          n: 2,
          at: 1,
          buildMs: 3,
          postMs: 4,
          bytes: 4096,
          transferred: 1024,
          fields: { stats: 1 },
        },
      ],
    };
    const w = workerSummary(log, 2);
    expect(w.ticksPerSecond).toBe(1);
    expect(w.snapshotsPerSecond).toBe(1);
    expect(w.withBuildings).toBe(1);
    expect(w.kB.mean).toBe(3);
    expect(w.fieldShare.stats).toBe(1);
    expect(w.fieldShare.buildings).toBe(0.5);
  });
});

describe('gcFromTrace', () => {
  const events = [
    { name: 'simcost-sync', ph: 'R', ts: 5_000_000, pid: 1, tid: 7 },
    { name: 'MinorGC', ph: 'X', ts: 5_010_000, dur: 2000, pid: 1, tid: 7 },
    { name: 'MajorGC', ph: 'X', ts: 5_020_000, dur: 9000, pid: 1, tid: 7 },
    { name: 'MajorGC', ph: 'X', ts: 5_030_000, dur: 9000, pid: 1, tid: 8 },
  ];

  it('puts main-thread collections on the page clock and drops other threads', () => {
    const gc = gcFromTrace(events, 'simcost-sync', 1000);
    expect(gc).toHaveLength(2);
    expect(gc[0]).toMatchObject({ t0: 1010, ms: 2, major: false });
    expect(gc[1]).toMatchObject({ t0: 1020, ms: 9, major: true });
  });

  it('returns nothing when the sync mark is missing', () => {
    expect(gcFromTrace(events.slice(1), 'simcost-sync', 1000)).toEqual([]);
  });
});

describe('summariseProfile', () => {
  const node = (id: number, fn: string, children: number[] = []) => ({
    id,
    callFrame: { functionName: fn, url: 'http://x/src/a.ts', lineNumber: id },
    children,
  });
  const profile = {
    nodes: [
      node(1, '(root)', [2, 5]),
      node(2, 'onSnapshot', [3]),
      node(3, 'apply', [4]),
      node(4, 'build'),
      node(5, '(idle)'),
    ],
    samples: [4, 4, 3, 2, 5],
    timeDeltas: [1000, 1000, 1000, 1000, 6000],
  };

  it('ranks self time and totals only what runs under the snapshot handler', () => {
    const s = summariseProfile(profile);
    expect(s.topSelf[0]![0]).toContain('build');
    expect(s.topSelf[0]![1]).toBe(2);
    expect(s.underSnapshotMs).toBe(4);
    const under = summariseProfile(profile, 'onSnapshot');
    // The handler's own frame is the root of the walk, so only its callees are totalled.
    expect(under.topTotalUnderSnapshot.map(([k]) => k.split(' ')[0])).toEqual(['apply', 'build']);
    expect(under.topTotalUnderSnapshot[0]![1]).toBe(3);
    expect(under.idleMs).toBe(6);
  });
});
