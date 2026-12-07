import * as THREE from 'three';
import { describe, expect, it } from 'vitest';
import {
  LOT_Y_OFFSET,
  LotRenderer,
  MAX_LOT_MESH_VERTICES,
  layFarmGround,
  lotBounds,
  lotSurfaceFor,
  lotVertexCount,
} from './lots';
import { planFarm, type FarmRect } from './farmlot';
import { materialUnit } from './palette';
import { TILE_METERS } from '../shared/constants';
import { toLocal } from '../shared/lotframe';
import { planHouseLot } from './houselot';
import { sidewalkDepthMeters } from './frontage';
import { RoadTier } from '../shared/types';
import { CURB_CUT_Y_OFFSET } from './parked';
import { framedLotPlanFor, lotPlanFor, lotPointToWorld } from './lotplan';
import {
  BuildingState,
  ZoneType,
  type BuildingCatalogEntry,
  type BuildingDelta,
  type BuildingInstance,
  type FarmKind,
} from '../shared/types';

function entry(over: Partial<BuildingCatalogEntry> = {}): BuildingCatalogEntry {
  return {
    id: 'test-1',
    name: 'Test',
    category: 'com',
    footprint: { w: 2, d: 2 },
    height: 10,
    color: 0x808080,
    powerUse: 0,
    waterUse: 0,
    cost: 0,
    upkeep: 0,
    unlockMilestone: 0,
    ...over,
  } as BuildingCatalogEntry;
}

function building(over: Partial<BuildingInstance> = {}): BuildingInstance {
  return {
    id: 1,
    catalogId: 'test-1',
    x: 4,
    z: 6,
    rotation: 0,
    state: BuildingState.Active,
    problems: 0,
    ...over,
  } as BuildingInstance;
}

const delta = (over: Partial<BuildingDelta> = {}): BuildingDelta => ({
  added: [],
  updated: [],
  removed: [],
  ...over,
});

const flat = (): number => 0;

describe('lotBounds', () => {
  it('covers exactly the tiles the sim reserved', () => {
    const b = lotBounds(building({ x: 4, z: 6 }), entry({ footprint: { w: 2, d: 3 } }));
    expect(b.x0).toBe(4 * TILE_METERS);
    expect(b.x1).toBe(6 * TILE_METERS);
    expect(b.z0).toBe(6 * TILE_METERS);
    expect(b.z1).toBe(9 * TILE_METERS);
  });

  // "Fill the grid space": two buildings on adjacent footprints must produce
  // pads that touch, or the block reads as boxes on a lawn again.
  it('leaves no seam between neighbouring lots', () => {
    const e = entry({ footprint: { w: 2, d: 2 } });
    const left = lotBounds(building({ x: 4, z: 6 }), e);
    const right = lotBounds(building({ id: 2, x: 6, z: 6 }), e);
    expect(right.x0).toBe(left.x1);

    const below = lotBounds(building({ id: 3, x: 4, z: 8 }), e);
    expect(below.z0).toBe(left.z1);
  });

  it('never reaches into a neighbour', () => {
    const e = entry({ footprint: { w: 2, d: 2 } });
    const a = lotBounds(building({ x: 4, z: 6 }), e);
    const b = lotBounds(building({ id: 2, x: 6, z: 6 }), e);
    expect(a.x1).toBeLessThanOrEqual(b.x0);
  });
});

