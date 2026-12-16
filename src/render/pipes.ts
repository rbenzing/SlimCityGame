/**
 * The water system as the underground shows it: every carrier of water,
 * drawn as the pipe it is, on the ground under the glass surface.
 *
 * A pipe is buried, so nothing on the surface ever shows it. Underground,
 * each carrier is a strip through its tile's centre, joined to the orthogonal
 * neighbours that carry water, split lengthwise into a run for the water
 * going out and a run beside it for the sewage coming back: one pipe, both
 * flows. The water run is blue where the water reaches the tile and grey
 * where it does not; the sewer run brown where a drain reaches it and grey
 * where none does, so a break in the network reads as a run going grey.
 *
 * The town's own mains, under every street that carries water, are drawn
 * muted; the pipes the player laid are drawn bright, since they are the part
 * the player is responsible for. A served building hangs off the system by a
 * short lead from its street, and each water building shows a riser, the
 * point where the buried system comes up into it.
 *
 * The strips conform to the terrain the way the zone grid's lines do and sit
 * under the road plates, so at the surface a street covers its main, and
 * underground, with the plates gone to glass, the main shows through.
 * Visible only while the city is underground; `setVisible` is the only thing
 * that changes that.
 */
import * as THREE from 'three';
import type { TilePoint } from '../shared/types';
import { TILE_METERS } from '../shared/constants';
import { MAIN_PAIR_OFFSET_M, NARROW_MAIN_LINES, type MainLine } from '../shared/mainlines';
import type { MPoint } from '../shared/roadgeom';
import { offsetPolyline, type MainRun } from '../world/mains';
import {
  PIPE_STRIP_WIDTH_M,
  branchArms,
  carrierStrips,
  type ArmLines,
  linkLines,
  sameLines,
  type Deep,
  type Joins,
  type Strip,
} from './pipestrips';
import {
  UNDERGROUND_DRY_HEX,
  UNDERGROUND_SEWER_HEX,
  UNDERGROUND_WATER_HEX,
} from '../shared/lenses';

/** Under the road plates (0.15), the brown a hair over the blue so their crossings never fight. */
const WATER_Y_OFFSET = 0.05;
const SEWER_Y_OFFSET = 0.06;
/** Each flow's strip, and how far either side of the tile's centre line it runs. */
export { PIPE_STRIP_WIDTH_M };
export const PIPE_STRIP_OFFSET_M = MAIN_PAIR_OFFSET_M;
/** How far a building's lead runs into its lot past the road tile's edge. */
export const LEAD_INTO_LOT_M = 2;
const PIPE_OPACITY = 0.85;
/** A main is the town's, not the player's: drawn at a share of the pipe's opacity. */
export const MAIN_OPACITY_SHARE = 0.6;
/** The riser: a short square stub where the system comes up into a water building. */
export const RISER_SIDE_M = 3;
export const RISER_HEIGHT_M = 2.5;

/** The lens's water accent, a drain-brown beside it, and the grey of a run nothing reaches. */
const WATER_RGB = UNDERGROUND_WATER_HEX;
const SEWER_RGB = UNDERGROUND_SEWER_HEX;
const DRY_RGB = UNDERGROUND_DRY_HEX;

type HeightSampler = (x: number, z: number) => number;

const ORTHOGONAL: ReadonlyArray<readonly [number, number]> = [
  [1, 0],
  [-1, 0],
  [0, 1],
  [0, -1],
];

/** A building's connection to the system: from the road tile, one step into the lot. */
export interface PipeLead {
  /** The road tile the lead leaves from. */
  x: number;
  z: number;
  /** The step from the road tile into the lot: one of the four directions. */
  dx: number;
  dz: number;
  /** How far past the road tile's edge the lead runs: to the building's wall where that is known, else `LEAD_INTO_LOT_M`. */
  intoLotM?: number;
  /** Where on the main of a road off the grid the lead leaves from, world metres; a grid street's lead leaves its tile's centre. */
  from?: MPoint;
  /** How far toward the lot, from the tile's centre, a grid street's lead leaves: the nearer side's pair of a wide road. */
  startM?: number;
}

