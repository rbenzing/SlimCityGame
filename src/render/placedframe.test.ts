import { describe, expect, it } from 'vitest';
import * as THREE from 'three';
import catalogData from '../data/catalog.json';
import { TILE_METERS } from '../shared/constants';
import { claimedTiles, toLocal, toWorld } from '../shared/lotframe';
import {
  BuildingState,
  type BuildingCatalogEntry,
  type BuildingInstance,
  type ParcelFrame,
} from '../shared/types';
import { civicAccessFor } from '../shared/civicaccess';
import { BuildingInstancer } from './buildings';
import { airportLayout } from '../shared/airportlayout';
import { civicSiteFor } from './civiccrossing';
import { LandmarkRenderer, rotateLocalXZ as rotateLandmarkXZ } from './landmarks';
import { NO_STREETS } from './frontage';
import { FOOTWAY_WIDTH_M } from '../shared/roadprofile';
import { computeWalkPath, walkSample, WALK_PERIOD_MS } from './pedestrians';
import { outlineTargetOf, SelectionOutline } from './outline';
import { placedPoseOf } from './placedpose';
import { rotateLocalXZ, UtilityKitRenderer, type UtilityKitPartKind } from './utilitykits';

const catalog = (catalogData as { buildings: BuildingCatalogEntry[] }).buildings;
const byId = (id: string): BuildingCatalogEntry => catalog.find((e) => e.id === id)!;
const flat = (): number => 0;

const DEG = Math.PI / 180;
export const HEADINGS = [20, 30, 45, 60] as const;

/** A placed building in a kerb frame at `headingDeg`, claiming the tiles whose centres its rectangle holds. */
export function framedBuilding(
  id: string,
  headingDeg: number,
  entry: BuildingCatalogEntry = byId(id),
): BuildingInstance {
  const frame: ParcelFrame = { x: 1003.3, z: 1007.7, heading: headingDeg * DEG };
  const tiles = claimedTiles(
    frame,
    entry.footprint.w * TILE_METERS,
    entry.footprint.d * TILE_METERS,
    2048,
  );
  const minX = Math.min(...tiles.map((t) => t.x));
  const minZ = Math.min(...tiles.map((t) => t.z));
  return {
    id: 7,
    catalogId: id,
    x: minX,
    z: minZ,
    rotation: 0,
    level: 1,
    state: BuildingState.Active,
    problems: 0,
    frame,
  };
}

/** How far each part of a kit reaches beyond a frame's rectangle, metres; 0 where it lies inside. */
export function kitOverhang(
  renderer: UtilityKitRenderer,
  building: BuildingInstance,
  entry: BuildingCatalogEntry,
): Map<string, number> {
  const wM = entry.footprint.w * TILE_METERS;
  const dM = entry.footprint.d * TILE_METERS;
  const out = new Map<string, number>();
  const m = new THREE.Matrix4();
  const p = new THREE.Vector3();
  for (const kind of renderer.poolKinds(building.catalogId)) {
    const geometry = renderer.partGeometry(building.catalogId, kind as UtilityKitPartKind);
    if (!geometry) continue;
    geometry.computeBoundingBox();
    const box = geometry.boundingBox!;
    let worst = 0;
    for (const slot of renderer.partSlotsFor(building.id, kind as UtilityKitPartKind)) {
      renderer.getPartMatrix(building.catalogId, kind as UtilityKitPartKind, slot, m);
      for (const x of [box.min.x, box.max.x]) {
        for (const z of [box.min.z, box.max.z]) {
          p.set(x, 0, z).applyMatrix4(m);
          const { u, v } = toLocal(building.frame!, p.x, p.z);
          worst = Math.max(worst, -u, u - wM, -v, v - dM);
        }
      }
    }
    out.set(kind, worst);
  }
  return out;
}

const KIT_IDS = [
  'police-station',
  'police-station-district',
  'fire-station',
  'fire-station-district',
  'clinic',
  'hospital',
  'school',
  'middle-school',
  'high-school',
  'college',
  'library',
  'small-park',
  'civic-plaza',
  'neighbourhood-park',
  'district-park',
  'sports-ground',
  'water-tower',
  'coal-plant',
  'gas-turbine',
  'combined-cycle',
  'substation',
  'bus-depot',
  'bus-garage',
  'incinerator',
  'recycling-depot',
  'materials-recovery-facility',
  'transfer-station',
  'cemetery',
  'crematorium',
] as const;

describe.each(HEADINGS)('a placed kit in a frame turned %i degrees', (heading) => {
  it.each(KIT_IDS)('the %s keeps every part in its rectangle', (id) => {
    const entry = byId(id);
    const building = framedBuilding(id, heading);
    const renderer = new UtilityKitRenderer(new THREE.Scene(), flat, [entry]);
    renderer.apply({ added: [building], removed: [], updated: [] });
    const worst = [...kitOverhang(renderer, building, entry)].filter(([, o]) => o > 0.05);
    expect(worst.map(([k, o]) => `${k} ${o.toFixed(2)}`)).toEqual([]);
  });
});

