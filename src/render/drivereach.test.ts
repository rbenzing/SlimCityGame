import { beforeAll, describe, expect, it } from 'vitest';
import * as THREE from 'three';
import catalogData from '../data/catalog.json';
import { ClientGridMirror } from '../app/clientgrid';
import {
  BuildingState,
  RoadFlow,
  RoadTier,
  type BuildingCatalogEntry,
  type BuildingInstance,
  type MapData,
  type RoadTileDelta,
  type TilePoint,
} from '../shared/types';
import { footprintForRotation } from '../shared/footprint';
import { composeProfile, FIRST_CUSTOM_PROFILE_ID, NO_EDITS } from '../shared/roadprofile';
import { presetProfileForTier } from '../shared/roadprofile';
import { RoadMeshRenderer } from './roadsmesh';
import { LotGroundsRenderer } from './lotgrounds';
import { streetLookupOf } from './frontage';
import { civicCutTiles, civicSiteFor, NO_SENSORS } from './civiccrossing';
import { driveRoadTiles, frontageKeepClear, homeDriveCuts, planHouseGround } from './houselot';
import { curbCutsFor, curbCutTileFor } from './parked';
import { lotPlanAt } from './lotplan';
import { driveSitesOf, type DriveSite, type DriveWorld } from './drivesites';
import { driveReach, driveReadsReach, FULL_REACH, type ReachLimits } from './drivereach';

const N = 64;
const catalog = (catalogData as { buildings: BuildingCatalogEntry[] }).buildings;
const catalogById = new Map(catalog.map((e) => [e.id, e]));

const PARKED = FIRST_CUSTOM_PROFILE_ID;
const parkedProfile = composeProfile(presetProfileForTier(RoadTier.TwoLane), {
  ...NO_EDITS,
  parking: 'both',
  parkingStyle: 'parallel',
});

/** The kinds the town is built from: homes of each lot, dense and suburban commerce, industry, civic. */
const POOL = [
  'res-half-1',
  'res-normal-1',
  'res-low-1',
  'res-duplex-1',
  'res-estate-1',
  'res-medium-row-1',
  'res-high-2-up2x2',
  'com-high-2-up3x3',
  'com-low-1',
  'com-strip-1',
  'com-market-1',
  'com-fuel-1',
  'com-carwash-1',
  'ind-1',
  'ind-warehouse-1',
  'fire-station',
  'clinic',
  'school',
];

/** A fixed pseudo-random stream, so every run lays the same town. */
function stream(seed: number): () => number {
  let s = seed >>> 0;
  return () => {
    s = (Math.imul(s, 1664525) + 1013904223) >>> 0;
    return s / 0x1_0000_0000;
  };
}

interface Road {
  tier: RoadTier;
  profile: number;
}

/**
 * A town on the grid the page reads: the mirror and the road mesh fed the same
 * deltas the sim would send, with every junction under an all-way stop.
 */
class Town {
  readonly grid: ClientGridMirror;
  readonly mesh: RoadMeshRenderer;
  readonly roads = new Map<number, Road>();
  readonly buildings: BuildingInstance[] = [];
  readonly world: DriveWorld;
  private sent = new Map<number, string>();

  constructor() {
    const n = N * N;
    const map: MapData = {
      name: 'Drives',
      size: N,
      height: new Float32Array(n).fill(3),
      water: new Uint8Array(n),
      trees: new Uint8Array(n),
      seaLevel: 0,
      spawn: { x: 0, z: 0 },
    };
    this.grid = new ClientGridMirror(map);
    this.grid.applyRoadProfiles([{ id: PARKED, profile: parkedProfile }]);
    this.mesh = new RoadMeshRenderer(
      new THREE.Scene(),
      () => 0,
      (id) => this.grid.profileById(id),
    );
    const roadAt = (x: number, z: number): boolean => this.roads.has(z * N + x);
    const street = streetLookupOf(
      (x, z) => this.roads.get(z * N + x)?.tier ?? RoadTier.None,
      (x, z) => this.grid.drawnProfileAt(x, z),
    );
    const kerb = this.mesh.kerbSurroundings();
    const grounds = new LotGroundsRenderer(new THREE.Scene(), () => 0, catalog, roadAt, kerb, null);
    this.world = {
      catalogById,
      roadAt,
      kerb,
      kerbCreditOf: null,
      street,
      sensors: NO_SENSORS,
      leadTiles: () => [],
      clearDiscs: (b, lot) => grounds.clearDiscs(b, street, lot),
    };
  }

