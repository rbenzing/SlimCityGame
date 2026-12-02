/**
 * The frame a placed building stands in beside a road off the grid.
 *
 * A road off the grid writes no road tile, so a placed building beside one
 * cannot stand on whole tiles against a street tile. It stands in a kerb
 * frame instead, the frame a zoned parcel has: its front line on the
 * right-of-way edge, turned to the road's heading, claiming the tiles whose
 * centres lie in its rectangle. `kerbFrameAt` finds that frame under a point
 * and `kerbFrameRefusal` judges one it is sent, by the same rules, so the
 * ghost and the worker give the same answer.
 *
 * Pure: it reads the layers named in `KerbFrameSource` and nothing else, so
 * the worker's grid and the page's mirror both answer it.
 */
import { TILE_METERS } from '../shared/constants';
import { footprintForRotation } from '../shared/footprint';
import { NO_SENSORS, frontSideOf } from '../shared/kitfront';
import {
  buildingCorners,
  claimedTiles,
  frameCorners,
  toLocal,
  toWorld,
  type WorldPoint,
} from '../shared/lotframe';
import type { PlacementRefusal } from '../shared/placement';
import {
  SAMPLE_STEP_M,
  footprintTiles,
  kerbLine,
  type KerbSample,
  type SegmentGeom,
} from '../shared/roadgeom';
import {
  isFrontageTier,
  type BuildingCatalogEntry,
  type ParcelFrame,
  type TilePoint,
} from '../shared/types';
import { GROUND_HUGGING_LIFT_M, footprintBlocker, type PlaceGround } from './grid';
import {
  DRIVE_CORNER_CLEARANCE_M,
  KERB_CUT_STEP_M,
  frameOnKerb,
  junctionHalfWidthM,
  nearestKerb,
  polygonsOverlap,
  type KerbSource,
} from './plat';
import { isFreeSegment, liveSegments, segmentGeom } from './roadnet';

/** The furthest the front line may stand from the kerb, and the closest to none inside the right of way, metres. */
export const MAX_FRONT_GAP_M = 1;

/** How much further than a building's depth the ghost reaches for a kerb, metres: one tile. */
export const PLOP_KERB_REACH_BEYOND_DEPTH_M = TILE_METERS;

/** The furthest from the cursor a kerb is taken for a building `depthM` deep, metres. */
export function plopKerbReachM(depthM: number): number {
  return depthM + PLOP_KERB_REACH_BEYOND_DEPTH_M;
}

/** The turn off the road's heading a frame sent to the worker may have, radians: 3°, a sample step's bend on the tightest kerb. */
const HEADING_TOLERANCE_RAD = (3 * Math.PI) / 180;
/** The slack the kerb is sampled at, so a frame is judged against samples a metre apart, metres. */
const SAMPLE_SLACK_M = SAMPLE_STEP_M;
/** Float slack on a front line standing exactly on its limit, metres. */
const LINE_SLACK_M = 1e-3;

/**
 * What the predicate reads of the world: the grid layers a building stands on
 * and the roads off the grid with the half width of each. The worker builds
 * it from its grid and its road network, the page from its mirror and the
 * network it decodes (`platSourceOf(...).kerbs` is the second half).
 */
export interface KerbFrameSource {
  grid: PlaceGround;
  kerbs: KerbSource;
}

/** A frame that stands, with what it claims and the kerb it fronts. */
export interface KerbFrame {
  frame: ParcelFrame;
  /** Frontage and depth, metres. */
  w: number;
  d: number;
  /** The tiles whose centres lie in the rectangle. */
  tiles: TilePoint[];
  /** The segment and the side of it (1 left of its direction, -1 right) the frame fronts. */
  seg: number;
  side: 1 | -1;
}

export type KerbFrameResult = ({ ok: true } & KerbFrame) | { ok: false; refusal: PlacementRefusal };

/** The frontage and depth of a kind in a kerb frame, metres; null for a kind that is never framed. */
function lotOf(entry: BuildingCatalogEntry): { w: number; d: number } | null {
  if (entry.offStreet || entry.requiresAdjacent !== undefined) return null;
  // The frame's street edge is the footprint's own front edge: only a front on
  // the footprint's width stands in the upright rectangle the registry stamps.
  const side = frontSideOf(entry, 0, 0, 0, NO_SENSORS);
  if (side !== 'N' && side !== 'S') return null;
  const { w, d } = footprintForRotation(entry, 0);
  return { w: w * TILE_METERS, d: d * TILE_METERS };
}

