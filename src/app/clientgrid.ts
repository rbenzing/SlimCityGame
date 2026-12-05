/**
 * Render-thread grid mirror. The worker owns the authoritative GridState;
 * this accumulates its snapshot deltas (RoadTileDelta / ZonePatch /
 * BuildingDelta) over the static map layers so render-side systems that need
 * whole-grid reads — ZoneGridRenderer.rebuild (zonable-cell grid),
 * LampRenderer.rebuild (accumulated road tiles), and the plop tool's
 * "Overlapping items" cursor-chip check — never have to round-trip the
 * worker. Structurally satisfies render/zonegrid.ts's ZoneGridSource
 * ({size, roadTier, water, zone, buildingId, height, roads, roadFootprint}),
 * so the zoning grid reads the same frontage zone painting does.
 */
import { SEA_LEVEL, TILE_METERS, worldToTile } from '../shared/constants';
import { footprintForRotation } from '../shared/footprint';
import { buildingCorners, claimedTiles, type WorldPoint } from '../shared/lotframe';
import { regradeSoil, soilGrades } from '../shared/soil';
import {
  corridorHalfOf,
  flowDirection,
  isRailTier,
  PowerLineKind,
  RoadFlow,
  RoadTier,
} from '../shared/types';
import { approachZoneTiles, armSlot } from '../shared/approach';
import {
  approachAhead,
  auxiliaryLaneAt,
  drawnCrossSection,
  narrowingAhead,
  SECTION_REACH_TILES,
  sharedTurnLaneAt,
} from '../shared/approachzone';
import type { ApproachAhead, ApproachSurroundings } from '../shared/approachzone';
import {
  corridorHalfProfile,
  worldOrderedProfile,
  FIRST_CUSTOM_PROFILE_ID,
  isPresetProfileId,
  isTramTile,
  presetProfileForTier,
  profilesEqual,
} from '../shared/roadprofile';
import { runsAlongZ, type BridgeDeckTile } from '../render/bridges';
import type { PlacedWall } from '../render/soundwalls';
import { soundWallsAt, type SoundWallReader } from '../shared/soundwallsites';
import { PLACEMENT_NEEDS, PLACEMENT_REFUSALS } from '../shared/placement';
import {
  footprintBlocker,
  frontingTurns,
  frontTouchesStreet,
  touchesStreet,
  type FrontingTurn,
} from '../world/grid';
import { deriveRoadFootprint } from '../world/freeroads';
import { gridFootprintOverlapsFramed, kerbFrameAt, type KerbFrameResult } from '../world/kerbframe';
import { platSourceOf, type KerbSource } from '../world/plat';
import { decodeRoadNetwork } from '../world/roadnet';
import { axisOfFlow } from '../shared/overpass';
import { blockTiles, roundaboutLegs } from '../shared/roundabout';
import { culDeSacMarkOf, culDeSacTiles } from '../shared/culdesac';
import { CENTRED_ROUNDABOUT_CODE, centredRingLegs, centredRingTiles } from '../shared/centredring';
import type { RingLampSite } from '../render/lamps';
import type {
  BuildingCatalogEntry,
  BuildingDelta,
  BuildingInstance,
  CulDeSacMark,
  JunctionControl,
  MapData,
  RoundaboutMark,
  OverRoadState,
  RoadNet,
  SimSnapshot,
  RoadProfile,
  RoadTileDelta,
  TilePoint,
  ZonePatch,
} from '../shared/types';

/** One junction as the sim reports it: who gives way, and whose choice that is. */
type JunctionSnapshot = NonNullable<SimSnapshot['junctions']>[number];

/** More changed tiles than this drop every kept section at once, as a loaded save's roads do. */
const DRAWN_DROP_TILES_MAX = 64;

function sameLaneTurns(
  a: readonly number[] | undefined,
  b: readonly number[] | undefined,
): boolean {
  if (a === b) return true;
  if (!a || !b || a.length !== b.length) return false;
  return a.every((v, i) => v === b[i]);
}

/**
 * How far from its centre a junction on the ground stays level toward a
 * climbing deck, metres: past the widest arm's mouth, which meets it level.
 */
const JUNCTION_LEVEL_M = 4;

/** The side of the coarse cells building rectangles are kept in, metres. */
const RECT_CELL_M = 100;

/** The keys of the coarse cells a circle of `radiusM` about (x, z) touches. */
function rectCellsOf(x: number, z: number, radiusM: number): number[] {
  const cells: number[] = [];
  const x0 = Math.floor((x - radiusM) / RECT_CELL_M);
  const x1 = Math.floor((x + radiusM) / RECT_CELL_M);
  const z0 = Math.floor((z - radiusM) / RECT_CELL_M);
  const z1 = Math.floor((z + radiusM) / RECT_CELL_M);
  for (let cz = z0; cz <= z1; cz++) {
    for (let cx = x0; cx <= x1; cx++) cells.push(cz * 4096 + cx);
  }
  return cells;
}

export class ClientGridMirror {
  readonly size: number;
  readonly height: Float32Array;
  readonly water: Uint8Array;
  readonly zone: Uint8Array;
  readonly roadTier: Uint8Array;
  readonly roadMask: Uint8Array;
  readonly roadElevation: Float32Array;
  /** The tier of the road passing over each crossing tile, 0 elsewhere (see GridState.overTier). */
  readonly overTier: Uint8Array;
  /** The road passing over each crossing tile, keyed by tile index; empty elsewhere. */
  private readonly overRoads = new Map<number, OverRoadState>();
  /** Profile id per road tile (see GridState.roadProfile); presets equal their tier. */
  readonly roadProfile: Uint16Array;
  /** Which way each road tile runs (see GridState.roadFlow); 0 when never recorded. */
  readonly roadFlow: Uint8Array;
  /**
   * Whether each tile has electricity (see GridState.power); 1 = supplied. The
   * render side needs it because a street with no supply carries no lit lamp —
   * so this is not only the coverage lens's data, it is what stands the poles.
   */
  readonly power: Uint8Array;
  /** Whether tile (x, z) has electricity; false off the map. */
  poweredAt(x: number, z: number): boolean {
    return this.inBounds(x, z) && this.power[this.idx(x, z)] === 1;
  }

  /** Where a power line stands (see GridState.powerLine); what stands the poles. */
  readonly powerLine: Uint8Array;
  /** Where a water pipe is laid (see GridState.waterPipe); what the pipe overlay draws. */
  readonly waterPipe: Uint8Array;
  /** How fouled each water tile is, 0..255 (see GridState.waterFoul); what tints the water surface. */
  readonly waterFoul: Uint8Array;
  readonly buildingId: Uint32Array;
  /** The worker's road network as last received; absent until the first snapshot. */
  roads?: RoadNet;
  /** The tiles its roads off the grid cover (see GridState.roadFootprint). */
  readonly roadFootprint: Uint8Array;
  /** The arms of each road held apart from the road beside it (see GridState.roadSeparate). */
  readonly roadSeparate: Uint8Array;
  /** Each tile's SoilGrade, graded here from the mirror's own heights exactly as the worker grades its own. */
  readonly soil: Uint8Array;
  /** The map seed the soil's stony patches are hashed from. */
  private readonly seed: number;