/** A street tile on the grid whose main carries water, and where its lines lie across it. */
export interface MainTile extends TilePoint {
  /** The lines of the tile's road; the pair down the middle where none are given. */
  lines?: readonly MainLine[];
  /** The step to the other half of the corridor the tile is half of: the halves' mains do not join across their shared edge. */
  partner?: { dx: number; dz: number };
}

/** A carrier tile as the renderer works with it: its lines, and which arms end on a road crossing them. */
interface CarrierTile {
  x: number;
  z: number;
  lines: readonly MainLine[];
  main: boolean;
  partner?: { dx: number; dz: number };
  branch?: Joins;
}

const tileKeyOf = (x: number, z: number): number => z * 65536 + x;

/** A riser's run out to a carrier beyond its building's edge. */
export interface PipeConnection {
  run: readonly TilePoint[];
  /** The step from the run's last tile out to the carrier. */
  dx: number;
  dz: number;
}

/** What the renderer reads of the system; everything else is derived here. */
export interface PipeSystemView {
  /** The tiles the player laid pipe on. */
  pipes: readonly TilePoint[];
  /** The street tiles on the grid whose main carries water, each with the lines its road carries. */
  mains: readonly MainTile[];
  /** The mains under the roads off the grid, each along the road's own line. */
  freeMains: readonly MainRun[];
  /** Whether a road off the grid carries a main on the tile: an arm reaching it runs on to the tile's middle. */
  onFreeRoad(x: number, z: number): boolean;
  /** The leads from the mains and pipes into the buildings they serve. */
  leads: readonly PipeLead[];
  /** The risers of the water buildings, at a tile each. */
  risers: readonly TilePoint[];
  /**
   * From each riser out through its building's footprint to an edge tile a
   * pipe or a main lies beyond: a run of tiles, the riser's first, the edge
   * tile last, and the step from that tile out to the carrier, which draws
   * its own arm in.
   */
  connections: readonly PipeConnection[];
  /** Whether the tile carries water at all: a pipe, a main, or a building it feeds. */
  carriesWater(x: number, z: number): boolean;
  /** Whether the water reaches the tile, and whether a drain does. */
  wet(x: number, z: number): boolean;
  drained(x: number, z: number): boolean;
}

/**
 * Two triangles over the quad (x0,z0)-(x1,z1), each corner sampled through
 * `heightAt` + yOffset, split on the terrain's own diagonal (see zonegrid.ts),
 * in one flat colour.
 */
function pushConformingQuad(
  positions: number[],
  colors: number[],
  heightAt: HeightSampler,
  x0: number,
  z0: number,
  x1: number,
  z1: number,
  yOffset: number,
  rgb: readonly [number, number, number],
): void {
  const y00 = heightAt(x0, z0) + yOffset;
  const y10 = heightAt(x1, z0) + yOffset;
  const y11 = heightAt(x1, z1) + yOffset;
  const y01 = heightAt(x0, z1) + yOffset;
  positions.push(x0, y00, z0, x0, y01, z1, x1, y10, z0);
  positions.push(x0, y01, z1, x1, y11, z1, x1, y10, z0);
  for (let i = 0; i < 6; i++) colors.push(rgb[0], rgb[1], rgb[2]);
}

/**
 * Two triangles over the four corners of a ribbon's stretch — the two on one
 * edge, then the two on the other, each pair the same distance along — each
 * corner sampled through `heightAt` + yOffset, in one flat colour.
 */
function pushConformingRibbon(
  positions: number[],
  colors: number[],
  heightAt: HeightSampler,
  [a, b, c, d]: readonly [MPoint, MPoint, MPoint, MPoint],
  yOffset: number,
  rgb: readonly [number, number, number],
): void {
  const at = (p: MPoint): [number, number, number] => [p.x, heightAt(p.x, p.z) + yOffset, p.z];
  positions.push(...at(a), ...at(b), ...at(c), ...at(b), ...at(d), ...at(c));
  for (let i = 0; i < 6; i++) colors.push(rgb[0], rgb[1], rgb[2]);
}

