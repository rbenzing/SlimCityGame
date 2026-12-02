/**
 * Render-thread grid mirror: accumulates the worker's snapshot deltas
 * (roads/zones/buildings) over the static map layers so integration can feed
 * ZoneGridRenderer.rebuild, LampRenderer.rebuild, and the plop-tool
 * "Overlapping items" check without asking the worker.
 */
import { beforeEach, describe, expect, it } from 'vitest';
import { TILE_METERS } from '../shared/constants';
import { claimedTiles } from '../shared/lotframe';
import { RoadFlow, RoadTier, storedFlow, ZoneType } from '../shared/types';
import type { BuildingCatalogEntry, BuildingInstance, MapData, RoadProfile } from '../shared/types';
import { ClientGridMirror } from './clientgrid';
import { soilGrades } from '../shared/soil';
import {
  carriagewayHalfWidthOf,
  FIRST_CUSTOM_PROFILE_ID,
  presetProfileForTier,
} from '../shared/roadprofile';
import { streetLookupOf } from '../render/frontage';
import { planHouseLot } from '../render/houselot';

const SIZE = 32;

function makeMap(): MapData {
  const n = SIZE * SIZE;
  const map: MapData = {
    name: 'Test',
    size: SIZE,
    height: new Float32Array(n).fill(3),
    water: new Uint8Array(n),
    trees: new Uint8Array(n),
    seaLevel: 0,
    spawn: { x: 0, z: 0 },
  };
  map.water[5 * SIZE + 5] = 1; // one water tile at (5,5)
  return map;
}

const plant: BuildingCatalogEntry = {
  id: 'plant',
  name: 'Plant',
  category: 'utility',
  footprint: { w: 2, d: 1 },
  height: 10,
  color: 0,
  powerUse: 0,
  waterUse: 0,
  cost: 100,
  upkeep: 1,
  unlockMilestone: 0,
};

function instance(id: number, x: number, z: number, rotation: 0 | 1 | 2 | 3 = 0): BuildingInstance {
  return { id, catalogId: 'plant', x, z, rotation, level: 1, state: 1, problems: 0 };
}

const entryFor = (id: string): BuildingCatalogEntry | undefined =>
  id === 'plant' ? plant : undefined;

describe('ClientGridMirror — road profiles', () => {
  it('resolves a preset tile to its catalogue profile and a custom tile to the worker table', () => {
    const mirror = new ClientGridMirror(makeMap());
    const custom = {
      class: 'local' as const,
      pieces: [{ kind: 'travel' as const, width: 3.5, flow: 'both' as const }],
    };
    mirror.applyRoadProfiles([{ id: FIRST_CUSTOM_PROFILE_ID, profile: custom }]);
    mirror.applyRoadDeltas([
      {
        x: 3,
        z: 4,
        tier: RoadTier.Avenue,
        mask: 0,
        elevation: 0,
        profile: RoadTier.Avenue,
        flow: 0,
      },
      {
        x: 4,
        z: 4,
        tier: RoadTier.TwoLane,
        mask: 0,
        elevation: 0,
        profile: FIRST_CUSTOM_PROFILE_ID,
        flow: 0,
      },
    ]);
    expect(mirror.profileAt(3, 4)?.class).toBe('arterial');
    expect(mirror.profileAt(4, 4)).toEqual(custom);
    expect(mirror.profileAt(5, 5)).toBeNull();
    expect(mirror.profileAt(-1, 0)).toBeNull();
    // A custom id the table no longer holds resolves to nothing rather than a guess.
    mirror.applyRoadProfiles([]);
    expect(mirror.profileAt(4, 4)).toBeNull();
  });

  it('reuses the id of an identical custom shape and otherwise proposes the next free one', () => {
    const mirror = new ClientGridMirror(makeMap());
    const shape = {
      class: 'local' as const,
      pieces: [
        { kind: 'sidewalk' as const, width: 1.9 },
        { kind: 'travel' as const, width: 3.5, flow: 'back' as const },
        { kind: 'travel' as const, width: 3.5, flow: 'fwd' as const },
        { kind: 'sidewalk' as const, width: 1.9 },
      ],
    };
    mirror.applyRoadProfiles([{ id: FIRST_CUSTOM_PROFILE_ID, profile: shape }]);
    // A structurally equal copy resolves to the existing id.
    expect(mirror.profileIdFor({ ...shape, pieces: shape.pieces.map((p) => ({ ...p })) })).toBe(
      FIRST_CUSTOM_PROFILE_ID,
    );
    // A different width is a different profile.
    const wider = { ...shape, pieces: shape.pieces.map((p) => ({ ...p, width: p.width + 0.5 })) };
    expect(mirror.profileIdFor(wider)).toBe(FIRST_CUSTOM_PROFILE_ID + 1);
  });

  it('proposes the lowest free custom id', () => {
    const mirror = new ClientGridMirror(makeMap());
    expect(mirror.nextCustomProfileId()).toBe(FIRST_CUSTOM_PROFILE_ID);
    const p = { class: 'local' as const, pieces: [] };
    mirror.applyRoadProfiles([
      { id: FIRST_CUSTOM_PROFILE_ID, profile: p },
      { id: FIRST_CUSTOM_PROFILE_ID + 2, profile: p },
    ]);
    expect(mirror.nextCustomProfileId()).toBe(FIRST_CUSTOM_PROFILE_ID + 1);
  });
});

