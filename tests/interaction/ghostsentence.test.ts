import { describe, expect, it } from 'vitest';
import { MAP_SIZE } from '../../src/shared/constants';
import { RoadTier } from '../../src/shared/types';
import type { Command } from '../../src/shared/types';
import { roadRow, run, flatMap } from '../support/sim';
import { hover, click, makeRig, entryFor } from '../support/angledrig';

/*
 * A placed building is refused with a sentence. The ghost's chip must say the
 * same sentence the worker refuses the same spot with: over water, on a road
 * and on another building, for a 1x1 utility, a 2x2 civic kind and two
 * non-square ones, standing beside a grid road.
 */

const ROAD_Z = 128;
const KINDS = ['water-tower', 'police-station', 'fire-station-district', 'high-school'] as const;

/** A strip of water on the row beside the road at x 6..25 (a footprint at PARTIAL_X is part on it), and a pond block clear of it. */
const PARTIAL_X = 12;
const POND_X = 30;
const STEEP_X = 120;

function mapWithWater() {
  const map = flatMap();
  const wet = (x: number, z: number): void => {
    map.water[z * MAP_SIZE + x] = 1;
  };
  for (let x = 6; x < 26; x++) wet(x, ROAD_Z - 1);
  for (let z = ROAD_Z - 10; z < ROAD_Z; z++) for (let x = POND_X; x < POND_X + 8; x++) wet(x, z);
  // A chequerboard of 20 m steps: no footprint or slide in it stands on level ground.
  for (let z = ROAD_Z - 24; z < ROAD_Z; z++) {
    for (let x = STEEP_X - 8; x < STEEP_X + 14; x++)
      map.height[z * MAP_SIZE + x] = (x + z) % 2 ? 25 : 5;
  }
  return map;
}

const rig = makeRig(mapWithWater());
const road: Command = {
  kind: 'buildRoad',
  tier: RoadTier.TwoLane,
  tiles: roadRow(4, ROAD_Z, 245),
};
expect(run(rig.h, rig.seq++, [road]).ok).toBe(true);
rig.h.ticks(2);

interface Case {
  name: string;
  /** The origin x of the footprint; it stands flush north of the road unless `onRoad`. */
  x: number;
  onRoad?: boolean;
  /** A building of the same kind stands on the spot first. */
  occupied?: boolean;
}

const CASES: Case[] = [
  { name: 'part on water', x: PARTIAL_X },
  { name: 'wholly on water', x: POND_X },
  { name: 'on a road tile', x: 60, onRoad: true },
  { name: 'on another building', x: 90, occupied: true },
  { name: 'on steep ground', x: STEEP_X },
];

interface Said {
  ghost: string | undefined;
  worker: string;
  clickSent: string;
}

function say(kind: (typeof KINDS)[number], c: Case): Said {
  const e = entryFor(kind);
  const z = c.onRoad ? ROAD_Z : ROAD_Z - e.footprint.d;
  let standing: Command[] | null = null;
  if (c.occupied) {
    const ack = run(rig.h, rig.seq++, [
      { kind: 'placeBuilding', catalogId: kind, x: c.x, z, rotation: 0 },
    ]);
    expect(ack.ok, `${kind} stands first: ${ack.reason}`).toBe(true);
    standing = ack.inverse;
    rig.h.ticks(1);
  }
  rig.tm.setTool(`plop.${kind}` as never);
  const at = { x: c.x, z };
  const t = hover(rig, at);
  // The worker is asked the spot the pointer is on, upright.
  const ack = run(rig.h, rig.seq++, [
    { kind: 'placeBuilding', catalogId: kind, x: c.x, z, rotation: 0 },
  ]);
  if (ack.ok) run(rig.h, rig.seq++, ack.inverse);
  const clicked = click(rig, at);
  if (clicked.building) {
    run(rig.h, rig.seq++, rig.acks.at(-1)!.inverse);
    rig.h.ticks(1);
  }
  rig.tm.setTool('select' as never);
  if (standing) {
    run(rig.h, rig.seq++, standing);
    rig.h.ticks(1);
  }
  return {
    // A valid ghost over a spot the worker refuses has slid to free ground nearby, and its click stood there.
    ghost: t.valid ? (ack.ok ? 'ok' : clicked.building ? 'slid' : 'valid') : t.reason,
    worker: ack.ok ? 'ok' : (ack.reason ?? 'refused'),
    clickSent: clicked.sent ? (clicked.reason ?? 'stood') : 'nothing sent',
  };
}

describe('the ghost says the worker sentence for a refused placed building', () => {
  for (const c of CASES) {
    it(`${c.name}: every kind`, () => {
      const differ: string[] = [];
      let refused = 0;
      for (const kind of KINDS) {
        const said = say(kind, c);
        if (said.ghost !== 'slid') refused++;
        if (said.ghost !== 'slid' && said.ghost !== said.worker) {
          differ.push(
            `${kind}: ghost "${said.ghost}", worker "${said.worker}", click ${said.clickSent}`,
          );
        }
      }
      expect(differ).toEqual([]);
      // Not vacuous: at least one kind kept its footprint and the ghost refused it.
      if (!c.onRoad) expect(refused).toBeGreaterThan(0);
    });
  }
});
