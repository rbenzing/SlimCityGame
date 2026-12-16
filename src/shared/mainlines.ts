/**
 * Where a street's water main and sewer lie across it, in metres from the
 * middle of its tile (or, off the grid, from its centre line), low offset
 * negative: the one definition the underground's pipes and the manhole covers
 * over the sewers both read.
 *
 * A road of up to three travel lanes carries one pair down its middle, water
 * beside sewer. A road of four or more carries a pair under each outermost
 * travel lane, and so does each half of a corridor on its own outer side: the
 * edge two halves share carries none.
 */
import { carriagewayShiftOf, travelLaneCentres, travelLaneCount } from './roadprofile';
import type { CorridorHalf, RoadProfile } from './types';

export type MainFlow = 'water' | 'sewer';

/** One buried line: which flow it carries and how far it lies from the middle. */
export interface MainLine {
  flow: MainFlow;
  offset: number;
}

/** How far either side of its pair's middle each of the two lines lies. */
export const MAIN_PAIR_OFFSET_M = 0.9;

/** The travel lanes from which a road is wide enough to carry a pair on each side. */
export const WIDE_ROAD_LANES = 4;

/**
 * The water line and the sewer beside it, the pair's middle `centre` from the
 * road's, low offset first: water on the low side, or, `mirrored`, on the high.
 */
const pairAt = (centre: number, mirrored = false): MainLine[] =>
  mirrored
    ? [
        { flow: 'sewer', offset: centre - MAIN_PAIR_OFFSET_M },
        { flow: 'water', offset: centre + MAIN_PAIR_OFFSET_M },
      ]
    : [
        { flow: 'water', offset: centre - MAIN_PAIR_OFFSET_M },
        { flow: 'sewer', offset: centre + MAIN_PAIR_OFFSET_M },
      ];

/** The pair down the middle that every narrow road carries, and every laid pipe. */
export const NARROW_MAIN_LINES: readonly MainLine[] = pairAt(0);

/**
 * The middle of the pair of `lines` nearest the high (+1) or low (-1) side of
 * the road: where a service lead toward a lot on that side leaves its main.
 */
export function pairMiddleToward(lines: readonly MainLine[], side: 1 | -1): number {
  let best = 0;
  let bestScore = -Infinity;
  for (let i = 0; i + 1 < lines.length; i += 2) {
    const middle = (lines[i]!.offset + lines[i + 1]!.offset) / 2;
    if (middle * side > bestScore) {
      bestScore = middle * side;
      best = middle;
    }
  }
  return best;
}

/**
 * The lines a road of this cross-section carries, low offset first. `half` is
 * the half of a corridor the profile is, which carries its outer pair only.
 * The two pairs of a wide road mirror each other, the sewers lying nearer the
 * road's middle and the water mains nearer its kerbs.
 */
export function mainLinesOf(profile: RoadProfile, half: CorridorHalf = 'none'): MainLine[] {
  const shift = carriagewayShiftOf(profile);
  const lanes = travelLaneCentres(profile);
  const low = lanes[0];
  const high = lanes[lanes.length - 1];
  const wide = half !== 'none' || travelLaneCount(profile) >= WIDE_ROAD_LANES;
  if (!wide || low === undefined || high === undefined) return pairAt(shift);
  const lowPair = pairAt(shift + low);
  const highPair = pairAt(shift + high, true);
  if (half === 'left' || low === high) return lowPair;
  return half === 'right' ? highPair : [...lowPair, ...highPair];
}
