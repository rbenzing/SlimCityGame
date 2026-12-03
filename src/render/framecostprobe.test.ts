import { describe, expect, it } from 'vitest';
import * as THREE from 'three';
import {
  enlargeFamily,
  familyCensus,
  meshCensus,
  projectMerge,
  reverseFamilyOrder,
  setFamilyHidden,
  setFamilyThinned,
  setGroupHidden,
  showAllFamilies,
  showAllGroups,
  watchSceneOwners,
} from './framecostprobe';

/** A camera at the origin looking down -Z, with its matrices current. */
function cameraAtOrigin(): THREE.PerspectiveCamera {
  const camera = new THREE.PerspectiveCamera(60, 1, 0.1, 1000);
  camera.updateMatrixWorld();
  return camera;
}

const indexed = (): THREE.BufferGeometry => {
  const g = new THREE.BoxGeometry(1, 1, 1); // 12 triangles, indexed
  return g;
};
const flat = (): THREE.BufferGeometry => {
  const g = new THREE.BufferGeometry();
  g.setAttribute('position', new THREE.BufferAttribute(new Float32Array(18), 3)); // 2 triangles
  return g;
};

describe('meshCensus', () => {
  it('counts triangles of indexed and non-indexed geometry', () => {
    const scene = new THREE.Scene();
    const a = new THREE.Mesh(indexed());
    const b = new THREE.Mesh(flat());
    a.position.set(0, 0, -10);
    b.position.set(0, 0, -10);
    scene.add(a, b);
    scene.updateMatrixWorld(true);
    const rows = meshCensus(scene, cameraAtOrigin());
    expect(rows.map((r) => r.trianglesEach).sort((x, y) => x - y)).toEqual([2, 12]);
  });

  it('counts the instances in view and reports count, not capacity', () => {
    const scene = new THREE.Scene();
    const mesh = new THREE.InstancedMesh(indexed(), undefined, 10);
    mesh.setMatrixAt(0, new THREE.Matrix4().makeTranslation(0, 0, -10)); // in front
    mesh.setMatrixAt(1, new THREE.Matrix4().makeTranslation(0, 0, 10)); // behind the camera
    mesh.count = 2;
    scene.add(mesh);
    const [row] = meshCensus(scene, cameraAtOrigin());
    expect(row).toMatchObject({ instanced: true, instances: 2, inView: 1, trianglesEach: 12 });
  });

  it('skips meshes that are not visible', () => {
    const scene = new THREE.Scene();
    const mesh = new THREE.Mesh(indexed());
    mesh.visible = false;
    scene.add(mesh);
    expect(meshCensus(scene, cameraAtOrigin())).toEqual([]);
  });
});

describe('group switches', () => {
  it('hide and restore only their own group', () => {
    const scene = new THREE.Scene();
    const untracked = new THREE.Mesh(indexed());
    scene.add(untracked); // added before the watch: owned by no group
    watchSceneOwners(scene);
    // The owner is the renderer file found in the call stack; a test file is not one, so the
    // object lands in the `other:` group named by the first file in the stack.
    const tracked = new THREE.Mesh(indexed());
    scene.add(tracked);
    const owner = meshCensus(scene, cameraAtOrigin()).find(
      (r) => r.group !== 'other:untracked',
    )!.group;

    setGroupHidden('trees', true);
    expect(tracked.visible).toBe(true); // another group's switch leaves it alone
    setGroupHidden(owner, true);
    expect(tracked.visible).toBe(false);
    expect(untracked.visible).toBe(true);
    showAllGroups();
    expect(tracked.visible).toBe(true);
  });
});

/** A scene whose meshes the family table owns, with the camera at the origin looking down -Z. */
function watchedScene(): THREE.Scene {
  const scene = new THREE.Scene();
  watchSceneOwners(scene);
  return scene;
}

const boxAt = (z: number): THREE.Mesh => {
  const mesh = new THREE.Mesh(indexed(), new THREE.MeshBasicMaterial());
  mesh.position.set(0, 0, z);
  mesh.updateMatrixWorld();
  return mesh;
};

