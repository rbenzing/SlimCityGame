import { describe, expect, it } from 'vitest';
import { RoadTier, ZoneType, INACTIVE_VEHICLE_X, VEHICLE_STRIDE } from '../../src/shared/types';
import type { Command } from '../../src/shared/types';
import { DEAD_RUN_SLOT_OFFSET } from '../../src/sim/worker.entry';
import { PEAK_DRIVING_SHARE } from '../../src/sim/traffic';
import { GROWTH_TIMEOUT_MS, initialized, roadRow, rows, run, type Harness } from '../support/sim';
import { guardRoadNetwork } from '../support/guard';

guardRoadNetwork();

/** The first town's strip of street, turbines, tower and zones. */
const FIRST_TOWN: Command[] = [
  { kind: 'buildRoad', tier: RoadTier.TwoLane, tiles: roadRow(60, 49, 32) },
  { kind: 'placeBuilding', catalogId: 'wind-turbine', x: 60, z: 48, rotation: 0 },
  { kind: 'placeBuilding', catalogId: 'wind-turbine', x: 64, z: 48, rotation: 0 },
  { kind: 'placeBuilding', catalogId: 'water-tower', x: 66, z: 48, rotation: 0 },
  { kind: 'paintZone', zone: ZoneType.ResLow, tiles: rows(60, 50, 16, 2) },
  { kind: 'paintZone', zone: ZoneType.Industrial, tiles: rows(76, 50, 16, 2) },
  { kind: 'paintZone', zone: ZoneType.ComLow, tiles: rows(66, 47, 26, 2) },
];

/** Civilian cars on the road in the last snapshot. */
function civilianCars(h: Harness): number {
  const buf = h.lastSnapshot()!.vehicles!;
  let cars = 0;
  for (let slot = 0; slot < DEAD_RUN_SLOT_OFFSET; slot += 1) {
    if (buf[slot * VEHICLE_STRIDE] !== INACTIVE_VEHICLE_X) cars += 1;
  }
  return cars;
}

describe('traffic in a growing town', () => {
  it(
    'never has more cars on the road than the driving share of its people, over a whole day',
    () => {
      const h = initialized();
      expect(run(h, 1, FIRST_TOWN).ok).toBe(true);
      h.ticks(2000);
      let mostCars = 0;
      for (let i = 0; i < 1200; i += 1) {
        h.ticks(2);
        const cars = civilianCars(h);
        mostCars = Math.max(mostCars, cars);
        expect(cars).toBeLessThanOrEqual(
          Math.floor(PEAK_DRIVING_SHARE * h.lastSnapshot()!.stats.population),
        );
      }
      expect(mostCars).toBeGreaterThan(0);
    },
    GROWTH_TIMEOUT_MS,
  );
});
