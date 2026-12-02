import { beforeAll, describe, expect, it } from 'vitest';
import { TILE_METERS } from '../../src/shared/constants';
import { frameCorners, toWorld } from '../../src/shared/lotframe';
import { PLACEMENT_REFUSALS } from '../../src/shared/placement';
import { presetProfileForTier, profileWidth } from '../../src/shared/roadprofile';
import { RoadTier, type MapData } from '../../src/shared/types';
import { roadRow, run, standingBuildings, flatMap } from '../support/sim';
import { clickAtM, hoverAtM, layRoad, makeRig, tileOfM, type Rig } from '../support/angledrig';
import { freeRoadLines, nearest, type RoadLine } from '../support/angledmeasure';

/*
 * The ghost of a placed building beside a road off the grid: it stands in the
 * kerb frame the worker will check, says the worker's own sentence where it
 * cannot, and gives way to a grid street it can front. What the ghost shows is
 * what a click stands.
 */

const DEG = Math.PI / 180;
const HALF_M = profileWidth(presetProfileForTier(RoadTier.TwoLane)) / 2;
const P0 = { x: 1003, z: 1007 };
/** The kerb reaches to a tile past a building's depth; the pointer is put well inside it. */
const OFF_M = HALF_M + 8;

const along = (heading: number, s: number, off = 0): { x: number; z: number } => ({
  x: P0.x + s * Math.cos(heading) - Math.sin(heading) * off,
  z: P0.z + s * Math.sin(heading) + Math.cos(heading) * off,
});

const lay = (rig: Rig, angle: number, length: number): boolean =>
  layRoad(rig, RoadTier.TwoLane, P0, along(angle * DEG, length));

function standRig(map?: MapData): Rig {
  const rig = makeRig(map);
  return rig;
}

describe('the ghost at both sides of a road laid at 30 degrees', () => {
  const heading = 30 * DEG;
  let rig: Rig;
  let line: RoadLine;
  beforeAll(() => {
    rig = standRig();
    expect(lay(rig, 30, 240)).toBe(true);
    rig.h.ticks(2);
    line = freeRoadLines(rig)[0]!;
  });

  it.each([1, -1])('stands in a frame on its front on the kerb, side %i', (side) => {
    rig.tm.setTool('plop.police-station' as never);
    const seen = hoverAtM(rig, along(heading, 120, OFF_M * side));
    expect(seen.reason).toBeUndefined();
    expect(seen.valid).toBe(true);
    const f = seen.preview!.frame!;
    expect(f).toBeDefined();
    expect(f.w).toBe(2 * TILE_METERS);
    expect(f.d).toBe(2 * TILE_METERS);
    // Square to the road, either way round.
    expect(Math.abs(Math.sin(f.heading - heading))).toBeLessThan(0.03);
    const [a, b, c, d] = frameCorners(f, f.w, f.d);
    const gap = (p: { x: number; z: number }): number => nearest(p, line.samples).dist - line.half;
    // The front line is on the right-of-way edge, the back is a depth further.
    for (const p of [a!, b!]) expect(Math.abs(gap(p))).toBeLessThan(1.01);
    for (const p of [c!, d!]) expect(gap(p)).toBeGreaterThan(f.d - 1.01);
    // It claims tiles, and the frame sits on the side the pointer is.
    expect(seen.preview!.tiles.length).toBeGreaterThan(0);
    const mid = toWorld(f, f.w / 2, f.d / 2);
    const across = (mid.x - P0.x) * -Math.sin(heading) + (mid.z - P0.z) * Math.cos(heading);
    expect(Math.sign(across)).toBe(side);
  });

  it.each([1, -1])('stands where the ghost stood, side %i, and takes back clean', (side) => {
    rig.tm.setTool('plop.police-station' as never);
    const point = along(heading, 80, OFF_M * side);
    const seen = hoverAtM(rig, point);
    const f = seen.preview!.frame!;
    const placed = clickAtM(rig, point);
    expect(placed.building).toBeDefined();
    const b = placed.building!;
    expect(b.frame).toEqual(f && { x: f.x, z: f.z, heading: f.heading });
    expect(b.rotation).toBe(0);
    const tiles = seen.preview!.tiles;
    for (const t of tiles) {
      expect(rig.mirror.buildingId[t.z * rig.mirror.size + t.x]).toBe(b.id);
    }
    // Undo: the building and every tile it held go.
    run(rig.h, rig.seq++, rig.acks.at(-1)!.inverse);
    rig.h.ticks(2);
    expect(standingBuildings(rig.h).has(b.id)).toBe(false);
    for (const t of tiles) {
      expect(rig.mirror.buildingId[t.z * rig.mirror.size + t.x]).toBe(0);
    }
    // And the ghost finds the same frame there again.
    const again = hoverAtM(rig, point).preview!.frame!;
    expect(again).toEqual(f);
  });
});

