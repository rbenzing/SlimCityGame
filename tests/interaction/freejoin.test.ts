import { describe, expect, it } from 'vitest';
import { MAP_SIZE } from '../../src/shared/constants';
import { RoadTier } from '../../src/shared/types';
import type { Command, CommandAck, TilePoint } from '../../src/shared/types';
import { presetProfileForTier, profileWidth } from '../../src/shared/roadprofile';
import { freeCellsOn, neighbours, roadCellsOf, segmentGeom } from '../../src/world/roadnet';
import { RUNS_INTO_FREE_ROAD, deriveRoadFootprint } from '../../src/world/freeroads';
import type { SegmentRequest } from '../../src/world/freeroads';
import { dragCommands, planFreeDrag, planGridDrag } from '../../src/world/freejoin';
import type { DragPlan, DragRoad } from '../../src/world/freejoin';
import { latestSaveGrid, run, sandboxed, type Harness } from '../support/sim';
import { guardRoadNetwork } from '../support/guard';

guardRoadNetwork();

/*
 * A player drags a road to meet or cross a road that lies off the grid. What
 * the player expects: any angle the road standards allow for a T or a crossing
 * fits itself to the other road and joins it; only too sharp an angle is
 * refused, with a message. Each test states that expectation.
 */

const DEG = Math.PI / 180;
const cm = (x: number, z: number): { x: number; z: number } => ({
  x: Math.round(x * 100),
  z: Math.round(z * 100),
});
const tileOf = (m: number): number => Math.floor(m / 20);
const HALF_M = profileWidth(presetProfileForTier(RoadTier.TwoLane)) / 2;

/** A long road a few degrees off the grid, 400 m east and 60 m south. */
const A0 = { x: 1000, z: 1000 };
const A1 = { x: 1400, z: 1060 };
const ANGLE_A = Math.atan2(A1.z - A0.z, A1.x - A0.x);
/** The middle of road A (a whole centimetre on its line). */
const MID = { x: 1200, z: 1030 };

/** The point `len` metres from `from` along the heading `ANGLE_A + turn`. */
const along = (
  from: { x: number; z: number },
  turn: number,
  len: number,
): { x: number; z: number } => ({
  x: from.x + len * Math.cos(ANGLE_A + turn),
  z: from.z + len * Math.sin(ANGLE_A + turn),
});

const roadA = (): Command => ({
  kind: 'buildSegment',
  tier: RoadTier.TwoLane,
  a: cm(A0.x, A0.z),
  b: cm(A1.x, A1.z),
});

function withRoadA(): Harness {
  const h = sandboxed();
  expect(run(h, 1, [roadA()]).ok).toBe(true);
  return h;
}

/**
 * What the road tool sends for a road dragged from `start` to the middle of
 * road A: the split of A there, then the segment.
 */
const tFromStart = (start: { x: number; z: number }): Command[] => [
  { kind: 'splitSegment', at: cm(MID.x, MID.z) },
  { kind: 'buildSegment', tier: RoadTier.TwoLane, a: cm(start.x, start.z), b: cm(MID.x, MID.z) },
];

/** Whether the saved network links a road cell on tile `p` to one on tile `q`, through junctions. */
function linked(h: Harness, p: { x: number; z: number }, q: { x: number; z: number }): boolean {
  const g = latestSaveGrid(h);
  const cells = roadCellsOf(g);
  const tile = (m: { x: number; z: number }): number => tileOf(m.z) * MAP_SIZE + tileOf(m.x);
  const n = MAP_SIZE * MAP_SIZE;
  const on = (m: { x: number; z: number }): number[] => [
    tile(m),
    n + tile(m),
    ...freeCellsOn(cells, tile(m)),
  ];
  const goal = new Set(on(q));
  const seen = new Set<number>(on(p));
  const queue = [...seen];
  while (queue.length > 0) {
    const id = queue.pop()!;
    if (goal.has(id)) return true;
    for (const n of neighbours(cells, id)) {
      if (!seen.has(n)) {
        seen.add(n);
        queue.push(n);
      }
    }
  }
  return false;
}

/** Saves the city and counts the free roads in it. */
function freeRoadCount(h: Harness): number {
  const net = latestSaveGrid(h).roads!;
  let n = 0;
  for (let s = 0; s < net.segSlots; s++) if (net.segLive[s] === 1) n++;
  return n;
}

