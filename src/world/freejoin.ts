/**
 * What a road drag off the grid lays, as one ordered list of steps: the free
 * roads it splits, then the road itself as the pieces between the nodes it
 * makes. The road tool plans its preview and its commit through this, so both
 * give one verdict; a step list that comes back ok lays as it stands.
 */

import {
  distanceToCentreLineM,
  leavingDirection,
  sampleCentreLine,
  segmentLengthM,
} from '../shared/roadgeom';
import type { CmPoint, MPoint, SegmentGeom } from '../shared/roadgeom';
import type { Command, RoadNet, RoadProfile } from '../shared/types';
import {
  END_CLEARANCE_M,
  SPLIT_MATCH_M,
  halfWidthOf,
  nearestRoadPoint,
  nodeAt,
  planSegment,
  profileOf,
  splitRefusal,
  splitSegment,
} from './freeroads';
import type { ProfileLookup, SegmentGround, SegmentRequest } from './freeroads';
import { decodeRoadNetwork, encodeRoadNetwork, isFreeSegment, segmentGeom } from './roadnet';

/** One thing a drag lays, in the order it is laid. */
export type DragStep =
  | { kind: 'split'; at: CmPoint }
  | { kind: 'segment'; a: CmPoint; b: CmPoint; control: CmPoint | null };

export type DragPlan =
  { ok: true; steps: DragStep[]; lengthM: number } | { ok: false; reason: string };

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
  g: SegmentGround,
  net: RoadNet,
  req: SegmentRequest,
  lookup: ProfileLookup,
  roadSnap: boolean,
): DragPlan {
  const copy = decodeRoadNetwork(encodeRoadNetwork(net));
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
  for (const p of [geom.a, geom.b]) {
    const at = splitAt(copy, p);
    if (at === null) continue;
    const rp = nearestRoadPoint(copy, at, SPLIT_MATCH_M);
    if (!rp) return { ok: false, reason: 'invalid' };
    const refusal = splitRefusal(copy, { ...rp, at });
    if (refusal) return { ok: false, reason: refusal };
    splitSegment(copy, { ...rp, at });
    steps.push({ kind: 'split', at });
  }
  const piece: SegmentRequest = { ...req, a: geom.a, b: geom.b, control: geom.control };
  const plan = planSegment(g, copy, piece, lookup);
  if (!plan.ok) return plan;
  steps.push({ kind: 'segment', a: geom.a, b: geom.b, control: geom.control });
  return { ok: true, steps, lengthM: segmentLengthM(geom) };
}

/** What lays a plan's steps: the road's tier, profile and way it runs, and its section if it is not a preset. */
export interface DragRoad {
  tier: SegmentRequest['tier'];
  profileId: number;
  flow: number;
  profile: RoadProfile | null;
}

/** The commands that lay a plan's steps, in order, for the world to take as one batch. */
export function dragCommands(steps: readonly DragStep[], road: DragRoad): Command[] {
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
