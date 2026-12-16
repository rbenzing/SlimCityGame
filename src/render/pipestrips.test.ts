import { describe, expect, it } from 'vitest';
import { TILE_METERS } from '../shared/constants';
import { NARROW_MAIN_LINES, mainLinesOf, type MainFlow, type MainLine } from '../shared/mainlines';
import { presetProfileForTier } from '../shared/roadprofile';
import { RoadTier } from '../shared/types';
import {
  PIPE_STRIP_WIDTH_M,
  carrierStrips,
  linkLines,
  sameLines,
  type FlowStrip,
  type Joins,
  type Strip,
} from './pipestrips';

const none: Joins = { east: false, west: false, south: false, north: false };
const AVENUE = mainLinesOf(presetProfileForTier(RoadTier.Avenue));
const FOUR_LANE = mainLinesOf(presetProfileForTier(RoadTier.FourLane));
const mid = TILE_METERS / 2;

const touches = (a: Strip, b: Strip): boolean =>
  a[0] <= b[2] && b[0] <= a[2] && a[1] <= b[3] && b[1] <= a[3];

/** The strips of one flow, grouped into runs that overlap each other end to end. */
function runsOf(strips: FlowStrip[], flow: MainFlow): Strip[][] {
  const mine = strips.filter((s) => s.flow === flow).map((s) => s.strip);
  const runs: Strip[][] = [];
  const seen = new Set<number>();
  mine.forEach((_, start) => {
    if (seen.has(start)) return;
    const run: Strip[] = [];
    const queue = [start];
    seen.add(start);
    while (queue.length > 0) {
      const at = queue.pop()!;
      run.push(mine[at]!);
      mine.forEach((other, i) => {
        if (!seen.has(i) && touches(mine[at]!, other)) {
          seen.add(i);
          queue.push(i);
        }
      });
    }
    runs.push(run);
  });
  return runs;
}

const reachesX = (run: Strip[], x: number): boolean => run.some((s) => s[0] <= x && x <= s[2]);
const reachesZ = (run: Strip[], z: number): boolean => run.some((s) => s[1] <= z && z <= s[3]);

