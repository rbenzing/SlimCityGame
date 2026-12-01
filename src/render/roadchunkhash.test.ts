import { describe, expect, it } from 'vitest';
import { createHash } from 'node:crypto';
import * as THREE from 'three';
import { RoadMeshRenderer } from './roadsmesh';
import { RoadFlow, RoadTier } from '../shared/types';
import type { RoadProfile, RoadTileDelta } from '../shared/types';
import { composeProfile, NO_EDITS, presetProfileForTier } from '../shared/roadprofile';

/**
 * Pins what the road chunk builder produces: every buffer of every mesh it adds
 * to the scene (positions, normals, colours, indices, any other attribute, and
 * the instanced pads and median trees), hashed per world. A change that only
 * makes the build cheaper leaves every hash as it is.
 */

const N = 1;
const E = 2;
const S = 4;
const W = 8;
const PARKED_ID = 102;
const PARKED = composeProfile(presetProfileForTier(RoadTier.TwoLane), {
  ...NO_EDITS,
  parking: 'both',
});
const PROFILES = new Map<number, RoadProfile>([[PARKED_ID, PARKED]]);

interface Spec {
  tier: RoadTier;
  flow?: number;
  elevation?: number;
  profile?: number;
}

type Layout = Map<string, Spec>;

const key = (x: number, z: number): string => `${x},${z}`;

function line(layout: Layout, x0: number, z0: number, x1: number, z1: number, spec: Spec): void {
  const dx = Math.sign(x1 - x0);
  const dz = Math.sign(z1 - z0);
  for (let x = x0, z = z0; ; x += dx, z += dz) {
    layout.set(key(x, z), spec);
    if (x === x1 && z === z1) break;
  }
}

/** Every tile joined to the neighbours of its own layout, as the world's masks are. */
function deltas(layout: Layout): RoadTileDelta[] {
  const out: RoadTileDelta[] = [];
  for (const [k, spec] of layout) {
    const [x, z] = k.split(',').map(Number) as [number, number];
    const mask =
      (layout.has(key(x, z - 1)) ? N : 0) |
      (layout.has(key(x + 1, z)) ? E : 0) |
      (layout.has(key(x, z + 1)) ? S : 0) |
      (layout.has(key(x - 1, z)) ? W : 0);
    out.push({
      x,
      z,
      tier: spec.tier,
      mask,
      elevation: spec.elevation ?? 0,
      profile: spec.profile ?? spec.tier,
      flow: spec.flow ?? RoadFlow.None,
    });
  }
  return out;
}

const hillAt = (x: number, z: number): number => 2 + Math.sin(x / 90) * 3 + Math.cos(z / 70) * 2;

function renderer(scene: THREE.Scene, height = hillAt): RoadMeshRenderer {
  return new RoadMeshRenderer(
    scene,
    height,
    (id) => PROFILES.get(id) ?? presetProfileForTier(id as RoadTier),
  );
}

function hashOf(object: THREE.Mesh): string {
  const h = createHash('sha1');
  const feed = (a: ArrayLike<number>): void => {
    h.update(Buffer.from(new Float32Array(a).buffer));
  };
  const g = object.geometry;
  for (const name of Object.keys(g.attributes).sort()) {
    const a = g.getAttribute(name);
    h.update(`${name}:${a.itemSize}:${a.count}:`);
    feed(a.array as ArrayLike<number>);
  }
  if (g.index) {
    h.update(`index:${g.index.count}:`);
    h.update(Buffer.from(new Uint32Array(g.index.array as ArrayLike<number>).buffer));
  }
  if (object instanceof THREE.InstancedMesh) {
    h.update(`instances:${object.count}:`);
    feed(object.instanceMatrix.array.slice(0, object.count * 16));
  }
  return h.digest('hex').slice(0, 16);
}

/** One digest of every mesh in the scene, order-free, with how many meshes there were. */
function sceneHash(scene: THREE.Scene): string {
  const hashes: string[] = [];
  for (const c of scene.children) {
    if (!(c instanceof THREE.Mesh)) continue;
    if (c instanceof THREE.InstancedMesh && c.count === 0) continue;
    hashes.push(hashOf(c));
  }
  hashes.sort();
  const h = createHash('sha1');
  for (const s of hashes) h.update(s);
  return `${hashes.length}:${h.digest('hex').slice(0, 16)}`;
}