  /** building id ->the tile indices its footprint was stamped onto. */
  private readonly footprints = new Map<number, number[]>();
  /**
   * Each standing building's rectangle, kept until it changes so a cursor move
   * never rebuilds them: its corners, centre and the radius that holds them.
   */
  private readonly rects = new Map<
    number,
    { corners: WorldPoint[]; cx: number; cz: number; r: number; framed: boolean; cells: number[] }
  >();
  /** Building ids by the coarse cell their rectangle's circle touches, so a query reads a few of them. */
  private readonly rectCells = new Map<number, number[]>();
  /** The kerb source of the road network it was built for, so it is built once per road change. */
  private kerbCache: { net: RoadNet; kerbs: KerbSource } | null = null;
  /** The worker's table of player-composed profiles, by id. Presets are catalogue data. */
  private readonly customProfiles = new Map<number, RoadProfile>();
  /**
   * Tile index -> the junction there: who gives way, and whether that is the
   * player's choice or the warrant's. The sim works it out — the warrant reads
   * volumes the render thread never sees — and this is where the answer lands.
   */
  private junctionControls = new Map<number, JunctionSnapshot>();
  /** The junction tiles the last `applyJunctions` changed the control or turns of. */
  movedJunctions: readonly TilePoint[] = [];
  /** Tile index -> the compact roundabout it is a corner of, as the world last said. */
  private roundabouts = new Map<number, TilePoint>();
  /** Tile index -> the centred roundabout it is a tile of, by its north-west tile. */
  private centredRoundabouts = new Map<number, TilePoint>();
  private centredRoundaboutTiles: number[] = [];
  /** The centred roundabouts' code on their tiles, which is all the frontage rule reads of the control layer. */
  readonly junctionControl: Uint8Array;
  /** Tile index -> the cul-de-sac it is a corner of, as the world last said. */
  private culDeSacs = new Map<number, CulDeSacMark>();
  /**
   * The cross-section each tile is drawn with, by tile index: a walk of the road
   * round it, asked of the same tiles by many renderers. A road tile or a junction
   * control that moves drops the tiles within the walk's reach; the profile table,
   * a roundabout or a cul-de-sac that moves drops them all. Roads off the grid are
   * no input to it.
   */
  private readonly drawn = new Map<number, RoadProfile | null>();

  constructor(map: MapData, seed = 0) {
    this.size = map.size;
    this.seed = seed;
    const n = map.size * map.size;
    this.height = map.height.slice();
    this.water = map.water.slice();
    this.zone = new Uint8Array(n);
    this.roadTier = new Uint8Array(n);
    this.roadMask = new Uint8Array(n);
    this.junctionControl = new Uint8Array(n);
    this.roadElevation = new Float32Array(n);
    this.overTier = new Uint8Array(n);
    this.roadProfile = new Uint16Array(n);
    this.roadFlow = new Uint8Array(n);
    this.power = new Uint8Array(n);
    this.powerLine = new Uint8Array(n);
    this.waterPipe = new Uint8Array(n);
    this.waterFoul = new Uint8Array(n);
    this.buildingId = new Uint32Array(n);
    this.roadFootprint = new Uint8Array(n);
    this.roadSeparate = new Uint8Array(n);
    this.soil = soilGrades(this, seed);
  }

  /**
   * Replaces the mirror's road network with the worker's, and derives the
   * footprint of its roads off the grid from it, as the worker does. The
   * profile table must have landed first, since the footprint's width is read
   * from it.
   */
  applyRoadNetwork(bytes: Uint8Array): void {
    this.roads = decodeRoadNetwork(bytes);
    deriveRoadFootprint(this, this.roads, (id) => this.profileById(id));
  }

  /** Folds the worker's power-line rectangles in, same shape as the zone patches. */
  applyPowerLinePatches(patches: readonly ZonePatch[]): void {
    for (const patch of patches) {
      for (let dz = 0; dz < patch.h; dz++) {
        for (let dx = 0; dx < patch.w; dx++) {
          const x = patch.x + dx;
          const z = patch.z + dz;
          if (!this.inBounds(x, z)) continue;
          this.powerLine[this.idx(x, z)] = patch.data[dz * patch.w + dx] ?? 0;
        }
      }
    }
  }

  /** Whether a power line stands at (x, z); false off the map. */
  powerLineAt(x: number, z: number): boolean {
    return this.inBounds(x, z) && this.powerLine[this.idx(x, z)] !== 0;
  }

  /** Whether a buried cable lies at (x, z); false off the map. */
  cableAt(x: number, z: number): boolean {
    return this.inBounds(x, z) && this.powerLine[this.idx(x, z)] === PowerLineKind.Cable;
  }

  /** Every tile carrying a line on poles, row-major — what the renderer stands poles on. */
  powerLineTiles(): TilePoint[] {
    return this.tilesWhere(this.powerLine, (kind) => kind !== PowerLineKind.Cable);
  }

  /** Every tile carrying a buried cable, row-major — what the underground view draws. */
  cableTiles(): TilePoint[] {
    return this.tilesWhere(this.powerLine, (kind) => kind === PowerLineKind.Cable);
  }

  /** Folds the worker's pipe rectangles in, the shape every painted layer travels in. */
  applyWaterPipePatches(patches: readonly ZonePatch[]): void {
    this.applyLayerPatches(this.waterPipe, patches);
  }

  /** Folds the worker's fouling rectangles in: how fouled each water tile is now. */
  applyWaterFoulPatches(patches: readonly ZonePatch[]): void {
    this.applyLayerPatches(this.waterFoul, patches);
  }

  private applyLayerPatches(layer: Uint8Array, patches: readonly ZonePatch[]): void {
    for (const patch of patches) {
      for (let dz = 0; dz < patch.h; dz++) {
        for (let dx = 0; dx < patch.w; dx++) {
          const x = patch.x + dx;
          const z = patch.z + dz;
          if (!this.inBounds(x, z)) continue;
          layer[this.idx(x, z)] = patch.data[dz * patch.w + dx] ?? 0;
        }
      }
    }
  }

  /** Whether a water pipe is laid at (x, z); false off the map. */
  waterPipeAt(x: number, z: number): boolean {
    return this.inBounds(x, z) && this.waterPipe[this.idx(x, z)] === 1;
  }

  /** Every tile carrying a pipe, row-major — what the pipe overlay draws. */
  waterPipeTiles(): TilePoint[] {
    return this.tilesWhere(this.waterPipe);
  }

  private tilesWhere(
    layer: Uint8Array,
    keep: (value: number) => boolean = () => true,
  ): TilePoint[] {
    const out: TilePoint[] = [];
    for (let z = 0; z < this.size; z++) {
      for (let x = 0; x < this.size; x++) {
        const value = layer[this.idx(x, z)]!;
        if (value !== 0 && keep(value)) out.push({ x, z });
      }
    }
    return out;
  }