const fromA = (h: Harness, seq: number, cmds: Command[]): CommandAck => {
  const ack = run(h, seq, cmds);
  h.sim.handleMessage({ type: 'requestSave' });
  return ack;
};

/** What the road tool asks for a road dragged from `a` to `b`, in centimetres. */
const ask = (a: { x: number; z: number }, b: { x: number; z: number }): SegmentRequest => ({
  tier: RoadTier.TwoLane,
  profileId: RoadTier.TwoLane,
  a: cm(a.x, a.z),
  b: cm(b.x, b.z),
  control: null,
  flow: 0,
});

const twoLane: DragRoad = {
  tier: RoadTier.TwoLane,
  profileId: RoadTier.TwoLane,
  flow: 0,
  profile: null,
};

/** The tool's plan for a drag against the city as saved, and the batch it would send. */
function toolPlan(
  h: Harness,
  req: SegmentRequest,
  roadSnap = true,
): { plan: DragPlan; commands: Command[] } {
  h.sim.handleMessage({ type: 'requestSave' });
  const g = latestSaveGrid(h);
  const plan = planFreeDrag(g, g.roads!, req, () => null, roadSnap);
  return { plan, commands: plan.ok ? dragCommands(plan.steps, twoLane) : [] };
}

/**
 * The drag as the road tool lays it: its plan, sent as one batch. A drag the
 * tool refuses sends nothing and answers with the refusal, as its cursor does.
 */
function dragAck(h: Harness, seq: number, req: SegmentRequest): CommandAck {
  const { plan, commands } = toolPlan(h, req);
  if (!plan.ok) return { seq, ok: false, cost: 0, inverse: [], reason: plan.reason };
  return fromA(h, seq, commands);
}

/** A grid street dragged over `tiles` as the road tool lays it: its plan, sent as one batch. */
function gridAck(h: Harness, seq: number, tiles: TilePoint[]): CommandAck {
  h.sim.handleMessage({ type: 'requestSave' });
  const g = latestSaveGrid(h);
  deriveRoadFootprint(g, g.roads!, () => null);
  const plan = planGridDrag(g, g.roads!, tiles, twoLane, () => null);
  if (!plan.ok) return { seq, ok: false, cost: 0, inverse: [], reason: plan.reason };
  return fromA(h, seq, dragCommands(plan.steps, twoLane));
}

describe('a road dragged to the middle of a road off the grid (the T)', () => {
  it('joins at 60 degrees: laid, and linked to both halves of the other road', () => {
    const h = withRoadA();
    const start = along(MID, 60 * DEG, 120);
    const ack = fromA(h, 2, tFromStart(start));
    expect(ack.ok, ack.reason).toBe(true);
    expect(linked(h, start, A0)).toBe(true);
    expect(linked(h, start, A1)).toBe(true);
  });

  it('joins at 90 degrees: laid, and linked to both halves of the other road', () => {
    const h = withRoadA();
    const start = along(MID, 90 * DEG, 120);
    const ack = fromA(h, 2, tFromStart(start));
    expect(ack.ok, ack.reason).toBe(true);
    expect(linked(h, start, A0)).toBe(true);
    expect(linked(h, start, A1)).toBe(true);
  });

  it('joins a street dragged straight down a column to road A, as a grid drag is sent', () => {
    const h = withRoadA();
    // Column 60 meets A at about (1210, 1031), on tile row 51: the street ends on A.
    const tiles = Array.from({ length: 7 }, (_, i) => ({ x: 60, z: 45 + i }));
    const ack = gridAck(h, 2, tiles);
    expect(ack.ok, ack.reason).toBe(true);
    expect(linked(h, A0, { x: 60 * 20 + 10, z: 45 * 20 + 10 })).toBe(true);
  });
});