describe('lotSurfaceFor', () => {
  it('gives industry a yard, commerce a car park, apartments a forecourt', () => {
    expect(lotSurfaceFor(entry({ category: 'ind' }))).toBe('darkAsphalt');
    expect(lotSurfaceFor(entry({ category: 'com' }))).toBe('brightAsphalt');
    expect(lotSurfaceFor(entry({ category: 'res', zone: ZoneType.ResHigh, kind: 'midrise' }))).toBe(
      'stainedConcrete',
    );
    expect(lotSurfaceFor(entry({ category: 'res', zone: ZoneType.ResHigh, kind: 'tower' }))).toBe(
      'stainedConcrete',
    );
  });

  it('paves a walk-up’s car park in asphalt, on a lawn', () => {
    for (const kind of ['multiplex', 'garden'] as const) {
      expect(lotSurfaceFor(entry({ category: 'res', zone: ZoneType.ResMedium, kind }))).toBe(
        'brightAsphalt',
      );
    }
  });

  it('gives a house a garden rather than paving it over', () => {
    expect(lotSurfaceFor(entry({ category: 'res', zone: ZoneType.ResLow, kind: 'detached' }))).toBe(
      'mownLawn',
    );
    expect(lotSurfaceFor(entry({ category: 'res', zone: ZoneType.ResLow, kind: 'duplex' }))).toBe(
      'mownLawn',
    );
    expect(
      lotSurfaceFor(entry({ category: 'res', zone: ZoneType.ResMediumRow, kind: 'townhouse' })),
    ).toBe('mownLawn');
  });

  it('leaves ground it does not own alone', () => {
    expect(lotSurfaceFor(entry({ category: 'utility' }))).toBeNull();
    expect(lotSurfaceFor(entry({ category: 'park' }))).toBeNull();
    expect(lotSurfaceFor(entry({ category: 'service' }))).toBeNull();
  });

  it('never paves a farm like the industry its jobs count as', () => {
    expect(
      lotSurfaceFor(entry({ category: 'ind', zone: ZoneType.Agriculture, kind: 'crops' })),
    ).toBeNull();
  });
});

describe('a farm’s ground', () => {
  const farmEntry = (kind: FarmKind): BuildingCatalogEntry =>
    entry({
      category: 'ind',
      zone: ZoneType.Agriculture,
      kind,
      level: 1,
      footprint: { w: 4, d: 5 },
    });
  const dirtNorth = (_x: number, z: number): boolean => z === 5;
  const laid = (kind: FarmKind, state: BuildingState): Array<{ rect: FarmRect; name: string }> => {
    const plan = planFarm(building({ state }), farmEntry(kind), dirtNorth)!;
    const out: Array<{ rect: FarmRect; name: string }> = [];
    layFarmGround(plan, state, (rect, _y, name) => out.push({ rect, name }));
    return out;
  };
  const area = (r: FarmRect): number => (r.x1 - r.x0) * (r.z1 - r.z0);

  it('covers the whole lot at lot height, the yard and the field between them', () => {
    const plan = planFarm(building(), farmEntry('pasture'), dirtNorth)!;
    const heights: number[] = [];
    let covered = 0;
    layFarmGround(plan, BuildingState.Active, (rect, y) => {
      heights.push(y);
      if (y === LOT_Y_OFFSET) covered += area(rect);
    });
    expect(covered).toBeCloseTo(area(plan.lot), 6);
  });

  it.each([
    ['a crop farm in bands of crop and bare furrow', 'crops' as const, ['tilledSoil']],
    ['an orchard in mown grass', 'orchard' as const, ['mownLawn']],
    ['a paddock in grazed pasture', 'pasture' as const, ['pasture']],
  ])('lays %s', (_label, kind, names) => {
    const fieldNames = new Set(laid(kind, BuildingState.Active).map((l) => l.name));
    for (const name of names) expect(fieldNames).toContain(name);
  });

  it('breaks the field to bare soil while the farm is going up, and lets it go to grass when abandoned', () => {
    expect(laid('crops', BuildingState.Constructing).map((l) => l.name)).toContain('tilledSoil');
    const fallow = laid('crops', BuildingState.Abandoned).map((l) => l.name);
    expect(fallow).toContain('brightVegetation');
    expect(fallow).not.toContain('cropGreen');
    expect(fallow).not.toContain('ripeGrain');
  });

  it('draws the farm’s ground on its own, and within the mesh cap at its largest', () => {
    const scene = new THREE.Scene();
    const big = { ...farmEntry('crops'), id: 'farm-big', level: 3, footprint: { w: 6, d: 7 } };
    const lots = new LotRenderer(scene, flat, [big], () => false, undefined, dirtNorth);
    lots.apply(delta({ added: [building({ catalogId: 'farm-big' })] }));
    expect(lots.lotCount()).toBe(1);
    expect(lots.largestMeshVertices()).toBeLessThan(MAX_LOT_MESH_VERTICES);
  });
});

