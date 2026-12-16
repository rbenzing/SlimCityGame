/**
 * The strips a buried carrier draws on its tile, and where two tiles' lines
 * are linked across their shared edge. Pure, in tile-local metres, so the
 * renderer and its tests read the same rules.
 *
 * A carrier tile carries lines (see `mainLinesOf`), each a water main or a
 * sewer at some offset across the run. It draws, for every line, an arm out to
 * each edge whose neighbour carries water and a hub across its middle. Where
 * exactly two arms turn a corner, each line turns it with its own partner of
 * the same flow, the one on the same side of the bend, so a run stays one
 * unbroken line through it.
 */
import { TILE_METERS } from '../shared/constants';
import { NARROW_MAIN_LINES, type MainFlow, type MainLine } from '../shared/mainlines';

/** A strip's width. */
export const PIPE_STRIP_WIDTH_M = 1.2;
/** The hub every carrier tile draws, joined or not, so a lone tile still shows. */
const HUB_HALF_M = 1.5;

/** A strip as (x0, z0, x1, z1), tile-local metres. */
export type Strip = readonly [number, number, number, number];

/** A strip and the flow it carries. */
export interface FlowStrip {
  flow: MainFlow;
  strip: Strip;
}

export interface Joins {
  east: boolean;
  west: boolean;
  south: boolean;
  north: boolean;
}

/** The arms that run on past the tile's edge to the middle of the tile beyond it. */
export type Deep = { east?: boolean; west?: boolean; south?: boolean; north?: boolean };

const FLOWS: readonly MainFlow[] = ['water', 'sewer'];

/** The lines of the carrier beyond each edge, where there is one. */
export type ArmLines = Partial<Record<keyof Joins, readonly MainLine[]>>;

const DIRECTIONS: ReadonlyArray<keyof Joins> = ['east', 'west', 'south', 'north'];

/**
 * The arms of a junction (three or more arms) that end on a road crossing
 * them rather than running through: the stem of a T, and any arm whose
 * carrier beyond has other lines than the tile's own, as a narrow street has
 * at a wide road. Such an arm is drawn at the lines of the carrier beyond it
 * and stops at the crossing road's nearest line of the same flow.
 */
export function branchArms(
  joins: Joins,
  lines: readonly MainLine[],
  armLines: ArmLines = {},
): Joins {
  const none: Joins = { east: false, west: false, south: false, north: false };
  const arms = DIRECTIONS.filter((d) => joins[d]);
  if (arms.length < 3) return none;
  const axisOf = (d: keyof Joins): 'x' | 'z' => (d === 'east' || d === 'west' ? 'x' : 'z');
  const count = (axis: 'x' | 'z'): number => arms.filter((d) => axisOf(d) === axis).length;
  const differs = (d: keyof Joins): boolean => {
    const beyond = armLines[d];
    return beyond !== undefined && !sameLines(beyond, lines);
  };
  const out = { ...none };
  for (const d of arms) {
    const across = arms.filter((o) => axisOf(o) !== axisOf(d));
    const stem = count(axisOf(d)) === 1 && across.length === 2;
    // A differing arm ends on the road crossing it only if some arm across it runs through.
    const crossed = across.some((o) => !differs(o));
    out[d] = stem || (differs(d) && crossed);
  }
  return out;
}

