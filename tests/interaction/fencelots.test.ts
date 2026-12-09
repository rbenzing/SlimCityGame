import { describe, expect, it } from 'vitest';
import { RoadTier } from '../../src/shared/types';
import { presetProfileForTier, profileWidth } from '../../src/shared/roadprofile';
import { entryOf, run, standingBuildings } from '../support/sim';
import { brush, entryFor, layRoad, type Rig } from '../support/angledrig';
import { JOIN, layTown } from '../support/angledgrow';
import { footprintOf, sharedArea } from '../support/angledmeasure';
import { readYards } from '../support/yardmeasure';

/*
 * A home's fence beside a shop or a civic building, on a grid street and on a
 * road off the grid: the fence stands on the home's own line, outside every
 * other building's lot, and still stands beside the neighbour.
 */

const DEG = Math.PI / 180;
const HALF = profileWidth(presetProfileForTier(RoadTier.TwoLane)) / 2;
const STEP_M = 0.25;
/** A fence panel's own half thickness: the line it stands on may touch a lot's edge. */
const TOLERANCE_M = 0.05;
/** A fence this near a neighbour's lot stands beside it. */
const BESIDE_M = 1;

type Pt = { x: number; z: number };

/** How far inside a convex quad a point stands; zero or less is outside, minus its distance to the nearest edge line. */
function depthIn(p: Pt, quad: readonly Pt[]): number {
  const turn =
    (quad[1]!.x - quad[0]!.x) * (quad[2]!.z - quad[0]!.z) -
    (quad[1]!.z - quad[0]!.z) * (quad[2]!.x - quad[0]!.x);
  let least = Infinity;
  for (let i = 0; i < quad.length; i++) {
    const a = quad[i]!;
    const b = quad[(i + 1) % quad.length]!;
    const ex = b.x - a.x;
    const ez = b.z - a.z;
    const side = (ex * (p.z - a.z) - ez * (p.x - a.x)) / Math.hypot(ex, ez);
    least = Math.min(least, turn > 0 ? side : -side);
  }
  return least;
}

interface Reach {
  home: string;
  neighbour: string;
  /** The deepest a fence point stands inside the neighbour's lot, metres; negative is outside. */
  deepestM: number;
}

/** Every home's trimmed fence against the lot rectangle of every other standing building. */
function reaches(rig: Rig): Reach[] {
  const { readings } = readYards(rig);
  const others = [...standingBuildings(rig.h).values()];
  const out: Reach[] = [];
  for (const r of readings) {
    for (const o of others) {
      if (o.id === r.id) continue;
      const quad = footprintOf(o, entryOf(o)).corners;
      let deepestM = -Infinity;
      for (const { a, b } of r.fenceWorld) {
        const len = Math.hypot(b.x - a.x, b.z - a.z);
        for (let t = 0; t <= len; t += STEP_M) {
          const k = len === 0 ? 0 : t / len;
          deepestM = Math.max(
            deepestM,
            depthIn({ x: a.x + (b.x - a.x) * k, z: a.z + (b.z - a.z) * k }, quad),
          );
        }
      }
      out.push({
        home: `${r.kind}@${r.x},${r.z}`,
        neighbour: `${o.catalogId}@${o.x},${o.z}`,
        deepestM,
      });
    }
  }
  return out;
}

const at = (h: number, along: number, off: number): Pt => ({
  x: JOIN.x + along * Math.cos(h) - Math.sin(h) * off,
  z: JOIN.z + along * Math.sin(h) + Math.cos(h) * off,
});

/** Stands `id` in the first kerb frame found from `from` metres along a road's near side; where it stood, or null. */
function standOnKerb(
  rig: Rig,
  id: string,
  point: (s: number) => Pt,
  from: number,
  span = 120,
): number | null {
  const entry = entryFor(id);
  for (let s = from; s < from + span; s += 1) {
    const kerb = rig.mirror.kerbFrameAt(entry, point(s));
    if (!kerb?.ok) continue;
    const ack = run(rig.h, rig.seq++, [
      {
        kind: 'placeBuilding',
        catalogId: id,
        x: kerb.tiles[0]!.x,
        z: kerb.tiles[0]!.z,
        rotation: 0,
        frame: kerb.frame,
        restore: true,
      },
    ]);
    if (ack.ok) return s;
  }
  return null;
}

function stand(rig: Rig, id: string, x: number, z: number): boolean {
  return run(rig.h, rig.seq++, [
    { kind: 'placeBuilding', catalogId: id, x, z, rotation: 2, restore: true },
  ]).ok;
}