describe('LotRenderer', () => {
  it('builds a pad per building and drops it on removal', () => {
    const scene = new THREE.Scene();
    const e = entry();
    const r = new LotRenderer(scene, flat, [e]);

    r.apply(delta({ added: [building()] }));
    expect(r.lotCount()).toBe(1);

    r.apply(delta({ removed: [1] }));
    expect(r.lotCount()).toBe(0);
    expect(scene.children).toHaveLength(0);
  });

  it('builds no pad for a category that brings its own ground', () => {
    const scene = new THREE.Scene();
    const e = entry({ category: 'park' });
    const r = new LotRenderer(scene, flat, [e]);
    r.apply(delta({ added: [building()] }));
    expect(r.lotCount()).toBe(0);
  });

  it('rebuilds rather than duplicating when a building updates', () => {
    const scene = new THREE.Scene();
    const e = entry();
    const r = new LotRenderer(scene, flat, [e]);
    r.apply(delta({ added: [building()] }));
    r.apply(delta({ updated: [building({ state: BuildingState.Abandoned })] }));
    expect(r.lotCount()).toBe(1);
    expect(scene.children).toHaveLength(1);
  });

  // The user-facing requirement: a lot pad must not clip the landscape.
  it('follows the ground instead of cutting through a hill', () => {
    const scene = new THREE.Scene();
    const e = entry({ footprint: { w: 3, d: 3 } });
    // A ridge across the middle of the lot, invisible to a flat quad's corners.
    const ridge = (_x: number, z: number): number =>
      10 - Math.abs(z - (6 + 1.5) * TILE_METERS) * 0.5;
    const r = new LotRenderer(scene, ridge, [e]);
    r.apply(delta({ added: [building({ x: 4, z: 6 })] }));

    const mesh = scene.children[0] as THREE.Mesh;
    const position = mesh.geometry.getAttribute('position');
    for (let i = 0; i < position.count; i += 1) {
      const x = position.getX(i);
      const y = position.getY(i);
      const z = position.getZ(i);
      expect(y, `pad at (${x},${z}) sits below the ground it covers`).toBeGreaterThanOrEqual(
        ridge(x, z) + LOT_Y_OFFSET - 1e-6,
      );
    }
  });

  it('carries the normals computeVertexNormals would give the same chunk, over sloped ground', () => {
    const scene = new THREE.Scene();
    const e = entry({ footprint: { w: 3, d: 3 } });
    const hill = (x: number, z: number): number => 4 * Math.sin(x * 0.07) + 3 * Math.cos(z * 0.05);
    const r = new LotRenderer(scene, hill, [e]);
    r.apply(delta({ added: [building({ id: 1, x: 4, z: 6 }), building({ id: 2, x: 9, z: 6 })] }));
    // A change to one lot lays the chunk again; the other lot's normals are kept.
    r.apply(delta({ updated: [building({ id: 2, x: 9, z: 7 })] }));

    const mesh = scene.children[0] as THREE.Mesh;
    const carried = mesh.geometry.getAttribute('normal');
    const expected = mesh.geometry.clone();
    expected.deleteAttribute('normal');
    expected.computeVertexNormals();
    const reference = expected.getAttribute('normal');

    expect(carried.count).toBeGreaterThan(0);
    expect(carried.count).toBe(reference.count);
    for (let i = 0; i < carried.count; i += 1) {
      expect(carried.getX(i)).toBeCloseTo(reference.getX(i), 6);
      expect(carried.getY(i)).toBeCloseTo(reference.getY(i), 6);
      expect(carried.getZ(i)).toBeCloseTo(reference.getZ(i), 6);
    }
  });

  it('sits above the terrain but under what stands on the lot', () => {
    const scene = new THREE.Scene();
    const r = new LotRenderer(scene, () => 5, [entry()]);
    r.apply(delta({ added: [building()] }));
    const position = (scene.children[0] as THREE.Mesh).geometry.getAttribute('position');
    for (let i = 0; i < position.count; i += 1) {
      expect(position.getY(i)).toBeCloseTo(5 + LOT_Y_OFFSET, 6);
    }
    // The parking apron rides at 0.12 and a driveway at 0.10; the pad is below both.
    expect(LOT_Y_OFFSET).toBeLessThan(0.1);
  });

  it('keeps even the largest growable lot far under the mesh vertex cap', () => {
    // The reference caps a growable at 4x4 cells; ours are smaller still.
    const big = entry({ footprint: { w: 4, d: 4 } });
    expect(lotVertexCount(building(), big)).toBeLessThan(MAX_LOT_MESH_VERTICES);

    const scene = new THREE.Scene();
    const r = new LotRenderer(scene, flat, [big]);
    r.apply(delta({ added: [building()] }));
    expect(r.largestMeshVertices()).toBeLessThan(MAX_LOT_MESH_VERTICES);
    // The budget is a ceiling: ground that is the terrain's own planes lays a pad as two triangles
    // a tile (16 tiles, 6 vertices each), the 2 m cells only where the ground is not.
    expect(r.largestMeshVertices()).toBeLessThanOrEqual(lotVertexCount(building(), big));
    expect(r.largestMeshVertices()).toBe(4 * 4 * 6);
  });

  it('disposes every pad it owns', () => {
    const scene = new THREE.Scene();
    const r = new LotRenderer(scene, flat, [entry()]);
    r.apply(delta({ added: [building(), building({ id: 2, x: 10 })] }));
    r.dispose();
    expect(r.lotCount()).toBe(0);
    expect(scene.children).toHaveLength(0);
  });

  describe('a home beside a street', () => {
    const home = entry({
      category: 'res',
      zone: ZoneType.ResLow,
      kind: 'detached',
      footprint: { w: 2, d: 2 },
    });
    // The street runs along row 8, just south of a 2x2 lot at (4, 6).
    const roadAt = (_x: number, z: number): boolean => z === 8;
    const street = (_x: number, z: number) =>
      z === 8 ? { vergeM: 4.375, sidewalkM: 1.875 } : null;
    const southEdge = 8 * TILE_METERS;

    const zExtent = (scene: THREE.Scene): { min: number; max: number; top: number } => {
      const position = (scene.children[0] as THREE.Mesh).geometry.getAttribute('position');
      let min = Infinity;
      let max = -Infinity;
      let top = -Infinity;
      for (let i = 0; i < position.count; i += 1) {
        min = Math.min(min, position.getZ(i));
        max = Math.max(max, position.getZ(i));
        top = Math.max(top, position.getY(i));
      }
      return { min, max, top };
    };

    it('carries its lawn and its drive across the verge and stops at the footway, which runs through unbroken', () => {
      const scene = new THREE.Scene();
      new LotRenderer(scene, flat, [home], roadAt, street).apply(delta({ added: [building()] }));
      const { min, max, top } = zExtent(scene);
      expect(min).toBeCloseTo(6 * TILE_METERS, 6);
      // Out over the verge to the back of the footway, never onto it or the carriageway.
      expect(max).toBeCloseTo(southEdge + 4.375, 6);
      // Nothing of the lot lies over the footway: no paving rides above it.
      expect(top).toBeLessThan(CURB_CUT_Y_OFFSET);
    });

    it('keeps a home that fronts no street inside its own footprint', () => {
      const scene = new THREE.Scene();
      new LotRenderer(scene, flat, [home]).apply(delta({ added: [building()] }));
      const { max, top } = zExtent(scene);
      expect(max).toBeCloseTo(southEdge, 6);
      // Its patio may still be there; a curb cut, with no kerb to cut, is not.
      expect(top).toBeLessThan(CURB_CUT_Y_OFFSET);
    });

    it('carries a shop’s ground across the verge only where its drive and its walk cross it', () => {
      const scene = new THREE.Scene();
      new LotRenderer(scene, flat, [entry()], roadAt, street).apply(delta({ added: [building()] }));
      const { max, top } = zExtent(scene);
      expect(max).toBeCloseTo(southEdge + 4.375, 6);
      // The cut across the sidewalk is the parking renderer's.
      expect(top).toBeLessThan(CURB_CUT_Y_OFFSET);
      const { frame, layout } = lotPlanFor(entry(), 4, 6, roadAt)!;
      const crossings = [layout.curbCut, ...(layout.entranceWalk ? [layout.entranceWalk] : [])].map(
        (r) => {
          const a = lotPointToWorld(frame, r.u0, 0).x;
          const b = lotPointToWorld(frame, r.u1, 0).x;
          return { x0: Math.min(a, b), x1: Math.max(a, b) };
        },
      );
      const position = (scene.children[0] as THREE.Mesh).geometry.getAttribute('position');
      for (let i = 0; i < position.count; i += 1) {
        if (position.getZ(i) <= southEdge + 1e-6) continue;
        const x = position.getX(i);
        expect(crossings.some((c) => x >= c.x0 - 1e-6 && x <= c.x1 + 1e-6)).toBe(true);
      }
    });
  });

  describe('batched per 16-tile chunk', () => {
    const lotMeshes = (scene: THREE.Scene): THREE.Mesh[] =>
      scene.children.filter((c): c is THREE.Mesh => c instanceof THREE.Mesh);

    it('holds many lots in one chunk as one mesh on one material', () => {
      const scene = new THREE.Scene();
      const r = new LotRenderer(scene, flat, [entry()]);
      const added = Array.from({ length: 12 }, (_, i) =>
        building({ id: i + 1, x: (i % 4) * 3, z: Math.floor(i / 4) * 3 }),
      );
      r.apply(delta({ added }));
      expect(r.lotCount()).toBe(12);
      expect(lotMeshes(scene)).toHaveLength(1);
    });

    it('gives lots in two chunks two meshes', () => {
      const scene = new THREE.Scene();
      const r = new LotRenderer(scene, flat, [entry()]);
      r.apply(delta({ added: [building({ id: 1, x: 2 }), building({ id: 2, x: 20 })] }));
      expect(lotMeshes(scene)).toHaveLength(2);
    });

    it('rebuilds only the chunk a lot leaves, and leaves none for an emptied chunk', () => {
      const scene = new THREE.Scene();
      const r = new LotRenderer(scene, flat, [entry()]);
      r.apply(
        delta({
          added: [building({ id: 1, x: 2 }), building({ id: 2, x: 6 }), building({ id: 3, x: 20 })],
        }),
      );
      const [near, far] = lotMeshes(scene);
      const farGeometry = far!.geometry;
      const nearGeometry = near!.geometry;
      const nearVertices = nearGeometry.getAttribute('position').count;

      r.apply(delta({ removed: [1] }));
      const after = lotMeshes(scene);
      expect(after).toHaveLength(2);
      expect(after.some((m) => m.geometry === farGeometry)).toBe(true);
      expect(after.some((m) => m.geometry === nearGeometry)).toBe(false);
      const rebuilt = after.find((m) => m.geometry !== farGeometry)!;
      expect(rebuilt.geometry.getAttribute('position').count).toBeLessThan(nearVertices);

      r.apply(delta({ removed: [3] }));
      expect(lotMeshes(scene)).toHaveLength(1);
      r.apply(delta({ removed: [2] }));
      expect(lotMeshes(scene)).toHaveLength(0);
    });

    it('rebuilds nothing for a delta that changes nothing, and one chunk for a lot changed twice', () => {
      const scene = new THREE.Scene();
      const r = new LotRenderer(scene, flat, [entry()]);
      r.apply(delta({ added: [building({ id: 1, x: 2 }), building({ id: 2, x: 6 })] }));
      expect(r.rebuiltChunks()).toBe(1);
      r.apply(delta());
      r.apply(delta({ removed: [99] }));
      expect(r.rebuiltChunks()).toBe(1);
      r.apply(delta({ updated: [building({ id: 1, x: 2 }), building({ id: 1, x: 2 })] }));
      expect(r.rebuiltChunks()).toBe(2);
    });

    it('moves a lot between chunks when it is updated onto another', () => {
      const scene = new THREE.Scene();
      const r = new LotRenderer(scene, flat, [entry()]);
      r.apply(delta({ added: [building({ id: 1, x: 2 })] }));
      r.apply(delta({ updated: [building({ id: 1, x: 20 })] }));
      expect(lotMeshes(scene)).toHaveLength(1);
      expect(r.lotCount()).toBe(1);
    });
  });

  it('hides and shows every pad without dropping them', () => {
    const scene = new THREE.Scene();
    const r = new LotRenderer(scene, flat, [entry()]);
    r.apply(delta({ added: [building()] }));
    r.setVisible(false);
    expect((scene.children[0] as THREE.Mesh).visible).toBe(false);
    r.setVisible(true);
    expect((scene.children[0] as THREE.Mesh).visible).toBe(true);
    expect(r.lotCount()).toBe(1);
  });
});

