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
import { placedPoseOf } from './placedpose';
import { UtilityKitRenderer, type UtilityKitPartKind } from './utilitykits';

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
