import * as THREE from 'three';
import { describe, expect, it } from 'vitest';
import { CHUNK_TILES, INSTANCE_CELL_CHUNKS, TILE_METERS } from '../shared/constants';
import { CELL_MESH_FLOOR, CellInstancePool } from './cellpool';

const CELL_TILES = INSTANCE_CELL_CHUNKS * CHUNK_TILES;
const CELL_METERS = CELL_TILES * TILE_METERS;

function makePool(scene = new THREE.Scene()): CellInstancePool {
  return new CellInstancePool(scene, (capacity) => {
    const mesh = new THREE.InstancedMesh(
      new THREE.BoxGeometry(1, 1, 1),
      new THREE.MeshBasicMaterial(),
      capacity,
    );
    mesh.instanceColor = new THREE.InstancedBufferAttribute(new Float32Array(capacity * 3), 3);
    return mesh;
  });
}

const at = (x: number, z: number): THREE.Matrix4 => new THREE.Matrix4().makeTranslation(x, 0, z);

describe('CellInstancePool', () => {
  it('sizes a cell mesh to the smallest capacity that is read as an attribute, then doubles', () => {
    // 64 KB of uniform block holds 1,024 matrices; one more reads them as an attribute.
    expect(CELL_MESH_FLOOR).toBe(1025);
    const pool = makePool();
    pool.setMatrix(pool.take(3, 4), at(1, 1));
    pool.finalize();
    expect(pool.meshes()[0]!.instanceMatrix.count).toBe(CELL_MESH_FLOOR);
    for (let i = 0; i < CELL_MESH_FLOOR; i++) pool.take(3, 4);
    expect(pool.meshes()[0]!.instanceMatrix.count).toBe(CELL_MESH_FLOOR * 2);
  });

  it('keeps a handle valid when its cell grows past the capacity floor', () => {
    const pool = makePool();
    const first = pool.take(3, 4);
    pool.setMatrix(first, at(70, 90));
    pool.setColor(first, new THREE.Color(0.25, 0.5, 0.75));
    const before = pool.meshes();
    for (let i = 0; i < CELL_MESH_FLOOR + 1; i++) pool.setMatrix(pool.take(3, 4), at(1, 1));
    pool.finalize();

    expect(pool.meshes()).toHaveLength(1);
    expect(pool.meshes()[0]).not.toBe(before[0]);
    const m = new THREE.Matrix4();
    pool.getMatrix(first, m);
    expect([m.elements[12], m.elements[14]]).toEqual([70, 90]);
    const c = new THREE.Color();
    pool.getColor(first, c);
    expect(c.b).toBeCloseTo(0.75, 5);
    expect(pool.liveCount()).toBe(CELL_MESH_FLOOR + 2);
  });

  it('keeps a cell’s bounds inside the cell after a slot is freed (nothing is parked at the origin)', () => {
    const pool = makePool();
    const farTile = CELL_TILES * 5 + 2;
    const cellX0 = 5 * CELL_METERS;
    const a = pool.take(farTile, farTile);
    const b = pool.take(farTile, farTile);
    pool.setMatrix(a, at(cellX0 + 30, cellX0 + 40));
    pool.setMatrix(b, at(cellX0 + 60, cellX0 + 80));
    pool.finalize();
    pool.free(b);
    pool.finalize();

    const mesh = pool.meshes()[0]!;
    mesh.computeBoundingSphere();
    const sphere = mesh.boundingSphere!;
    // The sphere stays inside the sphere that circumscribes the cell, so a slot parked
    // at the origin (which would stretch it across the map) cannot be in it.
    const cellCentre = new THREE.Vector3(cellX0 + CELL_METERS / 2, 0, cellX0 + CELL_METERS / 2);
    const halfDiagonal = (CELL_METERS * Math.SQRT2) / 2;
    expect(sphere.center.distanceTo(cellCentre) + sphere.radius).toBeLessThan(halfDiagonal + 1);
    expect(mesh.frustumCulled).toBe(true);
  });

  it('draws one mesh for each occupied cell, each with its own instance count', () => {
    const scene = new THREE.Scene();
    const pool = makePool(scene);
    for (let i = 0; i < 3; i++) pool.setMatrix(pool.take(1, 1), at(30, 30));
    for (let i = 0; i < 5; i++)
      pool.setMatrix(pool.take(CELL_TILES + 1, 1), at(CELL_METERS + 30, 30));
    pool.finalize();

    const meshes = pool.meshes();
    expect(meshes).toHaveLength(2);
    expect(meshes.map((m) => m.count).sort()).toEqual([3, 5]);
    expect(meshes.every((m) => m.visible)).toBe(true);
    expect(pool.liveCount()).toBe(8);
  });

  it('draws nothing for a cell whose every instance is freed', () => {
    const scene = new THREE.Scene();
    const pool = makePool(scene);
    const slots = [pool.take(1, 1), pool.take(1, 1)];
    const other = pool.take(CELL_TILES + 1, 1);
    pool.finalize();
    for (const s of slots) pool.free(s);
    pool.finalize();

    expect(pool.meshes()).toHaveLength(1);
    expect(pool.liveCount()).toBe(1);
    // The emptied cell's mesh stays in the scene but is not drawn.
    expect(scene.children.filter((c) => c.visible)).toHaveLength(1);
    pool.free(other);
    pool.finalize();
    expect(pool.meshes()).toHaveLength(0);
    expect(scene.children.filter((c) => c.visible)).toHaveLength(0);
  });

  it('hides a slot that stays in use at its cell’s centre', () => {
    const pool = makePool();
    const s = pool.take(1, 1);
    pool.setMatrix(s, at(30, 30));
    pool.hide(s);
    pool.finalize();
    const m = new THREE.Matrix4();
    pool.getMatrix(s, m);
    expect(m.elements[0]).toBe(0);
    expect([m.elements[12], m.elements[14]]).toEqual([CELL_METERS / 2, CELL_METERS / 2]);
    expect(pool.liveCount()).toBe(1);
  });
});