function rgbOf(hex: number): readonly [number, number, number] {
  const c = new THREE.Color(hex);
  return [c.r, c.g, c.b];
}

const WATER = rgbOf(WATER_RGB);
const SEWER = rgbOf(SEWER_RGB);
const DRY = rgbOf(DRY_RGB);

/**
 * The strips a laid pipe tile draws, in tile-local metres: a hub at the centre
 * and an arm out to each edge whose neighbour carries water. Each strip is
 * given as (x0, z0, x1, z1) for the blue run; the brown run is the same
 * rectangle shifted to the other side of the centre line. Pure and exported
 * for tests.
 */
export function pipeStrips(joins: Joins, deep: Deep = {}): Strip[] {
  return carrierStrips(joins, NARROW_MAIN_LINES, deep)
    .filter((s) => s.flow === 'water')
    .map((s) => s.strip);
}

/**
 * The strip a lead draws, in metres local to its road tile: from the tile's
 * centre out past the edge the lot lies beyond, `intoLotM` into it.
 * Pure and exported for tests.
 */
export function leadStrip(
  dx: number,
  dz: number,
  intoLotM = LEAD_INTO_LOT_M,
  startM = 0,
): readonly [number, number, number, number] {
  const mid = TILE_METERS / 2;
  const half = PIPE_STRIP_WIDTH_M / 2;
  const off = PIPE_STRIP_OFFSET_M;
  const reach = TILE_METERS + intoLotM;
  const start = mid + startM;
  if (dx === 1) return [start, mid - off - half, reach, mid - off + half];
  if (dx === -1) return [TILE_METERS - reach, mid - off - half, start, mid - off + half];
  if (dz === 1) return [mid - off - half, start, mid - off + half, reach];
  return [mid - off - half, TILE_METERS - reach, mid - off + half, start];
}

/**
 * The strip a lead draws from a point `from` on a main off the grid, in world
 * metres: out past the edge of road tile (x, z) the lot lies beyond, `intoLotM`
 * into it, the blue run beside the line through `from` as a lead on a grid
 * street lies beside its tile's centre. Pure and exported for tests.
 */
export function leadStripFrom(
  from: MPoint,
  x: number,
  z: number,
  dx: number,
  dz: number,
  intoLotM = LEAD_INTO_LOT_M,
): readonly [number, number, number, number] {
  const half = PIPE_STRIP_WIDTH_M / 2;
  const off = PIPE_STRIP_OFFSET_M;
  const span = (a: number, b: number): [number, number] => [Math.min(a, b), Math.max(a, b)];
  if (dx !== 0) {
    const edge = dx > 0 ? (x + 1) * TILE_METERS + intoLotM : x * TILE_METERS - intoLotM;
    const [x0, x1] = span(from.x, edge);
    return [x0, from.z - off - half, x1, from.z - off + half];
  }
  const edge = dz > 0 ? (z + 1) * TILE_METERS + intoLotM : z * TILE_METERS - intoLotM;
  const [z0, z1] = span(from.z, edge);
  return [from.x - off - half, z0, from.x - off + half, z1];
}

/** One of the four meshes: the two flows of the pipes, and the two of the mains. */
interface FlowMesh {
  mesh: THREE.Mesh;
  positions: number[];
  colors: number[];
}

export class PipeOverlayRenderer {
  private readonly pipeWater: FlowMesh;
  private readonly pipeSewer: FlowMesh;
  private readonly mainWater: FlowMesh;
  private readonly mainSewer: FlowMesh;
  private risers: THREE.InstancedMesh;
  private readonly heightAt: HeightSampler;
  private visible = false;