describe('a road dragged across a road off the grid (the crossing)', () => {
  it('crosses at 90 degrees through the middle: one road laid, joined to all four arms', () => {
    const h = withRoadA();
    const from = along(MID, -90 * DEG, 120);
    const to = along(MID, 90 * DEG, 120);
    const ack = dragAck(h, 2, ask(from, to));
    expect(ack.ok, ack.reason).toBe(true);
    expect(linked(h, from, to)).toBe(true);
    expect(linked(h, from, A0)).toBe(true);
    expect(linked(h, to, A1)).toBe(true);
  });

  it('crosses at 60 degrees through the middle', () => {
    const h = withRoadA();
    const from = along(MID, -120 * DEG, 120);
    const to = along(MID, 60 * DEG, 120);
    const ack = dragAck(h, 2, ask(from, to));
    expect(ack.ok, ack.reason).toBe(true);
    expect(linked(h, from, A1)).toBe(true);
  });

  it('lets a street dragged down a whole column cross it, joined to it', () => {
    const h = withRoadA();
    const tiles = Array.from({ length: 16 }, (_, i) => ({ x: 60, z: 45 + i }));
    const ack = gridAck(h, 2, tiles);
    expect(ack.ok, ack.reason).toBe(true);
    expect(ack.reason).not.toBe(RUNS_INTO_FREE_ROAD);
  });
});

describe('a road dragged at too sharp an angle to a road off the grid', () => {
  it('is refused at 20 degrees, with a sentence naming the angle, and nothing is laid', () => {
    const h = withRoadA();
    const start = along(MID, 20 * DEG, 120);
    const ack = fromA(h, 2, tFromStart(start));
    expect(ack.ok).toBe(false);
    expect(ack.reason).toMatch(/angle/i);
    expect(freeRoadCount(h)).toBe(1);
  });
});

describe('a road whose end lands beside a road off the grid without joining it', () => {
  it('is laid with its end linked to the other road, or refused: never laid unjoined', () => {
    const h = withRoadA();
    // Square to A, ending 0.5 m past the two half widths: clear of A's
    // cross-section, so the world lays it, but off A's centre line, so the
    // end does not snap to A and nothing joins them.
    const start = along(MID, 90 * DEG, 120);
    const end = along(MID, 90 * DEG, 2 * HALF_M + 0.5);
    const ack = fromA(h, 2, [
      {
        kind: 'buildSegment',
        tier: RoadTier.TwoLane,
        a: cm(start.x, start.z),
        b: cm(end.x, end.z),
      },
    ]);
    const unjoined = ack.ok && !linked(h, start, A0);
    expect(unjoined, 'laid, but its end is not connected to the road it was dragged to').toBe(
      false,
    );
  });
});

describe('a road whose end rests against another road', () => {
  const start = along(MID, 90 * DEG, 120);
  const end = along(MID, 90 * DEG, 2 * HALF_M + 0.5);

  it('is carried along its own line to the other road and joined by a split, snapping on', () => {
    const h = withRoadA();
    const { plan, commands } = toolPlan(h, ask(start, end));
    expect(plan.ok).toBe(true);
    if (!plan.ok) return;
    const split = plan.steps.find((s) => s.kind === 'split');
    expect(split, 'the other road is split where the end is carried to').toBeDefined();
    // The carried end lies on road A's centre line, a few cm from where the
    // square line meets it.
    const at = (split as { at: { x: number; z: number } }).at;
    const lineZ = A0.z + ((at.x / 100 - A0.x) * (A1.z - A0.z)) / (A1.x - A0.x);
    expect(Math.abs(at.z / 100 - lineZ)).toBeLessThan(0.05);
    const ack = fromA(h, 2, commands);
    expect(ack.ok, ack.reason).toBe(true);
    expect(linked(h, start, A0)).toBe(true);
    expect(linked(h, start, A1)).toBe(true);
  });

  it('is refused with snapping off, and nothing is sent', () => {
    const h = withRoadA();
    const { plan } = toolPlan(h, ask(start, end), false);
    expect(plan).toEqual({ ok: false, reason: 'Too close to another road' });
  });

  it('is refused by the world when sent as it is', () => {
    const h = withRoadA();
    const ack = fromA(h, 2, [
      {
        kind: 'buildSegment',
        tier: RoadTier.TwoLane,
        a: cm(start.x, start.z),
        b: cm(end.x, end.z),
      },
    ]);
    expect(ack.ok).toBe(false);
    expect(ack.reason).toBe('Too close to another road');
    expect(freeRoadCount(h)).toBe(1);
  });
});

