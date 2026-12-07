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
/** Where the road begins, in metres; it rises at its angle to end in row 42's far side. */
const FROM = { x: 900, z: 1100 };
const END_Z = 850;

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

/** A ranch house on the street's south side from `from` to the zone's east edge, each placed alone so a refusal costs only itself. */
function placeHomes(rig: Rig, from: number): number {
  let placed = 0;
  for (let x = from; x < FIRST_COLUMN + COLUMNS; x++) {
    const ack = run(rig.h, rig.seq++, [
      { kind: 'placeBuilding', catalogId: 'res-normal-1', x, z: FIRST_ROW, rotation: 2 },
    ]);
    if (ack.ok) placed++;
  }
  rig.h.ticks(4);
  return placed;
}

function layAngled(rig: Rig, angle: number): boolean {
  const h = angle * DEG;
  const len = (FROM.z - END_Z) / Math.sin(h);
  return layRoad(rig, RoadTier.TwoLane, FROM, {
    x: FROM.x + len * Math.cos(h),
    z: FROM.z - len * Math.sin(h),
  });
}

function scene(
  order: 'road first' | 'homes first',
  angle: number,
): { roadOk: boolean; readings: YardReading[] } {
  const { rig } = layTown('grid', RoadTier.TwoLane);
  zoneBehindStreet(rig);
  let roadOk: boolean;
  if (order === 'road first') {
    roadOk = layAngled(rig, angle);
    placeHomes(rig, FIRST_COLUMN + 1);
  } else {
    placeHomes(rig, FIRST_COLUMN + 1);
    roadOk = layAngled(rig, angle);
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
    const { roadOk, readings } = scene(order, angle);
    expect(roadOk).toBe(true);
    expect(readings.length).toBeGreaterThan(10);
    expect(offenders(readings)).toEqual([]);
  });
});
