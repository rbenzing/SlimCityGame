import { describe, expect, it } from 'vitest';
import { MAP_SIZE, tileIndex } from '../../src/shared/constants';
import { RoadTier } from '../../src/shared/types';
import type { GridState, MapData, TilePoint } from '../../src/shared/types';
import { buildGridPath, gridStreets } from '../../src/tools/tools';
import { gridBridgeTiles } from '../../src/world/gridbridge';
import { flatMap, latestSaveGrid, makeHarness, run } from '../support/sim';
import { guardRoadNetwork } from '../support/guard';

guardRoadNetwork();

const RIVER_X0 = 98;
const RIVER_X1 = 102;
const BANK_HEIGHT = 1;
const BED_DEPTH = -3;
const FROM: TilePoint = { x: 70, z: 70 };
const TO: TilePoint = { x: 130, z: 130 };

/** Low flat banks with a north-south river cut through them. */
function riverMap(): MapData {
  const map = flatMap();
  map.height.fill(BANK_HEIGHT);
  for (let z = 0; z < MAP_SIZE; z++)
    for (let x = RIVER_X0; x <= RIVER_X1; x++) {
      map.water[tileIndex(x, z)] = 1;
      map.height[tileIndex(x, z)] = BED_DEPTH;
    }
  return map;
}

const isWater = (x: number): boolean => x >= RIVER_X0 && x <= RIVER_X1;

/**
 * The grid's rows that carry a deck over the river, read at a river tile no
 * column of the grid lies on.
 */
function bridgedRows(g: GridState): number[] {
  const rows: number[] = [];
  for (let z = FROM.z; z <= TO.z; z++) {
    const i = tileIndex(RIVER_X0 + 1, z);
    if (g.roadTier[i] !== RoadTier.None && g.roadElevation[i]! > 0) rows.push(z);
  }
  return rows;
}

function lay(tiles: TilePoint[]): GridState {
  const h = makeHarness();
  h.sim.handleMessage({ type: 'init', seed: 1337, map: riverMap() });
  const ack = run(h, 1, [{ kind: 'buildRoad', tier: RoadTier.TwoLane, tiles }]);
  expect(ack.ok).toBe(true);
  h.sim.handleMessage({ type: 'requestSave' });
  return latestSaveGrid(h);
}

describe('a grid drag over a river', () => {
  it('measured before the rule: every row that crosses is a bridge', () => {
    const rows = bridgedRows(lay(buildGridPath(FROM, TO)));
    expect(rows).toHaveLength(gridStreets(FROM, TO).filter((s) => s[0]!.z === s[1]!.z).length);
    expect(rows.length).toBe(9);
  });

  it('bridges the river once and the other rows stop at the shore', () => {
    const tiles = gridBridgeTiles(gridStreets(FROM, TO), isWater);
    const g = lay(tiles);
    const rows = bridgedRows(g);
    expect(rows).toHaveLength(1);
    // The bridge sits on the row nearest the middle of the drag.
    const rowZs = gridStreets(FROM, TO)
      .filter((s) => s[0]!.z === s[1]!.z)
      .map((s) => s[0]!.z);
    const nearest = rowZs.reduce((a, b) => (Math.abs(b - 100) < Math.abs(a - 100) ? b : a));
    expect(rows[0]).toBe(nearest);
    // The other rows keep their dry tiles up to each bank and no further.
    const other = gridStreets(FROM, TO)[0]![0]!.z;
    expect(g.roadTier[tileIndex(RIVER_X0 - 1, other)]).toBe(RoadTier.TwoLane);
    expect(g.roadTier[tileIndex(RIVER_X0, other)]).toBe(RoadTier.None);
  });

  it('undoing the batch returns the world exactly', () => {
    const h = makeHarness();
    h.sim.handleMessage({ type: 'init', seed: 1337, map: riverMap() });
    h.sim.handleMessage({ type: 'requestSave' });
    const before = latestSaveGrid(h);
    const tiles = gridBridgeTiles(gridStreets(FROM, TO), isWater);
    const ack = run(h, 1, [{ kind: 'buildRoad', tier: RoadTier.TwoLane, tiles }]);
    expect(ack.ok).toBe(true);
    run(h, 2, [{ kind: 'bulldoze', tiles }]);
    h.sim.handleMessage({ type: 'requestSave' });
    const after = latestSaveGrid(h);
    expect(Array.from(after.roadTier)).toEqual(Array.from(before.roadTier));
    expect(Array.from(after.roadElevation)).toEqual(Array.from(before.roadElevation));
    expect(Array.from(after.height)).toEqual(Array.from(before.height));
  });
});
