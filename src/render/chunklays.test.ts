import { describe, expect, it } from 'vitest';
import * as THREE from 'three';
import { RoadMeshRenderer } from './roadsmesh';
import { RoadFlow, RoadTier } from '../shared/types';
import type { RoadProfile } from '../shared/types';
import type { TileDriveCut } from '../shared/kerblayout';
import { composeProfile, NO_EDITS, presetProfileForTier } from '../shared/roadprofile';
import { TILE_METERS } from '../shared/constants';

const E = 2;
const W = 8;
const PARKED_ID = 102;
const PARKED = composeProfile(presetProfileForTier(RoadTier.TwoLane), {
  ...NO_EDITS,
  parking: 'both',
});
const PROFILES = new Map<number, RoadProfile>([[PARKED_ID, PARKED]]);

/** An east-west street along z = 20 across three chunks, with the profile its tiles carry. */
function street(profile: number): { renderer: RoadMeshRenderer; scene: THREE.Scene } {
  const scene = new THREE.Scene();
  const renderer = new RoadMeshRenderer(
    scene,
    () => 0,
    (id) => PROFILES.get(id) ?? null,
  );
  const tiles = [];
  for (let x = 2; x < 50; x++) {
    tiles.push({
      x,
      z: 20,
      tier: RoadTier.TwoLane,
      mask: (x > 2 ? W : 0) | (x < 49 ? E : 0),
      elevation: 0,
      profile,
      flow: RoadFlow.None,
    });
  }
  renderer.apply(tiles);
  return { renderer, scene };
}

const cut: TileDriveCut[] = [
  { x: 20, z: 20, cut: { side: 'high', from: 20 * TILE_METERS + 5, to: 20 * TILE_METERS + 8 } },
];

/** Every position and colour the scene's meshes hold, as one string per mesh. */
function drawn(scene: THREE.Scene): string[] {
  return scene.children
    .filter((c): c is THREE.Mesh => c instanceof THREE.Mesh)
    .map((m) => {
      const p = m.geometry.getAttribute('position');
      const c = m.geometry.getAttribute('color');
      return `${Array.from(p.array).join(',')}|${c ? Array.from(c.array).join(',') : ''}`;
    })
    .sort();
}

describe('RoadMeshRenderer — a drive cut lays only the chunks it can change', () => {
  it('lays no chunk of a street that paints no parking, and the street draws the same with the cut', () => {
    const { renderer, scene } = street(RoadTier.TwoLane);
    const before = drawn(scene);
    expect(renderer.setDriveCuts(cut).size).toBe(0);
    expect(drawn(scene)).toEqual(before);
    expect(renderer.setDriveCuts([]).size).toBe(0);
  });

  it('still lays the chunks along a street that paints parking', () => {
    const { renderer } = street(PARKED_ID);
    expect(renderer.setDriveCuts(cut).size).toBeGreaterThan(0);
  });
});
