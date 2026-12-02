import type { BuildingCatalogEntry } from '../shared/types';
import { TILE_METERS } from '../shared/constants';
import { footprintForRotation } from '../shared/footprint';
import { bodyMetresFor } from '../shared/floorarea';
import { findStreetFacingEdge, NO_STREETS, type StreetLookup } from './frontage';
import { garagePlanAt, lotPlanFor, lotPointToWorld, type GaragePlan } from './lotplan';
import { isApartmentEntry, isFarmEntry, isHouseEntry } from './archetypes';
import type { KerbSurroundings } from '../shared/kerblayout';

/** The kinds drawn as one volume at every level: a repair shop, a convenience store, a pharmacy, a machine shop, self-storage's rows, a bank, a medical office, a quick lube and a car wash. */
const ONE_VOLUME_KINDS: ReadonlySet<string> = new Set([
  'autorepair',
  'convenience',
  'pharmacy',
  'machineshop',
  'storage',
  'bank',
  'medicaloffice',
  'quicklube',
  'carwash',
]);

/**
 * How many stacked tiers a building's body is drawn as: its level, 1 to 3,
 * for a flat-roofed grown building; one for a ploppable, which has no level,
 * for a house, whose pitched roof has nowhere to step, for an apartment
 * block, which is one walk-up, one plate or one slab at every level, and for
 * a farm, whose buildings are its own kit.
 */
export function tierCountOf(entry: BuildingCatalogEntry): number {
  if (isHouseEntry(entry) || isFarmEntry(entry) || isApartmentEntry(entry)) return 1;
  // These low kinds are one volume at every level: a wider plate, not a taller stack.
  if (ONE_VOLUME_KINDS.has(entry.kind ?? '')) return 1;
  // A shop or restaurant that has gone up is one straight-walled body of its working storeys.
  if (entry.stacked && (entry.kind === 'shop' || entry.kind === 'restaurant')) return 1;
  return Math.min(3, Math.max(1, Math.round(entry.level ?? 1)));
}

/** The height of one tier of the body, which is what its window rows and bands are cut to. */
export function tierHeightOf(entry: BuildingCatalogEntry): number {
  return entry.height / tierCountOf(entry);
}

/**
 * How far a home's front wall stands behind the sidewalk (behind the
 * carriageway, on a road with no sidewalk): a front yard the longest car, 4.6
 * m, stands in without blocking the footway.
 */
export const HOUSE_FRONT_YARD_M = 5.5;

/**
 * World-meter body adjustments on its lot: where a suburban car park laid to
 * code (lotplan.ts) or a home's front yard moves the body, as a centre shift,
 * and span reductions, which no rule now makes. All zero for a body centred
 * on its lot.
 */
export interface FrontageSetback {
  /** Meters removed from the body's X span (E/W frontage road). */
  spanXM: number;
  /** Meters removed from the body's Z span (N/S frontage road). */
  spanZM: number;
  /** Meters added to the body's center X (moves the body away from the road). */
  centerXM: number;
  /** Meters added to the body's center Z (moves the body away from the road). */
  centerZM: number;
}

export const ZERO_FRONTAGE_SETBACK: FrontageSetback = {
  spanXM: 0,
  spanZM: 0,
  centerXM: 0,
  centerZM: 0,
};

/**
 * Where a building's body stands on its lot, as a shift from the lot's
 * centre. A suburban commercial or industrial body stands where its car park,
 * laid to code, leaves it room (lotplan.ts) — slid back or aside, never cut,
 * so the floor it is drawn with is the floor its figures come from. A
 * downtown block, and anything else, stands centred.
 *
 * A home slides to its front yard: see houseFrontShift. Pure.
 */