describe('ClientGridMirror', () => {
  let mirror: ClientGridMirror;

  beforeEach(() => {
    mirror = new ClientGridMirror(makeMap());
  });

  it('copies the static map layers and starts with empty dynamic layers', () => {
    expect(mirror.size).toBe(SIZE);
    expect(mirror.height[0]).toBe(3);
    expect(mirror.water[5 * SIZE + 5]).toBe(1);
    expect(Array.from(mirror.roadTier).every((v) => v === 0)).toBe(true);
    expect(Array.from(mirror.zone).every((v) => v === 0)).toBe(true);
    expect(mirror.roadTiles()).toEqual([]);
    expect(Array.from(mirror.power).every((v) => v === 0)).toBe(true);
  });

  it('folds power coverage in, and reports which roads the supply has reached', () => {
    mirror.applyRoadDeltas([
      { x: 3, z: 4, tier: RoadTier.TwoLane, mask: 0, elevation: 0, profile: 0, flow: 0 },
      { x: 6, z: 4, tier: RoadTier.TwoLane, mask: 0, elevation: 0, profile: 0, flow: 0 },
    ]);
    // Supply covers a 2x2 block over (3,4) and nothing near (6,4).
    mirror.applyPowerPatches([{ x: 3, z: 4, w: 2, h: 2, data: Uint8Array.from([1, 1, 1, 1]) }]);
    const powered = new Map(mirror.roadTiles().map((t) => [`${t.x},${t.z}`, t.powered]));
    expect(powered.get('3,4')).toBe(true);
    expect(powered.get('6,4')).toBe(false);

    // A later patch is the whole truth for the tiles it covers, so supply
    // going away takes the flag with it.
    mirror.applyPowerPatches([{ x: 3, z: 4, w: 2, h: 2, data: Uint8Array.from([0, 0, 0, 0]) }]);
    expect(mirror.roadTiles().every((t) => !t.powered)).toBe(true);
  });

  it('names only the tiles whose supply moved, so a restated supply re-lays no poles', () => {
    const block = (data: number[]) => [{ x: 3, z: 4, w: 2, h: 2, data: Uint8Array.from(data) }];
    expect(mirror.applyPowerPatches(block([1, 1, 0, 1]))).toEqual([
      { x: 3, z: 4 },
      { x: 4, z: 4 },
      { x: 4, z: 5 },
    ]);
    // The same supply said again moves nothing; one tile going out names that tile alone.
    expect(mirror.applyPowerPatches(block([1, 1, 0, 1]))).toEqual([]);
    expect(mirror.applyPowerPatches(block([1, 0, 0, 1]))).toEqual([{ x: 4, z: 4 }]);
  });

  it('applies road deltas, including removals (tier None)', () => {
    mirror.applyRoadDeltas([
      {
        x: 3,
        z: 4,
        tier: RoadTier.TwoLane,
        mask: 0,
        elevation: 0,
        profile: RoadTier.TwoLane,
        flow: 0,
      },
      {
        x: 4,
        z: 4,
        tier: RoadTier.Avenue,
        mask: 0,
        elevation: 0,
        profile: RoadTier.Avenue,
        flow: 0,
      },
    ]);
    expect(mirror.roadTier[4 * SIZE + 3]).toBe(RoadTier.TwoLane);
    expect(mirror.roadTier[4 * SIZE + 4]).toBe(RoadTier.Avenue);
    expect(mirror.roadTiles()).toEqual([
      {
        x: 3,
        z: 4,
        tier: RoadTier.TwoLane,
        elevated: false,
        profile: presetProfileForTier(RoadTier.TwoLane),
        powered: false,
        profileId: RoadTier.TwoLane,
      },
      {
        x: 4,
        z: 4,
        tier: RoadTier.Avenue,
        elevated: false,
        profile: presetProfileForTier(RoadTier.Avenue),
        powered: false,
        profileId: RoadTier.Avenue,
      },
    ]);

    mirror.applyRoadDeltas([
      { x: 3, z: 4, tier: RoadTier.None, mask: 0, elevation: 0, profile: 0, flow: 0 },
    ]);
    expect(mirror.roadTier[4 * SIZE + 3]).toBe(RoadTier.None);
    expect(mirror.roadTiles()).toEqual([
      {
        x: 4,
        z: 4,
        tier: RoadTier.Avenue,
        elevated: false,
        profile: presetProfileForTier(RoadTier.Avenue),
        powered: false,
        profileId: RoadTier.Avenue,
      },
    ]);
  });

  it('tracks deck heights and reports the elevated tiles as bridge structure', () => {
    mirror.applyRoadDeltas([
      {
        x: 6,
        z: 6,
        tier: RoadTier.TwoLane,
        mask: 1 | 4,
        elevation: 0,
        profile: RoadTier.TwoLane,
        flow: 0,
      },
      {
        x: 6,
        z: 7,
        tier: RoadTier.TwoLane,
        mask: 1 | 4,
        elevation: 9,
        profile: RoadTier.TwoLane,
        flow: 0,
      },
    ]);

    // The road surface rides the deck; the ground under it is untouched.
    expect(mirror.deckHeightAt(6, 7)).toBe(mirror.height[7 * SIZE + 6]! + 9);
    expect(mirror.deckHeightAt(6, 6)).toBe(mirror.height[6 * SIZE + 6]!);

    const decks = mirror.deckTiles();
    expect(decks).toHaveLength(1);
    expect(decks[0]).toMatchObject({ x: 6, z: 7, tier: RoadTier.TwoLane, mask: 1 | 4 });

    // The at-grade tile is a neighbour of a deck, so the road mesh has to blend
    // across it rather than sampling raw terrain.
    expect(mirror.nearElevated(6, 6)).toBe(true);
    expect(mirror.nearElevated(0, 0)).toBe(false);
  });

  it('tags road tiles with whether they are up on a deck', () => {
    mirror.applyRoadDeltas([
      {
        x: 6,
        z: 6,
        tier: RoadTier.TwoLane,
        mask: 1 | 4,
        elevation: 0,
        profile: RoadTier.TwoLane,
        flow: 0,
      },
      {
        x: 6,
        z: 7,
        tier: RoadTier.TwoLane,
        mask: 1 | 4,
        elevation: 9,
        profile: RoadTier.TwoLane,
        flow: 0,
      },
    ]);
    const byTile = new Map(mirror.roadTiles().map((t) => [`${t.x},${t.z}`, t.elevated]));
    expect(byTile.get('6,6')).toBe(false);
    expect(byTile.get('6,7')).toBe(true);
  });

  it('reports which tiles changed height, so their baked geometry can be rebuilt', () => {
    // Raising a road moves the surface everything else was drawn against.
    const raised = mirror.applyRoadDeltas([
      {
        x: 6,
        z: 6,
        tier: RoadTier.TwoLane,
        mask: 1 | 4,
        elevation: 0,
        profile: RoadTier.TwoLane,
        flow: 0,
      },
      {
        x: 6,
        z: 7,
        tier: RoadTier.TwoLane,
        mask: 1 | 4,
        elevation: 9,
        profile: RoadTier.TwoLane,
        flow: 0,
      },
    ]);
    expect(raised).toEqual([{ x: 6, z: 7 }]);

    // Re-sending the same deltas moves nothing, so nothing needs rebuilding.
    expect(
      mirror.applyRoadDeltas([
        {
          x: 6,
          z: 7,
          tier: RoadTier.TwoLane,
          mask: 1 | 4,
          elevation: 9,
          profile: RoadTier.TwoLane,
          flow: 0,
        },
      ]),
    ).toEqual([]);

    // And dropping back to the ground is a height change in its own right.
    expect(
      mirror.applyRoadDeltas([
        { x: 6, z: 7, tier: RoadTier.None, mask: 0, elevation: 0, profile: 0, flow: 0 },
      ]),
    ).toEqual([{ x: 6, z: 7 }]);
  });

  describe('deckSurfaceAt', () => {
    const CENTRE = (t: number): number => (t + 0.5) * TILE_METERS;

    /** A north-south span at x=6 over a gouged-out riverbed, level at 9m. */
    function bridgeOverRiver(): void {
      for (let z = 4; z <= 10; z++) {
        for (let x = 4; x <= 8; x++) {
          const i = z * SIZE + x;
          mirror.water[i] = 1;
          mirror.height[i] = -7; // the bed the span crosses
        }
      }
      mirror.applyRoadDeltas(
        Array.from({ length: 7 }, (_, k) => ({
          x: 6,
          z: 4 + k,
          tier: RoadTier.TwoLane,
          mask: 1 | 4,
          elevation: 16, // -7 + 16 = 9m deck
          profile: RoadTier.TwoLane,
          flow: 0,
        })),
      );
    }

    it('reads the terrain where no deck governs the point', () => {
      expect(mirror.deckSurfaceAt(CENTRE(20), CENTRE(20))).toBeNull();
    });

    it('runs flat across the width of the deck, because a bridge has no camber', () => {
      bridgeOverRiver();
      const crown = mirror.deckSurfaceAt(CENTRE(6), CENTRE(7));
      expect(crown).toBeCloseTo(9, 5);

      // Out to where the structure's edge sits — past the carriageway, past
      // the footway, and on out over the water either side. Blending across
      // the run would drag every one of these down toward the -7m bed.
      for (const offset of [-7.9, -5.875, -3.75, 3.75, 5.875, 7.9]) {
        expect(mirror.deckSurfaceAt(CENTRE(6) + offset, CENTRE(7))).toBeCloseTo(9, 5);
      }
    });

    it('still reads the deck just past the tile edge, where a wide span oversails it', () => {
      bridgeOverRiver();
      // A tile beyond the ribbon: the structure of a big road reaches here.
      expect(mirror.deckSurfaceAt(CENTRE(7), CENTRE(7))).toBeCloseTo(9, 5);
    });

    it('slopes along the run, so an approach ramp is a slope and not a step', () => {
      // A ramp climbing 2m per tile northward off flat ground.
      mirror.applyRoadDeltas(
        Array.from({ length: 5 }, (_, k) => ({
          x: 12,
          z: 12 + k,
          tier: RoadTier.TwoLane,
          mask: 1 | 4,
          elevation: 2 * k,
          profile: RoadTier.TwoLane,
          flow: 0,
        })),
      );

      const at = (z: number): number => mirror.deckSurfaceAt(CENTRE(12), z)!;
      // Halfway between two tile centres is halfway up the step between them.
      const low = at(CENTRE(13));
      const high = at(CENTRE(14));
      expect(at((CENTRE(13) + CENTRE(14)) / 2)).toBeCloseTo((low + high) / 2, 5);
      expect(high).toBeGreaterThan(low);
    });
  });

  it('drops the deck when the road is bulldozed', () => {
    mirror.applyRoadDeltas([
      {
        x: 8,
        z: 8,
        tier: RoadTier.TwoLane,
        mask: 0,
        elevation: 12,
        profile: RoadTier.TwoLane,
        flow: 0,
      },
    ]);
    expect(mirror.deckTiles()).toHaveLength(1);

    mirror.applyRoadDeltas([
      { x: 8, z: 8, tier: RoadTier.None, mask: 0, elevation: 0, profile: 0, flow: 0 },
    ]);
    expect(mirror.deckTiles()).toEqual([]);
    expect(mirror.nearElevated(8, 8)).toBe(false);
  });

  it('applies zone patches into the zone layer', () => {
    mirror.applyZonePatches([{ x: 10, z: 10, w: 2, h: 2, data: new Uint8Array([1, 1, 3, 0]) }]);
    expect(mirror.zone[10 * SIZE + 10]).toBe(ZoneType.ResLow);
    expect(mirror.zone[10 * SIZE + 11]).toBe(ZoneType.ResLow);
    expect(mirror.zone[11 * SIZE + 10]).toBe(ZoneType.ComLow);
    expect(mirror.zone[11 * SIZE + 11]).toBe(ZoneType.None);
  });

  it('stamps building footprints on add (rotation swaps w/d) and clears them on remove', () => {
    mirror.applyBuildingDelta(
      { added: [instance(7, 8, 8, 0)], removed: [], updated: [] },
      entryFor,
    );
    // 2x1 footprint at rotation 0: (8,8) and (9,8).
    expect(mirror.buildingId[8 * SIZE + 8]).toBe(7);
    expect(mirror.buildingId[8 * SIZE + 9]).toBe(7);
    expect(mirror.buildingId[9 * SIZE + 8]).toBe(0);

    mirror.applyBuildingDelta(
      { added: [instance(9, 12, 12, 1)], removed: [], updated: [] },
      entryFor,
    );
    // Rotation 1 swaps to 1x2: (12,12) and (12,13).
    expect(mirror.buildingId[12 * SIZE + 12]).toBe(9);
    expect(mirror.buildingId[13 * SIZE + 12]).toBe(9);
    expect(mirror.buildingId[12 * SIZE + 13]).toBe(0);

    mirror.applyBuildingDelta({ added: [], removed: [7], updated: [] }, entryFor);
    expect(mirror.buildingId[8 * SIZE + 8]).toBe(0);
    expect(mirror.buildingId[8 * SIZE + 9]).toBe(0);
    // The other building is untouched.
    expect(mirror.buildingId[12 * SIZE + 12]).toBe(9);
  });

  it('re-stamps a building on update', () => {
    mirror.applyBuildingDelta(
      { added: [instance(7, 8, 8, 0)], removed: [], updated: [] },
      entryFor,
    );
    mirror.applyBuildingDelta(
      { added: [], removed: [], updated: [instance(7, 8, 8, 1)] },
      entryFor,
    );
    // Rotation now 1 -> footprint (8,8) + (8,9); old (9,8) slot cleared.
    expect(mirror.buildingId[8 * SIZE + 8]).toBe(7);
    expect(mirror.buildingId[9 * SIZE + 8]).toBe(7);
    expect(mirror.buildingId[8 * SIZE + 9]).toBe(0);
  });

  it('applies height patches into the height mirror (auto-flatten / terraform, UI-SPEC §6.18 #6)', () => {
    // A 2x2 flatten patch at (10,10) leveling those tiles to 7.5m; the
    // shape matches SimSnapshot.heightPatches / terraform's HeightPatch.
    mirror.applyHeightPatches([
      { x: 10, z: 10, w: 2, h: 2, heights: new Float32Array([7.5, 7.5, 7.5, 7.5]) },
    ]);
    expect(mirror.height[10 * SIZE + 10]).toBeCloseTo(7.5, 5);
    expect(mirror.height[10 * SIZE + 11]).toBeCloseTo(7.5, 5);
    expect(mirror.height[11 * SIZE + 10]).toBeCloseTo(7.5, 5);
    expect(mirror.height[11 * SIZE + 11]).toBeCloseTo(7.5, 5);
    // A tile outside the patch rect keeps its original map height (3).
    expect(mirror.height[0]).toBe(3);
  });

  it('floods, drains and regrades the soil a height patch reshapes, as the worker does', () => {
    const seeded = new ClientGridMirror(makeMap(), 1234);
    expect(Array.from(seeded.soil)).toEqual(Array.from(soilGrades(makeMap(), 1234)));

    seeded.applyHeightPatches([{ x: 10, z: 10, w: 2, h: 1, heights: new Float32Array([-1, 12]) }]);
    expect(seeded.water[10 * SIZE + 10]).toBe(1);
    expect(seeded.water[10 * SIZE + 11]).toBe(0);
    expect(Array.from(seeded.soil)).toEqual(Array.from(soilGrades(seeded, 1234)));
  });

  it('clips height patches to the grid bounds without throwing', () => {
    // Patch rect partly off the +x/+z edge: in-bounds cells update, the
    // out-of-bounds portion is silently skipped.
    mirror.applyHeightPatches([
      {
        x: SIZE - 1,
        z: SIZE - 1,
        w: 2,
        h: 2,
        heights: new Float32Array([9, 9, 9, 9]),
      },
    ]);
    expect(mirror.height[(SIZE - 1) * SIZE + (SIZE - 1)]).toBeCloseTo(9, 5);
  });

  describe('isFreeForPlop', () => {
    it('accepts empty buildable land', () => {
      expect(
        mirror.isFreeForPlop([
          { x: 1, z: 1 },
          { x: 2, z: 1 },
        ]),
      ).toBe(true);
    });

    it('rejects out-of-bounds, water, road, and building tiles', () => {
      expect(mirror.isFreeForPlop([{ x: -1, z: 0 }])).toBe(false);
      expect(mirror.isFreeForPlop([{ x: SIZE, z: 0 }])).toBe(false);
      expect(mirror.isFreeForPlop([{ x: 5, z: 5 }])).toBe(false); // water
      mirror.applyRoadDeltas([
        {
          x: 6,
          z: 6,
          tier: RoadTier.TwoLane,
          mask: 0,
          elevation: 0,
          profile: RoadTier.TwoLane,
          flow: 0,
        },
      ]);
      expect(mirror.isFreeForPlop([{ x: 6, z: 6 }])).toBe(false); // road
      mirror.applyBuildingDelta(
        { added: [instance(1, 20, 20, 0)], removed: [], updated: [] },
        entryFor,
      );
      expect(mirror.isFreeForPlop([{ x: 20, z: 20 }])).toBe(false); // building
      // A mixed set fails as a whole.
      expect(
        mirror.isFreeForPlop([
          { x: 1, z: 1 },
          { x: 20, z: 20 },
        ]),
      ).toBe(false);
    });
  });

  describe('the rectangles of standing buildings', () => {
    const framed = { ...instance(2, 30, 30), frame: { x: 610, z: 610, heading: 0.5 } };
    beforeEach(() => {
      mirror.applyBuildingDelta(
        { added: [instance(1, 20, 20), framed], removed: [], updated: [] },
        entryFor,
      );
    });

    it('finds the ones within reach, and only those', () => {
      const near = mirror.rectanglesNear({ x: 420, z: 410 }, 10);
      expect(near).toHaveLength(1);
      expect(near[0]![0]).toEqual({ x: 400, z: 400 });
      expect(mirror.rectanglesNear({ x: 620, z: 620 }, 10)).toHaveLength(1);
      expect(mirror.rectanglesNear({ x: 1500, z: 1500 }, 50)).toEqual([]);
      expect(mirror.rectanglesNear({ x: 420, z: 410 }, 400)).toHaveLength(2);
    });

    it('finds only the framed ones when asked', () => {
      expect(mirror.rectanglesNear({ x: 420, z: 410 }, 400, true)).toHaveLength(1);
    });

    it('forgets a building when it goes, and keeps the rest', () => {
      mirror.applyBuildingDelta({ added: [], removed: [1], updated: [] }, entryFor);
      expect(mirror.rectanglesNear({ x: 420, z: 410 }, 10)).toEqual([]);
      expect(mirror.rectanglesNear({ x: 620, z: 620 }, 10)).toHaveLength(1);
    });

    it('refuses a grid footprint on a framed building, by area, and not one clear of it', () => {
      expect(mirror.overlapsFramed([{ x: 30, z: 30 }])).toBe(true);
      expect(mirror.overlapsFramed([{ x: 1, z: 1 }])).toBe(false);
      // A grid building is no framed one.
      expect(mirror.overlapsFramed([{ x: 20, z: 20 }])).toBe(false);
    });
  });

  describe('hasAdjacent', () => {
    const track = (x: number, z: number, tier: RoadTier) => ({
      x,
      z,
      tier,
      mask: 0,
      elevation: 0,
      profile: tier,
      flow: 0,
    });

    it('finds water orthogonally beside the footprint, not at a corner or far off', () => {
      expect(mirror.hasAdjacent('water', 4, 5, 1, 1)).toBe(true); // west of (5,5)
      expect(mirror.hasAdjacent('water', 4, 4, 1, 1)).toBe(false); // diagonal only
      expect(mirror.hasAdjacent('water', 20, 20, 2, 2)).toBe(false);
    });

    it('finds rail track beside the footprint but not a street', () => {
      mirror.applyRoadDeltas([track(12, 10, RoadTier.RailTrack), track(30, 10, RoadTier.TwoLane)]);
      expect(mirror.hasAdjacent('rail', 10, 10, 2, 1)).toBe(true);
      expect(mirror.hasAdjacent('rail', 10, 12, 2, 1)).toBe(false);
      expect(mirror.hasAdjacent('rail', 28, 10, 2, 1)).toBe(false);
    });

    it('finds a tramway tile beside the footprint but not a plain street', () => {
      mirror.applyRoadDeltas([track(12, 10, RoadTier.Tram), track(30, 10, RoadTier.TwoLane)]);
      expect(mirror.hasAdjacent('tram', 10, 10, 2, 1)).toBe(true);
      expect(mirror.hasAdjacent('tram', 28, 10, 2, 1)).toBe(false);
    });
  });

  describe('isClearOfBuildings', () => {
    it('lets a road cross water and another road, but never a building', () => {
      mirror.applyRoadDeltas([
        {
          x: 6,
          z: 6,
          tier: RoadTier.TwoLane,
          mask: 0,
          elevation: 0,
          profile: RoadTier.TwoLane,
          flow: 0,
        },
      ]);
      mirror.applyBuildingDelta(
        { added: [instance(1, 20, 20, 0)], removed: [], updated: [] },
        entryFor,
      );
      expect(
        mirror.isClearOfBuildings([
          { x: 1, z: 1 },
          { x: 5, z: 5 },
          { x: 6, z: 6 },
        ]),
      ).toBe(true);
      expect(mirror.isClearOfBuildings([{ x: 20, z: 20 }])).toBe(false);
      expect(mirror.isClearOfBuildings([{ x: -1, z: 0 }])).toBe(false);
      expect(
        mirror.isClearOfBuildings([
          { x: 1, z: 1 },
          { x: 20, z: 20 },
        ]),
      ).toBe(false);
    });
  });

  describe('occupiedTiles', () => {
    it('is every road and building tile, row by row, and never bare ground or water', () => {
      expect(mirror.occupiedTiles()).toEqual([]);
      mirror.applyRoadDeltas([
        {
          x: 6,
          z: 6,
          tier: RoadTier.TwoLane,
          mask: 0,
          elevation: 0,
          profile: RoadTier.TwoLane,
          flow: 0,
        },
      ]);
      mirror.applyBuildingDelta(
        { added: [instance(1, 20, 20, 0)], removed: [], updated: [] },
        entryFor,
      );
      const occupied = mirror.occupiedTiles();
      expect(occupied[0]).toEqual({ x: 6, z: 6 });
      expect(occupied).toContainEqual({ x: 20, z: 20 });
      expect(occupied).not.toContainEqual({ x: 5, z: 5 }); // water
      expect(occupied).not.toContainEqual({ x: 1, z: 1 });
      for (const t of occupied) expect(mirror.isFreeForPlop([t])).toBe(false);
    });
  });
});