/** Whether a segment carries general traffic at grade, so that a door and a drive may open onto it. */
function frontsStreet(net: KerbSource['net'], seg: number): boolean {
  return (
    isFrontageTier(net.segTier[seg] ?? 0) &&
    (net.segH0[seg] ?? 0) < GROUND_HUGGING_LIFT_M &&
    (net.segH1[seg] ?? 0) < GROUND_HUGGING_LIFT_M
  );
}

/** Whether a point lies within `reachM` of the box of a segment's end and control points, a cheap cut before its kerb is sampled. */
function nearSegment(geom: SegmentGeom, p: WorldPoint, reachM: number): boolean {
  const points = geom.control === null ? [geom.a, geom.b] : [geom.a, geom.b, geom.control];
  const xs = points.map((q) => q.x / 100);
  const zs = points.map((q) => q.z / 100);
  return (
    p.x >= Math.min(...xs) - reachM &&
    p.x <= Math.max(...xs) + reachM &&
    p.z >= Math.min(...zs) - reachM &&
    p.z <= Math.max(...zs) + reachM
  );
}

interface KerbCandidate {
  seg: number;
  side: 1 | -1;
  kerb: KerbSample[];
  /** The kerb sample nearest the point, and how far it is, metres. */
  near: KerbSample;
  distM: number;
}

/**
 * The kerb nearest `p` of the roads off the grid that front a building, on
 * `p`'s side of the road's centre line, within `reachM`. Segments are taken in
 * slot order and the first of equals wins, so the answer is the same every time.
 */
function nearestFrontageKerb(
  source: KerbFrameSource,
  p: WorldPoint,
  reachM: number,
): KerbCandidate | null {
  const { net } = source.kerbs;
  let best: KerbCandidate | null = null;
  for (const seg of liveSegments(net)) {
    if (!isFreeSegment(net, seg) || !frontsStreet(net, seg)) continue;
    const geom = segmentGeom(net, seg);
    const half = source.kerbs.halfWidthM(seg);
    if (!nearSegment(geom, p, half + reachM)) continue;
    for (const side of [1, -1] as const) {
      const kerb = kerbLine(geom, side, half);
      const near = nearestKerb(kerb, p);
      const distM = Math.hypot(near.x - p.x, near.z - p.z);
      if (distM > reachM) continue;
      // Past the kerb (positive) or toward the road, measured square to the kerb.
      const beyond =
        side * ((p.x - near.x) * -Math.sin(near.heading) + (p.z - near.z) * Math.cos(near.heading));
      if (beyond + half < 0) continue;
      if (best === null || distM < best.distM) best = { seg, side, kerb, near, distM };
    }
  }
  return best;
}

/** The two ends of the stretch of one kerb a frontage may lie in, between the junction clearances, by arc length. */
function kerbStretch(source: KerbFrameSource, c: KerbCandidate): { from: number; to: number } {
  const { net } = source.kerbs;
  const from = junctionHalfWidthM(source.kerbs, net.segA[c.seg]!) + DRIVE_CORNER_CLEARANCE_M;
  const to =
    c.kerb[c.kerb.length - 1]!.s -
    (junctionHalfWidthM(source.kerbs, net.segB[c.seg]!) + DRIVE_CORNER_CLEARANCE_M);
  return { from, to };
}

/**
 * How the kerb meets a frame's front line: the most any kerb sample along the
 * frontage lies in front of the line (`inside`, into the lot) and behind it
 * (`gap`, in the road), metres. The samples are those whose position along the
 * front lies on it, so a shift of the frame in its own depth never changes
 * which they are.
 */
function frontFit(
  kerb: readonly KerbSample[],
  frame: ParcelFrame,
  wM: number,
): { inside: number; gap: number } {
  let inside = -Infinity;
  let gap = -Infinity;
  for (const k of kerb) {
    const { u, v } = toLocal(frame, k.x, k.z);
    if (u < 0 || u > wM) continue;
    inside = Math.max(inside, v);
    gap = Math.max(gap, -v);
  }
  return { inside, gap };
}