  roadAt = (x: number, z: number): boolean => this.roads.has(z * N + x);

  private maskOf(x: number, z: number): number {
    return (
      (this.roadAt(x, z - 1) ? 1 : 0) |
      (this.roadAt(x + 1, z) ? 2 : 0) |
      (this.roadAt(x, z + 1) ? 4 : 0) |
      (this.roadAt(x - 1, z) ? 8 : 0)
    );
  }

  /**
   * Lays `tiles` as `road`, or takes them away when `road` is null, and feeds
   * the mirror and the mesh the deltas of the tiles that changed. Returns the
   * tiles the snapshot would name: those whose road, section or arms moved.
   */
  lay(tiles: readonly TilePoint[], road: Road | null): TilePoint[] {
    for (const t of tiles) {
      if (road) this.roads.set(t.z * N + t.x, road);
      else this.roads.delete(t.z * N + t.x);
    }
    const deltas: RoadTileDelta[] = [];
    const near = new Set<number>();
    for (const t of tiles) {
      for (const [dx, dz] of [
        [0, 0],
        [1, 0],
        [-1, 0],
        [0, 1],
        [0, -1],
      ] as const) {
        if (t.x + dx >= 0 && t.z + dz >= 0 && t.x + dx < N && t.z + dz < N) {
          near.add((t.z + dz) * N + t.x + dx);
        }
      }
    }
    for (const i of [...near].sort((a, b) => a - b)) {
      const [x, z] = [i % N, Math.floor(i / N)];
      const r = this.roads.get(i);
      const delta: RoadTileDelta = r
        ? {
            x,
            z,
            tier: r.tier,
            mask: this.maskOf(x, z),
            elevation: 0,
            profile: r.profile,
            flow: RoadFlow.None,
          }
        : { x, z, tier: RoadTier.None, mask: 0, elevation: 0, profile: 0, flow: RoadFlow.None };
      const text = JSON.stringify(delta);
      if (this.sent.get(i) === text || (!r && !this.sent.has(i))) continue;
      this.sent.set(i, text);
      deltas.push(delta);
    }
    this.grid.applyRoadDeltas(deltas);
    this.mesh.apply(deltas);
    const changed: TilePoint[] = deltas.map((d) => ({ x: d.x, z: d.z }));
    // Every junction stands under an all-way stop.
    const junctions = [...this.roads.keys()].filter((i) => {
      const m = this.maskOf(i % N, Math.floor(i / N));
      return [1, 2, 4, 8].filter((bit) => (m & bit) !== 0).length >= 3;
    });
    const list = junctions.map((i) => ({ x: i % N, z: Math.floor(i / N) }));
    this.grid.applyJunctions(
      list.map((j) => ({
        ...j,
        control: 'allWayStop' as const,
        warranted: 'allWayStop' as const,
        auto: true,
        turns: 0,
      })),
    );
    this.mesh.setJunctionControls(list.map((j) => ({ ...j, control: 'allWayStop' as const })));
    return [...changed, ...this.grid.movedJunctions];
  }

  private readonly taken = new Set<number>();

  /** Stands one building where it is told. */
  place(catalogId: string, x: number, z: number, rotation: 0 | 1 | 2 | 3 = 0): void {
    const lot = footprintForRotation(catalogById.get(catalogId)!, rotation);
    for (let tz = z; tz < z + lot.d; tz++)
      for (let tx = x; tx < x + lot.w; tx++) this.taken.add(tz * N + tx);
    this.buildings.push({
      id: this.buildings.length + 1,
      catalogId,
      x,
      z,
      rotation,
      level: 1,
      state: BuildingState.Active,
      problems: 0,
    });
  }

