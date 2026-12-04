import * as THREE from 'three';
import { CHUNK_TILES, INSTANCE_CELL_CHUNKS, TILE_METERS } from '../shared/constants';
import { holdStill } from './staticmesh';

/**
 * The uniform block limit WebGPU grants a device that asks for no more
 * (maxUniformBufferBindingSize), and the bytes of one instance matrix.
 */
const UNIFORM_BLOCK_BYTES = 65536;
const MATRIX_BYTES = 64;

/**
 * The fewest slots a cell's mesh is allocated: one more than fits the uniform
 * block, so three reads its matrices as a vertex attribute and every cell mesh
 * of a kind shares one pipeline whatever its capacity. Fewer slots would
 * compile a program for each capacity.
 */
export const CELL_MESH_FLOOR = UNIFORM_BLOCK_BYTES / MATRIX_BYTES + 1;

/**
 * Chunks a side of one pool cell. The shipped value is INSTANCE_CELL_CHUNKS;
 * a dev build lets `?cell=N` replace it, to measure other cell sizes.
 */
function readCellChunks(): number {
  if (import.meta.env.DEV && typeof location !== 'undefined') {
    const asked = Number(new URLSearchParams(location.search).get('cell'));
    if (Number.isInteger(asked) && asked >= 1) return asked;
  }
  return INSTANCE_CELL_CHUNKS;
}

const CELL_TILES = readCellChunks() * CHUNK_TILES;
const CELL_METERS = CELL_TILES * TILE_METERS;

/** A growable run of slots on one InstancedMesh; `mesh` is swapped out by growth. */
export class InstanceSlots {
  mesh: THREE.InstancedMesh;
  private capacity: number;
  private used = 0;
  private readonly freeSlots: number[] = [];

  /**
   * `build` makes an empty mesh of the given capacity; `hidden` is the matrix
   * a freed slot is parked at, which must lie inside the mesh's own bounds.
   */
  constructor(
    private readonly scene: THREE.Scene,
    private readonly build: (capacity: number) => THREE.InstancedMesh,
    private readonly hidden: THREE.Matrix4,
    capacity: number,
  ) {
    this.capacity = capacity;
    this.mesh = this.newMesh(this.capacity);
    scene.add(this.mesh);
  }

  private newMesh(capacity: number): THREE.InstancedMesh {
    const mesh = this.build(capacity);
    mesh.count = 0;
    mesh.visible = false; // empty until finalize() says otherwise
    return holdStill(mesh);
  }

  allocate(): number {
    const recycled = this.freeSlots.pop();
    if (recycled !== undefined) return recycled;
    if (this.used >= this.capacity) this.grow();
    return this.used++;
  }

  /** Parks a slot out of sight at the hidden matrix, still counted as live. */
  hide(slot: number): void {
    this.mesh.setMatrixAt(slot, this.hidden);
    this.mesh.instanceMatrix.needsUpdate = true;
  }

  free(slot: number): void {
    this.hide(slot);
    this.freeSlots.push(slot);
  }

  /** Slots in use, freed ones excluded. */
  liveSlots(): number {
    return this.used - this.freeSlots.length;
  }

  usedSlots(): number {
    return this.used;
  }

  /** Flushes the buffers after a batch of writes; a mesh with no live slot is not drawn. */
  finalize(): void {
    this.mesh.count = this.used;
    // An instanced mesh with zero instances is still submitted, and the
    // backend warns about the empty draw.
    this.mesh.visible = this.liveSlots() > 0;
    this.mesh.instanceMatrix.needsUpdate = true;
    if (this.mesh.instanceColor) this.mesh.instanceColor.needsUpdate = true;
    // three only recomputes the cull sphere while it is null: without this,
    // instances added after the first cull pass stay culled.
    this.mesh.boundingSphere = null;
  }

  private grow(): void {
    const previous = this.mesh;
    const newCapacity = this.capacity * 2;
    const next = this.newMesh(newCapacity);

    const m = new THREE.Matrix4();
    const c = new THREE.Color();
    for (let i = 0; i < this.used; i++) {
      previous.getMatrixAt(i, m);
      next.setMatrixAt(i, m);
      if (previous.instanceColor && next.instanceColor) {
        previous.getColorAt(i, c);
        next.setColorAt(i, c);
      }
    }
    next.count = this.used;
    next.instanceMatrix.needsUpdate = true;
    if (next.instanceColor) next.instanceColor.needsUpdate = true;

    this.scene.remove(previous);
    previous.dispose();
    this.scene.add(next);
    this.mesh = next;
    this.capacity = newCapacity;
  }

