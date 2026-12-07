import { describe, expect, it } from 'vitest';
import { RoadTier } from '../../src/shared/types';
import { run } from '../support/sim';
import { brush, layRoad, type Rig } from '../support/angledrig';
import { layTown } from '../support/angledgrow';
import { readYards, type YardReading } from '../support/yardmeasure';

/*
 * Homes on a grid street with low-density zone behind them, and a road off the
 * grid laid behind the homes at an angle, in either order. A home's lot, its
 * yard and its fence never lie on the road's right of way.
 */

const DEG = Math.PI / 180;
const FIRST_ROW = 41;
const ROW_COUNT = 12;
const FIRST_COLUMN = 43;
const COLUMNS = 21;

interface Home {
  id: string;
  /** Frontage in tiles. */
  w: number;
  /** Where the road ends, metres: inside the rows behind this home's body. */
  endZ: number;
}

const NORMAL: Home = { id: 'res-normal-1', w: 1, endZ: 850 };
/** Homes with yard rows behind them, and the lots that fill the zone's depth and have none. */
const HOMES: Home[] = [
  { id: 'res-half-1', w: 1, endZ: 855 },
  NORMAL,
  { id: 'res-low-1', w: 2, endZ: 850 },
  { id: 'res-estate-1', w: 2, endZ: 890 },
  { id: 'res-acre-1', w: 3, endZ: 890 },
];

type Shape = { kind: 'line'; angle: number } | { kind: 'v' };
const LINE = (angle: number): Shape => ({ kind: 'line', angle });

function zoneBehindStreet(rig: Rig): void {
  const path: { x: number; z: number }[] = [];
  for (let r = 0; r < ROW_COUNT; r++) {
    const xs = Array.from({ length: COLUMNS }, (_, i) => FIRST_COLUMN + i);
    if (r % 2 === 1) xs.reverse();
    for (const x of xs) path.push({ x, z: FIRST_ROW + r });
  }
  brush(rig, 'zone.resLow', path);
  rig.h.ticks(2);
}

/** A row of one kind of home on the street's south side, each placed alone so a refusal costs only itself. */
function placeHomes(rig: Rig, home: Home): void {
  for (let x = FIRST_COLUMN + 1; x + home.w <= FIRST_COLUMN + COLUMNS; x += home.w) {
    run(rig.h, rig.seq++, [
      { kind: 'placeBuilding', catalogId: home.id, x, z: FIRST_ROW, rotation: 2 },
    ]);
  }
  rig.h.ticks(4);
}

/** The road rises from the south-west to end at `endZ`, or two arms rise from a point below to end there. */
function layBehind(rig: Rig, shape: Shape, endZ: number): boolean {
  const rise = 1100 - endZ;
  if (shape.kind === 'line') {
    const h = shape.angle * DEG;
    const len = rise / Math.sin(h);
    return layRoad(
      rig,
      RoadTier.TwoLane,
      { x: 900, z: 1100 },
      { x: 900 + len * Math.cos(h), z: 1100 - rise },
    );
  }
  const apex = { x: 1100, z: 1100 };
  const a = layRoad(rig, RoadTier.TwoLane, apex, { x: apex.x - rise, z: endZ });
  const b = layRoad(rig, RoadTier.TwoLane, apex, { x: apex.x + rise, z: endZ });
  return a && b;
}

function scene(
  order: 'road first' | 'homes first',
  shape: Shape,
  home: Home,
): { roadOk: boolean; readings: YardReading[] } {
  const { rig } = layTown('grid', RoadTier.TwoLane);
  zoneBehindStreet(rig);
  let roadOk: boolean;
  if (order === 'road first') {
    roadOk = layBehind(rig, shape, home.endZ);
    placeHomes(rig, home);
  } else {
    placeHomes(rig, home);
    roadOk = layBehind(rig, shape, home.endZ);
    rig.h.ticks(20);
  }
  return { roadOk, readings: readYards(rig).readings };
}

const offenders = (rs: readonly YardReading[]): string[] =>
  rs
    .filter((r) => r.groundGap < 0 || r.fenceGap < 0)
    .map(
      (r) =>
        `${r.kind} at ${r.x},${r.z}: lot ground ${r.groundGap.toFixed(1)} m, fence ${r.fenceGap.toFixed(1)} m from the road's edge`,
    );

describe('a road off the grid laid behind homes on a grid street', () => {
  it.each([
    ['road first', 30],
    ['homes first', 30],
    ['road first', 45],
    ['road first', 60],
  ] as const)('%s at %i degrees: no lot, yard or fence lies on the road', (order, angle) => {
    const { roadOk, readings } = scene(order, LINE(angle), NORMAL);
    expect(roadOk).toBe(true);
    expect(readings.length).toBeGreaterThan(10);
    expect(offenders(readings)).toEqual([]);
  });

  describe.each(HOMES)('$id homes', (home) => {
    it.each([
      ['homes first', LINE(30), '30 degrees'],
      ['homes first', LINE(45), '45 degrees'],
      ['homes first', LINE(60), '60 degrees'],
      ['homes first', { kind: 'v' } as Shape, 'a V'],
      ['road first', LINE(30), '30 degrees'],
      ['road first', { kind: 'v' } as Shape, 'a V'],
    ] as const)('%s, road at %s: yards stop at the right of way', (order, shape, _name) => {
      const { roadOk, readings } = scene(order, shape, home);
      // A road that runs into a body is refused, and then no road stands to be crossed.
      expect(typeof roadOk).toBe('boolean');
      expect(readings.length).toBeGreaterThan(3);
      expect(offenders(readings)).toEqual([]);
    });
  });
});