describe('a wide road’s tile', () => {
  it('draws every line the whole way across its tile, a straight run one unbroken strip a line', () => {
    const strips = carrierStrips({ ...none, east: true, west: true }, AVENUE);
    for (const flow of ['water', 'sewer'] as const) {
      const runs = runsOf(strips, flow);
      expect(runs).toHaveLength(2);
      for (const run of runs) {
        expect(reachesX(run, 0)).toBe(true);
        expect(reachesX(run, TILE_METERS)).toBe(true);
      }
    }
    // The lines lie where the road says, none down the middle under the median.
    const zs = strips.map((s) => (s.strip[1] + s.strip[3]) / 2 - mid);
    for (const line of AVENUE) expect(zs.some((z) => Math.abs(z - line.offset) < 1e-9)).toBe(true);
    expect(zs.every((z) => Math.abs(z) > 3)).toBe(true);
    expect(strips.every((s) => s.strip[3] - s.strip[1] <= PIPE_STRIP_WIDTH_M + 1e-9)).toBe(true);
  });

  it('keeps each line one unbroken line through a bend, joined to its own flow, in every direction', () => {
    for (const lines of [AVENUE, FOUR_LANE, NARROW_MAIN_LINES]) {
      for (const east of [true, false]) {
        for (const south of [true, false]) {
          const joins: Joins = { east, west: !east, south, north: !south };
          const strips = carrierStrips(joins, lines);
          for (const flow of ['water', 'sewer'] as const) {
            const runs = runsOf(strips, flow);
            expect(runs).toHaveLength(lines.filter((l) => l.flow === flow).length);
            for (const run of runs) {
              // Each run leaves the tile by the east or west edge and by the south or north edge.
              expect(reachesX(run, east ? TILE_METERS : 0)).toBe(true);
              expect(reachesZ(run, south ? TILE_METERS : 0)).toBe(true);
            }
          }
        }
      }
    }
  });

  /** Whether a point lies on the tile's boundary or inside one of the strips. */
  const joined = (p: [number, number], strips: Strip[]): boolean => {
    const eps = 1e-6;
    if (p.some((v) => v <= eps || v >= TILE_METERS - eps)) return true;
    return strips.some(
      (s) => s[0] - eps <= p[0] && p[0] <= s[2] + eps && s[1] - eps <= p[1] && p[1] <= s[3] + eps,
    );
  };

  /** The line-end points of a strip that are free: neither on the tile's edge nor on another strip of its flow. */
  const freeEnds = (strips: FlowStrip[]): Array<[number, number]> => {
    const free: Array<[number, number]> = [];
    for (const { flow, strip: s } of strips) {
      const others = strips.filter((o) => o.flow === flow && o.strip !== s).map((o) => o.strip);
      const alongX = s[2] - s[0] > s[3] - s[1];
      const ends: Array<[number, number]> = alongX
        ? [
            [s[0], (s[1] + s[3]) / 2],
            [s[2], (s[1] + s[3]) / 2],
          ]
        : [
            [(s[0] + s[2]) / 2, s[1]],
            [(s[0] + s[2]) / 2, s[3]],
          ];
      for (const e of ends) if (!joined(e, others)) free.push(e);
    }
    return free;
  };

  it('ends no line free inside a junction: every line meets the edge or the crossing road’s line', () => {
    const t = { ...none, east: true, west: true, south: true };
    const cross = { ...none, east: true, west: true, south: true, north: true };
    const narrow = { south: NARROW_MAIN_LINES, north: NARROW_MAIN_LINES };
    for (const [joins, lines, beyond] of [
      [t, AVENUE, { south: NARROW_MAIN_LINES }],
      [t, AVENUE, { south: AVENUE }],
      [t, FOUR_LANE, { south: AVENUE }],
      [t, NARROW_MAIN_LINES, { south: NARROW_MAIN_LINES }],
      [cross, AVENUE, narrow],
      [cross, AVENUE, { south: AVENUE, north: AVENUE }],
      [cross, NARROW_MAIN_LINES, narrow],
    ] as const) {
      const strips = carrierStrips(joins, lines, {}, beyond);
      expect(freeEnds(strips)).toEqual([]);
    }
  });

  it('runs a narrow street’s pair up to the wide road’s nearer like line and stops there', () => {
    const strips = carrierStrips(
      { ...none, east: true, west: true, south: true },
      AVENUE,
      {},
      {
        south: NARROW_MAIN_LINES,
      },
    );
    const stem = strips.filter((s) => s.strip[3] - s.strip[1] > s.strip[2] - s.strip[0]);
    expect(stem).toHaveLength(2);
    const water = stem.find((s) => s.flow === 'water')!;
    const sewer = stem.find((s) => s.flow === 'sewer')!;
    // The stem lies at the street's own lines, mid -/+ 0.9 m, and ends on the avenue's south water main and sewer.
    expect((water.strip[0] + water.strip[2]) / 2).toBeCloseTo(mid - 0.9, 9);
    expect((sewer.strip[0] + sewer.strip[2]) / 2).toBeCloseTo(mid + 0.9, 9);
    const southWater = AVENUE.filter((l) => l.flow === 'water' && l.offset > 0)[0]!.offset;
    const southSewer = AVENUE.filter((l) => l.flow === 'sewer' && l.offset > 0)[0]!.offset;
    expect(water.strip[1]).toBeCloseTo(mid + southWater, 9);
    expect(sewer.strip[1]).toBeCloseTo(mid + southSewer, 9);
    expect(water.strip[3]).toBe(TILE_METERS);
  });

  it('runs a laid pipe’s arm on to the middle of a road off the grid beside it, whatever its lines', () => {
    const strips = carrierStrips({ ...none, east: true }, AVENUE, { east: true });
    expect(Math.max(...strips.map((s) => s.strip[2]))).toBe(TILE_METERS + mid);
  });
});

describe('linking the lines of two neighbouring tiles', () => {
  it('needs nothing between tiles with the same lines', () => {
    expect(sameLines(AVENUE, mainLinesOf(presetProfileForTier(RoadTier.Avenue)))).toBe(true);
    expect(sameLines(AVENUE, FOUR_LANE)).toBe(false);
    expect(sameLines(NARROW_MAIN_LINES, AVENUE)).toBe(false);
  });

  it('steps each of a narrow street’s lines to the nearest like line of the wide road, water to water', () => {
    const links = linkLines(NARROW_MAIN_LINES, AVENUE);
    expect(links).toHaveLength(2);
    const water = links.find((l) => l.flow === 'water')!;
    const sewer = links.find((l) => l.flow === 'sewer')!;
    const near = (lines: readonly MainLine[], flow: MainFlow, to: number): boolean =>
      lines.some((l) => l.flow === flow && l.offset === to);
    expect(near(NARROW_MAIN_LINES, 'water', water.from)).toBe(true);
    expect(near(AVENUE, 'water', water.to)).toBe(true);
    expect(near(AVENUE, 'sewer', sewer.to)).toBe(true);
    // And the other way about.
    const back = linkLines(AVENUE, NARROW_MAIN_LINES);
    expect(back.map((l) => [l.flow, l.to])).toEqual(links.map((l) => [l.flow, l.from]));
    expect(back.map((l) => l.from)).toEqual(links.map((l) => l.to));
  });

  it('pairs the lines of two roads of the same size, low to low', () => {
    const links = linkLines(AVENUE, FOUR_LANE);
    expect(links).toHaveLength(4);
    for (const flow of ['water', 'sewer'] as const) {
      const mine = links.filter((l) => l.flow === flow);
      expect(mine[0]!.from).toBeLessThan(0);
      expect(mine[0]!.to).toBeLessThan(0);
      expect(mine[1]!.from).toBeGreaterThan(0);
      expect(mine[1]!.to).toBeGreaterThan(0);
    }
  });
});
