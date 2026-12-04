/**
 * Dev-only frame-cost instruments: which renderer put each object in the scene,
 * switches that hide one group of them at a time, and a census of the meshes a
 * frame submits. Nothing here is reached from a production build.
 */
import * as THREE from 'three';

/** Draw group of each renderer file (the file name without extension). */
const GROUP_OF_FILE: Record<string, string> = {
  terrain: 'terrain',
  water: 'water',
  trees: 'trees',
  roadsmesh: 'roads',
  freeroadmesh: 'roads',
  bridges: 'roads',
  guideway: 'roads',
  tramstations: 'roads',
  roadfurniture: 'furniture',
  lamps: 'furniture',
  soundwalls: 'furniture',
  busstops: 'furniture',
  buildings: 'buildings',
  massing: 'buildings',
  utilitykits: 'buildings',
  landmarks: 'buildings',
  farms: 'buildings',
  landfill: 'buildings',
  lots: 'lots',
  parked: 'lots',
  vehicles: 'vehicles',
  servicevehicles: 'vehicles',
  transit: 'vehicles',
  pedestrians: 'vehicles',
  powerlines: 'power',
  cables: 'power',
  sky: 'sky',
  stars: 'sky',
  clouds: 'sky',
};

/** The groups a switch can hide, in report order. */
export const FRAME_GROUPS = [
  'terrain',
  'water',
  'sea',
  'trees',
  'roads',
  'furniture',
  'buildings',
  'lots',
  'vehicles',
  'power',
] as const;

const owners = new Map<THREE.Object3D, string>();
const families = new Map<THREE.Object3D, string>();
const hidden = new Set<string>();
const hiddenFamilies = new Set<string>();
/** What an object's `visible` was before a family switch hid it. */
const visibleBefore = new WeakMap<THREE.Object3D, boolean>();

const filesOfStack = (stack: string): string[] =>
  [...stack.matchAll(/\/src\/render\/([a-z0-9]+)\.ts/g)]
    .map((m) => m[1]!)
    .filter((f) => f !== 'framecostprobe' && f !== 'scene');

/** The renderer that owns a mesh: the first file in the stack that is not the shared slot pool (massing.ts), which makes the mesh whether it first allocated or grew; massing itself when nothing else is there. */
function familyOfStack(stack: string): string {
  const files = filesOfStack(stack);
  // A cell pool's meshes belong to the renderer that asked for the pool, named apart from that renderer's own meshes.
  if (files.includes('cellpool')) {
    const owner = files.find((f) => f !== 'massing' && f !== 'cellpool' && f !== 'vehicles');
    if (owner) return `${owner}:cells`;
  }
  return files.find((f) => f !== 'massing') ?? files[0] ?? 'main';
}

/** The group a stack of renderer files belongs to: the first file the table knows, else the first one named. */
function groupOfStack(stack: string): string {
  const files = filesOfStack(stack);
  // The shared slot pool is the same frame for every renderer that grows one: its caller owns the mesh.
  for (const file of [...files.filter((f) => f !== 'massing'), ...files]) {
    const group = GROUP_OF_FILE[file];
    if (group) return group;
  }
  return files[0] ? `other:${files[0]}` : 'other:main';
}

/** Records the renderer file behind everything added to `scene` from here on. */
export function watchSceneOwners(scene: THREE.Scene): void {
  const add = scene.add.bind(scene);
  scene.add = (...objects: THREE.Object3D[]): THREE.Scene => {
    // A pool made deep in a renderer's constructor is more than the default ten frames from its file.
    const limit = Error.stackTraceLimit;
    Error.stackTraceLimit = 60;
    const stack = new Error().stack ?? '';
    Error.stackTraceLimit = limit;
    const group = groupOfStack(stack);
    const family = familyOfStack(stack);
    for (const o of objects) {
      owners.set(o, o.name === 'water-sea' ? 'sea' : group);
      families.set(o, family);
      // A mesh added while its family is switched off starts hidden, as its siblings are.
      if (hiddenFamilies.has(family)) {
        visibleBefore.set(o, o.visible);
        o.visible = false;
      }
    }
    return add(...objects) as THREE.Scene;
  };
}