/** Every free road in the saved city, by its ends, control and tier, in a fixed order. */
function freeRoadsOf(h: Harness): string[] {
  h.sim.handleMessage({ type: 'requestSave' });
  const net = latestSaveGrid(h).roads!;
  const out: string[] = [];
  for (let s = 0; s < net.segSlots; s++) {
    if (net.segLive[s] !== 1) continue;
    const g = segmentGeom(net, s);
    out.push(
      [g.a.x, g.a.z, g.b.x, g.b.z, g.control?.x ?? '-', g.control?.z ?? '-', net.segTier[s]].join(),
    );
  }
  return out.sort();
}

const segmentCount = (plan: DragPlan): number =>
  plan.ok ? plan.steps.filter((s) => s.kind === 'segment').length : 0;

describe('a road dragged across free roads is laid as pieces through a node on each', () => {
  const from = along(MID, -90 * DEG, 120);
  const to = along(MID, 90 * DEG, 120);

  it('is one undo step that gives both roads back as they were', () => {
    const h = withRoadA();
    const before = freeRoadsOf(h);
    const ack = dragAck(h, 2, ask(from, to));
    expect(ack.ok, ack.reason).toBe(true);
    expect(freeRoadsOf(h)).toHaveLength(before.length + 3);
    const undone = run(h, 3, ack.inverse);
    expect(undone.ok, undone.reason).toBe(true);
    expect(freeRoadsOf(h)).toEqual(before);
  });

  it('costs the sum of its pieces, each priced alone', () => {
    const h = withRoadA();
    const { plan, commands } = toolPlan(h, ask(from, to));
    expect(segmentCount(plan)).toBe(2);
    const whole = run(h, 2, commands);
    const alone = withRoadA();
    const sum = commands.reduce((cost, c, i) => cost + run(alone, 10 + i, [c]).cost, 0);
    expect(whole.cost).toBeGreaterThan(0);
    expect(whole.cost).toBe(sum);
  });

  it('crosses two roads: split on each, three pieces, joined to every arm', () => {
    const h = withRoadA();
    const b0 = { x: A0.x, z: A0.z + 100 };
    const b1 = { x: A1.x, z: A1.z + 100 };
    run(h, 1, [
      { kind: 'buildSegment', tier: RoadTier.TwoLane, a: cm(b0.x, b0.z), b: cm(b1.x, b1.z) },
    ]);
    const farTo = along(MID, 90 * DEG, 220);
    const { plan } = toolPlan(h, ask(from, farTo));
    expect(segmentCount(plan)).toBe(3);
    const ack = dragAck(h, 2, ask(from, farTo));
    expect(ack.ok, ack.reason).toBe(true);
    expect(linked(h, from, farTo)).toBe(true);
    expect(linked(h, from, A0)).toBe(true);
    expect(linked(h, from, b1)).toBe(true);
    expect(linked(h, farTo, b0)).toBe(true);
    expect(freeRoadCount(h)).toBe(7);
  });

  it('crosses a curved road, splitting it by its curve', () => {
    const h = sandboxed();
    const curve: Command = {
      kind: 'buildSegment',
      tier: RoadTier.TwoLane,
      a: cm(1000, 1000),
      b: cm(1400, 1000),
      control: cm(1200, 1100),
    };
    expect(run(h, 1, [curve]).ok).toBe(true);
    const ack = dragAck(h, 2, ask({ x: 1200, z: 950 }, { x: 1200, z: 1150 }));
    expect(ack.ok, ack.reason).toBe(true);
    expect(linked(h, { x: 1200, z: 950 }, { x: 1000, z: 1000 })).toBe(true);
    expect(linked(h, { x: 1200, z: 1150 }, { x: 1400, z: 1000 })).toBe(true);
  });
});

