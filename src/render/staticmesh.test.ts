import { describe, expect, it } from 'vitest';
import * as THREE from 'three';
import catalogData from '../data/catalog.json';
import { holdStill } from './staticmesh';
import { CellInstancePool, InstanceSlots } from './cellpool';
import { BuildingInstancer } from './buildings';
import { BuildingKitRenderer } from './buildingkit';
import { MassingRenderer } from './massing';
import { LotRenderer } from './lots';
import { TerrainRenderer } from './terrain';
import { RoadMeshRenderer } from './roadsmesh';
import { isHouseEntry } from './archetypes';
import { CHUNK_TILES } from '../shared/constants';
import {
  BuildingState,
  RoadFlow,
  RoadTier,
  type BuildingCatalogEntry,
  type BuildingDelta,
  type MapData,
} from '../shared/types';

const CATALOG = (catalogData as { buildings: BuildingCatalogEntry[] }).buildings;

/** The meshes in a scene that three would still compose a local matrix for on every frame. */
function composedEveryFrame(scene: THREE.Scene): string[] {
  const moving: string[] = [];
  scene.traverse((object) => {
    if (object instanceof THREE.Mesh && object.matrixAutoUpdate) {
      moving.push(object.name || object.constructor.name);
    }
  });
  return moving;
}

describe('holdStill', () => {
  it('composes the local matrix once and then stops it being composed', () => {
    const mesh = new THREE.Mesh();
    mesh.position.set(5, 6, 7);
    holdStill(mesh);
    expect(mesh.matrixAutoUpdate).toBe(false);
    expect(mesh.matrix.elements[12]).toBe(5);
    mesh.updateMatrixWorld(true);
    expect(mesh.matrixWorld.elements[14]).toBe(7);
  });

  it('leaves a mesh that moves composed every frame', () => {
    const mover = new THREE.Mesh();
    expect(mover.matrixAutoUpdate).toBe(true);
    mover.position.x = 3;
    mover.updateMatrixWorld(true);
    expect(mover.matrixWorld.elements[12]).toBe(3);
  });
});

describe('meshes that never move hold their matrix', () => {
  it('every mesh a cell pool or a growing slot run lays', () => {
    const scene = new THREE.Scene();
    const build = (capacity: number): THREE.InstancedMesh =>
      new THREE.InstancedMesh(new THREE.BoxGeometry(), new THREE.MeshBasicMaterial(), capacity);
    const pool = new CellInstancePool(scene, build, 2);
    for (let i = 0; i < 5; i++) pool.take(0, 0);
    const slots = new InstanceSlots(scene, build, new THREE.Matrix4(), 2);
    for (let i = 0; i < 5; i++) slots.allocate();
    expect(composedEveryFrame(scene)).toEqual([]);
  });

  it('the terrain chunks and skirts', () => {
    const scene = new THREE.Scene();
    const size = CHUNK_TILES * 2;
    const map: MapData = {
      name: 'flat',
      size,
      height: new Float32Array(size * size),
      water: new Uint8Array(size * size),
      trees: new Uint8Array(size * size),
      seaLevel: 0,
      spawn: { x: 0, z: 0 },
    };
    new TerrainRenderer(scene).build(map);
    expect(scene.children.length).toBeGreaterThan(0);
    expect(composedEveryFrame(scene)).toEqual([]);
  });

  it('the road chunks', () => {
    const scene = new THREE.Scene();
    new RoadMeshRenderer(scene, () => 0).apply([
      {
        x: 3,
        z: 3,
        tier: RoadTier.TwoLane,
        mask: 2,
        elevation: 0,
        profile: RoadTier.TwoLane,
        flow: RoadFlow.None,
      },
      {
        x: 4,
        z: 3,
        tier: RoadTier.TwoLane,
        mask: 8,
        elevation: 0,
        profile: RoadTier.TwoLane,
        flow: RoadFlow.None,
      },
    ]);
    expect(scene.children.some((c) => c instanceof THREE.Mesh)).toBe(true);
    expect(composedEveryFrame(scene)).toEqual([]);
  });

  it('a home: its body, tiers, kit and lot', () => {
    const scene = new THREE.Scene();
    const entry = CATALOG.find((e) => isHouseEntry(e))!;
    const delta: BuildingDelta = {
      added: [
        {
          id: 1,
          catalogId: entry.id,
          x: 10,
          z: 10,
          rotation: 0,
          level: entry.level ?? 1,
          state: BuildingState.Active,
          problems: 0,
        },
      ],
      updated: [],
      removed: [],
    };
    const flat = (): number => 0;
    // A street along the lot's south edge, so the home fronts something.
    const roadAt = (x: number, z: number): boolean =>
      z === 10 + entry.footprint.d && x >= 4 && x < 16 + entry.footprint.w;
    new BuildingInstancer(scene, CATALOG, flat, undefined, roadAt).apply(delta);
    new MassingRenderer(scene, flat, CATALOG, roadAt).apply(delta);
    new BuildingKitRenderer(scene, flat, CATALOG, roadAt).apply(delta);
    new LotRenderer(scene, flat, CATALOG, roadAt).apply(delta);
    expect(scene.children.length).toBeGreaterThan(0);
    expect(composedEveryFrame(scene)).toEqual([]);
  });
});