/** The strips a carrier tile with these `lines` draws, one set for every line. */
export function carrierStrips(
  joins: Joins,
  lines: readonly MainLine[] = NARROW_MAIN_LINES,
  deep: Deep = {},
  armLines: ArmLines = {},
): FlowStrip[] {
  const mid = TILE_METERS / 2;
  const half = PIPE_STRIP_WIDTH_M / 2;
  const past = (arm: boolean | undefined): number => (arm ? mid : 0);
  const out: FlowStrip[] = [];
  const onX = joins.east || joins.west;
  const onZ = joins.south || joins.north;
  const arms = [joins.east, joins.west, joins.south, joins.north].filter(Boolean).length;

  if (arms >= 3) {
    const branch = branchArms(joins, lines, armLines);
    const end = (d: keyof Joins): number =>
      d === 'east' || d === 'south' ? TILE_METERS + past(deep[d]) : 0 - past(deep[d]);
    for (const d of DIRECTIONS) {
      if (!joins[d]) continue;
      const alongX = d === 'east' || d === 'west';
      const side = d === 'east' || d === 'south' ? 1 : -1;
      for (const { flow, offset } of branch[d] ? (armLines[d] ?? lines) : lines) {
        // A branch stops on the crossing road's like line nearest its edge; an arm through runs to the middle.
        let stop = mid;
        if (branch[d]) {
          const crossing = lines.filter((l) => l.flow === flow);
          if (crossing.length > 0) {
            stop =
              mid + crossing.reduce((a, b) => (b.offset * side > a.offset * side ? b : a)).offset;
          }
        }
        const [from, to] = side > 0 ? [stop, end(d)] : [end(d), stop];
        out.push({
          flow,
          strip: alongX
            ? [from, mid + offset - half, to, mid + offset + half]
            : [mid + offset - half, from, mid + offset + half, to],
        });
      }
    }
    return out;
  }

  if (arms === 2 && onX && onZ) {
    const sx = joins.east ? 1 : -1;
    const sz = joins.south ? 1 : -1;
    const endX = joins.east ? TILE_METERS + past(deep.east) : 0 - past(deep.west);
    const endZ = joins.south ? TILE_METERS + past(deep.south) : 0 - past(deep.north);
    for (const flow of FLOWS) {
      const same = lines.filter((l) => l.flow === flow);
      // Each side's lines, those on the inside of the bend first, are matched in that order.
      const onArmX = [...same].sort((a, b) => (b.offset - a.offset) * sz);
      const onArmZ = [...same].sort((a, b) => (b.offset - a.offset) * sx);
      onArmX.forEach((a, k) => {
        const cx = mid + onArmZ[k]!.offset;
        const cz = mid + a.offset;
        out.push({
          flow,
          strip:
            sx > 0
              ? [cx - half, cz - half, endX, cz + half]
              : [endX, cz - half, cx + half, cz + half],
        });
        out.push({
          flow,
          strip:
            sz > 0
              ? [cx - half, cz - half, cx + half, endZ]
              : [cx - half, endZ, cx + half, cz + half],
        });
      });
    }
    return out;
  }

  // The hub lies along the axes the arms leave on, so a straight run is one
  // unbroken strip and never a run of cross ticks; a lone tile draws both.
  const alone = arms === 0;
  for (const { flow, offset } of lines) {
    const alongX = (x0: number, x1: number): FlowStrip => ({
      flow,
      strip: [x0, mid + offset - half, x1, mid + offset + half],
    });
    const alongZ = (z0: number, z1: number): FlowStrip => ({
      flow,
      strip: [mid + offset - half, z0, mid + offset + half, z1],
    });
    if (alone || onX) out.push(alongX(mid - HUB_HALF_M, mid + HUB_HALF_M));
    if (alone || onZ) out.push(alongZ(mid - HUB_HALF_M, mid + HUB_HALF_M));
    if (joins.east) out.push(alongX(mid, TILE_METERS + past(deep.east)));
    if (joins.west) out.push(alongX(0 - past(deep.west), mid));
    if (joins.south) out.push(alongZ(mid, TILE_METERS + past(deep.south)));
    if (joins.north) out.push(alongZ(0 - past(deep.north), mid));
  }
  return out;
}

/** The offsets of two lines of one flow, one on each side of an edge, to be joined across it. */
export interface LineLink {
  flow: MainFlow;
  from: number;
  to: number;
}

/**
 * How the lines of one tile meet those of the tile beside it, flow to flow,
 * low offset to low offset. Where one side has fewer lines of a flow, each of
 * its lines meets the nearest line of the other, and the lines left over end
 * at the edge. Pure; a link whose two offsets are equal needs no strip.
 */
export function linkLines(a: readonly MainLine[], b: readonly MainLine[]): LineLink[] {
  const links: LineLink[] = [];
  for (const flow of FLOWS) {
    const la = a
      .filter((l) => l.flow === flow)
      .map((l) => l.offset)
      .sort((p, q) => p - q);
    const lb = b
      .filter((l) => l.flow === flow)
      .map((l) => l.offset)
      .sort((p, q) => p - q);
    if (la.length === 0 || lb.length === 0) continue;
    const nearest = (offset: number, among: readonly number[]): number =>
      among.reduce((best, o) => (Math.abs(o - offset) < Math.abs(best - offset) ? o : best));
    if (la.length === lb.length) la.forEach((from, k) => links.push({ flow, from, to: lb[k]! }));
    else if (la.length < lb.length)
      la.forEach((from) => links.push({ flow, from, to: nearest(from, lb) }));
    else lb.forEach((to) => links.push({ flow, from: nearest(to, la), to }));
  }
  return links;
}

/** Whether two tiles carry the same lines. */
export function sameLines(a: readonly MainLine[], b: readonly MainLine[]): boolean {
  return (
    a.length === b.length && a.every((l, i) => l.flow === b[i]!.flow && l.offset === b[i]!.offset)
  );
}
