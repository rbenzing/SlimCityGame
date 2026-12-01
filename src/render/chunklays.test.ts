import { describe, expect, it } from 'vitest';
import * as THREE from 'three';
import { RoadMeshRenderer } from './roadsmesh';
import { RoadFlow, RoadTier, type RoadTileDelta } from '../shared/types';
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
function street(
  profile: number,
  last = 49,
  into?: { renderer: RoadMeshRenderer; scene: THREE.Scene },
): { renderer: RoadMeshRenderer; scene: THREE.Scene } {
  const scene = into?.scene ?? new THREE.Scene();
  const renderer =
    into?.renderer ??
    new RoadMeshRenderer(
      scene,
      () => 0,
      (id) => PROFILES.get(id) ?? null,
    );
  const tiles = [];
  for (let x = 2; x <= last; x++) {
    tiles.push({
      x,
      z: 20,
      tier: RoadTier.TwoLane,
      mask: (x > 2 ? W : 0) | (x < last ? E : 0),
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

describe('RoadMeshRenderer — extending a street lays only the chunks it can change', () => {
  const chunkOf = (x: number): number => Math.floor(x / 16);

  it('lays the far chunks of a street that paints no parking no more than its end asks', () => {
    const live = street(RoadTier.TwoLane, 40);
    const laid = live.renderer.apply([
      {
        x: 41,
        z: 20,
        tier: RoadTier.TwoLane,
        mask: W,
        elevation: 0,
        profile: RoadTier.TwoLane,
        flow: RoadFlow.None,
      },
      {
        x: 40,
        z: 20,
        tier: RoadTier.TwoLane,
        mask: W | E,
        elevation: 0,
        profile: RoadTier.TwoLane,
        flow: RoadFlow.None,
      },
    ]);
    expect([...laid].every((k) => k % 16 >= chunkOf(40) - 1)).toBe(true);
    expect(laid.has(chunkOf(2) + Math.floor(20 / 16) * 16)).toBe(false);
    expect(drawn(live.scene)).toEqual(drawn(street(RoadTier.TwoLane, 41).scene));
  });

  it('draws what a fresh renderer draws after a street with parking is extended', () => {
    const live = street(PARKED_ID, 40);
    street(PARKED_ID, 41, live);
    expect(drawn(live.scene)).toEqual(drawn(street(PARKED_ID, 41).scene));
  });
});

describe('RoadMeshRenderer — a changed tile lays the chunks that read it', () => {
  const tile = (x: number, z: number, mask: number): RoadTileDelta => ({
    x,
    z,
    tier: RoadTier.TwoLane,
    mask,
    elevation: 0,
    profile: RoadTier.TwoLane,
    flow: RoadFlow.None,
  });

  it('skips a neighbouring chunk whose roads lie outside the tile’s reach', () => {
    const renderer = new RoadMeshRenderer(new THREE.Scene(), () => 0);
    // One street ends at the chunk edge; another runs in the next chunk, 8 tiles away across.
    renderer.apply([
      tile(13, 2, E),
      tile(14, 2, E | W),
      tile(15, 2, W),
      tile(20, 10, E),
      tile(21, 10, E | W),
      tile(22, 10, W),
    ]);
    expect([...renderer.apply([tile(15, 2, W)])]).toEqual([0]);
  });

  it('lays a neighbouring chunk whose road lies within the tile’s reach', () => {
    const renderer = new RoadMeshRenderer(new THREE.Scene(), () => 0);
    renderer.apply([tile(14, 2, E), tile(15, 2, E | W), tile(17, 2, E), tile(18, 2, W)]);
    expect(renderer.apply([tile(15, 2, E | W)]).has(1)).toBe(true);
  });
});
