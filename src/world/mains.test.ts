import { describe, expect, it } from 'vitest';
import { MAP_SIZE, TILE_METERS } from '../shared/constants';
import { MAIN_PAIR_OFFSET_M } from '../shared/mainlines';
import { RoadTier } from '../shared/types';
import { freeMainRuns, mainPairNear, offsetPolyline, waterMainOnTile } from './mains';
import { addNode, addSegment, buildRoadCells, createRoadNetwork } from './roadnet';

const cm = (metres: number): number => Math.round(metres * 100);

interface P {
  x: number;
  z: number;
}

/** A network of one road off the grid of `tier` from `a` to `b` (metres), bent through `control` when given. */
function lay(tier: RoadTier, a: P, b: P, control?: P) {
  const net = createRoadNetwork();
  const facts = { tier, profile: tier, flow: 0 };
  const na = addNode(net, { ...facts, x: cm(a.x), z: cm(a.z), height: 0 });
  const nb = addNode(net, { ...facts, x: cm(b.x), z: cm(b.z), height: 0 });
  addSegment(net, {
    ...facts,
    a: na,
    b: nb,
    h0: 0,
    h1: 0,
    control: control ? { x: cm(control.x), z: cm(control.z) } : null,
  });
  return buildRoadCells(net, MAP_SIZE);
}

/** How far a point lies from the line through a and b. */
const offLine = (p: P, a: P, b: P): number =>
  Math.abs((b.x - a.x) * (a.z - p.z) - (a.x - p.x) * (b.z - a.z)) /
  Math.hypot(b.x - a.x, b.z - a.z);

const A = { x: 1010, z: 1010 };
const B = { x: 1190, z: 1090 };

describe('the mains under a road off the grid', () => {
  it('run along a straight road at its own angle, a water main and a sewer a pair apart', () => {
    const runs = freeMainRuns(lay(RoadTier.TwoLane, A, B));
    expect(runs.map((r) => r.flow).sort()).toEqual(['sewer', 'water']);
    for (const run of runs) {
      for (const p of run.points) {
        expect(offLine(p, A, B)).toBeCloseTo(MAIN_PAIR_OFFSET_M, 3);
      }
      // End to end: the run covers the road's length, not a tile or two of it.
      const xs = run.points.map((p) => p.x);
      expect(Math.max(...xs) - Math.min(...xs)).toBeGreaterThan(0.9 * (B.x - A.x));
    }
    // The two lines lie on opposite sides of the centre line.
    const side = (flow: string): number => {
      const p = runs.find((r) => r.flow === flow)!.points[3]!;
      return Math.sign((B.x - A.x) * (p.z - A.z) - (B.z - A.z) * (p.x - A.x));
    };
    expect(side('water')).toBe(-side('sewer'));
  });

  it('follow a curve through its arc rather than the tiles it crosses', () => {
    const control = { x: 1190, z: 1010 };
    const runs = freeMainRuns(lay(RoadTier.TwoLane, A, B, control));
    expect(runs).toHaveLength(2);
    // The arc: a quadratic Bezier, sampled finely.
    const arc: P[] = Array.from({ length: 400 }, (_, i) => {
      const t = i / 399;
      const u = 1 - t;
      return {
        x: u * u * A.x + 2 * u * t * control.x + t * t * B.x,
        z: u * u * A.z + 2 * u * t * control.z + t * t * B.z,
      };
    });
    for (const run of runs) {
      expect(run.points.length).toBeGreaterThan(10);
      for (const p of run.points) {
        const nearest = Math.min(...arc.map((q) => Math.hypot(p.x - q.x, p.z - q.z)));
        expect(nearest).toBeGreaterThan(MAIN_PAIR_OFFSET_M - 0.2);
        expect(nearest).toBeLessThan(MAIN_PAIR_OFFSET_M + 0.15);
      }
      // It bows well away from the chord, so it is no straight line through tile centres.
      expect(Math.max(...run.points.map((p) => offLine(p, A, B)))).toBeGreaterThan(20);
    }
  });

  it('are laid for no road whose tier carries no water: dirt, motorway, ramp', () => {
    for (const tier of [RoadTier.Gravel, RoadTier.Highway, RoadTier.Ramp]) {
      expect(freeMainRuns(lay(tier, A, B))).toEqual([]);
    }
  });

  it('answer the question a tile asks the way the sim does: a street off the grid carries a main, a dirt road or motorway none', () => {
    const noGrid = new Uint8Array(MAP_SIZE * MAP_SIZE);
    const tileOf = (m: number): number => Math.floor(m / TILE_METERS);
    const onRoad = { x: tileOf((A.x + B.x) / 2), z: tileOf((A.z + B.z) / 2) };
    const street = lay(RoadTier.TwoLane, A, B);
    expect(waterMainOnTile(noGrid, MAP_SIZE, street, onRoad.x, onRoad.z)).toBe(true);
    expect(waterMainOnTile(noGrid, MAP_SIZE, street, onRoad.x, onRoad.z + 9)).toBe(false);
    for (const tier of [RoadTier.Gravel, RoadTier.Highway, RoadTier.Ramp]) {
      expect(waterMainOnTile(noGrid, MAP_SIZE, lay(tier, A, B), onRoad.x, onRoad.z)).toBe(false);
    }
    // A street tile on the grid, and a motorway tile on it.
    const grid = new Uint8Array(MAP_SIZE * MAP_SIZE);
    grid[5 * MAP_SIZE + 5] = RoadTier.TwoLane;
    grid[5 * MAP_SIZE + 6] = RoadTier.Highway;
    expect(waterMainOnTile(grid, MAP_SIZE, null, 5, 5)).toBe(true);
    expect(waterMainOnTile(grid, MAP_SIZE, null, 6, 5)).toBe(false);
    expect(waterMainOnTile(grid, MAP_SIZE, null, -1, 5)).toBe(false);
  });
});

describe('offsetPolyline', () => {
  it('keeps one offset round a right-angle bend, the corner mitred', () => {
    const line = offsetPolyline(
      [
        { x: 0, z: 0 },
        { x: 10, z: 0 },
        { x: 10, z: 10 },
      ],
      1,
    );
    expect(line[0]).toEqual({ x: 0, z: 1 });
    expect(line[1]!.x).toBeCloseTo(9, 9);
    expect(line[1]!.z).toBeCloseTo(1, 9);
    expect(line[2]!.x).toBeCloseTo(9, 9);
    expect(line[2]!.z).toBeCloseTo(10, 9);
  });
});

describe('mainPairNear', () => {
  it('is the middle between the nearest water line and sewer, and nothing where there is no run', () => {
    const runs = freeMainRuns(lay(RoadTier.TwoLane, A, B));
    const mid = { x: (A.x + B.x) / 2, z: (A.z + B.z) / 2 };
    const pair = mainPairNear(runs, mid)!;
    expect(offLine(pair, A, B)).toBeLessThan(0.15);
    expect(mainPairNear([], mid)).toBeUndefined();
  });
});