  /**
   * Folds the worker's power-coverage rectangles into the mirror. Same shape
   * as the zone patches, and sent on change rather than on a cycle, so the
   * mirror holds the last thing the worker said until it says otherwise.
   */
  applyPowerPatches(patches: readonly ZonePatch[]): TilePoint[] {
    const changed: TilePoint[] = [];
    for (const patch of patches) {
      for (let dz = 0; dz < patch.h; dz++) {
        for (let dx = 0; dx < patch.w; dx++) {
          const x = patch.x + dx;
          const z = patch.z + dz;
          if (!this.inBounds(x, z)) continue;
          const next = patch.data[dz * patch.w + dx] ?? 0;
          const i = this.idx(x, z);
          // Only a tile whose supply actually moved is reported: a patch that
          // restates the grid names nothing for the poles to redo.
          if ((this.power[i] !== 0) !== (next !== 0)) changed.push({ x, z });
          this.power[i] = next;
        }
      }
    }
    return changed;
  }

  /** Replaces the mirror's custom-profile table with the worker's full table. */
  applyRoadProfiles(table: readonly { id: number; profile: RoadProfile }[]): void {
    this.drawn.clear();
    this.customProfiles.clear();
    for (const entry of table) this.customProfiles.set(entry.id, entry.profile);
  }

  /**
   * Replaces the mirror's junction controls with the worker's full list, and
   * reports whether anything moved — a caller that rebuilds signs off the back
   * of it has no other way to know, since a control changes without any tile
   * changing.
   */
  applyJunctions(junctions: readonly JunctionSnapshot[]): boolean {
    const next = new Map<number, JunctionSnapshot>();
    for (const j of junctions) {
      if (this.inBounds(j.x, j.z)) next.set(this.idx(j.x, j.z), j);
    }
    // The turns count as much as the control: banning a movement can take
    // an approach's turn pocket away, and the kerb props stand at its edge.
    // So do the lanes' own turns: the approach reads them to mark each lane.
    const sameJunction = (was: JunctionSnapshot | undefined, j: JunctionSnapshot | undefined) =>
      was?.control === j?.control &&
      was?.auto === j?.auto &&
      was?.turns === j?.turns &&
      sameLaneTurns(was?.laneTurns, j?.laneTurns);
    const moved: number[] = [];
    for (const [i, j] of next) if (!sameJunction(this.junctionControls.get(i), j)) moved.push(i);
    for (const i of this.junctionControls.keys()) if (!next.has(i)) moved.push(i);
    this.movedJunctions = moved.map((i) => ({ x: i % this.size, z: Math.floor(i / this.size) }));
    this.dropDrawnAround(this.movedJunctions);
    this.junctionControls = next;
    return moved.length > 0;
  }

  /** Replaces the mirror's compact roundabouts with the worker's full list, each by its north-west tile. */
  applyRoundabouts(blocks: readonly RoundaboutMark[]): void {
    this.drawn.clear();
    const next = new Map<number, TilePoint>();
    const centred = new Map<number, TilePoint>();
    for (const t of this.centredRoundaboutTiles) this.junctionControl[t] = 0;
    for (const b of blocks) {
      const block = { x: b.x, z: b.z };
      if (b.centred) {
        for (const t of centredRingTiles(block)) {
          if (!this.inBounds(t.x, t.z)) continue;
          centred.set(this.idx(t.x, t.z), block);
          this.junctionControl[this.idx(t.x, t.z)] = CENTRED_ROUNDABOUT_CODE;
        }
        continue;
      }
      for (const [dx, dz] of [
        [0, 0],
        [1, 0],
        [0, 1],
        [1, 1],
      ] as const) {
        if (this.inBounds(b.x + dx, b.z + dz)) next.set(this.idx(b.x + dx, b.z + dz), block);
      }
    }
    this.roundabouts = next;
    this.centredRoundabouts = centred;
    this.centredRoundaboutTiles = [...centred.keys()];
  }

  /** The centred roundabout (x, z) is a tile of, by its north-west tile, or null. */
  centredRoundaboutAt(x: number, z: number): TilePoint | null {
    if (!this.inBounds(x, z)) return null;
    return this.centredRoundabouts.get(this.idx(x, z)) ?? null;
  }

  /** Replaces the mirror's cul-de-sacs with the worker's full list, each by its north-west tile. */
  applyCulDeSacs(blocks: readonly CulDeSacMark[]): void {
    this.drawn.clear();
    const next = new Map<number, CulDeSacMark>();
    for (const b of blocks) {
      const block = culDeSacMarkOf(b);
      for (const t of culDeSacTiles(block)) {
        if (this.inBounds(t.x, t.z)) next.set(this.idx(t.x, t.z), block);
      }
    }
    this.culDeSacs = next;
  }

  /** The cul-de-sac (x, z) is a tile of, by its north-west tile and shape, or null. */
  culDeSacAt(x: number, z: number): CulDeSacMark | null {
    if (!this.inBounds(x, z)) return null;
    return this.culDeSacs.get(this.idx(x, z)) ?? null;
  }

  /** The compact roundabout (x, z) is a corner of, by its north-west tile, or null. */
  roundaboutAt(x: number, z: number): TilePoint | null {
    if (!this.inBounds(x, z)) return null;
    return this.roundabouts.get(this.idx(x, z)) ?? null;
  }

  /** Each compact roundabout as its lamps are placed: its roads in, their section, and whether it has power. */
  ringLampSites(): RingLampSite[] {
    const sites: RingLampSite[] = [];
    const seen = new Set<number>();
    for (const block of this.roundabouts.values()) {
      const key = this.idx(block.x, block.z);
      if (seen.has(key)) continue;
      seen.add(key);
      const maskAt = (x: number, z: number): number =>
        this.inBounds(x, z) ? (this.roadMask[this.idx(x, z)] ?? 0) : 0;
      const legs = roundaboutLegs(block, maskAt);
      const profile = legs
        .map((leg) => this.drawnProfileAt(leg.tile.x, leg.tile.z))
        .find((p): p is RoadProfile => p !== null);
      if (!profile) continue;
      sites.push({
        block,
        arms: legs.map(({ from, side }) => ({ from, side })),
        profile,
        powered: blockTiles(block).some((t) => this.poweredAt(t.x, t.z)),
      });
    }
    const seenCentred = new Set<number>();
    for (const block of this.centredRoundabouts.values()) {
      const key = this.idx(block.x, block.z);
      if (seenCentred.has(key)) continue;
      seenCentred.add(key);
      const maskAt = (x: number, z: number): number =>
        this.inBounds(x, z) ? (this.roadMask[this.idx(x, z)] ?? 0) : 0;
      const legs = centredRingLegs(block, maskAt);
      const profile = legs
        .map((leg) => this.drawnProfileAt(leg.tile.x, leg.tile.z))
        .find((p): p is RoadProfile => p !== null);
      if (!profile) continue;
      sites.push({
        block,
        centred: true,
        arms: legs.map(({ from, side }) => ({ from, side })),
        profile,
        powered: centredRingTiles(block).some((t) => this.poweredAt(t.x, t.z)),
      });
    }
    return sites;
  }