/** The first thing that stops a frame standing on the ground it claims, or the tiles it claims. */
function groundOf(
  source: KerbFrameSource,
  frame: ParcelFrame,
  lot: { w: number; d: number },
  seg: number,
  standing: readonly (readonly WorldPoint[])[],
): { refusal: PlacementRefusal } | { tiles: TilePoint[] } {
  const g = source.grid;
  const extentM = g.size * TILE_METERS;
  const corners = frameCorners(frame, lot.w, lot.d);
  if (corners.some((p) => p.x < 0 || p.z < 0 || p.x > extentM || p.z > extentM)) {
    return { refusal: 'offMap' };
  }
  const tiles = claimedTiles(frame, lot.w, lot.d, g.size);
  // A rectangle a tile wide, turned, can hold no tile centre, and a building
  // with no tile has nowhere to be stamped.
  if (tiles.length === 0) return { refusal: 'blocked' };
  // The fronted road's own band holds the kerb tile; every other road off the grid is a road.
  const blocker = footprintBlocker(g, tiles, false);
  if (blocker !== null) return { refusal: blocker };
  if (onOtherRoad(source, tiles, seg)) return { refusal: 'occupied' };
  if (standing.some((q) => polygonsOverlap(corners, q))) return { refusal: 'occupied' };
  return { tiles };
}

/** Whether any of `tiles` lies in the cross-section of a road off the grid other than `seg`. */
function onOtherRoad(source: KerbFrameSource, tiles: readonly TilePoint[], seg: number): boolean {
  const { size, roadFootprint } = source.grid;
  const banded = tiles.filter((t) => roadFootprint[t.z * size + t.x] === 1);
  if (banded.length === 0) return false;
  const { net } = source.kerbs;
  for (const other of liveSegments(net)) {
    if (other === seg || !isFreeSegment(net, other)) continue;
    const geom = segmentGeom(net, other);
    const half = source.kerbs.halfWidthM(other);
    const near = banded.some((t) =>
      nearSegment(
        geom,
        { x: (t.x + 0.5) * TILE_METERS, z: (t.z + 0.5) * TILE_METERS },
        half + TILE_METERS,
      ),
    );
    if (!near) continue;
    const covered = new Set(footprintTiles(geom, half, size));
    if (banded.some((t) => covered.has(t.z * size + t.x))) return true;
  }
  return false;
}

/**
 * The frame `entry` stands in under the world point `point`: the nearest
 * kerb of a road off the grid that carries general traffic at grade, on the
 * point's side of the road, within the building's depth plus one tile; the
 * frontage centred on the point's foot on the kerb and slid along it to lie
 * between the junction clearances; square to the road at the frontage's
 * middle and moved back out of the right of way, which the road may leave up
 * to `MAX_FRONT_GAP_M` in front of it; then every claimed tile and the
 * rectangle checked clear. `standing` are the rectangles of the buildings
 * standing (`buildingCorners`).
 */
export function kerbFrameAt(
  source: KerbFrameSource,
  entry: BuildingCatalogEntry,
  point: WorldPoint,
  standing: readonly (readonly WorldPoint[])[],
): KerbFrameResult {
  const lot = lotOf(entry);
  if (lot === null) return { ok: false, refusal: 'blocked' };
  const c = nearestFrontageKerb(source, point, plopKerbReachM(lot.d));
  if (c === null) return { ok: false, refusal: 'needsStreet' };

  const stretch = kerbStretch(source, c);
  if (stretch.to - stretch.from < lot.w) return { ok: false, refusal: 'kerbTooShort' };
  const s0 = Math.max(stretch.from, Math.min(stretch.to - lot.w, c.near.s - lot.w / 2));

  // Under the pointer first; a rectangle that holds no tile centre slides along
  // the kerb, nearest first and alternating sides, to the first spot that holds
  // one. Every other refusal stands where it is found.
  const reach = Math.floor(TILE_METERS / KERB_CUT_STEP_M);
  for (let n = 0; n <= 2 * reach; n++) {
    const offset = Math.ceil(n / 2) * KERB_CUT_STEP_M * (n % 2 === 1 ? 1 : -1);
    const s = s0 + offset;
    if (s < stretch.from || s > stretch.to - lot.w) continue;
    const frame = frameAlong(c, lot.w, s);
    if (frame === null) {
      if (n === 0) return { ok: false, refusal: 'roadBends' };
      continue;
    }
    if (claimedTiles(frame, lot.w, lot.d, source.grid.size).length === 0) continue;
    const ground = groundOf(source, frame, lot, c.seg, standing);
    if ('refusal' in ground) return { ok: false, refusal: ground.refusal };
    return { ok: true, frame, w: lot.w, d: lot.d, tiles: ground.tiles, seg: c.seg, side: c.side };
  }
  return { ok: false, refusal: 'blocked' };
}

