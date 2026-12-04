import { describe, expect, it } from 'vitest';
import { SEWER_MILESTONE, TICKS_PER_YEAR, tileIndex } from '../shared/constants';
import { BuildingState, FieldId, Problem, RoadTier, ZoneType } from '../shared/types';
import type {
  BuildingCatalogEntry,
  BuildingInstance,
  BuildingKind,
  DemandLevels,
  FarmKind,
  GridState,
  ParcelFrame,
} from '../shared/types';
import { SoilGrade } from '../shared/soil';
import { BuildingRegistry } from './buildings';
import {
  CONVERSION_CHANCE_PER_PASS,
  GROWTH_INTERVAL,
  GrowthSystem,
  UNLIMITED_ROOM,
  UNMETERED_SUPPLY,
  ABANDONED_CLEAR_DEMAND,
  type GrowthRoom,
  ABANDONED_MIN_PASSES,
  drawKind,
  drawShop,
  farmKindFor,
  footprintsOf,
  lotGrade,
  spawnCandidates,
  withinRoom,
} from './growth';
import { recomputeUtilities } from './network';
import type { GrowthSupply, Rng } from './growth';
import { gridKerbSurroundings } from './kerbsurroundings';
import type { KerbSurroundings } from '../shared/kerblayout';
import {
  composeProfile,
  FIRST_CUSTOM_PROFILE_ID,
  NO_EDITS,
  presetProfileForTier,
  type SideChoice,
} from '../shared/roadprofile';
import type { ParkingStyle, RoadProfile } from '../shared/types';
import { createGrid, setZones } from '../world/grid';
import { deriveRoadFootprint } from '../world/freeroads';
import { addNode, addSegment, createRoadNetwork } from '../world/roadnet';
import { claimedTiles } from '../shared/lotframe';
import { TILE_METERS } from '../shared/constants';
import {
  parcelsAnchoredAt,
  platOf,
  platSourceOf,
  runsAlongKerbs,
  takesFrontageLots,
  takesWholeParcels,
} from '../world/plat';
import type { PlatSource } from '../world/plat';
import { garageFor } from '../shared/garage';
import catalogData from '../data/catalog.json';

function makeGrid(): GridState {
  return createGrid();
}

/** Stamps road/power/water/sewer/zone directly at (x, z) -- and only there. */
function serviceTile(g: GridState, x: number, z: number, zone: ZoneType): void {
  const idx = tileIndex(x, z);
  g.zone[idx] = zone;
  g.power[idx] = 1;
  g.watered[idx] = 1;
  g.sewered[idx] = 1;
  g.roadTier[idx] = RoadTier.TwoLane;
}

/** Zone + power + water + an adjacent road -- keeps an already-placed grown
 *  building free of NoPower/NoWater/NoRoad problems, on land zoned for it,
 *  so level-up tests aren't confounded by an incidental abandonment streak. */
function keepServiced(g: GridState, x: number, z: number, zone: ZoneType = ZoneType.ResLow): void {
  const idx = tileIndex(x, z);
  g.zone[idx] = zone;
  g.power[idx] = 1;
  g.watered[idx] = 1;
  g.sewered[idx] = 1;
  g.roadTier[idx] = RoadTier.TwoLane;
}

function constantRng(value: number): Rng {
  const self: Rng = {
    next: () => value,
    int: (maxExclusive: number) => Math.floor(value * maxExclusive),
    range: (a: number, b: number) => a + value * (b - a),
    fork: () => constantRng(value),
  };
  return self;
}