describe('ClientGridMirror — junction control', () => {
  let mirror: ClientGridMirror;
  beforeEach(() => {
    mirror = new ClientGridMirror(makeMap());
  });

  const road = (x: number, z: number) => ({
    x,
    z,
    tier: RoadTier.TwoLane,
    profile: RoadTier.TwoLane,
    flow: 0,
    mask: 0,
    elevation: 0,
  });

  it('knows nothing until the worker says, and then reports what it said', () => {
    expect(mirror.junctionAt(4, 4)?.control).toBeUndefined();
    expect(
      mirror.applyJunctions([
        { x: 4, z: 4, control: 'signal', warranted: 'signal', auto: true, turns: 0 },
      ]),
    ).toBe(true);
    expect(mirror.junctionAt(4, 4)?.control).toBe('signal');
    expect(mirror.junctionAt(4, 5)?.control).toBeUndefined();
  });

  it('reports whether the answer actually moved, since no tile changes when it does', () => {
    mirror.applyJunctions([
      { x: 4, z: 4, control: 'stop', warranted: 'stop', auto: true, turns: 0 },
    ]);
    expect(
      mirror.applyJunctions([
        { x: 4, z: 4, control: 'stop', warranted: 'stop', auto: true, turns: 0 },
      ]),
    ).toBe(false);
    expect(
      mirror.applyJunctions([
        { x: 4, z: 4, control: 'allWayStop', warranted: 'allWayStop', auto: true, turns: 0 },
      ]),
    ).toBe(true);
    expect(mirror.applyJunctions([])).toBe(true);
    expect(mirror.junctionAt(4, 4)?.control).toBeUndefined();
  });

  it('reports a change to a lane’s turns alone, and not a warrant that moved by itself', () => {
    const at = (laneTurns: number[], warranted: 'stop' | 'signal' = 'stop') => [
      { x: 4, z: 4, control: 'stop' as const, warranted, auto: true, turns: 0, laneTurns },
    ];
    mirror.applyJunctions(at([0, 0, 0, 0]));
    expect(mirror.applyJunctions(at([0, 0, 0, 0]))).toBe(false);
    expect(mirror.applyJunctions(at([0, 0, 0, 0], 'signal'))).toBe(false);
    expect(mirror.applyJunctions(at([0, 3, 0, 0]))).toBe(true);
  });

  it('drops a junction outside the map rather than indexing off the end', () => {
    const off = (x: number) => [
      { x, z: 0, control: 'stop' as const, warranted: 'stop' as const, auto: true, turns: 0 },
    ];
    expect(mirror.applyJunctions(off(-1))).toBe(false);
    expect(mirror.applyJunctions(off(SIZE))).toBe(false);
  });

  it('reports a junction the player set apart from one on its warrant', () => {
    mirror.applyJunctions([
      { x: 4, z: 4, control: 'stop', warranted: 'stop', auto: false, turns: 0 },
    ]);
    expect(mirror.junctionAt(4, 4)?.auto).toBe(false);
    // The same control, now the warrant's, is a change the render has to see:
    // the inspector reads it differently even though the road looks the same.
    expect(
      mirror.applyJunctions([
        { x: 4, z: 4, control: 'stop', warranted: 'stop', auto: true, turns: 0 },
      ]),
    ).toBe(true);
    expect(mirror.junctionAt(4, 4)?.auto).toBe(true);
  });

  it('hands the stored flow to the road tile that carries one, and to no other', () => {
    // Which way a one-way carriageway runs is not something the render side can
    // work out from the tiles around it, so the mirror has to pass the byte on.
    mirror.applyRoadDeltas([
      { ...road(6, 6), tier: RoadTier.OneWay, flow: storedFlow(RoadFlow.West) },
      road(6, 7),
    ]);
    const tiles = mirror.roadTiles();
    expect(tiles.find((t) => t.x === 6 && t.z === 6)?.flow).toBe(storedFlow(RoadFlow.West));
    expect(tiles.find((t) => t.x === 6 && t.z === 7)?.flow).toBeUndefined();
  });

  it('hands the arms held apart to the road tile, and forgets them when the worker says none', () => {
    mirror.applyRoadDeltas([
      { ...road(6, 6), apart: 4 },
      { ...road(6, 7), apart: 1 },
    ]);
    const apartAt = (x: number, z: number): number | undefined =>
      mirror.roadTiles().find((t) => t.x === x && t.z === z)?.apart;
    expect(apartAt(6, 6)).toBe(4);
    expect(apartAt(6, 7)).toBe(1);
    mirror.applyRoadDeltas([road(6, 6), road(6, 7)]);
    expect(apartAt(6, 6)).toBeUndefined();
    expect(apartAt(6, 7)).toBeUndefined();
  });

  it('keeps a street held apart out of the junction the approach walk looks for', () => {
    // A street along z = 10, and a stem ending against it from the north at (5, 10).
    const street = Array.from({ length: 9 }, (_, i) => road(1 + i, 10));
    mirror.applyRoadDeltas([...street, road(5, 7), road(5, 8), road(5, 9)]);
    expect(mirror.approachAt(4, 10)).toMatchObject({ toward: RoadFlow.East });
    mirror.applyRoadDeltas([
      { ...road(5, 10), apart: 1 },
      { ...road(5, 9), apart: 4 },
    ]);
    expect(mirror.approachAt(4, 10)).toBeUndefined();
  });

  it('draws every tile as a mirror built fresh would, after each road, junction or profile change', () => {
    // A street along z = 10 with a stem ending against it, read once so the answers are kept.
    const street = Array.from({ length: 9 }, (_, i) => road(1 + i, 10));
    const stem = [road(5, 7), road(5, 8), road(5, 9)];
    const junction = [
      {
        x: 5,
        z: 10,
        control: 'allWayStop' as const,
        warranted: 'allWayStop' as const,
        auto: true,
        turns: 0,
      },
    ];
    const drawnAll = (m: ClientGridMirror) =>
      Array.from({ length: SIZE * SIZE }, (_, i) =>
        m.drawnProfileAt(i % SIZE, Math.floor(i / SIZE)),
      );
    mirror.applyRoadDeltas(street);
    expect(drawnAll(mirror)).toEqual(drawnAll(freshWith(street)));
    // The stem makes the street a junction: tiles beside it gain a turn pocket.
    mirror.applyRoadDeltas(stem);
    expect(drawnAll(mirror)).toEqual(drawnAll(freshWith([...street, ...stem])));
    mirror.applyJunctions(junction);
    const again = freshWith([...street, ...stem]);
    again.applyJunctions(junction);
    expect(drawnAll(mirror)).toEqual(drawnAll(again));
    // Taking the stem away again puts the street back as it was.
    mirror.applyRoadDeltas(stem.map((t) => ({ ...t, tier: RoadTier.None, profile: 0 })));
    mirror.applyJunctions([]);
    expect(drawnAll(mirror)).toEqual(drawnAll(freshWith(street)));
  });

  it('keeps the sections far from a change and still draws every tile as a fresh mirror would', () => {
    // A 70-tile street on a wide map with a crossroads on it, read in full. A second crossroads
    // then closes a short block with the first, which re-draws the tiles between them, while the
    // tiles far along the street keep their kept sections.
    const WIDE = 80;
    const wide = (): ClientGridMirror => {
      const n = WIDE * WIDE;
      return new ClientGridMirror({
        name: 'Wide',
        size: WIDE,
        height: new Float32Array(n).fill(3),
        water: new Uint8Array(n),
        trees: new Uint8Array(n),
        seaLevel: 0,
        spawn: { x: 0, z: 0 },
      });
    };
    const street = Array.from({ length: 70 }, (_, i) => road(2 + i, 10));
    const cross = (x: number) => [7, 8, 9, 11, 12, 13].map((z) => road(x, z));
    const signalAt = (x: number) => ({
      x,
      z: 10,
      control: 'signal' as const,
      warranted: 'signal' as const,
      auto: true,
      turns: 0,
    });
    const drawnAll = (m: ClientGridMirror) =>
      Array.from({ length: WIDE * WIDE }, (_, i) =>
        m.drawnProfileAt(i % WIDE, Math.floor(i / WIDE)),
      );
    const grown = wide();
    grown.applyRoadDeltas([...street, ...cross(30)]);
    grown.applyJunctions([signalAt(30)]);
    const before = drawnAll(grown);
    grown.applyRoadDeltas(cross(36));
    grown.applyJunctions([signalAt(30), signalAt(36)]);
    const fresh = wide();
    fresh.applyRoadDeltas([...street, ...cross(30), ...cross(36)]);
    fresh.applyJunctions([signalAt(30), signalAt(36)]);
    const after = drawnAll(fresh);
    expect(drawnAll(grown)).toEqual(after);
    // The second crossroads did change what the tiles between the two are drawn with.
    expect(after).not.toEqual(before);
  });

  const freshWith = (deltas: ReturnType<typeof road>[]): ClientGridMirror => {
    const fresh = new ClientGridMirror(makeMap());
    fresh.applyRoadDeltas(deltas);
    return fresh;
  };

  it('hands the control to the road tile that carries it, and to no other', () => {
    mirror.applyRoadDeltas([road(4, 4), road(4, 5)]);
    mirror.applyJunctions([
      { x: 4, z: 4, control: 'allWayStop', warranted: 'allWayStop', auto: true, turns: 0 },
    ]);
    const tiles = mirror.roadTiles();
    expect(tiles.find((t) => t.x === 4 && t.z === 4)?.control).toBe('allWayStop');
    expect(tiles.find((t) => t.x === 4 && t.z === 5)?.control).toBeUndefined();
  });

  it('runs a home’s drive out to the kerb its street is drawn with, turn bay and all', () => {
    // A crossroads at (12, 12); the home fronts the west arm alone, a tile back
    // from the stop line, where the bay is still opening.
    const arms = [8, 9, 10, 11, 13, 14, 15, 16];
    mirror.applyRoadDeltas([
      road(12, 12),
      ...arms.map((x) => road(x, 12)),
      ...arms.map((z) => road(12, z)),
    ]);
    const roadAt = (x: number, z: number): boolean => mirror.profileAt(x, z) !== null;
    const street = streetLookupOf(
      (x, z) => (roadAt(x, z) ? RoadTier.TwoLane : RoadTier.None),
      (x, z) => mirror.drawnProfileAt(x, z),
    );
    const detached: BuildingCatalogEntry = {
      ...plant,
      id: 'home',
      category: 'res',
      zone: ZoneType.ResLow,
      kind: 'detached',
      footprint: { w: 1, d: 2 },
    };
    const home: BuildingInstance = { ...instance(1, 10, 10), catalogId: 'home' };
    /** How far beyond the lot's edge each drive's dropped kerb reaches into the road tile. */
    const cutReach = (): number[] =>
      planHouseLot(home, detached, roadAt, street)!.drives.map((d) => -d.cut.v0);
    const kerbFromLot = (): number =>
      TILE_METERS / 2 - carriagewayHalfWidthOf(mirror.drawnProfileAt(10, 12)!);

    mirror.applyJunctions([
      { x: 12, z: 12, control: 'signal', warranted: 'signal', auto: true, turns: 0 },
    ]);
    const bayed = mirror.drawnProfileAt(10, 12)!;
    expect(bayed.pieces.some((p) => p.bay)).toBe(true);
    expect(cutReach().length).toBeGreaterThan(0);
    for (const reach of cutReach()) expect(reach).toBeCloseTo(kerbFromLot(), 6);

    // The control goes, the bay with it, and the same lookup runs the drive
    // back out to the plain street's kerb.
    mirror.applyJunctions([]);
    expect(mirror.drawnProfileAt(10, 12)).toEqual(mirror.ownProfileAt(10, 12));
    expect(kerbFromLot()).toBeGreaterThan(TILE_METERS / 2 - carriagewayHalfWidthOf(bayed) + 1e-6);
    for (const reach of cutReach()) expect(reach).toBeCloseTo(kerbFromLot(), 6);
  });
});

