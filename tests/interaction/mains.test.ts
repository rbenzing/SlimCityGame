import { describe, expect, it } from 'vitest';
import { tileIndex } from '../../src/shared/constants';
import { RoadTier } from '../../src/shared/types';
import type { GridState, MapData } from '../../src/shared/types';
import { waterMainOnTile } from '../../src/world/mains';
import { roadCellsOf } from '../../src/world/roadnet';
import { flatMap, makeHarness, roadRow, run, type Harness } from '../support/sim';
import { guardRoadNetwork } from '../support/guard';

guardRoadNetwork();

/*
 * The underground draws a main under a road wherever the sim hands that road
 * water. These tests lay a road off the grid beside a pumping station's pipe
 * and check that the answer the page asks (`waterMainOnTile`) is the answer
 * the sim gives: every tile with a main is watered, and a road with no main is
 * left dry.
 */

interface Internals {
  grid: GridState;
  recomputeUtilitiesNow(): void;
}
const inside = (h: Harness): Internals => h.sim as unknown as Internals;

/** A flat map with a lake along x 100–140, z 70–74, its water a tile below the banks. */
function lakeMap(): MapData {
  const map = flatMap();
  for (let z = 70; z <= 74; z++) {
    for (let x = 100; x <= 140; x++) {
      map.water[tileIndex(x, z)] = 1;
      map.height[tileIndex(x, z)] = 4;
    }
  }
  return map;
}

/** World centimetres of a tile's centre. */
const cm = (tile: number): number => Math.round((tile + 0.5) * 20 * 100);

/** A pump on the lake, a pipe east from it to tile 111, and a road off the grid of `tier` from tile 112 on. */
function townWith(tier: RoadTier): Harness | null {
  const h = makeHarness();
  h.sim.handleMessage({ type: 'init', seed: 1337, map: lakeMap() });
  run(h, 0, [
    { kind: 'setSandbox', on: true },
    { kind: 'setUnlimitedMoney', on: true },
  ]);
  expect(
    run(h, 1, [{ kind: 'placeBuilding', catalogId: 'water-pump', x: 105, z: 75, rotation: 0 }]).ok,
  ).toBe(true);
  expect(run(h, 2, [{ kind: 'layWaterPipe', tiles: roadRow(107, 75, 5), on: true }]).ok).toBe(true);
  const laid = run(h, 3, [
    {
      kind: 'buildSegment',
      tier,
      a: { x: cm(112), z: cm(75) },
      b: { x: cm(132), z: cm(81) },
    },
  ]);
  if (!laid.ok) return null;
  inside(h).recomputeUtilitiesNow();
  return h;
}

/** The tiles the page says carry a main, with whether the sim watered each. */
function mainTiles(h: Harness): Array<{ x: number; z: number; watered: boolean }> {
  const g = inside(h).grid;
  const cells = roadCellsOf(g);
  const out: Array<{ x: number; z: number; watered: boolean }> = [];
  for (let z = 70; z <= 90; z++) {
    for (let x = 112; x <= 135; x++) {
      if (waterMainOnTile(g.roadTier, g.size, cells, x, z)) {
        out.push({ x, z, watered: g.watered[tileIndex(x, z)] === 1 });
      }
    }
  }
  return out;
}

describe('the mains the underground draws under a road off the grid', () => {
  it('lie exactly where the sim carries water: every tile of the road is watered once a pipe joins it', () => {
    const tiles = mainTiles(townWith(RoadTier.TwoLane)!);
    expect(tiles.length).toBeGreaterThan(15);
    expect(tiles.filter((t) => !t.watered)).toEqual([]);
  });

  it('are drawn under no dirt road, and the sim leaves one dry past the pipe’s own reach', () => {
    const h = townWith(RoadTier.Gravel)!;
    expect(mainTiles(h)).toEqual([]);
    const g = inside(h).grid;
    // A tile well along the dirt road, three or more tiles from the pipe's last tile.
    expect(g.watered[tileIndex(124, 78)]).toBe(0);
  });

  it('are drawn under no motorway laid off the grid', () => {
    const h = townWith(RoadTier.Highway);
    if (h) expect(mainTiles(h)).toEqual([]);
  });
});
