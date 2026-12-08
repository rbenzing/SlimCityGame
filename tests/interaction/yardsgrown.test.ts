import { describe, expect, it } from 'vitest';
import { RoadTier } from '../../src/shared/types';
import { MAP_SIZE } from '../../src/shared/constants';
import { GROWTH_TIMEOUT_MS, flatMap } from '../support/sim';
import { brush, layRoad, type Rig } from '../support/angledrig';
import { layTown } from '../support/angledgrow';
import { readYards, type YardReading } from '../support/yardmeasure';

/*
 * Homes grown on low-density zone along a grid street, on land worth a double
 * lot or an acre lot, with a road off the grid laid behind them afterwards. A
 * grown home's lot, yard and fence never lie on the road's right of way.
 */

const DEG = Math.PI / 180;
const FIRST_ROW = 41;
const ROW_COUNT = 12;
const FIRST_COLUMN = 43;
const COLUMNS = 21;
const GROWTH_PASSES = 20;
/** Ticks the land value takes to settle before the zone is painted. */
const RIPEN_TICKS = 600;

function zone(rig: Rig): void {
  const path: { x: number; z: number }[] = [];
  for (let r = 0; r < ROW_COUNT; r++) {
    const xs = Array.from({ length: COLUMNS }, (_, i) => FIRST_COLUMN + i);
    if (r % 2 === 1) xs.reverse();
    for (const x of xs) path.push({ x, z: FIRST_ROW + r });
  }
  brush(rig, 'zone.resLow', path);
  rig.h.ticks(2);
}

/** A road rises at `angle` from the south-west to end at `endZ` metres, inside the rows behind the homes. */
function layBehind(rig: Rig, angle: number, endZ: number): boolean {
  const rise = 1100 - endZ;
  const h = angle * DEG;
  return layRoad(
    rig,
    RoadTier.TwoLane,
    { x: 900, z: 1100 },
    { x: 900 + (rise / Math.sin(h)) * Math.cos(h), z: endZ },
  );
}

/** Trees raise the land value, so the homes are platted at the lot size the trees' density earns. */
function grownBehindRoad(trees: number, angle: number, endZ: number): YardReading[] {
  const map = flatMap();
  map.trees.fill(trees);
  for (let x = 28; x < 40; x++) map.trees[40 * MAP_SIZE + x] = 0;
  const { rig } = layTown('grid', RoadTier.TwoLane, map);
  rig.h.ticks(RIPEN_TICKS);
  zone(rig);
  for (let i = 0; i < GROWTH_PASSES; i++) rig.h.ticks(100);
  expect(layBehind(rig, angle, endZ)).toBe(true);
  rig.h.ticks(20);
  return readYards(rig).readings;
}

describe('a road off the grid laid behind grown homes', () => {
  it.each([
    ['double lots', 64, 'res-low-2'],
    ['acre lots', 128, 'res-acre-2'],
  ] as const)(
    '%s: no lot, yard or fence lies on the road',
    (_name, trees, kind) => {
      const readings = grownBehindRoad(trees, 30, 890);
      expect(readings.filter((r) => r.kind === kind).length).toBeGreaterThan(3);
      const offenders = readings.filter((r) => r.groundGap < 0 || r.fenceGap < 0 || r.bodyGap < 0);
      expect(offenders.map((r) => `${r.kind} at ${r.x},${r.z}`)).toEqual([]);
    },
    GROWTH_TIMEOUT_MS,
  );

  it(
    'double lots: a road ending in the yard rows leaves their ground clear of the right of way',
    () => {
      const readings = grownBehindRoad(64, 30, 850);
      const doubles = readings.filter((r) => r.kind === 'res-low-2');
      expect(doubles.length).toBeGreaterThan(3);
      expect(doubles.some((r) => r.yardRows > 0)).toBe(true);
      for (const r of doubles) {
        expect(r.groundGap).toBeGreaterThanOrEqual(0);
        expect(r.fenceGap).toBeGreaterThanOrEqual(0);
      }
    },
    GROWTH_TIMEOUT_MS,
  );
});
