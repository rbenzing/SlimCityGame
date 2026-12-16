import { describe, expect, it } from 'vitest';
import { tileIndex } from '../../src/shared/constants';
import type { MiddleChoice } from '../../src/shared/roadprofile';
import { RoadFlow, RoadTier } from '../../src/shared/types';
import type { Command, GridState } from '../../src/shared/types';
import { roadBfsFrom } from '../../src/sim/services';
import { neighbours, roadCellsOf } from '../../src/world/roadnet';
import {
  column,
  pondAndDrain,
  roadRow,
  run,
  sandboxed,
  sixLaneCommands,
  type Harness,
} from '../support/sim';
import { guardRoadNetwork } from '../support/guard';

guardRoadNetwork();

/*
 * Power, water and sewage cross between the two halves of a corridor, divided
 * or not, as a main or a cable crosses under a real road; services, traffic and
 * the road graph still keep the halves apart, and neither do two motorway
 * carriageways, a ramp beside a motorway or a rail beside a street pass
 * utilities to each other.
 */

interface Internals {
  grid: GridState;
  recomputeUtilitiesNow(): void;
}
const inside = (h: Harness): Internals => h.sim as unknown as Internals;

/** A corridor down columns 40 and 41, tiles z 30 to 69. */
const NEAR = 40;
const FAR = 41;
const FIRST_Z = 30;
const LENGTH = 40;

const SECTIONS: ReadonlyArray<readonly [string, MiddleChoice | null]> = [
  ['an undivided corridor', 'none'],
  ['a divided corridor with a median', 'median'],
  ['a corridor of the default section', null],
];

type Half = 'near' | 'far';
/** The column just outside a half, where a source or a house stands. */
const outsideOf = (half: Half): number => (half === 'near' ? NEAR - 1 : FAR + 1);

/** The rotation that turns a building outside `half` to face the corridor. */
const facing = (half: Half): 0 | 1 | 2 | 3 => (half === 'near' ? 1 : 3);

/**
 * A corridor, with a water tower, a wind turbine and a sewer drain on a pond
 * beside `from` and a house beside the other half. Nothing else is laid, so
 * whatever reaches the other half crosses the corridor to do it.
 */
function townWith(middle: MiddleChoice | null, from: Half): { h: Harness; house: number } {
  const h = sandboxed();
  const source = outsideOf(from);
  // A pond and its drain stand clear of the corridor, with a pipe running to it.
  const sign = from === 'near' ? -1 : 1;
  const drainX = source + sign * 5;
  expect(run(h, 1, pondAndDrain({ x: drainX + sign, z: 45 }, { x: drainX, z: 45 })).ok).toBe(true);
  const pipe = roadRow(Math.min(source, drainX - sign), 45, 5);
  expect(run(h, 5, [{ kind: 'layWaterPipe', tiles: pipe, on: true }]).ok).toBe(true);
  const laid = run(h, 2, sixLaneCommands(column(NEAR, FIRST_Z, LENGTH), undefined, middle));
  expect(laid.ok, laid.reason).toBe(true);
  const sources: Command[] = [
    { kind: 'placeBuilding', catalogId: 'water-tower', x: source, z: 35, rotation: facing(from) },
    { kind: 'placeBuilding', catalogId: 'wind-turbine', x: source, z: 36, rotation: facing(from) },
  ];
  const sourced = run(h, 3, sources);
  expect(sourced.ok, sourced.reason).toBe(true);
  const other: Half = from === 'near' ? 'far' : 'near';
  const houseX = outsideOf(other);
  const placed = run(h, 4, [
    {
      kind: 'placeBuilding',
      catalogId: 'res-half-1',
      x: houseX,
      z: 55,
      rotation: facing(other),
    },
  ]);
  expect(placed.ok, placed.reason).toBe(true);
  inside(h).recomputeUtilitiesNow();
  return { h, house: tileIndex(houseX, 55) };
}

const tilesOf = (x: number): number[] =>
  Array.from({ length: LENGTH }, (_, i) => tileIndex(x, FIRST_Z + i));