/** How far the boxes the instancer draws for a building reach beyond its frame's rectangle, metres. */
function bodyOverhang(
  instancer: BuildingInstancer,
  building: BuildingInstance,
  entry: BuildingCatalogEntry,
): number {
  const wM = entry.footprint.w * TILE_METERS;
  const dM = entry.footprint.d * TILE_METERS;
  const m = new THREE.Matrix4();
  const pos = new THREE.Vector3();
  const quat = new THREE.Quaternion();
  const scl = new THREE.Vector3();
  const p = new THREE.Vector3();
  let worst = 0;
  for (const { catalogId, mesh } of instancer.getPickables()) {
    if (catalogId !== building.catalogId) continue;
    for (let slot = 0; slot < mesh.count; slot++) {
      mesh.getMatrixAt(slot, m);
      m.decompose(pos, quat, scl);
      for (const sx of [-0.5, 0.5]) {
        for (const sz of [-0.5, 0.5]) {
          p.set(sx, 0, sz).applyMatrix4(m);
          const { u, v } = toLocal(building.frame!, p.x, p.z);
          worst = Math.max(worst, -u, u - wM, -v, v - dM);
        }
      }
    }
  }
  return worst;
}

describe.each(HEADINGS)('the body of a placed building in a frame turned %i degrees', (heading) => {
  it.each(KIT_IDS)('draws the %s slab inside its rectangle', (id) => {
    const entry = byId(id);
    const building = framedBuilding(id, heading);
    const instancer = new BuildingInstancer(new THREE.Scene(), catalog, flat, new Set([id]));
    instancer.apply({ added: [building], removed: [], updated: [] });
    expect(bodyOverhang(instancer, building, entry)).toBeLessThan(0.05);
  });
});

/** The mean (u, v) of every instance of a part, in the frame. */
function meanOf(
  renderer: UtilityKitRenderer,
  building: BuildingInstance,
  kind: UtilityKitPartKind,
): { u: number; v: number } {
  const m = new THREE.Matrix4();
  const p = new THREE.Vector3();
  const slots = renderer.partSlotsFor(building.id, kind);
  let u = 0;
  let v = 0;
  for (const slot of slots) {
    renderer.getPartMatrix(building.catalogId, kind, slot, m);
    p.setFromMatrixPosition(m);
    const local = toLocal(building.frame!, p.x, p.z);
    u += local.u;
    v += local.v;
  }
  return { u: u / slots.length, v: v / slots.length };
}

describe.each(HEADINGS)('the front of a placed kit in a frame turned %i degrees', (heading) => {
  it('stands the engine bays of a fire station on the street half', () => {
    const entry = byId('fire-station');
    const building = framedBuilding('fire-station', heading);
    const renderer = new UtilityKitRenderer(new THREE.Scene(), flat, [entry]);
    renderer.apply({ added: [building], removed: [], updated: [] });
    const apparatus = meanOf(renderer, building, 'stationApparatus');
    expect(apparatus.v).toBeLessThan((entry.footprint.d * TILE_METERS) / 2);
  });
});

describe.each(HEADINGS)(
  'the civic crossing of a placed kit in a frame turned %i degrees',
  (heading) => {
    it.each(['police-station', 'fire-station', 'clinic', 'school', 'bus-depot', 'library'])(
      'the %s drive meets the kerb where its kit puts the drive',
      (id) => {
        const entry = byId(id);
        const building = framedBuilding(id, heading);
        const site = civicSiteFor(entry, building, NO_STREETS)!;
        const access = civicAccessFor(entry)!;
        const pose = placedPoseOf(building, entry);
        const wM = entry.footprint.w * TILE_METERS;
        const dM = entry.footprint.d * TILE_METERS;
        access.spans.forEach((span, i) => {
          const base = access.centred ? wM / 2 : 0;
          const kitX = base + (span.u0 + span.u1) / 2 - wM / 2;
          const turned = rotateLocalXZ(kitX, dM / 2, pose.turn);
          const at = toLocal(building.frame!, pose.centerX + turned.x, pose.centerZ + turned.z);
          const crossing = site.crossings[i]!;
          expect(at.v).toBeCloseTo(0, 6);
          expect(at.u).toBeGreaterThanOrEqual(crossing.u0 - 1e-6);
          expect(at.u).toBeLessThanOrEqual(crossing.u1 + 1e-6);
        });
      },
    );
  },
);