/** Hides or shows every mesh one renderer file added, restoring each to what it was. */
export function setFamilyHidden(family: string, off: boolean): void {
  if (off) hiddenFamilies.add(family);
  else hiddenFamilies.delete(family);
  for (const [obj, f] of families) {
    if (f !== family) continue;
    if (off) {
      if (!visibleBefore.has(obj)) visibleBefore.set(obj, obj.visible);
      obj.visible = false;
    } else if (visibleBefore.has(obj)) {
      obj.visible = visibleBefore.get(obj)!;
      visibleBefore.delete(obj);
    }
  }
}

/**
 * Reverses the order in which a family's meshes are drawn, leaving every other
 * child of the scene where it is. Two surfaces at one depth resolve by draw
 * order, so a frame that changes with this is sensitive to it.
 */
export function reverseFamilyOrder(scene: THREE.Scene, family: string): number {
  const at: number[] = [];
  const meshes: THREE.Object3D[] = [];
  scene.children.forEach((child, i) => {
    if (families.get(child) !== family) return;
    at.push(i);
    meshes.push(child);
  });
  meshes.reverse();
  at.forEach((slot, i) => {
    scene.children[slot] = meshes[i]!;
  });
  return meshes.length;
}

/** Moves a family's meshes after every other child of the scene, keeping their order; false puts them back first. */
export function moveFamilyLast(scene: THREE.Scene, family: string, last: boolean): number {
  const own = scene.children.filter((child) => families.get(child) === family);
  const rest = scene.children.filter((child) => families.get(child) !== family);
  scene.children.splice(
    0,
    scene.children.length,
    ...(last ? [...rest, ...own] : [...own, ...rest]),
  );
  return own.length;
}

/** Hides all but every `keepEvery`-th mesh of a family (1 shows them all), so draws fall while the family's materials stay. */
export function setFamilyThinned(family: string, keepEvery: number): void {
  let i = 0;
  for (const [obj, f] of families) {
    if (f !== family) continue;
    const drop = i++ % keepEvery !== 0;
    if (drop) {
      if (!visibleBefore.has(obj)) visibleBefore.set(obj, obj.visible);
      obj.visible = false;
    } else if (visibleBefore.has(obj)) {
      obj.visible = visibleBefore.get(obj)!;
      visibleBefore.delete(obj);
    }
  }
}

/**
 * Gives every instanced mesh of a family room for more than `slots` instances,
 * so three reads its matrices as a vertex attribute rather than a uniform array
 * written each frame, and has each material compile again.
 */
export function enlargeFamily(family: string, slots: number): number {
  let changed = 0;
  for (const [obj, f] of families) {
    if (f !== family || !(obj instanceof THREE.InstancedMesh)) continue;
    if (obj.instanceMatrix.count >= slots) continue;
    const matrices = new Float32Array(slots * 16);
    matrices.set(obj.instanceMatrix.array);
    obj.instanceMatrix = new THREE.InstancedBufferAttribute(matrices, 16);
    // A new material is a new compile: three keeps the old graph, and its uniform-array read, for the old one.
    obj.material = Array.isArray(obj.material)
      ? obj.material.map((m) => m.clone())
      : obj.material.clone();
    changed++;
  }
  return changed;
}

export interface MergeProjection {
  /** Meshes now in the families, and the draws they submit in each pass. */
  before: { meshes: number; main: number; shadow: number };
  /** One mesh per shape (and material, unless merged) per map cell: its draws in each pass. */
  after: { meshes: number; main: number; shadow: number };
}

/**
 * The draws the given families would submit if their meshes were merged by
 * shape (and by material unless `mergeMaterials`) and split into square map
 * cells of `cellMetres` (0: not split), under the same view tests three runs.
 */