describe('a grid drag that meets a road off the grid', () => {
  const column = (from: number, to: number): TilePoint[] =>
    Array.from({ length: to - from + 1 }, (_, i) => ({ x: 60, z: from + i }));
  const centreOf = (t: TilePoint): { x: number; z: number } => ({
    x: t.x * 20 + 10,
    z: t.z * 20 + 10,
  });

  it('stops short, crosses on a straight piece, and is connected on both sides', () => {
    const h = withRoadA();
    const ack = gridAck(h, 2, column(45, 60));
    expect(ack.ok, ack.reason).toBe(true);
    const north = centreOf({ x: 60, z: 45 });
    const south = centreOf({ x: 60, z: 60 });
    expect(linked(h, north, south)).toBe(true);
    expect(linked(h, north, A0)).toBe(true);
    expect(linked(h, south, A1)).toBe(true);
  });

  it('leaves the tile on the road unlaid, and lays the one at least 10 m short and past it', () => {
    const h = withRoadA();
    expect(gridAck(h, 2, column(45, 60)).ok).toBe(true);
    const g = latestSaveGrid(h);
    expect(g.roadTier[51 * MAP_SIZE + 60]).toBe(RoadTier.None);
    expect(g.roadTier[50 * MAP_SIZE + 60]).not.toBe(RoadTier.None);
    expect(g.roadTier[52 * MAP_SIZE + 60]).not.toBe(RoadTier.None);
  });

  it('is one undo step that gives the road and the ground back as they were', () => {
    const h = withRoadA();
    const before = freeRoadsOf(h);
    const ack = gridAck(h, 2, column(45, 60));
    expect(ack.ok, ack.reason).toBe(true);
    expect(run(h, 3, ack.inverse).ok).toBe(true);
    expect(freeRoadsOf(h)).toEqual(before);
    expect(linked(h, centreOf({ x: 60, z: 45 }), centreOf({ x: 60, z: 60 }))).toBe(false);
  });

  it('is still refused by the world when a lone buildRoad is sent into the road', () => {
    const h = withRoadA();
    const ack = fromA(h, 2, [{ kind: 'buildRoad', tier: RoadTier.TwoLane, tiles: column(45, 60) }]);
    expect(ack.ok).toBe(false);
    expect(ack.reason).toBe(RUNS_INTO_FREE_ROAD);
  });

  it('is refused at 25 degrees, with the angle sentence, and nothing is laid', () => {
    const h = sandboxed();
    // A road 25 degrees off the column the drag runs down.
    const a = { x: 1100, z: 1000 };
    const b = { x: 1100 + 400 * Math.sin(25 * DEG), z: 1000 + 400 * Math.cos(25 * DEG) };
    expect(
      run(h, 1, [
        { kind: 'buildSegment', tier: RoadTier.TwoLane, a: cm(a.x, a.z), b: cm(b.x, b.z) },
      ]).ok,
    ).toBe(true);
    const ack = gridAck(
      h,
      2,
      column(40, 70).map((t) => ({ x: 55, z: t.z })),
    );
    expect(ack.ok).toBe(false);
    expect(ack.reason).toMatch(/angle/i);
    expect(freeRoadCount(h)).toBe(1);
  });
});

describe('the world stays strict about what a raw command sends', () => {
  it('refuses a lone buildSegment across a free road with no node there', () => {
    const h = withRoadA();
    const from = along(MID, -90 * DEG, 120);
    const to = along(MID, 90 * DEG, 120);
    const ack = fromA(h, 2, [
      { kind: 'buildSegment', tier: RoadTier.TwoLane, a: cm(from.x, from.z), b: cm(to.x, to.z) },
    ]);
    expect(ack.ok).toBe(false);
    expect(ack.reason).toMatch(/Too close to another road|crosses another road/);
    expect(freeRoadCount(h)).toBe(1);
  });
});

