import { describe, expect, it } from 'vitest';
import * as THREE from 'three';
import catalogData from '../data/catalog.json';
import { TILE_METERS } from '../shared/constants';
import { claimedTiles } from '../shared/lotframe';
import {
  BuildingState,
  type BuildingCatalogEntry,
  type BuildingInstance,
  type ParcelFrame,
} from '../shared/types';
import { framedBodyPlacement } from './houselot';
import { NO_STREETS } from './frontage';
import { bodyMetresFor, MassingRenderer } from './massing';
import { RoofPropRenderer } from './props';

const catalog = (catalogData as { buildings: BuildingCatalogEntry[] }).buildings;
const byId = (id: string): BuildingCatalogEntry => catalog.find((e) => e.id === id)!;
const flat = (): number => 0;
const DEG = Math.PI / 180;
const HEADINGS = [20, 45, 60] as const;

/** A grown building as growth stands one in a frame: `frame` and rotation 0, its tile the min of the tiles it claims. */
function grown(id: string, headingDeg: number): BuildingInstance {
  const entry = byId(id);
  const frame: ParcelFrame = { x: 1003.3, z: 1007.7, heading: headingDeg * DEG };
  const tiles = claimedTiles(
    frame,
    entry.footprint.w * TILE_METERS,
    entry.footprint.d * TILE_METERS,
    2048,
  );
  return {
    id: 11,
    catalogId: id,
    x: Math.min(...tiles.map((t) => t.x)),
    z: Math.min(...tiles.map((t) => t.z)),
    rotation: 0,
    level: 1,
    state: BuildingState.Active,
    problems: 0,
    frame,
  };
}

/** The ids stood at level 2 and 3 as well, where stacks, podiums and plant appear. */
const IDS = [
  'res-high-1-lot2x2',
  'res-high-2-lot2x2',
  'mixed-1-lot2x2',
  'mixed-2-lot2x2',
  'com-high-2',
  'com-market-2',
  'com-strip-2',
  'ind-factory-2',
  'ind-warehouse-2',
  'heavy-chem-1',
  'heavy-food-2',
  'heavy-metals-2',
];

/** How far a point lies outside the body's rectangle, in the body's own axes, metres. */
function outsideBody(building: BuildingInstance, entry: BuildingCatalogEntry, p: THREE.Vector3) {
  const seat = framedBodyPlacement(building.frame!, entry, NO_STREETS, null);
  const body = bodyMetresFor(entry);
  const dx = p.x - seat.x;
  const dz = p.z - seat.z;
  const c = Math.cos(seat.yaw);
  const s = Math.sin(seat.yaw);
  const lx = dx * c - dz * s;
  const lz = dx * s + dz * c;
  return Math.max(Math.abs(lx) - body.w / 2, Math.abs(lz) - body.d / 2);
}

describe.each(HEADINGS)('a grown building in a frame turned %i degrees', (heading) => {
  it.each(IDS.filter((id) => catalog.some((e) => e.id === id)))(
    'the roof plant and podium of %s stand on its body',
    (id) => {
      const entry = byId(id);
      const building = grown(id, heading);
      const delta = { added: [building], removed: [], updated: [] };
      const props = new RoofPropRenderer(new THREE.Scene(), flat, catalog);
      props.apply(delta);
      const massing = new MassingRenderer(new THREE.Scene(), flat, catalog);
      massing.apply(delta);
      const m = new THREE.Matrix4();
      const p = new THREE.Vector3();
      const stray: string[] = [];
      for (const kind of ['vent', 'ac', 'antenna', 'smokestack', 'silo'] as const) {
        for (const slot of props.slotsFor(building.id, kind)) {
          props.getMatrix(kind, slot, m);
          p.setFromMatrixPosition(m);
          const out = outsideBody(building, entry, p);
          if (out > 0.05) stray.push(`${kind} ${out.toFixed(1)}`);
        }
      }
      for (const slot of massing.upperBoxSlotsFor(building.id)) {
        massing.getBoxMatrix(slot, m);
        p.setFromMatrixPosition(m);
        const out = outsideBody(building, entry, p);
        if (out > 0.05) stray.push(`podium ${out.toFixed(1)}`);
      }
      expect(stray).toEqual([]);
    },
  );
});
