/**
 * The street mains off the grid: every water main and sewer under a road that
 * runs along its own line or arc, as polylines in world metres, and the answer
 * to whether a tile carries a main at all, on the grid or off it. Pure, so the
 * underground and its tests read one answer.
 */
import { inBounds } from '../shared/constants';
import type { MPoint } from '../shared/roadgeom';
import { mainLinesOf, type MainFlow } from '../shared/mainlines';
import { presetProfileForTier, tierCarriesWater } from '../shared/roadprofile';
import { isStreetTier } from '../shared/types';
import type { RoadProfile, RoadTier } from '../shared/types';
import { cellCarriesWater, freeRoadCarriesWater, type RoadCells } from './roadnet';

/**
 * One buried line under a road off the grid: its flow and its course, world
 * metres, and the pair it belongs to (the water line and the sewer beside it
 * share a number).
 */
export interface MainRun {
  flow: MainFlow;
  points: MPoint[];
  pair: number;
}

/** The longest a miter may stretch a line's offset at a sharp vertex, as a multiple of that offset. */
const MITER_LIMIT = 2;
/** Points closer than this are one point. */
const SAME_POINT_M = 0.01;

/**
 * Whether the tile (x, z) carries a water main: a street tier on the grid whose
 * spec carries water, or a road off the grid on it that does. The same answer
 * the sim hands water along.
 */
export function waterMainOnTile(
  roadTier: Uint8Array,
  size: number,
  cells: RoadCells | null,
  x: number,
  z: number,
): boolean {
  if (!inBounds(x, z)) return false;
  const tile = z * size + x;
  const tier = roadTier[tile] ?? 0;
  if (isStreetTier(tier) && tierCarriesWater(tier)) return true;
  return cells !== null && freeRoadCarriesWater(cells, tile);
}

/**
 * A polyline moved `d` metres along the normal (-dz, dx) of its direction of
 * travel (south, for a line heading east), each vertex mitred so the offset
 * line is one unbroken line through a bend.
 */
export function offsetPolyline(points: readonly MPoint[], d: number): MPoint[] {
  const n = points.length;
  const normals: MPoint[] = [];
  for (let i = 0; i + 1 < n; i++) {
    const dx = points[i + 1]!.x - points[i]!.x;
    const dz = points[i + 1]!.z - points[i]!.z;
    const len = Math.hypot(dx, dz) || 1;
    normals.push({ x: -dz / len, z: dx / len });
  }
  return points.map((p, i) => {
    const a = normals[Math.max(0, i - 1)]!;
    const b = normals[Math.min(normals.length - 1, i)]!;
    const sx = a.x + b.x;
    const sz = a.z + b.z;
    const len = Math.hypot(sx, sz);
    if (len < 1e-9) return { x: p.x + a.x * d, z: p.z + a.z * d };
    const mx = sx / len;
    const mz = sz / len;
    const along = mx * a.x + mz * a.z;
    const scale = Math.min(MITER_LIMIT, 1 / Math.max(along, 1e-6));
    return { x: p.x + mx * d * scale, z: p.z + mz * d * scale };
  });
}

/** The point of a polyline nearest `p`. */
export function closestPointOn(points: readonly MPoint[], p: MPoint): MPoint {
  let best = points[0]!;
  let bestD = Infinity;
  for (let i = 0; i + 1 < points.length; i++) {
    const a = points[i]!;
    const b = points[i + 1]!;
    const dx = b.x - a.x;
    const dz = b.z - a.z;
    const len2 = dx * dx + dz * dz;
    const t =
      len2 === 0 ? 0 : Math.max(0, Math.min(1, ((p.x - a.x) * dx + (p.z - a.z) * dz) / len2));
    const q = { x: a.x + dx * t, z: a.z + dz * t };
    const dist = Math.hypot(p.x - q.x, p.z - q.z);
    if (dist < bestD) {
      bestD = dist;
      best = q;
    }
  }
  return best;
}

/**
 * The middle of the pair of mains nearest `p`: between the nearest points of
 * that pair's water line and its sewer, or undefined where there is no run.
 */
export function mainPairNear(runs: readonly MainRun[], p: MPoint): MPoint | undefined {
  const nearest = new Map<number, { dist: number; water?: MPoint; sewer?: MPoint }>();
  for (const run of runs) {
    const q = closestPointOn(run.points, p);
    const entry = nearest.get(run.pair) ?? { dist: Infinity };
    entry[run.flow] = q;
    entry.dist = Math.min(entry.dist, Math.hypot(p.x - q.x, p.z - q.z));
    nearest.set(run.pair, entry);
  }
  let best: { dist: number; water?: MPoint; sewer?: MPoint } | undefined;
  for (const entry of nearest.values()) if (!best || entry.dist < best.dist) best = entry;
  if (!best) return undefined;
  const { water, sewer } = best;
  if (!water || !sewer) return water ?? sewer;
  return { x: (water.x + sewer.x) / 2, z: (water.z + sewer.z) / 2 };
}

/**
 * Every main under a road off the grid whose tier carries water: for each
 * segment, the lines its cross-section calls for, offset from the segment's own
 * centre line. A line keeps to one side of the road end to end: the side the
 * segment's chord leans toward east and south is the high one.
 */
export function freeMainRuns(
  cells: RoadCells,
  profileOf: (id: number) => RoadProfile | null,
): MainRun[] {
  const keys = 2 * cells.size * cells.size;
  const bySegment = new Map<number, { cell: number; points: MPoint[] }>();
  for (let i = 0; i < cells.freeSeg.length; i++) {
    const seg = cells.freeSeg[i]!;
    if (seg < 0 || !cellCarriesWater(cells, keys + i)) continue;
    let entry = bySegment.get(seg);
    if (!entry) {
      entry = { cell: keys + i, points: [] };
      bySegment.set(seg, entry);
    }
    const points = entry.points;
    const shape = cells.freeShape[i]!;
    for (let k = 0; k + 1 < shape.length; k += 2) {
      const p = { x: shape[k]!, z: shape[k + 1]! };
      const last = points[points.length - 1];
      if (!last || Math.hypot(p.x - last.x, p.z - last.z) > SAME_POINT_M) points.push(p);
    }
  }
  const runs: MainRun[] = [];
  let pairs = 0;
  for (const { cell, points } of bySegment.values()) {
    if (points.length < 2) continue;
    const profile =
      profileOf(cells.profile[cell] ?? 0) ?? presetProfileForTier(cells.tier[cell] as RoadTier);
    const first = points[0]!;
    const last = points[points.length - 1]!;
    const dx = last.x - first.x;
    const dz = last.z - first.z;
    // A line is offset along the normal (-dz, dx); the high side is the one leaning east and south.
    const lean = dx - dz;
    const side = lean > 0 || (lean === 0 && dz < 0) ? 1 : -1;
    // Lines come low offset first, a water line and its sewer to a pair; each pair's own number.
    const lines = mainLinesOf(profile);
    lines.forEach((line, i) => {
      runs.push({
        flow: line.flow,
        points: offsetPolyline(points, line.offset * side),
        pair: pairs + Math.floor(i / 2),
      });
    });
    pairs += Math.ceil(lines.length / 2);
  }
  return runs;
}