describe.each(HEADINGS)('an airport in a frame turned %i degrees', (heading) => {
  it.each(['airfield', 'regional-airport', 'international-airport'] as const)(
    'stands the %s plate and buildings in its rectangle, the terminal on the street half',
    (id) => {
      const entry = byId(id);
      const building = framedBuilding(id, heading);
      const wM = entry.footprint.w * TILE_METERS;
      const dM = entry.footprint.d * TILE_METERS;
      const renderer = new LandmarkRenderer(new THREE.Scene(), flat, [entry]);
      renderer.apply({ added: [building], removed: [], updated: [] });
      const reach = (x: number, z: number): number => {
        const { u, v } = toLocal(building.frame!, x, z);
        return Math.max(-u, u - wM, -v, v - dM);
      };
      const plate = renderer.airportPlate(building.id)!;
      plate.updateMatrixWorld(true);
      plate.geometry.computeBoundingBox();
      const box = plate.geometry.boundingBox!;
      const p = new THREE.Vector3();
      let worst = 0;
      for (const x of [box.min.x, box.max.x]) {
        for (const z of [box.min.z, box.max.z]) {
          p.set(x, 0, z).applyMatrix4(plate.matrixWorld);
          worst = Math.max(worst, reach(p.x, p.z));
        }
      }
      for (const kind of ['body', 'roof'] as const) {
        for (const m of renderer.airportPartMatrices(building.id, kind)) {
          p.setFromMatrixPosition(m);
          worst = Math.max(worst, reach(p.x, p.z));
        }
      }
      expect(worst).toBeLessThan(0.5);

      const layout = airportLayout(id);
      const pose = placedPoseOf(building, entry);
      const frameV = (x: number, z: number): number => {
        const local = rotateLandmarkXZ(x - layout.plot.w / 2, z - layout.plot.d / 2, pose.turn);
        return toLocal(building.frame!, pose.centerX + local.x, pose.centerZ + local.z).v;
      };
      // The drive meets the street edge; the terminal, where there is one, stands on the street half.
      expect(frameV(layout.drive.x, layout.drive.z)).toBeCloseTo(0, 3);
      if (layout.terminal) {
        const t = layout.terminal;
        expect(frameV(t.x + t.w / 2, t.z + t.d / 2)).toBeLessThan(dM / 2);
      }
    },
  );
});

describe.each(HEADINGS)('a walker at a placed building in a frame turned %i degrees', (heading) => {
  it('strolls the footway before the building, never over its lot', () => {
    const building = framedBuilding('police-station', heading);
    const plan = computeWalkPath(building, () => false);
    for (let t = 0; t < WALK_PERIOD_MS; t += WALK_PERIOD_MS / 97) {
      const at = walkSample(plan, building.id, t);
      const { v } = toLocal(building.frame!, at.x, at.z);
      expect(v).toBeLessThanOrEqual(0.1);
      expect(v).toBeGreaterThanOrEqual(-FOOTWAY_WIDTH_M - 0.5);
    }
  });
});

describe.each(HEADINGS)(
  'the selection outline of a placed building in a frame turned %i degrees',
  (heading) => {
    it('wraps the frame rectangle: its corners are the rectangle’s', () => {
      const entry = byId('police-station');
      const building = framedBuilding('police-station', heading);
      const target = outlineTargetOf(building, entry, flat);
      const wM = entry.footprint.w * TILE_METERS;
      const dM = entry.footprint.d * TILE_METERS;
      const shell = new SelectionOutline(new THREE.Scene());
      shell.highlight(target);
      const lines = (shell as unknown as { lines: THREE.LineSegments }).lines;
      lines.updateMatrixWorld(true);
      for (const sx of [-0.5, 0.5]) {
        for (const sz of [-0.5, 0.5]) {
          const p = new THREE.Vector3(sx, 0, sz).applyMatrix4(lines.matrixWorld);
          const { u, v } = toLocal(building.frame!, p.x, p.z);
          expect(Math.min(u, wM - u)).toBeLessThan(0.5);
          expect(Math.min(v, dM - v)).toBeLessThan(0.5);
        }
      }
    });

    it('is the grid lot’s tile rectangle, unturned, on the grid', () => {
      const entry = byId('police-station');
      const building = {
        ...framedBuilding('police-station', heading),
        frame: undefined,
        x: 4,
        z: 6,
      };
      const target = outlineTargetOf(building, entry, flat);
      expect(target.position.x).toBeCloseTo((4 + entry.footprint.w / 2) * TILE_METERS, 9);
      expect(target.position.z).toBeCloseTo((6 + entry.footprint.d / 2) * TILE_METERS, 9);
      expect(target.yaw).toBe(0);
    });
  },
);

describe('the pose of a placed building', () => {
  it('turns the kit front onto the street edge of its frame', () => {
    const entry = byId('police-station');
    const building = framedBuilding('police-station', 30);
    const pose = placedPoseOf(building, entry);
    const front = new THREE.Vector3(0, 0, 1).applyAxisAngle(new THREE.Vector3(0, 1, 0), pose.yaw);
    const frame = building.frame!;
    const street = toWorld(frame, 0, -1);
    expect(front.x).toBeCloseTo(street.x - frame.x, 6);
    expect(front.z).toBeCloseTo(street.z - frame.z, 6);
  });
});