describe('lotBounds on a building turned a quarter', () => {
  it('covers the tiles of the turned footprint', () => {
    const b = lotBounds(
      building({ x: 4, z: 6, rotation: 1 }),
      entry({ footprint: { w: 2, d: 3 } }),
    );
    expect(b.x0).toBe(4 * TILE_METERS);
    expect(b.x1).toBe(7 * TILE_METERS);
    expect(b.z0).toBe(6 * TILE_METERS);
    expect(b.z1).toBe(8 * TILE_METERS);
  });

  it('keeps the upright and half-turn bounds the same', () => {
    const e = entry({ footprint: { w: 2, d: 3 } });
    expect(lotBounds(building({ rotation: 2 }), e)).toEqual(
      lotBounds(building({ rotation: 0 }), e),
    );
  });
});

describe('a home’s lot on a framed parcel', () => {
  const frame = { x: 212.5, z: 340.25, heading: 0.6 };
  const house = entry({ category: 'res', zone: ZoneType.ResLow, kind: 'detached', height: 5 });

  it('lays its pad and drive turned with the street, every vertex inside the parcel', () => {
    const scene = new THREE.Scene();
    const r = new LotRenderer(scene, flat, [house]);
    const home = building({ x: 10, z: 17, frame });
    r.apply(delta({ added: [home] }));
    expect(r.lotCount()).toBe(1);
    const plan = planHouseLot(
      home,
      house,
      () => false,
      () => null,
    )!;
    expect(plan.drives.length).toBeGreaterThan(0);
    const mesh = scene.children[0] as THREE.Mesh;
    const position = mesh.geometry.getAttribute('position');
    expect(position.count).toBeGreaterThan(0);
    // The attribute is float32: a tenth of a millimetre is the match. Only the
    // drive's cut leaves the parcel, out across the road's footway.
    const slack = 1e-4;
    const walk = sidewalkDepthMeters(RoadTier.TwoLane);
    for (let i = 0; i < position.count; i++) {
      const p = toLocal(frame, position.getX(i), position.getZ(i));
      expect(p.u, `vertex ${i}`).toBeGreaterThanOrEqual(-slack);
      expect(p.u, `vertex ${i}`).toBeLessThanOrEqual(2 * TILE_METERS + slack);
      expect(p.v, `vertex ${i}`).toBeGreaterThanOrEqual(-walk - slack);
      expect(p.v, `vertex ${i}`).toBeLessThanOrEqual(2 * TILE_METERS + slack);
    }
  });

  it('lays its lawn over the whole parcel: all four corners are lawn, so no sliver of bare ground shows', () => {
    const scene = new THREE.Scene();
    const r = new LotRenderer(scene, flat, [house]);
    r.apply(delta({ added: [building({ x: 10, z: 17, frame })] }));
    const mesh = scene.children[0] as THREE.Mesh;
    const position = mesh.geometry.getAttribute('position');
    const color = mesh.geometry.getAttribute('color');
    const lawn = materialUnit('mownLawn');
    const side = 2 * TILE_METERS;
    for (const [u, v] of [
      [0, 0],
      [side, 0],
      [0, side],
      [side, side],
    ] as const) {
      let found = false;
      for (let i = 0; i < position.count; i++) {
        const p = toLocal(frame, position.getX(i), position.getZ(i));
        if (Math.abs(p.u - u) < 1e-3 && Math.abs(p.v - v) < 1e-3) {
          found = true;
          expect(color.getX(i)).toBeCloseTo(lawn[0], 4);
          expect(color.getY(i)).toBeCloseTo(lawn[1], 4);
          expect(color.getZ(i)).toBeCloseTo(lawn[2], 4);
        }
      }
      expect(found, `corner ${u},${v}`).toBe(true);
    }
  });

  it('does not reach the tiles its origin names: the pad is the parcel, not the grid footprint', () => {
    const scene = new THREE.Scene();
    const r = new LotRenderer(scene, flat, [house]);
    r.apply(delta({ added: [building({ x: 10, z: 17, frame })] }));
    const mesh = scene.children[0] as THREE.Mesh;
    const position = mesh.geometry.getAttribute('position');
    let minX = Infinity;
    for (let i = 0; i < position.count; i++) minX = Math.min(minX, position.getX(i));
    // The parcel's westmost corner is its back-left one, turned by 0.6 rad from (212.5, 340.25).
    expect(minX).toBeGreaterThan(frame.x - 40 * Math.sin(0.6) - 1e-6);
  });
});