export function projectMerge(
  scene: THREE.Scene,
  camera: THREE.Camera,
  familyNames: string[],
  cellMetres: number,
  mergeMaterials: boolean,
): MergeProjection {
  const main = frustumOf(camera);
  const sun = scene.children.find(
    (o): o is THREE.DirectionalLight => o instanceof THREE.DirectionalLight && o.castShadow,
  );
  const shadow = sun ? frustumOf(sun.shadow.camera) : null;
  const before = { meshes: 0, main: 0, shadow: 0 };
  const groups = new Map<string, { sphere: THREE.Sphere; casts: boolean }>();
  const matrix = new THREE.Matrix4();
  const sphere = new THREE.Sphere();
  scene.traverseVisible((obj) => {
    if (!(obj instanceof THREE.Mesh) || !familyNames.includes(families.get(obj) ?? '')) return;
    const geometry = obj.geometry as THREE.BufferGeometry;
    const instances = obj instanceof THREE.InstancedMesh ? obj.count : 1;
    if (instances === 0) return;
    before.meshes++;
    if (!obj.frustumCulled || main.intersectsObject(obj)) before.main++;
    if (obj.castShadow && shadow && (!obj.frustumCulled || shadow.intersectsObject(obj)))
      before.shadow++;
    geometry.computeBoundingSphere();
    const base = geometry.boundingSphere;
    if (!base) return;
    const materialKey = mergeMaterials
      ? ''
      : [obj.material]
          .flat()
          .map((m) => m.id)
          .join(',');
    const shape = `${shapeKey(geometry)}|${materialKey}`;
    for (let i = 0; i < instances; i++) {
      if (obj instanceof THREE.InstancedMesh) obj.getMatrixAt(i, matrix);
      else matrix.copy(obj.matrixWorld);
      sphere.copy(base).applyMatrix4(matrix);
      const cell =
        cellMetres > 0
          ? `${Math.floor(sphere.center.x / cellMetres)},${Math.floor(sphere.center.z / cellMetres)}`
          : '';
      const key = `${shape}|${cell}`;
      const group = groups.get(key);
      if (group) {
        group.sphere.union(sphere);
        group.casts ||= obj.castShadow;
      } else groups.set(key, { sphere: sphere.clone(), casts: obj.castShadow });
    }
  });
  const after = { meshes: groups.size, main: 0, shadow: 0 };
  for (const g of groups.values()) {
    if (main.intersectsSphere(g.sphere)) after.main++;
    if (g.casts && shadow?.intersectsSphere(g.sphere)) after.shadow++;
  }
  return { before, after };
}

/** Shows everything the family switches hid. */
export function showAllFamilies(): void {
  for (const f of [...hiddenFamilies]) setFamilyHidden(f, false);
}

/** Shows or hides one group; `other:` groups are named by their file. */
export function setGroupHidden(group: string, off: boolean): void {
  if (off) hidden.add(group);
  else hidden.delete(group);
  for (const [obj, g] of owners) if (g === group) obj.visible = !off;
}

/** Shows everything the switches hid. */
export function showAllGroups(): void {
  for (const g of [...hidden]) setGroupHidden(g, false);
}

export interface MeshCensusRow {
  group: string;
  name: string;
  instanced: boolean;
  instances: number;
  trianglesEach: number;
  /** Instances whose centre sphere meets the camera frustum. */
  inView: number;
  /** Whether three tests this mesh against the frustum at all. */
  frustumCulled: boolean;
  /** Whether that test drops the whole mesh from the camera's frame. */
  culledWhole: boolean;
  castsShadow: boolean;
  /** The material's three.js type and id, which a pipeline label names. */
  material: string;
  /** Bytes of the instance matrix and colour buffers: what the mesh holds, used or not. */
  bufferBytes: number;
}