/**
 * The frame of a frontage `wM` wide from arc length `s` along a kerb, moved
 * back out of the right of way until no kerb sample along the frontage lies in
 * the lot; null where the kerb then lies more than `MAX_FRONT_GAP_M` in front.
 */
function frameAlong(c: KerbCandidate, wM: number, s: number): ParcelFrame | null {
  const front = frameOnKerb(c.kerb, c.side, s, wM);
  const fit = frontFit(c.kerb, front, wM);
  const back = Math.max(0, fit.inside);
  if (fit.gap + back > MAX_FRONT_GAP_M + LINE_SLACK_M) return null;
  return back === 0 ? front : toWorldFrame(front, back);
}

/**
 * Whether a rectangle of whole tiles, `w` by `d` from tile (x, z), overlaps
 * the rectangle of a building in a kerb frame, by area: the framed one can
 * overhang tiles whose centres it does not hold, so tiles alone miss it.
 * `framed` are the rectangles of the framed buildings near it.
 */
export function gridFootprintOverlapsFramed(
  x: number,
  z: number,
  w: number,
  d: number,
  framed: readonly (readonly WorldPoint[])[],
): boolean {
  const corners = buildingCorners({ x, z, w, d });
  return framed.some((q) => polygonsOverlap(corners, q));
}

/** The frame moved `by` metres into its lot. */
function toWorldFrame(frame: ParcelFrame, by: number): ParcelFrame {
  const moved = toWorld(frame, 0, by);
  return { x: moved.x, z: moved.z, heading: frame.heading };
}

/**
 * Why a frame someone sends cannot stand, or null when it can: it must front
 * a kerb of a road off the grid that carries general traffic at grade, square
 * to it and facing away, between the junction clearances, with its front
 * line on the right-of-way edge or at most `MAX_FRONT_GAP_M` in front of
 * it, on ground that is clear. A kind that is never framed is `blocked`.
 */
export function kerbFrameRefusal(
  source: KerbFrameSource,
  entry: BuildingCatalogEntry,
  frame: ParcelFrame,
  standing: readonly (readonly WorldPoint[])[],
): PlacementRefusal | null {
  const lot = lotOf(entry);
  if (lot === null) return 'blocked';
  const mid = toWorld(frame, lot.w / 2, 0);
  const c = nearestFrontageKerb(source, mid, MAX_FRONT_GAP_M + SAMPLE_SLACK_M);
  if (c === null) return 'needsStreet';
  const expected = frameOnKerb(c.kerb, c.side, c.near.s - lot.w / 2, lot.w).heading;
  const turn = Math.abs(
    Math.atan2(Math.sin(frame.heading - expected), Math.cos(frame.heading - expected)),
  );
  if (turn > HEADING_TOLERANCE_RAD) return 'needsStreet';

  const stretch = kerbStretch(source, c);
  const from = c.near.s - lot.w / 2;
  if (from < stretch.from - SAMPLE_SLACK_M || from + lot.w > stretch.to + SAMPLE_SLACK_M) {
    return 'kerbTooShort';
  }
  const fit = frontFit(c.kerb, frame, lot.w);
  if (fit.inside > LINE_SLACK_M || fit.gap > MAX_FRONT_GAP_M + LINE_SLACK_M) return 'roadBends';

  const ground = groundOf(source, frame, lot, c.seg, standing);
  return 'refusal' in ground ? ground.refusal : null;
}