describe('the ghost beside a junction', () => {
  const heading = 30 * DEG;
  it('slides along the kerb to clear the crossing road', () => {
    const rig = standRig();
    expect(lay(rig, 30, 260)).toBe(true);
    // A second road meeting the first square on, 120 m along, from its right: a T.
    const cross = along(heading, 120);
    const arm = along(heading, 120, 120);
    const cm = (p: { x: number; z: number }): { x: number; z: number } => ({
      x: Math.round(p.x * 100),
      z: Math.round(p.z * 100),
    });
    expect(
      run(rig.h, rig.seq++, [
        { kind: 'splitSegment', at: cm(cross) },
        { kind: 'buildSegment', tier: RoadTier.TwoLane, a: cm(arm), b: cm(cross) },
      ]).ok,
    ).toBe(true);
    rig.h.ticks(2);
    rig.tm.setTool('plop.police-station' as never);
    // The pointer on the far side, a few metres past the junction, where a frontage centred on it would not fit.
    const seen = hoverAtM(rig, along(heading, 128, -OFF_M));
    expect(seen.reason).toBeUndefined();
    const f = seen.preview!.frame!;
    expect(f).toBeDefined();
    const arc = (p: { x: number; z: number }): number =>
      (p.x - cross.x) * Math.cos(heading) + (p.z - cross.z) * Math.sin(heading);
    // Every corner is clear of the junction by its half width and the corner clearance.
    for (const p of frameCorners(f, f.w, f.d)) {
      expect(arc(p)).toBeGreaterThan(HALF_M + 6 - 1.01);
    }
    // It was slid: its middle is not under the pointer.
    const mid = toWorld(f, f.w / 2, 0);
    expect(arc(mid)).toBeGreaterThan(128 - 120 + 2);
  });
});

describe('a grid street wins where both are in reach', () => {
  it('takes the grid pose with no frame, and stands a grid building', () => {
    const rig = standRig();
    // A grid street along tile row 53, and a road off the grid a few tiles north of it.
    run(rig.h, rig.seq++, [
      { kind: 'buildRoad', tier: RoadTier.TwoLane, tiles: roadRow(50, 53, 14) },
    ]);
    rig.h.ticks(2);
    const north = { x: 1003, z: 980 };
    expect(
      layRoad(rig, RoadTier.TwoLane, north, {
        x: 1003 + 260 * Math.cos(10 * DEG),
        z: 980 + 260 * Math.sin(10 * DEG),
      }),
    ).toBe(true);
    rig.h.ticks(2);
    rig.tm.setTool('plop.police-station' as never);
    // Between the two: the grid street's frontage, and the free road's kerb 40 m off, both in reach.
    const point = { x: 1110, z: 1030 };
    const seen = hoverAtM(rig, point);
    expect(seen.preview!.frame).toBeUndefined();
    expect(seen.reason).toBeUndefined();
    expect(seen.valid).toBe(true);
    const placed = clickAtM(rig, point);
    expect(placed.building).toBeDefined();
    expect(placed.building!.frame).toBeUndefined();
  });
});