  /**
   * The junction this tile approaches and how close it is to it, or undefined
   * when it approaches none. How far back the zone reaches is the road's own
   * class's, since that is what decides how long a queue it has to store.
   */
  approachAt(x: number, z: number): ApproachAhead | undefined {
    const own = this.profileAt(x, z);
    if (!own) return undefined;
    return approachAhead(x, z, approachZoneTiles(own.class), this.surroundings);
  }

  /**
   * The cross-section a tile actually carries: its own, plus the turn pocket
   * where it stands in a junction's approach zone, less the lanes it is
   * closing where the road ahead is narrower. Everything measured off the road
   * reads this one, so the paint, the asphalt and the kerb agree.
   */
  /**
   * The cross-section this TILE carries, as opposed to the one the road does:
   * on a corridor they differ, because a corridor tile carries half of a road —
   * the carriageway on its side of the middle, centred on itself. Everything
   * that draws a tile reads this, so the mesh, the kerb props and the lamps all
   * treat a corridor half exactly as they treat a street.
   */
  ownProfileAt(x: number, z: number): RoadProfile | null {
    const whole = this.profileAt(x, z);
    if (!whole) return null;
    const stored = this.roadFlow[this.idx(x, z)] ?? 0;
    return corridorHalfProfile(worldOrderedProfile(whole, stored), corridorHalfOf(stored));
  }

  /**
   * Every sound wall standing, by the tile edge it stands on: the same answer
   * the worker's noise field is given, from the same section, flow and mask.
   */
  soundWalls(): PlacedWall[] {
    const walled = new Map<number, boolean>();
    const reader: SoundWallReader = {
      sectionAt: (x, z) => this.ownProfileAt(x, z),
      flowAt: (x, z) => this.flowAt(x, z),
      maskAt: (x, z) => (this.inBounds(x, z) ? (this.roadMask[this.idx(x, z)] ?? 0) : 0),
      drawnAt: (x, z) => this.drawnProfileAt(x, z),
    };
    const walls: PlacedWall[] = [];
    for (let i = 0; i < this.roadTier.length; i++) {
      const id = this.roadProfile[i] ?? 0;
      if (id === 0 || isPresetProfileId(id)) continue;
      let carries = walled.get(id);
      if (carries === undefined) {
        carries = this.profileById(id)?.pieces.some((p) => p.kind === 'soundWall') ?? false;
        walled.set(id, carries);
      }
      if (!carries) continue;
      const x = i % this.size;
      const z = Math.floor(i / this.size);
      for (const site of soundWallsAt(x, z, reader)) walls.push({ x, z, site });
    }
    return walls;
  }

  /**
   * Forgets the kept sections a change at these tiles can reach. A tile's
   * section is decided out to SECTION_REACH_TILES along its run and a tile
   * beside it, so every tile that far round a changed one is asked again; a
   * change too wide to be worth walking tile by tile drops them all.
   */
  private dropDrawnAround(changed: readonly TilePoint[]): void {
    if (changed.length > DRAWN_DROP_TILES_MAX) {
      this.drawn.clear();
      return;
    }
    const reach = SECTION_REACH_TILES + 1;
    for (const { x, z } of changed) {
      for (let tz = Math.max(0, z - reach); tz <= Math.min(this.size - 1, z + reach); tz++) {
        for (let tx = Math.max(0, x - reach); tx <= Math.min(this.size - 1, x + reach); tx++) {
          this.drawn.delete(this.idx(tx, tz));
        }
      }
    }
  }

  drawnProfileAt(x: number, z: number): RoadProfile | null {
    if (!this.inBounds(x, z)) return null;
    const i = this.idx(x, z);
    const kept = this.drawn.get(i);
    if (kept !== undefined) return kept;
    const own = this.ownProfileAt(x, z);
    const drawn = own
      ? drawnCrossSection(
          own,
          this.approachAt(x, z),
          this.narrowingAt(x, z),
          flowDirection(this.roadFlow[i] ?? RoadFlow.None),
          this.auxiliaryAt(x, z),
          this.sharedTurnAt(x, z),
        )
      : null;
    this.drawn.set(i, drawn);
    return drawn;
  }

  /**
   * Whether the tile is in a short block between two junctions, and so carries
   * a turn lane shared both ways instead of a bay belonging to one of them.
   */
  sharedTurnAt(x: number, z: number): boolean {
    return sharedTurnLaneAt(x, z, this.surroundings);
  }

  /** The auxiliary lane this tile carries beside a slip road, if any. */
  auxiliaryAt(x: number, z: number): ReturnType<typeof auxiliaryLaneAt> {
    return auxiliaryLaneAt(x, z, this.surroundings);
  }

  /** The lane drop this tile is closing for, when the road ahead of it narrows. */
  narrowingAt(x: number, z: number): ReturnType<typeof narrowingAhead> {
    return narrowingAhead(x, z, this.surroundings);
  }

  /** The road network as the approach-zone walk asks about it. */
  private get surroundings(): ApproachSurroundings {
    return {
      hasRoad: (x, z) =>
        this.inBounds(x, z) && (this.roadTier[this.idx(x, z)] ?? RoadTier.None) !== RoadTier.None,
      controlAt: (x, z) => this.junctionAt(x, z)?.control,
      turnsAt: (x, z) => this.junctionAt(x, z)?.turns ?? 0,
      profileAt: (x, z) => this.ownProfileAt(x, z),
      flowAt: (x, z) =>
        this.inBounds(x, z) ? flowDirection(this.roadFlow[this.idx(x, z)] ?? 0) : RoadFlow.None,
      corridorHalfAt: (x, z) =>
        this.inBounds(x, z) ? corridorHalfOf(this.roadFlow[this.idx(x, z)] ?? 0) : 'none',
      profileIdAt: (x, z) => (this.inBounds(x, z) ? (this.roadProfile[this.idx(x, z)] ?? 0) : 0),
      laneTurnsAt: (x, z, arm) => {
        const slot = armSlot(arm);
        if (slot === null) return 0;
        return this.junctionAt(x, z)?.laneTurns?.[slot] ?? 0;
      },
      overAxisAt: (x, z) => this.overAxisAt(x, z),
      apartAt: (x, z) => (this.inBounds(x, z) ? (this.roadSeparate[this.idx(x, z)] ?? 0) : 0),
    };
  }

  /** The junction at this tile: who gives way, and whose choice that is. */
  junctionAt(x: number, z: number): JunctionSnapshot | undefined {
    if (!this.inBounds(x, z)) return undefined;
    return this.junctionControls.get(this.idx(x, z));
  }

  /** The cross-section behind a profile id: a preset's, a custom one from the table, or null. */
  profileById(id: number): RoadProfile | null {
    if (id === 0) return null;
    if (isPresetProfileId(id)) return presetProfileForTier(id as RoadTier);
    return this.customProfiles.get(id) ?? null;
  }

  /** The cross-section a tile carries: its preset's, its custom profile, or null off-road. */
  profileAt(x: number, z: number): RoadProfile | null {
    if (!this.inBounds(x, z)) return null;
    return this.profileById(this.roadProfile[this.idx(x, z)] ?? 0);
  }