describe('a road dragged across a street on the grid', () => {
  const row = (z: number): TilePoint[] => Array.from({ length: 41 }, (_, i) => ({ x: 40 + i, z }));
  const withStreet = (): Harness => {
    const h = sandboxed();
    expect(run(h, 1, [{ kind: 'buildRoad', tier: RoadTier.TwoLane, tiles: row(50) }]).ok).toBe(
      true,
    );
    return h;
  };
  /** The street is the row of tile centres at z = 1010 m. */
  const from = { x: 820, z: 880 };
  const to = { x: 900, z: 1140 };

  it('is laid as two pieces that meet at the centre of the tile nearest the crossing', () => {
    const h = withStreet();
    const { plan } = toolPlan(h, ask(from, to));
    expect(plan.ok).toBe(true);
    if (!plan.ok) return;
    const pieces = plan.steps.filter((s) => s.kind === 'segment');
    expect(pieces).toHaveLength(2);
    const joint = (pieces[0] as { b: { x: number; z: number } }).b;
    expect(joint.z).toBe(101000);
    expect(joint.x % 2000).toBe(1000);
    // The kink: the node is at most half a tile from where the drawn line crosses the street.
    const crossingX = from.x + ((1010 - from.z) / (to.z - from.z)) * (to.x - from.x);
    expect(Math.abs(joint.x / 100 - crossingX)).toBeLessThanOrEqual(10);
  });

  it('is joined to the street at that tile and laid in one undo step', () => {
    const h = withStreet();
    const before = freeRoadsOf(h);
    const ack = dragAck(h, 2, ask(from, to));
    expect(ack.ok, ack.reason).toBe(true);
    expect(linked(h, from, to)).toBe(true);
    expect(linked(h, from, { x: 40 * 20 + 10, z: 1010 })).toBe(true);
    expect(linked(h, to, { x: 80 * 20 + 10, z: 1010 })).toBe(true);
    expect(run(h, 3, ack.inverse).ok).toBe(true);
    expect(freeRoadsOf(h)).toEqual(before);
  });

  it('is refused at 25 degrees to the street, with the angle sentence', () => {
    const h = withStreet();
    const a = { x: 1000 - 75 * Math.cos(25 * DEG), z: 1010 - 75 * Math.sin(25 * DEG) };
    const b = { x: 1000 + 75 * Math.cos(25 * DEG), z: 1010 + 75 * Math.sin(25 * DEG) };
    const ack = dragAck(h, 2, ask(a, b));
    expect(ack.ok).toBe(false);
    expect(ack.reason).toMatch(/angle/i);
  });
});

describe('the angle and the arms a free join allows', () => {
  const T = (deg: number): { x: number; z: number } => along(MID, deg * DEG, 120);

  it.each([35, 60, 90, 145])('joins a T dragged in at %i degrees', (deg) => {
    const h = withRoadA();
    const ack = dragAck(h, 2, ask(T(deg), MID));
    expect(ack.ok, ack.reason).toBe(true);
    expect(linked(h, T(deg), A0)).toBe(true);
    expect(linked(h, T(deg), A1)).toBe(true);
  });

  it('refuses a T at 25 degrees with the angle sentence, and nothing is laid', () => {
    const h = withRoadA();
    const ack = dragAck(h, 2, ask(T(25), MID));
    expect(ack.ok).toBe(false);
    expect(ack.reason).toMatch(/angle/i);
    expect(freeRoadCount(h)).toBe(1);
  });

  it('crosses at 35 degrees, and refuses a crossing at 25 degrees', () => {
    const wide = withRoadA();
    const across = (deg: number): CommandAck =>
      dragAck(wide, 2, ask(along(MID, (deg + 180) * DEG, 120), along(MID, deg * DEG, 120)));
    const ok = across(35);
    expect(ok.ok, ok.reason).toBe(true);
    const sharp = withRoadA();
    const ack = dragAck(sharp, 2, ask(along(MID, 205 * DEG, 120), along(MID, 25 * DEG, 120)));
    expect(ack.ok).toBe(false);
    expect(ack.reason).toMatch(/angle/i);
    expect(freeRoadCount(sharp)).toBe(1);
  });

  it('refuses a join that would make a seventh arm', () => {
    const h = withRoadA();
    for (const [i, deg] of [60, 120, 240, 300].entries()) {
      const ack = dragAck(h, 2 + i, ask(T(deg), MID));
      expect(ack.ok, `arm at ${deg}: ${ack.reason}`).toBe(true);
    }
    const seventh = dragAck(h, 10, ask(T(90), MID));
    expect(seventh.ok).toBe(false);
    expect(seventh.reason).toMatch(/At most 6/);
    expect(freeRoadCount(h)).toBe(6);
  });
});

describe('the tool’s verdict is the world’s', () => {
  /** A drag the tool plans clean is taken by the world; one it refuses lays nothing. */
  const cases: [string, () => Harness, { x: number; z: number }, { x: number; z: number }][] = [
    ['a T', withRoadA, along(MID, 70 * DEG, 120), MID],
    ['a crossing', withRoadA, along(MID, -80 * DEG, 120), along(MID, 100 * DEG, 120)],
    ['a sharp T', withRoadA, along(MID, 20 * DEG, 120), MID],
    ['a sharp crossing', withRoadA, along(MID, 200 * DEG, 120), along(MID, 20 * DEG, 120)],
    ['an end beside the road', withRoadA, along(MID, 90 * DEG, 120), along(MID, 90 * DEG, 14.5)],
  ];
  it.each(cases)('%s', (_name, setup, a, b) => {
    const h = setup();
    const roads = freeRoadsOf(h);
    const { plan, commands } = toolPlan(h, ask(a, b));
    const ack = run(h, 2, commands);
    if (plan.ok) {
      expect(ack.ok, ack.reason).toBe(true);
      expect(ack.cost).toBeGreaterThan(0);
    } else {
      expect(freeRoadsOf(h)).toEqual(roads);
      expect(plan.reason.length).toBeGreaterThan(0);
    }
  });
});