  /** Takes the mesh out of the scene. */
  dispose(): void {
    this.scene.remove(this.mesh);
    this.mesh.dispose();
  }
}

/** One occupied map cell: its own mesh, and the centre its freed slots hide at. */
interface Cell {
  readonly slots: InstanceSlots;
  dirty: boolean;
}

/** A place in a cell's mesh. It stays valid when the cell's mesh grows. */
export interface CellSlot {
  readonly cell: Cell;
  readonly slot: number;
}

/**
 * One InstancedMesh of a kind for each map cell that holds an instance, so
 * three's frustum test (and the sun's shadow camera) skips the cells out of
 * view instead of drawing a layer that spans the map.
 */
export class CellInstancePool {
  private readonly cells = new Map<number, Cell>();

  constructor(
    private readonly scene: THREE.Scene,
    private readonly build: (capacity: number) => THREE.InstancedMesh,
    private readonly initialCapacity = CELL_MESH_FLOOR,
  ) {}

  /** Takes a slot in the cell holding tile (tileX, tileZ). */
  take(tileX: number, tileZ: number): CellSlot {
    const cell = this.cellAt(Math.floor(tileX / CELL_TILES), Math.floor(tileZ / CELL_TILES));
    cell.dirty = true;
    return { cell, slot: cell.slots.allocate() };
  }

  /** Releases a slot: it is parked at its cell's centre, where it does not widen the cell's bounds. */
  free(s: CellSlot): void {
    s.cell.slots.free(s.slot);
    s.cell.dirty = true;
  }

  /** Hides a slot that stays in use (an empty stall) at its cell's centre. */
  hide(s: CellSlot): void {
    s.cell.slots.hide(s.slot);
    s.cell.dirty = true;
  }

  setMatrix(s: CellSlot, matrix: THREE.Matrix4): void {
    s.cell.slots.mesh.setMatrixAt(s.slot, matrix);
    s.cell.dirty = true;
  }

  getMatrix(s: CellSlot, out: THREE.Matrix4): void {
    s.cell.slots.mesh.getMatrixAt(s.slot, out);
  }

  setColor(s: CellSlot, color: THREE.Color): void {
    s.cell.slots.mesh.setColorAt(s.slot, color);
    s.cell.dirty = true;
  }

  getColor(s: CellSlot, out: THREE.Color): void {
    s.cell.slots.mesh.getColorAt(s.slot, out);
  }

  /** Flushes every cell written since the last call. */
  finalize(): void {
    for (const cell of this.cells.values()) {
      if (!cell.dirty) continue;
      cell.slots.finalize();
      cell.dirty = false;
    }
  }

  /** Instances in use across the cells, freed slots excluded. */
  liveCount(): number {
    let total = 0;
    for (const cell of this.cells.values()) total += cell.slots.liveSlots();
    return total;
  }

  /** The meshes of the cells that hold an instance. */
  meshes(): THREE.InstancedMesh[] {
    const out: THREE.InstancedMesh[] = [];
    for (const cell of this.cells.values())
      if (cell.slots.liveSlots() > 0) out.push(cell.slots.mesh);
    return out;
  }

  /** Removes every cell's mesh from the scene. */
  clear(): void {
    for (const cell of this.cells.values()) cell.slots.dispose();
    this.cells.clear();
  }

  private cellAt(cx: number, cz: number): Cell {
    const key = cz * 65536 + cx;
    let cell = this.cells.get(key);
    if (!cell) {
      const centre = new THREE.Matrix4()
        .makeTranslation((cx + 0.5) * CELL_METERS, 0, (cz + 0.5) * CELL_METERS)
        .scale(new THREE.Vector3(0, 0, 0));
      cell = {
        slots: new InstanceSlots(this.scene, this.build, centre, this.initialCapacity),
        dirty: false,
      };
      this.cells.set(key, cell);
    }
    return cell;
  }
}
