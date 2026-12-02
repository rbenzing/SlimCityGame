import { beforeAll, describe, expect, it } from 'vitest';
import { RoadTier } from '../../src/shared/types';
import type { BuildingInstance } from '../../src/shared/types';
import { PLACEMENT_REFUSALS } from '../../src/shared/placement';
import { presetProfileForTier, profileWidth } from '../../src/shared/roadprofile';
import { roadRow, run } from '../support/sim';
import { click, hover, layRoad, makeRig, tileOfM, type Rig } from '../support/angledrig';
import {
  civicCrossingGaps,
  freeRoadLines,
  measure,
  type Measure,
  type RoadLine,
} from '../support/angledmeasure';
import { growRun, type GrownRun } from '../support/angledgrow';

/*
 * A player lays straight roads off the grid at any angle and expects two
 * things of them. A building placed beside one is accepted, turned to face it,
 * clear of its footway and joined to it by its drive; and a zoned stretch
 * beside one fills with parcels that face it, as the same stretch beside a
 * street on the grid does. Each test states one of those expectations; the
 * ones the game does not meet today fail.
 */

const DEG = Math.PI / 180;
const ANGLES = [30, 45] as const;
const HALF_M = profileWidth(presetProfileForTier(RoadTier.TwoLane)) / 2;
/** The drive's kerb end may stand this far off the kerb line. */
const DRIVE_REACH_M = 1.3;
/** A front within this many degrees of the road's heading faces it. */
const FACING_DEG = 5;
const P0 = { x: 1003, z: 1007 };
const GRID_P0 = { x: 1003, z: 1070 };

/** One building of each family a player places beside a street: services, utilities, a park and a depot. */
const CIVIC = [
  'police-station',
  'fire-station',
  'clinic',
  'school',
  'water-tower',
  'small-park',
  'bus-depot',
  'substation',
] as const;

interface Placement {
  id: string;
  building: BuildingInstance | null;
  /** What the ghost said at each tile tried, by sentence. */
  refusals: Map<string, number>;
  measure: Measure | null;
}

/**
 * Walks the pointer out from the kerb on both sides and along the road, as a
 * player looks for a spot, and clicks the first tile the ghost shows valid.
 */
function placeBeside(
  rig: Rig,
  id: string,
  heading: number,
  origin: { x: number; z: number },
  lines: RoadLine[],
): Placement {
  const refusals = new Map<string, number>();
  rig.tm.setTool(`plop.${id}` as never);
  for (const along of [120, 80, 160]) {
    for (const side of [1, -1]) {
      for (let off = HALF_M; off <= HALF_M + 60; off += 2) {
        const x = origin.x + along * Math.cos(heading) - Math.sin(heading) * off * side;
        const z = origin.z + along * Math.sin(heading) + Math.cos(heading) * off * side;
        const tile = { x: tileOfM(x), z: tileOfM(z) };
        const seen = hover(rig, tile);
        if (!seen.valid) {
          const said = seen.reason ?? 'no sentence';
          refusals.set(said, (refusals.get(said) ?? 0) + 1);
          continue;
        }
        const placed = click(rig, tile);
        if (placed.building) {
          const roadAt = (tx: number, tz: number): boolean =>
            rig.mirror.roadTier[tz * rig.mirror.size + tx] !== RoadTier.None;
          const result = {
            id,
            building: placed.building,
            refusals,
            measure: measure(placed.building, lines, roadAt),
          };
          // Cleared again, so the next kind finds the same open ground.
          run(rig.h, rig.seq++, rig.acks.at(-1)!.inverse);
          return result;
        }
      }
    }
  }
  return { id, building: null, refusals, measure: null };
}

const said = (p: Placement): string =>
  [...p.refusals].map(([sentence, n]) => `"${sentence}" x${n}`).join(', ');

/** The ids of the placements that fail `ok`, each with what the ghost said where it was not placed. */
function failing(placements: Placement[], ok: (m: Measure) => boolean): string[] {
  return placements
    .filter((p) => p.measure === null || !ok(p.measure))
    .map((p) =>
      p.building ? `${p.id} (measured ${JSON.stringify(p.measure)})` : `${p.id}: ${said(p)}`,
    );
}

describe('a street on the grid takes the same buildings (control)', () => {
  let placements: Placement[] = [];
  beforeAll(() => {
    const rig = makeRig();
    run(rig.h, rig.seq++, [
      { kind: 'buildRoad', tier: RoadTier.TwoLane, tiles: roadRow(50, 53, 14) },
    ]);
    rig.h.ticks(2);
    const lines: RoadLine[] = [
      {
        samples: [
          { x: GRID_P0.x, z: GRID_P0.z },
          { x: GRID_P0.x + 280, z: GRID_P0.z },
        ],
        half: HALF_M,
      },
    ];
    placements = CIVIC.map((id) => placeBeside(rig, id, 0, GRID_P0, lines));
  });

  it('accepts every civic building beside it', () => {
    expect(placements.filter((p) => p.building === null).map((p) => p.id)).toEqual([]);
  });
});