const worlds: Record<string, () => THREE.Scene> = {
  // A grid of streets across four chunks.
  gridTown: () => {
    const layout: Layout = new Map();
    for (let i = 0; i < 6; i++) {
      line(layout, 6, 8 + i * 6, 40, 8 + i * 6, { tier: RoadTier.TwoLane });
      line(layout, 8 + i * 6, 6, 8 + i * 6, 40, { tier: RoadTier.TwoLane });
    }
    const scene = new THREE.Scene();
    renderer(scene).apply(deltas(layout));
    return scene;
  },
  // A stair of turns, a one-way pair, and a free-road junction tile.
  curvesAndFreeRoads: () => {
    const layout: Layout = new Map();
    for (let i = 0; i < 8; i++) {
      line(layout, 10 + i * 2, 10 + i * 2, 11 + i * 2, 10 + i * 2, { tier: RoadTier.TwoLane });
      line(layout, 11 + i * 2, 10 + i * 2, 11 + i * 2, 11 + i * 2, { tier: RoadTier.TwoLane });
    }
    line(layout, 4, 30, 30, 30, { tier: RoadTier.OneWay, flow: RoadFlow.East });
    line(layout, 4, 31, 30, 31, { tier: RoadTier.OneWay, flow: RoadFlow.West });
    line(layout, 20, 24, 20, 36, { tier: RoadTier.TwoLane });
    const scene = new THREE.Scene();
    const r = renderer(scene);
    r.apply(deltas(layout));
    r.setFreeJunctionTiles([{ x: 20, z: 30 }]);
    return scene;
  },
  // Crossings of every class, each with its control.
  junctions: () => {
    const layout: Layout = new Map();
    const tiers = [
      RoadTier.TwoLane,
      RoadTier.Avenue,
      RoadTier.FourLane,
      RoadTier.Highway,
      RoadTier.Gravel,
      RoadTier.Alley,
    ];
    tiers.forEach((tier, i) => {
      const cx = 8 + i * 8;
      line(layout, cx - 4, 20, cx + 3, 20, { tier });
      line(layout, cx, 14, cx, 20, { tier: i % 2 ? RoadTier.TwoLane : tier });
    });
    line(layout, 10, 36, 40, 36, { tier: RoadTier.Avenue });
    line(layout, 25, 30, 25, 42, { tier: RoadTier.TwoLane });
    line(layout, 33, 30, 33, 42, { tier: RoadTier.FourLane });
    const scene = new THREE.Scene();
    const r = renderer(scene);
    r.apply(deltas(layout));
    r.setJunctionControls([
      { x: 8, z: 20, control: 'stop' },
      { x: 16, z: 20, control: 'signal', turns: 0x1 },
      { x: 24, z: 20, control: 'yield' },
      { x: 25, z: 36, control: 'allWayStop' },
      { x: 33, z: 36, control: 'signal' },
    ]);
    return scene;
  },
  roundabouts: () => {
    const layout: Layout = new Map();
    line(layout, 4, 20, 36, 20, { tier: RoadTier.TwoLane });
    line(layout, 20, 4, 20, 36, { tier: RoadTier.TwoLane });
    line(layout, 4, 50, 36, 50, { tier: RoadTier.TwoLane });
    line(layout, 20, 40, 20, 60, { tier: RoadTier.TwoLane });
    const scene = new THREE.Scene();
    const r = renderer(scene);
    r.apply(deltas(layout));
    r.setRoundabouts([{ x: 20, z: 20 }]);
    r.setRoundabouts([
      { x: 20, z: 20 },
      { x: 19, z: 49, centred: true },
    ]);
    return scene;
  },
  culDeSac: () => {
    const layout: Layout = new Map();
    line(layout, 10, 20, 30, 20, { tier: RoadTier.TwoLane, profile: PARKED_ID });
    line(layout, 24, 21, 24, 30, { tier: RoadTier.TwoLane });
    const scene = new THREE.Scene();
    const r = renderer(scene);
    r.apply(deltas(layout));
    r.setCulDeSacs([{ x: 24, z: 29 }]);
    return scene;
  },
  // A bridge deck with its ramps, and a road passing over another.
  bridge: () => {
    const layout: Layout = new Map();
    line(layout, 6, 20, 40, 20, { tier: RoadTier.Avenue });
    for (let x = 14; x <= 30; x++) {
      const up = Math.min(x - 13, 31 - x, 5);
      layout.set(key(x, 20), { tier: RoadTier.Avenue, elevation: up * 1.2 });
    }
    line(layout, 24, 8, 24, 19, { tier: RoadTier.TwoLane });
    line(layout, 24, 21, 24, 34, { tier: RoadTier.TwoLane });
    const scene = new THREE.Scene();
    renderer(scene).apply(deltas(layout));
    return scene;
  },
  // A highway with a street passing over it on the over layer.
  overpass: () => {
    const layout: Layout = new Map();
    line(layout, 20, 4, 20, 30, { tier: RoadTier.Highway, flow: RoadFlow.South });
    line(layout, 17, 15, 19, 15, { tier: RoadTier.TwoLane, elevation: 6, flow: RoadFlow.East });
    line(layout, 21, 15, 23, 15, { tier: RoadTier.TwoLane, elevation: 6, flow: RoadFlow.East });
    const scene = new THREE.Scene();
    const all = deltas(layout).map((d) =>
      d.x === 20 && d.z === 15
        ? {
            ...d,
            over: {
              tier: RoadTier.TwoLane,
              profile: RoadTier.TwoLane,
              flow: RoadFlow.East,
              elevation: 7,
              mask: E | W,
            },
          }
        : d,
    );
    renderer(scene, hillAt).apply(all);
    return scene;
  },
  // Tram, heavy rail, bus and bike lanes; a rail tile between streets.
  transit: () => {
    const layout: Layout = new Map();
    line(layout, 6, 12, 38, 12, { tier: RoadTier.Tram });
    line(layout, 6, 20, 38, 20, { tier: RoadTier.RailTrack });
    line(layout, 6, 28, 22, 28, { tier: RoadTier.BusLane });
    line(layout, 22, 28, 38, 28, { tier: RoadTier.BikeLane });
    line(layout, 14, 6, 14, 34, { tier: RoadTier.TwoLane });
    line(layout, 30, 6, 30, 34, { tier: RoadTier.Highway });
    line(layout, 38, 28, 38, 40, { tier: RoadTier.Ramp, flow: RoadFlow.South });
    const scene = new THREE.Scene();
    renderer(scene).apply(deltas(layout));
    return scene;
  },
  // Painted lanes and kerb parking, across chunk edges and a cross street.
  markingsAndParking: () => {
    const layout: Layout = new Map();
    line(layout, 4, 20, 40, 20, { tier: RoadTier.TwoLane, profile: PARKED_ID });
    line(layout, 4, 28, 40, 28, { tier: RoadTier.Avenue });
    line(layout, 4, 36, 40, 36, { tier: RoadTier.FourLane });
    line(layout, 18, 10, 18, 44, { tier: RoadTier.TwoLane, profile: PARKED_ID });
    line(layout, 31, 10, 31, 44, { tier: RoadTier.TwoLane });
    const scene = new THREE.Scene();
    const r = renderer(scene);
    r.apply(deltas(layout));
    r.setJunctionControls([
      { x: 18, z: 20, control: 'stop' },
      { x: 31, z: 28, control: 'signal' },
    ]);
    return scene;
  },
};

/** Recorded from the builder before it was made cheaper. */
const EXPECTED: Record<string, string> = {
  gridTown: '9:28fc8cdf4a63650e',
  curvesAndFreeRoads: '4:3ec3f0e4977d0e7a',
  junctions: '12:651898a049d27677',
  roundabouts: '8:edb84a18530eb3f8',
  culDeSac: '2:12a67e00a11b8cd5',
  bridge: '5:70beb8c3861c089c',
  overpass: '2:d3f03dd1194aa0d8',
  transit: '9:ed32bce5ec0ce106',
  markingsAndParking: '8:e860e67fb1898f05',
};

describe('road chunk output', () => {
  it('builds the same buffers for a fixed set of worlds', () => {
    const got: Record<string, string> = {};
    for (const [name, build] of Object.entries(worlds)) got[name] = sceneHash(build());
    expect(got).toEqual(EXPECTED);
  });

  it('is deterministic: laying a world twice gives one hash', () => {
    for (const build of Object.values(worlds)) expect(sceneHash(build())).toBe(sceneHash(build()));
  });
});