describe('a car park on a framed parcel', () => {
  const frame = { x: 212.5, z: 340.25, heading: 0.6 };
  const shop = entry();

  it('lays its pad and every paved rectangle turned with the street, inside the parcel', () => {
    expect(framedLotPlanFor(shop, frame, null)).not.toBeNull();
    const scene = new THREE.Scene();
    const r = new LotRenderer(scene, flat, [shop]);
    r.apply(delta({ added: [building({ x: 10, z: 17, frame })] }));
    expect(r.lotCount()).toBe(1);
    const mesh = scene.children[0] as THREE.Mesh;
    const position = mesh.geometry.getAttribute('position');
    // More than the pad alone: the car park's paving is laid on it.
    expect(position.count).toBeGreaterThan(6);
    const slack = 1e-4;
    for (let i = 0; i < position.count; i++) {
      const p = toLocal(frame, position.getX(i), position.getZ(i));
      expect(p.u, `vertex ${i}`).toBeGreaterThanOrEqual(-slack);
      expect(p.u, `vertex ${i}`).toBeLessThanOrEqual(2 * TILE_METERS + slack);
      expect(p.v, `vertex ${i}`).toBeGreaterThanOrEqual(-slack);
      expect(p.v, `vertex ${i}`).toBeLessThanOrEqual(2 * TILE_METERS + slack);
    }
  });

  it('keeps a grid lot axis-aligned on its own tiles', () => {
    const roadAt = (x: number, z: number): boolean => z === 5 && x >= 4 && x < 6;
    const grid = (): number[] => {
      const scene = new THREE.Scene();
      const r = new LotRenderer(scene, flat, [shop], roadAt);
      r.apply(delta({ added: [building({ x: 4, z: 6 })] }));
      const mesh = scene.children[0] as THREE.Mesh;
      return Array.from(mesh.geometry.getAttribute('position').array as Float32Array);
    };
    const laid = grid();
    expect(laid.length).toBeGreaterThan(0);
    expect(lotPlanFor(shop, 4, 6, roadAt)).not.toBeNull();
    // Every vertex on the lot's tiles or the verge its drive crosses, axis-aligned.
    for (let i = 0; i < laid.length; i += 3) {
      expect(laid[i]!).toBeGreaterThanOrEqual(4 * TILE_METERS - 1e-4);
      expect(laid[i]!).toBeLessThanOrEqual(6 * TILE_METERS + 1e-4);
    }
  });
});