describe.each(SECTIONS)('%s', (_name, middle) => {
  describe.each<[Half, Half]>([
    ['near', 'far'],
    ['far', 'near'],
  ])('with its supply on the %s half', (from, other) => {
    const column_ = (half: Half): number => (half === 'near' ? NEAR : FAR);

    it('carries power, water and sewage along the half it is joined to', () => {
      const { h } = townWith(middle, from);
      const g = inside(h).grid;
      for (const t of tilesOf(column_(from))) {
        expect(g.power[t], `power ${t}`).toBe(1);
        expect(g.watered[t], `water ${t}`).toBe(1);
        expect(g.sewered[t], `sewer ${t}`).toBe(1);
      }
    });

    it('hands all three across to the other half, along its whole length', () => {
      const { h } = townWith(middle, from);
      const g = inside(h).grid;
      for (const t of tilesOf(column_(other))) {
        expect(g.power[t], `power ${t}`).toBe(1);
        expect(g.watered[t], `water ${t}`).toBe(1);
        expect(g.sewered[t], `sewer ${t}`).toBe(1);
      }
    });

    it('serves a house that stands beside the other half only', () => {
      const { h, house } = townWith(middle, from);
      const g = inside(h).grid;
      expect(g.power[house]).toBe(1);
      expect(g.watered[house]).toBe(1);
      expect(g.sewered[house]).toBe(1);
    });
  });

  describe('keeps the two halves two roads', () => {
    const MID = FIRST_Z + 20;

    it('keeps each half’s auto-tile mask a straight run, and the cell graph apart', () => {
      const { h } = townWith(middle, 'near');
      const g = inside(h).grid;
      for (const x of [NEAR, FAR]) expect(g.roadMask[tileIndex(x, MID)]).toBe(1 | 4);
      const cells = roadCellsOf(g);
      expect(neighbours(cells, tileIndex(NEAR, MID))).not.toContain(tileIndex(FAR, MID));
      expect(neighbours(cells, tileIndex(FAR, MID))).not.toContain(tileIndex(NEAR, MID));
    });

    it('lets services reach no further than the road a vehicle could drive', () => {
      const { h } = townWith(middle, 'near');
      const g = inside(h).grid;
      const reached = roadBfsFrom(g, [tileIndex(NEAR, MID)], 30);
      expect(reached.has(tileIndex(NEAR, MID + 5))).toBe(true);
      for (const t of tilesOf(FAR)) expect(reached.has(t), `far half ${t}`).toBe(false);
    });
  });
});

describe('what is not a corridor still passes utilities to nothing beside it', () => {
  const turbineAt = (x: number, z: number): Command => ({
    kind: 'placeBuilding',
    catalogId: 'wind-turbine',
    x,
    z,
    rotation: 0,
  });
  const powerOn = (h: Harness, tiles: Array<{ x: number; z: number }>): number[] => {
    const g = inside(h).grid;
    return tiles.map((t) => g.power[tileIndex(t.x, t.z)] ?? 0);
  };

  it('two motorway carriageways side by side do not share power', () => {
    const h = sandboxed();
    const east = roadRow(41, 50, 15);
    const west = roadRow(41, 51, 15);
    expect(
      run(h, 1, [
        {
          kind: 'buildRoad',
          tier: RoadTier.Highway,
          tiles: east,
          flows: east.map(() => RoadFlow.East),
        },
        {
          kind: 'buildRoad',
          tier: RoadTier.Highway,
          tiles: west,
          flows: west.map(() => RoadFlow.West),
        },
      ]).ok,
    ).toBe(true);
    expect(run(h, 2, [turbineAt(40, 50)]).ok).toBe(true);
    inside(h).recomputeUtilitiesNow();
    expect(powerOn(h, east).every((p) => p === 1)).toBe(true);
    expect(powerOn(h, west)).toEqual(west.map(() => 0));
  });

  it('a ramp running beside a motorway it does not join is not powered by it', () => {
    const h = sandboxed();
    // The ramp runs past both ends of the motorway's four tiles, so neither of
    // its own ends meets the motorway.
    const motorway = roadRow(41, 50, 4);
    const ramp = roadRow(36, 51, 14);
    expect(run(h, 1, [{ kind: 'buildRoad', tier: RoadTier.Highway, tiles: motorway }]).ok).toBe(
      true,
    );
    expect(run(h, 2, [{ kind: 'buildRoad', tier: RoadTier.Ramp, tiles: ramp }]).ok).toBe(true);
    expect(run(h, 3, [turbineAt(43, 49)]).ok).toBe(true);
    inside(h).recomputeUtilitiesNow();
    expect(powerOn(h, motorway).every((p) => p === 1)).toBe(true);
    expect(powerOn(h, ramp)).toEqual(ramp.map(() => 0));
  });

  it('a rail track beside a street is not powered by it', () => {
    const h = sandboxed();
    const street = roadRow(41, 50, 15);
    const rail = roadRow(41, 51, 15);
    expect(
      run(h, 1, [
        { kind: 'buildRoad', tier: RoadTier.TwoLane, tiles: street },
        { kind: 'buildRoad', tier: RoadTier.RailTrack, tiles: rail },
      ]).ok,
    ).toBe(true);
    expect(run(h, 2, [turbineAt(40, 50)]).ok).toBe(true);
    inside(h).recomputeUtilitiesNow();
    expect(powerOn(h, street).every((p) => p === 1)).toBe(true);
    expect(powerOn(h, rail)).toEqual(rail.map(() => 0));
  });
});