describe('a grid drag that starts on a road off the grid', () => {
  const column = (x: number, from: number, to: number): TilePoint[] =>
    Array.from({ length: to - from + 1 }, (_, i) => ({ x, z: from + i }));
  const centreOf = (t: TilePoint): { x: number; z: number } => ({
    x: t.x * 20 + 10,
    z: t.z * 20 + 10,
  });
  /** Column 60 meets road A at about (1210, 1031), on tile row 51. */
  const fromA51 = column(60, 51, 58);

  it('joins as a drag that ends there does: connected to both halves of the road', () => {
    const h = withRoadA();
    const ack = gridAck(h, 2, fromA51);
    expect(ack.ok, ack.reason).toBe(true);
    const out = centreOf({ x: 60, z: 58 });
    expect(linked(h, out, A0)).toBe(true);
    expect(linked(h, out, A1)).toBe(true);
  });

  it('is one undo step and costs the sum of its pieces and runs', () => {
    const h = withRoadA();
    const before = freeRoadsOf(h);
    const { commands } = (() => {
      h.sim.handleMessage({ type: 'requestSave' });
      const g = latestSaveGrid(h);
      deriveRoadFootprint(g, g.roads!, () => null);
      const plan = planGridDrag(g, g.roads!, fromA51, twoLane, () => null);
      return { commands: plan.ok ? dragCommands(plan.steps, twoLane) : [] };
    })();
    expect(commands.length).toBeGreaterThan(0);
    const whole = run(h, 2, commands);
    expect(whole.ok, whole.reason).toBe(true);
    const alone = withRoadA();
    const sum = commands.reduce((cost, c, i) => cost + run(alone, 10 + i, [c]).cost, 0);
    expect(whole.cost).toBe(sum);
    expect(run(h, 3, whole.inverse).ok).toBe(true);
    expect(freeRoadsOf(h)).toEqual(before);
  });

  it('joins a drag that starts on one road and ends on another, to both', () => {
    const h = withRoadA();
    const b0 = { x: A0.x, z: A0.z + 100 };
    const b1 = { x: A1.x, z: A1.z + 100 };
    run(h, 1, [
      { kind: 'buildSegment', tier: RoadTier.TwoLane, a: cm(b0.x, b0.z), b: cm(b1.x, b1.z) },
    ]);
    const ack = gridAck(h, 2, column(60, 51, 56));
    expect(ack.ok, ack.reason).toBe(true);
    expect(linked(h, A0, b1)).toBe(true);
    expect(linked(h, A1, b0)).toBe(true);
  });

  it('is refused at 25 degrees to the road, with the angle sentence', () => {
    const h = sandboxed();
    const a = { x: 1100, z: 1000 };
    const b = { x: 1100 + 400 * Math.sin(25 * DEG), z: 1000 + 400 * Math.cos(25 * DEG) };
    run(h, 1, [{ kind: 'buildSegment', tier: RoadTier.TwoLane, a: cm(a.x, a.z), b: cm(b.x, b.z) }]);
    const ack = gridAck(h, 2, column(55, 51, 60));
    expect(ack.ok).toBe(false);
    expect(ack.reason).toMatch(/angle/i);
    expect(freeRoadCount(h)).toBe(1);
  });
});