describe('ClientGridMirror — the turn bay of a corridor half', () => {
  const lane = (flow: 'fwd' | 'back') => ({ kind: 'travel' as const, width: 3.6, flow });
  const walk = { kind: 'sidewalk' as const, width: 1.9 };
  const divided: RoadProfile = {
    class: 'divided',
    pieces: [
      walk,
      lane('back'),
      lane('back'),
      lane('back'),
      { kind: 'median', width: 2 },
      lane('fwd'),
      lane('fwd'),
      lane('fwd'),
      walk,
    ],
  };
  const undivided: RoadProfile = {
    class: 'arterial',
    pieces: [
      walk,
      lane('back'),
      lane('back'),
      lane('back'),
      lane('fwd'),
      lane('fwd'),
      lane('fwd'),
      walk,
    ],
  };
  const ID = 40;
  const JZ = 10;
  const LEFT = 8;
  const RIGHT = 9;

  /** A corridor running south in columns 8 and 9, a street joining the east half at row 10, both halves signalled. */
  const build = (profile: RoadProfile, bothSides = true): ClientGridMirror => {
    const mirror = new ClientGridMirror(makeMap());
    mirror.applyRoadProfiles([{ id: ID, profile }]);
    const deltas = [];
    for (const [x, half] of [
      [LEFT, 'left'],
      [RIGHT, 'right'],
    ] as const) {
      for (let z = 2; z <= 18; z++) {
        const joins = z === JZ ? (x === LEFT && !bothSides ? 2 : 2 | 8) : 0;
        deltas.push({
          x,
          z,
          tier: RoadTier.Avenue,
          profile: ID,
          flow: storedFlow(RoadFlow.South, half),
          mask: (z === 2 ? 0 : 1) | (z === 18 ? 0 : 4) | joins,
          elevation: 0,
        });
      }
    }
    // A divided corridor opens its median only where a street meets both halves.
    for (let x = bothSides ? 3 : RIGHT + 1; x <= 14; x++) {
      if (x >= LEFT && x <= RIGHT) continue;
      deltas.push({
        x,
        z: JZ,
        tier: RoadTier.TwoLane,
        profile: RoadTier.TwoLane,
        flow: 0,
        mask: (x === 3 ? 0 : 8) | (x === 14 ? 0 : 2),
        elevation: 0,
      });
    }
    mirror.applyRoadDeltas(deltas);
    mirror.applyJunctions(
      [LEFT, RIGHT].map((x) => ({
        x,
        z: JZ,
        control: 'signal' as const,
        warranted: 'signal' as const,
        auto: true,
        turns: 0,
      })),
    );
    return mirror;
  };
  const bayed = (m: ClientGridMirror, x: number, z: number): boolean =>
    m.drawnProfileAt(x, z)!.pieces.some((p) => p.bay);

  for (const [name, profile] of [
    ['a divided corridor', divided],
    ['an undivided corridor', undivided],
  ] as const) {
    it(`gives each half of ${name} its bay on the end its lanes arrive at`, () => {
      const m = build(profile);
      // Drawn south, the west half's lanes run south and arrive from the north;
      // the east half's run north and arrive from the south.
      expect(bayed(m, LEFT, JZ - 1)).toBe(true);
      expect(bayed(m, LEFT, JZ + 1)).toBe(false);
      expect(bayed(m, RIGHT, JZ + 1)).toBe(true);
      expect(bayed(m, RIGHT, JZ - 1)).toBe(false);
    });
  }
});

