/**
 * What a road drag off the grid lays, as one ordered list of steps: the free
 * roads it splits, then the road itself as the pieces between the nodes it
 * makes. The road tool plans its preview and its commit through this, so both
 * give one verdict; a step list that comes back ok lays as it stands.
 */

import { TILE_METERS } from '../shared/constants';
import {
  MIN_SEGMENT_M,
  distanceToCentreLineM,
  leavingDirection,
  pointAt,
  sampleCentreLine,
  tileCentreCm,
} from '../shared/roadgeom';
import type { CmPoint, MPoint, SegmentGeom } from '../shared/roadgeom';
import type { Command, GridState, RoadNet, RoadProfile, TilePoint } from '../shared/types';
import {
  END_CLEARANCE_M,
  RUNS_INTO_FREE_ROAD,
  SPLIT_MATCH_M,
  deriveRoadFootprint,
  freeJunctionTiles,
  gridRunRefusal,
  halfWidthOf,
  laySegment,
  nearestRoadPoint,
  nodeAt,
  planSegment,
  profileOf,
  splitGeom,
  splitRefusal,
  splitSegment,
} from './freeroads';
import type { ProfileLookup, SegmentGround, SegmentRequest } from './freeroads';
import { decodeRoadNetwork, encodeRoadNetwork, isFreeSegment, segmentGeom } from './roadnet';

/** One thing a drag lays, in the order it is laid. */
export type DragStep =
  | { kind: 'split'; at: CmPoint }
  | { kind: 'segment'; a: CmPoint; b: CmPoint; control: CmPoint | null }
  | { kind: 'grid'; tiles: TilePoint[] };

export type DragPlan =
  | {
      ok: true;
      steps: DragStep[];
      /** The length of each piece laid, in order: the world prices each by its own. */
      piecesM: number[];
      lengthM: number;
    }
  | { ok: false; reason: string };

/**
 * Where a road's end, carried along its own line, meets the centre line of a
 * free road its end cap would touch; null where it touches none, or the two
 * run too nearly side by side to meet.
 */
function carriedEnd(
  net: RoadNet,
  geom: SegmentGeom,
  end: 'a' | 'b',
  half: number,
  lookup: ProfileLookup,
): CmPoint | null {
  const p = geom[end];
  const pm = { x: p.x / 100, z: p.z / 100 };
  const out = leavingDirection(geom, end);
  // Forward is the way the road is going as it runs out of its end.
  const d: MPoint = { x: -out.x, z: -out.z };
  let best: { at: MPoint; away: number } | null = null;
  for (let s = 0; s < net.segSlots; s++) {
    if (net.segLive[s] !== 1 || !isFreeSegment(net, s)) continue;
    const samples = sampleCentreLine(segmentGeom(net, s));
    const reach = half + halfWidthOf(profileOf(net.segProfile[s]!, lookup)) + END_CLEARANCE_M;
    if (distanceToCentreLineM(pm, samples) >= reach) continue;
    for (let i = 1; i < samples.length; i++) {
      const q = samples[i - 1]!;
      const r = samples[i]!;
      const vx = r.x - q.x;
      const vz = r.z - q.z;
      // Solve pm + k d = q + u v for the piece's u and the distance k.
      const den = d.x * vz - d.z * vx;
      if (Math.abs(den) < 1e-9) continue;
      const k = ((q.x - pm.x) * vz - (q.z - pm.z) * vx) / den;
      const u = ((q.x - pm.x) * d.z - (q.z - pm.z) * d.x) / den;
      if (u < 0 || u > 1 || Math.abs(k) > 2 * reach) continue;
      if (best === null || Math.abs(k) < best.away) {
        best = { at: { x: q.x + vx * u, z: q.z + vz * u }, away: Math.abs(k) };
      }
    }
  }
  if (best === null) return null;
  const hit = nearestRoadPoint(
    net,
    { x: Math.round(best.at.x * 100), z: Math.round(best.at.z * 100) },
    ROAD_HIT_M,
  );
  return hit ? hit.at : null;
}

/** How near a computed meeting point must be to a road's line to be put on it, metres. */
const ROAD_HIT_M = 1;

/** The point partway along a free road where an end lands, if it is not at a node. */
function splitAt(net: RoadNet, p: CmPoint): CmPoint | null {
  if (nodeAt(net, p) >= 0) return null;
  const hit = nearestRoadPoint(net, p, SPLIT_MATCH_M);
  return hit ? p : null;
}

