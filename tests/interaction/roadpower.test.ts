import { describe, expect, it } from 'vitest';
import { tileIndex } from '../../src/shared/constants';
import { isPresetProfileId, presetProfileForTier } from '../../src/shared/roadprofile';
import { culDeSacAtEnd, culDeSacCommands } from '../../src/shared/culdesac';
import { roundaboutAtJunction, roundaboutCommands } from '../../src/shared/roundabout';
import { roundaboutGroundOf } from '../../src/world/roundabouts';
import { RoadTier } from '../../src/shared/types';
import type { Command, GridState } from '../../src/shared/types';
import {
  column,
  latestSaveGrid,
  roadRow,
  run,
  sandboxed,
  send,
  sixLaneCommands,
  type Harness,
} from '../support/sim';
import { guardRoadNetwork } from '../support/guard';

guardRoadNetwork();

/*
 * A command that changes the streets changes where power and water reach. The
 * town is told in the drain that applied the command, paused or running, not
 * ten ticks later (and never, while paused).
 */

interface Internals {
  grid: GridState;
  tickNo: number;
  recomputeUtilitiesNow(): void;
}
const inside = (h: Harness): Internals => h.sim as unknown as Internals;

const Z = 50;
const FIRST = 40;
const turbine: Command = {
  kind: 'placeBuilding',
  catalogId: 'wind-turbine',
  x: FIRST - 1,
  z: Z,
  rotation: 0,
};
const saved = (h: Harness): GridState => {
  h.sim.handleMessage({ type: 'requestSave' });
  return latestSaveGrid(h);
};

/** A powered street along row 50 from x 40, `len` tiles, a turbine at its west end. */
function powered(len: number, cross = false): Harness {
  const h = sandboxed();
  expect(
    run(h, 1, [{ kind: 'buildRoad', tier: RoadTier.TwoLane, tiles: roadRow(FIRST, Z, len) }]).ok,
  ).toBe(true);
  if (cross) {
    expect(
      run(h, 3, [
        { kind: 'buildRoad', tier: RoadTier.TwoLane, tiles: column(FIRST + 10, Z - 10, 21) },
      ]).ok,
    ).toBe(true);
  }
  expect(run(h, 2, [turbine]).ok).toBe(true);
  inside(h).recomputeUtilitiesNow();
  return h;
}

const poweredRoadTiles = (h: Harness): number => {
  const g = inside(h).grid;
  let n = 0;
  for (let i = 0; i < g.power.length; i++) if (g.roadTier[i] !== 0 && g.power[i] !== 0) n++;
  return n;
};

/** How many tiles the three coverage layers would change if worked out now. */
function staleTiles(h: Harness): number {
  const g = inside(h).grid;
  const before = [g.power.slice(), g.watered.slice(), g.sewered.slice()];
  inside(h).recomputeUtilitiesNow();
  const after = [g.power, g.watered, g.sewered];
  let n = 0;
  for (let k = 0; k < before.length; k++) {
    for (let i = 0; i < before[k]!.length; i++) if (before[k]![i] !== after[k]![i]) n++;
  }
  return n;
}

const east = (x: number, len: number, tier: RoadTier = RoadTier.TwoLane): Command => ({
  kind: 'buildRoad',
  tier,
  tiles: roadRow(x, Z, len),
});

const groundOf = (h: Harness): ReturnType<typeof roundaboutGroundOf> => {
  const g = saved(h);
  return roundaboutGroundOf(
    g,
    (x, z) => g.junctionControl[tileIndex(x, z)] ?? 0,
    (id) => (isPresetProfileId(id) ? presetProfileForTier(id as RoadTier) : null),
  );
};

interface Case {
  name: string;
  /** Street length laid before the command. */
  len: number;
  /** A street crosses the first at x 50 before the command. */
  cross?: true;
  act: (h: Harness) => Command[];
}