export function frontageSetbackFor(
  entry: BuildingCatalogEntry,
  x: number,
  z: number,
  roadAt: (tileX: number, tileZ: number) => boolean,
  street: StreetLookup = NO_STREETS,
  rotation: 0 | 1 | 2 | 3 = 0,
  kerb: KerbSurroundings | null = null,
): FrontageSetback {
  if (isHouseEntry(entry)) return houseFrontShift(entry, x, z, street, rotation);
  if (isFarmEntry(entry)) return ZERO_FRONTAGE_SETBACK;
  const plan = lotPlanFor(entry, x, z, roadAt, rotation, kerb);
  if (!plan) {
    // A dense block slides to the street line and leaves the lot's rear to its garage.
    const garage = garagePlanAt(entry, { x, z, rotation }, roadAt);
    if (!garage) return ZERO_FRONTAGE_SETBACK;
    const lot = footprintForRotation(entry, rotation);
    const at = garageBodyCentre(garage);
    return {
      spanXM: 0,
      spanZM: 0,
      centerXM: at.x - (x + lot.w / 2) * TILE_METERS,
      centerZM: at.z - (z + lot.d / 2) * TILE_METERS,
    };
  }

  const { body } = plan.layout;
  const centre = lotPointToWorld(plan.frame, (body.u0 + body.u1) / 2, (body.v0 + body.v1) / 2);
  const lot = footprintForRotation(entry, rotation);
  return {
    spanXM: 0,
    spanZM: 0,
    centerXM: centre.x - (x + lot.w / 2) * TILE_METERS,
    centerZM: centre.z - (z + lot.d / 2) * TILE_METERS,
  };
}

/** Where a dense block's body stands on its lot, in world metres: against the street line, its garage behind it. */
export function garageBodyCentre(plan: GaragePlan): { x: number; z: number } {
  const { body } = plan.garage;
  return lotPointToWorld(plan.frame, (body.u0 + body.u1) / 2, (body.v0 + body.v1) / 2);
}

/** The body's size along the map's x and z axes once the building is turned. */
export function worldBodyFor(
  entry: BuildingCatalogEntry,
  rotation: 0 | 1 | 2 | 3,
): { w: number; d: number } {
  const body = bodyMetresFor(entry);
  return rotation % 2 === 1 ? { w: body.d, d: body.w } : body;
}

/**
 * A home slides toward the street it fronts, whole, until its front wall
 * stands HOUSE_FRONT_YARD_M behind the sidewalk. The verge counts toward that
 * yard, since the home's lawn runs across it; where the verge alone is deeper,
 * the wall stops at the lot's edge, and it never passes the lot's back either.
 * A home fronting no street stays centred. Pure.
 */
function houseFrontShift(
  entry: BuildingCatalogEntry,
  x: number,
  z: number,
  street: StreetLookup,
  rotation: 0 | 1 | 2 | 3,
): FrontageSetback {
  const lot = footprintForRotation(entry, rotation);
  const edge = findStreetFacingEdge(x, z, lot.w, lot.d, street);
  const vergeM = edge ? street(edge.roadTileX, edge.roadTileZ)?.vergeM : undefined;
  if (!edge || vergeM === undefined) return ZERO_FRONTAGE_SETBACK;

  const alongDepth = edge.side === 'N' || edge.side === 'S';
  const lotDepthM = (alongDepth ? lot.d : lot.w) * TILE_METERS;
  const body = worldBodyFor(entry, rotation);
  const bodyDepthM = alongDepth ? body.d : body.w;
  const centredFrontM = (lotDepthM - bodyDepthM) / 2;
  const frontM = Math.min(lotDepthM - bodyDepthM, Math.max(0, HOUSE_FRONT_YARD_M - vergeM));
  const towardStreetM = centredFrontM - frontM;
  switch (edge.side) {
    case 'N':
      return { spanXM: 0, spanZM: 0, centerXM: 0, centerZM: -towardStreetM };
    case 'S':
      return { spanXM: 0, spanZM: 0, centerXM: 0, centerZM: towardStreetM };
    case 'E':
      return { spanXM: 0, spanZM: 0, centerXM: towardStreetM, centerZM: 0 };
    default: // 'W'
      return { spanXM: 0, spanZM: 0, centerXM: -towardStreetM, centerZM: 0 };
  }
}
