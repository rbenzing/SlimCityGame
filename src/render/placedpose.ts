/**
 * Where a placed building stands and which way it faces: the one pose every
 * renderer of a placed (non-zoned) building reads. On the grid it is the lot's
 * tile centre and the building's quarter turn. Beside a free-form road it is
 * the middle of the building's kerb frame, turned so the kit's street side
 * lands on the frame's street edge.
 *
 * `turn` is the yaw in quarter turns, the unit every kit already counts its
 * rotation in; a frame's turn is fractional, a grid building's a whole 0..3.
 */
import { TILE_METERS } from '../shared/constants';
import { footprintForRotation } from '../shared/footprint';
import { frontSideOf, NO_SENSORS } from '../shared/kitfront';
import { toWorld } from '../shared/lotframe';
import type { BuildingCatalogEntry, BuildingInstance, ParcelFrame } from '../shared/types';
import { edgeFrameOfParcel, inwardYaw, outwardYaw } from './frontage';

export interface PlacedPose {
  /** The middle of the building's footprint rectangle, world metres. */
  centerX: number;
  centerZ: number;
  /** Radians about +Y, as three's `setFromAxisAngle` takes it. */
  yaw: number;
  /** `yaw` in quarter turns, in [0, 4). */
  turn: number;
  /** The axis-aligned extent of the turned rectangle, metres. */
  boundsW: number;
  boundsD: number;
}

const QUARTER = Math.PI / 2;

/** A yaw as quarter turns in [0, 4), exact on a quarter turn. */
function turnOfYaw(yaw: number): number {
  const t = (((yaw / QUARTER) % 4) + 4) % 4;
  const whole = Math.round(t);
  return Math.abs(t - whole) < 1e-9 ? whole % 4 : t;
}

/** A building the player places: it has no zone and costs what a ploppable does, where a grown building costs nothing. */
export function isPlacedEntry(entry: BuildingCatalogEntry): boolean {
  return entry.zone === undefined && entry.cost > 0;
}

/**
 * The yaw a placed kit stands at in a parcel frame: the side its street edge
 * is on at rotation 0 (south for most kits, north for a back-edge kit such as
 * an airport) turned to the frame's street edge.
 */
export function placedYawIn(frame: ParcelFrame, entry: BuildingCatalogEntry): number {
  const edge = edgeFrameOfParcel(frame);
  return frontSideOf(entry, 0, 0, 0, NO_SENSORS) === 'N' ? inwardYaw(edge) : outwardYaw(edge);
}

/** The pose of a placed building: its frame's, or the grid lot's. */
export function placedPoseOf(
  building: Pick<BuildingInstance, 'x' | 'z' | 'rotation' | 'frame'>,
  entry: BuildingCatalogEntry,
): PlacedPose {
  const lot = footprintForRotation(entry, building.rotation);
  if (!building.frame) {
    return {
      centerX: (building.x + lot.w / 2) * TILE_METERS,
      centerZ: (building.z + lot.d / 2) * TILE_METERS,
      yaw: building.rotation * QUARTER,
      turn: building.rotation,
      boundsW: lot.w * TILE_METERS,
      boundsD: lot.d * TILE_METERS,
    };
  }
  const wM = entry.footprint.w * TILE_METERS;
  const dM = entry.footprint.d * TILE_METERS;
  const centre = toWorld(building.frame, wM / 2, dM / 2);
  const yaw = placedYawIn(building.frame, entry);
  const c = Math.abs(Math.cos(yaw));
  const s = Math.abs(Math.sin(yaw));
  return {
    centerX: centre.x,
    centerZ: centre.z,
    yaw,
    turn: turnOfYaw(yaw),
    boundsW: wM * c + dM * s,
    boundsD: wM * s + dM * c,
  };
}