describe('a drag through an existing node of a free road, within the 4 m node snap', () => {
  /** Road A with a T at its middle: a node of three arms at MID. */
  const withT = (): Harness => {
    const h = withRoadA();
    expect(dragAck(h, 2, ask(along(MID, 90 * DEG, 120), MID)).ok).toBe(true);
    return h;
  };
  /** A line at `deg` to A, `off` metres to one side of MID, 120 m each way. */
  const through = (
    deg: number,
    off = 3,
  ): { from: { x: number; z: number }; to: { x: number; z: number } } => {
    const side = { x: -Math.sin(ANGLE_A) * off, z: Math.cos(ANGLE_A) * off };
    const shift = (p: { x: number; z: number }): { x: number; z: number } => ({
      x: p.x + side.x,
      z: p.z + side.z,
    });
    return {
      from: shift(along(MID, (deg + 180) * DEG, 120)),
      to: shift(along(MID, deg * DEG, 120)),
    };
  };

  it('makes a four-way of a T with no split: pieces end and start at the node, joined on every arm', () => {
    const h = withT();
    const { from, to } = through(55);
    const { plan } = toolPlan(h, ask(from, to));
    expect(plan.ok).toBe(true);
    if (!plan.ok) return;
    expect(plan.steps.filter((s) => s.kind === 'split')).toHaveLength(0);
    const pieces = plan.steps.filter((s) => s.kind === 'segment');
    expect(pieces).toHaveLength(2);
    expect((pieces[0] as { b: unknown }).b).toEqual(cm(MID.x, MID.z));
    expect(dragAck(h, 3, ask(from, to)).ok).toBe(true);
    const arm = along(MID, 90 * DEG, 120);
    for (const p of [A0, A1, arm]) {
      expect(linked(h, from, p)).toBe(true);
      expect(linked(h, to, p)).toBe(true);
    }
  });

  it('is one undo step, costs the sum of its pieces, and the world takes what the tool plans', () => {
    const h = withT();
    const before = freeRoadsOf(h);
    const { from, to } = through(55);
    const { plan, commands } = toolPlan(h, ask(from, to));
    expect(plan.ok).toBe(true);
    const whole = run(h, 3, commands);
    expect(whole.ok, whole.reason).toBe(true);
    const alone = withT();
    const sum = commands.reduce((cost, c, i) => cost + run(alone, 10 + i, [c]).cost, 0);
    expect(whole.cost).toBe(sum);
    expect(run(h, 4, whole.inverse).ok).toBe(true);
    expect(freeRoadsOf(h)).toEqual(before);
  });

  it('is refused at 25 degrees to a road at the node, with the angle sentence', () => {
    const h = withT();
    const { from, to } = through(25, 1);
    const ack = dragAck(h, 3, ask(from, to));
    expect(ack.ok).toBe(false);
    expect(ack.reason).toMatch(/angle/i);
  });

  it('is refused where it would make more than six arms', () => {
    const h = withRoadA();
    for (const [i, deg] of [60, 120, 240, 300].entries()) {
      expect(dragAck(h, 2 + i, ask(along(MID, deg * DEG, 120), MID)).ok).toBe(true);
    }
    const { from, to } = through(90, 1);
    const ack = dragAck(h, 10, ask(from, to));
    expect(ack.ok).toBe(false);
    expect(ack.reason).toMatch(/At most 6/);
  });

  it('passes through the end of a road, joining it there', () => {
    const h = withRoadA();
    const from = along(A1, -90 * DEG, 120);
    const to = along(A1, 90 * DEG, 120);
    const ack = dragAck(h, 2, ask(from, to));
    expect(ack.ok, ack.reason).toBe(true);
    expect(linked(h, from, to)).toBe(true);
    expect(linked(h, from, A0)).toBe(true);
  });

  it('is laid by a grid drag whose line may kink by up to 4 m to reach the node', () => {
    const h = sandboxed();
    // A road ending at (1211, 1030), 1 m off the centre line of column 60.
    expect(
      run(h, 1, [
        { kind: 'buildSegment', tier: RoadTier.TwoLane, a: cm(1000, 1050), b: cm(1211, 1030) },
      ]).ok,
    ).toBe(true);
    const tiles = Array.from({ length: 14 }, (_, i) => ({ x: 60, z: 45 + i }));
    const ack = gridAck(h, 2, tiles);
    expect(ack.ok, ack.reason).toBe(true);
    const north = { x: 1210, z: 45 * 20 + 10 };
    const south = { x: 1210, z: 58 * 20 + 10 };
    expect(linked(h, north, south)).toBe(true);
    expect(linked(h, north, { x: 1000, z: 1050 })).toBe(true);
  });
});