const trianglesOf = (g: THREE.BufferGeometry): number =>
  (g.index ? g.index.count : (g.getAttribute('position')?.count ?? 0)) / 3;

/** Every visible mesh in the scene, with the triangles it submits and how many of its instances are in view. */
export function meshCensus(scene: THREE.Scene, camera: THREE.Camera): MeshCensusRow[] {
  camera.updateMatrixWorld();
  const frustum = new THREE.Frustum().setFromProjectionMatrix(
    new THREE.Matrix4().multiplyMatrices(camera.projectionMatrix, camera.matrixWorldInverse),
  );
  const rows: MeshCensusRow[] = [];
  const sphere = new THREE.Sphere();
  const matrix = new THREE.Matrix4();
  scene.traverseVisible((obj) => {
    if (!(obj instanceof THREE.Mesh)) return;
    const geometry = obj.geometry as THREE.BufferGeometry;
    geometry.computeBoundingSphere();
    const base = geometry.boundingSphere;
    const instanced = obj instanceof THREE.InstancedMesh;
    const instances = instanced ? obj.count : 1;
    let inView = 0;
    if (base) {
      for (let i = 0; i < instances; i++) {
        if (instanced) obj.getMatrixAt(i, matrix);
        else matrix.copy(obj.matrixWorld);
        sphere.copy(base).applyMatrix4(matrix);
        if (frustum.intersectsSphere(sphere)) inView++;
      }
    }
    let owner: THREE.Object3D | null = obj;
    let group: string | undefined;
    while (owner && !(group = owners.get(owner))) owner = owner.parent;
    rows.push({
      group: group ?? 'other:untracked',
      name: obj.name || geometry.type,
      instanced,
      instances,
      trianglesEach: trianglesOf(geometry),
      inView,
      frustumCulled: obj.frustumCulled,
      culledWhole: obj.frustumCulled && !frustum.intersectsObject(obj),
      castsShadow: obj.castShadow,
      material: [obj.material]
        .flat()
        .map((m) => `${m.name || m.type}_${m.id}`)
        .join('+'),
      bufferBytes:
        obj instanceof THREE.InstancedMesh
          ? obj.instanceMatrix.array.byteLength + (obj.instanceColor?.array.byteLength ?? 0)
          : 0,
    });
  });
  return rows;
}

export interface FamilyCensusRow {
  family: string;
  meshes: number;
  materials: number;
  geometries: number;
  /** Distinct vertex layouts and shapes: meshes whose geometries match in content count once. */
  shapes: number;
  /** Distinct (shape, material) pairs: what one InstancedMesh each would need. */
  shapesByMaterial: number;
  instances: number;
  triangles: number;
  /** Meshes three submits in the main pass: visible, not dropped by the camera's view test, holding instances. */
  drawnMain: number;
  /** Meshes three submits in the shadow pass: the same test against the sun's shadow camera. */
  drawnShadow: number;
  /** Instances in the drawn meshes' submissions (a drawn mesh submits all of its instances). */
  instancesDrawnMain: number;
  trianglesDrawnMain: number;
  /** Instances and triangles the drawn shadow-pass meshes submit. */
  instancesDrawnShadow: number;
  trianglesDrawnShadow: number;
  /** Meshes that are InstancedMeshes (the rest are single objects). */
  instancedMeshes: number;
  bufferBytes: number;
}

/** A geometry's content: vertex and index counts and its first positions, so two boxes built apart match. */
function shapeKey(geometry: THREE.BufferGeometry): string {
  const position = geometry.getAttribute('position');
  const head: string[] = [];
  for (let i = 0; i < Math.min(position?.count ?? 0, 6); i++)
    head.push(
      `${position!.getX(i).toFixed(3)},${position!.getY(i).toFixed(3)},${position!.getZ(i).toFixed(3)}`,
    );
  return `${position?.count ?? 0}/${geometry.index?.count ?? 0}/${head.join(';')}`;
}

