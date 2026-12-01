/**
 * What one building's driveway contributes to the street, worked out once from
 * one lot plan: the road tiles its drive crosses, the cuts it makes on the
 * kerb, and the discs kerb furniture must keep out of. Pure: the renderers it
 * needs are handed in as functions.
 */
import type { BuildingCatalogEntry, BuildingInstance } from '../shared/types';
import type { KerbSurroundings, TileDriveCut } from '../shared/kerblayout';
import { civicCutTiles, civicSiteFor, type KitSensors } from './civiccrossing';
import type { StreetLookup } from './frontage';
import { driveRoadTiles, frontageKeepClear, homeDriveCuts, planHouseGround } from './houselot';
import { lotPlanAt, type KerbCreditOf, type LotPlan } from './lotplan';
import { curbCutsOf, curbCutTileOf, drivePlanOf } from './parked';
import type { KeepClearDisc } from './roadsidespace';

/** What a lot's driveway contributes: a road tile it crosses, or its cut on a kerb, or a disc to keep clear. */
export type DriveSite =
  | { key: number; cut: null; disc: null }
  | { key: null; cut: TileDriveCut; disc: null }
  | { key: null; cut: null; disc: KeepClearDisc };

/** Everything a drive is laid against. */
export interface DriveWorld {
  catalogById: ReadonlyMap<string, BuildingCatalogEntry>;
  roadAt: (tileX: number, tileZ: number) => boolean;
  kerb: KerbSurroundings | null;
  kerbCreditOf: KerbCreditOf | null;
  street: StreetLookup;
  sensors: KitSensors;
  /** The street tiles a tram depot's lead crosses, for any other building none. */
  leadTiles: (building: BuildingInstance) => { x: number; z: number }[];
  /** The discs a lot's walk holds clear across the verge, from the building's lot plan. */
  clearDiscs: (building: BuildingInstance, lot: LotPlan | null) => KeepClearDisc[];
}

const tileKey = (tile: { x: number; z: number }): number => tile.x * 100_000 + tile.z;

/** The sites one building's drive makes, its lot plan worked out once for every reader. */
export function driveSitesOf(inst: BuildingInstance, world: DriveWorld): DriveSite[] {
  const entry = world.catalogById.get(inst.catalogId);
  if (!entry) return [];
  const { roadAt, kerb, kerbCreditOf, street } = world;
  const lot = lotPlanAt(entry, inst, roadAt, kerb, kerbCreditOf);
  const plan = drivePlanOf(entry, lot);
  const keys: number[] = [];
  const cuts: TileDriveCut[] = curbCutsOf(plan, entry, inst);
  const cut = curbCutTileOf(plan, inst, roadAt);
  if (cut) keys.push(tileKey(cut));
  const civic = civicSiteFor(entry, inst, street, world.sensors);
  if (civic) {
    for (const tile of civicCutTiles(civic, street)) keys.push(tileKey(tile));
  }
  // A tram depot's lead lies on a paved apron over the street tiles it crosses.
  for (const tile of world.leadTiles(inst)) keys.push(tileKey(tile));
  const home = planHouseGround(inst, entry, roadAt, street);
  if (home) {
    for (const tile of driveRoadTiles(inst, entry, home)) keys.push(tileKey(tile));
    cuts.push(...homeDriveCuts(inst, entry, home));
  }
  return [
    ...keys.map((key): DriveSite => ({ key, cut: null, disc: null })),
    ...cuts.map((c): DriveSite => ({ key: null, cut: c, disc: null })),
    ...[...(home ? frontageKeepClear(inst, home) : []), ...world.clearDiscs(inst, lot)].map(
      (disc): DriveSite => ({ key: null, cut: null, disc }),
    ),
  ];
}