  constructor(scene: THREE.Scene, heightAt: HeightSampler) {
    this.heightAt = heightAt;
    const flow = (opacity: number): FlowMesh => {
      const mesh = new THREE.Mesh(
        new THREE.BufferGeometry(),
        new THREE.MeshBasicMaterial({
          vertexColors: true,
          transparent: true,
          opacity,
          depthWrite: false,
          side: THREE.DoubleSide,
        }),
      );
      mesh.visible = false;
      mesh.renderOrder = 2;
      mesh.userData['underground'] = 'keep';
      scene.add(mesh);
      return { mesh, positions: [], colors: [] };
    };
    this.pipeWater = flow(PIPE_OPACITY);
    this.pipeSewer = flow(PIPE_OPACITY);
    this.mainWater = flow(PIPE_OPACITY * MAIN_OPACITY_SHARE);
    this.mainSewer = flow(PIPE_OPACITY * MAIN_OPACITY_SHARE);
    this.risers = new THREE.InstancedMesh(
      new THREE.BoxGeometry(RISER_SIDE_M, RISER_HEIGHT_M, RISER_SIDE_M),
      new THREE.MeshBasicMaterial({ color: WATER_RGB, transparent: true, opacity: PIPE_OPACITY }),
      1,
    );
    this.risers.count = 0;
    this.risers.visible = false;
    this.risers.renderOrder = 2;
    this.risers.userData['underground'] = 'keep';
    scene.add(this.risers);
  }

  /** Rebuilds every strip and riser from what the system view says. */
  rebuild(view: PipeSystemView): void {
    for (const f of [this.pipeWater, this.pipeSewer, this.mainWater, this.mainSewer]) {
      f.positions = [];
      f.colors = [];
    }
    const tiles = new Map<number, CarrierTile>();
    for (const t of view.pipes) {
      tiles.set(tileKeyOf(t.x, t.z), { x: t.x, z: t.z, lines: NARROW_MAIN_LINES, main: false });
    }
    for (const t of view.mains) {
      tiles.set(tileKeyOf(t.x, t.z), {
        x: t.x,
        z: t.z,
        lines: t.lines ?? NARROW_MAIN_LINES,
        main: true,
        partner: t.partner,
      });
    }
    for (const t of tiles.values()) {
      if (t.main) this.pushCarrier(view, t, tiles, this.mainWater, this.mainSewer);
      else this.pushCarrier(view, t, tiles, this.pipeWater, this.pipeSewer);
    }
    this.pushLinks(view, tiles);
    for (const run of view.freeMains) this.pushFreeMain(view, run);
    for (const lead of view.leads) this.pushLead(view, lead);
    for (const run of view.connections) this.pushConnection(view, run);
    for (const f of [this.pipeWater, this.pipeSewer, this.mainWater, this.mainSewer]) {
      this.replace(f);
    }
    this.placeRisers(view.risers);
  }

  /** The only thing that shows or hides the overlay, so a rebuild never undoes it. */
  setVisible(visible: boolean): void {
    this.visible = visible;
    for (const f of [this.pipeWater, this.pipeSewer, this.mainWater, this.mainSewer]) {
      f.mesh.visible = visible;
    }
    this.risers.visible = visible;
  }

  isVisible(): boolean {
    return this.visible;
  }

  /** Triangles drawn for each flow, pipes and mains apart — for tests and read-backs. */
  triangleCount(): { water: number; sewer: number; mainWater: number; mainSewer: number } {
    const count = (f: FlowMesh): number =>
      (f.mesh.geometry.getAttribute('position')?.count ?? 0) / 3;
    return {
      water: count(this.pipeWater),
      sewer: count(this.pipeSewer),
      mainWater: count(this.mainWater),
      mainSewer: count(this.mainSewer),
    };
  }

  /** How many risers stand — for tests and read-backs. */
  riserCount(): number {
    return this.risers.count;
  }