describe('ClientGridMirror — a road passing over another', () => {
  /**
   * A motorway down x = 10 and a street overpass along z = 9: approaches at
   * 2, 4 and 6 m, the crossing's own road on the over layer at 7 m. The map's
   * ground is 3 m everywhere.
   */
  function overpass(): ClientGridMirror {
    const mirror = new ClientGridMirror(makeMap());
    const deltas = [];
    for (let z = 2; z <= 17; z++) {
      deltas.push({
        x: 10,
        z,
        tier: RoadTier.Highway,
        mask: 1 | 4,
        elevation: 0,
        profile: 3,
        flow: RoadFlow.South,
      });
    }
    const decks: [number, number][] = [
      [6, 0],
      [7, 2],
      [8, 4],
      [9, 6],
      [11, 6],
      [12, 4],
      [13, 2],
      [14, 0],
    ];
    for (const [x, elevation] of decks) {
      deltas.push({
        x,
        z: 9,
        tier: RoadTier.TwoLane,
        mask: 2 | 8,
        elevation,
        profile: 1,
        flow: RoadFlow.East,
      });
    }
    const c = deltas.findIndex((d) => d.x === 10 && d.z === 9);
    deltas[c] = {
      ...deltas[c]!,
      over: { tier: RoadTier.TwoLane, profile: 1, flow: RoadFlow.East, elevation: 7, mask: 2 | 8 },
    };
    mirror.applyRoadDeltas(deltas);
    return mirror;
  }
  const centre = (t: number): number => (t + 0.5) * TILE_METERS;

  it('holds the road passing over from the delta, and lets it go when a delta drops it', () => {
    const mirror = overpass();
    expect(mirror.overRoadAt(10, 9)?.elevation).toBe(7);
    // The layer a road off the grid is planned against says the same.
    expect(mirror.overTier[9 * mirror.size + 10]).toBe(RoadTier.TwoLane);
    mirror.applyRoadDeltas([
      {
        x: 10,
        z: 9,
        tier: RoadTier.Highway,
        mask: 1 | 4,
        elevation: 0,
        profile: 3,
        flow: RoadFlow.South,
      },
    ]);
    expect(mirror.overRoadAt(10, 9)).toBeNull();
    expect(mirror.overTier[9 * mirror.size + 10]).toBe(0);
  });

  it('climbs an approach into the overpass rather than down to the road beneath', () => {
    const mirror = overpass();
    // Three quarters of the way across the last approach, toward the crossing.
    const y = mirror.deckSurfaceAt(centre(9) + 0.5 * TILE_METERS * 0.5, centre(9));
    expect(y).toBeGreaterThan(3 + 6);
  });

  it('gives the road passing over its own surface through the crossing', () => {
    const mirror = overpass();
    expect(mirror.overSurfaceAt(centre(10), centre(9), 10, 9)).toBeCloseTo(3 + 7, 6);
    // And the road beneath keeps the ground there.
    expect(mirror.deckSurfaceAt(centre(10), centre(9)) ?? 3).toBeCloseTo(3, 6);
  });

  it('lists the crossing as a deck of its own, which no pier stands under', () => {
    const decks = overpass().deckTiles();
    const crossing = decks.filter((d) => d.x === 10 && d.z === 9);
    expect(crossing).toHaveLength(1);
    expect(crossing[0]).toMatchObject({ tier: RoadTier.TwoLane, mask: 2 | 8, crossing: true });
    expect(crossing[0]!.deckY).toBeCloseTo(10, 6);
  });

  it('tells the approach walk the road beneath is no junction', () => {
    expect(overpass().approachAt(10, 8)).toBeUndefined();
  });
});