  /** The stored flow byte of a tile: which way it was drawn, 0 off-road or where nothing said. */
  flowAt(x: number, z: number): number {
    if (!this.inBounds(x, z)) return 0;
    return this.roadFlow[this.idx(x, z)] ?? 0;
  }

  /** The lowest id not yet holding a custom profile — what a new definition should claim. */
  nextCustomProfileId(): number {
    let id = FIRST_CUSTOM_PROFILE_ID;
    while (this.customProfiles.has(id)) id += 1;
    return id;
  }

  /**
   * The id to lay a composed profile under: the custom id that already holds
   * this exact shape, so the same composition never gets two ids, else the
   * next free one for the worker to define.
   */
  profileIdFor(profile: RoadProfile): number {
    for (const [id, existing] of this.customProfiles) {
      if (profilesEqual(existing, profile)) return id;
    }
    return this.nextCustomProfileId();
  }

  private idx(x: number, z: number): number {
    return z * this.size + x;
  }

  private inBounds(x: number, z: number): boolean {
    return x >= 0 && z >= 0 && x < this.size && z < this.size;
  }

  /**
   * Applies road deltas and reports back the tiles whose deck height moved.
   *
   * A deck lifts the road SURFACE of the tiles around it as well as its own —
   * the blend that turns an approach into a slope reaches a tile either side —
   * and those neighbours carry no delta of their own. Anything that baked the
   * old surface into geometry has to rebuild that halo, so the caller is handed
   * the list rather than left to work it out. Returning it also forces the only
   * safe call order: you cannot mesh the road against elevations the mirror has
   * not absorbed yet.
   */
  applyRoadDeltas(deltas: RoadTileDelta[]): TilePoint[] {
    this.dropDrawnAround(deltas);
    const raised: TilePoint[] = [];
    for (const d of deltas) {
      if (!this.inBounds(d.x, d.z)) continue;
      const i = this.idx(d.x, d.z);
      const before = this.overRoads.get(i)?.elevation;
      if ((this.roadElevation[i] ?? 0) !== d.elevation || before !== d.over?.elevation) {
        raised.push({ x: d.x, z: d.z });
      }
      this.roadTier[i] = d.tier;
      this.roadProfile[i] = d.profile;
      this.roadFlow[i] = d.flow;
      this.roadMask[i] = d.mask;
      this.roadSeparate[i] = d.apart ?? 0;
      this.roadElevation[i] = d.elevation;
      this.overTier[i] = d.over && d.tier !== RoadTier.None ? d.over.tier : 0;
      if (d.over && d.tier !== RoadTier.None) this.overRoads.set(i, d.over);
      else this.overRoads.delete(i);
    }
    return raised;
  }

  /** The road passing over a crossing tile, or null where none does. */
  overRoadAt(x: number, z: number): OverRoadState | null {
    if (!this.inBounds(x, z)) return null;
    return this.overRoads.get(this.idx(x, z)) ?? null;
  }

  /** Every road passing over a crossing tile, with the tile it crosses. */
  overRoadTiles(): (TilePoint & OverRoadState)[] {
    return [...this.overRoads].map(([i, over]) => ({
      x: i % this.size,
      z: Math.floor(i / this.size),
      ...over,
    }));
  }

  /** Which way the road passing over a tile runs, where one does. */
  overAxisAt(x: number, z: number): 'x' | 'z' | null {
    const over = this.overRoadAt(x, z);
    return over ? axisOfFlow(over.flow) : null;
  }

  /**
   * The deck height of the road met by running along `axis` onto tile (x, z):
   * the road passing over it where that one runs this way, else the tile's
   * own road. An approach looking along its line at a crossing sees the deck
   * it climbs onto, not the road beneath it.
   */
  deckHeightAlong(x: number, z: number, axis: 'x' | 'z'): number {
    const over = this.overRoadAt(x, z);
    if (over && axisOfFlow(over.flow) === axis) {
      return (this.height[this.idx(x, z)] ?? 0) + over.elevation;
    }
    return this.deckHeightAt(x, z);
  }

  /**
   * The road surface under a vehicle at a world point, driving along x when
   * `alongX` — or null where no deck governs it and the terrain does. On a
   * crossing tile the two roads run at right angles and nothing turns there,
   * so the way a car is driving says which one it is on.
   */
  vehicleSurfaceAt(wx: number, wz: number, alongX: boolean): number | null {
    const tx = worldToTile(wx);
    const tz = worldToTile(wz);
    if (this.overAxisAt(tx, tz) === (alongX ? 'x' : 'z')) return this.overSurfaceAt(wx, wz, tx, tz);
    return this.deckSurfaceAt(wx, wz);
  }

  /**
   * The surface of the road passing over crossing tile (cx, cz), at a world
   * point: its deck interpolated along its own line, the way a deck always is.
   */
  overSurfaceAt(wx: number, wz: number, cx: number, cz: number): number {
    const axis = this.overAxisAt(cx, cz) ?? 'x';
    const f = (axis === 'x' ? wx : wz) / TILE_METERS - 0.5;
    const i0 = Math.floor(f);
    const s = f - i0;
    const near =
      axis === 'x' ? this.deckHeightAlong(i0, cz, axis) : this.deckHeightAlong(cx, i0, axis);
    const far =
      axis === 'x'
        ? this.deckHeightAlong(i0 + 1, cz, axis)
        : this.deckHeightAlong(cx, i0 + 1, axis);
    return near * (1 - s) + far * s;
  }

  /**
   * World height of the road surface at a tile centre: the terrain, plus the
   * deck if the tile carries one. What anything riding the road — traffic,
   * pedestrians, lamps, the road mesh — sits on.
   */
  deckHeightAt(x: number, z: number): number {
    if (!this.inBounds(x, z)) return 0;
    const i = this.idx(x, z);
    return (this.height[i] ?? 0) + (this.roadElevation[i] ?? 0);
  }

  /**
   * Height of the deck at a world point, or null where no deck governs it and
   * the caller should read the terrain instead.
   *
   * A deck's height varies ALONG the run and is constant ACROSS it: a bridge
   * has no camber. So this interpolates the deck profile in the run direction
   * only. Interpolating in both axes drags the edges of the deck toward
   * whatever the road is passing over — a tile centre is 8m away, and the
   * structure oversails the carriageway far enough to pick up a third of the
   * riverbed — which crowns the road into a ridge and splays the girder into
   * wedges hanging under it.
   */
  deckSurfaceAt(wx: number, wz: number): number | null {
    const tx = worldToTile(wx);
    const tz = worldToTile(wz);
    if (!this.nearElevated(tx, tz)) return null;

    const ribbon = this.ribbonTileAt(tx, tz);
    if (!ribbon) return null;

    const alongZ = runsAlongZ(this.roadMask[this.idx(ribbon.x, ribbon.z)] ?? 0);
    const axis = alongZ ? 'z' : 'x';
    // Tile centres sit at (t + 0.5) * TILE_METERS, so shifting by half a tile
    // puts the samples on the centre lattice the interpolation runs over. The
    // tile the ribbon itself stands on is its own road; the one it runs on to
    // may be a crossing, where along this line lies the road passing over.
    const f = (alongZ ? wz : wx) / TILE_METERS - 0.5;
    const i0 = Math.floor(f);
    const s = f - i0;
    const own = alongZ ? ribbon.z : ribbon.x;
    const deck = (t: number): number => {
      const [x, z] = alongZ ? [ribbon.x, t] : [t, ribbon.z];
      return t === own ? this.deckHeightAt(x, z) : this.deckHeightAlong(x, z, axis);
    };
    return deck(i0) * (1 - s) + deck(i0 + 1) * s + this.leadInRise(ribbon, axis, wx, wz);
  }