  /** The colour of the water run's first vertex over tile (x, z), or null when none is drawn. */
  waterColorAt(x: number, z: number): [number, number, number] | null {
    for (const f of [this.pipeWater, this.mainWater]) {
      const pos = f.mesh.geometry.getAttribute('position');
      const col = f.mesh.geometry.getAttribute('color');
      if (!pos || !col) continue;
      // An arm ends exactly on the tile line; nudged back, it counts for its own tile.
      const tileOf = (m: number): number => Math.floor((m - 0.5) / TILE_METERS);
      for (let i = 0; i < pos.count; i++) {
        if (tileOf(pos.getX(i)) === x && tileOf(pos.getZ(i)) === z) {
          return [col.getX(i), col.getY(i), col.getZ(i)];
        }
      }
    }
    return null;
  }

  dispose(): void {
    for (const f of [this.pipeWater, this.pipeSewer, this.mainWater, this.mainSewer]) {
      f.mesh.geometry.dispose();
      (f.mesh.material as THREE.Material).dispose();
      f.mesh.parent?.remove(f.mesh);
    }
    this.risers.geometry.dispose();
    (this.risers.material as THREE.Material).dispose();
    this.risers.parent?.remove(this.risers);
  }

  private pushCarrier(
    view: PipeSystemView,
    tile: CarrierTile,
    tiles: ReadonlyMap<number, CarrierTile>,
    water: FlowMesh,
    sewer: FlowMesh,
  ): void {
    const { x, z, lines, partner } = tile;
    const [east, west, south, north] = ORTHOGONAL.map(
      ([dx, dz]) => !(partner?.dx === dx && partner.dz === dz) && view.carriesWater(x + dx, z + dz),
    ) as [boolean, boolean, boolean, boolean];
    const joins = { east, west, south, north };
    // What carrier lies beyond each arm, and so which lines a branch arm is drawn at.
    const armLines: ArmLines = {};
    ORTHOGONAL.forEach(([dx, dz], i) => {
      const beyond = tiles.get(tileKeyOf(x + dx, z + dz));
      if (beyond) armLines[(['east', 'west', 'south', 'north'] as const)[i]!] = beyond.lines;
    });
    tile.branch = branchArms(joins, lines, armLines);
    const waterRgb = view.wet(x, z) ? WATER : DRY;
    const sewerRgb = view.drained(x, z) ? SEWER : DRY;
    const deep = {
      east: east && view.onFreeRoad(x + 1, z),
      west: west && view.onFreeRoad(x - 1, z),
      south: south && view.onFreeRoad(x, z + 1),
      north: north && view.onFreeRoad(x, z - 1),
    };
    for (const { flow, strip } of carrierStrips(joins, lines, deep, armLines)) {
      const isWater = flow === 'water';
      this.pushStrip(
        x,
        z,
        strip,
        isWater ? water : sewer,
        isWater ? waterRgb : sewerRgb,
        isWater ? WATER_Y_OFFSET : SEWER_Y_OFFSET,
      );
    }
  }

  /**
   * Where two neighbouring tiles carry lines that do not meet at their shared
   * edge — a narrow street beside a wide one, a laid pipe beside a wide main —
   * a short strip across the edge steps each line over to the one it joins.
   */
  private pushLinks(view: PipeSystemView, linesAt: ReadonlyMap<number, CarrierTile>): void {
    const mid = TILE_METERS / 2;
    const half = PIPE_STRIP_WIDTH_M / 2;
    for (const a of linesAt.values()) {
      for (const [dx, dz] of [
        [1, 0],
        [0, 1],
      ] as const) {
        const b = linesAt.get(tileKeyOf(a.x + dx, a.z + dz));
        if (!b || sameLines(a.lines, b.lines)) continue;
        // The two halves of a corridor are not joined across the edge they share.
        if (a.partner?.dx === dx && a.partner.dz === dz) continue;
        // A branch arm is already drawn at the lines of the carrier beyond it.
        if ((dx === 1 ? a.branch?.east : a.branch?.south) === true) continue;
        if ((dx === 1 ? b.branch?.west : b.branch?.north) === true) continue;
        const mains = a.main && b.main;
        const waterRgb = view.wet(a.x, a.z) ? WATER : DRY;
        const sewerRgb = view.drained(a.x, a.z) ? SEWER : DRY;
        for (const { flow, from, to } of linkLines(a.lines, b.lines)) {
          if (from === to) continue;
          const lo = Math.min(from, to);
          const hi = Math.max(from, to);
          // The strip lies along the edge, across the run, from one line's offset to the other's.
          const strip: Strip =
            dx === 1
              ? [TILE_METERS - half, mid + lo - half, TILE_METERS + half, mid + hi + half]
              : [mid + lo - half, TILE_METERS - half, mid + hi + half, TILE_METERS + half];
          const water = flow === 'water';
          this.pushStrip(
            a.x,
            a.z,
            strip,
            water
              ? mains
                ? this.mainWater
                : this.pipeWater
              : mains
                ? this.mainSewer
                : this.pipeSewer,
            water ? waterRgb : sewerRgb,
            water ? WATER_Y_OFFSET : SEWER_Y_OFFSET,
          );
        }
      }
    }
  }