describe('ClientGridMirror — what a car on a crossing tile drives on', () => {
  it('rides the overpass heading along its line, and the road beneath heading across it', () => {
    const mirror = new ClientGridMirror(makeMap());
    mirror.applyRoadDeltas([
      {
        x: 10,
        z: 8,
        tier: RoadTier.Highway,
        mask: 1 | 4,
        elevation: 0,
        profile: 3,
        flow: RoadFlow.South,
      },
      {
        x: 10,
        z: 9,
        tier: RoadTier.Highway,
        mask: 1 | 4,
        elevation: 0,
        profile: 3,
        flow: RoadFlow.South,
        over: {
          tier: RoadTier.TwoLane,
          profile: 1,
          flow: RoadFlow.East,
          elevation: 7,
          mask: 2 | 8,
        },
      },
      {
        x: 9,
        z: 9,
        tier: RoadTier.TwoLane,
        mask: 2 | 8,
        elevation: 7,
        profile: 1,
        flow: RoadFlow.East,
      },
      {
        x: 11,
        z: 9,
        tier: RoadTier.TwoLane,
        mask: 2 | 8,
        elevation: 7,
        profile: 1,
        flow: RoadFlow.East,
      },
    ]);
    const cx = (10 + 0.5) * TILE_METERS;
    const cz = (9 + 0.5) * TILE_METERS;
    expect(mirror.vehicleSurfaceAt(cx, cz, true)).toBeCloseTo(3 + 7, 6); // along x: the overpass
    expect(mirror.vehicleSurfaceAt(cx, cz, false) ?? 3).toBeCloseTo(3, 6); // along z: the motorway
  });
});