  /**
   * How far a junction on the ground rises, at a world point, toward a deck
   * that climbs away from it across the other axis than the one its own run is
   * read along. The deck's first half-tile is already at the height half way
   * between the two tile centres, so the junction climbs to it over the half of
   * itself that faces it, once its arms' mouths are behind: no step stands at
   * the seam.
   */
  private leadInRise(ribbon: TilePoint, axis: 'x' | 'z', wx: number, wz: number): number {
    const here = this.deckHeightAt(ribbon.x, ribbon.z);
    if ((this.roadElevation[this.idx(ribbon.x, ribbon.z)] ?? 0) > 0) return 0;
    let rise = 0;
    for (const [dx, dz, bit] of [
      [0, -1, 1],
      [1, 0, 2],
      [0, 1, 4],
      [-1, 0, 8],
    ] as const) {
      if (axis === (dx !== 0 ? 'x' : 'z')) continue;
      const nx = ribbon.x + dx;
      const nz = ribbon.z + dz;
      if (!this.inBounds(nx, nz)) continue;
      const i = this.idx(nx, nz);
      if ((this.roadElevation[i] ?? 0) <= 0 || this.roadTier[i] === RoadTier.None) continue;
      if (((this.roadMask[this.idx(ribbon.x, ribbon.z)] ?? 0) & bit) === 0) continue;
      const toward =
        dx !== 0
          ? (wx - (ribbon.x + 0.5) * TILE_METERS) * dx
          : (wz - (ribbon.z + 0.5) * TILE_METERS) * dz;
      const t = (toward - JUNCTION_LEVEL_M) / (TILE_METERS / 2 - JUNCTION_LEVEL_M);
      rise += Math.min(1, Math.max(0, t)) * ((here + this.deckHeightAt(nx, nz)) / 2 - here);
    }
    return rise;
  }

  /**
   * The road tile whose deck governs a sample taken in tile (x, z). Usually the
   * tile itself; a wide span's structure oversails its own tile, so a sample
   * just past the edge is resolved back onto the deck it hangs off rather than
   * onto the water underneath.
   */
  private ribbonTileAt(x: number, z: number): TilePoint | null {
    if (!this.inBounds(x, z)) return null;
    if (this.roadTier[this.idx(x, z)] !== RoadTier.None) return { x, z };
    for (const [dx, dz] of [
      [0, -1],
      [1, 0],
      [0, 1],
      [-1, 0],
    ] as const) {
      const nx = x + dx;
      const nz = z + dz;
      if (!this.inBounds(nx, nz)) continue;
      const i = this.idx(nx, nz);
      if (this.roadTier[i] !== RoadTier.None && (this.roadElevation[i] ?? 0) > 0)
        return { x: nx, z: nz };
    }
    return null;
  }

  /** True where this tile or any of its 8 neighbours carries a deck. */
  nearElevated(x: number, z: number): boolean {
    for (let dz = -1; dz <= 1; dz++) {
      for (let dx = -1; dx <= 1; dx++) {
        const nx = x + dx;
        const nz = z + dz;
        if (!this.inBounds(nx, nz)) continue;
        if ((this.roadElevation[this.idx(nx, nz)] ?? 0) > 0) return true;
      }
    }
    return false;
  }

  /**
   * Applies terraform / auto-flatten height patches into the height mirror so
   * whole-grid readers stay in step with the
   * flattened terrain — notably ZoneGridRenderer.rebuild's slope-buildable
   * check, which reads this.height. Same {x,z,w,h,heights} shape as
   * terraform's HeightPatch and SimSnapshot.heightPatches; cells outside the
   * grid are skipped rather than throwing. Water and soil follow the new
   * heights exactly as the worker's do.
   */
  applyHeightPatches(
    patches: readonly { x: number; z: number; w: number; h: number; heights: Float32Array }[],
  ): void {
    for (const patch of patches) {
      for (let row = 0; row < patch.h; row++) {
        const z = patch.z + row;
        if (z < 0 || z >= this.size) continue;
        const rowBase = row * patch.w;
        for (let col = 0; col < patch.w; col++) {
          const x = patch.x + col;
          if (x < 0 || x >= this.size) continue;
          const v = patch.heights[rowBase + col];
          if (v === undefined) continue;
          this.height[this.idx(x, z)] = v;
          this.water[this.idx(x, z)] = v < SEA_LEVEL ? 1 : 0;
        }
      }
      regradeSoil(this, this.seed, patch.x, patch.z, patch.w, patch.h);
    }
  }

  applyZonePatches(patches: ZonePatch[]): void {
    for (const patch of patches) {
      for (let dz = 0; dz < patch.h; dz++) {
        for (let dx = 0; dx < patch.w; dx++) {
          const x = patch.x + dx;
          const z = patch.z + dz;
          if (!this.inBounds(x, z)) continue;
          this.zone[this.idx(x, z)] = patch.data[dz * patch.w + dx] ?? 0;
        }
      }
    }
  }

  /**
   * Stamps added footprints, clears removed ones, and re-stamps updated
   * instances (state changes never move a building, but re-stamping keeps the
   * mirror exact even if a future delta ever alters rotation).
   */
  applyBuildingDelta(
    delta: BuildingDelta,
    entryFor: (catalogId: string) => BuildingCatalogEntry | undefined,
  ): number[] {
    const touched: number[] = [];
    for (const id of delta.removed) touched.push(...this.clearFootprint(id));
    for (const inst of delta.updated) {
      touched.push(...this.clearFootprint(inst.id));
      touched.push(...this.stampFootprint(inst, entryFor(inst.catalogId)));
    }
    for (const inst of delta.added)
      touched.push(...this.stampFootprint(inst, entryFor(inst.catalogId)));
    return touched;
  }