  /** One strip, tile-local, as a conforming quad of the mesh in the colour. */
  private pushStrip(
    x: number,
    z: number,
    [x0, z0, x1, z1]: Strip,
    mesh: FlowMesh,
    rgb: readonly [number, number, number],
    yOffset: number,
  ): void {
    const baseX = x * TILE_METERS;
    const baseZ = z * TILE_METERS;
    pushConformingQuad(
      mesh.positions,
      mesh.colors,
      this.heightAt,
      baseX + x0,
      baseZ + z0,
      baseX + x1,
      baseZ + z1,
      yOffset,
      rgb,
    );
  }

  /**
   * The mains under the roads off the grid: each line a ribbon along the
   * road's own course, coloured by whether water, or a drain, reaches the tile
   * under each stretch of it.
   */
  private pushFreeMain(view: PipeSystemView, run: MainRun): void {
    const half = PIPE_STRIP_WIDTH_M / 2;
    const left = offsetPolyline(run.points, half);
    const right = offsetPolyline(run.points, -half);
    const water = run.flow === 'water';
    const mesh = water ? this.mainWater : this.mainSewer;
    for (let i = 0; i + 1 < run.points.length; i++) {
      const a = run.points[i]!;
      const b = run.points[i + 1]!;
      const tx = Math.floor((a.x + b.x) / 2 / TILE_METERS);
      const tz = Math.floor((a.z + b.z) / 2 / TILE_METERS);
      const reached = water ? view.wet(tx, tz) : view.drained(tx, tz);
      const rgb = reached ? (water ? WATER : SEWER) : DRY;
      pushConformingRibbon(
        mesh.positions,
        mesh.colors,
        this.heightAt,
        [right[i]!, left[i]!, right[i + 1]!, left[i + 1]!],
        water ? WATER_Y_OFFSET : SEWER_Y_OFFSET,
        rgb,
      );
    }
  }

  /**
   * A connection runs tile to tile from the riser and, at its last tile, on
   * out to the edge the carrier beyond it joins across; it is coloured by
   * what reaches the riser.
   */
  private pushConnection(view: PipeSystemView, { run, dx, dz }: PipeConnection): void {
    const riser = run[0];
    if (!riser) return;
    const waterRgb = view.wet(riser.x, riser.z) ? WATER : DRY;
    const sewerRgb = view.drained(riser.x, riser.z) ? SEWER : DRY;
    run.forEach((tile, i) => {
      const prev = run[i - 1];
      // Past the last tile the run steps out to the carrier.
      const next = run[i + 1] ?? { x: tile.x + dx, z: tile.z + dz };
      const toward = (t: TilePoint | undefined, sx: number, sz: number): boolean =>
        t !== undefined && t.x - tile.x === sx && t.z - tile.z === sz;
      const joins = {
        east: toward(prev, 1, 0) || toward(next, 1, 0),
        west: toward(prev, -1, 0) || toward(next, -1, 0),
        south: toward(prev, 0, 1) || toward(next, 0, 1),
        north: toward(prev, 0, -1) || toward(next, 0, -1),
      };
      for (const strip of pipeStrips(joins)) {
        this.pushFlows(tile.x, tile.z, strip, this.pipeWater, waterRgb, this.pipeSewer, sewerRgb);
      }
    });
  }

