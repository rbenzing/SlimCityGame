/**
 * Which buildings' drives a road change can alter. A drive is laid against the
 * road tiles round its lot and the kerb stalls of the block face it fronts, so
 * a change reaches the faces whose tiles read the changed tile, and through
 * them the lots standing on those faces. Pure.
 */
import { SECTION_REACH_TILES } from '../shared/approachzone';
import { footprintForRotation } from '../shared/footprint';
import { isStraightRunMask } from '../shared/kerblayout';
import type { BuildingCatalogEntry, BuildingInstance, TilePoint } from '../shared/types';

/**
 * How far from a block face's tile a road tile can change what that tile's kerb
 * is laid with, in tiles: the tile's own section is decided out to
 * SECTION_REACH_TILES, the junction at a face's end reads the arms across it,
 * and the street beyond a median opening, up to three tiles from the face's
 * end, with their sections.
 */
export const DRIVE_READ_REACH_TILES = SECTION_REACH_TILES + 3;

/** A change of more tiles than this is not worth tracing tile by tile. */
export const DRIVE_REACH_TILES_MAX = 64;

const NORTH = 1;
const EAST = 2;
const SOUTH = 4;
const WEST = 8;

/** The road tiles as a drive reads them. */
export interface ReachWorld {
  size: number;
  roadAt(x: number, z: number): boolean;
  /** The arms of the road tile, with those of a road passing over it. */
  linksAt(x: number, z: number): number;
}

/**
 * How far a change is traced: tiles round it whose faces count, and tiles left
 * off each end of a face. The limits exist for the tests that cut the reach short.
 */
export interface ReachLimits {
  halo: number;
  trim: number;
}

export const FULL_REACH: ReachLimits = { halo: DRIVE_READ_REACH_TILES, trim: 0 };

/**
 * The road tiles whose drives a change at `changed` can alter: every tile of
 * each block face (the straight run between two junctions or road ends, the
 * junction or end tile with it) having a tile within the read reach of a
 * changed tile, and the changed tiles themselves. Null when the change is too
 * wide to trace, which stands for every tile.
 */
export function driveReach(
  changed: readonly TilePoint[],
  world: ReachWorld,
  limits: ReachLimits = FULL_REACH,
): ReadonlySet<number> | null {
  if (changed.length > DRIVE_REACH_TILES_MAX) return null;
  const { size, roadAt, linksAt } = world;
  const reach = new Set<number>();
  const walked = new Set<number>();
  const inBounds = (x: number, z: number): boolean => x >= 0 && z >= 0 && x < size && z < size;
  /** Adds the face through the road tile at (x, z): the run it lies in, and the tile ending it each way. */
  const addFace = (x: number, z: number): void => {
    const i = z * size + x;
    if (walked.has(i)) return;
    walked.add(i);
    reach.add(i);
    if (!isStraightRunMask(linksAt(x, z))) return;
    const alongX = (linksAt(x, z) & (EAST | WEST)) !== 0;
    for (const toward of [-1, 1]) {
      const bit = alongX ? (toward < 0 ? WEST : EAST) : toward < 0 ? NORTH : SOUTH;
      const run: number[] = [];
      let [tx, tz] = [x, z];
      while ((linksAt(tx, tz) & bit) !== 0) {
        tx += alongX ? toward : 0;
        tz += alongX ? 0 : toward;
        if (!inBounds(tx, tz) || !roadAt(tx, tz)) break;
        run.push(tz * size + tx);
        if (!isStraightRunMask(linksAt(tx, tz))) break;
      }
      for (const tile of run.slice(0, Math.max(0, run.length - limits.trim))) {
        reach.add(tile);
        walked.add(tile);
      }
    }
  };
  for (const c of changed) {
    if (inBounds(c.x, c.z)) reach.add(c.z * size + c.x);
    for (let z = c.z - limits.halo; z <= c.z + limits.halo; z++) {
      for (let x = c.x - limits.halo; x <= c.x + limits.halo; x++) {
        if (inBounds(x, z) && roadAt(x, z)) addFace(x, z);
      }
    }
  }
  return reach;
}

/**
 * Whether a building's drive reads a tile of `reach`: any tile of the ring one
 * tile out from its footprint, where its frontage road, the road across the
 * frontage and the track a kit turns to lie. A building on a curved parcel
 * reads the free road under its kerb line, which has no tile to name, and a
 * tram depot's lead runs out beyond its ring, so both always do.
 */
export function driveReadsReach(
  building: BuildingInstance,
  entry: BuildingCatalogEntry,
  reach: ReadonlySet<number>,
  size: number,
): boolean {
  if (building.frame || building.catalogId === 'tram-depot') return true;
  const lot = footprintForRotation(entry, building.rotation);
  for (let z = building.z - 1; z <= building.z + lot.d; z++) {
    for (let x = building.x - 1; x <= building.x + lot.w; x++) {
      if (x >= 0 && z >= 0 && x < size && z < size && reach.has(z * size + x)) return true;
    }
  }
  return false;
}