  /**
   * Every road tile, row-major, tagged with its RoadTier and whether it is up
   * on a deck — the two things a tier-aware, deck-aware consumer (lamps, road
   * furniture, ground cover) needs to decide what belongs on it.
   */
  roadTiles(): (TilePoint & {
    tier: RoadTier;
    elevated: boolean;
    profile: RoadProfile;
    powered: boolean;
    flow?: number;
    control?: JunctionControl;
    apart?: number;
    profileId?: number;
    ring?: true;
  })[] {
    const tiles: (TilePoint & {
      tier: RoadTier;
      elevated: boolean;
      profile: RoadProfile;
      powered: boolean;
      flow?: number;
      control?: JunctionControl;
      apart?: number;
      profileId?: number;
      ring?: true;
    })[] = [];
    for (let z = 0; z < this.size; z++) {
      for (let x = 0; x < this.size; x++) {
        const i = this.idx(x, z);
        const tier = this.roadTier[i] as RoadTier;
        if (tier === RoadTier.None) continue;
        // The tile's own cross-section, so kerb furniture stands at its real
        // edge; a custom id the table no longer holds falls back to the preset
        // the tier names rather than to nothing. Inside a junction's approach
        // zone that section is the one with the turn pocket in it, which is
        // wider than the road behind — and is where the kerb has moved to.
        // A one-way carriageway's direction cannot be worked out from the
        // tiles around it, so the byte itself is passed on. A tile with no
        // flow carries none rather than a zero, so a consumer can tell a
        // two-way road from a one-way one pointing nowhere.
        const flow = this.roadFlow[i] ?? 0;
        const apart = this.roadSeparate[i] ?? 0;
        const profileId = this.roadProfile[i] ?? 0;
        const tile = {
          x,
          z,
          tier,
          elevated: (this.roadElevation[i] ?? 0) > 0,
          profile: this.drawnProfileAt(x, z) ?? presetProfileForTier(tier),
          powered: (this.power[i] ?? 0) !== 0,
          ...(flow === 0 ? {} : { flow }),
          ...(apart === 0 ? {} : { apart }),
          // The id that says two corridor halves are one road.
          ...(profileId === 0 ? {} : { profileId }),
          // A corner of a compact roundabout is its ring, and of a cul-de-sac its
          // turning circle, which nothing stands in.
          ...(this.roundabouts.has(i) || this.centredRoundabouts.has(i) || this.culDeSacs.has(i)
            ? { ring: true as const }
            : {}),
        };
        const junction = this.junctionControls.get(i);
        tiles.push(junction ? { ...tile, control: junction.control } : tile);
      }
    }
    return tiles;
  }

  /**
   * Every tile carrying a bridge deck, with what the structure renderer needs
   * to stand it up: how wide the carriageway is, which way it runs, and the gap
   * between deck and ground the piers have to fill.
   */
  deckTiles(): BridgeDeckTile[] {
    const tiles: BridgeDeckTile[] = [];
    for (let z = 0; z < this.size; z++) {
      for (let x = 0; x < this.size; x++) {
        const i = this.idx(x, z);
        const tier = this.roadTier[i] as RoadTier;
        if (tier === RoadTier.None) continue;
        if ((this.roadElevation[i] ?? 0) === 0) continue;
        tiles.push({
          x,
          z,
          tier,
          // The section the road mesh lays on this tile (a turn pocket or taper
          // included), so the structure is as wide as the deck it carries; on a
          // corridor, the half the tile carries.
          profile: this.drawnProfileAt(x, z) ?? presetProfileForTier(tier),
          mask: this.roadMask[i] ?? 0,
          deckY: this.deckHeightAt(x, z),
          groundY: this.height[i] ?? 0,
        });
      }
    }
    // Each road passing over a crossing is a deck of its own. It spans the
    // road beneath, so it stands on the piers either side and never on one in
    // the middle of that road.
    for (const [i, over] of this.overRoads) {
      tiles.push({
        x: i % this.size,
        z: Math.floor(i / this.size),
        tier: over.tier,
        profile: this.profileById(over.profile) ?? presetProfileForTier(over.tier),
        mask: over.mask,
        deckY: (this.height[i] ?? 0) + over.elevation,
        groundY: this.height[i] ?? 0,
        crossing: true,
      });
    }
    return tiles;
  }

  /**
   * Whether a ploppable footprint can go here: every tile in bounds, dry,
   * road-free, and building-free (the geometric half of the worker's
   * canPlaceFootprint — slope is left to the worker's authoritative check).
   */
  isFreeForPlop(tiles: TilePoint[]): boolean {
    for (const t of tiles) {
      if (!this.inBounds(t.x, t.z)) return false;
      const i = this.idx(t.x, t.z);
      if (this.water[i]) return false;
      if (this.isOccupied(i)) return false;
    }
    return true;
  }

  /**
   * Whether the w x d footprint at (x, z) has what a `requiresAdjacent` entry
   * needs orthogonally beside it: water, rail track, or a street carrying a
   * tram lane. The same ring the worker's commit check walks; the worker stays
   * authoritative, this lets the ghost refuse first.
   */
  hasAdjacent(
    kind: 'rail' | 'water' | 'tram',
    x: number,
    z: number,
    w: number,
    d: number,
  ): boolean {
    const accepts = (i: number): boolean => {
      if (kind === 'water') return this.water[i] === 1;
      if (kind === 'rail') return isRailTier(this.roadTier[i] ?? RoadTier.None);
      return isTramTile(this, i, (id) => this.profileById(id));
    };
    for (let dz = -1; dz <= d; dz++) {
      for (let dx = -1; dx <= w; dx++) {
        const insideX = dx >= 0 && dx < w;
        const insideZ = dz >= 0 && dz < d;
        if (insideX && insideZ) continue;
        if ((dx === -1 || dx === w) && (dz === -1 || dz === d)) continue;
        if (!this.inBounds(x + dx, z + dz)) continue;
        if (accepts(this.idx(x + dx, z + dz))) return true;
      }
    }
    return false;
  }

  /**
   * The sentence the worker would refuse `entry` standing on `tiles` turned
   * `rotation` with for want of a street, of the track or shore it needs, or of
   * a street along its front; null when it has all of them. The slope and the
   * overlap stay the worker's to judge.
   */
  placeRefusal(
    entry: BuildingCatalogEntry | undefined,
    tiles: TilePoint[],
    rotation: 0 | 1 | 2 | 3,
  ): string | null {
    if (!entry || tiles.length === 0) return null;
    if (!entry.offStreet && !touchesStreet(this, tiles)) return PLACEMENT_REFUSALS.needsStreet;
    const x0 = Math.min(...tiles.map((t) => t.x));
    const z0 = Math.min(...tiles.map((t) => t.z));
    if (entry.requiresAdjacent) {
      const w = Math.max(...tiles.map((t) => t.x)) - x0 + 1;
      const d = Math.max(...tiles.map((t) => t.z)) - z0 + 1;
      if (!this.hasAdjacent(entry.requiresAdjacent, x0, z0, w, d)) {
        return PLACEMENT_REFUSALS[PLACEMENT_NEEDS[entry.requiresAdjacent]];
      }
    }
    return frontTouchesStreet(this, entry, x0, z0, rotation) ? null : PLACEMENT_REFUSALS.frontsAway;
  }

  /**
   * The rectangles of the buildings within `reachM` of `at` (framed ones only
   * when `framedOnly`), world metres. A building is skipped on its centre and
   * radius before anything is built from it.
   */
  rectanglesNear(at: WorldPoint, reachM: number, framedOnly = false): WorldPoint[][] {
    const near: WorldPoint[][] = [];
    const seen = new Set<number>();
    for (const cell of rectCellsOf(at.x, at.z, reachM)) {
      for (const id of this.rectCells.get(cell) ?? []) {
        if (seen.has(id)) continue;
        seen.add(id);
        const b = this.rects.get(id)!;
        if (framedOnly && !b.framed) continue;
        if (Math.hypot(b.cx - at.x, b.cz - at.z) <= b.r + reachM) near.push(b.corners);
      }
    }
    return near;
  }

