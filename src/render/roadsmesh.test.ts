import { describe, expect, it, vi } from 'vitest';
import * as THREE from 'three';
import { MeshLambertNodeMaterial } from 'three/webgpu';
import {
  roadTileVertices,
  RoadMeshRenderer,
  dashSegments,
  chunksReading,
  emitLaneUseArrow,
  emitTurnArrow,
  crosswalkBarCentres,
  isAvenueMedianEligible,
  hasMedianTree,
  MEDIAN_TREE_MIN_STRIP_M,
  isArrowTile,
  ARROW_PERIOD_TILES,
  DASH_PAINT_LENGTH_M,
  DASH_GAP_LENGTH_M,
  DASH_PERIOD_M,
  TURN_ARC_SEGMENTS,
  JUNCTION_CORNER_SEGMENTS,
  kerbReturnFor,
  END_CAP_SEGMENTS,
  CAP_Y_OFFSET,
  isPlainCenterlineTier,
  CURB_Y_OFFSET,
  KERB_FACE_COLOR,
  MARK_Y_OFFSET,
  ROAD_Y_OFFSET,
  SIDEWALK_COLOR,
  TWO_LANE_HALF_WIDTH_FRACTION,
  HIGHWAY_HALF_WIDTH_FRACTION,
  AVENUE_HALF_WIDTH_FRACTION,
  GRAVEL_HALF_WIDTH_FRACTION,
  ALLEY_HALF_WIDTH_FRACTION,
  FOUR_LANE_HALF_WIDTH_FRACTION,
  BUS_LANE_HALF_WIDTH_FRACTION,
  BIKE_LANE_HALF_WIDTH_FRACTION,
  TRAM_HALF_WIDTH_FRACTION,
  TRAM_GROOVE_COLOR,
  TRAM_RAIL_COLOR,
  TRAM_SLAB_COLOR,
  MEDIAN_GRASS_COLOR,
  RAIL_HALF_WIDTH_FRACTION,
  carriagewayHalfWidthMeters,
  curbWidthMeters,
  isLaneGlyphTile,
  LANE_GLYPH_PERIOD_TILES,
  SIDEWALK_WIDTH_M,
  roundaboutQuarterVertices,
  chunksOver,
  type RingLeg,
} from './roadsmesh';
import {
  RING_APRON_WIDTH_M,
  RING_OUTER_RADIUS_M,
  RING_ROADWAY_WIDTH_M,
  SPLITTER_WIDTH_M,
} from '../shared/roundabout';
import type { NeighborHalves, NeighborTiers } from './roadsmesh';
import { cornerReturnRadius, junctionArmLayout } from '../shared/junctionpaint';
import { RoadFlow, RoadTileDelta, RoadTier, storedFlow } from '../shared/types';
import type { JunctionControl, RoadProfile } from '../shared/types';
import {
  carriagewayHalfWidthOf,
  carriagewayWidth,
  composeProfile,
  corridorHalfProfile,
  cornerRadiusOf,
  kerbReturnRadiusOf,
  kerbWidthOf,
  NO_EDITS,
  presetProfileForTier,
  PRESET_LANE_WIDTH_M,
  withTurnPocket,
  worldOrderedProfile,
} from '../shared/roadprofile';
import {
  BIKE_PAINT_MAX_WIDTH_M,
  EDGE_LINE_MARGIN_M,
  PAINT_HALF_WIDTH_M,
  markingPlan,
  seamBetween,
} from './roadmarkings';
import { CHUNK_TILES, CHUNKS_PER_SIDE, MAP_SIZE, TILE_METERS } from '../shared/constants';
import { DEFAULT_ALLOWED, Movement } from '../shared/approach';
import { travelLanes } from '../shared/travellanes';
import { SECTION_REACH_TILES, drawnCrossSection } from '../shared/approachzone';

const flatHeightAt = (): number => 0;

/**
 * Local mirror of the documented neighbor-bitmask convention (shared/types.ts
 * GridState.roadMask / RoadTileDelta.mask): +N=1 +E=2 +S=4 +W=8, confirmed
 * against src/world/roads.ts computeMask (N = neighbor at z-1, E = x+1,
 * S = z+1, W = x-1).
 */
const N = 1;
const E = 2;
const S = 4;
const W = 8;

/**
 * A junction the sim has controlled. Crossings and stop bars follow the
 * control, so a test about the geometry of an arm's markings has to say what
 * the junction is controlled BY; `allWayStop` holds every arm, which is what
 * these tests want to see painted.
 */
function controlledJunction(
  x: number,
  z: number,
  tier: RoadTier,
  mask: number,
  control: JunctionControl = 'allWayStop',
): { positions: number[]; colors: number[] } {
  return roadTileVertices(
    x,
    z,
    tier,
    mask,
    flatHeightAt,
    undefined,
    undefined,
    undefined,
    undefined,
    control,
  );
}

function avg(triple: readonly number[]): number {
  return ((triple[0] ?? 0) + (triple[1] ?? 0) + (triple[2] ?? 0)) / 3;
}

/** Splits a flat [r,g,b,r,g,b,...] array into triples. */
function toTriples(flat: readonly number[]): number[][] {
  const out: number[][] = [];
  for (let i = 0; i < flat.length; i += 3) out.push(flat.slice(i, i + 3));
  return out;
}

/** Lane paint reads as a bright, neutral white — distinct from the dimmer
 * near-white sidewalk band and from every (much darker) asphalt tier color. */
function isMarkingWhite(t: readonly number[]): boolean {
  const [r, g, b] = t as [number, number, number];
  return r > 0.9 && g > 0.9 && b > 0.9;
}

/** Centre-line paint: US yellow, separating traffic going opposite ways. */
function isMarkingYellow(t: readonly number[]): boolean {
  const [r, g, b] = t as [number, number, number];
  return r > 0.85 && g > 0.6 && g < 0.85 && b < 0.35;
}

/**
 * Where along the road the tip of the flow arrow in the lane `lane` metres right of the road's
 * centre lies: the narrower of the arrow's two ends, a point against the stem's blunt tail.
 * `alongZ` reads a road running north-south, else east-west.
 */
function arrowTip(
  positions: readonly number[],
  colors: readonly number[],
  lane: number,
  alongZ: boolean,
): number {
  const colorTriples = toTriples(colors);
  const rows = new Map<number, { lo: number; hi: number }>();
  toTriples(positions).forEach((p, i) => {
    if (!isMarkingWhite(colorTriples[i] as number[])) return;
    const along = alongZ ? p[2]! : p[0]!;
    const across = (alongZ ? p[0]! : p[2]!) - TILE_METERS / 2 - lane;
    if (Math.abs(across) > 0.9) return;
    const key = Math.round(along * 100) / 100;
    const row = rows.get(key) ?? { lo: Infinity, hi: -Infinity };
    row.lo = Math.min(row.lo, across);
    row.hi = Math.max(row.hi, across);
    rows.set(key, row);
  });
  const ordered = [...rows].sort((a, b) => a[0] - b[0]);
  const first = ordered[0]!;
  const last = ordered[ordered.length - 1]!;
  const width = (r: { lo: number; hi: number }): number => r.hi - r.lo;
  return width(first[1]) < width(last[1]) ? first[0] : last[0];
}

/** Any painted line, whichever colour it is. */
function isPaint(t: readonly number[]): boolean {
  return isMarkingWhite(t) || isMarkingYellow(t);
}

/** Sidewalk/shoulder curb: near-white, but distinctly dimmer than lane paint. */
function isSidewalk(t: readonly number[]): boolean {
  const [r, g, b] = t as [number, number, number];
  return r > 0.72 && r < 0.9 && g > 0.72 && g < 0.9 && b > 0.72 && b < 0.9;
}

/** Avenue median grass top: a clearly green (not grey/white) vertex color. */
function isMedianGrass(t: readonly number[]): boolean {
  const [r, g, b] = t as [number, number, number];
  return g > r && g > b && g > 0.35 && g < 0.65;
}

/** Median concrete edge / highway barrier: a mid-grey distinct from every asphalt tier shade and from the sidewalk band. */
function isConcreteBand(t: readonly number[]): boolean {
  const [r, g, b] = t as [number, number, number];
  return Math.abs(r - g) < 0.03 && Math.abs(g - b) < 0.03 && r > 0.45 && r < 0.58;
}

function countWhere(colors: readonly number[], pred: (t: readonly number[]) => boolean): number {
  return toTriples(colors).filter(pred).length;
}

/** The kerb face under a footway edge: a surface the structural counts below leave to its own tests. */
function isKerbFace(t: readonly number[]): boolean {
  return t.every((v, k) => Math.abs(v - KERB_FACE_COLOR[k]!) < 1e-6);
}

/** Vertices of the road's surfaces and paint, the kerb faces left out. */
function vertexCount(positions: readonly number[], colors?: readonly number[]): number {
  const faces = colors ? countWhere(colors, isKerbFace) : 0;
  return positions.length / 3 - faces;
}

describe('roadTileVertices — transit lane variants (Bus Lane / Bike Lane)', () => {
  const isBusPaint = (t: readonly number[]): boolean => {
    const [r, g, b] = t as [number, number, number];
    return r > 0.45 && r > g + 0.2 && r > b + 0.2 && g < 0.35 && b < 0.32;
  };
  const isBikePaint = (t: readonly number[]): boolean => {
    const [r, g, b] = t as [number, number, number];
    return g > 0.3 && g > r + 0.15 && g > b + 0.12 && r < 0.28;
  };

  it('paints a terracotta band + keeps white markings on a straight bus-lane run', () => {
    const { colors } = roadTileVertices(0, 0, RoadTier.BusLane, N | S, flatHeightAt);
    expect(countWhere(colors, isBusPaint)).toBeGreaterThan(0);
    expect(countWhere(colors, isMarkingWhite)).toBeGreaterThan(0); // four-lane white set reused
    expect(countWhere(colors, isBikePaint)).toBe(0);
  });

  it('paints a green band on a straight bike-lane run, never terracotta', () => {
    const { colors } = roadTileVertices(0, 0, RoadTier.BikeLane, N | S, flatHeightAt);
    expect(countWhere(colors, isBikePaint)).toBeGreaterThan(0);
    expect(countWhere(colors, isBusPaint)).toBe(0);
  });

  it('breaks the colored band at junctions (paint stops at crossings)', () => {
    const straight = roadTileVertices(0, 0, RoadTier.BusLane, N | S, flatHeightAt);
    const bus = RoadTier.BusLane;
    const junction = roadTileVertices(0, 0, bus, N | E | S | W, flatHeightAt, {
      n: bus,
      e: bus,
      s: bus,
      w: bus,
    });
    expect(countWhere(straight.colors, isBusPaint)).toBeGreaterThan(0);
    // Red follows the kerb round the corners but is never carried through the
    // box: nothing lies between the two lanes' widths, in the middle of it.
    const half = carriagewayHalfWidthMeters(RoadTier.BusLane) - 3.75;
    let inBox = 0;
    for (let i = 0; i < junction.colors.length; i += 3) {
      if (!isBusPaint(junction.colors.slice(i, i + 3))) continue;
      const dx = Math.abs(junction.positions[i]! - TILE_METERS / 2);
      const dz = Math.abs(junction.positions[i + 2]! - TILE_METERS / 2);
      if (dx < half - 0.01 && dz < half - 0.01) inBox++;
    }
    expect(inBox).toBe(0);
  });

  it('places lane glyphs periodically + deterministically', () => {
    expect(LANE_GLYPH_PERIOD_TILES).toBeGreaterThanOrEqual(2);
    expect(isLaneGlyphTile(0)).toBe(true);
    expect(isLaneGlyphTile(LANE_GLYPH_PERIOD_TILES)).toBe(true);
    expect(isLaneGlyphTile(-LANE_GLYPH_PERIOD_TILES)).toBe(true);
    expect(isLaneGlyphTile(1)).toBe(false);
    // A glyph tile (z=0) carries more white paint than a non-glyph tile (z=1).
    const glyph = roadTileVertices(0, 0, RoadTier.BusLane, N | S, flatHeightAt);
    const plain = roadTileVertices(0, 1, RoadTier.BusLane, N | S, flatHeightAt);
    expect(countWhere(glyph.colors, isMarkingWhite)).toBeGreaterThan(
      countWhere(plain.colors, isMarkingWhite),
    );
  });

  it('is deterministic — identical output for identical inputs', () => {
    const a = roadTileVertices(2, 5, RoadTier.BikeLane, N | S, flatHeightAt);
    const b = roadTileVertices(2, 5, RoadTier.BikeLane, N | S, flatHeightAt);
    expect(a.positions).toEqual(b.positions);
    expect(a.colors).toEqual(b.colors);
  });

  it('gives a road that declared a kerb the kerb it declared, not a footway it did not', () => {
    // A two-lane leaves plenty of tile beyond its carriageway, so it draws a
    // full footway.
    expect(curbWidthMeters(RoadTier.TwoLane)).toBeCloseTo(SIDEWALK_WIDTH_M, 5);
    // A section that declares a KERB and no footway gets a kerb, however much
    // tile is left over: drawing whatever fits is how a road comes to look
    // like it has somewhere to walk when its own section says it has not.
    const kerbedNoFootway: RoadProfile = {
      class: 'urban',
      kerbs: true,
      pieces: [
        { kind: 'travel', width: 3.35, flow: 'back' },
        { kind: 'travel', width: 3.35, flow: 'fwd' },
      ],
    };
    const kerb = kerbWidthOf(kerbedNoFootway);
    expect(kerb).toBeGreaterThan(0);
    expect(kerb).toBeLessThan(SIDEWALK_WIDTH_M);
    expect(carriagewayHalfWidthOf(kerbedNoFootway) + kerb).toBeLessThan(TILE_METERS / 2);
  });

  it('draws no curb at all where the tier has none', () => {
    // A motorway and its slip road are among them: nobody walks beside one,
    // and their shoulders are inside the paved width already.
    for (const tier of [
      RoadTier.Gravel,
      RoadTier.Alley,
      RoadTier.RailTrack,
      RoadTier.Highway,
      RoadTier.Ramp,
    ])
      expect(curbWidthMeters(tier), `tier ${tier}`).toBe(0);
  });

  it('every tier draws exactly the carriageway, kerb and paint it always has, now read from its preset profile', () => {
    // The geometry flags come from the cross-section; these are the values the
    // hand-written per-tier table used to hold, so a preset that drifted from
    // its tier would show up here as a changed road.
    const expected: [RoadTier, number, boolean, boolean][] = [
      [RoadTier.TwoLane, TWO_LANE_HALF_WIDTH_FRACTION, true, true],
      [RoadTier.Avenue, AVENUE_HALF_WIDTH_FRACTION, true, true],
      // A motorway carriageway declares no kerb: nobody walks beside one.
      [RoadTier.Highway, HIGHWAY_HALF_WIDTH_FRACTION, false, true],
      [RoadTier.Gravel, GRAVEL_HALF_WIDTH_FRACTION, false, false],
      [RoadTier.Alley, ALLEY_HALF_WIDTH_FRACTION, false, true],
      [RoadTier.OneWay, TWO_LANE_HALF_WIDTH_FRACTION, true, true],
      [RoadTier.FourLane, FOUR_LANE_HALF_WIDTH_FRACTION, true, true],
      [RoadTier.BusLane, BUS_LANE_HALF_WIDTH_FRACTION, true, true],
      [RoadTier.BikeLane, BIKE_LANE_HALF_WIDTH_FRACTION, true, true],
      [RoadTier.Tram, TRAM_HALF_WIDTH_FRACTION, true, true],
      [RoadTier.RailTrack, RAIL_HALF_WIDTH_FRACTION, false, false],
    ];
    for (const [tier, halfFraction, kerbs, paved] of expected) {
      expect(carriagewayHalfWidthMeters(tier)).toBeCloseTo(TILE_METERS * halfFraction, 6);
      expect(curbWidthMeters(tier) > 0).toBe(kerbs);
      // Paint is the observable of `paved`: every paved tier marks its junction
      // arms (stop line, crosswalk), and an unpaved one paints nothing at all.
      const junction = controlledJunction(3, 3, tier, N | E | S | W);
      expect(countWhere(junction.colors, isMarkingWhite) > 0).toBe(paved);
    }
  });

  it('draws a composed profile at its own width, and a preset passed explicitly exactly as before', () => {
    const extent = (v: { positions: number[] }, centreX: number): number => {
      let max = 0;
      for (let i = 0; i < v.positions.length; i += 3) {
        max = Math.max(max, Math.abs(v.positions[i]! - centreX));
      }
      return max;
    };
    const centreX = (3 + 0.5) * TILE_METERS;
    const preset = roadTileVertices(3, 3, RoadTier.TwoLane, N | S, flatHeightAt);
    const explicit = roadTileVertices(
      3,
      3,
      RoadTier.TwoLane,
      N | S,
      flatHeightAt,
      undefined,
      presetProfileForTier(RoadTier.TwoLane),
    );
    expect(explicit.positions).toEqual(preset.positions);
    expect(explicit.colors).toEqual(preset.colors);

    // Three 3.5 m lanes with footways: 10.5 m of carriageway plus a full kerb
    // each side, on a tile whose nearest preset is the 7.5 m two-lane.
    const threeLane: RoadProfile = {
      class: 'local',
      pieces: [
        { kind: 'sidewalk', width: 1.9 },
        { kind: 'travel', width: 3.5, flow: 'back' },
        { kind: 'centreTurn', width: 3.5 },
        { kind: 'travel', width: 3.5, flow: 'fwd' },
        { kind: 'sidewalk', width: 1.9 },
      ],
    };
    const custom = roadTileVertices(
      3,
      3,
      RoadTier.TwoLane,
      N | S,
      flatHeightAt,
      undefined,
      threeLane,
    );
    // Its own footway width, not the standard one: a section that says how
    // wide its pavement is gets exactly that drawn.
    expect(extent(custom, centreX)).toBeCloseTo(10.5 / 2 + 1.9, 3);
    expect(extent(preset, centreX)).toBeCloseTo(7.5 / 2 + SIDEWALK_WIDTH_M, 3);
  });

  it('carriageways match their documented lane widths', () => {
    // Bus = four-lane width; Bike sits between two-lane and four-lane. A
    // motorway is no longer among them: it is one carriageway of three lanes
    // between its shoulders, not four lanes of street.
    expect(carriagewayHalfWidthMeters(RoadTier.BusLane)).toBeCloseTo(
      carriagewayHalfWidthMeters(RoadTier.FourLane),
    );
    const two = carriagewayHalfWidthMeters(RoadTier.TwoLane);
    const bike = carriagewayHalfWidthMeters(RoadTier.BikeLane);
    const four = carriagewayHalfWidthMeters(RoadTier.FourLane);
    expect(bike).toBeGreaterThan(two);
    expect(bike).toBeLessThan(four);
  });
});

describe('roadTileVertices — tram track (RoadTier.Tram)', () => {
  const isColour =
    (want: readonly number[]) =>
    (t: readonly number[]): boolean =>
      t.every((c, i) => Math.abs(c - want[i]!) < 1e-6);
  const isRail = isColour(TRAM_RAIL_COLOR);
  const isGroove = isColour(TRAM_GROOVE_COLOR);
  const isSlab = isColour(TRAM_SLAB_COLOR);
  const isMedianGrass = isColour(MEDIAN_GRASS_COLOR);
  const isSleeper = (t: readonly number[]): boolean => {
    const [r, g, b] = t as [number, number, number];
    return r > 0.2 && r < 0.34 && r > g && g >= b;
  };
  /** The x extent of every quad of one colour on a north–south tile at (0,0), in metres from its centre. */
  const spansOf = (
    v: { positions: number[]; colors: number[] },
    is: (t: readonly number[]) => boolean,
  ): { lo: number; hi: number }[] => {
    const centre = TILE_METERS / 2;
    // Both triangles of a rectangle span its whole width, so one span per width.
    const spans = new Map<string, { lo: number; hi: number }>();
    for (let i = 0; i + 9 <= v.colors.length; i += 9) {
      if (!is([v.colors[i]!, v.colors[i + 1]!, v.colors[i + 2]!])) continue;
      const xs = [0, 1, 2].map((k) => v.positions[i + 3 * k]! - centre);
      const span = { lo: Math.min(...xs), hi: Math.max(...xs) };
      spans.set(`${span.lo.toFixed(4)}:${span.hi.toFixed(4)}`, span);
    }
    return [...spans.values()];
  };

  it('lays two grooved rails in a concrete slab and no sleepers on a straight run', () => {
    const { colors } = roadTileVertices(0, 0, RoadTier.Tram, N | S, flatHeightAt);
    expect(countWhere(colors, isSlab)).toBeGreaterThan(0);
    expect(countWhere(colors, isRail)).toBeGreaterThan(0);
    expect(countWhere(colors, isGroove)).toBeGreaterThan(0);
    expect(countWhere(colors, isSleeper)).toBe(0);
  });

  it('draws each track to the 59R2 girder rail at standard gauge in a 2.7 m slab', () => {
    // The preset's tram lanes are 3.75 m, centred 1.875 m either side.
    const v = roadTileVertices(0, 0, RoadTier.Tram, N | S, flatHeightAt);
    const slabs = spansOf(v, isSlab);
    expect(slabs.map((s) => s.hi - s.lo)).toEqual(slabs.map(() => expect.closeTo(2.7, 6)));
    expect(slabs.map((s) => (s.lo + s.hi) / 2).sort((a, b) => a - b)).toEqual([
      expect.closeTo(-1.875, 6),
      expect.closeTo(1.875, 6),
    ]);
    const rails = spansOf(v, isRail);
    expect(rails.map((r) => r.hi - r.lo)).toEqual(rails.map(() => expect.closeTo(0.056, 6)));
    const centres = rails.map((r) => (r.lo + r.hi) / 2).sort((a, b) => a - b);
    expect(centres).toEqual(
      [-1.875 - 0.7455, -1.875 + 0.7455, 1.875 - 0.7455, 1.875 + 0.7455].map((c) =>
        expect.closeTo(c, 6),
      ),
    );
    // A groove beside every head, on the gauge side: between the head and its track's centre.
    const grooves = spansOf(v, isGroove);
    expect(grooves).toHaveLength(4);
    for (const groove of grooves) {
      expect(groove.hi - groove.lo).toBeCloseTo(0.042, 6);
      const track = groove.lo < 0 ? -1.875 : 1.875;
      const head = centres.find((c) => Math.abs(c - track) < 1 && Math.abs(c - groove.lo) < 0.1)!;
      const inner = head < track ? head + 0.028 : head - 0.028;
      expect(Math.min(Math.abs(groove.lo - inner), Math.abs(groove.hi - inner))).toBeCloseTo(0, 6);
      expect(Math.abs((groove.lo + groove.hi) / 2 - track)).toBeLessThan(Math.abs(head - track));
    }
  });

  it('lays street track on a road composed with mixed running, and a median under a reservation', () => {
    // Mixed running is a street tramway: slab and rails in the shared lanes.
    const mixedProfile = composeProfile(presetProfileForTier(RoadTier.TwoLane), {
      ...NO_EDITS,
      tram: 'mixed',
    });
    const mixed = roadTileVertices(
      0,
      0,
      RoadTier.TwoLane,
      N | S,
      flatHeightAt,
      undefined,
      mixedProfile,
    );
    expect(countWhere(mixed.colors, isSlab)).toBeGreaterThan(0);
    expect(countWhere(mixed.colors, isRail)).toBeGreaterThan(0);
    expect(countWhere(mixed.colors, isSleeper)).toBe(0);

    // A reservation's trams run on the guideway above it, so the road lays no
    // track there: its span is a raised median, the column line.
    const reservedProfile = composeProfile(presetProfileForTier(RoadTier.Avenue), {
      ...NO_EDITS,
      tram: 'reserved',
    });
    const reserved = roadTileVertices(
      0,
      0,
      RoadTier.Avenue,
      N | S,
      flatHeightAt,
      undefined,
      reservedProfile,
    );
    expect(countWhere(reserved.colors, isSlab)).toBe(0);
    expect(countWhere(reserved.colors, isRail)).toBe(0);
    const bands = markingPlan(reservedProfile).bands.filter((b) => b.kind === 'tram');
    const from = Math.min(...bands.map((b) => b.from));
    const to = Math.max(...bands.map((b) => b.to));
    const grass = spansOf(reserved, isMedianGrass);
    expect(grass.length).toBeGreaterThan(0);
    for (const g of grass) {
      expect(g.lo).toBeGreaterThan(from - 1e-6);
      expect(g.hi).toBeLessThan(to + 1e-6);
    }
  });

  it('has NO painted centerline on a straight run (the rails are the centre)', () => {
    const { colors } = roadTileVertices(0, 0, RoadTier.Tram, N | S, flatHeightAt);
    // No yellow: nothing separates the two directions but the rails themselves.
    expect(countWhere(colors, isMarkingYellow)).toBe(0);
    // Its edges are still marked, like every other paved street.
    expect(countWhere(colors, isMarkingWhite)).toBe(2 * 6);
  });

  it('lays the rails down the lanes that carry them, not down the middle of the road', () => {
    // A tramway's rails belong to a lane, so where the lane is decides where
    // they go: mixed running gets one in each lane it shares with the
    // traffic, and a reservation none, its tracks being on the guideway. Drawing
    // one track down the tile centreline is right only by coincidence, on the
    // one road whose tram lanes happen to straddle it.
    const railCentres = (profile: RoadProfile): number[] =>
      spansOf(
        roadTileVertices(0, 0, RoadTier.Tram, N | S, flatHeightAt, undefined, profile),
        isRail,
      )
        .map((r) => Math.round(((r.lo + r.hi) / 2) * 10_000) / 10_000)
        .sort((a, b) => a - b);

    // A reservation saved at the old 3.5 m track width lays no rails at all:
    // its trams ride the guideway, and its 7 m is the median under it, inside
    // its concrete kerb.
    const reserved: RoadProfile = {
      class: 'arterial',
      kerbs: true,
      pieces: [
        { kind: 'travel', width: 3.6, flow: 'back' },
        { kind: 'tram', width: 3.5 },
        { kind: 'tram', width: 3.5 },
        { kind: 'travel', width: 3.6, flow: 'fwd' },
      ],
    };
    expect(railCentres(reserved)).toEqual([]);
    const grass = spansOf(
      roadTileVertices(0, 0, RoadTier.Tram, N | S, flatHeightAt, undefined, reserved),
      isMedianGrass,
    );
    expect(grass).toEqual([{ lo: expect.closeTo(-3.35, 6), hi: expect.closeTo(3.35, 6) }]);

    // Mixed running on a two-lane street: a track in each 3.5 m lane, whose
    // centres are at ±1.75 — the same four rails, and nothing on the road's
    // own centreline, where the two directions actually meet.
    const mixed: RoadProfile = {
      class: 'local',
      kerbs: true,
      pieces: [
        { kind: 'travel', width: 3.5, flow: 'back', tram: true },
        { kind: 'travel', width: 3.5, flow: 'fwd', tram: true },
      ],
    };
    expect(railCentres(mixed)).toEqual([-2.4955, -1.0045, 1.0045, 2.4955]);
  });

  it('breaks the track at junctions (rails stop at crossings)', () => {
    const straight = roadTileVertices(0, 0, RoadTier.Tram, N | S, flatHeightAt);
    const junction = roadTileVertices(0, 0, RoadTier.Tram, N | E | S | W, flatHeightAt);
    expect(countWhere(straight.colors, isRail)).toBeGreaterThan(0);
    expect(countWhere(junction.colors, isRail)).toBe(0);
  });

  describe('over a street the tramway crosses', () => {
    /** An avenue junction with tram track joined east and west, unless `neighbors` says otherwise. */
    const crossing = (mask: number, neighbors: NeighborTiers) =>
      roadTileVertices(0, 0, RoadTier.Avenue, mask, flatHeightAt, neighbors);
    const crossed: NeighborTiers = {
      n: RoadTier.Avenue,
      e: RoadTier.Tram,
      s: RoadTier.Avenue,
      w: RoadTier.Tram,
    };

    it('runs the rails straight across the whole junction, along the tramway', () => {
      const { positions, colors } = crossing(N | E | S | W, crossed);
      expect(countWhere(colors, isRail)).toBeGreaterThan(0);
      const railXs: number[] = [];
      const railZs: number[] = [];
      for (let i = 0; i < colors.length; i += 3) {
        if (!isRail([colors[i]!, colors[i + 1]!, colors[i + 2]!])) continue;
        railXs.push(positions[i]!);
        railZs.push(positions[i + 2]!);
      }
      // Kerb to kerb along x, where the tram arms are, and within the lanes across it.
      expect(Math.min(...railXs)).toBeCloseTo(0, 5);
      expect(Math.max(...railXs)).toBeCloseTo(TILE_METERS, 5);
      expect(Math.max(...railZs) - Math.min(...railZs)).toBeLessThan(TILE_METERS / 2);
    });

    it('lays none where the tramway reaches the junction from one side only', () => {
      const oneArm = { ...crossed, e: RoadTier.Avenue };
      expect(countWhere(crossing(N | E | S | W, oneArm).colors, isRail)).toBe(0);
    });

    it('lays none where tram track lies alongside without joining the junction', () => {
      expect(countWhere(crossing(N | S, crossed).colors, isRail)).toBe(0);
    });

    it('runs them over each half of a road laid as two carriageways', () => {
      // The near half: track to the west, the far half to the east, and the
      // track beyond it — the median open between the two.
      const nearHalf: NeighborTiers = {
        ...crossed,
        e: RoadTier.Avenue,
        beyond: { n: RoadTier.None, e: RoadTier.Tram, s: RoadTier.None, w: RoadTier.None },
      };
      expect(countWhere(crossing(N | E | S | W, nearHalf).colors, isRail)).toBeGreaterThan(0);
      // With no track beyond the far half the tramway crosses nothing.
      const shut: NeighborTiers = { ...crossed, e: RoadTier.Avenue };
      expect(countWhere(crossing(N | E | S | W, shut).colors, isRail)).toBe(0);
    });

    it('runs a street track composed onto any road across, in its slab, with no sleepers', () => {
      // Two-lane streets with a tram lane composed on, east and west: track by
      // their profile, though their tier is a plain street's.
      const composed: NeighborTiers = {
        n: RoadTier.Avenue,
        e: RoadTier.TwoLane,
        s: RoadTier.Avenue,
        w: RoadTier.TwoLane,
        track: { n: false, e: true, s: false, w: true },
      };
      const { colors } = crossing(N | E | S | W, composed);
      expect(countWhere(colors, isRail)).toBeGreaterThan(0);
      expect(countWhere(colors, isSlab)).toBeGreaterThan(0);
      expect(countWhere(colors, isSleeper)).toBe(0);
      // Told nothing of their profiles, two plain streets are not track.
      const told = { ...composed, track: undefined };
      expect(countWhere(crossing(N | E | S | W, told).colors, isRail)).toBe(0);
    });

    it('lays no slab or rails across the junction box where the guideway spans it', () => {
      // Reservations east and west: the beams pass over, nothing crosses at grade.
      const reservedArms: NeighborTiers = {
        n: RoadTier.Avenue,
        e: RoadTier.Avenue,
        s: RoadTier.Avenue,
        w: RoadTier.Avenue,
        track: { n: false, e: true, s: false, w: true },
        guideway: { n: false, e: true, s: false, w: true },
      };
      const spanned = crossing(N | E | S | W, reservedArms).colors;
      expect(countWhere(spanned, isSlab)).toBe(0);
      expect(countWhere(spanned, isRail)).toBe(0);
      // Street track at one end is a crossing at grade: the rails run on across.
      const oneAtGrade = { ...reservedArms, guideway: { n: false, e: true, s: false, w: false } };
      expect(countWhere(crossing(N | E | S | W, oneAtGrade).colors, isRail)).toBeGreaterThan(0);
    });
  });

  it('rides a two-lane-width carriageway and is deterministic', () => {
    expect(carriagewayHalfWidthMeters(RoadTier.Tram)).toBeCloseTo(
      carriagewayHalfWidthMeters(RoadTier.TwoLane),
    );
    const a = roadTileVertices(3, 4, RoadTier.Tram, N | S, flatHeightAt);
    const b = roadTileVertices(3, 4, RoadTier.Tram, N | S, flatHeightAt);
    expect(a.positions).toEqual(b.positions);
    expect(a.colors).toEqual(b.colors);
  });
});

describe('roadTileVertices — dedicated rail line (RoadTier.RailTrack)', () => {
  const isRail = (t: readonly number[]): boolean => {
    const [r, g, b] = t as [number, number, number];
    return r > 0.66 && r < 0.78 && Math.abs(r - g) < 0.05 && Math.abs(g - b) < 0.05;
  };
  const isSleeper = (t: readonly number[]): boolean => {
    const [r, g, b] = t as [number, number, number];
    return r > 0.2 && r < 0.32 && r > g && g >= b;
  };
  const isBallast = (t: readonly number[]): boolean => {
    const [r, g, b] = t as [number, number, number];
    return r > 0.3 && r < 0.38 && Math.abs(r - g) < 0.04 && Math.abs(g - b) < 0.04;
  };

  it('lays a ballast bed with embedded rails + sleepers on a straight run', () => {
    const { colors } = roadTileVertices(0, 0, RoadTier.RailTrack, N | S, flatHeightAt);
    expect(countWhere(colors, isBallast)).toBeGreaterThan(0);
    expect(countWhere(colors, isRail)).toBeGreaterThan(0);
    expect(countWhere(colors, isSleeper)).toBeGreaterThan(0);
  });

  it('is unpaved + curbless: no lane markings and no sidewalk strip', () => {
    const { colors } = roadTileVertices(0, 0, RoadTier.RailTrack, N | S, flatHeightAt);
    expect(countWhere(colors, isMarkingWhite)).toBe(0);
    expect(countWhere(colors, isSidewalk)).toBe(0);
  });

  it('carries the track on through a junction (the rails never stop)', () => {
    const straight = roadTileVertices(0, 0, RoadTier.RailTrack, N | S, flatHeightAt);
    const junction = roadTileVertices(0, 0, RoadTier.RailTrack, N | E | S | W, flatHeightAt);
    expect(countWhere(straight.colors, isRail)).toBeGreaterThan(0);
    expect(countWhere(junction.colors, isRail)).toBeGreaterThan(0);
  });

  it('rides a narrow dedicated corridor (gravel-class width) and is deterministic', () => {
    expect(carriagewayHalfWidthMeters(RoadTier.RailTrack)).toBeCloseTo(
      carriagewayHalfWidthMeters(RoadTier.Gravel),
    );
    const a = roadTileVertices(6, 7, RoadTier.RailTrack, N | S, flatHeightAt);
    const b = roadTileVertices(6, 7, RoadTier.RailTrack, N | S, flatHeightAt);
    expect(a.positions).toEqual(b.positions);
    expect(a.colors).toEqual(b.colors);
  });
});

describe('roadTileVertices — asphalt base plate', () => {
  it('returns no geometry for RoadTier.None, regardless of mask', () => {
    for (const mask of [0, 15]) {
      const { positions, colors } = roadTileVertices(0, 0, RoadTier.None, mask, flatHeightAt);
      expect(positions).toEqual([]);
      expect(colors).toEqual([]);
    }
  });

  it('a lone tile (mask 0, no connections) is a road with two ends, not a square boxed in on all four sides', () => {
    // Kerbed tiers, narrow to wide: the ring is the kerb's, and a motorway
    // has none to count.
    for (const tier of [RoadTier.TwoLane, RoadTier.Avenue, RoadTier.FourLane]) {
      const { positions, colors } = roadTileVertices(1, 1, tier, 0, flatHeightAt);
      const pos = toTriples(positions);
      const col = toTriples(colors);
      // Two caps' worth of asphalt fan, where a dead end has one and a
      // through-run none: a lone tile dead-ends at both of its ends.
      const fan = pos.filter((pt) => Math.abs((pt[1] as number) - CAP_Y_OFFSET) < 1e-6).length;
      expect(fan).toBe(2 * END_CAP_SEGMENTS * 3);
      // Curb: a ring round each cap plus the TWO straight flanks that run
      // alongside the road. The four flanks it used to emit boxed the tile in
      // on every side and read as a hash, not a street.
      const ring = pos.filter(
        (pt, i) =>
          isSidewalk(col[i] as number[]) && Math.abs((pt[1] as number) - CURB_Y_OFFSET) < 1e-6,
      ).length;
      expect(ring).toBe(2 * END_CAP_SEGMENTS * 6 + 2 * 6);
      expect(colors.length).toBe(positions.length);
    }
  });

  it('a lone tile lies along the direction it was drawn in, and east-west when it recorded none', () => {
    const spread = (flow: RoadFlow): { x: number; z: number } => {
      const { positions } = roadTileVertices(
        1,
        1,
        RoadTier.TwoLane,
        0,
        flatHeightAt,
        undefined,
        undefined,
        undefined,
        flow,
      );
      const pts = toTriples(positions);
      const xs = pts.map((p) => p[0] as number);
      const zs = pts.map((p) => p[2] as number);
      return {
        x: Math.max(...xs) - Math.min(...xs),
        z: Math.max(...zs) - Math.min(...zs),
      };
    };
    // Drawn north or south, the road runs up the tile; drawn east or west — or
    // never drawn anywhere, which is what a single click records — it runs
    // across it. Either way it is longer along its own axis than across it.
    for (const flow of [RoadFlow.North, RoadFlow.South]) {
      const s = spread(flow);
      expect(s.z).toBeGreaterThan(s.x);
    }
    for (const flow of [RoadFlow.East, RoadFlow.West, RoadFlow.None]) {
      const s = spread(flow);
      expect(s.x).toBeGreaterThan(s.z);
    }
  });

  it('a lone tile wide enough to fill its tile keeps its rounded ends inside it, rather than paving two neighbours', () => {
    // A four-lane carriageway is 15m of a 16m tile, so a turnaround bulb of its
    // own half-width at BOTH ends would reach ~15m either side of centre. The
    // bulge is held to the strip of tile left over instead.
    const { positions } = roadTileVertices(0, 0, RoadTier.FourLane, 0, flatHeightAt);
    const centre = TILE_METERS / 2; // tile (0,0)'s own centre in world metres
    const xs = toTriples(positions).map((p) => Math.abs((p[0] as number) - centre));
    // The asphalt stays inside the tile; only the kerb band wraps past it, by
    // exactly the width the straight run already spends there.
    expect(Math.max(...xs)).toBeLessThanOrEqual(TILE_METERS / 2 + SIDEWALK_WIDTH_M + 1e-6);
  });

  it('colors the core plate a uniform tier-shade grey even at a full 4-way junction (its arms carry white stop-line/crosswalk markings, but the box interior itself never does)', () => {
    // mask 15: every side connects, so there are no sidewalk curbs; the core
    // plate is always the first 6 vertices (2 triangles) emitted.
    const { colors } = roadTileVertices(0, 0, RoadTier.TwoLane, 15, flatHeightAt);
    const core = toTriples(colors).slice(0, 6);
    const [r0, g0, b0] = core[0] as [number, number, number];
    for (const [r, g, b] of core as [number, number, number][]) {
      expect(r).toBeCloseTo(r0, 6);
      expect(g).toBeCloseTo(g0, 6);
      expect(b).toBeCloseTo(b0, 6);
      expect(Math.abs(r - g)).toBeLessThan(0.06);
      expect(Math.abs(g - b)).toBeLessThan(0.06);
    }
    // Light-grey — lighter than near-black, still clearly
    // darker than the near-white sidewalk/marking bands.
    expect(r0).toBeGreaterThan(0.3);
    expect(r0).toBeLessThan(0.75);
  });

  it('paves every road the same asphalt, so no two of them meet in a colour step', () => {
    // A quiet street and a motorway are the same material. Tinting each road
    // type its own grey put a visible seam wherever two met, and turned every
    // crossing into a patch of whichever one won the tile.
    const shade = (tier: RoadTier): number =>
      avg(roadTileVertices(0, 0, tier, 0, flatHeightAt).colors.slice(0, 3));
    const paved = [
      RoadTier.TwoLane,
      RoadTier.Avenue,
      RoadTier.Highway,
      RoadTier.Alley,
      RoadTier.OneWay,
      RoadTier.FourLane,
      RoadTier.BusLane,
      RoadTier.BikeLane,
      RoadTier.Tram,
    ];
    const first = shade(RoadTier.TwoLane);
    for (const tier of paved) expect(shade(tier), `tier ${tier}`).toBeCloseTo(first, 9);
    // The surfaces that really are a different material still differ.
    expect(shade(RoadTier.Gravel)).not.toBeCloseTo(first, 2);
    expect(shade(RoadTier.RailTrack)).not.toBeCloseTo(first, 2);
  });

  it('asphalt (any tier) is darker than the sidewalk curb color', () => {
    // mask 0 emits both the core asphalt plate and all 4 curbs, so both
    // colors are present in one call — on a tier that draws a kerb at all.
    for (const tier of [RoadTier.TwoLane, RoadTier.Avenue, RoadTier.FourLane]) {
      const { colors } = roadTileVertices(0, 0, tier, 0, flatHeightAt);
      const triples = toTriples(colors);
      const asphaltR = avg(triples[0] as number[]);
      const sidewalkTriple = triples.find((t) => isSidewalk(t));
      expect(sidewalkTriple).toBeDefined();
      expect(asphaltR).toBeLessThan(avg(sidewalkTriple as number[]));
    }
  });

  it("avenue's core plate is wider than two-lane's core plate (in world meters)", () => {
    // The core quad is always emitted first, so slicing the first 6 vertices
    // isolates it from whichever extensions/curbs/markings mask 0 also adds.
    const twoLaneCore = roadTileVertices(0, 0, RoadTier.TwoLane, 0, flatHeightAt).positions.slice(
      0,
      18,
    );
    const avenueCore = roadTileVertices(0, 0, RoadTier.Avenue, 0, flatHeightAt).positions.slice(
      0,
      18,
    );
    const xsOf = (positions: number[]): number[] => positions.filter((_, i) => i % 3 === 0);
    const spanOf = (xs: number[]): number => Math.max(...xs) - Math.min(...xs);
    expect(spanOf(xsOf(avenueCore))).toBeGreaterThan(spanOf(xsOf(twoLaneCore)));
  });

  it('follows terrain contour: each corner is sampled independently through hAt', () => {
    const hAt = (x: number, z: number): number => x * 0.1 + z * 0.01;
    const { positions } = roadTileVertices(2, 2, RoadTier.TwoLane, 0, hAt);
    const ys = positions.filter((_, i) => i % 3 === 1);
    // With a non-constant height field the vertices should not all share one y.
    expect(new Set(ys.map((y) => y.toFixed(6))).size).toBeGreaterThan(1);
  });

  it('validates mask is an integer within the 4-bit range 0..15', () => {
    expect(() => roadTileVertices(0, 0, RoadTier.TwoLane, -1, flatHeightAt)).toThrow();
    expect(() => roadTileVertices(0, 0, RoadTier.TwoLane, 16, flatHeightAt)).toThrow();
    expect(() => roadTileVertices(0, 0, RoadTier.TwoLane, 1.5, flatHeightAt)).toThrow();
    expect(() => roadTileVertices(0, 0, RoadTier.TwoLane, 15, flatHeightAt)).not.toThrow();
  });
});

describe('roadTileVertices — carriageway ratios (UI-SPEC §6.7 Roads v2)', () => {
  /** Measures the core plate's world-X span the same way as the "wider core" test above. */
  function coreSpanMeters(tier: RoadTier): number {
    const positions = roadTileVertices(0, 0, tier, 0, flatHeightAt).positions.slice(0, 18);
    const xs = positions.filter((_, i) => i % 3 === 0);
    return Math.max(...xs) - Math.min(...xs);
  }

  it('two-lane carriageway is 2 lanes = 7.5m (lane = 1.5× the widest vehicle)', () => {
    const span = coreSpanMeters(RoadTier.TwoLane);
    expect(span).toBeCloseTo(7.5, 5);
  });

  it('avenue carriageway is 4 full lanes and a refuge median, leaving a footway each side', () => {
    const span = coreSpanMeters(RoadTier.Avenue);
    expect(span).toBeCloseTo(16.2, 5);
    // The rest of the tile is the two footways, which is what makes the avenue
    // a road a person can walk beside and cross. On a 16 m tile it could
    // afford neither at full size; on this one it affords both.
    expect(TILE_METERS - span).toBeGreaterThanOrEqual(2 * SIDEWALK_WIDTH_M);
    expect(curbWidthMeters(RoadTier.Avenue)).toBeCloseTo(SIDEWALK_WIDTH_M, 5);
  });

  it('highway carriageway is near full tile width, leaving only a narrow shoulder', () => {
    const span = coreSpanMeters(RoadTier.Highway);
    expect(span).toBeGreaterThan(14);
    expect(span).toBeLessThan(TILE_METERS);
    const shoulderEachSide = (TILE_METERS - span) / 2;
    // "shoulder bands instead of sidewalk curbs" — much narrower than two-lane's sidewalk.
    expect(shoulderEachSide).toBeLessThan((TILE_METERS - coreSpanMeters(RoadTier.TwoLane)) / 2);
  });

  it('the kerb strip starts at the carriageway edge and runs one sidewalk wide, per tier', () => {
    // A road running north-south, so its kerbs lie east and west of the
    // carriageway and can be measured straight across X. Tile (0,0) spans
    // world X in [0, TILE_METERS], so its centre is half of it.
    for (const tier of [RoadTier.TwoLane, RoadTier.Avenue, RoadTier.FourLane]) {
      const { positions, colors } = roadTileVertices(0, 0, tier, N | S, flatHeightAt);
      const posTriples = toTriples(positions);
      const colorTriples = toTriples(colors);
      const curbXs: number[] = [];
      for (let i = 0; i < posTriples.length; i++) {
        if (isSidewalk(colorTriples[i] as number[]))
          curbXs.push((posTriples[i] as number[])[0] as number);
      }
      expect(curbXs.length).toBeGreaterThan(0);
      const coreHalf = coreSpanMeters(tier) / 2;
      const eastCurbXs = curbXs.filter((wx) => wx > TILE_METERS / 2);
      // Inner edge exactly at the carriageway edge, outer edge one kerb band
      // beyond it — the tile's leftover verge stays grass.
      expect(Math.min(...eastCurbXs)).toBeCloseTo(TILE_METERS / 2 + coreHalf, 6);
      expect(Math.max(...eastCurbXs)).toBeCloseTo(
        TILE_METERS / 2 + coreHalf + curbWidthMeters(tier),
        6,
      );
    }
  });
});

describe('dashSegments — a broken line at the size one is painted', () => {
  it('is a 10 ft segment in a 30 ft cycle, which is the ratio a driver reads', () => {
    expect(DASH_PAINT_LENGTH_M).toBeCloseTo(3.05, 6); // 10 ft
    expect(DASH_GAP_LENGTH_M).toBeCloseTo(9.15, 6); // 30 ft
    expect(DASH_PERIOD_M).toBeCloseTo(12.2, 6);
    // One part paint to three parts gap. Getting this wrong is what makes a
    // road read as a model of a road rather than a road.
    expect(DASH_GAP_LENGTH_M / DASH_PAINT_LENGTH_M).toBeCloseTo(3, 6);
  });

  it('returns [] for an empty or inverted range', () => {
    expect(dashSegments(5, 5)).toEqual([]);
    expect(dashSegments(5, 2)).toEqual([]);
  });

  it('paints one segment per period, phase anchored at global 0', () => {
    const [seg, ...rest] = dashSegments(0, DASH_PERIOD_M - 0.001);
    expect(rest).toEqual([]);
    expect(seg![0]).toBeCloseTo(0, 9);
    expect(seg![1]).toBeCloseTo(DASH_PAINT_LENGTH_M, 9);
  });

  it('paints negative-side segments too (phase extends symmetrically through 0)', () => {
    // Far enough back to contain a whole period, whatever the period is.
    const segments = dashSegments(-2 * DASH_PERIOD_M, 0);
    expect(segments.length).toBeGreaterThan(0);
    for (const [lo, hi] of segments) {
      expect(hi).toBeLessThanOrEqual(0);
      expect(lo).toBeGreaterThanOrEqual(-2 * DASH_PERIOD_M);
    }
  });

  it('every segment is exactly DASH_PAINT_LENGTH_M long unless clipped by the query range', () => {
    for (const [lo, hi] of dashSegments(0, 100)) {
      expect(hi - lo).toBeLessThanOrEqual(DASH_PAINT_LENGTH_M + 1e-9);
      expect(hi - lo).toBeGreaterThan(0);
    }
  });

  it('seam continuity: splitting a query range in two reproduces the same total painted length as one wide query', () => {
    const whole = dashSegments(40, 60);
    const a = dashSegments(40, 50);
    const b = dashSegments(50, 60);
    const totalLength = (segs: Array<[number, number]>): number =>
      segs.reduce((sum, [lo, hi]) => sum + (hi - lo), 0);
    expect(totalLength(a) + totalLength(b)).toBeCloseTo(totalLength(whole), 9);
  });

  it('seam continuity: a dash split across the boundary glues back together with no gap or overlap', () => {
    // Find a boundary that actually splits a painted segment (period 7.5 isn't
    // a "nice" number, so scanning finds one quickly).
    for (let boundary = 1; boundary < 20; boundary++) {
      const whole = dashSegments(boundary - 10, boundary + 10);
      const straddling = whole.find(([lo, hi]) => lo < boundary && hi > boundary);
      if (!straddling) continue;
      const a = dashSegments(boundary - 10, boundary);
      const b = dashSegments(boundary, boundary + 10);
      // The straddling segment's left half ends exactly at boundary in `a`,
      // and its right half starts exactly at boundary in `b`.
      expect(a[a.length - 1]?.[1]).toBeCloseTo(boundary, 9);
      expect(b[0]?.[0]).toBeCloseTo(boundary, 9);
      return;
    }
    throw new Error('test setup failed to find a straddling segment in [−10,+29]');
  });

  describe('where the line is cut', () => {
    it('drops a remainder shorter than 2 ft at a cut end, and keeps it at a seam', () => {
      const sliverLo = DASH_PERIOD_M + DASH_PAINT_LENGTH_M - 0.3;
      expect(dashSegments(sliverLo, 30, { lo: true })[0]![0]).toBeGreaterThan(
        DASH_PERIOD_M * 2 - 1e-9,
      );
      expect(dashSegments(sliverLo, 30)[0]![0]).toBeCloseTo(sliverLo, 9);
      const sliverHi = DASH_PERIOD_M + 0.3;
      const cutHi = dashSegments(0, sliverHi, { hi: true });
      expect(cutHi.length).toBe(1);
      expect(dashSegments(0, sliverHi).length).toBe(2);
    });

    it('keeps a remainder of 2 ft or more at a cut end, and a dash a cut leaves whole', () => {
      const keptLo = DASH_PERIOD_M + DASH_PAINT_LENGTH_M - 0.6;
      expect(dashSegments(keptLo, 30, { lo: true })[0]![0]).toBeCloseTo(keptLo, 9);
      expect(dashSegments(0, 100, { lo: true, hi: true })[0]).toEqual([0, DASH_PAINT_LENGTH_M]);
    });
  });
});

describe('roadTileVertices — true-ratio dashed/solid markings by tier (UI-SPEC §6.7 Roads v2)', () => {
  /** The straight-run marking span roadTileVertices uses for a fully-through N|S or E|W tile. */
  function dashCountFor(z: number): number {
    const centerZ = (z + 0.5) * TILE_METERS;
    return dashSegments(centerZ - TILE_METERS / 2, centerZ + TILE_METERS / 2).length;
  }

  it('two-lane centerline is dashed yellow: its quad count matches dashSegments over the tile span', () => {
    for (const z of [0, 1, 2, 3]) {
      const { colors } = roadTileVertices(0, z, RoadTier.TwoLane, N | S, flatHeightAt);
      expect(countWhere(colors, isMarkingYellow)).toBe(dashCountFor(z) * 6);
      // Plus the two solid white edge lines every paved road carries.
      expect(countWhere(colors, isMarkingWhite)).toBe(2 * 6);
    }
  });

  it('paints a road that does not change exactly where it always did, with no sweep', () => {
    // Every neighbour is the same road, so every line meets itself at both
    // seams and none of them drifts. The geometry has to be identical to the
    // road drawn with no neighbour plans at all — a straight line is one quad,
    // and a sweep that fires on an unchanging road would silently multiply
    // every marking in the city.
    const plain = roadTileVertices(0, 3, RoadTier.Avenue, N | S, flatHeightAt);
    const sameBothSides = roadTileVertices(
      0,
      3,
      RoadTier.Avenue,
      N | S,
      flatHeightAt,
      { n: RoadTier.Avenue, e: RoadTier.None, s: RoadTier.Avenue, w: RoadTier.None },
      presetProfileForTier(RoadTier.Avenue),
      {
        n: carriagewayHalfWidthOf(presetProfileForTier(RoadTier.Avenue)),
        e: 0,
        s: carriagewayHalfWidthOf(presetProfileForTier(RoadTier.Avenue)),
        w: 0,
        plans: {
          n: markingPlan(presetProfileForTier(RoadTier.Avenue)),
          e: null,
          s: markingPlan(presetProfileForTier(RoadTier.Avenue)),
          w: null,
        },
      },
    );
    expect(sameBothSides.positions.length).toBe(plain.positions.length);
  });

  it('sweeps a line across the tile when the road on the far side paints it elsewhere', () => {
    // The neighbour is a narrower road, so this tile's lines have somewhere to
    // go and the paint has to bend to get there — which costs geometry the
    // unchanging road above does not pay.
    const half = carriagewayHalfWidthOf(presetProfileForTier(RoadTier.Avenue));
    const plain = roadTileVertices(0, 3, RoadTier.Avenue, N | S, flatHeightAt);
    const narrows = roadTileVertices(
      0,
      3,
      RoadTier.Avenue,
      N | S,
      flatHeightAt,
      { n: RoadTier.Avenue, e: RoadTier.None, s: RoadTier.TwoLane, w: RoadTier.None },
      presetProfileForTier(RoadTier.Avenue),
      {
        n: half,
        e: 0,
        s: carriagewayHalfWidthOf(presetProfileForTier(RoadTier.TwoLane)),
        w: 0,
        plans: {
          n: markingPlan(presetProfileForTier(RoadTier.Avenue)),
          e: null,
          s: markingPlan(presetProfileForTier(RoadTier.TwoLane)),
          w: null,
        },
      },
    );
    expect(narrows.positions.length).toBeGreaterThan(plain.positions.length);
  });

  it('a straight avenue run carries a yellow left edge line down each side of its median', () => {
    const z = 0;
    const { colors } = roadTileVertices(0, z, RoadTier.Avenue, N | S, flatHeightAt);
    // 2 dashed white lane lines + 2 solid white edge lines at the kerbs.
    expect(countWhere(colors, isMarkingWhite)).toBe(dashCountFor(z) * 2 * 6 + 2 * 6);
    // And two solid yellow ones beside the median: an avenue is a divided
    // road, and the left-hand edge of a divided road is marked yellow. A pair
    // painted over the median's own centre instead is buried the moment the
    // mesh draws the planting, which left the avenue with no yellow at all.
    expect(countWhere(colors, isMarkingYellow)).toBe(2 * 6);
  });

  it('highway draws a yellow left edge and a white right one — never a centre line', () => {
    for (const z of [0, 1]) {
      const { colors } = roadTileVertices(0, z, RoadTier.Highway, N | S, flatHeightAt);
      // One solid yellow: the left edge of a one-way carriageway, the line
      // that tells a driver the median side from the verge side at speed.
      // Never a centre — a motorway has no opposing traffic to separate.
      expect(countWhere(colors, isMarkingYellow)).toBe(6);
      // The right edge line, plus a dashed line between each pair of lanes.
      expect(countWhere(colors, isMarkingWhite)).toBe(6 + dashCountFor(z) * 2 * 6);
    }
  });

  it('lays the shoulders OUTSIDE the edge lines, as asphalt nobody travels', () => {
    // A road running north-south, so the cross-section is measured across X.
    // The hard shoulder is running surface a driver pulls over onto, not a
    // lane: the edge line is the inside of it, and the asphalt runs on past.
    const { positions, colors } = roadTileVertices(0, 0, RoadTier.Highway, N | S, flatHeightAt);
    const pos = toTriples(positions);
    const col = toTriples(colors);
    const centreX = TILE_METERS / 2;
    const paintXs = pos
      .filter((_, i) => isPaint(col[i] as number[]))
      .map((p) => (p[0] as number) - centreX);
    const profile = presetProfileForTier(RoadTier.Highway);
    const half = carriagewayHalfWidthOf(profile); // 7.725 m
    // Nothing is painted out on either shoulder: the outermost paint is the
    // edge line straddling the shoulders' inner faces, a 0.15 m line wide.
    const leftFace = -half + 1.2;
    const rightFace = half - 3;
    expect(Math.min(...paintXs)).toBeGreaterThan(leftFace - 0.15);
    expect(Math.max(...paintXs)).toBeLessThan(rightFace + 0.15);
    // And the edge lines really are AT those faces, not half a metre inside.
    expect(Math.min(...paintXs)).toBeLessThan(leftFace);
    expect(Math.max(...paintXs)).toBeGreaterThan(rightFace);
    // And the carriageway itself still reaches the full width, shoulders
    // included, rather than stopping at the paint.
    const asphaltXs = pos.map((p) => (p[0] as number) - centreX);
    expect(Math.max(...asphaltXs)).toBeGreaterThanOrEqual(half - 1e-6);
  });

  it('white paint is one neutral white on every road, and yellow is one yellow', () => {
    const twoLane = roadTileVertices(0, 0, RoadTier.TwoLane, N | S, flatHeightAt).colors;
    const avenue = roadTileVertices(0, 0, RoadTier.Avenue, N | S, flatHeightAt).colors; // straight run: guarantees dashed lane markings are present
    const highway = roadTileVertices(0, 0, RoadTier.Highway, N | S, flatHeightAt).colors;
    const oneMarkingColor = (colors: number[]): number[] =>
      toTriples(colors).find((t) => isMarkingWhite(t)) as number[];
    const [r1, g1, b1] = oneMarkingColor(twoLane) as [number, number, number];
    const [r2, g2, b2] = oneMarkingColor(avenue) as [number, number, number];
    const [r3, g3, b3] = oneMarkingColor(highway) as [number, number, number];
    expect(r2).toBeCloseTo(r1, 6);
    expect(g2).toBeCloseTo(g1, 6);
    expect(b2).toBeCloseTo(b1, 6);
    expect(r3).toBeCloseTo(r1, 6);
    expect(g3).toBeCloseTo(g1, 6);
    expect(b3).toBeCloseTo(b1, 6);
    expect(Math.abs(r1 - g1)).toBeLessThan(0.05);
    expect(Math.abs(g1 - b1)).toBeLessThan(0.05);
    // Yellow is warm and unmistakably not white.
    const yellow = toTriples(twoLane).find((t) => isMarkingYellow(t)) as number[];
    expect(yellow[0]!).toBeGreaterThan(yellow[2]! + 0.4);
  });

  it('markings orient along whichever travel axis the mask connects (horizontal road)', () => {
    const { colors } = roadTileVertices(0, 0, RoadTier.TwoLane, E | W, flatHeightAt);
    expect(countWhere(colors, isMarkingYellow)).toBe(dashCountFor(0) * 6);
    expect(countWhere(colors, isMarkingWhite)).toBe(2 * 6);
  });
});

describe('roadTileVertices — intersection suppression / proper intersections (mask popcount >= 3)', () => {
  it('a 2-connection straight tile keeps its markings', () => {
    const { colors } = roadTileVertices(0, 0, RoadTier.Highway, N | S, flatHeightAt);
    expect(countWhere(colors, isMarkingWhite)).toBeGreaterThan(0);
  });

  it('a 3-connection T-junction has clean asphalt in its box interior but white stop-line/crosswalk markings on each connected arm', () => {
    const { positions, colors } = controlledJunction(0, 0, RoadTier.Highway, N | E | S);
    // Junction box (core plate, first 6 vertices) stays clean tier-grey asphalt.
    const core = toTriples(colors).slice(0, 6);
    for (const c of core) expect(isMarkingWhite(c)).toBe(false);
    // But its 3 connected arms carry markings (not zero).
    expect(countWhere(colors, isMarkingWhite)).toBeGreaterThan(0);
    expect(vertexCount(positions)).toBeGreaterThan(0);
  });

  it('a full 4-way intersection has clean asphalt in its box interior but markings on all 4 arms', () => {
    const { positions, colors } = controlledJunction(0, 0, RoadTier.Highway, N | E | S | W);
    const core = toTriples(colors).slice(0, 6);
    for (const c of core) expect(isMarkingWhite(c)).toBe(false);
    expect(countWhere(colors, isMarkingWhite)).toBeGreaterThan(0);
    expect(vertexCount(positions)).toBeGreaterThan(0);
  });

  it('but a junction the sim controls with nothing carries no stop line and no crossing', () => {
    // No stop line without a sign or a signal to stop for, and no crossing at
    // a junction where two quiet streets simply meet. The white it does carry
    // is the edge line round its kerb returns — the road's own edge, which is
    // where the running surface ends whoever has right of way, and not a
    // control marking. So the claim is that the CONTROL is what adds paint.
    const { colors } = roadTileVertices(0, 0, RoadTier.TwoLane, N | E | S | W, flatHeightAt);
    const controlled = controlledJunction(0, 0, RoadTier.TwoLane, N | E | S | W);
    expect(countWhere(controlled.colors, isMarkingWhite)).toBeGreaterThan(
      countWhere(colors, isMarkingWhite),
    );
    // And a road that paints no edge line paints nothing here either: an alley
    // turns no kerb and carries no paint of any kind.
    const service = roadTileVertices(0, 0, RoadTier.Alley, N | E | S | W, flatHeightAt);
    expect(countWhere(service.colors, isMarkingWhite)).toBe(0);
  });

  it('carries the edge line round each kerb return, at its distance from the kerb', () => {
    // An uncontrolled junction, so the only white on it is the edge line: no
    // stop bar or crossing to confuse a radius with.
    const { positions, colors } = roadTileVertices(
      0,
      0,
      RoadTier.TwoLane,
      N | E | S | W,
      flatHeightAt,
    );
    const centre = TILE_METERS / 2;
    const half = carriagewayHalfWidthMeters(RoadTier.TwoLane);
    const depth = TILE_METERS / 2 - half;
    const R = Math.min(kerbReturnFor(presetProfileForTier(RoadTier.TwoLane), depth), depth);
    expect(R).toBeGreaterThan(0);
    // The four arc centres: R clear of both kerb lines, on the far side from
    // the junction — the same anchors the kerb return itself turns about.
    const anchors: [number, number][] = [];
    for (const sx of [-1, 1])
      for (const sz of [-1, 1]) anchors.push([centre + sx * (half + R), centre + sz * (half + R)]);

    const verts = toTriples(positions);
    const white = toTriples(colors)
      .map((c, i) => (isMarkingWhite(c) ? verts[i]! : null))
      .filter((v): v is number[] => v !== null)
      .map((v) => ({ dx: v[0]! - centre, dz: v[2]! - centre }));
    expect(white.length).toBeGreaterThan(0);

    // Past the point where the arc leaves the kerb line, the arm runs straight
    // and so does its line; between those points the paint is turning.
    const onStub = (p: { dx: number; dz: number }): boolean =>
      Math.abs(p.dz) > half + R + 1e-6 || Math.abs(p.dx) > half + R + 1e-6;
    const turning = white.filter((p) => !onStub(p));
    expect(turning.length).toBeGreaterThan(0);

    // Concentric with the kerb: every scrap of the paint that turns is the
    // same distance from the centre the kerb turns about, give or take the
    // width of the line. Paint that drifted relative to the kerb spreads here.
    const radii = turning.map((p) =>
      Math.min(...anchors.map(([ax, az]) => Math.hypot(p.dx + centre - ax, p.dz + centre - az))),
    );
    const lo = Math.min(...radii);
    const hi = Math.max(...radii);
    expect(hi - lo).toBeLessThanOrEqual(2 * 0.075 + 1e-6);
    // At the same distance inside the kerb the straight line keeps, so the arc
    // arrives exactly on the line each arm carries.
    expect((lo + hi) / 2).toBeCloseTo(R + EDGE_LINE_MARGIN_M, 6);

    // And the line REACHES THE TILE EDGE on all four sides, so it meets the
    // line coming the other way instead of stopping short. The junction paints
    // no straight markings of its own, so without the stub past the arc the
    // edge line is cut at every junction — which is not a gap a crossing puts
    // there, and is what a player sees as the paint coming away from the road.
    const edge = TILE_METERS / 2;
    for (const reach of [
      Math.max(...white.map((p) => p.dz)),
      -Math.min(...white.map((p) => p.dz)),
      Math.max(...white.map((p) => p.dx)),
      -Math.min(...white.map((p) => p.dx)),
    ]) {
      expect(reach).toBeCloseTo(edge, 6);
    }
  });

  it('a roundabout puts an island in the box instead of crossings', () => {
    const round = controlledJunction(0, 0, RoadTier.TwoLane, N | E | S | W, 'roundabout');
    const stopped = controlledJunction(0, 0, RoadTier.TwoLane, N | E | S | W, 'allWayStop');
    // The island is planted, which nothing else on a plain street tile is.
    expect(countWhere(round.colors, isMedianGrass)).toBeGreaterThan(0);
    expect(countWhere(stopped.colors, isMedianGrass)).toBe(0);
    // Still painted — the apron and a yield line across every entry — but not
    // with a crossing, so it is not simply the junction treatment plus a disc.
    expect(countWhere(round.colors, isMarkingWhite)).toBeGreaterThan(0);
    expect(countWhere(round.colors, isMarkingWhite)).not.toBe(
      countWhere(stopped.colors, isMarkingWhite),
    );
  });

  it('yields on every entry of a roundabout, and only on the entries there are', () => {
    const three = controlledJunction(0, 0, RoadTier.TwoLane, N | E | S, 'roundabout');
    const four = controlledJunction(0, 0, RoadTier.TwoLane, N | E | S | W, 'roundabout');
    // One more arm is one more row of triangles; the island is the same either way.
    expect(countWhere(four.colors, isMarkingWhite)).toBeGreaterThan(
      countWhere(three.colors, isMarkingWhite),
    );
    expect(countWhere(four.colors, isMedianGrass)).toBe(countWhere(three.colors, isMedianGrass));
  });

  it('runs no centre line through a roundabout, whatever joins it', () => {
    // A two-lane crossed only by gravel would otherwise keep its markings
    // across the box, the way a main road runs past a farm track.
    const neighbors = {
      n: RoadTier.Gravel,
      e: RoadTier.Gravel,
      s: RoadTier.Gravel,
      w: RoadTier.Gravel,
    };
    const through = roadTileVertices(
      0,
      0,
      RoadTier.TwoLane,
      N | E | S | W,
      flatHeightAt,
      neighbors,
    );
    const round = roadTileVertices(
      0,
      0,
      RoadTier.TwoLane,
      N | E | S | W,
      flatHeightAt,
      neighbors,
      undefined,
      undefined,
      undefined,
      'roundabout',
    );
    expect(countWhere(through.colors, isMarkingYellow)).toBeGreaterThan(0);
    expect(countWhere(round.colors, isMarkingYellow)).toBe(0);
  });

  it('a give-way gets its crossing but no stop bar, which is what a give-way means', () => {
    const yielded = controlledJunction(0, 0, RoadTier.TwoLane, N | E | S | W, 'yield');
    const stopped = controlledJunction(0, 0, RoadTier.TwoLane, N | E | S | W, 'allWayStop');
    const painted = countWhere(yielded.colors, isMarkingWhite);
    expect(painted).toBeGreaterThan(0);
    expect(painted).toBeLessThan(countWhere(stopped.colors, isMarkingWhite));
  });

  it('a 90-degree corner (popcount 2, non-collinear) is NOT a junction and keeps its existing plain marking behavior, unchanged', () => {
    const { colors } = roadTileVertices(0, 0, RoadTier.TwoLane, N | E, flatHeightAt);
    // Corners never get stop-lines/crosswalks (those require popcount >= 3) —
    // whatever markings appear come only from the ordinary per-axis logic.
    const count = countWhere(colors, isMarkingWhite);
    expect(count % 6).toBe(0);
  });
});

describe('junctionArmLayout — a crosswalk and a stop line at their real size', () => {
  it('lays them in the order a driver meets them: crossing from the kerb line, a gap, then the stop line', () => {
    const layout = junctionArmLayout(5);
    // Measured outward from the junction's centre. The crossing starts on the
    // crossing road's kerb line, and a stop line stands 1.2 m in advance of
    // its nearest line, stopping past the crossing being stopping on the
    // people using it.
    expect(layout.crosswalkNear).toBe(5);
    expect(layout.stopLineNear - layout.crosswalkFar).toBeCloseTo(1.2, 9);
    expect(layout.stopLineFar - layout.stopLineNear).toBeCloseTo(0.4, 9);
  });

  it('is as deep as the footway it carries across, never narrower than a crossing may be', () => {
    const footway = junctionArmLayout(6.25, SIDEWALK_WIDTH_M);
    expect(footway.crosswalkFar - footway.crosswalkNear).toBeCloseTo(SIDEWALK_WIDTH_M, 9);
    const wide = junctionArmLayout(6.25, 3);
    expect(wide.crosswalkFar - wide.crosswalkNear).toBeCloseTo(3, 9);
    // A road with next to no verge still gets a crossing a person can stand in.
    const tight = junctionArmLayout(6.25, 0.5);
    expect(tight.crosswalkFar - tight.crosswalkNear).toBeCloseTo(1.8, 9);
  });

  it('keeps its real size whatever the road', () => {
    const narrow = junctionArmLayout(2, SIDEWALK_WIDTH_M);
    const broad = junctionArmLayout(9, SIDEWALK_WIDTH_M);
    expect(narrow.crosswalkFar - narrow.crosswalkNear).toBeCloseTo(
      broad.crosswalkFar - broad.crosswalkNear,
      9,
    );
    expect(narrow.stopLineNear - narrow.crosswalkFar).toBeCloseTo(
      broad.stopLineNear - broad.crosswalkFar,
      9,
    );
  });
});

describe('crosswalkBarCentres — zebra-stripe placement', () => {
  it('returns [] for a non-positive span', () => {
    expect(crosswalkBarCentres(0, 0)).toEqual([]);
    expect(crosswalkBarCentres(1, -1)).toEqual([]);
  });

  it('places one bar in the middle of a span too narrow for two', () => {
    expect(crosswalkBarCentres(-0.3, 0.3)).toEqual([0]);
  });

  it('meets the kerb at both ends and every bar stays within the span', () => {
    for (const half of [2, 4.8, 6.8, 7.36]) {
      const centres = crosswalkBarCentres(-half, half);
      expect(centres.length).toBeGreaterThan(1);
      for (const c of centres) expect(Math.abs(c) + 0.225).toBeLessThanOrEqual(half + 1e-9);
      expect(centres[0]! - 0.225).toBeCloseTo(-half, 9);
      expect(centres[centres.length - 1]! + 0.225).toBeCloseTo(half, 9);
    }
  });

  it('spaces bars evenly at no less than the 1.05 m period', () => {
    const centres = crosswalkBarCentres(-6.8, 6.8);
    expect(centres.length).toBeGreaterThan(2);
    const pitch = centres[1]! - centres[0]!;
    expect(pitch).toBeGreaterThanOrEqual(1.05 - 1e-9);
    expect(pitch).toBeLessThan(1.2);
    for (let i = 1; i < centres.length; i++) {
      expect(centres[i]! - centres[i - 1]!).toBeCloseTo(pitch, 9);
    }
  });

  it('is symmetric about the middle of the span and fits more bars in a wider one', () => {
    const centres = crosswalkBarCentres(-4.8, 4.8);
    centres.forEach((c, i) => expect(c).toBeCloseTo(-centres[centres.length - 1 - i]!, 9));
    expect(crosswalkBarCentres(-6.8, 6.8).length).toBeGreaterThan(centres.length);
  });
});

describe('roadTileVertices — proper intersections: stop-line + crosswalk bars appear per connected arm', () => {
  it('a T-junction (N|E|S) draws markings on exactly the 3 connected arms, none within the unconnected (W) curb strip', () => {
    const { positions, colors } = controlledJunction(5, 5, RoadTier.TwoLane, N | E | S);
    const posTriples = toTriples(positions);
    const colorTriples = toTriples(colors);
    const centerX = 5.5 * TILE_METERS;
    // The W side has no road neighbor, so it carries a curb strip from the
    // tile's outer W edge (centerX - 8) in to the carriageway edge
    // (centerX - coreHalf); no marking vertex should ever fall inside that span.
    const coreHalf = TILE_METERS * TWO_LANE_HALF_WIDTH_FRACTION; // TwoLane core half-width (see carriageway-ratio tests)
    const westCurbInnerEdge = centerX - coreHalf;
    let sawMarkingInWestCurb = false;
    for (let i = 0; i < posTriples.length; i++) {
      if (isMarkingWhite(colorTriples[i] as number[])) {
        const worldX = (posTriples[i] as number[])[0] as number;
        if (worldX < westCurbInnerEdge) sawMarkingInWestCurb = true;
      }
    }
    expect(sawMarkingInWestCurb).toBe(false); // W has no road neighbor -> no arm markings there
    expect(countWhere(colors, isMarkingWhite)).toBeGreaterThan(0);
  });

  it('a full 4-way junction on a tight (highway) tier still emits non-degenerate, non-overlapping arm markings on all 4 sides', () => {
    const { colors } = controlledJunction(2, 2, RoadTier.Highway, N | E | S | W);
    expect(countWhere(colors, isMarkingWhite)).toBeGreaterThan(0);
  });

  it('a 4-way junction draws strictly more marking geometry than a 3-way T-junction (one more arm worth of stop-line + crosswalk)', () => {
    const tCount = countWhere(
      controlledJunction(5, 5, RoadTier.TwoLane, N | E | S).colors,
      isMarkingWhite,
    );
    const fourCount = countWhere(
      controlledJunction(5, 5, RoadTier.TwoLane, N | E | S | W).colors,
      isMarkingWhite,
    );
    expect(fourCount).toBeGreaterThan(tCount);
  });
});

describe('roadTileVertices — lane-use arrows on the last tile before a junction', () => {
  /** A straight run tile told which way the junction it approaches lies. */
  const approach = (
    tier: RoadTier,
    toward: RoadFlow,
    mask = N | S,
    flow: RoadFlow = RoadFlow.None,
    allowed: number = DEFAULT_ALLOWED,
    zone: { distance: number; pocket: boolean; storageHead?: boolean } = {
      distance: 0,
      pocket: false,
    },
  ): { positions: number[]; colors: number[] } =>
    roadTileVertices(
      4,
      4,
      tier,
      mask,
      flatHeightAt,
      undefined,
      undefined,
      undefined,
      flow,
      undefined,
      { toward, allowed, openness: 1, laneAllowed: 0, ...zone },
    );

  const plain = (tier: RoadTier, mask = N | S): { positions: number[]; colors: number[] } =>
    roadTileVertices(4, 4, tier, mask, flatHeightAt);

  it('paints nothing on a single-lane approach, which does everything anyway', () => {
    // A two-lane street has one lane each way, so no lane needs telling apart.
    const painted = countWhere(approach(RoadTier.TwoLane, RoadFlow.South).colors, isMarkingWhite);
    expect(painted).toBe(countWhere(plain(RoadTier.TwoLane).colors, isMarkingWhite));
  });

  it('paints an arrow per lane on a four-lane approach', () => {
    const arrowed = approach(RoadTier.FourLane, RoadFlow.South);
    expect(countWhere(arrowed.colors, isMarkingWhite)).toBeGreaterThan(
      countWhere(plain(RoadTier.FourLane).colors, isMarkingWhite),
    );
  });

  it('gives a two-lane street a lane it does not have, and an arrow to go in it', () => {
    const pocket = { distance: 0, pocket: true };
    const street = approach(RoadTier.TwoLane, RoadFlow.South);
    const pocketed = approach(
      RoadTier.TwoLane,
      RoadFlow.South,
      N | S,
      RoadFlow.None,
      DEFAULT_ALLOWED,
      pocket,
    );
    // One lane each way paints no lane-use arrow at all; with the pocket there
    // are two lanes to tell apart, so there is something to say.
    expect(countWhere(pocketed.colors, isMarkingWhite)).toBeGreaterThan(
      countWhere(street.colors, isMarkingWhite),
    );
    // And the asphalt is wider for the lane it gained, so the paint is on road.
    const spread = (v: { positions: number[] }): number =>
      Math.max(...toTriples(v.positions).map((p) => Math.abs(p[0]! - 4.5 * TILE_METERS)));
    expect(spread(pocketed)).toBeGreaterThan(spread(street));
  });

  it('carries the pocket down the whole approach zone, and the arrows only at its head', () => {
    const atHead = approach(
      RoadTier.TwoLane,
      RoadFlow.South,
      N | S,
      RoadFlow.None,
      DEFAULT_ALLOWED,
      {
        distance: 0,
        pocket: true,
      },
    );
    const behind = approach(
      RoadTier.TwoLane,
      RoadFlow.South,
      N | S,
      RoadFlow.None,
      DEFAULT_ALLOWED,
      {
        distance: 1,
        pocket: true,
      },
    );
    const spread = (v: { positions: number[] }): number =>
      Math.max(...toTriples(v.positions).map((p) => Math.abs(p[0]! - 4.5 * TILE_METERS)));
    // The same widened cross-section a tile further back...
    expect(spread(behind)).toBeCloseTo(spread(atHead), 6);
    // ...but the arrows belong on the tile the driver reads them from.
    expect(countWhere(behind.colors, isMarkingWhite)).toBeLessThan(
      countWhere(atHead.colors, isMarkingWhite),
    );
  });

  it('repeats the bay arrow at the head of a storage longer than a tile, in the bay lane alone', () => {
    const at = (
      distance: number,
      storageHead: boolean,
    ): { positions: number[]; colors: number[] } =>
      approach(RoadTier.TwoLane, RoadFlow.South, N | S, RoadFlow.None, DEFAULT_ALLOWED, {
        distance,
        pocket: true,
        storageHead,
      });
    const white = (v: { colors: number[] }): number => countWhere(v.colors, isMarkingWhite);
    const head = at(1, true);
    const body = at(1, false);
    const stopLine = at(0, false);
    // One more arrow on the head tile than on the same tile without the mark...
    expect(white(head)).toBeGreaterThan(white(body));
    // ...and fewer than the stop line's, which arrows the through lane as well.
    expect(white(head) - white(body)).toBeLessThan(white(stopLine) - white(body));
    // The arrow stands in the far half of the tile, where the taper ends.
    const farZ = (v: { positions: number[]; colors: number[] }): number => {
      const pos = toTriples(v.positions);
      const col = toTriples(v.colors);
      const zs: number[] = [];
      const bodyKeys = new Set(
        toTriples(body.positions).map((p, i) =>
          isMarkingWhite(toTriples(body.colors)[i] as number[]) ? p.join() : '',
        ),
      );
      for (let i = 0; i < pos.length; i++) {
        if (!isMarkingWhite(col[i] as number[]) || bodyKeys.has((pos[i] as number[]).join()))
          continue;
        zs.push((pos[i] as number[])[2]! - 4.5 * TILE_METERS);
      }
      return zs.length === 0 ? 0 : zs.reduce((a, b) => a + b, 0) / zs.length;
    };
    // Heading south the far edge is toward -z.
    expect(farZ(head)).toBeLessThan(-TILE_METERS / 4);
  });

  it('arrows only the half of the carriageway that is driving toward the junction', () => {
    // Right-hand traffic: heading south (+Z), the approaching lanes are the
    // ones west of the centreline, so every arrow vertex is at negative x.
    const centreX = 4.5 * TILE_METERS;
    const arrowed = approach(RoadTier.FourLane, RoadFlow.South);
    const posTriples = toTriples(arrowed.positions);
    const colorTriples = toTriples(arrowed.colors);
    // The arrow paint is whatever white the plain tile does not have; look at
    // where the extra white sits by sign of x, on both halves.
    let west = 0;
    let east = 0;
    for (let i = 0; i < posTriples.length; i++) {
      if (!isMarkingWhite(colorTriples[i] as number[])) continue;
      const dx = (posTriples[i] as number[])[0]! - centreX;
      if (dx < -0.2) west++;
      else if (dx > 0.2) east++;
    }
    // A plain four-lane paints symmetrically, so the asymmetry IS the arrows.
    expect(west).toBeGreaterThan(east);
  });

  it('arrows the other half when the junction is the other way', () => {
    const centreX = 4.5 * TILE_METERS;
    const sideOf = (toward: RoadFlow): number => {
      const v = approach(RoadTier.FourLane, toward);
      const pos = toTriples(v.positions);
      const col = toTriples(v.colors);
      let sum = 0;
      for (let i = 0; i < pos.length; i++) {
        if (isMarkingWhite(col[i] as number[])) sum += (pos[i] as number[])[0]! - centreX;
      }
      return sum;
    };
    expect(sideOf(RoadFlow.South)).toBeLessThan(0);
    expect(sideOf(RoadFlow.North)).toBeGreaterThan(0);
  });

  it('takes an arrow away when the turn it showed is banned', () => {
    const free = approach(RoadTier.FourLane, RoadFlow.South);
    const noLeft = approach(
      RoadTier.FourLane,
      RoadFlow.South,
      N | S,
      RoadFlow.None,
      Movement.Through | Movement.Right,
    );
    expect(countWhere(noLeft.colors, isMarkingWhite)).toBeLessThan(
      countWhere(free.colors, isMarkingWhite),
    );
    // Banning everything but the left leaves less paint again: the through
    // heads and the right hook both go.
    const leftOnly = approach(
      RoadTier.FourLane,
      RoadFlow.South,
      N | S,
      RoadFlow.None,
      Movement.Left,
    );
    expect(countWhere(leftOnly.colors, isMarkingWhite)).toBeLessThan(
      countWhere(noLeft.colors, isMarkingWhite),
    );
  });

  it('paints nothing on a road that paints nothing', () => {
    for (const tier of [RoadTier.Gravel, RoadTier.Alley]) {
      expect(
        countWhere(approach(tier, RoadFlow.South).colors, isMarkingWhite),
        `tier ${tier}`,
      ).toBe(countWhere(plain(tier).colors, isMarkingWhite));
    }
  });

  it('arrows a one-way street only where it runs toward the junction', () => {
    const toward = approach(RoadTier.OneWay, RoadFlow.South, N | S, RoadFlow.South);
    const away = approach(RoadTier.OneWay, RoadFlow.South, N | S, RoadFlow.North);
    expect(countWhere(toward.colors, isMarkingWhite)).toBeGreaterThan(
      countWhere(away.colors, isMarkingWhite),
    );
  });
});

describe('isAvenueMedianEligible (UI-SPEC §6.7 Roads v2)', () => {
  it('is false for every tier other than the one it names', () => {
    expect(isAvenueMedianEligible(RoadTier.TwoLane, N | S)).toBe(false);
    expect(isAvenueMedianEligible(RoadTier.Highway, N | S)).toBe(false);
  });

  it('is true for straight collinear runs (single connection or opposite-pair)', () => {
    for (const mask of [N, E, S, W, N | S, E | W]) {
      expect(isAvenueMedianEligible(RoadTier.Avenue, mask)).toBe(true);
    }
  });

  it('is false for a disconnected tile (popcount 0 — not a "run")', () => {
    expect(isAvenueMedianEligible(RoadTier.Avenue, 0)).toBe(false);
  });

  it('is false for a 90-degree corner (popcount 2, non-collinear)', () => {
    for (const mask of [N | E, E | S, S | W, W | N]) {
      expect(isAvenueMedianEligible(RoadTier.Avenue, mask)).toBe(false);
    }
  });

  it('is false for any junction (popcount >= 3)', () => {
    for (const mask of [N | E | S, N | E | W, N | S | W, E | S | W, N | E | S | W]) {
      expect(isAvenueMedianEligible(RoadTier.Avenue, mask)).toBe(false);
    }
  });
});

describe('roadTileVertices — avenue median (UI-SPEC §6.7 Roads v2)', () => {
  it('a straight avenue run and a corner carry a raised concrete-edged grass median; a junction does not', () => {
    const straight = roadTileVertices(0, 0, RoadTier.Avenue, N | S, flatHeightAt).colors;
    const corner = roadTileVertices(0, 0, RoadTier.Avenue, N | E, flatHeightAt).colors;
    const junction = roadTileVertices(0, 0, RoadTier.Avenue, N | E | S, flatHeightAt).colors;
    expect(countWhere(straight, isMedianGrass)).toBeGreaterThan(0);
    expect(countWhere(straight, isConcreteBand)).toBeGreaterThan(0);
    expect(countWhere(corner, isMedianGrass)).toBeGreaterThan(0);
    expect(countWhere(corner, isConcreteBand)).toBeGreaterThan(0);
    expect(countWhere(junction, isMedianGrass)).toBe(0);
  });

  it('the median sits raised above the road surface', () => {
    const { positions, colors } = roadTileVertices(0, 0, RoadTier.Avenue, N | S, flatHeightAt);
    const posTriples = toTriples(positions);
    const colorTriples = toTriples(colors);
    const roadY = (posTriples[0] as number[])[1] as number; // core quad's first vertex
    const grassIndex = colorTriples.findIndex((t) => isMedianGrass(t));
    expect(grassIndex).toBeGreaterThanOrEqual(0);
    const grassY = (posTriples[grassIndex] as number[])[1] as number;
    expect(grassY).toBeGreaterThan(roadY);
  });

  it('other tiers never carry the avenue median', () => {
    const twoLane = roadTileVertices(0, 0, RoadTier.TwoLane, N | S, flatHeightAt).colors;
    const highway = roadTileVertices(0, 0, RoadTier.Highway, N | S, flatHeightAt).colors;
    expect(countWhere(twoLane, isMedianGrass)).toBe(0);
    expect(countWhere(highway, isMedianGrass)).toBe(0);
  });
});

describe('roadTileVertices — the concrete divider (UI-SPEC §6.7 Roads v2)', () => {
  // A barrier separates two carriageways, so it is drawn where the section
  // carries a barrier PIECE. Assumed of the motorway class instead, it lands
  // down the centre of a road that is one carriageway — a wall through the
  // middle lane.
  const barriered: RoadProfile = {
    class: 'divided',
    pieces: [
      { kind: 'travel', width: 3.6, flow: 'back' },
      { kind: 'travel', width: 3.6, flow: 'back' },
      { kind: 'barrier', width: 0.6 },
      { kind: 'travel', width: 3.6, flow: 'fwd' },
      { kind: 'travel', width: 3.6, flow: 'fwd' },
    ],
  };
  /**
   * Raised concrete vertices only. A corner and a junction still emit
   * concrete-ish colours on their unconnected sides, so height is what tells
   * the barrier from them.
   */
  const raisedBand = (v: { positions: number[]; colors: number[] }): number => {
    const pos = toTriples(v.positions);
    const col = toTriples(v.colors);
    const roadY = (pos[0] as number[])[1] as number;
    return pos.filter(
      (p, i) => isConcreteBand(col[i] as number[]) && (p[1] as number) > roadY + 0.1,
    ).length;
  };

  it('a straight run carries a raised concrete barrier band; a corner and a junction do not', () => {
    const at = (mask: number): { positions: number[]; colors: number[] } =>
      roadTileVertices(0, 0, RoadTier.Avenue, mask, flatHeightAt, undefined, barriered);
    expect(raisedBand(at(N | S))).toBeGreaterThan(0);
    expect(raisedBand(at(N | E))).toBe(0);
    expect(raisedBand(at(N | E | S))).toBe(0);
  });

  it('a motorway carriageway carries none — there is no middle for a wall', () => {
    const straight = roadTileVertices(0, 0, RoadTier.Highway, N | S, flatHeightAt);
    expect(raisedBand(straight)).toBe(0);
  });
});

describe('hasMedianTree — deterministic per-tile placement (UI-SPEC §6.7 Roads v2: "~every 2nd tile, from tile hash")', () => {
  it('is a pure, deterministic function of (x, z)', () => {
    expect(hasMedianTree(3, 7)).toBe(hasMedianTree(3, 7));
    expect(hasMedianTree(100, -4)).toBe(hasMedianTree(100, -4));
  });

  it('is not simply "every even tile" or "every odd tile" (varies with both coordinates)', () => {
    const rowSamples = Array.from({ length: 20 }, (_, x) => hasMedianTree(x, 0));
    expect(new Set(rowSamples).size).toBe(2); // both true and false occur
  });

  it('lands close to 50% true density across a long straight run (never uses Math.random)', () => {
    let trueCount = 0;
    const sampleSize = 200;
    for (let z = 0; z < sampleSize; z++) if (hasMedianTree(0, z)) trueCount++;
    const fraction = trueCount / sampleSize;
    expect(fraction).toBeGreaterThan(0.3);
    expect(fraction).toBeLessThan(0.7);
  });
});

describe('roadTileVertices — vertex count sanity per tile kind', () => {
  it('every (tier, mask) combination emits whole quads with matching position/color lengths', () => {
    for (const tier of [RoadTier.TwoLane, RoadTier.Avenue, RoadTier.Highway]) {
      for (let mask = 0; mask <= 15; mask++) {
        const { positions, colors } = roadTileVertices(3, 3, tier, mask, flatHeightAt);
        expect(positions.length % 18).toBe(0); // whole quads: 6 vertices * 3 comps
        expect(colors.length).toBe(positions.length);
      }
    }
  });

  it('lone tile (mask 0): core plate + 2 flank kerbs + a rounded end and its kerb ring at each end', () => {
    // Both ends of a lone tile are dead ends, so it carries two of everything
    // a dangling stub carries at its one.
    const bothEnds = 2 * (END_CAP_SEGMENTS * 3 + END_CAP_SEGMENTS * 6);
    const { positions, colors } = roadTileVertices(0, 0, RoadTier.TwoLane, 0, flatHeightAt);
    const paint = countWhere(colors, isPaint);
    expect(vertexCount(positions, colors) - paint).toBe(3 * 6 + bothEnds);
  });

  it('a lone tile of a divided road still carries its median — it is a run one tile long, not a bare patch', () => {
    const lone = roadTileVertices(0, 0, RoadTier.Avenue, 0, flatHeightAt);
    const run = roadTileVertices(0, 0, RoadTier.Avenue, E | W, flatHeightAt);
    // The same island a straight run of this road lays down, but a nose at each
    // end of it, where the run goes on into the next tile.
    expect(countWhere(run.colors, isConcreteBand)).toBeGreaterThan(0);
    expect(countWhere(lone.colors, isConcreteBand)).toBeGreaterThan(0);
    expect(countWhere(lone.colors, isMedianGrass)).toBeGreaterThan(0);
  });

  it('T-junction (mask N|E|S, popcount 3): the structural quad count matches the hand-derived total, plus non-zero marking geometry', () => {
    // core(6) + ext N,E,S(18) + curb W(6) = 30, plus 2 kerb-return corners
    // (NE, SE) — each a carriageway fan (SEG*3) + a footway following the arc
    // (SEG*6) + the straight kerb either side of the arc (2 quads, 12).
    const rounded = JUNCTION_CORNER_SEGMENTS * 12 + 12;
    const { positions, colors } = controlledJunction(5, 5, RoadTier.TwoLane, N | E | S);
    const markingVerts = countWhere(colors, isPaint);
    // Its six kerb ramps cut the footway round them and lay a slope in each
    // cut: 204 vertices in all (33 each, six more where two cuts share a strip).
    expect(vertexCount(positions, colors)).toBe(30 + 2 * rounded + markingVerts + 204);
    expect(markingVerts).toBeGreaterThan(0); // v2: junctions now carry arm markings
  });

  it('full 4-way intersection (mask 15): the structural quad count matches the hand-derived total, plus non-zero marking geometry', () => {
    // core(6) + 4 ext(24) = 30, plus 4 kerb-return corners (fan SEG*3 + footway
    // along the arc SEG*6 + the straight kerb either side of it, 2 quads = 12).
    const rounded = JUNCTION_CORNER_SEGMENTS * 12 + 12;
    const { positions, colors } = controlledJunction(5, 5, RoadTier.TwoLane, 15);
    const markingVerts = countWhere(colors, isMarkingWhite);
    // Each of its eight kerb ramps adds 33 vertices: the footway cut round it
    // and the slope laid in the cut.
    expect(vertexCount(positions, colors)).toBe(30 + 4 * rounded + markingVerts + 8 * 33);
    expect(markingVerts).toBeGreaterThan(0); // v2: junctions now carry arm markings on every side
  });
});

describe('roadTileVertices — terrain-conforming tessellation on slopes', () => {
  // Rises 0.2 m per tile in x — well above the flatness epsilon, so plate
  // quads must subdivide to hug the slope instead of spanning it flat.
  const slopedHeightAt = (x: number): number => x * 0.2;
  /**
   * A flat two-lane straight run: the core plate and its two flank kerbs, plus
   * the lines painted on it. Hard-coded so a plate that silently starts
   * subdividing flat ground fails here. How many quads the paint takes follows
   * DASH_PERIOD_M, so a change to the broken-line metric is expected to move
   * this figure — and nothing else is.
   */
  const FLAT_STRAIGHT_RUN_VERTS = 18 + 6 * 6;

  it('emits the same vertex count as before on flat terrain (no needless subdivision)', () => {
    // A straight run: the plain rectangular case, with none of a lone tile's
    // or a junction's extra geometry to hide a subdivision in.
    const flat = roadTileVertices(0, 0, RoadTier.TwoLane, N | S, flatHeightAt);
    expect(vertexCount(flat.positions, flat.colors)).toBe(FLAT_STRAIGHT_RUN_VERTS);
  });

  it('emits more vertices on a slope (quads split into sub-cells)', () => {
    const sloped = roadTileVertices(0, 0, RoadTier.TwoLane, N | S, slopedHeightAt);
    expect(vertexCount(sloped.positions)).toBeGreaterThan(FLAT_STRAIGHT_RUN_VERTS);
  });

  it('every plate vertex sits on (never below) its own terrain height', () => {
    const { positions } = roadTileVertices(0, 0, RoadTier.TwoLane, 0, slopedHeightAt);
    for (let i = 0; i < positions.length; i += 3) {
      const x = positions[i]!;
      const y = positions[i + 1]!;
      expect(y).toBeGreaterThanOrEqual(slopedHeightAt(x) - 1e-6);
    }
  });
});

describe('RoadMeshRenderer — night dimming', () => {
  it('carries the one night tint as a shader uniform, not a mutated material colour, so no chunk can keep a stale tint', () => {
    const scene = new THREE.Scene();
    const renderer = new RoadMeshRenderer(scene, flatHeightAt);
    renderer.apply([makeDelta(0, 0, RoadTier.TwoLane)]);
    const material = (scene.children[0] as THREE.Mesh).material as MeshLambertNodeMaterial;

    expect(material).toBeInstanceOf(MeshLambertNodeMaterial);
    expect(material.vertexColors).toBe(true);
    expect(material.colorNode).not.toBeNull();
    expect(renderer.nightFactor()).toBe(0);
    renderer.setNightFactor(1);
    expect(renderer.nightFactor()).toBe(1);
    renderer.setNightFactor(0.4);
    expect(renderer.nightFactor()).toBeCloseTo(0.4, 9);
    renderer.setNightFactor(7);
    expect(renderer.nightFactor()).toBe(1);
    renderer.setNightFactor(-3);
    expect(renderer.nightFactor()).toBe(0);
    // The tint lives in the colour node: the material's own colour never moves.
    renderer.setNightFactor(1);
    expect(material.color.toArray()).toEqual([1, 1, 1]);
  });

  it('draws every layer of a road, its end caps and its far chunks with the one tinted material', () => {
    const scene = new THREE.Scene();
    const renderer = new RoadMeshRenderer(scene, flatHeightAt);
    const tiles = [];
    for (let x = 2; x < 40; x += 1) tiles.push(makeDelta(x, 3, RoadTier.TwoLane));
    renderer.apply(tiles);
    const roadMeshes = scene.children.filter(
      (c): c is THREE.Mesh => c instanceof THREE.Mesh && c.userData['underground'] === 'road',
    );
    // 38 tiles of 20 m span more than one 16-tile chunk.
    expect(roadMeshes.length).toBeGreaterThan(1);
    const material = roadMeshes[0]!.material;
    for (const mesh of roadMeshes) expect(mesh.material).toBe(material);
    expect(material).toBeInstanceOf(MeshLambertNodeMaterial);
  });
});

describe('RoadMeshRenderer — a dead end follows the ground it faces', () => {
  it('draws its cap beyond the tile edge until a building stands on the tile it faces, and again once it is gone', () => {
    const scene = new THREE.Scene();
    const renderer = new RoadMeshRenderer(scene, () => 0);
    const taken = new Set<number>();
    const at = (x: number, z: number): number => z * MAP_SIZE + x;
    renderer.setGroundOpen((x, z) => !taken.has(at(x, z)));
    renderer.apply([
      makeDelta(3, 3, RoadTier.TwoLane, E),
      makeDelta(4, 3, RoadTier.TwoLane, E | W),
      makeDelta(5, 3, RoadTier.TwoLane, W),
    ]);
    const farthestEast = (): number => {
      let far = -Infinity;
      for (const c of scene.children) {
        if (!(c instanceof THREE.Mesh)) continue;
        const p = c.geometry.getAttribute('position');
        for (let i = 0; i < p.count; i++) far = Math.max(far, p.getX(i));
      }
      return far;
    };
    const edge = 6 * TILE_METERS;
    expect(farthestEast()).toBeGreaterThan(edge);

    taken.add(at(6, 3));
    renderer.groundChanged([at(6, 3)]);
    expect(farthestEast()).toBeLessThanOrEqual(edge + 1e-6);

    taken.delete(at(6, 3));
    renderer.groundChanged([at(6, 3)]);
    expect(farthestEast()).toBeGreaterThan(edge);
  });
});

describe('roadTileVertices — cosmetic corner rounding (UI-SPEC §6.18 #5 "Rounded roads")', () => {
  /** World Y an end-cap vertex sits at under flatHeightAt (hAt=0): exactly CAP_Y_OFFSET. */
  const isAtFilletHeight = (y: number): boolean => Math.abs(y - CAP_Y_OFFSET) < 1e-6;

  it('a dangling road end (popcount 1) adds exactly END_CAP_SEGMENTS extra triangles beyond the structural + marking total', () => {
    const { positions, colors } = roadTileVertices(0, 0, RoadTier.TwoLane, N, flatHeightAt);
    // The cap is counted by what it is rather than by subtracting everything
    // else, so a road that paints one more line does not move the total: the
    // asphalt fan sits at the cap height, the curb ring at curb height with
    // the tile's two straight flank curbs.
    const pos = toTriples(positions);
    const col = toTriples(colors);
    const fan = pos.filter((pt) => isAtFilletHeight(pt[1] as number)).length;
    expect(fan).toBe(END_CAP_SEGMENTS * 3);
    const ring = pos.filter(
      (pt, i) =>
        isSidewalk(col[i] as number[]) && Math.abs((pt[1] as number) - CURB_Y_OFFSET) < 1e-6,
    ).length;
    expect(ring).toBe(END_CAP_SEGMENTS * 6 + 2 * 6);
  });

  it('sits flush with the road (a hair above, below curb height) so the cap reads as continued pavement with no lip', () => {
    // Cap asphalt is coplanar-ish with the road (ROAD_Y_OFFSET 0.15), only a
    // hair above to render over any seam — and well BELOW curb height (0.23),
    // unlike a raised curb-return.
    expect(CAP_Y_OFFSET).toBeGreaterThan(0.15);
    expect(CAP_Y_OFFSET).toBeLessThan(0.16);
  });

  it('all four dangling-end masks (N, E, S, W) add an end-cap fan', () => {
    for (const mask of [N, E, S, W]) {
      const { positions } = roadTileVertices(4, 4, RoadTier.TwoLane, mask, flatHeightAt);
      expect(toTriples(positions).some((p) => isAtFilletHeight(p[1] as number))).toBe(true);
    }
  });

  it('a straight run (popcount 2, collinear) and any junction (popcount >= 3) get NO fillet/cap', () => {
    for (const mask of [N | S, E | W, N | E | S, N | E | S | W]) {
      const { positions } = roadTileVertices(3, 3, RoadTier.TwoLane, mask, flatHeightAt);
      expect(toTriples(positions).some((p) => isAtFilletHeight(p[1] as number))).toBe(false);
    }
  });

  it('a lone tile (popcount 0) gets a cap at BOTH ends — it dead-ends in both directions', () => {
    const { positions } = roadTileVertices(3, 3, RoadTier.TwoLane, 0, flatHeightAt);
    const fan = toTriples(positions).filter((p) => isAtFilletHeight(p[1] as number)).length;
    const dangling = toTriples(
      roadTileVertices(3, 3, RoadTier.TwoLane, N, flatHeightAt).positions,
    ).filter((p) => isAtFilletHeight(p[1] as number)).length;
    expect(fan).toBe(2 * dangling);
  });

  it('the end cap bulges outward past the core edge, away from the single connection', () => {
    // mask=N (connects north) dead-ends south -> the cap should reach past +coreHalf in world Z.
    const coreHalf = TILE_METERS * TWO_LANE_HALF_WIDTH_FRACTION;
    const centerZ = 0.5 * TILE_METERS;
    const { positions } = roadTileVertices(0, 0, RoadTier.TwoLane, N, flatHeightAt);
    const maxZ = Math.max(
      ...toTriples(positions)
        .filter((p) => isAtFilletHeight(p[1] as number))
        .map((p) => p[2] as number),
    );
    expect(maxZ).toBeGreaterThan(centerZ + coreHalf);
  });

  it('the cap is a TRUE half-circle (bulge == coreHalf), so a WIDER carriageway bulges deeper — no armDepth clamp', () => {
    const centerZ = 0.5 * TILE_METERS;
    // bulge = how far the cap reaches PAST the tier's own flat dead-end edge
    // (centerZ + coreHalf), isolating the outward depth from coreHalf itself.
    const bulgeFor = (tier: RoadTier, coreHalf: number): number => {
      const { positions } = roadTileVertices(0, 0, tier, N, flatHeightAt);
      const zs = toTriples(positions)
        .filter((p) => isAtFilletHeight(p[1] as number))
        .map((p) => p[2] as number);
      return Math.max(...zs) - (centerZ + coreHalf);
    };
    const highwayCoreHalf = TILE_METERS * HIGHWAY_HALF_WIDTH_FRACTION;
    const twoLaneCoreHalf = TILE_METERS * TWO_LANE_HALF_WIDTH_FRACTION;
    // A true semicircle: the outward bulge equals the carriageway half-width.
    expect(bulgeFor(RoadTier.TwoLane, twoLaneCoreHalf)).toBeCloseTo(twoLaneCoreHalf, 5);
    expect(bulgeFor(RoadTier.Highway, highwayCoreHalf)).toBeCloseTo(highwayCoreHalf, 5);
    // Wider carriageway => deeper bulge (highway is wider than two-lane).
    expect(bulgeFor(RoadTier.Highway, highwayCoreHalf)).toBeGreaterThan(
      bulgeFor(RoadTier.TwoLane, twoLaneCoreHalf),
    );
  });

  it('is deterministic — the same (tier, mask, coords) always produces the same fillet/cap geometry', () => {
    const a = roadTileVertices(1, 1, RoadTier.TwoLane, N | E, flatHeightAt);
    const b = roadTileVertices(1, 1, RoadTier.TwoLane, N | E, flatHeightAt);
    expect(a.positions).toEqual(b.positions);
    expect(a.colors).toEqual(b.colors);
  });

  it('every (tier, turn-or-end mask) combination still emits whole quads (matching the file-wide 18-float invariant)', () => {
    for (const tier of [
      RoadTier.TwoLane,
      RoadTier.Avenue,
      RoadTier.Highway,
      RoadTier.Gravel,
      RoadTier.Alley,
      RoadTier.OneWay,
      RoadTier.FourLane,
    ]) {
      for (const mask of [N, E, S, W, N | E, E | S, S | W, W | N]) {
        const { positions, colors } = roadTileVertices(5, 5, tier, mask, flatHeightAt);
        expect(positions.length % 18).toBe(0);
        expect(colors.length).toBe(positions.length);
      }
    }
  });
});

describe('roadTileVertices — dead-end cap full carriageway width (UI-SPEC §6.18 #5 follow-up, ticket endcap-width)', () => {
  const isAtFilletHeight = (y: number): boolean => Math.abs(y - CAP_Y_OFFSET) < 1e-6;

  /** Core plate half-width in world meters, measured the same way as the per-tier carriageway-ratio tests above. */
  function coreHalfMeters(tier: RoadTier): number {
    const positions = roadTileVertices(0, 0, tier, 0, flatHeightAt).positions.slice(0, 18);
    const xs = positions.filter((_, i) => i % 3 === 0);
    return (Math.max(...xs) - Math.min(...xs)) / 2;
  }

  it('the dead-end cap is a full half-circle of radius coreHalf for every paved/gravel tier', () => {
    for (const tier of [
      RoadTier.TwoLane,
      RoadTier.Avenue,
      RoadTier.FourLane,
      RoadTier.Gravel,
      RoadTier.Alley,
    ]) {
      const coreHalf = coreHalfMeters(tier);
      const centerZ = 0.5 * TILE_METERS;
      const { positions } = roadTileVertices(0, 0, tier, N, flatHeightAt);
      const capZs = toTriples(positions)
        .filter((p) => isAtFilletHeight(p[1] as number))
        .map((p) => p[2] as number);
      expect(capZs.length).toBeGreaterThan(0);
      const bulge = Math.max(...capZs) - (centerZ + coreHalf);
      expect(bulge).toBeCloseTo(coreHalf, 5); // a true semicircle, radius coreHalf
    }
  });

  it('paints only an edge line round the cap: no centre, lane or other line wraps it', () => {
    for (const tier of [RoadTier.TwoLane, RoadTier.Avenue, RoadTier.FourLane, RoadTier.Highway]) {
      const coreHalf = coreHalfMeters(tier);
      const plan = markingPlan(presetProfileForTier(tier));
      const edgeRadii = (plan.edges ?? []).map((l) => Math.abs(l.at));
      const centre = { x: 0.5 * TILE_METERS, z: 0.5 * TILE_METERS + coreHalf };
      const { positions } = roadTileVertices(0, 0, tier, N, flatHeightAt);
      const paint = toTriples(positions).filter(
        (p) =>
          Math.abs((p[1] as number) - MARK_Y_OFFSET) < 1e-6 && (p[2] as number) > centre.z + 0.05,
      );
      for (const p of paint) {
        const r = Math.hypot((p[0] as number) - centre.x, (p[2] as number) - centre.z);
        expect(
          edgeRadii.some((e) => Math.abs(r - e) < PAINT_HALF_WIDTH_M + 0.01),
          `tier ${tier}: paint at radius ${r.toFixed(2)} on the cap`,
        ).toBe(true);
      }
    }
  });

  it('wide carriageways (avenue/four-lane) round out PAST the tile edge, while narrow tiers stay inside it', () => {
    const centerZ = 0.5 * TILE_METERS;
    const farEdge = centerZ + TILE_METERS / 2;
    const capMaxZ = (tier: RoadTier): number => {
      const { positions } = roadTileVertices(0, 0, tier, N, flatHeightAt);
      return Math.max(
        ...toTriples(positions)
          .filter((p) => isAtFilletHeight(p[1] as number))
          .map((p) => p[2] as number),
      );
    };
    // Wide tiers have < coreHalf of tile room, so a true half-circle spills past
    // the far edge into the open ground (a cul-de-sac).
    expect(capMaxZ(RoadTier.Avenue)).toBeGreaterThan(farEdge);
    expect(capMaxZ(RoadTier.FourLane)).toBeGreaterThan(farEdge);
    // Narrow tiers' bulb fits comfortably within the tile.
    expect(capMaxZ(RoadTier.TwoLane)).toBeLessThanOrEqual(farEdge + 1e-6);
    expect(capMaxZ(RoadTier.Alley)).toBeLessThanOrEqual(farEdge + 1e-6);
  });

  it("the half-disc's vertex positions span the FULL carriageway width across the open (dead-end) edge — from -coreHalf to +coreHalf on the cross axis, for every tier", () => {
    for (const tier of [
      RoadTier.TwoLane,
      RoadTier.Avenue,
      RoadTier.FourLane,
      RoadTier.Gravel,
      RoadTier.Alley,
    ]) {
      const coreHalf = coreHalfMeters(tier);
      const centerX = 0.5 * TILE_METERS;
      // mask=N: dead-ends south, a vertical cap whose cross axis is world X.
      const { positions } = roadTileVertices(0, 0, tier, N, flatHeightAt);
      const capXs = toTriples(positions)
        .filter((p) => isAtFilletHeight(p[1] as number))
        .map((p) => p[0] as number);
      expect(Math.min(...capXs)).toBeCloseTo(centerX - coreHalf, 6);
      expect(Math.max(...capXs)).toBeCloseTo(centerX + coreHalf, 6);
    }
  });

  it('a horizontal dead-end (mask=E or W) spans the full carriageway width on the Z cross axis too', () => {
    const coreHalf = coreHalfMeters(RoadTier.TwoLane);
    const centerZ = 0.5 * TILE_METERS;
    for (const mask of [E, W]) {
      const { positions } = roadTileVertices(0, 0, RoadTier.TwoLane, mask, flatHeightAt);
      const capZs = toTriples(positions)
        .filter((p) => isAtFilletHeight(p[1] as number))
        .map((p) => p[2] as number);
      expect(Math.min(...capZs)).toBeCloseTo(centerZ - coreHalf, 6);
      expect(Math.max(...capZs)).toBeCloseTo(centerZ + coreHalf, 6);
    }
  });
});

describe('roadTileVertices — road-end-cap-v2: curb ring hugs the rounded dead-end cap (UI-SPEC §15)', () => {
  const isAtCurbHeight = (y: number): boolean => Math.abs(y - CURB_Y_OFFSET) < 1e-6;

  function coreHalfMeters(tier: RoadTier): number {
    const positions = roadTileVertices(0, 0, tier, 0, flatHeightAt).positions.slice(0, 18);
    const xs = positions.filter((_, i) => i % 3 === 0);
    return (Math.max(...xs) - Math.min(...xs)) / 2;
  }

  it('every dead-end triangle faces UP (+Y normal) — the cap fan and its wrap-around curb must not be culled by the single-sided road material', () => {
    for (const tier of [RoadTier.TwoLane, RoadTier.Avenue]) {
      for (const mask of [N, E, S, W]) {
        const { positions } = roadTileVertices(0, 0, tier, mask, flatHeightAt);
        const p = toTriples(positions);
        for (let i = 0; i < p.length; i += 3) {
          const v0 = p[i] as number[];
          const v1 = p[i + 1] as number[];
          const v2 = p[i + 2] as number[];
          const normalY =
            ((v1[2] as number) - (v0[2] as number)) * ((v2[0] as number) - (v0[0] as number)) -
            ((v1[0] as number) - (v0[0] as number)) * ((v2[2] as number) - (v0[2] as number));
          expect(normalY).toBeGreaterThanOrEqual(-1e-9);
        }
      }
    }
  });

  it('the cap curb ring (last END_CAP_SEGMENTS quads) is a full-width half-annulus hugging the rim: inner at the cap radius, outer one sidewalk-width further, rounding the tip past the tile edge', () => {
    const centerZ = 0.5 * TILE_METERS;
    for (const tier of [RoadTier.TwoLane, RoadTier.OneWay]) {
      const coreHalf = coreHalfMeters(tier);
      const armDepth = TILE_METERS / 2 - coreHalf;
      const capRadius = Math.min(coreHalf, armDepth);
      const sidewalk = 1.875; // SIDEWALK_WIDTH_M
      // Pivot: same point emitEndCap's apex sits at (mask=N -> outwardSign +1).
      const pivotZ = centerZ + coreHalf;
      const pivotX = 0.5 * TILE_METERS;
      const { positions, colors } = roadTileVertices(0, 0, tier, N, flatHeightAt);
      // The ring is END_CAP_SEGMENTS quads (2 triangles apiece) of curb-height,
      // sidewalk-coloured geometry. It is found by what it is rather than by
      // where it sits in the buffer, since the cap's edge lines wrap it too.
      const ringVertCount = END_CAP_SEGMENTS * 6;
      const allPos = toTriples(positions);
      const allCol = toTriples(colors);
      // The ring is the CURVED curb: sidewalk paint at curb height, standing
      // between the cap rim and one sidewalk-width beyond it. The tile's two
      // straight flank curbs are the same colour and height but sit alongside
      // the carriageway, not around the bulb.
      const ringIndices = allPos
        .map((_, i) => i)
        .filter((i) => {
          const pt = allPos[i] as number[];
          if (!isSidewalk(allCol[i] as number[])) return false;
          if (!isAtCurbHeight(pt[1] as number)) return false;
          const dx = (pt[0] as number) - pivotX;
          const dz = (pt[2] as number) - pivotZ;
          const r = Math.hypot(dx, dz);
          return r >= capRadius - 1e-6 && r <= capRadius + sidewalk + 1e-6 && dz >= -1e-6;
        });
      const posTriples = ringIndices.map((i) => allPos[i] as number[]);
      const colorTriples = ringIndices.map((i) => allCol[i] as number[]);
      expect(posTriples.length).toBeGreaterThanOrEqual(ringVertCount);
      const alongOffsets: number[] = [];
      for (let i = 0; i < posTriples.length; i++) {
        const p = posTriples[i] as number[];
        expect(isAtCurbHeight(p[1] as number)).toBe(true);
        expect(isSidewalk(colorTriples[i] as number[])).toBe(true);
        alongOffsets.push((p[2] as number) - pivotZ); // outward = +Z for mask=N
      }
      // The wrap runs from the asphalt rim (capRadius) to one sidewalk-width
      // beyond it — the tip rounds past the tile edge into the open ground the
      // dead end faces (never a flat cut).
      expect(Math.min(...alongOffsets)).toBeGreaterThanOrEqual(-1e-6);
      expect(Math.max(...alongOffsets)).toBeCloseTo(capRadius + sidewalk, 5);
    }
  });

  it('Gravel/Alley (no curbs) never get a curb ring at a dead end', () => {
    for (const tier of [RoadTier.Gravel, RoadTier.Alley]) {
      const { colors } = roadTileVertices(0, 0, tier, N, flatHeightAt);
      expect(countWhere(colors, isSidewalk)).toBe(0);
    }
  });

  it('sidewalk vertex counts: straights/isolated are flat curb quads; junctions add a curved curb-return per rounded corner', () => {
    // One corner: the footway following the arc, plus the straight kerb it
    // runs into either side of it (2 quads).
    const curbReturn = JUNCTION_CORNER_SEGMENTS * 6 + 12;
    const expected: Array<[number, number]> = [
      // A lone tile: the same 2 flat flank quads a straight run has, plus a
      // curved ring wrapping each of its two rounded ends.
      [0, 2 * 6 + 2 * END_CAP_SEGMENTS * 6],
      [N | S, 2 * 6], // straight run: 2 flat curb quads
      [E | W, 2 * 6], // straight run: 2 flat curb quads
      [N | E | S, 1 * 6 + 2 * curbReturn], // T: flat W curb + 2 rounded corner-returns (NE, SE)
      [N | E | S | W, 4 * curbReturn], // 4-way: a curb-return at each of the 4 rounded corners
    ];
    for (const [mask, count] of expected) {
      const { colors } = roadTileVertices(0, 0, RoadTier.TwoLane, mask, flatHeightAt);
      expect(countWhere(colors, isSidewalk)).toBe(count);
    }
  });

  it('is deterministic — the same (tier, mask, coords) always produces the same curb-ring geometry', () => {
    const a = roadTileVertices(2, 3, RoadTier.TwoLane, E, flatHeightAt);
    const b = roadTileVertices(2, 3, RoadTier.TwoLane, E, flatHeightAt);
    expect(a.positions).toEqual(b.positions);
    expect(a.colors).toEqual(b.colors);
  });
});

describe('isPlainCenterlineTier', () => {
  it('is true only for TwoLane and One-Way (the single-dashed-centerline tiers)', () => {
    expect(isPlainCenterlineTier(RoadTier.TwoLane)).toBe(true);
    expect(isPlainCenterlineTier(RoadTier.OneWay)).toBe(true);
    for (const tier of [
      RoadTier.Avenue,
      RoadTier.Highway,
      RoadTier.Gravel,
      RoadTier.Alley,
      RoadTier.FourLane,
    ]) {
      expect(isPlainCenterlineTier(tier)).toBe(false);
    }
  });
});

describe('roadTileVertices — curved turn (quarter-annulus)', () => {
  const TILE_HALF = TILE_METERS / 2;
  const coreHalf = TILE_METERS * TWO_LANE_HALF_WIDTH_FRACTION; // TwoLane carriageway half-width
  const armDepth = TILE_HALF - coreHalf;
  const rIn = armDepth;
  const rOut = TILE_HALF + coreHalf;

  it('every turn triangle faces UP (+Y normal) — a down-wound triangle is culled by the single-sided road material and would make the curve invisible', () => {
    // The road material is FrontSide MeshBasicMaterial; on flat terrain every
    // road/sidewalk triangle must have an upward geometric normal or it
    // vanishes (this is exactly the bug where the curved corner rendered as a
    // grass gap). Normal.y of triangle (v0,v1,v2) = e1.z*e2.x - e1.x*e2.z.
    for (const mask of [N | E, E | S, S | W, N | W]) {
      const { positions } = roadTileVertices(0, 0, RoadTier.TwoLane, mask, flatHeightAt);
      const p = toTriples(positions);
      expect(p.length % 3).toBe(0);
      for (let i = 0; i < p.length; i += 3) {
        const v0 = p[i] as number[];
        const v1 = p[i + 1] as number[];
        const v2 = p[i + 2] as number[];
        const e1z = (v1[2] as number) - (v0[2] as number);
        const e1x = (v1[0] as number) - (v0[0] as number);
        const e2z = (v2[2] as number) - (v0[2] as number);
        const e2x = (v2[0] as number) - (v0[0] as number);
        const normalY = e1z * e2x - e1x * e2z;
        expect(normalY).toBeGreaterThanOrEqual(-1e-9); // up-facing (or degenerate), never down
      }
    }
  });

  /** Core plate color: color of vertex 0 of an isolated tile of this tier/coords. */
  function plateColorOf(tier: RoadTier, x = 0, z = 0): number[] {
    return roadTileVertices(x, z, tier, 0, flatHeightAt).colors.slice(0, 3);
  }
  const isPlateColor = (c: readonly number[], ref: readonly number[]): boolean =>
    Math.abs((c[0] as number) - (ref[0] as number)) < 1e-6 &&
    Math.abs((c[1] as number) - (ref[1] as number)) < 1e-6 &&
    Math.abs((c[2] as number) - (ref[2] as number)) < 1e-6;

  /** Carriageway verts of a turn tile: those whose color matches the tier plate color. */
  function carriagewayPoints(tier: RoadTier, x: number, z: number, mask: number): number[][] {
    const ref = plateColorOf(tier, x, z);
    const { positions, colors } = roadTileVertices(x, z, tier, mask, flatHeightAt);
    const pos = toTriples(positions);
    const col = toTriples(colors);
    const pts: number[][] = [];
    for (let i = 0; i < pos.length; i++) {
      if (isPlateColor(col[i] as number[], ref)) pts.push(pos[i] as number[]);
    }
    return pts;
  }

  /** World pivot corner of a turn tile, mirroring emitCurvedTurn's pivot rule. */
  function pivotWorld(x: number, z: number, hasN: boolean, hasE: boolean): [number, number] {
    const centerX = (x + 0.5) * TILE_METERS;
    const centerZ = (z + 0.5) * TILE_METERS;
    return [centerX + (hasE ? 1 : -1) * TILE_HALF, centerZ + (hasN ? -1 : 1) * TILE_HALF];
  }

  it('every carriageway vert of a TwoLane N|E turn lies within the [rIn, rOut] annulus around the pivot, and the band spans the full width', () => {
    const [pivotX, pivotZ] = pivotWorld(0, 0, true, true);
    const pts = carriagewayPoints(RoadTier.TwoLane, 0, 0, N | E);
    expect(pts.length).toBeGreaterThan(0);
    const dists = pts.map((p) => Math.hypot((p[0] as number) - pivotX, (p[2] as number) - pivotZ));
    for (const d of dists) {
      expect(d).toBeGreaterThanOrEqual(rIn - 1e-4);
      expect(d).toBeLessThanOrEqual(rOut + 1e-4);
    }
    // At least one vert at the inner radius and one at the outer: full-width band.
    expect(Math.min(...dists)).toBeCloseTo(rIn, 5);
    expect(Math.max(...dists)).toBeCloseTo(rOut, 5);
  });

  it('the carriageway reaches both edge openings seamlessly (N edge at world z=0, E edge at world x=TILE_METERS)', () => {
    const pts = carriagewayPoints(RoadTier.TwoLane, 0, 0, N | E);
    const zs = pts.map((p) => p[2] as number);
    const xs = pts.map((p) => p[0] as number);
    expect(Math.min(...zs)).toBeCloseTo(0, 5); // north edge of tile (0,0)
    expect(Math.max(...xs)).toBeCloseTo(TILE_METERS, 5); // east edge of tile (0,0)
  });

  it('a curbed turn tier (TwoLane) emits sidewalk verts; bare tiers (Gravel, Alley) emit none', () => {
    const twoLane = roadTileVertices(0, 0, RoadTier.TwoLane, N | E, flatHeightAt).colors;
    expect(countWhere(twoLane, isSidewalk)).toBeGreaterThan(0);
    for (const tier of [RoadTier.Gravel, RoadTier.Alley]) {
      const { colors } = roadTileVertices(0, 0, tier, N | E, flatHeightAt);
      expect(countWhere(colors, isSidewalk)).toBe(0);
    }
  });

  it('all four turn masks (N|E, E|S, S|W, N|W) produce a non-empty carriageway and are deterministic', () => {
    for (const mask of [N | E, E | S, S | W, N | W]) {
      const a = roadTileVertices(2, 2, RoadTier.TwoLane, mask, flatHeightAt);
      const b = roadTileVertices(2, 2, RoadTier.TwoLane, mask, flatHeightAt);
      expect(carriagewayPoints(RoadTier.TwoLane, 2, 2, mask).length).toBeGreaterThan(0);
      expect(vertexCount(a.positions)).toBeGreaterThan(0);
      expect(a.positions).toEqual(b.positions);
      expect(a.colors).toEqual(b.colors);
    }
  });

  it('marked tiers carry curved lane markings around the turn; bare tiers (Gravel, Alley) stay unpainted', () => {
    for (const tier of [
      RoadTier.TwoLane,
      RoadTier.OneWay,
      RoadTier.Avenue,
      RoadTier.Highway,
      RoadTier.FourLane,
    ]) {
      const { colors } = roadTileVertices(0, 0, tier, N | E, flatHeightAt);
      expect(countWhere(colors, isMarkingWhite)).toBeGreaterThan(0);
    }
    for (const tier of [RoadTier.Gravel, RoadTier.Alley]) {
      const { colors } = roadTileVertices(0, 0, tier, N | E, flatHeightAt);
      expect(countWhere(colors, isMarkingWhite)).toBe(0);
    }
  });

  it('the carriageway is one quad per arc segment (TURN_ARC_SEGMENTS = 24 quads of plate color)', () => {
    expect(TURN_ARC_SEGMENTS).toBe(24);
    const pts = carriagewayPoints(RoadTier.TwoLane, 0, 0, N | E);
    expect(pts.length).toBe(TURN_ARC_SEGMENTS * 6); // one 2-triangle quad per segment
  });
});

describe('roadTileVertices — sidewalks/shoulders (§6.7)', () => {
  it('a hand-built 3-tile straight road: curbs land only on edges with no road neighbor', () => {
    // A north-south TwoLane road occupying z=0..2 at x=0. Tile (0,-1) and
    // (0,3) do not exist / are not road, so the end tiles are missing one
    // connection each.
    const south = S; // z=0: only the z+1 neighbor (z=1) is road
    const both = N | S; // z=1: neighbors on both sides are road
    const north = N; // z=2: only the z-1 neighbor (z=1) is road

    const t0 = roadTileVertices(0, 0, RoadTier.TwoLane, south, flatHeightAt);
    const t1 = roadTileVertices(0, 1, RoadTier.TwoLane, both, flatHeightAt);
    const t2 = roadTileVertices(0, 2, RoadTier.TwoLane, north, flatHeightAt);

    // z=1 (through-run) is missing E, W -> 2 straight curb quads, no cap ring.
    // z=0 and z=2 are dead ends (popcount 1): the bulb-facing straight curb is
    // suppressed (the curved cap curb wraps it instead), so 2 FLANK curb quads
    // + the END_CAP_SEGMENTS-quad cap curb ring (see emitEndCapCurb).
    const ringVerts = END_CAP_SEGMENTS * 6;
    expect(countWhere(t0.colors, isSidewalk)).toBe(2 * 6 + ringVerts);
    expect(countWhere(t1.colors, isSidewalk)).toBe(2 * 6);
    expect(countWhere(t2.colors, isSidewalk)).toBe(2 * 6 + ringVerts);
  });

  it('places the missing-side curb HUGGING the carriageway (fixed width), leaving a grass verge to the tile edge', () => {
    // Straight E|W run: N and S are unconnected, so each carries a curb. The
    // curb is now a fixed SIDEWALK_WIDTH_M strip against the carriageway edge,
    // not a fill-to-edge strip — a grass verge sits between it and the tile
    // boundary. Tile (0,0): centerZ = 8, TwoLane coreHalf = 3.75, sidewalk
    // 1.875. The N curb spans world Z [8 - 3.75 - 1.875, 8 - 3.75] = [2.375, 4.25].
    const coreHalf = TILE_METERS * TWO_LANE_HALF_WIDTH_FRACTION;
    const sidewalk = 1.875;
    const { positions, colors } = roadTileVertices(0, 0, RoadTier.TwoLane, E | W, flatHeightAt);
    const triples = toTriples(positions);
    const colorTriples = toTriples(colors);
    let minCurbZ = Infinity;
    let maxCurbZonNorth = -Infinity;
    for (let i = 0; i < triples.length; i++) {
      if (isSidewalk(colorTriples[i] as number[])) {
        const zc = (triples[i] as number[])[2] as number;
        minCurbZ = Math.min(minCurbZ, zc);
        if (zc < TILE_METERS / 2) maxCurbZonNorth = Math.max(maxCurbZonNorth, zc); // north-side curb only
      }
    }
    // Inner edge sits exactly at the carriageway edge; outer edge is one
    // sidewalk-width out; neither reaches the tile boundary (world Z 0).
    expect(maxCurbZonNorth).toBeCloseTo(TILE_METERS / 2 - coreHalf, 5);
    expect(minCurbZ).toBeCloseTo(TILE_METERS / 2 - coreHalf - sidewalk, 5);
    expect(minCurbZ).toBeGreaterThan(0); // grass verge remains
  });

  it('a junction curb-return sidewalk lands FLUSH with the straight road sidewalks at the tile edge ([coreHalf, coreHalf+sidewalk]) — seamless transition', () => {
    // 4-way tile (0,0): centerX=centerZ=8. Along the north edge (world z=0),
    // the NE curb-return's sidewalk must occupy the same band a straight road's
    // side sidewalk does: x ∈ [8 + coreHalf, 8 + coreHalf + sidewalk].
    const coreHalf = TILE_METERS * TWO_LANE_HALF_WIDTH_FRACTION;
    const sidewalk = 1.875;
    const { positions, colors } = roadTileVertices(
      0,
      0,
      RoadTier.TwoLane,
      N | E | S | W,
      flatHeightAt,
    );
    const pos = toTriples(positions);
    const col = toTriples(colors);
    const xs: number[] = [];
    for (let i = 0; i < pos.length; i++) {
      const p = pos[i] as number[];
      // north edge (z≈0), east half (x>center) → the NE corner's sidewalk.
      if (
        isSidewalk(col[i] as number[]) &&
        Math.abs((p[2] as number) - 0) < 1e-6 &&
        (p[0] as number) > TILE_METERS / 2
      ) {
        xs.push(p[0] as number);
      }
    }
    expect(xs.length).toBeGreaterThan(0);
    expect(Math.min(...xs)).toBeCloseTo(TILE_METERS / 2 + coreHalf, 5);
    expect(Math.max(...xs)).toBeCloseTo(TILE_METERS / 2 + coreHalf + sidewalk, 5);
  });

  it('a lone tile (mask 0) gets 2 straight flank curbs and a ring round each end; a full intersection (mask 15) gets a curved curb-return at each of its 4 rounded corners', () => {
    const lone = roadTileVertices(0, 0, RoadTier.TwoLane, 0, flatHeightAt);
    const junction = roadTileVertices(0, 0, RoadTier.TwoLane, N | E | S | W, flatHeightAt);
    expect(countWhere(lone.colors, isSidewalk)).toBe(2 * 6 + 2 * END_CAP_SEGMENTS * 6);
    // Each corner: the footway round the arc, plus the straight kerb either
    // side of it, which a return tighter than the corner leaves room for.
    expect(countWhere(junction.colors, isSidewalk)).toBe(4 * (JUNCTION_CORNER_SEGMENTS * 6 + 12));
  });

  it('curbs are raised exactly 0.08m above the road surface', () => {
    const { positions, colors } = roadTileVertices(0, 0, RoadTier.TwoLane, 0, flatHeightAt);
    const posTriples = toTriples(positions);
    const colorTriples = toTriples(colors);
    const roadY = (posTriples[0] as number[])[1] as number; // core quad's first vertex
    const curbIndex = colorTriples.findIndex((t) => isSidewalk(t));
    expect(curbIndex).toBeGreaterThanOrEqual(0);
    const curbY = (posTriples[curbIndex] as number[])[1] as number;
    expect(curbY - roadY).toBeCloseTo(0.08, 6);
  });
});

/** Dusty tan family check for Gravel's jittered vertex color. */
function isGravelTan(t: readonly number[]): boolean {
  const [r, g, b] = t as [number, number, number];
  return r > 0.5 && r < 0.72 && g > 0.43 && g < 0.65 && b > 0.3 && b < 0.52 && r > g && g > b;
}

/** Local mirror of the dash-count-over-a-tile-span helper used elsewhere in this file. */
function dashCountForZ(z: number): number {
  const centerZ = (z + 0.5) * TILE_METERS;
  return dashSegments(centerZ - TILE_METERS / 2, centerZ + TILE_METERS / 2).length;
}
function dashCountForX(x: number): number {
  const centerX = (x + 0.5) * TILE_METERS;
  return dashSegments(centerX - TILE_METERS / 2, centerX + TILE_METERS / 2).length;
}

describe('roadTileVertices — paved→gravel transition seam', () => {
  const noN = { n: RoadTier.None, e: RoadTier.None, s: RoadTier.None, w: RoadTier.None };

  it('a paved tile connected to a gravel neighbor emits a grey→tan transition band; without one, none', () => {
    const withGravel = roadTileVertices(0, 0, RoadTier.TwoLane, N | S, flatHeightAt, {
      ...noN,
      s: RoadTier.Gravel,
    });
    const plain = roadTileVertices(0, 0, RoadTier.TwoLane, N | S, flatHeightAt);
    expect(countWhere(withGravel.colors, isGravelTan)).toBeGreaterThan(0);
    expect(countWhere(plain.colors, isGravelTan)).toBe(0);
  });

  it('the seam only appears on a CONNECTED edge facing gravel (a gravel neighbor on an unconnected side is ignored)', () => {
    // mask N only (S not connected), but a gravel tile sits south -> no seam.
    const { colors } = roadTileVertices(0, 0, RoadTier.TwoLane, N, flatHeightAt, {
      ...noN,
      s: RoadTier.Gravel,
    });
    expect(countWhere(colors, isGravelTan)).toBe(0);
  });

  it('the seam band sits near the gravel-facing (south) edge of the tile', () => {
    const { positions, colors } = roadTileVertices(0, 0, RoadTier.TwoLane, N | S, flatHeightAt, {
      ...noN,
      s: RoadTier.Gravel,
    });
    const pos = toTriples(positions);
    const col = toTriples(colors);
    const tanZs = pos.filter((_, i) => isGravelTan(col[i] as number[])).map((p) => p[2] as number);
    expect(tanZs.length).toBeGreaterThan(0);
    // Tile (0,0) spans world Z [0, TILE_METERS]; tan verts hug its south edge.
    expect(Math.max(...tanZs)).toBeCloseTo(TILE_METERS, 5);
  });
});

describe('roadTileVertices — Gravel (tier 4, UI-SPEC §6.7 Roads v3)', () => {
  /** Measures the core plate's world-X span the same way as the carriageway tests. */
  function coreSpanMeters(tier: RoadTier, x = 0, z = 0): number {
    const positions = roadTileVertices(x, z, tier, 0, flatHeightAt).positions.slice(0, 18);
    const xs = positions.filter((_, i) => i % 3 === 0);
    return Math.max(...xs) - Math.min(...xs);
  }

  it('has a narrow rural core (~1.5 lanes), narrower than a two-lane', () => {
    const span = coreSpanMeters(RoadTier.Gravel);
    expect(span).toBeCloseTo(5.625, 5); // 1.5 lanes × 3.75
    expect(span).toBeLessThan(coreSpanMeters(RoadTier.TwoLane));
  });

  it('is dusty tan (the ~[0.62,0.55,0.42] family), not any asphalt grey', () => {
    const { colors } = roadTileVertices(2, 2, RoadTier.Gravel, N | S, flatHeightAt);
    const core = toTriples(colors).slice(0, 6);
    for (const c of core) expect(isGravelTan(c)).toBe(true);
  });

  it('is one surface: every tile lays the same colour, so no seam shows between neighbours', () => {
    const colorsAt = (x: number, z: number): number[] =>
      roadTileVertices(x, z, RoadTier.Gravel, 0, flatHeightAt).colors.slice(0, 3);
    const samples = new Set<string>();
    for (let x = 0; x < 10; x++)
      for (let z = 0; z < 3; z++) samples.add(JSON.stringify(colorsAt(x, z)));
    expect(samples.size).toBe(1);
  });

  it('has NO curbs — a lone tile is bare plate and rounded ends, with no sidewalk quads at all', () => {
    const { positions, colors } = roadTileVertices(0, 0, RoadTier.Gravel, 0, flatHeightAt);
    expect(vertexCount(positions)).toBe(6 + 2 * END_CAP_SEGMENTS * 3);
    expect(countWhere(colors, isSidewalk)).toBe(0);
  });

  it('has NO paint on a straight run (no dashed centerline, unlike every paved tier)', () => {
    const { colors } = roadTileVertices(0, 0, RoadTier.Gravel, N | S, flatHeightAt);
    expect(countWhere(colors, isMarkingWhite)).toBe(0);
  });

  it('gravel junctions stay unpainted: no stop-line/crosswalk markings at a T-junction', () => {
    const { colors } = roadTileVertices(0, 0, RoadTier.Gravel, N | E | S, flatHeightAt);
    expect(countWhere(colors, isMarkingWhite)).toBe(0);
    // The junction box interior and its arms are still bare tan asphalt-analog, not clean grey.
    for (const c of toTriples(colors)) {
      expect(isMarkingWhite(c)).toBe(false);
    }
  });

  it('never carries an avenue median or highway divider', () => {
    const { colors } = roadTileVertices(0, 0, RoadTier.Gravel, N | S, flatHeightAt);
    expect(countWhere(colors, isMedianGrass)).toBe(0);
    expect(countWhere(colors, isConcreteBand)).toBe(0);
  });
});

describe('roadTileVertices — Alley (tier 5, UI-SPEC §6.7 Roads v3)', () => {
  function coreSpanMeters(tier: RoadTier): number {
    const positions = roadTileVertices(0, 0, tier, 0, flatHeightAt).positions.slice(0, 18);
    const xs = positions.filter((_, i) => i % 3 === 0);
    return Math.max(...xs) - Math.min(...xs);
  }

  it('has a narrow core, ~3.5m — narrower than two-lane', () => {
    const span = coreSpanMeters(RoadTier.Alley);
    expect(span).toBeGreaterThanOrEqual(3);
    expect(span).toBeLessThanOrEqual(4);
    expect(span).toBeLessThan(coreSpanMeters(RoadTier.TwoLane));
  });

  it("alley's ~3.5m core is narrower than gravel's ~5m core", () => {
    expect(coreSpanMeters(RoadTier.Alley)).toBeLessThan(coreSpanMeters(RoadTier.Gravel));
  });

  it('is a dark asphalt tier color, not the dusty-tan gravel family', () => {
    const { colors } = roadTileVertices(0, 0, RoadTier.Alley, 0, flatHeightAt);
    const core = toTriples(colors).slice(0, 6);
    for (const c of core) expect(isGravelTan(c)).toBe(false);
  });

  it('has NO sidewalk curbs — a lone tile is bare plate and rounded ends', () => {
    const { positions, colors } = roadTileVertices(0, 0, RoadTier.Alley, 0, flatHeightAt);
    expect(vertexCount(positions)).toBe(6 + 2 * END_CAP_SEGMENTS * 3);
    expect(countWhere(colors, isSidewalk)).toBe(0);
  });

  it('has NO centerline on a straight run', () => {
    const { colors } = roadTileVertices(0, 0, RoadTier.Alley, N | S, flatHeightAt);
    expect(countWhere(colors, isMarkingWhite)).toBe(0);
  });

  it('is still a "paved tier" — a T-junction gets stop-line + crosswalk arm markings', () => {
    const { colors } = controlledJunction(0, 0, RoadTier.Alley, N | E | S);
    const core = toTriples(colors).slice(0, 6);
    for (const c of core) expect(isMarkingWhite(c)).toBe(false); // box interior stays clean
    expect(countWhere(colors, isMarkingWhite)).toBeGreaterThan(0); // but arms carry markings
  });
});

describe('roadTileVertices — One-Way (tier 6, UI-SPEC §6.7 Roads v3)', () => {
  function coreSpanMeters(tier: RoadTier): number {
    const positions = roadTileVertices(0, 0, tier, 0, flatHeightAt).positions.slice(0, 18);
    const xs = positions.filter((_, i) => i % 3 === 0);
    return Math.max(...xs) - Math.min(...xs);
  }

  it('has the two-lane carriageway width ("two-lane look")', () => {
    const span = coreSpanMeters(RoadTier.OneWay);
    expect(span).toBeCloseTo(7.5, 5); // 2 lanes
    expect(span).toBeCloseTo(coreSpanMeters(RoadTier.TwoLane), 6);
  });

  it('draws the same single dashed centerline as two-lane, on a non-arrow tile', () => {
    // z=1 is not a multiple of ARROW_PERIOD_TILES (3), so no arrow interferes.
    expect(isArrowTile(1)).toBe(false);
    const { colors } = roadTileVertices(0, 1, RoadTier.OneWay, N | S, flatHeightAt);
    // Its lane line plus the RIGHT edge line; a one-way street's left edge is
    // yellow, since it faces the opposing carriageway rather than the roadside.
    expect(countWhere(colors, isMarkingWhite)).toBe(dashCountForZ(1) * 6 + 1 * 6);
    expect(countWhere(colors, isMarkingYellow)).toBe(1 * 6);
  });

  it('is still a "paved tier" — a T-junction gets stop-line + crosswalk arm markings', () => {
    const { colors } = controlledJunction(1, 1, RoadTier.OneWay, N | E | S);
    const core = toTriples(colors).slice(0, 6);
    for (const c of core) expect(isMarkingWhite(c)).toBe(false);
    expect(countWhere(colors, isMarkingWhite)).toBeGreaterThan(0);
  });

  describe('direction arrows', () => {
    it('ARROW_PERIOD_TILES is 3 ("every ~3rd tile")', () => {
      expect(ARROW_PERIOD_TILES).toBe(3);
    });

    it('isArrowTile is true at every 3rd coordinate, including across zero and negative coords', () => {
      for (const c of [-6, -3, 0, 3, 6, 9]) expect(isArrowTile(c)).toBe(true);
      for (const c of [-5, -2, 1, 2, 4, 5]) expect(isArrowTile(c)).toBe(false);
    });

    const ONE_WAY_LANES = travelLanes(presetProfileForTier(RoadTier.OneWay)).length;
    // A through arrow is a stem rectangle (6 vertices) and a head triangle (3).
    const ARROW_VERTICES = 6 + 3;

    it('adds exactly one arrow per lane (a stem and a head) worth of extra marking geometry on an arrow tile vs a non-arrow tile with the same dash phase parity', () => {
      // z=0 and z=3 are both arrow tiles; z=1,2,4,5 are not. Compare an arrow
      // tile against a non-arrow tile and account for dash-count difference.
      for (const z of [0, 1, 2, 3, 4, 5]) {
        const { colors } = roadTileVertices(0, z, RoadTier.OneWay, N | S, flatHeightAt);
        const expectedDash = dashCountForZ(z) * 6;
        const expectedArrow = isArrowTile(z) ? ONE_WAY_LANES * ARROW_VERTICES : 0;
        expect(countWhere(colors, isMarkingWhite)).toBe(expectedDash + expectedArrow + 1 * 6);
      }
    });

    it('same arrow-count rule holds for a horizontal (E|W) run, keyed on global X', () => {
      for (const x of [0, 1, 2, 3]) {
        const { colors } = roadTileVertices(x, 0, RoadTier.OneWay, E | W, flatHeightAt);
        const expectedDash = dashCountForX(x) * 6;
        const expectedArrow = isArrowTile(x) ? ONE_WAY_LANES * ARROW_VERTICES : 0;
        expect(countWhere(colors, isMarkingWhite)).toBe(expectedDash + expectedArrow + 1 * 6);
      }
    });

    it('on a vertical run, the arrow points toward the low->high (+Z) coordinate', () => {
      // z=3 is an arrow tile.
      const { positions, colors } = roadTileVertices(0, 3, RoadTier.OneWay, N | S, flatHeightAt);
      for (const lane of [-PRESET_LANE_WIDTH_M / 2, PRESET_LANE_WIDTH_M / 2]) {
        expect(arrowTip(positions, colors, lane, true)).toBeGreaterThan(3.5 * TILE_METERS);
      }
    });

    it('on a horizontal run, the arrow points toward the low->high (+X) coordinate', () => {
      // x=3 is an arrow tile.
      const { positions, colors } = roadTileVertices(3, 0, RoadTier.OneWay, E | W, flatHeightAt);
      for (const lane of [-PRESET_LANE_WIDTH_M / 2, PRESET_LANE_WIDTH_M / 2]) {
        expect(arrowTip(positions, colors, lane, false)).toBeGreaterThan(3.5 * TILE_METERS);
      }
    });

    it('no arrow (no head-wing-range vertex) on a non-arrow tile', () => {
      expect(isArrowTile(4)).toBe(false);
      const { positions, colors } = roadTileVertices(0, 4, RoadTier.OneWay, N | S, flatHeightAt);
      const posTriples = toTriples(positions);
      const colorTriples = toTriples(colors);
      const centerX = 0.5 * TILE_METERS;
      for (let i = 0; i < posTriples.length; i++) {
        if (!isMarkingWhite(colorTriples[i] as number[])) continue;
        const across = Math.abs((posTriples[i] as number[])[0] as number) - centerX;
        // Nothing between the stem and the edge lines: no arrow head here.
        expect(Math.abs(across) > 0.2 && Math.abs(across) < 2).toBe(false);
      }
    });

    it('paints one through arrow in each lane of a two-lane one-way road, centred on the lane', () => {
      const { positions, colors } = roadTileVertices(
        0,
        3,
        RoadTier.OneWay,
        N | S,
        flatHeightAt,
        undefined,
        undefined,
        undefined,
        RoadFlow.South,
      );
      const colorTriples = toTriples(colors);
      const white = toTriples(positions).filter((_, i) =>
        isMarkingWhite(colorTriples[i] as number[]),
      );
      expect(travelLanes(presetProfileForTier(RoadTier.OneWay)).length).toBe(2);
      for (const laneCentre of [-PRESET_LANE_WIDTH_M / 2, PRESET_LANE_WIDTH_M / 2]) {
        const mine = white.filter((p) => Math.abs(p[0]! - TILE_METERS / 2 - laneCentre) < 0.9);
        const across = mine.map((p) => p[0]! - TILE_METERS / 2);
        const along = mine.map((p) => p[2]!);
        expect((Math.min(...across) + Math.max(...across)) / 2).toBeCloseTo(laneCentre, 2);
        expect(Math.max(...along) - Math.min(...along)).toBeCloseTo(2.9, 2);
      }
    });

    it('paints a single arrow on the centre of a one-lane one-way road', () => {
      const full = presetProfileForTier(RoadTier.OneWay);
      const firstTravel = full.pieces.findIndex((p) => p.kind === 'travel');
      const oneLane: RoadProfile = {
        ...full,
        pieces: full.pieces.filter((p, i) => p.kind !== 'travel' || i === firstTravel),
      };
      expect(travelLanes(oneLane).length).toBe(1);
      const { positions, colors } = roadTileVertices(
        0,
        3,
        RoadTier.OneWay,
        N | S,
        flatHeightAt,
        undefined,
        oneLane,
        undefined,
        RoadFlow.South,
      );
      const colorTriples = toTriples(colors);
      const centre = travelLanes(oneLane)[0]!.centre;
      const arrow = toTriples(positions).filter(
        (p, i) =>
          isMarkingWhite(colorTriples[i] as number[]) &&
          Math.abs(p[0]! - TILE_METERS / 2 - centre) < 0.9,
      );
      const across = arrow.map((p) => p[0]! - TILE_METERS / 2);
      expect((Math.min(...across) + Math.max(...across)) / 2).toBeCloseTo(centre, 2);
      const along = arrow.map((p) => p[2]!);
      expect(Math.max(...along) - Math.min(...along)).toBeCloseTo(2.9, 2);
    });

    it("draws the flow arrow with the lane-use through arrow's outline, along the stored flow", () => {
      const key = (x: number, z: number): string => `${x.toFixed(3)},${z.toFixed(3)}`;
      const lanes = travelLanes(presetProfileForTier(RoadTier.OneWay));
      for (const [flow, ahead] of [
        [RoadFlow.South, 1],
        [RoadFlow.North, -1],
      ] as const) {
        const { positions, colors } = roadTileVertices(
          0,
          3,
          RoadTier.OneWay,
          N | S,
          flatHeightAt,
          undefined,
          undefined,
          undefined,
          flow,
        );
        const colorTriples = toTriples(colors);
        const painted = new Set(
          toTriples(positions)
            .filter((_, i) => isMarkingWhite(colorTriples[i] as number[]))
            .map((p) => key(p[0]!, p[2]!)),
        );
        for (const lane of lanes) {
          const expected: number[] = [];
          emitLaneUseArrow(
            expected,
            [],
            true,
            TILE_METERS / 2,
            3.5 * TILE_METERS,
            lane.centre,
            ahead,
            Movement.Through,
            flatHeightAt,
          );
          expect(expected.length).toBeGreaterThan(0);
          for (const p of toTriples(expected)) {
            expect(painted.has(key(p[0]!, p[2]!)), `flow ${flow} vertex ${key(p[0]!, p[2]!)}`).toBe(
              true,
            );
          }
        }
      }
    });

    it('is deterministic — the same tile always produces the same arrow geometry', () => {
      const a = roadTileVertices(0, 3, RoadTier.OneWay, N | S, flatHeightAt);
      const b = roadTileVertices(0, 3, RoadTier.OneWay, N | S, flatHeightAt);
      expect(a.positions).toEqual(b.positions);
      expect(a.colors).toEqual(b.colors);
    });
  });
});

describe('roadTileVertices — Four-Lane (tier 7, UI-SPEC §6.7 Roads v3)', () => {
  function coreSpanMeters(tier: RoadTier): number {
    const positions = roadTileVertices(0, 0, tier, 0, flatHeightAt).positions.slice(0, 18);
    const xs = positions.filter((_, i) => i % 3 === 0);
    return Math.max(...xs) - Math.min(...xs);
  }

  it('has a 4-lane carriageway = 15m, narrower than the avenue by the median it lacks', () => {
    const span = coreSpanMeters(RoadTier.FourLane);
    expect(span).toBeCloseTo(15, 5);
    // The two were once the same width and told apart by their markings. Both
    // now carry four full lanes and a footway each side; the avenue is wider
    // by exactly the refuge median down its middle.
    expect(coreSpanMeters(RoadTier.Avenue) - span).toBeCloseTo(1.2, 5);
  });

  it('draws dashed lane dividers + a solid double center pair, on EVERY straight run (no median ever suppresses it)', () => {
    for (const mask of [N | S, E | W]) {
      const { colors } = roadTileVertices(0, 0, RoadTier.FourLane, mask, flatHeightAt);
      const z = mask === (N | S) ? 0 : undefined;
      const dashCount = z !== undefined ? dashCountForZ(0) : dashCountForX(0);
      // 2 solid center quads + 2 dashed lane lines' worth of quads.
      expect(countWhere(colors, isMarkingWhite)).toBe((2 + 2 * dashCount) * 6);
    }
  });

  it('NEVER carries an avenue median, even on a straight run', () => {
    const { colors } = roadTileVertices(0, 0, RoadTier.FourLane, N | S, flatHeightAt);
    expect(countWhere(colors, isMedianGrass)).toBe(0);
    expect(countWhere(colors, isConcreteBand)).toBe(0);
    expect(isAvenueMedianEligible(RoadTier.FourLane, N | S)).toBe(false);
  });

  it('is a "paved tier" — a T-junction gets stop-line + crosswalk arm markings, clean box interior', () => {
    const { colors } = controlledJunction(2, 2, RoadTier.FourLane, N | E | S);
    const core = toTriples(colors).slice(0, 6);
    for (const c of core) expect(isMarkingWhite(c)).toBe(false);
    expect(countWhere(colors, isMarkingWhite)).toBeGreaterThan(0);
  });

  it('has sidewalk/shoulder curbs like avenue (not suppressed)', () => {
    const { colors } = roadTileVertices(0, 0, RoadTier.FourLane, 0, flatHeightAt);
    expect(countWhere(colors, isSidewalk)).toBeGreaterThan(0);
  });
});

describe('roadTileVertices — v3 tiers share the v1/v2 unknown-tier guard', () => {
  it('still throws RangeError for a genuinely unknown tier value', () => {
    expect(() => roadTileVertices(0, 0, 99 as RoadTier, 0, flatHeightAt)).toThrow(RangeError);
  });

  it('every new tier (4..7) emits whole quads with matching position/color lengths across every mask', () => {
    for (const tier of [RoadTier.Gravel, RoadTier.Alley, RoadTier.OneWay, RoadTier.FourLane]) {
      for (let mask = 0; mask <= 15; mask++) {
        const { positions, colors } = roadTileVertices(6, 6, tier, mask, flatHeightAt);
        expect(positions.length % 18).toBe(0);
        expect(colors.length).toBe(positions.length);
      }
    }
  });
});

function makeDelta(x: number, z: number, tier: RoadTier, mask = 0): RoadTileDelta {
  return { x, z, tier, mask, elevation: 0, profile: tier, flow: RoadFlow.None };
}

describe('RoadMeshRenderer — tiles a free-road junction draws', () => {
  const vertexCount = (scene: THREE.Scene): number =>
    scene.children
      .filter((c): c is THREE.Mesh => c instanceof THREE.Mesh)
      .reduce((n, m) => n + m.geometry.getAttribute('position').count, 0);

  it('draws nothing of a tile a free road meets, and draws it again once the free road is gone', () => {
    const scene = new THREE.Scene();
    const renderer = new RoadMeshRenderer(scene, () => 0);
    renderer.apply([
      makeDelta(3, 3, RoadTier.TwoLane, E),
      makeDelta(4, 3, RoadTier.TwoLane, E | W),
      makeDelta(5, 3, RoadTier.TwoLane, W),
    ]);
    const whole = vertexCount(scene);
    const alone = new THREE.Scene();
    new RoadMeshRenderer(alone, () => 0).apply([
      makeDelta(3, 3, RoadTier.TwoLane, E),
      makeDelta(5, 3, RoadTier.TwoLane, W),
    ]);

    renderer.setFreeJunctionTiles([{ x: 4, z: 3 }]);
    const without = vertexCount(scene);
    expect(without).toBeLessThan(whole);
    // Only the junction tile is left out: the tiles beside it draw exactly as
    // they did, running on to its edge, where the junction takes over.
    expect(without).toBe(vertexCount(alone));

    renderer.setFreeJunctionTiles([]);
    expect(vertexCount(scene)).toBe(whole);
  });
});

describe('RoadMeshRenderer', () => {
  it('draws a tile carrying a composed profile at that profile, and a preset tile as before', () => {
    const wide: RoadProfile = {
      class: 'urban',
      kerbs: true,
      pieces: [
        { kind: 'travel', width: 3.5, flow: 'back' },
        { kind: 'travel', width: 3.5, flow: 'back' },
        { kind: 'travel', width: 3.5, flow: 'fwd' },
        { kind: 'travel', width: 3.5, flow: 'fwd' },
      ],
    };
    const extentOf = (scene: THREE.Scene, centreX: number): number => {
      const mesh = scene.children[0] as THREE.Mesh;
      const pos = mesh.geometry.getAttribute('position');
      let max = 0;
      for (let i = 0; i < pos.count; i++) max = Math.max(max, Math.abs(pos.getX(i) - centreX));
      return max;
    };
    const centreX = (2 + 0.5) * TILE_METERS;

    // Without a resolver the tile draws as its tier's preset.
    const plain = new THREE.Scene();
    new RoadMeshRenderer(plain, flatHeightAt).apply([
      { ...makeDelta(2, 2, RoadTier.TwoLane, N | S), profile: 12 },
    ]);
    // With one, the same delta draws the composed 14 m carriageway.
    const composed = new THREE.Scene();
    new RoadMeshRenderer(composed, flatHeightAt, (id) => (id === 12 ? wide : null)).apply([
      { ...makeDelta(2, 2, RoadTier.TwoLane, N | S), profile: 12 },
    ]);
    expect(extentOf(plain, centreX)).toBeCloseTo(7.5 / 2 + SIDEWALK_WIDTH_M, 3);
    // The composed deck declares a kerb without a footway, so it draws a kerb.
    expect(extentOf(composed, centreX)).toBeCloseTo(14 / 2 + kerbWidthOf(wide), 3);
  });

  it('runs a straight’s broken centre line up to the turn tile it meets, as drawn on the grid', () => {
    const scene = new THREE.Scene();
    // Tiles 0..3 along z = 2, a corner at x = 4, then the road runs south.
    const row = [0, 1, 2, 3].map((x) => makeDelta(x, 2, RoadTier.TwoLane, E | W));
    new RoadMeshRenderer(scene, flatHeightAt).apply([
      ...row,
      makeDelta(4, 2, RoadTier.TwoLane, W | S),
      makeDelta(4, 3, RoadTier.TwoLane, N | S),
    ]);
    const mesh = scene.children[0] as THREE.Mesh;
    const pos = mesh.geometry.getAttribute('position');
    const col = mesh.geometry.getAttribute('color');
    // The centre line stays a dash at the pattern's own phase (the last one starts at
    // 73.2 m), and from where it ends the solid pair runs on to the turn (80 m).
    let longestDash = 0;
    let pairFrom = Infinity;
    let pairTo = -Infinity;
    for (let i = 0; i + 2 < pos.count; i += 3) {
      const rgb = [col.getX(i), col.getY(i), col.getZ(i)];
      const xs = [0, 1, 2].map((k) => pos.getX(i + k));
      const off = Math.abs(pos.getZ(i) - 2.5 * TILE_METERS);
      if (!isMarkingYellow(rgb) || off > 0.4) continue;
      if (Math.max(...xs) > 4 * TILE_METERS + 1e-6) continue;
      if (off < 0.1) {
        longestDash = Math.max(longestDash, Math.max(...xs) - Math.min(...xs));
      } else if (off > 0.1) {
        pairFrom = Math.min(pairFrom, ...xs);
        pairTo = Math.max(pairTo, ...xs);
      }
    }
    expect(longestDash).toBeCloseTo(DASH_PAINT_LENGTH_M, 3);
    expect(pairFrom).toBeCloseTo(6 * DASH_PERIOD_M + DASH_PAINT_LENGTH_M, 3);
    expect(pairTo).toBeCloseTo(4 * TILE_METERS, 3);
  });

  it('builds one merged mesh for a chunk containing the changed tiles', () => {
    const scene = new THREE.Scene();
    const renderer = new RoadMeshRenderer(scene, flatHeightAt);
    const deltaA = makeDelta(0, 0, RoadTier.TwoLane);
    const deltaB = makeDelta(1, 0, RoadTier.TwoLane);
    renderer.apply([deltaA, deltaB]);

    expect(scene.children.length).toBe(1);
    const mesh = scene.children[0] as THREE.Mesh;
    const position = mesh.geometry.getAttribute('position');
    const expectedVertexCount =
      vertexCount(
        roadTileVertices(deltaA.x, deltaA.z, deltaA.tier, deltaA.mask, flatHeightAt).positions,
      ) +
      vertexCount(
        roadTileVertices(deltaB.x, deltaB.z, deltaB.tier, deltaB.mask, flatHeightAt).positions,
      );
    expect(position.count).toBe(expectedVertexCount);
  });

  it('removes the chunk mesh once every tile in it is bulldozed', () => {
    const scene = new THREE.Scene();
    const renderer = new RoadMeshRenderer(scene, flatHeightAt);
    renderer.apply([makeDelta(0, 0, RoadTier.TwoLane)]);
    expect(scene.children.length).toBe(1);

    renderer.apply([makeDelta(0, 0, RoadTier.None)]);
    expect(scene.children.length).toBe(0);
  });

  it('answers the chunks it rebuilt, and only those', () => {
    const renderer = new RoadMeshRenderer(new THREE.Scene(), flatHeightAt);
    const far = 3 * CHUNK_TILES;
    const first = renderer.apply([
      makeDelta(0, 0, RoadTier.TwoLane),
      makeDelta(far, 0, RoadTier.TwoLane),
    ]);
    expect(first.size).toBe(2);
    expect(first.has(chunksOver(0, 0, 0, 0).values().next().value as number)).toBe(true);

    const second = renderer.apply([makeDelta(far, 0, RoadTier.Highway)]);
    expect(second).toEqual(chunksOver(far, 0, far, 0));
    expect(renderer.apply([])).toEqual(new Set());
  });

  it('finds the road on every tile exactly as the chunk maps hold it, after adds, replaces and removes', () => {
    const renderer = new RoadMeshRenderer(new THREE.Scene(), flatHeightAt);
    type Inside = {
      chunks: Map<number, { tiles: Map<number, RoadTileDelta> }>;
      groundAt(x: number, z: number): RoadTileDelta | undefined;
    };
    const inside = renderer as unknown as Inside;
    const width = 2 * CHUNK_TILES + 2;
    const heldByChunks = (x: number, z: number): RoadTileDelta | undefined => {
      const chunk = inside.chunks.get(
        Math.floor(z / CHUNK_TILES) * CHUNKS_PER_SIDE + Math.floor(x / CHUNK_TILES),
      );
      return chunk?.tiles.get((z % CHUNK_TILES) * CHUNK_TILES + (x % CHUNK_TILES));
    };
    const expectAgreement = (): void => {
      for (let z = -1; z < 4; z++) {
        for (let x = -1; x < width; x++) {
          expect(inside.groundAt(x, z), `tile ${x},${z}`).toBe(heldByChunks(x, z));
        }
      }
    };

    expect(inside.groundAt(0, 0)).toBeUndefined();
    const row = (tier: RoadTier, z: number, from = 0, to = width): RoadTileDelta[] => {
      const out: RoadTileDelta[] = [];
      for (let x = from; x < to; x++) out.push(makeDelta(x, z, tier, E | W));
      return out;
    };
    renderer.apply([...row(RoadTier.TwoLane, 0), ...row(RoadTier.TwoLane, 2)]);
    expectAgreement();
    expect(inside.groundAt(3, 0)?.tier).toBe(RoadTier.TwoLane);

    // Replace some tiles, including both sides of the chunk seam.
    renderer.apply([
      makeDelta(CHUNK_TILES - 1, 0, RoadTier.FourLane, E | W),
      ...row(RoadTier.Avenue, 2, 4, 9),
    ]);
    expectAgreement();
    expect(inside.groundAt(CHUNK_TILES - 1, 0)?.tier).toBe(RoadTier.FourLane);

    // Remove some tiles, then every tile of the first chunk's row so a chunk empties.
    renderer.apply(row(RoadTier.None, 2, 5, 7));
    expectAgreement();
    expect(inside.groundAt(5, 2)).toBeUndefined();
    renderer.apply([
      ...row(RoadTier.None, 0, 0, CHUNK_TILES),
      ...row(RoadTier.None, 2, 0, CHUNK_TILES),
    ]);
    expectAgreement();
    expect(inside.chunks.get(0)?.tiles.size).toBe(0);
    expect(inside.groundAt(0, 0)).toBeUndefined();
    expect(inside.groundAt(CHUNK_TILES, 0)).toBeDefined();

    // A tile put back after its chunk emptied is found again.
    renderer.apply([makeDelta(1, 1, RoadTier.TwoLane, N | S)]);
    expectAgreement();
    expect(inside.groundAt(1, 1)?.tier).toBe(RoadTier.TwoLane);
  });

  it('leaves alone a chunk the changed tile cannot reach', () => {
    const scene = new THREE.Scene();
    const renderer = new RoadMeshRenderer(scene, flatHeightAt);
    // Three chunks apart along the row: further than any tile's cross-section
    // is decided from.
    const far = 3 * CHUNK_TILES;
    renderer.apply([makeDelta(0, 0, RoadTier.TwoLane), makeDelta(far, 0, RoadTier.TwoLane)]);
    expect(scene.children.length).toBe(2);

    const before = new Set(scene.children);
    renderer.apply([makeDelta(far, 0, RoadTier.Highway)]);
    const after = new Set(scene.children);

    expect(after.size).toBe(2);
    const persisted = [...before].filter((mesh) => after.has(mesh));
    expect(persisted.length).toBe(1); // the untouched chunk's mesh instance is unchanged
  });

  it('redraws the chunk next door when a tile beside the seam changes', () => {
    const scene = new THREE.Scene();
    const renderer = new RoadMeshRenderer(scene, flatHeightAt);
    renderer.apply([
      makeDelta(CHUNK_TILES - 1, 0, RoadTier.TwoLane, E | W),
      makeDelta(CHUNK_TILES, 0, RoadTier.TwoLane, E | W),
    ]);
    const before = new Set(scene.children);
    renderer.apply([makeDelta(CHUNK_TILES - 1, 0, RoadTier.FourLane, E | W)]);
    // The four-lane tile's neighbour across the seam bends to meet it, so its
    // chunk is drawn again too.
    expect([...before].filter((mesh) => scene.children.includes(mesh))).toHaveLength(0);
  });

  it('redraws the whole of a turn bay when a new control earns it, across a chunk seam', () => {
    const scene = new THREE.Scene();
    const renderer = new RoadMeshRenderer(scene, flatHeightAt);
    // A street across a four-lane road, the junction two tiles short of a
    // seam, so the bay's second tile is in the next chunk.
    const jx = 3 * CHUNK_TILES - 2;
    const jz = 4;
    const deltas: RoadTileDelta[] = [];
    for (let x = jx - 6; x <= jx + 6; x++) {
      if (x !== jx) deltas.push(makeDelta(x, jz, RoadTier.TwoLane, E | W));
    }
    for (let z = 0; z <= jz + 6; z++) {
      if (z !== jz) deltas.push(makeDelta(jx, z, RoadTier.FourLane, z === 0 ? S : N | S));
    }
    deltas.push(makeDelta(jx, jz, RoadTier.FourLane, N | E | S | W));
    renderer.apply(deltas);
    const before = new Set(scene.children);

    renderer.setJunctionControls([{ x: jx, z: jz, control: 'signal' }]);

    expect([...before].filter((mesh) => scene.children.includes(mesh))).toHaveLength(0);
  });

  it('never creates a median-tree mesh for a TwoLane-only city (no scene-graph cost when no avenues exist)', () => {
    const scene = new THREE.Scene();
    const renderer = new RoadMeshRenderer(scene, flatHeightAt);
    renderer.apply([
      makeDelta(0, 0, RoadTier.TwoLane, N | S),
      makeDelta(0, 1, RoadTier.TwoLane, N | S),
    ]);
    expect(renderer.medianTreeCount()).toBe(0);
    // Only the road chunk mesh(es) should be in the scene — no extra tree meshes.
    for (const child of scene.children) {
      expect(child).not.toBe(null);
    }
  });

  // The preset avenue's median (1.2 m) is too narrow to plant; these trees stand in a 1.8 m one.
  const preset = presetProfileForTier(RoadTier.Avenue);
  const plantableAvenue: RoadProfile = {
    ...preset,
    pieces: preset.pieces.map((p) =>
      p.kind === 'median' ? { ...p, width: MEDIAN_TREE_MIN_STRIP_M } : p,
    ),
  };
  const plantableLookup = (id: number): RoadProfile | null =>
    id === RoadTier.Avenue ? plantableAvenue : null;

  it('places median-tree instances for eligible, hash-selected avenue tiles and none for the rest', () => {
    const scene = new THREE.Scene();
    const renderer = new RoadMeshRenderer(scene, flatHeightAt, plantableLookup);
    const deltas: RoadTileDelta[] = [];
    for (let z = 0; z < 20; z++) deltas.push(makeDelta(0, z, RoadTier.Avenue, N | S));
    renderer.apply(deltas);

    const expectedCount = deltas.filter(
      (d) => isAvenueMedianEligible(d.tier, d.mask) && hasMedianTree(d.x, d.z),
    ).length;
    expect(renderer.medianTreeCount()).toBe(expectedCount);
    expect(expectedCount).toBeGreaterThan(0); // sanity: the 20-tile run really does place some trees
  });

  it('plants no median tree on an avenue-sized road built without a median', () => {
    const undivided: RoadProfile = {
      class: 'arterial',
      pieces: [
        { kind: 'sidewalk', width: 1.9 },
        { kind: 'travel', width: 3.6, flow: 'back' },
        { kind: 'travel', width: 3.6, flow: 'back' },
        { kind: 'travel', width: 3.6, flow: 'fwd' },
        { kind: 'travel', width: 3.6, flow: 'fwd' },
        { kind: 'sidewalk', width: 1.9 },
      ],
    };
    const renderer = new RoadMeshRenderer(new THREE.Scene(), flatHeightAt, (id) =>
      id === 40 ? undivided : null,
    );
    const deltas: RoadTileDelta[] = [];
    for (let z = 0; z < 20; z++) {
      deltas.push({ ...makeDelta(0, z, RoadTier.Avenue, N | S), profile: 40 });
    }
    renderer.apply(deltas);
    expect(renderer.medianTreeCount()).toBe(0);
  });

  it('plants no tree in the preset avenue’s 1.2 m median, and trees a 1.8 m one', () => {
    const preset = presetProfileForTier(RoadTier.Avenue);
    const withMedian = (width: number): RoadProfile => ({
      ...preset,
      pieces: preset.pieces.map((p) => (p.kind === 'median' ? { ...p, width } : p)),
    });
    expect(preset.pieces.find((p) => p.kind === 'median')?.width).toBeCloseTo(1.2, 6);
    const profiles: Record<number, RoadProfile> = {
      41: preset,
      42: withMedian(MEDIAN_TREE_MIN_STRIP_M),
    };
    const countFor = (id: number): number => {
      const renderer = new RoadMeshRenderer(
        new THREE.Scene(),
        flatHeightAt,
        (p) => profiles[p] ?? null,
      );
      const deltas: RoadTileDelta[] = [];
      for (let z = 0; z < 20; z++)
        deltas.push({ ...makeDelta(0, z, RoadTier.Avenue, N | S), profile: id });
      renderer.apply(deltas);
      return renderer.medianTreeCount();
    };
    expect(countFor(41)).toBe(0);
    expect(countFor(42)).toBeGreaterThan(0);
  });

  it('plants no median tree on a deck, a ramp or a bridge', () => {
    const renderer = new RoadMeshRenderer(new THREE.Scene(), flatHeightAt);
    const deltas: RoadTileDelta[] = [];
    for (let z = 0; z < 20; z++) {
      deltas.push({ ...makeDelta(0, z, RoadTier.Avenue, N | S), elevation: z === 0 ? 0 : 6 });
    }
    renderer.apply(deltas);
    expect(renderer.medianTreeCount()).toBeLessThanOrEqual(1);
    expect(renderer.medianTreeCount()).toBe(hasMedianTree(0, 0) ? 1 : 0);
  });

  it('removing every avenue tile drops the median-tree mesh back to zero', () => {
    const scene = new THREE.Scene();
    const renderer = new RoadMeshRenderer(scene, flatHeightAt);
    renderer.apply([
      makeDelta(0, 0, RoadTier.Avenue, N | S),
      makeDelta(0, 1, RoadTier.Avenue, N | S),
    ]);
    const before = renderer.medianTreeCount();

    renderer.apply([makeDelta(0, 0, RoadTier.None), makeDelta(0, 1, RoadTier.None)]);
    expect(renderer.medianTreeCount()).toBe(0);
    void before;
  });

  it('keeps the same two median-tree meshes across repeated edits and disposes a replaced one', () => {
    const scene = new THREE.Scene();
    const renderer = new RoadMeshRenderer(scene, flatHeightAt, plantableLookup);
    const avenue = (from: number, to: number): RoadTileDelta[] => {
      const out: RoadTileDelta[] = [];
      for (let z = from; z < to; z++) out.push(makeDelta(0, z, RoadTier.Avenue, N | S));
      return out;
    };
    const treeMeshes = (): THREE.InstancedMesh[] =>
      scene.children.filter((c) => c instanceof THREE.InstancedMesh) as THREE.InstancedMesh[];

    renderer.apply(avenue(0, 6));
    const first = treeMeshes();
    expect(first).toHaveLength(2);
    const capacity = first[0]!.instanceMatrix.count;
    const tiles = (n: number): number => avenue(0, n).filter((d) => hasMedianTree(d.x, d.z)).length;

    // A tile redrawn again and again adds nothing to the scene.
    for (let i = 0; i < 5; i++) renderer.apply([makeDelta(0, 0, RoadTier.Avenue, N | S)]);
    expect(treeMeshes()).toEqual(first);
    expect(scene.children.filter((c) => c instanceof THREE.InstancedMesh)).toHaveLength(2);

    // Fewer trees than capacity: the same meshes, a smaller live count.
    if (tiles(6) > 1) {
      renderer.apply([makeDelta(0, 5, RoadTier.None), makeDelta(0, 4, RoadTier.None)]);
      expect(treeMeshes()).toEqual(first);
      expect(first[0]!.count).toBe(renderer.medianTreeCount());
    }

    // Growing past capacity replaces them, and what is replaced is disposed.
    const disposed = vi.fn();
    for (const mesh of first) mesh.addEventListener('dispose', disposed);
    renderer.apply(avenue(0, 6000));
    expect(tiles(6000)).toBeGreaterThan(capacity);
    expect(disposed).toHaveBeenCalledTimes(2);
    const grown = treeMeshes();
    expect(grown).toHaveLength(2);
    for (const mesh of first) expect(grown).not.toContain(mesh);
  });
});

// ---------------------------------------------------------------------------
// Terrain conformance: on SLOPED ground every emitted ground shell must ride
// within its documented offset band above the terrain surface — never cut
// under it (terrain bulging through the road) and never float far above it
// (daylight gaps). The height field below is piecewise-linear per 16m tile,
// split on the (x0,z1)-(x1,z0) anti-diagonal — the EXACT surface model the
// real terrain mesh renders and terrain.heightAt interpolates — so the road
// emitters' conformance against it is conformance against the real ground.
// ---------------------------------------------------------------------------

describe('roadTileVertices — terrain conformance on twisted slopes', () => {
  // Deterministic pseudo-random corner heights in [0, 2.5m].
  const cornerHeight = (cx: number, cz: number): number => {
    let h = (cx * 73856093) ^ (cz * 19349663);
    h = Math.imul(h ^ (h >>> 13), 0x85ebca6b);
    h = (h ^ (h >>> 16)) >>> 0;
    return (h / 0xffffffff) * 2.5;
  };
  // terrain.ts's exact barycentric interpolation over the anti-diagonal split.
  const twistedHeightAt = (x: number, z: number): number => {
    const tx = Math.floor(x / TILE_METERS);
    const tz = Math.floor(z / TILE_METERS);
    const u = x / TILE_METERS - tx;
    const v = z / TILE_METERS - tz;
    const h00 = cornerHeight(tx, tz);
    const h10 = cornerHeight(tx + 1, tz);
    const h01 = cornerHeight(tx, tz + 1);
    const h11 = cornerHeight(tx + 1, tz + 1);
    if (u + v <= 1) return h00 + u * (h10 - h00) + v * (h01 - h00);
    return h11 + (1 - u) * (h01 - h11) + (1 - v) * (h10 - h11);
  };

  // Ground shells span ROAD_Y_OFFSET (0.15) up to the highway barrier (0.35);
  // fold-straddling 2m cells and arc strips carry a small residual on a
  // twisted field. The band catches the OLD defects by an order of magnitude
  // (wrong-diagonal caps/turns deviated by up to ~half the terrain twist).
  const MIN_DELTA = 0.15 - 0.06;
  const MAX_DELTA = 0.35 + 0.12;

  const assertConforms = (tier: RoadTier, mask: number, label: string): void => {
    const { positions } = roadTileVertices(3, 5, tier, mask, twistedHeightAt);
    expect(positions.length).toBeGreaterThan(0);
    for (let i = 0; i + 8 < positions.length; i += 9) {
      // Sample each triangle at its centroid and its three edge midpoints.
      const pts: Array<[number, number, number]> = [];
      const ax = positions[i]!;
      const ay = positions[i + 1]!;
      const az = positions[i + 2]!;
      const bx = positions[i + 3]!;
      const by = positions[i + 4]!;
      const bz = positions[i + 5]!;
      const cx = positions[i + 6]!;
      const cy = positions[i + 7]!;
      const cz = positions[i + 8]!;
      pts.push([(ax + bx + cx) / 3, (ay + by + cy) / 3, (az + bz + cz) / 3]);
      pts.push([(ax + bx) / 2, (ay + by) / 2, (az + bz) / 2]);
      pts.push([(bx + cx) / 2, (by + cy) / 2, (bz + cz) / 2]);
      pts.push([(ax + cx) / 2, (ay + cy) / 2, (az + cz) / 2]);
      for (const [px, py, pz] of pts) {
        const delta = py - twistedHeightAt(px, pz);
        expect(delta, `${label}: shell point (${px.toFixed(2)}, ${pz.toFixed(2)})`).toBeGreaterThan(
          MIN_DELTA,
        );
        expect(delta, `${label}: shell point (${px.toFixed(2)}, ${pz.toFixed(2)})`).toBeLessThan(
          MAX_DELTA,
        );
      }
    }
  };

  it('a straight two-lane run conforms (plate, sidewalks, markings)', () => {
    assertConforms(RoadTier.TwoLane, N | S, 'two-lane straight');
  });

  it('a straight two-lane tile lays its carriageway and footways in a few triangles, exactly on the ground', () => {
    const { positions } = roadTileVertices(3, 5, RoadTier.TwoLane, N | S, twistedHeightAt);
    // 330 triangles when every piece was cut in 2 m cells; one piece a terrain tile now.
    expect(positions.length / 9).toBeLessThan(60);
    let plate = 0;
    for (let i = 0; i + 8 < positions.length; i += 9) {
      const offsets = [0, 3, 6].map(
        (k) => positions[i + k + 1]! - twistedHeightAt(positions[i + k]!, positions[i + k + 2]!),
      );
      // Carriageway triangles: all three corners at the plate's height above the ground.
      if (!offsets.every((d) => Math.abs(d - ROAD_Y_OFFSET) < 1e-6)) continue;
      plate++;
      // A piece in one terrain plane stays at the plate's height over its whole face.
      const cx = (positions[i]! + positions[i + 3]! + positions[i + 6]!) / 3;
      const cz = (positions[i + 2]! + positions[i + 5]! + positions[i + 8]!) / 3;
      const cy = (positions[i + 1]! + positions[i + 4]! + positions[i + 7]!) / 3;
      expect(cy - twistedHeightAt(cx, cz)).toBeCloseTo(ROAD_Y_OFFSET, 6);
    }
    expect(plate).toBeGreaterThan(0);
  });

  it('a wide avenue run conforms (15m plate, median, lane lines)', () => {
    assertConforms(RoadTier.Avenue, E | W, 'avenue straight');
  });

  it('a dead-end cap conforms (semicircle fan + wrap curb)', () => {
    assertConforms(RoadTier.TwoLane, N, 'two-lane dead end');
    assertConforms(RoadTier.Avenue, W, 'avenue dead end');
  });

  it('a curved turn conforms (quarter-annulus plate + curb bands + arc markings)', () => {
    assertConforms(RoadTier.TwoLane, N | E, 'two-lane turn');
    assertConforms(RoadTier.Avenue, S | W, 'avenue turn');
  });

  it('a 4-way junction conforms (box, corner fills, crosswalks, stop lines)', () => {
    assertConforms(RoadTier.TwoLane, N | E | S | W, 'two-lane crossroads');
    assertConforms(RoadTier.FourLane, N | E | S | W, 'four-lane crossroads');
  });
});

describe('roadTileVertices — width transitions on a straight run', () => {
  const four = TILE_METERS * FOUR_LANE_HALF_WIDTH_FRACTION; // 7.5
  const two = TILE_METERS * TWO_LANE_HALF_WIDTH_FRACTION; // 3.75
  const cz = TILE_METERS / 2; // tile (0,0) centre z
  const flanks = 2 * 6; // the two straight flank kerbs a four-lane run always has
  const wedgeVerts = (colors: number[], positions: number[]): Array<[number, number]> => {
    const out: Array<[number, number]> = [];
    toTriples(colors).forEach((c, i) => {
      const z = positions[i * 3 + 2]!;
      if (isSidewalk(c) && Math.abs(z - cz) < four - 1e-6) out.push([positions[i * 3]!, z]);
    });
    return out;
  };

  it('a four-lane between four-lanes bends nothing; between two-lanes it bends both kerbs in', () => {
    const same = roadTileVertices(0, 0, RoadTier.FourLane, E | W, flatHeightAt, {
      n: RoadTier.None,
      e: RoadTier.FourLane,
      s: RoadTier.None,
      w: RoadTier.FourLane,
    });
    expect(countWhere(same.colors, isSidewalk)).toBe(flanks);

    const narrowing = roadTileVertices(0, 0, RoadTier.FourLane, E | W, flatHeightAt, {
      n: RoadTier.None,
      e: RoadTier.TwoLane,
      s: RoadTier.None,
      w: RoadTier.TwoLane,
    });
    const wedge = wedgeVerts(narrowing.colors, narrowing.positions);
    expect(wedge.length).toBeGreaterThan(0);
    // At each tile edge the wedge reaches in to the two-lane's kerb, ±3.75 from
    // the centreline; at the tile centre (both ends narrow) it has tapered out.
    const atEast = wedge
      .filter(([x]) => Math.abs(x - TILE_METERS) < 1e-6)
      .map(([, z]) => Math.abs(z - cz));
    const atWest = wedge.filter(([x]) => Math.abs(x) < 1e-6).map(([, z]) => Math.abs(z - cz));
    expect(Math.min(...atEast)).toBeCloseTo(two, 6);
    expect(Math.min(...atWest)).toBeCloseTo(two, 6);
    for (const [x, z] of wedge)
      if (Math.abs(x - TILE_METERS / 2) < 1e-6) expect(Math.abs(z - cz)).toBeCloseTo(four, 6);
  });

  it('one narrower end tapers over the whole tile; the far edge stays at full width', () => {
    const { positions, colors } = roadTileVertices(0, 0, RoadTier.FourLane, E | W, flatHeightAt, {
      n: RoadTier.None,
      e: RoadTier.TwoLane,
      s: RoadTier.None,
      w: RoadTier.FourLane,
    });
    const wedge = wedgeVerts(colors, positions);
    const atWest = wedge.filter(([x]) => Math.abs(x) < 1e-6);
    expect(atWest.length).toBe(0);
    const midInset = wedge
      .filter(([x]) => Math.abs(x - TILE_METERS / 2) < 1e-6)
      .map(([, z]) => Math.abs(z - cz));
    expect(Math.min(...midInset)).toBeCloseTo((four + two) / 2, 6);
  });

  it('draws no wedge on the narrower side, toward gravel, at a junction, or on a tile without kerbs', () => {
    const narrower = roadTileVertices(0, 0, RoadTier.TwoLane, E | W, flatHeightAt, {
      n: RoadTier.None,
      e: RoadTier.FourLane,
      s: RoadTier.None,
      w: RoadTier.FourLane,
    });
    expect(countWhere(narrower.colors, isSidewalk)).toBe(flanks);

    const gravel = roadTileVertices(0, 0, RoadTier.FourLane, E | W, flatHeightAt, {
      n: RoadTier.None,
      e: RoadTier.Gravel,
      s: RoadTier.None,
      w: RoadTier.Gravel,
    });
    expect(countWhere(gravel.colors, isSidewalk)).toBe(flanks);

    const junction = roadTileVertices(0, 0, RoadTier.FourLane, E | W | N, flatHeightAt, {
      n: RoadTier.TwoLane,
      e: RoadTier.TwoLane,
      s: RoadTier.None,
      w: RoadTier.TwoLane,
    });
    // A taper bends the kerb INTO the carriageway, so its paving reaches
    // inside the junction's own square, which is why the test asks where the
    // paving is rather than merely whether there is any. It looks down the
    // side street's own corridor: a wedge would run across the whole tile, and
    // nothing else paves there — the kerb returns sit out in the corners
    // beyond the arm's kerb, and the strip that carries the footway round to
    // the crossing sits beyond it too.
    const armHalf = TILE_METERS * TWO_LANE_HALF_WIDTH_FRACTION;
    const inTheArmsCorridor = toTriples(junction.colors).filter((c, i) => {
      const x = junction.positions[i * 3]!;
      const z = junction.positions[i * 3 + 2]!;
      return isSidewalk(c) && Math.abs(x - cz) < armHalf - 1e-6 && Math.abs(z - cz) < four - 1e-6;
    });
    expect(inTheArmsCorridor.length).toBe(0);

    const alley = roadTileVertices(0, 0, RoadTier.Alley, E | W, flatHeightAt, {
      n: RoadTier.None,
      e: RoadTier.Gravel,
      s: RoadTier.None,
      w: RoadTier.Gravel,
    });
    expect(countWhere(alley.colors, isSidewalk)).toBe(0);
  });

  it('carries the footway round the corner, from the crossing to the junction edge', () => {
    // Somebody who crosses one arm has to walk round to the crossing over the
    // next one. The arm road is narrower than the junction, so between its
    // kerb and the paved corner there was bare asphalt to walk on.
    const armHalf = TILE_METERS * TWO_LANE_HALF_WIDTH_FRACTION;
    const junction = roadTileVertices(0, 0, RoadTier.FourLane, E | W | N | S, flatHeightAt, {
      n: RoadTier.TwoLane,
      e: RoadTier.TwoLane,
      s: RoadTier.TwoLane,
      w: RoadTier.TwoLane,
    });
    // Paving in the NORTH arm strip, out beyond the side street's own kerb:
    // the stretch a person walks between the two crossings.
    const linking = toTriples(junction.colors).filter((c, i) => {
      const x = junction.positions[i * 3]!;
      const z = junction.positions[i * 3 + 2]!;
      const along = cz - z; // north of the tile centre
      return (
        isSidewalk(c) &&
        along > four + 1e-6 && // in the arm strip, not the junction square
        Math.abs(x - cz) > armHalf + 1e-6 && // clear of the side street itself
        Math.abs(x - cz) < four + 1e-6 // and short of the rounded corner
      );
    });
    expect(linking.length).toBeGreaterThan(0);
  });

  it('lays no footway across the mouth of an arm that has none to carry on from', () => {
    // A crossing is for the people on a pavement. An unpaved track has none,
    // so no footway is laid across its mouth, which keeps its own width to the
    // junction; the street's kerb return only rounds into it.
    const junction = roadTileVertices(0, 0, RoadTier.FourLane, E | W | N | S, flatHeightAt, {
      n: RoadTier.Gravel,
      e: RoadTier.Gravel,
      s: RoadTier.Gravel,
      w: RoadTier.Gravel,
    });
    const armHalf = carriagewayHalfWidthMeters(RoadTier.Gravel);
    expect(armHalf).toBeLessThan(four); // the room really is there
    const linking = toTriples(junction.colors).filter((c, i) => {
      const x = junction.positions[i * 3]!;
      const z = junction.positions[i * 3 + 2]!;
      return isSidewalk(c) && cz - z > four + 1e-6 && Math.abs(x - cz) < armHalf - 1e-6;
    });
    expect(linking.length).toBe(0);
  });

  it('measures the neighbour from its own cross-section when told to', () => {
    const composedNeighbour = roadTileVertices(
      0,
      0,
      RoadTier.FourLane,
      E | W,
      flatHeightAt,
      { n: RoadTier.None, e: RoadTier.TwoLane, s: RoadTier.None, w: RoadTier.FourLane },
      undefined,
      { n: 0, e: 6, s: 0, w: four }, // the two-lane carries parking lanes: 12 m of carriageway
    );
    const atEast = wedgeVerts(composedNeighbour.colors, composedNeighbour.positions)
      .filter(([x]) => Math.abs(x - TILE_METERS) < 1e-6)
      .map(([, z]) => Math.abs(z - cz));
    expect(Math.min(...atEast)).toBeCloseTo(6, 6);
  });
});

describe('roadTileVertices — a one-way street points the way it was drawn', () => {
  /** The along-axis extent of the arrow paint on a vertical (N/S) one-way tile. */
  function arrowSpan(flow: number): { tip: number; tail: number } {
    const { positions, colors } = roadTileVertices(
      0,
      0,
      RoadTier.OneWay,
      N | S,
      flatHeightAt,
      undefined,
      undefined,
      undefined,
      flow,
    );
    // Arrow paint is white, like the lane lines; the arrow is the only paint
    // on a one-way tile that is not the centre line, so take the widest span.
    let lo = Infinity;
    let hi = -Infinity;
    toTriples(colors).forEach((c, i) => {
      if (!isMarkingWhite(c)) return;
      const x = positions[i * 3]!;
      // The lane line runs down the tile's centre and the edge lines sit out
      // at the carriageway edge; the arrow is between them. Measured from the
      // tile's own centre, and stopping short of the edges, so this keeps
      // picking out the arrow whatever the tile measures and whichever edge
      // the yellow is on — a one-way's yellow changes sides with the way it
      // runs, and an edge line caught in this window reads as arrow paint.
      const across = Math.abs(x - TILE_METERS / 2);
      if (across < 0.3 || across > 3) return;
      const z = positions[i * 3 + 2]!;
      if (z < lo) lo = z;
      if (z > hi) hi = z;
    });
    return { tip: hi, tail: lo };
  }

  it('points south by default, and north when the drag went north', () => {
    // The arrow head is the wide end. Sample the paint either side of the
    // tile's centre to see which end of the arrow is the head.
    const headEnd = (flow: number): number => {
      const { positions, colors } = roadTileVertices(
        0,
        0,
        RoadTier.OneWay,
        N | S,
        flatHeightAt,
        undefined,
        undefined,
        undefined,
        flow,
      );
      // The arrow lies in the lane on the high side of the centreline.
      return arrowTip(positions, colors, PRESET_LANE_WIDTH_M / 2, true);
    };
    // A southward arrow puts its head past the tile's centre, a northward one
    // before it.
    const centre = TILE_METERS / 2;
    expect(headEnd(RoadFlow.South)).toBeGreaterThan(centre);
    expect(headEnd(RoadFlow.None)).toBeGreaterThan(centre); // the low->high default
    expect(headEnd(RoadFlow.North)).toBeLessThan(centre);
  });

  it('paints the same amount of arrow whichever way it points', () => {
    const south = arrowSpan(RoadFlow.South);
    const north = arrowSpan(RoadFlow.North);
    expect(north.tip - north.tail).toBeCloseTo(south.tip - south.tail, 6);
  });
});

describe('roadTileVertices — the taper where a road drops a lane', () => {
  const wide = presetProfileForTier(RoadTier.FourLane);
  /** A four-lane tile partway through closing 7.5 m of carriageway over seven tiles. */
  const closing = (remaining: number): { positions: number[]; colors: number[] } =>
    roadTileVertices(
      4,
      4,
      RoadTier.FourLane,
      N | S,
      flatHeightAt,
      undefined,
      wide,
      undefined,
      RoadFlow.None,
      undefined,
      undefined,
      { toward: RoadFlow.South, remaining, length: 7, closed: 7.5 },
    );
  const spread = (v: { positions: number[] }): number =>
    Math.max(...toTriples(v.positions).map((p) => Math.abs(p[0]! - 4.5 * TILE_METERS)));

  it('narrows the road tile by tile down the taper', () => {
    const head = spread(closing(6));
    const middle = spread(closing(3));
    const foot = spread(closing(0));
    expect(head).toBeGreaterThan(middle);
    expect(middle).toBeGreaterThan(foot);
  });

  it('paints the merge arrow at the head of the taper and nowhere else along it', () => {
    const plain = countWhere(
      roadTileVertices(4, 4, RoadTier.FourLane, N | S, flatHeightAt, undefined, wide).colors,
      isMarkingWhite,
    );
    // The head carries the arrow the lane that is running out needs; the tiles
    // behind it are just a narrowing road.
    expect(countWhere(closing(6).colors, isMarkingWhite)).toBeGreaterThan(plain);
    expect(countWhere(closing(5).colors, isMarkingWhite)).toBeLessThan(
      countWhere(closing(6).colors, isMarkingWhite),
    );
  });

  it('stands the merge arrow at the back of the tile, where its lane is as wide as its section', () => {
    // White paint in each half of the tile. The lines are the same on the head
    // and the tile behind it, wherever they lie, so what differs is the arrow.
    const whiteIn = (v: { positions: number[]; colors: number[] }, north: boolean): number =>
      toTriples(v.colors).filter(
        (c, i) => isMarkingWhite(c) && v.positions[i * 3 + 2]! < 4.5 * TILE_METERS === north,
      ).length;
    // The drop lies south, so the back of the tile is its north half.
    expect(whiteIn(closing(6), true)).toBeGreaterThan(whiteIn(closing(5), true));
    expect(whiteIn(closing(6), false)).toBe(whiteIn(closing(5), false));
  });
});

describe('a run that changes width carries its footway across the seam', () => {
  const CENTRE_X = 4.5 * TILE_METERS;
  const CENTRE_Z = 4.5 * TILE_METERS;

  /** A four-lane straight run whose SOUTH neighbour is the narrower street. */
  const seam = (): { positions: number[]; colors: number[] } =>
    roadTileVertices(
      4,
      4,
      RoadTier.FourLane,
      N | S,
      flatHeightAt,
      { n: RoadTier.FourLane, e: RoadTier.None, s: RoadTier.TwoLane, w: RoadTier.None },
      undefined,
    );

  /**
   * How far the footway reaches from the centreline at a given distance along
   * the run — the outermost kerb-coloured vertex on the row, which is the edge
   * a player sees against the grass.
   */
  const footwayReach = (
    v: { positions: number[]; colors: number[] },
    z: number,
    tolerance = 0.05,
  ): number => {
    let reach = 0;
    const triples = toTriples(v.colors);
    for (let i = 0; i < triples.length; i++) {
      if (!isSidewalk(triples[i]!)) continue;
      if (Math.abs(v.positions[i * 3 + 2]! - z) > tolerance) continue;
      reach = Math.max(reach, Math.abs(v.positions[i * 3]! - CENTRE_X));
    }
    return reach;
  };

  it('meets the narrower neighbour at exactly the width that neighbour lays', () => {
    const v = seam();
    const wide = carriagewayHalfWidthMeters(RoadTier.FourLane);
    const narrow = carriagewayHalfWidthMeters(RoadTier.TwoLane);
    expect(footwayReach(v, CENTRE_Z - TILE_METERS / 2)).toBeGreaterThan(
      footwayReach(v, CENTRE_Z + TILE_METERS / 2),
    );
    // At the far end the tile is its own road; at the shared boundary it is
    // the road it runs into, kerb strip and all — so nothing steps.
    expect(footwayReach(v, CENTRE_Z - TILE_METERS / 2)).toBeCloseTo(
      wide + curbWidthMeters(RoadTier.FourLane),
      4,
    );
    expect(footwayReach(v, CENTRE_Z + TILE_METERS / 2)).toBeCloseTo(
      narrow + curbWidthMeters(RoadTier.TwoLane),
      4,
    );
  });

  it('bends the asphalt with the kerb rather than leaving it under the footway', () => {
    const v = seam();
    const wide = carriagewayHalfWidthMeters(RoadTier.FourLane);
    const narrow = carriagewayHalfWidthMeters(RoadTier.TwoLane);
    const asphaltReach = (z: number): number => {
      let reach = 0;
      const triples = toTriples(v.colors);
      for (let i = 0; i < triples.length; i++) {
        if (isSidewalk(triples[i]!) || isPaint(triples[i]!) || isKerbFace(triples[i]!)) continue;
        if (Math.abs(v.positions[i * 3 + 2]! - z) > 0.05) continue;
        reach = Math.max(reach, Math.abs(v.positions[i * 3]! - CENTRE_X));
      }
      return reach;
    };
    expect(asphaltReach(CENTRE_Z - TILE_METERS / 2)).toBeCloseTo(wide, 4);
    expect(asphaltReach(CENTRE_Z + TILE_METERS / 2)).toBeCloseTo(narrow, 4);
  });

  it('leaves a run of constant width squared off, as it always was', () => {
    const straight = roadTileVertices(4, 4, RoadTier.FourLane, N | S, flatHeightAt, {
      n: RoadTier.FourLane,
      e: RoadTier.None,
      s: RoadTier.FourLane,
      w: RoadTier.None,
    });
    const reach =
      carriagewayHalfWidthMeters(RoadTier.FourLane) + curbWidthMeters(RoadTier.FourLane);
    expect(footwayReach(straight, CENTRE_Z - TILE_METERS / 2)).toBeCloseTo(reach, 4);
    expect(footwayReach(straight, CENTRE_Z + TILE_METERS / 2)).toBeCloseTo(reach, 4);
  });

  it('never bends toward a WIDER neighbour: the taper belongs to the wide side', () => {
    const widening = roadTileVertices(4, 4, RoadTier.TwoLane, N | S, flatHeightAt, {
      n: RoadTier.TwoLane,
      e: RoadTier.None,
      s: RoadTier.FourLane,
      w: RoadTier.None,
    });
    const reach = carriagewayHalfWidthMeters(RoadTier.TwoLane) + curbWidthMeters(RoadTier.TwoLane);
    expect(footwayReach(widening, CENTRE_Z + TILE_METERS / 2)).toBeCloseTo(reach, 4);
  });
});

describe('a motorway closes its lane with paint and keeps the tarmac', () => {
  const motorway = presetProfileForTier(RoadTier.Highway);

  /** A motorway tile `remaining` tiles short of a drop of 7.5 m over 12. */
  const closing = (remaining: number): { positions: number[]; colors: number[] } =>
    roadTileVertices(
      4,
      4,
      RoadTier.Highway,
      N | S,
      flatHeightAt,
      undefined,
      motorway,
      undefined,
      RoadFlow.None,
      undefined,
      undefined,
      { toward: RoadFlow.South, remaining, length: 12, closed: 7.5 },
    );
  const plain = roadTileVertices(4, 4, RoadTier.Highway, N | S, flatHeightAt, undefined, motorway);
  /** How far the tarmac reaches from the centreline — paint and kerb excluded. */
  const asphaltReach = (v: { positions: number[]; colors: number[] }): number => {
    const triples = toTriples(v.colors);
    let reach = 0;
    for (let i = 0; i < triples.length; i++) {
      if (isSidewalk(triples[i]!) || isPaint(triples[i]!)) continue;
      reach = Math.max(reach, Math.abs(v.positions[i * 3]! - 4.5 * TILE_METERS));
    }
    return reach;
  };

  it('lays the same width of tarmac at every point of the taper', () => {
    // The pavement is the recovery a driver who missed the taper needs. A
    // street narrows; a motorway does not give the tarmac up.
    const full = asphaltReach(plain);
    for (const remaining of [11, 6, 0]) {
      expect(asphaltReach(closing(remaining))).toBeCloseTo(full, 4);
    }
  });

  it('hatches the strip the lane leaves, and hatches more of it further along', () => {
    const white = (v: { colors: number[] }): number => countWhere(v.colors, isMarkingWhite);
    // A tile with no drop ahead has no strip and no hatching.
    expect(white(closing(11))).toBeGreaterThan(white(plain));
    expect(white(closing(0))).toBeGreaterThan(white(closing(11)));
  });

  it('hatches beside a yellow edge line in yellow, and beside a white one in white', () => {
    const yellow = (v: { colors: number[] }): number => countWhere(v.colors, isMarkingYellow);
    const whiteCount = (v: { colors: number[] }): number => countWhere(v.colors, isMarkingWhite);
    // The strip beside the yellow edge adds yellow paint, and the other adds white.
    expect(yellow(closing(0))).toBeGreaterThan(yellow(closing(11)));
    expect(whiteCount(closing(0))).toBeGreaterThan(whiteCount(closing(11)));
  });
});

describe('roadTileVertices — an undivided arterial laid across two tiles draws one road', () => {
  // Six lanes along x: the near half on row 4, whose edge with the far half is
  // its south side at z = 5 tiles.
  const lane = (flow: 'fwd' | 'back') => ({ kind: 'travel' as const, width: 3.6, flow });
  const walk = { kind: 'sidewalk' as const, width: 1.9 };
  const arterial: RoadProfile = {
    class: 'arterial',
    pieces: [
      walk,
      lane('back'),
      lane('back'),
      lane('back'),
      lane('fwd'),
      lane('fwd'),
      lane('fwd'),
      walk,
    ],
  };
  const seamZ = 5 * TILE_METERS;
  const centreX = 4.5 * TILE_METERS;
  const near = (mask: number, control?: JunctionControl) => {
    const flow = storedFlow(RoadFlow.East, 'left');
    return roadTileVertices(
      4,
      4,
      RoadTier.Avenue,
      mask,
      flatHeightAt,
      undefined,
      corridorHalfProfile(worldOrderedProfile(arterial, flow), 'left'),
      undefined,
      flow,
      control,
    );
  };
  const where = (v: { positions: number[]; colors: number[] }, is: (c: number[]) => boolean) =>
    (toTriples(v.positions) as number[][]).filter((_, i) => is(toTriples(v.colors)[i] as number[]));

  it('lays no kerb along the edge the halves share, and its footway on the outer one', () => {
    const kerb = where(near(E | W), isSidewalk);
    expect(kerb.length).toBeGreaterThan(0);
    expect(kerb.filter((p) => p[2]! > seamZ - 1)).toEqual([]);
  });

  it('turns its corners only at the outer edge where a street crosses it', () => {
    // The street arrives from the north and carries on across the far half.
    const kerb = where(near(N | E | S | W), isSidewalk);
    expect(kerb.length).toBeGreaterThan(0);
    expect(kerb.filter((p) => p[2]! > seamZ - 1)).toEqual([]);
  });

  it('paints no crossing or stop line over the other half, which is the same road', () => {
    const paint = where(near(N | E | S | W, 'signal'), isMarkingWhite);
    expect(paint.length).toBeGreaterThan(0);
    // The strip of the box against the shared edge, clear of the crossings
    // over the arms either side.
    const inBox = paint.filter((p) => Math.abs(p[0]! - centreX) < 3 && p[2]! > seamZ - 4);
    expect(inBox).toEqual([]);
  });

  it('ends square, kerbed across the whole of it right up to the middle of the road', () => {
    const kerb = where(near(W), isSidewalk);
    const acrossEnd = kerb.filter((p) => p[0]! > centreX);
    expect(acrossEnd.some((p) => p[2]! > seamZ - 0.5)).toBe(true);
    expect(kerb.filter((p) => p[2]! > seamZ + 1e-6)).toEqual([]);
  });
});

describe('roadTileVertices — a motorway laid across two tiles draws one carriageway', () => {
  // Six lanes heading east: the near half on row 4, the far half on row 5,
  // the edge they share at z = 5 tiles.
  const six = composeProfile(presetProfileForTier(RoadTier.Highway), { ...NO_EDITS, lanes: 6 });
  const seamZ = 5 * TILE_METERS;
  const halfTile = (z: number, half: 'left' | 'right') => {
    const flow = storedFlow(RoadFlow.East, half);
    return roadTileVertices(
      4,
      z,
      RoadTier.Highway,
      E | W,
      flatHeightAt,
      undefined,
      corridorHalfProfile(worldOrderedProfile(six, flow), half),
      undefined,
      flow,
    );
  };
  const near = halfTile(4, 'left');
  const far = halfTile(5, 'right');
  const zs = (v: { positions: number[] }) =>
    (toTriples(v.positions) as number[][]).map((p) => p[2]!);
  const paintZs = (v: { positions: number[]; colors: number[] }, is: (c: number[]) => boolean) =>
    (toTriples(v.positions) as number[][])
      .filter((_, i) => is(toTriples(v.colors)[i] as number[]))
      .map((p) => p[2]!);

  it('runs both halves right up to the edge they share, with nothing between', () => {
    expect(Math.max(...zs(near))).toBeCloseTo(seamZ, 6);
    expect(Math.min(...zs(far))).toBeCloseTo(seamZ, 6);
  });

  it('is as wide across the two tiles as the road is', () => {
    expect(Math.max(...zs(far)) - Math.min(...zs(near))).toBeCloseTo(carriagewayWidth(six), 6);
  });

  it('paints no edge line along the shared edge', () => {
    const nearSeam = (z: number) => Math.abs(z - seamZ) < 0.5;
    for (const v of [near, far]) {
      expect(paintZs(v, isMarkingWhite).filter(nearSeam)).toEqual([]);
      expect(paintZs(v, isMarkingYellow).filter(nearSeam)).toEqual([]);
    }
  });

  it("keeps the yellow on the driver's left edge and the white on the right", () => {
    // Heading east the driver's left is north, the low z: the near half's outer edge.
    expect(paintZs(near, isMarkingYellow).length).toBeGreaterThan(0);
    expect(paintZs(far, isMarkingYellow)).toEqual([]);
    // The white edge line stands inside the right shoulder, out at the far edge.
    expect(Math.max(...paintZs(far, isMarkingWhite))).toBeGreaterThan(seamZ + 9);
  });
});

/**
 * The white paint a tile lays that is an axis-aligned rectangle — bars and
 * stop lines, not the arcs of an edge line — as boxes in metres from the
 * given centre.
 */
function whiteRects(
  v: { positions: number[]; colors: number[] },
  cx: number,
  cz: number,
): Array<{ x0: number; x1: number; z0: number; z1: number }> {
  const out: Array<{ x0: number; x1: number; z0: number; z1: number }> = [];
  for (let q = 0; q + 18 <= v.positions.length; q += 18) {
    if (!isMarkingWhite(v.colors.slice(q, q + 3))) continue;
    const xs: number[] = [];
    const zs: number[] = [];
    for (let k = 0; k < 6; k++) {
      xs.push(v.positions[q + k * 3]! - cx);
      zs.push(v.positions[q + k * 3 + 2]! - cz);
    }
    const x0 = Math.min(...xs);
    const x1 = Math.max(...xs);
    const z0 = Math.min(...zs);
    const z1 = Math.max(...zs);
    const tri = (a: number, b: number, c: number): number =>
      Math.abs((xs[b]! - xs[a]!) * (zs[c]! - zs[a]!) - (xs[c]! - xs[a]!) * (zs[b]! - zs[a]!)) / 2;
    const area = tri(0, 1, 2) + tri(3, 4, 5);
    if (Math.abs(area - (x1 - x0) * (z1 - z0)) > 1e-6) continue;
    out.push({ x0, x1, z0, z1 });
  }
  return out;
}

describe('roadTileVertices — a crossing is the crossing road’s footway carried over the arm', () => {
  type Box = { x0: number; x1: number; z0: number; z1: number };
  type Painted = Box & { thin: number; long: number };
  const centre = 5.5 * TILE_METERS;

  /** Every axis-aligned white rectangle a tile lays, as a box in tile-local metres. */
  const whiteBoxes = (v: { positions: number[]; colors: number[] }): Painted[] =>
    whiteRects(v, centre, centre).map((b) => ({
      ...b,
      thin: Math.min(b.x1 - b.x0, b.z1 - b.z0),
      long: Math.max(b.x1 - b.x0, b.z1 - b.z0),
    }));
  /** One of a crossing's two transverse lines: 0.3 m deep and long across the carriageway. */
  const isCrossingLine = (b: Painted): boolean => Math.abs(b.thin - 0.3) < 0.02 && b.long > 3;
  /** A stop line: 0.4 m deep and long across the lanes. */
  const isStopLine = (b: Painted): boolean => Math.abs(b.thin - 0.4) < 0.02 && b.long > 3;
  const overlap = (a: Box, b: Box): boolean =>
    a.x0 < b.x1 - 1e-6 && b.x0 < a.x1 - 1e-6 && a.z0 < b.z1 - 1e-6 && b.z0 < a.z1 - 1e-6;

  const half = (tier: RoadTier): number => carriagewayHalfWidthOf(presetProfileForTier(tier));
  const footway = (tier: RoadTier): number => kerbWidthOf(presetProfileForTier(tier));

  const junction = (
    tile: RoadTier,
    ns: RoadTier,
    ew: RoadTier,
    mask = N | E | S | W,
    control: JunctionControl = 'allWayStop',
  ) =>
    roadTileVertices(
      5,
      5,
      tile,
      mask,
      flatHeightAt,
      { n: ns, s: ns, e: ew, w: ew },
      undefined,
      undefined,
      undefined,
      control,
    );

  /** The lines of the crossing over an arm, lying across it. */
  const linesOf = (v: ReturnType<typeof junction>, arm: 'n' | 's' | 'e' | 'w'): Painted[] =>
    whiteBoxes(v).filter(
      (b) =>
        isCrossingLine(b) &&
        (arm === 'n' ? b.z1 < 0 : arm === 's' ? b.z0 > 0 : arm === 'e' ? b.x0 > 0 : b.x1 < 0) &&
        (arm === 'n' || arm === 's' ? b.x1 - b.x0 > b.z1 - b.z0 : b.z1 - b.z0 > b.x1 - b.x0),
    );
  /** How far from the junction's centre a box lies along an arm: its nearer and further edge. */
  const alongArm = (b: Box, arm: 'n' | 's' | 'e' | 'w'): [number, number] =>
    arm === 'n'
      ? [-b.z1, -b.z0]
      : arm === 's'
        ? [b.z0, b.z1]
        : arm === 'e'
          ? [b.x0, b.x1]
          : [-b.x1, -b.x0];
  /** Where a crossing's lines lie along its arm: the nearer edge of the first, the further of the last. */
  const crossingSpan = (
    v: ReturnType<typeof junction>,
    arm: 'n' | 's' | 'e' | 'w',
  ): { near: number; far: number } => {
    const edges = linesOf(v, arm).map((b) => alongArm(b, arm));
    return {
      near: Math.min(...edges.map(([n]) => n)),
      far: Math.max(...edges.map(([, f]) => f)),
    };
  };

  const cases: Array<[string, RoadTier, RoadTier, RoadTier]> = [
    ['four-lane x four-lane', RoadTier.FourLane, RoadTier.FourLane, RoadTier.FourLane],
    ['two-lane x four-lane', RoadTier.FourLane, RoadTier.TwoLane, RoadTier.FourLane],
    [
      'four-lane tile, two-lane street along x',
      RoadTier.TwoLane,
      RoadTier.FourLane,
      RoadTier.TwoLane,
    ],
    ['avenue x two-lane', RoadTier.Avenue, RoadTier.TwoLane, RoadTier.Avenue],
  ];

  for (const [name, tile, ns, ew] of cases) {
    describe(name, () => {
      const v = junction(tile, ns, ew);
      const boxes = whiteBoxes(v);
      const arm = { n: ns, s: ns, e: ew, w: ew };
      // Half of the road crossing each arm: the one running the other way.
      const crossHalf = { n: half(ew), s: half(ew), e: half(ns), w: half(ns) };
      const depth = (side: 'n' | 'e' | 's' | 'w') =>
        Math.max(footway(tile), 1.8) + 0 * crossHalf[side];

      const tangentOf = (side: 'n' | 'e' | 's' | 'w'): number =>
        crossHalf[side] +
        cornerReturnRadius(
          cornerRadiusOf(presetProfileForTier(tile)),
          TILE_METERS / 2 - half(arm[side]),
          TILE_METERS / 2 - crossHalf[side],
        );

      it('puts every crossing outside the box, two lines as far apart as the footway is deep', () => {
        for (const side of ['n', 'e', 's', 'w'] as const) {
          expect(linesOf(v, side).length, `${side} arm has two lines`).toBe(2);
          const { near, far } = crossingSpan(v, side);
          expect(near, `${side} crossing starts outside the box`).toBeGreaterThanOrEqual(
            crossHalf[side] - 1e-6,
          );
          expect(far - near).toBeCloseTo(depth(side), 6);
        }
      });

      it('paints the lines of a controlled crossing and no zebra bar along the traffic’s path', () => {
        const bars = boxes.filter((b) => Math.abs(b.thin - 0.45) < 0.02 && b.long < 4);
        expect(bars).toEqual([]);
        expect(boxes.filter(isCrossingLine)).toHaveLength(8);
      });

      it('starts every crossing where the kerb return ends, so both ends land on straight kerb', () => {
        for (const side of ['n', 'e', 's', 'w'] as const) {
          expect(crossingSpan(v, side).near, `${side} crossing`).toBeCloseTo(tangentOf(side), 6);
        }
      });

      it('runs each line kerb to kerb across the carriageway, clear road between', () => {
        for (const side of ['n', 'e', 's', 'w'] as const) {
          const lines = linesOf(v, side);
          for (const b of lines) {
            const [lo, hi] = side === 'n' || side === 's' ? [b.x0, b.x1] : [b.z0, b.z1];
            // The kerb is straight where the crossing is, so it ends on the
            // arm's own kerb line, a hand short of it only where it would
            // meet the crossing across the corner.
            expect(-lo - half(arm[side])).toBeLessThanOrEqual(1e-6);
            expect(hi - half(arm[side])).toBeLessThanOrEqual(1e-6);
            expect(-lo - half(arm[side])).toBeGreaterThan(-0.31);
            expect(hi - half(arm[side])).toBeGreaterThan(-0.31);
            expect(b.thin).toBeCloseTo(0.3, 6);
          }
          const [first, second] = lines.map((b) => alongArm(b, side)).sort(([a], [b]) => a - b) as [
            [number, number],
            [number, number],
          ];
          expect(second[0] - first[1], `${side} road between the lines`).toBeGreaterThan(0.5);
        }
      });

      it('lays no paint inside the box and no two crossings touch', () => {
        const inBox = boxes.filter(
          (b) =>
            b.x0 > -half(ew === RoadTier.None ? tile : ns) + 0.05 &&
            b.x1 < half(ns) - 0.05 &&
            b.z0 > -half(ew) + 0.05 &&
            b.z1 < half(ew) - 0.05,
        );
        expect(inBox).toEqual([]);
        const lines = boxes.filter(isCrossingLine);
        expect(lines.length).toBe(8);
        for (let i = 0; i < lines.length; i++) {
          for (let j = i + 1; j < lines.length; j++) {
            expect(overlap(lines[i]!, lines[j]!)).toBe(false);
          }
        }
      });

      it('stands each stop line at least 1.2 m before its crossing', () => {
        for (const b of boxes.filter(isStopLine)) {
          const vertical = b.x1 - b.x0 > b.z1 - b.z0;
          const side = vertical ? (b.z1 < 0 ? 'n' : 's') : b.x1 < 0 ? 'w' : 'e';
          const crossFar = tangentOf(side) + depth(side);
          const near = side === 'n' ? -b.z1 : side === 's' ? b.z0 : side === 'e' ? b.x0 : -b.x1;
          expect(near - crossFar).toBeCloseTo(1.2, 6);
        }
        expect(boxes.filter(isStopLine).length).toBeGreaterThan(0);
      });
    });
  }

  it('gives a one-way arm whose lanes arrive a stop line, and the arm they leave by none', () => {
    const oneWay = half(RoadTier.OneWay);
    const v = roadTileVertices(
      5,
      5,
      RoadTier.OneWay,
      N | E | S | W,
      flatHeightAt,
      { n: RoadTier.OneWay, s: RoadTier.OneWay, e: RoadTier.TwoLane, w: RoadTier.TwoLane },
      undefined,
      {
        n: oneWay,
        s: oneWay,
        e: half(RoadTier.TwoLane),
        w: half(RoadTier.TwoLane),
        // Drawn north to south: the north arm's lanes arrive, the south arm's leave.
        approaches: { n: { from: -oneWay, to: oneWay }, s: null, e: undefined, w: undefined },
      },
      undefined,
      'allWayStop',
    );
    const stops = whiteBoxes(v).filter(isStopLine);
    expect(stops.some((b) => b.z1 < 0 && b.x1 - b.x0 > b.z1 - b.z0)).toBe(true);
    expect(stops.some((b) => b.z0 > 0 && b.x1 - b.x0 > b.z1 - b.z0)).toBe(false);
  });

  it('starts a two-lane crossroads’ crossings at the tangent point of the kerb return, no nearer', () => {
    const v = junction(RoadTier.TwoLane, RoadTier.TwoLane, RoadTier.TwoLane);
    expect(crossingSpan(v, 'n').near).toBeCloseTo(
      half(RoadTier.TwoLane) + cornerRadiusOf(presetProfileForTier(RoadTier.TwoLane)),
      6,
    );
  });

  it('paints a T on its three arms only, each crossing off the road it crosses', () => {
    const v = junction(RoadTier.TwoLane, RoadTier.TwoLane, RoadTier.FourLane, N | E | W);
    expect(linesOf(v, 's')).toEqual([]);
    for (const side of ['n', 'e', 'w'] as const) {
      expect(linesOf(v, side).length, `${side} crossing`).toBe(2);
    }
    // The north arm's crossing lies outside the four-lane road across it.
    expect(crossingSpan(v, 'n').near).toBeGreaterThanOrEqual(half(RoadTier.FourLane) - 1e-6);
  });
});

describe('roadTileVertices — lines and arrows end at the stop line', () => {
  const approach = (reach: number) =>
    roadTileVertices(4, 4, RoadTier.TwoLane, N | S, flatHeightAt, undefined, undefined, {
      ...presetHalvesFor(RoadTier.TwoLane),
      reach: { n: 0, e: 0, s: reach, w: 0 },
    });
  /** The southmost z any centre line or lane line of the tile reaches, relative to its centre. */
  const laneLineEnd = (v: { positions: number[]; colors: number[] }): number => {
    let end = -Infinity;
    for (let i = 0; i < v.colors.length; i += 3) {
      const c = v.colors.slice(i, i + 3);
      const yellow = c[0]! > 0.85 && c[1]! > 0.6 && c[1]! < 0.85 && c[2]! < 0.35;
      if (yellow) end = Math.max(end, v.positions[i + 2]! - 4.5 * TILE_METERS);
    }
    return end;
  };

  it('stops the centre line short of a stop line standing on the tile', () => {
    const plain = laneLineEnd(approach(0));
    expect(plain).toBeCloseTo(TILE_METERS / 2, 6);
    expect(laneLineEnd(approach(1.6))).toBeCloseTo(TILE_METERS / 2 - 1.6, 6);
  });

  function presetHalvesFor(tier: RoadTier): NeighborHalves {
    const h = carriagewayHalfWidthOf(presetProfileForTier(tier));
    return { n: h, e: h, s: h, w: h };
  }
});

describe('roadTileVertices — a street crossing a divided road is one intersection', () => {
  // The two halves of a six-lane divided road run north-south; the street
  // crosses west to east. The west half's partner lies to its east.
  const street = RoadTier.TwoLane;
  const corridorHalf = RoadTier.Avenue;
  const centre = 5.5 * TILE_METERS;
  const flow = RoadFlow.South;
  const lanes = (): RoadProfile => ({
    class: 'divided',
    pieces: [
      { kind: 'sidewalk', width: 1.9 },
      { kind: 'travel', width: 3.6, flow: 'fwd' },
      { kind: 'travel', width: 3.6, flow: 'fwd' },
      { kind: 'travel', width: 3.6, flow: 'fwd' },
      { kind: 'median', width: 1.0 },
    ],
  });
  const mirrored = (p: RoadProfile): RoadProfile => ({ ...p, pieces: [...p.pieces].reverse() });
  const halfOfCorridor = carriagewayHalfWidthOf(lanes());
  const streetHalf = carriagewayHalfWidthOf(presetProfileForTier(street));

  const west = (partner: 'e' | null, w = streetHalf, partnerAcross = 0) =>
    roadTileVertices(
      5,
      5,
      corridorHalf,
      N | E | S | W,
      flatHeightAt,
      { n: corridorHalf, s: corridorHalf, e: corridorHalf, w: street },
      lanes(),
      {
        n: halfOfCorridor,
        s: halfOfCorridor,
        e: halfOfCorridor,
        w,
        partner,
        partnerAcross,
      },
      flow,
      'allWayStop',
    );
  const east = (partner: 'w' | null, e = streetHalf, partnerAcross = 0) =>
    roadTileVertices(
      6,
      5,
      corridorHalf,
      N | E | S | W,
      flatHeightAt,
      { n: corridorHalf, s: corridorHalf, e: street, w: corridorHalf },
      // The east half's median is on its west side, against the other half's.
      mirrored(lanes()),
      {
        n: halfOfCorridor,
        s: halfOfCorridor,
        e,
        w: halfOfCorridor,
        partner,
        partnerAcross,
      },
      flow,
      'allWayStop',
    );

  const boxes = (v: { positions: number[]; colors: number[] }, cx: number) =>
    whiteRects(v, cx, centre);
  const cxWest = 5.5 * TILE_METERS;
  const cxEast = 6.5 * TILE_METERS;

  it('paints no stop line or crossing across the gap between the halves', () => {
    const v = west('e');
    const bars = boxes(v, cxWest);
    // Across the partner arm (east) a stop line is thin along x and long along
    // z, and so is each line of a crossing. Neither is there: the only paint
    // east of the half's carriageway is the crossing over the arms north and
    // south, whose lines are long along x.
    const east = bars.filter((b) => b.x0 > 0);
    expect(east.filter((b) => b.x1 - b.x0 < 0.5 && b.z1 - b.z0 > 3)).toEqual([]);
    expect(
      bars.filter((b) => b.x1 > 0 && Math.abs(b.x1 - b.x0 - 0.3) < 0.02 && b.z1 - b.z0 > 3),
    ).toEqual([]);
    expect(east.length).toBeGreaterThan(0);
  });

  it('keeps the street’s own arm painted as any junction arm is', () => {
    const bars = boxes(west('e'), cxWest).filter((b) => b.x1 < 0);
    // A stop line and the two lines of the crossing, each long across the arm.
    expect(bars.some((b) => Math.abs(b.x1 - b.x0 - 0.4) < 0.02 && b.z1 - b.z0 > 3)).toBe(true);
    expect(bars.filter((b) => Math.abs(b.x1 - b.x0 - 0.3) < 0.02 && b.z1 - b.z0 > 3).length).toBe(
      2,
    );
  });

  it('paints the opening differently from a street that meets one half only', () => {
    expect(boxes(west('e'), cxWest).length).not.toBe(boxes(west(null), cxWest).length);
  });

  it('runs the crossing over the divided road unbroken from kerb to kerb', () => {
    const near = boxes(west('e'), cxWest).filter((b) => b.z1 < 0 && b.z0 > -TILE_METERS);
    const far = boxes(east('w'), cxEast)
      .filter((b) => b.z1 < 0 && b.z0 > -TILE_METERS)
      .map((b) => ({ ...b, x0: b.x0 + TILE_METERS, x1: b.x1 + TILE_METERS }));
    const lines = [...near, ...far].filter(
      (b) => Math.abs(b.z1 - b.z0 - 0.3) < 0.02 && b.x1 - b.x0 > 3,
    );
    // Two lines, each laid in a piece by either half.
    expect(lines.length).toBe(4);
    const levels = [...new Set(lines.map((b) => b.z0.toFixed(4)))];
    expect(levels.length).toBe(2);
    for (const level of levels) {
      const sorted = lines.filter((b) => b.z0.toFixed(4) === level).sort((a, b) => a.x0 - b.x0);
      expect(sorted.length).toBe(2);
      // The halves' pieces meet with no break and no overlap.
      expect(sorted[1]!.x0 - sorted[0]!.x1).toBeCloseTo(0, 6);
      // And the line spans both halves: from the west kerb to the east kerb.
      expect(sorted[0]!.x0).toBeLessThan(-halfOfCorridor + 1.5);
      expect(sorted[1]!.x1).toBeGreaterThan(TILE_METERS + halfOfCorridor - 1.5);
    }
  });

  describe('with a narrow street on one side and a wide one on the other', () => {
    const narrow = streetHalf;
    const wide = narrow + 2;
    const depth = Math.max(kerbWidthOf(lanes()), 1.8);
    const w = () => west('e', narrow, wide);
    const e = () => east('w', wide, narrow);
    const northBars = (v: Parameters<typeof boxes>[0], cx: number) =>
      boxes(v, cx).filter(
        (b) =>
          b.z1 < 0 && b.z0 > -TILE_METERS && Math.abs(b.z1 - b.z0 - 0.3) < 0.02 && b.x1 - b.x0 > 3,
      );

    it('puts the crossing over both halves on one line, past the tangent of the furthest kerb return', () => {
      const tangent = Math.max(
        ...[narrow, wide].map(
          (h) =>
            h +
            cornerReturnRadius(
              cornerRadiusOf(lanes()),
              TILE_METERS / 2 - halfOfCorridor,
              TILE_METERS / 2 - h,
            ),
        ),
      );
      for (const v of [northBars(w(), cxWest), northBars(e(), cxEast)]) {
        expect(v.length).toBe(2);
        expect(Math.max(...v.map((b) => -b.z0))).toBeCloseTo(tangent + depth, 6);
        expect(Math.min(...v.map((b) => -b.z1))).toBeCloseTo(tangent, 6);
      }
    });

    it('meets the two halves’ lines at the middle of the gap between them', () => {
      const near = northBars(w(), cxWest);
      const far = northBars(e(), cxEast).map((b) => ({
        ...b,
        x0: b.x0 + TILE_METERS,
        x1: b.x1 + TILE_METERS,
      }));
      for (const line of near) {
        const mate = far.find((b) => Math.abs(b.z0 - line.z0) < 1e-6)!;
        expect(mate.x0).toBeCloseTo(line.x1, 6);
      }
    });

    it('lays no kerb in the opening of either half, however the streets differ', () => {
      expect(kerbedInTheOpening(w(), cxWest, 1)).toBe(0);
      expect(kerbedInTheOpening(e(), cxEast, -1)).toBe(0);
    });
  });

  // Footway-grey geometry on the median side of a half's carriageway.
  const kerbedInTheOpening = (
    v: { positions: number[]; colors: number[] },
    cx: number,
    mirror: 1 | -1,
  ): number => {
    let n = 0;
    for (let i = 0; i < v.colors.length; i += 3) {
      const c = v.colors.slice(i, i + 3);
      const x = (v.positions[i]! - cx) * mirror;
      if (c[0]! > 0.72 && c[0]! < 0.9 && c[1]! > 0.72 && c[1]! < 0.9 && x > halfOfCorridor + 0.3) {
        n++;
      }
    }
    return n;
  };

  it('opens the median with no kerbed corner round it, which is behind the crossing', () => {
    expect(kerbedInTheOpening(west('e'), cxWest, 1)).toBe(0);
    expect(kerbedInTheOpening(east('w'), cxEast, -1)).toBe(0);
  });

  describe('the median island before the opening', () => {
    // The tile before the crossing on each half, with the junction ahead to
    // the south. The west half's median is on its east side and the east
    // half's on its west, so the west half draws the island both share.
    const medianAhead = { n: 0.5, e: 0.5, s: 0.5, w: 0.5 };
    const approachTile = (x: number, flip: boolean, partnerIsland = ownIsland) => {
      const profile = flip ? mirrored(lanes()) : lanes();
      return roadTileVertices(
        x,
        4,
        corridorHalf,
        N | S,
        flatHeightAt,
        { n: corridorHalf, s: corridorHalf, e: RoadTier.None, w: RoadTier.None },
        profile,
        {
          n: halfOfCorridor,
          s: halfOfCorridor,
          e: halfOfCorridor,
          w: halfOfCorridor,
          medians: medianAhead,
          junctions: { n: false, e: false, s: true, w: false },
          partnerIslandHalf: partnerIsland,
        },
        flow,
      );
    };
    // From the inner edge of the running lanes to the tile edge: the section
    // is a footway, three 3.6 m lanes and a 1 m share of the median.
    const ownIsland = TILE_METERS / 2 - ((1.9 + 3 * 3.6 + 1.0) / 2 - 1.0);
    const isYellow = (t: readonly number[]): boolean =>
      t[0]! > 0.85 && t[1]! > 0.7 && t[1]! < 0.85 && t[2]! < 0.3;
    const isIslandGrass = (t: readonly number[]): boolean =>
      Math.abs(t[0]! - MEDIAN_GRASS_COLOR[0]) < 0.01 &&
      Math.abs(t[1]! - MEDIAN_GRASS_COLOR[1]) < 0.01;

    it('is one island drawn by the half on its low side, yellow at its nose', () => {
      const west = approachTile(5, false);
      expect(countWhere(west.colors, isIslandGrass)).toBeGreaterThan(0);
      expect(countWhere(west.colors, isYellow)).toBeGreaterThan(0);
      const east = approachTile(6, true);
      expect(countWhere(east.colors, isIslandGrass)).toBe(0);
    });

    it('kerbs neither half’s edge of it with a footway', () => {
      expect(kerbedInTheOpening(approachTile(5, false), 5.5 * TILE_METERS, 1)).toBe(0);
      expect(kerbedInTheOpening(approachTile(6, true), 6.5 * TILE_METERS, -1)).toBe(0);
    });

    it('reaches across the gap to the other half’s lanes, which a turn bay holds further back', () => {
      const reach = (partnerIsland: number): number => {
        const v = approachTile(5, false, partnerIsland);
        let farthest = -Infinity;
        for (let i = 0; i < v.colors.length; i += 3) {
          if (!isIslandGrass(v.colors.slice(i, i + 3))) continue;
          farthest = Math.max(farthest, v.positions[i]! - 5.5 * TILE_METERS);
        }
        return farthest;
      };
      expect(reach(ownIsland - 1.8)).toBeCloseTo(reach(ownIsland) - 1.8, 5);
    });
  });
});

describe('roadTileVertices — a corridor half arriving at a junction', () => {
  // One carriageway of a six-lane divided road: three lanes all running the
  // same way, finished on the inside by its share of the median. Its lanes are
  // 'back', which is what a half on the low side of the split carries: drawn
  // south, they run north, and they arrive at a junction to the north.
  const half = (): RoadProfile => ({
    class: 'divided',
    pieces: [
      { kind: 'sidewalk', width: 1.9 },
      { kind: 'travel', width: 3.6, flow: 'back' },
      { kind: 'travel', width: 3.6, flow: 'back' },
      { kind: 'travel', width: 3.6, flow: 'back' },
      { kind: 'median', width: 1.0 },
    ],
  });

  const tile = (approach?: {
    toward: RoadFlow;
    distance: number;
    pocket: boolean;
  }): { positions: number[]; colors: number[] } =>
    roadTileVertices(
      4,
      4,
      RoadTier.Avenue,
      N | S,
      flatHeightAt,
      undefined,
      half(),
      undefined,
      RoadFlow.South,
      undefined,
      approach && { ...approach, allowed: DEFAULT_ALLOWED, openness: 1, laneAllowed: 0 },
    );

  it('paints a lane-use arrow in every lane of it', () => {
    // Three lanes going the same way have something to tell apart, so the
    // approach is marked. A corridor half is a road in its own right and gets
    // what any three-lane approach gets.
    const arrived = tile({ toward: RoadFlow.North, distance: 0, pocket: false });
    expect(countWhere(arrived.colors, isMarkingWhite)).toBeGreaterThan(
      countWhere(tile(undefined).colors, isMarkingWhite),
    );
  });

  it('paints them on the tile at the stop line and nowhere further back', () => {
    const atLine = tile({ toward: RoadFlow.North, distance: 0, pocket: false });
    const backOne = tile({ toward: RoadFlow.North, distance: 1, pocket: false });
    expect(countWhere(atLine.colors, isMarkingWhite)).toBeGreaterThan(
      countWhere(backOne.colors, isMarkingWhite),
    );
  });

  it('paints none facing a junction its lanes are driving away from', () => {
    // Drawn south, the junction to the south is behind these lanes: they
    // leave it, and the other half's lanes are the ones arriving there.
    const leaving = tile({ toward: RoadFlow.South, distance: 0, pocket: false });
    expect(countWhere(leaving.colors, isMarkingWhite)).toBe(
      countWhere(tile(undefined).colors, isMarkingWhite),
    );
  });
});

describe('roadTileVertices — a corridor half that has earned a turn bay', () => {
  const half = (): RoadProfile => ({
    class: 'divided',
    pieces: [
      { kind: 'sidewalk', width: 1.9 },
      { kind: 'travel', width: 3.6, flow: 'back' },
      { kind: 'travel', width: 3.6, flow: 'back' },
      { kind: 'travel', width: 3.6, flow: 'back' },
      { kind: 'median', width: 1.0 },
    ],
  });
  const tile = (pocket: boolean): { positions: number[]; colors: number[] } =>
    roadTileVertices(
      4,
      4,
      RoadTier.Avenue,
      N | S,
      flatHeightAt,
      undefined,
      half(),
      undefined,
      RoadFlow.South,
      undefined,
      {
        toward: RoadFlow.North,
        distance: 0,
        pocket,
        allowed: DEFAULT_ALLOWED,
        openness: 1,
        laneAllowed: 0,
      },
    );

  it('still tells its lanes apart once the bay has opened', () => {
    // The bay is the whole reason the arm is worth marking: it is the lane the
    // left turn waits in, and a driver has to be told which one it is.
    expect(countWhere(tile(true).colors, isMarkingWhite)).toBeGreaterThan(0);
    expect(countWhere(tile(true).colors, isMarkingWhite)).toBeGreaterThanOrEqual(
      countWhere(tile(false).colors, isMarkingWhite),
    );
  });
});

describe('RoadMeshRenderer — a T onto a corridor nothing divides', () => {
  // Six lanes with no median, two tiles wide, running south; a street joins
  // the east half from the east at row JZ. Both halves are one junction.
  const lane = (flow: 'fwd' | 'back') => ({ kind: 'travel' as const, width: 3.6, flow });
  const undivided: RoadProfile = {
    class: 'arterial',
    pieces: [
      { kind: 'sidewalk', width: 1.9 },
      lane('back'),
      lane('back'),
      lane('back'),
      lane('fwd'),
      lane('fwd'),
      lane('fwd'),
      { kind: 'sidewalk', width: 1.9 },
    ],
  };
  const ID = 41;
  const LEFT = 10;
  const RIGHT = 11;
  const JZ = 6;
  const COLS = 48;

  /** The paint on a 12 m window about the edge the halves share, just before the junction row. */
  const paint = (
    streets: { east: boolean; west: boolean } = { east: true, west: false },
    control: 'signal' | 'allWayStop' | 'stop' | 'yield' = 'signal',
  ): string[][] => {
    const renderer = new RoadMeshRenderer(new THREE.Scene(), flatHeightAt, (id) =>
      id === ID ? undivided : null,
    );
    const deltas: RoadTileDelta[] = [];
    for (const [x, half] of [
      [LEFT, 'left'],
      [RIGHT, 'right'],
    ] as const) {
      for (let z = 0; z <= 12; z++) {
        const mask = (z === 0 ? 0 : N) | (z === 12 ? 0 : S);
        const joins =
          z !== JZ ? 0 : x === LEFT ? E | (streets.west ? W : 0) : W | (streets.east ? E : 0);
        deltas.push({
          x,
          z,
          tier: RoadTier.Avenue,
          mask: mask | joins,
          elevation: 0,
          profile: ID,
          flow: storedFlow(RoadFlow.South, half),
        });
      }
    }
    if (streets.east) {
      for (let x = RIGHT + 1; x <= RIGHT + 8; x++) {
        deltas.push(makeDelta(x, JZ, RoadTier.TwoLane, W | (x === RIGHT + 8 ? 0 : E)));
      }
    }
    if (streets.west) {
      for (let x = LEFT - 8; x < LEFT; x++) {
        deltas.push(makeDelta(x, JZ, RoadTier.TwoLane, E | (x === LEFT - 8 ? 0 : W)));
      }
    }
    renderer.apply(deltas);
    renderer.setJunctionControls([
      { x: LEFT, z: JZ, control },
      { x: RIGHT, z: JZ, control },
    ]);
    const x0 = RIGHT * TILE_METERS - 6;
    const z0 = JZ * TILE_METERS - 4;
    const cells = renderer.surfaceGridAt(x0, z0, x0 + 12, z0 + 12, COLS);
    return Array.from({ length: COLS }, (_, r) =>
      cells.slice(r * COLS, r * COLS + COLS).map((c) => c ?? ''),
    );
  };

  /** The runs of white paint along a row, as [first cell, length]. */
  const runs = (row: string[]): Array<[number, number]> => {
    const out: Array<[number, number]> = [];
    let start = -1;
    for (let c = 0; c <= row.length; c++) {
      const white = c < row.length && row[c]!.startsWith('0.95');
      if (white && start < 0) start = c;
      if (!white && start >= 0) {
        out.push([start, c - start]);
        start = -1;
      }
    }
    return out;
  };
  const seam = COLS / 2;

  const carriesOver = ([s, len]: [number, number]): boolean =>
    len >= 16 && s < seam && s + len > seam;
  const endsAtSeam = ([s, len]: [number, number]): boolean =>
    len >= 16 && s < seam && Math.abs(s + len - seam) <= 1;

  /** The consecutive rows holding a long white run over the shared edge, one group per line laid across it. */
  const linesOverTheSeam = (cells: string[][]): number => {
    const rows = cells.map(runs).map((r) => r.some(carriesOver));
    return rows.filter((over, i) => over && !rows[i - 1]).length;
  };

  const layouts: Array<[string, { east: boolean; west: boolean }]> = [
    ['a T from the east', { east: true, west: false }],
    ['a T from the west', { east: false, west: true }],
    ['a crossroads through both halves', { east: true, west: true }],
  ];

  for (const [name, streets] of layouts) {
    for (const control of ['signal', 'allWayStop'] as const) {
      describe(`${name} under ${control}`, () => {
        it('stops the stop line at the edge the halves share', () => {
          const cells = paint(streets, control);
          const stops = cells.filter((row) => runs(row).some(endsAtSeam));
          expect(stops.length).toBeGreaterThan(0);
          for (const row of stops) {
            // The line covers the arriving lanes only: nothing of it past the edge.
            expect(row.slice(seam + 1).some((c) => c.startsWith('0.95'))).toBe(false);
          }
        });

        it('lays the crossing as two lines, each one run over both halves', () => {
          const cells = paint(streets, control);
          expect(linesOverTheSeam(cells)).toBe(2);
          for (const row of cells.map(runs)) {
            for (const run of row.filter(carriesOver)) {
              // Kerb to kerb: it starts in the left half and ends in the right.
              expect(run[0]).toBeLessThan(seam - 4);
              expect(run[0] + run[1]).toBeGreaterThan(seam + 4);
            }
          }
        });
      });
    }
  }

  it('paints nothing over the corridor where a minor road only stops, as the road through is not held', () => {
    expect(linesOverTheSeam(paint({ east: true, west: false }, 'stop'))).toBe(0);
    expect(linesOverTheSeam(paint({ east: true, west: false }, 'yield'))).toBe(0);
  });
});

describe('RoadMeshRenderer.paintBandsAt', () => {
  /** A straight north-south run, long enough that its middle tile is a plain one. */
  const runOf = (tier: RoadTier, length = 5): RoadMeshRenderer => {
    const renderer = new RoadMeshRenderer(new THREE.Scene(), flatHeightAt);
    renderer.apply(
      Array.from({ length }, (_, i) =>
        makeDelta(0, i, tier, (i === 0 ? 0 : N) | (i === length - 1 ? 0 : S)),
      ),
    );
    return renderer;
  };

  const acrossBands = (renderer: RoadMeshRenderer, x: number, z: number) =>
    renderer
      .paintBandsAt(x, z)
      .filter((b) => b.axis === 'x')
      .sort((a, b) => a.from - b.from);

  it('measures the carriageway of a road with no markings at its true width', () => {
    // An Alley is one 3.75 m lane and paints nothing, so its asphalt is the
    // only band there is — and it is emitted as a lattice, not one rectangle.
    const bands = acrossBands(runOf(RoadTier.Alley), 0, 2);
    expect(bands).toHaveLength(1);
    expect(bands[0]!.to - bands[0]!.from).toBeCloseTo(3.75, 2);
    expect((bands[0]!.from + bands[0]!.to) / 2).toBeCloseTo(TILE_METERS / 2, 2);
  });

  it('reports a bike lane as its own band, separate from the edge line beside it', () => {
    const bands = acrossBands(runOf(RoadTier.BikeLane), 0, 2);
    const green = bands.filter((b) => b.color === '0.13,0.42,0.22');
    expect(green).toHaveLength(2);
    for (const band of green) {
      expect(band.to - band.from).toBeCloseTo(BIKE_PAINT_MAX_WIDTH_M, 2);
    }
    // Symmetric about the tile centre: the two lanes are the same road.
    const centres = green.map((b) => (b.from + b.to) / 2 - TILE_METERS / 2);
    expect(centres[0]! + centres[1]!).toBeCloseTo(0, 2);
  });

  it('does not read a periodic stencil as part of the band it lies on', () => {
    // The bicycle stencil is the same white as the edge line and overlaps it,
    // so a measurement that merged whatever touched would report a wider edge
    // line on exactly the tiles that carry a glyph.
    const renderer = runOf(RoadTier.BikeLane, 9);
    const glyphTile = [1, 2, 3, 4, 5, 6, 7].find((z) => isLaneGlyphTile(z));
    const plainTile = [1, 2, 3, 4, 5, 6, 7].find((z) => !isLaneGlyphTile(z));
    expect(glyphTile).toBeDefined();
    expect(plainTile).toBeDefined();
    expect(signature(acrossBands(renderer, 0, glyphTile!))).toEqual(
      signature(acrossBands(renderer, 0, plainTile!)),
    );
  });

  it('reports the same section for every plain tile of a straight run', () => {
    const marked: [string, RoadTier][] = [
      ['TwoLane', RoadTier.TwoLane],
      ['Avenue', RoadTier.Avenue],
      ['Highway', RoadTier.Highway],
      ['Alley', RoadTier.Alley],
      ['OneWay', RoadTier.OneWay],
      ['FourLane', RoadTier.FourLane],
      ['BusLane', RoadTier.BusLane],
      ['BikeLane', RoadTier.BikeLane],
      ['Tram', RoadTier.Tram],
    ];
    for (const [name, tier] of marked) {
      const renderer = runOf(tier, 9);
      const sections = [2, 3, 4, 5, 6].map((z) => signature(acrossBands(renderer, 0, z)));
      expect(new Set(sections).size, `${name} varies along a straight run`).toBe(1);
    }
  });

  it('has nothing to say about a tile with no road on it', () => {
    expect(runOf(RoadTier.TwoLane).paintBandsAt(0, 40)).toEqual([]);
  });

  /** Bands as one comparable string, the way the shot harness compares two tiles. */
  function signature(bands: { color: string; from: number; to: number }[]): string {
    return bands.map((b) => `${b.color}@${b.from.toFixed(3)}..${b.to.toFixed(3)}`).join('|');
  }
});

describe('roadTileVertices — the kerb return is a design radius, not leftover tile', () => {
  /**
   * Every asphalt vertex the corner fill lays, as an offset from the tile
   * centre. Restricted to the armpit — the square beyond BOTH carriageways —
   * where the corner fill is the only thing that emits any: an arm's plate
   * never reaches past its own kerb on the across axis.
   */
  const cornerAsphalt = (tier: RoadTier, coreHalf: number): [number, number][] => {
    const { positions, colors } = roadTileVertices(0, 0, tier, 15, flatHeightAt);
    const pos = toTriples(positions);
    const col = toTriples(colors);
    const centre = TILE_METERS / 2;
    const out: [number, number][] = [];
    for (let i = 0; i < col.length; i++) {
      if (isPaint(col[i] as number[]) || isSidewalk(col[i] as number[])) continue;
      if (isKerbFace(col[i] as number[])) continue;
      const p = pos[i] as number[];
      const dx = Math.abs((p[0] as number) - centre);
      const dz = Math.abs((p[2] as number) - centre);
      if (dx < coreHalf - 1e-6 || dz < coreHalf - 1e-6) continue;
      out.push([dx, dz]);
    }
    return out;
  };

  it('turns each class through its own radius, capped by the corner there is to turn in', () => {
    // The figures, and the cap. An avenue asks for 9 m and gets the 1.90 m its
    // own carriageway leaves — a limit ON the figure, not the figure itself,
    // which is the distinction the old `armDepth` radius could not make.
    expect(kerbReturnFor(presetProfileForTier(RoadTier.Alley), 8.125)).toBeCloseTo(3.0, 6);
    expect(kerbReturnFor(presetProfileForTier(RoadTier.TwoLane), 6.25)).toBeCloseTo(4.5, 6);
    expect(kerbReturnFor(presetProfileForTier(RoadTier.Avenue), 1.9)).toBeCloseTo(1.9, 6);
    // And the ordering that was inverted: an alley turns tighter than a
    // two-lane street, which turns tighter than an arterial.
    expect(kerbReturnRadiusOf(presetProfileForTier(RoadTier.Alley))).toBeLessThan(
      kerbReturnRadiusOf(presetProfileForTier(RoadTier.TwoLane)),
    );
    expect(kerbReturnRadiusOf(presetProfileForTier(RoadTier.TwoLane))).toBeLessThan(
      kerbReturnRadiusOf(presetProfileForTier(RoadTier.Avenue)),
    );
  });

  it('lays the arc TANGENT to both kerb lines, centred a radius in from each', () => {
    const named = (t: RoadTier): string =>
      Object.entries(RoadTier).find(([, v]) => v === t)?.[0] ?? String(t);
    // The property that says the geometry is a kerb return at all: every point
    // of the corner's asphalt lies outside a circle of the radius, centred
    // exactly that far in from both kerbs — and the arc itself reaches it.
    //
    // The old geometry centred the arc on the TILE CORNER instead, which is
    // the same point only when the radius fills the corner. Under a real
    // radius it puts the curve in the wrong place, and this fails.
    for (const tier of [RoadTier.Alley, RoadTier.TwoLane, RoadTier.Avenue, RoadTier.FourLane]) {
      const coreHalf = carriagewayHalfWidthMeters(tier);
      const armDepth = TILE_METERS / 2 - coreHalf;
      const r = Math.min(cornerRadiusOf(presetProfileForTier(tier)), armDepth);
      const cx = coreHalf + r;
      const points = cornerAsphalt(tier, coreHalf);
      expect(points.length, `${named(tier)} lays no corner asphalt`).toBeGreaterThan(0);
      let onTheArc = 0;
      for (const [dx, dz] of points) {
        const d = Math.hypot(dx - cx, dz - cx);
        expect(d, `${named(tier)} asphalt at (${dx},${dz}) cuts inside the return`).toBeGreaterThan(
          r - 1e-6,
        );
        if (Math.abs(d - r) < 1e-6) onTheArc++;
      }
      expect(onTheArc, `${named(tier)} never reaches its own arc`).toBeGreaterThan(0);
    }
  });

  describe('an alley that meets alleys, as the map draws it', () => {
    const alleys = { n: RoadTier.Alley, e: RoadTier.Alley, s: RoadTier.Alley, w: RoadTier.Alley };
    const coreHalf = carriagewayHalfWidthMeters(RoadTier.Alley);
    const centre = TILE_METERS / 2;

    /** Asphalt offsets from the tile centre, in the armpit past both carriageways of a quadrant. */
    const armpit = (mask: number): [number, number][] => {
      const { positions, colors } = roadTileVertices(
        0,
        0,
        RoadTier.Alley,
        mask,
        flatHeightAt,
        alleys,
      );
      const pos = toTriples(positions);
      const col = toTriples(colors);
      const out: [number, number][] = [];
      for (let i = 0; i < col.length; i++) {
        const p = pos[i] as number[];
        const dx = (p[0] as number) - centre;
        const dz = (p[2] as number) - centre;
        if (Math.abs(dx) < coreHalf + 1e-6 || Math.abs(dz) < coreHalf + 1e-6) continue;
        out.push([dx, dz]);
      }
      return out;
    };

    it('turns each inside corner of a crossing on the alley radius', () => {
      const r = cornerRadiusOf(presetProfileForTier(RoadTier.Alley));
      expect(r).toBeCloseTo(6.1, 6);
      const points = armpit(15).filter(([dx, dz]) => dx > 0 && dz > 0);
      expect(points.length).toBeGreaterThan(0);
      const c = coreHalf + r;
      let onTheArc = 0;
      for (const [dx, dz] of points) {
        const d = Math.hypot(dx - c, dz - c);
        expect(d).toBeGreaterThan(r - 1e-6);
        if (Math.abs(d - r) < 1e-6) onTheArc++;
      }
      expect(onTheArc).toBeGreaterThan(0);
    });

    it('turns both inside corners of a T, and keeps the closed side straight', () => {
      const points = armpit(N | E | S);
      const r = cornerRadiusOf(presetProfileForTier(RoadTier.Alley));
      const c = coreHalf + r;
      for (const sz of [1, -1]) {
        const corner = points.filter(([dx, dz]) => dx > 0 && Math.sign(dz) === sz);
        expect(corner.length).toBeGreaterThan(0);
        for (const [dx, dz] of corner) {
          expect(Math.hypot(dx - c, Math.abs(dz) - c)).toBeGreaterThan(r - 1e-6);
        }
      }
      expect(points.filter(([dx]) => dx < 0)).toEqual([]);
    });

    it('bends a turn tile on a quarter annulus about its tile corner, inside the tile', () => {
      const { positions, colors } = roadTileVertices(
        0,
        0,
        RoadTier.Alley,
        N | E,
        flatHeightAt,
        alleys,
      );
      const pos = toTriples(positions);
      const col = toTriples(colors);
      expect(pos.length).toBeGreaterThan(0);
      const rIn = TILE_METERS / 2 - coreHalf;
      for (let i = 0; i < pos.length; i++) {
        const p = pos[i] as number[];
        expect(p[0] as number).toBeGreaterThanOrEqual(-1e-6);
        expect(p[0] as number).toBeLessThanOrEqual(TILE_METERS + 1e-6);
        expect(p[2] as number).toBeGreaterThanOrEqual(-1e-6);
        expect(p[2] as number).toBeLessThanOrEqual(TILE_METERS + 1e-6);
        expect(isPaint(col[i] as number[])).toBe(false);
        // No asphalt closer to the pivot (the tile's north-east corner) than the inner edge.
        expect(Math.hypot((p[0] as number) - TILE_METERS, p[2] as number)).toBeGreaterThanOrEqual(
          rIn - 1e-4,
        );
      }
    });
  });

  it('turns the corner the ARMS make, not the junction’s own square', () => {
    // A two-lane street meeting a four-lane road is kerbed well inside the
    // bigger road's throat, so the corner a driver turns is out at the side
    // street's kerb, not at the junction's own half-width. Anchoring on the
    // junction's square — which is what this did — cut an arc out of the
    // footway at the tile's outside corner, where nobody drives, and left the
    // two kerbs meeting at a right angle where they actually meet.
    const coreHalf = carriagewayHalfWidthMeters(RoadTier.FourLane);
    const armHalf = carriagewayHalfWidthMeters(RoadTier.TwoLane);
    expect(armHalf).toBeLessThan(coreHalf); // the two corners really are different
    const { positions, colors } = roadTileVertices(0, 0, RoadTier.FourLane, 15, flatHeightAt, {
      n: RoadTier.TwoLane,
      e: RoadTier.FourLane,
      s: RoadTier.TwoLane,
      w: RoadTier.FourLane,
    });
    const pos = toTriples(positions);
    const col = toTriples(colors);
    const centre = TILE_METERS / 2;
    // Footway in an arm strip: past the four-lane's kerb on the along axis,
    // which the junction's own core never reaches.
    const inTheCorner: [number, number][] = [];
    for (let i = 0; i < col.length; i++) {
      if (!isSidewalk(col[i] as number[])) continue;
      const p = pos[i] as number[];
      const dx = Math.abs((p[0] as number) - centre);
      const dz = Math.abs((p[2] as number) - centre);
      if (dz < coreHalf - 1e-6) continue;
      inTheCorner.push([dx, dz]);
    }
    expect(inTheCorner.length).toBeGreaterThan(0);
    // It comes in as far as the side street's kerb and stops there: that is
    // the line the return is tangent to. It used to stop at `coreHalf`.
    const reach = Math.min(...inTheCorner.map(([dx]) => dx));
    expect(reach).toBeCloseTo(armHalf, 6);
    // And never crosses it — footway in the middle of the arm's carriageway
    // would be pavement laid across the road somebody is driving in on.
    expect(inTheCorner.every(([dx]) => dx > armHalf - 1e-6)).toBe(true);
    // The tangent point sits where the arc leaves that kerb line. The four-lane
    // has only its own 2.5 m of tile to turn in, so the arc runs the whole
    // depth and the tangent lands on the tile edge.
    const r = kerbReturnFor(presetProfileForTier(RoadTier.FourLane), TILE_METERS / 2 - coreHalf);
    const atTheKerb = inTheCorner.filter(([dx]) => Math.abs(dx - armHalf) < 1e-6);
    expect(Math.max(...atTheKerb.map(([, dz]) => dz))).toBeCloseTo(coreHalf + r, 6);
  });

  it('keeps the footway flush with the straight road it runs into', () => {
    // The straight kerb beyond the arc is what makes this true: without it the
    // footway would stop where the curve does and leave a notch against the
    // next tile.
    const coreHalf = carriagewayHalfWidthMeters(RoadTier.TwoLane);
    const { positions, colors } = roadTileVertices(0, 0, RoadTier.TwoLane, 15, flatHeightAt);
    const pos = toTriples(positions);
    const col = toTriples(colors);
    const centre = TILE_METERS / 2;
    const atEdge: number[] = [];
    for (let i = 0; i < col.length; i++) {
      if (!isSidewalk(col[i] as number[])) continue;
      const p = pos[i] as number[];
      const dx = Math.abs((p[0] as number) - centre);
      const dz = Math.abs((p[2] as number) - centre);
      if (Math.abs(dz - TILE_METERS / 2) < 1e-6 && dx > coreHalf - 1e-6) atEdge.push(dx);
    }
    expect(atEdge.length).toBeGreaterThan(0);
    expect(Math.min(...atEdge)).toBeCloseTo(coreHalf, 6);
    expect(Math.max(...atEdge)).toBeCloseTo(coreHalf + SIDEWALK_WIDTH_M, 6);
  });
});

describe('RoadMeshRenderer.paintBandsAt — a band that eases is not a band that jumps', () => {
  /**
   * A run of `tier` whose last tile approaches a junction, so the tile before
   * it carries the flare a turn pocket opens. Returns that flaring tile's
   * bands, measured across the road.
   */
  const acrossBands = (renderer: RoadMeshRenderer, x: number, z: number) =>
    renderer
      .paintBandsAt(x, z)
      .filter((b) => b.axis === 'x')
      .sort((a, b) => a.from - b.from);

  it('reports a straight band at the same place at both ends of the tile', () => {
    const renderer = new RoadMeshRenderer(new THREE.Scene(), flatHeightAt);
    renderer.apply(
      Array.from({ length: 5 }, (_, i) =>
        makeDelta(0, i, RoadTier.TwoLane, (i === 0 ? 0 : N) | (i === 4 ? 0 : S)),
      ),
    );
    for (const band of acrossBands(renderer, 0, 2)) {
      expect(band.near.from, `${band.color} near/far disagree on a straight run`).toBeCloseTo(
        band.far.from,
        6,
      );
      expect(band.near.to).toBeCloseTo(band.far.to, 6);
    }
  });

  it('carries enough to tell a diagonal from a step, which a single span cannot', () => {
    // The failure this exists to prevent: a band easing across the tile has a
    // bounding span wider than the band itself, and reading that span as "the
    // band is here" makes a smooth taper look like paint that jumped. Three
    // findings were raised and retracted on exactly that misreading before the
    // ends were reported at all.
    const renderer = new RoadMeshRenderer(new THREE.Scene(), flatHeightAt);
    // A two-lane run meeting a wider road: the narrow tile bends its kerb out
    // to meet its neighbour over the tile, which is a diagonal by construction.
    renderer.apply([
      makeDelta(0, 0, RoadTier.TwoLane, S),
      makeDelta(0, 1, RoadTier.TwoLane, N | S),
      makeDelta(0, 2, RoadTier.TwoLane, N | S),
    ]);
    const straight = acrossBands(renderer, 0, 1);
    expect(straight.length).toBeGreaterThan(0);
    // Every band reports both ends, and they are real numbers inside the tile.
    for (const band of straight) {
      for (const end of [band.near, band.far]) {
        expect(Number.isFinite(end.from)).toBe(true);
        expect(Number.isFinite(end.to)).toBe(true);
        expect(end.from).toBeGreaterThanOrEqual(band.from - 1e-6);
        expect(end.to).toBeLessThanOrEqual(band.to + 1e-6);
      }
    }
  });
});

describe('roadTileVertices — a road bends into a width change whatever it is made of', () => {
  /** The carriageway's half-width at each end of a tile, off its own geometry. */
  const halfAtEnds = (
    tier: RoadTier,
    x: number,
    z: number,
    neighborHalves: Partial<NeighborHalves>,
    neighbors: Partial<NeighborTiers>,
  ): { near: number; far: number } => {
    const { positions } = roadTileVertices(
      x,
      z,
      tier,
      N | S,
      flatHeightAt,
      { n: tier, e: RoadTier.None, s: tier, w: RoadTier.None, ...neighbors },
      undefined,
      {
        n: carriagewayHalfWidthMeters(tier),
        e: 0,
        s: carriagewayHalfWidthMeters(tier),
        w: 0,
        ...neighborHalves,
      } as NeighborHalves,
    );
    const centreX = (x + 0.5) * TILE_METERS;
    const z0 = z * TILE_METERS;
    const slice = TILE_METERS * 0.15;
    const widest = (from: number, to: number): number => {
      let half = 0;
      const p = toTriples(positions);
      for (const v of p) {
        const vz = v[2] as number;
        if (vz < from || vz > to) continue;
        half = Math.max(half, Math.abs((v[0] as number) - centreX));
      }
      return half;
    };
    return {
      near: widest(z0, z0 + slice),
      far: widest(z0 + TILE_METERS - slice, z0 + TILE_METERS),
    };
  };

  it('bends an UNKERBED road into a narrower neighbour instead of stepping at the seam', () => {
    // Gravel, alley and ramp were excluded from the bend by a gate of
    // `spec.paved && spec.hasCurbs`, so each stepped squarely into its own
    // junction flare — 1.38 m of shoulder appearing in a single seam on gravel.
    // Both tiles are the same surface here, so nothing about the paved→dirt
    // seam applies and the width simply has to ease.
    const named = (t: RoadTier): string =>
      Object.entries(RoadTier).find(([, v]) => v === t)?.[0] ?? String(t);
    for (const tier of [RoadTier.Gravel, RoadTier.Alley, RoadTier.Ramp]) {
      const own = carriagewayHalfWidthMeters(tier);
      const narrower = own - 1.4;
      const ends = halfAtEnds(tier, 0, 1, { n: narrower }, {});
      expect(ends.far, `${named(tier)} lost its own width`).toBeCloseTo(own, 1);
      expect(ends.near, `${named(tier)} steps at the seam instead of bending`).toBeLessThan(
        own - 0.3,
      );
    }
  });

  it('still leaves a change of SURFACE to the seam band rather than bending into it', () => {
    // A paved road meeting gravel is a different join: it keeps its tan
    // transition band, and bending the kerb into it as well would draw the
    // same change twice.
    // The claim is that it does not bend, so the two ends measure the same —
    // whatever that width is. (It is the road plus its footway here, which is
    // why this asserts equality rather than a figure.)
    const ends = halfAtEnds(
      RoadTier.TwoLane,
      0,
      1,
      { n: carriagewayHalfWidthMeters(RoadTier.Gravel) },
      { n: RoadTier.Gravel },
    );
    expect(ends.near).toBeCloseTo(ends.far, 3);
  });
});

describe('a ramp meeting a motorway is drawn as the motorway it is', () => {
  // A southbound carriageway at (0,0) with a ramp leaving it westward — off
  // the right-hand side of the traffic, which is where an exit is.
  const centre = TILE_METERS / 2;
  const throughHalf = carriagewayHalfWidthMeters(RoadTier.Highway);
  const rampHalf = carriagewayHalfWidthMeters(RoadTier.Ramp);
  const node = (w: RoadTier): { positions: number[]; colors: number[] } =>
    roadTileVertices(
      0,
      0,
      RoadTier.Highway,
      N | S | W,
      flatHeightAt,
      { n: RoadTier.Highway, e: RoadTier.None, s: RoadTier.Highway, w },
      undefined,
      undefined,
      RoadFlow.South,
    );
  /** Vertices, as offsets from the tile centre, whose colour passes `pred`. */
  const where = (
    geo: { positions: number[]; colors: number[] },
    pred: (t: readonly number[]) => boolean,
  ): { dx: number; dz: number }[] => {
    const out: { dx: number; dz: number }[] = [];
    for (let i = 0; i < geo.positions.length / 3; i++) {
      const c = geo.colors.slice(i * 3, i * 3 + 3);
      if (pred(c))
        out.push({ dx: geo.positions[i * 3]! - centre, dz: geo.positions[i * 3 + 2]! - centre });
    }
    return out;
  };
  const anything = (): boolean => true;

  it('keeps its lane lines and its yellow edge running through, where a junction would stop them', () => {
    // A motorway meeting a motorway IS a junction, and its paint stops — all
    // but the edge line on the far side, which no road leaves by.
    const junction = node(RoadTier.Highway);
    const farOnly = where(junction, isMarkingYellow);
    expect(farOnly.length).toBeGreaterThan(0);
    expect(farOnly.every((v) => v.dx > 0)).toBe(true);
    const diverge = node(RoadTier.Ramp);
    expect(countWhere(diverge.colors, isMarkingYellow)).toBeGreaterThan(0);
    // And it runs the whole length of the tile, edge to edge.
    const yellow = where(diverge, isMarkingYellow);
    expect(Math.min(...yellow.map((v) => v.dz))).toBeLessThan(-centre + 0.5);
    expect(Math.max(...yellow.map((v) => v.dz))).toBeGreaterThan(centre - 0.5);
  });

  it('paints nothing of the motorway across the ramp’s mouth', () => {
    // Out past the carriageway on the ramp's side there is only the ramp's own
    // road; the motorway's lane lines turning to run along it would be wrong.
    const beyond = where(node(RoadTier.Ramp), isPaint).filter((v) => v.dx < -throughHalf - 0.1);
    expect(beyond).toEqual([]);
  });

  it('opens its ramp-side edge line where the ramp leaves, and only there', () => {
    // The outermost line on the ramp's side is the edge line; across the ramp's
    // mouth it has to break, or it is a solid line drawn across the exit. It is
    // found where the tile actually paints it rather than where a shoulder
    // width says it ought to be, so this asks about the gap and nothing else.
    // A line is a long quad with vertices only at its ends, so what is asked is
    // whether any of its TRIANGLES reaches across the middle of the mouth.
    const geo = node(RoadTier.Ramp);
    const paint = where(geo, isPaint);
    const edge = Math.min(...paint.map((v) => v.dx));
    const tris: { dx: number; dz: number }[][] = [];
    for (let t = 0; t + 2 < geo.positions.length / 3; t += 3) {
      const corners = [0, 1, 2].map((k) => ({
        dx: geo.positions[(t + k) * 3]! - centre,
        dz: geo.positions[(t + k) * 3 + 2]! - centre,
        c: geo.colors.slice((t + k) * 3, (t + k) * 3 + 3),
      }));
      if (corners.every((v) => isPaint(v.c) && Math.abs(v.dx - edge) < 0.3)) tris.push(corners);
    }
    expect(tris.length, 'the edge line is there at all').toBeGreaterThan(0);
    const spansMouth = tris.filter(
      (tri) => Math.min(...tri.map((v) => v.dz)) < 0 && Math.max(...tri.map((v) => v.dz)) > 0,
    );
    expect(spansMouth).toEqual([]);
  });

  it('grows no rounded kerb-return corners, since nothing turns there', () => {
    // A kerb return fills the corner between two arms with asphalt; between the
    // carriageway and a ramp leaving it there is just the ramp's own edge.
    const corner = where(node(RoadTier.Ramp), anything).filter(
      (v) => v.dx < -(throughHalf + 0.1) && Math.abs(v.dz) > rampHalf + 0.1,
    );
    expect(corner).toEqual([]);
  });
});

describe('a ramp alongside tapers into the motorway rather than turning into it', () => {
  const centre = TILE_METERS / 2;
  const half = TILE_METERS / 2;
  type Geo = { positions: number[]; colors: number[] };
  const corners = (geo: Geo, t: number) =>
    [0, 1, 2].map((k) => ({
      dx: geo.positions[(t + k) * 3]! - centre,
      dz: geo.positions[(t + k) * 3 + 2]! - centre,
      c: geo.colors.slice((t + k) * 3, (t + k) * 3 + 3),
    }));
  const triangles = (geo: Geo) => {
    const out: ReturnType<typeof corners>[] = [];
    for (let t = 0; t + 2 < geo.positions.length / 3; t += 3) out.push(corners(geo, t));
    return out;
  };
  const vertices = (geo: Geo) => triangles(geo).flat();

  describe('on the motorway tile it joins', () => {
    // Eastbound, with the ramp to the south joining over one half of the tile.
    const node = (opens: RoadFlow): Geo =>
      roadTileVertices(
        0,
        0,
        RoadTier.Highway,
        E | S | W,
        flatHeightAt,
        { n: RoadTier.None, e: RoadTier.Highway, s: RoadTier.Ramp, w: RoadTier.Highway },
        undefined,
        undefined,
        RoadFlow.East,
        undefined,
        undefined,
        undefined,
        undefined,
        undefined,
        { arm: RoadFlow.South, opens },
      );
    /** The triangles of the outermost line on the ramp's side, the edge line. */
    const edgeLine = (geo: Geo) => {
      const paint = vertices(geo).filter((v) => isPaint(v.c));
      const edge = Math.max(...paint.map((v) => v.dz));
      return triangles(geo).filter((tri) =>
        tri.every((v) => isPaint(v.c) && Math.abs(v.dz - edge) < 0.3),
      );
    };
    const covers = (tris: ReturnType<typeof edgeLine>, dx: number) =>
      tris.some(
        (tri) => Math.min(...tri.map((v) => v.dx)) < dx && Math.max(...tri.map((v) => v.dx)) > dx,
      );

    it('opens its edge line over the downstream half at a merge', () => {
      const line = edgeLine(node(RoadFlow.East));
      expect(covers(line, -half / 2), 'closed upstream').toBe(true);
      expect(covers(line, half / 2), 'open downstream').toBe(false);
    });

    it('opens it over the upstream half at a diverge', () => {
      const line = edgeLine(node(RoadFlow.West));
      expect(covers(line, -half / 2), 'open upstream').toBe(false);
      expect(covers(line, half / 2), 'closed downstream').toBe(true);
    });

    describe('carrying the auxiliary lane', () => {
      const plain = carriagewayHalfWidthMeters(RoadTier.Highway);
      /**
       * The node with its auxiliary lane on the ramp's side, next to the plain
       * motorway where the lane does not carry on: upstream of a merge,
       * downstream of a diverge. The other side carries the lane in full.
       */
      const withLane = (opens: RoadFlow): Geo => {
        const merging = opens === RoadFlow.East;
        const full = TILE_METERS;
        return roadTileVertices(
          0,
          0,
          RoadTier.Highway,
          E | S | W,
          flatHeightAt,
          { n: RoadTier.None, e: RoadTier.Highway, s: RoadTier.Ramp, w: RoadTier.Highway },
          undefined,
          {
            n: 0,
            e: merging ? full : plain,
            s: carriagewayHalfWidthMeters(RoadTier.Ramp),
            w: merging ? plain : full,
          },
          RoadFlow.East,
          undefined,
          undefined,
          undefined,
          { side: 1, openness: 1, merging },
          undefined,
          { arm: RoadFlow.South, opens },
        );
      };
      /**
       * How far the pavement reaches on the side away from the ramp, at `dx`
       * along the run. Paint is left out: its lines meet the neighbour's from
       * the plans a caller hands in, which this tile is given none of.
       */
      const farReach = (geo: Geo, dx: number): number => {
        let reach = 0;
        for (const tri of triangles(geo)) {
          if (tri.some((v) => isPaint(v.c))) continue;
          for (const [a, b] of [
            [tri[0]!, tri[1]!],
            [tri[1]!, tri[2]!],
            [tri[2]!, tri[0]!],
          ] as const) {
            if ((a.dx - dx) * (b.dx - dx) > 0 || a.dx === b.dx) continue;
            const dz = a.dz + ((b.dz - a.dz) * (dx - a.dx)) / (b.dx - a.dx);
            reach = Math.max(reach, -dz);
          }
        }
        return reach;
      };

      it('closes the lane over the half past a diverge, meeting the plain motorway', () => {
        const geo = withLane(RoadFlow.West);
        const open = farReach(geo, -half / 2);
        expect(open).toBeGreaterThan(plain + 0.5);
        expect(farReach(geo, half / 2)).toBeLessThan(open - 0.2);
        expect(farReach(geo, half - 0.01)).toBeCloseTo(plain, 1);
      });

      it('opens it over the half before a merge, from the plain motorway', () => {
        const geo = withLane(RoadFlow.East);
        const open = farReach(geo, half / 2);
        expect(open).toBeGreaterThan(plain + 0.5);
        expect(farReach(geo, -half / 2)).toBeLessThan(open - 0.2);
        expect(farReach(geo, -half + 0.01)).toBeCloseTo(plain, 1);
      });
    });
  });

  describe('on the ramp tile that joins it', () => {
    // An eastbound ramp with the motorway to the north: arriving from the west
    // it merges, carrying on to the east it has just diverged.
    const join = (along: number): Geo =>
      roadTileVertices(
        0,
        0,
        RoadTier.Ramp,
        N | along,
        flatHeightAt,
        {
          n: RoadTier.Highway,
          e: along === E ? RoadTier.Ramp : RoadTier.None,
          s: RoadTier.None,
          w: along === W ? RoadTier.Ramp : RoadTier.None,
        },
        undefined,
        undefined,
        RoadFlow.East,
      );
    const plate = (geo: Geo) => vertices(geo).filter((v) => !isPaint(v.c));

    it('merges by reaching the motorway over the downstream half, not by turning into it', () => {
      const p = plate(join(W));
      const atEdge = p.filter((v) => v.dz <= -half + 0.1);
      expect(
        atEdge.some((v) => v.dx > half / 2),
        'reaches the motorway downstream',
      ).toBe(true);
      expect(
        atEdge.some((v) => v.dx < -0.5),
        'keeps off it upstream',
      ).toBe(false);
    });

    it('narrows to nothing at the downstream edge, where the lane has merged', () => {
      const p = plate(join(W));
      expect(p.filter((v) => v.dx > half - 0.1 && v.dz > -half + 0.5)).toEqual([]);
    });

    it('diverges by peeling off over the upstream half', () => {
      const p = plate(join(E));
      const atEdge = p.filter((v) => v.dz <= -half + 0.1);
      expect(
        atEdge.some((v) => v.dx < -half / 2),
        'leaves the motorway upstream',
      ).toBe(true);
      expect(
        atEdge.some((v) => v.dx > 0.5),
        'clear of it downstream',
      ).toBe(false);
      expect(p.filter((v) => v.dx < -half + 0.1 && v.dz > -half + 0.5)).toEqual([]);
    });

    describe('where it leaves, the exit’s neutral area', () => {
      // Heading east with the motorway to the north: the area opens over the
      // upstream half of the tile, from a point on the motorway's side.
      const geo = join(E);
      const whiteTriangles = triangles(geo).filter((tri) =>
        tri.every((v) => isMarkingWhite(v.c as number[])),
      );
      /** The centres of the white paint crossing the tile at `dx`, across it. */
      const whiteAt = (dx: number): number[] => {
        const spans: [number, number][] = [];
        for (const tri of whiteTriangles) {
          const zs: number[] = [];
          for (const [a, b] of [
            [tri[0]!, tri[1]!],
            [tri[1]!, tri[2]!],
            [tri[2]!, tri[0]!],
          ] as const) {
            if ((a.dx - dx) * (b.dx - dx) > 0 || a.dx === b.dx) continue;
            zs.push(a.dz + ((b.dz - a.dz) * (dx - a.dx)) / (b.dx - a.dx));
          }
          if (zs.length > 0) spans.push([Math.min(...zs), Math.max(...zs)]);
        }
        spans.sort((p, q) => p[0] - q[0]);
        const merged: [number, number][] = [];
        for (const s of spans) {
          const last = merged[merged.length - 1];
          if (last && s[0] <= last[1] + 1e-6) last[1] = Math.max(last[1], s[1]);
          else merged.push([s[0], s[1]]);
        }
        return merged.map(([lo, hi]) => (lo + hi) / 2);
      };
      const motorwaySide = -(half - 0.3);

      // Where the slip road's left edge line begins, across the tile.
      const yellow = triangles(geo)
        .flat()
        .filter((v) => isMarkingYellow(v.c as number[]));
      const start = yellow.reduce((p, q) => (q.dx < p.dx ? q : p));
      const noseWidth = start.dz - motorwaySide;
      const widthAt = (dx: number): number => (noseWidth * (dx + half)) / half;

      it('is bounded by a wide white line on the motorway’s side and one that opens from it', () => {
        expect(noseWidth).toBeCloseTo(3, 0);
        // Clear of any chevron, 6.5 m from the upstream edge.
        const [near, slip] = whiteAt(-3.5).filter((z) => z < -6);
        expect(near).toBeCloseTo(motorwaySide, 1);
        expect(slip! - near!).toBeCloseTo(widthAt(-3.5), 1);
        // Nothing separates them at the upstream edge; they part to the nose.
        expect(whiteAt(-half + 0.2).filter((z) => z < -6)).toHaveLength(1);
        const [a, b] = whiteAt(-0.2).filter((z) => z < -6);
        expect(Math.abs(b! - a! - widthAt(-0.2))).toBeLessThan(0.15);
      });

      it('lets the lane’s right edge line begin only where it meets the area’s slip-road line', () => {
        // Upstream of that, the line would run through the neutral area.
        for (const z of whiteAt(-7).filter((z) => z < -6)) {
          expect(z).toBeGreaterThan(motorwaySide - 0.05);
          expect(z).toBeLessThan(motorwaySide + widthAt(-7) + 0.05);
        }
      });

      it('lines both lines wide, as wide as a chevron stroke', () => {
        const wide = whiteTriangles.filter((tri) =>
          tri.every((v) => Math.abs(v.dz - motorwaySide) < 0.2),
        );
        expect(wide.length).toBeGreaterThan(0);
        const zs = wide.flat().map((v) => v.dz);
        expect(Math.max(...zs) - Math.min(...zs)).toBeCloseTo(0.3, 1);
      });

      it('carries chevrons whose points face the approaching traffic', () => {
        const inside = whiteTriangles
          .flat()
          .filter(
            (v) =>
              v.dx > -6.5 &&
              v.dx < -0.5 &&
              v.dz > motorwaySide + 0.25 &&
              v.dz < motorwaySide + widthAt(v.dx) - 0.2,
          );
        expect(inside.length).toBeGreaterThan(0);
        const middle = (dx: number): number => motorwaySide + widthAt(dx) / 2;
        const point = inside.reduce((p, q) => (q.dx < p.dx ? q : p));
        const tip = inside.reduce((p, q) => (q.dx > p.dx ? q : p));
        expect(Math.abs(point.dz - middle(point.dx))).toBeLessThan(
          Math.abs(tip.dz - middle(tip.dx)),
        );
      });

      it('hands over to the slip road’s own left edge line where its line ends', () => {
        expect(start.dx).toBeCloseTo(0, 1);
        const [, slip] = whiteAt(-0.2).filter((z) => z < -6);
        expect(slip).toBeCloseTo(start.dz, 0);
      });

      it('keeps the slip road’s lane its full width from the nose: the area opens between the lanes', () => {
        const lane = (dx: number): number => {
          const yellowZ = yellow
            .filter((v) => Math.abs(v.dx - dx) < 1.2)
            .map((v) => v.dz)
            .sort((p, q) => p - q);
          const edge = whiteAt(dx).filter((z) => z > start.dz);
          return Math.abs(edge[0]! - (yellowZ[0]! + yellowZ[yellowZ.length - 1]!) / 2);
        };
        const full = lane(half - 1.2);
        expect(full).toBeGreaterThan(3.5);
        expect(lane(1)).toBeGreaterThan(full - 0.25);
        // The pavement holds the lane and its shoulder at the nose.
        const plate = vertices(geo).filter((v) => !isPaint(v.c));
        const farEdge = Math.max(...plate.filter((v) => Math.abs(v.dx) < 0.01).map((v) => v.dz));
        expect(farEdge).toBeGreaterThan(Math.max(...whiteAt(0.2)) + 0.3);
      });
    });

    describe('where it joins, the entrance’s neutral area', () => {
      // Heading east with the motorway to the north: a merge arriving from the west.
      const geo = join(W);
      const whiteTriangles = triangles(geo).filter((tri) =>
        tri.every((v) => isMarkingWhite(v.c as number[])),
      );
      const wide = (tri: (typeof whiteTriangles)[number]) =>
        Math.max(...tri.map((v) => v.dx)) - Math.min(...tri.map((v) => v.dx)) > 0.5;
      /** The centres of the white paint crossing the tile at `dx`, across it. */
      const whiteAt = (dx: number): number[] => {
        const zs: number[] = [];
        for (const tri of whiteTriangles.filter(wide)) {
          const cuts: number[] = [];
          for (const [a, b] of [
            [tri[0]!, tri[1]!],
            [tri[1]!, tri[2]!],
            [tri[2]!, tri[0]!],
          ] as const) {
            if ((a.dx - dx) * (b.dx - dx) > 0 || a.dx === b.dx) continue;
            cuts.push(a.dz + ((b.dz - a.dz) * (dx - a.dx)) / (b.dx - a.dx));
          }
          if (cuts.length > 0) zs.push((Math.min(...cuts) + Math.max(...cuts)) / 2);
        }
        // One line is several triangles: lines closer than a stroke are one.
        return zs.sort((p, q) => p - q).filter((z, k, all) => k === 0 || z - all[k - 1]! > 0.25);
      };
      const motorwaySide = -(half - 0.3);

      it('is bounded by a wide white line on each side, closing to the downstream edge (MUTCD 3B.08)', () => {
        const [near, slip] = whiteAt(3).filter((z) => z < -5);
        expect(Math.abs(near! - motorwaySide)).toBeLessThan(0.15);
        expect(Math.abs(slip! - near! - (3 * (half - 3)) / half)).toBeLessThan(0.15);
        const closing = whiteAt(half - 0.3).filter((z) => z < -5);
        expect(closing.length).toBeGreaterThan(0);
        expect(Math.max(...closing) - Math.min(...closing)).toBeLessThan(0.5);
      });

      it('paints nothing white past the motorway’s edge', () => {
        const reach = Math.min(
          ...vertices(geo)
            .filter((v) => isMarkingWhite(v.c as number[]))
            .map((v) => v.dz),
        );
        expect(reach).toBeGreaterThan(-half - 0.01);
      });
    });
  });
});

describe('a section is laid left to right in the direction the road runs', () => {
  // Offsets grow east and south, so a driver's left is the LOW offset heading
  // north or east and the HIGH one heading south or west. Laid low-to-high
  // whichever way the road ran, a southbound motorway kept its yellow edge on
  // the left but put its wide shoulder against the median and every lane line
  // 1.8 m across the road.
  const centre = TILE_METERS / 2;
  const width = 1.2 + 3 * 3.75 + 3; // shoulder, three lanes, shoulder
  const leftEdge = -width / 2 + 1.2;
  const rightEdge = width / 2 - 3;
  /** The offset across the road of each colour of solid paint on a motorway tile. */
  const edgeLines = (flow: RoadFlow): { yellow: number; white: number } => {
    const vertical = flow === RoadFlow.North || flow === RoadFlow.South;
    const geo = roadTileVertices(
      0,
      0,
      RoadTier.Highway,
      vertical ? N | S : E | W,
      flatHeightAt,
      undefined,
      undefined,
      undefined,
      flow,
    );
    const across = (colour: (t: readonly number[]) => boolean): number => {
      const offs: number[] = [];
      for (let i = 0; i < geo.positions.length / 3; i++) {
        if (!colour(geo.colors.slice(i * 3, i * 3 + 3))) continue;
        offs.push(geo.positions[i * 3 + (vertical ? 0 : 2)]! - centre);
      }
      return offs.reduce((a, b) => a + b, 0) / offs.length;
    };
    return { yellow: across(isMarkingYellow), white: across(isMarkingWhite) };
  };

  it('keeps the narrow shoulder on the driver’s left heading north or east', () => {
    for (const flow of [RoadFlow.North, RoadFlow.East]) {
      expect(edgeLines(flow).yellow, `flow ${flow}`).toBeCloseTo(leftEdge, 1);
    }
  });

  it('keeps it on the driver’s left heading south or west too, which is the high offset', () => {
    for (const flow of [RoadFlow.South, RoadFlow.West]) {
      expect(edgeLines(flow).yellow, `flow ${flow}`).toBeCloseTo(-leftEdge, 1);
    }
  });

  it('puts the wide shoulder on the driver’s right, whichever way the road runs', () => {
    // The white edge line is the outermost white paint, on the side away from
    // the yellow; it stands the wide shoulder's width in from the edge.
    for (const flow of [RoadFlow.North, RoadFlow.East, RoadFlow.South, RoadFlow.West]) {
      const vertical = flow === RoadFlow.North || flow === RoadFlow.South;
      const geo = roadTileVertices(
        0,
        0,
        RoadTier.Highway,
        vertical ? N | S : E | W,
        flatHeightAt,
        undefined,
        undefined,
        undefined,
        flow,
      );
      const side = -Math.sign(edgeLines(flow).yellow);
      let edge = 0;
      for (let i = 0; i < geo.positions.length / 3; i++) {
        if (!isMarkingWhite(geo.colors.slice(i * 3, i * 3 + 3))) continue;
        const off = geo.positions[i * 3 + (vertical ? 0 : 2)]! - centre;
        if (off * side > edge * side) edge = off;
      }
      // The line is 0.15 m wide; its outer edge is what was found.
      expect(Math.abs(edge), `flow ${flow}`).toBeCloseTo(Math.abs(rightEdge) + 0.075, 1);
    }
  });
});

describe('which chunks a road or junction change redraws', () => {
  const key = (tx: number, tz: number): number =>
    Math.floor(tz / CHUNK_TILES) * CHUNKS_PER_SIDE + Math.floor(tx / CHUNK_TILES);

  it('reaches a turn bay across the chunk seam two tiles from its junction', () => {
    // The junction two tiles short of a seam: the bay's second tile is in the
    // next chunk, which drew a notch in the kerb when it was left alone.
    const jx = 3 * CHUNK_TILES - 2;
    const jz = 5 * CHUNK_TILES + 4;
    expect(chunksReading(jx, jz).has(key(jx + 2, jz))).toBe(true);
  });

  it('reaches as far along the run as a cross-section is decided from, and the tile that bends to it', () => {
    const x = 5 * CHUNK_TILES;
    const z = 5 * CHUNK_TILES + 8;
    const reach = SECTION_REACH_TILES + 1;
    const read = chunksReading(x, z);
    expect(read.has(key(x + reach, z))).toBe(true);
    expect(read.has(key(x - reach, z))).toBe(true);
    expect(read.has(key(x, z + reach))).toBe(true);
    expect(read.has(key(x, z - reach))).toBe(true);
  });

  it("takes in a junction's legs, one tile off the run", () => {
    // A tile on the last row of its chunk: the leg beside it is in the next.
    const x = 6 * CHUNK_TILES + 8;
    const z = 6 * CHUNK_TILES + CHUNK_TILES - 1;
    expect(chunksReading(x, z).has(key(x + SECTION_REACH_TILES, z + 1))).toBe(true);
  });

  it('leaves alone a chunk off both axes, which no run through the tile reaches', () => {
    const x = 5 * CHUNK_TILES + 8;
    const z = 5 * CHUNK_TILES + 8;
    expect(chunksReading(x, z).has(key(x + CHUNK_TILES, z + CHUNK_TILES))).toBe(false);
  });

  it('stays on the map at its edge', () => {
    for (const k of chunksReading(0, 0)) {
      expect(k).toBeGreaterThanOrEqual(0);
      expect(k).toBeLessThan(CHUNKS_PER_SIDE * CHUNKS_PER_SIDE);
    }
  });
});

describe('pavement arrows are the standard sizes', () => {
  /** How far a heap of paint reaches along and across a vertical (north–south) lane. */
  const extent = (positions: number[]): { along: number; across: number } => {
    const t = toTriples(positions) as number[][];
    const span = (k: 0 | 2): number =>
      Math.max(...t.map((p) => p[k]!)) - Math.min(...t.map((p) => p[k]!));
    return { along: span(2), across: span(0) };
  };
  const laneArrow = (movements: number): { along: number; across: number } => {
    const positions: number[] = [];
    emitLaneUseArrow(positions, [], true, 0, 0, 0, 1, movements, () => 0);
    return extent(positions);
  };

  it('paints a through arrow 9.5 ft long', () => {
    expect(laneArrow(Movement.Through).along).toBeCloseTo(2.9, 2);
  });

  it('paints a turn arrow 8 ft long', () => {
    expect(laneArrow(Movement.Left).along).toBeCloseTo(2.44, 2);
    expect(laneArrow(Movement.Right).along).toBeCloseTo(2.44, 2);
  });

  it('paints a turn-and-through arrow 12.75 ft long', () => {
    expect(laneArrow(Movement.Left | Movement.Through).along).toBeCloseTo(3.89, 2);
    expect(laneArrow(Movement.Left | Movement.Through | Movement.Right).along).toBeCloseTo(3.89, 2);
  });

  it('keeps every arrow inside a lane, whatever it offers', () => {
    for (const m of [
      Movement.Through,
      Movement.Left,
      Movement.Left | Movement.Right,
      Movement.Left | Movement.Through | Movement.Right,
    ]) {
      expect(laneArrow(m).across, `movements ${m}`).toBeLessThan(PRESET_LANE_WIDTH_M);
    }
  });

  it("gives a two-way turn lane's arrows a turn arrow's length", () => {
    const positions: number[] = [];
    emitTurnArrow(positions, [], RoadFlow.South, 0, 0, 0, () => 0);
    expect(extent(positions).along).toBeCloseTo(2.44, 2);
  });

  it("gives a one-way street's direction arrows a through arrow's length", () => {
    const { positions, colors } = roadTileVertices(
      0,
      0,
      RoadTier.OneWay,
      N | S,
      flatHeightAt,
      undefined,
      undefined,
      undefined,
      RoadFlow.South,
    );
    // The arrow is the white paint near the centreline that is not the lane
    // line down the middle of the tile, which is narrower than its stem.
    const arrow = toTriples(positions).filter((p, i) => {
      const c = toTriples(colors)[i] as number[];
      const across = Math.abs((p as number[])[0]! - TILE_METERS / 2);
      return isMarkingWhite(c) && across > 0.1 && across < 3;
    }) as number[][];
    const zs = arrow.map((p) => p[2]!);
    expect(Math.max(...zs) - Math.min(...zs)).toBeCloseTo(2.9, 2);
  });
});

describe('a two-way turn lane arrow', () => {
  /** Where the arrow's paint leans across the lane: the hook is the only part off-centre. */
  const lean = (toward: RoadFlow): { x: number; z: number } => {
    const positions: number[] = [];
    emitTurnArrow(positions, [], toward, 0, 0, 0, () => 0);
    const t = toTriples(positions);
    const mean = (k: 0 | 2) => t.reduce((s, p) => s + (p as number[])[k]!, 0) / t.length;
    return { x: mean(0), z: mean(2) };
  };

  it("hooks toward the driver's left whichever way they are heading", () => {
    // Right-hand traffic turns left across the oncoming lanes. Heading south
    // (+z) the driver's left is east (+x); heading east it is north (-z).
    expect(lean(RoadFlow.South).x).toBeGreaterThan(0.1);
    expect(lean(RoadFlow.North).x).toBeLessThan(-0.1);
    expect(lean(RoadFlow.East).z).toBeLessThan(-0.1);
    expect(lean(RoadFlow.West).z).toBeGreaterThan(0.1);
  });
});

describe('a one-way street round a bend', () => {
  /** How far the yellow left edge sits from the pivot of a north-east bend. */
  const yellowRadius = (flow: RoadFlow): number => {
    const { positions, colors } = roadTileVertices(
      4,
      4,
      RoadTier.OneWay,
      N | E,
      () => 0,
      undefined,
      undefined,
      undefined,
      flow,
    );
    const pos = toTriples(positions);
    const col = toTriples(colors);
    const pivotX = 5 * TILE_METERS;
    const pivotZ = 4 * TILE_METERS;
    let sum = 0;
    let n = 0;
    for (let i = 0; i < pos.length; i++) {
      if (!isMarkingYellow(col[i] as number[])) continue;
      const p = pos[i] as number[];
      sum += Math.hypot(p[0]! - pivotX, p[2]! - pivotZ);
      n++;
    }
    expect(n, `flow ${flow} paints a yellow edge`).toBeGreaterThan(0);
    return sum / n;
  };

  it("keeps the yellow edge on the driver's left through the bend", () => {
    // Heading east out of the bend it came south into: a left turn, so the
    // driver's left is the inside of it.
    expect(yellowRadius(RoadFlow.East)).toBeLessThan(TILE_METERS / 2);
    // Heading north out of the bend it came west into: a right turn, and the
    // left edge is the outside.
    expect(yellowRadius(RoadFlow.North)).toBeGreaterThan(TILE_METERS / 2);
  });
});

describe('RoadMeshRenderer — a road passing over another', () => {
  /** Road vertices standing inside tile (x, z), as [y, ...] heights. */
  const heightsIn = (scene: THREE.Scene, x: number, z: number): number[] => {
    const out: number[] = [];
    for (const child of scene.children) {
      if (!(child instanceof THREE.Mesh)) continue;
      const pos = child.geometry.getAttribute('position');
      for (let i = 0; i < pos.count; i++) {
        const wx = pos.getX(i) / TILE_METERS;
        const wz = pos.getZ(i) / TILE_METERS;
        if (wx > x + 0.1 && wx < x + 0.9 && wz > z + 0.1 && wz < z + 0.9) out.push(pos.getY(i));
      }
    }
    return out;
  };
  /** A motorway down x = 5 and a street crossing over it at (5, 5). */
  const deltas = (withOver: boolean): RoadTileDelta[] => {
    const out: RoadTileDelta[] = [];
    for (let z = 2; z <= 8; z++)
      out.push({ ...makeDelta(5, z, RoadTier.Highway, N | S), flow: RoadFlow.South });
    for (const x of [4, 6]) {
      out.push({ ...makeDelta(x, 5, RoadTier.TwoLane, E | W), flow: RoadFlow.East, elevation: 6 });
    }
    if (withOver) {
      const c = out.findIndex((d) => d.x === 5 && d.z === 5);
      out[c] = {
        ...out[c]!,
        over: {
          tier: RoadTier.TwoLane,
          profile: RoadTier.TwoLane,
          flow: RoadFlow.East,
          elevation: 7,
          mask: E | W,
        },
      };
    }
    return out;
  };
  const OVER_DECK = 7;
  const render = (withOver: boolean): THREE.Scene => {
    const scene = new THREE.Scene();
    new RoadMeshRenderer(
      scene,
      flatHeightAt,
      () => null,
      () => OVER_DECK,
    ).apply(deltas(withOver));
    return scene;
  };

  it('draws the road passing over at its own deck, above the road on the tile', () => {
    const ys = heightsIn(render(true), 5, 5);
    expect(ys.some((y) => y > OVER_DECK - 0.5)).toBe(true); // the overpass
    expect(ys.some((y) => y < 0.5)).toBe(true); // and the motorway beneath it
  });

  it('draws nothing up there on a tile nothing passes over', () => {
    expect(heightsIn(render(false), 5, 5).every((y) => y < 0.5)).toBe(true);
  });
});

describe('RoadMeshRenderer — the road beneath an overpass', () => {
  it('paints no junction arrows on a road approaching the tile an overpass crosses', () => {
    const white = (withOver: boolean): number => {
      const scene = new THREE.Scene();
      const deltas: RoadTileDelta[] = [];
      for (let z = 0; z <= 10; z++)
        deltas.push({ ...makeDelta(5, z, RoadTier.FourLane, N | S), flow: RoadFlow.None });
      for (const x of [4, 6])
        deltas.push({
          ...makeDelta(x, 5, RoadTier.TwoLane, E | W),
          elevation: 6,
          flow: RoadFlow.East,
        });
      if (withOver) {
        const c = deltas.findIndex((d) => d.x === 5 && d.z === 5);
        deltas[c] = {
          ...deltas[c]!,
          over: {
            tier: RoadTier.TwoLane,
            profile: RoadTier.TwoLane,
            flow: RoadFlow.East,
            elevation: 7,
            mask: E | W,
          },
        };
      }
      const renderer = new RoadMeshRenderer(scene, flatHeightAt);
      renderer.apply(deltas);
      // The ground tile just north of the crossing is where an arrow would go.
      let count = 0;
      for (const child of scene.children) {
        if (!(child instanceof THREE.Mesh)) continue;
        const pos = child.geometry.getAttribute('position');
        const col = child.geometry.getAttribute('color');
        for (let i = 0; i < pos.count; i++) {
          const tx = Math.floor(pos.getX(i) / TILE_METERS);
          const tz = Math.floor(pos.getZ(i) / TILE_METERS);
          if (tx === 5 && tz === 4 && isMarkingWhite([col.getX(i), col.getY(i), col.getZ(i)]))
            count++;
        }
      }
      return count;
    };
    // A plain straight tile of the same road, for what "no arrows" looks like.
    const plainScene = new THREE.Scene();
    new RoadMeshRenderer(plainScene, flatHeightAt).apply(
      Array.from({ length: 11 }, (_, z) => ({
        ...makeDelta(5, z, RoadTier.FourLane, N | S),
        flow: RoadFlow.None,
      })),
    );
    let plain = 0;
    for (const child of plainScene.children) {
      if (!(child instanceof THREE.Mesh)) continue;
      const pos = child.geometry.getAttribute('position');
      const col = child.geometry.getAttribute('color');
      for (let i = 0; i < pos.count; i++) {
        if (
          Math.floor(pos.getX(i) / TILE_METERS) === 5 &&
          Math.floor(pos.getZ(i) / TILE_METERS) === 4 &&
          isMarkingWhite([col.getX(i), col.getY(i), col.getZ(i)])
        )
          plain++;
      }
    }
    expect(white(true)).toBe(plain);
  });
});

describe('RoadMeshRenderer — an approach meeting its overpass', () => {
  it('never dips an approach down to the road beneath where it meets the crossing', () => {
    const scene = new THREE.Scene();
    // Ground and approach surfaces as the mirror answers them: the crossing
    // tile (x = 5) is the motorway on the ground, the approaches are 6 m up.
    const surface = (wx: number): number => (Math.floor(wx / TILE_METERS) === 5 ? 0 : 6);
    const deltas: RoadTileDelta[] = [];
    for (let z = 2; z <= 8; z++)
      deltas.push({ ...makeDelta(5, z, RoadTier.Highway, N | S), flow: RoadFlow.South });
    for (const x of [3, 4, 6, 7])
      deltas.push({
        ...makeDelta(x, 5, RoadTier.TwoLane, E | W),
        elevation: 6,
        flow: RoadFlow.East,
      });
    const c = deltas.findIndex((d) => d.x === 5 && d.z === 5);
    deltas[c] = {
      ...deltas[c]!,
      over: {
        tier: RoadTier.TwoLane,
        profile: RoadTier.TwoLane,
        flow: RoadFlow.East,
        elevation: 6,
        mask: E | W,
      },
    };
    new RoadMeshRenderer(
      scene,
      (wx) => surface(wx),
      () => null,
      () => 6,
    ).apply(deltas);
    // Anything drawn within the overpass's own width, between the approaches,
    // stands at deck height: nothing up there reaches the ground.
    for (const child of scene.children) {
      if (!(child instanceof THREE.Mesh)) continue;
      const pos = child.geometry.getAttribute('position');
      for (let i = 0; i < pos.count; i++) {
        const tx = pos.getX(i) / TILE_METERS;
        const tz = pos.getZ(i) / TILE_METERS;
        // The approaches, and the strips of the crossing tile either side of
        // the motorway (which runs x 5.11 to 5.89 and is rightly on the ground).
        const onOverpassLine =
          Math.abs(tz - 5.5) < 0.15 && ((tx > 4.2 && tx < 5.08) || (tx > 5.92 && tx < 6.8));
        if (onOverpassLine) expect(pos.getY(i), `at x ${tx.toFixed(2)}`).toBeGreaterThan(3);
      }
    }
  });
});

describe('a compact roundabout', () => {
  // The block whose north-west tile is (20, 20); its ring is centred on the
  // corner the four tiles share.
  const block = { x: 20, z: 20 };
  const centre = { x: 21 * TILE_METERS, z: 21 * TILE_METERS };
  const asphalt: readonly [number, number, number] = [0.3, 0.3, 0.32];
  /** A two-lane street into the ring on `side`, its arriving half the driver's right. */
  const street = (
    side: RoadFlow,
    entering: RingLeg['entering'],
    leaving = true,
    footway = true,
  ): RingLeg => ({
    side,
    half: 3.75,
    kerb: 1.875,
    footway,
    entering,
    leaving,
  });
  // The north-west tile's west leg is driven east, whose right is south; its
  // north leg is driven south, whose right is west.
  const west = street(RoadFlow.West, { from: 0, to: 3.75 });
  const north = street(RoadFlow.North, { from: -3.75, to: 0 });
  const drawn = (x: number, z: number, legs: RingLeg[]) =>
    roundaboutQuarterVertices(x, z, { block, legs }, flatHeightAt, asphalt, true);
  const points = (
    d: { positions: number[]; colors: number[] },
    pred: (c: readonly number[]) => boolean,
  ) => {
    const pos = toTriples(d.positions);
    return toTriples(d.colors).flatMap((c, i) => (pred(c) ? [pos[i]!] : []));
  };
  const radius = (p: readonly number[]): number => Math.hypot(p[0]! - centre.x, p[2]! - centre.z);

  // The west leg's centre line is the row z = 410; the ring's edge meets it at x = 405.03.
  const armZ = 20.5 * TILE_METERS;
  const ringEdgeX = centre.x - Math.sqrt(RING_OUTER_RADIUS_M ** 2 - (TILE_METERS / 2) ** 2);
  /** Where the crosswalk's near edge stands, 20 ft (6.1 m) back from the ring's outer edge. */
  const crosswalkNearX = ringEdgeX - 6.1;
  const crosswalkFarX = crosswalkNearX - SIDEWALK_WIDTH_M;
  const isYellowPaint = (c: readonly number[]): boolean => isMarkingYellow(c);
  /** The paint on the road beyond the ring's footway: crosswalk bars and nothing else white. */
  const crossingPaint = (d: { positions: number[]; colors: number[] }) =>
    points(d, isMarkingWhite).filter((p) => radius(p) > RING_OUTER_RADIUS_M + 1.5);

  it('draws its quarter of the ring inside its own tile, island, apron and roadway', () => {
    const d = drawn(20, 20, [west, north]);
    // Only the roads' crossings and splitters run on past the tile's edge.
    for (const [i, p] of toTriples(d.positions).entries()) {
      const colour = toTriples(d.colors)[i]!;
      const inside =
        p[0]! >= 20 * TILE_METERS - 1e-6 &&
        p[0]! <= 21 * TILE_METERS + 1e-6 &&
        p[2]! >= 20 * TILE_METERS - 1e-6 &&
        p[2]! <= 21 * TILE_METERS + 1e-6;
      if (!inside) {
        expect(
          isMarkingWhite(colour) ||
            isMarkingYellow(colour) ||
            isConcreteBand(colour) ||
            isMedianGrass(colour),
        ).toBe(true);
      }
    }
    const island = RING_OUTER_RADIUS_M - RING_ROADWAY_WIDTH_M - RING_APRON_WIDTH_M;
    const grass = points(d, isMedianGrass).filter((p) => radius(p) < RING_OUTER_RADIUS_M);
    expect(grass.length).toBeGreaterThan(0);
    for (const p of grass) expect(radius(p)).toBeLessThanOrEqual(island + 1e-6);
    // On the ring the paint is the white edge line just inside its outer edge, the
    // yield lines outside it, and the crossings out along the roads.
    for (const p of points(d, isMarkingWhite)) {
      expect(radius(p)).toBeGreaterThanOrEqual(RING_OUTER_RADIUS_M - 0.5);
    }
  });

  it('gives way across every road into it, and only those', () => {
    const yields = (d: { positions: number[]; colors: number[] }): number =>
      points(d, isMarkingWhite).filter(
        (p) => radius(p) >= RING_OUTER_RADIUS_M && radius(p) < RING_OUTER_RADIUS_M + 1.5,
      ).length;
    const both = yields(drawn(20, 20, [west, north]));
    const one = yields(drawn(20, 20, [west]));
    expect(one).toBeGreaterThan(0);
    expect(both).toBeGreaterThan(one);
    // A corner no road comes into gives way to nothing, and a road only leaving
    // the ring gives way to nothing.
    expect(yields(drawn(21, 21, []))).toBe(0);
    expect(yields(drawn(20, 20, [street(RoadFlow.West, null)]))).toBe(0);
  });

  it('marks one crosswalk across an arm with footways, 20 ft back from the ring, and none across one without', () => {
    const bars = crossingPaint(drawn(20, 20, [west]));
    expect(bars.length).toBeGreaterThan(0);
    for (const p of bars) {
      expect(p[0]!).toBeLessThanOrEqual(crosswalkNearX + 1e-6);
      expect(p[0]!).toBeGreaterThanOrEqual(crosswalkFarX - 1e-6);
      // Across the whole carriageway, entry and exit lanes together.
      expect(Math.abs(p[2]! - armZ)).toBeLessThanOrEqual(3.75 + 1e-6);
    }
    expect(Math.max(...bars.map((p) => p[0]!))).toBeCloseTo(crosswalkNearX, 6);
    expect(Math.min(...bars.map((p) => p[2]!))).toBeLessThan(armZ - 3);
    expect(Math.max(...bars.map((p) => p[2]!))).toBeGreaterThan(armZ + 3);
    // Beyond the island and to it nothing is crossed.
    for (const p of points(drawn(20, 20, [west, north]), isMarkingWhite)) {
      expect(radius(p)).toBeGreaterThan(RING_OUTER_RADIUS_M - 0.5);
    }
    expect(
      crossingPaint(drawn(20, 20, [street(RoadFlow.West, { from: 0, to: 3.75 }, true, false)])),
    ).toHaveLength(0);
  });

  it('puts a raised splitter island between a two-way road’s directions, cut level at the crosswalk, and none on a one-way road', () => {
    const island = (d: { positions: number[]; colors: number[] }) =>
      points(d, isConcreteBand).filter((p) => radius(p) > RING_OUTER_RADIUS_M);
    const raised = island(drawn(20, 20, [west]));
    expect(raised.length).toBeGreaterThan(0);
    for (const p of raised) {
      // A kerbed island lifted above the road's own surface and the markings.
      expect(p[1]!).toBeGreaterThan(0.25);
      expect(Math.abs(p[2]! - armZ)).toBeLessThanOrEqual(SPLITTER_WIDTH_M / 2 + 1e-6);
      // Nothing of it between the crosswalk's two edges.
      expect(p[0]! > crosswalkNearX - 1e-6 || p[0]! < crosswalkFarX + 1e-6).toBe(true);
    }
    // It runs from the ring to the crosswalk and again from the crosswalk on.
    expect(Math.max(...raised.map((p) => p[0]!))).toBeGreaterThan(ringEdgeX - 1);
    expect(Math.min(...raised.map((p) => p[0]!))).toBeLessThan(crosswalkFarX - 1);
    expect(raised.some((p) => p[0]! > crosswalkNearX - 1e-6)).toBe(true);
    // Its nose is yellow, as a median's approach end is.
    expect(points(drawn(20, 20, [west]), isYellowPaint).some((p) => radius(p) > 14)).toBe(true);
    const oneWay = drawn(20, 20, [street(RoadFlow.West, { from: -3.75, to: 3.75 }, false)]);
    expect(island(oneWay)).toHaveLength(0);
  });

  it('paints the ring’s edge: solid, dotted across an entry, absent across an exit, yellow inside', () => {
    const edge = (d: { positions: number[]; colors: number[] }) =>
      points(d, isMarkingWhite).filter((p) => radius(p) < RING_OUTER_RADIUS_M);
    const onWest = (p: readonly number[]) => p[0]! < centre.x - 12 && Math.abs(p[2]! - armZ) < 3.75;
    // A corner with no road is edged all the way round.
    expect(edge(drawn(21, 21, [])).length).toBeGreaterThan(0);
    for (const p of edge(drawn(21, 21, []))) {
      expect(radius(p)).toBeGreaterThan(RING_OUTER_RADIUS_M - 0.5);
    }
    // None crosses an exit.
    expect(edge(drawn(20, 20, [street(RoadFlow.West, null)])).filter(onWest)).toHaveLength(0);
    // Across an entry it is broken: dashes with gaps between.
    const dots = edge(drawn(20, 20, [street(RoadFlow.West, { from: 0, to: 3.75 }, false)]))
      .filter(onWest)
      .sort((a, b) => a[2]! - b[2]!);
    expect(dots.length).toBeGreaterThan(0);
    let widest = 0;
    for (let i = 1; i < dots.length; i++)
      widest = Math.max(widest, dots[i]![2]! - dots[i - 1]![2]!);
    expect(widest).toBeGreaterThan(0.9);
    // Yellow round the inner edge of the roadway, where the apron begins.
    const inner = RING_OUTER_RADIUS_M - RING_ROADWAY_WIDTH_M;
    const yellow = points(drawn(20, 20, [west]), isMarkingYellow).filter((p) => radius(p) < 15);
    expect(yellow.length).toBeGreaterThan(0);
    for (const p of yellow) {
      expect(radius(p)).toBeGreaterThanOrEqual(inner);
      expect(radius(p)).toBeLessThan(inner + 0.6);
    }
  });

  /** A whole compact roundabout through the renderer, its west arm one-way and flowing east. */
  const oneWayWest = (): THREE.Scene => {
    const scene = new THREE.Scene();
    const oneLane: RoadProfile = {
      class: 'oneWay',
      pieces: [
        { kind: 'sidewalk', width: 1.875 },
        { kind: 'travel', width: 3.05, flow: 'fwd' },
        { kind: 'sidewalk', width: 1.875 },
      ],
    };
    const renderer = new RoadMeshRenderer(scene, flatHeightAt, (id) =>
      id === 99 ? oneLane : presetProfileForTier(id as RoadTier),
    );
    renderer.apply([
      makeDelta(20, 20, RoadTier.TwoLane, N | E | S | W),
      makeDelta(21, 20, RoadTier.TwoLane, E | S | W),
      makeDelta(20, 21, RoadTier.TwoLane, N | E | S),
      makeDelta(21, 21, RoadTier.TwoLane, N | W),
      { ...makeDelta(19, 20, RoadTier.OneWay, E | W), profile: 99, flow: RoadFlow.East },
      makeDelta(18, 20, RoadTier.TwoLane, E | W),
      makeDelta(22, 20, RoadTier.TwoLane, E | W),
      makeDelta(20, 19, RoadTier.TwoLane, N | S),
      makeDelta(20, 22, RoadTier.TwoLane, N | S),
    ]);
    renderer.setRoundabouts([block]);
    return scene;
  };
  const meshPoints = (scene: THREE.Scene, pred: (c: readonly number[]) => boolean) =>
    scene.children
      .filter((c): c is THREE.Mesh => c instanceof THREE.Mesh)
      .flatMap((m) =>
        points(
          {
            positions: Array.from(m.geometry.getAttribute('position').array),
            colors: Array.from(m.geometry.getAttribute('color').array),
          },
          pred,
        ),
      );

  it('gives way across a one-way road flowing into it, like any other entry', () => {
    const yieldWest = meshPoints(oneWayWest(), isMarkingWhite).filter(
      (p) =>
        radius(p) >= RING_OUTER_RADIUS_M &&
        radius(p) < RING_OUTER_RADIUS_M + 1.5 &&
        p[0]! < centre.x,
    );
    expect(yieldWest.length).toBeGreaterThan(0);
  });

  it('is drawn in place of the four junctions once the world says the block is a roundabout', () => {
    const scene = new THREE.Scene();
    const renderer = new RoadMeshRenderer(scene, flatHeightAt);
    renderer.apply([
      makeDelta(20, 20, RoadTier.TwoLane, N | E | S | W),
      makeDelta(21, 20, RoadTier.TwoLane, E | S | W),
      makeDelta(20, 21, RoadTier.TwoLane, N | E | S),
      makeDelta(21, 21, RoadTier.TwoLane, N | W),
      makeDelta(19, 20, RoadTier.TwoLane, E | W),
      makeDelta(22, 20, RoadTier.TwoLane, E | W),
      makeDelta(20, 19, RoadTier.TwoLane, N | S),
      makeDelta(20, 22, RoadTier.TwoLane, N | S),
    ]);
    const grass = (): number =>
      scene.children
        .filter((c): c is THREE.Mesh => c instanceof THREE.Mesh)
        .reduce(
          (n, m) =>
            n + countWhere(Array.from(m.geometry.getAttribute('color').array), isMedianGrass),
          0,
        );
    expect(grass()).toBe(0);
    renderer.setRoundabouts([block]);
    expect(grass()).toBeGreaterThan(0);
    renderer.setRoundabouts([]);
    expect(grass()).toBe(0);
  });
});

describe('a centred roundabout', () => {
  // The 3x3 block at (19, 19): its ring is centred on the middle tile (20, 20).
  const block = { x: 19, z: 19 };
  const centre = { x: 20.5 * TILE_METERS, z: 20.5 * TILE_METERS };
  const asphalt: readonly [number, number, number] = [0.3, 0.3, 0.32];
  const frame = { x: 19.5, z: 19.5 };
  /** A two-lane street in on `side`, arriving traffic on the driver's right: facing the ring, that is `from..to` across. */
  const street = (side: RoadFlow, entering: RingLeg['entering'], footway = true): RingLeg => ({
    side,
    half: 3.75,
    kerb: 1.875,
    footway,
    entering,
    leaving: true,
  });
  // Entering the ring heading east, west's driver's right is south (+z); and so round.
  const legs = {
    [RoadFlow.West]: street(RoadFlow.West, { from: 0, to: 3.75 }),
    [RoadFlow.North]: street(RoadFlow.North, { from: -3.75, to: 0 }),
    [RoadFlow.East]: street(RoadFlow.East, { from: -3.75, to: 0 }),
    [RoadFlow.South]: street(RoadFlow.South, { from: 0, to: 3.75 }),
  } as const;
  const SIDES = [RoadFlow.North, RoadFlow.East, RoadFlow.South, RoadFlow.West] as const;
  type Drawn = { positions: number[]; colors: number[] };
  /** The whole ring as the middle tile draws it: a wedge for each side, with the road on it if any. */
  const ring = (present: readonly RoadFlow[] = SIDES, kerbed = true): Drawn => {
    const positions: number[] = [];
    const colors: number[] = [];
    for (const side of SIDES) {
      const leg = present.includes(side) ? [legs[side as keyof typeof legs]] : [];
      const d = roundaboutQuarterVertices(
        20,
        20,
        { block: frame, legs: leg, centred: side },
        flatHeightAt,
        asphalt,
        kerbed,
      );
      positions.push(...d.positions);
      colors.push(...d.colors);
    }
    return { positions, colors };
  };
  const points = (d: Drawn, pred: (c: readonly number[]) => boolean) => {
    const pos = toTriples(d.positions);
    return toTriples(d.colors).flatMap((c, i) => (pred(c) ? [pos[i]!] : []));
  };
  const radius = (p: readonly number[]): number => Math.hypot(p[0]! - centre.x, p[2]! - centre.z);
  const isAsphalt = (c: readonly number[]): boolean =>
    c.every((v, k) => Math.abs(v - asphalt[k]!) < 1e-6);

  it('draws the ring whole from the middle: roadway to the full radius, island and apron inside', () => {
    const d = ring();
    const island = RING_OUTER_RADIUS_M - RING_ROADWAY_WIDTH_M - RING_APRON_WIDTH_M;
    const grass = points(d, isMedianGrass).filter((p) => radius(p) < RING_OUTER_RADIUS_M - 0.01);
    expect(grass.length).toBeGreaterThan(0);
    for (const p of grass) expect(radius(p)).toBeLessThanOrEqual(island + 1e-6);
    // Asphalt right round the ring, in every eighth of it.
    const round = points(d, isAsphalt).filter((p) => radius(p) <= RING_OUTER_RADIUS_M + 1e-6);
    const eighths = new Set(
      round.map((p) =>
        Math.min(
          7,
          Math.floor(((Math.atan2(p[2]! - centre.z, p[0]! - centre.x) + Math.PI) / Math.PI) * 4),
        ),
      ),
    );
    expect(eighths.size).toBe(8);
    expect(Math.max(...round.map(radius))).toBeCloseTo(RING_OUTER_RADIUS_M, 3);
  });

  it('carries each road in 12 m from the block edge to the ring, no further than the splitter’s nose', () => {
    const d = ring();
    const edge = 1.5 * TILE_METERS;
    const splitterEnd = RING_OUTER_RADIUS_M + 15;
    for (const [i, p] of toTriples(d.positions).entries()) {
      const colour = toTriples(d.colors)[i]!;
      const reach = Math.max(Math.abs(p[0]! - centre.x), Math.abs(p[2]! - centre.z));
      expect(reach).toBeLessThanOrEqual(splitterEnd + 1e-6);
      // Past the block's edge only the splitter reaches, 3 m of it, on the leg's tile.
      if (reach > edge + 1e-6) {
        expect(isMedianGrass(colour) || isConcreteBand(colour) || isMarkingYellow(colour)).toBe(
          true,
        );
      }
    }
    const west = points(d, isAsphalt).filter((p) => p[0]! < centre.x - RING_OUTER_RADIUS_M);
    expect(Math.min(...west.map((p) => p[0]!))).toBeCloseTo(centre.x - edge, 3);
  });

  it('meets the ring head on: each road’s carriageway is centred on the ring’s axis at the block edge', () => {
    const d = ring();
    const edge = 1.5 * TILE_METERS;
    const atEdge = (axis: 0 | 2, across: 0 | 2) =>
      points(d, isAsphalt)
        .filter(
          (p) =>
            Math.abs(Math.abs(p[axis]! - centre[axis === 0 ? 'x' : 'z']) - edge) < 0.05 && true,
        )
        .map((p) => p[across]! - centre[across === 0 ? 'x' : 'z']);
    for (const [axis, across] of [
      [0, 2],
      [2, 0],
    ] as const) {
      const offsets = atEdge(axis, across);
      expect(offsets.length).toBeGreaterThan(0);
      expect(Math.min(...offsets)).toBeCloseTo(-3.75, 2);
      expect(Math.max(...offsets)).toBeCloseTo(3.75, 2);
    }
  });

  it('gives way across every road into it, alike on each side, and across none that only leaves', () => {
    const yields = (d: Drawn): number =>
      points(d, isMarkingWhite).filter(
        (p) => radius(p) >= RING_OUTER_RADIUS_M && radius(p) < RING_OUTER_RADIUS_M + 1.5,
      ).length;
    const all = yields(ring());
    const three = yields(ring([RoadFlow.North, RoadFlow.East, RoadFlow.South]));
    expect(three).toBeGreaterThan(0);
    expect(all).toBeGreaterThan(three);
    expect(all).toBe(4 * (all / 4));
    const one = (side: RoadFlow): number => yields(ring([side]));
    expect(one(RoadFlow.North)).toBe(one(RoadFlow.East));
    expect(one(RoadFlow.North)).toBe(one(RoadFlow.South));
    expect(one(RoadFlow.North)).toBe(one(RoadFlow.West));
    expect(yields(ring([]))).toBe(0);
  });

  it('marks one crosswalk across each road with footways, 20 ft back from the ring and inside the block', () => {
    const d = ring([RoadFlow.West]);
    const near = centre.x - RING_OUTER_RADIUS_M - 6.1;
    const bars = points(d, isMarkingWhite).filter((p) => radius(p) > RING_OUTER_RADIUS_M + 1.5);
    expect(bars.length).toBeGreaterThan(0);
    for (const p of bars) {
      expect(p[0]!).toBeLessThanOrEqual(near + 1e-6);
      expect(p[0]!).toBeGreaterThanOrEqual(centre.x - 1.5 * TILE_METERS);
      expect(Math.abs(p[2]! - centre.z)).toBeLessThanOrEqual(3.75 + 1e-6);
    }
    expect(Math.max(...bars.map((p) => p[0]!))).toBeCloseTo(near, 6);
    const none = ring([RoadFlow.West].map((s) => s)).positions.length;
    const bare = roundaboutQuarterVertices(
      20,
      20,
      {
        block: frame,
        legs: [street(RoadFlow.West, { from: 0, to: 3.75 }, false)],
        centred: RoadFlow.West,
      },
      flatHeightAt,
      asphalt,
      true,
    );
    expect(none).toBeGreaterThan(0);
    expect(
      points(bare, isMarkingWhite).filter((p) => radius(p) > RING_OUTER_RADIUS_M + 1.5),
    ).toHaveLength(0);
  });

  it('runs the splitter 15 m from the ring, 3 m of it on the leg’s tile, and the footway all round', () => {
    const d = ring();
    const splitter = points(d, (c) => isMedianGrass(c) || isConcreteBand(c)).filter(
      (p) => p[0]! < centre.x - RING_OUTER_RADIUS_M,
    );
    // Its nose stands on the leg's tile, past the block's edge, and no further than 15 m from the ring.
    const nose = centre.x - Math.min(...splitter.map((p) => p[0]!));
    expect(nose).toBeGreaterThan(1.5 * TILE_METERS + 1);
    expect(nose).toBeLessThanOrEqual(RING_OUTER_RADIUS_M + 15 + 1e-6);
    const walk = points(d, (c) => c.every((v, k) => Math.abs(v - SIDEWALK_COLOR[k]!) < 0.01));
    const around = new Set(
      walk
        .filter((p) => radius(p) < RING_OUTER_RADIUS_M + 2)
        .map((p) =>
          Math.min(
            7,
            Math.floor(((Math.atan2(p[2]! - centre.z, p[0]! - centre.x) + Math.PI) / Math.PI) * 4),
          ),
        ),
    );
    expect(around.size).toBe(8);
    expect(
      points(ring(SIDES, false), (c) => c.every((v, k) => Math.abs(v - SIDEWALK_COLOR[k]!) < 0.01)),
    ).toHaveLength(0);
  });

  it('turns each kerb in with a return, 10 m on the side traffic enters by and 15 m on the side it leaves by', () => {
    const d = ring([RoadFlow.West]);
    const road = points(d, isAsphalt).filter(
      (p) => p[0]! < centre.x - RING_OUTER_RADIUS_M - 0.5 && Math.abs(p[2]! - centre.z) < 22,
    );
    // The west road is driven east on its south side (+z): that kerb takes the tighter return.
    // Where the carriageway first widens past the straight kerb to curve into the ring.
    // The wider exit return has swung the kerb further out 8 m from the ring than the entry's tighter one.
    const widthAt = (sign: 1 | -1, back: number): number =>
      Math.max(
        ...road
          .filter((p) => Math.abs(centre.x - p[0]! - back) < 0.6)
          .map((p) => sign * (p[2]! - centre.z)),
      );
    const at = RING_OUTER_RADIUS_M + 4;
    expect(widthAt(1, at)).toBeGreaterThan(3.75 + 0.3);
    expect(widthAt(-1, at)).toBeGreaterThan(widthAt(1, at) + 0.2);
    // Both are back to the street's own kerb at the block's edge.
    expect(widthAt(1, 1.5 * TILE_METERS - 0.3)).toBeLessThan(3.75 + 0.2);
    expect(widthAt(-1, 1.5 * TILE_METERS - 0.3)).toBeLessThan(3.75 + 0.2);
  });

  it('is drawn by the middle tile alone once the world says the block is one', () => {
    const scene = new THREE.Scene();
    const renderer = new RoadMeshRenderer(scene, flatHeightAt);
    const tiles = [] as ReturnType<typeof makeDelta>[];
    for (const t of [
      [19, 19, E | S],
      [20, 19, E | S | W],
      [21, 19, S | W],
      [19, 20, N | E | S],
      [20, 20, N | E | S | W],
      [21, 20, N | S | W],
      [19, 21, N | E],
      [20, 21, N | E | W],
      [21, 21, N | W],
    ] as const) {
      tiles.push(makeDelta(t[0], t[1], RoadTier.TwoLane, t[2]));
    }
    for (const t of [
      [18, 20, E | W],
      [22, 20, E | W],
      [20, 18, N | S],
      [20, 22, N | S],
    ] as const) {
      tiles.push(makeDelta(t[0], t[1], RoadTier.TwoLane, t[2]));
    }
    renderer.apply(tiles);
    const grass = (): number =>
      scene.children
        .filter((c): c is THREE.Mesh => c instanceof THREE.Mesh)
        .reduce(
          (n, m) =>
            n + countWhere(Array.from(m.geometry.getAttribute('color').array), isMedianGrass),
          0,
        );
    expect(grass()).toBe(0);
    renderer.setRoundabouts([{ ...block, centred: true }]);
    expect(grass()).toBeGreaterThan(0);
    renderer.setRoundabouts([]);
    expect(grass()).toBe(0);
  });
});

describe('roadTileVertices — the far side of a T is the kerb of the road running past', () => {
  // A two-lane street meeting a T from the north; the street runs east-west
  // and its far side is the south. Either through arm may arrive with a turn
  // bay, which makes it wider than the junction tile's own section.
  const preset = presetProfileForTier(RoadTier.TwoLane);
  const coreHalf = carriagewayHalfWidthOf(preset);
  const bayed = withTurnPocket(preset, 1)!;
  const wide = carriagewayHalfWidthOf(bayed);
  const centre = TILE_METERS / 2;
  const edgeLineAt = (profile: RoadProfile): number =>
    Math.max(
      ...markingPlan(profile)
        .solid.filter((l) => l.at > 0)
        .map((l) => l.at),
    );
  const tee = (
    west: RoadProfile,
    east: RoadProfile,
    halves?: Partial<NeighborHalves>,
  ): { positions: number[]; colors: number[] } =>
    roadTileVertices(
      0,
      0,
      RoadTier.TwoLane,
      N | E | W,
      flatHeightAt,
      { n: RoadTier.TwoLane, e: RoadTier.TwoLane, s: RoadTier.None, w: RoadTier.TwoLane },
      undefined,
      {
        n: coreHalf,
        e: carriagewayHalfWidthOf(east),
        s: 0,
        w: carriagewayHalfWidthOf(west),
        plans: { n: markingPlan(preset), e: markingPlan(east), s: null, w: markingPlan(west) },
        ...halves,
      },
    );
  const isTarmac = (t: readonly number[]): boolean =>
    !isSidewalk(t) && !isPaint(t) && (t[0] as number) < 0.6;
  /** Where a line's centre runs: paint vertices sit half the paint's width either side of it. */
  const lineCentre = (vzs: number[]): number => {
    expect(vzs.length).toBeGreaterThan(0);
    return (Math.min(...vzs) + Math.max(...vzs)) / 2;
  };
  /** The south-side vertices of one kind within `reach` of a world x, as offsets from the tile centre. */
  const southAt = (
    geo: { positions: number[]; colors: number[] },
    pred: (t: readonly number[]) => boolean,
    dx: number,
    reach = 0.05,
  ): number[] => {
    const out: number[] = [];
    for (let i = 0; i < geo.positions.length / 3; i++) {
      if (!pred(geo.colors.slice(i * 3, i * 3 + 3))) continue;
      const vx = geo.positions[i * 3]! - centre;
      const vz = geo.positions[i * 3 + 2]! - centre;
      if (vz > 0 && Math.abs(vx - dx) <= reach) out.push(vz);
    }
    return out;
  };

  it('stands its footway and its edge line at the arms’ kerb where both arrive with a turn bay', () => {
    expect(wide).toBeGreaterThan(coreHalf);
    const geo = tee(bayed, bayed);
    for (const dx of [-centre, centre]) {
      expect(Math.min(...southAt(geo, isSidewalk, dx))).toBeCloseTo(wide, 6);
      expect(Math.max(...southAt(geo, isTarmac, dx))).toBeCloseTo(wide, 6);
      // The far edge line is the arm's own, carried straight through.
      const lines = southAt(geo, isMarkingWhite, dx).filter((vz) => vz > coreHalf - 1);
      expect(lineCentre(lines)).toBeCloseTo(edgeLineAt(bayed), 6);
    }
  });

  it('eases from one arm’s kerb to the other’s where only one arrives wider', () => {
    const geo = tee(bayed, preset);
    expect(Math.min(...southAt(geo, isSidewalk, -centre))).toBeCloseTo(wide, 6);
    expect(Math.min(...southAt(geo, isSidewalk, centre))).toBeCloseTo(coreHalf, 6);
    expect(Math.max(...southAt(geo, isTarmac, -centre))).toBeCloseTo(wide, 6);
    expect(Math.max(...southAt(geo, isTarmac, centre))).toBeCloseTo(coreHalf, 6);
    // Halfway across, the kerb is halfway between, and there is tarmac under it.
    const mid = (wide + coreHalf) / 2;
    expect(Math.min(...southAt(geo, isSidewalk, 0, 0.6))).toBeCloseTo(mid, 0);
    expect(Math.max(...southAt(geo, isTarmac, 0, 0.6))).toBeGreaterThanOrEqual(mid - 0.3);
    const west = southAt(geo, isMarkingWhite, -centre).filter((vz) => vz > coreHalf - 1);
    const east = southAt(geo, isMarkingWhite, centre).filter((vz) => vz > coreHalf - 1);
    expect(lineCentre(west)).toBeCloseTo(edgeLineAt(bayed), 6);
    expect(lineCentre(east)).toBeCloseTo(edgeLineAt(preset), 6);
  });

  it('is the junction’s own kerb, as it always was, where the arms are no wider', () => {
    const plain = roadTileVertices(0, 0, RoadTier.TwoLane, N | E | W, flatHeightAt, {
      n: RoadTier.TwoLane,
      e: RoadTier.TwoLane,
      s: RoadTier.None,
      w: RoadTier.TwoLane,
    });
    const same = tee(preset, preset);
    expect(same.positions).toEqual(plain.positions);
    expect(same.colors).toEqual(plain.colors);
    for (const dx of [-centre, centre])
      expect(Math.min(...southAt(same, isSidewalk, dx))).toBeCloseTo(coreHalf, 6);
  });
});

describe('roadTileVertices — a lane line that closes into the edge line leaves no stubs beside it', () => {
  it('paints no lane-line dash within a metre of the edge line it is merging into', () => {
    const four = presetProfileForTier(RoadTier.FourLane);
    const two = presetProfileForTier(RoadTier.TwoLane);
    const planFour = markingPlan(four);
    const planTwo = markingPlan(two);
    const halfFour = carriagewayHalfWidthOf(four);
    const halfTwo = carriagewayHalfWidthOf(two);
    const edgeIndex = planFour.solid.reduce(
      (best, l, i) => (l.at > planFour.solid[best]!.at ? i : best),
      0,
    );
    const edgeLo = planFour.solid[edgeIndex]!.at;
    const edgeHi = seamBetween(planFour, planTwo, halfTwo, halfFour).solid[edgeIndex]!;
    const halves: NeighborHalves = {
      n: halfFour,
      e: 0,
      s: halfTwo,
      w: 0,
      plans: { n: planFour, e: null, s: planTwo, w: null },
    };
    let dashes = 0;
    for (let z = 0; z < 12; z++) {
      const { positions, colors } = roadTileVertices(
        0,
        z,
        RoadTier.FourLane,
        N | S,
        flatHeightAt,
        { n: RoadTier.FourLane, e: RoadTier.None, s: RoadTier.TwoLane, w: RoadTier.None },
        undefined,
        halves,
      );
      const pos = toTriples(positions);
      const col = toTriples(colors);
      const centreZ = (z + 0.5) * TILE_METERS;
      for (let i = 0; i + 5 < pos.length; i += 6) {
        if (!isMarkingWhite(col[i] as number[])) continue;
        const quad = pos.slice(i, i + 6);
        const along = quad.map((p) => p[2]!);
        const length = Math.max(...along) - Math.min(...along);
        const across = quad.map((p) => p[0]! - TILE_METERS / 2);
        const mid = (Math.max(...across) + Math.min(...across)) / 2;
        // Paint on the high side of the road, in slices; the edge line's own are on the edge.
        if (length > DASH_PAINT_LENGTH_M + 0.01 || mid < 1) continue;
        const a = (Math.max(...along) + Math.min(...along)) / 2 - centreZ;
        const edge = edgeLo + ((edgeHi - edgeLo) * (a + TILE_METERS / 2)) / TILE_METERS;
        const gap = Math.abs(mid - edge);
        if (gap < 0.1) continue;
        dashes++;
        expect(gap, `tile z=${z}`).toBeGreaterThanOrEqual(1 - 0.05);
      }
    }
    expect(dashes).toBeGreaterThan(0);
  });
});

describe('roadTileVertices — a broken line ends in no sliver at a dead end', () => {
  it('paints no centre dash shorter than 2 ft at the end of the road, whatever its phase', () => {
    const coreHalf = carriagewayHalfWidthMeters(RoadTier.TwoLane);
    // Open ground beyond the end: the cap stands past the tile's edge.
    const halves: NeighborHalves = {
      n: 0,
      e: 0,
      s: coreHalf,
      w: 0,
      open: { n: true, e: true, s: true, w: true },
    };
    const neighbors = { n: RoadTier.None, e: RoadTier.None, s: RoadTier.TwoLane, w: RoadTier.None };
    let seen = 0;
    for (let z = 0; z < 40; z++) {
      const { positions, colors } = roadTileVertices(
        0,
        z,
        RoadTier.TwoLane,
        S,
        flatHeightAt,
        neighbors,
        undefined,
        halves,
      );
      const pos = toTriples(positions);
      const col = toTriples(colors);
      const dashes: number[][] = [];
      for (let i = 0; i + 5 < pos.length; i += 6) {
        if (!isMarkingYellow(col[i] as number[])) continue;
        if (Math.abs((pos[i] as number[])[0]! - TILE_METERS / 2) > 0.2) continue;
        dashes.push(pos.slice(i, i + 6).map((p) => p[2]!));
      }
      if (dashes.length === 0) continue;
      const ends = dashes.map((d) => [Math.min(...d), Math.max(...d)] as const);
      const north = ends.reduce((a, b) => (b[0] < a[0] ? b : a));
      seen++;
      expect(north[1] - north[0], `tile z=${z}`).toBeGreaterThanOrEqual(0.6 - 1e-6);
    }
    expect(seen).toBeGreaterThan(0);
  });
});

describe('roadTileVertices — a plain dead end keeps its kerbs straight to the tile edge', () => {
  const centre = TILE_METERS / 2;
  const coreHalf = carriagewayHalfWidthMeters(RoadTier.TwoLane);
  /** A dead end whose open end faces north, with the ground beyond it free or not. */
  function deadEnd(open: boolean | undefined, mask = S): { positions: number[]; colors: number[] } {
    const halves: NeighborHalves = {
      n: 0,
      e: 0,
      s: coreHalf,
      w: 0,
      ...(open === undefined ? {} : { open: { n: open, e: open, s: open, w: open } }),
    };
    return roadTileVertices(
      0,
      0,
      RoadTier.TwoLane,
      mask,
      flatHeightAt,
      { n: RoadTier.None, e: RoadTier.None, s: RoadTier.TwoLane, w: RoadTier.None },
      undefined,
      halves,
    );
  }
  const zsOf = (geo: { positions: number[] }): number[] =>
    toTriples(geo.positions).map((p) => p[2] as number);
  const sidewalkAt = (
    geo: { positions: number[]; colors: number[] },
    pred: (p: number[]) => boolean,
  ) =>
    toTriples(geo.positions).filter(
      (p, i) => isSidewalk(toTriples(geo.colors)[i] as number[]) && pred(p),
    );

  it('on free ground the flank kerbs reach the tile edge and the cap stands beyond it', () => {
    const geo = deadEnd(true);
    expect(Math.min(...zsOf(geo))).toBeLessThan(-coreHalf + 1);
    const flank = sidewalkAt(
      geo,
      (p) =>
        Math.abs((p[0] as number) - centre - coreHalf) < 1e-6 && Math.abs(p[2] as number) < 1e-6,
    );
    expect(flank.length).toBeGreaterThan(0);
  });

  it('keeps the whole last tile straight: no asphalt arc starts inside the tile', () => {
    const geo = deadEnd(true);
    const arcs = toTriples(geo.positions).filter(
      (p) => (p[2] as number) > 1e-6 && Math.abs((p[0] as number) - centre) > coreHalf + 1e-6 + 2,
    );
    expect(arcs).toEqual([]);
    // Inside the tile every sidewalk vertex stands on the flank line or beyond it.
    const inside = sidewalkAt(
      geo,
      (p) => (p[2] as number) > 1e-6 && (p[2] as number) < centre - coreHalf - 1e-6,
    );
    for (const p of inside)
      expect(Math.abs((p[0] as number) - centre)).toBeGreaterThanOrEqual(coreHalf - 1e-6);
  });

  it('where the ground beyond is taken the road ends square at the tile edge, kerbed across', () => {
    const geo = deadEnd(false);
    expect(Math.min(...zsOf(geo))).toBeGreaterThanOrEqual(-1e-6);
    const xs = sidewalkAt(geo, (p) => Math.abs(p[2] as number) < 1e-6).map((p) => p[0] as number);
    expect(xs.length).toBeGreaterThan(0);
    expect(Math.min(...xs)).toBeLessThan(centre - coreHalf);
    expect(Math.max(...xs)).toBeGreaterThan(centre + coreHalf);
  });

  it('with no ground known it keeps today’s cap inside the tile', () => {
    const geo = deadEnd(undefined);
    expect(Math.min(...zsOf(geo))).toBeGreaterThan(-1e-6);
  });

  it('a lone tile keeps its caps inside the tile whatever lies beyond', () => {
    const open = deadEnd(true, 0);
    const none = deadEnd(undefined, 0);
    expect(open.positions).toEqual(none.positions);
  });
});

describe('roadTileVertices — an avenue dead end ends its median in a nose inside the straight road', () => {
  const coreHalf = carriagewayHalfWidthMeters(RoadTier.Avenue);
  const kerbBand = curbWidthMeters(RoadTier.Avenue);
  /** The z of the median's grass vertices on an avenue dead end facing north (tile edge at z = 0). */
  function medianZs(open: boolean | undefined): number[] {
    const halves: NeighborHalves = {
      n: 0,
      e: 0,
      s: coreHalf,
      w: 0,
      ...(open === undefined ? {} : { open: { n: open, e: open, s: open, w: open } }),
    };
    const geo = roadTileVertices(
      0,
      0,
      RoadTier.Avenue,
      S,
      flatHeightAt,
      { n: RoadTier.None, e: RoadTier.None, s: RoadTier.Avenue, w: RoadTier.None },
      undefined,
      halves,
    );
    const colors = toTriples(geo.colors);
    return toTriples(geo.positions)
      .filter((_, i) => {
        const c = colors[i] as number[];
        return c.every((v, k) => Math.abs(v - (MEDIAN_GRASS_COLOR[k] as number)) < 1e-6);
      })
      .map((p) => p[2] as number);
  }

  it('on open ground the median runs to the tile edge and its nose ends there, inside the cap', () => {
    const zs = medianZs(true);
    expect(zs.length).toBeGreaterThan(0);
    expect(Math.min(...zs)).toBeGreaterThanOrEqual(-1e-6);
    expect(Math.min(...zs)).toBeLessThan(1);
    expect(Math.max(...zs)).toBeGreaterThan(TILE_METERS / 2);
  });

  it('where the ground beyond is taken the nose ends before the square end of the road', () => {
    const zs = medianZs(false);
    expect(zs.length).toBeGreaterThan(0);
    expect(Math.min(...zs)).toBeGreaterThanOrEqual(-1e-6);
    expect(Math.min(...zs)).toBeLessThan(kerbBand + 1);
  });

  it('the open-ground median reaches the edge and the blocked one stops short of it', () => {
    expect(Math.min(...medianZs(true))).toBeLessThan(Math.min(...medianZs(false)) - 1e-6);
  });
});

describe('where a corridor opens a bay, its island and its lines bend and never step', () => {
  const lane = (flow: 'fwd' | 'back') => ({ kind: 'travel' as const, width: 3.6, flow });
  const walk = { kind: 'sidewalk' as const, width: 1.9 };
  const divided = (median: number): RoadProfile => ({
    class: 'divided',
    pieces: [
      walk,
      lane('back'),
      lane('back'),
      lane('back'),
      { kind: 'median', width: median },
      lane('fwd'),
      lane('fwd'),
      lane('fwd'),
      walk,
    ],
  });
  const flow = storedFlow(RoadFlow.South, 'left');
  const half = (median: number): RoadProfile =>
    corridorHalfProfile(worldOrderedProfile(divided(median), flow), 'left');
  const tiers = { n: RoadTier.Avenue, e: RoadTier.None, s: RoadTier.Avenue, w: RoadTier.None };
  const centreX = 4.5 * TILE_METERS;
  const northEdge = 4 * TILE_METERS;
  const southEdge = 5 * TILE_METERS;
  const halves = (extra: Partial<NeighborHalves> = {}): NeighborHalves => ({
    n: 9,
    e: 0,
    s: 9,
    w: 0,
    ...extra,
  });
  const tile = (extra: Partial<NeighborHalves> = {}, own = half(2)) =>
    roadTileVertices(4, 4, RoadTier.Avenue, N | S, flatHeightAt, tiers, own, halves(extra), flow);
  /** The innermost x of the island's concrete edge on the row at `z`, from the tile's centre. */
  const islandLowAt = (v: { positions: number[]; colors: number[] }, z: number): number => {
    const col = toTriples(v.colors);
    const xs = toTriples(v.positions)
      .filter((p, i) => Math.abs(p[2]! - z) < 1e-6 && isConcreteBand(col[i] as number[]))
      .map((p) => p[0]! - centreX);
    return Math.min(...xs);
  };

  it('runs the island from the edges of the island beside it to its own, across the tile', () => {
    const own = islandLowAt(tile(), southEdge);
    const wider = {
      n: { low: own - 0.4, high: own + 20 },
    };
    const bent = tile({ islands: wider });
    expect(islandLowAt(bent, northEdge)).toBeCloseTo(own - 0.4, 3);
    expect(islandLowAt(bent, southEdge)).toBeCloseTo(own, 3);
    const middle = islandLowAt(bent, (northEdge + southEdge) / 2);
    expect(middle).toBeGreaterThan(own - 0.4 + 0.1);
    expect(middle).toBeLessThan(own - 0.1);
  });

  it('meets a narrower island at its own edge, since the wider side is the one that gives', () => {
    const own = islandLowAt(tile(), southEdge);
    const narrower = tile({ islands: { n: { low: own + 0.4, high: own + 20 } } });
    expect(islandLowAt(narrower, northEdge)).toBeCloseTo(own, 3);
  });

  it('keeps the island square where nothing lies beside it, as it always was', () => {
    const plain = tile();
    expect(islandLowAt(plain, northEdge)).toBeCloseTo(islandLowAt(plain, southEdge), 6);
  });

  it('runs the yellow beside the island from the seam value to its own where it ends in a nose', () => {
    // The tile before it carries a wider median, so its yellow lines stand
    // elsewhere; the tile ends in a nose at a junction to the south.
    const next = markingPlan(half(3), flow);
    const yellowAts = next.solid.filter((l) => l.color === 'yellow').map((l) => l.at);
    expect(yellowAts.length).toBeGreaterThan(0);
    const v = tile({
      n: 1,
      junctions: { n: false, e: false, s: true, w: false },
      plans: { n: next, e: null, s: null, w: null },
    });
    const col = toTriples(v.colors);
    const xs = toTriples(v.positions)
      .filter((p, i) => Math.abs(p[2]! - northEdge) < 0.02 && isMarkingYellow(col[i] as number[]))
      .map((p) => p[0]! - centreX);
    expect(xs.length).toBeGreaterThan(0);
    for (const x of xs) {
      expect(Math.min(...yellowAts.map((a) => Math.abs(a - x)))).toBeLessThan(0.1);
    }
  });
});

describe('a taper bends the kerb, footway and edge line across every tile seam', () => {
  const wide = presetProfileForTier(RoadTier.FourLane);
  const centreX = 4.5 * TILE_METERS;
  const LENGTH = 7;
  const step = (remaining: number) => ({
    toward: RoadFlow.South,
    remaining,
    length: LENGTH,
    closed: 7.5,
  });
  /** Half the carriageway the tile `remaining` tiles from the foot lays; the wide road beyond the head, the foot below it. */
  const sectionAt = (remaining: number): RoadProfile =>
    remaining >= LENGTH ? wide : drawnCrossSection(wide, undefined, step(remaining), RoadFlow.None);
  const halfAt = (remaining: number): number => carriagewayHalfWidthOf(sectionAt(remaining));
  const planAt = (remaining: number) => markingPlan(sectionAt(remaining), RoadFlow.None);
  /** The tile `remaining` tiles from the foot, on row `row` of a run heading south. */
  const tileAt = (row: number, remaining: number) =>
    roadTileVertices(
      4,
      row,
      RoadTier.FourLane,
      N | S,
      flatHeightAt,
      { n: RoadTier.FourLane, e: RoadTier.None, s: RoadTier.FourLane, w: RoadTier.None },
      wide,
      {
        n: halfAt(remaining + 1),
        e: 0,
        s: halfAt(remaining - 1),
        w: 0,
        plans: { n: planAt(remaining + 1), e: null, s: planAt(remaining - 1), w: null },
      },
      RoadFlow.None,
      undefined,
      undefined,
      step(remaining),
    );
  /** The outermost x of what satisfies `is` on the row at `z`, from the centreline. */
  const reachAt = (
    v: { positions: number[]; colors: number[] },
    z: number,
    is: (c: number[]) => boolean,
  ): number => {
    const col = toTriples(v.colors);
    return Math.max(
      ...toTriples(v.positions)
        .filter((p, i) => Math.abs(p[2]! - z) < 1e-6 && is(col[i] as number[]))
        .map((p) => Math.abs(p[0]! - centreX)),
    );
  };

  it('has no jog in the footway where one tile hands over to the next', () => {
    for (let remaining = LENGTH - 1; remaining >= 1; remaining--) {
      const row = LENGTH - remaining;
      const seamZ = (row + 1) * TILE_METERS;
      const before = reachAt(tileAt(row, remaining), seamZ, isSidewalk);
      const after = reachAt(tileAt(row + 1, remaining - 1), seamZ, isSidewalk);
      expect(Math.abs(before - after)).toBeLessThan(0.02);
    }
  });

  it('has no jog in the edge line either', () => {
    for (let remaining = LENGTH - 1; remaining >= 1; remaining--) {
      const row = LENGTH - remaining;
      const seamZ = (row + 1) * TILE_METERS;
      const before = reachAt(tileAt(row, remaining), seamZ, isMarkingWhite);
      const after = reachAt(tileAt(row + 1, remaining - 1), seamZ, isMarkingWhite);
      expect(Math.abs(before - after)).toBeLessThan(0.02);
    }
  });
});

describe('the far kerb of a corridor half at a junction meets the approach it follows', () => {
  const lane = (flow: 'fwd' | 'back') => ({ kind: 'travel' as const, width: 3.6, flow });
  const walk = { kind: 'sidewalk' as const, width: 1.9 };
  const arterial: RoadProfile = {
    class: 'arterial',
    pieces: [
      walk,
      lane('back'),
      lane('back'),
      lane('back'),
      lane('fwd'),
      lane('fwd'),
      lane('fwd'),
      walk,
    ],
  };
  const flow = storedFlow(RoadFlow.South, 'left');
  const own = corridorHalfProfile(worldOrderedProfile(arterial, flow), 'left');
  const centreX = 4.5 * TILE_METERS;
  const northEdge = 4 * TILE_METERS;
  const southEdge = 5 * TILE_METERS;
  const tiers = { n: RoadTier.Avenue, e: RoadTier.Avenue, s: RoadTier.Avenue, w: RoadTier.None };
  /** A T whose through arms are the corridor half, the far half standing east. */
  const tee = (shifts?: { n: number; e: number; s: number; w: number }) =>
    roadTileVertices(
      4,
      4,
      RoadTier.Avenue,
      N | E | S,
      flatHeightAt,
      tiers,
      own,
      { n: 9, e: 0, s: 0, w: 0, partner: 'e', ...(shifts ? { shifts } : {}) },
      flow,
    );
  /** How far out the west kerb stands from the tile's centre on the row at `z`. */
  const westKerb = (v: { positions: number[]; colors: number[] }, z: number): number => {
    const col = toTriples(v.colors);
    const xs = toTriples(v.positions)
      .filter((p, i) => Math.abs(p[2]! - z) < 1e-6 && isSidewalk(col[i] as number[]))
      .map((p) => centreX - p[0]!);
    return Math.max(...xs);
  };

  it('stands out where the approach tile put it when that tile is centred elsewhere', () => {
    const flush = tee();
    // The approach's centre lies 1.8 m toward the west of this tile's own.
    const moved = tee({ n: -1.8, e: 0, s: 0, w: 0 });
    expect(westKerb(moved, northEdge)).toBeCloseTo(westKerb(flush, northEdge) + 1.8, 3);
    expect(westKerb(moved, southEdge)).toBeCloseTo(westKerb(flush, southEdge), 3);
  });
});

describe('where a slip road meets the motorway its pavement edge is one line', () => {
  type Geo = { positions: number[]; colors: number[] };
  /** How far the unpainted pavement reaches south (sign 1) or north (-1) at world x. */
  const reachAt = (geo: Geo, x: number, sign: 1 | -1): number => {
    let reach = -Infinity;
    for (let t = 0; t + 2 < geo.positions.length / 3; t += 3) {
      const tri = [0, 1, 2].map((k) => ({
        x: geo.positions[(t + k) * 3]!,
        z: geo.positions[(t + k) * 3 + 2]!,
        c: geo.colors.slice((t + k) * 3, (t + k) * 3 + 3),
      }));
      if (tri.some((v) => isPaint(v.c))) continue;
      for (const [a, b] of [
        [tri[0]!, tri[1]!],
        [tri[1]!, tri[2]!],
        [tri[2]!, tri[0]!],
      ] as const) {
        if ((a.x - x) * (b.x - x) > 0 || a.x === b.x) continue;
        reach = Math.max(reach, (a.z + ((b.z - a.z) * (x - a.x)) / (b.x - a.x)) * sign);
      }
    }
    return reach * sign;
  };
  const plain = carriagewayHalfWidthMeters(RoadTier.Highway);
  const rampHalf = carriagewayHalfWidthMeters(RoadTier.Ramp);
  // An eastbound motorway tile at (0,0) with its auxiliary lane, and the ramp
  // tile south of it (0,1) that joins it, merging or diverging.
  const pair = (merging: boolean): { motorway: Geo; ramp: Geo } => ({
    motorway: roadTileVertices(
      0,
      0,
      RoadTier.Highway,
      E | S | W,
      flatHeightAt,
      { n: RoadTier.None, e: RoadTier.Highway, s: RoadTier.Ramp, w: RoadTier.Highway },
      undefined,
      {
        n: 0,
        e: merging ? TILE_METERS : plain,
        s: rampHalf,
        w: merging ? plain : TILE_METERS,
      },
      RoadFlow.East,
      undefined,
      undefined,
      undefined,
      { side: 1, openness: 1, merging },
      undefined,
      { arm: RoadFlow.South, opens: merging ? RoadFlow.East : RoadFlow.West },
    ),
    ramp: roadTileVertices(
      0,
      1,
      RoadTier.Ramp,
      N | (merging ? W : E),
      flatHeightAt,
      {
        n: RoadTier.Highway,
        e: merging ? RoadTier.None : RoadTier.Ramp,
        s: RoadTier.None,
        w: merging ? RoadTier.Ramp : RoadTier.None,
      },
      undefined,
      undefined,
      RoadFlow.East,
    ),
  });

  it('leaves no step at the merge: the lane closes on the edge the motorway has there', () => {
    const { motorway, ramp } = pair(true);
    const x = TILE_METERS - 0.05;
    expect(reachAt(ramp, x, -1)).toBeCloseTo(reachAt(motorway, x, 1), 1);
  });

  it('leaves no step at the diverge: the lane opens from the edge the motorway has there', () => {
    const { motorway, ramp } = pair(false);
    const x = 0.05;
    expect(reachAt(ramp, x, -1)).toBeCloseTo(reachAt(motorway, x, 1), 1);
  });

  it('keeps the slip road’s own far edge where the tile before it leaves it', () => {
    // At the upstream edge of a merge, and the downstream edge of a diverge, the
    // slip road is its own road: its far kerb is where a plain ramp tile's is.
    const plainRamp = roadTileVertices(
      0,
      1,
      RoadTier.Ramp,
      W | E,
      flatHeightAt,
      undefined,
      undefined,
      undefined,
      RoadFlow.East,
    );
    const merge = pair(true).ramp;
    const diverge = pair(false).ramp;
    expect(reachAt(merge, 0.05, 1)).toBeCloseTo(reachAt(plainRamp, 0.05, 1), 1);
    expect(reachAt(diverge, TILE_METERS - 0.05, 1)).toBeCloseTo(
      reachAt(plainRamp, TILE_METERS - 0.05, 1),
      1,
    );
  });
});

describe('a ramp’s T carries no edge line through the junction box on the side an arm leaves by', () => {
  // The spine runs south, one way, with a stem leaving east: the stem's side
  // is the spine's left. The far side, west, has no approach.
  const geo = roadTileVertices(
    0,
    0,
    RoadTier.Ramp,
    N | S | E,
    flatHeightAt,
    { n: RoadTier.Ramp, e: RoadTier.Ramp, s: RoadTier.Ramp, w: RoadTier.None },
    undefined,
    undefined,
    RoadFlow.South,
  );
  const centre = TILE_METERS / 2;
  const paintAcross = (from: number, to: number): number[][] =>
    (toTriples(geo.positions) as number[][]).filter(
      (p, i) =>
        isPaint(geo.colors.slice(i * 3, i * 3 + 3)) &&
        Math.abs(p[2]! - centre) < 3 &&
        p[0]! - centre > from &&
        p[0]! - centre < to,
    );

  // The stem's own lines begin at its mouth, beyond the box; nothing is
  // painted between the spine's middle and there.
  it('paints nothing through the box on the stem’s side', () => {
    expect(paintAcross(0.5, 5.5)).toEqual([]);
  });
});

describe('a turn tile is a no-passing zone', () => {
  const S = 4;
  /** The radii from the turn's pivot of the yellow paint on a south-east turn, and how far round it each lies. */
  const yellowArc = (tier: RoadTier) => {
    const { positions, colors } = roadTileVertices(0, 0, tier, S | E, flatHeightAt);
    const pts: { r: number; a: number }[] = [];
    for (let i = 0; i < positions.length / 3; i++) {
      if (Math.abs(positions[i * 3 + 1]! - MARK_Y_OFFSET) > 1e-6) continue;
      if (!(colors[i * 3]! > 0.8 && colors[i * 3 + 2]! < 0.4)) continue;
      const dx = positions[i * 3]! - TILE_METERS;
      const dz = positions[i * 3 + 2]! - TILE_METERS;
      pts.push({ r: Math.hypot(dx, dz), a: Math.atan2(-dz, -dx) });
    }
    return pts;
  };

  it('paints two solid yellow lines round a two-lane turn, not a broken one', () => {
    const pts = yellowArc(RoadTier.TwoLane);
    expect(pts.length).toBeGreaterThan(0);
    const mean = pts.reduce((s, p) => s + p.r, 0) / pts.length;
    for (const p of pts) {
      expect(Math.abs(Math.abs(p.r - mean) - 0.22)).toBeLessThan(PAINT_HALF_WIDTH_M + 0.02);
    }
    // Unbroken from one opening of the turn to the other.
    const angles = pts.map((p) => p.a).sort((p, q) => p - q);
    for (let k = 1; k < angles.length; k++) {
      expect((angles[k]! - angles[k - 1]!) * mean).toBeLessThan(1);
    }
    expect((angles[angles.length - 1]! - angles[0]!) * mean).toBeGreaterThan(10);
  });

  it('leaves a four-lane turn’s own solid pair as it was', () => {
    const pts = yellowArc(RoadTier.FourLane);
    const mean = pts.reduce((s, p) => s + p.r, 0) / pts.length;
    for (const p of pts) {
      expect(Math.abs(Math.abs(p.r - mean) - 0.22)).toBeLessThan(PAINT_HALF_WIDTH_M + 0.02);
    }
  });
});

describe('where a gravel track or an alley leaves a street', () => {
  const street = (arm: RoadTier) =>
    roadTileVertices(0, 0, RoadTier.TwoLane, N | E | W, flatHeightAt, {
      n: arm,
      e: RoadTier.TwoLane,
      s: RoadTier.None,
      w: RoadTier.TwoLane,
    });
  type Pt = { x: number; z: number; y: number; c: number[] };
  const points = (geo: { positions: number[]; colors: number[] }): Pt[] =>
    Array.from({ length: geo.positions.length / 3 }, (_, i) => ({
      x: geo.positions[i * 3]! - TILE_METERS / 2,
      y: geo.positions[i * 3 + 1]!,
      z: geo.positions[i * 3 + 2]! - TILE_METERS / 2,
      c: geo.colors.slice(i * 3, i * 3 + 3),
    }));
  const isFootway = (p: Pt): boolean =>
    Math.abs(p.y - CURB_Y_OFFSET) < 1e-6 &&
    SIDEWALK_COLOR.every((v, k) => Math.abs(p.c[k]! - v) < 0.01);

  it('meets the gravel’s edge with the kerb return, leaving no sliver of street', () => {
    const half = TILE_METERS * GRAVEL_HALF_WIDTH_FRACTION;
    const atEdge = points(street(RoadTier.Gravel)).filter(
      (p) => isFootway(p) && Math.abs(p.z + TILE_METERS / 2) < 1e-6,
    );
    expect(atEdge.length).toBeGreaterThan(0);
    for (const side of [-1, 1]) {
      const inner = Math.min(...atEdge.filter((p) => p.x * side > 0).map((p) => Math.abs(p.x)));
      expect(inner).toBeCloseTo(half, 2);
    }
  });

  it('runs the footway unbroken past an alley’s mouth, in its own colour at its own level', () => {
    const half = carriagewayHalfWidthMeters(RoadTier.Alley);
    const pts = points(street(RoadTier.Alley));
    const footway = pts.filter((p) => isFootway(p) && p.z < -4 && p.z > -9);
    // One strip from edge to edge of the tile, with the footway's own surface
    // standing across the mouth.
    expect(Math.min(...footway.map((p) => p.x))).toBeCloseTo(-TILE_METERS / 2, 6);
    expect(Math.max(...footway.map((p) => p.x))).toBeCloseTo(TILE_METERS / 2, 6);
    const spanning = [];
    for (let t = 0; t + 2 < pts.length; t += 3) {
      const tri = pts.slice(t, t + 3);
      if (!tri.every((p) => isFootway(p) && p.z < -3.5 && p.z > -9)) continue;
      if (Math.min(...tri.map((p) => p.x)) < -half && Math.max(...tri.map((p) => p.x)) > half)
        spanning.push(tri);
    }
    // A triangle of the footway reaches clear across the mouth, at the footway's level.
    expect(spanning.length).toBeGreaterThan(0);
    expect(
      pts.some(
        (p) =>
          Math.abs(p.y - ROAD_Y_OFFSET) < 1e-6 &&
          p.z < -4.2 &&
          p.z > -5.5 &&
          Math.abs(p.x) < half &&
          p.c[0] === SIDEWALK_COLOR[0],
      ),
    ).toBe(false);
  });
});

describe('roadTileVertices — a broken centre line meets a turn tile’s solid pair', () => {
  const half = carriagewayHalfWidthOf(presetProfileForTier(RoadTier.TwoLane));
  const beside = (turns: { n?: boolean; s?: boolean }) => {
    const halves: NeighborHalves = {
      n: half,
      e: 0,
      s: half,
      w: 0,
      turns: { n: turns.n === true, e: false, s: turns.s === true, w: false },
    };
    const neighbors: NeighborTiers = {
      n: RoadTier.TwoLane,
      e: RoadTier.None,
      s: RoadTier.TwoLane,
      w: RoadTier.None,
    };
    return roadTileVertices(
      0,
      2,
      RoadTier.TwoLane,
      N | S,
      flatHeightAt,
      neighbors,
      undefined,
      halves,
    );
  };
  /** The north-south extent of the yellow paint on tile row 2, in metres. */
  const yellowReach = (v: { positions: number[]; colors: number[] }): [number, number] => {
    const zs: number[] = [];
    for (let i = 0; i < v.colors.length; i += 3) {
      if (isMarkingYellow(v.colors.slice(i, i + 3))) zs.push(v.positions[i + 2]!);
    }
    return [Math.min(...zs), Math.max(...zs)];
  };
  const TILE_TOP = 2 * TILE_METERS;
  const TILE_BOTTOM = 3 * TILE_METERS;

  it('fills the last gap up to a turn tile, on either end, and only there', () => {
    const plain = yellowReach(beside({}));
    expect(plain[0]).toBeGreaterThan(TILE_TOP + 1);
    expect(plain[1]).toBeLessThan(TILE_BOTTOM - 1);
    expect(yellowReach(beside({ s: true }))[1]).toBeCloseTo(TILE_BOTTOM, 6);
    expect(yellowReach(beside({ s: true }))[0]).toBeCloseTo(plain[0], 6);
    expect(yellowReach(beside({ n: true }))[0]).toBeCloseTo(TILE_TOP, 6);
    expect(yellowReach(beside({ n: true }))[1]).toBeCloseTo(plain[1], 6);
  });

  it('keeps every dash that is not the last, at the pattern’s own phase', () => {
    const plain = beside({});
    const joined = beside({ s: true });
    // Dashes lie on the centre line; the pair beside the turn lies 0.22 m either side of it.
    const dashes = (v: { positions: number[]; colors: number[] }): number => {
      let vertices = 0;
      for (let i = 0; i < v.colors.length; i += 3) {
        if (isMarkingYellow(v.colors.slice(i, i + 3)) && Math.abs(v.positions[i]! - 10) < 0.1) {
          vertices++;
        }
      }
      return vertices / 6;
    };
    expect(dashes(joined)).toBeGreaterThan(0);
    expect(dashes(joined)).toBe(dashes(plain));
    // And the pair is there: two more lines of paint, no more.
    expect(countWhere(joined.colors, isMarkingYellow) / 6).toBe(dashes(plain) + 2);
  });

  it('leaves a one-way road, which paints no yellow centre line, as it was', () => {
    const halves: NeighborHalves = {
      n: half,
      e: 0,
      s: half,
      w: 0,
      turns: { n: false, e: false, s: true, w: false },
    };
    const neighbors: NeighborTiers = {
      n: RoadTier.OneWay,
      e: RoadTier.None,
      s: RoadTier.OneWay,
      w: RoadTier.None,
    };
    const flow = RoadFlow.South;
    const withTurn = roadTileVertices(
      0,
      2,
      RoadTier.OneWay,
      S | N,
      flatHeightAt,
      neighbors,
      undefined,
      halves,
      flow,
    );
    const without = roadTileVertices(
      0,
      2,
      RoadTier.OneWay,
      S | N,
      flatHeightAt,
      neighbors,
      undefined,
      { ...halves, turns: undefined },
      flow,
    );
    expect(withTurn.positions).toEqual(without.positions);
  });
});

describe('roadTileVertices — the kerb face under every footway edge', () => {
  /** The triangles of a mesh whose three vertices are vertical-walled: no horizontal extent across the face. */
  function faces(v: {
    positions: number[];
  }): Array<{ x: number; z: number; nx: number; nz: number }> {
    const out: Array<{ x: number; z: number; nx: number; nz: number }> = [];
    const p = v.positions;
    for (let i = 0; i < p.length; i += 9) {
      const ax = p[i + 3]! - p[i]!;
      const ay = p[i + 4]! - p[i + 1]!;
      const az = p[i + 5]! - p[i + 2]!;
      const bx = p[i + 6]! - p[i]!;
      const by = p[i + 7]! - p[i + 1]!;
      const bz = p[i + 8]! - p[i + 2]!;
      const nx = ay * bz - az * by;
      const ny = az * bx - ax * bz;
      const nz = ax * by - ay * bx;
      const len = Math.hypot(nx, ny, nz);
      if (len < 1e-9 || Math.abs(ny / len) > 0.1) continue;
      out.push({
        x: (p[i]! + p[i + 3]! + p[i + 6]!) / 3,
        z: (p[i + 2]! + p[i + 5]! + p[i + 8]!) / 3,
        nx: nx / len,
        nz: nz / len,
      });
    }
    return out;
  }

  it('closes the step from the carriageway up to a straight footway, facing the road', () => {
    const cx = 3 * TILE_METERS + TILE_METERS / 2;
    const half = TILE_METERS * TWO_LANE_HALF_WIDTH_FRACTION;
    const v = roadTileVertices(3, 5, RoadTier.TwoLane, N | S, flatHeightAt);
    const walls = faces(v);
    for (const side of [-1, 1]) {
      const here = walls.filter((w) => Math.abs(w.x - (cx + side * half)) < 1e-6);
      expect(here.length).toBeGreaterThan(0);
      // It spans the step, and its front faces the carriageway, not the footway.
      for (const w of here) expect(Math.sign(w.nx)).toBe(-side);
      const ys: number[] = [];
      for (let i = 0; i < v.positions.length; i += 3) {
        if (Math.abs(v.positions[i]! - (cx + side * half)) < 1e-6) ys.push(v.positions[i + 1]!);
      }
      expect(Math.min(...ys)).toBeCloseTo(ROAD_Y_OFFSET, 6);
      expect(Math.max(...ys)).toBeCloseTo(CURB_Y_OFFSET, 6);
    }
  });

  it('lays no face on a road with no footway', () => {
    expect(faces(roadTileVertices(3, 5, RoadTier.Gravel, N | S, flatHeightAt))).toEqual([]);
  });

  it('closes a crossroads’ kerb returns too', () => {
    expect(
      faces(roadTileVertices(3, 5, RoadTier.TwoLane, N | E | S | W, flatHeightAt)).length,
    ).toBeGreaterThan(8);
  });
});

describe('a tram street keeps its rails unbroken across the seam where a turn bay opens', () => {
  const plain = presetProfileForTier(RoadTier.Tram);
  const bay = withTurnPocket(plain, 1, 1);
  const centreX = 4.5 * TILE_METERS;
  const isRail = (c: readonly number[]): boolean =>
    c.every((v, i) => Math.abs(v - TRAM_RAIL_COLOR[i]!) < 1e-6);
  const tileOf = (row: number, own: RoadProfile, toward: RoadProfile, towardSide: 'n' | 's') => {
    const next = markingPlan(toward, RoadFlow.None);
    const plans = {
      n: towardSide === 'n' ? next : null,
      e: null,
      s: towardSide === 's' ? next : null,
      w: null,
    };
    const half = carriagewayHalfWidthOf(toward);
    return roadTileVertices(
      4,
      row,
      RoadTier.Tram,
      N | S,
      flatHeightAt,
      { n: RoadTier.Tram, e: RoadTier.None, s: RoadTier.Tram, w: RoadTier.None },
      own,
      {
        n: towardSide === 'n' ? half : 0,
        e: 0,
        s: towardSide === 's' ? half : 0,
        w: 0,
        plans,
      },
    );
  };
  /** Sorted rail offsets from the centreline of the rails on the row at `z`. */
  const railsAt = (v: { positions: number[]; colors: number[] }, z: number): number[] => {
    const col = toTriples(v.colors);
    const xs = toTriples(v.positions)
      .filter((p, i) => Math.abs(p[2]! - z) < 1e-6 && isRail(col[i] as number[]))
      .map((p) => Math.round((p[0]! - centreX) * 1000) / 1000);
    return [...new Set(xs)].sort((a, b) => a - b);
  };

  it('moves a tram lane when the bay opens, so the seam has something to bend', () => {
    expect(bay).not.toBeNull();
    const centres = (p: RoadProfile): number[] =>
      markingPlan(p, RoadFlow.None)
        .bands.filter((b) => b.kind === 'tram')
        .map((b) => (b.from + b.to) / 2);
    expect(centres(bay!)).not.toEqual(centres(plain));
  });

  it('lays each rail at the same offset on both sides of the seam, in either order', () => {
    const seamZ = 5 * TILE_METERS;
    // A plain tile before the bay's tile, and the bay's tile before a plain one.
    const plainThenBay = [
      railsAt(tileOf(4, plain, bay!, 's'), seamZ),
      railsAt(tileOf(5, bay!, plain, 'n'), seamZ),
    ];
    const bayThenPlain = [
      railsAt(tileOf(4, bay!, plain, 's'), seamZ),
      railsAt(tileOf(5, plain, bay!, 'n'), seamZ),
    ];
    for (const [leaving, arriving] of [plainThenBay, bayThenPlain]) {
      expect(leaving!.length).toBeGreaterThan(0);
      expect(arriving!.length).toBe(leaving!.length);
      leaving!.forEach((at, i) => expect(Math.abs(at - arriving![i]!)).toBeLessThan(0.05));
    }
  });
});

describe('roadTileVertices — one arrow set per tile, edge lines on a cap, bend dash phase', () => {
  const isWhite = (colors: readonly number[], i: number): boolean =>
    colors[i]! > 0.9 && colors[i + 1]! > 0.9 && colors[i + 2]! > 0.9;

  /** White paint inside the one-way lanes' arrow zone, a tile's middle third (lane centres at 8.1 and 11.9). */
  const runArrowPaint = (x: number, z: number, toward: boolean): number => {
    const { positions, colors } = roadTileVertices(
      x,
      z,
      RoadTier.OneWay,
      N | S,
      flatHeightAt,
      undefined,
      undefined,
      undefined,
      RoadFlow.South,
      undefined,
      toward
        ? {
            toward: RoadFlow.South,
            allowed: DEFAULT_ALLOWED,
            openness: 1,
            laneAllowed: 0,
            distance: 0,
            pocket: false,
          }
        : undefined,
    );
    let n = 0;
    for (let i = 0; i < colors.length; i += 3) {
      const lx = positions[i]! - x * TILE_METERS;
      const lz = positions[i + 2]! - z * TILE_METERS;
      if (isWhite(colors, i) && Math.abs(lz - 10) < 2.5 && Math.abs(Math.abs(lx - 10) - 1.9) < 0.7)
        n++;
    }
    return n;
  };

  it('lays no run arrow on a one-way approach tile, where the junction arrows stand', () => {
    expect(isArrowTile(3)).toBe(true);
    expect(runArrowPaint(3, 3, false)).toBeGreaterThan(0);
    expect(runArrowPaint(3, 3, true)).toBe(0);
  });

  it('wraps a symmetric road end with its edge lines but stops a motorway pair square at the cap', () => {
    const farthest = (tier: RoadTier): number => {
      const { positions, colors } = roadTileVertices(0, 0, tier, N, flatHeightAt);
      let max = -Infinity;
      for (let i = 0; i < colors.length; i += 3) {
        const white = isWhite(colors, i);
        const yellow =
          colors[i]! > 0.85 &&
          colors[i + 1]! > 0.6 &&
          colors[i + 1]! < 0.85 &&
          colors[i + 2]! < 0.35;
        if (white || yellow) max = Math.max(max, positions[i + 2]!);
      }
      return max;
    };
    expect(farthest(RoadTier.Avenue)).toBeGreaterThan(TILE_METERS);
    for (const tier of [RoadTier.Highway, RoadTier.Ramp]) {
      expect(farthest(tier)).toBeLessThan(TILE_METERS);
    }
  });

  it('starts a grid turn tile white lane dashes in the phase of the run before it, not on a fresh dash', () => {
    // Tile (4,4) joined north and east: its arc leaves the north edge at world z=80, 6.8 m into a 12.2 m
    // pattern, which is a gap, so the lane line holds no paint at the edge.
    const { positions, colors } = roadTileVertices(4, 4, RoadTier.FourLane, N | E, flatHeightAt);
    const arcStarts: number[] = [];
    for (let i = 0; i < colors.length; i += 3) {
      if (!isWhite(colors, i)) continue;
      const lx = positions[i]! - 4.5 * TILE_METERS;
      const lz = positions[i + 2]! - 4.5 * TILE_METERS;
      const r = Math.hypot(lx - 10, lz + 10);
      if (r > 4 && r < 8) arcStarts.push(r * Math.atan2(lz + 10, 10 - lx));
    }
    expect(arcStarts.length).toBeGreaterThan(0);
    expect(Math.min(...arcStarts)).toBeGreaterThan(3);
  });
});