/**
 * Plans a road dragged from `req.a` to `req.b`. With `roadSnap` an end that
 * would rest against another road's cross-section is carried along the road's
 * own line to that road's centre line and joined there. Every end that lands
 * partway along a free road splits it. The plan is tried piece by piece on a
 * copy of the network, so it is refused for the first rule a piece breaks,
 * with that rule's words.
 */
export function planFreeDrag(
  g: SegmentGround & Pick<GridState, 'roadFlow'>,
  net: RoadNet,
  req: SegmentRequest,
  lookup: ProfileLookup,
  roadSnap: boolean,
): DragPlan {
  return applyFreeDrag(g, decodeRoadNetwork(encodeRoadNetwork(net)), req, lookup, roadSnap);
}

/** `planFreeDrag`, laid into `copy` itself, so a second drag can be planned against the first. */
function applyFreeDrag(
  g: SegmentGround & Pick<GridState, 'roadFlow'>,
  copy: RoadNet,
  req: SegmentRequest,
  lookup: ProfileLookup,
  roadSnap: boolean,
): DragPlan {
  const half = halfWidthOf(profileOf(req.profileId, lookup));
  let geom: SegmentGeom = { a: req.a, b: req.b, control: req.control };
  if (roadSnap) {
    for (const end of ['a', 'b'] as const) {
      const p = geom[end];
      if (nodeAt(copy, p) >= 0 || splitAt(copy, p) !== null) continue;
      const carried = carriedEnd(copy, geom, end, half, lookup);
      if (carried) geom = { ...geom, [end]: carried };
    }
  }
  const steps: DragStep[] = [];
  const split = (at: CmPoint): string | null => {
    const rp = nearestRoadPoint(copy, at, SPLIT_MATCH_M);
    if (!rp) return 'invalid';
    const refusal = splitRefusal(copy, { ...rp, at });
    if (refusal) return refusal;
    splitSegment(copy, { ...rp, at });
    steps.push({ kind: 'split', at });
    return null;
  };
  for (const p of [geom.a, geom.b]) {
    const at = splitAt(copy, p);
    const refusal = at === null ? null : split(at);
    if (refusal) return { ok: false, reason: refusal };
  }
  // Every free road the line crosses is split where it crosses, and every
  // grid road it crosses is met at the centre of the tile nearest the crossing;
  // the road is laid as the pieces between those nodes.
  const crossings = crossingsOf(copy, geom);
  for (const c of crossings) {
    const refusal = split(c.at);
    if (refusal) return { ok: false, reason: refusal };
  }
  const through = [...crossings, ...gridCrossingsOf(g, geom)].sort((a, b) => a.t - b.t);
  const pieces: SegmentGeom[] = [];
  let rest = geom;
  let done = 0;
  for (const c of through) {
    const [left, right] = splitGeom(rest, (c.t - done) / (1 - done), c.at);
    pieces.push(left);
    rest = right;
    done = c.t;
  }
  pieces.push(rest);
  const piecesM: number[] = [];
  for (const p of pieces) {
    const plan = planSegment(g, copy, { ...req, ...p }, lookup);
    if (!plan.ok) return plan;
    laySegment(g, copy, plan, { ...req, ...p });
    steps.push({ kind: 'segment', ...p });
    piecesM.push(plan.lengthM);
  }
  return { ok: true, steps, piecesM, lengthM: piecesM.reduce((sum, m) => sum + m, 0) };
}

/** Where a line crosses the centre line of a free road: the point on that road, and how far along the line. */
interface Crossing {
  at: CmPoint;
  t: number;
}

/**
 * The places the centre line of `geom` crosses a free road's, nearest its
 * start first, each as the point on the road it crosses and how far along
 * `geom` it is. Two samples of one line that cross one of the other count
 * once.
 */