describe.each(ANGLES)('a road laid at %i degrees off the grid', (angle) => {
  const heading = angle * DEG;
  let rig: Rig;
  let lines: RoadLine[];
  let placements: Placement[] = [];

  beforeAll(() => {
    rig = makeRig();
    const ok = layRoad(rig, RoadTier.TwoLane, P0, {
      x: P0.x + 240 * Math.cos(heading),
      z: P0.z + 240 * Math.sin(heading),
    });
    expect(ok).toBe(true);
    rig.h.ticks(2);
    lines = freeRoadLines(rig);
    placements = CIVIC.map((id) => placeBeside(rig, id, heading, P0, lines));
  });

  describe('a building placed beside it', () => {
    it('is accepted: a civic building of every family stands where the ghost shows it valid', () => {
      expect(
        placements.filter((p) => p.building === null).map((p) => `${p.id}: ${said(p)}`),
      ).toEqual([]);
    });

    it('is turned to face the road, its front within 5 degrees of the road and nearer it than its back', () => {
      expect(failing(placements, (m) => m.facingDeg <= FACING_DEG && m.frontToRoad)).toEqual([]);
    });

    it('stands clear of the footway: no part of its footprint is inside the right-of-way', () => {
      expect(failing(placements, (m) => m.clearance >= -0.05)).toEqual([]);
    });

    it('joins its drive to the road: the drive reaches the kerb line', () => {
      // A civic kit has no lot-plan drive; its crossings are what meet the kerb. A kind
      // with neither a crossing nor a drive would pass nothing, so it fails.
      const bad = placements
        .filter((p) => {
          if (!p.building) return true;
          const gaps = civicCrossingGaps(p.building, lines);
          if (p.measure?.driveKerbGap != null) gaps.push(p.measure.driveKerbGap);
          return gaps.length === 0 || gaps.some((g) => Math.abs(g) > DRIVE_REACH_M);
        })
        .map((p) => p.id);
      expect(bad).toEqual([]);
    });
  });

  describe('the ghost beside it', () => {
    it('never says a street is missing, with the street a few metres off', () => {
      rig.tm.setTool('plop.water-tower' as never);
      const sentences = new Set<string>();
      for (const side of [1, -1]) {
        // As far as the kerb is in reach (a tower's depth plus a tile), less the pointer's tile.
        for (let off = HALF_M; off <= HALF_M + 20; off += 2) {
          const x = P0.x + 120 * Math.cos(heading) - Math.sin(heading) * off * side;
          const z = P0.z + 120 * Math.sin(heading) + Math.cos(heading) * off * side;
          const seen = hover(rig, { x: tileOfM(x), z: tileOfM(z) });
          if (!seen.valid && seen.reason) sentences.add(seen.reason);
        }
      }
      expect(sentences).not.toContain(PLACEMENT_REFUSALS.needsStreet);
    });
  });
});

describe('a stretch zoned beside a road off the grid', () => {
  const grown = new Map<number | 'grid', GrownRun>();
  beforeAll(() => {
    grown.set('grid', growRun('grid', RoadTier.TwoLane, 'zone.resLow', 'zone.comLow', 6000));
    for (const angle of ANGLES)
      grown.set(angle, growRun(angle, RoadTier.TwoLane, 'zone.resLow', 'zone.comLow', 6000));
  }, 900_000);

  describe.each(ANGLES)('at %i degrees, 200 m of kerb', (angle) => {
    const at = (): GrownRun => grown.get(angle)!;
    const control = (): GrownRun => grown.get('grid')!;
    const buildings = (): Measure[] =>
      [at().plus, at().minus].flatMap((s) => s.buildings).filter((m) => m.arc[0] >= 12);

    it('takes the zone tool: tiles beside the road are painted', () => {
      expect(at().plus.tilesZoned).toBeGreaterThan(0);
      expect(at().minus.tilesZoned).toBeGreaterThan(0);
    });

    it('cuts as many parcels as a grid street does over the same length, where the ground holds the tiles', () => {
      // A parcel claims the tiles whose centres it holds, so a kerb whose
      // band holds fewer zoned centres than the grid's parcels cuts only those.
      for (const side of ['plus', 'minus'] as const) {
        expect(at()[side].parcels).toBeGreaterThanOrEqual(
          Math.min(control()[side].parcels - 1, at()[side].centres),
        );
      }
    });

    it('turns every building to face the road', () => {
      expect(buildings().length).toBeGreaterThan(0);
      for (const m of buildings()) {
        expect(m.facingDeg, `${m.kind} ${m.id}`).toBeLessThanOrEqual(FACING_DEG);
        expect(m.frontToRoad, `${m.kind} ${m.id}`).toBe(true);
      }
    });

    it('keeps every building off the road and its footway', () => {
      for (const m of buildings())
        expect(m.clearance, `${m.kind} ${m.id}`).toBeGreaterThanOrEqual(-0.05);
    });

    it('reaches the kerb with every drive', () => {
      for (const m of buildings()) {
        if (m.driveKerbGap === null) continue;
        expect(Math.abs(m.driveKerbGap), `${m.kind} ${m.id}`).toBeLessThanOrEqual(DRIVE_REACH_M);
      }
    });

    it('stands no building on its neighbour', () => {
      expect(at().overlaps).toEqual([]);
    });

    it('leaves no more kerb uncut than a grid street does, a lot aside, where the ground holds the tiles', () => {
      const uncut = (r: GrownRun): number => r.plus.uncutM + r.minus.uncutM;
      // 20 m of kerb for each parcel the band holds too few centres to cut.
      const short = (side: 'plus' | 'minus'): number =>
        Math.max(0, control()[side].parcels - at()[side].centres);
      expect(uncut(at())).toBeLessThanOrEqual(
        uncut(control()) + 20 + 20 * (short('plus') + short('minus')),
      );
    });
  });
});