describe('family switches', () => {
  it('hide a family and give back each mesh its own visibility', () => {
    const scene = watchedScene();
    const shown = boxAt(-10);
    const alreadyHidden = boxAt(-10);
    alreadyHidden.visible = false;
    scene.add(shown, alreadyHidden);
    const family = familyCensus(scene, cameraAtOrigin())[0]!.family;
    setFamilyHidden(family, true);
    expect(shown.visible).toBe(false);
    showAllFamilies();
    expect(shown.visible).toBe(true);
    expect(alreadyHidden.visible).toBe(false);
  });

  it('thin a family to every n-th mesh and restore it', () => {
    const scene = watchedScene();
    const meshes = [boxAt(-10), boxAt(-11), boxAt(-12), boxAt(-13)];
    scene.add(...meshes);
    const family = familyCensus(scene, cameraAtOrigin())[0]!.family;
    setFamilyThinned(family, 2);
    expect(meshes.filter((m) => m.visible)).toHaveLength(2);
    setFamilyThinned(family, 1);
    expect(meshes.every((m) => m.visible)).toBe(true);
  });

  it('reverse the draw order of a family and leave the rest of the scene in place', () => {
    const scene = watchedScene();
    const a = boxAt(-10);
    const b = boxAt(-11);
    const c = boxAt(-12);
    scene.add(a, b, c);
    const family = familyCensus(scene, cameraAtOrigin())[0]!.family;
    const other = boxAt(-13);
    other.name = 'other';
    scene.children.splice(1, 0, other);
    expect(reverseFamilyOrder(scene, family)).toBe(3);
    expect(scene.children.map((o) => o.name || o.id)).toEqual(
      [c, other, b, a].map((o) => o.name || o.id),
    );
    reverseFamilyOrder(scene, family);
    expect(scene.children[0]).toBe(a);
  });
});

describe('familyCensus', () => {
  it('counts a mesh out of view or empty as not drawn, and shapes by content', () => {
    const scene = watchedScene();
    const inView = boxAt(-10);
    const behind = boxAt(10);
    const empty = new THREE.InstancedMesh(indexed(), new THREE.MeshBasicMaterial(), 4);
    empty.count = 0;
    scene.add(inView, behind, empty);
    const [row] = familyCensus(scene, cameraAtOrigin());
    expect(row).toMatchObject({ meshes: 3, drawnMain: 1, shapes: 1, geometries: 3 });
  });

  it('counts a drawn mesh in the shadow pass only when it casts and the sun sees it', () => {
    const scene = watchedScene();
    const sun = new THREE.DirectionalLight();
    sun.castShadow = true;
    sun.shadow.camera.position.set(0, 0, 0);
    sun.shadow.camera.updateMatrixWorld();
    scene.children.push(sun);
    const caster = boxAt(-10);
    caster.castShadow = true;
    const plain = boxAt(-10);
    scene.add(caster, plain);
    const [row] = familyCensus(scene, cameraAtOrigin());
    expect(row).toMatchObject({ drawnMain: 2, drawnShadow: 1 });
  });
});

describe('projectMerge', () => {
  it('merges meshes of one shape into one draw a map cell', () => {
    const scene = watchedScene();
    const make = (x: number): THREE.InstancedMesh => {
      const mesh = new THREE.InstancedMesh(indexed(), new THREE.MeshBasicMaterial(), 2);
      mesh.setMatrixAt(0, new THREE.Matrix4().makeTranslation(x, 0, -10));
      mesh.count = 1;
      return mesh;
    };
    scene.add(make(0), make(1), make(300));
    const family = familyCensus(scene, cameraAtOrigin())[0]!.family;
    const whole = projectMerge(scene, cameraAtOrigin(), [family], 0, true);
    expect(whole.before.meshes).toBe(3);
    expect(whole.after.meshes).toBe(1);
    const cells = projectMerge(scene, cameraAtOrigin(), [family], 100, true);
    expect(cells.after.meshes).toBe(2);
    const byMaterial = projectMerge(scene, cameraAtOrigin(), [family], 0, false);
    expect(byMaterial.after.meshes).toBe(3);
  });
});

describe('enlargeFamily', () => {
  it('gives small instanced meshes room for more slots and keeps their matrices', () => {
    const scene = watchedScene();
    const mesh = new THREE.InstancedMesh(indexed(), new THREE.MeshBasicMaterial(), 4);
    mesh.setMatrixAt(1, new THREE.Matrix4().makeTranslation(7, 0, 0));
    scene.add(mesh);
    const family = familyCensus(scene, cameraAtOrigin())[0]!.family;
    expect(enlargeFamily(family, 1025)).toBeGreaterThanOrEqual(1);
    expect(mesh.instanceMatrix.count).toBe(1025);
    expect(mesh.instanceMatrix.array[16 + 12]).toBe(7);
    expect(enlargeFamily(family, 1025)).toBe(0);
  });
});