/** The fence stands outside `neighbour`'s lot, and near enough to stand beside it. */
function expectBeside(rig: Rig, neighbour: string): void {
  const beside = reaches(rig).filter((r) => r.neighbour.startsWith(`${neighbour}@`));
  expect(beside.length).toBeGreaterThan(0);
  for (const r of beside)
    expect(r.deepestM, `${r.home} into ${r.neighbour}`).toBeLessThanOrEqual(TOLERANCE_M);
  expect(Math.max(...beside.map((r) => r.deepestM))).toBeGreaterThan(-BESIDE_M);
}

describe('a home beside a shop or a civic building', () => {
  it.each([
    [30, 'com-low-1'],
    [45, 'com-low-2'],
    [60, 'com-low-2'],
    [30, 'fire-station'],
    [45, 'small-park'],
    [60, 'fire-station'],
  ] as const)('framed home at %i degrees: its fence stops at a framed %s', (angle, other) => {
    const { rig, heading } = layTown(angle, RoadTier.TwoLane);
    const point = (s: number): Pt => at(heading, s, HALF + 6);
    const home = standOnKerb(rig, 'res-low-1', point, 30);
    expect(home).not.toBeNull();
    expect(standOnKerb(rig, other, point, home! + 1)).not.toBeNull();
    rig.h.ticks(2);
    expectBeside(rig, other);
  });

  it('two framed homes side by side: neither fence enters the other lot', () => {
    const { rig, heading } = layTown(45, RoadTier.TwoLane);
    const point = (s: number): Pt => at(heading, s, HALF + 6);
    const first = standOnKerb(rig, 'res-low-1', point, 30);
    expect(standOnKerb(rig, 'res-low-1', point, first! + 1)).not.toBeNull();
    rig.h.ticks(2);
    expectBeside(rig, 'res-low-1');
  });

  it('grid home beside a grid shop: the fence stops at the shop', () => {
    const { rig } = layTown('grid', RoadTier.TwoLane);
    expect(stand(rig, 'res-normal-1', 45, 41)).toBe(true);
    expect(stand(rig, 'com-low-1', 46, 41)).toBe(true);
    rig.h.ticks(2);
    expectBeside(rig, 'com-low-1');
  });

  it('grid homes with yard rows, civic buildings framed on a road behind them: no fence enters one', () => {
    const { rig } = layTown('grid', RoadTier.TwoLane);
    const path: Pt[] = [];
    for (let r = 0; r < 12; r++) for (let x = 43; x < 64; x++) path.push({ x, z: 41 + r });
    brush(rig, 'zone.resLow', path);
    rig.h.ticks(2);
    for (let x = 44; x < 64; x++) stand(rig, 'res-normal-1', x, 41);
    rig.h.ticks(4);
    const h = 30 * DEG;
    const len = 250 / Math.sin(h);
    expect(
      layRoad(rig, RoadTier.TwoLane, { x: 900, z: 1100 }, { x: 900 + len * Math.cos(h), z: 850 }),
    ).toBe(true);
    let placed = 0;
    for (let s = 20; s < len - 30; s += 3) {
      for (const side of [1, -1]) {
        const p = {
          x: 900 + s * Math.cos(h) + Math.sin(h) * side * (HALF + 6),
          z: 1100 - s * Math.sin(h) + Math.cos(h) * side * (HALF + 6),
        };
        if (standOnKerb(rig, 'fire-station', () => p, 0, 1) !== null) placed++;
      }
    }
    expect(placed).toBeGreaterThan(0);
    rig.h.ticks(2);
    const inside = reaches(rig)
      .filter((q) => q.neighbour.startsWith('fire-station@') && q.deepestM > TOLERANCE_M)
      .map((q) => `${q.home} into ${q.neighbour} by ${q.deepestM.toFixed(2)} m`);
    expect(inside).toEqual([]);
    const stations = [...standingBuildings(rig.h).values()].filter(
      (b) => b.catalogId === 'fire-station',
    );
    const overlapping = readYards(rig).readings.flatMap((r) =>
      stations
        .map((s) => ({ r, s, area: sharedArea(r.groundQuad, footprintOf(s, entryOf(s)).corners) }))
        .filter((q) => q.area > 0.5)
        .map(
          (q) =>
            `${q.r.kind}@${q.r.x},${q.r.z} ground over fire-station@${q.s.x},${q.s.z}: ${q.area.toFixed(1)} m2`,
        ),
    );
    expect(overlapping).toEqual([]);
  });
});