function crossingsOf(net: RoadNet, geom: SegmentGeom): Crossing[] {
  const mine = sampleCentreLine(geom);
  const found: Crossing[] = [];
  for (let s = 0; s < net.segSlots; s++) {
    if (net.segLive[s] !== 1 || !isFreeSegment(net, s)) continue;
    const theirGeom = segmentGeom(net, s);
    const theirs = sampleCentreLine(theirGeom);
    for (let i = 1; i < mine.length; i++) {
      const p = mine[i - 1]!;
      const pv = { x: mine[i]!.x - p.x, z: mine[i]!.z - p.z };
      for (let j = 1; j < theirs.length; j++) {
        const q = theirs[j - 1]!;
        const qv = { x: theirs[j]!.x - q.x, z: theirs[j]!.z - q.z };
        const den = pv.x * qv.z - pv.z * qv.x;
        if (Math.abs(den) < 1e-9) continue;
        const u = ((q.x - p.x) * qv.z - (q.z - p.z) * qv.x) / den;
        const w = ((q.x - p.x) * pv.z - (q.z - p.z) * pv.x) / den;
        // Half open, so a crossing that falls on a sample is found once.
        if (u < 0 || u >= 1 || w < 0 || w >= 1) continue;
        const t = p.t + (mine[i]!.t - p.t) * u;
        const tt = q.t + (theirs[j]!.t - q.t) * w;
        // A road that only begins or ends on the other is joined there, not crossed.
        if (t < 1e-9 || t > 1 - 1e-9 || tt < 1e-9 || tt > 1 - 1e-9) continue;
        const there = pointAt(theirGeom, tt);
        const near = { x: Math.round(there.x * 100), z: Math.round(there.z * 100) };
        const hit = nearestRoadPoint(net, near, 0.5);
        const at = hit && hit.seg === s ? hit.at : near;
        if (!found.some((f) => Math.hypot(f.at.x - at.x, f.at.z - at.z) < 100)) {
          found.push({ at, t });
        }
      }
    }
  }
  return found.sort((a, b) => a.t - b.t);
}

/** What lays a plan's steps: the road's tier, profile and way it runs, and its section if it is not a preset. */
export interface DragRoad {
  tier: SegmentRequest['tier'];
  profileId: number;
  flow: number;
  profile: RoadProfile | null;
}

/**
 * The commands that lay a plan's steps, in order, for the world to take as one
 * batch. `grid` makes the command that lays a run of grid tiles.
 */
export function dragCommands(
  steps: readonly DragStep[],
  road: DragRoad,
  grid: (tiles: TilePoint[]) => Command = (tiles) => ({
    kind: 'buildRoad',
    tier: road.tier,
    tiles,
    elevation: 0,
  }),
): Command[] {
  const out: Command[] = [];
  let defined = road.profile === null;
  for (const step of steps) {
    if (step.kind === 'split') {
      out.push({ kind: 'splitSegment', at: step.at });
      continue;
    }
    if (!defined && road.profile) {
      out.push({ kind: 'defineRoadProfile', id: road.profileId, profile: road.profile });
      defined = true;
    }
    if (step.kind === 'grid') {
      out.push(grid(step.tiles));
      continue;
    }
    const segment: Command = {
      kind: 'buildSegment',
      tier: road.tier,
      a: step.a,
      b: step.b,
      flow: road.flow,
    };
    if (step.control) segment.control = step.control;
    if (road.profile) segment.profile = road.profileId;
    out.push(segment);
  }
  return out;
}

/**
 * Where the centre line of `geom` crosses grid roads: for each run of road
 * tiles it passes over, between its two ends, the centre of the tile in the
 * middle of the run and how far along `geom` that is. A road that begins or
 * ends on a grid road is joined there, not crossed.
 */
function gridCrossingsOf(g: SegmentGround, geom: SegmentGeom): Crossing[] {
  const samples = sampleCentreLine(geom);
  const tileOf = (p: MPoint): number =>
    Math.floor(p.z / TILE_METERS) * g.size + Math.floor(p.x / TILE_METERS);
  const onRoad = (p: MPoint): boolean => {
    const idx = tileOf(p);
    return (g.roadTier[idx] ?? 0) !== 0 && (g.roadElevation[idx] ?? 0) === 0;
  };
  const found: Crossing[] = [];
  let i = 0;
  while (i < samples.length) {
    if (!onRoad(samples[i]!)) {
      i++;
      continue;
    }
    let j = i;
    while (j + 1 < samples.length && onRoad(samples[j + 1]!)) j++;
    const mid = samples[(i + j) >> 1]!;
    if (i > 0 && j < samples.length - 1) {
      const tx = Math.floor(mid.x / TILE_METERS);
      const tz = Math.floor(mid.z / TILE_METERS);
      found.push({ at: { x: tileCentreCm(tx), z: tileCentreCm(tz) }, t: mid.t });
    }
    i = j + 1;
  }
  return found;
}

/** Every free road's centre line, sampled. */
function freeLines(net: RoadNet): MPoint[][] {
  const lines: MPoint[][] = [];
  for (let s = 0; s < net.segSlots; s++) {
    if (net.segLive[s] === 1 && isFreeSegment(net, s))
      lines.push(sampleCentreLine(segmentGeom(net, s)));
  }
  return lines;
}