  /** Whether a rectangle of whole tiles overlaps, by area, a building standing in a kerb frame. */
  overlapsFramed(tiles: readonly TilePoint[]): boolean {
    if (tiles.length === 0) return false;
    const x0 = Math.min(...tiles.map((t) => t.x));
    const z0 = Math.min(...tiles.map((t) => t.z));
    const w = Math.max(...tiles.map((t) => t.x)) - x0 + 1;
    const d = Math.max(...tiles.map((t) => t.z)) - z0 + 1;
    const middle = { x: (x0 + w / 2) * TILE_METERS, z: (z0 + d / 2) * TILE_METERS };
    const framed = this.rectanglesNear(middle, Math.hypot(w, d) * (TILE_METERS / 2), true);
    return gridFootprintOverlapsFramed(x0, z0, w, d, framed);
  }

  /**
   * The frame `entry` stands in under the world point `point` (metres) beside
   * a road off the grid, by the predicate the worker checks a placed frame
   * with; null until the road network has arrived.
   */
  kerbFrameAt(entry: BuildingCatalogEntry, point: WorldPoint): KerbFrameResult | null {
    const net = this.roads;
    if (!net) return null;
    if (this.kerbCache?.net !== net) {
      const kerbs = platSourceOf(this, null, undefined, (id) => this.profileById(id)).kerbs;
      if (!kerbs) return null;
      this.kerbCache = { net, kerbs };
    }
    const reachM = Math.hypot(entry.footprint.w, entry.footprint.d) * TILE_METERS;
    return kerbFrameAt(
      { grid: this, kerbs: this.kerbCache.kerbs },
      entry,
      point,
      this.rectanglesNear(point, reachM + TILE_METERS),
    );
  }

  /**
   * Whether `entry` may stand on `tiles` turned `rotation` on the grid: free
   * ground clear of a framed building's rectangle, and every street, track and
   * shore it needs beside it.
   */
  canPlop(
    entry: BuildingCatalogEntry | undefined,
    tiles: TilePoint[],
    rotation: 0 | 1 | 2 | 3,
  ): boolean {
    return (
      this.isFreeForPlop(tiles) &&
      footprintBlocker(this, tiles) === null &&
      !this.overlapsFramed(tiles) &&
      this.placeRefusal(entry, tiles, rotation) === null
    );
  }

  /** The sentence a grid placement is refused with, or null where the generic overlap one stands. */
  plopRefusal(
    entry: BuildingCatalogEntry | undefined,
    tiles: TilePoint[],
    rotation: 0 | 1 | 2 | 3,
  ): string | null {
    if (this.overlapsFramed(tiles)) return PLACEMENT_REFUSALS.occupied;
    const blocker = footprintBlocker(this, tiles);
    if (blocker !== null) return PLACEMENT_REFUSALS[blocker];
    return this.isFreeForPlop(tiles) ? this.placeRefusal(entry, tiles, rotation) : null;
  }

  /** The turns at which `entry` at (x, z) fronts a street, or null for a building with no front on one. */
  frontingTurns(
    entry: BuildingCatalogEntry | undefined,
    x: number,
    z: number,
  ): FrontingTurn[] | null {
    return entry ? frontingTurns(this, entry, x, z) : null;
  }

  /**
   * Whether a road may be dragged over these tiles: water and other roads are
   * fine (a bridge, a junction, a replacement), a building is not — the worker
   * refuses a path through one, so the preview must say so first.
   */
  isClearOfBuildings(tiles: TilePoint[]): boolean {
    for (const t of tiles) {
      if (!this.inBounds(t.x, t.z)) return false;
      if (this.buildingId[this.idx(t.x, t.z)] !== 0) return false;
    }
    return true;
  }

  /**
   * Every tile something stands on: a road on the grid, the ground a road off
   * the grid covers, or a building. Nothing grows there — the cosmetic trees
   * are kept off exactly these, however the road or building got there.
   */
  occupiedTiles(): TilePoint[] {
    const tiles: TilePoint[] = [];
    for (let z = 0; z < this.size; z++) {
      for (let x = 0; x < this.size; x++) {
        if (this.isOccupied(this.idx(x, z))) tiles.push({ x, z });
      }
    }
    return tiles;
  }

  /** Every tile a road, or a road off the grid, covers. */
  roadTilePoints(): TilePoint[] {
    const tiles: TilePoint[] = [];
    for (let z = 0; z < this.size; z++) {
      for (let x = 0; x < this.size; x++) {
        const i = this.idx(x, z);
        if (this.roadTier[i] !== RoadTier.None || this.roadFootprint[i] !== 0) tiles.push({ x, z });
      }
    }
    return tiles;
  }

  private isOccupied(i: number): boolean {
    return (
      this.roadTier[i] !== RoadTier.None || this.roadFootprint[i] !== 0 || this.buildingId[i] !== 0
    );
  }

  private stampFootprint(
    inst: BuildingInstance,
    entry: BuildingCatalogEntry | undefined,
  ): number[] {
    if (!entry) return [];
    const { w, d } = footprintForRotation(entry, inst.rotation);
    const indices: number[] = [];
    // A building on a curved parcel stands on the tiles its frame claims,
    // exactly as the worker stamped it; everything else on its rectangle.
    const tiles = inst.frame
      ? claimedTiles(inst.frame, w * TILE_METERS, d * TILE_METERS, this.size)
      : Array.from({ length: w * d }, (_, k) => ({
          x: inst.x + (k % w),
          z: inst.z + Math.floor(k / w),
        }));
    for (const { x, z } of tiles) {
      if (!this.inBounds(x, z)) continue;
      const i = this.idx(x, z);
      this.buildingId[i] = inst.id;
      indices.push(i);
    }
    this.footprints.set(inst.id, indices);
    const corners = buildingCorners({ x: inst.x, z: inst.z, w, d, frame: inst.frame });
    const cx = corners.reduce((n, p) => n + p.x, 0) / corners.length;
    const cz = corners.reduce((n, p) => n + p.z, 0) / corners.length;
    const r = Math.max(...corners.map((p) => Math.hypot(p.x - cx, p.z - cz)));
    const cells = rectCellsOf(cx, cz, r);
    this.rects.set(inst.id, { corners, cx, cz, r, framed: inst.frame !== undefined, cells });
    for (const cell of cells) {
      const ids = this.rectCells.get(cell);
      if (ids) ids.push(inst.id);
      else this.rectCells.set(cell, [inst.id]);
    }
    return indices;
  }

  private clearFootprint(id: number): number[] {
    const rect = this.rects.get(id);
    if (rect) {
      for (const cell of rect.cells) {
        const ids = this.rectCells.get(cell)!;
        ids.splice(ids.indexOf(id), 1);
        if (ids.length === 0) this.rectCells.delete(cell);
      }
      this.rects.delete(id);
    }
    const indices = this.footprints.get(id);
    if (!indices) return [];
    for (const i of indices) {
      if (this.buildingId[i] === id) this.buildingId[i] = 0;
    }
    this.footprints.delete(id);
    return indices;
  }
}