function mulberry32(seed: number): () => number {
  let a = seed >>> 0;
  return (): number => {
    a = (a + 0x6d2b79f5) | 0;
    let t = Math.imul(a ^ (a >>> 15), 1 | a);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

function seededRng(seed: number): Rng {
  const rand = mulberry32(seed);
  const self: Rng = {
    next: () => rand(),
    int: (maxExclusive: number) => Math.floor(rand() * maxExclusive),
    range: (a: number, b: number) => a + rand() * (b - a),
    fork: (streamId: number) => seededRng(seed + streamId + 1),
  };
  return self;
}

const alwaysTrue = (): boolean => true;

const neutralDemand: DemandLevels = { res: 0.5, com: 0.5, ind: 0.5 };

const resL1: BuildingCatalogEntry = {
  id: 'res-l1',
  name: 'House',
  category: 'res',
  zone: ZoneType.ResLow,
  kind: 'detached',
  level: 1,
  footprint: { w: 1, d: 1 },
  height: 5,
  color: 0x336633,
  residents: 4,
  powerUse: 0.1,
  waterUse: 0.1,
  cost: 0,
  upkeep: 0,
  unlockMilestone: 0,
};

const resL2: BuildingCatalogEntry = {
  ...resL1,
  id: 'res-l2',
  name: 'Bigger House',
  level: 2,
  residents: 8,
};

const resL3: BuildingCatalogEntry = {
  ...resL1,
  id: 'res-l3',
  name: 'Tower',
  level: 3,
  residents: 16,
};

const growthCatalog: BuildingCatalogEntry[] = [resL1, resL2, resL3];

// New city-builder zones: ResMediumRow(6)/ResMedium(7)/Mixed(8).
// Milestone gates: row housing M1, medium M2, mixed M3.
const resMediumRowL1: BuildingCatalogEntry = {
  id: 'res-medium-row-l1',
  name: 'Row House',
  category: 'res',
  zone: ZoneType.ResMediumRow,
  kind: 'townhouse',
  level: 1,
  footprint: { w: 1, d: 2 },
  height: 7,
  color: 0x6db85d,
  residents: 8,
  powerUse: 0.2,
  waterUse: 0.5,
  cost: 0,
  upkeep: 0,
  unlockMilestone: 1,
};

const resMediumL1: BuildingCatalogEntry = {
  id: 'res-medium-l1',
  name: 'Low Apartments',
  category: 'res',
  zone: ZoneType.ResMedium,
  kind: 'garden',
  level: 1,
  footprint: { w: 2, d: 2 },
  height: 14,
  color: 0x3f9a6a,
  residents: 30,
  powerUse: 0.6,
  waterUse: 1.8,
  cost: 0,
  upkeep: 0,
  unlockMilestone: 2,
};

const mixedL1: BuildingCatalogEntry = {
  id: 'mixed-l1',
  name: 'Shopfront Flats',
  category: 'res',
  zone: ZoneType.Mixed,
  kind: 'mixed',
  level: 1,
  footprint: { w: 2, d: 2 },
  height: 18,
  color: 0x2f7d8c,
  residents: 30,
  jobs: 12,
  powerUse: 0.9,
  waterUse: 2.2,
  cost: 0,
  upkeep: 0,
  unlockMilestone: 3,
};

const expandedZonesCatalog: BuildingCatalogEntry[] = [resL1, resMediumRowL1, resMediumL1, mixedL1];

describe('GrowthSystem', () => {
  describe('spawn gating', () => {
    it('does not spawn when there is no road within range', () => {
      const g = makeGrid();
      const idx = tileIndex(0, 0);
      g.zone[idx] = ZoneType.ResLow;
      g.power[idx] = 1;
      g.watered[idx] = 1;
      g.sewered[idx] = 1;
      // roadTier left at 0 everywhere.
      const registry = new BuildingRegistry(growthCatalog);
      const growth = new GrowthSystem(growthCatalog, constantRng(0), alwaysTrue);

      const delta = growth.tick(g, registry, neutralDemand, 0, 0);
      expect(delta.added).toEqual([]);
      expect(registry.all()).toHaveLength(0);
    });

    it('does not spawn when the tile has no power', () => {
      const g = makeGrid();
      serviceTile(g, 0, 0, ZoneType.ResLow);
      g.power[tileIndex(0, 0)] = 0;
      const registry = new BuildingRegistry(growthCatalog);
      const growth = new GrowthSystem(growthCatalog, constantRng(0), alwaysTrue);

      const delta = growth.tick(g, registry, neutralDemand, 0, 0);
      expect(delta.added).toEqual([]);
      expect(registry.all()).toHaveLength(0);
    });

    it('does not spawn where no drain reaches once the town is off septic tanks, since its sewage would have nowhere to go', () => {
      const g = makeGrid();
      serviceTile(g, 0, 0, ZoneType.ResLow);
      g.sewered[tileIndex(0, 0)] = 0;
      const registry = new BuildingRegistry(growthCatalog);
      const growth = new GrowthSystem(growthCatalog, constantRng(0), alwaysTrue);

      const delta = growth.tick(g, registry, neutralDemand, SEWER_MILESTONE, 0);
      expect(delta.added).toEqual([]);
      expect(registry.all()).toHaveLength(0);
    });

    it('spawns with no drain anywhere while the town is still on septic tanks, and flags nothing for it', () => {
      const g = makeGrid();
      serviceTile(g, 0, 0, ZoneType.ResLow);
      g.sewered[tileIndex(0, 0)] = 0;
      const registry = new BuildingRegistry(growthCatalog);
      const growth = new GrowthSystem(growthCatalog, constantRng(0), alwaysTrue);

      const delta = growth.tick(g, registry, neutralDemand, SEWER_MILESTONE - 1, 0);
      expect(delta.added).toHaveLength(1);
      const house = registry.all()[0]!;
      house.state = BuildingState.Active;
      growth.tick(g, registry, neutralDemand, SEWER_MILESTONE - 1, 10); // the next growth pass
      expect(house.problems & Problem.NoSewer).toBe(0);
    });

    it('does not spawn when the tile has no water', () => {
      const g = makeGrid();
      serviceTile(g, 0, 0, ZoneType.ResLow);
      g.watered[tileIndex(0, 0)] = 0;
      const registry = new BuildingRegistry(growthCatalog);
      const growth = new GrowthSystem(growthCatalog, constantRng(0), alwaysTrue);

      const delta = growth.tick(g, registry, neutralDemand, 0, 0);
      expect(delta.added).toEqual([]);
      expect(registry.all()).toHaveLength(0);
    });

    it('does not spawn when sector demand is not positive', () => {
      const g = makeGrid();
      serviceTile(g, 0, 0, ZoneType.ResLow);
      const registry = new BuildingRegistry(growthCatalog);
      const growth = new GrowthSystem(growthCatalog, constantRng(0), alwaysTrue);

      const zeroDemand: DemandLevels = { res: 0, com: 0, ind: 0 };
      const delta = growth.tick(g, registry, zeroDemand, 0, 0);
      expect(delta.added).toEqual([]);
      expect(registry.all()).toHaveLength(0);
    });
  });

  it('spawns Constructing buildings deterministically across a serviced strip with a seeded rng', () => {
    const g = makeGrid();
    for (let x = 0; x < 5; x++) {
      serviceTile(g, x, 0, ZoneType.ResLow);
    }
    g.fields[FieldId.LandValue]!.fill(255); // desirability at its max
    const registry = new BuildingRegistry(growthCatalog);
    // demand=1 * desirability=1 => spawn probability is exactly 1: deterministic
    // regardless of the specific seeded values the rng happens to produce.
    const fullResDemand: DemandLevels = { res: 1, com: 0, ind: 0 };
    const growth = new GrowthSystem(growthCatalog, seededRng(20260721), alwaysTrue);

    // The scanner strides through the grid rather than covering it every
    // pass; run enough GROWTH_INTERVAL-spaced passes to guarantee every
    // tile in the small strip has had a turn.
    for (let pass = 0; pass < 40; pass++) {
      growth.tick(g, registry, fullResDemand, 0, pass * 10);
    }

    expect(registry.all()).toHaveLength(5);
    for (let x = 0; x < 5; x++) {
      const inst = registry.get(g.buildingId[tileIndex(x, 0)]!);
      expect(inst).toBeDefined();
      expect(inst!.catalogId).toBe('res-l1');
      expect(inst!.state).toBe(BuildingState.Constructing);
    }
  });

  it('transitions a Constructing building to Active after exactly CONSTRUCTION_TICKS ticks', () => {
    const g = makeGrid();
    serviceTile(g, 0, 0, ZoneType.ResLow);
    // Land value is deliberately left at its default (0, well under the L2
    // threshold of 140): a constantRng(0) spawn only needs probability > 0
    // to fire deterministically, and keeping land value low means the
    // resulting Active building isn't *also* eligible to level up on the
    // same tick that finishes construction, which would confound this test.
    const registry = new BuildingRegistry(growthCatalog);
    const fullResDemand: DemandLevels = { res: 1, com: 0, ind: 0 };
    const growth = new GrowthSystem(growthCatalog, constantRng(0), alwaysTrue);

    const spawnDelta = growth.tick(g, registry, fullResDemand, 0, 0);
    expect(spawnDelta.added).toHaveLength(1);
    const id = spawnDelta.added[0]!.id;
    expect(registry.get(id)!.state).toBe(BuildingState.Constructing);

    for (let t = 1; t < 100; t++) {
      const delta = growth.tick(g, registry, fullResDemand, 0, t);
      expect(registry.get(id)!.state).toBe(BuildingState.Constructing);
      // Only a step of progress is ever reported while it goes up, never a state change.
      for (const b of delta.updated.filter((u) => u.id === id)) {
        expect(b.state).toBe(BuildingState.Constructing);
        expect(b.progress).toBeGreaterThan(0);
        expect(b.progress).toBeLessThan(1);
      }
    }

    const finishDelta = growth.tick(g, registry, fullResDemand, 0, 100);
    expect(registry.get(id)!.state).toBe(BuildingState.Active);
    expect(finishDelta.updated).toHaveLength(1);
    expect(finishDelta.updated[0]!.id).toBe(id);
    expect(finishDelta.updated[0]!.state).toBe(BuildingState.Active);
    expect(finishDelta.added).toEqual([]);
    expect(finishDelta.removed).toEqual([]);
  });

  describe('the dev hold on construction', () => {
    const fullResDemand: DemandLevels = { res: 1, com: 0, ind: 0 };
    const strip = (): GridState => {
      const g = makeGrid();
      for (let x = 0; x < 5; x++) serviceTile(g, x, 0, ZoneType.ResLow);
      g.fields[FieldId.LandValue]!.fill(255);
      return g;
    };

    it('keeps a building under construction while held and finishes it on schedule once released', () => {
      const g = makeGrid();
      serviceTile(g, 0, 0, ZoneType.ResLow);
      const registry = new BuildingRegistry(growthCatalog);
      const growth = new GrowthSystem(growthCatalog, constantRng(0), alwaysTrue);
      const id = growth.tick(g, registry, fullResDemand, 0, 0).added[0]!.id;
      for (let t = 1; t <= 40; t++) growth.tick(g, registry, fullResDemand, 0, t);
      growth.holdConstruction = true;
      for (let t = 41; t <= 400; t++) growth.tick(g, registry, fullResDemand, 0, t);
      expect(registry.get(id)!.state).toBe(BuildingState.Constructing);
      growth.holdConstruction = false;
      // 40 of the 100 ticks were spent before the hold: 60 remain.
      for (let t = 401; t < 460; t++) growth.tick(g, registry, fullResDemand, 0, t);
      expect(registry.get(id)!.state).toBe(BuildingState.Constructing);
      growth.tick(g, registry, fullResDemand, 0, 460);
      expect(registry.get(id)!.state).toBe(BuildingState.Active);
    });

    it('reports how far a building has got, a step at a time, and drops it when it finishes', () => {
      const g = makeGrid();
      serviceTile(g, 0, 0, ZoneType.ResLow);
      const registry = new BuildingRegistry(growthCatalog);
      const growth = new GrowthSystem(growthCatalog, constantRng(0), alwaysTrue);
      const placed = growth.tick(g, registry, fullResDemand, 0, 0).added[0]!;
      expect(placed.progress ?? 0).toBe(0);
      const seen: number[] = [];
      for (let t = 1; t <= 100; t++) {
        const delta = growth.tick(g, registry, fullResDemand, 0, t);
        for (const u of delta.updated) {
          if (u.id === placed.id && u.progress !== undefined) seen.push(u.progress);
        }
      }
      // Only where the drawn site changes: the three stage boundaries and the frame's lifts,
      // never one a tick (at most 3 + 5 for the tallest).
      expect(seen.length).toBeGreaterThanOrEqual(3);
      expect(seen.length).toBeLessThanOrEqual(3 + 5);
      expect(seen).toEqual([...seen].sort((a, b) => a - b));
      expect(new Set(seen).size).toBe(seen.length);
      expect(Math.max(...seen)).toBeLessThan(1);
      expect(registry.get(placed.id)!.state).toBe(BuildingState.Active);
      expect(registry.get(placed.id)!.progress).toBeUndefined();
    });

    it('sets every building to the asked progress for a dev tool', () => {
      const g = makeGrid();
      serviceTile(g, 0, 0, ZoneType.ResLow);
      const registry = new BuildingRegistry(growthCatalog);
      const growth = new GrowthSystem(growthCatalog, constantRng(0), alwaysTrue);
      const id = growth.tick(g, registry, fullResDemand, 0, 0).added[0]!.id;
      const moved = growth.setConstructionProgress(registry, 0.5);
      expect(moved.map((b) => b.id)).toEqual([id]);
      expect(registry.get(id)!.progress).toBe(0.5);
      // Half of the hundred ticks remain.
      for (let t = 1; t < 50; t++) growth.tick(g, registry, fullResDemand, 0, t);
      expect(registry.get(id)!.state).toBe(BuildingState.Constructing);
      growth.tick(g, registry, fullResDemand, 0, 50);
      expect(registry.get(id)!.state).toBe(BuildingState.Active);
    });

    it('a hold that is set and released changes nothing, tick for tick', () => {
      const run = (toggle: boolean): string[] => {
        const g = strip();
        const registry = new BuildingRegistry(growthCatalog);
        const growth = new GrowthSystem(growthCatalog, seededRng(20260721), alwaysTrue);
        if (toggle) {
          growth.holdConstruction = true;
          growth.holdConstruction = false;
        }
        const log: string[] = [];
        for (let t = 0; t < 400; t++) {
          log.push(JSON.stringify(growth.tick(g, registry, fullResDemand, 0, t)));
        }
        log.push(JSON.stringify(registry.all()));
        return log;
      };
      expect(run(true)).toEqual(run(false));
    });
  });

  describe('level up', () => {
    it('levels up an Active building once land value clears the L2 threshold', () => {
      const g = makeGrid();
      const registry = new BuildingRegistry(growthCatalog);
      const original = registry.place(g, resL1, 5, 5, 0, BuildingState.Active)!;
      keepServiced(g, 5, 5);
      g.fields[FieldId.LandValue]![tileIndex(5, 5)] = 200; // > 140 threshold
      const growth = new GrowthSystem(growthCatalog, constantRng(0), alwaysTrue);

      const delta = growth.tick(g, registry, neutralDemand, 0, 0);

      expect(delta.removed).toEqual([original.id]);
      expect(delta.added).toHaveLength(1);
      const grown = delta.added[0]!;
      expect(grown.catalogId).toBe('res-l2');
      expect(grown.level).toBe(2);
      expect(grown.state).toBe(BuildingState.Constructing);
      expect(grown.x).toBe(5);
      expect(grown.z).toBe(5);

      expect(registry.get(original.id)).toBeUndefined();
      expect(registry.get(grown.id)!.catalogId).toBe('res-l2');
      expect(g.buildingId[tileIndex(5, 5)]).toBe(grown.id);
    });

    it('rebuilds a levelled-up home full: the old building’s vacancies do not carry over', () => {
      const g = makeGrid();
      const registry = new BuildingRegistry(growthCatalog);
      const original = registry.place(g, resL1, 5, 5, 0, BuildingState.Active)!;
      original.vacancies = 3;
      keepServiced(g, 5, 5);
      g.fields[FieldId.LandValue]![tileIndex(5, 5)] = 200;
      const growth = new GrowthSystem(growthCatalog, constantRng(0), alwaysTrue);

      const grown = growth.tick(g, registry, neutralDemand, 0, 0).added[0]!;
      expect(grown.vacancies).toBeUndefined();

      // It finishes construction full too, whatever it was holding.
      grown.vacancies = 2;
      for (let t = 1; t <= 100; t++) growth.tick(g, registry, neutralDemand, 0, t);
      expect(registry.get(grown.id)!.state).toBe(BuildingState.Active);
      expect(registry.get(grown.id)!.vacancies).toBeUndefined();
    });

    it('does not level up when land value is below the threshold', () => {
      const g = makeGrid();
      const registry = new BuildingRegistry(growthCatalog);
      const original = registry.place(g, resL1, 5, 5, 0, BuildingState.Active)!;
      keepServiced(g, 5, 5);
      g.fields[FieldId.LandValue]![tileIndex(5, 5)] = 50; // <= 140 threshold
      const growth = new GrowthSystem(growthCatalog, constantRng(0), alwaysTrue);

      const delta = growth.tick(g, registry, neutralDemand, 0, 0);

      expect(delta.added).toEqual([]);
      expect(delta.removed).toEqual([]);
      expect(registry.get(original.id)!.level).toBe(1);
      expect(registry.get(original.id)!.state).toBe(BuildingState.Active);
      expect(g.buildingId[tileIndex(5, 5)]).toBe(original.id);
    });

    it('requires education > 60 for a res building to reach L3, on top of land value', () => {
      const g = makeGrid();
      const registry = new BuildingRegistry(growthCatalog);
      const original = registry.place(g, resL2, 8, 8, 0, BuildingState.Active)!;
      keepServiced(g, 8, 8);
      g.fields[FieldId.LandValue]![tileIndex(8, 8)] = 220; // > 190 threshold
      g.fields[FieldId.Education]![tileIndex(8, 8)] = 30; // <= 60: not enough
      const growth = new GrowthSystem(growthCatalog, constantRng(0), alwaysTrue);

      const blockedDelta = growth.tick(g, registry, neutralDemand, 0, 0);
      expect(blockedDelta.added).toEqual([]);
      expect(registry.get(original.id)!.level).toBe(2);

      g.fields[FieldId.Education]![tileIndex(8, 8)] = 90; // now clears the L3 gate
      const grownDelta = growth.tick(g, registry, neutralDemand, 0, 10);
      expect(grownDelta.added).toHaveLength(1);
      expect(grownDelta.added[0]!.catalogId).toBe('res-l3');
      expect(grownDelta.added[0]!.level).toBe(3);
    });

    it('does not level up when the larger footprint is blocked by a neighboring building', () => {
      const blockedCatalog: BuildingCatalogEntry[] = [
        resL1,
        { ...resL1, id: 'res-l2-wide', level: 2, footprint: { w: 2, d: 2 } },
      ];
      const g = makeGrid();
      const registry = new BuildingRegistry(blockedCatalog);
      const original = registry.place(g, resL1, 5, 5, 0, BuildingState.Active)!;
      const neighbor = registry.place(g, resL1, 6, 6, 0, BuildingState.Active)!;
      keepServiced(g, 5, 5);
      keepServiced(g, 6, 6);
      g.fields[FieldId.LandValue]![tileIndex(5, 5)] = 200;
      const growth = new GrowthSystem(blockedCatalog, constantRng(0), alwaysTrue);
      const neighborId = neighbor.id;
      const neighborSnapshot = { ...neighbor };

      const delta = growth.tick(g, registry, neutralDemand, 0, 0);

      expect(delta.added).toEqual([]);
      expect(delta.removed).toEqual([]);
      expect(registry.get(original.id)!.level).toBe(1);
      expect(registry.get(original.id)!.state).toBe(BuildingState.Active);
      expect(g.buildingId[tileIndex(5, 5)]).toBe(original.id);
      expect(g.buildingId[tileIndex(6, 6)]).toBe(neighborId);
      expect(registry.get(neighborId)).toEqual(neighborSnapshot);
    });
  });

  describe('problems & abandonment', () => {
    it('flags NoPower, abandons after 3 consecutive passes, then recovers once power returns', () => {
      const g = makeGrid();
      const registry = new BuildingRegistry(growthCatalog);
      const inst = registry.place(g, resL1, 3, 3, 0, BuildingState.Active)!;
      const idx = tileIndex(3, 3);
      g.watered[idx] = 1;
      g.sewered[idx] = 1;
      g.roadTier[idx] = RoadTier.TwoLane;
      g.power[idx] = 0; // persistently unpowered
      const growth = new GrowthSystem(growthCatalog, constantRng(0), alwaysTrue);

      const pass1 = growth.tick(g, registry, neutralDemand, 0, 0);
      expect(registry.get(inst.id)!.state).toBe(BuildingState.Active);
      expect(pass1.updated.find((b) => b.id === inst.id)?.problems).toBe(1 /* Problem.NoPower */);

      const pass2 = growth.tick(g, registry, neutralDemand, 0, 10);
      expect(registry.get(inst.id)!.state).toBe(BuildingState.Active);
      expect(pass2.removed).toEqual([]);

      const pass3 = growth.tick(g, registry, neutralDemand, 0, 20);
      expect(registry.get(inst.id)!.state).toBe(BuildingState.Abandoned);
      expect(
        pass3.updated.some((b) => b.id === inst.id && b.state === BuildingState.Abandoned),
      ).toBe(true);

      // Recovery: power comes back.
      g.power[idx] = 1;
      const recoveryPass = growth.tick(g, registry, neutralDemand, 0, 30);
      expect(registry.get(inst.id)!.state).toBe(BuildingState.Active);
      const recovered = recoveryPass.updated.find((b) => b.id === inst.id);
      expect(recovered).toBeDefined();
      expect(recovered!.state).toBe(BuildingState.Active);
      expect(recovered!.problems & 1).toBe(0); // NoPower bit cleared
    });

    it('flags LowDemand on a shrinking city’s homes and abandons none of them', () => {
      const g = makeGrid();
      const registry = new BuildingRegistry(growthCatalog);
      const homes = [3, 6, 9].map((x) => {
        const inst = registry.place(g, resL1, x, 3, 0, BuildingState.Active)!;
        inst.vacancies = 3;
        keepServiced(g, x, 3);
        return inst;
      });
      const shrinking: DemandLevels = { res: -1, com: -1, ind: -1 };
      const growth = new GrowthSystem(growthCatalog, constantRng(0), alwaysTrue);

      for (let pass = 0; pass < 40; pass++) growth.tick(g, registry, shrinking, 0, pass * 10);

      for (const home of homes) {
        const now = registry.get(home.id)!;
        expect(now.state).toBe(BuildingState.Active);
        expect(now.problems & Problem.LowDemand).toBe(Problem.LowDemand);
        expect(now.vacancies).toBe(3);
      }
    });

    it('flags LowDemand only when the sector’s bar is empty: a tenth over what the town supports', () => {
      const flagged = (res: number): boolean => {
        const g = makeGrid();
        const registry = new BuildingRegistry(growthCatalog);
        const inst = registry.place(g, resL1, 3, 3, 0, BuildingState.Active)!;
        keepServiced(g, 3, 3);
        const growth = new GrowthSystem(growthCatalog, constantRng(0), alwaysTrue);
        for (let pass = 0; pass < 5; pass++) {
          growth.tick(g, registry, { res, com: 0, ind: 0 }, 0, pass * 10);
        }
        return (registry.get(inst.id)!.problems & Problem.LowDemand) !== 0;
      };
      expect(flagged(-0.5)).toBe(false); // 5% over on the narrow scale
      expect(flagged(-0.95)).toBe(false);
      expect(flagged(-1)).toBe(true);
    });

    /** An unpowered home abandoned after three passes at the given demand. */
    function abandonedHome(demand: DemandLevels) {
      const g = makeGrid();
      const registry = new BuildingRegistry(growthCatalog);
      const inst = registry.place(g, resL1, 3, 3, 0, BuildingState.Active)!;
      const idx = tileIndex(3, 3);
      g.watered[idx] = 1;
      g.sewered[idx] = 1;
      g.roadTier[idx] = RoadTier.TwoLane;
      g.power[idx] = 0;
      const growth = new GrowthSystem(growthCatalog, constantRng(0), alwaysTrue);
      for (let tickNo = 0; tickNo <= 20; tickNo += 10) growth.tick(g, registry, demand, 0, tickNo);
      expect(registry.get(inst.id)!.state).toBe(BuildingState.Abandoned);
      return { g, registry, inst, idx, growth };
    }
    const lowDemand: DemandLevels = { res: ABANDONED_CLEAR_DEMAND - 0.1, com: 0, ind: 0 };
    const highDemand: DemandLevels = { res: ABANDONED_CLEAR_DEMAND, com: 0, ind: 0 };

    it('leaves an abandoned building standing for as long as its zone’s demand is low', () => {
      const { g, registry, inst, idx, growth } = abandonedHome(lowDemand);

      for (let pass = 0; pass < 50; pass++) {
        const delta = growth.tick(g, registry, lowDemand, 0, 30 + pass * 10);
        expect(delta.removed).toEqual([]);
      }
      expect(registry.get(inst.id)!.state).toBe(BuildingState.Abandoned);
      expect(g.buildingId[idx]).toBe(inst.id);
    });

    it('stands for the minimum passes at high demand, then demolishes it on the next', () => {
      const { g, registry, inst, idx, growth } = abandonedHome(highDemand);

      for (let pass = 1; pass < ABANDONED_MIN_PASSES; pass++) {
        const delta = growth.tick(g, registry, highDemand, 0, 20 + pass * 10);
        expect(delta.removed).toEqual([]);
        expect(registry.get(inst.id)).toBeDefined();
      }
      const delta = growth.tick(g, registry, highDemand, 0, 20 + ABANDONED_MIN_PASSES * 10);

      expect(delta.removed).toEqual([inst.id]);
      expect(registry.get(inst.id)).toBeUndefined();
      expect(g.buildingId[idx]).toBe(0);
    });

    it.each([
      ['low', lowDemand],
      ['high', highDemand],
    ])('reopens an abandoned building when power returns, at %s demand', (_name, demand) => {
      const { g, registry, inst, idx, growth } = abandonedHome(lowDemand);
      g.power[idx] = 1;

      const delta = growth.tick(g, registry, demand, 0, 30);

      expect(delta.removed).toEqual([]);
      expect(registry.get(inst.id)!.state).toBe(BuildingState.Active);
    });
  });

  it('returns empty added/removed/updated arrays on a no-op tick', () => {
    const g = makeGrid();
    const registry = new BuildingRegistry(growthCatalog);
    const growth = new GrowthSystem(growthCatalog, constantRng(0), alwaysTrue);

    const delta = growth.tick(g, registry, neutralDemand, 0, 0);
    expect(delta.added).toEqual([]);
    expect(delta.removed).toEqual([]);
    expect(delta.updated).toEqual([]);
  });

  it('does not run the growth pass on ticks that are not a multiple of GROWTH_INTERVAL', () => {
    const g = makeGrid();
    serviceTile(g, 0, 0, ZoneType.ResLow);
    g.fields[FieldId.LandValue]!.fill(255);
    const registry = new BuildingRegistry(growthCatalog);
    const fullResDemand: DemandLevels = { res: 1, com: 0, ind: 0 };
    const growth = new GrowthSystem(growthCatalog, constantRng(0), alwaysTrue);

    const delta = growth.tick(g, registry, fullResDemand, 0, 3);
    expect(delta.added).toEqual([]);
    expect(registry.all()).toHaveLength(0);
  });

  // Zoning types expansion: ResMediumRow(6)/ResMedium(7)/Mixed(8)
  // grow like any other zone once their catalog entries exist and the tile's
  // city has reached each zone's unlockMilestone.
  describe('expanded zone set (§6.21)', () => {
    const fullResDemand: DemandLevels = { res: 1, com: 0, ind: 0 };

    it.each([
      ['ResMediumRow', ZoneType.ResMediumRow, resMediumRowL1, 1],
      ['ResMedium', ZoneType.ResMedium, resMediumL1, 2],
      ['Mixed', ZoneType.Mixed, mixedL1, 3],
    ] as const)(
      'grows the matching catalog building on a %s tile at/above its unlock milestone',
      (_label, zone, entry, unlockMilestone) => {
        const g = makeGrid();
        // The whole lot zoned: a building stands only on land zoned for it.
        for (let dz = 0; dz < entry.footprint.d; dz++) {
          for (let dx = 0; dx < entry.footprint.w; dx++) serviceTile(g, dx, dz, zone);
        }
        g.fields[FieldId.LandValue]!.fill(255); // desirability at its max
        const registry = new BuildingRegistry(expandedZonesCatalog);
        const growth = new GrowthSystem(expandedZonesCatalog, constantRng(0), alwaysTrue);

        const delta = growth.tick(g, registry, fullResDemand, unlockMilestone, 0);

        expect(delta.added).toHaveLength(1);
        expect(delta.added[0]!.catalogId).toBe(entry.id);
        expect(delta.added[0]!.state).toBe(BuildingState.Constructing);
      },
    );

    it.each([
      ['ResMediumRow', ZoneType.ResMediumRow, 1],
      ['ResMedium', ZoneType.ResMedium, 2],
      ['Mixed', ZoneType.Mixed, 3],
    ] as const)(
      'does not grow a %s tile below its unlock milestone',
      (_label, zone, unlockMilestone) => {
        const g = makeGrid();
        serviceTile(g, 0, 0, zone);
        g.fields[FieldId.LandValue]!.fill(255);
        const registry = new BuildingRegistry(expandedZonesCatalog);
        const growth = new GrowthSystem(expandedZonesCatalog, constantRng(0), alwaysTrue);

        const delta = growth.tick(g, registry, fullResDemand, unlockMilestone - 1, 0);

        expect(delta.added).toEqual([]);
        expect(registry.all()).toHaveLength(0);
      },
    );

    describe('unlockAll (sandbox)', () => {
      const medium = (): GridState => {
        const g = makeGrid();
        for (let dz = 0; dz < resMediumL1.footprint.d; dz++) {
          for (let dx = 0; dx < resMediumL1.footprint.w; dx++) {
            serviceTile(g, dx, dz, ZoneType.ResMedium);
          }
        }
        g.fields[FieldId.LandValue]!.fill(255);
        return g;
      };
      const growthWith = (unlockAll: boolean): GrowthSystem => {
        const growth = new GrowthSystem(expandedZonesCatalog, constantRng(0), alwaysTrue);
        growth.unlockAll = unlockAll;
        return growth;
      };

      it('grows nothing in a locked zone while off, and grows it at milestone 0 while on', () => {
        const off = growthWith(false).tick(
          medium(),
          new BuildingRegistry(expandedZonesCatalog),
          fullResDemand,
          0,
          0,
        );
        expect(off.added).toEqual([]);

        const on = growthWith(true).tick(
          medium(),
          new BuildingRegistry(expandedZonesCatalog),
          fullResDemand,
          0,
          0,
        );
        expect(on.added).toHaveLength(1);
        expect(on.added[0]!.catalogId).toBe(resMediumL1.id);
      });

      it('leaves the septic rung on the real milestone: no drain is needed at milestone 0, one is from Big Town', () => {
        const g = medium();
        g.sewered.fill(0);
        const early = growthWith(true).tick(
          g,
          new BuildingRegistry(expandedZonesCatalog),
          fullResDemand,
          0,
          0,
        );
        expect(early.added).toHaveLength(1);

        const later = growthWith(true).tick(
          g,
          new BuildingRegistry(expandedZonesCatalog),
          fullResDemand,
          SEWER_MILESTONE,
          0,
        );
        expect(later.added).toEqual([]);
      });
    });

    it.each([
      ['ResLow', ZoneType.ResLow],
      ['ResHigh', ZoneType.ResHigh],
      ['ResMediumRow', ZoneType.ResMediumRow],
      ['ResMedium', ZoneType.ResMedium],
      ['Mixed', ZoneType.Mixed],
    ] as const)(
      'spawns a %s-zoned tile under residential (res) demand, not com/ind',
      (_label, zone) => {
        // zoneSector is private, but its behavior is externally observable:
        // a tile only spawns when *its* sector's demand is positive, so driving
        // res demand to 1 while com/ind are 0 (and vice versa) pins down which
        // sector each zone maps to without reaching into module internals.
        const catalogForZone: BuildingCatalogEntry[] = [
          { ...resL1, id: `entry-${zone}`, zone, unlockMilestone: 0 },
        ];
        const resOnlyDemand: DemandLevels = { res: 1, com: 0, ind: 0 };
        const nonResDemand: DemandLevels = { res: 0, com: 1, ind: 1 };

        const gRes = makeGrid();
        serviceTile(gRes, 0, 0, zone);
        gRes.fields[FieldId.LandValue]!.fill(255);
        const registryRes = new BuildingRegistry(catalogForZone);
        const growthRes = new GrowthSystem(catalogForZone, constantRng(0), alwaysTrue);
        const deltaRes = growthRes.tick(gRes, registryRes, resOnlyDemand, 0, 0);
        expect(deltaRes.added).toHaveLength(1);

        const gNonRes = makeGrid();
        serviceTile(gNonRes, 0, 0, zone);
        gNonRes.fields[FieldId.LandValue]!.fill(255);
        const registryNonRes = new BuildingRegistry(catalogForZone);
        const growthNonRes = new GrowthSystem(catalogForZone, constantRng(0), alwaysTrue);
        const deltaNonRes = growthNonRes.tick(gNonRes, registryNonRes, nonResDemand, 0, 0);
        expect(deltaNonRes.added).toEqual([]);
      },
    );

    it('a grown Mixed building contributes both residents and jobs to the registry totals', () => {
      const g = makeGrid();
      const registry = new BuildingRegistry(expandedZonesCatalog);
      registry.place(g, mixedL1, 2, 2, 0, BuildingState.Active);

      const totals = registry.totals();
      expect(totals.residents).toBe(mixedL1.residents);
      expect(totals.jobs).toBe(mixedL1.jobs);
      expect(totals.residents).toBeGreaterThan(0);
      expect(totals.jobs).toBeGreaterThan(0);
    });
  });

  describe('service reach is judged over the whole lot', () => {
    /** A 2x2 level-1 industrial entry — the footprint size that exposed this. */
    const indL1: BuildingCatalogEntry = {
      id: 'ind-1',
      name: 'Workshop Yard',
      category: 'ind',
      zone: ZoneType.Industrial,
      level: 1,
      footprint: { w: 2, d: 2 },
      height: 9,
      color: 0x8b6f4f,
      jobs: 16,
      powerUse: 1,
      waterUse: 1,
      cost: 0,
      upkeep: 0,
      unlockMilestone: 0,
    };

    /** The real buildability rule: a footprint may not cover a road or another building. */
    const footprintClear = (g: GridState, x: number, z: number, w: number, d: number): boolean => {
      for (let dz = 0; dz < d; dz++) {
        for (let dx = 0; dx < w; dx++) {
          const idx = tileIndex(x + dx, z + dz);
          if (g.roadTier[idx] !== RoadTier.None) return false;
          if (g.buildingId[idx] !== 0) return false;
        }
      }
      return true;
    };

    /**
     * Zones a 2x2 lot at (x, z) and lays a road along `side`, servicing only
     * the tiles one step from that road — what SERVICE_RADIUS = 1 produces.
     */
    function lotFronting(g: GridState, x: number, z: number, side: 'N' | 'S' | 'W' | 'E'): void {
      for (let dz = 0; dz < 2; dz++) {
        for (let dx = 0; dx < 2; dx++) g.zone[tileIndex(x + dx, z + dz)] = ZoneType.Industrial;
      }
      const road: Array<[number, number]> =
        side === 'N'
          ? [
              [x, z - 1],
              [x + 1, z - 1],
            ]
          : side === 'S'
            ? [
                [x, z + 2],
                [x + 1, z + 2],
              ]
            : side === 'W'
              ? [
                  [x - 1, z],
                  [x - 1, z + 1],
                ]
              : [
                  [x + 2, z],
                  [x + 2, z + 1],
                ];
      for (const [rx, rz] of road) g.roadTier[tileIndex(rx, rz)] = RoadTier.TwoLane;
      for (const [rx, rz] of road) {
        const spread: Array<[number, number]> = [
          [0, 0],
          [1, 0],
          [-1, 0],
          [0, 1],
          [0, -1],
        ];
        for (const [ox, oz] of spread) {
          const idx = tileIndex(rx + ox, rz + oz);
          g.power[idx] = 1;
          g.watered[idx] = 1;
          g.sewered[idx] = 1;
        }
      }
    }

    function growsFronting(side: 'N' | 'S' | 'W' | 'E'): boolean {
      const g = makeGrid();
      lotFronting(g, 20, 20, side);
      const registry = new BuildingRegistry([indL1]);
      const system = new GrowthSystem([indL1], constantRng(0), footprintClear);
      for (let tick = 1; tick <= 4000; tick++) {
        if (system.tick(g, registry, neutralDemand, 0, tick).added.length > 0) return true;
      }
      return false;
    }

    it('spawns a multi-tile lot whichever side of it the street is on', () => {
      // Service used to be read at the origin corner only. Since a footprint
      // grows towards +x/+z, a lot fronting a road to its south or east had
      // its one serviced row pushed into the road and could never spawn —
      // which silently killed industrial districts laid out that way.
      for (const side of ['N', 'S', 'W', 'E'] as const) {
        expect(growsFronting(side), `road on the ${side} side`).toBe(true);
      }
    });

    it('still refuses a lot with no power or water anywhere on its footprint', () => {
      const g = makeGrid();
      for (let dz = 0; dz < 2; dz++) {
        for (let dx = 0; dx < 2; dx++) g.zone[tileIndex(20 + dx, 20 + dz)] = ZoneType.Industrial;
      }
      g.roadTier[tileIndex(20, 22)] = RoadTier.TwoLane; // in road reach, but unserviced
      const registry = new BuildingRegistry([indL1]);
      const system = new GrowthSystem([indL1], constantRng(0), footprintClear);
      let placed = 0;
      for (let tick = 1; tick <= 1000; tick++) {
        placed += system.tick(g, registry, neutralDemand, 0, tick).added.length;
      }
      expect(placed).toBe(0);
    });
  });

  describe('a generator that cannot deliver says so', () => {
    const waterTower: BuildingCatalogEntry = {
      id: 'water-tower',
      name: 'Water Tower',
      category: 'utility',
      footprint: { w: 2, d: 2 },
      height: 22,
      color: 0x8fa3b0,
      powerUse: 0,
      waterUse: 0,
      utility: { waterKL: 400 },
      cost: 2500,
      upkeep: 120,
      unlockMilestone: 0,
    };

    const windTurbine: BuildingCatalogEntry = {
      id: 'wind-turbine',
      name: 'Wind Turbine',
      category: 'utility',
      footprint: { w: 1, d: 1 },
      height: 40,
      color: 0xd8d8d8,
      powerUse: 0,
      waterUse: 0,
      utility: { powerMW: 6 },
      cost: 3000,
      upkeep: 100,
      unlockMilestone: 0,
    };

    const utilityCatalog = [waterTower, windTurbine];

    /** Places `entry` and runs one problems pass over it. */
    function plopAndSettle(
      g: GridState,
      entry: BuildingCatalogEntry,
      x: number,
      z: number,
    ): { id: number; problems: number; updated: number[] } {
      const registry = new BuildingRegistry(utilityCatalog);
      const inst = registry.place(g, entry, x, z, 0, BuildingState.Active)!;
      const growth = new GrowthSystem(utilityCatalog, constantRng(0), alwaysTrue);
      const delta = growth.tick(g, registry, neutralDemand, 0, 0);
      return {
        id: inst.id,
        problems: registry.get(inst.id)!.problems,
        updated: delta.updated.map((b) => b.id),
      };
    }

    it('flags a water tower the street never reaches', () => {
      const g = makeGrid();
      const { id, problems, updated } = plopAndSettle(g, waterTower, 5, 5);

      expect(problems & Problem.NoRoad).toBe(Problem.NoRoad);
      // The flag has to reach the mirror, or the advisor never counts it.
      expect(updated).toContain(id);
    });

    it('leaves the same tower alone once a street touches its footprint', () => {
      const g = makeGrid();
      g.roadTier[tileIndex(7, 5)] = RoadTier.TwoLane;
      const { problems } = plopAndSettle(g, waterTower, 5, 5);

      expect(problems & Problem.NoRoad).toBe(0);
    });

    it('leaves a wind turbine on a power line alone — the cable is its road', () => {
      const g = makeGrid();
      g.powerLine[tileIndex(6, 5)] = 1;
      const { problems } = plopAndSettle(g, windTurbine, 5, 5);

      expect(problems & Problem.NoRoad).toBe(0);
    });

    it('flags a water tower on a motorway — the tier beside it carries no water', () => {
      // The street it touches has to be one that conducts what it makes, which
      // is the same question coverage asks; a looser "any road will do" would
      // call this connected and then supply nothing.
      const g = makeGrid();
      g.roadTier[tileIndex(7, 5)] = RoadTier.Highway;
      const { problems } = plopAndSettle(g, waterTower, 5, 5);

      expect(problems & Problem.NoRoad).toBe(Problem.NoRoad);
    });

    it('flags a water tower on a power line — a cable carries no water', () => {
      const g = makeGrid();
      g.powerLine[tileIndex(7, 5)] = 1;
      const { problems } = plopAndSettle(g, waterTower, 5, 5);

      expect(problems & Problem.NoRoad).toBe(Problem.NoRoad);
    });

    it('changes nothing about supply — the city still counts what it cannot deliver', () => {
      const g = makeGrid();
      const registry = new BuildingRegistry(utilityCatalog);
      const inst = registry.place(g, waterTower, 5, 5, 0, BuildingState.Active)!;

      const before = recomputeUtilities(g, registry.all(), utilityCatalog);
      const growth = new GrowthSystem(utilityCatalog, constantRng(0), alwaysTrue);
      growth.tick(g, registry, neutralDemand, 0, 0);
      const after = recomputeUtilities(g, registry.all(), utilityCatalog);

      expect(registry.get(inst.id)!.problems & Problem.NoRoad).toBe(Problem.NoRoad);
      expect(before.waterSupply).toBe(400);
      expect(after).toEqual(before);
    });
  });
});

/** What a utility pass left: `spare` in utility units (millionths), and whom it cut. */
function supplyOf(
  power: { spare: number; cut?: number[] },
  water: { spare: number; cut?: number[] } = { spare: Infinity },
  sewer: { spare: number; cut?: number[] } = { spare: Infinity },
): GrowthSupply {
  return {
    power: { spare: power.spare, cut: new Set(power.cut ?? []) },
    water: { spare: water.spare, cut: new Set(water.cut ?? []) },
    sewer: { spare: sewer.spare, cut: new Set(sewer.cut ?? []) },
  };
}

/** The spawn scan comes back to a lot once every 32 passes of 10 ticks. */
const SWEEP_TICKS = 32 * 10;

describe('GrowthSystem: zoned land its road brings nothing', () => {
  /** A street down x = 5 that nothing supplies, and homes zoned three deep along its east side. */
  function zonedDownADryStreet(): GridState {
    const g = makeGrid();
    for (let z = 0; z < 6; z++) {
      g.roadTier[tileIndex(5, z)] = RoadTier.TwoLane;
      for (let x = 6; x <= 8; x++) g.zone[tileIndex(x, z)] = ZoneType.ResLow;
    }
    return g;
  }
  const growth = (): GrowthSystem => new GrowthSystem(growthCatalog, constantRng(0), alwaysTrue);

  it('counts only the row beside the road, not ground zoned too deep to reach it', () => {
    const counted = growth().zonedUnserved(zonedDownADryStreet(), SEWER_MILESTONE);
    expect(counted).toEqual({
      power: 6,
      water: 6,
      sewer: 6,
      powerAt: { x: 6, z: 0 },
      waterAt: { x: 6, z: 0 },
      sewerAt: { x: 6, z: 0 },
    });
  });

  it('asks no sewer of anyone while the town is still on septic tanks', () => {
    const counted = growth().zonedUnserved(zonedDownADryStreet(), SEWER_MILESTONE - 1);
    expect(counted).toEqual({
      power: 6,
      water: 6,
      sewer: 0,
      powerAt: { x: 6, z: 0 },
      waterAt: { x: 6, z: 0 },
    });
  });

  it('counts each utility the road fails, and leaves out what it brings', () => {
    const g = zonedDownADryStreet();
    for (let z = 0; z < 6; z++) g.watered[tileIndex(6, z)] = 1;
    expect(growth().zonedUnserved(g, SEWER_MILESTONE)).toMatchObject({
      power: 6,
      water: 0,
      sewer: 6,
    });
    for (let z = 0; z < 6; z++) g.sewered[tileIndex(6, z)] = 1;
    expect(growth().zonedUnserved(g, SEWER_MILESTONE)).toMatchObject({
      power: 6,
      water: 0,
      sewer: 0,
    });
    for (let z = 0; z < 6; z++) g.power[tileIndex(6, z)] = 1;
    expect(growth().zonedUnserved(g, SEWER_MILESTONE)).toEqual({ power: 0, water: 0, sewer: 0 });
  });

  it('leaves out a tile something is already built on', () => {
    const g = zonedDownADryStreet();
    new BuildingRegistry(growthCatalog).place(g, resL1, 6, 0, 0, BuildingState.Active);
    expect(growth().zonedUnserved(g, SEWER_MILESTONE).power).toBe(5);
  });

  it('never asks water for farmland, which draws none', () => {
    const g = zonedDownADryStreet();
    for (let z = 0; z < 6; z++) g.zone[tileIndex(6, z)] = ZoneType.Agriculture;
    const farmCatalog: BuildingCatalogEntry[] = [
      ...growthCatalog,
      { ...resL1, id: 'farm', zone: ZoneType.Agriculture, waterUse: 0, kind: 'pasture' },
    ];
    const counted = new GrowthSystem(farmCatalog, constantRng(0), alwaysTrue).zonedUnserved(
      g,
      SEWER_MILESTONE,
    );
    expect(counted).toEqual({ power: 6, water: 0, sewer: 0, powerAt: { x: 6, z: 0 } });
  });

  it('never asks water or a sewer for a house a dirt road serves, which is on a well and a septic tank', () => {
    const g = zonedDownADryStreet();
    for (let z = 0; z < 6; z++) g.roadTier[tileIndex(5, z)] = RoadTier.Gravel;
    expect(growth().zonedUnserved(g, SEWER_MILESTONE)).toEqual({
      power: 6,
      water: 0,
      sewer: 0,
      powerAt: { x: 6, z: 0 },
    });
  });

  it('asks water down a dirt road for anything denser than a house', () => {
    const g = zonedDownADryStreet();
    for (let z = 0; z < 6; z++) {
      g.roadTier[tileIndex(5, z)] = RoadTier.Gravel;
      g.zone[tileIndex(6, z)] = ZoneType.ResMedium;
    }
    const counted = new GrowthSystem(
      [...growthCatalog, resMediumL1],
      constantRng(0),
      alwaysTrue,
    ).zonedUnserved(g, SEWER_MILESTONE);
    expect(counted).toMatchObject({ power: 6, water: 6, sewer: 6 });
  });
});

describe('GrowthSystem: a house on a well', () => {
  const wantsHomes: DemandLevels = { res: 1, com: 0, ind: 0 };
  const flats: BuildingCatalogEntry = {
    ...resMediumL1,
    footprint: { w: 1, d: 1 },
    unlockMilestone: 0,
  };
  const catalog = [...growthCatalog, flats];

  /**
   * Homes zoned along z = 1 behind a dirt road along z = 0, power on (0, 1) —
   * the lot the first pass scans — and no water anywhere.
   */
  function downADirtRoad(zone: ZoneType = ZoneType.ResLow): GridState {
    const g = makeGrid();
    for (let x = 0; x < 8; x++) {
      g.roadTier[tileIndex(x, 0)] = RoadTier.Gravel;
      g.zone[tileIndex(x, 1)] = zone;
    }
    g.power[tileIndex(0, 1)] = 1;
    return g;
  }
  const grow = (
    g: GridState,
    registry = new BuildingRegistry(catalog),
    supply: GrowthSupply = UNMETERED_SUPPLY,
  ): BuildingRegistry => {
    new GrowthSystem(catalog, constantRng(0), alwaysTrue).tick(
      g,
      registry,
      wantsHomes,
      SEWER_MILESTONE,
      0,
      supply,
    );
    return registry;
  };

  it('grows a house off a dirt road on power alone', () => {
    const homes = grow(downADirtRoad()).all();
    expect(homes).toHaveLength(1);
    expect(homes[0]).toMatchObject({ catalogId: 'res-l1', x: 0, z: 1 });
  });

  it('draws nothing from the mains, so a dry grid never holds it back', () => {
    const g = downADirtRoad();
    const growth = new GrowthSystem(catalog, constantRng(0), alwaysTrue);
    const registry = new BuildingRegistry(catalog);
    const dry = supplyOf({ spare: Infinity }, { spare: 0 });
    expect(growth.tick(g, registry, wantsHomes, 0, 0, dry).added).toHaveLength(1);
    expect(growth.waitingFor(g, registry, dry)).toEqual({ power: 0, water: 0, sewer: 0 });
  });

  it('still needs power, which the dirt road does not bring', () => {
    const g = downADirtRoad();
    g.power[tileIndex(0, 1)] = 0;
    expect(grow(g).all()).toHaveLength(0);
  });

  it('never flags a standing house on a well for water', () => {
    const g = downADirtRoad();
    const registry = new BuildingRegistry(catalog);
    const house = registry.place(g, resL1, 0, 1, 0, BuildingState.Active)!;
    grow(g, registry);
    expect(house.problems & Problem.NoWater).toBe(0);
  });

  it('puts denser homes on the mains, which a dirt road does not bring', () => {
    expect(grow(downADirtRoad(ZoneType.ResMedium)).all()).toHaveLength(0);
  });

  it('puts a house on the mains when a main runs beside its lot, and it waits for the water', () => {
    const g = downADirtRoad();
    g.roadTier[tileIndex(0, 2)] = RoadTier.TwoLane; // a dry street behind the lot
    expect(grow(g).all()).toHaveLength(0);
    g.watered[tileIndex(0, 1)] = 1;
    // On the mains it is on the sewer too, and waits for a drain the same way.
    expect(grow(g).all()).toHaveLength(0);
    g.sewered[tileIndex(0, 1)] = 1;
    expect(grow(g).all()).toHaveLength(1);
  });

  it('never moves a house the mains serve onto a well when the water runs short', () => {
    const g = downADirtRoad();
    g.roadTier[tileIndex(0, 2)] = RoadTier.TwoLane;
    const registry = new BuildingRegistry(catalog);
    const house = registry.place(g, resL1, 0, 1, 0, BuildingState.Active)!;
    // The cut has taken its water.
    grow(g, registry, supplyOf({ spare: Infinity }, { spare: -100, cut: [house.id] }));
    const both = Problem.NoWater | Problem.WaterShortage;
    expect(house.problems & both).toBe(both);
  });
});

describe('GrowthSystem: a grid too small for its city', () => {
  const fullResDemand: DemandLevels = { res: 1, com: 0, ind: 0 };

  it('flags a building the shortage cut beside NoPower, and it abandons like any unpowered one', () => {
    const g = makeGrid();
    const registry = new BuildingRegistry(growthCatalog);
    const inst = registry.place(g, resL1, 3, 3, 0, BuildingState.Active)!;
    keepServiced(g, 3, 3);
    g.power[tileIndex(3, 3)] = 0; // what the cut leaves it
    const growth = new GrowthSystem(growthCatalog, constantRng(0), alwaysTrue);
    const short = supplyOf({ spare: -100, cut: [inst.id] });

    growth.tick(g, registry, neutralDemand, 0, 0, short);
    const both = Problem.NoPower | Problem.PowerShortage;
    expect(registry.get(inst.id)!.problems & both).toBe(both);

    growth.tick(g, registry, neutralDemand, 0, 10, short);
    growth.tick(g, registry, neutralDemand, 0, 20, short);
    expect(registry.get(inst.id)!.state).toBe(BuildingState.Abandoned);
    expect(registry.get(inst.id)!.problems & both).toBe(both);
  });

  it('builds nothing the grid cannot supply, and counts the lot as waiting until it can', () => {
    const g = makeGrid();
    serviceTile(g, 0, 0, ZoneType.ResLow);
    const registry = new BuildingRegistry(growthCatalog);
    const growth = new GrowthSystem(growthCatalog, constantRng(0), alwaysTrue);
    const full = supplyOf({ spare: 99_999 }); // a house draws 0.1 MW, 100,000 units
    const room = supplyOf({ spare: 100_000 });

    expect(growth.tick(g, registry, fullResDemand, 0, 0, full).added).toEqual([]);
    expect(growth.waitingFor(g, registry, full)).toEqual({ power: 1, water: 0, sewer: 0 });
    // Measured against what is spare now, so more supply ends the wait at once.
    expect(growth.waitingFor(g, registry, room)).toEqual({ power: 0, water: 0, sewer: 0 });

    expect(growth.tick(g, registry, fullResDemand, 0, SWEEP_TICKS, room).added).toHaveLength(1);
    expect(growth.waitingFor(g, registry, full)).toEqual({ power: 0, water: 0, sewer: 0 });
  });

  it('waits for water the same way', () => {
    const g = makeGrid();
    serviceTile(g, 0, 0, ZoneType.ResLow);
    const registry = new BuildingRegistry(growthCatalog);
    const growth = new GrowthSystem(growthCatalog, constantRng(0), alwaysTrue);
    const dry = supplyOf({ spare: Infinity }, { spare: 0 });

    expect(growth.tick(g, registry, fullResDemand, 0, 0, dry).added).toEqual([]);
    expect(growth.waitingFor(g, registry, dry)).toEqual({ power: 0, water: 1, sewer: 0 });
  });

  it('waits for a drain the same way', () => {
    const g = makeGrid();
    serviceTile(g, 0, 0, ZoneType.ResLow);
    const registry = new BuildingRegistry(growthCatalog);
    const growth = new GrowthSystem(growthCatalog, constantRng(0), alwaysTrue);
    const choked = supplyOf({ spare: Infinity }, { spare: Infinity }, { spare: 0 });
    expect(growth.tick(g, registry, fullResDemand, SEWER_MILESTONE, 0, choked).added).toEqual([]);
    expect(growth.waitingFor(g, registry, choked)).toEqual({ power: 0, water: 0, sewer: 1 });
  });

  it('never waits for a drain while the town is on septic tanks, whatever the drains have spare', () => {
    const g = makeGrid();
    serviceTile(g, 0, 0, ZoneType.ResLow);
    const registry = new BuildingRegistry(growthCatalog);
    const growth = new GrowthSystem(growthCatalog, constantRng(0), alwaysTrue);
    const choked = supplyOf({ spare: Infinity }, { spare: Infinity }, { spare: 0 });
    expect(
      growth.tick(g, registry, fullResDemand, SEWER_MILESTONE - 1, 0, choked).added,
    ).toHaveLength(1);
    expect(growth.waitingFor(g, registry, choked)).toEqual({ power: 0, water: 0, sewer: 0 });
  });

  it("hands a pass's spare supply out once, not to every lot that asks", () => {
    const g = makeGrid();
    serviceTile(g, 0, 0, ZoneType.ResLow);
    serviceTile(g, 32, 0, ZoneType.ResLow); // the same stride of the scan
    const registry = new BuildingRegistry(growthCatalog);
    const growth = new GrowthSystem(growthCatalog, constantRng(0), alwaysTrue);

    const delta = growth.tick(g, registry, fullResDemand, 0, 0, supplyOf({ spare: 150_000 }));
    expect(delta.added).toHaveLength(1);
    expect(growth.waitingFor(g, registry, supplyOf({ spare: 50_000 }))).toEqual({
      power: 1,
      water: 0,
      sewer: 0,
    });
  });

  it('counts overlapping candidate lots as the homes that would fit, not as tiles', () => {
    const wideHouse: BuildingCatalogEntry = { ...resL1, id: 'wide-l1', footprint: { w: 2, d: 2 } };
    const catalog = [wideHouse];
    const g = makeGrid();
    // A 4×2 block: a 2×2 home could start on any of the three tiles whose
    // lot stays inside it.
    for (let z = 0; z < 2; z++) for (let x = 0; x < 4; x++) serviceTile(g, x, z, ZoneType.ResLow);
    const registry = new BuildingRegistry(catalog);
    const growth = new GrowthSystem(catalog, constantRng(0), alwaysTrue);
    const full = supplyOf({ spare: 0 });
    for (let pass = 0; pass < 32; pass++)
      growth.tick(g, registry, fullResDemand, 0, pass * 10, full);

    expect(registry.all()).toHaveLength(0);
    // Claimed in tile order: (0,0) takes 0..1 × 0..1, (2,0) the next two columns.
    expect(growth.waitingFor(g, registry, full).power).toBe(2);
  });

  it('forgets a waiting lot once it is built on or unzoned', () => {
    const g = makeGrid();
    serviceTile(g, 0, 0, ZoneType.ResLow);
    const registry = new BuildingRegistry(growthCatalog);
    const growth = new GrowthSystem(growthCatalog, constantRng(0), alwaysTrue);
    const full = supplyOf({ spare: 0 });
    growth.tick(g, registry, fullResDemand, 0, 0, full);
    expect(growth.waitingFor(g, registry, full).power).toBe(1);

    g.zone[tileIndex(0, 0)] = ZoneType.None;
    expect(growth.waitingFor(g, registry, full).power).toBe(0);
  });

  it('levels nothing up into a shortage, and counts the building as waiting', () => {
    const hungryL2: BuildingCatalogEntry = { ...resL2, powerUse: 0.3 };
    const catalog = [resL1, hungryL2, resL3];
    const g = makeGrid();
    const registry = new BuildingRegistry(catalog);
    const inst = registry.place(g, resL1, 5, 5, 0, BuildingState.Active)!;
    keepServiced(g, 5, 5);
    g.fields[FieldId.LandValue]![tileIndex(5, 5)] = 200;
    const growth = new GrowthSystem(catalog, constantRng(0), alwaysTrue);
    const tight = supplyOf({ spare: 199_999 }); // the bigger house draws 0.2 MW more

    const held = growth.tick(g, registry, neutralDemand, 0, 0, tight);
    expect(held.added).toEqual([]);
    expect(registry.get(inst.id)!.level).toBe(1);
    expect(g.buildingId[tileIndex(5, 5)]).toBe(inst.id);
    expect(growth.waitingFor(g, registry, tight)).toEqual({ power: 1, water: 0, sewer: 0 });

    const grown = growth.tick(g, registry, neutralDemand, 0, 10, supplyOf({ spare: 200_000 }));
    expect(grown.added).toHaveLength(1);
    expect(grown.added[0]!.level).toBe(2);
    expect(growth.waitingFor(g, registry, tight)).toEqual({ power: 0, water: 0, sewer: 0 });
  });

  it('settles a short city: the far house goes dark and stays dark, and nothing flips back', () => {
    const plant: BuildingCatalogEntry = {
      id: 'small-plant',
      name: 'Plant',
      category: 'utility',
      footprint: { w: 1, d: 1 },
      height: 5,
      color: 0,
      powerUse: 0,
      waterUse: 0,
      utility: { powerMW: 0.35, waterKL: 100, sewerKL: 100 }, // power for three houses of four
      cost: 0,
      upkeep: 0,
      unlockMilestone: 0,
    };
    const catalog = [...growthCatalog, plant];
    const g = makeGrid();
    for (let x = 6; x <= 24; x++) g.roadTier[tileIndex(x, 5)] = RoadTier.TwoLane;
    const registry = new BuildingRegistry(catalog);
    registry.place(g, plant, 5, 5, 0, BuildingState.Active);
    const houses = [8, 12, 16, 20].map((x) => {
      g.zone[tileIndex(x, 6)] = ZoneType.ResLow;
      return registry.place(g, resL1, x, 6, 0, BuildingState.Active)!.id;
    });
    const far = houses[3]!;
    const growth = new GrowthSystem(catalog, constantRng(0), alwaysTrue);

    // The worker's own order: the utility pass every 10 ticks, then growth.
    const farStates: BuildingState[] = [];
    let totals = recomputeUtilities(g, registry.all(), catalog);
    let supply: GrowthSupply = { power: totals.power, water: totals.water, sewer: totals.sewer };
    for (let t = 1; t <= 500; t++) {
      if (t % 10 === 0) {
        totals = recomputeUtilities(g, registry.all(), catalog);
        supply = { power: totals.power, water: totals.water, sewer: totals.sewer };
      }
      growth.tick(g, registry, fullResDemand, 0, t, supply);
      const b = registry.get(far);
      if (t % 10 === 0 && b) farStates.push(b.state);
    }

    const darkFrom = farStates.indexOf(BuildingState.Abandoned);
    expect(darkFrom).toBeGreaterThan(-1);
    expect(farStates.slice(darkFrom).every((s) => s === BuildingState.Abandoned)).toBe(true);
    expect(registry.get(far)).toBeUndefined(); // cleared, as an abandoned home is
    for (const id of houses.slice(0, 3)) {
      expect(registry.get(id)!.state).toBe(BuildingState.Active);
    }
    // Its lot is not rebuilt into the same shortage; it waits.
    expect(g.buildingId[tileIndex(20, 6)]).toBe(0);
    expect(growth.waitingFor(g, registry, supply)).toEqual({ power: 1, water: 0, sewer: 0 });
  });
});

describe('farms', () => {
  const farmEntry = (
    kind: FarmKind,
    level: number,
    w: number,
    d: number,
  ): BuildingCatalogEntry => ({
    id: `farm-${kind}-${level}`,
    name: `${kind} ${level}`,
    category: 'ind',
    zone: ZoneType.Agriculture,
    level,
    kind,
    footprint: { w, d },
    height: 9,
    color: 0x7a3a2c,
    residents: 4,
    jobs: level,
    powerUse: 0.2 * level,
    waterUse: 0,
    cost: 0,
    upkeep: 0,
    unlockMilestone: 0,
  });
  const farmCatalog: BuildingCatalogEntry[] = [
    farmEntry('crops', 1, 4, 5),
    farmEntry('crops', 2, 5, 6),
    farmEntry('orchard', 1, 4, 5),
    farmEntry('orchard', 2, 5, 6),
    farmEntry('pasture', 1, 4, 5),
    farmEntry('pasture', 2, 5, 6),
  ];
  const wantsWork: DemandLevels = { res: 0, com: 0, ind: 0.8 };

  /**
   * Agriculture land of one grade at x 0..7, z 1..8, a dirt road along z = 0
   * in front of it and power on the lot's first tile, (0, 1), which the first
   * pass scans; no water anywhere.
   */
  function farmland(grade: SoilGrade = SoilGrade.Prime): GridState {
    const g = makeGrid();
    for (let x = 0; x < 8; x++) {
      for (let z = 1; z <= 8; z++) {
        g.zone[tileIndex(x, z)] = ZoneType.Agriculture;
        g.soil[tileIndex(x, z)] = grade;
      }
      g.roadTier[tileIndex(x, 0)] = RoadTier.Gravel;
    }
    g.power[tileIndex(0, 1)] = 1;
    return g;
  }
  const pave = (g: GridState): void => {
    for (let x = 0; x < 8; x++) g.roadTier[tileIndex(x, 0)] = RoadTier.TwoLane;
  };

  const grow = (g: GridState, demand = wantsWork): BuildingRegistry => {
    const registry = new BuildingRegistry(farmCatalog);
    new GrowthSystem(farmCatalog, constantRng(0), alwaysTrue).tick(g, registry, demand, 0, 0);
    return registry;
  };

  it('starts a farm off a dirt road with power, and no city water at all', () => {
    const farms = grow(farmland()).all();
    expect(farms).toHaveLength(1);
    expect(farms[0]).toMatchObject({ catalogId: 'farm-crops-1', x: 0, z: 1 });
  });

  it.each([
    ['row crops on very fertile land', SoilGrade.Prime, 'farm-crops-1'],
    ['an orchard on fertile land', SoilGrade.Fertile, 'farm-orchard-1'],
    ['pasture on somewhat fertile land', SoilGrade.Marginal, 'farm-pasture-1'],
  ])('grows %s', (_label, grade, catalogId) => {
    expect(grow(farmland(grade)).all()[0]?.catalogId).toBe(catalogId);
  });

  it('grows nothing on unfit land, even zoned', () => {
    expect(grow(farmland(SoilGrade.Unfit)).all()).toHaveLength(0);
  });

  it('reads the kind from the grade at least half the lot reaches', () => {
    const g = farmland(SoilGrade.Fertile);
    // Half the 4×5 lot is prime, and half is as good as prime or better.
    for (let z = 1; z <= 5; z++) {
      for (let x = 0; x < 2; x++) g.soil[tileIndex(x, z)] = SoilGrade.Prime;
    }
    expect(lotGrade(g, 0, 1, 4, 5)).toBe(SoilGrade.Prime);
    // One fewer, and the lot as a whole is only as good as fertile.
    g.soil[tileIndex(0, 1)] = SoilGrade.Fertile;
    expect(lotGrade(g, 0, 1, 4, 5)).toBe(SoilGrade.Fertile);
  });

  it('needs a dirt road: a paved street beside the land gives it no gate', () => {
    const g = farmland();
    pave(g);
    expect(grow(g).all()).toHaveLength(0);
  });

  it('needs power, which a dirt road does not carry', () => {
    const g = farmland();
    g.power[tileIndex(0, 1)] = 0;
    expect(grow(g).all()).toHaveLength(0);
  });

  it('needs its whole lot zoned Agriculture on farmable soil', () => {
    const notZoned = farmland();
    notZoned.zone[tileIndex(3, 5)] = ZoneType.None;
    expect(grow(notZoned).all()).toHaveLength(0);

    const rocky = farmland();
    rocky.soil[tileIndex(3, 5)] = SoilGrade.Unfit;
    expect(grow(rocky).all()).toHaveLength(0);
  });

  it('grows only while the town wants basic work', () => {
    expect(grow(farmland(), { res: 1, com: 1, ind: 0 }).all()).toHaveLength(0);
  });

  it('reads a lost dirt road as no road, and never wants water', () => {
    const g = farmland();
    const registry = new BuildingRegistry(farmCatalog);
    const farm = registry.place(g, farmCatalog[0]!, 0, 1, 0, BuildingState.Active)!;
    pave(g);
    new GrowthSystem(farmCatalog, constantRng(0.99), alwaysTrue).tick(g, registry, wantsWork, 0, 0);
    expect(farm.problems & Problem.NoRoad).toBe(Problem.NoRoad);
    expect(farm.problems & Problem.NoWater).toBe(0);
  });

  describe('growing larger', () => {
    function standingFarm(
      kind: FarmKind,
      grade: SoilGrade,
    ): { g: GridState; registry: BuildingRegistry } {
      const g = farmland(grade);
      const registry = new BuildingRegistry(farmCatalog);
      const entry = farmCatalog.find((e) => e.kind === kind && e.level === 1)!;
      registry.place(g, entry, 0, 1, 0, BuildingState.Active);
      return { g, registry };
    }
    const levelUp = (g: GridState, registry: BuildingRegistry, demand = wantsWork): string[] => {
      new GrowthSystem(farmCatalog, constantRng(0), alwaysTrue).tick(g, registry, demand, 0, 0);
      return registry.all().map((b) => b.catalogId);
    };

    it('takes more land of its own grade and stays the same kind of farm', () => {
      const { g, registry } = standingFarm('orchard', SoilGrade.Prime);
      expect(levelUp(g, registry)).toContain('farm-orchard-2');
    });

    it('never grows onto land poorer than its kind needs', () => {
      // A crop farm whose land has since been reshaped into rolling ground.
      const { g, registry } = standingFarm('crops', SoilGrade.Fertile);
      expect(levelUp(g, registry)).toEqual(['farm-crops-1']);
    });

    it('never grows onto land outside the Agriculture zone', () => {
      const { g, registry } = standingFarm('pasture', SoilGrade.Marginal);
      g.zone[tileIndex(4, 6)] = ZoneType.ResLow;
      expect(levelUp(g, registry)).toEqual(['farm-pasture-1']);
    });

    it('grows only while the town wants more basic work, whatever the land value', () => {
      const { g, registry } = standingFarm('pasture', SoilGrade.Marginal);
      g.fields[FieldId.LandValue]!.fill(255);
      expect(levelUp(g, registry, { res: 1, com: 1, ind: 0 })).toEqual(['farm-pasture-1']);
      expect(levelUp(g, registry)).toEqual(['farm-pasture-2']);
    });
  });
});

describe('the lot picks its building', () => {
  const wantsHomes: DemandLevels = { res: 1, com: 0, ind: 0 };
  const house = (level: number, w: number, d: number): BuildingCatalogEntry => ({
    ...resL1,
    id: `house-${level}`,
    kind: 'detached',
    level,
    share: level === 1 ? 61.1 : undefined,
    units: 1,
    footprint: { w, d },
  });
  const duplex = (level: number): BuildingCatalogEntry => ({
    ...resL1,
    id: `duplex-${level}`,
    kind: 'duplex',
    level,
    share: level === 1 ? 1.6 : undefined,
    units: 2,
    footprint: { w: 1, d: 2 },
    unlockMilestone: 1,
  });
  const kinds = [house(1, 2, 2), house(2, 2, 3), duplex(1), duplex(2)];
  /** The only lots a building may take here are ones zoned ResLow on every tile. */
  const onZonedGround = (g: GridState, x: number, z: number, w: number, d: number): boolean => {
    for (let dz = 0; dz < d; dz++) {
      for (let dx = 0; dx < w; dx++) {
        if (g.zone[tileIndex(x + dx, z + dz)] !== ZoneType.ResLow) return false;
      }
    }
    return true;
  };
  /** A street along z = 0 and zoned, powered, watered land in the block below it. */
  function zoned(w: number, d: number): GridState {
    const g = makeGrid();
    for (let x = 0; x < w + 2; x++) g.roadTier[tileIndex(x, 0)] = RoadTier.TwoLane;
    for (let z = 1; z <= d; z++) {
      for (let x = 0; x < w; x++) {
        const i = tileIndex(x, z);
        g.zone[i] = ZoneType.ResLow;
        g.power[i] = 1;
        g.watered[i] = 1;
        g.sewered[i] = 1;
      }
    }
    return g;
  }

  it('lists the kinds of the zone that are unlocked and fit the lot, in catalog order', () => {
    const fits = (e: BuildingCatalogEntry): boolean => e.footprint.w === 1;
    expect(spawnCandidates(kinds, ZoneType.ResLow, 1, () => true).map((e) => e.id)).toEqual([
      'house-1',
      'duplex-1',
    ]);
    expect(spawnCandidates(kinds, ZoneType.ResLow, 0, () => true).map((e) => e.id)).toEqual([
      'house-1',
    ]);
    expect(spawnCandidates(kinds, ZoneType.ResLow, 1, fits).map((e) => e.id)).toEqual(['duplex-1']);
    expect(spawnCandidates(kinds, ZoneType.ResHigh, 1, () => true)).toEqual([]);
  });

  it('draws by share: a roll walks the cumulative weights in order', () => {
    const [h, d] = spawnCandidates(kinds, ZoneType.ResLow, 1, () => true);
    expect(drawKind([h!, d!], 0).id).toBe('house-1');
    expect(drawKind([h!, d!], 61 / 62.7).id).toBe('house-1');
    expect(drawKind([h!, d!], 61.2 / 62.7).id).toBe('duplex-1');
    expect(drawKind([h!, d!], 0.999).id).toBe('duplex-1');
    // Without a share, a kind weighs one.
    const plain = { ...h!, share: undefined };
    expect(drawKind([plain, { ...d!, share: undefined }], 0.49).id).toBe('house-1');
    expect(drawKind([plain, { ...d!, share: undefined }], 0.51).id).toBe('duplex-1');
  });

  it('grows a detached house on a wide block, the first kind a constant roll picks', () => {
    const g = zoned(4, 4);
    const registry = new BuildingRegistry(kinds);
    new GrowthSystem(kinds, constantRng(0), onZonedGround).tick(g, registry, wantsHomes, 1, 0);
    const grown = registry.all().map((b) => b.catalogId);
    expect(grown.length).toBeGreaterThan(0);
    expect(new Set(grown)).toEqual(new Set(['house-1']));
  });

  it('grows a duplex, never a house, on a strip one tile wide', () => {
    const g = zoned(1, 4);
    const registry = new BuildingRegistry(kinds);
    const growth = new GrowthSystem(kinds, constantRng(0), onZonedGround);
    for (let pass = 0; pass < 32; pass++) growth.tick(g, registry, wantsHomes, 1, pass * 10);
    const grown = registry.all().map((b) => b.catalogId);
    expect(grown.length).toBeGreaterThan(0);
    expect(new Set(grown)).toEqual(new Set(['duplex-1']));
  });

  it('grows no duplex before its milestone, even where only a duplex fits', () => {
    const g = zoned(1, 4);
    const registry = new BuildingRegistry(kinds);
    const growth = new GrowthSystem(kinds, constantRng(0), onZonedGround);
    for (let pass = 0; pass < 32; pass++) growth.tick(g, registry, wantsHomes, 0, pass * 10);
    expect(registry.all()).toHaveLength(0);
  });

  it('keeps its kind through a level-up: a duplex becomes a better duplex, never a house', () => {
    const g = zoned(2, 3);
    const registry = new BuildingRegistry(kinds);
    const inst = registry.place(g, duplex(1), 0, 1, 0, BuildingState.Active)!;
    g.fields[FieldId.LandValue]![tileIndex(0, 1)] = 200;
    new GrowthSystem(kinds, constantRng(0), onZonedGround).tick(g, registry, wantsHomes, 1, 0);
    expect(registry.get(inst.id)).toBeUndefined();
    expect(registry.all().map((b) => b.catalogId)).toEqual(['duplex-2']);
  });

  describe('a house is platted on the lot the land warrants', () => {
    const LOTS = [
      ['half', 1, 1],
      ['normal', 1, 2],
      ['double', 2, 2],
      ['estate', 2, 3],
      ['acre', 3, 3],
    ] as const;
    const lotted = LOTS.flatMap(([lot, w, d]) =>
      [1, 2].map((level) => ({ ...house(level, w, d), id: `${lot}-${level}`, lot })),
    );
    const setLandValue = (g: GridState, value: number): void => {
      g.fields[FieldId.LandValue]!.fill(value);
    };
    const platOn = (landValue: number, w: number, d: number): string[] => {
      const g = zoned(w, d);
      setLandValue(g, landValue);
      const registry = new BuildingRegistry(lotted);
      new GrowthSystem(lotted, constantRng(0), onZonedGround).tick(g, registry, wantsHomes, 1, 0);
      return registry.all().map((b) => b.catalogId);
    };

    it.each([
      [10, 'half-1'],
      [119, 'normal-1'],
      [181, 'double-1'],
      [240, 'acre-1'],
    ])('at land value %i grows %s on a wide block', (landValue, expected) => {
      expect(new Set(platOn(landValue, 4, 6))).toEqual(new Set([expected]));
    });

    it('grows an acre house, 3 by 3, on a 3-wide 3-deep strip of top-band land', () => {
      const g = zoned(3, 3);
      setLandValue(g, 255);
      const registry = new BuildingRegistry(lotted);
      new GrowthSystem(lotted, constantRng(0), onZonedGround).tick(g, registry, wantsHomes, 1, 0);
      const grown = registry.all();
      expect(grown.map((b) => b.catalogId)).toEqual(['acre-1']);
      expect(lotted.find((e) => e.id === grown[0]!.catalogId)!.footprint).toEqual({ w: 3, d: 3 });
    });

    it('grows an estate where only two tiles of frontage are free on top-band land', () => {
      expect(new Set(platOn(255, 2, 6))).toEqual(new Set(['estate-1']));
    });

    it('keeps the acre through a level-up: an acre house becomes a better acre house', () => {
      const g = zoned(3, 3);
      const registry = new BuildingRegistry(lotted);
      const inst = registry.place(
        g,
        lotted.find((e) => e.id === 'acre-1')!,
        0,
        1,
        0,
        BuildingState.Active,
      )!;
      setLandValue(g, 255);
      new GrowthSystem(lotted, constantRng(0), onZonedGround).tick(g, registry, wantsHomes, 1, 0);
      expect(registry.get(inst.id)).toBeUndefined();
      expect(registry.all().map((b) => b.catalogId)).toEqual(['acre-2']);
    });

    it('plats a smaller lot where the warranted one cannot fit', () => {
      // One tile wide: land warranting an estate or a double lot plats the
      // normal lot, the largest that fits.
      expect(new Set(platOn(240, 1, 4))).toEqual(new Set(['normal-1']));
    });

    it('keeps the lot through a level-up: a half-lot house becomes a better half-lot house', () => {
      const g = zoned(2, 3);
      const registry = new BuildingRegistry(lotted);
      const inst = registry.place(
        g,
        lotted.find((e) => e.id === 'half-1')!,
        0,
        1,
        0,
        BuildingState.Active,
      )!;
      setLandValue(g, 200);
      new GrowthSystem(lotted, constantRng(0), onZonedGround).tick(g, registry, wantsHomes, 1, 0);
      expect(registry.get(inst.id)).toBeUndefined();
      // Land worth a double lot grows one on the empty ground beside it, but
      // the standing house stays on its half lot.
      const ids = registry.all().map((b) => b.catalogId);
      expect(ids).toContain('half-2');
      expect(ids).not.toContain('half-1');
      expect(ids).not.toContain('double-2');
    });
  });

  const shipped = (catalogData as { buildings: BuildingCatalogEntry[] }).buildings;
  const idsOf = (registry: BuildingRegistry): string[] => registry.all().map((b) => b.catalogId);

  /**
   * Zoned, served land two tiles deep on both sides of a street through the
   * middle of the map: along z when `northSouth`, else along x.
   */
  function twoSidedStreet(
    northSouth: boolean,
    landValue: number,
    zone: ZoneType = ZoneType.ResLow,
  ): GridState {
    const g = makeGrid();
    g.fields[FieldId.LandValue]!.fill(landValue);
    const at = (along: number, across: number): number =>
      northSouth ? tileIndex(across, along) : tileIndex(along, across);
    for (let along = 0; along < 14; along++) {
      g.roadTier[at(along, 5)] = RoadTier.TwoLane;
      for (const across of [3, 4, 6, 7]) {
        const i = at(along, across);
        g.zone[i] = zone;
        g.power[i] = 1;
        g.watered[i] = 1;
        g.sewered[i] = 1;
      }
    }
    return g;
  }
  const growOn = (
    g: GridState,
    catalog: BuildingCatalogEntry[],
    seed: number,
    zone: ZoneType = ZoneType.ResLow,
    milestone = 1,
  ): BuildingRegistry => {
    const registry = new BuildingRegistry(catalog);
    const onZone = (gg: GridState, x: number, z: number, w: number, d: number): boolean => {
      for (let dz = 0; dz < d; dz++) {
        for (let dx = 0; dx < w; dx++) {
          if (gg.zone[tileIndex(x + dx, z + dz)] !== zone) return false;
        }
      }
      return true;
    };
    const growth = new GrowthSystem(catalog, seededRng(seed), onZone);
    for (let pass = 0; pass < 64; pass++)
      growth.tick(g, registry, wantsHomes, milestone, pass * 10);
    return registry;
  };
  const plain = (g: GridState): PlatSource => platSourceOf(g, null, g.fields[FieldId.LandValue]);

  describe('a duplex or a fourplex stands on a parcel of the plat, as a house does', () => {
    const plexes = shipped.filter(
      (e) => e.zone === ZoneType.ResLow && (e.kind === 'duplex' || e.kind === 'fourplex'),
    );
    const parcelOfBuilding = (
      plat: ReturnType<typeof platOf>,
      b: { x: number; z: number },
      entry: BuildingCatalogEntry,
    ): boolean =>
      (parcelsAnchoredAt(plat, b.x, b.z) ?? []).some(
        (p) => p.lot === entry.lot && p.w === entry.footprint.w && p.d === entry.footprint.d,
      );

    it.each([
      ['north-south', true],
      ['east-west', false],
    ])('grows every plex on a parcel the plat cut before any stood, on a %s street', (_, ns) => {
      // The plat before anything stands; a building steps its parcel out of
      // the cut, so the untouched ground is the one reading every parcel can be
      // checked against.
      const g = twoSidedStreet(ns, 100);
      const plat = platOf(plain(g), ZoneType.ResLow);
      const registry = growOn(g, plexes, 3);
      expect(registry.all().length).toBeGreaterThan(0);
      for (const b of registry.all()) {
        const entry = shipped.find((e) => e.id === b.catalogId)!;
        expect(parcelOfBuilding(plat, b, entry), `${b.catalogId} at ${b.x},${b.z}`).toBe(true);
      }
    });

    it('turns the lot with the street: a north-south street grows 2x1 plexes, an east-west one 1x2', () => {
      for (const seed of [1, 2]) {
        const ns = idsOf(growOn(twoSidedStreet(true, 100), plexes, seed));
        const ew = idsOf(growOn(twoSidedStreet(false, 100), plexes, seed));
        expect(ns.length).toBeGreaterThan(0);
        expect(ew.length).toBeGreaterThan(0);
        for (const id of ns) {
          const e = shipped.find((s) => s.id === id)!;
          expect(id).toContain('-t-');
          expect(e.footprint).toEqual({ w: 2, d: 1 });
        }
        for (const id of ew) {
          const e = shipped.find((s) => s.id === id)!;
          expect(id).not.toContain('-t-');
          expect(e.footprint).toEqual({ w: 1, d: 2 });
        }
      }
    });

    it('grows both kinds of plex when the draw reaches them', () => {
      const kinds = new Set(
        [1, 2, 3, 4].flatMap((seed) =>
          idsOf(growOn(twoSidedStreet(false, 100), plexes, seed)).map(
            (id) => shipped.find((s) => s.id === id)!.kind,
          ),
        ),
      );
      expect(kinds).toEqual(new Set(['duplex', 'fourplex']));
    });

    it('grows half-lot plexes on a poor street, each on a half parcel of the plat', () => {
      for (const ns of [true, false]) {
        const g = twoSidedStreet(ns, 0);
        const plat = platOf(plain(g), ZoneType.ResLow);
        const registry = growOn(g, plexes, 5);
        expect(registry.all().length).toBeGreaterThan(0);
        for (const b of registry.all()) {
          const entry = shipped.find((e) => e.id === b.catalogId)!;
          expect(b.catalogId).toContain('-h-');
          expect(entry.footprint).toEqual({ w: 1, d: 1 });
          expect(plat.parcels.some((p) => p.x === b.x && p.z === b.z && p.lot === 'half')).toBe(
            true,
          );
        }
      }
    });

    describe('keeps its lot through a level-up', () => {
      const levelsOf = (prefix: string): string[] => [1, 2, 3].map((n) => `${prefix}-${n}`);
      it.each(
        ['duplex', 'fourplex'].flatMap((kind) =>
          [kind, `${kind}-h`, `${kind}-t`].map((stem) => [stem, kind] as const),
        ),
      )('%s becomes a better %s on the same lot, level by level', (stem) => {
        const ids = levelsOf(`res-${stem}`);
        const g = zoned(2, 3);
        g.fields[FieldId.LandValue]!.fill(255);
        g.fields[FieldId.Education]!.fill(255);
        const registry = new BuildingRegistry(plexes);
        const first = plexes.find((e) => e.id === ids[0])!;
        registry.place(g, first, 0, 1, 0, BuildingState.Active);
        const growth = new GrowthSystem(plexes, constantRng(0), onZonedGround);
        const standing = (): { catalogId: string } =>
          registry.all().find((b) => b.x === 0 && b.z === 1)!;
        for (let level = 2; level <= 3; level++) {
          growth.tick(g, registry, wantsHomes, 1, level * 10);
          expect(standing().catalogId).toBe(ids[level - 1]);
          for (const b of registry.all()) b.state = BuildingState.Active;
        }
        const last = plexes.find((e) => e.id === ids[2])!;
        expect(last.footprint).toEqual(first.footprint);
        expect(last.lot).toBe(first.lot);
      });
    });
  });

  describe('a multiplex or a courtyard block assembles two parcels', () => {
    const blocks = shipped.filter((e) => e.zone === ZoneType.ResMedium);
    const medium = ZoneType.ResMedium;
    const MILESTONE = 2;
    const streetBlocks = (northSouth: boolean, landValue: number, seed = 3): GridState => {
      const g = twoSidedStreet(northSouth, landValue, medium);
      const plat = platOf(plain(g), medium);
      const registry = growOn(g, blocks, seed, medium, MILESTONE);
      expect(registry.all().length).toBeGreaterThan(0);
      for (const b of registry.all()) {
        const entry = shipped.find((e) => e.id === b.catalogId)!;
        expect(entry.footprint, b.catalogId).toEqual({ w: 2, d: 2 });
        expect(entry.lot, b.catalogId).toBe('normal');
        expect(
          takesWholeParcels(plat, b.x, b.z, 2, 2, 'normal'),
          `${b.catalogId} ${b.x},${b.z}`,
        ).toBe(true);
        const first = plat.parcels[plat.parcelAt[tileIndex(b.x, b.z)]!]!;
        // The second parcel is the next one along the street.
        const second = northSouth
          ? plat.parcels[plat.parcelAt[tileIndex(b.x, b.z + 1)]!]!
          : plat.parcels[plat.parcelAt[tileIndex(b.x + 1, b.z)]!]!;
        expect(first).not.toBe(second);
        expect(second.lot).toBe('normal');
        if (northSouth) {
          expect([first.x, second.x]).toEqual([b.x, b.x]);
          expect([first.z, second.z]).toEqual([b.z, b.z + 1]);
        } else {
          expect([first.z, second.z]).toEqual([b.z, b.z]);
          expect([first.x, second.x]).toEqual([b.x, b.x + 1]);
        }
      }
      return g;
    };

    it('grows 2x2 blocks on two parcels side by side along an east-west street', () => {
      streetBlocks(false, 100);
    });

    it('grows 2x2 blocks on two turned parcels stacked along a north-south street', () => {
      streetBlocks(true, 100);
    });

    it.each([0, 255])('cuts the same normal parcels at land value %i', (landValue) => {
      streetBlocks(false, landValue);
      streetBlocks(true, landValue);
    });

    it('grows nothing on a strip one tile deep, however many passes', () => {
      const g = makeGrid();
      for (let x = 0; x < 14; x++) {
        g.roadTier[tileIndex(x, 5)] = RoadTier.TwoLane;
        const i = tileIndex(x, 6);
        g.zone[i] = medium;
        g.power[i] = 1;
        g.watered[i] = 1;
        g.sewered[i] = 1;
      }
      expect(growOn(g, blocks, 3, medium, MILESTONE).all()).toEqual([]);
    });

    describe('keeps its two parcels through a level-up', () => {
      it.each(['res-multiplex', 'res-medium'])(
        '%s stays 2x2 at the same tile, level by level',
        (stem) => {
          const ids = [1, 2, 3].map((n) => `${stem}-${n}`);
          const g = twoSidedStreet(false, 255, medium);
          // Medium-density housing waits on a middle and a high school.
          g.fields[FieldId.MiddleEducation]!.fill(255);
          g.fields[FieldId.HighEducation]!.fill(255);
          const registry = new BuildingRegistry(blocks);
          const first = blocks.find((e) => e.id === ids[0])!;
          registry.place(g, first, 3, 3, 0, BuildingState.Active);
          const onMedium = (gg: GridState, x: number, z: number, w: number, d: number): boolean => {
            for (let dz = 0; dz < d; dz++) {
              for (let dx = 0; dx < w; dx++) {
                if (gg.zone[tileIndex(x + dx, z + dz)] !== medium) return false;
              }
            }
            return true;
          };
          const growth = new GrowthSystem(blocks, constantRng(0), onMedium);
          for (let level = 2; level <= 3; level++) {
            growth.tick(g, registry, wantsHomes, MILESTONE, level * 10);
            const standing = registry.all().find((b) => b.x === 3 && b.z === 3)!;
            expect(standing.catalogId).toBe(ids[level - 1]);
            for (const b of registry.all()) b.state = BuildingState.Active;
          }
          for (const id of ids) {
            const e = blocks.find((b) => b.id === id)!;
            expect(e.footprint).toEqual({ w: 2, d: 2 });
            expect(e.lot).toBe('normal');
          }
        },
      );
    });

    it('never takes half a parcel when a standing building leaves an odd run', () => {
      // Five parcels in a row on one side: a 1x2 fixture holds the second, so a
      // block can only take parcels 3-4 or 4-5, never one parcel and a half.
      const g = twoSidedStreet(false, 100, medium);
      for (let x = 0; x < 14; x++) {
        for (const z of [3, 4, 6, 7]) {
          if (z > 4 || x > 4) g.zone[tileIndex(x, z)] = ZoneType.None;
        }
      }
      const plat = platOf(plain(g), medium);
      const registry = new BuildingRegistry(blocks);
      const fixture: BuildingCatalogEntry = {
        ...blocks.find((e) => e.id === 'res-multiplex-1')!,
        id: 'fixture',
        footprint: { w: 1, d: 2 },
      };
      expect(registry.place(g, fixture, 1, 3, 0, BuildingState.Active)).not.toBeNull();
      const onMedium = (gg: GridState, x: number, z: number, w: number, d: number): boolean => {
        for (let dz = 0; dz < d; dz++) {
          for (let dx = 0; dx < w; dx++) {
            if (gg.zone[tileIndex(x + dx, z + dz)] !== medium) return false;
          }
        }
        return true;
      };
      const growth = new GrowthSystem(blocks, seededRng(3), onMedium);
      for (let pass = 0; pass < 64; pass++)
        growth.tick(g, registry, wantsHomes, MILESTONE, pass * 10);
      const grown = registry.all().filter((b) => b.catalogId !== 'fixture');
      expect(grown.length).toBeGreaterThan(0);
      for (const b of grown) {
        expect(takesWholeParcels(plat, b.x, b.z, 2, 2, 'normal'), `${b.x},${b.z}`).toBe(true);
      }
    });
  });

  describe('a townhouse row stands on one normal lot', () => {
    const row = ZoneType.ResMediumRow;
    const rows = shipped.filter((e) => e.zone === row);
    const MILESTONE = 1;
    const growRows = (northSouth: boolean, landValue: number): BuildingRegistry => {
      const g = twoSidedStreet(northSouth, landValue, row);
      const plat = platOf(plain(g), row);
      const registry = growOn(g, rows, 3, row, MILESTONE);
      expect(registry.all().length).toBeGreaterThan(0);
      const [w, d] = northSouth ? [2, 1] : [1, 2];
      for (const b of registry.all()) {
        const entry = shipped.find((e) => e.id === b.catalogId)!;
        expect(b.catalogId, `${b.x},${b.z}`).toMatch(
          northSouth ? /^res-medium-row-t-\d$/ : /^res-medium-row-\d$/,
        );
        expect(entry.footprint, b.catalogId).toEqual({ w, d });
        expect(entry.lot, b.catalogId).toBe('normal');
        expect(
          takesWholeParcels(plat, b.x, b.z, w, d, 'normal'),
          `${b.catalogId} ${b.x},${b.z}`,
        ).toBe(true);
        const first = plat.parcelAt[tileIndex(b.x, b.z)]!;
        const last = plat.parcelAt[tileIndex(b.x + w - 1, b.z + d - 1)]!;
        expect(last, `${b.catalogId} ${b.x},${b.z}`).toBe(first);
      }
      return registry;
    };

    it('grows 1x2 rows on one normal parcel along an east-west street', () => {
      growRows(false, 100);
    });

    it('grows 2x1 turned rows on one normal parcel along a north-south street', () => {
      growRows(true, 100);
    });

    it.each([0, 255])('cuts the same normal lot at land value %i', (landValue) => {
      growRows(false, landValue);
      growRows(true, landValue);
    });

    it('grows nothing on a strip one tile deep, however many passes', () => {
      const g = makeGrid();
      for (let x = 0; x < 14; x++) {
        g.roadTier[tileIndex(x, 5)] = RoadTier.TwoLane;
        const i = tileIndex(x, 6);
        g.zone[i] = row;
        g.power[i] = 1;
        g.watered[i] = 1;
        g.sewered[i] = 1;
      }
      expect(growOn(g, rows, 3, row, MILESTONE).all()).toEqual([]);
    });

    describe('keeps its lot through a level-up', () => {
      it.each(['res-medium-row', 'res-medium-row-t'])(
        '%s stays on the same footprint, three homes at every level, height rising',
        (stem) => {
          const ids = [1, 2, 3].map((n) => `${stem}-${n}`);
          const g = twoSidedStreet(stem.endsWith('-t'), 255, row);
          g.fields[FieldId.Education]!.fill(255);
          const registry = new BuildingRegistry(rows);
          const first = rows.find((e) => e.id === ids[0])!;
          expect(registry.place(g, first, 3, 3, 0, BuildingState.Active)).not.toBeNull();
          const onRow = (gg: GridState, x: number, z: number, w: number, d: number): boolean => {
            for (let dz = 0; dz < d; dz++) {
              for (let dx = 0; dx < w; dx++) {
                if (gg.zone[tileIndex(x + dx, z + dz)] !== row) return false;
              }
            }
            return true;
          };
          const growth = new GrowthSystem(rows, constantRng(0), onRow);
          for (let level = 2; level <= 3; level++) {
            growth.tick(g, registry, wantsHomes, MILESTONE, level * 10);
            const standing = registry.all().find((b) => b.x === 3 && b.z === 3)!;
            expect(standing.catalogId).toBe(ids[level - 1]);
            for (const b of registry.all()) b.state = BuildingState.Active;
          }
          const entries = ids.map((id) => rows.find((e) => e.id === id)!);
          for (const e of entries) {
            expect(e.footprint).toEqual(first.footprint);
            expect(e.lot).toBe('normal');
          }
          expect(entries.map((e) => e.units)).toEqual([3, 3, 3]);
          expect(entries[0]!.height).toBeLessThan(entries[1]!.height);
          expect(entries[1]!.height).toBeLessThan(entries[2]!.height);
        },
      );
    });
  });

  describe('the plat changes under empty ground only', () => {
    const entry = (id: string): BuildingCatalogEntry => shipped.find((e) => e.id === id)!;
    const stand = (
      g: GridState,
      registry: BuildingRegistry,
      id: string,
      x: number,
      z: number,
    ): void => {
      expect(
        registry.place(g, entry(id), x, z, 0, BuildingState.Active),
        `${id} ${x},${z}`,
      ).not.toBe(null);
    };
    const setLandValue = (g: GridState, value: number): void => {
      g.fields[FieldId.LandValue]!.fill(value);
    };
    const onZone =
      (zone: ZoneType) =>
      (gg: GridState, x: number, z: number, w: number, d: number): boolean => {
        for (let dz = 0; dz < d; dz++) {
          for (let dx = 0; dx < w; dx++) {
            if (gg.zone[tileIndex(x + dx, z + dz)] !== zone) return false;
          }
        }
        return true;
      };
    /** Growth passes on a registry that already holds houses. */
    const growMore = (
      g: GridState,
      registry: BuildingRegistry,
      catalog: BuildingCatalogEntry[],
      zone: ZoneType,
      milestone: number,
      seed: number,
    ): void => {
      const growth = new GrowthSystem(catalog, seededRng(seed), onZone(zone));
      for (let pass = 0; pass < 64; pass++)
        growth.tick(g, registry, wantsHomes, milestone, pass * 10);
    };
    const footprintTiles = (b: { x: number; z: number }, e: BuildingCatalogEntry): number[] => {
      const tiles: number[] = [];
      for (let dz = 0; dz < e.footprint.d; dz++) {
        for (let dx = 0; dx < e.footprint.w; dx++) tiles.push(tileIndex(b.x + dx, b.z + dz));
      }
      return tiles;
    };
    const overlapsStanding = (
      plat: ReturnType<typeof platOf>,
      registry: BuildingRegistry,
    ): string[] => {
      const bad: string[] = [];
      for (const b of registry.all()) {
        for (const t of footprintTiles(b, entry(b.catalogId))) {
          const n = plat.parcelAt[t]!;
          if (n < 0) continue;
          const p = plat.parcels[n]!;
          bad.push(`${b.catalogId} ${b.x},${b.z} in ${p.lot} ${p.x},${p.z}`);
        }
      }
      return bad;
    };
    const zoneTiles = (g: GridState, zone: ZoneType): { x: number; z: number }[] => {
      const out: { x: number; z: number }[] = [];
      for (let z = 0; z < g.size; z++) {
        for (let x = 0; x < g.size; x++) if (g.zone[tileIndex(x, z)] === zone) out.push({ x, z });
      }
      return out;
    };

    it('re-zoning replats empty ground and leaves the standing houses where they are', () => {
      const g = twoSidedStreet(false, 100);
      const registry = new BuildingRegistry(shipped);
      stand(g, registry, 'res-normal-1', 2, 6);
      stand(g, registry, 'res-normal-1', 7, 3);
      const before = registry.all().map((b) => ({ ...b }));
      const houseTiles = before.flatMap((b) => footprintTiles(b, entry(b.catalogId)));

      const applied = setZones(g, zoneTiles(g, ZoneType.ResLow), ZoneType.ResMedium);
      expect(applied.length).toBe(4 * 14 - houseTiles.length);

      expect(registry.all().map((b) => ({ id: b.id, c: b.catalogId, x: b.x, z: b.z }))).toEqual(
        before.map((b) => ({ id: b.id, c: b.catalogId, x: b.x, z: b.z })),
      );
      for (const t of houseTiles) expect(g.zone[t]).toBe(ZoneType.ResLow);

      const plat = platOf(plain(g), ZoneType.ResMedium);
      expect(plat.parcels.length).toBeGreaterThan(0);
      for (const p of plat.parcels) expect(p.lot).toBe('normal');
      expect(overlapsStanding(plat, registry)).toEqual([]);

      const blocks = shipped.filter((e) => e.zone === ZoneType.ResMedium);
      const standingBefore = registry.all().length;
      const growth = new GrowthSystem(blocks, seededRng(3), onZone(ZoneType.ResMedium));
      const known = new Set(registry.all().map((b) => b.id));
      for (let pass = 0; pass < 64; pass++) {
        const cut = platOf(plain(g), ZoneType.ResMedium);
        growth.tick(g, registry, wantsHomes, 2, pass * 10);
        for (const b of registry.all()) {
          if (known.has(b.id)) continue;
          known.add(b.id);
          expect(entry(b.catalogId).footprint).toEqual({ w: 2, d: 2 });
          expect(takesWholeParcels(cut, b.x, b.z, 2, 2, 'normal'), `${b.x},${b.z}`).toBe(true);
        }
      }
      expect(registry.all().length).toBeGreaterThan(standingBefore);
      for (const o of before) {
        const now = registry.get(o.id)!;
        expect(now.catalogId).toBe(o.catalogId);
        expect([now.x, now.z]).toEqual([o.x, o.z]);
      }
    });

    it('land value rising re-cuts the empty ground as double lots and leaves the houses be', () => {
      const g = twoSidedStreet(false, 100);
      const registry = new BuildingRegistry(shipped);
      stand(g, registry, 'res-normal-1', 2, 6);
      stand(g, registry, 'res-normal-1', 8, 3);
      setLandValue(g, 200);

      const plat = platOf(plain(g), ZoneType.ResLow);
      expect(plat.parcels.length).toBeGreaterThan(0);
      // A double lot is 2x2 and each side is two deep: a double fits wherever two
      // free tiles run along the street, and a single leftover tile cannot hold
      // one, so it plats normal, the largest that fits.
      for (const p of plat.parcels) {
        expect(['double', 'normal'], `${p.lot} ${p.x},${p.z}`).toContain(p.lot);
        if (p.lot === 'normal') expect(p.w).toBe(1);
      }
      expect(plat.parcels.filter((p) => p.lot === 'double').length).toBeGreaterThan(0);
      expect(overlapsStanding(plat, registry)).toEqual([]);
      for (const b of registry.all()) {
        expect(b.catalogId).toBe('res-normal-1');
        expect(footprintTiles(b, entry(b.catalogId))).toHaveLength(2);
      }

      const old = registry.all().map((b) => ({ x: b.x, z: b.z }));
      growMore(
        g,
        registry,
        shipped.filter((e) => e.zone === ZoneType.ResLow && e.kind === 'detached'),
        ZoneType.ResLow,
        1,
        4,
      );
      const all = registry.all();
      expect(all.length).toBeGreaterThan(old.length);
      for (const o of old) {
        const b = all.find((a) => a.x === o.x && a.z === o.z)!;
        // A level-up swaps the entry but keeps the normal lot and its footprint.
        expect(entry(b.catalogId).lot).toBe('normal');
        expect(entry(b.catalogId).footprint).toEqual({ w: 1, d: 2 });
      }
      const fresh = all.filter((a) => !old.some((o) => o.x === a.x && o.z === a.z));
      expect(fresh.length).toBeGreaterThan(0);
      for (const b of fresh) {
        const e = entry(b.catalogId);
        expect(['double', 'normal'], b.catalogId).toContain(e.lot);
        if (e.lot === 'normal') expect(e.footprint.w).toBe(1);
      }
      // No two buildings share a tile.
      const used = all.flatMap((b) => footprintTiles(b, entry(b.catalogId)));
      expect(new Set(used).size).toBe(used.length);
    });

    it('land value falling re-cuts the gaps as half lots and leaves the doubles standing', () => {
      const g = twoSidedStreet(false, 200);
      const registry = new BuildingRegistry(shipped);
      for (const [x, z] of [
        [1, 6],
        [5, 6],
        [3, 3],
      ] as const) {
        stand(g, registry, 'res-low-1', x, z);
      }
      const doubles = registry.all().map((b) => ({ id: b.id, x: b.x, z: b.z }));
      setLandValue(g, 20);

      const plat = platOf(plain(g), ZoneType.ResLow);
      expect(plat.parcels.length).toBeGreaterThan(0);
      for (const p of plat.parcels) expect(p.lot, `${p.x},${p.z}`).toBe('half');
      expect(overlapsStanding(plat, registry)).toEqual([]);

      const halfKinds = shipped.filter((e) => e.zone === ZoneType.ResLow && e.lot === 'half');
      expect(halfKinds.length).toBeGreaterThan(0);
      const catalog = shipped.filter((e) => e.zone === ZoneType.ResLow);
      growMore(g, registry, catalog, ZoneType.ResLow, 1, 5);
      const all = registry.all();
      expect(all.length).toBeGreaterThan(doubles.length);
      for (const d of doubles) {
        const b = registry.get(d.id)!;
        expect([b.x, b.z, entry(b.catalogId).lot]).toEqual([d.x, d.z, 'double']);
        expect(entry(b.catalogId).footprint).toEqual({ w: 2, d: 2 });
      }
      for (const b of all.filter((a) => !doubles.some((d) => d.id === a.id))) {
        expect(b.catalogId, `${b.x},${b.z}`).toMatch(/^res-(half|duplex-h|fourplex-h)-/);
      }
    });

    it('cuts the same plat twice on an unchanged grid', () => {
      const g = twoSidedStreet(false, 100);
      const registry = new BuildingRegistry(shipped);
      stand(g, registry, 'res-normal-1', 2, 6);
      expect(platOf(plain(g), ZoneType.ResLow)).toEqual(platOf(plain(g), ZoneType.ResLow));
      growMore(g, registry, shipped, ZoneType.ResLow, 1, 6);
      expect(platOf(plain(g), ZoneType.ResLow)).toEqual(platOf(plain(g), ZoneType.ResLow));
    });
  });
});

describe('a business opens where the town has room for its jobs', () => {
  const wantsShops: DemandLevels = { res: 0, com: 1, ind: 0 };
  const business = (
    id: string,
    kind: BuildingKind,
    zone: ZoneType,
    level: number,
    w: number,
    d: number,
    jobs: number,
    share?: number,
  ): BuildingCatalogEntry => ({
    ...resL1,
    id,
    category: 'com',
    zone,
    kind,
    level,
    share,
    footprint: { w, d },
    // One storey, as the catalog's shops are: the floor sets the parking a lot must hold.
    height: 4.5,
    residents: undefined,
    jobs,
  });
  const shop = business('shop-1', 'shop', ZoneType.ComLow, 1, 1, 1, 8, 1);
  const strip = business('strip-1', 'strip', ZoneType.ComLow, 1, 3, 2, 51, 1000);
  /** The strip's building on the lot that holds its whole code with no kerb credit. */
  const stripLot: BuildingCatalogEntry = {
    ...strip,
    id: 'strip-1-lot5x2',
    share: undefined,
    footprint: { w: 5, d: 2 },
    bodyFootprint: { w: 3, d: 2 },
  };
  const office1 = business('office-1', 'office', ZoneType.ComHigh, 1, 2, 2, 228, 1);
  const office2 = business('office-2', 'office', ZoneType.ComHigh, 2, 3, 3, 820);
  const catalog = [shop, strip, stripLot, office1, office2];
  const onZoned =
    (zone: ZoneType) => (g: GridState, x: number, z: number, w: number, d: number) => {
      for (let dz = 0; dz < d; dz++) {
        for (let dx = 0; dx < w; dx++) {
          if (g.zone[tileIndex(x + dx, z + dz)] !== zone) return false;
        }
      }
      return true;
    };
  /** A street along z = 0 and a served block of `zone` below it, as desirable as land gets. */
  function block(zone: ZoneType, w: number, d: number): GridState {
    const g = makeGrid();
    g.fields[FieldId.LandValue]!.fill(255);
    for (let x = 0; x < w + 2; x++) g.roadTier[tileIndex(x, 0)] = RoadTier.TwoLane;
    for (let z = 1; z <= d; z++) {
      for (let x = 0; x < w; x++) {
        const i = tileIndex(x, z);
        g.zone[i] = zone;
        g.power[i] = 1;
        g.watered[i] = 1;
        g.sewered[i] = 1;
      }
    }
    return g;
  }

  it('keeps only the kinds whose jobs fit the room, and always the smallest', () => {
    expect(withinRoom([shop, strip], 'com', { com: 10, ind: 0 })).toEqual([shop]);
    expect(withinRoom([shop, strip], 'com', { com: 60, ind: 0 })).toEqual([shop, strip]);
    expect(withinRoom([shop, strip], 'com', { com: -5, ind: 0 })).toEqual([shop]);
    expect(withinRoom([strip], 'com', { com: 0, ind: 0 })).toEqual([strip]);
    expect(withinRoom([shop, strip], 'res', { com: 0, ind: 0 })).toEqual([shop, strip]);
    expect(withinRoom([shop, strip], 'com', UNLIMITED_ROOM)).toEqual([shop, strip]);
  });

  it('grows a corner shop, not a shopping strip, where the town supports ten jobs', () => {
    const g = block(ZoneType.ComLow, 6, 2);
    const registry = new BuildingRegistry(catalog);
    // A roll near one would pick the strip, the heavier kind, whenever it is a candidate.
    const growth = new GrowthSystem(catalog, constantRng(0.99), onZoned(ZoneType.ComLow));
    growth.tick(g, registry, wantsShops, 1, 0, UNMETERED_SUPPLY, {
      com: 10,
      ind: 0,
      res: Infinity,
      comSupported: 10,
    });
    const grown = registry.all().map((b) => b.catalogId);
    expect(grown.length).toBeGreaterThan(0);
    expect(new Set(grown)).toEqual(new Set(['shop-1']));
  });

  it('grows the strip where the town has room for it, and hands the room out once a pass', () => {
    const g = block(ZoneType.ComLow, 6, 3);
    // A second street fronts the far row, a strip one tile deep that only a shop fits.
    for (let x = 0; x < 8; x++) g.roadTier[tileIndex(x, 4)] = RoadTier.TwoLane;
    const registry = new BuildingRegistry(catalog);
    const growth = new GrowthSystem(catalog, constantRng(0.99), onZoned(ZoneType.ComLow));
    // Room for one strip and a little over: the first lot takes it, the next gets a shop.
    // With no kerb parking on the street, the strip stands on the lot that holds its code.
    growth.tick(g, registry, wantsShops, 1, 0, UNMETERED_SUPPLY, {
      com: 60,
      ind: 0,
      res: Infinity,
      comSupported: 60,
    });
    expect(registry.all().map((b) => b.catalogId)).toEqual(['strip-1-lot5x2', 'shop-1']);
  });

  it('turns a strip a quarter to stand on the frontage of a north-south street', () => {
    const g = makeGrid();
    g.fields[FieldId.LandValue]!.fill(255);
    for (let z = 0; z < 12; z++) g.roadTier[tileIndex(0, z)] = RoadTier.TwoLane;
    for (let z = 0; z < 12; z++) {
      for (let x = 1; x <= 2; x++) {
        const i = tileIndex(x, z);
        g.zone[i] = ZoneType.ComLow;
        g.power[i] = 1;
        g.watered[i] = 1;
        g.sewered[i] = 1;
      }
    }
    const registry = new BuildingRegistry([strip, stripLot]);
    const growth = new GrowthSystem([strip, stripLot], constantRng(0.99), onZoned(ZoneType.ComLow));
    for (let pass = 0; pass < 32; pass++) {
      growth.tick(g, registry, wantsShops, 1, pass * 10, UNMETERED_SUPPLY, UNLIMITED_ROOM);
    }
    const grown = registry.all();
    expect(grown.length).toBeGreaterThan(0);
    for (const b of grown) {
      expect(b.rotation).toBe(1);
      expect(b.x).toBe(1);
    }
  });

  /** A served ComLow block `depth` deep on `side` of its one street: z in 1..depth, street below it for 'S'; x in 1..depth, street right of it for 'E'. */
  function fronting(side: 'S' | 'E', depth: number): GridState {
    const g = makeGrid();
    g.fields[FieldId.LandValue]!.fill(255);
    for (let i = 0; i < 8; i++) {
      const [sx, sz] = side === 'S' ? [i, depth + 1] : [depth + 1, i];
      g.roadTier[tileIndex(sx, sz)] = RoadTier.TwoLane;
    }
    for (let along = side === 'S' ? 0 : 1; along <= 6; along++) {
      for (let across = 1; across <= depth; across++) {
        const i = side === 'S' ? tileIndex(along, across) : tileIndex(across, along);
        g.zone[i] = ZoneType.ComLow;
        g.power[i] = 1;
        g.watered[i] = 1;
        g.sewered[i] = 1;
      }
    }
    return g;
  }
  const growAcrossPasses = (
    g: GridState,
    cat: BuildingCatalogEntry[],
    rng = constantRng(0.99),
    room: GrowthRoom = UNLIMITED_ROOM,
    passes = 32,
  ): BuildingRegistry => {
    const registry = new BuildingRegistry(cat);
    const growth = new GrowthSystem(cat, rng, onZoned(ZoneType.ComLow));
    for (let pass = 0; pass < passes; pass++) {
      growth.tick(g, registry, wantsShops, 1, pass * 10, UNMETERED_SUPPLY, room);
    }
    return registry;
  };

  it('grows corner shops on the street row of a block fronting south', () => {
    const registry = growAcrossPasses(fronting('S', 2), [shop]);
    const grown = registry.all();
    expect(grown.length).toBeGreaterThan(0);
    for (const b of grown) expect(b.z).toBe(2);
  });

  it('grows corner shops on the street row of a block fronting east', () => {
    const registry = growAcrossPasses(fronting('E', 2), [shop]);
    const grown = registry.all();
    expect(grown.length).toBeGreaterThan(0);
    for (const b of grown) expect(b.x).toBe(2);
  });

  it('lets a corner shop and a deeper kind compete at the same south-front street-row tile', () => {
    const fuel = business('fuel-1', 'fuel', ZoneType.ComLow, 1, 1, 2, 9, 1);
    const one = business('shop-1', 'shop', ZoneType.ComLow, 1, 1, 1, 9, 1);
    // Each street-row lot rolls its own kind by its tile, so a row of lots shows both.
    const registry = growAcrossPasses(fronting('S', 2), [one, fuel], constantRng(0), {
      com: 900,
      ind: 0,
      res: Infinity,
      comSupported: 900,
    });
    expect(new Set(registry.all().map((b) => b.catalogId))).toEqual(new Set(['shop-1', 'fuel-1']));
  });

  describe('a shop levels up deeper on its own street edge', () => {
    const fuel2 = business('fuel-2', 'fuel', ZoneType.ComLow, 2, 3, 2, 20);
    const fuel3 = business('fuel-3', 'fuel', ZoneType.ComLow, 3, 3, 3, 30);
    const levelUp = (g: GridState, z: number): BuildingInstance => {
      const cat = [fuel2, fuel3];
      const registry = new BuildingRegistry(cat);
      expect(registry.place(g, fuel2, 0, z, 0, BuildingState.Active)).not.toBeNull();
      // Local commercial waits on a middle and a high school for level 3.
      g.fields[FieldId.MiddleEducation]!.fill(255);
      g.fields[FieldId.HighEducation]!.fill(255);
      const growth = new GrowthSystem(cat, constantRng(0), onZoned(ZoneType.ComLow));
      growth.tick(g, registry, wantsShops, 1, 0, UNMETERED_SUPPLY, UNLIMITED_ROOM);
      expect(registry.all().map((b) => b.catalogId)).toEqual(['fuel-3']);
      return registry.all()[0]!;
    };

    it('keeps the south edge and moves the min corner back', () => {
      const g = fronting('S', 3);
      const grown = levelUp(g, 2);
      expect(grown.z).toBe(1);
      expect(grown.x).toBe(0);
    });

    it('stays Active when the deeper lot puts its min corner four tiles from the street', () => {
      const deep3 = business('fuel-3', 'fuel', ZoneType.ComLow, 3, 3, 4, 30);
      const cat = [fuel2, deep3];
      const g = fronting('S', 4);
      const registry = new BuildingRegistry(cat);
      expect(registry.place(g, fuel2, 0, 3, 0, BuildingState.Active)).not.toBeNull();
      g.fields[FieldId.MiddleEducation]!.fill(255);
      g.fields[FieldId.HighEducation]!.fill(255);
      const growth = new GrowthSystem(cat, constantRng(0), onZoned(ZoneType.ComLow));
      for (let t = 0; t < 500; t++) {
        growth.tick(g, registry, wantsShops, 1, t, UNMETERED_SUPPLY, UNLIMITED_ROOM);
      }
      const grown = registry.all().filter((b) => b.catalogId === 'fuel-3');
      expect(grown).toHaveLength(1);
      expect(grown[0]!.z).toBe(1);
      expect(grown[0]!.state).toBe(BuildingState.Active);
      expect(grown[0]!.problems & Problem.NoRoad).toBe(0);
    });

    it('keeps the north edge and the anchor on a north front', () => {
      const g = fronting('S', 3);
      for (let x = 0; x < 8; x++) {
        g.roadTier[tileIndex(x, 4)] = 0;
        g.roadTier[tileIndex(x, 0)] = RoadTier.TwoLane;
      }
      const grown = levelUp(g, 1);
      expect(grown.z).toBe(1);
      expect(grown.x).toBe(0);
    });
  });

  it('lets a business level up only with room for the jobs it adds', () => {
    const g = block(ZoneType.ComHigh, 3, 3);
    const registry = new BuildingRegistry(catalog);
    const inst = registry.place(g, office1, 0, 1, 0, BuildingState.Active)!;
    g.fields[FieldId.LandValue]![tileIndex(0, 1)] = 200;
    const growth = new GrowthSystem(catalog, constantRng(0), onZoned(ZoneType.ComHigh));

    growth.tick(g, registry, wantsShops, 4, 0, UNMETERED_SUPPLY, {
      com: 500,
      ind: 0,
      res: Infinity,
      comSupported: 500,
    });
    expect(registry.get(inst.id)!.level).toBe(1);

    growth.tick(g, registry, wantsShops, 4, 10, UNMETERED_SUPPLY, {
      com: 592,
      ind: 0,
      res: Infinity,
      comSupported: 592,
    });
    expect(registry.get(inst.id)).toBeUndefined();
    expect(registry.all().map((b) => b.catalogId)).toEqual(['office-2']);
  });

  it('never holds a home to the job room: homes follow residential demand and the housing room', () => {
    const g = block(ZoneType.ResLow, 2, 2);
    g.fields[FieldId.LandValue]!.fill(100);
    const registry = new BuildingRegistry(growthCatalog);
    const growth = new GrowthSystem(growthCatalog, constantRng(0), alwaysTrue);
    growth.tick(g, registry, { res: 1, com: 0, ind: 0 }, 0, 0, UNMETERED_SUPPLY, {
      com: -100,
      ind: -100,
      res: Infinity,
      comSupported: 0,
    });
    expect(registry.all().length).toBeGreaterThan(0);
  });

  describe('a home opens where the town has room for its people', () => {
    const wantsHomes: DemandLevels = { res: 1, com: 0, ind: 0 };
    const roomOf = (res: number): GrowthRoom => ({ ...UNLIMITED_ROOM, res });
    /** A row of served ResLow lots wide enough that one pass meets two of them (the scan strides 32 tiles). */
    function homesAfterOnePass(res: number, cat = growthCatalog): number {
      const g = block(ZoneType.ResLow, 64, 1);
      g.fields[FieldId.LandValue]!.fill(100);
      const registry = new BuildingRegistry(cat);
      new GrowthSystem(cat, constantRng(0), alwaysTrue).tick(
        g,
        registry,
        wantsHomes,
        0,
        0,
        UNMETERED_SUPPLY,
        roomOf(res),
      );
      return registry.all().length;
    }

    it('takes each home’s people from the room within the pass', () => {
      expect(homesAfterOnePass(Infinity)).toBe(2);
      expect(homesAfterOnePass(8)).toBe(2); // two 4-person homes
      expect(homesAfterOnePass(4)).toBe(1);
    });

    it('opens nothing where there is no room, and the lot’s smallest home where some is left', () => {
      expect(homesAfterOnePass(0)).toBe(0);
      expect(homesAfterOnePass(-30)).toBe(0);
      expect(homesAfterOnePass(1)).toBe(1); // a 4-person home does not fit 1, but the room is not spent
    });

    it('holds a mixed block to the housing room as well as commerce’s room', () => {
      const cat = [mixedL1];
      const grow = (res: number, com: number): number => {
        const g = block(ZoneType.Mixed, 64, 2);
        g.fields[FieldId.LandValue]!.fill(100);
        const registry = new BuildingRegistry(cat);
        new GrowthSystem(cat, constantRng(0), alwaysTrue).tick(
          g,
          registry,
          { res: 1, com: 0, ind: 0 },
          3,
          0,
          UNMETERED_SUPPLY,
          { com, ind: 0, res, comSupported: com },
        );
        return registry.all().length;
      };
      expect(grow(Infinity, Infinity)).toBeGreaterThan(0);
      expect(grow(0, Infinity)).toBe(0);
      expect(grow(Infinity, 0)).toBe(0);
    });

    /** `from` standing Active at (5, 5) with land value 200, one pass with `res` people of room; what stands there. */
    function levelUp(from: BuildingCatalogEntry, to: BuildingCatalogEntry, res: number): string {
      const cat = [from, to];
      const g = makeGrid();
      const registry = new BuildingRegistry(cat);
      registry.place(g, from, 5, 5, 0, BuildingState.Active);
      keepServiced(g, 5, 5);
      g.fields[FieldId.LandValue]![tileIndex(5, 5)] = 200;
      new GrowthSystem(cat, constantRng(0), alwaysTrue).tick(
        g,
        registry,
        wantsHomes,
        0,
        0,
        UNMETERED_SUPPLY,
        roomOf(res),
      );
      return registry.all().find((b) => b.x === 5 && b.z === 5)!.catalogId;
    }

    it('lets a level-up add people only where they fit, and takes them from the room', () => {
      // res-l2 holds 4 more people than res-l1.
      expect(levelUp(resL1, resL2, 0)).toBe('res-l1');
      expect(levelUp(resL1, resL2, 3)).toBe('res-l1');
      expect(levelUp(resL1, resL2, 4)).toBe('res-l2');
      expect(levelUp(resL1, resL2, Infinity)).toBe('res-l2');
    });

    it('never holds a step that adds nobody, whatever the room', () => {
      const sameFamily: BuildingCatalogEntry = { ...resL2, residents: resL1.residents };
      expect(levelUp(resL1, sameFamily, 0)).toBe('res-l2');
      expect(levelUp(resL1, sameFamily, -50)).toBe('res-l2');
    });
  });

  describe('a business takes whole lots along its frontage', () => {
    const shippedAll = (catalogData as { buildings: BuildingCatalogEntry[] }).buildings;
    const comLow = shippedAll.filter((e) => e.zone === ZoneType.ComLow);
    const one = (id: string): BuildingCatalogEntry => shippedAll.find((e) => e.id === id)!;
    /** A kind's entry and the larger lots the catalog holds for its building at that level. */
    const withLots = (id: string): BuildingCatalogEntry[] => {
      const kind = one(id);
      return shippedAll.filter(
        (e) =>
          e === kind ||
          (e.bodyFootprint !== undefined && e.kind === kind.kind && e.level === kind.level),
      );
    };
    const preGrowthPlat = (g: GridState): ReturnType<typeof platOf> =>
      platOf(platSourceOf(g, null, g.fields[FieldId.LandValue]), ZoneType.ComLow);
    const grow = (g: GridState, catalog: BuildingCatalogEntry[], passes = 32): BuildingRegistry => {
      const registry = new BuildingRegistry(catalog);
      const growth = new GrowthSystem(catalog, constantRng(0.99), onZoned(ZoneType.ComLow));
      for (let pass = 0; pass < passes; pass++) {
        growth.tick(g, registry, wantsShops, 1, pass * 10, UNMETERED_SUPPLY, UNLIMITED_ROOM);
      }
      return registry;
    };
    /** The distinct parcels under the row of tiles a building stands on along its street. */
    const rowParcels = (plat: ReturnType<typeof platOf>, cells: [number, number][]): Set<number> =>
      new Set(cells.map(([x, z]) => plat.parcelAt[tileIndex(x, z)]!));

    it('stands a corner shop on a half lot where the strip is one tile deep', () => {
      const g = block(ZoneType.ComLow, 8, 1);
      const plat = preGrowthPlat(g);
      const registry = grow(g, comLow);
      const grown = registry.all();
      expect(grown.length).toBeGreaterThan(0);
      for (const b of grown) {
        expect(b.catalogId).toBe('com-low-1');
        const p = plat.parcels[plat.parcelAt[tileIndex(b.x, b.z)]!]!;
        expect([p.lot, p.x, p.z, p.w, p.d]).toEqual(['half', b.x, b.z, 1, 1]);
      }
    });

    // With no kerb parking on the street, each kind stands on the lot that
    // holds its whole code: the strip's five lots, the grocery's five.
    it('stands a shopping strip on five whole lots, upright on an east-west street', () => {
      const g = block(ZoneType.ComLow, 9, 2);
      const plat = preGrowthPlat(g);
      const grown = grow(g, withLots('com-strip-1')).all();
      expect(grown.length).toBeGreaterThan(0);
      for (const b of grown) {
        expect(b.catalogId).toBe('com-strip-1-lot5x2');
        expect(b.rotation).toBe(0);
        const row: [number, number][] = [0, 1, 2, 3, 4].map((dx) => [b.x + dx, b.z]);
        const parcels = rowParcels(plat, row);
        expect(parcels.size, `${b.x},${b.z}`).toBe(5);
        for (const n of parcels) {
          const p = plat.parcels[n]!;
          expect(n).toBeGreaterThanOrEqual(0);
          expect(p.lot).toBe('normal');
          expect(p.x).toBeGreaterThanOrEqual(b.x);
          expect(p.x + p.w).toBeLessThanOrEqual(b.x + 5);
          expect(p.z).toBe(b.z);
        }
      }
    });

    it('stands a grocery on five lots and the yard behind them', () => {
      const g = block(ZoneType.ComLow, 9, 3);
      const plat = preGrowthPlat(g);
      const grown = grow(g, withLots('com-market-1')).all();
      expect(grown.length).toBeGreaterThan(0);
      for (const b of grown) {
        expect(b.catalogId).toBe('com-market-1-lot5x3');
        expect(b.rotation).toBe(0);
        const along = [0, 1, 2, 3, 4];
        const front = rowParcels(
          plat,
          along.map((dx) => [b.x + dx, b.z] as [number, number]),
        );
        expect(front.size, `${b.x},${b.z}`).toBe(5);
        for (const n of front) {
          const p = plat.parcels[n]!;
          expect(n).toBeGreaterThanOrEqual(0);
          expect(p.x).toBeGreaterThanOrEqual(b.x);
          expect(p.x + p.w).toBeLessThanOrEqual(b.x + 5);
        }
        for (const dx of along) {
          expect(plat.parcelAt[tileIndex(b.x + dx, b.z + 2)]).toBe(-1);
        }
      }
    });

    it('turns a strip to lie along a north-south street on whole lots', () => {
      const g = makeGrid();
      g.fields[FieldId.LandValue]!.fill(255);
      for (let z = 0; z < 12; z++) g.roadTier[tileIndex(0, z)] = RoadTier.TwoLane;
      for (let z = 0; z < 12; z++) {
        for (let x = 1; x <= 2; x++) {
          const i = tileIndex(x, z);
          g.zone[i] = ZoneType.ComLow;
          g.power[i] = 1;
          g.watered[i] = 1;
          g.sewered[i] = 1;
        }
      }
      const plat = preGrowthPlat(g);
      const grown = grow(g, withLots('com-strip-1')).all();
      expect(grown.length).toBeGreaterThan(0);
      for (const b of grown) {
        expect(b.rotation).toBe(1);
        // Turned, the 5x2 footprint is 2 wide by 5 along the street.
        expect(takesFrontageLots(plat, b.x, b.z, 2, 5), `${b.x},${b.z}`).toBe(true);
        const parcels = rowParcels(
          plat,
          [0, 1, 2, 3, 4].map((dz) => [b.x, b.z + dz] as [number, number]),
        );
        expect(parcels.size).toBe(5);
      }
    });

    describe('redevelopment', () => {
      const restaurant1 = one('com-restaurant-1');
      const tickOnce = (g: GridState, registry: BuildingRegistry): void => {
        const growth = new GrowthSystem(comLow, constantRng(0.99), onZoned(ZoneType.ComLow));
        growth.tick(g, registry, wantsShops, 1, 0, UNMETERED_SUPPLY, UNLIMITED_ROOM);
      };

      // With no kerb parking on the street, a restaurant's second level needs
      // the three-lot site that holds its code; the two-lot one does not.
      it('takes the empty lots beside it when a restaurant grows', () => {
        const g = block(ZoneType.ComLow, 4, 2);
        const registry = new BuildingRegistry(comLow);
        registry.place(g, restaurant1, 0, 1, 0, BuildingState.Active);
        tickOnce(g, registry);
        const grown = registry.all().find((b) => b.catalogId === 'com-restaurant-2-lot3x2');
        expect(grown).toBeDefined();
        expect([grown!.x, grown!.z]).toEqual([0, 1]);
        expect(registry.all().some((b) => b.catalogId === 'com-restaurant-1' && b.x === 0)).toBe(
          false,
        );
        for (const x of [0, 1, 2]) {
          for (const z of [1, 2]) expect(g.buildingId[tileIndex(x, z)]).toBe(grown!.id);
        }
      });

      it('stays as it is when a shop already stands on the lot beside it', () => {
        const g = block(ZoneType.ComLow, 4, 2);
        const registry = new BuildingRegistry(comLow);
        const old = registry.place(g, restaurant1, 0, 1, 0, BuildingState.Active)!;
        registry.place(g, one('com-low-1'), 1, 1, 0, BuildingState.Active);
        tickOnce(g, registry);
        expect(registry.get(old.id)?.catalogId).toBe('com-restaurant-1');
        expect(registry.all().some((b) => b.catalogId === 'com-restaurant-2')).toBe(false);
      });

      /** Two deep along a north-south street at x = 0: the lots are 2 wide and 1 along it. */
      const westStreet = (): GridState => {
        const g = makeGrid();
        g.fields[FieldId.LandValue]!.fill(255);
        for (let z = 0; z < 8; z++) g.roadTier[tileIndex(0, z)] = RoadTier.TwoLane;
        for (let z = 1; z < 7; z++) {
          for (let x = 1; x <= 2; x++) {
            const i = tileIndex(x, z);
            g.zone[i] = ZoneType.ComLow;
            g.power[i] = 1;
            g.watered[i] = 1;
            g.sewered[i] = 1;
          }
        }
        return g;
      };

      it('grows along the street when it stands turned to it', () => {
        const g = westStreet();
        const registry = new BuildingRegistry(comLow);
        registry.place(g, restaurant1, 1, 2, 1, BuildingState.Active);
        tickOnce(g, registry);
        const grown = registry.all().find((b) => b.catalogId === 'com-restaurant-2-lot3x2');
        expect([grown?.x, grown?.z, grown?.rotation]).toEqual([1, 2, 1]);
      });

      it('never grows into the middle of lots that front another way', () => {
        // Upright against a west-fronting street, its 2x2 would take the far
        // half of two lots and leave the street edge to a stranger.
        const g = westStreet();
        const registry = new BuildingRegistry(comLow);
        const old = registry.place(g, restaurant1, 1, 2, 0, BuildingState.Active)!;
        tickOnce(g, registry);
        expect(registry.get(old.id)?.catalogId).toBe('com-restaurant-1');
        expect(registry.all().some((b) => b.catalogId === 'com-restaurant-2')).toBe(false);
      });
    });
  });

  describe('dense flats start on one normal lot and assemble their neighbours', () => {
    const shippedAll = (catalogData as { buildings: BuildingCatalogEntry[] }).buildings;
    const resHigh = shippedAll.filter((e) => e.zone === ZoneType.ResHigh);
    const mixed = shippedAll.filter((e) => e.zone === ZoneType.Mixed);
    const one = (id: string): BuildingCatalogEntry => shippedAll.find((e) => e.id === id)!;
    const flats1 = one('res-high-1');
    const tick = (
      g: GridState,
      registry: BuildingRegistry,
      cat: BuildingCatalogEntry[],
      zone: ZoneType,
      demand: DemandLevels,
    ): void => {
      new GrowthSystem(cat, constantRng(0), onZoned(zone)).tick(
        g,
        registry,
        demand,
        5,
        0,
        UNMETERED_SUPPLY,
        UNLIMITED_ROOM,
      );
    };
    const noDemand: DemandLevels = { res: 0, com: 0, ind: 0 };
    /** A flats at (1,1) facing the street at z = 0 in a three-lot run, with chosen neighbours on its east and west lots. */
    const flatsBetween = (
      east: boolean,
      west: boolean,
    ): { g: GridState; registry: BuildingRegistry; id: number } => {
      const g = block(ZoneType.ResHigh, 3, 2);
      const registry = new BuildingRegistry(resHigh);
      const inst = registry.place(g, flats1, 1, 1, 0, BuildingState.Active)!;
      if (east) registry.place(g, flats1, 2, 1, 0, BuildingState.Active);
      if (west) registry.place(g, flats1, 0, 1, 0, BuildingState.Active);
      tick(g, registry, resHigh, ZoneType.ResHigh, noDemand);
      return { g, registry, id: inst.id };
    };
    const grownFlats = (registry: BuildingRegistry): BuildingInstance | undefined =>
      registry.all().find((b) => b.catalogId === 'res-high-2');

    it('takes the free lot to its west when the east lot is built on', () => {
      const { registry } = flatsBetween(true, false);
      const grown = grownFlats(registry)!;
      expect([grown.x, grown.z]).toEqual([0, 1]);
    });

    it('takes the free lot to its east when the west lot is built on', () => {
      const { registry } = flatsBetween(false, true);
      const grown = grownFlats(registry)!;
      expect([grown.x, grown.z]).toEqual([1, 1]);
    });

    it('stays as it is when both neighbours are built on', () => {
      const { registry, id } = flatsBetween(true, true);
      expect(grownFlats(registry)).toBeUndefined();
      const old = registry.get(id)!;
      expect([old.catalogId, old.x, old.z]).toEqual(['res-high-1', 1, 1]);
    });

    it('takes the free lot north of it on an east-fronting street', () => {
      const g = makeGrid();
      g.fields[FieldId.LandValue]!.fill(255);
      for (let z = 0; z < 8; z++) g.roadTier[tileIndex(3, z)] = RoadTier.TwoLane;
      for (let z = 1; z < 7; z++) {
        for (let x = 1; x <= 2; x++) {
          const i = tileIndex(x, z);
          g.zone[i] = ZoneType.ResHigh;
          g.power[i] = 1;
          g.watered[i] = 1;
          g.sewered[i] = 1;
        }
      }
      const registry = new BuildingRegistry(resHigh);
      registry.place(g, flats1, 1, 3, 1, BuildingState.Active);
      registry.place(g, flats1, 1, 4, 1, BuildingState.Active);
      tick(g, registry, resHigh, ZoneType.ResHigh, noDemand);
      const grown = grownFlats(registry)!;
      expect([grown.x, grown.z, grown.rotation]).toEqual([1, 2, 1]);
    });

    // A block two lots deep holds the 2x2 lot its car park needs, so the flats
    // open on two normal lots side by side (before: on one normal lot each).
    it.each([
      ['high-density flats', ZoneType.ResHigh, resHigh, 'res-high-1-lot2x2'],
      ['shopfront flats', ZoneType.Mixed, mixed, 'mixed-1-lot2x2'],
    ])('opens %s on the 2x2 lot its car park needs', (_name, zone, cat, id) => {
      const g = block(zone, 8, 2);
      const plat = platOf(platSourceOf(g, null, g.fields[FieldId.LandValue]), zone);
      const registry = new BuildingRegistry(cat);
      tick(g, registry, cat, zone, { res: 1, com: 1, ind: 0 });
      const first = registry.all();
      expect(first.length).toBeGreaterThan(0);
      for (const b of first) {
        expect(b.level).toBe(1);
        expect(b.catalogId).toBe(id);
        expect(takesFrontageLots(plat, b.x, b.z, 2, 2, 'N'), `${b.x},${b.z}`).toBe(true);
        const p = plat.parcels[plat.parcelAt[tileIndex(b.x, b.z)]!]!;
        expect(p.lot).toBe('normal');
      }
    });

    // Where the site holds no car-park lot, the kind grows on one normal lot, as it always did.
    it.each([
      ['high-density flats', ZoneType.ResHigh, resHigh, 'res-high-1'],
      ['shopfront flats', ZoneType.Mixed, mixed, 'mixed-1'],
    ])('opens %s on one normal lot where no car-park lot fits', (_name, zone, cat, id) => {
      const g = block(zone, 1, 2);
      const plat = platOf(platSourceOf(g, null, g.fields[FieldId.LandValue]), zone);
      const registry = new BuildingRegistry(cat);
      tick(g, registry, cat, zone, { res: 1, com: 1, ind: 0 });
      const first = registry.all();
      expect(first.length).toBeGreaterThan(0);
      for (const b of first) {
        expect(b.level).toBe(1);
        expect(b.catalogId).toBe(id);
        expect(takesFrontageLots(plat, b.x, b.z, 1, 2, 'N'), `${b.x},${b.z}`).toBe(true);
        const p = plat.parcels[plat.parcelAt[tileIndex(b.x, b.z)]!]!;
        expect(p.lot).toBe('normal');
      }
    });
  });

  describe('a level-1 dense kind stands in a car park, and still grows where there is no room for one', () => {
    const all = (catalogData as { buildings: BuildingCatalogEntry[] }).buildings;
    const kinds = [
      { kind: 'midrise', zone: ZoneType.ResHigh, own: 'res-high-1', lot: 'res-high-1-lot2x2' },
      { kind: 'mixed', zone: ZoneType.Mixed, own: 'mixed-1', lot: 'mixed-1-lot2x2' },
      { kind: 'office', zone: ZoneType.ComHigh, own: 'com-high-1', lot: 'com-high-1-lot4x4' },
      { kind: 'hotel', zone: ZoneType.ComHigh, own: 'com-hotel-1', lot: 'com-hotel-1-lot3x3' },
    ] as const;
    const catalogOf = (kind: BuildingKind, zone: ZoneType): BuildingCatalogEntry[] =>
      all.filter((e) => e.kind === kind && e.zone === zone);
    const oldCatalog = (zone: ZoneType): BuildingCatalogEntry[] =>
      all.filter(
        (e) =>
          e.zone === zone &&
          !(
            e.bodyFootprint !== undefined &&
            ['midrise', 'mixed', 'office', 'hotel'].includes(e.kind!)
          ),
      );
    const demand: DemandLevels = { res: 1, com: 1, ind: 0 };
    const grow = (
      g: GridState,
      registry: BuildingRegistry,
      cat: BuildingCatalogEntry[],
      zone: ZoneType,
      pass: number,
    ): void => {
      new GrowthSystem(cat, seededRng(7), onZoned(zone)).tick(
        g,
        registry,
        demand,
        5,
        pass,
        UNMETERED_SUPPLY,
        UNLIMITED_ROOM,
      );
    };
    /** Every building a zone grows over `passes` growth passes, as `pass:id@x,z`. */
    const sequence = (
      zone: ZoneType,
      w: number,
      d: number,
      cat: BuildingCatalogEntry[],
      passes = 14,
    ): string[] => {
      const g = block(zone, w, d);
      const registry = new BuildingRegistry(cat);
      const out: string[] = [];
      for (let pass = 0; pass < passes; pass++) {
        const before = new Set(registry.all().map((b) => b.id));
        grow(g, registry, cat, zone, pass);
        for (const b of registry.all()) {
          if (!before.has(b.id)) out.push(`${pass}:${b.catalogId}@${b.x},${b.z}`);
        }
      }
      return out;
    };

    it.each(kinds)('opens a $kind on the smallest lot that holds its code, on open ground', (k) => {
      const cat = catalogOf(k.kind, k.zone);
      const g = block(k.zone, 8, 6);
      const registry = new BuildingRegistry(cat);
      grow(g, registry, cat, k.zone, 0);
      const grown = registry.all();
      expect(grown.length).toBeGreaterThan(0);
      for (const b of grown) expect(b.catalogId).toBe(k.lot);
    });

    // The widest ground a kind's lot does not fit but its own footprint does.
    it.each([
      { ...kinds[0], w: 1, d: 2 },
      { ...kinds[1], w: 1, d: 2 },
      { ...kinds[2], w: 8, d: 2 },
      { ...kinds[3], w: 8, d: 2 },
    ])('grows a $kind on its own footprint where the zone holds no lot for a car park', (k) => {
      const cat = catalogOf(k.kind, k.zone);
      const g = block(k.zone, k.w, k.d);
      const registry = new BuildingRegistry(cat);
      grow(g, registry, cat, k.zone, 0);
      const grown = registry.all();
      expect(grown.length).toBeGreaterThan(0);
      for (const b of grown) expect(b.catalogId).toBe(k.own);
    });

    it('grows a two-deep ComHigh block exactly what it grew before the car-park lots existed', () => {
      const now = sequence(
        ZoneType.ComHigh,
        8,
        2,
        all.filter((e) => e.zone === ZoneType.ComHigh),
      );
      const before = sequence(ZoneType.ComHigh, 8, 2, oldCatalog(ZoneType.ComHigh));
      expect(now.length).toBeGreaterThan(0);
      expect(now).toEqual(before);
      for (const entry of now) expect(entry).not.toMatch(/lot\d/);
    });

    it.each([ZoneType.ResHigh, ZoneType.Mixed])(
      'grows a one-lot-wide block of zone %s exactly what it grew before',
      (zone) => {
        const cat = all.filter((e) => e.zone === zone);
        const now = sequence(zone, 1, 2, cat);
        const before = sequence(zone, 1, 2, oldCatalog(zone));
        expect(now.length).toBeGreaterThan(0);
        expect(now).toEqual(before);
      },
    );

    it('leaves a standing level-1 building on its own footprint untouched, in a town that grows around it', () => {
      for (const k of kinds) {
        const cat = all.filter((e) => e.zone === k.zone);
        const own = cat.find((e) => e.id === k.own)!;
        const g = block(k.zone, 8, 2);
        const registry = new BuildingRegistry(cat);
        registry.place(g, own, 0, 1, 0, BuildingState.Active);
        for (let pass = 0; pass < 6; pass++) grow(g, registry, cat, k.zone, pass);
        // It stands, never held to the car-park code, and a level-up takes no larger lot.
        const still = registry.all().find((b) => b.x === 0 && b.z === 1)!;
        expect(still, k.own).toBeDefined();
        expect(still.state, k.own).not.toBe(BuildingState.Abandoned);
        expect(still.catalogId, k.own).not.toMatch(/-lot\d/);
        expect(all.find((e) => e.id === still.catalogId)!.kind, k.own).toBe(k.kind);
      }
    });

    it.each(kinds)('levels a $kind on its larger lot up onto the same lot', (k) => {
      const cat = catalogOf(k.kind, k.zone);
      const lot = cat.find((e) => e.id === k.lot)!;
      const g = block(k.zone, 8, 6);
      const registry = new BuildingRegistry(cat);
      const standing = registry.place(g, lot, 1, 1, 0, BuildingState.Active)!;
      for (let pass = 0; pass < 8; pass++) grow(g, registry, cat, k.zone, pass);
      const next = registry.all().find((b) => b.x === 1 && b.z === 1 && b.level === 2);
      expect(next, k.lot).toBeDefined();
      const grownEntry = all.find((e) => e.id === next!.catalogId)!;
      expect(grownEntry.footprint.w).toBeGreaterThanOrEqual(lot.footprint.w);
      expect(grownEntry.footprint.d).toBeGreaterThanOrEqual(lot.footprint.d);
      expect(registry.get(standing.id)).toBeUndefined();
      const garage = garageFor(grownEntry)!;
      expect(garage, grownEntry.id).not.toBeNull();
      expect(garage.deck.u1).toBeLessThanOrEqual(grownEntry.footprint.w * TILE_METERS + 1e-9);
      expect(garage.deck.v1).toBeLessThanOrEqual(grownEntry.footprint.d * TILE_METERS + 1e-9);
      expect(garage.body.u1).toBeLessThanOrEqual(grownEntry.footprint.w * TILE_METERS + 1e-9);
    });

    it('keeps a standing level-1 office on its own footprint when it levels up: the larger lots are for a building that stood on one', () => {
      const cat = all.filter((e) => e.zone === ZoneType.ComHigh);
      const own = cat.find((e) => e.id === 'com-high-1')!;
      const g = block(ZoneType.ComHigh, 8, 6);
      const registry = new BuildingRegistry(cat);
      registry.place(g, own, 1, 1, 0, BuildingState.Active);
      for (let pass = 0; pass < 8; pass++) grow(g, registry, cat, ZoneType.ComHigh, pass);
      const next = registry.all().find((b) => b.x === 1 && b.z === 1 && b.level === 2);
      if (next) expect(next.catalogId).toBe('com-office-2');
    });

    it('never offers a larger level-2 or level-3 lot except to the building that stood on it', () => {
      for (const k of kinds.filter((x) => x.kind === 'office' || x.kind === 'hotel')) {
        const cat = catalogOf(k.kind, k.zone);
        for (const level of [2, 3]) {
          const base = cat.find((e) => e.level === level && e.bodyFootprint === undefined);
          if (!base) continue;
          const lots = footprintsOf(cat, base).filter((e) => e.bodyFootprint !== undefined);
          const lot = cat.find((e) => e.id === k.lot)!;
          for (const l of lots) {
            expect(l.footprint, l.id).toEqual(lot.footprint);
          }
        }
      }
    });
  });
});

describe('a house on prime land is torn down for a plex', () => {
  const shipped = (catalogData as { buildings: BuildingCatalogEntry[] }).buildings;
  // Level 2 is left out so a house on prime land stands for conversion instead
  // of levelling up first.
  const catalog = shipped.filter((e) => e.level !== 2);
  const entry = (id: string): BuildingCatalogEntry => shipped.find((e) => e.id === id)!;
  const noDemand: DemandLevels = { res: 0, com: 0, ind: 0 };
  const PRIME = 255;

  /** A street along z = 0 and powered, watered, zoned land with the given land value below it. */
  function lotGrid(landValue: number): GridState {
    const g = makeGrid();
    for (let x = 0; x < 8; x++) g.roadTier[tileIndex(x, 0)] = RoadTier.TwoLane;
    for (let z = 1; z <= 6; z++) {
      for (let x = 0; x < 8; x++) {
        const i = tileIndex(x, z);
        g.zone[i] = ZoneType.ResLow;
        g.power[i] = 1;
        g.watered[i] = 1;
        g.sewered[i] = 1;
      }
    }
    g.fields[FieldId.LandValue]!.fill(landValue);
    return g;
  }

  /** Stands `id` at (0, 1) and runs one growth pass; returns what stands there afterwards. */
  function pass(
    id: string,
    opts: {
      landValue?: number;
      roll?: number;
      milestone?: number;
      supply?: GrowthSupply;
      rotation?: 0 | 1 | 2 | 3;
      room?: GrowthRoom;
    } = {},
  ): { catalogId: string; state: BuildingState; x: number; z: number; rotation: number } {
    const g = lotGrid(opts.landValue ?? PRIME);
    const registry = new BuildingRegistry(catalog);
    const rotation = opts.rotation ?? 0;
    registry.place(g, entry(id), 0, 1, rotation, BuildingState.Active);
    new GrowthSystem(catalog, constantRng(opts.roll ?? 0), alwaysTrue).tick(
      g,
      registry,
      noDemand,
      opts.milestone ?? 1,
      0,
      opts.supply,
      opts.room,
    );
    const here = registry.all().filter((b) => b.x === 0 && b.z === 1);
    expect(here).toHaveLength(1);
    return here[0]!;
  }

  it('holds a conversion to the housing room: it goes ahead only where the people it adds fit', () => {
    const drawn = pass('res-normal-1').catalogId;
    const added = entry(drawn).residents! - entry('res-normal-1').residents!;
    expect(added).toBeGreaterThan(0);
    const room = (res: number): GrowthRoom => ({ ...UNLIMITED_ROOM, res });
    expect(pass('res-normal-1', { room: room(0) }).catalogId).toBe('res-normal-1');
    expect(pass('res-normal-1', { room: room(added - 1) }).catalogId).toBe('res-normal-1');
    expect(pass('res-normal-1', { room: room(added) }).catalogId).toMatch(
      /^res-(duplex|fourplex)-1$/,
    );
  });

  it('compounds its per-pass chance to two percent a year', () => {
    const passesPerYear = TICKS_PER_YEAR / 10;
    const yearly = 1 - (1 - CONVERSION_CHANCE_PER_PASS) ** passesPerYear;
    expect(yearly).toBeCloseTo(0.02, 10);
  });

  it.each([
    ['res-normal-1', /^res-(duplex|fourplex)-1$/],
    ['res-normal-3', /^res-(duplex|fourplex)-1$/],
    ['res-half-1', /^res-(duplex|fourplex)-h-1$/],
    ['res-half-3', /^res-(duplex|fourplex)-h-1$/],
  ])('converts %s to a level-1 plex on the same footprint', (id, plex) => {
    const b = pass(id);
    expect(b.catalogId).toMatch(plex);
    expect(entry(b.catalogId).footprint).toEqual(entry(id).footprint);
    expect([b.x, b.z, b.rotation]).toEqual([0, 1, 0]);
    expect(b.state).toBe(BuildingState.Constructing);
  });

  it('converts a turned house to a turned plex', () => {
    const b = pass('res-normal-t-1');
    expect(b.catalogId).toMatch(/^res-(duplex|fourplex)-t-1$/);
    expect(b.state).toBe(BuildingState.Constructing);
  });

  it('keeps the rotation of the house it replaces', () => {
    const b = pass('res-normal-1', { rotation: 1 });
    expect(b.catalogId).toMatch(/^res-(duplex|fourplex)-1$/);
    expect(b.rotation).toBe(1);
  });

  it('draws the plex by share', () => {
    expect(pass('res-normal-1', { roll: 0 }).catalogId).toBe('res-duplex-1');
    // Only the roll under the conversion chance converts, so the draw's own
    // roll is the same constant: the first plex in catalog order.
    expect(pass('res-half-1', { roll: 0 }).catalogId).toBe('res-duplex-h-1');
  });

  it('leaves the house below the estate land value', () => {
    expect(pass('res-normal-1', { landValue: 223 }).catalogId).toBe('res-normal-1');
    expect(pass('res-normal-1', { landValue: 224 }).catalogId).toMatch(/^res-(duplex|fourplex)-1$/);
  });

  it.each(['res-low-1', 'res-low-3', 'res-estate-1', 'res-estate-t-1', 'res-acre-1'])(
    'leaves a %s house: no plex fits its lot',
    (id) => {
      expect(pass(id).catalogId).toBe(id);
    },
  );

  it('leaves the house when the roll misses', () => {
    expect(pass('res-normal-1', { roll: 0.5 }).catalogId).toBe('res-normal-1');
    expect(pass('res-normal-1', { roll: CONVERSION_CHANCE_PER_PASS }).catalogId).toBe(
      'res-normal-1',
    );
  });

  it('leaves the house when the grid cannot carry the homes it adds', () => {
    const none = supplyOf({ spare: 0 }, { spare: 0 }, { spare: 0 });
    expect(pass('res-normal-1', { supply: none }).catalogId).toBe('res-normal-1');
    expect(pass('res-normal-1', { supply: supplyOf({ spare: 0 }) }).catalogId).toBe('res-normal-1');
    expect(
      pass('res-normal-1', { supply: supplyOf({ spare: Infinity }, { spare: 0 }) }).catalogId,
    ).toBe('res-normal-1');
    expect(
      pass('res-normal-1', {
        milestone: SEWER_MILESTONE,
        supply: supplyOf({ spare: Infinity }, { spare: Infinity }, { spare: 0 }),
      }).catalogId,
    ).toBe('res-normal-1');
  });

  it('does not count a teardown the grid cannot carry as waiting', () => {
    const g = lotGrid(PRIME);
    // Only the house's own lot is zoned, so no empty lot waits for supply.
    g.zone.fill(ZoneType.None);
    g.zone[tileIndex(0, 1)] = ZoneType.ResLow;
    g.zone[tileIndex(0, 2)] = ZoneType.ResLow;
    const registry = new BuildingRegistry(catalog);
    registry.place(g, entry('res-normal-1'), 0, 1, 0, BuildingState.Active);
    const none = supplyOf({ spare: 0 }, { spare: 0 }, { spare: 0 });
    const growth = new GrowthSystem(catalog, constantRng(0), alwaysTrue);
    growth.tick(g, registry, noDemand, 1, 0, none);
    expect(growth.waitingFor(g, registry, none)).toEqual({ power: 0, water: 0, sewer: 0 });
  });

  it('waits for the plex before its milestone', () => {
    expect(pass('res-normal-1', { milestone: 0 }).catalogId).toBe('res-normal-1');
  });

  it.each([
    'res-duplex-1',
    'res-duplex-h-1',
    'res-fourplex-1',
    'res-medium-row-1',
    'res-multiplex-1',
    'res-medium-1',
    'res-high-1',
  ])('never converts a %s', (id) => {
    const g = lotGrid(PRIME);
    const registry = new BuildingRegistry(catalog);
    const e = entry(id);
    g.zone.fill(e.zone!);
    const placed = registry.place(g, e, 0, 1, 0, BuildingState.Active)!;
    new GrowthSystem(catalog, constantRng(0), alwaysTrue).tick(g, registry, noDemand, 4, 0);
    expect(registry.get(placed.id)?.catalogId).toBe(id);
  });
});

describe('a suburban lot meets its parking code, the kerb’s stalls counted', () => {
  const shipped = (catalogData as { buildings: BuildingCatalogEntry[] }).buildings;
  const comLow = shipped.filter((e) => e.zone === ZoneType.ComLow);
  const byId = (id: string): BuildingCatalogEntry => shipped.find((e) => e.id === id)!;
  const wantsShops: DemandLevels = { res: 0, com: 1, ind: 0 };
  const onComLow = (g: GridState, x: number, z: number, w: number, d: number): boolean => {
    for (let dz = 0; dz < d; dz++) {
      for (let dx = 0; dx < w; dx++) {
        if (g.zone[tileIndex(x + dx, z + dz)] !== ZoneType.ComLow) return false;
      }
    }
    return true;
  };
  /** A kind's entry and the larger lots the catalog holds for its building at that level. */
  const withLots = (id: string): BuildingCatalogEntry[] => {
    const kind = byId(id);
    return shipped.filter(
      (e) =>
        e === kind ||
        (e.bodyFootprint !== undefined && e.kind === kind.kind && e.level === kind.level),
    );
  };

  /** A two-lane street's cross-section with a parking lane of `style` on `parking`'s kerbs. */
  const parkedProfile = (style: ParkingStyle, parking: SideChoice): RoadProfile =>
    composeProfile(presetProfileForTier(RoadTier.TwoLane), {
      ...NO_EDITS,
      parking,
      parkingStyle: style,
    });

  /**
   * A straight two-way street along x at z = 0, from x = 0 for `length`
   * tiles, painting `profile`'s parking (none for null), with a served ComLow
   * block `depth` deep south of it from x = 1 for `width` tiles; and the kerb
   * the sim reads off that grid.
   */
  function parkedBlock(
    profile: RoadProfile | null,
    width: number,
    depth = 2,
    length = width + 2,
  ): { g: GridState; kerb: () => KerbSurroundings } {
    const g = makeGrid();
    g.fields[FieldId.LandValue]!.fill(255);
    for (let x = 0; x < length; x++) {
      const i = tileIndex(x, 0);
      g.roadTier[i] = RoadTier.TwoLane;
      g.roadMask[i] = (x > 0 ? 8 : 0) | (x < length - 1 ? 2 : 0);
      g.roadProfile[i] = profile ? FIRST_CUSTOM_PROFILE_ID : 0;
    }
    for (let z = 1; z <= depth; z++) {
      for (let x = 1; x <= width; x++) {
        const i = tileIndex(x, z);
        g.zone[i] = ZoneType.ComLow;
        g.power[i] = 1;
        g.watered[i] = 1;
        g.sewered[i] = 1;
      }
    }
    const profileById = (id: number): RoadProfile | null =>
      id === FIRST_CUSTOM_PROFILE_ID ? profile : presetProfileForTier(id as RoadTier);
    return { g, kerb: () => gridKerbSurroundings(g, [], profileById) };
  }

  const growOnce = (
    g: GridState,
    kerb: () => KerbSurroundings,
    cat: BuildingCatalogEntry[],
    registry = new BuildingRegistry(cat),
    rng: Rng = constantRng(0.99),
    passes = 32,
    milestone = 1,
  ): BuildingRegistry => {
    const growth = new GrowthSystem(cat, rng, onComLow);
    for (let pass = 0; pass < passes; pass++) {
      growth.tick(
        g,
        registry,
        wantsShops,
        milestone,
        pass * 10,
        UNMETERED_SUPPLY,
        UNLIMITED_ROOM,
        kerb,
      );
    }
    return registry;
  };

  it('stands a strip on its roomy lot below Grand City, with a kerb painting parking or none', () => {
    const grownOn = (profile: RoadProfile | null): string[] => {
      const { g, kerb } = parkedBlock(profile, 12);
      return growOnce(g, kerb, withLots('com-strip-1'))
        .all()
        .map((b) => b.catalogId);
    };
    for (const grown of [grownOn(null), grownOn(parkedProfile('parallel', 'both'))]) {
      expect(grown.length).toBeGreaterThan(0);
      for (const id of grown) expect(id).toBe('com-strip-1-lot5x2');
    }
  });

  it('stands a strip on a smaller lot on a street painting parallel parking than on one painting none, from Grand City on land of the best standing', () => {
    const area = (id: string): number => byId(id).footprint.w * byId(id).footprint.d;
    const grownOn = (profile: RoadProfile | null): string[] => {
      const { g, kerb } = parkedBlock(profile, 12);
      return growOnce(g, kerb, withLots('com-strip-1'), undefined, undefined, undefined, 5)
        .all()
        .map((b) => b.catalogId);
    };
    const bare = grownOn(null);
    const parked = grownOn(parkedProfile('parallel', 'both'));
    expect(bare.length).toBeGreaterThan(0);
    expect(parked.length).toBeGreaterThan(0);
    // With nothing at the kerb the strip takes the lot that holds its whole code.
    for (const id of bare) expect(id).toBe('com-strip-1-lot5x2');
    expect(Math.min(...parked.map(area))).toBeLessThan(area('com-strip-1-lot5x2'));
  });

  it('credits an angled kerb more than a parallel one: a strip levels up onto less land beside it', () => {
    const levelledOn = (profile: RoadProfile): string => {
      const { g, kerb } = parkedBlock(profile, 12);
      const cat = [...withLots('com-strip-1'), ...withLots('com-strip-2')];
      const registry = new BuildingRegistry(cat);
      registry.place(g, byId('com-strip-1-lot4x2'), 4, 1, 0, BuildingState.Active);
      const growth = new GrowthSystem(cat, constantRng(0.99), onComLow);
      growth.tick(
        g,
        registry,
        { res: 0, com: 0, ind: 0 },
        1,
        0,
        UNMETERED_SUPPLY,
        UNLIMITED_ROOM,
        kerb,
      );
      return registry.all()[0]!.catalogId;
    };
    const parallel = levelledOn(parkedProfile('parallel', 'both'));
    const angled = levelledOn(parkedProfile('angled', 'right'));
    expect(parallel.startsWith('com-strip-2')).toBe(true);
    expect(angled.startsWith('com-strip-2')).toBe(true);
    expect(byId(angled).footprint.w).toBeLessThan(byId(parallel).footprint.w);
  });

  it('grows a corner shop on a strip one tile deep: its small floor parks nothing', () => {
    for (const profile of [null, parkedProfile('parallel', 'both')]) {
      const { g, kerb } = parkedBlock(profile, 8, 1);
      const grown = growOnce(g, kerb, comLow).all();
      expect(grown.length).toBeGreaterThan(0);
      for (const b of grown) expect(b.catalogId).toBe('com-low-1');
    }
  });

  it('draws a kind by its share once, however many lots the catalog holds for it', () => {
    // The draw never sees the larger lots: one candidate a kind.
    const candidates = spawnCandidates(comLow, ZoneType.ComLow, 5, () => true);
    expect(candidates.every((e) => e.bodyFootprint === undefined)).toBe(true);
    expect(candidates.map((e) => e.kind)).toEqual([...new Set(candidates.map((e) => e.kind))]);
    const bases = comLow.filter((e) => e.bodyFootprint === undefined);
    expect(spawnCandidates(bases, ZoneType.ComLow, 5, () => true)).toEqual(candidates);

    // Doubling every larger lot changes nothing a town grows, seed by seed.
    const doubled = [
      ...comLow,
      ...comLow
        .filter((e) => e.bodyFootprint !== undefined)
        .map((e) => ({ ...e, id: `${e.id}-again` })),
    ];
    const kindsGrown = (cat: BuildingCatalogEntry[], seed: number): string[] => {
      const { g, kerb } = parkedBlock(parkedProfile('parallel', 'both'), 12, 3);
      return growOnce(g, kerb, cat, new BuildingRegistry(cat), seededRng(seed), 4)
        .all()
        .map((b) => `${cat.find((e) => e.id === b.catalogId)!.kind}@${b.x},${b.z}`);
    };
    const drawn = new Set<string>();
    for (let seed = 1; seed <= 12; seed++) {
      const grown = kindsGrown(comLow, seed);
      expect(kindsGrown(doubled, seed), `seed ${seed}`).toEqual(grown);
      for (const k of grown) drawn.add(k.split('@')[0]!);
    }
    expect(drawn.size).toBeGreaterThan(1);
  }, 60_000);

  it('re-checks the code at a level-up: a strip grows only onto a lot that holds its next floor', () => {
    const levelUp = (width: number): string => {
      const { g, kerb } = parkedBlock(null, width);
      const cat = [...withLots('com-strip-1'), ...withLots('com-strip-2')];
      const registry = new BuildingRegistry(cat);
      registry.place(g, byId('com-strip-1-lot5x2'), 1, 1, 0, BuildingState.Active);
      const growth = new GrowthSystem(cat, constantRng(0.99), onComLow);
      growth.tick(
        g,
        registry,
        { res: 0, com: 0, ind: 0 },
        1,
        0,
        UNMETERED_SUPPLY,
        UNLIMITED_ROOM,
        kerb,
      );
      return registry.all()[0]!.catalogId;
    };
    // Five lots hold the first level's code but not the second's; six do.
    expect(levelUp(5)).toBe('com-strip-1-lot5x2');
    expect(levelUp(6)).toBe('com-strip-2-lot6x2');
  });

  it('never abandons a building whose street loses its kerb parking: it trades on as it stands', () => {
    const { g, kerb } = parkedBlock(null, 3);
    const cat = withLots('com-strip-1');
    const registry = new BuildingRegistry(cat);
    // A strip on its own three lots, credited by kerb parking the street no longer paints.
    const placed = registry.place(g, byId('com-strip-1'), 1, 1, 0, BuildingState.Active)!;
    growOnce(g, kerb, cat, registry, constantRng(0.99), 40);
    const after = registry.get(placed.id)!;
    expect(after.state).toBe(BuildingState.Active);
    expect(after.catalogId).toBe('com-strip-1');
  });
});

describe('farmKindFor', () => {
  it('reads the kind a grade of soil grows', () => {
    expect(farmKindFor(SoilGrade.Prime)).toBe('crops');
    expect(farmKindFor(SoilGrade.Fertile)).toBe('orchard');
    expect(farmKindFor(SoilGrade.Marginal)).toBe('pasture');
    expect(farmKindFor(SoilGrade.Unfit)).toBeNull();
  });
});

/** A served block of `zone` with one road off the grid, at `degrees` (30 by default), laid across it. */
function zonedAlongACurve(
  zone: ZoneType = ZoneType.ResLow,
  degrees: number | 'bend' = 30,
): GridState {
  const turn = ((degrees === 'bend' ? 30 : degrees) * Math.PI) / 180;
  const g = makeGrid();
  for (let z = 0; z < 20; z++) {
    for (let x = 0; x < 20; x++) {
      const i = tileIndex(x, z);
      g.zone[i] = zone;
      g.power[i] = 1;
      g.watered[i] = 1;
      g.sewered[i] = 1;
    }
  }
  g.fields[FieldId.LandValue]!.fill(119);
  const net = createRoadNetwork();
  const facts = { tier: RoadTier.TwoLane, profile: RoadTier.TwoLane, flow: 0 };
  const a = addNode(net, { ...facts, x: 6000, z: 16000, height: 0 });
  const b = addNode(net, {
    ...facts,
    x: Math.round(6000 + 20000 * Math.cos(turn)),
    z: Math.round(16000 + 20000 * Math.sin(turn)),
    height: 0,
  });
  if (degrees === 'bend') {
    // An S-bend: a straight arm, then an arc that turns away from it.
    const mid = addNode(net, { ...facts, x: 14000, z: 19000, height: 0 });
    const far = addNode(net, { ...facts, x: 21000, z: 28000, height: 0 });
    addSegment(net, { ...facts, a, b: mid, h0: 0, h1: 0, control: null });
    addSegment(net, { ...facts, a: mid, b: far, h0: 0, h1: 0, control: { x: 18500, z: 19500 } });
  } else {
    addSegment(net, { ...facts, a, b, h0: 0, h1: 0, control: null });
  }
  g.roads = net;
  deriveRoadFootprint(g, net, () => null);
  return g;
}

describe('a house on a parcel cut along a curved street', () => {
  const cottage: BuildingCatalogEntry = { ...resL1, id: 'cottage', lot: 'half', share: 1 };
  const ranch: BuildingCatalogEntry = {
    ...resL1,
    id: 'ranch',
    lot: 'normal',
    footprint: { w: 1, d: 2 },
    share: 1,
  };
  const turned: BuildingCatalogEntry = { ...ranch, id: 'ranch-t', footprint: { w: 2, d: 1 } };
  const kinds = [cottage, ranch, turned];
  const wantsHomes: DemandLevels = { res: 1, com: 0, ind: 0 };

  const grow = (g: GridState, registry: BuildingRegistry): void => {
    const growth = new GrowthSystem(kinds, constantRng(0), alwaysTrue);
    // The scan strides over the map, so every tile is reached once in 32 passes.
    for (let pass = 0; pass < 32; pass++) {
      growth.tick(g, registry, wantsHomes, 0, pass * GROWTH_INTERVAL);
    }
  };

  it('stands the upright house of the lot in the parcel frame, rotation 0, on the parcel tiles', () => {
    const g = zonedAlongACurve();
    const registry = new BuildingRegistry(kinds);
    grow(g, registry);
    const grown = registry.all();
    expect(grown.length).toBeGreaterThan(1);
    for (const inst of grown) {
      expect(inst.catalogId).toBe('ranch');
      expect(inst.rotation).toBe(0);
      expect(inst.frame).toBeDefined();
      const tiles = claimedTiles(inst.frame!, TILE_METERS, 2 * TILE_METERS, g.size);
      expect({ x: inst.x, z: inst.z }).toEqual(tiles[0]);
      for (const t of tiles) expect(g.buildingId[tileIndex(t.x, t.z)]).toBe(inst.id);
      expect(Array.from(g.buildingId).filter((v) => v === inst.id)).toHaveLength(tiles.length);
    }
  });

  it('frees every claimed tile when the house is bulldozed', () => {
    const g = zonedAlongACurve();
    const registry = new BuildingRegistry(kinds);
    grow(g, registry);
    const inst = registry.all()[0]!;
    const tiles = claimedTiles(inst.frame!, TILE_METERS, 2 * TILE_METERS, g.size);
    registry.remove(g, inst.id);
    for (const t of tiles) expect(g.buildingId[tileIndex(t.x, t.z)]).toBe(0);
    expect(registry.get(inst.id)).toBeUndefined();
  });
});

describe('the rest of the ladder on parcels cut along a curved street', () => {
  const shipped = (catalogData as { buildings: BuildingCatalogEntry[] }).buildings;
  const byId = (id: string): BuildingCatalogEntry => shipped.find((e) => e.id === id)!;
  /** A kind's entry and the larger lots the catalog holds for its building at that level. */
  const withLots = (id: string): BuildingCatalogEntry[] => {
    const kind = byId(id);
    return shipped.filter(
      (e) =>
        e === kind ||
        (e.bodyFootprint !== undefined && e.kind === kind.kind && e.level === kind.level),
    );
  };

  /** Grows `catalog` on the block for a whole sweep of the scan at `milestoneLevel`. */
  const grow = (
    g: GridState,
    catalog: BuildingCatalogEntry[],
    demand: DemandLevels,
    milestoneLevel: number,
  ): BuildingRegistry => {
    const registry = new BuildingRegistry(catalog);
    const growth = new GrowthSystem(catalog, constantRng(0), alwaysTrue);
    for (let pass = 0; pass < 32; pass++) {
      growth.tick(g, registry, demand, milestoneLevel, pass * GROWTH_INTERVAL);
    }
    return registry;
  };

  /** The block's plat and, by frontage in lots, the frames of every run on it, before anything grew. */
  const platted = (
    g: GridState,
    zone: ZoneType,
  ): { framedTiles: Set<number>; frames: Map<number, ParcelFrame[]> } => {
    const plat = platOf(platSourceOf(g, null, g.fields[FieldId.LandValue]), zone);
    const framedTiles = new Set(
      plat.framed.flatMap((p) => p.tiles.map((t) => tileIndex(t.x, t.z))),
    );
    const frames = new Map<number, ParcelFrame[]>();
    for (const lots of [1, 2, 3, 4, 5]) {
      frames.set(
        lots,
        runsAlongKerbs(plat, lots * TILE_METERS).map((r) => r.frame),
      );
    }
    return { framedTiles, frames };
  };

  /**
   * Every framed building among the grown is one of `ids`, stands in a run's
   * frame of its own width, rotation 0, on exactly the tiles its rectangle
   * there claims; and no unframed one stands on a framed parcel's ground.
   */
  const standOnRuns = (
    g: GridState,
    registry: BuildingRegistry,
    ids: string[],
    before: { framedTiles: Set<number>; frames: Map<number, ParcelFrame[]> },
  ): BuildingInstance[] => {
    const grown = registry.all();
    const framed = grown.filter((inst) => inst.frame !== undefined);
    expect(framed.length).toBeGreaterThan(0);
    for (const inst of framed) {
      expect(ids).toContain(inst.catalogId);
      expect(inst.rotation).toBe(0);
      const entry = byId(inst.catalogId);
      expect(before.frames.get(entry.footprint.w)).toContainEqual(inst.frame);
      const tiles = claimedTiles(
        inst.frame!,
        entry.footprint.w * TILE_METERS,
        entry.footprint.d * TILE_METERS,
        g.size,
      );
      expect({ x: inst.x, z: inst.z }).toEqual(tiles[0]);
      for (const t of tiles) expect(g.buildingId[tileIndex(t.x, t.z)]).toBe(inst.id);
      expect(Array.from(g.buildingId).filter((v) => v === inst.id)).toHaveLength(tiles.length);
    }
    for (const inst of grown) {
      if (inst.frame !== undefined) continue;
      const entry = byId(inst.catalogId);
      const { w, d } = entry.footprint;
      for (let dz = 0; dz < d; dz++) {
        for (let dx = 0; dx < w; dx++) {
          expect(before.framedTiles.has(tileIndex(inst.x + dx, inst.z + dz))).toBe(false);
        }
      }
    }
    return framed;
  };

  it('stands a strip mall on the run of normal lots its car park needs, in the run’s frame', () => {
    const g = zonedAlongACurve(ZoneType.ComLow);
    const before = platted(g, ZoneType.ComLow);
    const lots = withLots('com-strip-1');
    const registry = grow(g, lots, { res: 0, com: 1, ind: 0 }, 1);
    const framed = standOnRuns(
      g,
      registry,
      lots.map((e) => e.id),
      before,
    );
    // Every strip is framed: a strip in a platted zone grows nowhere but on parcels.
    expect(framed).toHaveLength(registry.all().length);
    // With no kerb parking the first level's code takes five lots, as on the grid.
    for (const inst of framed) expect(inst.catalogId).toBe('com-strip-1-lot5x2');
    expect(framed.length).toBeGreaterThan(1);
  });

  it('stands a corner shop one lot wide in its own parcel', () => {
    const g = zonedAlongACurve(ZoneType.ComLow);
    const before = platted(g, ZoneType.ComLow);
    const registry = grow(g, [byId('com-low-1')], { res: 0, com: 1, ind: 0 }, 0);
    const framed = standOnRuns(g, registry, ['com-low-1'], before);
    expect(framed).toHaveLength(registry.all().length);
  });

  it('stands a walk-up on a run of two normal lots of its own lot size', () => {
    const g = zonedAlongACurve(ZoneType.ResMedium);
    const before = platted(g, ZoneType.ResMedium);
    const registry = grow(g, [byId('res-multiplex-1')], { res: 1, com: 0, ind: 0 }, 2);
    const framed = standOnRuns(g, registry, ['res-multiplex-1'], before);
    expect(framed).toHaveLength(registry.all().length);
  });

  it('stands a works on a run of industrial parcels, and never a box on a parcel’s ground', () => {
    const g = zonedAlongACurve(ZoneType.Industrial);
    const before = platted(g, ZoneType.Industrial);
    const registry = grow(g, [byId('ind-1')], { res: 0, com: 0, ind: 1 }, 0);
    standOnRuns(g, registry, ['ind-1'], before);
  });
});

describe.each([ZoneType.Industrial, ZoneType.IndHeavy])(
  'industry (zone %i) on ground beside a road off the grid',
  (zone) => {
    const shipped = (catalogData as { buildings: BuildingCatalogEntry[] }).buildings;
    const works = shipped.filter((e) => e.zone === zone);

    it.each([20, 45])(
      'stands every building in a frame turned to the road, at %i degrees, or not at all',
      (degrees) => {
        const g = zonedAlongACurve(zone, degrees);
        const registry = new BuildingRegistry(works);
        const growth = new GrowthSystem(works, constantRng(0), alwaysTrue);
        for (let pass = 0; pass < 64; pass++) {
          growth.tick(g, registry, { res: 0, com: 0, ind: 1 }, 99, pass * GROWTH_INTERVAL);
        }
        const grown = registry.all();
        expect(grown.length).toBeGreaterThan(0);
        for (const inst of grown) {
          expect(inst.frame, `${inst.catalogId} at ${inst.x},${inst.z}`).toBeDefined();
          // The front runs along the road or against it, to within a degree.
          const off = Math.abs(inst.frame!.heading - (degrees * Math.PI) / 180) % Math.PI;
          expect(Math.min(off, Math.PI - off) * (180 / Math.PI)).toBeLessThanOrEqual(1);
        }
      },
    );
  },
);

describe('a grid street beside a framed building', () => {
  const cottage: BuildingCatalogEntry = { ...resL1, id: 'cottage', lot: 'half', share: 1 };

  it('grows nothing on a tile the framed building overhangs, and grows on the clear tiles beside it', () => {
    const g = makeGrid();
    for (let x = 0; x < 30; x++) {
      serviceTile(g, x, 11, ZoneType.ResLow);
      for (const z of [12, 13]) {
        const i = tileIndex(x, z);
        g.zone[i] = ZoneType.ResLow;
        g.power[i] = 1;
        g.watered[i] = 1;
        g.sewered[i] = 1;
      }
    }
    const registry = new BuildingRegistry([cottage]);
    // A 20 m square turned 45 degrees: it holds tile (15, 12)'s centre and
    // overhangs (14, 12) and (16, 12), whose centres lie outside it.
    const house = registry.place(g, cottage, 15, 12, 0, BuildingState.Active, {
      x: 310,
      z: 240,
      heading: Math.PI / 4,
    });
    expect(house).not.toBeNull();
    const growth = new GrowthSystem([cottage], constantRng(0), alwaysTrue);
    for (let pass = 0; pass < 64; pass++) {
      growth.tick(g, registry, { res: 1, com: 0, ind: 0 }, 0, pass * GROWTH_INTERVAL);
    }
    for (const x of [14, 16]) expect(g.buildingId[tileIndex(x, 12)]).toBe(0);
    expect(g.buildingId[tileIndex(10, 12)]).not.toBe(0);
    expect(g.buildingId[tileIndex(20, 12)]).not.toBe(0);
  });
});

describe('every kind that takes a run of parcels or no lot grows beside a road off the grid', () => {
  const shipped = (catalogData as { buildings: BuildingCatalogEntry[] }).buildings;
  // One kind of each zone the kerb plat cuts, by its level-1 entries and the larger lots of the same building.
  const kinds = new Map<string, BuildingCatalogEntry[]>();
  for (const e of shipped) {
    if (![2, 3, 4, 5, 6, 7, 8, 10].includes(e.zone as number)) continue;
    const key = `${e.zone}:${e.kind}`;
    const list = kinds.get(key) ?? [];
    list.push(e);
    kinds.set(key, list);
  }

  // A run wider than three lots lies on a kerb that bends at most MAX_RUN_BEND_RAD end to end, which
  // an S-bend does not, so only the narrower kinds are asked of it.
  const widest = (key: string): number => Math.max(...kinds.get(key)!.map((e) => e.footprint.w));
  it.each(
    [...kinds.keys()].flatMap((k) =>
      [20, 45, 'bend']
        .filter((shape) => shape !== 'bend' || widest(k) <= 3)
        .map((shape) => [k, shape] as const),
    ),
  )('%s at %s grows in a frame', (key, shape) => {
    const entries = kinds.get(key)!;
    const zone = entries[0]!.zone as ZoneType;
    const g = zonedAlongACurve(zone, shape as number | 'bend');
    const registry = new BuildingRegistry(entries);
    const growth = new GrowthSystem(entries, constantRng(0), alwaysTrue);
    for (let pass = 0; pass < 64; pass++) {
      growth.tick(g, registry, { res: 1, com: 1, ind: 1 }, 99, pass * GROWTH_INTERVAL);
    }
    const grown = registry.all();
    expect(grown.length, key).toBeGreaterThan(0);
    for (const inst of grown) expect(inst.frame, `${inst.catalogId}`).toBeDefined();
  });
});

describe('a shop is drawn for its lot and waits for room', () => {
  const shipped = (catalogData as { buildings: BuildingCatalogEntry[] }).buildings;
  const everyKind = spawnCandidates(shipped, ZoneType.ComLow, 2, () => true);
  const roomOf = (com: number, comSupported: number): GrowthRoom => ({
    ...UNLIMITED_ROOM,
    com,
    comSupported,
  });
  const lots = Array.from({ length: 4000 }, (_, i) => 1000 + i * 7);

  it('draws a car wash by its share of the catalog, whatever the room, not by the smallest job count', () => {
    // Under today's room filter, room 1 leaves only the two four-job kinds.
    expect(withinRoom(everyKind, 'com', roomOf(1, 500)).map((e) => e.kind)).toEqual([
      'quicklube',
      'carwash',
    ]);
    const drawn = lots.map((l) => drawShop(everyKind, roomOf(1, 500), l)!.kind);
    const washes = drawn.filter((k) => k === 'carwash').length / lots.length;
    const total = everyKind.reduce((s, e) => s + (e.share ?? 1), 0);
    const expected = everyKind.find((e) => e.kind === 'carwash')!.share! / total;
    expect(Math.abs(washes - expected)).toBeLessThan(0.01);
    expect(drawn.filter((k) => k === 'shop').length).toBeGreaterThan(washes * lots.length);
  });

  it('gives the same lot the same kind on every pass', () => {
    for (const lot of lots.slice(0, 50)) {
      const first = drawShop(everyKind, roomOf(3, 500), lot)!.id;
      expect(drawShop(everyKind, roomOf(40, 500), lot)!.id).toBe(first);
      expect(drawShop(everyKind, roomOf(0, 500), lot)!.id).toBe(first);
    }
  });

  it('leaves a lot waiting while its drawn kind is over the room, then opens it when the room grows', () => {
    const lot = everyKind.find((e) => e.id === 'com-low-1')!;
    const g = makeGrid();
    for (let x = 0; x < 4; x++) g.roadTier[tileIndex(x, 0)] = RoadTier.TwoLane;
    const i = tileIndex(1, 1);
    g.zone[i] = ZoneType.ComLow;
    g.power[i] = 1;
    g.watered[i] = 1;
    g.sewered[i] = 1;
    g.fields[FieldId.LandValue]!.fill(255);
    const registry = new BuildingRegistry([lot]);
    const growth = new GrowthSystem([lot], constantRng(0.5), () => true);
    const wants = { res: 0, com: 1, ind: 0 };
    const passAt = (pass: number, com: number): void => {
      growth.tick(g, registry, wants, 1, pass * GROWTH_INTERVAL, UNMETERED_SUPPLY, {
        ...UNLIMITED_ROOM,
        com,
        comSupported: 500,
      });
    };
    for (let pass = 0; pass < 40; pass++) passAt(pass, (lot.jobs ?? 0) - 1);
    expect(registry.all()).toHaveLength(0);
    for (let pass = 40; pass < 80; pass++) passAt(pass, lot.jobs ?? 0);
    expect(registry.all()).toHaveLength(1);
  });

  it('never draws a kind whose jobs exceed all that commerce supports', () => {
    for (const lot of lots.slice(0, 500)) {
      expect(drawShop(everyKind, roomOf(10, 10), lot)!.jobs!).toBeLessThanOrEqual(10);
    }
    expect(drawShop(everyKind, roomOf(0, 3), 1234)).toBeNull();
  });
});
