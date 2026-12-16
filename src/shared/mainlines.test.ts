import { describe, expect, it } from 'vitest';
import { MAIN_PAIR_OFFSET_M, mainLinesOf, type MainLine } from './mainlines';
import {
  NO_EDITS,
  carriagewayShiftOf,
  composeProfile,
  corridorHalfProfile,
  travelLaneCount,
  presetProfileForTier,
  tilesAcross,
  travelLaneCentres,
} from './roadprofile';
import { RoadTier } from './types';
import type { RoadProfile } from './types';

const offsets = (lines: MainLine[], flow: 'water' | 'sewer'): number[] =>
  lines.filter((l) => l.flow === flow).map((l) => l.offset);

const preset = (tier: RoadTier): RoadProfile => presetProfileForTier(tier);

/** A pair's middle: half way between its water line and its sewer. */
const middles = (lines: MainLine[]): number[] =>
  offsets(lines, 'water').map((w, i) => (w + offsets(lines, 'sewer')[i]!) / 2);

describe('where a street’s mains lie across it', () => {
  it('runs one pair down the middle of every road of up to three travel lanes', () => {
    for (const tier of [
      RoadTier.TwoLane,
      RoadTier.Alley,
      RoadTier.OneWay,
      RoadTier.BusLane,
      RoadTier.BikeLane,
      RoadTier.Tram,
    ]) {
      expect(travelLaneCount(preset(tier))).toBeLessThanOrEqual(3);
      expect(mainLinesOf(preset(tier))).toEqual([
        { flow: 'water', offset: -MAIN_PAIR_OFFSET_M },
        { flow: 'sewer', offset: MAIN_PAIR_OFFSET_M },
      ]);
    }
  });

  it('runs a pair under each outermost travel lane of an avenue, none under its median', () => {
    const lines = mainLinesOf(preset(RoadTier.Avenue));
    // Lanes of 3.75 m either side of a 1.2 m median: the outer lanes' middles are 6.225 m out.
    expect(middles(lines)[0]).toBeCloseTo(-6.225, 9);
    expect(middles(lines)[1]).toBeCloseTo(6.225, 9);
    // The pairs mirror each other: the sewers nearer the middle, the water mains nearer the kerbs.
    expect(lines.map((l) => l.flow)).toEqual(['water', 'sewer', 'sewer', 'water']);
    expect(lines.some((l) => Math.abs(l.offset) < 3)).toBe(false);
  });

  it('runs a pair under each outer lane of a four-lane road', () => {
    const four = middles(mainLinesOf(preset(RoadTier.FourLane)));
    expect(four[0]).toBeCloseTo(-5.625, 9);
    expect(four[1]).toBeCloseTo(5.625, 9);
  });

  it('runs the same under a wider custom profile, at its own outermost lanes', () => {
    const six = composeProfile(preset(RoadTier.Avenue), { ...NO_EDITS, lanes: 3 });
    expect(travelLaneCount(six)).toBe(6);
    const lines = mainLinesOf(six);
    expect(lines).toHaveLength(4);
    // Under the middle of the outermost travel lane on each side.
    const outer = travelLaneCentres(six);
    expect(middles(lines)[0]).toBeCloseTo(outer[0]!, 9);
    expect(middles(lines)[1]).toBeCloseTo(outer[5]!, 9);
  });

  it('puts a corridor half’s pair on its outer side only, and none on the edge the halves share', () => {
    const whole = composeProfile(preset(RoadTier.Avenue), { ...NO_EDITS, lanes: 3 });
    expect(tilesAcross(whole)).toBe(2);
    const left = mainLinesOf(corridorHalfProfile(whole, 'left'), 'left');
    const right = mainLinesOf(corridorHalfProfile(whole, 'right'), 'right');
    expect(left).toHaveLength(2);
    expect(right).toHaveLength(2);
    // The low half's pair lies on its low side; the high half's, on its high side.
    expect(middles(left)[0]).toBeLessThan(0);
    expect(middles(right)[0]).toBeGreaterThan(0);
    // Mirror images across the road's middle, and under the outer lanes of the whole road.
    expect(middles(left)[0]).toBeCloseTo(-middles(right)[0]!, 6);
  });

  it('keeps an undivided corridor half’s pair where its carriageway lies, off its tile’s middle', () => {
    // An undivided wide road: its median is a travel lane's worth, so the halves are pushed to the shared edge.
    const whole: RoadProfile = {
      ...preset(RoadTier.FourLane),
      pieces: [
        { kind: 'sidewalk', width: 1.875 },
        ...Array.from({ length: 3 }, () => ({
          kind: 'travel' as const,
          width: 3.75,
          flow: 'back' as const,
        })),
        ...Array.from({ length: 3 }, () => ({
          kind: 'travel' as const,
          width: 3.75,
          flow: 'fwd' as const,
        })),
        { kind: 'sidewalk', width: 1.875 },
      ],
    };
    const half = corridorHalfProfile(whole, 'left');
    expect(half.seam).toBeDefined();
    const lines = mainLinesOf(half, 'left');
    expect(lines).toHaveLength(2);
    // Under the half's outermost (low-side) lane, the carriageway being pushed to the shared edge.
    expect(carriagewayShiftOf(half)).toBeGreaterThan(0);
    expect(middles(lines)[0]).toBeCloseTo(
      carriagewayShiftOf(half) + travelLaneCentres(half)[0]!,
      9,
    );
  });
});
