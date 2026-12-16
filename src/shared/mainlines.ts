/**
 * Where a street's water main and sewer lie across it, in metres from the
 * middle of its tile (or, off the grid, from its centre line), low offset
 * negative: the one definition the underground's pipes read.
 */

export type MainFlow = 'water' | 'sewer';

/** One buried line: which flow it carries and how far it lies from the middle. */
export interface MainLine {
  flow: MainFlow;
  offset: number;
}

/** How far either side of its pair's middle each of the two lines lies. */
export const MAIN_PAIR_OFFSET_M = 0.9;

/** The water line and the sewer beside it, the pair's middle `centre` from the road's. */
const pairAt = (centre: number): MainLine[] => [
  { flow: 'water', offset: centre - MAIN_PAIR_OFFSET_M },
  { flow: 'sewer', offset: centre + MAIN_PAIR_OFFSET_M },
];

/** The pair down the middle that every road carries, and every laid pipe. */
export const NARROW_MAIN_LINES: readonly MainLine[] = pairAt(0);