const frustumOf = (camera: THREE.Camera): THREE.Frustum => {
  camera.updateMatrixWorld();
  return new THREE.Frustum().setFromProjectionMatrix(
    new THREE.Matrix4().multiplyMatrices(camera.projectionMatrix, camera.matrixWorldInverse),
  );
};

/**
 * The scene's meshes by the renderer file that added them, with the draws each
 * submits in the main pass and in the sun's shadow pass after the view tests.
 */
export function familyCensus(scene: THREE.Scene, camera: THREE.Camera): FamilyCensusRow[] {
  const main = frustumOf(camera);
  const sun = scene.children.find(
    (o): o is THREE.DirectionalLight => o instanceof THREE.DirectionalLight && o.castShadow,
  );
  const shadow = sun ? frustumOf(sun.shadow.camera) : null;
  const by = new Map<string, FamilyCensusRow>();
  const materialIds = new Map<string, Set<number>>();
  const geometryIds = new Map<string, Set<number>>();
  const shapeKeys = new Map<string, Set<string>>();
  const sharedKeys = new Map<string, Set<string>>();
  scene.traverseVisible((obj) => {
    if (!(obj instanceof THREE.Mesh)) return;
    const family = families.get(obj) ?? 'untracked';
    const row = by.get(family) ?? {
      family,
      meshes: 0,
      materials: 0,
      geometries: 0,
      shapes: 0,
      shapesByMaterial: 0,
      instances: 0,
      triangles: 0,
      drawnMain: 0,
      drawnShadow: 0,
      instancesDrawnMain: 0,
      trianglesDrawnMain: 0,
      instancesDrawnShadow: 0,
      trianglesDrawnShadow: 0,
      instancedMeshes: 0,
      bufferBytes: 0,
    };
    by.set(family, row);
    const geometry = obj.geometry as THREE.BufferGeometry;
    const instances = obj instanceof THREE.InstancedMesh ? obj.count : 1;
    const triangles = instances * trianglesOf(geometry);
    row.meshes++;
    row.instances += instances;
    row.triangles += triangles;
    if (obj instanceof THREE.InstancedMesh) {
      row.instancedMeshes++;
      row.bufferBytes +=
        obj.instanceMatrix.array.byteLength + (obj.instanceColor?.array.byteLength ?? 0);
    }
    const ids = materialIds.get(family) ?? new Set<number>();
    for (const m of [obj.material].flat()) ids.add(m.id);
    materialIds.set(family, ids);
    const geos = geometryIds.get(family) ?? new Set<number>();
    geos.add(geometry.id);
    geometryIds.set(family, geos);
    const shape = shapeKey(geometry);
    const shapeSet = shapeKeys.get(family) ?? new Set<string>();
    shapeSet.add(shape);
    shapeKeys.set(family, shapeSet);
    const sharedKey = `${shape}|${[obj.material]
      .flat()
      .map((m) => m.id)
      .join(',')}`;
    const sharedSet = sharedKeys.get(family) ?? new Set<string>();
    sharedSet.add(sharedKey);
    sharedKeys.set(family, sharedSet);
    if (instances === 0) return;
    if (!obj.frustumCulled || main.intersectsObject(obj)) {
      row.drawnMain++;
      row.instancesDrawnMain += instances;
      row.trianglesDrawnMain += triangles;
    }
    if (obj.castShadow && shadow && (!obj.frustumCulled || shadow.intersectsObject(obj))) {
      row.drawnShadow++;
      row.instancesDrawnShadow += instances;
      row.trianglesDrawnShadow += triangles;
    }
  });
  for (const row of by.values()) {
    row.materials = materialIds.get(row.family)?.size ?? 0;
    row.geometries = geometryIds.get(row.family)?.size ?? 0;
    row.shapes = shapeKeys.get(row.family)?.size ?? 0;
    row.shapesByMaterial = sharedKeys.get(row.family)?.size ?? 0;
  }
  return [...by.values()].sort((a, b) => b.meshes - a.meshes);
}