  /** Stands buildings on the free ground beside the roads, never in `kept` clear. */
  fill(kept: (x: number, z: number) => boolean, seed: number): void {
    const next = stream(seed);
    const taken = this.taken;
    for (let z = 1; z < N - 1; z++) {
      for (let x = 1; x < N - 1; x++) {
        if (taken.has(z * N + x) || this.roadAt(x, z) || kept(x, z)) continue;
        const entry = catalogById.get(POOL[Math.floor(next() * POOL.length)]!)!;
        const rotation = Math.floor(next() * 4) as 0 | 1 | 2 | 3;
        if (next() < 0.4) continue;
        const lot = footprintForRotation(entry, rotation);
        let free = x + lot.w < N - 1 && z + lot.d < N - 1;
        let beside = false;
        for (let tz = z - 1; free && tz <= z + lot.d; tz++) {
          for (let tx = x - 1; tx <= x + lot.w; tx++) {
            const inside = tx >= x && tx < x + lot.w && tz >= z && tz < z + lot.d;
            if (inside && (taken.has(tz * N + tx) || this.roadAt(tx, tz) || kept(tx, tz))) {
              free = false;
              break;
            }
            if (
              !inside &&
              (this.roadAt(tx, tz) || kept(tx, tz)) &&
              (tx === x - 1 || tx === x + lot.w) !== (tz === z - 1 || tz === z + lot.d)
            ) {
              beside = true;
            }
          }
        }
        if (!free || !beside) continue;
        this.place(entry.id, x, z, rotation);
      }
    }
  }

  linksAt = (x: number, z: number): number =>
    (this.grid.roadMask[z * N + x] ?? 0) | (this.grid.overRoadAt(x, z)?.mask ?? 0);
}

const row = (z: number, x0: number, x1: number): TilePoint[] =>
  Array.from({ length: x1 - x0 + 1 }, (_, i) => ({ x: x0 + i, z }));
const column = (x: number, z0: number, z1: number): TilePoint[] =>
  Array.from({ length: z1 - z0 + 1 }, (_, i) => ({ x, z: z0 + i }));

const PARKED_ROAD: Road = { tier: RoadTier.TwoLane, profile: PARKED };
const PLAIN_ROAD: Road = { tier: RoadTier.TwoLane, profile: RoadTier.TwoLane };
const AVENUE: Road = { tier: RoadTier.Avenue, profile: RoadTier.Avenue };

/** Strips of free ground the later changes build streets on: nothing is stood in them. */
const CORRIDORS: [number, number, number, number][] = [
  [29, 31, 9, 23],
  [19, 21, 2, 7],
  [39, 41, 25, 39],
  [19, 21, 41, 47],
];
const inCorridor = (x: number, z: number): boolean =>
  CORRIDORS.some(([x0, x1, z0, z1]) => x >= x0 && x <= x1 && z >= z0 && z <= z1);

function buildTown(seed = 17): Town {
  const town = new Town();
  town.lay(row(8, 2, 60), PARKED_ROAD);
  town.lay(row(24, 2, 60), PARKED_ROAD);
  town.lay(row(40, 2, 60), PARKED_ROAD);
  town.lay(column(10, 9, 39), PLAIN_ROAD);
  town.lay(column(50, 9, 39), PARKED_ROAD);
  // A row of large shops all along the long block, each counting the kerb stalls its frontage earns.
  for (let x = 12; x + 3 < 30; x += 3) town.place('com-market-1', x, 9);
  for (let x = 12; x + 3 < 30; x += 3) town.place('com-market-1', x, 5, 2);
  town.fill(inCorridor, seed);
  return town;
}

/**
 * Everything a building's drive is laid from, as plain text to compare: its
 * sites, and the kerb credit and stalls of the lot plan they come from.
 */
const sitesText = (town: Town, b: BuildingInstance): string => {
  const { roadAt, kerb, catalogById: byId } = town.world;
  const plan = lotPlanAt(byId.get(b.catalogId)!, b, roadAt, kerb, null);
  return JSON.stringify({
    sites: driveSitesOf(b, town.world),
    credit: plan?.kerbCredit ?? null,
    provided: plan?.layout.provided ?? null,
    cut: plan?.layout.curbCut ?? null,
  });
};

interface Step {
  label: string;
  /** The tiles the snapshot names, or null where the whole town is relaid. */
  run: (town: Town) => TilePoint[] | null;
}

const ring = (cx: number, cz: number): TilePoint[] => [
  ...row(cz - 1, cx - 1, cx + 1),
  ...row(cz + 1, cx - 1, cx + 1),
  { x: cx - 1, z: cz },
  { x: cx + 1, z: cz },
];