  private pushLead(view: PipeSystemView, lead: PipeLead): void {
    const lotX = lead.x + lead.dx;
    const lotZ = lead.z + lead.dz;
    const waterRgb = view.wet(lotX, lotZ) ? WATER : DRY;
    const sewerRgb = view.drained(lotX, lotZ) ? SEWER : DRY;
    // A lead off a road off the grid is laid in world metres from the point of its main.
    const strip = lead.from
      ? leadStripFrom(lead.from, lead.x, lead.z, lead.dx, lead.dz, lead.intoLotM)
      : leadStrip(lead.dx, lead.dz, lead.intoLotM, lead.startM);
    this.pushFlows(
      lead.from ? 0 : lead.x,
      lead.from ? 0 : lead.z,
      strip,
      this.pipeWater,
      waterRgb,
      this.pipeSewer,
      sewerRgb,
    );
  }

  /** The blue run, and the brown run mirrored across the centre line: an X strip moves in Z, a Z strip in X. */
  private pushFlows(
    x: number,
    z: number,
    [x0, z0, x1, z1]: readonly [number, number, number, number],
    water: FlowMesh,
    waterRgb: readonly [number, number, number],
    sewer: FlowMesh,
    sewerRgb: readonly [number, number, number],
  ): void {
    const baseX = x * TILE_METERS;
    const baseZ = z * TILE_METERS;
    pushConformingQuad(
      water.positions,
      water.colors,
      this.heightAt,
      baseX + x0,
      baseZ + z0,
      baseX + x1,
      baseZ + z1,
      WATER_Y_OFFSET,
      waterRgb,
    );
    const alongX = x1 - x0 > z1 - z0;
    const shift = 2 * PIPE_STRIP_OFFSET_M;
    pushConformingQuad(
      sewer.positions,
      sewer.colors,
      this.heightAt,
      baseX + x0 + (alongX ? 0 : shift),
      baseZ + z0 + (alongX ? shift : 0),
      baseX + x1 + (alongX ? 0 : shift),
      baseZ + z1 + (alongX ? shift : 0),
      SEWER_Y_OFFSET,
      sewerRgb,
    );
  }

  private placeRisers(tiles: readonly TilePoint[]): void {
    if (tiles.length > this.risers.instanceMatrix.count) {
      // Grow by doubling, as every instanced pool does.
      let capacity = Math.max(1, this.risers.instanceMatrix.count);
      while (capacity < tiles.length) capacity *= 2;
      const grown = new THREE.InstancedMesh(this.risers.geometry, this.risers.material, capacity);
      grown.renderOrder = this.risers.renderOrder;
      grown.userData['underground'] = 'keep';
      grown.visible = this.visible;
      this.risers.parent?.add(grown);
      this.risers.parent?.remove(this.risers);
      this.risers.dispose();
      this.risers = grown;
    }
    const m = new THREE.Matrix4();
    tiles.forEach(({ x, z }, i) => {
      const cx = (x + 0.5) * TILE_METERS;
      const cz = (z + 0.5) * TILE_METERS;
      m.makeTranslation(cx, this.heightAt(cx, cz) + RISER_HEIGHT_M / 2, cz);
      this.risers.setMatrixAt(i, m);
    });
    this.risers.count = tiles.length;
    this.risers.instanceMatrix.needsUpdate = true;
  }

  private replace(f: FlowMesh): void {
    f.mesh.geometry.dispose();
    const geometry = new THREE.BufferGeometry();
    geometry.setAttribute('position', new THREE.Float32BufferAttribute(f.positions, 3));
    geometry.setAttribute('color', new THREE.Float32BufferAttribute(f.colors, 3));
    geometry.computeBoundingSphere();
    f.mesh.geometry = geometry;
    f.mesh.visible = this.visible;
  }
}
