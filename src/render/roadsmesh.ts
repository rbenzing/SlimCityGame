/**
 * Road tile rendering: one merged, vertex-colored BufferGeometry per chunk.
 * `roadTileVertices` is the pure per-tile helper; the class
 * only owns chunk bookkeeping, BufferGeometry (re)construction, and the
 * median-tree InstancedMeshes.
 *
 * Geometry model: each tile emits a core asphalt plate sized
 * by tier, plus one "extension" quad per side whose mask bit is set — this
 * pushes the plate flush to the tile boundary on every side that connects to
 * another road tile, so a run of connected tiles reads as one seamless
 * carriageway with no gap at the shared edge. Wherever two adjacent sides
 * both connect (a turn, or a junction), a diagonal "corner fill" quad closes
 * the remaining gap at that corner so turns and junction boxes read as solid
 * asphalt. Any side whose mask bit is NOT set (no road neighbor there) gets a
 * raised, near-white sidewalk/shoulder curb strip instead, sized to fill the
 * remaining space out to the tile edge. Lane markings are thin white strips
 * drawn along whichever travel axis the mask indicates, suppressed entirely
 * once a tile has 3+ connections (a junction reads as clean asphalt in its
 * interior, though its connected arms now carry stop-lines + crosswalks).
 *
 * Paint/carriageway detail: true-ratio metric paint, narrower/wider
 * carriageways per tier, proper-intersection stop-lines + zebra crosswalks, a
 * raised avenue median (+ deterministic low trees), and a highway center
 * barrier. See the per-feature comments below for the numeric decisions.
 *
 * Extra tiers: four more tiers reuse every building block (core/extension/
 * corner plates, curbs, axis markings, junction arm markings) through
 * `tierSpec`'s `hasCurbs`/`paved` flags plus new `emitAxisMarkings` cases,
 * rather than duplicating the per-tile assembly logic:
 * - **Gravel** (tier 4): dusty tan, one colour on every tile, a narrower ~7m core, no curbs (bare shoulder — the
 *   underlying terrain shows through), and no paint of any kind (its
 *   `paved: false` gates out both axis markings and junction arm markings).
 * - **Alley** (tier 5): narrow ~6m dark asphalt, no curbs, no centerline (no
 *   `emitAxisMarkings` case), but still `paved: true` so junction arm
 *   markings apply like every other paved tier.
 * - **One-Way** (tier 6): two-lane width/color/markings, plus a periodic
 *   pavement direction arrow (`emitLaneUseArrow`, through) on straight axes every
 *   `ARROW_PERIOD_TILES` global tiles, always pointing toward the
 *   low->high coordinate along that axis (the render-side half of the
 *   sim's directed-edge convention — RoadTileDelta carries no explicit
 *   direction, so this is a fixed cosmetic rule, not sim-fed).
 * - **Four-Lane** (tier 7): avenue-width carriageway with avenue-style
 *   dashed lane dividers + solid double center, but never a median (medians
 *   are gated on tier === Avenue elsewhere, so Four-Lane simply never
 *   qualifies).
 * - **Bus Lane** (tier 8): four-lane-width carriageway with the four-lane
 *   white marking set, plus a terracotta band painted over each curbside lane
 *   and a periodic white transit diamond (`emitColoredLaneBands`).
 * - **Bike Lane** (tier 9): three-lane-width carriageway with the two-lane
 *   white centerline, plus a green edge strip each side and a periodic white
 *   bicycle pictogram (`emitColoredLaneBands`). Both transit variants paint
 *   their colored band on straight runs only; junctions/turns break it.
 * - **Tram** (tier 10), and every road whose profile carries a tram lane: a
 *   street track down each tram lane — two grooved rails flush in a concrete
 *   slab, no sleepers (`emitStreetTrack`) — and NO painted centerline between
 *   two tram lanes (the rails are the centre). Track paints on straight runs
 *   only; junctions/turns break it, same as the colored bands.
 * - **Rail Track** (tier 11): a dedicated heavy-rail line — a dark ballast bed
 *   (`paved: false`, no curbs/markings/crosswalks) carrying two rails on
 *   cross-tie sleepers (`emitRailwayTrack`). Not a street: excluded from the
 *   drivable traffic graph so cosmetic cars never route onto it.
 *
 * Corner rounding: the turn-corner fillet
 * (`emitCornerFillet`) is
 * a real turn radius (~0.5 of the carriageway half-width, capped by the curb
 * strip's own width) that bulges OUTWARD into the curb — a curb-return
 * shape a car could actually round. Because it sits a hair above curb
 * height and the curb strips underneath are unchanged, the curb reads as
 * arcing around the corner (instead of a square notch) as an emergent
 * effect of height layering, with no separate curb-geometry edit needed —
 * see the block comment above `emitCornerFillet` for the full reasoning.
 * Turn tiles additionally get curved lane markings (`emitCurvedMarkings`, the
 * arc analog of `emitAxisMarkings`): each tier's straight-run line set is
 * swept around the quarter-annulus at radius `rMid + offset` — two-lane /
 * one-way single dashed centerline, avenue / four-lane double-solid center +
 * dashed lane lines, highway solid edge lines, gravel / alley none. None of
 * this touches the road GRAPH — centerlines stay grid-aligned tile-to-tile;
 * only this per-tile cosmetic paint/geometry curves.
 */
import * as THREE from 'three';
import { uniform } from 'three/tsl';
import { nightBodyMaterial } from './nightlook';
import {
  flowDirection,
  isStreetTier,
  RoadFlow,
  RoadTileDelta,
  RoadTier,
  stepForFlow,
  tramCrossingAxes,
  tramCrossingRoad,
} from '../shared/types';
import { materialUnit } from './palette';
import { allMovements, pathAt, trackPaths } from './trackpaths';
import type { TrackPath, TrackSide } from './trackpaths';
import { MIN_INSTANCE_CAPACITY, setInstanceCount } from './groundquad';
import type { CulDeSacMark, JunctionControl, RoundaboutMark, TilePoint } from '../shared/types';
import { centredRingTiles } from '../shared/centredring';
import type { RoadProfile } from '../shared/types';
import {
  TILE_METERS,
  CHUNK_TILES,
  CHUNKS_PER_SIDE,
  MAP_SIZE,
  inBounds,
  tileIndex,
  worldToTile,
} from '../shared/constants';
import {
  bendIsNoPassing,
  carriagewayHalfWidthOf,
  carriagewayShiftOf,
  cornerRadiusOf,
  kerbReturnRadiusOf,
  carriagewayWidth,
  worldOrderedProfile,
  FOOTWAY_WIDTH_M,
  hasFootway,
  hasKerbs,
  isPaved,
  kerbWidthOf,
  medianOffsetOf,
  PRESET_LANE_WIDTH_M,
  isServiceClass,
  carriesGuideway,
  isTramTrack,
  presetProfileForTier,
  rankForTier,
  roadClass,
  runsAgainstDrawing,
} from '../shared/roadprofile';
import { isRampNode } from '../shared/junction';
import {
  armSlot,
  laneMovementsFor,
  Movement,
  pocketLaneMovements,
  resolveLaneMovements,
} from '../shared/approach';
import type { MovementSet } from '../shared/approach';
import {
  approachAxis,
  auxiliaryLaneAt,
  sharedTurnLaneAt,
  drawnCrossSection,
  narrowingAhead,
  paintedCrossSection,
  rampMouthAt,
  SECTION_REACH_TILES,
} from '../shared/approachzone';
import { paintsGore } from '../shared/taper';
import {
  RING_APRON_WIDTH_M,
  RING_OUTER_RADIUS_M,
  RING_ROADWAY_WIDTH_M,
  SPLITTER_WIDTH_M,
  type RoundaboutBlock,
} from '../shared/roundabout';
import { culDeSacCentre, culDeSacLegs, culDeSacMarkOf, culDeSacTiles } from '../shared/culdesac';
import { bulbLineRun, bulbStreetOf, culDeSacVertices, type BulbStreet } from './culdesacmesh';
import { axisOfFlow } from '../shared/overpass';
import type { TaperStep } from '../shared/taper';
import type { ApproachAhead, AuxiliaryLane, RampMouth } from '../shared/approachzone';
import {
  CENTRE_PAIR_OFFSET_M,
  centrePair,
  isMedianSideLine,
  markingPlan,
  noPassingCentres,
  noPassingPlan,
  MEDIAN_EDGE_LINE_INSET_M,
  PAINT_HALF_WIDTH_M,
  seamBetween,
  type MarkingLine,
  type MarkingPlan,
} from './roadmarkings';
import {
  emitIsland,
  MEDIAN_CONCRETE_COLOR,
  MEDIAN_CONCRETE_EDGE_M,
  MEDIAN_GRASS_COLOR,
  MEDIAN_RAISE,
  MEDIAN_WIDTH_M,
  stationsAlong,
  type IslandPath,
  type Pt,
} from './medianisland';
import { approachingLanes, approachingSpan, travelLanes } from '../shared/travellanes';
import {
  PARKING_TICK_KERB_CLEARANCE_M,
  type KerbFace,
  type KerbStall,
  type ParkingSetbacks,
} from '../shared/kerbstalls';
import {
  arrivesOn,
  cornerReturnRadius,
  junctionArmLayout,
  junctionArmPaint,
  laneBareSpan,
  type ArmSide,
  type JunctionArmLayout,
  type JunctionArms,
} from '../shared/junctionpaint';
import {
  approachTowardAt,
  blockFaceAt,
  drawnSectionAt,
  halfAt,
  isCollinearMask,
  isStraightRunMask,
  junctionAlong,
  junctionEndsAt,
  openPartnerSide,
  overAlong,
  overSection,
  overTileOf,
  ownSection,
  paintedSectionAt,
  parkingSetbacksAt,
  parkingStyleAt,
  roadAlong,
  roadSurroundings,
  stallsOnTile,
  tierAlong,
  walkableAlong,
  type DriveCut,
  type KerbSurroundings,
  type TileDriveCut,
} from '../shared/kerblayout';
import { corridorPartnerTile } from '../shared/corridor';
import {
  CROSSING_LINE_WIDTH_M,
  KERB_HEIGHT_M,
  crossingRamps,
  kerbRampBox,
  warningPadOf,
  type KerbRamp,
} from '../shared/kerbramps';
import { cutKerbRamps } from './kerbrampmesh';
import { holdStill } from './staticmesh';

/**
 * Where a tile's planned lines sit at ONE end of its run, parallel to the
 * plan's own `solid` and `dashed` arrays. It is the seam value both tiles
 * either side agree on, so neither has to know which of them is the wider.
 */
export interface MarkingSeam {
  solid: number[];
  dashed: number[];
  /** Where each of the plan's coloured bands lies at that end, parallel to `bands`. */
  bands?: { from: number; to: number }[];
}

/**
 * The seam between a tile's own plan and its neighbour's, or its own where
 * there is none. `ownHalf` is this tile's carriageway half-width, which is
 * what says whose paint is in the right place at the boundary — the road
 * bends the wider side in to the narrower, and the paint goes where the road
 * went.
 */
function seamWith(
  plan: MarkingPlan,
  neighbour: MarkingPlan | null,
  half: number,
  ownHalf: number,
): MarkingSeam {
  return seamBetween(plan, neighbour, half, ownHalf);
}

/** The road plate rides this far above the terrain — anything standing ON a road must add it. */
export const ROAD_Y_OFFSET = 0.15;
/** Max sub-quad edge length (m) when a road quad is tessellated to follow a slope. */
const ROAD_QUAD_MAX_CELL_M = 2;
/**
 * Height spread below which a quad is flat and stays one quad. Below the 3 mm
 * a coloured lane rides over the asphalt, so a flat plate and the exactly
 * conforming band over it can never swap places.
 */
const ROAD_QUAD_FLAT_EPSILON_M = 0.002;
/** Lane markings sit a hair above the road surface to avoid z-fighting. */
export const MARK_Y_OFFSET = 0.16;
/** Sidewalk/shoulder curbs stand physically proud of the road surface. */
const CURB_RAISE = KERB_HEIGHT_M;
export const CURB_Y_OFFSET = ROAD_Y_OFFSET + CURB_RAISE;

const TILE_HALF = TILE_METERS / 2;

/** A wide white channelizing line is 12 in: twice the normal 6 in line (MUTCD 3B.08). */
const GORE_LINE_HALF_M = 0.15;
/** Chevrons are at least 12 in wide on a road posted 45 mph or more (MUTCD 3B.25). */
const GORE_CHEVRON_HALF_M = 0.15;
/** Chevron arms make 30 to 45 degrees with the lines they meet (MUTCD 3B.25). */
const GORE_CHEVRON_ANGLE_RAD = (40 * Math.PI) / 180;
/** How wide an exit's neutral area is at its nose, metres. A dial: wide enough to hold chevrons. */
const GORE_NOSE_WIDTH_M = 3;
/** The centre of the channelizing line beside the through lane, in from the tile's edge. */
const GORE_LINE_INSET_M = 0.3;
/** The first chevron's point, back from the nose; and the pitch and least width that keep them apart and legible. */
const GORE_CHEVRON_FIRST_M = 2;
const GORE_CHEVRON_PITCH_M = 3;
const GORE_CHEVRON_MIN_WIDTH_M = 0.7;

/**
 * Neighbor bitmask directions — matches GridState.roadMask / RoadTileDelta.mask
 * (shared/types.ts) and src/world/roads.ts computeMask: N = neighbor at
 * (x, z-1), E = (x+1, z), S = (x, z+1), W = (x-1, z).
 */
const NORTH = 1;
const EAST = 2;
const SOUTH = 4;
const WEST = 8;

/**
 * Sidewalk/shoulder band: raised strip along tile edges that border a
 * non-road tile. Its width is not a fixed
 * constant — it's whatever is left between the tier's carriageway edge and
 * the tile boundary, so two-lane's much narrower carriageway (below) makes
 * the band widen to fill, while avenue/highway's wider carriageways leave a
 * narrower band that reads as a shoulder rather than a full sidewalk.
 */
export const SIDEWALK_COLOR: readonly [number, number, number] = [0.82, 0.81, 0.79];

/** Lane paint: uniformly white across tiers, not tier-tinted. */
export const MARKING_COLOR: readonly [number, number, number] = [0.95, 0.95, 0.96];
export { PAINT_HALF_WIDTH_M };

/**
 * A broken line's metrics, at the size one is actually painted: a 10 ft
 * segment with a 30 ft gap, which is 3.05 m of paint every 12.2 m. The
 * one-to-three ratio is the whole of what a driver reads a broken line by, and
 * it is the same figure for a lane line and for a centre line, so both come
 * from here.
 *
 * Phase is always anchored at GLOBAL world-meter 0 — never a per-tile or
 * per-chunk local origin — so painted segments line up continuously across
 * every tile and chunk seam (see dashSegments).
 */
export const DASH_PAINT_LENGTH_M = 3.05;
export const DASH_GAP_LENGTH_M = 9.15;
export const DASH_PERIOD_M = DASH_PAINT_LENGTH_M + DASH_GAP_LENGTH_M;
/** The shortest line segment the MUTCD uses, 2 ft; a broken line is never cut shorter. */
export const MIN_DASH_LENGTH_M = 0.6;
/** A lane line closer than this to the edge line beside it bounds no lane: the strip between is narrower than any vehicle. */
const LANE_LINE_MERGE_M = 1;

/**
 * Painted sub-segments of a metric dash pattern (period DASH_PERIOD_M,
 * anchored at global world-meter 0) that fall within [lo, hi] — a GLOBAL
 * world-meter range along the travel axis. Clipped to the query range, so a
 * dash straddling a tile or chunk boundary appears as two adjacent clipped
 * segments (one per query) that together reconstruct the same coverage as
 * one wider query — see the seam-continuity tests. Returns [] for an empty
 * or inverted range.
 *
 * An end the line is CUT at (it stops there, rather than running on into the
 * next tile) paints no remainder shorter than MIN_DASH_LENGTH_M: a broken line
 * never ends in a sliver.
 */
export function dashSegments(
  lo: number,
  hi: number,
  cut: { lo?: boolean; hi?: boolean } = {},
): Array<[number, number]> {
  if (hi <= lo) return [];
  const segments: Array<[number, number]> = [];
  const firstK = Math.floor(lo / DASH_PERIOD_M) - 1;
  const lastK = Math.ceil(hi / DASH_PERIOD_M) + 1;
  for (let k = firstK; k <= lastK; k++) {
    const segStart = k * DASH_PERIOD_M;
    const segEnd = segStart + DASH_PAINT_LENGTH_M;
    const clippedStart = Math.max(segStart, lo);
    const clippedEnd = Math.min(segEnd, hi);
    if (clippedEnd <= clippedStart) continue;
    const sliver =
      clippedEnd - clippedStart < MIN_DASH_LENGTH_M - 1e-9 &&
      ((cut.lo === true && clippedStart === lo) || (cut.hi === true && clippedEnd === hi));
    if (!sliver) segments.push([clippedStart, clippedEnd]);
  }
  return segments;
}

/** Where a broken line's pattern lies: the metre of the pattern at a point, and which way it grows along the line. */
export interface DashPhase {
  origin: number;
  sign: 1 | -1;
}

/**
 * The dashes of the broken line through a bend `length` metres along it, given
 * the pattern of the run before it (its phase at the bend's start) and of the
 * run after it (its phase at the bend's end). The line is one line: its dashes
 * stay 3.05 m and its gaps stretch or shrink evenly between the last dash of the
 * run before and the first of the run after, so that the pattern leaves the bend
 * exactly in the phase the next run starts with. The number of dashes between
 * is the one that changes the gap least. Two dashes closer than half the
 * standard gap are one dash.
 */
export function bendDashes(
  near: DashPhase,
  far: DashPhase,
  length: number,
): Array<[number, number]> {
  /** Every dash of a pattern, as metres along the line, that touches `lo..hi`; `shift` puts the pattern's own origin there. */
  const dashesOf = (
    phase: DashPhase,
    shift: number,
    lo: number,
    hi: number,
  ): [number, number][] => {
    const a = lo - shift;
    const b = hi - shift;
    const [from, to] =
      phase.sign > 0 ? [phase.origin + a, phase.origin + b] : [phase.origin - b, phase.origin - a];
    const out: [number, number][] = [];
    for (
      let k = Math.floor(from / DASH_PERIOD_M) - 1;
      k <= Math.ceil(to / DASH_PERIOD_M) + 1;
      k++
    ) {
      const start = k * DASH_PERIOD_M;
      const end = start + DASH_PAINT_LENGTH_M;
      out.push(
        phase.sign > 0
          ? [start - phase.origin + shift, end - phase.origin + shift]
          : [phase.origin - end + shift, phase.origin - start + shift],
      );
    }
    return out.sort((p, q) => p[0] - q[0]);
  };
  // The last dash of the run before that starts at or before the bend, and the
  // first dash of the run after that ends at or past it: the bend carries on
  // from the one and runs up to the other.
  const before = dashesOf(near, 0, -DASH_PERIOD_M, length + DASH_PERIOD_M)
    .filter(([start]) => start <= 1e-9)
    .at(-1);
  const after = dashesOf(far, length, -DASH_PERIOD_M, length + DASH_PERIOD_M).find(
    ([, end]) => end >= length - 1e-9,
  );
  if (!before || !after) return [];
  const clip = (lo: number, hi: number): [number, number] | null =>
    Math.min(length, hi) - Math.max(0, lo) > 1e-9 ? [Math.max(0, lo), Math.min(length, hi)] : null;
  const minGap = DASH_GAP_LENGTH_M / 2;
  // What lies between the two dashes, from the end of one to the start of the next.
  const open = after[0] - before[1];
  const dashes: ([number, number] | null)[] = [];
  if (open < minGap - 1e-9) {
    // Too close for a gap: the two are one dash.
    dashes.push(clip(before[0], after[1]));
  } else {
    // The dashes between keep their length and lie whole inside the bend, so none is cut
    // short by it; their gaps stretch or shrink evenly where that leaves room, and the
    // number of them is the one that changes the gaps least.
    const latest = length - DASH_PAINT_LENGTH_M;
    let best: { starts: number[]; worst: number } | null = null;
    for (let n = 0; n <= Math.floor((open - minGap) / (DASH_PAINT_LENGTH_M + minGap)); n++) {
      if (n > 0 && latest < 0) break;
      const gap = (open - n * DASH_PAINT_LENGTH_M) / (n + 1);
      const starts = Array.from({ length: n }, (_, k) =>
        Math.min(
          Math.max(before[1] + (k + 1) * gap + k * DASH_PAINT_LENGTH_M, 0),
          Math.max(latest, 0),
        ),
      );
      const gaps = [...starts, after[0]].map(
        (start, k) => start - (k === 0 ? before[1] : starts[k - 1]! + DASH_PAINT_LENGTH_M),
      );
      if (gaps.some((g) => g < minGap - 1e-9)) continue;
      const worst = Math.max(...gaps.map((g) => Math.abs(g - DASH_GAP_LENGTH_M)));
      if (!best || worst < best.worst) best = { starts, worst };
    }
    dashes.push(clip(before[0], before[1]));
    for (const start of best?.starts ?? []) dashes.push(clip(start, start + DASH_PAINT_LENGTH_M));
    dashes.push(clip(after[0], after[1]));
  }
  return dashes.filter((d): d is [number, number] => d !== null);
}

/**
 * A broken centre line along a stretch `from..to`, split where an end meets a
 * no-passing zone: the dashes that stay, and the stretches there that carry the
 * solid pair instead. The pair runs out from the zone to the next dash that is
 * at least half a dash long, so the dashes meet it with no gap and no single
 * solid line, and no stub of a dash is left beside it.
 */
export function noPassingRuns(
  runs: ReadonlyArray<[number, number]>,
  from: number,
  to: number,
  join: { from: boolean; to: boolean },
): { dashes: Array<[number, number]>; pair: Array<[number, number]> } {
  const dashes = runs.map(([lo, hi]): [number, number] => [lo, hi]);
  const stub = (run: [number, number]): boolean => run[1] - run[0] < DASH_PAINT_LENGTH_M / 2 - 1e-9;
  if (join.from) {
    while (dashes.length > 0 && dashes[0]![0] <= from + 1e-9 && stub(dashes[0]!)) dashes.shift();
  }
  if (join.to) {
    while (dashes.length > 0 && dashes.at(-1)![1] >= to - 1e-9 && stub(dashes.at(-1)!))
      dashes.pop();
  }
  const pair: Array<[number, number]> = [];
  if (join.from) pair.push([from, dashes.length > 0 ? dashes[0]![0] : to]);
  // With no dash left, the one pair from the start already runs to the end.
  if (join.to && !(join.from && dashes.length === 0)) {
    pair.push([dashes.length > 0 ? dashes.at(-1)![1] : from, to]);
  }
  return { dashes, pair: pair.filter(([lo, hi]) => hi - lo > 1e-9) };
}

/**
 * Road sizing rule (user 2026-07-29): one lane is 1.5× the widest vehicle, and
 * a sidewalk is 0.5× a lane. The widest vehicle is the bus at 2.5m
 * (render/vehicles.ts sizeForKind), so a lane is 3.75m and a sidewalk 1.875m.
 * A tier's carriageway = laneCount × LANE_WIDTH_M; whatever the carriageway +
 * two sidewalks leave of the 16m tile is a grass verge (narrow local streets
 * get a wide verge; 4-lane arterials fill the tile and the sidewalk clamps).
 */
export const LANE_WIDTH_M = PRESET_LANE_WIDTH_M;
export const SIDEWALK_WIDTH_M = FOOTWAY_WIDTH_M;
/** Half-carriageway as a fraction of TILE_METERS, from a tier's lane count. */
const laneFraction = (lanes: number): number => (lanes * LANE_WIDTH_M) / (2 * TILE_METERS);

export const TWO_LANE_HALF_WIDTH_FRACTION = laneFraction(2); // 7.5m carriageway
// 16.2 m: four full lanes about a 1.2 m refuge median, which is what an avenue
// spends on carriageway once the tile can also pay for a full footway each
// side.
export const AVENUE_HALF_WIDTH_FRACTION = 16.2 / (2 * TILE_METERS);
/**
 * Motorway: one carriageway of three lanes, between a narrow median-side
 * shoulder and a full hard shoulder on the verge side — 15.45 m. A dual
 * carriageway is two of these laid side by side.
 */
const HIGHWAY_MEDIAN_SHOULDER_M = 1.2;
const HIGHWAY_HARD_SHOULDER_M = 3.0;
export const HIGHWAY_HALF_WIDTH_FRACTION =
  laneFraction(3) + (HIGHWAY_MEDIAN_SHOULDER_M + HIGHWAY_HARD_SHOULDER_M) / (2 * TILE_METERS);
/** Gravel: rural ~1.5-lane. */
export const GRAVEL_HALF_WIDTH_FRACTION = laneFraction(1.5);
/** Alley: single lane. */
export const ALLEY_HALF_WIDTH_FRACTION = laneFraction(1);
/** Four-Lane: 4 lanes, no median. */
export const FOUR_LANE_HALF_WIDTH_FRACTION = laneFraction(4);
/** Bus Lane: 4 lanes wide (the outer curbside lane each side is a painted bus lane). */
export const BUS_LANE_HALF_WIDTH_FRACTION = laneFraction(4);
/** Bike Lane: 3 lanes wide — two travel lanes plus a painted edge bike lane each side. */
export const BIKE_LANE_HALF_WIDTH_FRACTION = laneFraction(3);
/** Tram Track: a shared two-lane street with rails embedded down the centre. */
export const TRAM_HALF_WIDTH_FRACTION = laneFraction(2);
/** Rail Track: a dedicated single-track ballast corridor (~5.6m wide), no traffic lanes. */
export const RAIL_HALF_WIDTH_FRACTION = laneFraction(1.5);

/** Gravel's dusty tan: one surface, the same on every tile so no seam shows. */
const GRAVEL_BASE_COLOR: readonly [number, number, number] = [0.62, 0.55, 0.42];
/**
 * Asphalt: one shade for every paved road, quiet street to motorway. It sits
 * clear of the mid-grey band (0.45..0.58) that reads as a physical concrete
 * median or divider, so plain carriageway never looks like a raised band.
 */
const ASPHALT_COLOR: readonly [number, number, number] = [0.42, 0.42, 0.43];
/** Railway rail: bright steel, distinctly lighter/metallic against the ballast (but below marking white). */
const RAILWAY_RAIL_COLOR: readonly [number, number, number] = [0.7, 0.71, 0.74];
/** Railway sleeper (cross-tie): dark creosote timber. */
const RAILWAY_SLEEPER_COLOR: readonly [number, number, number] = [0.26, 0.22, 0.19];
/** Standard gauge: 1,435 mm between the inner faces of the two running rails. */
export const STANDARD_GAUGE_M = 1.435;
/** Rail ribbon half-width + sleeper metrics. */
export const RAILWAY_RAIL_HALF_W_M = 0.07;
/** Each railway rail's centre sits half a head beyond half the gauge from the track's centre. */
export const RAILWAY_GAUGE_HALF_M = STANDARD_GAUGE_M / 2 + RAILWAY_RAIL_HALF_W_M;
const RAILWAY_SLEEPER_HALF_LEN_M = 1.15;
const RAILWAY_SLEEPER_HALF_W_M = 0.16;
const RAILWAY_SLEEPER_PERIOD_M = 1.6;
/** Sleepers sit on the bed; rails ride a hair above the sleepers, both below the marking layer. */
const RAILWAY_SLEEPER_Y_OFFSET = ROAD_Y_OFFSET + 0.004;
export const RAILWAY_RAIL_Y_OFFSET = ROAD_Y_OFFSET + 0.012;
/**
 * Street track's concrete slab: the clean-concrete swatch's warm neutral a
 * shade over the asphalt, and well under the raised median's concrete, so it
 * reads as paving flush with the road rather than a kerbed island.
 */
export const TRAM_SLAB_COLOR: readonly [number, number, number] = [0.48, 0.48, 0.47];
/** The slab is as wide as the outer rails plus 0.56 m either side, rounded. */
const TRAM_SLAB_HALF_W_M = 1.35;
/** Street rail: the dark steel of a girder rail's head, flush in the slab. */
export const TRAM_RAIL_COLOR = materialUnit('metalPlates');
/** The rail's groove, dark with the dirt that fills it. */
export const TRAM_GROOVE_COLOR = materialUnit('darkBitumen');
/** A 59R2 girder rail's head, 56 mm across, and the 42 mm groove on its gauge side. */
const TRAM_RAIL_HALF_W_M = 0.028;
/** Standard gauge is 1,435 mm between the heads' inner faces: each head's centre sits half a head beyond half of it. */
export const TRAM_GAUGE_HALF_M = STANDARD_GAUGE_M / 2 + TRAM_RAIL_HALF_W_M;
const TRAM_GROOVE_W_M = 0.042;
/** Slab on the road, groove on the slab, rail head 4 mm proud of it; all under the paint. */
const TRAM_SLAB_Y_OFFSET = ROAD_Y_OFFSET + 0.004;
const TRAM_GROOVE_Y_OFFSET = TRAM_SLAB_Y_OFFSET + 0.002;
export const TRAM_RAIL_Y_OFFSET = TRAM_SLAB_Y_OFFSET + 0.004;
/** Rail Track ballast bed: dark crushed-stone grey, distinct from asphalt tiers and gravel's tan. */
const RAIL_BALLAST_COLOR: readonly [number, number, number] = [0.34, 0.33, 0.31];
/** Painted bus-lane surface (terracotta red — the universal transit-lane tint). */
export const BUS_LANE_PAINT_COLOR: readonly [number, number, number] = [0.6, 0.24, 0.18];
/** Painted bike-lane surface (deep green). */
export const BIKE_LANE_PAINT_COLOR: readonly [number, number, number] = [0.13, 0.42, 0.22];
/** Colored lane fill sits above the asphalt plate but below the white lane paint, so markings/glyphs read on top. */
const LANE_TINT_Y_OFFSET = ROAD_Y_OFFSET + 0.003;

/**
 * How close two same-coloured bands must be for `paintBandsAt` to call them
 * one band. Adjacent triangles of one rectangle share an edge exactly, so this
 * only has to survive float rounding — wide enough and a bike lane and the
 * edge line beside it would be read as one wider band.
 */
const BAND_MERGE_EPS_M = 0.002;

/**
 * How much of a tile's length a band must reach to count as one. Short of
 * this it is a dash, a stencil or a stop bar: a mark laid on a schedule of its
 * own rather than a piece of the cross-section, and not something every tile
 * owes.
 */
const BAND_FULL_LENGTH_FRACTION = 0.98;

interface QuadSpec {
  halfWidthFraction: number;
  color: readonly [number, number, number];
  /** Raised sidewalk/shoulder curbs on unconnected sides (false: bare — no curb geometry at all). */
  hasCurbs: boolean;
  /** Whether this tier is painted at all: gates axis markings AND junction arm markings (false only for Gravel). */
  paved: boolean;
}

/** Carriageway half-width (meters) for a tier — the road-edge distance from the centerline, e.g. for placing curbside props. */
export function carriagewayHalfWidthMeters(tier: RoadTier): number {
  return carriagewayHalfWidthOf(presetProfileForTier(tier));
}

/**
 * Width (meters) of the curb strip a tier actually draws outside its
 * carriageway — a full footway where the tile has room for one, clamped to
 * whatever is left over where it does not. A motorway or an avenue is 15m of
 * carriageway in a 16m tile, so it gets half a metre of curb, not a pavement:
 * its shoulders are inside the paved width already. Gravel, alley and rail draw
 * no curb at all.
 *
 * This is what anything standing beside a road must measure from — lamps,
 * signs, and the deck of a bridge. Assuming a full footway instead leaves a
 * motorway bridge two metres wider than its road on each side, with the lamps
 * marooned out in the middle of the empty strip.
 */
export function curbWidthMeters(tier: RoadTier): number {
  return kerbWidthOf(presetProfileForTier(tier));
}

/**
 * The shade a surface is: one asphalt for every paved road, the gravel tan
 * for a dirt track, ballast for a railway. What tells one paved road from
 * another is its width and its markings, not its colour.
 */
export function surfaceColor(profile: RoadProfile): readonly [number, number, number] {
  switch (roadClass(profile.class).surface) {
    case 'gravel':
      return GRAVEL_BASE_COLOR;
    case 'ballast':
      return RAIL_BALLAST_COLOR;
    default:
      return ASPHALT_COLOR;
  }
}
/**
 * The geometry a road draws, read from its cross-section: the paved width
 * between the kerbs, whether it has kerbs at all, and whether its surface
 * takes paint. Rail is ballast and gravel is gravel, so neither is painted and
 * neither gets a crosswalk.
 *
 * The shade comes from the SURFACE, not the road: asphalt is asphalt, whether
 * it is a quiet street or a motorway. Tinting each road type a different grey
 * put a visible colour step at every place two of them met, and turned every
 * crossing into a patch of the winner's shade; what tells a motorway from a
 * side street is its width and its markings, which is what the cross-section
 * already carries.
 */
function quadSpecFor(_tier: RoadTier, profile: RoadProfile): QuadSpec {
  return {
    halfWidthFraction: carriagewayWidth(profile) / (2 * TILE_METERS),
    color: surfaceColor(profile),
    hasCurbs: hasKerbs(profile),
    paved: isPaved(profile),
  };
}

function pushVertex(
  positions: number[],
  colors: number[],
  x: number,
  y: number,
  z: number,
  color: readonly [number, number, number],
): void {
  positions.push(x, y, z);
  colors.push(color[0], color[1], color[2]);
}

/**
 * Break coordinates for terrain-conforming subdivision: `a`, `b`, and every
 * multiple of ROAD_QUAD_MAX_CELL_M strictly between them. Because the cell
 * size divides TILE_METERS evenly, the lattice includes every tile-corner
 * line, so (1) every emitter shares identical break lines — adjoining pieces
 * (plate / extensions / sidewalks / markings) can never T-crack on a slope —
 * and (2) sub-quads never straddle a terrain-cell boundary.
 */
function latticeBreaks(a: number, b: number): number[] {
  const out = [a];
  const first = Math.floor(a / ROAD_QUAD_MAX_CELL_M) * ROAD_QUAD_MAX_CELL_M;
  for (let v = first + ROAD_QUAD_MAX_CELL_M; v < b - 1e-6; v += ROAD_QUAD_MAX_CELL_M) {
    if (v > a + 1e-6) out.push(v);
  }
  out.push(b);
  return out;
}

/**
 * One conforming sub-quad split on the terrain mesh's own (x0,z1)-(x1,z0)
 * anti-diagonal, CCW from +Y.
 *
 * A full lattice cell's anti-diagonal IS the terrain's fold wherever the fold
 * crosses it, so the cell is exact. A cell cut short — at a band's edge, a
 * plate's edge, a kerb — is not: its own diagonal misses the fold, and two
 * layers laid over the same ground at a few millimetres apart then disagree
 * by more than that, so the lower pokes through the upper (asphalt showing in
 * a bike lane's green on a slope). Such a cell is cut along the fold itself
 * into two pieces, each lying in one terrain plane and so exact.
 */
function pushConformingSubQuad(
  positions: number[],
  colors: number[],
  x0: number,
  z0: number,
  x1: number,
  z1: number,
  yOffset: number,
  color: readonly [number, number, number],
  hAt: (x: number, z: number) => number,
): void {
  // The terrain tile the cell lies in, and which side of its u + v = 1 fold
  // each corner is on. The lattice never lets a cell straddle a tile edge.
  const tx = Math.floor((x0 + x1) / 2 / TILE_METERS) * TILE_METERS;
  const tz = Math.floor((z0 + z1) / 2 / TILE_METERS) * TILE_METERS;
  const fold = (x: number, z: number): number => (x - tx + (z - tz)) / TILE_METERS - 1;
  const corners: [number, number][] = [
    [x0, z0],
    [x0, z1],
    [x1, z1],
    [x1, z0],
  ];
  const side = corners.map(([x, z]) => fold(x, z));
  const EPS = 1e-9;
  const withinTile =
    x0 >= tx - EPS &&
    x1 <= tx + TILE_METERS + EPS &&
    z0 >= tz - EPS &&
    z1 <= tz + TILE_METERS + EPS;
  /** Whether the ground actually bends where the fold crosses the cell's edges. */
  const bends = (): boolean => {
    for (let i = 0; i < 4; i++) {
      const sa = side[i]!;
      const sb = side[(i + 1) % 4]!;
      if (!((sa > EPS && sb < -EPS) || (sa < -EPS && sb > EPS))) continue;
      const [ax, az] = corners[i]!;
      const [bx, bz] = corners[(i + 1) % 4]!;
      const t = sa / (sa - sb);
      const ha = hAt(ax, az);
      const along = ha + (hAt(bx, bz) - ha) * t;
      if (Math.abs(hAt(ax + (bx - ax) * t, az + (bz - az) * t) - along) > 1e-6) return true;
    }
    return false;
  };
  if (withinTile && side.some((s) => s > EPS) && side.some((s) => s < -EPS) && bends()) {
    for (const keep of [1, -1] as const) {
      const piece: [number, number][] = [];
      for (let i = 0; i < 4; i++) {
        const a = corners[i]!;
        const b = corners[(i + 1) % 4]!;
        const sa = side[i]! * keep;
        const sb = side[(i + 1) % 4]! * keep;
        if (sa >= -EPS) piece.push(a);
        if ((sa > EPS && sb < -EPS) || (sa < -EPS && sb > EPS)) {
          const t = sa / (sa - sb);
          piece.push([a[0] + (b[0] - a[0]) * t, a[1] + (b[1] - a[1]) * t]);
        }
      }
      for (let k = 1; k + 1 < piece.length; k++) {
        for (const [x, z] of [piece[0]!, piece[k]!, piece[k + 1]!]) {
          pushVertex(positions, colors, x, hAt(x, z) + yOffset, z, color);
        }
      }
    }
    return;
  }
  const y00 = hAt(x0, z0) + yOffset;
  const y10 = hAt(x1, z0) + yOffset;
  const y11 = hAt(x1, z1) + yOffset;
  const y01 = hAt(x0, z1) + yOffset;
  pushVertex(positions, colors, x0, y00, z0, color);
  pushVertex(positions, colors, x0, y01, z1, color);
  pushVertex(positions, colors, x1, y10, z0, color);
  pushVertex(positions, colors, x0, y01, z1, color);
  pushVertex(positions, colors, x1, y11, z1, color);
  pushVertex(positions, colors, x1, y10, z0, color);
}

/**
 * Terrain-conforming horizontal quad centered at (cx, cz). The terrain mesh is
 * piecewise-linear per tile, split on the (x0,z1)-(x1,z0) ANTI-diagonal, and
 * `hAt` interpolates that exact surface — so a ground quad conforms iff its
 * own triangulation matches: sub-quads on the tile-corner-aligned 2m lattice
 * (latticeBreaks), each split on the SAME anti-diagonal. The old version split
 * on the opposite diagonal, letting slopes bulge through wide plates or open
 * gaps beneath them. Flat spans (every lattice sample within epsilon) still
 * emit a single quad — on flat ground any diagonal is exact.
 */
function pushQuad(
  positions: number[],
  colors: number[],
  cx: number,
  cz: number,
  halfX: number,
  halfZ: number,
  yOffset: number,
  color: readonly [number, number, number],
  hAt: (x: number, z: number) => number,
): void {
  const x0 = cx - halfX;
  const x1 = cx + halfX;
  const z0 = cz - halfZ;
  const z1 = cz + halfZ;
  const xs = latticeBreaks(x0, x1);
  const zs = latticeBreaks(z0, z1);

  // Flat gate over the FULL lattice (not just 5 samples — a bump between
  // sparse samples must not slip through): flat spans stay one quad.
  let lo = Infinity;
  let hi = -Infinity;
  for (const zz of zs) {
    for (const xx of xs) {
      const h = hAt(xx, zz);
      if (h < lo) lo = h;
      if (h > hi) hi = h;
    }
  }
  if (hi - lo <= ROAD_QUAD_FLAT_EPSILON_M) {
    pushConformingSubQuad(positions, colors, x0, z0, x1, z1, yOffset, color, hAt);
    return;
  }

  for (let iz = 0; iz < zs.length - 1; iz++) {
    for (let ix = 0; ix < xs.length - 1; ix++) {
      pushConformingSubQuad(
        positions,
        colors,
        xs[ix]!,
        zs[iz]!,
        xs[ix + 1]!,
        zs[iz + 1]!,
        yOffset,
        color,
        hAt,
      );
    }
  }
}

/**
 * Pushes an axis-aligned rectangle given LOCAL bounds in meters (relative to
 * the tile center at world (centerX, centerZ)). `lo`/`hi` may be asymmetric
 * around 0, unlike the tile-centered squares pushQuad itself expects.
 */
function pushLocalRect(
  positions: number[],
  colors: number[],
  centerX: number,
  centerZ: number,
  loX: number,
  hiX: number,
  loZ: number,
  hiZ: number,
  yOffset: number,
  color: readonly [number, number, number],
  hAt: (x: number, z: number) => number,
): void {
  const cx = centerX + (loX + hiX) / 2;
  const cz = centerZ + (loZ + hiZ) / 2;
  const halfX = (hiX - loX) / 2;
  const halfZ = (hiZ - loZ) / 2;
  pushQuad(positions, colors, cx, cz, halfX, halfZ, yOffset, color, hAt);
}

/**
 * Yellow: what separates traffic going opposite ways on a US road. White does
 * everything else — lane lines between traffic going the same way, and the
 * edge line that says where the running surface ends.
 */
export const YELLOW_MARKING_COLOR: readonly [number, number, number] = [0.92, 0.76, 0.16];

/** The paint a planned line asks for. */
function paintOf(line: MarkingLine): readonly [number, number, number] {
  return line.color === 'yellow' ? YELLOW_MARKING_COLOR : MARKING_COLOR;
}

/**
 * One marking line segment that may DRIFT ACROSS the road as it runs: its
 * offset is `offsetAt(along)` rather than one number, so a line whose road is
 * changing width follows the change instead of stepping at the tile boundary.
 *
 * Sliced on the shared lattice like every other plate, so the paint stays on
 * the terrain it is painted on, and each slice is a quad rather than a
 * rectangle — a drifting line is not axis-aligned.
 */
function pushMarkingRun(
  positions: number[],
  colors: number[],
  vertical: boolean,
  centerX: number,
  centerZ: number,
  /** Where the line sits at `lo` and at `hi`. Equal — the ordinary case — it runs straight. */
  atLo: number,
  atHi: number,
  lo: number,
  hi: number,
  hAt: (x: number, z: number) => number,
  paint: readonly [number, number, number],
): void {
  if (hi <= lo) return;
  // A line that does not drift is the rectangle it always was: one quad, no
  // slicing. Only a road that is actually changing pays for the sweep.
  if (Math.abs(atHi - atLo) < 1e-9) {
    if (vertical) pushVerticalLine(positions, colors, centerX, centerZ, atLo, lo, hi, hAt, paint);
    else pushHorizontalLine(positions, colors, centerX, centerZ, atLo, lo, hi, hAt, paint);
    return;
  }
  const centreAlong = vertical ? centerZ : centerX;
  const pt = (along: number, cross: number): [number, number] =>
    vertical ? [cross, along] : [along, cross];
  const offsetAt = driftBetween(atLo, atHi, lo, hi);
  const breaks = latticeBreaks(centreAlong + lo, centreAlong + hi);
  for (let k = 0; k < breaks.length - 1; k++) {
    const a0 = breaks[k]! - centreAlong;
    const a1 = breaks[k + 1]! - centreAlong;
    const o0 = offsetAt(a0);
    const o1 = offsetAt(a1);
    pushRunSlice(
      positions,
      colors,
      centerX,
      centerZ,
      pt(a0, o0 - PAINT_HALF_WIDTH_M),
      pt(a0, o0 + PAINT_HALF_WIDTH_M),
      pt(a1, o1 - PAINT_HALF_WIDTH_M),
      pt(a1, o1 + PAINT_HALF_WIDTH_M),
      MARK_Y_OFFSET,
      paint,
      hAt,
    );
  }
}

/**
 * The offset of a line at a distance along the tile, given where it sits at
 * each end. Straight between the two, which over one tile is what a real lane
 * transition looks like; the ends are seam values both neighbours agree on, so
 * consecutive tiles form one unbroken line rather than a staircase.
 */
function driftBetween(
  atLo: number,
  atHi: number,
  lo: number,
  hi: number,
): (along: number) => number {
  if (hi <= lo) return () => atLo;
  return (along) => atLo + ((atHi - atLo) * (along - lo)) / (hi - lo);
}

/**
 * Paints a cul-de-sac's street inside its block: each of the plan's lines runs
 * on from the block's edge, where the street's own tile ends it, to the turning
 * circle's edge, where it ends. Nothing is painted on the circle.
 */
export function paintBulbStreet(
  into: { positions: number[]; colors: number[] },
  plan: MarkingPlan,
  street: BulbStreet,
  centre: { x: number; z: number },
  hAt: (x: number, z: number) => number,
): void {
  const vertical = street.side === RoadFlow.North || street.side === RoadFlow.South;
  // Out along the street from the circle's centre: +1 where it runs to larger x or z.
  const sign = street.side === RoadFlow.South || street.side === RoadFlow.East ? 1 : -1;
  const centerX = vertical ? centre.x + street.lateral : centre.x;
  const centerZ = vertical ? centre.z : centre.z + street.lateral;
  const origin = vertical ? centre.z : centre.x;
  /** The stretch of a run, along the street's axis from the centre, as `lo..hi`. */
  const span = (s0: number, s1: number): [number, number] => (sign > 0 ? [s0, s1] : [-s1, -s0]);
  const push = (at: number, lo: number, hi: number, line: MarkingLine): void => {
    const pos: number[] = [];
    const col: number[] = [];
    pushMarkingRun(pos, col, vertical, centerX, centerZ, at, at, lo, hi, hAt, paintOf(line));
    for (const n of pos) into.positions.push(n);
    for (const n of col) into.colors.push(n);
  };
  for (const line of plan.solid) {
    if (line.parallelParkingEdge) continue;
    const run = bulbLineRun(street, line.at);
    if (run) push(line.at, ...span(run.s0, run.s1), line);
  }
  for (const line of plan.dashed) {
    const run = bulbLineRun(street, line.at);
    if (!run) continue;
    const [lo, hi] = span(run.s0, run.s1);
    // Dashes keep the street's own phase, measured from the world's origin.
    // The street's end at the circle is cut; its other end meets the block edge.
    const atCircle = sign > 0 ? { lo: true } : { hi: true };
    for (const [a, b] of dashSegments(origin + lo, origin + hi, atCircle)) {
      push(line.at, a - origin, b - origin, line);
    }
  }
}

/** A single marking line segment running along Z (vertical travel), offset `offset` in X. */
function pushVerticalLine(
  positions: number[],
  colors: number[],
  centerX: number,
  centerZ: number,
  offset: number,
  zLo: number,
  zHi: number,
  hAt: (x: number, z: number) => number,
  paint: readonly [number, number, number] = MARKING_COLOR,
): void {
  pushLocalRect(
    positions,
    colors,
    centerX,
    centerZ,
    offset - PAINT_HALF_WIDTH_M,
    offset + PAINT_HALF_WIDTH_M,
    zLo,
    zHi,
    MARK_Y_OFFSET,
    paint,
    hAt,
  );
}

/** A single marking line segment running along X (horizontal travel), offset `offset` in Z. */
function pushHorizontalLine(
  positions: number[],
  colors: number[],
  centerX: number,
  centerZ: number,
  offset: number,
  xLo: number,
  xHi: number,
  hAt: (x: number, z: number) => number,
  paint: readonly [number, number, number] = MARKING_COLOR,
): void {
  pushLocalRect(
    positions,
    colors,
    centerX,
    centerZ,
    xLo,
    xHi,
    offset - PAINT_HALF_WIDTH_M,
    offset + PAINT_HALF_WIDTH_M,
    MARK_Y_OFFSET,
    paint,
    hAt,
  );
}

/**
 * Emits the tier-specific marking set along one axis (vertical XOR
 * horizontal): two-lane's single
 * centerline is dashed; avenue's center pair is solid double (unless a
 * median is about to replace it — `suppressCenterPair`) plus dashed lane
 * lines; highway carries ONLY solid edge lines (its center is
 * the physical highway divider barrier, not painted).
 */
/**
 * Paints a straight run's lines from its marking plan. The centre pair around
 * a raised median is left out where the median itself is drawn; every other
 * line is painted exactly where the cross-section puts it.
 */
function emitAxisMarkings(
  positions: number[],
  colors: number[],
  plan: MarkingPlan,
  centerX: number,
  centerZ: number,
  vertical: boolean,
  lo: number,
  hi: number,
  suppressCenterPair: boolean,
  hAt: (x: number, z: number) => number,
  /**
   * Where each line sits at the two ends of the run, when the roads either
   * side paint them somewhere else. Omitted, every line runs straight at the
   * offset its own cross-section gives it.
   */
  seam?: { lo: MarkingSeam; hi: MarkingSeam },
  /**
   * An opening in the outermost solid line on one side of the road, between
   * two distances along the run — where a slip road leaves or joins, and the
   * edge line has to let it through.
   */
  gap?: { side: 1 | -1; from: number; to: number },
  /**
   * How far back from each end of the run the centre line, the lane lines and
   * the dashes stop, where a junction's stop line or crossing stands on this
   * road. The edge lines run on to the corner.
   */
  laneEnd: { lo: number; hi: number } = { lo: 0, hi: 0 },
  /**
   * The lines running beside a raised median stop where its nose begins, and
   * stay where they are rather than drifting toward a seam: the island they
   * follow does not drift either.
   */
  median?: { is: (line: MarkingLine) => boolean; lo: number; hi: number },
  /** Which ends of the run are dead ends, where the broken lines stop rather than run on into a tile. */
  deadEnd: { lo: boolean; hi: boolean } = { lo: false, hi: false },
  /** Which ends of the run meet a turn tile, where the broken centre line carries on up to the solid pair. */
  joinsTurn: { lo: boolean; hi: boolean } = { lo: false, hi: false },
): void {
  const pair = suppressCenterPair ? centrePair(plan) : null;
  const noPassing = noPassingCentres(plan);
  const edges = [outermostLine(plan, 1), outermostLine(plan, -1)];
  /** Where a line sits at each end of the run: its seam values, or its own offset. */
  const ends = (line: MarkingLine, i: number, which: 'solid' | 'dashed'): [number, number] => [
    seam?.lo?.[which]?.[i] ?? line.at,
    seam?.hi?.[which]?.[i] ?? line.at,
  ];
  const gapped = gap
    ? plan.solid.reduce<MarkingLine | null>(
        (best, line) => (best === null || line.at * gap.side > best.at * gap.side ? line : best),
        null,
      )
    : null;
  plan.solid.forEach((line, i) => {
    if (pair && (line === pair[0] || line === pair[1])) return;
    if (line.parallelParkingEdge) return;
    const [atLo, atHi] = ends(line, i, 'solid');
    const lane = !edges.includes(line);
    const besideMedian =
      median !== undefined && median.is(line) && (median.lo > 0 || median.hi > 0);
    const spans: [number, number][] =
      gap && line === gapped && line.at * gap.side > 0
        ? [
            [lo, Math.max(lo, gap.from)],
            [Math.min(hi, gap.to), hi],
          ]
        : besideMedian
          ? [[lo + median.lo, hi - median.hi]]
          : [[lane ? lo + laneEnd.lo : lo, lane ? hi - laneEnd.hi : hi]];
    // A line beside a median keeps its own offset where the median is nosed,
    // and runs from the seam value at an end that carries on into the next
    // tile, so it follows the bay the island follows rather than stepping.
    const offsetAt = besideMedian
      ? driftBetween(
          median.lo > 0 ? line.at : atLo,
          median.hi > 0 ? line.at : atHi,
          lo + median.lo,
          hi - median.hi,
        )
      : driftBetween(atLo, atHi, lo, hi);
    for (const [a0, a1] of spans) {
      if (a1 <= a0) continue;
      pushMarkingRun(
        positions,
        colors,
        vertical,
        centerX,
        centerZ,
        offsetAt(a0),
        offsetAt(a1),
        a0,
        a1,
        hAt,
        paintOf(line),
      );
    }
  });
  plan.dashed.forEach((line, i) => {
    const [atLo, atHi] = ends(line, i, 'dashed');
    const offsetAt = driftBetween(atLo, atHi, lo, hi);
    // The dash pattern still measures from global world-metre 0 along the run,
    // so the phase carries over seams exactly as it did; only where the paint
    // sits ACROSS the road has become a function of how far along it is.
    const origin = vertical ? centerZ : centerX;
    // A tile's own edge is a seam the line runs on across; a dead end or a stop
    // line is where it is cut.
    const cut = {
      lo: deadEnd.lo || lo > -TILE_HALF || laneEnd.lo > 0,
      hi: deadEnd.hi || hi < TILE_HALF || laneEnd.hi > 0,
    };
    // The edge line of the same colour on this line's side of the road, where a
    // lane line that has nowhere left to go closes into it.
    const edge = edges.find((e) => e && e.color === line.color && e.at * line.at > 0);
    const edgeAt = edge
      ? driftBetween(...ends(edge, plan.solid.indexOf(edge), 'solid'), lo, hi)
      : undefined;
    const from = origin + lo + laneEnd.lo;
    const to = origin + hi - laneEnd.hi;
    const runs = dashSegments(from, to, cut);
    const zone = noPassing.some((c) => c.at === line.at)
      ? noPassingRuns(runs, from, to, { from: joinsTurn.lo, to: joinsTurn.hi })
      : { dashes: runs, pair: [] };
    for (const [segLo, segHi] of zone.pair) {
      for (const side of [-CENTRE_PAIR_OFFSET_M, CENTRE_PAIR_OFFSET_M]) {
        const a0 = segLo - origin;
        const a1 = segHi - origin;
        pushMarkingRun(
          positions,
          colors,
          vertical,
          centerX,
          centerZ,
          offsetAt(a0) + side,
          offsetAt(a1) + side,
          a0,
          a1,
          hAt,
          paintOf(line),
        );
      }
    }
    for (const [segLo, segHi] of zone.dashes) {
      const a0 = segLo - origin;
      const a1 = segHi - origin;
      // A dash that reaches the edge line is not a lane's boundary, only a stub
      // beside the line it has run into.
      if (
        edgeAt &&
        (Math.abs(offsetAt(a0) - edgeAt(a0)) < LANE_LINE_MERGE_M ||
          Math.abs(offsetAt(a1) - edgeAt(a1)) < LANE_LINE_MERGE_M)
      )
        continue;
      pushMarkingRun(
        positions,
        colors,
        vertical,
        centerX,
        centerZ,
        offsetAt(a0),
        offsetAt(a1),
        a0,
        a1,
        hAt,
        paintOf(line),
      );
    }
  });
}

// ---------------------------------------------------------------------------
// One-Way direction arrows: a stem quad + two head
// quads, painted white, emitted every ARROW_PERIOD_TILES-th tile by GLOBAL
// coordinate along the tile's flow axis, always pointing toward the
// low->high coordinate on that axis (the render-side half of the direction
// convention — RoadTileDelta carries no explicit direction field,
// so this is a fixed cosmetic rule rather than sim-fed).
// ---------------------------------------------------------------------------

/** Arrows appear every ~3rd tile by global coord. */
export const ARROW_PERIOD_TILES = 3;

/** True every ARROW_PERIOD_TILES-th global tile coordinate, negative-safe. */
export function isArrowTile(coord: number): boolean {
  return ((coord % ARROW_PERIOD_TILES) + ARROW_PERIOD_TILES) % ARROW_PERIOD_TILES === 0;
}

// Every arrow is drawn to the sizes in the Pavement Markings chapter of FHWA's
// Standard Highway Signs, which MUTCD §3B.20 ¶05 makes them installed to.
/** A through arrow, tail to tip: 9.5 ft. */
const THROUGH_ARROW_LENGTH_M = 2.9;
/** A turn arrow, tail to the far side of its hook's head: 8 ft. */
const TURN_ARROW_LENGTH_M = 2.44;
/** A turn-and-through arrow, tail to the through head's tip: 12.75 ft. */
const COMBINED_ARROW_LENGTH_M = 3.89;
/** How far behind a combined arrow's tip its turn head points off: 7.5 ft. */
const COMBINED_HOOK_BEHIND_TIP_M = 2.29;
/** A through head, base to tip: 5 ft. */
const ARROW_HEAD_LENGTH_M = 1.52;
/** Half a through head's base, 3 ft 8 in across (the SHS leaves it undimensioned; GDOT T-12B). */
const ARROW_HEAD_HALF_WIDTH_M = 0.56;
/** Half a stem, 12 in wide. */
const ARROW_STEM_HALF_WIDTH_M = 0.1525;
/** A turn head, base to tip: the 3 ft a turn arrow spends turning. */
const TURN_HEAD_LENGTH_M = 0.91;
/** How far across the lane a turn's head reaches from the stem, kept inside the lane. */
const ARROW_HOOK_REACH_M = 1.3;

/**
 * Emits one two-way left-turn arrow inside a turn lane: a stem along the
 * travel axis, a hook bending across toward the side the driver turns, and a
 * head at the end of the hook. A turn lane carries one pointing each way,
 * because traffic enters it from both directions to turn across.
 *
 * `toward` is the way the driver reading it is heading; the hook bends to
 * their left, across the oncoming traffic they turn through.
 */
export function emitTurnArrow(
  positions: number[],
  colors: number[],
  toward: RoadFlow,
  centerX: number,
  centerZ: number,
  laneCentre: number,
  hAt: (x: number, z: number) => number,
): void {
  // It is a left-turn arrow for the driver it faces — two of them, pointing
  // opposite ways, are how a two-way turn lane is marked.
  const { vertical, ahead } = approachAxis(toward);
  emitLaneUseArrow(
    positions,
    colors,
    vertical,
    centerX,
    centerZ,
    laneCentre,
    ahead,
    Movement.Left,
    hAt,
  );
}

/** How far in from the tile edge a lane-use arrow's centre sits. */
const LANE_ARROW_SETBACK_M = 4;

/**
 * A LANE-USE arrow: what one lane of an approach is allowed to do, painted
 * from its movement set and nothing else. A lane that runs through gets a
 * stem and a head; every turn it offers gets a hook branching off the stem
 * toward that side with a head of its own. A lane with a movement taken away
 * therefore looks restricted, because the arrow that would have said so is
 * simply not painted.
 *
 * `ahead` is +1 when the traffic in this lane travels toward the high
 * coordinate on the axis. Left and right are read from that: facing along +Z
 * — south, since z grows southward — a driver's left hand points at +X.
 */
/** Along-run spacing of the bars that hatch a neutral area, and their width. */
const NEUTRAL_BAR_WIDTH_M = 0.45;
const NEUTRAL_BAR_PERIOD_M = 3;

/**
 * The hatching that fills a NEUTRAL AREA — the strip a closing lane leaves on
 * a road that keeps its pavement through the taper. Diagonal bars at 45°,
 * sloping AWAY from the traffic beside them in the direction that traffic
 * travels, which is what tells a driver it is somewhere not to be rather than
 * a lane they could still be using (MUTCD 3B.24).
 *
 * `inner` and `outer` are the strip's edges as signed offsets from the
 * centreline — inner against the running lane, outer against the pavement's
 * own edge — and `ahead` is the sign along the run that traffic beside it
 * goes in. Bars are clipped to the tile, since the next tile hatches its own.
 */
function emitNeutralArea(
  positions: number[],
  colors: number[],
  vertical: boolean,
  centerX: number,
  centerZ: number,
  inner: number,
  outer: number,
  ahead: 1 | -1,
  hAt: (x: number, z: number) => number,
  paint: readonly [number, number, number] = MARKING_COLOR,
): void {
  const width = Math.abs(outer - inner);
  if (width < NEUTRAL_BAR_WIDTH_M) return;
  const pt = (along: number, cross: number): [number, number] =>
    vertical ? [cross, along] : [along, cross];
  // A 45° bar runs as far along the road as it does across the strip. Each is
  // cut off exactly at the tile edge — the next tile draws the rest of it —
  // rather than being squashed into a smear along the boundary or stepped into
  // a staircase.
  const slant = ahead * width;
  const first = -TILE_HALF - Math.abs(slant) - NEUTRAL_BAR_WIDTH_M;
  for (let s = first; s < TILE_HALF; s += NEUTRAL_BAR_PERIOD_M) {
    const bar: Array<[number, number]> = [
      [s, inner],
      [s + NEUTRAL_BAR_WIDTH_M, inner],
      [s + NEUTRAL_BAR_WIDTH_M + slant, outer],
      [s + slant, outer],
    ];
    const clipped = clipToAlong(bar, -TILE_HALF, TILE_HALF);
    for (let i = 1; i + 1 < clipped.length; i++) {
      pushFlatTri(
        positions,
        colors,
        centerX,
        centerZ,
        pt(clipped[0]![0], clipped[0]![1]),
        pt(clipped[i]![0], clipped[i]![1]),
        pt(clipped[i + 1]![0], clipped[i + 1]![1]),
        MARK_Y_OFFSET,
        paint,
        hAt,
      );
    }
  }
}

/**
 * A convex polygon of (along, cross) points cut down to `lo <= along <= hi`,
 * by the usual two half-plane passes. Empty when nothing of it is left.
 */
function clipToAlong(
  poly: ReadonlyArray<readonly [number, number]>,
  lo: number,
  hi: number,
): Array<[number, number]> {
  const pass = (
    pts: ReadonlyArray<readonly [number, number]>,
    bound: number,
    keepAbove: boolean,
  ): Array<[number, number]> => {
    const inside = (a: number): boolean => (keepAbove ? a >= bound : a <= bound);
    const out: Array<[number, number]> = [];
    for (let i = 0; i < pts.length; i++) {
      const a = pts[i]!;
      const b = pts[(i + 1) % pts.length]!;
      const ain = inside(a[0]);
      if (ain) out.push([a[0], a[1]]);
      if (ain !== inside(b[0])) {
        const span = b[0] - a[0];
        const t = Math.abs(span) < 1e-9 ? 0 : (bound - a[0]) / span;
        out.push([bound, a[1] + (b[1] - a[1]) * t]);
      }
    }
    return out;
  };
  const low = pass(poly, lo, true);
  return low.length === 0 ? [] : pass(low, hi, false);
}

export function emitLaneUseArrow(
  positions: number[],
  colors: number[],
  vertical: boolean,
  centerX: number,
  centerZ: number,
  laneCentre: number,
  ahead: 1 | -1,
  movements: MovementSet,
  hAt: (x: number, z: number) => number,
): void {
  const stemHalf = ARROW_STEM_HALF_WIDTH_M;
  const through = (movements & Movement.Through) !== 0;
  const turns = (movements & (Movement.Left | Movement.Right)) !== 0;
  const length = through
    ? turns
      ? COMBINED_ARROW_LENGTH_M
      : THROUGH_ARROW_LENGTH_M
    : TURN_ARROW_LENGTH_M;
  const tip = length / 2;
  const headBase = tip - ARROW_HEAD_LENGTH_M;
  const tail = -length / 2;
  // A turn beside a through head points off the stem behind it; a turn-only
  // arrow's head is the top of the arrow.
  const hookAlong = through ? tip - COMBINED_HOOK_BEHIND_TIP_M : tip - ARROW_HEAD_HALF_WIDTH_M;
  const leftSign = vertical ? ahead : -ahead;

  /** A rectangle in lane-local coordinates: along the lane, and across it. */
  const rect = (alongLo: number, alongHi: number, acrossLo: number, acrossHi: number): void => {
    const a0 = ahead * alongLo;
    const a1 = ahead * alongHi;
    const c0 = laneCentre + acrossLo;
    const c1 = laneCentre + acrossHi;
    pushLocalRect(
      positions,
      colors,
      centerX,
      centerZ,
      vertical ? Math.min(c0, c1) : Math.min(a0, a1),
      vertical ? Math.max(c0, c1) : Math.max(a0, a1),
      vertical ? Math.min(a0, a1) : Math.min(c0, c1),
      vertical ? Math.max(a0, a1) : Math.max(c0, c1),
      MARK_Y_OFFSET,
      MARKING_COLOR,
      hAt,
    );
  };

  /** A point in lane-local coordinates, as the local [x, z] the tile emits in. */
  const at = (along: number, across: number): [number, number] => {
    const a = ahead * along;
    const c = laneCentre + across;
    return vertical ? [c, a] : [a, c];
  };
  /** A solid arrowhead. Rectangles cannot make one, and a bar does not read as an arrow. */
  const head = (
    baseA: readonly [number, number],
    baseB: readonly [number, number],
    apex: readonly [number, number],
  ): void =>
    pushGroundTri(
      positions,
      colors,
      centerX,
      centerZ,
      baseA,
      baseB,
      apex,
      MARK_Y_OFFSET,
      MARKING_COLOR,
      hAt,
    );

  // The stem runs to the head when the lane goes through, and only as far as
  // the hooks when it does not — a turn-only lane has no shaft past them.
  rect(tail, through ? headBase : hookAlong + stemHalf, -stemHalf, stemHalf);
  if (through) {
    head(at(headBase, -ARROW_HEAD_HALF_WIDTH_M), at(headBase, ARROW_HEAD_HALF_WIDTH_M), at(tip, 0));
  }
  for (const [bit, sign] of [
    [Movement.Left, leftSign],
    [Movement.Right, -leftSign],
  ] as const) {
    if ((movements & bit) === 0) continue;
    const outer = sign * ARROW_HOOK_REACH_M;
    const neck = sign * (ARROW_HOOK_REACH_M - TURN_HEAD_LENGTH_M);
    rect(hookAlong - stemHalf, hookAlong + stemHalf, Math.min(0, neck), Math.max(0, neck));
    head(
      at(hookAlong - ARROW_HEAD_HALF_WIDTH_M, neck),
      at(hookAlong + ARROW_HEAD_HALF_WIDTH_M, neck),
      at(hookAlong, outer),
    );
  }
}

// ---------------------------------------------------------------------------
// Transit lane variants (Bus Lane / Bike Lane): a colored lane band painted on
// the carriageway (terracotta bus lane / green bike lane) plus a periodic white
// glyph — a transit diamond in each bus lane, a bicycle pictogram in each bike
// lane. Painted on STRAIGHT runs only (like medians/arrows); junctions and
// turns break the band, matching how real lane paint stops at crossings. The
// white lane markings themselves come from the reused emitAxisMarkings /
// emitCurvedMarkings cases (bus mirrors four-lane, bike mirrors two-lane).
// ---------------------------------------------------------------------------

/** Lane glyphs repeat every Nth straight tile by GLOBAL coordinate. */
export const LANE_GLYPH_PERIOD_TILES = 3;

/** True every LANE_GLYPH_PERIOD_TILES-th global tile coordinate, negative-safe. */
export function isLaneGlyphTile(coord: number): boolean {
  return (
    ((coord % LANE_GLYPH_PERIOD_TILES) + LANE_GLYPH_PERIOD_TILES) % LANE_GLYPH_PERIOD_TILES === 0
  );
}

/**
 * Pushes one flat triangle at yOffset, FORCING up-facing winding (CCW from +Y)
 * so the single-sided road material never culls it. Points are LOCAL [x, z]
 * offsets from the tile center.
 */
function pushGroundTri(
  positions: number[],
  colors: number[],
  centerX: number,
  centerZ: number,
  p0: readonly [number, number],
  p1: readonly [number, number],
  p2: readonly [number, number],
  yOffset: number,
  color: readonly [number, number, number],
  hAt: (x: number, z: number) => number,
): void {
  const cross = (p1[0] - p0[0]) * (p2[1] - p0[1]) - (p1[1] - p0[1]) * (p2[0] - p0[0]);
  const tri = cross > 0 ? [p0, p2, p1] : [p0, p1, p2];
  for (const p of tri) {
    const wx = centerX + p[0];
    const wz = centerZ + p[1];
    pushVertex(positions, colors, wx, hAt(wx, wz) + yOffset, wz, color);
  }
}

/** A flat ring (annulus) centered at local (cx, cz) — a bike wheel viewed from above. */
function pushRing(
  positions: number[],
  colors: number[],
  centerX: number,
  centerZ: number,
  cx: number,
  cz: number,
  rInner: number,
  rOuter: number,
  segments: number,
  yOffset: number,
  color: readonly [number, number, number],
  hAt: (x: number, z: number) => number,
): void {
  for (let i = 0; i < segments; i++) {
    const a0 = (i / segments) * Math.PI * 2;
    const a1 = ((i + 1) / segments) * Math.PI * 2;
    const iA: [number, number] = [cx + rInner * Math.cos(a0), cz + rInner * Math.sin(a0)];
    const oA: [number, number] = [cx + rOuter * Math.cos(a0), cz + rOuter * Math.sin(a0)];
    const iB: [number, number] = [cx + rInner * Math.cos(a1), cz + rInner * Math.sin(a1)];
    const oB: [number, number] = [cx + rOuter * Math.cos(a1), cz + rOuter * Math.sin(a1)];
    pushGroundTri(positions, colors, centerX, centerZ, iA, oA, iB, yOffset, color, hAt);
    pushGroundTri(positions, colors, centerX, centerZ, iB, oA, oB, yOffset, color, hAt);
  }
}

/** Bus-lane transit diamond (white filled), centered across `across`, oriented along travel. */
function emitTransitDiamond(
  positions: number[],
  colors: number[],
  centerX: number,
  centerZ: number,
  vertical: boolean,
  across: number,
  hAt: (x: number, z: number) => number,
): void {
  const halfAlong = 0.9;
  const halfAcross = 0.5;
  const mp = (along: number, acr: number): [number, number] =>
    vertical ? [acr, along] : [along, acr];
  const fore = mp(halfAlong, across);
  const aft = mp(-halfAlong, across);
  const left = mp(0, across + halfAcross);
  const right = mp(0, across - halfAcross);
  pushGroundTri(
    positions,
    colors,
    centerX,
    centerZ,
    fore,
    left,
    aft,
    MARK_Y_OFFSET,
    MARKING_COLOR,
    hAt,
  );
  pushGroundTri(
    positions,
    colors,
    centerX,
    centerZ,
    fore,
    aft,
    right,
    MARK_Y_OFFSET,
    MARKING_COLOR,
    hAt,
  );
}

/** A flat rectangular bar between LOCAL points p0 and p1, half-thickness `ht`, at yOffset. */
function pushBar(
  positions: number[],
  colors: number[],
  centerX: number,
  centerZ: number,
  p0: readonly [number, number],
  p1: readonly [number, number],
  ht: number,
  yOffset: number,
  color: readonly [number, number, number],
  hAt: (x: number, z: number) => number,
): void {
  const dx = p1[0] - p0[0];
  const dz = p1[1] - p0[1];
  const len = Math.hypot(dx, dz);
  if (len < 1e-6) return;
  const nx = (-dz / len) * ht;
  const nz = (dx / len) * ht;
  const a: [number, number] = [p0[0] + nx, p0[1] + nz];
  const bb: [number, number] = [p1[0] + nx, p1[1] + nz];
  const c: [number, number] = [p1[0] - nx, p1[1] - nz];
  const d: [number, number] = [p0[0] - nx, p0[1] - nz];
  pushGroundTri(positions, colors, centerX, centerZ, a, bb, c, yOffset, color, hAt);
  pushGroundTri(positions, colors, centerX, centerZ, a, c, d, yOffset, color, hAt);
}

/**
 * Bike-lane pictogram (white): a side-profile bicycle laid flat on the lane —
 * two wheel rings inline along travel plus a frame (down tube, seat tube, top
 * tube, fork) rising toward one side, with a seat + handlebar. This mirrors the
 * real-world bike-lane stencil (a side-view bike painted on the pavement),
 * which reads clearly from the overhead camera. `across` is the band centerline
 * offset; the frame rises toward the carriageway center so both edge lanes read
 * upright the same way.
 */
function emitBicycleGlyph(
  positions: number[],
  colors: number[],
  centerX: number,
  centerZ: number,
  vertical: boolean,
  across: number,
  hAt: (x: number, z: number) => number,
): void {
  // up>0 lifts the frame toward the carriageway centerline (across shrinks
  // toward 0), so the silhouette stands upright regardless of which edge lane.
  const upSign = across >= 0 ? -1 : 1;
  const P = (along: number, up: number): [number, number] => {
    const acr = across + upSign * up;
    return vertical ? [acr, along] : [along, acr];
  };
  const wheelR = 0.42;
  const wheelThick = 0.1;
  const rearHub = P(-0.62, 0);
  const frontHub = P(0.62, 0);
  pushRing(
    positions,
    colors,
    centerX,
    centerZ,
    rearHub[0],
    rearHub[1],
    wheelR - wheelThick,
    wheelR,
    12,
    MARK_Y_OFFSET,
    MARKING_COLOR,
    hAt,
  );
  pushRing(
    positions,
    colors,
    centerX,
    centerZ,
    frontHub[0],
    frontHub[1],
    wheelR - wheelThick,
    wheelR,
    12,
    MARK_Y_OFFSET,
    MARKING_COLOR,
    hAt,
  );
  const crank = P(0, 0);
  const saddle = P(-0.3, 0.62);
  const handle = P(0.62, 0.62);
  const ht = 0.06;
  pushBar(
    positions,
    colors,
    centerX,
    centerZ,
    rearHub,
    crank,
    ht,
    MARK_Y_OFFSET,
    MARKING_COLOR,
    hAt,
  ); // chain stay
  pushBar(
    positions,
    colors,
    centerX,
    centerZ,
    crank,
    saddle,
    ht,
    MARK_Y_OFFSET,
    MARKING_COLOR,
    hAt,
  ); // seat tube
  pushBar(
    positions,
    colors,
    centerX,
    centerZ,
    saddle,
    handle,
    ht,
    MARK_Y_OFFSET,
    MARKING_COLOR,
    hAt,
  ); // top tube
  pushBar(
    positions,
    colors,
    centerX,
    centerZ,
    handle,
    frontHub,
    ht,
    MARK_Y_OFFSET,
    MARKING_COLOR,
    hAt,
  ); // fork
  pushBar(
    positions,
    colors,
    centerX,
    centerZ,
    crank,
    handle,
    ht,
    MARK_Y_OFFSET,
    MARKING_COLOR,
    hAt,
  ); // down tube
  // Seat + handlebar cross-caps.
  pushBar(
    positions,
    colors,
    centerX,
    centerZ,
    P(-0.46, 0.62),
    P(-0.14, 0.62),
    ht,
    MARK_Y_OFFSET,
    MARKING_COLOR,
    hAt,
  );
  pushBar(
    positions,
    colors,
    centerX,
    centerZ,
    P(0.46, 0.62),
    P(0.78, 0.62),
    ht,
    MARK_Y_OFFSET,
    MARKING_COLOR,
    hAt,
  );
}

/**
 * A reserved lane's symbol on its own, as the tile renderer lays it: upright
 * on flat ground with travel along +z and `across` the lane's centre offset
 * along +x, relative to the symbol's own origin. A road off the grid lays the
 * same triangles at its own stations.
 */
export function laneGlyphPaint(
  kind: 'bus' | 'bike',
  across: number,
): { positions: number[]; colors: number[] } {
  const positions: number[] = [];
  const colors: number[] = [];
  const flatGround = (): number => 0;
  if (kind === 'bus') emitTransitDiamond(positions, colors, 0, 0, true, across, flatGround);
  else emitBicycleGlyph(positions, colors, 0, 0, true, across, flatGround);
  return { positions, colors };
}

/**
 * Paints the colored transit-lane band(s) + periodic glyph for a Bus Lane or
 * Bike Lane straight run along one travel axis. A band hugs each carriageway
 * edge (bus: the full curbside lane, terracotta; bike: a narrow edge strip,
 * green) between along-offsets [lo, hi]; the glyph sits centered in each band,
 * repeating every LANE_GLYPH_PERIOD_TILES tiles by global coordinate.
 */
/** A parallel stall's corner marks are 4 in (0.10 m) wide, inside the figure's 4 to 6 in (MUTCD 3B.27, fig. 3B-23). */
const CORNER_MARK_HALF_WIDTH_M = 0.05;
/** A T's bar reaches 12 in (0.3 m) either side of its stem (fig. 3B-23's extension). */
const CORNER_MARK_EXTENSION_M = 0.3;
/** A corner mark's stem runs 0.6 m from the lane's travel edge toward the kerb; the figure gives no length. */
const CORNER_MARK_STEM_M = 0.6;

/**
 * A strip of paint laid along a run whose two edges may each drift across the
 * road as it goes — a coloured lane on a road that is changing width. Sliced
 * on the shared lattice like every other plate; a strip that does not drift
 * is the rectangle it always was.
 */
function pushDriftingStrip(
  positions: number[],
  colors: number[],
  vertical: boolean,
  centerX: number,
  centerZ: number,
  fromAt: (along: number) => number,
  toAt: (along: number) => number,
  lo: number,
  hi: number,
  yOffset: number,
  paint: readonly [number, number, number],
  hAt: (x: number, z: number) => number,
): void {
  if (hi <= lo) return;
  const straight = Math.abs(fromAt(lo) - fromAt(hi)) < 1e-9 && Math.abs(toAt(lo) - toAt(hi)) < 1e-9;
  if (straight) {
    const [c0, c1] = [fromAt(lo), toAt(lo)];
    if (vertical)
      pushLocalRect(positions, colors, centerX, centerZ, c0, c1, lo, hi, yOffset, paint, hAt);
    else pushLocalRect(positions, colors, centerX, centerZ, lo, hi, c0, c1, yOffset, paint, hAt);
    return;
  }
  const centreAlong = vertical ? centerZ : centerX;
  const pt = (along: number, cross: number): [number, number] =>
    vertical ? [cross, along] : [along, cross];
  const breaks = latticeBreaks(centreAlong + lo, centreAlong + hi);
  for (let k = 0; k < breaks.length - 1; k++) {
    const a0 = breaks[k]! - centreAlong;
    const a1 = breaks[k + 1]! - centreAlong;
    pushRunSlice(
      positions,
      colors,
      centerX,
      centerZ,
      pt(a0, fromAt(a0)),
      pt(a0, toAt(a0)),
      pt(a1, fromAt(a1)),
      pt(a1, toAt(a1)),
      yOffset,
      paint,
      hAt,
    );
  }
}

/** The blue square under the International Symbol of Accessibility (MUTCD 3B.22 ¶09). */
export const ACCESSIBLE_PAINT_COLOR: readonly [number, number, number] = [0.08, 0.3, 0.68];
/** The accessibility symbol's side, metres; a narrow parallel lane takes a smaller one. */
export const ACCESSIBLE_SYMBOL_M = 1.5;
/** What the symbol keeps clear of the lane's edges on a parallel lane, either side. */
const ACCESSIBLE_SYMBOL_MARGIN_M = 0.4;
/** The hatching across an access aisle: lines at 45° to the kerb, this far apart. */
const AISLE_HATCH_SPACING_M = 0.6;
/** Longest piece a stall line is laid in, so a long line follows the ground. */
const STALL_LINE_PIECE_M = 1.5;

/**
 * The block faces a straight tile's parking lanes belong to, one per side,
 * and whether the tile is the last of each face, which paints a line that
 * falls on its far edge.
 */
export interface TileKerbFaces {
  alongX: boolean;
  low: { face: KerbFace; last: boolean } | null;
  high: { face: KerbFace; last: boolean } | null;
}

/** A painted line from p0 to p1, laid in short pieces so it follows the ground. */
function pushPaintLine(
  positions: number[],
  colors: number[],
  centerX: number,
  centerZ: number,
  p0: readonly [number, number],
  p1: readonly [number, number],
  color: readonly [number, number, number],
  hAt: (x: number, z: number) => number,
): void {
  const pieces = Math.max(
    1,
    Math.ceil(Math.hypot(p1[0] - p0[0], p1[1] - p0[1]) / STALL_LINE_PIECE_M),
  );
  for (let k = 0; k < pieces; k++) {
    const at = (t: number): [number, number] => [
      p0[0] + (p1[0] - p0[0]) * t,
      p0[1] + (p1[1] - p0[1]) * t,
    ];
    pushBar(
      positions,
      colors,
      centerX,
      centerZ,
      at(k / pieces),
      at((k + 1) / pieces),
      PAINT_HALF_WIDTH_M,
      MARK_Y_OFFSET,
      color,
      hAt,
    );
  }
}

/** Where the line q + t·d lies inside a convex polygon, as [t0, t1], or null where it misses. */
function clipToConvex(
  q: readonly [number, number],
  d: readonly [number, number],
  polygon: readonly (readonly [number, number])[],
): [number, number] | null {
  const cross = (a: readonly [number, number], b: readonly [number, number]): number =>
    a[0] * b[1] - a[1] * b[0];
  let area = 0;
  polygon.forEach((p, i) => (area += cross(p, polygon[(i + 1) % polygon.length]!)));
  const turn = area > 0 ? 1 : -1;
  let t0 = -Infinity;
  let t1 = Infinity;
  for (let i = 0; i < polygon.length; i++) {
    const a = polygon[i]!;
    const b = polygon[(i + 1) % polygon.length]!;
    const edge: [number, number] = [b[0] - a[0], b[1] - a[1]];
    const inside = turn * cross(edge, [q[0] - a[0], q[1] - a[1]]);
    const rate = turn * cross(edge, d);
    if (Math.abs(rate) < 1e-12) {
      if (inside < 0) return null;
      continue;
    }
    const t = -inside / rate;
    if (rate > 0) t0 = Math.max(t0, t);
    else t1 = Math.min(t1, t);
  }
  return t1 > t0 ? [t0, t1] : null;
}

/**
 * The International Symbol of Accessibility, white on a blue square, centred
 * at local (cx, cz) and standing upright toward `up` — the way a driver in
 * the travel lane reads it, looking into the stall.
 */
function emitAccessibilitySymbol(
  positions: number[],
  colors: number[],
  centerX: number,
  centerZ: number,
  cx: number,
  cz: number,
  up: readonly [number, number],
  size: number,
  hAt: (x: number, z: number) => number,
): void {
  // The reader's right, looking along `up`.
  const right: [number, number] = [-up[1], up[0]];
  const P = (p: number, q: number): [number, number] => [
    cx + size * (p * right[0] + q * up[0]),
    cz + size * (p * right[1] + q * up[1]),
  ];
  pushGroundTri(
    positions,
    colors,
    centerX,
    centerZ,
    P(-0.5, -0.5),
    P(0.5, -0.5),
    P(0.5, 0.5),
    LANE_TINT_Y_OFFSET,
    ACCESSIBLE_PAINT_COLOR,
    hAt,
  );
  pushGroundTri(
    positions,
    colors,
    centerX,
    centerZ,
    P(-0.5, -0.5),
    P(0.5, 0.5),
    P(-0.5, 0.5),
    LANE_TINT_Y_OFFSET,
    ACCESSIBLE_PAINT_COLOR,
    hAt,
  );
  // A figure seated in a wheelchair, facing right: the wheel, the head, and
  // the back, arm, thigh, shin and foot as bars.
  const wheel = P(-0.08, -0.16);
  pushRing(
    positions,
    colors,
    centerX,
    centerZ,
    wheel[0],
    wheel[1],
    0.17 * size,
    0.23 * size,
    16,
    MARK_Y_OFFSET,
    MARKING_COLOR,
    hAt,
  );
  const head = P(0, 0.33);
  pushRing(
    positions,
    colors,
    centerX,
    centerZ,
    head[0],
    head[1],
    0,
    0.075 * size,
    10,
    MARK_Y_OFFSET,
    MARKING_COLOR,
    hAt,
  );
  const limbs: [number, number, number, number][] = [
    [-0.03, 0.22, -0.08, -0.02],
    [-0.05, 0.12, 0.14, 0.12],
    [-0.08, -0.02, 0.16, -0.02],
    [0.16, -0.02, 0.26, -0.28],
    [0.26, -0.28, 0.38, -0.28],
  ];
  for (const [p0, q0, p1, q1] of limbs) {
    pushBar(
      positions,
      colors,
      centerX,
      centerZ,
      P(p0, q0),
      P(p1, q1),
      0.045 * size,
      MARK_Y_OFFSET,
      MARKING_COLOR,
      hAt,
    );
  }
}

/**
 * The accessibility symbol on its own, centred on the origin and upright toward
 * local +Z, as flat triangles at the heights the road paints it on (a road
 * surface at y = ROAD_Y_OFFSET): for a lot or a deck that paints its own spaces.
 */
export function accessibilitySymbolPaint(size: number): { positions: number[]; colors: number[] } {
  const positions: number[] = [];
  const colors: number[] = [];
  emitAccessibilitySymbol(positions, colors, 0, 0, 0, 0, [0, 1], size, () => 0);
  return { positions, colors };
}

/**
 * Paints one kerb's stall marks on this tile from its block face. A parallel
 * lane gets ticks across the lane, every tick within the tile's run, as it
 * always has. An angled or head-in lane gets lines at the stall's angle from
 * the parking lane line toward the kerb, each drawn whole by the tile its
 * travel end lies on. Each accessible stall gets the symbol, and its access
 * aisle is hatched, by the tile its middle lies on.
 */
function emitKerbStalls(
  positions: number[],
  colors: number[],
  vertical: boolean,
  centerX: number,
  centerZ: number,
  origin: number,
  lo: number,
  hi: number,
  sign: 1 | -1,
  own: { face: KerbFace; last: boolean },
  lane: {
    fromAt: (along: number) => number;
    toAt: (along: number) => number;
    hAt: (x: number, z: number) => number;
  },
): void {
  const EPS = 1e-6;
  const { face, last } = own;
  const { hAt } = lane;
  const pt = (along: number, cross: number): [number, number] =>
    vertical ? [cross, along] : [along, cross];
  /** The lane's travel edge and its kerb edge, across the road, at a point along it. */
  const edges = (along: number): { inner: number; outer: number } => {
    const a = lane.fromAt(along);
    const b = lane.toAt(along);
    const inner = Math.abs(a) < Math.abs(b) ? a : b;
    return { inner, outer: inner === a ? b : a };
  };
  const owns = (along: number): boolean => along >= lo - EPS && (along < hi - EPS || last);

  if (face.style === 'parallel') {
    // Corner marks only (MUTCD fig. 3B-23): a T where two stalls meet, an L at
    // each end of a run, standing on the lane's travel edge. Nothing runs
    // along the lane, and a stretch that marks no stall is bare.
    const corners = new Map<number, { below: boolean; above: boolean }>();
    const cornerAt = (pos: number): { below: boolean; above: boolean } => {
      for (const [key, value] of corners) if (Math.abs(key - pos) < EPS) return value;
      const fresh = { below: false, above: false };
      corners.set(pos, fresh);
      return fresh;
    };
    for (const stall of face.stalls) {
      cornerAt(stall.from).above = true;
      cornerAt(stall.to).below = true;
    }
    for (const [pos, { below, above }] of corners) {
      const along = pos - origin;
      const reach = CORNER_MARK_EXTENSION_M + CORNER_MARK_HALF_WIDTH_M;
      if (along + reach < lo || along - reach > hi) continue;
      const { inner, outer } = edges(along);
      const stem = Math.min(
        CORNER_MARK_STEM_M,
        Math.abs(outer - inner) - PARKING_TICK_KERB_CLEARANCE_M,
      );
      if (stem <= CORNER_MARK_HALF_WIDTH_M) continue;
      const barFrom = below ? along - CORNER_MARK_EXTENSION_M : along - CORNER_MARK_HALF_WIDTH_M;
      const barTo = above ? along + CORNER_MARK_EXTENSION_M : along + CORNER_MARK_HALF_WIDTH_M;
      const strip = (a0: number, a1: number, across: number): void => {
        const from = Math.max(lo, a0);
        const to = Math.min(hi, a1);
        if (to <= from) return;
        const c0 = inner;
        const c1 = inner + sign * across;
        pushDriftingStrip(
          positions,
          colors,
          vertical,
          centerX,
          centerZ,
          () => Math.min(c0, c1),
          () => Math.max(c0, c1),
          from,
          to,
          MARK_Y_OFFSET,
          MARKING_COLOR,
          hAt,
        );
      };
      strip(barFrom, barTo, CORNER_MARK_HALF_WIDTH_M * 2);
      strip(along - CORNER_MARK_HALF_WIDTH_M, along + CORNER_MARK_HALF_WIDTH_M, stem);
    }
  } else {
    // A line at the stall's angle: its kerb end stops short of the edge by the
    // clearance and by the corner its width swings out at that angle.
    const slant = face.slant;
    const corner = (PAINT_HALF_WIDTH_M * Math.abs(slant)) / Math.hypot(1, slant);
    /** A stall line's two ends, as (along, across), from its travel end at `along`. */
    const lineAt = (along: number): [[number, number], [number, number]] | null => {
      const { inner, outer } = edges(along);
      const start = PAINT_HALF_WIDTH_M;
      const end = Math.abs(outer - inner) - PARKING_TICK_KERB_CLEARANCE_M - corner;
      if (end <= start) return null;
      return [
        [along + slant * start, inner + sign * start],
        [along + slant * end, inner + sign * end],
      ];
    };
    for (const travelEnd of face.lines) {
      const along = travelEnd - origin;
      if (!owns(along)) continue;
      const ends = lineAt(along);
      if (!ends) continue;
      pushPaintLine(
        positions,
        colors,
        centerX,
        centerZ,
        pt(...ends[0]),
        pt(...ends[1]),
        MARKING_COLOR,
        hAt,
      );
    }
    for (const stall of face.stalls) {
      if (!stall.aisle || !owns((stall.aisle.from + stall.aisle.to) / 2 - origin)) continue;
      const near = lineAt(stall.aisle.from - origin);
      const far = lineAt(stall.aisle.to - origin);
      if (!near || !far) continue;
      const polygon = [near[0], far[0], far[1], near[1]];
      const minAlong = Math.min(...polygon.map((p) => p[0]));
      const maxAlong = Math.max(...polygon.map((p) => p[0]));
      const depth = Math.abs(near[1][1] - near[0][1]);
      // Lines at 45° to the kerb, spaced across themselves.
      const step = AISLE_HATCH_SPACING_M * Math.SQRT2;
      const across = near[0][1];
      for (let a = minAlong - depth; a <= maxAlong; a += step) {
        const q: [number, number] = [a, across];
        const d: [number, number] = [1, sign];
        const span = clipToConvex(q, d, polygon);
        if (!span) continue;
        const [t0, t1] = span;
        if (t1 - t0 < 0.1) continue;
        pushPaintLine(
          positions,
          colors,
          centerX,
          centerZ,
          pt(q[0] + t0, q[1] + sign * t0),
          pt(q[0] + t1, q[1] + sign * t1),
          MARKING_COLOR,
          hAt,
        );
      }
    }
  }

  for (const stall of face.stalls) {
    const along = stall.centre - origin;
    if (!stall.accessible || !owns(along)) continue;
    const { inner, outer } = edges(along);
    const depth = Math.abs(outer - inner);
    const size =
      face.style === 'parallel'
        ? Math.min(ACCESSIBLE_SYMBOL_M, depth - 2 * ACCESSIBLE_SYMBOL_MARGIN_M)
        : ACCESSIBLE_SYMBOL_M;
    if (size <= 0) continue;
    // Upright toward the kerb along the stall: the way it is driven into.
    const length = Math.hypot(face.slant, 1);
    const up = pt(face.slant / length, sign / length);
    const centre = pt(along, (inner + outer) / 2);
    emitAccessibilitySymbol(
      positions,
      colors,
      centerX,
      centerZ,
      centre[0],
      centre[1],
      up,
      size,
      hAt,
    );
  }
}

/**
 * Fills and ticks every reserved or parking lane in the plan: a terracotta
 * band with a diamond for a bus lane, a green band with a bicycle for a bike
 * lane, and white stall ticks across a parking lane from its parking lane
 * line toward the kerb. Each band bends with the pavement across a tile whose
 * road is changing width, by the same seam values the lines meet at, so no
 * band steps at a seam or lies off the pavement.
 */
function emitColoredLaneBands(
  positions: number[],
  colors: number[],
  plan: MarkingPlan,
  x: number,
  z: number,
  centerX: number,
  centerZ: number,
  vertical: boolean,
  lo: number,
  hi: number,
  hAt: (x: number, z: number) => number,
  /** Where each band lies at the two ends of the run; omitted, where the plan puts it. */
  seam?: { lo: MarkingSeam; hi: MarkingSeam },
  /** The block faces this tile's parking lanes belong to; omitted, no stall is marked. */
  kerb?: TileKerbFaces,
  /** How far back from each end of the run a reserved lane's colour stops: at a stop line, which crosses it. */
  laneEnd: { lo: number; hi: number } = { lo: 0, hi: 0 },
  /** Where a lane's colour stops on each side of the road, where that differs from `laneEnd`. */
  laneReach?: { lo: { neg: number; pos: number }; hi: { neg: number; pos: number } },
): void {
  const glyphHere = vertical ? isLaneGlyphTile(z) : isLaneGlyphTile(x);
  const origin = vertical ? centerZ : centerX;
  plan.bands.forEach((band, i) => {
    const atLo = seam?.lo.bands?.[i] ?? band;
    const atHi = seam?.hi.bands?.[i] ?? band;
    const fromAt = driftBetween(atLo.from, atHi.from, lo, hi);
    const toAt = driftBetween(atLo.to, atHi.to, lo, hi);
    const across = (band.from + band.to) / 2;
    if (band.kind === 'parking') {
      // The parking lane line is the plan's own; the stall marks cross the
      // lane from its face toward the kerb and stop short of the pavement's edge.
      const sign = across < 0 ? -1 : 1;
      const own = sign < 0 ? kerb?.low : kerb?.high;
      if (own) {
        emitKerbStalls(positions, colors, vertical, centerX, centerZ, origin, lo, hi, sign, own, {
          fromAt,
          toAt,
          hAt,
        });
      }
      return;
    }
    // A tram lane is not painted — it carries rails, laid with the track.
    if (band.kind === 'tram') return;
    const paint = band.kind === 'bus' ? BUS_LANE_PAINT_COLOR : BIKE_LANE_PAINT_COLOR;
    const key = across < 0 ? 'neg' : 'pos';
    pushDriftingStrip(
      positions,
      colors,
      vertical,
      centerX,
      centerZ,
      fromAt,
      toAt,
      lo + (laneReach ? laneReach.lo[key] : laneEnd.lo),
      hi - (laneReach ? laneReach.hi[key] : laneEnd.hi),
      LANE_TINT_Y_OFFSET,
      paint,
      hAt,
    );
    if (glyphHere) {
      // The glyph stands mid-tile, in the middle of the band as it lies there.
      const mid = (fromAt(0) + toAt(0)) / 2;
      if (band.kind === 'bus')
        emitTransitDiamond(positions, colors, centerX, centerZ, vertical, mid, hAt);
      else emitBicycleGlyph(positions, colors, centerX, centerZ, vertical, mid, hAt);
    }
  });
}

/** A rectangle in a run's own (along, across) frame, laid in world space. */
function trackRect(
  positions: number[],
  colors: number[],
  centerX: number,
  centerZ: number,
  vertical: boolean,
  hAt: (x: number, z: number) => number,
  a0: number,
  a1: number,
  c0: number,
  c1: number,
  yOff: number,
  color: readonly [number, number, number],
): void {
  if (vertical)
    pushLocalRect(positions, colors, centerX, centerZ, c0, c1, a0, a1, yOff, color, hAt);
  else pushLocalRect(positions, colors, centerX, centerZ, a0, a1, c0, c1, yOff, color, hAt);
}

/** What the plan's tram bands cover across the road together, or null where it has none. */
function tramSpan(plan: MarkingPlan): { from: number; to: number } | null {
  const tram = plan.bands.filter((b) => b.kind === 'tram');
  if (tram.length === 0) return null;
  return { from: Math.min(...tram.map((b) => b.from)), to: Math.max(...tram.map((b) => b.to)) };
}

/** One strip of a street track: its two edges across the lane, its height and its colour. */
export interface TrackStrip {
  from: number;
  to: number;
  yOff: number;
  color: readonly [number, number, number];
}

/**
 * What a street track is made of, centred `across` the lane: a concrete slab
 * flush with the asphalt, and in it two grooved rails at standard gauge, each
 * head with its groove on the gauge side. No sleepers: a street track's ties
 * are buried in the slab, and sleepers across paving read as a railway. Every
 * road that lays track, on the grid or off it, lays these strips.
 */
export function streetTrackStrips(across: number): TrackStrip[] {
  const strips: TrackStrip[] = [
    {
      from: across - TRAM_SLAB_HALF_W_M,
      to: across + TRAM_SLAB_HALF_W_M,
      yOff: TRAM_SLAB_Y_OFFSET,
      color: TRAM_SLAB_COLOR,
    },
  ];
  for (const side of [1, -1] as const) {
    const rail = across + side * TRAM_GAUGE_HALF_M;
    strips.push({
      from: rail - TRAM_RAIL_HALF_W_M,
      to: rail + TRAM_RAIL_HALF_W_M,
      yOff: TRAM_RAIL_Y_OFFSET,
      color: TRAM_RAIL_COLOR,
    });
    const gauge = rail - side * TRAM_RAIL_HALF_W_M;
    const groove = gauge - side * TRAM_GROOVE_W_M;
    strips.push({
      from: Math.min(gauge, groove),
      to: Math.max(gauge, groove),
      yOff: TRAM_GROOVE_Y_OFFSET,
      color: TRAM_GROOVE_COLOR,
    });
  }
  return strips;
}

/** Street track down one tram lane, centred `across` the road. */
function emitStreetTrack(
  positions: number[],
  colors: number[],
  centerX: number,
  centerZ: number,
  vertical: boolean,
  lo: number,
  hi: number,
  hAt: (x: number, z: number) => number,
  across: number,
  /** Where the lane's centre lies at the two ends of the run; omitted, it lies `across` all the way. */
  ends?: { lo: number; hi: number },
): void {
  if (ends) {
    const centreAt = driftBetween(ends.lo, ends.hi, lo, hi);
    for (const s of streetTrackStrips(0)) {
      pushDriftingStrip(
        positions,
        colors,
        vertical,
        centerX,
        centerZ,
        (a) => centreAt(a) + s.from,
        (a) => centreAt(a) + s.to,
        lo,
        hi,
        s.yOff,
        s.color,
        hAt,
      );
    }
    return;
  }
  for (const s of streetTrackStrips(across)) {
    trackRect(
      positions,
      colors,
      centerX,
      centerZ,
      vertical,
      hAt,
      lo,
      hi,
      s.from,
      s.to,
      s.yOff,
      s.color,
    );
  }
}

/**
 * A railway's track down a straight Rail Track run: two steel rails at
 * ±RAILWAY_GAUGE_HALF_M down the tile centreline plus periodic cross-tie
 * sleepers under them. Sleeper phase is anchored at GLOBAL world-meter 0 (like
 * the dash pattern) so ties line up continuously across tile/chunk seams. Drawn
 * on straight runs only; junctions and turns break the track.
 */
function emitRailwayTrack(
  positions: number[],
  colors: number[],
  centerX: number,
  centerZ: number,
  vertical: boolean,
  lo: number,
  hi: number,
  hAt: (x: number, z: number) => number,
): void {
  const rect = (
    a0: number,
    a1: number,
    c0: number,
    c1: number,
    yOff: number,
    color: readonly [number, number, number],
  ): void =>
    trackRect(positions, colors, centerX, centerZ, vertical, hAt, a0, a1, c0, c1, yOff, color);

  // Sleepers first (below), spanning across both rails, at global-anchored phase.
  const originGlobal = vertical ? centerZ : centerX;
  const gLo = originGlobal + lo;
  const gHi = originGlobal + hi;
  for (
    let k = Math.ceil(gLo / RAILWAY_SLEEPER_PERIOD_M);
    k <= Math.floor(gHi / RAILWAY_SLEEPER_PERIOD_M);
    k++
  ) {
    const a = k * RAILWAY_SLEEPER_PERIOD_M - originGlobal;
    rect(
      a - RAILWAY_SLEEPER_HALF_W_M,
      a + RAILWAY_SLEEPER_HALF_W_M,
      -RAILWAY_SLEEPER_HALF_LEN_M,
      RAILWAY_SLEEPER_HALF_LEN_M,
      RAILWAY_SLEEPER_Y_OFFSET,
      RAILWAY_SLEEPER_COLOR,
    );
  }

  // Two continuous rails on top.
  for (const off of [RAILWAY_GAUGE_HALF_M, -RAILWAY_GAUGE_HALF_M]) {
    rect(
      lo,
      hi,
      off - RAILWAY_RAIL_HALF_W_M,
      off + RAILWAY_RAIL_HALF_W_M,
      RAILWAY_RAIL_Y_OFFSET,
      RAILWAY_RAIL_COLOR,
    );
  }
}

/**
 * A strip along a track path between lateral offsets `d0` and `d1` from its
 * centre line, laid up-facing and tessellated across so it follows a slope.
 * Offsets run along each sample's normal, so on a turn the strip is an arc
 * concentric with the path's.
 */
function emitPathStrip(
  positions: number[],
  colors: number[],
  centerX: number,
  centerZ: number,
  path: TrackPath,
  d0: number,
  d1: number,
  yOff: number,
  color: readonly [number, number, number],
  hAt: (x: number, z: number) => number,
): void {
  const across = Math.max(1, Math.ceil(Math.abs(d1 - d0) / ROAD_QUAD_MAX_CELL_M));
  const point = (i: number, d: number): [number, number] => {
    const p = path.samples[i]!;
    return [centerX + p.x + p.nx * d, centerZ + p.z + p.nz * d];
  };
  for (let i = 0; i + 1 < path.samples.length; i++) {
    for (let j = 0; j < across; j++) {
      const a = d0 + ((d1 - d0) * j) / across;
      const b = d0 + ((d1 - d0) * (j + 1)) / across;
      pushUpQuad(
        positions,
        colors,
        [point(i, a), point(i, b), point(i + 1, b), point(i + 1, a)],
        yOff,
        color,
        hAt,
      );
    }
  }
}

/** A quad given in world x/z, split into two up-facing triangles with each vertex on the terrain. */
function pushUpQuad(
  positions: number[],
  colors: number[],
  q: readonly [number, number][],
  yOff: number,
  color: readonly [number, number, number],
  hAt: (x: number, z: number) => number,
): void {
  for (const tri of [
    [q[0]!, q[1]!, q[2]!],
    [q[0]!, q[2]!, q[3]!],
  ] as const) {
    const [p0, p1, p2] = tri;
    const cross = (p1[0] - p0[0]) * (p2[1] - p0[1]) - (p1[1] - p0[1]) * (p2[0] - p0[0]);
    for (const p of cross > 0 ? [p0, p2, p1] : [p0, p1, p2]) {
      pushVertex(positions, colors, p[0], hAt(p[0], p[1]) + yOff, p[1], color);
    }
  }
}

/**
 * A railway's track down each path: ballast under every path where `ballast`
 * says the tile has no road plate of its own, a sleeper across both rails at
 * every sleeper period of world distance along the path's entry axis, and the
 * two rails. A sleeper stands square to the path, so on a turn it fans with
 * the radius.
 */
function emitRailwayPaths(
  positions: number[],
  colors: number[],
  centerX: number,
  centerZ: number,
  paths: readonly TrackPath[],
  ballastHalf: number | null,
  hAt: (x: number, z: number) => number,
): void {
  for (const path of paths) {
    if (ballastHalf !== null) {
      emitPathStrip(
        positions,
        colors,
        centerX,
        centerZ,
        path,
        -ballastHalf,
        ballastHalf,
        ROAD_Y_OFFSET,
        RAIL_BALLAST_COLOR,
        hAt,
      );
    }
    const first = path.samples[0]!;
    const alongX = path.startDir.x !== 0;
    const dir = alongX ? path.startDir.x : path.startDir.z;
    const origin = (alongX ? centerX + first.x : centerZ + first.z) / RAILWAY_SLEEPER_PERIOD_M;
    const firstK = dir > 0 ? Math.ceil(origin - 1e-9) : Math.floor(origin + 1e-9);
    const firstS = Math.abs(firstK - origin) * RAILWAY_SLEEPER_PERIOD_M;
    for (let s = firstS; s < path.length - 1e-9; s += RAILWAY_SLEEPER_PERIOD_M) {
      const p = pathAt(path, s);
      const corner = (along: number, across: number): [number, number] => [
        centerX + p.x + p.tx * along + p.nx * across,
        centerZ + p.z + p.tz * along + p.nz * across,
      ];
      const w = RAILWAY_SLEEPER_HALF_W_M;
      const l = RAILWAY_SLEEPER_HALF_LEN_M;
      pushUpQuad(
        positions,
        colors,
        [corner(-w, -l), corner(-w, l), corner(w, l), corner(w, -l)],
        RAILWAY_SLEEPER_Y_OFFSET,
        RAILWAY_SLEEPER_COLOR,
        hAt,
      );
    }
    for (const side of [1, -1]) {
      emitPathStrip(
        positions,
        colors,
        centerX,
        centerZ,
        path,
        side * RAILWAY_GAUGE_HALF_M - RAILWAY_RAIL_HALF_W_M,
        side * RAILWAY_GAUGE_HALF_M + RAILWAY_RAIL_HALF_W_M,
        RAILWAY_RAIL_Y_OFFSET,
        RAILWAY_RAIL_COLOR,
        hAt,
      );
    }
  }
}

/** A street tramway's slab, grooved rails and grooves down each path, as `emitStreetTrack` lays a straight lane. */
function emitStreetPaths(
  positions: number[],
  colors: number[],
  centerX: number,
  centerZ: number,
  paths: readonly TrackPath[],
  hAt: (x: number, z: number) => number,
): void {
  const strip = (
    path: TrackPath,
    d0: number,
    d1: number,
    yOff: number,
    color: readonly [number, number, number],
  ): void => emitPathStrip(positions, colors, centerX, centerZ, path, d0, d1, yOff, color, hAt);
  for (const path of paths) {
    for (const s of streetTrackStrips(0)) strip(path, s.from, s.to, s.yOff, s.color);
  }
}

// ---------------------------------------------------------------------------
// Proper intersections: each
// connecting arm of a junction tile (mask popcount >= 3) gets a stop line and
// a zebra crosswalk, laid out along the arm's travel axis by distance `d`
// from the junction's centre. The crosswalk starts on the crossing road's
// kerb line and runs outward as deep as that road's footway, the stop line
// stands 1.2 m beyond it. Both may reach past the junction tile's edge onto
// the arm, so the arm's lane lines end where the stop line begins.
// ---------------------------------------------------------------------------

/** A dotted extension line's segment: 2 ft. */
const DOTTED_SEGMENT_M = 0.6;
/** The gap between dotted segments: 4 ft, inside the 2 to 6 ft the standard allows. */
const DOTTED_GAP_M = 1.2;

/** Across-travel-axis single-stripe width (~0.45m). */
const CROSSWALK_BAR_WIDTH_M = 0.45;
/** Across-travel-axis gap between stripes (~0.6m). */
const CROSSWALK_BAR_GAP_M = 0.6;
/**
 * The stop line is painted onto the APPROACH tile, over lane lines already
 * drawn at MARK_Y_OFFSET, so it sits a hair above them rather than fighting
 * for the same depth where the two cross.
 */
const STOP_LINE_Y_OFFSET = MARK_Y_OFFSET + 0.002;

/**
 * Zebra-stripe centres (across the travel axis) for a crossing that runs from
 * `lo` to `hi`: as many bars as fit at CROSSWALK_BAR_WIDTH_M width and
 * CROSSWALK_BAR_GAP_M spacing, spread evenly so the first and last bars meet
 * the two kerbs. Always at least one bar for any positive span, and
 * symmetric about the middle of the span.
 */
export function crosswalkBarCentres(lo: number, hi: number): number[] {
  const span = hi - lo;
  if (span <= 0) return [];
  const period = CROSSWALK_BAR_WIDTH_M + CROSSWALK_BAR_GAP_M;
  const count = Math.max(1, Math.floor((span + CROSSWALK_BAR_GAP_M) / period));
  if (count === 1) return [(lo + hi) / 2];
  const first = lo + CROSSWALK_BAR_WIDTH_M / 2;
  const pitch = (span - CROSSWALK_BAR_WIDTH_M) / (count - 1);
  const centres: number[] = [];
  for (let i = 0; i < count; i++) centres.push(first + i * pitch);
  return centres;
}

/**
 * How far a crossing stops short of the crossing across the corner it shares
 * with it, so the two never touch.
 */
const CROSSING_CORNER_CLEAR_M = 0.3;

/** What a crossing spans across the arm, and which stretch of its lines this tile paints. */
export interface CrossingSpan {
  /** Where the crossing meets the kerb on each side, in the tile's local coordinates across the arm. */
  lo: number;
  hi: number;
  /**
   * A crossing that carries on across a median opening or an undivided
   * corridor's shared edge is one run of lines shared by both halves: each
   * half paints the stretch of them within `own`. Absent, the tile paints
   * the whole run.
   */
  own?: { lo: number; hi: number };
}

/**
 * Emits one arm's stop line + crossing: two transverse lines kerb to kerb at
 * the crossing's near and far edges. `dAt(d)` maps a distance from
 * the junction's centre, along the arm, to a LOCAL coordinate (relative to
 * tile centre) on that axis — the caller supplies the correct
 * direction/origin per side (N/E/S/W).
 */
function emitJunctionArmMarkings(
  positions: number[],
  colors: number[],
  vertical: boolean,
  centerX: number,
  centerZ: number,
  /** Half the arm's carriageway: how far across it a stop line may reach. */
  armHalf: number,
  dAt: (d: number) => number,
  hAt: (x: number, z: number) => number,
  /** Whether the road has footways: no footway, no crossing to paint. */
  hasFootways: boolean,
  /**
   * Whether this approach actually has to stop. A stop line marks where to
   * stop for a sign or a signal; an approach that only gives way, or one at a
   * junction nothing controls, is not painted one.
   */
  stops: boolean,
  /** Where the crossing and the stop line lie along the arm. */
  layout: JunctionArmLayout,
  /** What the crossing spans across the arm, kerb to kerb. */
  span: CrossingSpan,
  /**
   * How far across the road the lanes ARRIVING on this arm reach. A stop line
   * is painted across the approach and stops at the centreline (MUTCD 3B.16);
   * carried over the whole carriageway it also bars the traffic leaving the
   * junction, which has nothing to stop for. Null where no lane arrives — a
   * one-way, or half of a corridor, running away from the junction — which
   * gets no bar; undefined where the arm's own section is not known, in which
   * case the whole width is the best guess available.
   */
  approachAcross: { from: number; to: number } | null | undefined,
): void {
  // Stop line: one bar across the arriving lanes. It is painted back down the
  // APPROACH, past this tile's edge, because that is where a stop line stands
  // — so it lies over the approach's own lane lines and takes a hair of lift
  // to keep the two from fighting for the same depth.
  // Clamped to the arm: an approach wider than the junction it meets is still
  // only painted as far as the asphalt goes.
  const stopAcross: [number, number] | null =
    approachAcross === null
      ? null
      : approachAcross
        ? [
            Math.max(-armHalf, Math.min(approachAcross.from, approachAcross.to)),
            Math.min(armHalf, Math.max(approachAcross.from, approachAcross.to)),
          ]
        : [-armHalf, armHalf];
  if (stops && stopAcross && stopAcross[1] > stopAcross[0]) {
    const stopLo = Math.min(dAt(layout.stopLineNear), dAt(layout.stopLineFar));
    const stopHi = Math.max(dAt(layout.stopLineNear), dAt(layout.stopLineFar));
    const across = stopAcross;
    const along: [number, number] = [stopLo, stopHi];
    const [xLo, xHi] = vertical ? across : along;
    const [zLo, zHi] = vertical ? along : across;
    pushLocalRect(
      positions,
      colors,
      centerX,
      centerZ,
      xLo,
      xHi,
      zLo,
      zHi,
      STOP_LINE_Y_OFFSET,
      MARKING_COLOR,
      hAt,
    );
  }

  // Crossing: a line at each of its edges, kerb to kerb across the carriageway
  // and clear road between. Every crossing a junction paints lies over an arm
  // a signal, a stop or a give-way holds. A road with no footway has nobody to
  // cross, so it paints none.
  if (!hasFootways) return;
  const own = span.own;
  const across0 = Math.max(span.lo, own?.lo ?? -Infinity);
  const across1 = Math.min(span.hi, own?.hi ?? Infinity);
  if (across1 <= across0) return;
  const nearEdge = dAt(layout.crosswalkNear);
  const farEdge = dAt(layout.crosswalkFar);
  const toward = Math.sign(farEdge - nearEdge);
  if (toward === 0) return;
  const lines: ReadonlyArray<readonly [number, number]> = [
    [nearEdge, nearEdge + toward * CROSSING_LINE_WIDTH_M],
    [farEdge - toward * CROSSING_LINE_WIDTH_M, farEdge],
  ];
  for (const [from, to] of lines) {
    const along0 = Math.min(from, to);
    const along1 = Math.max(from, to);
    const [xLo, xHi] = vertical ? [across0, across1] : [along0, along1];
    const [zLo, zHi] = vertical ? [along0, along1] : [across0, across1];
    pushLocalRect(
      positions,
      colors,
      centerX,
      centerZ,
      xLo,
      xHi,
      zLo,
      zHi,
      MARK_Y_OFFSET,
      MARKING_COLOR,
      hAt,
    );
  }
}

// ---------------------------------------------------------------------------
// Avenue median + highway divider. Both are raised
// physical bands down the center of a STRAIGHT run (mask popcount <= 2 and
// collinear — i.e. never a corner or a junction, so the treatment always
// "breaks" cleanly at exactly the right tiles; no partial-tile
// clipping is needed). The band's along-travel-axis span mirrors the lane
// markings' own zLo/zHi rule (extend to the tile edge on a connected side,
// stop at the core edge on a dead-end side) so it can never overrun into a
// sidewalk/shoulder curb quad at a dead end.
// ---------------------------------------------------------------------------

const MEDIAN_HALF_WIDTH_M = MEDIAN_WIDTH_M / 2;

/** Half the median a cross-section carries, or the default where it has none. */
export function medianHalfWidthOf(profile: RoadProfile): number {
  const piece = profile.pieces.find((p) => p.kind === 'median');
  return piece ? piece.width / 2 : MEDIAN_HALF_WIDTH_M;
}
export { MEDIAN_RAISE, MEDIAN_GRASS_COLOR };
const MEDIAN_Y_OFFSET = ROAD_Y_OFFSET + MEDIAN_RAISE;

/** Highway divider total width (low ~0.6m concrete barrier band). */
const HIGHWAY_BARRIER_WIDTH_M = 0.6;
const HIGHWAY_BARRIER_HALF_WIDTH_M = HIGHWAY_BARRIER_WIDTH_M / 2;
export const HIGHWAY_BARRIER_RAISE = 0.2;
const HIGHWAY_BARRIER_Y_OFFSET = ROAD_Y_OFFSET + HIGHWAY_BARRIER_RAISE;
export const HIGHWAY_BARRIER_COLOR: readonly [number, number, number] = [0.5, 0.5, 0.5];

// ---------------------------------------------------------------------------
// Dangling road end (popcount 1): a smooth half-CIRCLE turnaround cap. A
// dead-end must read as a proper rounded bulb wide enough for a car to U-turn
// across both lanes, so its half-disc is a TRUE semicircle of radius coreHalf —
// spanning the full carriageway width AND bulging outward the same coreHalf. On
// wide tiers that bulb rounds out past the tile edge into the open ground the
// dead-end faces (a cul-de-sac), rather than collapsing to a flat sliver. Drawn
// coplanar with the road (a hair above, no lip) so it reads as one fluid
// surface, with the curved cap curb (emitEndCapCurb) wrapping the sidewalk.
// ---------------------------------------------------------------------------

/** Cap asphalt sits a hair above the road so it renders over any seam without a visible lip (still below curb height). */
export const CAP_Y_OFFSET = ROAD_Y_OFFSET + 0.002;
/** Half-disc dead-end cap, subdivided into this many triangles (even, so the fan's vertex count stays a multiple of 6 — the file's "whole 18-float quad" invariant). A high count reads as a smooth half-circle, not a low-poly fan. */
export const END_CAP_SEGMENTS = 32;

/**
 * Pushes a triangle fan from `apex` across consecutive pairs of `ring`
 * (both given as LOCAL [x, z] coordinates relative to the tile center),
 * sampling height per vertex through `hAt`. Auto-corrects winding per
 * triangle (via the local-space 2D cross product) to match this file's
 * CCW-from-+Y convention (see pushQuad), so callers don't have to reason
 * about arc direction/sign by hand.
 */
function pushFan(
  positions: number[],
  colors: number[],
  centerX: number,
  centerZ: number,
  apex: readonly [number, number],
  ring: ReadonlyArray<readonly [number, number]>,
  yOffset: number,
  color: readonly [number, number, number],
  hAt: (x: number, z: number) => number,
): void {
  // One triangle in local [x,z] space, per-vertex terrain-sampled, forced
  // up-facing (CCW from +Y) via the 2D cross — matches pushTriUp's rule.
  const pushTri = (
    p0: readonly [number, number],
    p1: readonly [number, number],
    p2: readonly [number, number],
  ): void => {
    const cross = (p1[0] - p0[0]) * (p2[1] - p0[1]) - (p1[1] - p0[1]) * (p2[0] - p0[0]);
    const tri = cross > 0 ? [p0, p2, p1] : [p0, p1, p2];
    for (const p of tri) {
      const wx = centerX + p[0];
      const wz = centerZ + p[1];
      pushVertex(positions, colors, wx, hAt(wx, wz) + yOffset, wz, color);
    }
  };
  const lerp = (
    a: readonly [number, number],
    b: readonly [number, number],
    t: number,
  ): [number, number] => [a[0] + (b[0] - a[0]) * t, a[1] + (b[1] - a[1]) * t];
  const hOf = (p: readonly [number, number]): number => hAt(centerX + p[0], centerZ + p[1]);

  // Flat gate: on flat ground a plain apex fan is exact — subdivide only when
  // the terrain under the fan (apex, rim, and mid-spoke samples) varies.
  let lo = hOf(apex);
  let hi = lo;
  for (const p of ring) {
    for (const t of [0.5, 1]) {
      const h = hOf(lerp(apex, p, t));
      if (h < lo) lo = h;
      if (h > hi) hi = h;
    }
  }
  const flat = hi - lo <= ROAD_QUAD_FLAT_EPSILON_M;

  for (let i = 0; i < ring.length - 1; i++) {
    const a = ring[i]!;
    const b = ring[i + 1]!;
    if (flat) {
      pushTri(apex, a, b);
      continue;
    }
    // A whole apex-to-rim triangle spans the carriageway half-width (up to
    // 7.5m) with only 3 terrain samples — on a slope the interior cuts under
    // or floats above the ground. Subdivide RADIALLY into ~2m rings so every
    // strip is sampled densely enough to hug the terrain surface.
    const spokeLen = Math.max(
      Math.hypot(a[0] - apex[0], a[1] - apex[1]),
      Math.hypot(b[0] - apex[0], b[1] - apex[1]),
    );
    const rings = Math.max(1, Math.ceil(spokeLen / ROAD_QUAD_MAX_CELL_M));
    let prevA: readonly [number, number] = apex;
    let prevB: readonly [number, number] = apex;
    for (let k = 1; k <= rings; k++) {
      const t = k / rings;
      const curA = lerp(apex, a, t);
      const curB = lerp(apex, b, t);
      if (k === 1) {
        pushTri(apex, curA, curB); // innermost tip triangle
      } else {
        pushTri(prevA, curA, prevB);
        pushTri(prevB, curA, curB);
      }
      prevA = curA;
      prevB = curB;
    }
  }
}

/** Segments across a turn tile's 90° arc — smoothness of the curved road. */
export const TURN_ARC_SEGMENTS = 24;

/**
 * A curved 90° turn tile as a QUARTER-ANNULUS road, replacing the old square
 * "L" (core + arms + corner-fill) that read as a hard corner with a flat
 * triangle. The carriageway sweeps a constant-width arc from one edge opening
 * to the other around the tile CORNER shared by the two connected sides
 * (`pivot`): inner radius `armDepth`, outer radius `TILE_HALF + coreHalf`, so
 * the band is exactly `2*coreHalf` wide (the tier carriageway) throughout and
 * meets each opening at x/z ∈ [-coreHalf, coreHalf] — seamless with the
 * straight neighbor tiles. Sidewalks fill the rest of the tile to its edges
 * (an inner fan sector toward the pivot + an outer band clamped to the tile
 * boundary), so the whole tile is covered exactly like a straight tile
 * (road flanked by sidewalk), just curved.
 *
 * Parametrized by a unit direction v(θ) = cosθ·d1 + sinθ·d2 swept over 90°,
 * where d1/d2 are the two edge-opening directions from the pivot — correct for
 * all four corner orientations with no angle-wrap cases.
 */
function emitCurvedTurn(
  positions: number[],
  colors: number[],
  centerX: number,
  centerZ: number,
  coreHalf: number,
  armDepth: number,
  sidewalkWidth: number,
  hasN: boolean,
  hasE: boolean,
  plateColor: readonly [number, number, number],
  hasCurbs: boolean,
  hAt: (x: number, z: number) => number,
): void {
  if (coreHalf <= 0 || armDepth <= 0) return;
  const pxSign = hasE ? 1 : -1; // pivot corner on the east (E connected) or west
  const pzSign = hasN ? -1 : 1; // pivot corner on the north (N connected) or south
  const pivotX = pxSign * TILE_HALF;
  const pivotZ = pzSign * TILE_HALF;
  const rIn = armDepth;
  const rOut = TILE_HALF + coreHalf;

  // Unit sweep direction from the pivot into the tile: d1 toward the N/S-edge
  // opening (along x), d2 toward the E/W-edge opening (along z).
  const dirX = (t: number): number => -pxSign * Math.cos(t);
  const dirZ = (t: number): number => -pzSign * Math.sin(t);
  const at = (r: number, t: number): [number, number] => [
    pivotX + r * dirX(t),
    pivotZ + r * dirZ(t),
  ];
  /** Distance from the pivot along v(θ) to the tile boundary (for the outer sidewalk clamp). */
  const boundary = (t: number): number => {
    const c = Math.cos(t);
    const s = Math.sin(t);
    const tx = c > 1e-6 ? (2 * TILE_HALF) / c : Infinity;
    const tz = s > 1e-6 ? (2 * TILE_HALF) / s : Infinity;
    return Math.min(tx, tz);
  };
  // Emits one triangle, FORCING it up-facing (CCW as seen from +Y, three's
  // FrontSide). Per pushQuad's convention an up-facing ground triangle has a
  // NEGATIVE (x,z) cross of its first two edges; flip the last two verts when
  // it comes out positive. Absolute (not just self-consistent) orientation is
  // essential — the road material is single-sided MeshBasicMaterial, so a
  // down-facing triangle is culled and the curved carriageway vanishes.
  const pushTriUp = (
    p0: readonly [number, number],
    p1: readonly [number, number],
    p2: readonly [number, number],
    y: number,
    color: readonly [number, number, number],
  ): void => {
    const cross = (p1[0] - p0[0]) * (p2[1] - p0[1]) - (p1[1] - p0[1]) * (p2[0] - p0[0]);
    const tri = cross > 0 ? [p0, p2, p1] : [p0, p1, p2];
    for (const p of tri) {
      const wx = centerX + p[0];
      const wz = centerZ + p[1];
      pushVertex(positions, colors, wx, hAt(wx, wz) + y, wz, color);
    }
  };
  // Quad (a,b = inner,outer at one angle; c,d = inner,outer at the next),
  // subdivided RADIALLY into ~2m strips (a single quad across a 7.5-15m
  // carriageway has only 4 terrain samples — slopes bulge through or open
  // gaps beneath it), each strip split into two up-facing triangles with
  // per-vertex terrain sampling.
  const pushQuad2 = (
    a: readonly [number, number],
    b: readonly [number, number],
    c: readonly [number, number],
    d: readonly [number, number],
    y: number,
    color: readonly [number, number, number],
  ): void => {
    const span = Math.max(
      Math.hypot(b[0] - a[0], b[1] - a[1]),
      Math.hypot(d[0] - c[0], d[1] - c[1]),
    );
    const steps = Math.max(1, Math.ceil(span / ROAD_QUAD_MAX_CELL_M));
    const lerp = (
      p: readonly [number, number],
      q: readonly [number, number],
      t: number,
    ): [number, number] => [p[0] + (q[0] - p[0]) * t, p[1] + (q[1] - p[1]) * t];
    // Flat gate over the would-be subdivision samples: on flat ground one
    // quad is exact, so subdivide only when the terrain actually varies.
    let lo = Infinity;
    let hi = -Infinity;
    for (let k = 0; k <= steps; k++) {
      const t = k / steps;
      for (const p of [lerp(a, b, t), lerp(c, d, t)]) {
        const h = hAt(centerX + p[0], centerZ + p[1]);
        if (h < lo) lo = h;
        if (h > hi) hi = h;
      }
    }
    if (hi - lo <= ROAD_QUAD_FLAT_EPSILON_M) {
      pushTriUp(a, b, c, y, color);
      pushTriUp(c, b, d, y, color);
      return;
    }
    for (let k = 0; k < steps; k++) {
      const t0r = k / steps;
      const t1r = (k + 1) / steps;
      const a0 = lerp(a, b, t0r);
      const b0 = lerp(a, b, t1r);
      const c0 = lerp(c, d, t0r);
      const d0 = lerp(c, d, t1r);
      pushTriUp(a0, b0, c0, y, color);
      pushTriUp(c0, b0, d0, y, color);
    }
  };

  for (let i = 0; i < TURN_ARC_SEGMENTS; i++) {
    const t0 = (i / TURN_ARC_SEGMENTS) * (Math.PI / 2);
    const t1 = ((i + 1) / TURN_ARC_SEGMENTS) * (Math.PI / 2);
    // Carriageway band [rIn, rOut].
    pushQuad2(at(rIn, t0), at(rOut, t0), at(rIn, t1), at(rOut, t1), ROAD_Y_OFFSET, plateColor);
    if (hasCurbs) {
      // Fixed-width curb bands hugging both edges of the carriageway; the rest
      // of the tile (inside the inner band, outside the outer band up to the
      // edge) is grass verge. Inner band clamps at the pivot; outer band clamps
      // at the tile boundary.
      const innerLo = Math.max(0, rIn - sidewalkWidth);
      pushQuad2(
        at(innerLo, t0),
        at(rIn, t0),
        at(innerLo, t1),
        at(rIn, t1),
        CURB_Y_OFFSET,
        SIDEWALK_COLOR,
      );
      const outerHi0 = Math.min(rOut + sidewalkWidth, boundary(t0));
      const outerHi1 = Math.min(rOut + sidewalkWidth, boundary(t1));
      pushQuad2(
        at(rOut, t0),
        at(outerHi0, t0),
        at(rOut, t1),
        at(outerHi1, t1),
        CURB_Y_OFFSET,
        SIDEWALK_COLOR,
      );
    }
  }
}

/**
 * Curved lane markings for a TURN tile — the arc analog of emitAxisMarkings.
 * The curved carriageway (emitCurvedTurn) is a constant-width annulus centered
 * on the tile-corner pivot: inner radius `armDepth = TILE_HALF - coreHalf`,
 * outer `TILE_HALF + coreHalf`, so its centerline radius is exactly rMid =
 * TILE_HALF and its radial half-width is coreHalf. A straight-tile marking at
 * perpendicular offset `o` therefore maps to an arc at radius rMid ± o — plus
 * where a positive offset leads away from the pivot, so each line stays on the
 * side of the road it holds on the straight arms either side. Each
 * marking line is a thin painted ribbon [r-PAINT, r+PAINT] swept over the 90°,
 * dashed (by arc length, same DASH metric as the straight arms) or solid.
 * Reuses emitCurvedTurn's pivot + at(r,θ) math so paint tracks the road, and
 * forces up-facing tris for the single-sided road material. Per-tier line set
 * mirrors emitAxisMarkings; gravel/alley draw nothing. Dash phase is anchored
 * at the arc start — a small offset from the straight arms at the junction,
 * fine on a curve. Medians never replace the avenue center pair on a turn.
 */
function emitCurvedMarkings(
  positions: number[],
  colors: number[],
  plan: MarkingPlan,
  centerX: number,
  centerZ: number,
  coreHalf: number,
  armDepth: number,
  hasN: boolean,
  hasE: boolean,
  flow: number,
  hAt: (x: number, z: number) => number,
  /**
   * The lines along a raised median, which stop where its nose begins: this far
   * round the arc from the N/S opening and from the E/W one, in metres.
   */
  median?: { is: (line: MarkingLine) => boolean; start: number; end: number },
): void {
  if (coreHalf <= 0 || armDepth <= 0) return;
  const pxSign = hasE ? 1 : -1;
  const pzSign = hasN ? -1 : 1;
  const pivotX = pxSign * TILE_HALF;
  const pivotZ = pzSign * TILE_HALF;
  const rMid = (armDepth + TILE_HALF + coreHalf) / 2;
  // The plan's offsets run across the way the tile flows: along x for a road
  // heading north or south, along z for one heading east or west. A positive
  // offset is a larger radius only where that direction leads away from the
  // pivot; otherwise the lines would swap sides between the arms and the bend.
  const direction = flowDirection(flow);
  const offsetsAlongX = direction === RoadFlow.North || direction === RoadFlow.South;
  const outward = direction === RoadFlow.None ? 1 : offsetsAlongX ? -pxSign : -pzSign;
  if (rMid <= 0) return;
  const dirX = (t: number): number => -pxSign * Math.cos(t);
  const dirZ = (t: number): number => -pzSign * Math.sin(t);
  const at = (r: number, t: number): [number, number] => [
    pivotX + r * dirX(t),
    pivotZ + r * dirZ(t),
  ];
  const pushTriUp = (
    p0: readonly [number, number],
    p1: readonly [number, number],
    p2: readonly [number, number],
    paint: readonly [number, number, number] = MARKING_COLOR,
    y: number = MARK_Y_OFFSET,
  ): void => {
    const cross = (p1[0] - p0[0]) * (p2[1] - p0[1]) - (p1[1] - p0[1]) * (p2[0] - p0[0]);
    const tri = cross > 0 ? [p0, p2, p1] : [p0, p1, p2];
    for (const p of tri) {
      const wx = centerX + p[0];
      const wz = centerZ + p[1];
      pushVertex(positions, colors, wx, hAt(wx, wz) + y, wz, paint);
    }
  };
  const STEP_M = 0.6; // sub-segment length so each painted arc stays smooth
  /** One marking line at radial offset `o` from the centerline, solid or dashed. */
  const arcLine = (line: MarkingLine, dashed: boolean): void => {
    const o = line.at;
    const paint = paintOf(line);
    const r = rMid + outward * o;
    if (r <= PAINT_HALF_WIDTH_M) return;
    const rA = r - PAINT_HALF_WIDTH_M;
    const rB = r + PAINT_HALF_WIDTH_M;
    const arcLen = r * (Math.PI / 2);
    const trim = median !== undefined && !dashed && median.is(line);
    const segs = dashed
      ? bendDashes(
          // The arc leaves the N/S opening on the pattern of the run there
          // (measured along z) and arrives at the E/W opening on that run's (along x).
          { origin: centerZ + pivotZ, sign: -pzSign as 1 | -1 },
          { origin: centerX + pivotX, sign: pxSign as 1 | -1 },
          arcLen,
        )
      : trim
        ? [[(median.start / rMid) * r, arcLen - (median.end / rMid) * r] as [number, number]]
        : [[0, arcLen] as [number, number]];
    for (const [s0, s1] of segs) {
      if (s1 <= s0) continue;
      const steps = Math.max(1, Math.ceil((s1 - s0) / STEP_M));
      for (let k = 0; k < steps; k++) {
        const ta = (s0 + ((s1 - s0) * k) / steps) / r;
        const tb = (s0 + ((s1 - s0) * (k + 1)) / steps) / r;
        pushTriUp(at(rA, ta), at(rB, ta), at(rA, tb), paint);
        pushTriUp(at(rA, tb), at(rB, ta), at(rB, tb), paint);
      }
    }
  };

  // A bus or bike lane sweeps the bend on the road's own arc, between the radii
  // its two edges take, so its colour never steps where the straight arms meet it.
  for (const band of plan.bands) {
    if (band.kind !== 'bus' && band.kind !== 'bike') continue;
    const rA = rMid + outward * band.from;
    const rB = rMid + outward * band.to;
    const [r0, r1] = [Math.min(rA, rB), Math.max(rA, rB)];
    if (r0 <= 0) continue;
    const paint = band.kind === 'bus' ? BUS_LANE_PAINT_COLOR : BIKE_LANE_PAINT_COLOR;
    const steps = Math.max(1, Math.ceil((((r0 + r1) / 2) * (Math.PI / 2)) / STEP_M));
    for (let k = 0; k < steps; k++) {
      const ta = ((k / steps) * Math.PI) / 2;
      const tb = (((k + 1) / steps) * Math.PI) / 2;
      pushTriUp(at(r0, ta), at(r1, ta), at(r0, tb), paint, LANE_TINT_Y_OFFSET);
      pushTriUp(at(r0, tb), at(r1, ta), at(r1, tb), paint, LANE_TINT_Y_OFFSET);
    }
  }
  // On a curve the "across" direction is radial.
  for (const line of plan.solid) arcLine(line, false);
  for (const line of plan.dashed) arcLine(line, true);
}

/**
 * The raised median round a TURN tile, on the arc the road's centre takes: the
 * same island a straight tile draws, the same width and height, so the two
 * meet with no step. `start` and `end` finish it at the N/S opening and at the
 * E/W one, each as `emitAvenueMedian` does, with `tip` metres of the arc left
 * to the junction paint beyond it.
 */
function emitCurvedMedian(
  positions: number[],
  colors: number[],
  centerX: number,
  centerZ: number,
  coreHalf: number,
  armDepth: number,
  hasN: boolean,
  hasE: boolean,
  flow: number,
  hAt: (x: number, z: number) => number,
  halfWidth: number,
  offset: number,
  start: { end: MedianEnd; tip: number },
  end: { end: MedianEnd; tip: number },
): void {
  if (coreHalf <= 0 || armDepth <= 0) return;
  const pxSign = hasE ? 1 : -1;
  const pzSign = hasN ? -1 : 1;
  const pivotX = pxSign * TILE_HALF;
  const pivotZ = pzSign * TILE_HALF;
  const rMid = (armDepth + TILE_HALF + coreHalf) / 2;
  const direction = flowDirection(flow);
  const offsetsAlongX = direction === RoadFlow.North || direction === RoadFlow.South;
  const outward = direction === RoadFlow.None ? 1 : offsetsAlongX ? -pxSign : -pzSign;
  const nosed = (e: { end: MedianEnd }): number => (e.end.nose ? halfWidth : 0);
  const t0 = (start.tip + nosed(start)) / rMid;
  const t1 = Math.PI / 2 - (end.tip + nosed(end)) / rMid;
  if (t1 - t0 <= 1e-6) return;
  const steps = Math.max(2, Math.ceil(((t1 - t0) * rMid) / 0.6));
  const angle = (k: number): number => t0 + ((t1 - t0) * k) / steps;
  const path: IslandPath = {
    count: steps + 1,
    at: (k, across): Pt => {
      const r = rMid + outward * (offset + across);
      return [pivotX + r * -pxSign * Math.cos(angle(k)), pivotZ + r * -pzSign * Math.sin(angle(k))];
    },
    half: () => halfWidth,
  };
  emitIsland(
    path,
    { noseStart: start.end.nose, noseEnd: end.end.nose, noseColor: YELLOW_MARKING_COLOR },
    (a, b, c, color) =>
      pushGroundTri(positions, colors, centerX, centerZ, a, b, c, MEDIAN_Y_OFFSET, color, hAt),
  );
}

/**
 * Dangling road-end cap (mask popcount 1): a half-disc fan centered on the
 * core plate's flat dead-end edge, bulging outward (away from the single
 * connection) by `radius`, rounding what would otherwise be a hard square
 * cut into a soft cul-de-sac-style cap.
 *
 * Unlike the turn-corner
 * fillet, `radius` here is the tier's own carriageway HALF-WIDTH (`coreHalf`
 * — the same value the core plate itself uses), NOT `TURN_RADIUS_FRACTION *
 * coreHalf`. A dead-end must read as a proper full-width rounded turnaround (a
 * car could U-turn across both lanes / the curb rounds off), so the cap is a
 * TRUE half-circle of radius `coreHalf` spanning the entire carriageway. For
 * wide tiers (avenue / highway / four-lane) that bulb is larger than the strip
 * of tile left beyond the carriageway, so it rounds out past the tile edge into
 * the open ground the dead-end faces — exactly like a real cul-de-sac, and the
 * same reason emitEndCapCurb lets its sidewalk wrap past the edge too.
 */
/**
 * How far a rounded end bulges past the carriageway it caps.
 *
 * A dead end's is the carriageway's own half-width — a true half-circle, which
 * on a wide road rounds out past the tile edge into the open ground the end
 * faces, the way a real cul-de-sac does. A lone tile caps BOTH ends, so a full
 * bulb at each would push its asphalt metres into two neighbours at once; there
 * the bulge is held to the strip of tile left beyond the carriageway, and a
 * road already filling its tile ends in a shallow arc.
 */
export function capDepthFor(coreHalf: number, bothEnds: boolean): number {
  return bothEnds ? Math.min(coreHalf, TILE_HALF - coreHalf) : coreHalf;
}

function emitEndCap(
  positions: number[],
  colors: number[],
  centerX: number,
  centerZ: number,
  coreHalf: number,
  /** How far the bulb reaches past the carriageway edge; see capDepthFor. */
  alongDepth: number,
  vertical: boolean,
  outwardSign: 1 | -1,
  color: readonly [number, number, number],
  hAt: (x: number, z: number) => number,
  /** How far from the centre the bulb's flat edge stands: the core's edge, or the tile's. */
  pivot: number = coreHalf,
): void {
  if (coreHalf <= 0) return;
  const edgeAlong = outwardSign * pivot;
  const apex: [number, number] = vertical ? [0, edgeAlong] : [edgeAlong, 0];
  // Half-circle: cross radius and outward bulge both `coreHalf`, so the rounded
  // end is a true semicircle spanning the full carriageway width.
  const ring: Array<[number, number]> = [];
  for (let i = 0; i <= END_CAP_SEGMENTS; i++) {
    const angle = -Math.PI / 2 + (Math.PI * i) / END_CAP_SEGMENTS;
    ring.push(endCapRingPoint(coreHalf, alongDepth, angle, edgeAlong, outwardSign, vertical));
  }
  pushFan(positions, colors, centerX, centerZ, apex, ring, CAP_Y_OFFSET, color, hAt);
}

/**
 * A single point on the end-cap ellipse at the given angle, with independent
 * cross/along semi-axes — shared by the asphalt fan and the sidewalk arc so
 * both trace the exact same pivot/angle convention and seam seamlessly.
 */
function endCapRingPoint(
  crossRadius: number,
  alongDepth: number,
  angle: number,
  edgeAlong: number,
  outwardSign: 1 | -1,
  vertical: boolean,
): [number, number] {
  const cross = crossRadius * Math.sin(angle);
  const along = edgeAlong + outwardSign * alongDepth * Math.cos(angle);
  return vertical ? [cross, along] : [along, cross];
}

/**
 * A half-annulus curb/sidewalk ring hugging a dangling road-end cap's rounded
 * asphalt perimeter — the curb/sidewalk arcs around the cap at its own radius,
 * concentric with the half-circle bulb. Its inner radius is `coreHalf` (a
 * perfect seam with the asphalt fan's rim) and it extends outward one sidewalk
 * width; it meets the straight flank sidewalks at ±90° and wraps the tip past
 * the tile edge into the open ground the dead end faces — one continuous
 * half-circle wrap, never a flat cut. Additive over the plain straight curb
 * quads (never removing them — like the corner fillet, it layers over the curb
 * underneath). For wide tiers the whole ring rounds out past the tile edge with
 * the asphalt bulb it backs.
 */
function emitEndCapCurb(
  positions: number[],
  colors: number[],
  centerX: number,
  centerZ: number,
  coreHalf: number,
  /** The bulb's own reach, so the band follows it rather than a circle. */
  alongDepth: number,
  armDepth: number,
  vertical: boolean,
  outwardSign: 1 | -1,
  color: readonly [number, number, number],
  hAt: (x: number, z: number) => number,
  pivot: number = coreHalf,
): void {
  // A curb/sidewalk half-annulus wrapping the round cap, concentric with the
  // bulb (center = the core's dead-end edge midpoint, radius = the cap's own
  // coreHalf). Its band width matches the tier's STRAIGHT edge treatment
  // (min(SIDEWALK_WIDTH_M, armDepth)) — a full sidewalk on narrow tiers, a thin
  // shoulder curb on wide arterials/highways — so the cap never sprouts a
  // sidewalk the straight run doesn't have. Meets the straight flank curbs at
  // ±90° and rounds the tip past the tile edge into the open ground.
  const capRadius = coreHalf;
  if (capRadius <= 0) return;
  const curbBand = Math.min(SIDEWALK_WIDTH_M, armDepth);
  if (curbBand <= 0) return;
  const pivotAlong = outwardSign * pivot; // bulb center along the road axis
  // Local [x, z] of a point `r` out from the bulb center at sweep angle `a`.
  // The band keeps its width along the road as well as across it, so it tracks
  // the bulb whether that is a half-circle or the shallower arc a lone tile's
  // ends take.
  const point = (r: number, a: number): [number, number] => {
    const along = pivotAlong + outwardSign * (alongDepth + (r - capRadius)) * Math.cos(a);
    const cross = r * Math.sin(a);
    return vertical ? [cross, along] : [along, cross];
  };
  // Force each triangle up-facing (+Y normal): the single-sided road material
  // culls down-wound faces (the bug that made curved geometry vanish).
  const pushTriUp = (p0: [number, number], p1: [number, number], p2: [number, number]): void => {
    const cr = (p1[0] - p0[0]) * (p2[1] - p0[1]) - (p1[1] - p0[1]) * (p2[0] - p0[0]);
    const tri = cr > 0 ? [p0, p2, p1] : [p0, p1, p2];
    for (const p of tri) {
      const wx = centerX + p[0];
      const wz = centerZ + p[1];
      pushVertex(positions, colors, wx, hAt(wx, wz) + CURB_Y_OFFSET, wz, color);
    }
  };
  // A constant-width band. It rounds the tip past the tile boundary into the
  // open ground the end faces, by exactly the sidewalk width the straight run
  // already spends there, rather than being cut flat at the edge.
  const rOut = capRadius + curbBand;
  for (let i = 0; i < END_CAP_SEGMENTS; i++) {
    const a0 = -Math.PI / 2 + (Math.PI * i) / END_CAP_SEGMENTS;
    const a1 = -Math.PI / 2 + (Math.PI * (i + 1)) / END_CAP_SEGMENTS;
    const innerA = point(capRadius, a0);
    const outerA = point(rOut, a0);
    const innerB = point(capRadius, a1);
    const outerB = point(rOut, a1);
    pushTriUp(innerA, outerA, innerB);
    pushTriUp(innerB, outerA, outerB);
  }
}

/**
 * The paint swept around a dead-end cap's half-circle — the cap analog of
 * emitCurvedMarkings. Each edge line at cross-offset ±o on the straight run
 * becomes one solid arc of radius o about the cap's pivot (the core dead-end
 * edge midpoint), joining the two straight edge lines around the rounded end.
 * Nothing else is painted on a cap: no centre line, lane line or dash. Gravel
 * and alley paint nothing. Forces up-facing tris for the single-sided road
 * material.
 */
function emitEndCapMarkings(
  positions: number[],
  colors: number[],
  plan: MarkingPlan,
  centerX: number,
  centerZ: number,
  coreHalf: number,
  /** The bulb's own reach, so the paint stays on the asphalt that carries it. */
  alongDepth: number,
  vertical: boolean,
  outwardSign: 1 | -1,
  hAt: (x: number, z: number) => number,
  pivot: number = coreHalf,
): void {
  if (coreHalf <= 0) return;
  const pivotAlong = outwardSign * pivot;
  // Paint follows the asphalt: every arc is squashed along the road by the
  // same ratio the cap itself is.
  const squash = alongDepth / coreHalf;
  const point = (r: number, a: number): [number, number] => {
    const along = pivotAlong + outwardSign * r * squash * Math.cos(a);
    const cross = r * Math.sin(a);
    return vertical ? [cross, along] : [along, cross];
  };
  const pushTriUp = (
    p0: [number, number],
    p1: [number, number],
    p2: [number, number],
    paint: readonly [number, number, number] = MARKING_COLOR,
    y: number = MARK_Y_OFFSET,
  ): void => {
    const cr = (p1[0] - p0[0]) * (p2[1] - p0[1]) - (p1[1] - p0[1]) * (p2[0] - p0[0]);
    const tri = cr > 0 ? [p0, p2, p1] : [p0, p1, p2];
    for (const p of tri) {
      const wx = centerX + p[0];
      const wz = centerZ + p[1];
      pushVertex(positions, colors, wx, hAt(wx, wz) + y, wz, paint);
    }
  };
  const STEP_M = 0.6;
  // A bus or bike lane runs round the end on the cap's arc, out to the kerb at
  // the same offset the straight run keeps, on the sides the road carries it.
  // A lane on one side only stops at the apex, where the arc crosses the axis.
  for (const band of plan.bands) {
    if (band.kind !== 'bus' && band.kind !== 'bike') continue;
    const [r0, r1] = [
      Math.min(Math.abs(band.from), Math.abs(band.to)),
      Math.max(Math.abs(band.from), Math.abs(band.to)),
    ];
    const side = band.from + band.to < 0 ? -1 : 1;
    const mirrored = plan.bands.some(
      (b) =>
        b.kind === band.kind &&
        (b.from + b.to) * side < 0 &&
        Math.abs(Math.min(Math.abs(b.from), Math.abs(b.to)) - r0) < 1e-6,
    );
    const paint = band.kind === 'bus' ? BUS_LANE_PAINT_COLOR : BIKE_LANE_PAINT_COLOR;
    const steps = Math.max(1, Math.ceil((((r0 + r1) / 2) * Math.PI) / STEP_M));
    for (let k = 0; k < steps; k++) {
      const aa = -Math.PI / 2 + (Math.PI * k) / steps;
      const ab = -Math.PI / 2 + (Math.PI * (k + 1)) / steps;
      // The cross offset is r·sin(angle): the low half of the sweep is the negative side.
      if (!mirrored && (aa + ab) * side < 0) continue;
      pushTriUp(point(r0, aa), point(r1, aa), point(r0, ab), paint, LANE_TINT_Y_OFFSET);
      pushTriUp(point(r0, ab), point(r1, aa), point(r1, ab), paint, LANE_TINT_Y_OFFSET);
    }
  }
  // One marking ribbon arc at radius r (a ±r straight pair joined around the
  // half-circle), solid or dashed by arc length.
  const arc = (
    r: number,
    dashed: boolean,
    paint: readonly [number, number, number] = MARKING_COLOR,
  ): void => {
    if (r <= PAINT_HALF_WIDTH_M) return;
    const rA = r - PAINT_HALF_WIDTH_M;
    const rB = r + PAINT_HALF_WIDTH_M;
    const arcLen = r * Math.PI; // full half-circle
    const segs = dashed ? dashSegments(0, arcLen) : [[0, arcLen] as [number, number]];
    for (const [s0, s1] of segs) {
      const steps = Math.max(1, Math.ceil((s1 - s0) / STEP_M));
      for (let k = 0; k < steps; k++) {
        const aa = -Math.PI / 2 + (s0 + ((s1 - s0) * k) / steps) / r;
        const ab = -Math.PI / 2 + (s0 + ((s1 - s0) * (k + 1)) / steps) / r;
        pushTriUp(point(rA, aa), point(rB, aa), point(rA, ab), paint);
        pushTriUp(point(rA, ab), point(rB, aa), point(rB, ab), paint);
      }
    }
  };
  // Each line wraps the cap once at its own radius; the pair of a double
  // centre and the two sides of a lane line meet as one ribbon around the
  // half-circle, so each distinct positive offset is drawn once. A line at the
  // centre has no radius to wrap.
  const seen = new Set<number>();
  const wrap = (lines: readonly MarkingLine[], dashed: boolean): void => {
    for (const line of lines) {
      const r = Math.abs(line.at);
      const key = Math.round(r * 1e6);
      if (r <= PAINT_HALF_WIDTH_M || seen.has(key)) continue;
      seen.add(key);
      arc(r, dashed, paintOf(line));
    }
  };
  // Only an edge line follows the kerb round the end; no centre or lane line
  // is painted on a cap. The arc is centred on the tile axis, so it joins two
  // edge lines only where they sit the same distance either side of it; a
  // carriageway off the axis (a motorway's median side against its shoulder)
  // stops its edge lines square at the cap's start instead.
  const edges = plan.edges ?? [];
  wrap(
    edges.filter((e) =>
      edges.some((o) => o.at * e.at < 0 && Math.abs(Math.abs(o.at) - Math.abs(e.at)) < 1e-6),
    ),
    false,
  );
}

/**
 * One up-facing triangle at a fixed height above the terrain, given LOCAL
 * (metres from the tile centre) corners in any order; the winding is fixed so
 * the single-sided road material shows it.
 */
function pushFlatTri(
  positions: number[],
  colors: number[],
  centerX: number,
  centerZ: number,
  a: readonly [number, number],
  b: readonly [number, number],
  c: readonly [number, number],
  yOffset: number,
  color: readonly [number, number, number],
  hAt: (x: number, z: number) => number,
): void {
  const cross = (b[0] - a[0]) * (c[1] - a[1]) - (b[1] - a[1]) * (c[0] - a[0]);
  if (Math.abs(cross) < 1e-9) return;
  const order = cross > 0 ? [c, b, a] : [a, b, c];
  for (const p of order) {
    const wx = centerX + p[0];
    const wz = centerZ + p[1];
    pushVertex(positions, colors, wx, hAt(wx, wz) + yOffset, wz, color);
  }
}

/**
 * One quad between two cross-sections of a run, sliced ACROSS onto cells the
 * size of the terrain lattice's. Two triangles spanning a whole carriageway
 * sample the ground at four corners, so a slope bulges through them; the
 * slicing is what keeps a bending plate lying on the terrain the way a
 * straight one does.
 */
function pushRunSlice(
  positions: number[],
  colors: number[],
  centerX: number,
  centerZ: number,
  left0: readonly [number, number],
  right0: readonly [number, number],
  left1: readonly [number, number],
  right1: readonly [number, number],
  yOffset: number,
  color: readonly [number, number, number],
  hAt: (x: number, z: number) => number,
): void {
  const lerp2 = (
    p: readonly [number, number],
    q: readonly [number, number],
    t: number,
  ): [number, number] => [p[0] + (q[0] - p[0]) * t, p[1] + (q[1] - p[1]) * t];
  const span = Math.max(
    Math.hypot(right0[0] - left0[0], right0[1] - left0[1]),
    Math.hypot(right1[0] - left1[0], right1[1] - left1[1]),
  );
  if (span <= 1e-9) return;
  const slices = Math.max(1, Math.ceil(span / ROAD_QUAD_MAX_CELL_M));
  for (let k = 0; k < slices; k++) {
    const t0 = k / slices;
    const t1 = (k + 1) / slices;
    const a0 = lerp2(left0, right0, t0);
    const a1 = lerp2(left0, right0, t1);
    const b0 = lerp2(left1, right1, t0);
    const b1 = lerp2(left1, right1, t1);
    pushFlatTri(positions, colors, centerX, centerZ, a0, b0, b1, yOffset, color, hAt);
    pushFlatTri(positions, colors, centerX, centerZ, a0, b1, a1, yOffset, color, hAt);
  }
}

/**
 * The tile where a ramp running alongside a motorway joins it: a taper, not a
 * corner.
 *
 * A driver joining a motorway does not turn into it; the ramp's lane narrows
 * against the motorway's edge and they drift across into the auxiliary lane.
 * So the ramp's near edge (the one toward the motorway) spreads out to the tile
 * boundary by the middle of the tile and runs along it, while its far edge
 * slants all the way across to meet it at the far corner, closing the lane to
 * nothing. The ramp's near edge line runs into the motorway where the
 * motorway's own edge line opens for it; its far edge line follows the taper
 * to the corner. A diverge is the same shape the other way along the run.
 *
 * `u` runs along the ramp's flow and `c` across it toward the motorway.
 */
function emitRampTaper(
  positions: number[],
  colors: number[],
  centerX: number,
  centerZ: number,
  along: { x: number; z: number },
  toward: { x: number; z: number },
  merging: boolean,
  half: number,
  plan: MarkingPlan,
  plateColor: readonly [number, number, number],
  hAt: (x: number, z: number) => number,
): void {
  const vertical = along.z !== 0;
  const alongSign = vertical ? along.z : along.x;
  const acrossSign = vertical ? toward.x : toward.z;
  // The edge lines, nearest the motorway and on the other side, each kept its
  // own distance inside the edge it follows.
  const inward = (line: MarkingLine): number => line.at * acrossSign;
  const nearLine =
    plan.solid.length > 0 ? plan.solid.reduce((a, b) => (inward(b) > inward(a) ? b : a)) : null;
  const farLine =
    plan.solid.length > 0 ? plan.solid.reduce((a, b) => (inward(b) < inward(a) ? b : a)) : null;
  const motorwaySide = TILE_HALF - GORE_LINE_INSET_M;
  // Where the far edge stands at the nose: the neutral area leaves the lane its
  // full width between its two lines, and the pavement holds the lane's shoulder.
  const noseFar =
    nearLine && farLine
      ? motorwaySide -
        GORE_NOSE_WIDTH_M -
        (inward(nearLine) - inward(farLine)) +
        (-half - inward(farLine))
      : (TILE_HALF - half) / 2;
  // A merge's shape; a diverge reads it mirrored along the run.
  const mergeNear = (u: number): number =>
    u >= 0 ? TILE_HALF : half + ((TILE_HALF - half) * (u + TILE_HALF)) / TILE_HALF;
  const mergeFar = (u: number): number =>
    u <= 0
      ? -half + ((noseFar + half) * (u + TILE_HALF)) / TILE_HALF
      : noseFar + ((TILE_HALF - noseFar) * u) / TILE_HALF;
  const near = (u: number): number => mergeNear(merging ? u : -u);
  const far = (u: number): number => mergeFar(merging ? u : -u);
  const pt = (u: number, c: number): [number, number] => [
    u * along.x + c * toward.x,
    u * along.z + c * toward.z,
  ];

  // Stations on the terrain lattice, plus the middle of the tile, where the
  // near edge reaches the boundary and changes course.
  const centreAlong = vertical ? centerZ : centerX;
  const stations = [
    ...new Set([
      ...latticeBreaks(centreAlong - TILE_HALF, centreAlong + TILE_HALF).map(
        (w) => (w - centreAlong) * alongSign,
      ),
      TILE_HALF * alongSign,
      0,
    ]),
  ].sort((a, b) => a - b);
  for (let k = 0; k < stations.length - 1; k++) {
    const u0 = stations[k]!;
    const u1 = stations[k + 1]!;
    pushRunSlice(
      positions,
      colors,
      centerX,
      centerZ,
      pt(u0, far(u0)),
      pt(u0, near(u0)),
      pt(u1, far(u1)),
      pt(u1, near(u1)),
      ROAD_Y_OFFSET,
      plateColor,
      hAt,
    );
  }

  // The two edge lines: the solid line nearest the motorway, and the one on
  // the other side.
  if (!nearLine || !farLine) return;
  const line = (
    which: MarkingLine,
    edge: (u: number) => number,
    margin: number,
    u0: number,
    u1: number,
    /** Where the line stands across the tile at `u0`, when that is not its usual place. */
    startAt?: number,
    /** Where it stands at `u1`, likewise. */
    endAt?: number,
  ): void => {
    const w0 = u0 * alongSign;
    const w1 = u1 * alongSign;
    const at0 = (startAt ?? edge(u0) - margin) * acrossSign;
    const at1 = (endAt ?? edge(u1) - margin) * acrossSign;
    const [lo, hi, atLo, atHi] = w0 <= w1 ? [w0, w1, at0, at1] : [w1, w0, at1, at0];
    pushMarkingRun(
      positions,
      colors,
      vertical,
      centerX,
      centerZ,
      atLo,
      atHi,
      lo,
      hi,
      hAt,
      paintOf(which),
    );
  };
  const nearMargin = half - inward(nearLine);
  const farMargin = -half - inward(farLine);
  // Both a diverge and a merge carry a neutral area between the through lane
  // and the slip road's lane, bounded by two wide white lines: a diverge opens
  // it from the upstream edge to the nose, a merge closes it from the nose to
  // the downstream edge. The lane keeps its full width up to the nose (merge)
  // or from it (diverge); the lane's far edge line meets the area's slip-road
  // side where the lane opens or closes, and the lane's own left edge line
  // takes over from, or hands over to, that side at the nose.
  const slipSide = emitGore(positions, colors, centerX, centerZ, pt, hAt, merging);
  const gap = (u: number): number => far(u) - farMargin - slipSide(u);
  const [lo, hi] = merging ? [0, TILE_HALF] : [-TILE_HALF, 0];
  const reaches = Math.min(1, Math.max(0, gap(lo) / (gap(lo) - gap(hi))));
  const meets = lo + (hi - lo) * reaches;
  if (merging) {
    line(nearLine, near, nearMargin, -TILE_HALF, 0, undefined, slipSide(0));
    line(farLine, far, farMargin, -TILE_HALF, 0);
    line(farLine, far, farMargin, 0, meets);
    return;
  }
  line(nearLine, near, nearMargin, 0, TILE_HALF, slipSide(0));
  line(farLine, far, farMargin, meets, 0);
  line(farLine, far, farMargin, 0, TILE_HALF);
}

/**
 * The paint of a neutral area, on the slip road's tile where it leaves or joins
 * the motorway: a V that opens from nothing at the tile's upstream edge to
 * `GORE_NOSE_WIDTH_M` at the nose, halfway along, and for a merge closes again
 * to the downstream edge. Both sides are wide white channelizing lines and an
 * exit's area between them carries chevrons whose points
 * face approaching traffic. Returns where the area's slip-road line stands
 * across the tile, at a distance along it: the slip road's own left edge line
 * carries on from its end.
 */
function emitGore(
  positions: number[],
  colors: number[],
  centerX: number,
  centerZ: number,
  runPt: (u: number, c: number) => [number, number],
  hAt: (x: number, z: number) => number,
  /** A merge reads the exit's area mirrored along the run, closing to the downstream edge, and carries no chevrons. */
  merging: boolean,
): (u: number) => number {
  const motorwaySide = TILE_HALF - GORE_LINE_INSET_M;
  const noseWidth = GORE_NOSE_WIDTH_M;
  const mirror = merging ? -1 : 1;
  const pt = (u: number, c: number): [number, number] => runPt(mirror * u, c);
  const widthAt = (u: number): number => (noseWidth * (u + TILE_HALF)) / TILE_HALF;
  const slipSide = (u: number): number => motorwaySide - widthAt(u);
  const strip = (a: [number, number], b: [number, number], half: number): void => {
    const length = Math.hypot(b[0] - a[0], b[1] - a[1]);
    if (length < 1e-9) return;
    const nx = (-(b[1] - a[1]) / length) * half;
    const nz = ((b[0] - a[0]) / length) * half;
    pushRunSlice(
      positions,
      colors,
      centerX,
      centerZ,
      [a[0] - nx, a[1] - nz],
      [a[0] + nx, a[1] + nz],
      [b[0] - nx, b[1] - nz],
      [b[0] + nx, b[1] + nz],
      MARK_Y_OFFSET,
      MARKING_COLOR,
      hAt,
    );
  };
  strip(pt(-TILE_HALF, motorwaySide), pt(0, motorwaySide), GORE_LINE_HALF_M);
  strip(pt(-TILE_HALF, motorwaySide), pt(0, slipSide(0)), GORE_LINE_HALF_M);
  if (merging) return (u) => slipSide(mirror * u);

  // Each chevron's arms leave its point at the chevron angle to the lines and
  // end on them, so they close the area from side to side.
  const sin = Math.sin(GORE_CHEVRON_ANGLE_RAD);
  const cos = Math.cos(GORE_CHEVRON_ANGLE_RAD);
  const closing = sin - (noseWidth * cos) / TILE_HALF;
  for (
    let u = -GORE_CHEVRON_FIRST_M;
    widthAt(u) >= GORE_CHEVRON_MIN_WIDTH_M;
    u -= GORE_CHEVRON_PITCH_M
  ) {
    const open = widthAt(u) / 2;
    const apex = pt(u, motorwaySide - open);
    const toLine = open / sin;
    const toSlip = open / closing;
    const tip = (reach: number, side: 1 | -1): [number, number] =>
      pt(u + reach * cos, motorwaySide - open + side * reach * sin);
    strip(apex, tip(toLine, 1), GORE_CHEVRON_HALF_M);
    strip(apex, tip(toSlip, -1), GORE_CHEVRON_HALF_M);
  }
  return slipSide;
}

/**
 * A straight run whose carriageway changes width across the tile, laid in one
 * piece: the asphalt AND the footway strip beside it follow the same bending
 * kerb line, so the road narrows into its neighbour instead of stepping at the
 * tile boundary. `halfAt` gives the carriageway's half-width at a distance
 * along the run from the tile centre; the strip is the same one a straight
 * tile lays, measured from wherever the kerb has reached, which at the tile
 * boundary is exactly the strip the neighbour lays there — so the two footways
 * meet rather than overlap or leave a step.
 *
 * Sliced along the run on the shared lattice, like every other plate.
 */
function emitTaperedRun(
  positions: number[],
  colors: number[],
  centerX: number,
  centerZ: number,
  halfAt: (along: number) => number,
  vertical: boolean,
  plateColor: readonly [number, number, number],
  hasCurbs: boolean,
  hAt: (x: number, z: number) => number,
  /** The kerb strip this road draws, from its own cross-section. */
  kerbBand: number,
  /**
   * An edge that does not move: on half of a motorway laid across two tiles,
   * the one it shares with the other half, at `at` across the road. The whole
   * change in width is then taken on the other edge.
   */
  anchored?: { side: -1 | 1; at: number },
  /** The side that carries no kerb because a median island lies beside it, or 0. */
  bare: -1 | 0 | 1 = 0,
): void {
  const pt = (along: number, cross: number): [number, number] =>
    vertical ? [cross, along] : [along, cross];
  const bandAt = (half: number): number => Math.min(kerbBand, TILE_HALF - half);
  /** Where the carriageway's two edges are across the road, with a half-width of `h`. */
  const edges = (h: number): { lo: number; hi: number } =>
    anchored === undefined
      ? { lo: -h, hi: h }
      : anchored.side > 0
        ? { lo: anchored.at - 2 * h, hi: anchored.at }
        : { lo: anchored.at, hi: anchored.at + 2 * h };
  const centreAlong = vertical ? centerZ : centerX;
  const breaks = latticeBreaks(centreAlong - TILE_HALF, centreAlong + TILE_HALF);
  for (let k = 0; k < breaks.length - 1; k++) {
    const a0 = breaks[k]! - centreAlong;
    const a1 = breaks[k + 1]! - centreAlong;
    const h0 = halfAt(a0);
    const h1 = halfAt(a1);
    const e0 = edges(h0);
    const e1 = edges(h1);
    pushRunSlice(
      positions,
      colors,
      centerX,
      centerZ,
      pt(a0, e0.lo),
      pt(a0, e0.hi),
      pt(a1, e1.lo),
      pt(a1, e1.hi),
      ROAD_Y_OFFSET,
      plateColor,
      hAt,
    );
    if (!hasCurbs) continue;
    for (const side of [-1, 1] as const) {
      if (anchored?.side === side || bare === side) continue;
      const edge0 = side > 0 ? e0.hi : e0.lo;
      const edge1 = side > 0 ? e1.hi : e1.lo;
      pushRunSlice(
        positions,
        colors,
        centerX,
        centerZ,
        pt(a0, edge0),
        pt(a0, edge0 + side * bandAt(h0)),
        pt(a1, edge1),
        pt(a1, edge1 + side * bandAt(h1)),
        CURB_Y_OFFSET,
        SIDEWALK_COLOR,
        hAt,
      );
    }
  }
}

/** How far back into the paved tile the paved→gravel transition band reaches. */
export const GRAVEL_SEAM_DEPTH_M = 2.6;

/**
 * Paved→dirt transition at the seam where a paved tile meets a GRAVEL
 * neighbor: a band along that connected edge that TAPERS from the paved
 * carriageway half-width down to the gravel's narrower half-width and blends
 * the paved grey into the dusty gravel tan (per-vertex color), so the two
 * roads flow together instead of meeting at a hard grey/tan step. Drawn a hair
 * above the carriageway. `edgeSign` (+1/-1) and `vertical` (N/S vs E/W) select
 * the edge; forced up-facing to survive the single-sided road material.
 */
function emitGravelSeam(
  positions: number[],
  colors: number[],
  centerX: number,
  centerZ: number,
  coreHalf: number,
  gravelHalf: number,
  edgeSign: 1 | -1,
  vertical: boolean,
  plateColor: readonly [number, number, number],
  hAt: (x: number, z: number) => number,
): void {
  const edge = edgeSign * TILE_HALF;
  const inner = edge - edgeSign * GRAVEL_SEAM_DEPTH_M;
  const y = ROAD_Y_OFFSET + 0.004; // above the carriageway plate, below curbs
  const tan = GRAVEL_BASE_COLOR;
  const pt = (along: number, cross: number): [number, number] =>
    vertical ? [cross, along] : [along, cross];
  const innerL = pt(inner, -coreHalf);
  const innerR = pt(inner, coreHalf);
  const edgeL = pt(edge, -gravelHalf);
  const edgeR = pt(edge, gravelHalf);
  const pushTri = (
    a: readonly [number, number],
    ca: readonly [number, number, number],
    b: readonly [number, number],
    cb: readonly [number, number, number],
    c: readonly [number, number],
    cc: readonly [number, number, number],
  ): void => {
    const cross = (b[0] - a[0]) * (c[1] - a[1]) - (b[1] - a[1]) * (c[0] - a[0]);
    const tri =
      cross > 0
        ? [
            [c, cc],
            [b, cb],
            [a, ca],
          ]
        : [
            [a, ca],
            [b, cb],
            [c, cc],
          ];
    for (const [p, col] of tri as Array<
      [readonly [number, number], readonly [number, number, number]]
    >) {
      const wx = centerX + p[0];
      const wz = centerZ + p[1];
      pushVertex(positions, colors, wx, hAt(wx, wz) + y, wz, col);
    }
  };
  // Trapezoid: inner edge (paved grey, full width) -> tile edge (gravel tan,
  // narrow width). Subdivided cross-wise into ~2m slices — two triangles over
  // a whole (up to 15m wide) trapezoid sample the terrain at only 4 points, so
  // slopes bulge through it (same defect as the untessellated plates).
  const lerp2 = (
    p: readonly [number, number],
    q: readonly [number, number],
    t: number,
  ): [number, number] => [p[0] + (q[0] - p[0]) * t, p[1] + (q[1] - p[1]) * t];
  const slices = Math.max(
    1,
    Math.ceil((2 * Math.max(coreHalf, gravelHalf)) / ROAD_QUAD_MAX_CELL_M),
  );
  // Flat gate over the would-be slice samples: on flat ground the plain
  // 2-triangle trapezoid is exact.
  let lo = Infinity;
  let hi = -Infinity;
  for (let k = 0; k <= slices; k++) {
    const t = k / slices;
    for (const p of [lerp2(innerL, innerR, t), lerp2(edgeL, edgeR, t)]) {
      const h = hAt(centerX + p[0], centerZ + p[1]);
      if (h < lo) lo = h;
      if (h > hi) hi = h;
    }
  }
  const effectiveSlices = hi - lo <= ROAD_QUAD_FLAT_EPSILON_M ? 1 : slices;
  for (let k = 0; k < effectiveSlices; k++) {
    const t0 = k / effectiveSlices;
    const t1 = (k + 1) / effectiveSlices;
    const i0 = lerp2(innerL, innerR, t0);
    const i1 = lerp2(innerL, innerR, t1);
    const e0 = lerp2(edgeL, edgeR, t0);
    const e1 = lerp2(edgeL, edgeR, t1);
    pushTri(i0, plateColor, e0, tan, i1, plateColor);
    pushTri(i1, plateColor, e0, tan, e1, tan);
  }
}

/** Segments across a junction corner's rounded curb-return arc. */
export const JUNCTION_CORNER_SEGMENTS = 16;

/**
 * The radius a junction's kerbs actually turn through: the class's own figure,
 * capped by the corner there is to turn in.
 *
 * The cap is a limit on the figure, not the figure itself — which is the whole
 * distinction this replaces. The radius used to BE the corner (`armDepth`),
 * making it a function of how much tile the carriageway left over, so the
 * widest roads got the tightest turns.
 */
export function kerbReturnFor(profile: RoadProfile, armDepth: number): number {
  return Math.max(0, Math.min(kerbReturnRadiusOf(profile), armDepth));
}

/**
 * How far inside its kerb an arm paints its outermost line on one side —
 * `side` the sign of that side's offsets in the arm's plan — or null where it
 * paints none there. That line is the edge line, or the parking lane line on
 * a side that parks, and it is what a junction carries round its corners.
 */
function edgeInsetOf(
  armPlan: MarkingPlan | null,
  armHalfWidth: number,
  side: 1 | -1,
): number | null {
  const outer = outermostLine(armPlan, side);
  if (!outer || armHalfWidth <= 0) return null;
  const inset = armHalfWidth - outer.at * side;
  return inset >= 0 ? inset : null;
}

/** The solid line a plan paints furthest out on one side, or null where it paints none there. */
function outermostLine(plan: MarkingPlan | null, side: 1 | -1): MarkingLine | null {
  let outer: MarkingLine | null = null;
  for (const line of plan?.solid ?? []) {
    if (line.at * side <= 0) continue;
    if (!outer || line.at * side > outer.at * side) outer = line;
  }
  return outer;
}

/**
 * The insets a corner's edge line runs at where it leaves each arm: `x` on the
 * arm running north-south (kerbed across x), `z` on the one running east-west.
 */
interface CornerInsets {
  x: number;
  z: number;
}

/** 0 to 1 over `u` in 0..1 with no slope at either end, so a bend leaves a straight line tangent. */
function easeInOut(u: number): number {
  const t = Math.min(1, Math.max(0, u));
  return t * t * (3 - 2 * t);
}

/**
 * The kerb return at one corner of a JUNCTION, replacing the square
 * corner-fill.
 *
 * A real return is an arc of a stated radius, tangent to both kerb lines: the
 * kerb runs straight, turns through the arc, and runs straight again, and the
 * footway follows it round at its own width with the verge filling whatever is
 * left of the corner. The arc's centre therefore sits exactly `radius` in from
 * each kerb line — NOT on the tile corner, which is only the same point in the
 * one case where the radius happens to equal the whole corner.
 *
 * That case is what this used to assume, and it made the radius a leftover:
 * `TILE_HALF - coreHalf`, the tile not spent on carriageway. Which runs exactly
 * backwards, because a wide road leaves less. An alley got an 8 m sweep and an
 * avenue a 1.9 m nick, when the vehicles are the other way round.
 *
 * The corner is the one the two ARMS make, which is not the junction's own
 * square unless they happen to be as wide as it. `halfX` is where the arm
 * running north-south is kerbed, `halfZ` where the one running east-west is;
 * a two-lane street meeting an avenue puts those 3.4 m apart. Anchoring on the
 * junction's width instead rounds a corner that is not there — it cuts an arc
 * out of the footway at the tile's outside corner and leaves the kerbs
 * meeting at a square right angle where they actually meet.
 *
 * `radius` is capped by the caller at the corner it has to fit in; at the cap
 * the straight lengths vanish and the arc runs from one tile edge to the
 * other.
 *
 * (signX, signZ) select the quadrant.
 */
function emitRoundedCornerFill(
  positions: number[],
  colors: number[],
  centerX: number,
  centerZ: number,
  halfX: number,
  halfZ: number,
  radius: number,
  signX: 1 | -1,
  signZ: 1 | -1,
  plateColor: readonly [number, number, number],
  hasCurbs: boolean,
  hAt: (x: number, z: number) => number,
  /**
   * How far inside the kerb to carry the edge line round the return, where it
   * leaves each arm, or null where this corner paints none. The line is the
   * SAME arc at a larger radius, so it holds its distance from the kerb round
   * the sweep the way it does down the straight, and meets each arm's own
   * line exactly where the arc runs out — a corner drawn from its own centre
   * and radius would have to be kept in step with this one by hand. Where the
   * two arms' insets differ, the radius eases from one to the other round the
   * sweep, level at each end, so the line leaves both straights tangent.
   */
  edgeLineInset: CornerInsets | null = null,
  /**
   * How far from the centre the tile's own edges lie in this quadrant, across
   * x and across z: half a tile, except beside a carriageway moved off its
   * tile's centre, whose far edge is further away.
   */
  edgeX: number = TILE_HALF,
  edgeZ: number = TILE_HALF,
  /**
   * The reserved lane that follows the kerb round this return: its width where
   * it leaves the arm running north-south (`x`) and the one running east-west
   * (`z`), zero where that arm carries none, and its colour. It lies between
   * the edge line and the kerb, so no wedge of bare asphalt is left there, and
   * it keeps out of the crossings (`skipX` along x, `skipZ` along z).
   */
  laneFill: {
    x: number;
    z: number;
    color: readonly [number, number, number];
    skipX: [number, number] | null;
    skipZ: [number, number] | null;
  } | null = null,
): void {
  const depthX = edgeX - halfX;
  const depthZ = edgeZ - halfZ;
  if (depthX <= 0 || depthZ <= 0) return;
  // Never wider than the corner it turns in: beyond that the arc's centre
  // leaves the tile and the return would have to be drawn on the approach too.
  const R = Math.max(0, Math.min(radius, depthX, depthZ));
  // The arc's centre: `R` clear of each kerb line, on the far side from the
  // junction. A point `r` from it at sweep angle `t` runs back toward the core.
  const anchorX = halfX + R;
  const anchorZ = halfZ + R;
  const at = (r: number, t: number): [number, number] => [
    signX * (anchorX - r * Math.cos(t)),
    signZ * (anchorZ - r * Math.sin(t)),
  ];
  // Where the arc's sweep runs out against each kerb line, as a radius at t.
  const boundary = (t: number): number => {
    const c = Math.cos(t);
    const s = Math.sin(t);
    return Math.min(c > 1e-6 ? R / c : Infinity, s > 1e-6 ? R / s : Infinity);
  };
  const pushTriUp = (
    p0: [number, number],
    p1: [number, number],
    p2: [number, number],
    y: number,
    color: readonly [number, number, number],
  ): void => {
    const cr = (p1[0] - p0[0]) * (p2[1] - p0[1]) - (p1[1] - p0[1]) * (p2[0] - p0[0]);
    const tri = cr > 0 ? [p0, p2, p1] : [p0, p1, p2];
    for (const p of tri) {
      const wx = centerX + p[0];
      const wz = centerZ + p[1];
      pushVertex(positions, colors, wx, hAt(wx, wz) + y, wz, color);
    }
  };
  const band = (
    rIn: (t: number) => number,
    rOut: (t: number) => number,
    y: number,
    color: readonly [number, number, number],
  ): void => {
    for (let i = 0; i < JUNCTION_CORNER_SEGMENTS; i++) {
      const t0 = (i / JUNCTION_CORNER_SEGMENTS) * (Math.PI / 2);
      const t1 = ((i + 1) / JUNCTION_CORNER_SEGMENTS) * (Math.PI / 2);
      // Radial ~2m substeps: one quad across the whole band (up to armDepth
      // wide) samples terrain at only 4 corners and clips on slopes. On flat
      // ground (sampled over the same substeps) one quad is exact — keep it.
      const span = Math.max(rOut(t0) - rIn(t0), rOut(t1) - rIn(t1));
      const steps = Math.max(1, Math.ceil(span / ROAD_QUAD_MAX_CELL_M));
      let lo = Infinity;
      let hi = -Infinity;
      for (let k = 0; k <= steps; k++) {
        const f = k / steps;
        for (const t of [t0, t1]) {
          const p = at(rIn(t) + f * (rOut(t) - rIn(t)), t);
          const h = hAt(centerX + p[0], centerZ + p[1]);
          if (h < lo) lo = h;
          if (h > hi) hi = h;
        }
      }
      const effectiveSteps = hi - lo <= ROAD_QUAD_FLAT_EPSILON_M ? 1 : steps;
      for (let k = 0; k < effectiveSteps; k++) {
        const f0 = k / effectiveSteps;
        const f1 = (k + 1) / effectiveSteps;
        const iA = at(rIn(t0) + f0 * (rOut(t0) - rIn(t0)), t0);
        const oA = at(rIn(t0) + f1 * (rOut(t0) - rIn(t0)), t0);
        const iB = at(rIn(t1) + f0 * (rOut(t1) - rIn(t1)), t1);
        const oB = at(rIn(t1) + f1 * (rOut(t1) - rIn(t1)), t1);
        pushTriUp(iA, oA, iB, y, color);
        pushTriUp(iB, oA, oB, y, color);
      }
    }
  };
  // Carriageway: the bite the return takes out of the square corner, from the
  // arc in to where the two kerb lines would have met.
  band(
    () => R,
    (t) => boundary(t),
    ROAD_Y_OFFSET,
    plateColor,
  );
  // The edge line round the return. It marks where the running surface ends,
  // and at a corner the running surface ends along the kerb return, so this is
  // the same line the arms carry rather than a decoration on top of it.
  if (edgeLineInset !== null && edgeLineInset.x > 0 && edgeLineInset.z > 0) {
    if (R > 0) {
      const insetAt = (t: number): number =>
        edgeLineInset.x + (edgeLineInset.z - edgeLineInset.x) * easeInOut(t / (Math.PI / 2));
      band(
        (t) => R + insetAt(t) - PAINT_HALF_WIDTH_M,
        (t) => R + insetAt(t) + PAINT_HALF_WIDTH_M,
        MARK_Y_OFFSET,
        MARKING_COLOR,
      );
      if (laneFill !== null) {
        const sweep = Math.PI / 2;
        const widthAt = (t: number): number =>
          Math.min(laneFill.x + (laneFill.z - laneFill.x) * easeInOut(t / sweep), insetAt(t));
        const within = (v: number, range: [number, number] | null): boolean =>
          range !== null && Math.abs(v) >= range[0] && Math.abs(v) <= range[1];
        for (let i = 0; i < 2 * JUNCTION_CORNER_SEGMENTS; i++) {
          const t0 = (i / (2 * JUNCTION_CORNER_SEGMENTS)) * sweep;
          const t1 = ((i + 1) / (2 * JUNCTION_CORNER_SEGMENTS)) * sweep;
          const w0 = widthAt(t0);
          const w1 = widthAt(t1);
          if (w0 <= 1e-6 && w1 <= 1e-6) continue;
          const mid = at(R + (w0 + w1) / 4, (t0 + t1) / 2);
          if (within(mid[0], laneFill.skipX) || within(mid[1], laneFill.skipZ)) continue;
          const iA = at(R, t0);
          const oA = at(R + w0, t0);
          const iB = at(R, t1);
          const oB = at(R + w1, t1);
          pushTriUp(iA, oA, iB, LANE_TINT_Y_OFFSET, laneFill.color);
          pushTriUp(iB, oA, oB, LANE_TINT_Y_OFFSET, laneFill.color);
        }
      }
    }
    // The arc only spans the turn. Between where it leaves the kerb line and
    // the tile edge the arm runs straight, and the junction tile paints no
    // straight markings of its own — so without this the line stops short of
    // the boundary and starts again on the next tile, which reads as the edge
    // line being cut at every junction. The kerb below has the same problem
    // and the same answer; the only gap in an edge line is a crossing.
    const stub = (beside: 'z' | 'x'): void => {
      const acrossSign = beside === 'z' ? signX : signZ;
      const alongSign = beside === 'z' ? signZ : signX;
      const acrossAt = beside === 'z' ? halfX - edgeLineInset.x : halfZ - edgeLineInset.z;
      const alongAnchor = beside === 'z' ? anchorZ : anchorX;
      const alongEdge = beside === 'z' ? edgeZ : edgeX;
      if (acrossAt <= 0 || alongEdge - alongAnchor <= 1e-6) return;
      const near = acrossSign * (acrossAt - PAINT_HALF_WIDTH_M);
      const far = acrossSign * (acrossAt + PAINT_HALF_WIDTH_M);
      const from = alongSign * alongAnchor;
      const to = alongSign * alongEdge;
      const [xLo, xHi] = beside === 'z' ? [near, far] : [from, to];
      const [zLo, zHi] = beside === 'z' ? [from, to] : [near, far];
      pushLocalRect(
        positions,
        colors,
        centerX,
        centerZ,
        Math.min(xLo, xHi),
        Math.max(xLo, xHi),
        Math.min(zLo, zHi),
        Math.max(zLo, zHi),
        MARK_Y_OFFSET,
        MARKING_COLOR,
        hAt,
      );
    };
    stub('z');
    stub('x');
  }
  if (!hasCurbs) return;
  const sidewalk = Math.min(SIDEWALK_WIDTH_M, depthX, depthZ);
  // Footway round the arc, on its outer side, at the width it has everywhere
  // else. It stops at the arc's centre if the return is tighter than the
  // footway is wide; the straight lengths below carry it the rest of the way.
  band(
    () => Math.max(0, R - sidewalk),
    () => R,
    CURB_Y_OFFSET,
    SIDEWALK_COLOR,
  );
  // The straight kerb either side of the arc: from where the arc leaves the
  // kerb line out to the tile edge, so the footway meets its opposite number
  // on the next tile flush instead of stopping where the curve does. Either is
  // zero-length when the return fills that side of the corner.
  //
  // `beside` names the axis the arm RUNS along, so the strip lies across it:
  // the arm running in z is kerbed at |x| = halfX and vice versa.
  const straight = (beside: 'z' | 'x'): void => {
    const acrossSign = beside === 'z' ? signX : signZ;
    const alongSign = beside === 'z' ? signZ : signX;
    const acrossHalf = beside === 'z' ? halfX : halfZ;
    const alongAnchor = beside === 'z' ? anchorZ : anchorX;
    const alongEdge = beside === 'z' ? edgeZ : edgeX;
    if (alongEdge - alongAnchor <= 1e-6) return;
    const near = acrossSign * acrossHalf;
    const far = acrossSign * (acrossHalf + sidewalk);
    const from = alongSign * alongAnchor;
    const to = alongSign * alongEdge;
    const [xLo, xHi] = beside === 'z' ? [near, far] : [from, to];
    const [zLo, zHi] = beside === 'z' ? [from, to] : [near, far];
    pushLocalRect(
      positions,
      colors,
      centerX,
      centerZ,
      Math.min(xLo, xHi),
      Math.max(xLo, xHi),
      Math.min(zLo, zHi),
      Math.max(zLo, zHi),
      CURB_Y_OFFSET,
      SIDEWALK_COLOR,
      hAt,
    );
  };
  straight('z');
  straight('x');
}

/** True for tiers whose ONLY straight-run marking is a single dashed centerline (emitAxisMarkings' `dashed(0)` case). */
export function isPlainCenterlineTier(tier: RoadTier): boolean {
  return tier === RoadTier.TwoLane || tier === RoadTier.OneWay;
}

/**
 * Straight (non-corner, non-junction) avenue run eligible for the
 * median: mask popcount in [1, 2] AND collinear. A "straight avenue run"
 * requires at least one real road
 * connection (popcount >= 1), not a fully disconnected popcount-0 tile,
 * since a median down the middle of a road segment with no neighbors on
 * either side isn't really a "run" at all. (Collinearity alone already
 * implies popcount <= 2 for a 4-bit neighbor mask; both are checked to
 * stay robust to any future mask shape.)
 */
export function isAvenueMedianEligible(tier: RoadTier, mask: number): boolean {
  return tier === RoadTier.Avenue && isStraightRunMask(mask);
}

/**
 * Deterministic per-tile hash used ONLY to decide which median tiles carry a
 * tree (~every 2nd tile, from tile hash) — a pure
 * 32-bit avalanche mix of the tile's own coordinates, never Math.random.
 * Lands close to 50% true across a run of tiles (see determinism test).
 */
export function hasMedianTree(x: number, z: number): boolean {
  let h = (Math.imul(x | 0, 374761393) + Math.imul(z | 0, 668265263) + 0x9e3779b9) >>> 0;
  h = Math.imul(h ^ (h >>> 15), 0x85ebca6b) >>> 0;
  h = Math.imul(h ^ (h >>> 13), 0xc2b2ae35) >>> 0;
  h = (h ^ (h >>> 16)) >>> 0;
  return (h & 1) === 0;
}

/**
 * Whether a median tile carries a tree: it is a straight avenue run the hash
 * picks, and the road runs on both ways. The end of a road is a cap, not a
 * run: a tree there stands on the cap's turning bulb.
 */
export function medianTreeStands(tier: RoadTier, mask: number, x: number, z: number): boolean {
  const arms =
    (mask & NORTH ? 1 : 0) + (mask & EAST ? 1 : 0) + (mask & SOUTH ? 1 : 0) + (mask & WEST ? 1 : 0);
  return isAvenueMedianEligible(tier, mask) && arms >= 2 && hasMedianTree(x, z);
}

/**
 * The narrowest planting strip a street tree gets in a median: 6 ft (1.8 m),
 * the planting-strip minimum the roadside design guide asks for a tree.
 */
export const MEDIAN_TREE_MIN_STRIP_M = 1.8;

/**
 * Whether a tile's median can carry a tree: it sits at grade (a deck, a ramp
 * or a bridge carries none) and, where the tile's profile is known, its
 * median is at least the planting strip wide. A profile with no median
 * carries none; a tile with no profile on record is not second-guessed.
 */
export function medianPlantable(profile: RoadProfile | null, elevation: number): boolean {
  if (elevation > 0) return false;
  if (!profile) return true;
  const median = profile.pieces.find((p) => p.kind === 'median');
  return median !== undefined && median.width >= MEDIAN_TREE_MIN_STRIP_M;
}

function pushCenterBand(
  positions: number[],
  colors: number[],
  centerX: number,
  centerZ: number,
  vertical: boolean,
  crossLo: number,
  crossHi: number,
  along: { lo: number; hi: number },
  yOffset: number,
  color: readonly [number, number, number],
  hAt: (x: number, z: number) => number,
): void {
  if (vertical)
    pushLocalRect(
      positions,
      colors,
      centerX,
      centerZ,
      crossLo,
      crossHi,
      along.lo,
      along.hi,
      yOffset,
      color,
      hAt,
    );
  else
    pushLocalRect(
      positions,
      colors,
      centerX,
      centerZ,
      along.lo,
      along.hi,
      crossLo,
      crossHi,
      yOffset,
      color,
      hAt,
    );
}

function emitAvenueMedian(
  positions: number[],
  colors: number[],
  centerX: number,
  centerZ: number,
  vertical: boolean,
  along: { lo: number; hi: number },
  hAt: (x: number, z: number) => number,
  /**
   * Half the median's own width, from the cross-section. A road spends its
   * tile on lanes, median and footways together, so a median drawn to a fixed
   * width is drawn over whichever of them the section actually gave the space
   * to. The concrete edge is trimmed to fit a narrow one.
   */
  halfWidth: number = MEDIAN_HALF_WIDTH_M,
  /**
   * Where the median sits across the road. Zero on a road divided down its own
   * middle; on one half of a corridor the median share is at that half's inner
   * edge, and drawing it at the tile centre puts it in the running lanes.
   */
  offset = 0,
  /**
   * How each end finishes. `along` is tip to tip, so a nosed end spends the
   * median's own half-width of it on the half-circle. An end that meets a
   * median of another width tapers to the narrower of the two over half a tile.
   */
  ends: { lo: MedianEnd; hi: MedianEnd } = SQUARE_ENDS,
  /**
   * Where the island's two edges stand at the two ends of `along`, when they
   * are not where `halfWidth` and `offset` put them. Both edges run straight
   * from one end's value to the other's, which is how an island follows a bay
   * that opens along it and meets the next tile's island at the seam.
   */
  bend?: { lo: IslandSpan; hi: IslandSpan },
): void {
  const m = halfWidth;
  const first = along.lo + (ends.lo.nose ? m : 0);
  const last = along.hi - (ends.hi.nose ? m : 0);
  if (last - first < 1e-6) return;
  const stations = stationsAlong(first, last);
  const taper = (a: number): number => {
    let half = m;
    for (const [end, dist] of [
      [ends.lo, a - along.lo],
      [ends.hi, along.hi - a],
    ] as const) {
      if (end.nose || end.seamHalf === undefined || end.seamHalf >= m) continue;
      const share = Math.max(0, 1 - dist / TILE_HALF);
      half = Math.min(half, m - (m - end.seamHalf) * share);
    }
    return half;
  };
  // The island's edges at a distance along the run, as a centre and a half.
  const edgesAt = (a: number): { centre: number; half: number } => {
    if (!bend || along.hi - along.lo < 1e-9) return { centre: offset, half: taper(a) };
    const t = (a - along.lo) / (along.hi - along.lo);
    const low = bend.lo.low + (bend.hi.low - bend.lo.low) * t;
    const high = bend.lo.high + (bend.hi.high - bend.lo.high) * t;
    return { centre: (low + high) / 2, half: (high - low) / 2 };
  };
  const path: IslandPath = {
    count: stations.length,
    at: (k, across): Pt => {
      const centre = edgesAt(stations[k]!).centre + across;
      return vertical ? [centre, stations[k]!] : [stations[k]!, centre];
    },
    half: (k) => edgesAt(stations[k]!).half,
  };
  emitIsland(
    path,
    { noseStart: ends.lo.nose, noseEnd: ends.hi.nose, noseColor: YELLOW_MARKING_COLOR },
    (a, b, c, color) =>
      pushGroundTri(positions, colors, centerX, centerZ, a, b, c, MEDIAN_Y_OFFSET, color, hAt),
  );
}

/** How one end of a median finishes: a rounded nose, or on into a median of `seamHalf`. */
interface MedianEnd {
  nose: boolean;
  seamHalf?: number;
}
const SQUARE_ENDS: { lo: MedianEnd; hi: MedianEnd } = { lo: { nose: false }, hi: { nose: false } };

// --- Mini roundabout ---------------------------------------------------------
// One tile is 20 m, which by inscribed-circle diameter is a MINI roundabout —
// the real range is 13 to 25 m. A mini's central island is small and ringed by
// a paved APRON that a long vehicle tracks over rather than a kerb it would
// ground out on, which is exactly the shape that fits a tile. A bigger
// roundabout would take a 2x2 block, and none is built.

/** Radius of the raised island at the centre of a mini roundabout. */
const ROUNDABOUT_ISLAND_RADIUS_M = 2.1;
/** The painted apron round it, which a long vehicle may track over. */
const ROUNDABOUT_APRON_WIDTH_M = 1;
/** Segments round the circle — enough that a 3 m island reads as round. */
const ROUNDABOUT_SEGMENTS = 24;
/** How far in from the tile edge the yield line stands. */
const ROUNDABOUT_YIELD_SETBACK_M = 0.5;
/** A yield triangle's base. MUTCD 3B.19: 12 to 24 inches, height 1.5x the base. */
const YIELD_TRIANGLE_BASE_M = 0.5;
const YIELD_TRIANGLE_HEIGHT_M = 0.75;
/** The gap between them: 3 to 12 inches. */
const YIELD_TRIANGLE_GAP_M = 0.2;

/**
 * The central island of a mini roundabout: a planted centre inside a kerb
 * ring, the same two materials an avenue's median is built from, surrounded by
 * the painted apron.
 */
function emitRoundaboutIsland(
  positions: number[],
  colors: number[],
  centerX: number,
  centerZ: number,
  hAt: (x: number, z: number) => number,
): void {
  const r = ROUNDABOUT_ISLAND_RADIUS_M;
  // The apron reads as carriageway a driver may use, so it is paint, not kerb.
  pushRing(
    positions,
    colors,
    centerX,
    centerZ,
    0,
    0,
    r,
    r + ROUNDABOUT_APRON_WIDTH_M,
    ROUNDABOUT_SEGMENTS,
    MARK_Y_OFFSET,
    MARKING_COLOR,
    hAt,
  );
  pushRing(
    positions,
    colors,
    centerX,
    centerZ,
    0,
    0,
    r - MEDIAN_CONCRETE_EDGE_M,
    r,
    ROUNDABOUT_SEGMENTS,
    MEDIAN_Y_OFFSET,
    MEDIAN_CONCRETE_COLOR,
    hAt,
  );
  const inner = r - MEDIAN_CONCRETE_EDGE_M;
  const rim: [number, number][] = [];
  for (let i = 0; i <= ROUNDABOUT_SEGMENTS; i++) {
    const a = (i / ROUNDABOUT_SEGMENTS) * Math.PI * 2;
    rim.push([inner * Math.cos(a), inner * Math.sin(a)]);
  }
  pushFan(
    positions,
    colors,
    centerX,
    centerZ,
    [0, 0],
    rim,
    MEDIAN_Y_OFFSET,
    MEDIAN_GRASS_COLOR,
    hAt,
  );
}

/**
 * A yield line across one approach: a row of solid white triangles pointing at
 * the driver arriving on it (MUTCD 3B.19 ¶10). `baseAt` and `apexAt` are the
 * signed offsets along the approach axis of the row's base and its points, so
 * the apexes face outward, toward the tile edge the traffic comes from.
 */
function emitYieldLine(
  positions: number[],
  colors: number[],
  centerX: number,
  centerZ: number,
  vertical: boolean,
  baseAt: number,
  apexAt: number,
  coreHalf: number,
  hAt: (x: number, z: number) => number,
): void {
  const pitch = YIELD_TRIANGLE_BASE_M + YIELD_TRIANGLE_GAP_M;
  const count = Math.max(1, Math.floor((2 * coreHalf) / pitch));
  const used = count * pitch - YIELD_TRIANGLE_GAP_M;
  // Across the carriageway, laid symmetrically about its centreline.
  const at = (across: number, along: number): [number, number] =>
    vertical ? [across, along] : [along, across];
  for (let i = 0; i < count; i++) {
    const left = -used / 2 + i * pitch;
    const right = left + YIELD_TRIANGLE_BASE_M;
    pushGroundTri(
      positions,
      colors,
      centerX,
      centerZ,
      at(left, baseAt),
      at(right, baseAt),
      at((left + right) / 2, apexAt),
      MARK_Y_OFFSET,
      MARKING_COLOR,
      hAt,
    );
  }
}

// --- Compact roundabout --------------------------------------------------------
// A 2×2 block's ring, a quarter drawn by each of its four tiles, all centred on
// the corner they share. Its sizes are the ones the route round it is worked
// out from, in src/shared/roundabout.ts.

/** Segments round a quarter of the ring. */
const RING_QUARTER_SEGMENTS = 16;
/** How far outside the ring's edge its yield line's triangles begin. */
const RING_YIELD_SETBACK_M = 0.2;
/** How far back from the ring's outer edge a crosswalk begins: 20 ft. */
const RING_CROSSWALK_SETBACK_M = 6.1;
/** How far back from the ring a splitter island reaches: 50 ft. */
const RING_SPLITTER_LENGTH_M = 15;
/** How far inside the ring's outer edge its white edge line is centred. */
const RING_EDGE_LINE_INSET_M = 0.3;
/** The truck apron's coloured concrete, which tells a driver it is not the carriageway. */
const RING_APRON_COLOR: readonly [number, number, number] = [0.66, 0.6, 0.52];
/**
 * The curve a kerb leaving the ring takes, where the tile has room for it:
 * FHWA's least exit radius, 15 m (50 ft).
 */
const RING_EXIT_RADIUS_M = 15;
/**
 * The kerb on a road's side toward the ring's centre meets the ring almost
 * square, half a tile off it, and has room only for a kerb return.
 */
const RING_ENTRY_KERB_RADIUS_M = 3;
/**
 * A centred ring's road meets it with no offset and 12 m of leg, room for the low
 * end of the entry radius FHWA asks: 10 m.
 */
const RING_CENTRED_ENTRY_RADIUS_M = 10;
/** Below this a kerb meets the ring at a corner rather than a curve. */
const RING_KERB_FILLET_MIN_M = 0.5;
/** The kerb return turning the corner between two roads into one corner tile. */
const RING_CORNER_RETURN_M = 3;
/** Segments round that return. */
const CORNER_RETURN_SEGMENTS = 8;

/** The four sides of a tile: the mask bit, the step out, the side, and the way a road arriving on it is heading. */
const SIDE_STEPS = [
  [NORTH, 0, -1, RoadFlow.North, RoadFlow.South],
  [EAST, 1, 0, RoadFlow.East, RoadFlow.West],
  [SOUTH, 0, 1, RoadFlow.South, RoadFlow.North],
  [WEST, -1, 0, RoadFlow.West, RoadFlow.East],
] as const;

/** One road into a compact roundabout, as the corner tile it joins draws it. */
export interface RingLeg {
  /** The side of the corner tile it arrives on. */
  side: RoadFlow;
  /** Its carriageway's half-width, metres. */
  half: number;
  /** The width of its kerb strip, 0 where it has none. */
  kerb: number;
  /** Whether it carries footways, which a crosswalk is marked for. */
  footway: boolean;
  /**
   * Where across it, in world order from its centre line, the lanes coming
   * INTO the ring run, or null where none do.
   */
  entering: { from: number; to: number } | null;
  /** Whether any of its lanes carries traffic away from the ring. */
  leaving: boolean;
}

/** What a corner tile of a compact roundabout draws: its block, and the roads into it on its sides. */
export interface RingQuarter {
  /**
   * The block the ring is centred by: the corner its four tiles share. For a
   * centred roundabout, a block whose own centre is the drawing tile's, so the
   * ring stands on that tile.
   */
  block: RoundaboutBlock;
  legs: readonly RingLeg[];
  /**
   * Set for a centred roundabout, whose ring is drawn from its middle tile a
   * wedge at a time: the side the wedge faces, which is where its one road
   * (if any) comes in, straight down the tile's centre line from the block's
   * edge three tiles' reach out.
   */
  centred?: RoadFlow;
}

/**
 * One corner tile of a compact roundabout: its quarter of the ring — the
 * circulatory roadway, the truck apron, the planted island and the footway
 * round the outside — and each road coming into it on its sides, carried from
 * the tile's edge to the ring. A road running both ways flares by half a
 * splitter island each side over that stretch, the island between its two
 * directions, and gives way at the ring's edge across its entry.
 *
 * The ring carries no lane lines and no stop bar. It is edged in white,
 * broken across an entry and absent across an exit, and in yellow round the
 * apron. A road with footways has a crosswalk back along it, and the splitter
 * island, cut level there, runs on past it, so both reach beyond the tile.
 */
export function roundaboutQuarterVertices(
  x: number,
  z: number,
  quarter: RingQuarter,
  hAt: (x: number, z: number) => number,
  plateColor: readonly [number, number, number],
  kerbed: boolean,
): { positions: number[]; colors: number[] } {
  const positions: number[] = [];
  const colors: number[] = [];
  const centerX = (x + 0.5) * TILE_METERS;
  const centerZ = (z + 0.5) * TILE_METERS;
  // The ring's centre, from the tile's own.
  const rcx = (quarter.block.x + 1) * TILE_METERS - centerX;
  const rcz = (quarter.block.z + 1) * TILE_METERS - centerZ;
  const centredStep = quarter.centred !== undefined ? stepForFlow(quarter.centred) : null;
  const mid = centredStep ? Math.atan2(centredStep.dz, centredStep.dx) : Math.atan2(-rcz, -rcx);
  const a0 = mid - Math.PI / 4;
  const a1 = mid + Math.PI / 4;
  const outer = RING_OUTER_RADIUS_M;
  const roadway = outer - RING_ROADWAY_WIDTH_M;
  const island = roadway - RING_APRON_WIDTH_M;
  const onRing = (r: number, a: number): [number, number] => [
    rcx + r * Math.cos(a),
    rcz + r * Math.sin(a),
  ];
  // Taken the way round that keeps it beside the wedge's own angles, so a wedge that
  // straddles the half-turn (the one facing west) compares them on one side of it.
  const angleOf = (p: readonly [number, number]): number => {
    const a = Math.atan2(p[1] - rcz, p[0] - rcx);
    return mid + Math.atan2(Math.sin(a - mid), Math.cos(a - mid));
  };

  /** An annular band of the quarter, between two radii and two angles. */
  const band = (
    rIn: number,
    rOut: number,
    from: number,
    to: number,
    yOffset: number,
    color: readonly [number, number, number],
  ): void => {
    if (to - from <= 1e-6) return;
    const rings = Math.max(1, Math.ceil((rOut - rIn) / ROAD_QUAD_MAX_CELL_M));
    const segments = Math.max(1, Math.ceil((RING_QUARTER_SEGMENTS * (to - from)) / (Math.PI / 2)));
    for (let i = 0; i < rings; i++) {
      const r0 = rIn + ((rOut - rIn) * i) / rings;
      const r1 = rIn + ((rOut - rIn) * (i + 1)) / rings;
      for (let k = 0; k < segments; k++) {
        const t0 = from + ((to - from) * k) / segments;
        const t1 = from + ((to - from) * (k + 1)) / segments;
        if (r0 > 1e-9) {
          pushGroundTri(
            positions,
            colors,
            centerX,
            centerZ,
            onRing(r0, t0),
            onRing(r1, t0),
            onRing(r0, t1),
            yOffset,
            color,
            hAt,
          );
        }
        pushGroundTri(
          positions,
          colors,
          centerX,
          centerZ,
          onRing(r0, t1),
          onRing(r1, t0),
          onRing(r1, t1),
          yOffset,
          color,
          hAt,
        );
      }
    }
  };

  // Inside out: the planted island, its kerb, the apron, the roadway.
  band(0, island - MEDIAN_CONCRETE_EDGE_M, a0, a1, MEDIAN_Y_OFFSET, MEDIAN_GRASS_COLOR);
  band(island - MEDIAN_CONCRETE_EDGE_M, island, a0, a1, MEDIAN_Y_OFFSET, MEDIAN_CONCRETE_COLOR);
  band(island, roadway, a0, a1, CURB_Y_OFFSET, RING_APRON_COLOR);
  band(roadway, outer, a0, a1, ROAD_Y_OFFSET, plateColor);

  // Where a road enters the drawing: a tile's edge for a corner of a compact ring, the block's
  // edge (one and a half tiles from the middle) for a centred one.
  const edge = centredStep ? 3 * TILE_HALF : TILE_HALF;
  /** A road into the ring, laid out along its own line: `s` out from the tile's centre, `t` across. */
  const frameOf = (leg: RingLeg) => {
    const { dx, dz } = stepForFlow(leg.side);
    const across = dx === 0 ? { x: 1, z: 0 } : { x: 0, z: 1 };
    // The ring's centre along the road and across it.
    const centreAlong = rcx * dx + rcz * dz;
    const centreAcross = rcx * across.x + rcz * across.z;
    const point = (s: number, t: number): [number, number] => [
      dx * s + across.x * t,
      dz * s + across.z * t,
    ];
    /** How far out along the road a line `t` across it meets a circle of radius `r` round the ring. */
    const meets = (t: number, r: number): number =>
      centreAlong + Math.sqrt(Math.max(0, r * r - (t - centreAcross) ** 2));
    const twoWay = leg.entering !== null && leg.leaving;
    const flare = twoWay ? SPLITTER_WIDTH_M / 2 : 0;
    const flareFrom = meets(0, outer);
    const widthAt = (s: number): number =>
      leg.half + flare * Math.min(1, Math.max(0, (edge - s) / Math.max(1e-6, edge - flareFrom)));
    /** Where the kerb on side `sign`, `beyond` outside it, meets a circle of radius `r`. */
    const kerbMeets = (sign: 1 | -1, beyond: number, r: number): number => {
      let s = meets(sign * (leg.half + flare + beyond), r);
      for (let i = 0; i < 4; i++) s = meets(sign * (widthAt(s) + beyond), r);
      return s;
    };
    return {
      leg,
      dx,
      dz,
      across,
      centreAlong,
      centreAcross,
      point,
      meets,
      twoWay,
      flare,
      flareFrom,
      widthAt,
      kerbMeets,
    };
  };
  const frames = quarter.legs.map(frameOf);
  type Frame = (typeof frames)[number];
  // Two roads into one corner tile meet each other before the ring does, the
  // way two roads meet at a junction's corner: the kerbs facing each other stop
  // where they meet, and the ground between that corner and the ring is road.
  const facingSign = (own: Frame, other: Frame): 1 | -1 =>
    other.dx * own.across.x + other.dz * own.across.z > 0 ? 1 : -1;
  /** Where, out along `own`, its kerb facing `other` meets `other`'s. */
  const cornerAlong = (own: Frame, other: Frame): number => {
    let s = other.leg.half + other.flare;
    for (let i = 0; i < 4; i++) s = other.widthAt(own.widthAt(s));
    return s;
  };

  type Point = [number, number];
  /** Triangles between two polylines of as many points each, `a[i]` across from `b[i]`. */
  const strip = (
    a: readonly Point[],
    b: readonly Point[],
    yOffset: number,
    color: readonly [number, number, number],
  ): void => {
    for (let i = 0; i + 1 < a.length && i + 1 < b.length; i++) {
      pushGroundTri(
        positions,
        colors,
        centerX,
        centerZ,
        a[i]!,
        b[i]!,
        a[i + 1]!,
        yOffset,
        color,
        hAt,
      );
      pushGroundTri(
        positions,
        colors,
        centerX,
        centerZ,
        a[i + 1]!,
        b[i]!,
        b[i + 1]!,
        yOffset,
        color,
        hAt,
      );
    }
  };
  /** A polyline laid out again as `count` + 1 points evenly along its length. */
  const resample = (line: readonly Point[], count: number): Point[] => {
    const lengths = [0];
    for (let i = 1; i < line.length; i++) {
      const [ax, az] = line[i - 1]!;
      const [bx, bz] = line[i]!;
      lengths.push(lengths[i - 1]! + Math.hypot(bx - ax, bz - az));
    }
    const total = lengths[lengths.length - 1]!;
    const out: Point[] = [];
    let j = 1;
    for (let k = 0; k <= count; k++) {
      const at = (total * k) / count;
      while (j < line.length - 1 && lengths[j]! < at) j++;
      const span = lengths[j]! - lengths[j - 1]!;
      const u = span > 1e-9 ? (at - lengths[j - 1]!) / span : 0;
      const [ax, az] = line[j - 1]!;
      const [bx, bz] = line[j]!;
      out.push([ax + (bx - ax) * u, az + (bz - az) * u]);
    }
    return out;
  };
  /** Points along a line of the road from the tile's edge in to `to`, `t` across it at each. */
  const along = (f: Frame, to: number, t: (s: number) => number): Point[] => {
    const steps = Math.max(1, Math.ceil(Math.abs(edge - to) / ROAD_QUAD_MAX_CELL_M));
    return Array.from({ length: steps + 1 }, (_, k) => {
      const s = edge + ((to - edge) * k) / steps;
      return f.point(s, t(s));
    });
  };
  /** Points round the ring's edge from one angle to another, the short way. */
  const roundRing = (r: number, from: number, to: number): Point[] => {
    const turn = Math.atan2(Math.sin(to - from), Math.cos(to - from));
    const steps = Math.max(1, Math.ceil((RING_QUARTER_SEGMENTS * Math.abs(turn)) / (Math.PI / 2)));
    return Array.from({ length: steps + 1 }, (_, k) => onRing(r, from + (turn * k) / steps));
  };

  /**
   * The curve a kerb takes into the ring on side `sign` of a road: an arc
   * tangent to the kerb and to the ring's edge, as large as the tile holds up
   * to `largest`, beginning where the road is already at its full width.
   */
  const filletOf = (f: Frame, sign: 1 | -1, largest: number) => {
    const ringCentre: Point = [rcx, rcz];
    for (let r = largest; r >= RING_KERB_FILLET_MIN_M; r -= 0.5) {
      let width = f.leg.half + f.flare;
      let at = edge;
      let valid = true;
      for (let i = 0; i < 4; i++) {
        const reach = (outer + r) ** 2 - (sign * (width + r) - f.centreAcross) ** 2;
        if (reach <= 0) {
          valid = false;
          break;
        }
        at = f.centreAlong + Math.sqrt(reach);
        width = f.widthAt(at);
      }
      if (!valid || at > edge) continue;
      const centre = f.point(at, sign * (width + r));
      const away = Math.hypot(centre[0] - rcx, centre[1] - rcz);
      const meet: Point = [
        ringCentre[0] + ((centre[0] - rcx) * outer) / away,
        ringCentre[1] + ((centre[1] - rcz) * outer) / away,
      ];
      if (Math.abs(meet[0]) > edge + 1e-6 || Math.abs(meet[1]) > edge + 1e-6) continue;
      const start = f.point(at, sign * width);
      const from = Math.atan2(start[1] - centre[1], start[0] - centre[0]);
      const to = Math.atan2(meet[1] - centre[1], meet[0] - centre[0]);
      const turn = Math.atan2(Math.sin(to - from), Math.cos(to - from));
      return { along: at, centre, radius: r, from, turn, meet };
    }
    return null;
  };

  // Where each road crosses the footway round the ring, which is left open.
  const gaps: Array<[number, number]> = [];
  for (const f of frames) {
    const { leg, point, widthAt, kerbMeets, flareFrom } = f;
    const other = frames.find((o) => o !== f);
    const facing = other ? facingSign(f, other) : null;
    const centreOnRing = point(flareFrom, 0);
    const centreLine = along(f, flareFrom, () => 0);
    const ends: number[] = [];

    for (const sign of [1, -1] as const) {
      if (sign === facing) {
        // The kerb facing the other road stops where the two meet, and its
        // footway runs on to the kerb return that turns that corner.
        const cut = cornerAlong(f, other!);
        const kerb = resample(
          along(f, cut, (s) => sign * widthAt(s)),
          centreLine.length - 1,
        );
        strip(centreLine, kerb, ROAD_Y_OFFSET, plateColor);
        if (kerbed && leg.kerb > 0) {
          const returned = cut + RING_CORNER_RETURN_M;
          strip(
            along(f, returned, (s) => sign * widthAt(s)),
            along(f, returned, (s) => sign * (widthAt(s) + leg.kerb)),
            CURB_Y_OFFSET,
            SIDEWALK_COLOR,
          );
        }
        ends.push(angleOf(centreOnRing));
        continue;
      }
      // The other kerbs curve into the ring: the one away from the ring's
      // centre wide, as an exit is, and the one toward it as tight as the
      // offset leaves room for.
      // A centred ring's road is square to it, so there is no side toward the centre: the kerb
      // on the side traffic enters by takes the entry return, the other the exit's.
      const enteringSide = leg.entering ? Math.sign(leg.entering.from + leg.entering.to) : 0;
      const centredEntry = !leg.entering ? false : !leg.leaving || enteringSide === sign;
      const awayFromCentre = centredStep ? !centredEntry : sign * f.centreAcross < 0;
      const fillet = filletOf(
        f,
        sign,
        awayFromCentre
          ? RING_EXIT_RADIUS_M
          : centredStep
            ? RING_CENTRED_ENTRY_RADIUS_M
            : RING_ENTRY_KERB_RADIUS_M,
      );
      const arc = (radius: number): Point[] => {
        if (!fillet) return [];
        const steps = Math.max(2, Math.ceil(Math.abs(fillet.turn) * 8));
        return Array.from({ length: steps }, (_, k) => {
          const a = fillet.from + (fillet.turn * (k + 1)) / steps;
          return [
            fillet.centre[0] + radius * Math.cos(a),
            fillet.centre[1] + radius * Math.sin(a),
          ] as Point;
        });
      };
      const kerbEnd = fillet ? fillet.along : kerbMeets(sign, 0, outer);
      const kerb = [...along(f, kerbEnd, (s) => sign * widthAt(s)), ...arc(fillet?.radius ?? 0)];
      const meet = fillet ? fillet.meet : kerb[kerb.length - 1]!;
      const inner = resample(
        [...centreLine, ...roundRing(outer, angleOf(centreOnRing), angleOf(meet)).slice(1)],
        kerb.length - 1,
      );
      strip(inner, kerb, ROAD_Y_OFFSET, plateColor);
      if (kerbed && leg.kerb > 0) {
        // Its footway follows it round, into the one round the ring.
        const back = [
          ...along(f, kerbEnd, (s) => sign * (widthAt(s) + leg.kerb)),
          ...arc(Math.max(0, (fillet?.radius ?? 0) - leg.kerb)),
        ];
        strip(kerb, back, CURB_Y_OFFSET, SIDEWALK_COLOR);
      }
      ends.push(angleOf(meet));
    }
    gaps.push([Math.min(...ends), Math.max(...ends)]);
  }

  const [first, second] = frames;
  if (first && second) {
    // The road between the two corners' kerbs and the ring.
    const corner = first.point(
      cornerAlong(first, second),
      facingSign(first, second) * first.widthAt(cornerAlong(first, second)),
    );
    const from = angleOf(first.point(first.flareFrom, 0));
    const to = angleOf(second.point(second.flareFrom, 0));
    pushFan(
      positions,
      colors,
      centerX,
      centerZ,
      corner,
      roundRing(outer, from, to),
      ROAD_Y_OFFSET,
      plateColor,
      hAt,
    );
    gaps.push([Math.min(from, to), Math.max(from, to)]);

    // The corner the two kerbs make is turned as a junction's is: a kerb
    // return, the road filling the corner inside it and the footway following
    // it round outside. It leaves each kerb where the kerb really is, flared
    // or not, and bends through the corner between them.
    const returnFrom = (f: Frame, o: Frame): Point => {
      const s = cornerAlong(f, o) + RING_CORNER_RETURN_M;
      return f.point(s, facingSign(f, o) * f.widthAt(s));
    };
    const startA = returnFrom(first, second);
    const startB = returnFrom(second, first);
    const curve: Point[] = [];
    const normals: Point[] = [];
    for (let k = 0; k <= CORNER_RETURN_SEGMENTS; k++) {
      const u = k / CORNER_RETURN_SEGMENTS;
      const w0 = (1 - u) * (1 - u);
      const w1 = 2 * u * (1 - u);
      const w2 = u * u;
      curve.push([
        w0 * startA[0] + w1 * corner[0] + w2 * startB[0],
        w0 * startA[1] + w1 * corner[1] + w2 * startB[1],
      ]);
      const tx = 2 * (1 - u) * (corner[0] - startA[0]) + 2 * u * (startB[0] - corner[0]);
      const tz = 2 * (1 - u) * (corner[1] - startA[1]) + 2 * u * (startB[1] - corner[1]);
      const len = Math.hypot(tx, tz) || 1;
      normals.push([-tz / len, tx / len]);
    }
    pushFan(positions, colors, centerX, centerZ, corner, curve, ROAD_Y_OFFSET, plateColor, hAt);
    const kerb = Math.min(first.leg.kerb, second.leg.kerb);
    if (kerbed && kerb > 0) {
      // The footway lies on the side of the curve away from the corner.
      const middle = curve[CORNER_RETURN_SEGMENTS / 2]!;
      const n = normals[CORNER_RETURN_SEGMENTS / 2]!;
      const away = n[0] * (middle[0] - corner[0]) + n[1] * (middle[1] - corner[1]) > 0 ? 1 : -1;
      const back = curve.map((p, k): Point => [
        p[0] + away * kerb * normals[k]![0],
        p[1] + away * kerb * normals[k]![1],
      ]);
      strip(curve, back, CURB_Y_OFFSET, SIDEWALK_COLOR);
    }
  }

  /** The arcs of the ring's edge a lane enters across, and those a splitter island meets. */
  const entryArcs: Array<[number, number]> = [];
  const splitterBases: Array<[number, number]> = [];
  for (const f of frames) {
    const { leg, point, meets, twoWay, flare, flareFrom } = f;
    const crossNear = flareFrom + RING_CROSSWALK_SETBACK_M;
    const layout = junctionArmLayout(0, leg.kerb);
    const crossFar = crossNear + (layout.crosswalkFar - layout.crosswalkNear);
    if (twoWay) {
      // The splitter island between the entry and exit lanes: kerbed and raised
      // like a median, from the ring back to the crosswalk, cut through level
      // for people crossing, and on past it to a yellow nose.
      const island = (from: number, to: number, nosed: boolean, atRing: boolean): void => {
        const first = from;
        const last = to - (nosed ? flare : 0);
        if (last - first < 1e-6) return;
        const stations = stationsAlong(first, last);
        const path: IslandPath = {
          count: stations.length,
          at: (k, across): Pt =>
            point(atRing && k === 0 ? meets(across, outer) : stations[k]!, across),
          half: () => flare,
        };
        emitIsland(
          path,
          { noseStart: false, noseEnd: nosed, noseColor: YELLOW_MARKING_COLOR },
          (a, b, c, color) =>
            pushGroundTri(
              positions,
              colors,
              centerX,
              centerZ,
              a,
              b,
              c,
              MEDIAN_Y_OFFSET,
              color,
              hAt,
            ),
        );
      };
      const end = flareFrom + RING_SPLITTER_LENGTH_M;
      if (leg.footway) {
        island(flareFrom, crossNear, false, true);
        island(crossFar, end, true, false);
      } else {
        island(flareFrom, end, true, true);
      }
      const bases = ([1, -1] as const).map((s) =>
        angleOf(point(meets(s * flare, outer), s * flare)),
      );
      splitterBases.push([Math.min(...bases), Math.max(...bases)]);
    }

    if (leg.footway) {
      // The crosswalk: bars across the whole carriageway, entry and exit lanes
      // together, back from the ring so a walker crosses where a driver has
      // room to stop for them.
      for (const across of crosswalkBarCentres(-leg.half, leg.half)) {
        const a = point(crossNear, across - CROSSWALK_BAR_WIDTH_M / 2);
        const b = point(crossFar, across + CROSSWALK_BAR_WIDTH_M / 2);
        pushLocalRect(
          positions,
          colors,
          centerX,
          centerZ,
          Math.min(a[0], b[0]),
          Math.max(a[0], b[0]),
          Math.min(a[1], b[1]),
          Math.max(a[1], b[1]),
          MARK_Y_OFFSET,
          MARKING_COLOR,
          hAt,
        );
      }
    }

    if (leg.entering) {
      // The yield line: white triangles along the ring's edge across the
      // lanes coming in, pointing out at the drivers arriving.
      const { from, to } = leg.entering;
      const shift = twoWay ? (from + to > 0 ? flare : -flare) : 0;
      const lo = from + shift;
      const hi = to + shift;
      const ends = [lo, hi].map((t) => angleOf(point(meets(t, outer), t)));
      const start = Math.min(...ends);
      const stop = Math.max(...ends);
      entryArcs.push([start, stop]);
      const inner = outer + RING_YIELD_SETBACK_M;
      const pitch = YIELD_TRIANGLE_BASE_M + YIELD_TRIANGLE_GAP_M;
      const count = Math.max(1, Math.floor(((stop - start) * inner) / pitch));
      const used = count * pitch - YIELD_TRIANGLE_GAP_M;
      const startAt = (start + stop) / 2 - used / (2 * inner);
      for (let i = 0; i < count; i++) {
        const left = startAt + (i * pitch) / inner;
        const right = left + YIELD_TRIANGLE_BASE_M / inner;
        pushGroundTri(
          positions,
          colors,
          centerX,
          centerZ,
          onRing(inner, left),
          onRing(inner, right),
          onRing(inner + YIELD_TRIANGLE_HEIGHT_M, (left + right) / 2),
          MARK_Y_OFFSET,
          MARKING_COLOR,
          hAt,
        );
      }
    }
  }

  // The ring's edge lines. White on the outer edge: solid wherever no road
  // opens onto the ring and beside each splitter island, a wide dotted line
  // across each lane entering, and none across an exit. Yellow round the inner
  // edge of the roadway, where the apron begins.
  const edgeCentre = outer - RING_EDGE_LINE_INSET_M;
  const solidEdge = (from: number, to: number, half: number): void =>
    band(edgeCentre - half, edgeCentre + half, from, to, MARK_Y_OFFSET, MARKING_COLOR);
  const open = [...gaps].sort((a, b) => a[0] - b[0]);
  let covered = a0;
  for (const [lo, hi] of open) {
    solidEdge(covered, Math.max(covered, lo), PAINT_HALF_WIDTH_M);
    covered = Math.max(covered, hi);
  }
  solidEdge(covered, a1, PAINT_HALF_WIDTH_M);
  for (const [lo, hi] of splitterBases) {
    solidEdge(Math.max(a0, lo), Math.min(a1, hi), PAINT_HALF_WIDTH_M);
  }
  const dashPitch = DOTTED_SEGMENT_M + DOTTED_GAP_M;
  for (const [lo, hi] of entryArcs) {
    const length = (hi - lo) * edgeCentre;
    const dashes = Math.max(1, Math.floor((length + DOTTED_GAP_M) / dashPitch));
    const used = dashes * DOTTED_SEGMENT_M + (dashes - 1) * DOTTED_GAP_M;
    const first = (lo + hi) / 2 - used / (2 * edgeCentre);
    for (let k = 0; k < dashes; k++) {
      const from = first + (k * dashPitch) / edgeCentre;
      solidEdge(from, from + DOTTED_SEGMENT_M / edgeCentre, 2 * PAINT_HALF_WIDTH_M);
    }
  }
  const innerCentre = roadway + MEDIAN_EDGE_LINE_INSET_M;
  band(
    innerCentre - PAINT_HALF_WIDTH_M,
    innerCentre + PAINT_HALF_WIDTH_M,
    a0,
    a1,
    MARK_Y_OFFSET,
    YELLOW_MARKING_COLOR,
  );

  if (kerbed) {
    // The footway round the ring, between the roads that cross it.
    let from = a0;
    for (const [lo, hi] of gaps.sort((a, b) => a[0] - b[0])) {
      band(outer, outer + FOOTWAY_WIDTH_M, from, Math.max(from, lo), CURB_Y_OFFSET, SIDEWALK_COLOR);
      from = Math.max(from, hi);
    }
    band(outer, outer + FOOTWAY_WIDTH_M, from, a1, CURB_Y_OFFSET, SIDEWALK_COLOR);
  }
  return { positions, colors };
}

function emitHighwayDivider(
  positions: number[],
  colors: number[],
  centerX: number,
  centerZ: number,
  vertical: boolean,
  along: { lo: number; hi: number },
  hAt: (x: number, z: number) => number,
): void {
  const b = HIGHWAY_BARRIER_HALF_WIDTH_M;
  pushCenterBand(
    positions,
    colors,
    centerX,
    centerZ,
    vertical,
    -b,
    b,
    along,
    HIGHWAY_BARRIER_Y_OFFSET,
    HIGHWAY_BARRIER_COLOR,
    hAt,
  );
}

/**
 * Pure per-tile geometry, vertex-colored, no textures: core asphalt plate +
 * connected-side extensions/corner-fills, sidewalk/
 * shoulder curbs on unconnected sides, lane markings (suppressed at
 * junctions in favor of stop-lines + crosswalks), an avenue median or
 * highway divider on straight runs, and per-arm junction markings on
 * intersections (popcount >= 3).
 */
/**
 * Per-side neighbor tiers (RoadTier.None when that side has no road neighbor).
 * Optional — omitted means "unknown / none", which reproduces the pre-neighbor
 * behavior exactly (every existing caller/test routes identically). Used only
 * for cross-tile seam treatment: a paved tile blends into an adjacent unpaved
 * (gravel) neighbor.
 */
export interface NeighborTiers {
  n: RoadTier;
  e: RoadTier;
  s: RoadTier;
  w: RoadTier;
  /**
   * The road one tile further on each way, where the neighbour joins onward to
   * it — None, or left out, where it does not. Only a tram crossing two tiles
   * long, over a road laid as two carriageways, needs to see that far.
   */
  beyond?: { n: RoadTier; e: RoadTier; s: RoadTier; w: RoadTier };
  /**
   * Whether each neighbour, and the road beyond it, is tram track: a street
   * whose cross-section carries a tram lane. Omitted, only the Tramway's tier
   * is, which is all a caller that cannot see profiles can tell.
   */
  track?: {
    n: boolean;
    e: boolean;
    s: boolean;
    w: boolean;
    beyond?: { n: boolean; e: boolean; s: boolean; w: boolean };
  };
  /**
   * Whether each neighbour, and the road beyond it, carries a tram
   * reservation, whose trams run on the guideway above it. Omitted, none does.
   */
  guideway?: {
    n: boolean;
    e: boolean;
    s: boolean;
    w: boolean;
    beyond?: { n: boolean; e: boolean; s: boolean; w: boolean };
  };
}

const NO_NEIGHBORS: NeighborTiers = {
  n: RoadTier.None,
  e: RoadTier.None,
  s: RoadTier.None,
  w: RoadTier.None,
};

/**
 * Per-side carriageway half-widths of the neighbouring road tiles, in metres
 * (0 where there is no road). Optional: omitted, each side is its tier's
 * preset width, which is exact for every tile that carries a preset.
 */
/** The two edges of a corridor's shared island across the road, from the tile's centre. */
export interface IslandSpan {
  low: number;
  high: number;
}

export interface NeighborHalves {
  n: number;
  e: number;
  s: number;
  w: number;
  /**
   * Whether each neighbour carries a real FOOTWAY — somewhere to walk, not
   * merely a raised kerb. It decides who has a crossing: the people using the
   * crossing over one arm are walking along the arms across from it, and a
   * road nobody can walk beside sends nobody over the road it meets. Omitted,
   * each side is read from its tier's preset.
   */
  footways?: { n: boolean; e: boolean; s: boolean; w: boolean };
  /**
   * Whether each neighbour is a JUNCTION this road meets rather than more of
   * the road. A road keeps its own width up to a junction's mouth, so it never
   * bends in toward one, however narrow the road it crosses. Omitted, no
   * neighbour is, which is right for a caller that cannot see the network.
   */
  junctions?: { n: boolean; e: boolean; s: boolean; w: boolean };
  /**
   * Whether each neighbour is a TURN tile, a curved corner whose sharp bend is a
   * no-passing zone. A broken centre line runs up to it rather than leaving its
   * last gap open before the solid pair begins. Omitted, no neighbour is.
   */
  turns?: { n: boolean; e: boolean; s: boolean; w: boolean };
  /**
   * Half the width of the raised median each neighbour's road carries, zero
   * where it carries none. It decides whether this tile's median runs on into
   * the neighbour or ends in a nose, and where one tapers to meet another.
   * Omitted, a neighbour's median is the same as this tile's own.
   */
  medians?: { n: number; e: number; s: number; w: number };
  /**
   * Whether the tile beyond each side is free ground: not a building, water,
   * another road or off the map. A dead end's rounded cap stands beyond the
   * tile's edge where it is, and the road ends square at the edge where it is
   * not. Omitted, the ground is not known and the cap stays inside the tile.
   */
  open?: { n: boolean; e: boolean; s: boolean; w: boolean };
  /**
   * The side this tile's corridor partner lies on where the median is open:
   * the street crossing joins the two halves, and what lies between them is a
   * gap in the median rather than an arm. Omitted, no side is.
   */
  partner?: ArmSide | null;
  /**
   * How far the other half of a divided corridor holds its running lanes back
   * from the edge the two halves meet at, as this tile's `corridorIslandHalf`
   * does for its own half. The two differ along a turn bay, which widens only
   * the half it serves; omitted, the other half is as this one.
   */
  partnerIslandHalf?: number;
  /**
   * How far each neighbour's centre stands across the road from this tile's
   * own, in metres along the axis across the run. The half of a corridor
   * nothing divides is pushed against the edge it shares, so a bay on one tile
   * and none on the next put their centres apart; an arm's half-width counts
   * from its own centre. Omitted, every neighbour is centred as this tile is.
   */
  shifts?: { n: number; e: number; s: number; w: number };
  /**
   * The island each neighbour's divided corridor shares between its halves,
   * as its two edges across the road in this tile's own frame. A divided
   * corridor's island follows the bays either half opens, so it bends from
   * one tile's edges to the next's rather than stepping at the seam. Omitted,
   * a neighbour's island is this tile's own.
   */
  islands?: { n?: IslandSpan; e?: IslandSpan; s?: IslandSpan; w?: IslandSpan };
  /** Half the carriageway of the street meeting the partner half from its far side, 0 where none does. */
  partnerAcross?: number;
  /**
   * How far the junction beside each side paints back into this tile past its
   * edge, in metres — its stop line or crossing standing on this road. The
   * lane lines and arrows of this tile end before it. Omitted, zero.
   */
  reach?: { n: number; e: number; s: number; w: number };
  /**
   * The kerb ramps of the junctions beside this tile whose crossings spill
   * onto it, which are cut into its footway. Omitted, none.
   */
  spillRamps?: readonly KerbRamp[];
  /**
   * How far back from each side's edge a reserved lane's colour stops, for the
   * lane on each side of the road. Omitted, it stops at `reach`.
   */
  laneReach?: Record<ArmSide, { neg: number; pos: number }>;
  /**
   * What each neighbour PAINTS, so a line can meet its opposite number half
   * way across the boundary instead of stopping at this tile's edge and
   * restarting somewhere else on the other side. Omitted, every line runs at
   * the offset this tile's own cross-section gives it, which is right for a
   * road that does not change.
   */
  plans?: {
    n: MarkingPlan | null;
    e: MarkingPlan | null;
    s: MarkingPlan | null;
    w: MarkingPlan | null;
  };
  /**
   * How far across each neighbour's road its lanes ARRIVING here reach, in
   * that road's own offsets. A stop line is painted across the approach and
   * stops at the centreline; without this the junction has no way to tell the
   * arriving half from the leaving one and paints a bar over both. Null where
   * no lane arrives, undefined where the neighbour's section is not known.
   * Omitted, each side falls back to the driver's-right half of its tier's
   * preset.
   */
  approaches?: {
    n: ApproachSpan;
    e: ApproachSpan;
    s: ApproachSpan;
    w: ApproachSpan;
  };
}

/** The direction an arm on each side of a tile leads. */
const ARM_FLOW = {
  n: RoadFlow.North,
  e: RoadFlow.East,
  s: RoadFlow.South,
  w: RoadFlow.West,
} as const;

/** Which way traffic runs on the neighbour in direction `d` to reach this tile. */
const ARM_TOWARD = {
  n: RoadFlow.South,
  s: RoadFlow.North,
  e: RoadFlow.West,
  w: RoadFlow.East,
} as const;

/**
 * The lanes of a junction's arm that arrive at it, across the arm's road: a
 * span, null where no lane arrives, or undefined where the arm is not known.
 */
type ApproachSpan = { from: number; to: number } | null | undefined;

function presetHalves(neighbors: NeighborTiers): NeighborHalves {
  const half = (tier: RoadTier): number =>
    tier === RoadTier.None ? 0 : carriagewayHalfWidthMeters(tier);
  const walkable = (tier: RoadTier): boolean =>
    tier !== RoadTier.None && hasFootway(presetProfileForTier(tier));
  // A preset road records no direction of its own, so it runs both ways and
  // the arriving half is the driver's right — which is what a caller supplying
  // no neighbours should get.
  const approach = (tier: RoadTier, toward: RoadFlow): ApproachSpan => {
    if (tier === RoadTier.None) return undefined;
    const profile = presetProfileForTier(tier);
    return approachingSpan(profile, profile, true, approachAxis(toward).leftSign);
  };
  return {
    n: half(neighbors.n),
    e: half(neighbors.e),
    s: half(neighbors.s),
    w: half(neighbors.w),
    footways: {
      n: walkable(neighbors.n),
      e: walkable(neighbors.e),
      s: walkable(neighbors.s),
      w: walkable(neighbors.w),
    },
    approaches: {
      n: approach(neighbors.n, ARM_TOWARD.n),
      e: approach(neighbors.e, ARM_TOWARD.e),
      s: approach(neighbors.s, ARM_TOWARD.s),
      w: approach(neighbors.w, ARM_TOWARD.w),
    },
  };
}

/** A plan with every line moved `by` metres across the road; the plan itself when `by` is nothing. */
function movedAcross(plan: MarkingPlan, by: number): MarkingPlan {
  if (Math.abs(by) < 1e-9) return plan;
  const move = (l: MarkingLine): MarkingLine => ({ ...l, at: l.at + by });
  return {
    ...plan,
    solid: plan.solid.map(move),
    dashed: plan.dashed.map(move),
    edges: plan.edges && [move(plan.edges[0]), move(plan.edges[1])],
  };
}

/**
 * How far a tile's road is moved off the tile's centre, in world x and z: its
 * cross-section's shift across the road, turned into whichever axis is across
 * for the way the tile runs.
 */
export function seamShift(section: RoadProfile, flow: number): { shiftX: number; shiftZ: number } {
  const across = carriagewayShiftOf(section);
  if (across === 0) return { shiftX: 0, shiftZ: 0 };
  const direction = flowDirection(flow);
  const northSouth = direction === RoadFlow.North || direction === RoadFlow.South;
  return northSouth ? { shiftX: across, shiftZ: 0 } : { shiftX: 0, shiftZ: across };
}

/**
 * Which side of a tile, as a world sign on each axis, is the middle of the
 * road: the edge half of a corridor nothing divides shares with its other
 * half. Zero on both axes for every other tile.
 */
function seamSide(section: RoadProfile, flow: number): { x: -1 | 0 | 1; z: -1 | 0 | 1 } {
  const seam = section.seam;
  if (!seam) return { x: 0, z: 0 };
  const direction = flowDirection(flow);
  const northSouth = direction === RoadFlow.North || direction === RoadFlow.South;
  return northSouth ? { x: seam.side, z: 0 } : { x: 0, z: seam.side };
}

/**
 * Which side of a tile, as a world sign on each axis, the median of a divided
 * corridor lies on: the half's inner edge, toward the other half. Zero on both
 * axes for every tile that is not half of a divided corridor.
 */
function medianSide(section: RoadProfile, flow: number): { x: -1 | 0 | 1; z: -1 | 0 | 1 } {
  const offset = medianOffsetOf(section);
  if (section.seam || Math.abs(offset) < 1e-6) return { x: 0, z: 0 };
  const sign = offset > 0 ? 1 : -1;
  const direction = flowDirection(flow);
  const northSouth = direction === RoadFlow.North || direction === RoadFlow.South;
  return northSouth ? { x: sign, z: 0 } : { x: 0, z: sign };
}

/**
 * Half the width of the island a divided corridor's two halves share: from
 * the inner edge of each half's running lanes to the tile edge they meet at.
 */
function corridorIslandHalf(section: RoadProfile): number {
  const piece = section.pieces.find((p) => p.kind === 'median');
  return TILE_HALF - (Math.abs(medianOffsetOf(section)) - (piece?.width ?? 0) / 2);
}

function roadTileSurfaces(
  x: number,
  z: number,
  tier: RoadTier,
  mask: number,
  hAt: (x: number, z: number) => number,
  neighbors: NeighborTiers = NO_NEIGHBORS,
  /** The tile's own cross-section. Omitted = the tier's preset, which is what every tile carried before profiles. */
  profile?: RoadProfile,
  neighborHalves: NeighborHalves = presetHalves(neighbors),
  /** Which way the tile was drawn; RoadFlow.None reads as the low-to-high default. */
  flow: number = RoadFlow.None,
  /**
   * Who gives way at this tile, when the sim has controlled it. The crossing
   * and the stop bar follow it: undefined or `none` paints neither, since
   * neither belongs at a junction nothing controls.
   */
  control?: JunctionControl,
  /**
   * The junction this tile is the last approach to, as the direction it lies
   * in. Set only on the tile immediately before one, and only by a caller that
   * can see the whole network; it is what puts lane-use arrows on the ground.
   */
  approach?: ApproachAhead,
  /**
   * The lane drop this tile is closing for, when the road ahead of it is
   * narrower. Set only by a caller that can see the whole run; it is what
   * turns a step in the road's width into a taper.
   */
  narrowing?: TaperStep & { toward: RoadFlow },
  /**
   * The auxiliary lane this tile carries beside a slip road — the lane a
   * motorway grows for traffic joining it or leaving it. Set only by a caller
   * that can see the interchange.
   */
  auxiliary?: AuxiliaryLane,
  /**
   * Whether the tile is in a SHORT BLOCK — a run with a junction close at each
   * end. Both would otherwise widen it for a turn bay of their own, on
   * opposite sides, tapering down and back up in between; one lane shared both
   * ways serves them both and is the same road all the way along. Set only by
   * a caller that can see both junctions.
   */
  sharedTurn?: boolean,
  /**
   * Where a ramp running alongside joins this motorway tile: its side, and the
   * half of the tile it joins over. Set only by a caller that can see the
   * ramp's run; without it a ramp's mouth is centred on the tile.
   */
  rampMouth?: RampMouth,
  /**
   * The block faces this tile's parking lanes belong to, which say where
   * their stalls are marked. Set only by a caller that can see the whole run
   * and its junctions; omitted, a parking lane paints its lane line alone.
   */
  kerbFaces?: TileKerbFaces,
): { positions: number[]; colors: number[]; ramps: KerbRamp[] } {
  if (!Number.isInteger(mask) || mask < 0 || mask > 15) {
    throw new RangeError(`roadTileVertices: mask ${mask} out of the 4-bit range 0..15`);
  }

  const positions: number[] = [];
  const colors: number[] = [];
  /** The kerb ramps at the ends of the crossings this junction paints. */
  const ramps: KerbRamp[] = [];
  if (tier === RoadTier.None) return { positions, colors, ramps };

  // The cross-section this tile carries: its own, plus the turn pocket it may
  // have gained for the junction ahead, less the lanes it may be closing for a
  // narrower road ahead.
  // A caller's profile is already in world order; a preset is authored in the
  // direction of travel and is turned round here for a road running south or
  // west. A preset is never a corridor half, so there is nothing to halve.
  const own = profile ?? worldOrderedProfile(presetProfileForTier(tier), flow);
  const crossSection = drawnCrossSection(own, approach, narrowing, flow, auxiliary, sharedTurn);
  const spec = quadSpecFor(tier, crossSection);
  // What the PAINT is laid to, which is the same thing everywhere but down a
  // motorway's taper: there the tarmac runs on at full width and only the
  // lines close the lane, leaving the neutral area between the two.
  const painted = paintedCrossSection(own, approach, narrowing, flow, auxiliary, sharedTurn);
  const plan = markingPlan(painted, flow);
  const coreHalf = TILE_METERS * spec.halfWidthFraction;
  // Half of a motorway laid across two tiles is pushed against the edge it
  // shares with the other half, so the two draw one unbroken carriageway.
  // Everything below is laid out from the centre, so moving the centre across
  // the road moves the whole of it.
  const { shiftX, shiftZ } = seamShift(crossSection, flow);
  const centerX = (x + 0.5) * TILE_METERS + shiftX;
  const centerZ = (z + 0.5) * TILE_METERS + shiftZ;
  // That shared edge is the middle of the road: nothing kerbed is drawn along
  // it, no corner turns at it, and on the far side the tile's own edge lies
  // further from the moved centre than half a tile.
  const seamAt = seamSide(crossSection, flow);
  // A divided corridor's median is one island both halves share, drawn whole
  // by the half beside its low edge; neither half kerbs its own edge of it or
  // turns a corner round it.
  const medianAt = plan.hasMedian ? medianSide(crossSection, flow) : { x: 0, z: 0 };
  const islandLow = TILE_HALF - corridorIslandHalf(crossSection);
  const islandHigh =
    TILE_HALF + (neighborHalves.partnerIslandHalf ?? corridorIslandHalf(crossSection));
  const islandHalf = (islandHigh - islandLow) / 2;
  const islandCentre = (islandHigh + islandLow) / 2;
  /**
   * The island's edges where this tile meets the one on `side`: the wider of
   * the two islands, which is where the narrower carriageway beside it has
   * bent to. An end that is nosed, or meets no island, keeps this tile's own.
   */
  const islandAtSeam = (side: ArmSide, nosed: boolean): IslandSpan => {
    const beside = neighborHalves.islands?.[side];
    if (nosed || !beside) return { low: islandLow, high: islandHigh };
    return { low: Math.min(islandLow, beside.low), high: Math.max(islandHigh, beside.high) };
  };
  const edgeX = (sign: 1 | -1): number => TILE_HALF - sign * shiftX;
  const edgeZ = (sign: 1 | -1): number => TILE_HALF - sign * shiftZ;
  const armDepth = TILE_HALF - coreHalf;
  /**
   * How wide the kerb strip beside the carriageway is drawn: the road's own
   * answer from its section, clamped to the tile it has left over. Worked out
   * from the footway width alone, a road with room to spare is handed a
   * pavement its section never claimed — which is how a motorway, whose kerb
   * exists because nobody walks beside it, came to draw one.
   */
  const kerbBand = Math.min(kerbWidthOf(crossSection), armDepth);

  const hasN = (mask & NORTH) !== 0;
  const hasE = (mask & EAST) !== 0;
  const hasS = (mask & SOUTH) !== 0;
  const hasW = (mask & WEST) !== 0;

  // Gravel's dusty tan gets deterministic per-tile jitter instead of the
  // tier's flat spec color; every other tier keeps its flat tier shade.
  const plateColor = spec.color;

  const connections = (hasN ? 1 : 0) + (hasE ? 1 : 0) + (hasS ? 1 : 0) + (hasW ? 1 : 0);
  // What SHAPE this tile is, is decided by the arms that are legs of the
  // network. A service access — an alley — is not one: it is no intersection
  // with the street it meets, a road does not bend itself round to become an
  // alley, and a road that ends beside one has still ended. So a service arm
  // still takes asphalt and still connects, but it does not make a junction,
  // does not turn the road and does not stop it being a dead end.
  // An alley meeting an alley is the one exception: two accesses joining each
  // other do turn, bend and fork like any other roads.
  const ownIsService = isServiceClass(own.class);
  const serviceArm = (has: boolean, nTier: RoadTier): boolean =>
    has &&
    !ownIsService &&
    nTier !== RoadTier.None &&
    isServiceClass(presetProfileForTier(nTier).class);
  const serviceN = serviceArm(hasN, neighbors.n);
  const serviceS = serviceArm(hasS, neighbors.s);
  const serviceE = serviceArm(hasE, neighbors.e);
  const serviceW = serviceArm(hasW, neighbors.w);
  const legMask =
    (serviceN ? mask & ~NORTH : mask) &
    (serviceS ? ~SOUTH : ~0) &
    (serviceE ? ~EAST : ~0) &
    (serviceW ? ~WEST : ~0);
  const legs =
    (legMask & NORTH ? 1 : 0) +
    (legMask & EAST ? 1 : 0) +
    (legMask & SOUTH ? 1 : 0) +
    (legMask & WEST ? 1 : 0);
  const isJunction = legs >= 3;
  // A junction with nothing but LESSER roads joining it is a side turning, not
  // a crossing: the road running through keeps its markings, the way a main
  // road's centre line runs unbroken past a farm track. A junction where any
  // arm ranks alongside it is a real intersection, and its markings stop.
  const ownRankHere = rankForTier(tier);
  const joinedByLesserOnly =
    isJunction &&
    (
      [
        [hasN, neighbors.n],
        [hasE, neighbors.e],
        [hasS, neighbors.s],
        [hasW, neighbors.w],
      ] as Array<[boolean, RoadTier]>
    ).every(
      // An arm whose road is not named is unknown, not lesser: a caller that
      // supplies no neighbours gets the plain junction it always got.
      ([has, n]) => !has || (n !== RoadTier.None && rankForTier(n) < ownRankHere),
    );
  // A merge or a diverge is not a junction at all, whatever its arm count: the
  // motorway runs straight through it and a ramp peels off its side. It keeps
  // its lines, grows no corners, and paints nothing of itself across the
  // ramp's mouth but the gap in its edge line.
  const armClass = (has: boolean, nTier: RoadTier) =>
    has && nTier !== RoadTier.None ? presetProfileForTier(nTier).class : null;
  const rampNode = isRampNode(own.class, [
    armClass(hasN, neighbors.n),
    armClass(hasE, neighbors.e),
    armClass(hasS, neighbors.s),
    armClass(hasW, neighbors.w),
  ]);
  // The axis the motorway runs along at a ramp node; the other is the ramp's.
  const rampNodeVertical = rampNode && hasN && hasS;
  /**
   * The stretch along the run a ramp's mouth takes up: the half of the tile a
   * ramp running alongside joins over, or — for a head-on ramp — its own width
   * centred on the tile.
   */
  const mouthSpan = (rampHalf: number): { from: number; to: number } => {
    if (!rampMouth) return { from: -rampHalf, to: rampHalf };
    const towardHigh = rampMouth.opens === RoadFlow.East || rampMouth.opens === RoadFlow.South;
    return towardHigh ? { from: 0, to: TILE_HALF } : { from: -TILE_HALF, to: 0 };
  };

  // A ramp running alongside a motorway joins it on this tile: its own road
  // along its flow on one side, the motorway beside it on the other. That is a
  // taper into the motorway, not a corner turning into it.
  const rampTaper = ((): {
    along: { x: number; z: number };
    toward: { x: number; z: number };
    merging: boolean;
  } | null => {
    if (own.class !== 'ramp' || connections !== 2) return null;
    const direction = flowDirection(flow);
    if (direction === RoadFlow.None) return null;
    const a = stepForFlow(direction);
    const bitFor = (dx: number, dz: number): number =>
      dz === -1 ? NORTH : dx === 1 ? EAST : dz === 1 ? SOUTH : WEST;
    const tierFor = (dx: number, dz: number): RoadTier =>
      dz === -1 ? neighbors.n : dx === 1 ? neighbors.e : dz === 1 ? neighbors.s : neighbors.w;
    const ahead = (mask & bitFor(a.dx, a.dz)) !== 0;
    const behind = (mask & bitFor(-a.dx, -a.dz)) !== 0;
    if (ahead === behind) return null;
    for (const side of [1, -1]) {
      const l = { x: -a.dz * side, z: a.dx * side };
      if ((mask & bitFor(l.x, l.z)) !== 0 && tierFor(l.x, l.z) === RoadTier.Highway) {
        return { along: { x: a.dx, z: a.dz }, toward: l, merging: behind };
      }
    }
    return null;
  })();
  if (rampTaper) {
    emitRampTaper(
      positions,
      colors,
      centerX,
      centerZ,
      rampTaper.along,
      rampTaper.toward,
      rampTaper.merging,
      coreHalf,
      plan,
      plateColor,
      hAt,
    );
    return { positions, colors, ramps };
  }
  // A roundabout always breaks them: there is an island where the centre line
  // would run, and no road runs THROUGH a roundabout.
  const breaksMarkings =
    isJunction && !rampNode && (!joinedByLesserOnly || control === 'roundabout');
  const isTurn = legs === 2 && !isCollinearMask(legMask);
  // A junction of railway has no road plate: its ballast lies under the rails
  // of each movement, laid with the track below.
  const railJunction = tier === RoadTier.RailTrack && isJunction;

  // How wide each arm is drawn where it meets this tile: its own road's width,
  // footways or not, so a road arriving at a junction keeps its width to the
  // mouth and the corners round from there. That holds for a gravel track and
  // an alley too, which have no kerb of their own: they meet the street at
  // their own width and never flare. An arm whose road is not named is this
  // tile's own.
  const walkableArm = (has: boolean, tier: RoadTier, footway: boolean | undefined): boolean =>
    has && (tier === RoadTier.None || footway === undefined ? true : footway);
  const edgedArm = (has: boolean, tier: RoadTier, footway: boolean | undefined): boolean =>
    walkableArm(has, tier, footway) ||
    (has &&
      tier !== RoadTier.None &&
      !serviceArm(has, tier) &&
      isPaved(presetProfileForTier(tier)));
  const armHalf = (half: number): number => {
    if (half <= 0) return coreHalf;
    // At a merge or a diverge each arm is exactly its own road: the ramp's
    // mouth is as wide as the ramp, not as wide as the motorway it leaves.
    if (rampNode) return Math.min(half, coreHalf);
    return half;
  };
  const walk = neighborHalves.footways;
  const armHalves = {
    n: armHalf(neighborHalves.n),
    s: armHalf(neighborHalves.s),
    e: armHalf(neighborHalves.e),
    w: armHalf(neighborHalves.w),
  };
  /** Arms with no kerb of their own to round into: they keep their width to the street. */
  const unkerbed = {
    n: hasN && neighbors.n !== RoadTier.None && !edgedArm(hasN, neighbors.n, walk?.n),
    s: hasS && neighbors.s !== RoadTier.None && !edgedArm(hasS, neighbors.s, walk?.s),
    e: hasE && neighbors.e !== RoadTier.None && !edgedArm(hasE, neighbors.e, walk?.e),
    w: hasW && neighbors.w !== RoadTier.None && !edgedArm(hasW, neighbors.w, walk?.w),
  };
  // A corner is turned where the arm is a LEG. A street no more sweeps its
  // footway round into an alley than it does into a driveway.
  const legN = hasN && !serviceN;
  const legS = hasS && !serviceS;
  const legE = hasE && !serviceE;
  const legW = hasW && !serviceW;
  const legOf = { n: legN, e: legE, s: legS, w: legW };

  // What a junction paints across each arm. Where a street crosses a divided
  // road the median is open and the two halves are ONE intersection: the
  // other half is not an arm, so nothing is painted across it and it is no
  // road crossing the arms either side.
  const partner: ArmSide | null =
    isJunction && neighborHalves.partner && legOf[neighborHalves.partner]
      ? neighborHalves.partner
      : null;
  const arms: JunctionArms = {
    tier,
    has: {
      n: hasN && partner !== 'n',
      e: hasE && partner !== 'e',
      s: hasS && partner !== 's',
      w: hasW && partner !== 'w',
    },
    roads: neighbors,
    footways: neighborHalves.footways,
    ownFootway: hasFootway(crossSection),
    control,
  };
  const footwayAcross = kerbWidthOf(crossSection);
  // Which half of each arm is arriving here, so its stop line stops at that
  // road's centreline instead of barring the traffic leaving.
  const approaches = isJunction
    ? (neighborHalves.approaches ?? presetHalves(neighbors).approaches!)
    : null;
  /** The radius a corner between two arms can actually turn through, in the quadrant (signX, signZ). */
  const cornerRadius = (halfX: number, halfZ: number, signX: 1 | -1, signZ: 1 | -1): number =>
    cornerReturnRadius(cornerRadiusOf(own), edgeX(signX) - halfX, edgeZ(signZ) - halfZ);
  // The crossing over an arm is the footway of the road crossing it carried
  // across, so it starts where the arm's kerb is straight again: past the
  // return of the road crossing it (half its carriageway out from the centre,
  // the widest where two roads cross it, and this tile's own where none does).
  const crossingOf = (side: ArmSide): JunctionArmLayout => {
    const vertical = side === 'n' || side === 's';
    // The two halves of an undivided corridor lay one crossing, and neither
    // can see the corner on the other's far side, so it keeps to the kerb line.
    const seamed = vertical ? seamAt.x !== 0 : seamAt.z !== 0;
    const across: ArmSide[] = vertical ? ['e', 'w'] : ['n', 's'];
    // Each road crossing the arm, with the side of the arm it lies on.
    const roads: Array<[half: number, dir: 1 | -1, beyond: boolean]> = across
      .filter((a) => legOf[a] && a !== partner)
      .map((a) => [armHalves[a], a === 'e' || a === 's' ? 1 : -1, false]);
    // Across a median opening the street on the other half's far side crosses
    // the same arm, so both halves take the wider of the two streets. Its
    // corner turns on the other half, mirrored from this one's own.
    if (partner && across.includes(partner) && neighborHalves.partnerAcross) {
      roads.push([neighborHalves.partnerAcross, partner === 'e' || partner === 's' ? 1 : -1, true]);
    }
    const crossHalf = roads.length > 0 ? Math.max(...roads.map(([h]) => h)) : coreHalf;
    // The crossing starts where the arm's kerb stops turning: past the
    // furthest tangent point of the returns the roads across it round.
    const armSign: 1 | -1 = side === 'n' || side === 'w' ? -1 : 1;
    const kerb = armHalves[side];
    const tangent =
      rampNode || seamed
        ? crossHalf
        : Math.max(
            crossHalf,
            ...roads.map(([h, dir, beyond]) => {
              const signX = vertical ? dir : armSign;
              const signZ = vertical ? armSign : dir;
              // No kerb turns at the edge halves share or round a median.
              if (
                !beyond &&
                (signX === seamAt.x ||
                  signZ === seamAt.z ||
                  signX === medianAt.x ||
                  signZ === medianAt.z)
              ) {
                return h;
              }
              return (
                h +
                (vertical
                  ? cornerRadius(kerb, h, dir, armSign)
                  : cornerRadius(h, kerb, armSign, dir))
              );
            }),
          );
    return junctionArmLayout(crossHalf, footwayAcross, tangent - crossHalf);
  };
  // The gap between the halves is paved as wide as the crossings over the
  // arms either side are deep, so the median's nose ends behind them.
  const partnerHalf = (side: ArmSide): number => {
    if (side !== partner) return armHalves[side];
    const sides: ArmSide[] = side === 'e' || side === 'w' ? ['n', 's'] : ['e', 'w'];
    const reach = sides
      .filter((a) => legOf[a] && junctionArmPaint(arms, a).crossed)
      .map((a) => crossingOf(a).crosswalkFar);
    return Math.max(armHalves[side], ...reach);
  };
  const halfN = partnerHalf('n');
  const halfS = partnerHalf('s');
  const halfE = partnerHalf('e');
  const halfW = partnerHalf('w');
  /** The plan the arm on each side paints: its own where it has one. */
  const armPlan = (has: boolean, neighbour: MarkingPlan | null | undefined): MarkingPlan | null =>
    has ? (neighbour ?? plan) : null;
  const planN = armPlan(hasN, neighborHalves.plans?.n);
  const planS = armPlan(hasS, neighborHalves.plans?.s);
  const planE = armPlan(hasE, neighborHalves.plans?.e);
  const planW = armPlan(hasW, neighborHalves.plans?.w);

  // A lone tile has no neighbour to say which way it runs, so it runs the way
  // it was drawn; one that recorded no direction — a single click, which has
  // none to record — lies east-west. Either way it is a road with two ends
  // rather than a square of asphalt, so every rule below that shapes the end a
  // dead end faces shapes both of a lone tile's.
  const alone = connections === 0;
  const aloneVertical = flow === RoadFlow.North || flow === RoadFlow.South;
  // The sides carrying a rounded turnaround: the one a dead end faces away
  // from its road, or both ends of a lone tile's axis.
  // Read off the LEGS too: a road whose only other arm is an alley has ended,
  // and a road that has ended gets its turning head. Half of a corridor
  // nothing divides gets none: a road that wide ends square, kerbed across the
  // whole of it, and a head on each half is two bulbs with a notch between.
  const turns = !crossSection.seam;
  const capN = turns && (alone ? aloneVertical : legs === 1 && (legMask & SOUTH) !== 0);
  const capS = turns && (alone ? aloneVertical : legs === 1 && (legMask & NORTH) !== 0);
  const capE = turns && (alone ? !aloneVertical : legs === 1 && (legMask & WEST) !== 0);
  const capW = turns && (alone ? !aloneVertical : legs === 1 && (legMask & EAST) !== 0);
  // The last tile of a dead end runs straight to its far edge: the carriageway
  // and its kerbs are as long as the tile, and the rounded cap stands past it on
  // the ground the road levels beyond its end. Where that ground is taken the
  // road ends square at the edge instead, kerbed across, so nothing is laid on
  // someone else's tile. A lone tile, and a tile whose ground is not known, keep
  // the cap inside.
  const endGround = alone ? undefined : neighborHalves.open;
  /** How far from the centre the carriageway runs on the side of a dead end, and where its kerbs stop. */
  const endReach = (cap: boolean, side: 'n' | 'e' | 's' | 'w'): number => {
    if (!cap || !endGround) return coreHalf;
    return endGround[side] ? TILE_HALF : TILE_HALF - kerbBand;
  };
  const reachN = endReach(capN, 'n');
  const reachS = endReach(capS, 's');
  const reachE = endReach(capE, 'e');
  const reachW = endReach(capW, 'w');
  /** Whether the dead end on a side is closed square, its ground being taken. */
  const squareOn = (cap: boolean, side: 'n' | 'e' | 's' | 'w'): boolean =>
    cap && endGround !== undefined && !endGround[side];

  // Wide -> narrow transition: on a straight through-run, a tile whose
  // neighbour is narrower bends its edge in to meet it over the whole tile
  // (half the tile when both ends narrow, so the two bends share the centre).
  // The narrower side draws nothing; junction throats keep their flare.
  //
  // Where the SURFACE changes the bend gives way to the paved→dirt seam band,
  // which is that join's own treatment. That used to be written as "not a
  // gravel neighbour", together with a gate of `spec.paved && spec.hasCurbs`
  // on the whole thing — and between them they excluded every road that is not
  // paved and kerbed from bending at all. A gravel road running into its own
  // junction flare, both tiles gravel and no surface changing anywhere, was
  // left to step: 1.38 m of shoulder appearing square in one seam, and the
  // same on an alley and a ramp. Width is width whatever the road is made of.
  const surfaceChanges = (nTier: RoadTier): boolean =>
    spec.paved !== quadSpecFor(nTier, presetProfileForTier(nTier)).paved;
  // A merge or a diverge is the motorway running straight through with a ramp
  // at its side, so its motorway arms bend to a narrower neighbour the way a
  // straight run's do: the auxiliary lane it carries closes into the plain
  // motorway past it rather than ending in a step.
  const runArms = rampNode
    ? rampNodeVertical
      ? NORTH | SOUTH
      : EAST | WEST
    : connections === 2 && isCollinearMask(mask)
      ? mask
      : 0;
  const meets = neighborHalves.junctions;
  const narrowsInto: Array<[number, 1 | -1, boolean]> = (
    [
      [NORTH, neighbors.n, neighborHalves.n, -1, true, meets?.n],
      [SOUTH, neighbors.s, neighborHalves.s, 1, true, meets?.s],
      [EAST, neighbors.e, neighborHalves.e, 1, false, meets?.e],
      [WEST, neighbors.w, neighborHalves.w, -1, false, meets?.w],
    ] as Array<[number, RoadTier, number, 1 | -1, boolean, boolean | undefined]>
  )
    .filter(
      ([bit, nTier, nHalf, , , junction]) =>
        (runArms & mask & bit) !== 0 &&
        nTier !== RoadTier.None &&
        !surfaceChanges(nTier) &&
        junction !== true &&
        nHalf > 0 &&
        nHalf < coreHalf - 1e-6,
    )
    .map(([, , nHalf, edgeSign, vertical]) => [nHalf, edgeSign, vertical]);
  // The carriageway's half-width at a distance along the run: this tile's own,
  // bending to the neighbour's over the depth the transition has. A ramp node
  // bends over half the tile only, so the half the ramp joins over keeps the
  // lane the ramp arrives in or leaves from at its full width.
  const seamDepth = narrowsInto.length === 2 || rampNode ? TILE_HALF : TILE_METERS;
  const seamHalfAt = (along: number): number => {
    let half = coreHalf;
    for (const [nHalf, edgeSign] of narrowsInto) {
      const t = 1 - Math.abs(edgeSign * TILE_HALF - along) / seamDepth;
      if (t > 0) half = Math.min(half, coreHalf - (coreHalf - nHalf) * t);
    }
    return half;
  };

  const medianHalf = medianHalfWidthOf(crossSection);
  /** The solid yellow lines that run along each side of the median. */
  const besideMedian = (line: MarkingLine): boolean =>
    isMedianSideLine(line, medianOffsetOf(crossSection), medianHalf);
  /**
   * How this tile's median finishes toward the neighbour on `side`: on into a
   * median, tapering to meet a narrower one, or in a nose — at a dead end, at
   * a road with no median, or behind the crossing of a junction. `tip` is how
   * far in from the run's end the nose's tip stands; `lineEnd` how far in the
   * lines beside the island stop, where the nose begins. A divided corridor's
   * island is the width of the gap between its halves, so its nose is that
   * wide, and it meets a neighbour's island at the same width: only an end
   * that ends the road, meets a junction or has no median beside it is nosed.
   * `island` asks for that island rather than the half's own median piece.
   */
  const medianEnd = (
    side: ArmSide,
    connected: boolean,
    island = false,
  ): { end: MedianEnd; tip: number; lineEnd: number } => {
    const open = { end: { nose: false }, tip: 0, lineEnd: 0 };
    if (crossSection.seam) return open;
    const shared = medianAt.x !== 0 || medianAt.z !== 0;
    if (!island && Math.abs(medianOffsetOf(crossSection)) > 1e-6) return open;
    const noseHalf = island && shared ? islandHalf : medianHalf;
    if (!connected) return { end: { nose: true }, tip: 0, lineEnd: noseHalf };
    const beside = neighborHalves.medians?.[side];
    const toJunction = neighborHalves.junctions?.[side] === true;
    if (toJunction || beside === 0) {
      const tip = toJunction && !shared ? (neighborHalves.reach?.[side] ?? 0) : 0;
      return { end: { nose: true }, tip, lineEnd: tip + noseHalf };
    }
    if (shared) return open;
    if (beside !== undefined && Math.abs(beside - medianHalf) > 1e-6) {
      return { end: { nose: false, seamHalf: beside }, tip: 0, lineEnd: 0 };
    }
    return open;
  };

  // A TURN tile (exactly 2 adjacent connections) is a curved quarter-annulus
  // road; every other shape (straight run, dead end, junction) is the
  // rectangular core + extensions + corner-fills + straight sidewalks below.
  if (isTurn) {
    emitCurvedTurn(
      positions,
      colors,
      centerX,
      centerZ,
      coreHalf,
      armDepth,
      kerbBand,
      legN,
      legE,
      plateColor,
      spec.hasCurbs,
      hAt,
    );
    // Curved lane markings around the turn, matching each tier's straight-run
    // set (two-lane dashed centerline, avenue/four-lane double-solid + dashed
    // lane lines, highway solid edge lines; gravel/alley none).
    // A turn is a sharp bend: the same no-passing zone a free road's bend is.
    // Its inner kerb takes the class's kerb return, as a free road's bend does.
    const turnRadius = coreHalf + kerbReturnFor(crossSection, armDepth);
    emitCurvedMarkings(
      positions,
      colors,
      bendIsNoPassing(crossSection, turnRadius) ? noPassingPlan(plan) : plan,
      centerX,
      centerZ,
      coreHalf,
      armDepth,
      legN,
      legE,
      flow,
      hAt,
      plan.hasMedian && !crossSection.seam
        ? {
            is: besideMedian,
            start: medianEnd(legN ? 'n' : 's', true).lineEnd,
            end: medianEnd(legE ? 'e' : 'w', true).lineEnd,
          }
        : undefined,
    );
    if (plan.hasMedian && !crossSection.seam) {
      emitCurvedMedian(
        positions,
        colors,
        centerX,
        centerZ,
        coreHalf,
        armDepth,
        legN,
        legE,
        flow,
        hAt,
        medianHalf,
        medianOffsetOf(crossSection),
        medianEnd(legN ? 'n' : 's', true),
        medianEnd(legE ? 'e' : 'w', true),
      );
    }
  }

  // A merge or a diverge that changes width lays its motorway the same way, and
  // keeps the rest of a junction tile's drawing for the ramp's arm.
  const taperedRampNode = rampNode && narrowsInto.length > 0;
  if (!isTurn && narrowsInto.length > 0) {
    // A run that changes width across the tile lays its plate and its kerb
    // strip along the bending edge together, in place of the squared-off
    // rectangles a constant-width run is made of.
    emitTaperedRun(
      positions,
      colors,
      centerX,
      centerZ,
      seamHalfAt,
      narrowsInto[0]![2],
      plateColor,
      spec.hasCurbs,
      hAt,
      kerbBand,
      crossSection.seam && { side: crossSection.seam.side, at: crossSection.seam.side * coreHalf },
      (medianAt.x + medianAt.z) as -1 | 0 | 1,
    );
  }
  if (!isTurn && !railJunction && (narrowsInto.length === 0 || taperedRampNode)) {
    // Core plate: always present, tier-colored, unless the run above laid it.
    if (!taperedRampNode) {
      pushLocalRect(
        positions,
        colors,
        centerX,
        centerZ,
        -coreHalf,
        coreHalf,
        -coreHalf,
        coreHalf,
        ROAD_Y_OFFSET,
        plateColor,
        hAt,
      );
    }

    // Extensions: push the plate flush to the tile edge on every connected side.
    // Each is as wide as the core, and the corner fills below shape a narrower
    // arm into it — except at a merge or a diverge, which has no corners, so a
    // ramp's extension is only as wide as the ramp.
    // A ramp running alongside joins over one half of the tile, so its
    // extension covers that half rather than a strip centred on the tile.
    // An arm WIDER than this tile's own road is drawn at its own width all the
    // way to the box, so the road arriving never steps in at the mouth.
    const extensionSpan = (
      arm: RoadFlow,
      half: number,
      armWidth: number,
      unkerbedArm: boolean,
    ): { from: number; to: number } => {
      if (rampNode && rampMouth?.arm === arm) return mouthSpan(half);
      // The opening in a divided corridor's median is paved across the whole
      // tile, so the island's nose ends at the tile's edge, behind the crossing.
      if (partner && arm === ARM_FLOW[partner]) return { from: -TILE_HALF, to: TILE_HALF };
      // An arm with no kerb keeps its own width; it has no return to round it
      // into the street, so the street's width would show as a flare.
      const h =
        rampNode && half > 0
          ? Math.min(half, coreHalf)
          : unkerbedArm && half > 0
            ? armWidth
            : isJunction
              ? Math.max(coreHalf, armWidth)
              : coreHalf;
      // Half of a corridor nothing divides, and the tiles along it, all keep
      // the edge they share with the other half; an arm narrower than this
      // tile is narrower on the far side. A street joining across the run is
      // its own width about its own centre line.
      const seam = crossSection.seam;
      const alongRun =
        seamAt.x !== 0
          ? arm === RoadFlow.North || arm === RoadFlow.South
          : arm === RoadFlow.East || arm === RoadFlow.West;
      if (seam && alongRun) {
        return seam.side > 0
          ? { from: coreHalf - 2 * h, to: coreHalf }
          : { from: -coreHalf, to: -coreHalf + 2 * h };
      }
      return { from: -h, to: h };
    };
    const extN = extensionSpan(RoadFlow.North, neighborHalves.n, halfN, unkerbed.n);
    const extS = extensionSpan(RoadFlow.South, neighborHalves.s, halfS, unkerbed.s);
    const extE = extensionSpan(RoadFlow.East, neighborHalves.e, halfE, unkerbed.e);
    const extW = extensionSpan(RoadFlow.West, neighborHalves.w, halfW, unkerbed.w);
    // The tile's own edges, from a centre that may have moved across the road:
    // an arm still reaches the tile it joins. Where the motorway was laid as a
    // run, only the ramp's arm is left, and it reaches in to the middle of the
    // tile so that no bend of the run's edge opens a gap beside it.
    const armFrom = taperedRampNode ? 0 : coreHalf;
    const laid = (bit: number): boolean => taperedRampNode && (runArms & bit) !== 0;
    if (hasN && !laid(NORTH)) {
      pushLocalRect(
        positions,
        colors,
        centerX,
        centerZ,
        extN.from,
        extN.to,
        -TILE_HALF - shiftZ,
        -armFrom,
        ROAD_Y_OFFSET,
        plateColor,
        hAt,
      );
    }
    if (hasS && !laid(SOUTH)) {
      pushLocalRect(
        positions,
        colors,
        centerX,
        centerZ,
        extS.from,
        extS.to,
        armFrom,
        TILE_HALF - shiftZ,
        ROAD_Y_OFFSET,
        plateColor,
        hAt,
      );
    }
    if (hasE && !laid(EAST)) {
      pushLocalRect(
        positions,
        colors,
        centerX,
        centerZ,
        armFrom,
        TILE_HALF - shiftX,
        extE.from,
        extE.to,
        ROAD_Y_OFFSET,
        plateColor,
        hAt,
      );
    }
    if (hasW && !laid(WEST)) {
      pushLocalRect(
        positions,
        colors,
        centerX,
        centerZ,
        -TILE_HALF - shiftX,
        -armFrom,
        extW.from,
        extW.to,
        ROAD_Y_OFFSET,
        plateColor,
        hAt,
      );
    }

    // A dead end's carriageway runs on from the core plate to where the road ends.
    for (const [cap, reach, vertical, sign] of [
      [capN, reachN, true, -1],
      [capS, reachS, true, 1],
      [capE, reachE, false, 1],
      [capW, reachW, false, -1],
    ] as const) {
      if (!cap || reach <= coreHalf + 1e-6) continue;
      const [from, to] = sign > 0 ? [coreHalf, reach] : [-reach, -coreHalf];
      pushLocalRect(
        positions,
        colors,
        centerX,
        centerZ,
        vertical ? -coreHalf : from,
        vertical ? coreHalf : to,
        vertical ? from : -coreHalf,
        vertical ? to : coreHalf,
        ROAD_Y_OFFSET,
        plateColor,
        hAt,
      );
    }

    // Corner fills: only JUNCTIONS reach here (a TURN takes emitCurvedTurn
    // above). Each is a kerb return of the class's own radius — the kerb turns
    // the corner, the footway follows it round, and the verge fills what is
    // left — so the footways flow together instead of a hard square corner.
    // The tile caps it: a return needs its radius clear of the carriageway on
    // both roads, and a wide one does not leave that much.
    //
    // Each corner is made by two ARMS, and an arm is only as wide as its own
    // road: a two-lane street meeting an avenue is kerbed 3.4 m inside the
    // avenue's throat. An arm that is missing, or whose width the neighbour
    // never reported, falls back to the junction's own half — which is the
    // square this assumed everywhere before.
    //
    // No corner turns on the middle of the road.
    const cornerOnSeam = (signX: 1 | -1, signZ: 1 | -1): boolean =>
      signX === seamAt.x || signZ === seamAt.z || signX === medianAt.x || signZ === medianAt.z;
    /**
     * The insets the return's edge line runs at: each arm's own, on the side
     * facing the corner, so the line leaves each arm exactly where that arm's
     * line runs and bends from one to the other round the sweep. Null where
     * either arm paints none there.
     */
    const cornerEdgeInset = (
      planX: MarkingPlan | null,
      halfX: number,
      signX: 1 | -1,
      planZ: MarkingPlan | null,
      halfZ: number,
      signZ: 1 | -1,
    ): CornerInsets | null => {
      const a = edgeInsetOf(planX, halfX, signX);
      const b = edgeInsetOf(planZ, halfZ, signZ);
      if (a === null || b === null) return null;
      return { x: a, z: b };
    };
    /** The reserved lane an arm carries against its kerb on one side: its width and colour, or null. */
    const kerbLaneOf = (
      armPlan: MarkingPlan | null,
      kerb: number,
      side: 1 | -1,
    ): { width: number; color: readonly [number, number, number] } | null => {
      // Only a bike lane turns the corner with the kerb. A bus lane's colour is
      // for where general traffic may not be, so it stops at the stop line and
      // resumes past the far crossing instead of sweeping the return.
      const band = armPlan?.bands.find(
        (b) =>
          b.kind === 'bike' &&
          (b.from + b.to) * side > 0 &&
          Math.abs((side > 0 ? b.to : -b.from) - kerb) < 0.06,
      );
      if (!band) return null;
      return { width: band.to - band.from, color: BIKE_LANE_PAINT_COLOR };
    };
    /** The lane both arms of a corner bring to its kerb return, kept out of the crossings. */
    const cornerLaneFill = (
      planX: MarkingPlan | null,
      kerbX: number,
      signX: 1 | -1,
      armX: ArmSide,
      planZ: MarkingPlan | null,
      kerbZ: number,
      signZ: 1 | -1,
      armZ: ArmSide,
    ): Parameters<typeof emitRoundedCornerFill>[15] => {
      const a = kerbLaneOf(planX, kerbX, signX);
      const b = kerbLaneOf(planZ, kerbZ, signZ);
      // A lane that the other arm does not carry on would only thin to nothing
      // round the return; it ends square at the mouth instead.
      if (!a || !b) return null;
      const crossing = (side: ArmSide): [number, number] | null => {
        if (!junctionArmPaint(arms, side).crossed) return null;
        const layout = crossingOf(side);
        return [layout.crosswalkNear, layout.crosswalkFar];
      };
      return {
        x: a?.width ?? 0,
        z: b?.width ?? 0,
        color: (a ?? b)!.color,
        skipX: crossing(armZ),
        skipZ: crossing(armX),
      };
    };
    const cornerFill = (
      signX: 1 | -1,
      signZ: 1 | -1,
      halfX: number,
      halfZ: number,
      edgeInset: CornerInsets | null,
      laneFill: Parameters<typeof emitRoundedCornerFill>[15] = null,
    ): void => {
      if (cornerOnSeam(signX, signZ)) return;
      emitRoundedCornerFill(
        positions,
        colors,
        centerX,
        centerZ,
        halfX,
        halfZ,
        cornerRadius(halfX, halfZ, signX, signZ),
        signX,
        signZ,
        plateColor,
        spec.hasCurbs,
        hAt,
        edgeInset,
        edgeX(signX),
        edgeZ(signZ),
        laneFill,
      );
    };
    // A kerb only turns a corner where the road it meets HAS a kerb to turn
    // into. An alley or a track has none: it is an access, not a leg of the
    // network, and a street does not sweep its footway round into a service
    // road any more than it does into a driveway. The footway runs straight
    // past the mouth instead (the flank strip below crosses it) and the alley
    // climbs over it, which is what a dropped kerb is.
    // Nothing turns at a merge or a diverge, so there is no corner to round.
    if (!rampNode) {
      // The edge line follows each arm's own kerb, not the gap's paved width.
      const kerbHalf = armHalves;
      if (legN && legE)
        cornerFill(
          1,
          -1,
          halfN,
          halfE,
          cornerEdgeInset(planN, kerbHalf.n, 1, planE, kerbHalf.e, -1),
          cornerLaneFill(planN, kerbHalf.n, 1, 'n', planE, kerbHalf.e, -1, 'e'),
        );
      if (legS && legE)
        cornerFill(
          1,
          1,
          halfS,
          halfE,
          cornerEdgeInset(planS, kerbHalf.s, 1, planE, kerbHalf.e, 1),
          cornerLaneFill(planS, kerbHalf.s, 1, 's', planE, kerbHalf.e, 1, 'e'),
        );
      if (legS && legW)
        cornerFill(
          -1,
          1,
          halfS,
          halfW,
          cornerEdgeInset(planS, kerbHalf.s, -1, planW, kerbHalf.w, 1),
          cornerLaneFill(planS, kerbHalf.s, -1, 's', planW, kerbHalf.w, 1, 'w'),
        );
      if (legN && legW)
        cornerFill(
          -1,
          -1,
          halfN,
          halfW,
          cornerEdgeInset(planN, kerbHalf.n, -1, planW, kerbHalf.w, -1),
          cornerLaneFill(planN, kerbHalf.n, -1, 'n', planW, kerbHalf.w, -1, 'w'),
        );
    }

    // The sides no road leaves by — or only an alley, which is an access the
    // road runs past. A flank strip crosses an UNKERBED arm only where that
    // arm is a side access: the road runs past it on the other axis, so the
    // strip lies along the carriageway the way a footway does. Where the
    // unkerbed road is this road's own continuation, the same strip would lie
    // ACROSS the carriageway and wall the road off. None runs down the middle
    // of the road.
    const runsEW = hasE || hasW;
    const runsNS = hasN || hasS;
    const flankN = (!hasN || (serviceN && runsEW)) && seamAt.z !== -1;
    const flankS = (!hasS || (serviceS && runsEW)) && seamAt.z !== 1;
    const flankE = (!hasE || (serviceE && runsNS)) && seamAt.x !== 1;
    const flankW = (!hasW || (serviceW && runsNS)) && seamAt.x !== -1;

    // The far side of a T is the kerb of the road running past, and that road
    // arrives at the width its through arms carry — a turn bay or an auxiliary
    // lane makes an arm wider than the junction's own section. The tarmac,
    // the kerb and the edge line there all follow the arms, easing from one
    // arm's half at that tile edge to the other's at the other; an arm no
    // wider than the junction leaves the junction's own kerb where it was.
    // An arm's centre can stand across the road from this tile's own — the
    // half of a corridor nothing divides is pushed against its shared edge, and
    // a bay moves that — so its half-width is measured from its own centre and
    // reaches this side of the road by that offset more or less.
    const armShift = neighborHalves.shifts ?? { n: 0, e: 0, s: 0, w: 0 };
    const farHalf = (half: number, shift: number, side: 1 | -1): number =>
      isJunction ? Math.max(coreHalf, half + side * shift) : coreHalf;
    const farHalvesOn = (side: 1 | -1): { n: number; e: number; s: number; w: number } => ({
      n: farHalf(halfN, armShift.n, side),
      e: farHalf(halfE, armShift.e, side),
      s: farHalf(halfS, armShift.s, side),
      w: farHalf(halfW, armShift.w, side),
    });
    const farPos = farHalvesOn(1);
    const farNeg = farHalvesOn(-1);
    // The tarmac under a kerb that stands wider than the core plate: between
    // the two arms' extensions there is only the plate, so out from it to the
    // kerb would be bare ground.
    if (isJunction && !rampNode) {
      const farPlate = (vertical: boolean, side: 1 | -1, farLo: number, farHi: number): void => {
        if (farLo <= coreHalf + 1e-6 && farHi <= coreHalf + 1e-6) return;
        const lo = vertical ? -edgeZ(-1) : -edgeX(-1);
        const hi = vertical ? edgeZ(1) : edgeX(1);
        const inner = (): number => side * coreHalf;
        const outer = driftBetween(side * farLo, side * farHi, lo, hi);
        pushDriftingStrip(
          positions,
          colors,
          vertical,
          centerX,
          centerZ,
          side > 0 ? inner : outer,
          side > 0 ? outer : inner,
          lo,
          hi,
          ROAD_Y_OFFSET,
          plateColor,
          hAt,
        );
      };
      if (flankS) farPlate(false, 1, farPos.w, farPos.e);
      if (flankN) farPlate(false, -1, farNeg.w, farNeg.e);
      if (flankE) farPlate(true, 1, farPos.n, farPos.s);
      if (flankW) farPlate(true, -1, farNeg.n, farNeg.s);
    }

    // An edge line is broken only across the mouth of a road that joins, so
    // on the far side of a T it runs the whole length of the tile. It holds
    // its inset from the kerb there, easing from the arm's inset at one end
    // to the other's at the other where the two differ.
    if (isJunction && breaksMarkings && control !== 'roundabout' && spec.paved) {
      const farLine = (
        alongX: boolean,
        side: 1 | -1,
        planLo: MarkingPlan | null,
        halfLo: number,
        farLo: number,
        planHi: MarkingPlan | null,
        halfHi: number,
        farHi: number,
      ): void => {
        const insetLo = edgeInsetOf(planLo, halfLo, side);
        const insetHi = edgeInsetOf(planHi, halfHi, side);
        if (insetLo === null || insetHi === null) return;
        const lo = alongX ? -edgeX(-1) : -edgeZ(-1);
        const hi = alongX ? edgeX(1) : edgeZ(1);
        pushMarkingRun(
          positions,
          colors,
          !alongX,
          centerX,
          centerZ,
          side * (farLo - insetLo),
          side * (farHi - insetHi),
          lo,
          hi,
          hAt,
          paintOf(outermostLine(planLo, side) ?? { at: 0, color: 'white' }),
        );
        // The reserved lane the through road carries on this side runs across
        // the tile with its colour and its lane line, easing between the two
        // arms' offsets where they differ.
        const planOne = planLo ?? planHi;
        for (const band of planOne?.bands ?? []) {
          if (band.kind !== 'bus' && band.kind !== 'bike') continue;
          if ((band.from + band.to) * side <= 0) continue;
          const bLo = band;
          const bHi =
            (planHi ?? planOne)?.bands.find(
              (b) => b.kind === band.kind && (b.from + b.to) * side > 0,
            ) ?? band;
          // No colour inside a crossing, nor between a stop line and it: each
          // end's bare span lies outward from the centre, over the arm's mouth.
          const bareAt = (arm: ArmSide, plan: MarkingPlan | null): [number, number] | null => {
            if (!plan) return null;
            const bare = laneBareSpan(
              crossingOf(arm),
              junctionArmPaint(arms, arm),
              arrivesOn(approaches![arm], side),
            );
            return bare ? [bare.near, bare.far] : null;
          };
          const loBare = bareAt(alongX ? 'w' : 'n', planLo);
          const hiBare = bareAt(alongX ? 'e' : 's', planHi);
          const holes: Array<[number, number]> = [];
          if (loBare) holes.push([-loBare[1], -loBare[0]]);
          if (hiBare) holes.push([hiBare[0], hiBare[1]]);
          let from = lo;
          const runs: Array<[number, number]> = [];
          for (const [h0, h1] of holes) {
            if (h0 > from) runs.push([from, Math.min(h0, hi)]);
            from = Math.max(from, h1);
          }
          if (from < hi) runs.push([from, hi]);
          for (const [r0, r1] of runs) {
            pushDriftingStrip(
              positions,
              colors,
              !alongX,
              centerX,
              centerZ,
              driftBetween(bLo.from, bHi.from, lo, hi),
              driftBetween(bLo.to, bHi.to, lo, hi),
              r0,
              r1,
              LANE_TINT_Y_OFFSET,
              band.kind === 'bus' ? BUS_LANE_PAINT_COLOR : BIKE_LANE_PAINT_COLOR,
              hAt,
            );
          }
          const edge = outermostLine(planLo ?? planHi, side);
          for (const line of (planLo ?? planHi)?.solid ?? []) {
            if (line === edge || line.at * side <= 0) continue;
            if (
              line.at < bLo.from - 2 * PAINT_HALF_WIDTH_M ||
              line.at > bLo.to + 2 * PAINT_HALF_WIDTH_M
            )
              continue;
            const other = (planHi ?? planLo)?.solid.reduce<MarkingLine>(
              (best, l) => (Math.abs(l.at - line.at) < Math.abs(best.at - line.at) ? l : best),
              line,
            );
            pushMarkingRun(
              positions,
              colors,
              !alongX,
              centerX,
              centerZ,
              line.at,
              other?.at ?? line.at,
              lo,
              hi,
              hAt,
              paintOf(line),
            );
          }
        }
      };
      if (flankS)
        farLine(true, 1, planW, halfW + armShift.w, farPos.w, planE, halfE + armShift.e, farPos.e);
      if (flankN)
        farLine(true, -1, planW, halfW - armShift.w, farNeg.w, planE, halfE - armShift.e, farNeg.e);
      if (flankE)
        farLine(false, 1, planN, halfN + armShift.n, farPos.n, planS, halfS + armShift.s, farPos.s);
      if (flankW)
        farLine(
          false,
          -1,
          planN,
          halfN - armShift.n,
          farNeg.n,
          planS,
          halfS - armShift.s,
          farNeg.s,
        );
    }

    // The footway CARRIES ON ROUND THE CORNER, through the junction.
    //
    // Each arm's strip of tile is paved out at the corners already, and the
    // crossing lands on the middle of it — but the arm road is narrower than
    // the junction, so between the two there was bare asphalt. Somebody who
    // crossed one arm stepped off onto road, with nothing to walk along to
    // reach the crossing over the next one. This is the pavement between the
    // crossing and the corner: from the arm road's own kerb out to where the
    // corner fill takes over.
    //
    // Only where both roads have a footway. A crossing is for the people on a
    // pavement, and a road without one is not somewhere anybody is walking.
    // A junction's only: on a straight run the arm it would link is the road
    // itself carrying on, and a strip laid there paves over its kerbside lanes.
    if (isJunction && spec.hasCurbs && hasFootway(crossSection) && armDepth > 0) {
      const link = (
        vertical: boolean,
        armHalf: number,
        outer: number,
        inner: (side: -1 | 1) => number,
      ): void => {
        // Out from the arm road's kerb to the junction's own edge, where the
        // rounded corner picks it up. It stops AT the return rather than at
        // the junction edge: past that point the corner fill owns the ground,
        // and footway laid over it would bury the arc it just cut.
        const from = Math.min(armHalf, coreHalf);
        if (coreHalf - from <= 1e-6) return;
        for (const side of [-1, 1] as const) {
          if (side === (vertical ? seamAt.x : seamAt.z)) continue;
          if (side === (vertical ? medianAt.x : medianAt.z)) continue;
          const lo = outer;
          const hi = inner(side);
          if (Math.abs(hi - lo) <= 1e-6) continue;
          const across: [number, number] = [side * from, side * coreHalf];
          const [xLo, xHi] = vertical ? across : ([lo, hi] as [number, number]);
          const [zLo, zHi] = vertical ? ([lo, hi] as [number, number]) : across;
          pushLocalRect(
            positions,
            colors,
            centerX,
            centerZ,
            Math.min(xLo, xHi),
            Math.max(xLo, xHi),
            Math.min(zLo, zHi),
            Math.max(zLo, zHi),
            CURB_Y_OFFSET,
            SIDEWALK_COLOR,
            hAt,
          );
        }
      };
      const half = (n: number): number => (n > 0 ? n : coreHalf);
      // How far along an arm the corner at one of its sides reaches: the
      // return's tangent point, measured from the tile centre. A corner with
      // no second arm has no return, and the strip runs to the junction edge
      // as it always did.
      const reach = (
        has: boolean,
        halfX: number,
        halfZ: number,
        along: 'x' | 'z',
        signX: 1 | -1,
        signZ: 1 | -1,
      ): number => {
        if (!has) return coreHalf;
        const r = cornerRadius(halfX, halfZ, signX, signZ);
        return (along === 'x' ? halfX : halfZ) + r;
      };
      // The other half of the road across its middle is no footway's arm.
      if (walkableArm(hasN, neighbors.n, neighborHalves.footways?.n) && seamAt.z !== -1)
        link(true, half(neighborHalves.n), -edgeZ(-1), (side) =>
          side < 0
            ? -reach(hasW, halfN, halfW, 'z', -1, -1)
            : -reach(hasE, halfN, halfE, 'z', 1, -1),
        );
      if (walkableArm(hasS, neighbors.s, neighborHalves.footways?.s) && seamAt.z !== 1)
        link(true, half(neighborHalves.s), edgeZ(1), (side) =>
          side < 0 ? reach(hasW, halfS, halfW, 'z', -1, 1) : reach(hasE, halfS, halfE, 'z', 1, 1),
        );
      if (walkableArm(hasW, neighbors.w, neighborHalves.footways?.w) && seamAt.x !== -1)
        link(false, half(neighborHalves.w), -edgeX(-1), (side) =>
          side < 0
            ? -reach(hasN, halfN, halfW, 'x', -1, -1)
            : -reach(hasS, halfS, halfW, 'x', -1, 1),
        );
      if (walkableArm(hasE, neighbors.e, neighborHalves.footways?.e) && seamAt.x !== 1)
        link(false, half(neighborHalves.e), edgeX(1), (side) =>
          side < 0 ? reach(hasN, halfN, halfE, 'x', 1, -1) : reach(hasS, halfS, halfE, 'x', 1, 1),
        );
    }

    // Sidewalks/shoulders: a raised curb strip of fixed width SIDEWALK_WIDTH_M
    // (0.5× a lane) hugging the carriageway on every edge that does NOT border
    // another road tile; whatever the 16m tile has left beyond it is a grass
    // verge (not paved). On wide tiers (4-lane) the carriageway leaves less than
    // a full sidewalk, so the width clamps to the room available (`armDepth`).
    // Gravel/Alley (`hasCurbs: false`) get no curb geometry at all.
    if (spec.hasCurbs) {
      const curbWidth = kerbBand;
      // The rounded cap fills the tile end it covers; a straight sidewalk laid
      // across that end would sit as a square strip over the round cap, so
      // every capped side is suppressed here — emitEndCapCurb wraps it instead.
      // The flank sidewalks (the sides parallel to the road) stay, but stop at
      // the bulb base rather than running to the tile edge, so they don't
      // overhang the rounded end.
      // A flank runs on to the tile edge where the road carries on — the
      // middle of the road, on a corridor half — and where the road stops
      // square, to the corner of the kerb laid across its end.
      const squareEnd = coreHalf + curbWidth;
      const flankZLo = capN ? -reachN : hasN || seamAt.z === -1 ? -edgeZ(-1) : -squareEnd;
      const flankZHi = capS ? reachS : hasS || seamAt.z === 1 ? edgeZ(1) : squareEnd;
      const flankXLo = capW ? -reachW : hasW || seamAt.x === -1 ? -edgeX(-1) : -squareEnd;
      const flankXHi = capE ? reachE : hasE || seamAt.x === 1 ? edgeX(1) : squareEnd;
      // On the far side of a T the strip stands at the through arms' kerb,
      // which is the junction's own everywhere else.
      const flank = (vertical: boolean, side: 1 | -1, farLo: number, farHi: number): void => {
        const lo = vertical ? flankZLo : flankXLo;
        const hi = vertical ? flankZHi : flankXHi;
        const inner = driftBetween(side * farLo, side * farHi, lo, hi);
        const outer = driftBetween(side * (farLo + curbWidth), side * (farHi + curbWidth), lo, hi);
        pushDriftingStrip(
          positions,
          colors,
          vertical,
          centerX,
          centerZ,
          side > 0 ? inner : outer,
          side > 0 ? outer : inner,
          lo,
          hi,
          CURB_Y_OFFSET,
          SIDEWALK_COLOR,
          hAt,
        );
      };
      if (flankN && !capN && medianAt.z !== -1) flank(false, -1, farNeg.w, farNeg.e);
      if (flankS && !capS && medianAt.z !== 1) flank(false, 1, farPos.w, farPos.e);
      if (flankE && !capE && medianAt.x !== 1) flank(true, 1, farPos.n, farPos.s);
      if (flankW && !capW && medianAt.x !== -1) flank(true, -1, farNeg.n, farNeg.s);
    }
  } // end !isTurn (straight/junction rectangular geometry)

  // A raised median and a motorway divider run down straight tiles only, and
  // break at corners and junctions so turn paths stay clear.
  // A lone tile is a straight run one tile long, so it carries the same paint,
  // track and median down its axis that the same road carries anywhere else —
  // the alternative is a stub whose only markings are the ones wrapped round
  // its ends.
  const medianEligible = plan.hasMedian && (alone || isStraightRunMask(legMask));
  const dividerEligible = plan.barrier && (alone || isStraightRunMask(legMask));
  // The axes run between LEGS: an alley's mouth is no end of the street's
  // lines, which carry on past it as on any plain run.
  const hasVertical = legN || legS || (alone && aloneVertical);
  const hasHorizontal = legE || legW || (alone && !aloneVertical);

  // Paint: Gravel is unpaved (`paved: false`) and gets none of axis markings
  // / one-way arrows / junction arm markings — gravel junctions stay
  // unpainted. Every other tier (including Alley/One-Way/Four-Lane) is a paved
  // tier and gets the full marking behavior below.
  // Track is emitted OUTSIDE the `spec.paved` gate below so it also fires for
  // RailTrack (paved: false); junctions and turns break it, as they break the
  // coloured bands. A street's track follows the lanes that carry it: the
  // plan's tram bands say where those are, so a twin-track reservation gets
  // two tracks at its own offsets and mixed running gets one in each shared
  // lane, each in its slab. A railway has no lane pieces to read — it is a
  // track, not a street — so it keeps its single sleepered track down the
  // tile centreline. A reservation's trams run on the guideway above it, so
  // it lays no track at all: its span is the median the columns stand in.
  const railway = tier === RoadTier.RailTrack;
  const reservation = !railway && carriesGuideway(crossSection) ? tramSpan(plan) : null;
  const tramAt = railway
    ? [0]
    : reservation
      ? []
      : plan.bands.filter((b) => b.kind === 'tram').map((b) => (b.from + b.to) / 2);
  // Where this tile's plan meets its neighbours' along each axis: the values
  // both tiles agree on, which the lane lines and the track bend between.
  const axisSeam = (vertical: boolean): { lo: MarkingSeam; hi: MarkingSeam } => {
    const [loLeg, hiLeg] = vertical ? ([legN, legS] as const) : ([legW, legE] as const);
    const [loSide, hiSide] = vertical ? (['n', 's'] as const) : (['w', 'e'] as const);
    return {
      lo: seamWith(
        plan,
        loLeg ? (neighborHalves.plans?.[loSide] ?? null) : null,
        neighborHalves[loSide],
        coreHalf,
      ),
      hi: seamWith(
        plan,
        hiLeg ? (neighborHalves.plans?.[hiSide] ?? null) : null,
        neighborHalves[hiSide],
        coreHalf,
      ),
    };
  };
  if (tramAt.length > 0 && !isJunction && !isTurn) {
    const emit = (
      vertical: boolean,
      lo: number,
      hi: number,
      across: number,
      bandIndex: number,
    ): void => {
      if (railway) {
        emitRailwayTrack(positions, colors, centerX, centerZ, vertical, lo, hi, hAt);
        return;
      }
      // The track follows its lane as the lane bends across the tile, so the
      // rails meet the neighbouring tile's at the seam.
      const seam = axisSeam(vertical);
      const planIndex = tramBandIndices[bandIndex]!;
      const mid = (b: { from: number; to: number } | undefined): number =>
        b ? (b.from + b.to) / 2 : across;
      emitStreetTrack(positions, colors, centerX, centerZ, vertical, lo, hi, hAt, across, {
        lo: mid(seam.lo.bands?.[planIndex]),
        hi: mid(seam.hi.bands?.[planIndex]),
      });
    };
    const tramBandIndices = plan.bands.flatMap((b, i) => (b.kind === 'tram' ? [i] : []));
    tramAt.forEach((across, bandIndex) => {
      if (hasVertical)
        emit(true, legN ? -TILE_HALF : -reachN, legS ? TILE_HALF : reachS, across, bandIndex);
      if (hasHorizontal)
        emit(false, legW ? -TILE_HALF : -reachW, legE ? TILE_HALF : reachE, across, bandIndex);
    });
  }
  // A tramway crossing this street goes straight over the junction box, so its
  // slab and rails run on across the whole tile between the two tram arms, at
  // the offsets the arm's own tram lanes give them.
  const trackOf = (side: 'n' | 'e' | 's' | 'w', steps: 1 | 2): boolean => {
    const known = steps === 1 ? neighbors.track?.[side] : neighbors.track?.beyond?.[side];
    if (known !== undefined) return known;
    return isTramTrack(steps === 1 ? neighbors[side] : (neighbors.beyond?.[side] ?? 0), null);
  };
  const tramCrossing = tramCrossingAxes(
    tramCrossingRoad(tier, isTramTrack(tier, own)),
    (dx, dz, steps) => {
      const side = dz < 0 ? 'n' : dx > 0 ? 'e' : dz > 0 ? 's' : 'w';
      const joined = { n: hasN, e: hasE, s: hasS, w: hasW }[side];
      if (!joined) return 'none';
      const at = steps === 1 ? neighbors[side] : (neighbors.beyond?.[side] ?? RoadTier.None);
      return tramCrossingRoad(at, trackOf(side, steps));
    },
  );
  // Where the track at both ends is a reservation, the guideway spans the
  // crossing and nothing runs over the junction box at grade.
  const endIsGuideway = (side: 'n' | 'e' | 's' | 'w'): boolean =>
    (trackOf(side, 1) ? neighbors.guideway?.[side] : neighbors.guideway?.beyond?.[side]) ?? false;
  const spanned = (a: 'n' | 'e' | 's' | 'w', b: 'n' | 'e' | 's' | 'w'): boolean =>
    endIsGuideway(a) && endIsGuideway(b);
  const armRails = (a: 'n' | 'e' | 's' | 'w', b: 'n' | 'e' | 's' | 'w'): number[] => {
    for (const side of [a, b]) {
      const bands = neighborHalves.plans?.[side]?.bands.filter((band) => band.kind === 'tram');
      if (bands && bands.length > 0) return bands.map((band) => (band.from + band.to) / 2);
    }
    return markingPlan(presetProfileForTier(RoadTier.Tram))
      .bands.filter((band) => band.kind === 'tram')
      .map((band) => (band.from + band.to) / 2);
  };
  if (tramCrossing.alongZ && !spanned('n', 's')) {
    for (const across of armRails('n', 's')) {
      emitStreetTrack(
        positions,
        colors,
        centerX,
        centerZ,
        true,
        -TILE_HALF,
        TILE_HALF,
        hAt,
        across,
      );
    }
  }
  if (tramCrossing.alongX && !spanned('w', 'e')) {
    for (const across of armRails('w', 'e')) {
      emitStreetTrack(
        positions,
        colors,
        centerX,
        centerZ,
        false,
        -TILE_HALF,
        TILE_HALF,
        hAt,
        across,
      );
    }
  }

  // Track runs on round a bend and through a junction along every movement the
  // network allows between the arms it links: a railway's arms are the joined
  // sides, a street tramway's the joined sides that are track or that a tram
  // crossing carries on from. A lone linked arm is a dead end.
  if (tramAt.length > 0 && (isTurn || isJunction)) {
    const present = (
      [
        ['n', isTurn ? (legMask & NORTH) !== 0 : hasN],
        ['e', isTurn ? (legMask & EAST) !== 0 : hasE],
        ['s', isTurn ? (legMask & SOUTH) !== 0 : hasS],
        ['w', isTurn ? (legMask & WEST) !== 0 : hasW],
      ] as [TrackSide, boolean][]
    )
      .filter(([, has]) => has)
      .map(([side]) => side);
    const linked =
      railway || isTurn
        ? present
        : present.filter(
            (side) =>
              trackOf(side, 1) ||
              (trackOf(side, 2) && tramCrossingRoad(neighbors[side], false) === 'street'),
          );
    if (linked.length >= 2) {
      const paths = trackPaths(allMovements(linked), tramAt);
      if (railway) {
        emitRailwayPaths(
          positions,
          colors,
          centerX,
          centerZ,
          paths,
          railJunction ? coreHalf : null,
          hAt,
        );
      } else emitStreetPaths(positions, colors, centerX, centerZ, paths, hAt);
    } else if (linked.length === 1 && !railway) {
      const arm = linked[0]!;
      const toward = arm === 'n' || arm === 'w' ? -1 : 1;
      for (const across of tramAt) {
        emitStreetTrack(
          positions,
          colors,
          centerX,
          centerZ,
          arm === 'n' || arm === 's',
          toward < 0 ? -TILE_HALF : 0,
          toward < 0 ? 0 : TILE_HALF,
          hAt,
          across,
        );
      }
    }
  }

  if (spec.paved) {
    // Lane markings: suppressed where a junction really is a crossing (per-arm
    // stop lines and crosswalks instead) and at TURNS (the curved carriageway
    // carries no straight lane lines — they'd cut across the arc). A straight
    // run, a dead end, and a road passing a lesser turning keep their markings.
    if (!breaksMarkings && !isTurn) {
      // At a merge or a diverge only the motorway's own axis is painted, and
      // its edge line opens across the mouth of the ramp beside it.
      const rampGap = (
        sideSign: 1 | -1,
        rampHalf: number,
      ): { side: 1 | -1; from: number; to: number } => ({
        side: sideSign,
        ...mouthSpan(rampHalf),
      });
      const verticalGap = !rampNodeVertical
        ? undefined
        : hasE
          ? rampGap(1, neighborHalves.e)
          : rampGap(-1, neighborHalves.w);
      const horizontalGap =
        !rampNode || rampNodeVertical
          ? undefined
          : hasS
            ? rampGap(1, neighborHalves.s)
            : rampGap(-1, neighborHalves.n);
      // The stalls of the block faces along this axis; none at all on a road
      // that cannot see its run.
      const kerbAlong = (alongX: boolean): TileKerbFaces | undefined =>
        kerbFaces && kerbFaces.alongX === alongX ? kerbFaces : undefined;
      if (hasVertical && (!rampNode || rampNodeVertical)) {
        const zLo = legN ? -TILE_HALF : -reachN;
        const zHi = legS ? TILE_HALF : reachS;
        const seam = axisSeam(true);
        emitAxisMarkings(
          positions,
          colors,
          plan,
          centerX,
          centerZ,
          true,
          zLo,
          zHi,
          medianEligible,
          hAt,
          seam,
          verticalGap,
          {
            lo: legN ? (neighborHalves.reach?.n ?? 0) : 0,
            hi: legS ? (neighborHalves.reach?.s ?? 0) : 0,
          },
          medianEligible
            ? {
                is: besideMedian,
                lo: medianEnd('n', legN, true).lineEnd,
                hi: medianEnd('s', legS, true).lineEnd,
              }
            : undefined,
          { lo: !legN, hi: !legS },
          {
            lo: legN && neighborHalves.turns?.n === true,
            hi: legS && neighborHalves.turns?.s === true,
          },
        );
        if (plan.bands.length > 0)
          emitColoredLaneBands(
            positions,
            colors,
            plan,
            x,
            z,
            centerX,
            centerZ,
            true,
            zLo,
            zHi,
            hAt,
            seam,
            kerbAlong(false),
            {
              lo: hasN ? (neighborHalves.reach?.n ?? 0) : 0,
              hi: hasS ? (neighborHalves.reach?.s ?? 0) : 0,
            },
            neighborHalves.laneReach && {
              lo: neighborHalves.laneReach.n,
              hi: neighborHalves.laneReach.s,
            },
          );
      }
      if (hasHorizontal && (!rampNode || !rampNodeVertical)) {
        const xLo = legW ? -TILE_HALF : -reachW;
        const xHi = legE ? TILE_HALF : reachE;
        const seam = axisSeam(false);
        emitAxisMarkings(
          positions,
          colors,
          plan,
          centerX,
          centerZ,
          false,
          xLo,
          xHi,
          medianEligible,
          hAt,
          seam,
          horizontalGap,
          {
            lo: legW ? (neighborHalves.reach?.w ?? 0) : 0,
            hi: legE ? (neighborHalves.reach?.e ?? 0) : 0,
          },
          medianEligible
            ? {
                is: besideMedian,
                lo: medianEnd('w', legW, true).lineEnd,
                hi: medianEnd('e', legE, true).lineEnd,
              }
            : undefined,
          { lo: !legW, hi: !legE },
          {
            lo: legW && neighborHalves.turns?.w === true,
            hi: legE && neighborHalves.turns?.e === true,
          },
        );
        if (plan.bands.length > 0)
          emitColoredLaneBands(
            positions,
            colors,
            plan,
            x,
            z,
            centerX,
            centerZ,
            false,
            xLo,
            xHi,
            hAt,
            seam,
            kerbAlong(true),
            {
              lo: hasW ? (neighborHalves.reach?.w ?? 0) : 0,
              hi: hasE ? (neighborHalves.reach?.e ?? 0) : 0,
            },
            neighborHalves.laneReach && {
              lo: neighborHalves.laneReach.w,
              hi: neighborHalves.laneReach.e,
            },
          );
      }

      // Two-way left-turn arrows: a pair pointing opposite ways down the turn
      // lane, on the same periodic tiles as the one-way arrows, so the lane
      // reads as one traffic enters from both directions to turn across.
      if (plan.turnLane) {
        const laneCentre = (plan.turnLane.from + plan.turnLane.to) / 2;
        const paint = (one: RoadFlow, other: RoadFlow): void => {
          emitTurnArrow(positions, colors, one, centerX, centerZ, laneCentre, hAt);
          emitTurnArrow(positions, colors, other, centerX, centerZ, laneCentre, hAt);
        };
        if (hasVertical && isArrowTile(z)) paint(RoadFlow.South, RoadFlow.North);
        if (hasHorizontal && isArrowTile(x)) paint(RoadFlow.East, RoadFlow.West);
      }

      // Lane-use arrows on the last tile before a junction: what each lane of
      // the approach is allowed to do, painted from its movement set. A
      // single-lane approach does everything and is left unmarked, which is also
      // what MUTCD 3D.06 ¶01 says of one at a circular intersection.
      // A turn bay with storage longer than a tile carries its arrow again at
      // the head of the storage, in the bay lane alone.
      const atStopLine = approach?.distance === 0;
      if (
        approach &&
        (atStopLine || approach.storageHead) &&
        plan.solid.length + plan.dashed.length > 0
      ) {
        const approachToward = approach.toward;
        const { vertical, ahead, leftSign } = approachAxis(approachToward);
        // Which lanes a driver arrives in — the same question the stop line
        // across this approach asks, answered in one place for both.
        const runsToward = flow === RoadFlow.None || flow === approachToward;
        const approaching = approachingLanes(crossSection, own, runsToward, leftSign);
        if (approaching.length >= 2) {
          // Ordered from the driver's left, which is the order the movement sets
          // come in: the dedicated left first, the dedicated right last.
          const ordered = [...approaching].sort(
            (a, b) => b.centre * leftSign - a.centre * leftSign,
          );
          // Painted from what the arm is ALLOWED to do: a banned turn leaves
          // the lane that offered it with no arrow, which is how a driver
          // reads a restriction off the ground. Where the approach carries a
          // pocket, the lane against the centreline is the left turn's alone.
          // The derived sets, then whatever the player has said about a lane
          // of their own. An arrow is painted from the movement set and
          // nothing else, so a lane set to turn only loses its through head.
          const movements = resolveLaneMovements(
            approach.pocket
              ? pocketLaneMovements(ordered.length, approach.allowed)
              : laneMovementsFor(ordered.length, approach.allowed),
            approach.laneAllowed,
            approach.allowed,
          );
          // Back from the stop line when it stands on this tile.
          const standing = neighborHalves.reach;
          const stopReach = !standing
            ? 0
            : approachToward === RoadFlow.North
              ? standing.n
              : approachToward === RoadFlow.East
                ? standing.e
                : approachToward === RoadFlow.South
                  ? standing.s
                  : standing.w;
          // At the head of the storage the arrow stands just inside the tile's
          // far edge, where the taper ends.
          const shift = atStopLine
            ? ahead * (TILE_HALF - LANE_ARROW_SETBACK_M - stopReach)
            : -ahead * (TILE_HALF - LANE_ARROW_SETBACK_M);
          for (let i = 0; i < ordered.length; i++) {
            if (!atStopLine && i !== 0) continue;
            emitLaneUseArrow(
              positions,
              colors,
              vertical,
              vertical ? centerX : centerX + shift,
              vertical ? centerZ + shift : centerZ,
              ordered[i]!.centre,
              ahead,
              movements[i] ?? Movement.Through,
              hAt,
            );
          }
        }
      }

      // The merge arrow at the head of a taper: the lane that is about to run
      // out carries one arrow bending into the lane beside it, which is how a
      // driver is told to move over before the lane does it for them. Only the
      // half driving TOWARD the drop is losing anything — the other half is
      // gaining a lane, and nobody needs telling about that.
      // It stands at the tile's back edge, which is drawn at this tile's own
      // section, so it sits in the lane as wide as it is there rather than
      // at the front, where the lane has narrowed by another tile's closing.
      if (narrowing && narrowing.remaining === narrowing.length - 1 && plan.solid.length > 0) {
        const { vertical, ahead, leftSign } = approachAxis(narrowing.toward);
        const lanes = travelLanes(crossSection);
        const oneWay = lanes.length > 0 && lanes.every((l) => l.flow === lanes[0]?.flow);
        const onTheRight = (l: { centre: number }): boolean => l.centre * leftSign < 0;
        const towardUs = travelLanes(own).find(onTheRight)?.flow;
        const runsToward = flow === RoadFlow.None || flow === narrowing.toward;
        const closing = oneWay
          ? runsToward !== runsAgainstDrawing(crossSection)
            ? lanes
            : []
          : lanes.filter((l) => (towardUs ? l.flow === towardUs : onTheRight(l)));
        // The kerbside lane is the one that closes, and the lane it merges
        // into is on the driver's left.
        const outermost = closing.reduce<{ centre: number } | undefined>(
          (far, l) => (!far || Math.abs(l.centre) > Math.abs(far.centre) ? l : far),
          undefined,
        );
        if (outermost && closing.length >= 2) {
          const shift = -ahead * (TILE_HALF - LANE_ARROW_SETBACK_M);
          emitLaneUseArrow(
            positions,
            colors,
            vertical,
            vertical ? centerX : centerX + shift,
            vertical ? centerZ + shift : centerZ,
            outermost.centre,
            ahead,
            Movement.Left,
            hAt,
          );
        }
      }

      // The neutral area. A motorway does not unpave a lane to close it — the
      // tarmac is the recovery a driver who misses the taper needs — so the
      // edge line moves in and the strip it leaves behind is hatched. Both
      // halves of a two-way road lose their kerbside lane, so both get one,
      // each sloping the way its own traffic goes.
      if (narrowing && paintsGore(own.class)) {
        const { vertical, ahead, leftSign } = approachAxis(narrowing.toward);
        const paintedHalf = carriagewayWidth(painted) / 2;
        const lanes = travelLanes(painted);
        const oneWay = lanes.length > 0 && lanes.every((l) => l.flow === lanes[0]?.flow);
        const runsToward = flow === RoadFlow.None || flow === narrowing.toward;
        for (const side of [-1, 1] as const) {
          // The strip belongs to the traffic beside it. Heading for the drop,
          // the driver's kerb is the side opposite their left; on a two-way
          // road the other kerb is the other direction's.
          const towardDrop = oneWay
            ? runsToward !== runsAgainstDrawing(painted)
            : side === -leftSign;
          emitNeutralArea(
            positions,
            colors,
            vertical,
            centerX,
            centerZ,
            side * paintedHalf,
            side * coreHalf,
            (towardDrop ? ahead : -ahead) as 1 | -1,
            hAt,
            // Diagonals on a shoulder take the colour of the edge line beside
            // them: yellow along the left edge of a divided or one-way carriageway.
            paintOf(outermostLine(plan, side) ?? { at: 0, color: 'white' }),
          );
        }
      }

      // One-Way direction arrows: every ARROW_PERIOD_TILES-th tile by GLOBAL
      // coordinate along the flow axis, pointing the way the road was drawn.
      // A road laid before its direction was stored points low->high, which is
      // the way it has always been drawn and the way it is still routed.
      // One arrow lies in each lane, centred on it. The tile before a junction
      // carries the junction's lane-use arrows instead, so it gets no run arrow.
      if (tier === RoadTier.OneWay && !atStopLine) {
        for (const lane of travelLanes(crossSection)) {
          if (hasVertical && isArrowTile(z))
            emitLaneUseArrow(
              positions,
              colors,
              true,
              centerX,
              centerZ,
              lane.centre,
              flow === RoadFlow.North ? -1 : 1,
              Movement.Through,
              hAt,
            );
          if (hasHorizontal && isArrowTile(x))
            emitLaneUseArrow(
              positions,
              colors,
              false,
              centerX,
              centerZ,
              lane.centre,
              flow === RoadFlow.West ? -1 : 1,
              Movement.Through,
              hAt,
            );
        }
      }
    }

    // Proper intersections: each connected arm of a junction tile gets its
    // own stop line + zebra crosswalk. Corner tiles (popcount 2, non-collinear)
    // are NOT junctions by this gate and keep their plain suppression/marking
    // behavior above.
    if (isJunction) {
      // Measured inward from the TILE edge, which is where the approach
      // actually reaches the junction, rather than outward from the box.
      // An arm's paint is as wide as THAT ARM's carriageway, not as wide as
      // the junction: a stop line across a side street is the width of the
      // side street, and painting it the width of the avenue it meets makes a
      // box round the junction instead of a bar across a road. It is the width
      // the arm is drawn at, which is as far as the asphalt goes.
      const paintHalf = (drawn: number, reported: number): number =>
        reported > 0 ? Math.min(drawn, reported) : drawn;
      type Arm = [ArmSide, number, boolean, number, ApproachSpan, boolean];
      // The other half of the road across its middle is not an arm to stop
      // at or walk over: it is the same road.
      const approach = approaches!;
      const armAt: Arm[] = [
        ['n', paintHalf(halfN, neighborHalves.n), true, -edgeZ(-1), approach.n, seamAt.z === -1],
        ['s', paintHalf(halfS, neighborHalves.s), true, edgeZ(1), approach.s, seamAt.z === 1],
        ['e', paintHalf(halfE, neighborHalves.e), false, edgeX(1), approach.e, seamAt.x === 1],
        ['w', paintHalf(halfW, neighborHalves.w), false, -edgeX(-1), approach.w, seamAt.x === -1],
      ];
      const paintedHalf = { n: halfN, e: halfE, s: halfS, w: halfW };
      /**
       * How far across the arm, from its centre, a crossing reaches on one
       * side: the arm's kerb line, plus however far the kerb return bulges
       * out from it at the crossing's far edge, so the bars meet the kerb.
       * Where the road across that corner is crossed too, the two crossings
       * would share the corner, so this one stops short of the other.
       */
      const reachAt = (
        side: ArmSide,
        vertical: boolean,
        armSign: 1 | -1,
        across: 1 | -1,
        far: number,
      ): number => {
        const kerb = paintedHalf[side];
        const cross: ArmSide = vertical ? (across > 0 ? 'e' : 'w') : across > 0 ? 's' : 'n';
        if (!legOf[cross] || rampNode) return kerb;
        const crossHalf = paintedHalf[cross];
        const r = vertical
          ? cornerRadius(kerb, crossHalf, across, armSign)
          : cornerRadius(crossHalf, kerb, armSign, across);
        const t = Math.max(0, far - crossHalf);
        const bulge = r > 0 && t < r ? r - Math.sqrt(r * r - (r - t) * (r - t)) : 0;
        const shared = junctionArmPaint(arms, cross).crossed
          ? crossingOf(cross).crosswalkNear - CROSSING_CORNER_CLEAR_M
          : Infinity;
        return Math.min(kerb + bulge, shared);
      };
      // Which way along the arm's crossing the partner half lies, when it does.
      const partnerToward = (vertical: boolean): 1 | -1 | 0 => {
        if (vertical) return partner === 'e' ? 1 : partner === 'w' ? -1 : 0;
        return partner === 's' ? 1 : partner === 'n' ? -1 : 0;
      };
      for (const [side, half, vertical, edge, approaching, seam] of armAt) {
        if (seam || side === partner) continue;
        const paint = junctionArmPaint(arms, side);
        if (!paint.stops && !paint.crossed) continue;
        const layout = crossingOf(side);
        const armSign: 1 | -1 = edge < 0 ? -1 : 1;
        const toward = partnerToward(vertical);
        // Half of an undivided corridor shares its middle edge with the other
        // half, so a crossing over its arm is one run from this half's outer
        // kerb to the other's, anchored on that edge so both halves lay the same
        // bars and the one stop line never crosses it.
        const seamAcross = vertical ? seamAt.x : seamAt.z;
        let span: CrossingSpan;
        if (toward === 0 && seamAcross !== 0) {
          const seamLocal = seamAcross * (vertical ? edgeX(seamAcross) : edgeZ(seamAcross));
          const outer = reachAt(
            side,
            vertical,
            armSign,
            (seamAcross > 0 ? -1 : 1) as 1 | -1,
            layout.crosswalkFar,
          );
          span =
            seamAcross > 0
              ? {
                  lo: -outer,
                  hi: seamLocal + outer,
                  own: { lo: -Infinity, hi: seamLocal },
                }
              : {
                  lo: seamLocal - outer,
                  hi: outer,
                  own: { lo: seamLocal, hi: Infinity },
                };
        } else if (toward === 0) {
          span = {
            lo: -reachAt(side, vertical, armSign, -1, layout.crosswalkFar),
            hi: reachAt(side, vertical, armSign, 1, layout.crosswalkFar),
          };
        } else {
          // Over a median opening the crossing is one run from this half's
          // outer kerb to the other's, shared between the two tiles.
          const reach =
            2 * TILE_HALF +
            reachAt(side, vertical, armSign, -toward as 1 | -1, layout.crosswalkFar);
          span =
            toward > 0
              ? {
                  lo: -(reach - 2 * TILE_HALF),
                  hi: reach,
                  own: { lo: -Infinity, hi: TILE_HALF },
                }
              : {
                  lo: -reach,
                  hi: reach - 2 * TILE_HALF,
                  own: { lo: -TILE_HALF, hi: Infinity },
                };
        }
        // Where the crossing meets this arm's own kerb it ends in a kerb ramp;
        // an end at a median opening or an undivided corridor's shared edge is
        // the other half's to ramp.
        if (paint.crossed) {
          const kerb = paintedHalf[side];
          const kerbs = [span.lo, span.hi].filter((end) => Math.abs(Math.abs(end) - kerb) < 1e-6);
          ramps.push(
            ...crossingRamps({
              vertical,
              armSign,
              centre: { x: centerX, z: centerZ },
              near: layout.crosswalkNear,
              far: layout.crosswalkFar,
              kerbs,
              footwayWidth: footwayAcross,
            }),
          );
        }
        emitJunctionArmMarkings(
          positions,
          colors,
          vertical,
          centerX,
          centerZ,
          half,
          (d: number): number => armSign * d,
          hAt,
          paint.crossed,
          paint.stops,
          layout,
          span,
          approaching,
        );
      }

      // A bike lane runs on into the junction, its green and its lines, up to
      // where the intersection begins for it: the crossing over its arm, the
      // stop line across its own lanes, or else the point where its kerb
      // starts to turn the corner (MUTCD 9E.02). The outermost line on its
      // side is carried round the corner already, with the kerb return.
      if (breaksMarkings && control !== 'roundabout') {
        const legs = { n: legN, e: legE, s: legS, w: legW };
        const plans = { n: planN, e: planE, s: planS, w: planW };
        const halves = { n: halfN, e: halfE, s: halfS, w: halfW };
        const bikeEnds = new Map<
          string,
          { start: number; band: { from: number; to: number }; plan: MarkingPlan; mouth: boolean }
        >();
        for (const [side, , vertical, edge, approaching, seam] of armAt) {
          const armPlanHere = plans[side];
          if (seam || !legs[side] || !armPlanHere) continue;
          const bikes = armPlanHere.bands.filter((b) => b.kind === 'bike');
          if (bikes.length === 0) continue;
          const paint = junctionArmPaint(arms, side);
          const depth = Math.abs(edge) - coreHalf;
          const layout = crossingOf(side);
          const armSign: 1 | -1 = edge < 0 ? -1 : 1;
          for (const band of bikes) {
            const across: 1 | -1 = band.from + band.to < 0 ? -1 : 1;
            const turns = vertical ? (across > 0 ? legE : legW) : across > 0 ? legS : legN;
            const otherHalf = vertical ? (across > 0 ? halfE : halfW) : across > 0 ? halfS : halfN;
            let limit = depth;
            if (turns) {
              const r = vertical
                ? cornerRadius(halves[side], otherHalf, across, armSign)
                : cornerRadius(otherHalf, halves[side], armSign, across);
              limit = Math.abs(edge) - (otherHalf + r);
            }
            if (paint.crossed) limit = Math.min(limit, Math.abs(edge) - layout.crosswalkFar);
            const arrives =
              !!approaching && (across > 0 ? approaching.to > 0.5 : approaching.from < -0.5);
            if (paint.stops && arrives)
              limit = Math.min(limit, Math.abs(edge) - layout.stopLineFar);
            // The lane can be carried on from the box's edge, the crossing
            // road's kerb line, which lies behind any crossing and stop line.
            bikeEnds.set(`${side}${across}`, {
              start: layout.boxEdge,
              band,
              plan: armPlanHere,
              mouth: turns,
            });
            if (limit <= 1e-6) continue;
            const a0 = Math.min(edge, edge - armSign * limit);
            const a1 = Math.max(edge, edge - armSign * limit);
            if (vertical) {
              pushLocalRect(
                positions,
                colors,
                centerX,
                centerZ,
                band.from,
                band.to,
                a0,
                a1,
                LANE_TINT_Y_OFFSET,
                BIKE_LANE_PAINT_COLOR,
                hAt,
              );
            } else {
              pushLocalRect(
                positions,
                colors,
                centerX,
                centerZ,
                a0,
                a1,
                band.from,
                band.to,
                LANE_TINT_Y_OFFSET,
                BIKE_LANE_PAINT_COLOR,
                hAt,
              );
            }
            const outer = outermostLine(armPlanHere, across);
            for (const line of armPlanHere.solid) {
              if (line === outer) continue;
              if (line.at < band.from - 2 * PAINT_HALF_WIDTH_M) continue;
              if (line.at > band.to + 2 * PAINT_HALF_WIDTH_M) continue;
              pushMarkingRun(
                positions,
                colors,
                vertical,
                centerX,
                centerZ,
                line.at,
                line.at,
                a0,
                a1,
                hAt,
                paintOf(line),
              );
            }
          }
        }
        // Where the lane continues on the far side of the box it is carried
        // through between dotted lines of the same width, with its colour only
        // across the lane between each pair of dashes; the gaps stay bare and
        // nothing solid crosses the box.
        const carried = (first: 'n' | 'w', second: 's' | 'e', across: -1 | 1) => {
          const a = bikeEnds.get(`${first}${across}`);
          const b = bikeEnds.get(`${second}${across}`);
          // Dotted lines cross an arm's mouth only; past a side with no arm
          // the lane is the plain one, drawn whole by the through road.
          if (!a || !b || !a.mouth) return null;
          const travelEdge = across > 0 ? a.band.from : a.band.to;
          const kerbEdge = across > 0 ? a.band.to : a.band.from;
          const travelLine =
            a.plan.solid.find((l) => Math.abs(l.at - travelEdge) <= 2 * PAINT_HALF_WIDTH_M)?.at ??
            travelEdge;
          const kerbLine = kerbEdge - across * PAINT_HALF_WIDTH_M;
          return { a, b, travelLine, kerbLine };
        };
        // Where each carried lane lies across the box, so the lane crossing it
        // can stop short of it: no mark of one lies inside the other.
        const footprints = { vertical: [] as [number, number][], across: [] as [number, number][] };
        for (const [first, second, key] of [
          ['n', 's', 'vertical'],
          ['w', 'e', 'across'],
        ] as const) {
          for (const across of [-1, 1] as const) {
            const lane = carried(first, second, across);
            if (!lane) continue;
            footprints[key].push([
              Math.min(lane.travelLine, lane.kerbLine) - PAINT_HALF_WIDTH_M,
              Math.max(lane.travelLine, lane.kerbLine) + PAINT_HALF_WIDTH_M,
            ]);
          }
        }
        for (const [first, second, vertical] of [
          ['n', 's', true],
          ['w', 'e', false],
        ] as const) {
          const crossing = vertical ? footprints.across : footprints.vertical;
          for (const across of [-1, 1] as const) {
            const lane = carried(first, second, across);
            if (!lane) continue;
            const { a, b, travelLine, kerbLine } = lane;
            const span = a.start + b.start;
            const count = Math.floor((span + DOTTED_GAP_M) / (DOTTED_SEGMENT_M + DOTTED_GAP_M));
            if (count < 1) continue;
            const used = count * DOTTED_SEGMENT_M + (count - 1) * DOTTED_GAP_M;
            const first0 = -a.start + (span - used) / 2;
            for (let k = 0; k < count; k++) {
              const s0 = first0 + k * (DOTTED_SEGMENT_M + DOTTED_GAP_M);
              if (crossing.some(([lo, hi]) => s0 < hi && s0 + DOTTED_SEGMENT_M > lo)) continue;
              for (const at of [travelLine, kerbLine]) {
                pushMarkingRun(
                  positions,
                  colors,
                  vertical,
                  centerX,
                  centerZ,
                  at,
                  at,
                  s0,
                  s0 + DOTTED_SEGMENT_M,
                  hAt,
                  MARKING_COLOR,
                );
              }
              const g0 = s0;
              const g1 = s0 + DOTTED_SEGMENT_M;
              const c0 = Math.min(travelLine, kerbLine) + PAINT_HALF_WIDTH_M;
              const c1 = Math.max(travelLine, kerbLine) - PAINT_HALF_WIDTH_M;
              if (vertical)
                pushLocalRect(
                  positions,
                  colors,
                  centerX,
                  centerZ,
                  c0,
                  c1,
                  g0,
                  g1,
                  LANE_TINT_Y_OFFSET,
                  BIKE_LANE_PAINT_COLOR,
                  hAt,
                );
              else
                pushLocalRect(
                  positions,
                  colors,
                  centerX,
                  centerZ,
                  g0,
                  g1,
                  c0,
                  c1,
                  LANE_TINT_Y_OFFSET,
                  BIKE_LANE_PAINT_COLOR,
                  hAt,
                );
            }
          }
        }
      }

      if (control === 'roundabout') {
        emitRoundaboutIsland(positions, colors, centerX, centerZ, hAt);
        // Every entry yields, which is the one place a give-way may face all
        // of them (MUTCD 2B.10 ¶06). The triangles point at the driver, so
        // they sit toward the tile edge the approach arrives from.
        const yieldArm = (vertical: boolean, sign: 1 | -1): void => {
          const edge = sign * TILE_HALF;
          emitYieldLine(
            positions,
            colors,
            centerX,
            centerZ,
            vertical,
            edge - sign * (ROUNDABOUT_YIELD_SETBACK_M + YIELD_TRIANGLE_HEIGHT_M),
            edge - sign * ROUNDABOUT_YIELD_SETBACK_M,
            coreHalf,
            hAt,
          );
        };
        if (hasN) yieldArm(true, -1);
        if (hasS) yieldArm(true, 1);
        if (hasE) yieldArm(false, 1);
        if (hasW) yieldArm(false, -1);
      }
    }
  }

  // Avenue median / highway divider: straight runs
  // only — breaks automatically at corners/junctions via the eligibility
  // gates above. Spans the same "extend to tile edge on a connected side,
  // stop at the core edge on a dead end" rule as the lane markings, so it
  // never overruns into a sidewalk/shoulder curb quad.
  if (medianEligible || dividerEligible) {
    const vertical = hasVertical;
    const lo = vertical ? (legN ? -TILE_HALF : -reachN) : legW ? -TILE_HALF : -reachW;
    const hi = vertical ? (legS ? TILE_HALF : reachS) : legE ? TILE_HALF : reachE;
    if (medianEligible) {
      const atLo = medianEnd(vertical ? 'n' : 'w', vertical ? legN : legW, true);
      const atHi = medianEnd(vertical ? 's' : 'e', vertical ? legS : legE, true);
      const shared = medianAt.x + medianAt.z;
      // The island is drawn once, by the half whose inner edge is its low side.
      if (shared >= 0) {
        emitAvenueMedian(
          positions,
          colors,
          centerX,
          centerZ,
          vertical,
          { lo: lo + atLo.tip, hi: hi - atHi.tip },
          hAt,
          shared === 0 ? medianHalf : islandHalf,
          shared === 0 ? medianOffsetOf(crossSection) : islandCentre,
          { lo: atLo.end, hi: atHi.end },
          shared > 0
            ? {
                lo: islandAtSeam(vertical ? 'n' : 'w', atLo.end.nose),
                hi: islandAtSeam(vertical ? 's' : 'e', atHi.end.nose),
              }
            : undefined,
        );
        // Tarmac lies under the corners the island's rounded nose leaves
        // square, which is where the road runs on round it.
        if (shared > 0) {
          const across = [islandLow, islandHigh];
          const nosed: Array<[number, number]> = [];
          if (atLo.end.nose) nosed.push([lo + atLo.tip, lo + atLo.tip + islandHalf]);
          if (atHi.end.nose) nosed.push([hi - atHi.tip - islandHalf, hi - atHi.tip]);
          for (const [from, to] of nosed) {
            pushLocalRect(
              positions,
              colors,
              centerX,
              centerZ,
              vertical ? across[0]! : from,
              vertical ? across[1]! : to,
              vertical ? from : across[0]!,
              vertical ? to : across[1]!,
              ROAD_Y_OFFSET,
              plateColor,
              hAt,
            );
          }
        }
      }
    } else emitHighwayDivider(positions, colors, centerX, centerZ, vertical, { lo, hi }, hAt);
  }
  // A reservation is the guideway's column line, kerbed as a median over its
  // own span and broken where the median would be: at corners and junctions.
  if (reservation && (alone || isStraightRunMask(mask))) {
    const vertical = hasVertical;
    const lo = vertical ? (legN ? -TILE_HALF : -reachN) : legW ? -TILE_HALF : -reachW;
    const hi = vertical ? (legS ? TILE_HALF : reachS) : legE ? TILE_HALF : reachE;
    emitAvenueMedian(
      positions,
      colors,
      centerX,
      centerZ,
      vertical,
      { lo, hi },
      hAt,
      (reservation.to - reservation.from) / 2,
      (reservation.from + reservation.to) / 2,
    );
  }

  // Rounded roads: a half-disc cap on a dangling stub's dead end, and one on
  // each end of a lone tile, which is a stub facing both ways at once. Never
  // fires for a straight run (popcount 2, collinear) or any junction
  // (popcount >= 3) — the core/extension/corner-fill scheme never produces a
  // stray 90° corner in those cases (a 3+-connection box always covers the
  // full tile except a clean straight curb cut on its one missing side).
  const endCaps: Array<[boolean, 1 | -1]> = [];
  if (capN) endCaps.push([true, -1]);
  if (capS) endCaps.push([true, 1]);
  if (capW) endCaps.push([false, -1]);
  if (capE) endCaps.push([false, 1]);
  const capReach = capDepthFor(coreHalf, alone);
  for (const [vertical, outwardSign] of endCaps) {
    const side = vertical ? (outwardSign < 0 ? 'n' : 's') : outwardSign < 0 ? 'w' : 'e';
    if (squareOn(true, side)) {
      // Closed square: the kerb runs straight across the end, the width of the
      // road and its two flank kerbs.
      if (spec.hasCurbs && kerbBand > 0) {
        const span = coreHalf + kerbBand;
        const [from, to] =
          outwardSign > 0 ? [TILE_HALF - kerbBand, TILE_HALF] : [-TILE_HALF, kerbBand - TILE_HALF];
        pushLocalRect(
          positions,
          colors,
          centerX,
          centerZ,
          vertical ? -span : from,
          vertical ? span : to,
          vertical ? from : -span,
          vertical ? to : span,
          CURB_Y_OFFSET,
          SIDEWALK_COLOR,
          hAt,
        );
      }
      continue;
    }
    const pivot = endGround ? TILE_HALF : coreHalf;
    // Half-circle asphalt cap, then the curb ring last (tests rely on the curb
    // ring being the final quads emitted).
    emitEndCap(
      positions,
      colors,
      centerX,
      centerZ,
      coreHalf,
      capReach,
      vertical,
      outwardSign,
      plateColor,
      hAt,
      pivot,
    );
    // Curb/sidewalk ring hugging the cap's
    // rounded perimeter (see emitEndCapCurb) — additive over the plain
    // straight curb quads above, never gated out except where this tier has
    // no curbs at all (Gravel/Alley bare shoulder).
    if (spec.hasCurbs) {
      emitEndCapCurb(
        positions,
        colors,
        centerX,
        centerZ,
        coreHalf,
        capReach,
        armDepth,
        vertical,
        outwardSign,
        SIDEWALK_COLOR,
        hAt,
        pivot,
      );
    }
    // Lane markings wrap the rounded end too (e.g. highway edge lines follow the
    // curb around), so the paint doesn't stop dead at the cap base.
    if (spec.paved) {
      emitEndCapMarkings(
        positions,
        colors,
        plan,
        centerX,
        centerZ,
        coreHalf,
        capReach,
        vertical,
        outwardSign,
        hAt,
        pivot,
      );
    }
  }
  // Turn tiles are fully drawn by emitCurvedTurn (curved carriageway + curved
  // sidewalks) near the top of this function — no dead-end cap here.

  // Paved -> dirt transition: a tapered grey->tan band on any connected edge
  // whose neighbor is an unpaved gravel road, so the two flow together. Only
  // the paved side emits it (gravel has no seam logic), so it's never doubled.
  // A junction box meets the gravel at a straight joint: the road keeps its
  // own width to the box, so there is no band to blend.
  if (spec.paved && !isJunction) {
    const gravelHalf = TILE_METERS * GRAVEL_HALF_WIDTH_FRACTION;
    const seam = (edgeSign: 1 | -1, vertical: boolean): void =>
      emitGravelSeam(
        positions,
        colors,
        centerX,
        centerZ,
        // A gravel road meeting a junction keeps its own width to the box: the
        // surface changes along it, the road does not funnel.
        isJunction ? gravelHalf : coreHalf,
        gravelHalf,
        edgeSign,
        vertical,
        plateColor,
        hAt,
      );
    if (hasN && neighbors.n === RoadTier.Gravel) seam(-1, true);
    if (hasS && neighbors.s === RoadTier.Gravel) seam(1, true);
    if (hasE && neighbors.e === RoadTier.Gravel) seam(1, false);
    if (hasW && neighbors.w === RoadTier.Gravel) seam(-1, false);
  }

  return { positions, colors, ramps };
}

/** The kerb face, a shade darker than the footway it holds up. */
export const KERB_FACE_COLOR: readonly [number, number, number] = [
  SIDEWALK_COLOR[0] * 0.8,
  SIDEWALK_COLOR[1] * 0.8,
  SIDEWALK_COLOR[2] * 0.8,
];

/** One chunk lay as the dev probe reads it: which chunk, whether its buffers came out as they were, and who asked. */
interface LayEntry {
  chunk: number;
  ms: number;
  unchanged: boolean;
  by: string;
}

/** The probe's list of chunk lays, where a page has set one; dev builds only. */
function layLog(): LayEntry[] | undefined {
  return (globalThis as { __roadLays?: LayEntry[] }).__roadLays;
}

/** Whether two chunk geometries hold the same positions and colours. */
function sameBuffers(a?: THREE.BufferGeometry, b?: THREE.BufferGeometry): boolean {
  if (!a || !b) return !a && !b;
  return ['position', 'color'].every((name) => {
    const x = a.getAttribute(name).array;
    const y = b.getAttribute(name).array;
    return x.length === y.length && x.every((v, i) => v === y[i]);
  });
}

/** Keeps a corner's millimetre coordinates positive, and the span one axis of them is packed into. */
const CORNER_KEY_OFFSET = 1 << 20;
const CORNER_KEY_SPAN = 1 << 24;
/** One corner number's span in an edge's key: far beyond the corners one tile has. */
const EDGE_KEY_SPAN = 1 << 26;

/**
 * Closes the step from the carriageway up to the footway: a vertical face
 * under every free edge of a footway triangle, from the footway's height down
 * to the carriageway's. An edge another footway triangle shares is no free
 * edge, and an edge lying on the tile's own boundary is where the next tile's
 * footway takes over. Without it the footway floats over open ground and the
 * terrain shows through the gap at a low angle.
 */
function addKerbFaces(
  positions: number[],
  colors: number[],
  tileX: number,
  tileZ: number,
  hAt: (x: number, z: number) => number,
): void {
  // A corner is known by its position to the millimetre, as one number; an
  // edge by the numbers its two corners were given in order of first sight.
  const cornerIds = new Map<number, number>();
  const cornerId = (x: number, z: number): number => {
    const at = (Math.round(x * 1000) + CORNER_KEY_OFFSET) * CORNER_KEY_SPAN;
    const key = at + Math.round(z * 1000) + CORNER_KEY_OFFSET;
    let id = cornerIds.get(key);
    if (id === undefined) {
      id = cornerIds.size;
      cornerIds.set(key, id);
    }
    return id;
  };
  const edgeKey = (from: number, to: number): number => from * EDGE_KEY_SPAN + to;
  const isFootway = (i: number): boolean => {
    for (let k = 0; k < 3; k++) {
      const v = (i + k) * 3;
      if (
        Math.abs(colors[v]! - SIDEWALK_COLOR[0]) > 1e-6 ||
        Math.abs(colors[v + 1]! - SIDEWALK_COLOR[1]) > 1e-6 ||
        Math.abs(colors[v + 2]! - SIDEWALK_COLOR[2]) > 1e-6 ||
        Math.abs(positions[v + 1]! - hAt(positions[v]!, positions[v + 2]!) - CURB_Y_OFFSET) > 1e-6
      ) {
        return false;
      }
    }
    return true;
  };
  const tris: number[] = [];
  // The corner number of each footway triangle's three vertices, in order.
  const triCorners: number[] = [];
  const edges = new Set<number>();
  for (let i = 0; i + 2 < positions.length / 3; i += 3) {
    if (!isFootway(i)) continue;
    tris.push(i);
    const first = triCorners.length;
    for (let k = 0; k < 3; k++) {
      const a = (i + k) * 3;
      triCorners.push(cornerId(positions[a]!, positions[a + 2]!));
    }
    for (let k = 0; k < 3; k++) {
      edges.add(edgeKey(triCorners[first + k]!, triCorners[first + ((k + 1) % 3)]!));
    }
  }
  const x0 = tileX * TILE_METERS;
  const z0 = tileZ * TILE_METERS;
  const onBoundary = (ax: number, az: number, bx: number, bz: number): boolean =>
    [x0, x0 + TILE_METERS].some((e) => Math.abs(ax - e) < 1e-6 && Math.abs(bx - e) < 1e-6) ||
    [z0, z0 + TILE_METERS].some((e) => Math.abs(az - e) < 1e-6 && Math.abs(bz - e) < 1e-6);
  for (let t = 0; t < tris.length; t++) {
    const i = tris[t]!;
    for (let k = 0; k < 3; k++) {
      const a = (i + k) * 3;
      const b = (i + ((k + 1) % 3)) * 3;
      const c = (i + ((k + 2) % 3)) * 3;
      const reverse = edgeKey(triCorners[t * 3 + ((k + 1) % 3)]!, triCorners[t * 3 + k]!);
      if (edges.has(reverse)) continue;
      const [ax, az, bx, bz] = [positions[a]!, positions[a + 2]!, positions[b]!, positions[b + 2]!];
      if (onBoundary(ax, az, bx, bz)) continue;
      const length = Math.hypot(bx - ax, bz - az);
      if (length < 1e-6) continue;
      // Outward is the edge's normal away from the triangle's third corner.
      let nx = -(bz - az) / length;
      let nz = (bx - ax) / length;
      if (nx * (positions[c]! - ax) + nz * (positions[c + 2]! - az) > 0) {
        nx = -nx;
        nz = -nz;
      }
      const foot = (px: number, pz: number): [number, number, number] => [
        px,
        hAt(px, pz) + ROAD_Y_OFFSET,
        pz,
      ];
      const corners: Array<[number, number, number]> = [
        [ax, positions[a + 1]!, az],
        foot(ax, az),
        foot(bx, bz),
        [bx, positions[b + 1]!, bz],
      ];
      for (const [p, q, r] of [
        [corners[0]!, corners[1]!, corners[2]!],
        [corners[0]!, corners[2]!, corners[3]!],
      ] as const) {
        // Wound so the face's front points outward.
        const facing =
          ((q[1] - p[1]) * (r[2] - p[2]) - (q[2] - p[2]) * (r[1] - p[1])) * nx +
          ((q[0] - p[0]) * (r[1] - p[1]) - (q[1] - p[1]) * (r[0] - p[0])) * nz;
        for (const v of facing >= 0 ? [p, q, r] : [p, r, q]) {
          pushVertex(positions, colors, v[0], v[1], v[2], KERB_FACE_COLOR);
        }
      }
    }
  }
}

/**
 * One tile's road surface as triangles: its carriageway, footways, markings
 * and everything laid on them, and the kerb face that closes each footway's edge.
 */
export function roadTileVertices(
  ...args: Parameters<typeof roadTileSurfaces>
): ReturnType<typeof roadTileSurfaces> {
  const mesh = roadTileSurfaces(...args);
  addKerbFaces(mesh.positions, mesh.colors, args[0], args[1], args[4]);
  // The ramps cut into the footway are this junction's own and those of a
  // junction beside it whose crossing spills onto the tile.
  const cut = [...mesh.ramps, ...(args[7]?.spillRamps ?? [])];
  if (cut.length > 0) {
    cutKerbRamps(
      mesh.positions,
      mesh.colors,
      cut,
      {
        footway: SIDEWALK_COLOR,
        kerbFace: KERB_FACE_COLOR,
        footwayY: CURB_Y_OFFSET,
        roadY: ROAD_Y_OFFSET,
      },
      args[4],
    );
  }
  return mesh;
}

/**
 * How much of each end of a tile is sampled to say where a band sits there.
 * Short enough that a band easing across the tile reads differently at the two
 * ends, long enough to catch a lattice cell at each.
 */
const BAND_END_SLICE_FRACTION = 0.15;

/**
 * A continuous band across a tile: the ground it covers overall, and where it
 * sits at each END of the tile. `near` is the low end of the along axis and
 * `far` the high one; equal spans mean a band running straight, differing ones
 * a band easing across the road.
 */
export interface BandSpan {
  from: number;
  to: number;
  tris: number;
  near: { from: number; to: number };
  far: { from: number; to: number };
}

/** One triangle of the road soup, reduced to the ground it covers. */
interface TriBox {
  x0: number;
  x1: number;
  z0: number;
  z1: number;
}

/**
 * The continuous bands one colour lays across a tile, from the triangles that
 * make it up.
 *
 * The road surface is emitted as a lattice so it can follow the ground, so no
 * single triangle spans a tile and a band cannot be found by looking for one
 * that does. What distinguishes a band from a mark is coverage: a band's
 * across-position is paved from one end of the tile to the other, while a
 * dash, a stencil or a stop bar leaves gaps. So the tile is cut into strips at
 * every across-boundary the triangles introduce, each strip is asked how much
 * of the tile's length its own triangles actually cover, and the strips that
 * come back full are stitched into bands.
 *
 * That test is also what keeps a bicycle stencil from being read as part of
 * the edge line it lies across: the stencil is the same white, and overlaps
 * the line, but its strips are mostly empty along the tile.
 */
function bandsFromCoverage(
  boxes: readonly TriBox[],
  axis: 'x' | 'z',
  alongOrigin: number,
): BandSpan[] {
  const acrossLo = (b: TriBox): number => (axis === 'x' ? b.x0 : b.z0);
  const acrossHi = (b: TriBox): number => (axis === 'x' ? b.x1 : b.z1);
  const alongLo = (b: TriBox): number => (axis === 'x' ? b.z0 : b.x0);
  const alongHi = (b: TriBox): number => (axis === 'x' ? b.z1 : b.x1);

  const edges = [...new Set(boxes.flatMap((b) => [acrossLo(b), acrossHi(b)]))].sort(
    (a, c) => a - c,
  );
  const needed = TILE_METERS * BAND_FULL_LENGTH_FRACTION;
  const bands: { from: number; to: number; tris: number }[] = [];
  for (let i = 0; i + 1 < edges.length; i++) {
    const lo = edges[i]!;
    const hi = edges[i + 1]!;
    if (hi - lo <= BAND_MERGE_EPS_M) continue;
    // Only triangles spanning the WHOLE strip: one that merely clips its edge
    // belongs to the neighbouring strip and would lend it coverage it lacks.
    const spans = boxes.filter(
      (b) => acrossLo(b) <= lo + BAND_MERGE_EPS_M && acrossHi(b) >= hi - BAND_MERGE_EPS_M,
    );
    if (spans.length === 0) continue;
    const runs = spans.map((b) => [alongLo(b), alongHi(b)] as const).sort((a, c) => a[0] - c[0]);
    let covered = 0;
    let openFrom = runs[0]![0];
    let openTo = runs[0]![1];
    for (let k = 1; k < runs.length; k++) {
      const [rFrom, rTo] = runs[k]!;
      if (rFrom > openTo + BAND_MERGE_EPS_M) {
        covered += openTo - openFrom;
        openFrom = rFrom;
        openTo = rTo;
      } else if (rTo > openTo) {
        openTo = rTo;
      }
    }
    covered += openTo - openFrom;
    // Coverage is clamped to the tile: a band reaching past the seam into the
    // next tile must not be allowed to make up for a gap inside this one.
    const inside = Math.min(covered, TILE_METERS, alongOrigin + TILE_METERS - openFrom);
    if (inside < needed) continue;
    const last = bands[bands.length - 1];
    if (last && lo - last.to <= BAND_MERGE_EPS_M) {
      last.to = hi;
      last.tris += spans.length;
    } else {
      bands.push({ from: lo, to: hi, tris: spans.length });
    }
  }

  // Where each band sits at the two ENDS of the tile, not just overall.
  //
  // A band that runs straight measures the same at both; one that is easing
  // across the road — a centreline stepping aside for a turn pocket, a kerb
  // opening into a flare — does not. Without this a caller only ever sees the
  // band's full extent, which for a diagonal is its bounding box, and reads a
  // smooth taper as a tile that suddenly lays its paint somewhere else.
  const endSpan = (band: { from: number; to: number }, from: number, to: number) => {
    let lo = Infinity;
    let hi = -Infinity;
    for (const b of boxes) {
      if (acrossHi(b) < band.from - BAND_MERGE_EPS_M) continue;
      if (acrossLo(b) > band.to + BAND_MERGE_EPS_M) continue;
      if (alongHi(b) < from || alongLo(b) > to) continue;
      if (acrossLo(b) < lo) lo = acrossLo(b);
      if (acrossHi(b) > hi) hi = acrossHi(b);
    }
    return lo === Infinity ? null : { from: lo, to: hi };
  };
  const slice = TILE_METERS * BAND_END_SLICE_FRACTION;
  return bands.map((band) => {
    const near = endSpan(band, alongOrigin, alongOrigin + slice);
    const far = endSpan(band, alongOrigin + TILE_METERS - slice, alongOrigin + TILE_METERS);
    return {
      ...band,
      near: near ?? { from: band.from, to: band.to },
      far: far ?? { from: band.from, to: band.to },
    };
  });
}

// ---------------------------------------------------------------------------
// RoadMeshRenderer
// ---------------------------------------------------------------------------

interface ChunkEntry {
  tiles: Map<number, RoadTileDelta>;
  mesh: THREE.Mesh | null;
  /** The kerb ramps at the ends of the crossings the chunk's junctions paint. */
  ramps: KerbRamp[];
  /** Whether the chunk's last lay drew the stalls of a parking lane. */
  stalls: boolean;
}

function chunkKeyOf(x: number, z: number): number {
  const cx = Math.floor(x / CHUNK_TILES);
  const cz = Math.floor(z / CHUNK_TILES);
  return cz * CHUNKS_PER_SIDE + cx;
}

/**
 * The chunks holding a tile whose drawing can change with the road, or the
 * junction, on tile (x, z). A tile's cross-section is decided along its own run
 * out to `SECTION_REACH_TILES`, and the tile beside it bends its kerb and paint
 * to meet it, which is one tile further; a junction's legs, which decide the
 * bays its approaches earn, stand one tile off that run. So: that far along
 * both axes, and a tile either side of each. Given `hasRoad`, only the chunks
 * holding a road tile in that reach: a chunk that merely overlaps it reads
 * nothing of tile (x, z).
 */
export function chunksReading(
  x: number,
  z: number,
  hasRoad?: (tx: number, tz: number) => boolean,
): Set<number> {
  const reach = SECTION_REACH_TILES + 1;
  if (hasRoad) {
    const keys = new Set<number>();
    const visit = (tx: number, tz: number): void => {
      if (inBounds(tx, tz) && hasRoad(tx, tz)) keys.add(chunkKeyOf(tx, tz));
    };
    for (let along = -reach; along <= reach; along++) {
      for (let across = -1; across <= 1; across++) {
        visit(x + along, z + across);
        if (Math.abs(along) > 1) visit(x + across, z + along);
      }
    }
    return keys;
  }
  const keys = chunksOver(x - reach, z - 1, x + reach, z + 1);
  for (const key of chunksOver(x - 1, z - reach, x + 1, z + reach)) keys.add(key);
  return keys;
}

/** The chunks covering the tiles from (x0, z0) to (x1, z1) inclusive, clamped to the map. */
export function chunksOver(x0: number, z0: number, x1: number, z1: number): Set<number> {
  const chunkOf = (t: number): number =>
    Math.min(CHUNKS_PER_SIDE - 1, Math.max(0, Math.floor(t / CHUNK_TILES)));
  const keys = new Set<number>();
  for (let cz = chunkOf(z0); cz <= chunkOf(z1); cz++) {
    for (let cx = chunkOf(x0); cx <= chunkOf(x1); cx++) keys.add(cz * CHUNKS_PER_SIDE + cx);
  }
  return keys;
}

function localTileKeyOf(x: number, z: number): number {
  const localX = ((x % CHUNK_TILES) + CHUNK_TILES) % CHUNK_TILES;
  const localZ = ((z % CHUNK_TILES) + CHUNK_TILES) % CHUNK_TILES;
  return localZ * CHUNK_TILES + localX;
}

/** Simple trunk cylinder + canopy sphere, self-contained geometry. */
const MEDIAN_TREE_TRUNK_HEIGHT = 1.1;
const MEDIAN_TREE_TRUNK_RADIUS_TOP = 0.1;
const MEDIAN_TREE_TRUNK_RADIUS_BOTTOM = 0.14;
const MEDIAN_TREE_CANOPY_RADIUS = 0.55;
const MEDIAN_TREE_TRUNK_COLOR = 0x6b4a2f;
const MEDIAN_TREE_CANOPY_COLOR = 0x2f6b3a;

/** A warning pad's thickness, and how far it stands clear of the ramp under it. */
const KERB_PAD_THICKNESS_M = 0.02;
const KERB_PAD_CLEARANCE_M = 0.005;
const _padMatrix = new THREE.Matrix4();
const _padPosition = new THREE.Vector3();
const _padQuat = new THREE.Quaternion();
const _padScale = new THREE.Vector3(1, 1, 1);
const _xAxis = new THREE.Vector3(1, 0, 0);
const _zAxis = new THREE.Vector3(0, 0, 1);

const _treeMatrix = new THREE.Matrix4();
const _treePosition = new THREE.Vector3();
const _identityQuat = new THREE.Quaternion();
const _treeScale = new THREE.Vector3(1, 1, 1);

export class RoadMeshRenderer {
  private readonly scene: THREE.Scene;
  private readonly heightAt: (x: number, z: number) => number;
  private readonly overHeightAt: (wx: number, wz: number, cx: number, cz: number) => number;
  // Lit (Lambert) so the pavement receives cast shadows from cars, lamps and
  // buildings and shades with the sun; road faces are flat +Y, so daylight
  // reads nearly as uniform as the old unlit fill but now grounds its traffic.
  // The night tint rides a shader uniform, so every chunk reads the current
  // factor; a mutated material colour left a chunk drawn with the day value.
  private readonly nightFactorUniform = uniform(0);
  private readonly material = nightBodyMaterial(this.nightFactorUniform, { vertexColors: true });
  private readonly chunks = new Map<number, ChunkEntry>();
  /**
   * The same deltas the chunk maps hold, by `z * MAP_SIZE + x`, so a lookup of
   * the road beside a tile is one index. Written wherever a chunk's `tiles`
   * is, in apply().
   */
  private readonly ground: (RoadTileDelta | undefined)[] = new Array<RoadTileDelta | undefined>(
    MAP_SIZE * MAP_SIZE,
  ).fill(undefined);
  /**
   * Each parking lane's block face, by tile index × 2 plus its side (1 for
   * the high side); null where that side paints none. Laid on demand and
   * forgotten whenever the roads or their junctions change.
   */
  private readonly kerbFaces = new Map<number, KerbFace | null>();

  /**
   * Chunks waiting for `drainQueued`, each with whether a junction control
   * (true) or only a drive cut (false) asked for it.
   */
  private readonly queued = new Map<number, boolean>();
  private queueing = false;

  // Median trees: a single trunk InstancedMesh + a single
  // canopy InstancedMesh, shared geometry/material built once and reused
  // across rebuilds; only created/added to the scene once at least one
  // eligible tile actually exists (so a game with no avenue medians never
  // pays for — or exposes in the scene graph — an empty tree mesh).
  private readonly treeTrunkGeometry = new THREE.CylinderGeometry(
    MEDIAN_TREE_TRUNK_RADIUS_TOP,
    MEDIAN_TREE_TRUNK_RADIUS_BOTTOM,
    MEDIAN_TREE_TRUNK_HEIGHT,
    6,
  );
  private readonly treeCanopyGeometry = new THREE.SphereGeometry(MEDIAN_TREE_CANOPY_RADIUS, 7, 5);
  private readonly treeTrunkMaterial = new THREE.MeshLambertMaterial({
    color: MEDIAN_TREE_TRUNK_COLOR,
  });
  private readonly treeCanopyMaterial = new THREE.MeshLambertMaterial({
    color: MEDIAN_TREE_CANOPY_COLOR,
  });
  private treeTrunkMesh: THREE.InstancedMesh | null = null;
  private treeCanopyMesh: THREE.InstancedMesh | null = null;
  // Detectable warning pads: one InstancedMesh of thin slabs, one per kerb
  // ramp, laid along the ramp's slope.
  private readonly padGeometry = new THREE.BoxGeometry(1, 1, 1);
  private readonly padMaterial = (() => {
    const material = nightBodyMaterial(this.nightFactorUniform);
    material.color.setRGB(...YELLOW_MARKING_COLOR, THREE.LinearSRGBColorSpace);
    return material;
  })();
  private padMesh: THREE.InstancedMesh | null = null;
  /**
   * Resolves a profile id to its cross-section, so a composed road draws its
   * own width and kerbs. Without one every tile draws as its tier's preset —
   * which is what every tile is until a player composes something.
   */
  private readonly profileFor: (id: number) => RoadProfile | null;

  constructor(
    scene: THREE.Scene,
    heightAt: (x: number, z: number) => number,
    profileFor: (id: number) => RoadProfile | null = () => null,
    /**
     * The surface of the road passing over crossing tile (cx, cz) at a world
     * point. Omitted, it reads the ordinary road surface, which is what a city
     * with no overpasses has everywhere.
     */
    overHeightAt: (wx: number, wz: number, cx: number, cz: number) => number = (wx, wz) =>
      heightAt(wx, wz),
  ) {
    this.scene = scene;
    this.heightAt = heightAt;
    this.profileFor = profileFor;
    this.overHeightAt = overHeightAt;
    this.treeTrunkGeometry.translate(0, MEDIAN_TREE_TRUNK_HEIGHT / 2, 0);
    this.treeCanopyGeometry.translate(
      0,
      MEDIAN_TREE_TRUNK_HEIGHT + MEDIAN_TREE_CANOPY_RADIUS * 0.6,
      0,
    );
  }

  /**
   * The night tint, on top of the Lambert lighting's own darkening: the one
   * shared tint multiplies the pavement's vertex colours, so it dims with the
   * terrain beside it and the lamp pools stay the bright spots. At day
   * (factor 0) the road shows its full lit colour.
   */
  setNightFactor(nightFactor: number): void {
    this.nightFactorUniform.value = Math.min(1, Math.max(0, nightFactor));
  }

  /** The night factor the pavement is tinted by: 0 by day, 1 at full night. */
  nightFactor(): number {
    return this.nightFactorUniform.value;
  }

  /** Every kerb ramp the roads' junctions lay, in world metres. */
  kerbRamps(): KerbRamp[] {
    const ramps: KerbRamp[] = [];
    for (const chunk of this.chunks.values()) for (const ramp of chunk.ramps) ramps.push(ramp);
    return ramps;
  }

  /** How many warning pads stand on the ramps. */
  padCount(): number {
    return this.padMesh ? this.padMesh.count : 0;
  }

  /** Adds to `dirty` every chunk with road in it that tile (x, z) can change the drawing of. */
  private dirtyReaders(x: number, z: number, dirty: Set<number>): void {
    for (const key of chunksReading(x, z, (tx, tz) => this.groundAt(tx, tz) !== undefined)) {
      dirty.add(key);
    }
  }

  /**
   * Adds to `dirty` every chunk along the straight runs that leave tile
   * (x, z), and along the runs leaving the junction at each one's far end: a
   * block face's stalls are laid along its whole run, and which end its
   * accessible stalls stand at is decided by the junctions at both. With
   * `turn` off the runs stop at that far junction: it is not itself changed.
   * With `stallsOnly` a chunk along the run is added only if it drew stalls
   * when last laid or its tile paints a parking lane now: nothing else along
   * the run changes with the junctions at its ends.
   */
  private dirtyRuns(
    x: number,
    z: number,
    dirty: Set<number>,
    turn = true,
    stallsOnly = false,
  ): void {
    const walk = (sx: number, sz: number, dx: number, dz: number, turn: boolean): void => {
      for (let tx = sx + dx, tz = sz + dz; ; tx += dx, tz += dz) {
        if (tx < 0 || tz < 0 || tx >= MAP_SIZE || tz >= MAP_SIZE) return;
        const tile = this.groundAt(tx, tz);
        if (!tile) return;
        const chunkKey = chunkKeyOf(tx, tz);
        if (
          !stallsOnly ||
          this.chunks.get(chunkKey)?.stalls ||
          parkingStyleAt(tx, tz, 'low', this.surroundings) ||
          parkingStyleAt(tx, tz, 'high', this.surroundings)
        ) {
          dirty.add(chunkKey);
        }
        const onAxis = (tile.mask & (dx !== 0 ? EAST | WEST : NORTH | SOUTH)) !== 0;
        if (!isStraightRunMask(tile.mask) || !onAxis) {
          if (turn) {
            walk(tx, tz, dz, dx, false);
            walk(tx, tz, -dz, -dx, false);
          }
          return;
        }
      }
    };
    for (const [dx, dz] of [
      [1, 0],
      [-1, 0],
      [0, 1],
      [0, -1],
    ] as const) {
      walk(x, z, dx, dz, turn);
    }
  }

  /** Answers the chunks it rebuilt, so the lots beside them can be laid again. */
  apply(deltas: RoadTileDelta[]): ReadonlySet<number> {
    this.kerbFaces.clear();
    const dirty = new Set<number>();
    for (const delta of deltas) {
      const key = chunkKeyOf(delta.x, delta.z);
      let chunk = this.chunks.get(key);
      if (!chunk) {
        chunk = { tiles: new Map(), mesh: null, ramps: [], stalls: false };
        this.chunks.set(key, chunk);
      }
      const tileKey = localTileKeyOf(delta.x, delta.z);
      const onMap = inBounds(delta.x, delta.z);
      if (delta.tier === RoadTier.None) {
        chunk.tiles.delete(tileKey);
        if (onMap) this.ground[delta.z * MAP_SIZE + delta.x] = undefined;
      } else {
        chunk.tiles.set(tileKey, delta);
        if (onMap) this.ground[delta.z * MAP_SIZE + delta.x] = delta;
      }
      dirty.add(key);
      this.dirtyReaders(delta.x, delta.z, dirty);
    }
    // Once every tile is in, so a run is walked as it now stands.
    for (const delta of deltas) {
      if (dirty.size >= this.chunks.size) break;
      this.dirtyRuns(delta.x, delta.z, dirty, true, true);
    }

    for (const key of dirty) this.rebuildChunk(key);
    if (dirty.size > 0) this.rebuildInstancedParts();
    return dirty;
  }

  /**
   * Takes the sim's junction controls and rebuilds the chunks whose answer
   * moved. The crossings and stop bars painted on a junction follow its
   * control, and a control changes with no road delta behind it — the traffic
   * through the junction grew — so nothing else would trigger the rebuild.
   * Answers the chunks it rebuilt, so what is laid out against the drawn road
   * there can be laid again.
   */
  setJunctionControls(
    junctions: readonly {
      x: number;
      z: number;
      control: JunctionControl;
      turns?: number;
      laneTurns?: readonly number[];
    }[],
  ): ReadonlySet<number> {
    const next = new Map<number, JunctionControl>();
    const nextTurns = new Map<number, number>();
    const nextLaneTurns = new Map<number, readonly number[]>();
    for (const j of junctions) {
      next.set(tileIndex(j.x, j.z), j.control);
      if (j.turns) nextTurns.set(tileIndex(j.x, j.z), j.turns);
      if (j.laneTurns?.some((v) => v !== 0)) nextLaneTurns.set(tileIndex(j.x, j.z), j.laneTurns);
    }

    const dirty = new Set<number>();
    // What a control decides is painted down the approaches as well as on the
    // junction: its restrictions on the tile before it, the bays it earns as
    // far back as the approach zone runs, and the parking along its arms.
    const moved = (i: number): void => {
      this.dirtyReaders(i % MAP_SIZE, Math.floor(i / MAP_SIZE), dirty);
      this.dirtyRuns(i % MAP_SIZE, Math.floor(i / MAP_SIZE), dirty, false);
    };
    for (const [i, control] of next) {
      if (this.junctionControls.get(i) !== control) moved(i);
      if ((this.junctionTurns.get(i) ?? 0) !== (nextTurns.get(i) ?? 0)) moved(i);
      const wasLanes = this.junctionLaneTurns.get(i) ?? [];
      const nowLanes = nextLaneTurns.get(i) ?? [];
      if (wasLanes.length !== nowLanes.length || wasLanes.some((v, k) => v !== nowLanes[k]))
        moved(i);
    }
    for (const i of this.junctionControls.keys()) if (!next.has(i)) moved(i);
    this.junctionControls = next;
    this.junctionTurns = nextTurns;
    this.junctionLaneTurns = nextLaneTurns;
    if (dirty.size > 0) this.kerbFaces.clear();

    if (this.queueing) {
      for (const key of dirty) this.queued.set(key, true);
      return dirty;
    }
    for (const key of dirty) this.rebuildChunk(key);
    if (dirty.size > 0) this.rebuildInstancedParts();
    return dirty;
  }

  /**
   * Holds the chunk rebuilds a junction control or a drive cut asks for until
   * `drainQueued` takes them, so a caller can spread them over frames. Off by
   * default: every change rebuilds at once.
   */
  setQueueing(on: boolean): void {
    this.queueing = on;
  }

  /**
   * Rebuilds up to `max` of the queued chunks, oldest first. `whole` answers
   * those a junction control moved; `kerb` those a drive cut moved and nothing
   * else did, whose only change is where the kerb stalls stand. `more`, when
   * given, is asked before each chunk after the first and stops the drain on
   * false, so a caller with a clock can pace it by time.
   */
  drainQueued(max: number, more?: () => boolean): { whole: Set<number>; kerb: Set<number> } {
    const whole = new Set<number>();
    const kerb = new Set<number>();
    for (const [key, isWhole] of [...this.queued].slice(0, max)) {
      if (more && whole.size + kerb.size > 0 && !more()) break;
      this.rebuildChunk(key);
      (isWhole ? whole : kerb).add(key);
    }
    if (whole.size > 0) this.rebuildInstancedParts();
    return { whole, kerb };
  }

  /** Current median-tree instance count (test/inspection hook). */
  medianTreeCount(): number {
    return this.treeTrunkMesh ? this.treeTrunkMesh.count : 0;
  }

  /**
   * Rebuilds every chunk whose road geometry can be affected by a terrain
   * height change in the given tile rects. Terraform strokes, building
   * auto-flatten and the grading of a neighboring run all move the ground
   * under EXISTING roads without emitting any road delta — without this, those
   * roads keep stale pre-change geometry (buried edges / floating caps). A
   * 1-tile halo covers corner sharing (a rendered corner averages the four
   * cells around it) and cap/sidewalk overhang past the tile edge.
   */
  invalidateHeights(patches: ReadonlyArray<{ x: number; z: number; w: number; h: number }>): void {
    const dirty = new Set<number>();
    for (const p of patches) {
      const x0 = p.x - 1;
      const z0 = p.z - 1;
      const x1 = p.x + p.w;
      const z1 = p.z + p.h;
      for (let cz = Math.floor(z0 / CHUNK_TILES); cz <= Math.floor(z1 / CHUNK_TILES); cz++) {
        for (let cx = Math.floor(x0 / CHUNK_TILES); cx <= Math.floor(x1 / CHUNK_TILES); cx++) {
          dirty.add(cz * CHUNKS_PER_SIDE + cx);
        }
      }
    }
    let rebuilt = false;
    for (const key of dirty) {
      const chunk = this.chunks.get(key);
      if (chunk && chunk.tiles.size > 0) {
        this.rebuildChunk(key);
        rebuilt = true;
      }
    }
    if (rebuilt) this.rebuildInstancedParts();
  }

  /**
   * Grid tiles where a road off the grid meets, by tile index. The free-road
   * renderer draws the whole junction there from every road meeting it, so
   * this one draws nothing of the tile's own road but what passes over it.
   */
  private freeJunctions: ReadonlySet<number> = new Set();

  /** Takes the grid tiles a free-road junction draws, and rebuilds the chunks whose answer moved. */
  setFreeJunctionTiles(tiles: readonly { x: number; z: number }[]): void {
    const next = new Set(tiles.map((t) => tileIndex(t.x, t.z)));
    const dirty = new Set<number>();
    const chunkOf = (i: number): number => chunkKeyOf(i % MAP_SIZE, Math.floor(i / MAP_SIZE));
    for (const i of next) if (!this.freeJunctions.has(i)) dirty.add(chunkOf(i));
    for (const i of this.freeJunctions) if (!next.has(i)) dirty.add(chunkOf(i));
    this.freeJunctions = next;
    if (dirty.size > 0) this.kerbFaces.clear();
    for (const key of dirty) this.rebuildChunk(key);
  }

  /**
   * Whether a tile is free ground: not a building, water, another road or off
   * the map. A dead end's cap stands beyond its tile only on ground that is.
   * Null where the caller cannot say, which keeps every cap inside its tile.
   */
  private groundOpen: ((x: number, z: number) => boolean) | null = null;

  setGroundOpen(open: (x: number, z: number) => boolean): void {
    this.groundOpen = open;
  }

  /**
   * Redraws the dead ends beside tiles whose ground changed, by tile index: a
   * building raised or cleared on the tile a dead end faces moves its cap.
   */
  groundChanged(indices: Iterable<number>): void {
    const dirty = new Set<number>();
    for (const i of indices) {
      const x = i % MAP_SIZE;
      const z = Math.floor(i / MAP_SIZE);
      for (const [dx, dz] of [
        [0, -1],
        [1, 0],
        [0, 1],
        [-1, 0],
      ] as const) {
        const tile = this.groundAt(x + dx, z + dz);
        if (!tile || (tile.mask & (tile.mask - 1)) !== 0) continue;
        dirty.add(chunkKeyOf(tile.x, tile.z));
      }
    }
    for (const key of dirty) this.rebuildChunk(key);
  }

  /** Each compact roundabout, by the tile index of each of its four tiles. */
  private roundabouts: ReadonlyMap<number, RoundaboutBlock> = new Map();
  /** Each centred roundabout, by the tile index of each of its nine tiles. */
  private centredRings: ReadonlyMap<number, RoundaboutBlock> = new Map();

  /**
   * Takes the sim's compact roundabouts and redraws what their change reaches:
   * their four tiles, and the roads into them, which read the ring ahead.
   */
  setRoundabouts(blocks: readonly RoundaboutMark[]): void {
    const next = new Map<number, RoundaboutBlock>();
    const nextCentred = new Map<number, RoundaboutBlock>();
    for (const b of blocks) {
      const block = { x: b.x, z: b.z };
      if (b.centred) {
        for (const t of centredRingTiles(block)) nextCentred.set(tileIndex(t.x, t.z), block);
        continue;
      }
      for (const [dx, dz] of [
        [0, 0],
        [1, 0],
        [0, 1],
        [1, 1],
      ] as const) {
        next.set(tileIndex(block.x + dx, block.z + dz), block);
      }
    }
    const dirty = new Set<number>();
    const moved = (i: number): void =>
      this.dirtyReaders(i % MAP_SIZE, Math.floor(i / MAP_SIZE), dirty);
    const sameBlock = (a?: RoundaboutBlock, b?: RoundaboutBlock): boolean =>
      a?.x === b?.x && a?.z === b?.z;
    for (const [i, block] of next) if (!sameBlock(this.roundabouts.get(i), block)) moved(i);
    for (const i of this.roundabouts.keys()) if (!next.has(i)) moved(i);
    for (const [i, block] of nextCentred) {
      if (!sameBlock(this.centredRings.get(i), block)) moved(i);
    }
    for (const i of this.centredRings.keys()) if (!nextCentred.has(i)) moved(i);
    this.roundabouts = next;
    this.centredRings = nextCentred;
    if (dirty.size > 0) this.kerbFaces.clear();
    for (const key of dirty) this.rebuildChunk(key);
    if (dirty.size > 0) this.rebuildInstancedParts();
  }

  /** Each cul-de-sac, by the tile index of each of its tiles. */
  private culDeSacs: ReadonlyMap<number, CulDeSacMark> = new Map();

  /**
   * Takes the sim's cul-de-sacs and redraws what their change reaches: their
   * tiles, and the street into them, which reads the block ahead.
   */
  setCulDeSacs(blocks: readonly CulDeSacMark[]): number[] {
    const next = new Map<number, CulDeSacMark>();
    for (const b of blocks) {
      const block = culDeSacMarkOf(b);
      for (const t of culDeSacTiles(block)) next.set(tileIndex(t.x, t.z), block);
    }
    const dirty = new Set<number>();
    const moved = (i: number): void =>
      this.dirtyReaders(i % MAP_SIZE, Math.floor(i / MAP_SIZE), dirty);
    for (const [i, block] of next) {
      const was = this.culDeSacs.get(i);
      if (was?.x !== block.x || was?.z !== block.z || was?.centred !== block.centred) moved(i);
    }
    for (const i of this.culDeSacs.keys()) if (!next.has(i)) moved(i);
    this.culDeSacs = next;
    if (dirty.size > 0) this.kerbFaces.clear();
    for (const key of dirty) this.rebuildChunk(key);
    if (dirty.size > 0) this.rebuildInstancedParts();
    return [...dirty];
  }

  /**
   * What a cul-de-sac's north-west tile draws for the whole block: the circle,
   * its street and the ground round them. Null for any other tile, and for a
   * block whose street is not read yet.
   */
  private culDeSacGround(tile: RoadTileDelta): ReturnType<typeof culDeSacVertices> | null {
    const block = this.culDeSacs.get(tileIndex(tile.x, tile.z));
    if (!block || block.x !== tile.x || block.z !== tile.z) return null;
    const street = bulbStreetOf(
      block,
      (x, z) => this.groundAt(x, z)?.mask ?? 0,
      (x, z) => this.profileAt(x, z),
    );
    if (!street) return null;
    const own = this.ownProfileFor(tile) ?? presetProfileForTier(tile.tier);
    const hAt = this.heightFor(tile);
    const centre = culDeSacCentre(block);
    const ground = culDeSacVertices(centre.x, centre.z, street, hAt, {
      plate: surfaceColor(own),
      footway: SIDEWALK_COLOR,
      roadY: ROAD_Y_OFFSET,
      curbY: CURB_Y_OFFSET,
    });
    // The street's lines run on in the block to the circle's edge, where they end.
    const leg = culDeSacLegs(block, (x, z) => this.groundAt(x, z)?.mask ?? 0)[0];
    const plan = leg ? this.planAt(leg.tile.x, leg.tile.z) : null;
    if (plan) paintBulbStreet(ground, plan, street, centre, hAt);
    return ground;
  }

  /** What a corner tile of a compact roundabout draws, or null for any other tile. */
  private ringQuarterAt(tile: RoadTileDelta): RingQuarter | null {
    const block = this.roundabouts.get(tileIndex(tile.x, tile.z));
    if (!block) return null;
    const legs: RingLeg[] = [];
    for (const [bit, dx, dz, side, toward] of SIDE_STEPS) {
      if ((tile.mask & bit) === 0) continue;
      const nx = tile.x + dx;
      const nz = tile.z + dz;
      if (this.roundabouts.get(tileIndex(nx, nz)) === block) continue;
      const leg = this.ringLegAt(nx, nz, side, toward);
      if (leg) legs.push(leg);
    }
    return { block, legs };
  }

  /** The road at (nx, nz) as a leg of a ring it enters on `side` of its tile, or null where its section is not read yet. */
  private ringLegAt(nx: number, nz: number, side: RoadFlow, toward: RoadFlow): RingLeg | null {
    const profile = this.profileAt(nx, nz);
    if (!profile) return null;
    const half = carriagewayHalfWidthOf(profile);
    return {
      side,
      half,
      kerb: hasKerbs(profile) ? Math.min(kerbWidthOf(profile), TILE_HALF - half) : 0,
      footway: hasFootway(profile),
      entering: this.approachSpanAt(nx, nz, toward) ?? null,
      leaving: (this.approachSpanAt(nx, nz, side) ?? null) !== null,
    };
  }

  /**
   * What the middle tile of a centred roundabout draws for its whole block: the
   * ring, a wedge for each side, and the road coming in on each side down its
   * centre line. Nothing else of the block is drawn; its corners are the terrain's.
   */
  private centredRingGround(
    tile: RoadTileDelta,
    block: RoundaboutBlock,
  ): { positions: number[]; colors: number[] } {
    const own = this.ownProfileFor(tile) ?? presetProfileForTier(tile.tier);
    const positions: number[] = [];
    const colors: number[] = [];
    for (const [bit, dx, dz, side, toward] of SIDE_STEPS) {
      const sideMiddle = this.groundAt(tile.x + dx, tile.z + dz);
      const leg =
        sideMiddle && (sideMiddle.mask & bit) !== 0
          ? this.ringLegAt(tile.x + 2 * dx, tile.z + 2 * dz, side, toward)
          : null;
      const drawn = roundaboutQuarterVertices(
        tile.x,
        tile.z,
        { block: { x: block.x + 0.5, z: block.z + 0.5 }, legs: leg ? [leg] : [], centred: side },
        this.heightFor(tile),
        surfaceColor(own),
        hasKerbs(own),
      );
      for (const n of drawn.positions) positions.push(n);
      for (const n of drawn.colors) colors.push(n);
    }
    return { positions, colors };
  }

  /** Who gives way at each junction tile, by tile index. Absent = the sim controls it with nothing. */
  private junctionControls: ReadonlyMap<number, JunctionControl> = new Map();
  /** Turn restrictions at each junction tile, packed a nibble per arm. */
  private junctionTurns: ReadonlyMap<number, number> = new Map();
  private junctionLaneTurns: ReadonlyMap<number, readonly number[]> = new Map();

  /** The driveways' cuts along each road tile's kerbs, by tile index. */
  private driveCuts: ReadonlyMap<number, readonly DriveCut[]> = new Map();

  /** The road network as the approach-zone walk and the kerb stall layout ask about it. */
  private readonly surroundings: KerbSurroundings = this.withLayMemo(
    roadSurroundings(
      {
        roadAt: (x, z) => this.groundAt(x, z),
        profileById: (id) => this.profileFor(id),
      },
      {
        controlAt: (x, z) => this.junctionControls.get(tileIndex(x, z)),
        turnsAt: (x, z) => this.junctionTurns.get(tileIndex(x, z)) ?? 0,
        laneTurnsAt: (x, z, arm) => {
          const slot = armSlot(arm);
          if (slot === null) return 0;
          return this.junctionLaneTurns.get(tileIndex(x, z))?.[slot] ?? 0;
        },
      },
      (x, z) => this.driveCuts.get(tileIndex(x, z)) ?? [],
    ),
  );

  /**
   * What a chunk's rebuild has already worked out, by tile index, while it runs;
   * null otherwise. Nothing changes under a rebuild, so a tile's section is the
   * same however many times the neighbours ask for it.
   */
  private lay: {
    profile: Map<number, RoadProfile | null>;
    drawn: Map<number, RoadProfile | null>;
  } | null = null;

  /** The surroundings with the tile cross-section answered once a rebuild. */
  private withLayMemo(base: KerbSurroundings): KerbSurroundings {
    return {
      ...base,
      profileAt: (x, z) => {
        const lay = this.lay;
        if (!lay || !inBounds(x, z)) return base.profileAt(x, z);
        const at = tileIndex(x, z);
        let found = lay.profile.get(at);
        if (found === undefined) {
          found = base.profileAt(x, z);
          lay.profile.set(at, found);
        }
        return found;
      },
    };
  }

  /**
   * Takes every driveway's cut on the kerbs and rebuilds the chunks whose
   * stalls moved: a drive is a no-parking zone, so the stalls along its run
   * are laid round it. Answers the chunks it rebuilt, so what stands beside
   * them can be laid again.
   */
  setDriveCuts(cuts: readonly TileDriveCut[]): ReadonlySet<number> {
    const next = new Map<number, DriveCut[]>();
    for (const { x, z, cut } of cuts) {
      const key = tileIndex(x, z);
      const list = next.get(key);
      if (list) list.push(cut);
      else next.set(key, [cut]);
    }
    const same = (a: readonly DriveCut[] = [], b: readonly DriveCut[] = []): boolean =>
      a.length === b.length &&
      a.every((c) => b.some((d) => d.side === c.side && d.from === c.from && d.to === c.to));
    const dirty = new Set<number>();
    const moved = (i: number): void =>
      this.dirtyDriveFace(i % MAP_SIZE, Math.floor(i / MAP_SIZE), dirty);
    for (const [i, list] of next) if (!same(this.driveCuts.get(i), list)) moved(i);
    for (const i of this.driveCuts.keys()) if (!next.has(i)) moved(i);
    this.driveCuts = next;
    if (this.queueing) {
      for (const key of dirty) this.queued.set(key, this.queued.get(key) ?? false);
      return dirty;
    }
    for (const key of dirty) this.rebuildChunk(key);
    return dirty;
  }

  /**
   * Adds to `dirty` the chunks along the straight run through tile (x, z),
   * from junction to junction, and forgets the kerb faces laid along it. A
   * drive's cut moves only the stalls of its own run: it changes no junction
   * and no road, so the runs across it are untouched.
   */
  private dirtyDriveFace(x: number, z: number, dirty: Set<number>): void {
    // A cut moves only the stalls of a parking lane, so a tile that paints
    // none on either side draws the same with it and is not laid again.
    const forget = (tx: number, tz: number): void => {
      if (
        parkingStyleAt(tx, tz, 'low', this.surroundings) ||
        parkingStyleAt(tx, tz, 'high', this.surroundings)
      ) {
        dirty.add(chunkKeyOf(tx, tz));
      }
      this.kerbFaces.delete(tileIndex(tx, tz) * 2);
      this.kerbFaces.delete(tileIndex(tx, tz) * 2 + 1);
    };
    forget(x, z);
    const own = this.groundAt(x, z);
    if (!own) return;
    const axes: readonly (readonly [number, number])[] = !isStraightRunMask(own.mask)
      ? [
          [1, 0],
          [-1, 0],
          [0, 1],
          [0, -1],
        ]
      : (own.mask & (EAST | WEST)) !== 0
        ? [
            [1, 0],
            [-1, 0],
          ]
        : [
            [0, 1],
            [0, -1],
          ];
    for (const [dx, dz] of axes) {
      for (let tx = x + dx, tz = z + dz; tx >= 0 && tz >= 0 && tx < MAP_SIZE && tz < MAP_SIZE;) {
        const tile = this.groundAt(tx, tz);
        const onAxis = tile && (tile.mask & (dx !== 0 ? EAST | WEST : NORTH | SOUTH)) !== 0;
        if (!tile || !onAxis || !isStraightRunMask(tile.mask)) break;
        forget(tx, tz);
        tx += dx;
        tz += dz;
      }
    }
  }

  /**
   * The cross-section a tile draws for itself, for a tile whose road has a
   * cross-section of its own; undefined where the caller draws a preset from
   * the tier instead, so there is nothing to halve.
   */
  private ownProfileFor(tile: RoadTileDelta): RoadProfile | undefined {
    const whole = this.profileFor(tile.profile);
    return whole ? ownSection(tile, whole) : undefined;
  }

  /** The cross-section a tile carries, or null off-road. */
  private profileAt(x: number, z: number): RoadProfile | null {
    return this.surroundings.profileAt(x, z);
  }

  /** The junction this tile approaches and how close it is to it, or undefined when it approaches none. */
  private approachToward(x: number, z: number): ApproachAhead | undefined {
    return approachTowardAt(x, z, this.surroundings);
  }

  /** The lane drop the tile at (x,z) is closing for, when the road ahead narrows. */
  private narrowingAt(x: number, z: number): (TaperStep & { toward: RoadFlow }) | undefined {
    return narrowingAhead(x, z, this.surroundings);
  }

  /** The auxiliary lane the tile at (x,z) carries beside a slip road, if any. */
  private auxiliaryAt(x: number, z: number): AuxiliaryLane | undefined {
    return auxiliaryLaneAt(x, z, this.surroundings);
  }

  /**
   * Whether the tile at (x,z) is in a short block between two junctions, and
   * so carries a turn lane shared both ways rather than one junction's bay.
   */
  private sharedTurnAt(x: number, z: number): boolean {
    return sharedTurnLaneAt(x, z, this.surroundings);
  }

  /** Which way the tile at (x,z) was drawn, or None where nothing said. */
  private flowAt(x: number, z: number): RoadFlow {
    return this.surroundings.flowAt(x, z);
  }

  /** The road met by running along `axis` onto tile (x, z): the road passing over it that way, else its own. */
  private roadAlong(x: number, z: number, axis: 'x' | 'z'): RoadTileDelta | undefined {
    return roadAlong(x, z, axis, this.surroundings);
  }

  private tierAlong(x: number, z: number, axis: 'x' | 'z'): RoadTier {
    return tierAlong(x, z, axis, this.surroundings);
  }

  /** Whether the road met along `axis` at (x, z) is tram track. */
  private trackAlong(x: number, z: number, axis: 'x' | 'z'): boolean {
    const road = this.roadAlong(x, z, axis);
    return road !== undefined && isTramTrack(road.tier, this.profileFor(road.profile));
  }

  /** Whether the road met along `axis` at (x, z) carries a tram reservation, and so the guideway. */
  private guidewayAlong(x: number, z: number, axis: 'x' | 'z'): boolean {
    const road = this.roadAlong(x, z, axis);
    if (road === undefined || !isStreetTier(road.tier)) return false;
    const profile = this.profileFor(road.profile);
    return profile !== null && carriesGuideway(profile);
  }

  /**
   * `halfAt`, but for the road met along `axis`. A corner of a roundabout
   * reports none: a road into the ring keeps its own width to the ring, rather
   * than bending to whatever road the corner's tile happens to be.
   */
  private halfAlong(x: number, z: number, axis: 'x' | 'z'): number {
    const at = tileIndex(x, z);
    if (this.roundabouts.has(at) || this.centredRings.has(at) || this.culDeSacs.has(at)) return 0;
    const over = overAlong(x, z, axis, this.surroundings);
    if (!over) return this.halfAt(x, z);
    return carriagewayHalfWidthOf(this.overProfileOf(over));
  }

  /** Half the width of the raised median the road met along `axis` at (x, z) carries; zero where it carries none. */
  private medianHalfAlong(x: number, z: number, axis: 'x' | 'z'): number {
    const over = overAlong(x, z, axis, this.surroundings);
    const tier = this.tierAlong(x, z, axis);
    const profile = over
      ? this.overProfileOf(over)
      : (this.profileAt(x, z) ?? (tier === RoadTier.None ? null : presetProfileForTier(tier)));
    const piece = profile?.pieces.find((p) => p.kind === 'median');
    return piece ? piece.width / 2 : 0;
  }

  /** Whether the road met along `axis` at (x, z) is a junction an arriving road meets. */
  private junctionAlong(x: number, z: number, axis: 'x' | 'z'): boolean {
    return junctionAlong(x, z, axis, this.surroundings);
  }

  /** Whether the road met along `axis` at (x, z) is a turn tile: two arms at a right angle, drawn as a curved corner. */
  private turnAlong(x: number, z: number, axis: 'x' | 'z'): boolean {
    const road = this.roadAlong(x, z, axis);
    if (!road || overAlong(x, z, axis, this.surroundings)) return false;
    const arms =
      (road.mask & NORTH ? 1 : 0) +
      (road.mask & EAST ? 1 : 0) +
      (road.mask & SOUTH ? 1 : 0) +
      (road.mask & WEST ? 1 : 0);
    return arms === 2 && !isCollinearMask(road.mask);
  }

  /** Whether the road met along `axis` at (x, z) is one a pedestrian can walk beside. */
  private walkableAlong(x: number, z: number, axis: 'x' | 'z'): boolean {
    return walkableAlong(x, z, axis, this.surroundings);
  }

  /** `planAt`, but for the road met along `axis`. */
  private planAlong(x: number, z: number, axis: 'x' | 'z'): MarkingPlan | null {
    const over = overAlong(x, z, axis, this.surroundings);
    if (!over) return this.planAt(x, z);
    if (!isStraightRunMask(over.mask)) return null;
    return markingPlan(this.overProfileOf(over), flowDirection(over.flow));
  }

  /**
   * The surface a tile's own road is drawn on. A road's geometry reaches a
   * little past its tile, and where it runs onto a crossing along the line of
   * the road passing over, the points that land in the crossing tile are on
   * that deck — asked of the ordinary sampler, they would read the road
   * beneath and drag the approach's edge down to it.
   */
  private heightFor(tile: RoadTileDelta): (wx: number, wz: number) => number {
    const crossings: TilePoint[] = [];
    for (const [dx, dz, axis] of [
      [0, -1, 'z'],
      [1, 0, 'x'],
      [0, 1, 'z'],
      [-1, 0, 'x'],
    ] as const) {
      const over = this.groundAt(tile.x + dx, tile.z + dz)?.over;
      if (over && axisOfFlow(over.flow) === axis)
        crossings.push({ x: tile.x + dx, z: tile.z + dz });
    }
    if (crossings.length === 0) return this.heightAt;
    return (wx, wz) => {
      const tx = worldToTile(wx);
      const tz = worldToTile(wz);
      const crossing = crossings.find((c) => c.x === tx && c.z === tz);
      return crossing ? this.overHeightAt(wx, wz, crossing.x, crossing.z) : this.heightAt(wx, wz);
    };
  }

  /**
   * Whether the tile beyond each side of a road on the ground is free. A raised
   * deck keeps its cap on the deck, so it is told nothing.
   */
  private openBeyond(tile: RoadTileDelta): NeighborHalves['open'] {
    const free = this.groundOpen;
    if (!free || tile.elevation > 0) return undefined;
    return {
      n: free(tile.x, tile.z - 1),
      e: free(tile.x + 1, tile.z),
      s: free(tile.x, tile.z + 1),
      w: free(tile.x - 1, tile.z),
    };
  }

  /** The road on the ground at a tile; nothing off the map, where a chunk key would wrap to the far side. */
  private groundAt(x: number, z: number): RoadTileDelta | undefined {
    if (!inBounds(x, z)) return undefined;
    return this.ground[z * MAP_SIZE + x];
  }

  /** The cross-section of a road passing over a crossing, laid in world order. */
  private overProfileOf(over: RoadTileDelta): RoadProfile {
    return overSection(over, this.surroundings);
  }

  /**
   * The road passing over a crossing tile, drawn at its own deck. It runs
   * straight along its line and meets only the approaches either side, so
   * that is all it is told about; nothing on it is a junction.
   */
  private overpassVertices(over: RoadTileDelta): { positions: number[]; colors: number[] } {
    const alongX = axisOfFlow(over.flow) === 'x';
    const { x, z } = over;
    const on = (along: boolean): boolean => along === alongX;
    const tier = (tx: number, tz: number, along: boolean): RoadTier =>
      on(along) ? this.tierAlong(tx, tz, alongX ? 'x' : 'z') : RoadTier.None;
    const half = (tx: number, tz: number, along: boolean): number =>
      on(along) ? this.halfAlong(tx, tz, alongX ? 'x' : 'z') : 0;
    const walk = (tx: number, tz: number, along: boolean): boolean =>
      on(along) ? this.walkableAlong(tx, tz, alongX ? 'x' : 'z') : false;
    const plan = (tx: number, tz: number, along: boolean): MarkingPlan | null =>
      on(along) ? this.planAlong(tx, tz, alongX ? 'x' : 'z') : null;
    return roadTileVertices(
      x,
      z,
      over.tier,
      over.mask,
      (wx, wz) => this.overHeightAt(wx, wz, x, z),
      {
        n: tier(x, z - 1, false),
        e: tier(x + 1, z, true),
        s: tier(x, z + 1, false),
        w: tier(x - 1, z, true),
      },
      this.overProfileOf(over),
      {
        n: half(x, z - 1, false),
        e: half(x + 1, z, true),
        s: half(x, z + 1, false),
        w: half(x - 1, z, true),
        footways: {
          n: walk(x, z - 1, false),
          e: walk(x + 1, z, true),
          s: walk(x, z + 1, false),
          w: walk(x - 1, z, true),
        },
        plans: {
          n: plan(x, z - 1, false),
          e: plan(x + 1, z, true),
          s: plan(x, z + 1, false),
          w: plan(x - 1, z, true),
        },
        approaches: { n: undefined, e: undefined, s: undefined, w: undefined },
      },
      flowDirection(over.flow),
    );
  }

  /**
   * How far the road at (x,z) sits off its tile's centre, across the road:
   * nothing, but for half of a motorway laid across two tiles, pushed against
   * the edge it shares with the other half by however wide it is drawn here.
   */
  private shiftAt(x: number, z: number): number {
    const seam = this.profileAt(x, z)?.seam;
    if (!seam) return 0;
    return seam.side * Math.max(0, TILE_HALF - this.halfAt(x, z));
  }

  /**
   * The carriageway half-width of the road at (x,z), read from the
   * cross-section that tile actually lays — a turn pocket widens the asphalt
   * for the tiles that carry it and a taper narrows it, and the seam with the
   * tile next door has to meet the same edge.
   */
  private halfAt(x: number, z: number): number {
    return halfAt(x, z, this.surroundings);
  }

  /** The cross-section the tile at (x, z) lays its pavement to, or null off-road. */
  private drawnSectionAt(x: number, z: number): RoadProfile | null {
    const lay = this.lay;
    if (!lay || !inBounds(x, z)) return drawnSectionAt(x, z, this.surroundings);
    const at = tileIndex(x, z);
    let found = lay.drawn.get(at);
    if (found === undefined) {
      found = drawnSectionAt(x, z, this.surroundings);
      lay.drawn.set(at, found);
    }
    return found;
  }

  /** The roads as this mesh reads them, for the shared stall layout: a car park's kerb credit is counted from it. */
  kerbSurroundings(): KerbSurroundings {
    return this.surroundings;
  }

  /**
   * The marked stalls of the parking lane on one side of the road tile at
   * (x, z), as world coordinates along the road, each stall counted on the
   * tile its middle lies in, read off the block face the tile belongs to so a
   * stall over a seam is one stall. Null where that side paints no parking
   * lane. A parked car stands one to a stall, centred in it.
   */
  parkingStallsAt(x: number, z: number, side: 'low' | 'high'): KerbStall[] | null {
    const face = this.kerbFaceAt(x, z, side);
    const tile = this.groundAt(x, z);
    if (!face || !tile) return null;
    return stallsOnTile(face, x, z, (tile.mask & (EAST | WEST)) !== 0);
  }

  /**
   * The block face the parking lane on one side of the tile at (x, z)
   * belongs to, or null where that side paints no parking lane. Every tile of
   * a face shares it, so it is laid once per change to the roads.
   */
  private kerbFaceAt(x: number, z: number, side: 'low' | 'high'): KerbFace | null {
    if (x < 0 || z < 0 || x >= MAP_SIZE || z >= MAP_SIZE) return null;
    const key = tileIndex(x, z) * 2 + (side === 'high' ? 1 : 0);
    const cached = this.kerbFaces.get(key);
    if (cached !== undefined) return cached;
    const laid = blockFaceAt(x, z, side, this.surroundings);
    if (!laid) {
      this.kerbFaces.set(key, null);
      return null;
    }
    for (const t of laid.tiles) {
      this.kerbFaces.set(tileIndex(t.x, t.z) * 2 + (side === 'high' ? 1 : 0), laid.face);
    }
    return laid.face;
  }

  /** The block faces the straight tile at (x, z) paints, and whether it is the last tile of each. */
  private kerbFacesFor(x: number, z: number): TileKerbFaces | undefined {
    const tile = this.groundAt(x, z);
    if (!tile || !isStraightRunMask(tile.mask)) return undefined;
    const alongX = (tile.mask & (EAST | WEST)) !== 0;
    const own = (side: 'low' | 'high'): TileKerbFaces['low'] => {
      const face = this.kerbFaceAt(x, z, side);
      if (!face) return null;
      const next = this.kerbFaceAt(alongX ? x + 1 : x, alongX ? z : z + 1, side);
      return { face, last: next !== face };
    };
    return { alongX, low: own('low'), high: own('high') };
  }

  /**
   * The no-parking zones at the two ends of the road tile at (x, z): how far
   * back from a junction at either end its kerbs are kept clear, for the
   * parking on each side of the road. Null where the tile is not a straight
   * run.
   */
  parkingSetbacksAt(x: number, z: number): ParkingSetbacks | null {
    return parkingSetbacksAt(x, z, this.surroundings);
  }

  /**
   * How far across the road at (x,z) its lanes ARRIVING at a junction to
   * `toward` reach — what a stop line across that approach spans.
   *
   * Read from the cross-section the tile actually draws, because a turn pocket
   * is exactly the case that moves the boundary: it widens the approach and
   * pushes the centreline off the middle of the road, so the half a stop line
   * covers is no longer simply the positive offsets.
   */
  private approachSpanAt(x: number, z: number, toward: RoadFlow): ApproachSpan {
    const own = this.profileAt(x, z);
    const drawn = this.drawnSectionAt(x, z);
    if (!own || !drawn) return undefined;
    const flow = this.flowAt(x, z);
    return approachingSpan(
      drawn,
      own,
      flow === RoadFlow.None || flow === toward,
      approachAxis(toward).leftSign,
    );
  }

  /**
   * What the road at (x,z) PAINTS THROUGH, or null where nothing runs through
   * it — the neighbour's own plan, so a line can meet its opposite number half
   * way across the seam. Read from the painted cross-section rather than the
   * drawn one, since down a motorway's taper the tarmac and the paint part
   * company.
   *
   * A JUNCTION and a TURN paint no through lines: the junction's box is bare
   * and the turn's paint is an arc, so there is nothing for a straight
   * neighbour's line to meet. Left in, a street arriving at a crossroads would
   * chase the lines of the road it is crossing and drift off its own centre on
   * the way in, which is worse than the step the seam exists to remove.
   */
  private planAt(x: number, z: number): MarkingPlan | null {
    const tile = this.groundAt(x, z);
    if (!tile || !isStraightRunMask(tile.mask)) return null;
    const painted = paintedSectionAt(x, z, this.surroundings);
    return painted && markingPlan(painted, this.flowAt(x, z));
  }

  /**
   * What the MESH believes it is drawing at a tile: the junction it approaches
   * and the cross-section it lays.
   *
   * The mesh keeps its own copy of the road and its own accessors, so it can
   * disagree with the grid the rest of the app reads — and when it does, a
   * read-back taken from the grid reports the road that was meant rather than
   * the one on screen. This is the second opinion.
   */
  drawnAt(
    x: number,
    z: number,
  ): { lanes: number; width: number; pocket: boolean; distance: number } | null {
    const drawn = this.drawnSectionAt(x, z);
    if (!drawn) return null;
    const approach = this.approachToward(x, z);
    return {
      lanes: drawn.pieces.filter((p) => p.kind === 'travel').length,
      width: carriagewayWidth(drawn),
      pocket: approach?.pocket ?? false,
      distance: approach?.distance ?? -1,
    };
  }

  /**
   * What the road mesh actually covers a rectangle of ground with, sampled on
   * a regular grid: for each point, the colour of the HIGHEST road surface over
   * it, or null where the mesh lays nothing and the terrain shows through.
   *
   * `paintBandsAt` answers the cross-section question — how wide each band is
   * across a tile — and cannot see anything that does not run the tile's whole
   * length. A kerb return is exactly that: a quarter of a corner, a couple of
   * metres on a side. So the shape of a corner has been readable only from a
   * screenshot, and a screenshot of a corner at a shallow angle has been wrong
   * about it repeatedly. This maps the corner instead.
   *
   * Height is what separates the layers: the footway sits a kerb above the
   * carriageway and the paint a hair above that, so the topmost triangle over
   * a point is the one a player sees there.
   *
   * `n` samples per side; the returned array is row-major from (x0, z0), so
   * `colors[row * n + col]` is the sample at
   * `x0 + (col + 0.5) * (x1 - x0) / n`.
   */
  surfaceGridAt(
    x0: number,
    z0: number,
    x1: number,
    z1: number,
    n: number,
    /** Report the surface's height instead of its colour — see surfaceHeightGridAt. */
    heights = false,
  ): (string | null)[] {
    type Corner = readonly [number, number, number];
    const tris: {
      minX: number;
      maxX: number;
      minZ: number;
      maxZ: number;
      a: Corner;
      b: Corner;
      c: Corner;
      colour: string;
    }[] = [];
    const tx0 = Math.floor(Math.min(x0, x1) / TILE_METERS);
    const tx1 = Math.floor(Math.max(x0, x1) / TILE_METERS);
    const tz0 = Math.floor(Math.min(z0, z1) / TILE_METERS);
    const tz1 = Math.floor(Math.max(z0, z1) / TILE_METERS);
    const seen = new Set<number>();
    for (let tz = tz0; tz <= tz1; tz++) {
      for (let tx = tx0; tx <= tx1; tx++) {
        const key = chunkKeyOf(tx, tz);
        if (seen.has(key)) continue;
        seen.add(key);
        const geometry = this.chunks.get(key)?.mesh?.geometry;
        if (!geometry) continue;
        const position = geometry.getAttribute('position');
        const color = geometry.getAttribute('color');
        if (!position || !color) continue;
        const corner = (i: number): Corner => [
          position.getX(i),
          position.getY(i),
          position.getZ(i),
        ];
        for (let t = 0; t + 2 < position.count; t += 3) {
          const a = corner(t);
          const b = corner(t + 1);
          const c = corner(t + 2);
          const minX = Math.min(a[0], b[0], c[0]);
          const maxX = Math.max(a[0], b[0], c[0]);
          const minZ = Math.min(a[2], b[2], c[2]);
          const maxZ = Math.max(a[2], b[2], c[2]);
          if (maxX < Math.min(x0, x1) || minX > Math.max(x0, x1)) continue;
          if (maxZ < Math.min(z0, z1) || minZ > Math.max(z0, z1)) continue;
          // Averaged over the triangle, as paintBandsAt buckets it, so a
          // shaded corner reads as the same surface as a lit one.
          const avg = (get: (i: number) => number): number =>
            (get(t) + get(t + 1) + get(t + 2)) / 3;
          tris.push({
            minX,
            maxX,
            minZ,
            maxZ,
            a,
            b,
            c,
            colour: [
              avg((i) => color.getX(i)),
              avg((i) => color.getY(i)),
              avg((i) => color.getZ(i)),
            ]
              .map((q) => q.toFixed(2))
              .join(','),
          });
        }
      }
    }

    const out: (string | number | null)[] = [];
    for (let row = 0; row < n; row++) {
      const pz = z0 + ((row + 0.5) * (z1 - z0)) / n;
      for (let col = 0; col < n; col++) {
        const px = x0 + ((col + 0.5) * (x1 - x0)) / n;
        let bestY = -Infinity;
        let best: string | null = null;
        for (const tri of tris) {
          if (px < tri.minX || px > tri.maxX || pz < tri.minZ || pz > tri.maxZ) continue;
          const [ax, ay, az] = tri.a;
          const [bx, by, bz] = tri.b;
          const [cx, cy, cz] = tri.c;
          // Barycentric containment in the XZ plane; a degenerate triangle has
          // no area to cover the point with and is skipped by the zero test.
          const d = (bz - cz) * (ax - cx) + (cx - bx) * (az - cz);
          if (Math.abs(d) < 1e-9) continue;
          const wa = ((bz - cz) * (px - cx) + (cx - bx) * (pz - cz)) / d;
          const wb = ((cz - az) * (px - cx) + (ax - cx) * (pz - cz)) / d;
          const wc = 1 - wa - wb;
          if (wa < -1e-6 || wb < -1e-6 || wc < -1e-6) continue;
          const y = wa * ay + wb * by + wc * cy;
          if (y > bestY) {
            bestY = y;
            best = tri.colour;
          }
        }
        out.push(heights ? (bestY === -Infinity ? null : bestY) : best);
      }
    }
    return out as (string | null)[];
  }

  /**
   * The same sampling, reporting the road surface's HEIGHT instead of its
   * colour — the Y of the topmost road triangle over each point, or null
   * where no road covers it.
   *
   * A road's vertices take their Y from the ground under them, so the surface
   * follows the terrain rather than sitting flat across a tile. That makes
   * "is the ground above the road here" a question about two surfaces, and
   * comparing the rendered road against a single stored height per tile
   * answers a different one: how much the ground varies across a tile, which
   * on any slope is not zero and is not a defect.
   */
  surfaceHeightGridAt(
    x0: number,
    z0: number,
    x1: number,
    z1: number,
    n: number,
  ): (number | null)[] {
    return this.surfaceGridAt(x0, z0, x1, z1, n, true) as unknown as (number | null)[];
  }

  /**
   * The continuous bands a tile lays, measured off the vertex buffer the GPU
   * is handed: for each paint colour, the stretch of ground it covers ACROSS
   * the road.
   *
   * `drawnAt` says how wide the cross-section believes it is; this says how
   * wide the asphalt and the paint on it ACTUALLY came out. Those are
   * different questions, and a band that steps in and out along a run answers
   * the first one correctly the whole way down. Nothing here is shared with
   * the emitters — the bands are re-derived from triangles — so a rule that
   * lays a correct cross-section and emits crooked geometry for it still
   * fails.
   *
   * Only geometry reaching the full length of the tile counts, and that is
   * what separates a band from a mark: an edge line and a painted lane run
   * tile to tile, while a dash, a stencil and a stop bar stop short and are
   * laid on a schedule of their own. Without that cut, a bicycle stencil lying
   * across its own edge line reads as an edge line that gets wider every third
   * tile.
   *
   * `axis` is the axis the width is measured on: `x` for a band running
   * north-south, `z` for one running east-west. A crossroads tile lays both,
   * and asphalt covering the whole tile is reported on each.
   *
   * A triangle belongs to the tile its centroid falls in, so a band crossing a
   * seam is counted once, on the side that holds most of it.
   */
  paintBandsAt(x: number, z: number): ({ color: string; axis: 'x' | 'z' } & BandSpan)[] {
    const geometry = this.chunks.get(chunkKeyOf(x, z))?.mesh?.geometry;
    if (!geometry) return [];
    const position = geometry.getAttribute('position');
    const color = geometry.getAttribute('color');
    if (!position || !color) return [];
    const x0 = x * TILE_METERS;
    const z0 = z * TILE_METERS;
    const byColour = new Map<string, TriBox[]>();
    for (let t = 0; t + 2 < position.count; t += 3) {
      let cx = 0;
      let cz = 0;
      let r = 0;
      let g = 0;
      let b = 0;
      const box: TriBox = { x0: Infinity, x1: -Infinity, z0: Infinity, z1: -Infinity };
      for (let v = 0; v < 3; v++) {
        const px = position.getX(t + v);
        const pz = position.getZ(t + v);
        cx += px;
        cz += pz;
        if (px < box.x0) box.x0 = px;
        if (px > box.x1) box.x1 = px;
        if (pz < box.z0) box.z0 = pz;
        if (pz > box.z1) box.z1 = pz;
        r += color.getX(t + v);
        g += color.getY(t + v);
        b += color.getZ(t + v);
      }
      if (cx / 3 < x0 || cx / 3 >= x0 + TILE_METERS || cz / 3 < z0 || cz / 3 >= z0 + TILE_METERS) {
        continue;
      }
      // Averaged over the triangle: a shaded corner is the same paint as a lit
      // one, and bucketing per vertex would split one band into several.
      const colour = [r / 3, g / 3, b / 3].map((c) => c.toFixed(2)).join(',');
      const boxes = byColour.get(colour) ?? [];
      if (boxes.length === 0) byColour.set(colour, boxes);
      boxes.push(box);
    }
    const out: ({ color: string; axis: 'x' | 'z' } & BandSpan)[] = [];
    for (const [colour, boxes] of byColour) {
      for (const axis of ['x', 'z'] as const) {
        const along = axis === 'x' ? z0 : x0;
        for (const band of bandsFromCoverage(boxes, axis, along)) {
          out.push({ color: colour, axis, ...band });
        }
      }
    }
    return out.sort((a, b) => b.tris - a.tris);
  }

  private rebuildChunk(key: number): void {
    const log = import.meta.env.DEV ? layLog() : undefined;
    const before = log ? this.chunks.get(key)?.mesh?.geometry : undefined;
    const started = log ? performance.now() : 0;
    this.lay = { profile: new Map(), drawn: new Map() };
    try {
      this.layChunk(key);
    } finally {
      this.lay = null;
    }
    if (log) {
      log.push({
        chunk: key,
        ms: performance.now() - started,
        unchanged: sameBuffers(before, this.chunks.get(key)?.mesh?.geometry),
        by: new Error().stack?.split('\n')[2]?.trim().split(' ')[1] ?? '',
      });
    }
  }

  private layChunk(key: number): void {
    this.queued.delete(key);
    const chunk = this.chunks.get(key);
    if (!chunk) return;

    if (chunk.mesh) {
      this.scene.remove(chunk.mesh);
      chunk.mesh.geometry.dispose();
      chunk.mesh = null;
    }
    chunk.ramps = [];
    chunk.stalls = false;
    if (chunk.tiles.size === 0) return;

    const positions: number[] = [];
    const colors: number[] = [];
    for (const tile of chunk.tiles.values()) {
      if (this.freeJunctions.has(tileIndex(tile.x, tile.z))) {
        const over = overTileOf(tile);
        if (over) {
          const drawn = this.overpassVertices(over);
          for (const n of drawn.positions) positions.push(n);
          for (const n of drawn.colors) colors.push(n);
        }
        continue;
      }
      // A tile of a cul-de-sac draws nothing of its own road: the block's
      // north-west tile draws the whole turning circle.
      if (this.culDeSacs.has(tileIndex(tile.x, tile.z))) {
        const bulb = this.culDeSacGround(tile);
        if (bulb) {
          for (const n of bulb.positions) positions.push(n);
          for (const n of bulb.colors) colors.push(n);
        }
        const over = overTileOf(tile);
        if (over) {
          const lifted = this.overpassVertices(over);
          for (const n of lifted.positions) positions.push(n);
          for (const n of lifted.colors) colors.push(n);
        }
        continue;
      }
      // A tile of a centred roundabout draws nothing of its own road: the
      // middle tile draws the whole ring and the roads' last stretch into it.
      const centredRing = this.centredRings.get(tileIndex(tile.x, tile.z));
      if (centredRing) {
        if (tile.x === centredRing.x + 1 && tile.z === centredRing.z + 1) {
          const drawn = this.centredRingGround(tile, centredRing);
          for (const n of drawn.positions) positions.push(n);
          for (const n of drawn.colors) colors.push(n);
        }
        const over = overTileOf(tile);
        if (over) {
          const lifted = this.overpassVertices(over);
          for (const n of lifted.positions) positions.push(n);
          for (const n of lifted.colors) colors.push(n);
        }
        continue;
      }
      // A corner of a compact roundabout draws its quarter of the ring instead
      // of its own road.
      const ring = this.ringQuarterAt(tile);
      if (ring) {
        const own = this.ownProfileFor(tile) ?? presetProfileForTier(tile.tier);
        const drawn = roundaboutQuarterVertices(
          tile.x,
          tile.z,
          ring,
          this.heightFor(tile),
          surfaceColor(own),
          hasKerbs(own),
        );
        for (const n of drawn.positions) positions.push(n);
        for (const n of drawn.colors) colors.push(n);
        const over = overTileOf(tile);
        if (over) {
          const lifted = this.overpassVertices(over);
          for (const n of lifted.positions) positions.push(n);
          for (const n of lifted.colors) colors.push(n);
        }
        continue;
      }
      // A neighbour's lines are measured from its own road's centre. Half of a
      // motorway laid across two tiles sits off its tile's centre, by an amount
      // that changes with its width, so a neighbour's lines are moved to be
      // measured from this tile's road before a seam pairs them up.
      const ownShift = this.shiftAt(tile.x, tile.z);
      const inFrame = (plan: MarkingPlan | null, nx: number, nz: number): MarkingPlan | null =>
        plan && movedAcross(plan, this.shiftAt(nx, nz) - ownShift);
      // The lanes arriving from a neighbour are measured from its road's
      // centre too, along the axis the arm is crossed on, so the stop line over
      // them is moved to be measured from this tile's road the same way. A
      // turn bay widens the approach and moves its half of an undivided
      // corridor's centre, and the stop line must not run on past it.
      const shiftOnAxis = (x: number, z: number, axis: 'x' | 'z'): number => {
        const direction = this.flowAt(x, z);
        const northSouth = direction === RoadFlow.North || direction === RoadFlow.South;
        return northSouth === (axis === 'x') ? this.shiftAt(x, z) : 0;
      };
      const spanInFrame = (
        nx: number,
        nz: number,
        toward: RoadFlow,
        axis: 'x' | 'z',
      ): ApproachSpan => {
        const span = this.approachSpanAt(nx, nz, toward);
        if (!span) return span;
        const moved = shiftOnAxis(nx, nz, axis) - shiftOnAxis(tile.x, tile.z, axis);
        return { from: span.from + moved, to: span.to + moved };
      };
      // The road beyond each neighbour, where the neighbour joins on to it.
      const beyond = (dx: number, dz: number, bit: number, axis: 'x' | 'z'): RoadTier => {
        const next = this.roadAlong(tile.x + dx, tile.z + dz, axis);
        return next && (next.mask & bit) !== 0
          ? this.tierAlong(tile.x + 2 * dx, tile.z + 2 * dz, axis)
          : RoadTier.None;
      };
      const trackAt = (dx: number, dz: number, axis: 'x' | 'z'): boolean =>
        this.trackAlong(tile.x + dx, tile.z + dz, axis);
      const guidewayAt = (dx: number, dz: number, axis: 'x' | 'z'): boolean =>
        this.guidewayAlong(tile.x + dx, tile.z + dz, axis);
      const neighbors: NeighborTiers = {
        n: this.tierAlong(tile.x, tile.z - 1, 'z'),
        e: this.tierAlong(tile.x + 1, tile.z, 'x'),
        s: this.tierAlong(tile.x, tile.z + 1, 'z'),
        w: this.tierAlong(tile.x - 1, tile.z, 'x'),
        beyond: {
          n: beyond(0, -1, NORTH, 'z'),
          e: beyond(1, 0, EAST, 'x'),
          s: beyond(0, 1, SOUTH, 'z'),
          w: beyond(-1, 0, WEST, 'x'),
        },
        track: {
          n: trackAt(0, -1, 'z'),
          e: trackAt(1, 0, 'x'),
          s: trackAt(0, 1, 'z'),
          w: trackAt(-1, 0, 'x'),
          beyond: {
            n: trackAt(0, -2, 'z'),
            e: trackAt(2, 0, 'x'),
            s: trackAt(0, 2, 'z'),
            w: trackAt(-2, 0, 'x'),
          },
        },
        guideway: {
          n: guidewayAt(0, -1, 'z'),
          e: guidewayAt(1, 0, 'x'),
          s: guidewayAt(0, 1, 'z'),
          w: guidewayAt(-1, 0, 'x'),
          beyond: {
            n: guidewayAt(0, -2, 'z'),
            e: guidewayAt(2, 0, 'x'),
            s: guidewayAt(0, 2, 'z'),
            w: guidewayAt(-2, 0, 'x'),
          },
        },
      };
      // How far the junctions at the ends of a straight tile paint back onto it.
      const partner = openPartnerSide(tile.x, tile.z, this.surroundings);
      const otherHalf = corridorPartnerTile(
        tile.x,
        tile.z,
        (px, pz) => this.surroundings.roadAt(px, pz)?.flow ?? 0,
        (px, pz) => this.surroundings.profileIdAt(px, pz),
      );
      const otherSection = otherHalf ? this.drawnSectionAt(otherHalf.x, otherHalf.z) : null;
      // Where a neighbour's centre stands across the road from this tile's.
      const centreOffset = (nx: number, nz: number, axis: 'x' | 'z'): number =>
        shiftOnAxis(nx, nz, axis) - shiftOnAxis(tile.x, tile.z, axis);
      // The island a neighbouring divided corridor half shares with its
      // partner, in the frame a half draws it in.
      const islandAt = (nx: number, nz: number): IslandSpan | undefined => {
        const section = this.drawnSectionAt(nx, nz);
        if (!section || section.seam || !section.pieces.some((p) => p.kind === 'median'))
          return undefined;
        const across = corridorPartnerTile(
          nx,
          nz,
          (px, pz) => this.surroundings.roadAt(px, pz)?.flow ?? 0,
          (px, pz) => this.surroundings.profileIdAt(px, pz),
        );
        if (!across) return undefined;
        const partnerSection = this.drawnSectionAt(across.x, across.z) ?? section;
        return {
          low: TILE_HALF - corridorIslandHalf(section),
          high: TILE_HALF + corridorIslandHalf(partnerSection),
        };
      };
      const ends = junctionEndsAt(tile.x, tile.z, this.surroundings);
      const reach = ends
        ? ends.alongX
          ? { n: 0, s: 0, w: ends.lo?.reach ?? 0, e: ends.hi?.reach ?? 0 }
          : { w: 0, e: 0, n: ends.lo?.reach ?? 0, s: ends.hi?.reach ?? 0 }
        : undefined;
      const noLane = { neg: 0, pos: 0 };
      const laneReach = ends
        ? ends.alongX
          ? {
              n: noLane,
              s: noLane,
              w: ends.lo?.laneReach ?? noLane,
              e: ends.hi?.laneReach ?? noLane,
            }
          : {
              w: noLane,
              e: noLane,
              n: ends.lo?.laneReach ?? noLane,
              s: ends.hi?.laneReach ?? noLane,
            }
        : undefined;
      const kerbFaces = this.kerbFacesFor(tile.x, tile.z);
      if (kerbFaces?.low || kerbFaces?.high) chunk.stalls = true;
      const vertices = roadTileVertices(
        tile.x,
        tile.z,
        tile.tier,
        tile.mask,
        this.heightFor(tile),
        neighbors,
        this.ownProfileFor(tile),
        {
          partner,
          partnerIslandHalf: otherSection ? corridorIslandHalf(otherSection) : undefined,
          shifts: {
            n: centreOffset(tile.x, tile.z - 1, 'x'),
            e: centreOffset(tile.x + 1, tile.z, 'z'),
            s: centreOffset(tile.x, tile.z + 1, 'x'),
            w: centreOffset(tile.x - 1, tile.z, 'z'),
          },
          islands: {
            n: islandAt(tile.x, tile.z - 1),
            e: islandAt(tile.x + 1, tile.z),
            s: islandAt(tile.x, tile.z + 1),
            w: islandAt(tile.x - 1, tile.z),
          },
          partnerAcross: partner
            ? this.halfAlong(
                tile.x + (partner === 'e' ? 2 : partner === 'w' ? -2 : 0),
                tile.z + (partner === 's' ? 2 : partner === 'n' ? -2 : 0),
                partner === 'e' || partner === 'w' ? 'x' : 'z',
              )
            : 0,
          reach,
          spillRamps: ends ? [...(ends.lo?.ramps ?? []), ...(ends.hi?.ramps ?? [])] : undefined,
          open: this.openBeyond(tile),
          laneReach,
          n: this.halfAlong(tile.x, tile.z - 1, 'z'),
          e: this.halfAlong(tile.x + 1, tile.z, 'x'),
          s: this.halfAlong(tile.x, tile.z + 1, 'z'),
          w: this.halfAlong(tile.x - 1, tile.z, 'x'),
          footways: {
            n: this.walkableAlong(tile.x, tile.z - 1, 'z'),
            e: this.walkableAlong(tile.x + 1, tile.z, 'x'),
            s: this.walkableAlong(tile.x, tile.z + 1, 'z'),
            w: this.walkableAlong(tile.x - 1, tile.z, 'x'),
          },
          medians: {
            n: this.medianHalfAlong(tile.x, tile.z - 1, 'z'),
            e: this.medianHalfAlong(tile.x + 1, tile.z, 'x'),
            s: this.medianHalfAlong(tile.x, tile.z + 1, 'z'),
            w: this.medianHalfAlong(tile.x - 1, tile.z, 'x'),
          },
          junctions: {
            n: this.junctionAlong(tile.x, tile.z - 1, 'z'),
            e: this.junctionAlong(tile.x + 1, tile.z, 'x'),
            s: this.junctionAlong(tile.x, tile.z + 1, 'z'),
            w: this.junctionAlong(tile.x - 1, tile.z, 'x'),
          },
          turns: {
            n: this.turnAlong(tile.x, tile.z - 1, 'z'),
            e: this.turnAlong(tile.x + 1, tile.z, 'x'),
            s: this.turnAlong(tile.x, tile.z + 1, 'z'),
            w: this.turnAlong(tile.x - 1, tile.z, 'x'),
          },
          plans: {
            n: inFrame(this.planAlong(tile.x, tile.z - 1, 'z'), tile.x, tile.z - 1),
            e: inFrame(this.planAlong(tile.x + 1, tile.z, 'x'), tile.x + 1, tile.z),
            s: inFrame(this.planAlong(tile.x, tile.z + 1, 'z'), tile.x, tile.z + 1),
            w: inFrame(this.planAlong(tile.x - 1, tile.z, 'x'), tile.x - 1, tile.z),
          },
          approaches: {
            n: spanInFrame(tile.x, tile.z - 1, ARM_TOWARD.n, 'x'),
            e: spanInFrame(tile.x + 1, tile.z, ARM_TOWARD.e, 'z'),
            s: spanInFrame(tile.x, tile.z + 1, ARM_TOWARD.s, 'x'),
            w: spanInFrame(tile.x - 1, tile.z, ARM_TOWARD.w, 'z'),
          },
        },
        flowDirection(tile.flow),
        this.junctionControls.get(tileIndex(tile.x, tile.z)),
        this.approachToward(tile.x, tile.z),
        this.narrowingAt(tile.x, tile.z),
        this.auxiliaryAt(tile.x, tile.z),
        this.sharedTurnAt(tile.x, tile.z),
        rampMouthAt(tile.x, tile.z, this.surroundings),
        kerbFaces,
      );
      for (const n of vertices.positions) positions.push(n);
      for (const n of vertices.colors) colors.push(n);
      for (const ramp of vertices.ramps) chunk.ramps.push(ramp);
      const over = overTileOf(tile);
      if (over) {
        const drawn = this.overpassVertices(over);
        for (const n of drawn.positions) positions.push(n);
        for (const n of drawn.colors) colors.push(n);
      }
    }

    const geometry = new THREE.BufferGeometry();
    geometry.setAttribute('position', new THREE.Float32BufferAttribute(positions, 3));
    geometry.setAttribute('color', new THREE.Float32BufferAttribute(colors, 3));
    // Lambert needs normals; the road soup carries none. Flat +Y-ish per-face
    // normals are exactly right for the near-planar carriageway.
    geometry.computeVertexNormals();
    const mesh = new THREE.Mesh(geometry, this.material);
    mesh.receiveShadow = true; // pavement takes cast shadows from cars/lamps/buildings
    mesh.userData['underground'] = 'road';
    holdStill(mesh);
    chunk.mesh = mesh;
    this.scene.add(mesh);
  }

  /** Re-lays the instanced parts the roads carry: the median trees and the warning pads. */
  private rebuildInstancedParts(): void {
    this.rebuildMedianTrees();
    this.rebuildKerbPads();
  }

  /**
   * Recomputes the warning pad instances from every kerb ramp: a slab as wide
   * as the ramp and 0.61 m deep from the kerb, tilted to lie on the ramp.
   */
  private rebuildKerbPads(): void {
    const ramps = this.kerbRamps();
    if (ramps.length === 0) {
      if (this.padMesh) setInstanceCount(this.padMesh, 0);
      return;
    }
    if (!this.padMesh || ramps.length > this.padMesh.instanceMatrix.count) {
      let capacity = Math.max(MIN_INSTANCE_CAPACITY, this.padMesh?.instanceMatrix.count ?? 0);
      while (capacity < ramps.length) capacity *= 2;
      if (this.padMesh) {
        this.scene.remove(this.padMesh);
        this.padMesh.dispose();
      }
      this.padMesh = new THREE.InstancedMesh(this.padGeometry, this.padMaterial, capacity);
      this.padMesh.receiveShadow = true;
      this.padMesh.userData['underground'] = 'road';
      this.scene.add(this.padMesh);
    }
    const mesh = this.padMesh;
    setInstanceCount(mesh, ramps.length);
    mesh.boundingSphere = null;
    for (let i = 0; i < ramps.length; i++) {
      const ramp = ramps[i]!;
      const pad = warningPadOf(ramp);
      const box = kerbRampBox(pad);
      const x = (box.x0 + box.x1) / 2;
      const z = (box.z0 + box.z1) / 2;
      const depth = Math.abs(pad.back - pad.kerb);
      const run = Math.abs(ramp.back - ramp.kerb);
      // The slab is turned about the axis along the kerb to lie on the ramp's
      // slope, and lifted to stand clear of its surface.
      const slope = Math.atan2(CURB_RAISE, run);
      const rise = (CURB_RAISE * depth) / (2 * run);
      const lift = KERB_PAD_THICKNESS_M / 2 + KERB_PAD_CLEARANCE_M;
      const towardBack = Math.sign(pad.back - pad.kerb);
      _padPosition.set(x, this.heightAt(x, z) + ROAD_Y_OFFSET + rise + lift, z);
      if (pad.axis === 'x') {
        _padQuat.setFromAxisAngle(_zAxis, towardBack * slope);
        _padScale.set(depth, KERB_PAD_THICKNESS_M, box.z1 - box.z0);
      } else {
        _padQuat.setFromAxisAngle(_xAxis, -towardBack * slope);
        _padScale.set(box.x1 - box.x0, KERB_PAD_THICKNESS_M, depth);
      }
      _padMatrix.compose(_padPosition, _padQuat, _padScale);
      mesh.setMatrixAt(i, _padMatrix);
    }
    mesh.instanceMatrix.needsUpdate = true;
  }

  /**
   * Recomputes the full median-tree instance list from every currently
   * tracked road tile. Median trees are an instanced mesh owned by
   * RoadMeshRenderer, not the pure per-tile geometry helper.
   */
  private rebuildMedianTrees(): void {
    const tiles: RoadTileDelta[] = [];
    for (const chunk of this.chunks.values()) {
      for (const tile of chunk.tiles.values()) tiles.push(tile);
    }

    // A tree stands in a median wide enough to plant and never on a deck, so
    // an undivided road, a narrow median or a viaduct plants none.
    const treeTiles = tiles.filter(
      (t) =>
        medianTreeStands(t.tier, t.mask, t.x, t.z) &&
        medianPlantable(this.profileAt(t.x, t.z), t.elevation),
    );

    // The two meshes outlive a rebuild: they are replaced, and the old ones
    // disposed, only to hold more, by doubling; the live count follows the trees.
    if (treeTiles.length === 0) {
      if (this.treeTrunkMesh) setInstanceCount(this.treeTrunkMesh, 0);
      if (this.treeCanopyMesh) setInstanceCount(this.treeCanopyMesh, 0);
      return;
    }

    if (
      !this.treeTrunkMesh ||
      !this.treeCanopyMesh ||
      treeTiles.length > this.treeTrunkMesh.instanceMatrix.count
    ) {
      let capacity = Math.max(MIN_INSTANCE_CAPACITY, this.treeTrunkMesh?.instanceMatrix.count ?? 0);
      while (capacity < treeTiles.length) capacity *= 2;
      for (const old of [this.treeTrunkMesh, this.treeCanopyMesh]) {
        if (!old) continue;
        this.scene.remove(old);
        old.dispose();
      }
      const grownTrunk = new THREE.InstancedMesh(
        this.treeTrunkGeometry,
        this.treeTrunkMaterial,
        capacity,
      );
      const grownCanopy = new THREE.InstancedMesh(
        this.treeCanopyGeometry,
        this.treeCanopyMaterial,
        capacity,
      );
      for (const mesh of [grownTrunk, grownCanopy]) {
        mesh.castShadow = true; // median foliage casts onto the road, like street trees
        mesh.receiveShadow = true;
        this.scene.add(mesh);
      }
      this.treeTrunkMesh = grownTrunk;
      this.treeCanopyMesh = grownCanopy;
    }
    const trunkMesh = this.treeTrunkMesh;
    const canopyMesh = this.treeCanopyMesh!;
    setInstanceCount(trunkMesh, treeTiles.length);
    setInstanceCount(canopyMesh, treeTiles.length);
    trunkMesh.boundingSphere = null;
    canopyMesh.boundingSphere = null;

    for (let i = 0; i < treeTiles.length; i++) {
      const tile = treeTiles[i]!;
      // A tree stands IN the median, so it goes wherever the median went. On a
      // divided corridor that is the island its halves share, on the tile edge
      // between them — planting it at the tile's centre puts a tree in a
      // running lane.
      const profile = this.profileAt(tile.x, tile.z);
      const offset = profile ? medianOffsetOf(profile) : 0;
      const across = offset === 0 ? 0 : Math.sign(offset) * TILE_HALF;
      // A road running north-south is measured across X, and vice versa.
      const vertical = (tile.mask & (NORTH | SOUTH)) !== 0;
      const centerX = (tile.x + 0.5) * TILE_METERS + (vertical ? across : 0);
      const centerZ = (tile.z + 0.5) * TILE_METERS + (vertical ? 0 : across);
      const groundY = this.heightAt(centerX, centerZ) + ROAD_Y_OFFSET + MEDIAN_RAISE;
      _treePosition.set(centerX, groundY, centerZ);
      _treeMatrix.compose(_treePosition, _identityQuat, _treeScale);
      trunkMesh.setMatrixAt(i, _treeMatrix);
      canopyMesh.setMatrixAt(i, _treeMatrix);
    }
    trunkMesh.instanceMatrix.needsUpdate = true;
    canopyMesh.instanceMatrix.needsUpdate = true;
  }
}
