import { describe, expect, it } from 'vitest';
import { tileIndex } from '../../src/shared/constants';
import { RoadTier } from '../../src/shared/types';
import { presetProfileForTier, profileWidth } from '../../src/shared/roadprofile';
import { latestSaveGrid, standingBuildings, GROWTH_TIMEOUT_MS } from '../support/sim';
import {
  brush,
  clickAtM,
  hoverAtM,
  layRoad,
  makeRig,
  strokeAlong,
  tileOfM,
  type Rig,
} from '../support/angledrig';

/*
 * A town on an empty map: one road laid at an angle with the road tool, no
 * grid street anywhere, a generator and a water tower placed beside it
 * through the plop tool, and low residential painted along both sides.
 */

const DEG = Math.PI / 180;
const START = { x: 1003, z: 1007 };
const POLL_TICKS = 250;
const MAX_TICKS = 9000;
const HALF_M = profileWidth(presetProfileForTier(RoadTier.TwoLane)) / 2;

const at = (h: number, along: number, off: number): { x: number; z: number } => ({
  x: START.x + along * Math.cos(h) - Math.sin(h) * off,
  z: START.z + along * Math.sin(h) + Math.cos(h) * off,
});

/** Hovers along the kerb until the ghost is valid, then clicks: what a player does. */
function plop(rig: Rig, id: string, h: number, along: number, off: number): string {
  rig.tm.setTool(`plop.${id}` as never);
  let why = 'no ghost';
  for (let step = 0; step < 14; step++) {
    const p = at(h, along + step * 4, off);
    const t = hoverAtM(rig, p);
    if (!t.valid) {
      why = `${t.reason ?? 'invalid'} at tile ${tileOfM(p.x)},${tileOfM(p.z)}`;
      continue;
    }
    const c = clickAtM(rig, p);
    if (c.building) return '';
    why = c.reason ?? 'no building after click';
  }
  return why;
}

interface Town {
  rig: Rig;
  houses: number;
  problems: number;
  powered: number;
  watered: number;
  facing: number[];
  plants: string;
}

function growTown(angle: number, source: 'coal-plant' | 'wind-turbine'): Town {
  const rig = makeRig();
  const h = angle * DEG;
  expect(layRoad(rig, RoadTier.TwoLane, START, at(h, 400, 0))).toBe(true);
  const plants = [
    plop(rig, source, h, 60, HALF_M + 6),
    plop(rig, 'water-tower', h, 130, -(HALF_M + 6)),
  ].join(' | ');
  for (const side of [1, -1]) {
    for (const off of [HALF_M + 6, HALF_M + 26]) {
      brush(rig, 'zone.resLow', strokeAlong(START, h, 180, 380, side * off));
    }
  }
  rig.h.ticks(2);
  // Measure every POLL_TICKS and stop as soon as the town satisfies what the
  // test asserts; a town that never does is measured at MAX_TICKS and fails.
  let town = measure(rig, source, plants);
  for (let t = 0; t < MAX_TICKS && !holds(town); t += POLL_TICKS) {
    rig.h.ticks(POLL_TICKS);
    town = measure(rig, source, plants);
  }
  return town;
}

function measure(rig: Rig, source: string, plants: string): Town {
  const all = [...standingBuildings(rig.h).values()];
  const homes = all.filter((b) => b.catalogId !== source && b.catalogId !== 'water-tower');
  const g = latestSaveGrid((rig.h.sim.handleMessage({ type: 'requestSave' }), rig.h));
  const served = (b: (typeof all)[number], layer: Uint8Array): boolean => {
    const x0 = Math.floor(b.x);
    const z0 = Math.floor(b.z);
    for (let dz = -1; dz <= 1; dz++)
      for (let dx = -1; dx <= 1; dx++) if (layer[tileIndex(x0 + dx, z0 + dz)] === 1) return true;
    return false;
  };
  return {
    rig,
    houses: homes.length,
    problems: homes.filter((b) => b.problems !== 0).length,
    powered: homes.filter((b) => served(b, g.power)).length,
    watered: homes.filter((b) => served(b, g.watered)).length,
    facing: homes.map((b) => (b.frame ? Math.round((b.frame.heading * 180) / Math.PI) : NaN)),
    plants,
  };
}

const holds = (t: Town): boolean =>
  t.houses > 5 && t.problems === 0 && t.powered === t.houses && t.watered === t.houses;

describe('a town beside one angled road with no grid street', () => {
  it.each([
    [20, 'coal-plant'],
    [45, 'coal-plant'],
    [60, 'coal-plant'],
    [45, 'wind-turbine'],
  ] as const)(
    'grows at %i degrees with a %s',
    (angle, source) => {
      const t = growTown(angle, source);
      // Both the source and the tower were accepted by the plop tool at the kerb.
      expect(t.plants).toBe(' | ');
      expect(t.houses).toBeGreaterThan(5);
      expect(t.problems).toBe(0);
      expect(t.powered).toBe(t.houses);
      expect(t.watered).toBe(t.houses);
      // Every house is framed to the road: its heading is the road's, or its reverse on the far side.
      for (const f of t.facing) {
        const turn = Math.abs(((f - angle) % 180) + 180) % 180;
        expect(Math.min(turn, 180 - turn), `frame heading ${f}`).toBeLessThanOrEqual(1);
      }
    },
    GROWTH_TIMEOUT_MS,
  );
});