const cases: Case[] = [
  { name: 'a grid road extending the street', len: 10, act: () => [east(FIRST + 10, 6)] },
  {
    name: 'a grid rectangle beside the street',
    len: 10,
    act: () => [
      {
        kind: 'buildRoad',
        tier: RoadTier.TwoLane,
        tiles: roadRow(FIRST, Z + 1, 6).concat(roadRow(FIRST, Z + 2, 6)),
      },
    ],
  },
  {
    name: 'a six-lane corridor out of the street',
    len: 10,
    act: () => sixLaneCommands(roadRow(FIRST + 10, Z, 6)),
  },
  {
    name: 'a cul-de-sac beyond the street end',
    len: 10,
    act: (h) =>
      culDeSacCommands(
        culDeSacAtEnd({ x: FIRST + 9, z: Z }, true, true, groundOf(h)),
        RoadTier.TwoLane,
      ),
  },
  {
    name: 'an elevated road out of the street',
    len: 10,
    act: () => [{ ...east(FIRST + 10, 6), elevation: 6 }],
  },
  {
    name: 'a rail track out of the street',
    len: 10,
    act: () => [east(FIRST + 10, 6, RoadTier.RailTrack)],
  },
  {
    name: 'a tram track out of the street',
    len: 10,
    act: () => [east(FIRST + 10, 6, RoadTier.Tram)],
  },
  {
    name: 'a bulldoze across the street',
    len: 20,
    act: () => [{ kind: 'bulldoze', tiles: [{ x: FIRST + 5, z: Z }] }],
  },
  {
    name: 'an upgrade in place',
    len: 10,
    act: () => [{ ...east(FIRST, 10, RoadTier.Avenue), replace: true }],
  },
];

const roundabout: Case = {
  name: 'a roundabout on a crossing',
  len: 21,
  cross: true,
  act: (h) => {
    const plan = roundaboutAtJunction({ x: FIRST + 10, z: Z }, true, true, groundOf(h));
    return roundaboutCommands(plan, RoadTier.TwoLane);
  },
};

/** Sets the speed, lets the sim reach a tick whose number is not a cadence tick. */
function ready(h: Harness, speed: 0 | 1): void {
  h.sim.handleMessage({ type: 'setSpeed', speed });
  if (speed === 1) while (inside(h).tickNo % 10 !== 1) h.ticks(1);
}

const settle = (h: Harness, seq: number, commands: Command[]): void => {
  send(h, seq, commands);
  h.ticks(1);
};

describe.each([0, 1] as const)('a street command at speed %i', (speed) => {
  describe.each([...cases, roundabout])('$name', (c) => {
    it('leaves no utility stale once its batch has drained', () => {
      const h = powered(c.len, c.cross);
      ready(h, speed);
      const commands = c.act(h);
      settle(h, 10, commands);
      const ack = h.ackFor(10)!;
      expect(ack.ok, ack.reason).toBe(true);
      expect(staleTiles(h)).toBe(0);
    });

    it('leaves none stale after its undo either', () => {
      const h = powered(c.len, c.cross);
      ready(h, speed);
      settle(h, 10, c.act(h));
      const ack = h.ackFor(10)!;
      expect(ack.ok, ack.reason).toBe(true);
      inside(h).recomputeUtilitiesNow();
      settle(h, 11, ack.inverse);
      expect(h.ackFor(11)!.ok).toBe(true);
      expect(staleTiles(h)).toBe(0);
    });
  });
});

describe('the street a player extends', () => {
  const lamps = (h: Harness): number => poweredRoadTiles(h);

  it('is powered in the same drain while paused', () => {
    const h = powered(10);
    const before = lamps(h);
    ready(h, 0);
    settle(h, 10, [east(FIRST + 10, 6)]);
    expect(lamps(h)).toBe(before + 6);
  });

  it('is powered on the tick that laid it, whatever the tick number', () => {
    for (let phase = 1; phase <= 10; phase++) {
      const h = powered(10);
      const before = lamps(h);
      ready(h, 1);
      while (inside(h).tickNo % 10 !== phase % 10) h.ticks(1);
      send(h, 10, [east(FIRST + 10, 6)]);
      h.ticks(1);
      expect(lamps(h), `phase ${phase}`).toBe(before + 6);
    }
  });

  it('an unrelated street far from any source stays unpowered and free of churn', () => {
    const h = powered(10);
    ready(h, 0);
    settle(h, 10, [{ kind: 'buildRoad', tier: RoadTier.TwoLane, tiles: column(100, 100, 5) }]);
    expect(poweredRoadTiles(h)).toBe(10);
  });
});
