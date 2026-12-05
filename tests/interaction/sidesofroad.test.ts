import { describe, expect, it } from 'vitest';
import { footprintForRotation } from '../../src/shared/footprint';
import { RoadTier } from '../../src/shared/types';
import type { BuildingCatalogEntry, Command, TilePoint } from '../../src/shared/types';
import { catalog, roadRow, column, run } from '../support/sim';
import { hover, click, makeRig, type Rig } from '../support/angledrig';

/*
 * A placeable building stands on either side of a straight grid road. Every
 * catalog entry the player places (zoned kinds, and kinds that need a track or
 * the water, aside) is asked on the north and south of an east-west road and
 * the west and east of a north-south one, at each turn, by the worker's own
 * placeBuilding and by the tool the player drives (ghost, turn key, click).
 */

const ROAD_Z = 128;
const ROAD_X = 128;
const FROM = 4;
const LEN = 245;
const ROTATIONS = [0, 1, 2, 3] as const;
type Side = 'N' | 'S' | 'W' | 'E';
const SIDES: readonly Side[] = ['N', 'S', 'W', 'E'];

/** Bus stops are sidewalk furniture, placed by the stop tool on the street itself, not beside it. */
const placed = catalog.filter(
  (e) =>
    e.zone === undefined &&
    e.requiresAdjacent === undefined &&
    !e.retired &&
    !e.id.startsWith('bus-stop'),
);

/** A map with one straight road: east-west for the N and S sides, north-south for W and E. */
function rigWithRoad(eastWest: boolean): Rig {
  const rig = makeRig();
  const road: Command = {
    kind: 'buildRoad',
    tier: RoadTier.TwoLane,
    tiles: eastWest ? roadRow(FROM, ROAD_Z, LEN) : column(ROAD_X, FROM, LEN),
  };
  expect(run(rig.h, rig.seq++, [road]).ok).toBe(true);
  rig.h.ticks(2);
  return rig;
}

/** The origin of a w x d footprint standing flush on `side` of the road. */
function originOf(side: Side, w: number, d: number): TilePoint {
  switch (side) {
    case 'N':
      return { x: 12, z: ROAD_Z - d };
    case 'S':
      return { x: 12, z: ROAD_Z + 1 };
    case 'W':
      return { x: ROAD_X - w, z: 12 };
    case 'E':
      return { x: ROAD_X + 1, z: 12 };
  }
}

interface Row {
  id: string;
  side: Side;
  byCommand: Record<number, string>;
  byTool: string;
}

function tryCommand(
  rig: Rig,
  e: BuildingCatalogEntry,
  side: Side,
  rotation: 0 | 1 | 2 | 3,
): string {
  const { w, d } = footprintForRotation(e, rotation);
  const at = originOf(side, w, d);
  const ack = run(rig.h, rig.seq++, [
    { kind: 'placeBuilding', catalogId: e.id, x: at.x, z: at.z, rotation },
  ]);
  if (!ack.ok) return ack.reason ?? 'refused';
  run(rig.h, rig.seq++, ack.inverse);
  rig.h.ticks(1);
  return 'ok';
}

/** The pointer tiles on `side` from the road out to one footprint's length, along the road at tile 12. */
function pointersOn(side: Side, reach: number): TilePoint[] {
  const out: TilePoint[] = [];
  for (let i = 1; i <= reach + 2; i++) {
    if (side === 'N') out.push({ x: 12, z: ROAD_Z - i });
    if (side === 'S') out.push({ x: 12, z: ROAD_Z + i });
    if (side === 'W') out.push({ x: ROAD_X - i, z: 12 });
    if (side === 'E') out.push({ x: ROAD_X + i, z: 12 });
  }
  return out;
}

/**
 * The tool as the player drives it: the pointer on each tile in reach of the
 * road on `side`, the ghost as it stands with no key pressed. A click on the
 * first valid ghost must stand the building. 'ok' when one does, else the
 * refusal sentence the chip shows at the pointer nearest the road.
 */
function tryTool(rig: Rig, e: BuildingCatalogEntry, side: Side): string {
  rig.tm.setTool(`plop.${e.id}` as never);
  let result = '';
  const reach = Math.max(e.footprint.w, e.footprint.d);
  for (const [i, at] of pointersOn(side, reach).entries()) {
    const t = hover(rig, at);
    if (i === 0) result = t.valid ? 'ok' : (t.reason ?? 'invalid');
    if (!t.valid) continue;
    const c = click(rig, at);
    if (c.building) {
      run(rig.h, rig.seq++, rig.acks.at(-1)!.inverse);
      rig.h.ticks(1);
      result = 'ok';
    } else result = `click:${c.reason ?? 'nothing sent'}`;
    break;
  }
  if (result !== 'ok') {
    // The turn key: how many pointer tiles stand a valid ghost once the player has turned it.
    let turned = 0;
    for (const at of pointersOn(side, reach)) {
      for (let press = 1; press <= 3; press++) {
        hover(rig, at);
        rig.tm.rotatePlop();
        if (rig.previews.at(-1)?.valid === true) {
          turned++;
          break;
        }
      }
    }
    result += ` (R stands it at ${turned} pointer tiles)`;
  }
  rig.tm.setTool('select' as never);
  return result;
}

describe('a placed building stands on either side of a grid road', () => {
  const eastWest = rigWithRoad(true);
  const northSouth = rigWithRoad(false);
  const rows: Row[] = [];
  for (const e of placed) {
    for (const side of SIDES) {
      const rig = side === 'N' || side === 'S' ? eastWest : northSouth;
      const byCommand: Record<number, string> = {};
      for (const r of ROTATIONS) byCommand[r] = tryCommand(rig, e, side, r);
      rows.push({ id: e.id, side, byCommand, byTool: tryTool(rig, e, side) });
    }
  }

  it('names every kind that stands on one side of a road and not the other', () => {
    const kinds = [...new Set(rows.map((r) => r.id))];
    const lopsided: string[] = [];
    for (const id of kinds) {
      const mine = rows.filter((r) => r.id === id);
      const ok = (r: Row): boolean => r.byTool === 'ok';
      const pair = (a: Side, b: Side): boolean =>
        ok(mine.find((r) => r.side === a)!) !== ok(mine.find((r) => r.side === b)!);
      if (pair('N', 'S') || pair('W', 'E')) {
        lopsided.push(
          `${id}: ` +
            mine
              .map(
                (r) =>
                  `${r.side}[cmd ${ROTATIONS.map((x) => (r.byCommand[x] === 'ok' ? x : '-')).join('')}; tool ${r.byTool}]`,
              )
              .join(' '),
        );
      }
    }
    expect(lopsided).toEqual([]);
  });

  it('stands by the worker on every side at some turn', () => {
    const bad = rows.filter((r) => !ROTATIONS.some((x) => r.byCommand[x] === 'ok'));
    expect(bad.map((r) => `${r.id} ${r.side}: ${r.byCommand[0]}`)).toEqual([]);
  });
});