const STEPS: Step[] = [
  { label: 'add a street between two streets', run: (t) => t.lay(column(30, 9, 23), PARKED_ROAD) },
  { label: 'bulldoze a tile mid-block', run: (t) => t.lay([{ x: 20, z: 8 }], null) },
  { label: 'lay it again', run: (t) => t.lay([{ x: 20, z: 8 }], PARKED_ROAD) },
  { label: 'make a junction', run: (t) => t.lay(column(20, 2, 7), PARKED_ROAD) },
  { label: 'remove a junction', run: (t) => t.lay(column(20, 2, 7), null) },
  {
    label: 'change a road class',
    run: (t) => t.lay(row(24, 25, 35), AVENUE),
  },
  { label: 'change its profile', run: (t) => t.lay(row(40, 5, 20), PLAIN_ROAD) },
  { label: 'take a junction off a long block', run: (t) => t.lay([{ x: 50, z: 9 }], null) },
  { label: 'put the junction back', run: (t) => t.lay([{ x: 50, z: 9 }], PARKED_ROAD) },
  { label: 'take the other end off', run: (t) => t.lay([{ x: 10, z: 9 }], null) },
  { label: 'put it back', run: (t) => t.lay([{ x: 10, z: 9 }], PLAIN_ROAD) },
  {
    label: 'lay a stem and a ring, a roundabout',
    run: (t) => t.lay([...column(40, 25, 30), ...ring(40, 32)], PLAIN_ROAD),
  },
  { label: 'lay a dead end, a cul-de-sac', run: (t) => t.lay(column(20, 41, 46), PLAIN_ROAD) },
  {
    label: 'lay a free road',
    // The free roads are the page's own list, which lays every drive again.
    run: () => null,
  },
  {
    label: 'change the profile table',
    run: (t) => {
      t.grid.applyRoadProfiles([
        {
          id: PARKED,
          profile: composeProfile(presetProfileForTier(RoadTier.TwoLane), {
            ...NO_EDITS,
            parking: 'both',
            parkingStyle: 'angled',
          }),
        },
      ]);
      return null;
    },
  },
  { label: 'bulldoze the middle of the stem', run: (t) => t.lay([{ x: 40, z: 28 }], null) },
];

/**
 * Runs the steps, keeping each building's drives only by the reach of what
 * changed, and says at each step how many buildings were laid again and whether
 * the kept drives equal every building laid again.
 */
type Replay = { label: string; relaid: number; moved: number; equal: boolean }[];

function replay(
  limitsOf: Record<string, ReachLimits>,
  seed = 17,
): {
  total: number;
  by: Record<string, Replay>;
} {
  const town = buildTown(seed);
  const names = Object.keys(limitsOf);
  const initial = town.buildings.map((b) => sitesText(town, b));
  const kept = new Map(
    names.map((name) => [name, new Map(town.buildings.map((b, i) => [b.id, initial[i]!]))]),
  );
  const by: Record<string, Replay> = Object.fromEntries(names.map((name) => [name, []]));
  let truth = initial;
  for (const step of STEPS) {
    const changed = step.run(town);
    const everyOne = town.buildings.map((b) => sitesText(town, b));
    const moved = everyOne.filter((text, i) => text !== truth[i]).length;
    truth = everyOne;
    for (const name of names) {
      const reach =
        changed === null
          ? null
          : driveReach(
              changed,
              { size: N, roadAt: town.roadAt, linksAt: town.linksAt },
              limitsOf[name],
            );
      const mine = kept.get(name)!;
      let relaid = 0;
      town.buildings.forEach((b, i) => {
        if (reach === null || driveReadsReach(b, catalogById.get(b.catalogId)!, reach, N)) {
          mine.set(b.id, everyOne[i]!);
          relaid++;
        }
      });
      by[name]!.push({
        label: step.label,
        relaid,
        moved,
        equal: town.buildings.every((b, i) => mine.get(b.id) === everyOne[i]),
      });
    }
  }
  return { total: town.buildings.length, by };
}

/** The replay lays the town again after every step; on a busy machine that takes minutes. */
const REPLAY_TIMEOUT_MS = 300_000;