describe('each refusal says its sentence at the cursor', () => {
  const heading = 30 * DEG;
  const said = (rig: Rig, id: string, p: { x: number; z: number }): string | undefined => {
    rig.tm.setTool(`plop.${id}` as never);
    const seen = hoverAtM(rig, p);
    expect(seen.valid).toBe(false);
    expect(seen.preview!.frame).toBeUndefined();
    return seen.reason;
  };

  it('says there is no street only where no kerb is in reach', () => {
    const rig = standRig();
    expect(lay(rig, 30, 240)).toBe(true);
    rig.h.ticks(2);
    // A police station is two tiles deep: 60 m is past its reach of 60 from the kerb.
    expect(said(rig, 'police-station', along(heading, 120, HALF_M + 120))).toBe(
      PLACEMENT_REFUSALS.needsStreet,
    );
  });

  it('says the kerb is too short between the junctions', () => {
    const rig = standRig();
    // 36 m of road: less than a school's 60 m front between two junction clearances.
    expect(layRoad(rig, RoadTier.TwoLane, P0, along(heading, 36))).toBe(true);
    rig.h.ticks(2);
    expect(said(rig, 'school', along(heading, 18, OFF_M))).toBe(PLACEMENT_REFUSALS.kerbTooShort);
  });

  it('says the road bends too sharply for a wide front', () => {
    const rig = standRig();
    // A 60 m radius bend, inside the 450 m a 60 m front needs.
    const mid = along(heading, 60);
    const normal = { x: -Math.sin(heading), z: Math.cos(heading) };
    expect(
      layRoad(rig, RoadTier.TwoLane, P0, along(heading, 120), {
        x: mid.x + normal.x * 30,
        z: mid.z + normal.z * 30,
      }),
    ).toBe(true);
    rig.h.ticks(2);
    // On the outside of the bend, where the front line cannot follow the kerb.
    expect(
      said(rig, 'school', {
        x: mid.x - normal.x * (HALF_M + 8),
        z: mid.z - normal.z * (HALF_M + 8),
      }),
    ).toBe(PLACEMENT_REFUSALS.roadBends);
  });

  it('says something stands there where the frame would meet a building', () => {
    const rig = standRig();
    expect(lay(rig, 30, 240)).toBe(true);
    rig.h.ticks(2);
    rig.tm.setTool('plop.police-station' as never);
    const point = along(heading, 120, OFF_M);
    expect(clickAtM(rig, point).building).toBeDefined();
    expect(said(rig, 'police-station', point)).toBe(PLACEMENT_REFUSALS.occupied);
    // A grid footprint on that framed building's rectangle is refused the same way, not as a generic overlap.
    const f = standingBuildings(rig.h).values().next().value!.frame!;
    // The middle of its 2 by 2 tiles.
    const inside = toWorld(f, TILE_METERS, TILE_METERS);
    expect(said(rig, 'water-tower', inside)).toBe(PLACEMENT_REFUSALS.occupied);
  });

  it('says it would stand off the map', () => {
    const rig = standRig();
    // A road 30 m from the northern edge: a building north of it would stand half off the map.
    expect(layRoad(rig, RoadTier.TwoLane, { x: 800, z: 30 }, { x: 1040, z: 30 })).toBe(true);
    rig.h.ticks(2);
    expect(said(rig, 'police-station', { x: 920, z: 30 - OFF_M })).toBe(PLACEMENT_REFUSALS.offMap);
  });

  it('says part of it would stand in water', () => {
    const map = flatMap();
    // A pond two tiles wide in the ground south of the road, 60 m from it.
    const size = map.size;
    for (const [tx, tz] of [
      [tileOfM(1110), tileOfM(1070)],
      [tileOfM(1110) + 1, tileOfM(1070)],
    ] as const) {
      map.water[tz! * size + tx!] = 1;
    }
    const rig = standRig(map);
    expect(layRoad(rig, RoadTier.TwoLane, P0, along(10 * DEG, 260))).toBe(true);
    rig.h.ticks(2);
    expect(said(rig, 'police-station', { x: 1100, z: 1040 + 4 })).toBe(PLACEMENT_REFUSALS.water);
  });
});