/**
 * Plans a grid drag over `tiles` that meets roads off the grid. Where its
 * line reaches one, the grid run stops at the last tile centre at least
 * `MIN_SEGMENT_M` short of every road's centre line, and a straight piece off
 * the grid carries the same line across the road to the first tile centre that
 * far past it, where grid tiles begin again, or, if the drag stops there, to a
 * node on the last road. The pieces are laid first, so the grid runs find
 * their end nodes at the tile centres. A drag that reaches no road off the
 * grid is one grid run, unchanged. Refused with `RUNS_INTO_FREE_ROAD` where
 * the line does not reach the road's centre line, bends in the road's ground,
 * or begins inside it.
 */
export function planGridDrag(
  g: SegmentGround & Pick<GridState, 'roadFlow' | 'roadFootprint'>,
  net: RoadNet,
  tiles: readonly TilePoint[],
  road: Pick<SegmentRequest, 'tier' | 'profileId' | 'flow'>,
  lookup: ProfileLookup,
): DragPlan {
  if (gridRunRefusal(g, net, tiles) === null) {
    return { ok: true, steps: [{ kind: 'grid', tiles: [...tiles] }], piecesM: [], lengthM: 0 };
  }
  const refuse = { ok: false, reason: RUNS_INTO_FREE_ROAD } as const;
  const junctions = freeJunctionTiles(net, g.size);
  const inFootprint = (t: TilePoint): boolean => {
    if (t.x < 0 || t.z < 0 || t.x >= g.size || t.z >= g.size) return false;
    const idx = t.z * g.size + t.x;
    return g.roadFootprint[idx] === 1 && !junctions.has(idx);
  };
  const centre = (t: TilePoint): CmPoint => ({ x: tileCentreCm(t.x), z: tileCentreCm(t.z) });
  const lines = freeLines(net);
  const tooNear = (t: TilePoint): boolean => {
    const c = centre(t);
    const m = { x: c.x / 100, z: c.z / 100 };
    return lines.some((line) => distanceToCentreLineM(m, line) < MIN_SEGMENT_M);
  };
  const bad = (t: TilePoint): boolean => inFootprint(t) || tooNear(t);
  const straight = (ts: readonly TilePoint[]): boolean =>
    ts.every((t) => t.x === ts[0]!.x) || ts.every((t) => t.z === ts[0]!.z);

  const copy = decodeRoadNetwork(encodeRoadNetwork(net));
  const free: DragStep[] = [];
  const runs: TilePoint[][] = [];
  const piecesM: number[] = [];
  let from = 0;
  let k = 0;
  while (k < tiles.length) {
    if (!inFootprint(tiles[k]!)) {
      k++;
      continue;
    }
    // The last good tile before the road's ground, and the first one past it.
    let a = k - 1;
    while (a >= from && bad(tiles[a]!)) a--;
    if (a < from) return refuse;
    let b = k;
    while (b < tiles.length && bad(tiles[b]!)) b++;
    if (!straight(tiles.slice(a, b + 1))) return refuse;
    const start = centre(tiles[a]!);
    let end: CmPoint;
    if (b < tiles.length) {
      end = centre(tiles[b]!);
    } else {
      // The drag stops in the road's ground: its line ends at the last road it reaches.
      const last = centre(tiles[tiles.length - 1]!);
      const run = { x: Math.sign(last.x - start.x), z: Math.sign(last.z - start.z) };
      const reach = MIN_SEGMENT_M * 100;
      const crossings = crossingsOf(copy, {
        a: start,
        b: { x: last.x + run.x * reach, z: last.z + run.z * reach },
        control: null,
      });
      if (crossings.length === 0) return refuse;
      end = crossings[crossings.length - 1]!.at;
    }
    const plan = applyFreeDrag(
      g,
      copy,
      { ...road, a: start, b: end, control: null },
      lookup,
      false,
    );
    if (!plan.ok) return plan;
    // A line that meets no road is no piece off the grid, whatever it grazes.
    if (!plan.steps.some((s) => s.kind === 'split')) return refuse;
    free.push(...plan.steps);
    piecesM.push(...plan.piecesM);
    runs.push(tiles.slice(from, a + 1));
    from = b;
    k = b;
  }
  if (from < tiles.length) runs.push(tiles.slice(from));
  // Each run is judged against the roads as the pieces leave them.
  const ground = { size: g.size, roadFootprint: new Uint8Array(g.size * g.size) };
  deriveRoadFootprint(ground, copy, lookup);
  for (const run of runs) {
    const refusal = gridRunRefusal(ground, copy, run);
    if (refusal !== null) return { ok: false, reason: refusal };
  }
  return {
    ok: true,
    steps: [...free, ...runs.map((run): DragStep => ({ kind: 'grid', tiles: run }))],
    piecesM,
    lengthM: piecesM.reduce((sum, m) => sum + m, 0),
  };
}