describe('drives after a road change', () => {
  const town = buildTown();

  it('stands a town with every kind of drive on it', () => {
    expect(town.buildings.length).toBeGreaterThan(100);
    const sites = town.buildings.flatMap((b) => driveSitesOf(b, town.world));
    expect(sites.some((s) => s.key !== null)).toBe(true);
    expect(sites.some((s) => s.cut !== null)).toBe(true);
    expect(sites.some((s) => s.disc !== null)).toBe(true);
  });

  it(
    'works one plan out for a building and gets what the three readers each worked out',
    () => {
      const grounds = new LotGroundsRenderer(
        new THREE.Scene(),
        () => 0,
        catalog,
        town.world.roadAt,
        town.world.kerb,
        null,
      );
      const before = (b: BuildingInstance): DriveSite[] => {
        const entry = catalogById.get(b.catalogId)!;
        const { roadAt, kerb, street } = town.world;
        const keys: number[] = [];
        const cuts = curbCutsFor(entry, b, roadAt, kerb, null);
        const cut = curbCutTileFor(entry, b, roadAt, kerb, null);
        if (cut) keys.push(cut.x * 100_000 + cut.z);
        const civic = civicSiteFor(entry, b, street, NO_SENSORS);
        if (civic) for (const t of civicCutTiles(civic, street)) keys.push(t.x * 100_000 + t.z);
        const home = planHouseGround(b, entry, roadAt, street);
        if (home) {
          for (const t of driveRoadTiles(b, entry, home)) keys.push(t.x * 100_000 + t.z);
          cuts.push(...homeDriveCuts(b, entry, home));
        }
        return [
          ...keys.map((key): DriveSite => ({ key, cut: null, disc: null })),
          ...cuts.map((c): DriveSite => ({ key: null, cut: c, disc: null })),
          ...[...(home ? frontageKeepClear(b, home) : []), ...grounds.clearDiscs(b, street)].map(
            (disc): DriveSite => ({ key: null, cut: null, disc }),
          ),
        ];
      };
      for (const b of town.buildings) {
        expect(JSON.stringify(driveSitesOf(b, town.world)), `building ${b.id}`).toBe(
          JSON.stringify(before(b)),
        );
      }
    },
    REPLAY_TIMEOUT_MS,
  );

  let run: ReturnType<typeof replay>;
  beforeAll(() => {
    run = replay({
      full: FULL_REACH,
      slim: { halo: 1, trim: 0 },
      noFace: { halo: 1, trim: N },
      noHalo: { halo: 0, trim: 0 },
    });
  }, REPLAY_TIMEOUT_MS);

  it('lays again only the drives a change reaches, and they equal laying every one again', () => {
    const result = run.by.full!;
    for (const step of result) expect(step.equal, step.label).toBe(true);
    const total = run.total;
    const street = result.find((s) => s.label === 'add a street between two streets')!;
    const bulldoze = result.find((s) => s.label === 'bulldoze a tile mid-block')!;
    expect(street.relaid).toBeGreaterThan(0);
    expect(street.relaid).toBeLessThan(total);
    expect(bulldoze.relaid).toBeLessThan(total);
    // A change of the profile table or a free road lays every one.
    expect(result.find((s) => s.label === 'lay a free road')!.relaid).toBe(total);
  });

  it('fails when the reach leaves off the tiles round a change or the block face through it', () => {
    // The town's changes are met by the tiles one round them and the face they lie on; the full
    // reach keeps wide of that, and one with no face, or with no tiles round the change, goes wrong.
    expect(run.by.slim!.every((s) => s.equal)).toBe(true);
    expect(run.by.noFace!.some((s) => !s.equal)).toBe(true);
    expect(run.by.noHalo!.some((s) => !s.equal)).toBe(true);
  });

  it('lays a curved parcel and a tram depot again whatever changed', () => {
    const shop = catalogById.get('com-low-1')!;
    const reach = new Set<number>();
    const at = {
      id: 1,
      catalogId: 'com-low-1',
      x: 5,
      z: 5,
      rotation: 0 as const,
      level: 1,
      state: BuildingState.Active,
      problems: 0,
    };
    expect(driveReadsReach(at, shop, reach, N)).toBe(false);
    expect(driveReadsReach({ ...at, catalogId: 'tram-depot' }, shop, reach, N)).toBe(true);
    const frame = { x: 0, z: 0, yaw: 0 } as unknown as BuildingInstance['frame'];
    expect(driveReadsReach({ ...at, frame }, shop, reach, N)).toBe(true);
  });

  it('traces no change wider than the cap', () => {
    const wide = Array.from({ length: 65 }, (_, i) => ({ x: i % N, z: 0 }));
    expect(driveReach(wide, { size: N, roadAt: town.roadAt, linksAt: town.linksAt })).toBeNull();
  });
});