describe('ClientGridMirror — a building on a framed parcel', () => {
  it('stamps the tiles its frame claims, as the worker did, and clears them all on remove', () => {
    const mirror = new ClientGridMirror(makeMap());
    const frame = { x: 210, z: 190, heading: Math.PI / 6 };
    const tiles = claimedTiles(frame, 2 * TILE_METERS, TILE_METERS, SIZE);
    expect(tiles.length).toBeGreaterThan(2);
    const framed = { ...instance(5, tiles[0]!.x, tiles[0]!.z, 0), frame };
    mirror.applyBuildingDelta({ added: [framed], removed: [], updated: [] }, entryFor);
    for (const t of tiles) expect(mirror.buildingId[t.z * SIZE + t.x]).toBe(5);
    expect(Array.from(mirror.buildingId).filter((v) => v === 5)).toHaveLength(tiles.length);

    mirror.applyBuildingDelta({ added: [], removed: [5], updated: [] }, entryFor);
    expect(mirror.buildingId.every((v) => v === 0)).toBe(true);
  });
});

describe('ClientGridMirror — where a street leaves a junction on the ground and climbs', () => {
  // A crossroads on the ground at x = 5, its street climbing east from the next
  // tile: 2 m at x = 6 and 4 m at x = 7, over ground 3 m up.
  function climb(): ClientGridMirror {
    const mirror = new ClientGridMirror(makeMap());
    const street = (x: number, mask: number, elevation: number) => ({
      x,
      z: 9,
      tier: RoadTier.TwoLane,
      mask,
      elevation,
      profile: 1,
      flow: RoadFlow.East,
    });
    const arm = (z: number, mask: number) => ({
      x: 5,
      z,
      tier: RoadTier.TwoLane,
      mask,
      elevation: 0,
      profile: 1,
      flow: RoadFlow.South,
    });
    mirror.applyRoadDeltas([
      street(4, 2, 0),
      street(5, 1 | 2 | 4 | 8, 0),
      street(6, 2 | 8, 2),
      street(7, 2 | 8, 4),
      street(8, 2 | 8, 4),
      arm(8, 1 | 4),
      arm(10, 1 | 4),
    ]);
    return mirror;
  }
  const edge = 6 * TILE_METERS;
  const at = (mirror: ClientGridMirror, dx: number): number =>
    mirror.deckSurfaceAt(edge + dx, 9.5 * TILE_METERS) ?? NaN;

  it('has no step where the junction ends and the climb begins', () => {
    const mirror = climb();
    expect(Math.abs(at(mirror, 0.01) - at(mirror, -0.01))).toBeLessThan(0.05);
  });

  it('keeps the junction level where its arms meet it, and rises over the rest of it toward the deck', () => {
    const mirror = climb();
    const centre = 5.5 * TILE_METERS;
    expect(mirror.deckSurfaceAt(centre, 9.5 * TILE_METERS)).toBeCloseTo(3, 6);
    expect(mirror.deckSurfaceAt(centre + 2, 9.5 * TILE_METERS)).toBeCloseTo(3, 6);
    expect(at(mirror, -0.01)).toBeGreaterThan(3.5);
    expect(at(mirror, -0.01)).toBeLessThan(at(mirror, 5));
  });

  it('is the same for the road a car drives on', () => {
    const mirror = climb();
    expect(mirror.vehicleSurfaceAt(edge - 0.01, 9.5 * TILE_METERS, true)).toBeCloseTo(
      at(mirror, -0.01),
      6,
    );
  });
});
