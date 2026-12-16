import * as THREE from 'three';
import { describe, expect, it } from 'vitest';
import { castsShadow } from './scene';
import {
  CANTILEVER_FACE_Z,
  computeBoxPlacements,
  computeManholePlacements,
  computeMeterPlacements,
  computeSignPlacements,
  computeTramPolePlacements,
  FurnitureRoadTile,
  kerbFacingYaw,
  MANHOLE_LIFT,
  METER_KERB_CLEARANCE_M,
  RoadFurnitureRenderer,
  signalLensOffset,
  signalYaw,
  signWorldTransform,
} from './roadfurniture';
import type { SignPlacement } from './roadfurniture';
import { tileToWorld } from '../shared/constants';
import { RoadFlow, RoadTier, stepForFlow, storedFlow } from '../shared/types';
import type { JunctionControl, RoadProfile } from '../shared/types';
import {
  carriagewayHalfWidthMeters,
  isArrowTile,
  ROAD_Y_OFFSET,
  SIDEWALK_WIDTH_M,
} from './roadsmesh';
import { SIGNAL_CYCLE_S } from '../shared/junction';
import {
  carriagewayHalfWidthOf,
  carriagewayShiftOf,
  carriagewayWidth,
  composeProfile,
  corridorHalfProfile,
  NO_EDITS,
  pieceAtOffset,
  presetProfileForTier,
  withTurnPocket,
} from '../shared/roadprofile';
import { MAIN_PAIR_OFFSET_M, mainLinesOf } from '../shared/mainlines';
import { TILE_METERS } from '../shared/constants';

const flatHeightAt = (): number => 0;

describe('kerb props stand at the tile’s own edge', () => {
  it('a meter on a two-lane with parking lanes sits at the 12 m carriageway’s kerb, not the preset’s', () => {
    const parked: RoadProfile = {
      class: 'local',
      pieces: [
        { kind: 'sidewalk', width: 1.875 },
        { kind: 'parking', width: 2.25 },
        { kind: 'travel', width: 3.75, flow: 'back' },
        { kind: 'travel', width: 3.75, flow: 'fwd' },
        { kind: 'parking', width: 2.25 },
        { kind: 'sidewalk', width: 1.875 },
      ],
    };
    const run = (profile?: RoadProfile): FurnitureRoadTile[] =>
      Array.from({ length: 40 }, (_, i) => ({ x: i, z: 10, tier: RoadTier.TwoLane, profile }));
    const preset = computeMeterPlacements(run());
    const composed = computeMeterPlacements(run(parked));
    expect(preset.length).toBeGreaterThan(0);
    expect(composed.length).toBe(preset.length);
    // A meter stands at the KERB FACE of its own carriageway — beside the bay
    // it charges for — so what changes with the cross-section is the edge it
    // measures from, not the small clearance behind it.
    for (const m of preset) expect(m.lateralOffset).toBeCloseTo(3.75 + METER_KERB_CLEARANCE_M, 6);
    for (const m of composed) expect(m.lateralOffset).toBeCloseTo(6 + METER_KERB_CLEARANCE_M, 6);
    // And it stands ON the footway, never out at its back edge or in the road.
    for (const m of composed) {
      expect(m.lateralOffset).toBeGreaterThan(6);
      expect(m.lateralOffset).toBeLessThan(6 + SIDEWALK_WIDTH_M);
    }
    // A manhole stays inside the carriageway it belongs to, whichever width that is.
    for (const h of computeManholePlacements(run(parked))) {
      expect(Math.abs(h.lateral)).toBeLessThan(6);
    }
  });
});

describe('a meter stands beside the bay it charges for', () => {
  const street = (parkLow: boolean, parkHigh: boolean): RoadProfile => ({
    class: 'local',
    pieces: [
      { kind: 'sidewalk', width: 1.875 },
      ...(parkLow ? [{ kind: 'parking' as const, width: 2.25 }] : []),
      { kind: 'travel', width: 3.75, flow: 'back' },
      { kind: 'travel', width: 3.75, flow: 'fwd' },
      ...(parkHigh ? [{ kind: 'parking' as const, width: 2.25 }] : []),
      { kind: 'sidewalk', width: 1.875 },
    ],
  });
  const sidesOf = (profile: RoadProfile, orientation: 'ew' | 'ns'): Set<number> => {
    const tiles = strip(10, 0, 60, orientation, RoadTier.TwoLane).map((t) => ({ ...t, profile }));
    const meters = computeMeterPlacements(tiles);
    expect(meters.length).toBeGreaterThan(0);
    return new Set(meters.map((m) => m.side));
  };

  it('on the only side that has parking', () => {
    for (const o of ['ew', 'ns'] as const) {
      expect(sidesOf(street(false, true), o), o).toEqual(new Set([1]));
      expect(sidesOf(street(true, false), o), o).toEqual(new Set([-1]));
    }
  });

  it('on either side where both have it', () => {
    expect(sidesOf(street(true, true), 'ew')).toEqual(new Set([-1, 1]));
  });

  it('never beside what a turn bay leaves of a parking lane along its taper', () => {
    // Parking and bike lanes both sides: the bay half open takes part of the
    // high side's lane, and the strip it leaves is no bay to charge for.
    const parked = composeProfile(presetProfileForTier(RoadTier.TwoLane), {
      ...NO_EDITS,
      parking: 'both',
      bike: 'both',
    });
    const tapered = withTurnPocket(parked, 1, 0.5)!;
    const strip = tapered.pieces.filter((p) => p.kind === 'parking');
    expect(strip).toHaveLength(2);
    expect(strip[1]!.width).toBeLessThan(2.25);
    expect(sidesOf(tapered, 'ew')).toEqual(new Set([-1]));
    const onlyStrip: RoadProfile = {
      ...tapered,
      pieces: tapered.pieces.filter((p) => p !== strip[0]),
    };
    const tiles = Array.from({ length: 60 }, (_, i) => ({
      x: i,
      z: 10,
      tier: RoadTier.TwoLane,
      profile: onlyStrip,
    }));
    expect(computeMeterPlacements(tiles)).toEqual([]);
  });
});

/** Builds a straight run of same-tier tiles, horizontal (fixed z) or vertical (fixed x). */
function strip(
  fixed: number,
  from: number,
  to: number,
  orientation: 'ew' | 'ns',
  tier?: RoadTier,
): FurnitureRoadTile[] {
  const tiles: FurnitureRoadTile[] = [];
  for (let v = from; v <= to; v++) {
    const base = orientation === 'ew' ? { x: v, z: fixed } : { x: fixed, z: v };
    tiles.push(tier === undefined ? base : { ...base, tier });
  }
  return tiles;
}

/**
 * Four ramp tiles that leave a motorway: they run `flow` from `at` along the
 * road, on the row or column `beside`, so the motorway tile before `at` has an
 * exit ahead for a gantry to announce.
 */
function exitRamp(
  flow: RoadFlow,
  at: number,
  beside: number,
  extra: Partial<FurnitureRoadTile> = {},
): FurnitureRoadTile[] {
  const { dx, dz } = stepForFlow(flow);
  return [0, 1, 2, 3].map((k) => ({
    x: dx === 0 ? beside : at + dx * k,
    z: dx === 0 ? at + dz * k : beside,
    tier: RoadTier.Ramp,
    flow,
    ...extra,
  }));
}

/** A few parallel two-lane streets — enough tiles that every prop layer fires. */
function representativeGrid(): FurnitureRoadTile[] {
  const tiles: FurnitureRoadTile[] = [];
  for (const z of [0, 4, 8]) tiles.push(...strip(z, 0, 19, 'ew', RoadTier.TwoLane));
  return tiles;
}

/**
 * A plus with arms of length two — the distance-1 tiles are the approaches —
 * under whatever control the sim has put on the middle of it.
 */
const controlledPlus = (
  control: JunctionControl | undefined,
  tier: RoadTier = RoadTier.TwoLane,
  armTier: RoadTier = tier,
): FurnitureRoadTile[] => [
  { x: 0, z: 0, tier, control },
  { x: 1, z: 0, tier },
  { x: 2, z: 0, tier },
  { x: -1, z: 0, tier },
  { x: -2, z: 0, tier },
  { x: 0, z: 1, tier: armTier },
  { x: 0, z: 2, tier: armTier },
  { x: 0, z: -1, tier: armTier },
  { x: 0, z: -2, tier: armTier },
];

const PAVED_TIERS = [
  RoadTier.TwoLane,
  RoadTier.Avenue,
  RoadTier.Highway,
  RoadTier.Alley,
  RoadTier.OneWay,
  RoadTier.FourLane,
];

describe('road-furniture placement (pure)', () => {
  it('is deterministic: repeated calls on the same tiles give identical placements', () => {
    const tiles = strip(0, 0, 20, 'ew', RoadTier.TwoLane);
    expect(computeManholePlacements(tiles)).toEqual(computeManholePlacements(tiles));
    expect(computeBoxPlacements(tiles)).toEqual(computeBoxPlacements(tiles));
    expect(computeMeterPlacements(tiles)).toEqual(computeMeterPlacements(tiles));
    expect(computeSignPlacements(tiles)).toEqual(computeSignPlacements(tiles));
  });

  it('is order-independent for manholes: shuffled input yields the same placement set', () => {
    const ordered = strip(0, 0, 20, 'ew', RoadTier.TwoLane);
    const shuffled = [...ordered].reverse();
    const key = (p: { x: number; z: number }): string => `${p.x},${p.z}`;
    const a = new Set(computeManholePlacements(ordered).map(key));
    const b = new Set(computeManholePlacements(shuffled).map(key));
    expect(a).toEqual(b);
  });

  it('lays no manhole on a tile that carries a one-way lane arrow, on either axis', () => {
    for (const orientation of ['ew', 'ns'] as const) {
      // Row 0 puts every cover tile on an arrow tile; row 1 keeps some off one.
      expect(computeManholePlacements(strip(0, 0, 60, orientation, RoadTier.OneWay))).toEqual([]);
      const placed = computeManholePlacements(strip(1, 0, 60, orientation, RoadTier.OneWay));
      expect(placed.length).toBeGreaterThan(0);
      for (const p of placed) expect(isArrowTile(orientation === 'ew' ? p.x : p.z)).toBe(false);
    }
  });

  it('places no manholes on gravel', () => {
    expect(computeManholePlacements(strip(0, 0, 20, 'ew', RoadTier.Gravel))).toEqual([]);
  });

  it('places no meters on Avenue, Highway, Gravel, or Alley (only curb-parking tiers)', () => {
    for (const tier of [RoadTier.Avenue, RoadTier.Highway, RoadTier.Gravel, RoadTier.Alley]) {
      expect(computeMeterPlacements(strip(0, 0, 20, 'ew', tier))).toEqual([]);
    }
  });

  it('places no boxes on gravel or alley (no curb)', () => {
    for (const tier of [RoadTier.Gravel, RoadTier.Alley]) {
      expect(computeBoxPlacements(strip(0, 0, 20, 'ew', tier))).toEqual([]);
    }
  });

  it('places no pavement clutter on a ramp, which has a shoulder and no footway', () => {
    const ramp = strip(0, 0, 30, 'ew', RoadTier.Ramp).map((t) => ({ ...t, flow: RoadFlow.East }));
    expect(computeBoxPlacements(ramp)).toEqual([]);
    expect(computeMeterPlacements(ramp)).toEqual([]);
  });

  it('places no signs on gravel or alley (no curb)', () => {
    for (const tier of [RoadTier.Gravel, RoadTier.Alley]) {
      expect(computeSignPlacements(strip(0, 0, 20, 'ew', tier))).toEqual([]);
    }
  });

  it('lays every cover over a sewer of its road, in a plain lane, in a line down the run', () => {
    for (const tier of PAVED_TIERS) {
      const profile = presetProfileForTier(tier);
      const sewers = mainLinesOf(profile)
        .filter((l) => l.flow === 'sewer')
        .map((l) => l.offset);
      const manholes = computeManholePlacements(strip(0, 0, 40, 'ew', tier));
      // One line of covers over each sewer the road has, in lines that never wander.
      expect(new Set(manholes.map((m) => m.lateral)).size).toBeLessThanOrEqual(sewers.length);
      for (const m of manholes) {
        expect(sewers).toContain(m.lateral);
        const lane = pieceAtOffset(profile, m.lateral - carriagewayShiftOf(profile));
        expect(lane?.kind).toBe('travel');
        expect(lane?.tram).not.toBe(true);
        expect(lane?.bay).not.toBe(true);
      }
    }
  });

  it('lays one line of covers down the middle of a narrow road and a line over each side’s sewer on a wide one', () => {
    // Row 1: on row 0 every cover tile of a one-way road carries a lane arrow.
    const lines = (tier: RoadTier): number[] =>
      [
        ...new Set(computeManholePlacements(strip(1, 0, 80, 'ew', tier)).map((m) => m.lateral)),
      ].sort((a, b) => a - b);
    expect(lines(RoadTier.TwoLane)).toEqual([MAIN_PAIR_OFFSET_M]);
    expect(lines(RoadTier.OneWay)).toEqual([MAIN_PAIR_OFFSET_M]);
    for (const tier of [RoadTier.Avenue, RoadTier.FourLane]) {
      const both = lines(tier);
      expect(both).toHaveLength(2);
      expect(both[0]).toBeCloseTo(-both[1]!, 9);
      // Each well clear of the road's middle, and so of any median.
      expect(both[1]).toBeGreaterThan(4);
    }
  });

  it('lays a corridor half’s covers over its outer sewer only, none on the edge the halves share', () => {
    const whole = composeProfile(presetProfileForTier(RoadTier.Avenue), { ...NO_EDITS, lanes: 3 });
    const half = (which: 'left' | 'right', z: number): FurnitureRoadTile[] =>
      Array.from({ length: 60 }, (_, i) => ({
        x: i,
        z,
        tier: RoadTier.Avenue,
        profile: corridorHalfProfile(whole, which),
        flow: storedFlow(RoadFlow.East, which),
      }));
    const lowHalf = computeManholePlacements(half('left', 10));
    const highHalf = computeManholePlacements(half('right', 11));
    expect(lowHalf.length).toBeGreaterThan(0);
    expect(highHalf.length).toBeGreaterThan(0);
    expect(new Set(lowHalf.map((m) => m.lateral)).size).toBe(1);
    expect(new Set(highHalf.map((m) => m.lateral)).size).toBe(1);
    // The low half's cover lies on its low side, the high half's on its high side.
    expect(lowHalf[0]!.lateral).toBeLessThan(0);
    expect(highHalf[0]!.lateral).toBeGreaterThan(0);
  });

  it('spaces covers a sewer run apart, not one on every few tiles', () => {
    const manholes = computeManholePlacements(strip(0, 0, 40, 'ew', RoadTier.TwoLane));
    const xs = [...new Set(manholes.map((m) => m.x))].sort((a, b) => a - b);
    expect(xs.length).toBeGreaterThan(1);
    const gaps = xs.slice(1).map((x, i) => x - xs[i]!);
    for (const gap of gaps) expect(gap).toBe(gaps[0]);
    // 400 ft is the longest a maintenance standard allows between accesses, and
    // the covers go as far apart as that permits — checked in metres, so the
    // spacing has to stay real when the tile is resized rather than keeping a
    // tile count that quietly stops meaning the same distance.
    const spacing = gaps[0]! * TILE_METERS;
    expect(spacing).toBeLessThanOrEqual(121.92);
    expect(spacing + TILE_METERS).toBeGreaterThan(121.92);
  });

  it('selects the expected periodic tiles for meter pairs along a straight run', () => {
    const meters = computeMeterPlacements(strip(0, 0, 20, 'ew', RoadTier.TwoLane)); // z=0
    const xs = [...new Set(meters.map((m) => m.x))].sort((a, b) => a - b);
    expect(xs).toEqual([0, 5, 10, 15, 20]); // (x+0) % 5 === 0
    expect(meters.length).toBe(xs.length * 2); // two meters per selected tile
  });

  it('offsets the two meters of a pair to opposite sides of the tile center along the run', () => {
    const meters = computeMeterPlacements(strip(0, 0, 5, 'ew', RoadTier.TwoLane));
    const alongs = meters.filter((m) => m.x === 5).map((m) => m.along);
    expect(alongs).toEqual([3, -3]);
  });

  it('signs a street held apart from the one it ends against as the dead end it is', () => {
    // A stem running south from the side of a street at (0, 0).
    const street = strip(0, -3, 3, 'ew', RoadTier.TwoLane);
    const stem = strip(0, 1, 3, 'ns', RoadTier.TwoLane);
    const deadEndAt = (tiles: FurnitureRoadTile[], z: number): boolean =>
      computeSignPlacements(tiles).some((s) => s.x === 0 && s.z === z && s.type === 'nothrough');
    expect(deadEndAt([...street, ...stem], 1)).toBe(false);
    const apart = [
      ...street.map((t) => (t.x === 0 ? { ...t, apart: 4 } : t)),
      ...stem.map((t) => (t.z === 1 ? { ...t, apart: 1 } : t)),
    ];
    expect(deadEndAt(apart, 1)).toBe(true);
    expect(deadEndAt(apart, 3)).toBe(true);
  });

  it("marks a dead-end tile (exactly one road neighbor) 'nothrough' and nothing else", () => {
    // (5,5)-(6,5)-(7,5): the two endpoints are dead ends, the middle is a plain run.
    const signs = computeSignPlacements(strip(5, 5, 7, 'ew', RoadTier.TwoLane));
    expect(signs.every((s) => s.type === 'nothrough')).toBe(true);
    expect(signs.filter((s) => s.x === 5).length).toBe(1); // exactly one on the dead end
    expect(signs.filter((s) => s.x === 7).length).toBe(1);
    expect(signs.some((s) => s.x === 6)).toBe(false); // middle run earns nothing
  });

  const APPROACHES = [
    [1, 0],
    [-1, 0],
    [0, 1],
    [0, -1],
  ] as const;

  const signAt =
    (signs: readonly { x: number; z: number; type: string }[]) =>
    (x: number, z: number): string | undefined =>
      signs.find((s) => s.x === x && s.z === z)?.type;

  it('signs nothing at a crossroads the sim has left uncontrolled', () => {
    // Two quiet streets crossing really do meet on sight lines; a board there
    // would be a board no highway authority put up.
    const signs = computeSignPlacements(controlledPlus(undefined));
    expect(signs.filter((s) => s.type === 'stop' || s.type === 'giveway')).toEqual([]);
    expect(signs.filter((s) => s.type === 'signal')).toEqual([]);
  });

  it('puts a stop board on every approach to an all-way stop', () => {
    const signs = computeSignPlacements(controlledPlus('allWayStop'));
    const at = signAt(signs);
    for (const [x, z] of APPROACHES) expect(at(x, z)).toBe('stop');
    expect(signs.some((s) => s.x === 0 && s.z === 0)).toBe(false); // the junction itself: no sign
  });

  it('puts a signal head on every approach to a signalised junction', () => {
    const signs = computeSignPlacements(controlledPlus('signal', RoadTier.Avenue));
    const at = signAt(signs);
    for (const [x, z] of APPROACHES) expect(at(x, z)).toBe('signal');
  });

  it('hangs each lit lens on the mast it belongs to, not beside it', () => {
    // A signal is a control board, and a control board is placed at the STOP
    // LINE by an explicit world offset rather than by the kerb rule. The mast
    // honoured that offset and the lit lens worked its own position out from
    // the kerb rule instead, so every lens hung in the air metres from its own
    // head. Both read one transform now, and this is what says so.
    const signals = computeSignPlacements(controlledPlus('signal', RoadTier.Avenue)).filter(
      (s) => s.type === 'signal',
    );
    expect(signals.length).toBeGreaterThan(0);
    for (const s of signals) {
      // The offset is what made them disagree, so a signal that does not carry
      // one would not exercise the bug at all.
      expect(s.worldOffsetX, 'a signal stands at the stop line').toBeDefined();
      const t = signWorldTransform(s);
      expect(t.x).toBeCloseTo(tileToWorld(s.x) + s.worldOffsetX!, 9);
      expect(t.z).toBeCloseTo(tileToWorld(s.z) + s.worldOffsetZ!, 9);
      expect(t.yaw).toBeCloseTo(s.yaw!, 9);
    }
  });

  it('reaches the head out over the lanes it holds, not to the kerb and no further', () => {
    // The art spec calls it "a mast with a short arm reaching over the
    // carriageway". The mast stood where a flat board stands — at the BACK of
    // the footway — so the 1.9 m arm was used up crossing the paving and the
    // head arrived at the kerb line with 3 cm to spare. It stands at the kerb
    // face now, and the arm is spent where it is supposed to be.
    const signals = computeSignPlacements(controlledPlus('signal', RoadTier.Avenue)).filter(
      (s) => s.type === 'signal',
    );
    expect(signals.length).toBeGreaterThan(0);
    const half = carriagewayHalfWidthMeters(RoadTier.Avenue);
    for (const s of signals) {
      const { x, z, yaw } = signWorldTransform(s);
      const local = signalLensOffset('red');
      const head = {
        x: x + local.x * Math.cos(yaw) + local.z * Math.sin(yaw),
        z: z - local.x * Math.sin(yaw) + local.z * Math.cos(yaw),
      };
      // Measured across the road the arm reaches over, from its centreline.
      const centre = s.axis === 'x' ? tileToWorld(s.x) : tileToWorld(s.z);
      const mast = Math.abs((s.axis === 'x' ? x : z) - centre);
      const reach = Math.abs((s.axis === 'x' ? head.x : head.z) - centre);
      expect(mast, 'the mast stands outside the kerb').toBeGreaterThan(half);
      expect(reach, 'the head hangs inside it').toBeLessThan(half);
      // And by a real margin, not by the three centimetres it used to clear.
      expect(half - reach).toBeGreaterThan(1);
    }
  });

  it('signs only the road that gives way at a minor-road stop', () => {
    // A two-lane side street crossing a four-lane one: the four-lane runs
    // through and is not signed, the side street stops.
    const signs = computeSignPlacements(
      controlledPlus('stop', RoadTier.FourLane, RoadTier.TwoLane),
    );
    const at = signAt(signs);
    expect(at(0, 1)).toBe('stop');
    expect(at(0, -1)).toBe('stop');
    expect(at(1, 0)).toBeUndefined();
    expect(at(-1, 0)).toBeUndefined();
  });

  it('gives way rather than stopping where the sim only warranted a give-way', () => {
    const signs = computeSignPlacements(
      controlledPlus('yield', RoadTier.FourLane, RoadTier.TwoLane),
    );
    const at = signAt(signs);
    expect(at(0, 1)).toBe('giveway');
    expect(at(1, 0)).toBeUndefined();
  });

  it('gives way at every entry to a roundabout, which is the one place it may', () => {
    const signs = computeSignPlacements(controlledPlus('roundabout'));
    const at = signAt(signs);
    for (const [x, z] of APPROACHES) expect(at(x, z)).toBe('giveway');
  });

  it('stands nothing on a compact roundabout’s ring, and a give-way on every road into it', () => {
    const t = RoadTier.TwoLane;
    // The block from (0, 0) to (1, 1); three of its corners have a road into
    // them, so they are junctions the sim controls, and the fourth is a bend.
    const corner = (x: number, z: number, junction: boolean): FurnitureRoadTile => ({
      x,
      z,
      tier: t,
      ring: true,
      ...(junction ? { control: 'roundabout' as const } : {}),
    });
    const tiles: FurnitureRoadTile[] = [
      corner(0, 0, true),
      corner(1, 0, true),
      corner(0, 1, true),
      corner(1, 1, false),
      ...strip(0, -6, -1, 'ew', t),
      ...strip(0, 2, 8, 'ew', t),
      ...strip(0, -6, -1, 'ns', t),
      ...strip(0, 2, 8, 'ns', t),
    ];
    const onRing = (p: { x: number; z: number }): boolean =>
      p.x >= 0 && p.x <= 1 && p.z >= 0 && p.z <= 1;
    const signs = computeSignPlacements(tiles);
    expect(signs.filter(onRing)).toEqual([]);
    const at = signAt(signs);
    for (const [x, z] of [
      [-1, 0],
      [2, 0],
      [0, -1],
      [0, 2],
    ] as const) {
      expect(at(x, z), `${x},${z}`).toBe('giveway');
    }
    expect(computeManholePlacements(tiles).filter(onRing)).toEqual([]);
    expect(computeBoxPlacements(tiles).filter(onRing)).toEqual([]);
    expect(computeMeterPlacements(tiles).filter(onRing)).toEqual([]);
  });

  it('seats no parking meter across a junction, where there is no curb', () => {
    const t = RoadTier.TwoLane;
    const tiles = [...strip(4, 0, 20, 'ew', t), ...strip(4, 0, 20, 'ns', t)];
    const meters = computeMeterPlacements(tiles);
    expect(meters.some((m) => m.x === 4 && m.z === 4)).toBe(false);
  });

  it('signs only the stem of a T-junction where the bar runs through', () => {
    const t = RoadTier.TwoLane;
    // An east-west four-lane bar with a two-lane stem dropping south from its
    // centre: the bar runs through and the stem stops.
    const tiles: FurnitureRoadTile[] = [
      { x: -2, z: 0, tier: RoadTier.FourLane },
      { x: -1, z: 0, tier: RoadTier.FourLane },
      { x: 0, z: 0, tier: RoadTier.FourLane, control: 'stop' },
      { x: 1, z: 0, tier: RoadTier.FourLane },
      { x: 2, z: 0, tier: RoadTier.FourLane },
      { x: 0, z: 1, tier: t },
      { x: 0, z: 2, tier: t },
    ];
    const signs = computeSignPlacements(tiles);
    const at = (x: number, z: number): string | undefined =>
      signs.find((s) => s.x === x && s.z === z)?.type;
    expect(at(0, 1)).toBe('stop');
    expect(at(1, 0)).toBeUndefined();
    expect(at(-1, 0)).toBeUndefined();
    expect(signs.some((s) => s.x === 0 && s.z === 0)).toBe(false); // the junction itself: no sign
  });

  it("marks a turn (L) tile 'bend'", () => {
    const t = RoadTier.TwoLane;
    // (0,0)-(1,0)-(2,0) then up to (2,-1)-(2,-2); (2,0) is the corner.
    const tiles: FurnitureRoadTile[] = [
      { x: 0, z: 0, tier: t },
      { x: 1, z: 0, tier: t },
      { x: 2, z: 0, tier: t },
      { x: 2, z: -1, tier: t },
      { x: 2, z: -2, tier: t },
    ];
    const signs = computeSignPlacements(tiles);
    expect(signs.find((s) => s.x === 2 && s.z === 0)?.type).toBe('bend');
  });

  it('positions the bend sign at the curve OUTER corner, just past the sidewalk, facing the curve', () => {
    const t = RoadTier.TwoLane;
    // Corner (2,0) connects W (1,0) and N (2,-1): the curve hugs the NW tile
    // corner, so the sign stands on the opposite (SE) diagonal.
    const tiles: FurnitureRoadTile[] = [
      { x: 0, z: 0, tier: t },
      { x: 1, z: 0, tier: t },
      { x: 2, z: 0, tier: t },
      { x: 2, z: -1, tier: t },
      { x: 2, z: -2, tier: t },
    ];
    const sign = computeSignPlacements(tiles).find((s) => s.x === 2 && s.z === 0)!;
    expect(sign.type).toBe('bend');
    // radius = tileHalf + carriagewayHalf + sidewalk + margin, along the
    // (+1,+1)/sqrt(2) diagonal from the NW corner (-8,-8).
    const half = TILE_METERS / 2;
    const radius = half + carriagewayHalfWidthMeters(t) + SIDEWALK_WIDTH_M + 0.5;
    const expected = -half + radius * Math.SQRT1_2;
    expect(sign.worldOffsetX).toBeCloseTo(expected, 5);
    expect(sign.worldOffsetZ).toBeCloseTo(expected, 5);
    // Faces back toward the corner (the oncoming curve traffic).
    expect(sign.yaw).toBeCloseTo(Math.atan2(-Math.SQRT1_2, -Math.SQRT1_2), 5);
    // Stays inside its own tile (never strands deep in a neighbor's grass).
    expect(Math.abs(sign.worldOffsetX!)).toBeLessThan(half);
    expect(Math.abs(sign.worldOffsetZ!)).toBeLessThan(half);
  });

  it('keeps manholes, boxes and meters OFF turn tiles (the curve owns the tile)', () => {
    // A staircase where every interior tile is a non-collinear 2-neighbor
    // turn — plenty of tiles so each prop layer's hash/period rules would
    // otherwise fire on several of them.
    const t = RoadTier.TwoLane;
    const tiles: FurnitureRoadTile[] = [];
    let x = 0;
    let z = 0;
    tiles.push({ x, z, tier: t });
    for (let k = 0; k < 24; k++) {
      if (k % 2 === 0) x += 1;
      else z += 1;
      tiles.push({ x, z, tier: t });
    }
    const turnTiles = new Set<string>();
    const byKey = new Set(tiles.map((p) => `${p.x},${p.z}`));
    for (const p of tiles) {
      const n = byKey.has(`${p.x},${p.z - 1}`);
      const e = byKey.has(`${p.x + 1},${p.z}`);
      const s = byKey.has(`${p.x},${p.z + 1}`);
      const w = byKey.has(`${p.x - 1},${p.z}`);
      const count = (n ? 1 : 0) + (e ? 1 : 0) + (s ? 1 : 0) + (w ? 1 : 0);
      const collinear = (n && s && !e && !w) || (e && w && !n && !s);
      if (count === 2 && !collinear) turnTiles.add(`${p.x},${p.z}`);
    }
    expect(turnTiles.size).toBeGreaterThan(10); // the staircase really is all turns

    for (const m of computeManholePlacements(tiles)) {
      expect(turnTiles.has(`${m.x},${m.z}`)).toBe(false);
    }
    for (const b of computeBoxPlacements(tiles)) {
      expect(turnTiles.has(`${b.x},${b.z}`)).toBe(false);
    }
    for (const m of computeMeterPlacements(tiles)) {
      expect(turnTiles.has(`${m.x},${m.z}`)).toBe(false);
    }
  });

  it("marks the periodic tiles of a One-Way straight run 'oneway'", () => {
    const signs = computeSignPlacements(strip(0, 0, 18, 'ew', RoadTier.OneWay)); // z=0
    const oneways = signs.filter((s) => s.type === 'oneway').map((s) => s.x);
    expect([...oneways].sort((a, b) => a - b)).toEqual([6, 12]); // (x+0) % 6 === 0, interior only
  });

  it("marks the periodic tiles of an Avenue straight run 'speed'", () => {
    const signs = computeSignPlacements(strip(0, 0, 30, 'ew', RoadTier.Avenue)); // z=0
    const speeds = signs.filter((s) => s.type === 'speed').map((s) => s.x);
    expect([...speeds].sort((a, b) => a - b)).toEqual([10, 20]); // (x+0) % 10 === 0, interior only
  });

  it('signs a highway overhead only — no street furniture on a motorway', () => {
    const tiles = [
      ...strip(0, 0, 30, 'ew', RoadTier.Highway).map((t) => ({ ...t, flow: RoadFlow.East })),
      ...exitRamp(RoadFlow.East, 26, -1),
    ];
    const signs = computeSignPlacements(tiles);
    const types = new Set(signs.map((s) => s.type));

    // Nothing that belongs beside a street: no speed boards, no stopping, no
    // giving way, no bend or dead-end plates.
    for (const street of ['speed', 'stop', 'giveway', 'bend', 'oneway', 'nothrough', 'signal'])
      expect(types.has(street as never)).toBe(false);

    // Gantries instead, straddling the centreline rather than standing at a curb.
    const gantries = signs.filter((s) => s.type === 'gantry');
    expect(gantries.length).toBeGreaterThan(0);
    for (const g of gantries) expect(g.lateralOffset).toBe(0);
  });

  it('carries no boxes or meters along a highway', () => {
    const tiles = strip(0, 0, 30, 'ew', RoadTier.Highway);
    expect(computeBoxPlacements(tiles)).toEqual([]);
    expect(computeMeterPlacements(tiles)).toEqual([]);
  });

  /** An eastbound motorway along z = 0 with a ramp at x = 4, drawn `rampFlow`. */
  const slip = (rampFlow: RoadFlow): FurnitureRoadTile[] => [
    ...strip(0, 0, 8, 'ew', RoadTier.Highway).map((t) => ({ ...t, flow: RoadFlow.East })),
    { x: 4, z: 1, tier: RoadTier.Ramp, flow: rampFlow },
    { x: 4, z: 2, tier: RoadTier.Ramp, flow: rampFlow },
  ];

  it('signs the exit once, on the tile before a ramp that leaves', () => {
    // A ramp drawn southward, away from the motorway, is a turn-off. Its board
    // stands where a driver can still act on it: just before, never after.
    const signs = computeSignPlacements(slip(RoadFlow.South));
    const exits = signs.filter((s) => s.type === 'exit');
    expect(exits.map((s) => [s.x, s.z])).toEqual([[3, 0]]);
    // Never a signal or a stop board on a motorway.
    expect(signs.some((s) => s.type === 'signal' || s.type === 'stop')).toBe(false);
  });

  it('puts up no exit where a ramp joins, since nothing leaves there', () => {
    const signs = computeSignPlacements(slip(RoadFlow.North));
    expect(signs.filter((s) => s.type === 'exit')).toEqual([]);
  });

  describe('up on a bridge deck', () => {
    /** The same run, once on the ground and once carried on a deck. */
    const grounded = (tier = RoadTier.TwoLane): FurnitureRoadTile[] => strip(0, 0, 39, 'ew', tier);
    const onDeck = (tier = RoadTier.TwoLane): FurnitureRoadTile[] =>
      grounded(tier).map((t) => ({ ...t, elevated: true }));

    it('carries none of the kerbside clutter, which has no verge to stand on', () => {
      // Each of these fires on the grounded run, so an empty deck result is the
      // deck rule and not an accident of the test's geometry.
      expect(computeManholePlacements(grounded()).length).toBeGreaterThan(0);
      expect(computeBoxPlacements(grounded()).length).toBeGreaterThan(0);
      expect(computeMeterPlacements(grounded()).length).toBeGreaterThan(0);

      expect(computeManholePlacements(onDeck())).toEqual([]);
      expect(computeBoxPlacements(onDeck())).toEqual([]);
      expect(computeMeterPlacements(onDeck())).toEqual([]);
    });

    it('still signs a junction on the deck, because it is still a junction', () => {
      const deckPlus = (tier: RoadTier, control: JunctionControl): FurnitureRoadTile[] =>
        [
          [0, 0],
          [1, 0],
          [2, 0],
          [-1, 0],
          [-2, 0],
          [0, 1],
          [0, 2],
          [0, -1],
          [0, -2],
        ].map(([x, z]) => ({
          x: x!,
          z: z!,
          tier,
          elevated: true,
          ...(x === 0 && z === 0 ? { control } : {}),
        }));

      const boards = computeSignPlacements(deckPlus(RoadTier.TwoLane, 'allWayStop'));
      expect(boards.filter((s) => s.type === 'stop').length).toBe(4);

      const signals = computeSignPlacements(deckPlus(RoadTier.Avenue, 'signal'));
      expect(signals.filter((s) => s.type === 'signal').length).toBe(4);
    });

    it('signs an elevated motorway overhead, where its signage belongs anyway', () => {
      const tiles: FurnitureRoadTile[] = [
        ...strip(0, 0, 39, 'ew', RoadTier.Highway).map((t) => ({
          ...t,
          flow: RoadFlow.East,
          elevated: true,
        })),
        ...exitRamp(RoadFlow.East, 36, -1, { elevated: true }),
      ];
      const signs = computeSignPlacements(tiles);
      expect(signs.length).toBeGreaterThan(0);
      // Overhead and exit boards only: nothing that stands on a verge.
      expect(signs.every((s) => s.type === 'gantry' || s.type === 'exit')).toBe(true);
      expect(signs.some((s) => s.type === 'gantry')).toBe(true);
    });

    it('drops the verge boards, which would stand on thin air', () => {
      // A dead-ended deck run: 'nothrough' is a board on the verge, and a deck
      // has none.
      const stub = strip(5, 5, 7, 'ew', RoadTier.TwoLane);
      expect(computeSignPlacements(stub).some((s) => s.type === 'nothrough')).toBe(true);
      expect(
        computeSignPlacements(stub.map((t) => ({ ...t, elevated: true }))).some(
          (s) => s.type === 'nothrough',
        ),
      ).toBe(false);
    });
  });

  it('never seats a cabinet on a tile that already carries a sign', () => {
    // A lattice of streets: long runs for the cabinets, junctions and dead ends
    // for the boards. Both stand at the tile centre on a chosen side at the
    // same offset out from the carriageway, so sharing a tile means growing
    // through each other.
    const tiles: FurnitureRoadTile[] = [];
    for (const line of [0, 4, 8, 12, 16, 20]) {
      tiles.push(...strip(line, 0, 20, 'ew', RoadTier.TwoLane));
      tiles.push(...strip(line, 0, 20, 'ns', RoadTier.TwoLane));
    }

    const boxes = computeBoxPlacements(tiles);
    const signs = computeSignPlacements(tiles);
    expect(boxes.length).toBeGreaterThan(0); // both layers really fired
    expect(signs.length).toBeGreaterThan(0);

    const signTiles = new Set(signs.map((s) => `${s.x},${s.z}`));
    const clashes = boxes.filter((b) => signTiles.has(`${b.x},${b.z}`));
    expect(clashes).toEqual([]);
  });

  it('leaves a rail line alone — a track is not a street', () => {
    const track = strip(0, 0, 39, 'ew', RoadTier.RailTrack);
    expect(computeManholePlacements(track)).toEqual([]);
    expect(computeBoxPlacements(track)).toEqual([]);
    expect(computeMeterPlacements(track)).toEqual([]);
    expect(computeSignPlacements(track)).toEqual([]);
  });

  it('produces no placements for an empty road tile list', () => {
    expect(computeManholePlacements([])).toEqual([]);
    expect(computeBoxPlacements([])).toEqual([]);
    expect(computeMeterPlacements([])).toEqual([]);
    expect(computeSignPlacements([])).toEqual([]);
  });
});

describe('RoadFurnitureRenderer', () => {
  it('produces non-zero counts across all four layers on a representative grid', () => {
    const scene = new THREE.Scene();
    const renderer = new RoadFurnitureRenderer(scene, flatHeightAt);
    renderer.rebuild(representativeGrid());

    const counts = renderer.furnitureCounts();
    expect(counts.manholes).toBeGreaterThan(0);
    expect(counts.boxes).toBeGreaterThan(0);
    expect(counts.meters).toBeGreaterThan(0);
    expect(counts.signs).toBeGreaterThan(0);
  });

  it('stands nothing on a tile a road off the grid meets, and everything else as before', () => {
    const grid = representativeGrid();
    const signs = computeSignPlacements(grid);
    const meters = computeMeterPlacements(grid);
    const [first] = signs;
    expect(first).toBeDefined();
    const onTile = (p: { x: number; z: number }): boolean => p.x === first!.x && p.z === first!.z;

    const renderer = new RoadFurnitureRenderer(new THREE.Scene(), flatHeightAt);
    renderer.rebuild(grid, new Set([first!.x * 100_000 + first!.z]));
    const counts = renderer.furnitureCounts();
    expect(counts.signs).toBe(signs.filter((p) => !onTile(p)).length);
    expect(counts.meters).toBe(meters.filter((p) => !onTile(p)).length);
    expect(counts.manholes).toBe(computeManholePlacements(grid).filter((p) => !onTile(p)).length);
  });

  it('adds one InstancedMesh per non-empty layer, sized to that layer count', () => {
    const scene = new THREE.Scene();
    const renderer = new RoadFurnitureRenderer(scene, flatHeightAt);
    renderer.rebuild(representativeGrid());

    const meshes = scene.children.filter(
      (c): c is THREE.InstancedMesh => c instanceof THREE.InstancedMesh,
    );
    // manhole, cabinet, telco pedestal, meter, sign — the two cabinets share a
    // slot and a siting rule but not a shape, so each takes its own layer.
    expect(meshes.length).toBe(5);

    const counts = renderer.furnitureCounts();
    const total = counts.manholes + counts.boxes + counts.meters + counts.signs;
    expect(meshes.reduce((sum, m) => sum + m.count, 0)).toBe(total);
  });

  it('lights one lens per signal head, and cycles which one', () => {
    const scene = new THREE.Scene();
    const renderer = new RoadFurnitureRenderer(scene, flatHeightAt);
    // A signalised crossroads: an east-west bar with a north-south stem,
    // controlled by signals, so all four approaches carry a head.
    renderer.rebuild(controlledPlus('signal', RoadTier.Avenue));

    const lamps = scene.children.find(
      (c): c is THREE.InstancedMesh =>
        c instanceof THREE.InstancedMesh && c.userData.furnitureKind === 'signalLamp',
    );
    expect(lamps).toBeDefined();
    expect(lamps!.count).toBe(4);

    // At the top of the cycle the north-south pair runs and the east-west pair
    // waits; half a cycle later they have swapped. Nobody ever sees two greens.
    renderer.setSignalPhase(0);
    const start = renderer.signalAspects();
    expect(start.filter((a) => a === 'green')).toHaveLength(2);
    expect(start.filter((a) => a === 'red')).toHaveLength(2);

    renderer.setSignalPhase(SIGNAL_CYCLE_S / 2);
    const halfway = renderer.signalAspects();
    expect(halfway).not.toEqual(start);
    expect(halfway.filter((a) => a === 'green')).toHaveLength(2);
    for (let i = 0; i < start.length; i++) {
      expect(halfway[i]).not.toBe(start[i]);
    }

    // A full cycle round is where it started.
    renderer.setSignalPhase(SIGNAL_CYCLE_S);
    expect(renderer.signalAspects()).toEqual(start);
  });

  it('has no lamp layer at all where no junction is signalised', () => {
    const scene = new THREE.Scene();
    const renderer = new RoadFurnitureRenderer(scene, flatHeightAt);
    renderer.rebuild(representativeGrid());
    expect(
      scene.children.some((c) => (c as THREE.Object3D).userData.furnitureKind === 'signalLamp'),
    ).toBe(false);
    expect(renderer.signalAspects()).toEqual([]);
  });

  it('covers, boxes, meters, signs and signal heads cast no shadow; a signal frame casts as its geometry says', () => {
    const scene = new THREE.Scene();
    const renderer = new RoadFurnitureRenderer(scene, flatHeightAt);
    renderer.rebuild(representativeGrid());
    const signalScene = new THREE.Scene();
    new RoadFurnitureRenderer(signalScene, flatHeightAt).rebuild(
      controlledPlus('signal', RoadTier.Avenue),
    );

    const meshes = [...scene.children, ...signalScene.children].filter(
      (c): c is THREE.InstancedMesh => c instanceof THREE.InstancedMesh,
    );
    const kinds = new Set(meshes.map((m) => m.userData.furnitureKind));
    for (const kind of ['manhole', 'box', 'sign', 'signalFrame'])
      expect(kinds.has(kind)).toBe(true);
    for (const mesh of meshes) {
      expect(mesh.castShadow).toBe(
        mesh.userData.furnitureKind === 'signalFrame' ? castsShadow(mesh.geometry) : false,
      );
    }
    const manhole = meshes.find((m) => m.userData.furnitureKind === 'manhole')!;
    expect(manhole.receiveShadow).toBe(true);
  });

  it('keeps a layer off the sun’s map after it grows past its first mesh', () => {
    const scene = new THREE.Scene();
    const renderer = new RoadFurnitureRenderer(scene, flatHeightAt);
    const grid = representativeGrid();
    renderer.rebuild(grid.slice(0, 6));
    const first = scene.children.filter((c) => c instanceof THREE.InstancedMesh);
    expect(first.length).toBeGreaterThan(0);
    renderer.rebuild(
      Array.from({ length: 400 }, (_, k) => grid.map((t) => ({ ...t, x: t.x + 40 * k }))).flat(),
    );
    const grown = scene.children.filter((c) => c instanceof THREE.InstancedMesh);
    expect(first.some((m) => !grown.includes(m))).toBe(true);
    for (const mesh of grown) expect((mesh as THREE.InstancedMesh).castShadow).toBe(false);
  });

  it('tags each sign layer by furnitureKind and its signType', () => {
    const scene = new THREE.Scene();
    const renderer = new RoadFurnitureRenderer(scene, flatHeightAt);
    renderer.rebuild(representativeGrid());

    const meshes = scene.children.filter(
      (c): c is THREE.InstancedMesh => c instanceof THREE.InstancedMesh,
    );
    const signMeshes = meshes.filter((m) => m.userData.furnitureKind === 'sign');
    expect(signMeshes.length).toBeGreaterThan(0);
    for (const mesh of signMeshes) expect(typeof mesh.userData.signType).toBe('string');
  });

  it('rebuilds with the same or fewer props keep the same meshes and add no children', () => {
    const scene = new THREE.Scene();
    const renderer = new RoadFurnitureRenderer(scene, flatHeightAt);
    renderer.rebuild(representativeGrid());
    const first = [...scene.children];
    expect(first.length).toBe(5);

    renderer.rebuild(representativeGrid());
    renderer.rebuild(representativeGrid().slice(0, 6));
    expect(scene.children).toEqual(first);
    const counts = renderer.furnitureCounts();
    const live = (scene.children as THREE.InstancedMesh[]).reduce(
      (sum, m) => sum + (m.visible ? m.count : 0),
      0,
    );
    expect(live).toBe(counts.manholes + counts.boxes + counts.meters + counts.signs);
  });

  it('a rebuild that needs more room replaces and disposes the smaller mesh', () => {
    const scene = new THREE.Scene();
    const renderer = new RoadFurnitureRenderer(scene, flatHeightAt);
    renderer.rebuild(representativeGrid().slice(0, 6));
    const first = scene.children.filter(
      (c): c is THREE.InstancedMesh => c instanceof THREE.InstancedMesh && c.visible,
    );
    expect(first.length).toBeGreaterThan(0);
    let disposed = 0;
    for (const mesh of first) mesh.addEventListener('dispose', () => (disposed += 1));

    const grid = representativeGrid();
    // Enough copies that a layer outgrows the instance capacity floor.
    renderer.rebuild(
      Array.from({ length: 400 }, (_, k) => grid.map((t) => ({ ...t, x: t.x + 40 * k }))).flat(),
    );

    const replaced = first.filter((m) => !scene.children.includes(m));
    expect(replaced.length).toBeGreaterThan(0);
    expect(disposed).toBe(replaced.length);
  });

  it('after reused rebuilds the props equal what a fresh renderer builds for the same input', () => {
    const matrices = (scene: THREE.Scene): Map<string, number[][]> => {
      const out = new Map<string, number[][]>();
      for (const child of scene.children) {
        const mesh = child as THREE.InstancedMesh;
        const key = `${mesh.userData.furnitureKind}/${mesh.userData.signType ?? ''}`;
        const rows: number[][] = [];
        for (let i = 0; i < (mesh.visible ? mesh.count : 0); i++) {
          const m = new THREE.Matrix4();
          mesh.getMatrixAt(i, m);
          rows.push(m.toArray());
        }
        out.set(key, rows);
      }
      return out;
    };
    const grid = representativeGrid();
    const scene = new THREE.Scene();
    const reused = new RoadFurnitureRenderer(scene, flatHeightAt);
    reused.rebuild([...grid, ...grid.map((t) => ({ ...t, x: t.x + 40 }))]);
    reused.rebuild(controlledPlus('signal', RoadTier.Avenue));
    reused.rebuild(grid);

    const freshScene = new THREE.Scene();
    const fresh = new RoadFurnitureRenderer(freshScene, flatHeightAt);
    fresh.rebuild(grid);

    const got = matrices(scene);
    for (const [key, rows] of matrices(freshScene)) expect(got.get(key)).toEqual(rows);
    for (const [key, rows] of got) if (!matrices(freshScene).has(key)) expect(rows).toEqual([]);
    expect(reused.furnitureCounts()).toEqual(fresh.furnitureCounts());
    expect(reused.signalAspects()).toEqual(fresh.signalAspects());
  });

  it('rebuild() with no road tiles clears every layer back to zero', () => {
    const scene = new THREE.Scene();
    const renderer = new RoadFurnitureRenderer(scene, flatHeightAt);
    renderer.rebuild(representativeGrid());

    renderer.rebuild([]);
    const counts = renderer.furnitureCounts();
    expect(counts.manholes).toBe(0);
    expect(counts.boxes).toBe(0);
    expect(counts.meters).toBe(0);
    expect(counts.signs).toBe(0);
    expect(scene.children.filter((c) => c instanceof THREE.InstancedMesh && c.visible).length).toBe(
      0,
    );
  });

  it('dispose() removes every layer from the scene', () => {
    const scene = new THREE.Scene();
    const renderer = new RoadFurnitureRenderer(scene, flatHeightAt);
    renderer.rebuild(representativeGrid());

    renderer.dispose();
    expect(scene.children.filter((c) => c instanceof THREE.InstancedMesh).length).toBe(0);
  });
});

describe('a board faces the traffic it speaks to', () => {
  /** The direction a board with this yaw looks, given boards are authored facing +z. */
  const facing = (yaw: number): { x: number; z: number } => ({
    x: Math.round(Math.sin(yaw) * 1e6) / 1e6,
    z: Math.round(Math.cos(yaw) * 1e6) / 1e6,
  });

  it('looks back along the road, never across it', () => {
    // The kerb a board stands on runs along one axis; whichever kerb it is,
    // the board must look ALONG the carriageway rather than out over it.
    for (const axis of ['x', 'z'] as const) {
      for (const side of [1, -1] as const) {
        const look = facing(kerbFacingYaw(axis, side));
        // A kerb on the x axis means the road runs along z, so the board looks
        // along z — and vice versa.
        if (axis === 'x') {
          expect(Math.abs(look.z)).toBeCloseTo(1, 6);
          expect(Math.abs(look.x)).toBeCloseTo(0, 6);
        } else {
          expect(Math.abs(look.x)).toBeCloseTo(1, 6);
          expect(Math.abs(look.z)).toBeCloseTo(0, 6);
        }
      }
    }
  });

  it('looks the opposite way on the opposite kerb', () => {
    // The two kerbs of a road address opposing streams, so their boards cannot
    // face the same way.
    for (const axis of ['x', 'z'] as const) {
      const a = facing(kerbFacingYaw(axis, 1));
      const b = facing(kerbFacingYaw(axis, -1));
      expect(a.x).toBeCloseTo(-b.x, 6);
      expect(a.z).toBeCloseTo(-b.z, 6);
    }
  });

  it('gives every kerbside board a facing, not just the ones at a junction', () => {
    // A dead end: the board used to take the authored +z facing whatever way
    // the road ran, so on an east-west stub it stood edge-on to the driver.
    const run: FurnitureRoadTile[] = [
      { x: 1, z: 5, tier: RoadTier.TwoLane },
      { x: 2, z: 5, tier: RoadTier.TwoLane },
      { x: 3, z: 5, tier: RoadTier.TwoLane },
    ];
    const signs = computeSignPlacements(run);
    expect(signs.length).toBeGreaterThan(0);
    for (const s of signs) {
      expect(s.yaw, `${s.type} at ${s.x},${s.z}`).toBeDefined();
      // An east-west road: every board looks along x, never along z.
      const look = facing(s.yaw!);
      expect(Math.abs(look.x)).toBeCloseTo(1, 6);
    }
  });
});

describe('a parking meter needs a bay to charge for', () => {
  const bay: RoadProfile = {
    class: 'local',
    pieces: [
      { kind: 'sidewalk', width: 1.875 },
      { kind: 'parking', width: 2.25 },
      { kind: 'travel', width: 3.75, flow: 'back' },
      { kind: 'travel', width: 3.75, flow: 'fwd' },
      { kind: 'sidewalk', width: 1.875 },
    ],
  };
  const noBay: RoadProfile = {
    class: 'local',
    pieces: [
      { kind: 'sidewalk', width: 1.875 },
      { kind: 'travel', width: 3.75, flow: 'back' },
      { kind: 'travel', width: 3.75, flow: 'fwd' },
      { kind: 'sidewalk', width: 1.875 },
    ],
  };
  const run = (profile: RoadProfile): FurnitureRoadTile[] =>
    Array.from({ length: 24 }, (_, i) => ({ x: i, z: 5, tier: RoadTier.TwoLane, profile }));

  it('stands meters along a street that has parking', () => {
    expect(computeMeterPlacements(run(bay)).length).toBeGreaterThan(0);
  });

  it('stands none along the same street with the parking taken out', () => {
    // The tier still says "the sort of road that often has parking"; the tile's
    // own cross-section says there is nowhere to park, and it is the one that
    // decides.
    expect(computeMeterPlacements(run(noBay))).toEqual([]);
  });

  it('falls back to the tier where a tile carries no composed profile', () => {
    const plain: FurnitureRoadTile[] = Array.from({ length: 24 }, (_, i) => ({
      x: i,
      z: 5,
      tier: RoadTier.TwoLane,
    }));
    expect(computeMeterPlacements(plain).length).toBeGreaterThan(0);
  });
});

describe('a sewer cover sits ON the road, not under it', () => {
  it('lifts a manhole clear of the asphalt, which is itself above the ground', () => {
    // Kerb props are seated from the TERRAIN, and the carriageway is drawn
    // ROAD_Y_OFFSET above it. A cover lifted only a few centimetres from the
    // ground was buried: every one was drawn and not one could be seen.
    expect(MANHOLE_LIFT).toBeGreaterThan(ROAD_Y_OFFSET);
  });

  it('puts a cover on every paved road that has a centreline, and none on a dirt one', () => {
    const run = (tier: RoadTier): FurnitureRoadTile[] =>
      Array.from({ length: 60 }, (_, i) => ({ x: i, z: 7, tier }));
    for (const tier of [RoadTier.TwoLane, RoadTier.Alley, RoadTier.FourLane]) {
      expect(computeManholePlacements(run(tier)).length, `tier ${tier}`).toBeGreaterThan(0);
    }
    // The avenue's median is where the centreline would be, so its sewers run
    // under its two outer lanes and it carries covers there, none on the planting.
    const avenue = computeManholePlacements(run(RoadTier.Avenue));
    expect(avenue.length).toBeGreaterThan(0);
    expect(avenue.every((m) => Math.abs(m.lateral) > 5)).toBe(true);
    expect(computeManholePlacements(run(RoadTier.Gravel))).toEqual([]);
    expect(computeManholePlacements(run(RoadTier.RailTrack))).toEqual([]);
  });

  it('grows no cover on a road whose class carries no water', () => {
    const run = (tier: RoadTier): FurnitureRoadTile[] =>
      Array.from({ length: 60 }, (_, i) => ({ x: i, z: 9, tier }));
    // A motorway and its slip road drain off the shoulder to the verge, so
    // there is no buried line under the running surface for a cover to top.
    expect(computeManholePlacements(run(RoadTier.Highway))).toEqual([]);
    expect(computeManholePlacements(run(RoadTier.Ramp))).toEqual([]);
  });

  it('reads the class’s water flag, not the tier the tile happens to carry', () => {
    const motorway: RoadProfile = {
      class: 'highway',
      pieces: [
        { kind: 'shoulder', width: 1.2 },
        { kind: 'travel', width: 3.75, flow: 'fwd' },
        { kind: 'travel', width: 3.75, flow: 'fwd' },
        { kind: 'shoulder', width: 3 },
      ],
    };
    const street: RoadProfile = {
      class: 'local',
      pieces: [
        { kind: 'travel', width: 3.75, flow: 'back' },
        { kind: 'travel', width: 3.75, flow: 'fwd' },
      ],
    };
    const run = (profile: RoadProfile): FurnitureRoadTile[] =>
      Array.from({ length: 60 }, (_, i) => ({ x: i, z: 11, tier: RoadTier.TwoLane, profile }));
    expect(computeManholePlacements(run(street)).length).toBeGreaterThan(0);
    expect(computeManholePlacements(run(motorway))).toEqual([]);
  });
});

describe('a street gets a mix of cabinets, not a row of identical boxes', () => {
  const longRun = (): FurnitureRoadTile[] => {
    const tiles: FurnitureRoadTile[] = [];
    for (const z of [0, 4, 8, 12, 16]) tiles.push(...strip(z, 0, 39, 'ew', RoadTier.TwoLane));
    return tiles;
  };

  it('stands both the rectangular cabinet and the round telco pedestal', () => {
    const boxes = computeBoxPlacements(longRun());
    expect(boxes.length).toBeGreaterThan(4);
    const kinds = new Set(boxes.map((b) => b.kind));
    expect(kinds).toContain('cabinet');
    expect(kinds).toContain('pedestal');
  });

  it('picks which from the tile, so the same street always looks the same', () => {
    const a = computeBoxPlacements(longRun());
    const b = computeBoxPlacements([...longRun()].reverse());
    const key = (p: { x: number; z: number; kind: string }): string => `${p.x},${p.z},${p.kind}`;
    expect(new Set(a.map(key))).toEqual(new Set(b.map(key)));
  });

  it('stands each in the furnishing strip on its own depth, the walk behind it clear', () => {
    // Each is set back by HALF ITS OWN depth plus 0.1 m from the kerb face, so
    // its near face lands there and its body fills the 0.6 m strip. The
    // pedestal's concrete pad is a shade wider than the cabinet, so it stands a
    // shade further out — each measured from itself, not a constant.
    const boxes = computeBoxPlacements(longRun());
    const kerbFace = carriagewayHalfWidthMeters(RoadTier.TwoLane);
    const stripDepth = 0.6;
    for (const b of boxes) {
      const depth = b.kind === 'pedestal' ? 0.48 : 0.44;
      expect(b.lateralOffset - depth / 2).toBeCloseTo(kerbFace + 0.1, 6);
      // The back of the body is inside the strip, so the walk behind is clear.
      expect(b.lateralOffset + depth / 2).toBeLessThanOrEqual(kerbFace + stripDepth);
    }
    const cabinet = boxes.find((b) => b.kind === 'cabinet')!;
    const pedestal = boxes.find((b) => b.kind === 'pedestal')!;
    expect(cabinet.lateralOffset).not.toBeCloseTo(pedestal.lateralOffset, 6);
  });
});

describe('a sign faces the traffic it serves', () => {
  /** Which way a board authored facing +z points once the renderer has turned it. */
  const face = (p: SignPlacement): { x: number; z: number } => {
    const { yaw } = signWorldTransform(p);
    return { x: Math.sin(yaw), z: Math.cos(yaw) };
  };

  /** Asserts a board's face points back against the traffic the flow describes. */
  const readsAgainst = (p: SignPlacement, flow: RoadFlow): void => {
    const step = stepForFlow(flow);
    const f = face(p);
    expect(f.x).toBeCloseTo(-step.dx, 9);
    expect(f.z).toBeCloseTo(-step.dz, 9);
  };

  it('renders a kerbside board at the facing its placement worked out', () => {
    // The placement is where the facing is decided; the renderer's job is to
    // apply it, not to work out a second one that ignores which kerb the board
    // stands on.
    for (const axis of ['x', 'z'] as const) {
      for (const side of [1, -1] as const) {
        const board: SignPlacement = {
          x: 3,
          z: 7,
          axis,
          side,
          lateralOffset: 6,
          type: 'speed',
          yaw: kerbFacingYaw(axis, side),
        };
        expect(signWorldTransform(board).yaw, `${axis}${side}`).toBeCloseTo(board.yaw!, 9);
      }
    }
  });

  it('turns boards on opposite kerbs of a two-way road to face opposite ways', () => {
    // Each kerb of a two-way road has its own stream running past it, so the
    // two boards address traffic coming from opposite ends.
    const boards = computeSignPlacements(strip(0, 0, 120, 'ew', RoadTier.Avenue)).filter(
      (s) => s.type === 'speed',
    );
    const left = boards.filter((s) => s.side === -1);
    const right = boards.filter((s) => s.side === 1);
    expect(left.length, 'the hash lands on both kerbs').toBeGreaterThan(0);
    expect(right.length, 'the hash lands on both kerbs').toBeGreaterThan(0);
    const a = face(left[0]!);
    const b = face(right[0]!);
    expect(a.x).toBeCloseTo(-b.x, 9);
    expect(a.z).toBeCloseTo(-b.z, 9);
  });

  it('faces every board on a one-way carriageway back along its stored flow', () => {
    // Both kerbs of a one-way carriageway carry the SAME stream, so the kerb
    // cannot say which way the traffic runs — only the stored flow can.
    const flow = RoadFlow.East;
    const tiles = strip(0, 0, 120, 'ew', RoadTier.OneWay).map((t) => ({ ...t, flow }));
    const boards = computeSignPlacements(tiles).filter((s) => s.type === 'oneway');
    expect(boards.length).toBeGreaterThan(1);
    expect(new Set(boards.map((s) => s.side)).size, 'boards stand on both kerbs').toBe(2);
    for (const b of boards) readsAgainst(b, flow);
  });

  it('takes the direction from the stored flow, never from the run’s geometry', () => {
    // The same tiles drawn the other way: the geometry is identical and every
    // board has to turn round, so a rule that reads the run cannot be right
    // for both.
    const tiles = (flow: RoadFlow): FurnitureRoadTile[] =>
      strip(0, 0, 120, 'ew', RoadTier.OneWay).map((t) => ({ ...t, flow }));
    for (const flow of [RoadFlow.East, RoadFlow.West] as const)
      for (const b of computeSignPlacements(tiles(flow)).filter((s) => s.type === 'oneway'))
        readsAgainst(b, flow);
  });

  it('reads the direction out of a corridor half’s flow byte rather than the whole byte', () => {
    const stored = storedFlow(RoadFlow.East, 'right');
    const tiles = strip(0, 0, 120, 'ew', RoadTier.OneWay).map((t) => ({ ...t, flow: stored }));
    const boards = computeSignPlacements(tiles).filter((s) => s.type === 'oneway');
    expect(boards.length).toBeGreaterThan(1);
    for (const b of boards) readsAgainst(b, RoadFlow.East);
  });

  it('turns a highway gantry to face the traffic passing under it', () => {
    // A motorway is one one-way carriageway, so its overhead boards are the
    // sign a driver reads most and the one the kerb rule cannot orient.
    for (const flow of [RoadFlow.East, RoadFlow.West] as const) {
      const tiles = [
        ...strip(0, 0, 60, 'ew', RoadTier.Highway).map((t) => ({ ...t, flow })),
        ...exitRamp(flow, flow === RoadFlow.East ? 56 : 3, -1),
      ];
      const gantries = computeSignPlacements(tiles).filter((s) => s.type === 'gantry');
      expect(gantries.length).toBeGreaterThan(0);
      for (const g of gantries) {
        readsAgainst(g, flow);
        // And its beam still spans the road rather than lying along it.
        const { yaw } = signWorldTransform(g);
        expect(Math.abs(Math.sin(yaw)), 'the beam runs across an east-west road').toBeCloseTo(1, 9);
      }
    }
  });

  it('turns every signal head to face the traffic it holds, not the traffic leaving', () => {
    // The mast stands on the approaching driver's right and its arm reaches
    // over their lanes; the lenses have to look back down those lanes at them.
    // They looked the other way, so a driver waiting at the stop line saw the
    // back of their own head and the lit face of the one across the junction.
    const signals = computeSignPlacements(controlledPlus('signal', RoadTier.Avenue)).filter(
      (s) => s.type === 'signal',
    );
    expect(signals.length).toBeGreaterThan(0);
    const lens = signalLensOffset('red');
    for (const s of signals) {
      const { yaw } = signWorldTransform(s);
      // Where the lens sits in front of the head, in the world: a rotation of
      // yaw sends local +Z to (sin, cos).
      const outX = lens.z * Math.sin(yaw);
      const outZ = lens.z * Math.cos(yaw);
      // The way the driver it holds is travelling: toward the junction, which
      // is the along-the-road part of the stop-line offset.
      const towardX = s.axis === 'x' ? 0 : Math.sign(s.worldOffsetX!);
      const towardZ = s.axis === 'x' ? Math.sign(s.worldOffsetZ!) : 0;
      expect(outX * towardX + outZ * towardZ, 'the lenses look back at the driver').toBeLessThan(0);
    }
  });

  it('stands a one-way carriageway’s exit on the right of the flow, facing the drivers', () => {
    // A cantilever's face is fixed to its arm, and its arm to its kerb, so on a
    // carriageway where both kerbs carry the same stream only ONE kerb shows
    // the drivers its face — the right-hand one, which is where an exit is
    // signed anyway.
    for (const flow of [RoadFlow.East, RoadFlow.West] as const) {
      const run = strip(5, 0, 12, 'ew', RoadTier.Highway).map((t) => ({ ...t, flow }));
      const rampZ = flow === RoadFlow.East ? [6, 7] : [4, 3];
      const ramp: FurnitureRoadTile[] = rampZ.map((z) => ({
        x: 6,
        z,
        tier: RoadTier.Ramp,
        flow: flow === RoadFlow.East ? RoadFlow.South : RoadFlow.North,
      }));
      const exits = computeSignPlacements([...run, ...ramp]).filter((s) => s.type === 'exit');
      expect(exits.length).toBeGreaterThan(0);
      const step = stepForFlow(flow);
      for (const e of exits) {
        // `+ 0` folds a negative zero into zero, which toEqual tells apart.
        const rightX = -step.dz + 0;
        const rightZ = step.dx + 0;
        const standsX = e.axis === 'x' ? e.side : 0;
        const standsZ = e.axis === 'z' ? e.side : 0;
        expect([standsX, standsZ], 'on the right of the flow').toEqual([rightX, rightZ]);
        const { yaw } = signWorldTransform(e);
        const faceX = CANTILEVER_FACE_Z * Math.sin(yaw);
        const faceZ = CANTILEVER_FACE_Z * Math.cos(yaw);
        expect(faceX).toBeCloseTo(-step.dx, 9);
        expect(faceZ).toBeCloseTo(-step.dz, 9);
      }
    }
  });

  it('lays every lens on the face of its head', () => {
    expect(Math.sign(signalLensOffset('green').z)).toBe(CANTILEVER_FACE_Z);
  });

  it('reaches an exit cantilever out over the carriageway, whichever way the flow runs', () => {
    // An exit is a cantilever, not a board: its arm has to reach from the kerb
    // it stands on out over the lanes. Letting a board's facing turn it swung
    // the arm out over the verge, which is what a flat-board rule does to a
    // sign that is not flat.
    for (const flow of [RoadFlow.East, RoadFlow.West] as const) {
      const run = strip(5, 0, 12, 'ew', RoadTier.Highway).map((t) => ({ ...t, flow }));
      const ramp: FurnitureRoadTile[] = [
        { x: 6, z: 6, tier: RoadTier.Ramp, flow: RoadFlow.South },
        { x: 6, z: 7, tier: RoadTier.Ramp, flow: RoadFlow.South },
      ];
      const exits = computeSignPlacements([...run, ...ramp]).filter((s) => s.type === 'exit');
      expect(exits.length, 'a ramp leaving the motorway earns an exit').toBeGreaterThan(0);
      for (const e of exits) {
        const { yaw } = signWorldTransform(e);
        expect(yaw).toBeCloseTo(signalYaw(e.axis, e.side), 9);
        // A rotation of yaw sends the authored +X arm to (cos, 0, -sin): it
        // must point back across the road, against the kerb it stands on.
        const armAlong = e.axis === 'x' ? Math.cos(yaw) : -Math.sin(yaw);
        expect(Math.sign(armAlong), 'the arm reaches in over the road').toBe(-e.side);
      }
    }
  });
});

describe('a dual carriageway is signed as two motorways, not a junction', () => {
  /** Southbound at x = 4 and northbound at x = 5, side by side for 60 tiles. */
  const dual = (): FurnitureRoadTile[] => [
    ...strip(4, 0, 60, 'ns', RoadTier.Highway).map((t) => ({ ...t, flow: RoadFlow.South })),
    ...strip(5, 0, 60, 'ns', RoadTier.Highway).map((t) => ({ ...t, flow: RoadFlow.North })),
  ];

  it('gives each carriageway the gantries it would have on its own', () => {
    // The carriageway alongside is another road, not an arm: counted as one,
    // every tile read as a junction and no gantry could find a straight run.
    const southExit = exitRamp(RoadFlow.South, 56, 3);
    const northExit = exitRamp(RoadFlow.North, 3, 6);
    const alone = computeSignPlacements([
      ...strip(4, 0, 60, 'ns', RoadTier.Highway).map((t) => ({ ...t, flow: RoadFlow.South })),
      ...southExit,
    ]).filter((s) => s.type === 'gantry');
    expect(alone.length).toBeGreaterThan(0);
    const both = computeSignPlacements([...dual(), ...southExit, ...northExit]).filter(
      (s) => s.type === 'gantry',
    );
    expect(both.filter((s) => s.x === 4)).toHaveLength(alone.length);
    expect(both.filter((s) => s.x === 5).length).toBeGreaterThan(0);
  });

  it('puts up no exit where nothing leaves', () => {
    expect(computeSignPlacements(dual()).filter((s) => s.type === 'exit')).toEqual([]);
  });

  it('faces each carriageway’s gantries against its own flow', () => {
    for (const g of computeSignPlacements(dual()).filter((s) => s.type === 'gantry')) {
      const flow = g.x === 4 ? RoadFlow.South : RoadFlow.North;
      const { yaw } = signWorldTransform(g);
      const step = stepForFlow(flow);
      expect(Math.sin(yaw)).toBeCloseTo(-step.dx, 9);
      expect(Math.cos(yaw)).toBeCloseTo(-step.dz, 9);
    }
  });
});

describe('a motorway laid across two tiles is signed as the one road it is', () => {
  const six = composeProfile(presetProfileForTier(RoadTier.Highway), { ...NO_EDITS, lanes: 6 });
  /** Six lanes heading east: the near half on row 4, the far half on row 5. */
  const corridor = (): FurnitureRoadTile[] =>
    (['left', 'right'] as const).flatMap((half, i) =>
      strip(4 + i, 0, 60, 'ew', RoadTier.Highway).map((t) => ({
        ...t,
        flow: storedFlow(RoadFlow.East, half),
        profile: corridorHalfProfile(six, half),
      })),
    );
  const gantries = () =>
    computeSignPlacements([...corridor(), ...exitRamp(RoadFlow.East, 56, 3)]).filter(
      (s) => s.type === 'gantry',
    );

  it('puts up one gantry at a time, not one over each half', () => {
    expect(gantries().length).toBeGreaterThan(0);
    expect(gantries().every((g) => g.z === 4)).toBe(true);
  });

  it('stands it over the edge the two halves share', () => {
    for (const g of gantries()) {
      expect(signWorldTransform(g).z).toBeCloseTo(5 * TILE_METERS, 6);
    }
  });

  it('spans the whole carriageway, both tiles of it', () => {
    for (const g of gantries()) {
      expect(g.span).toBeGreaterThan(carriagewayWidth(six) / 2);
    }
  });

  it('spans a composed four-lane motorway too, which is wider than the one it is modelled on', () => {
    const four = composeProfile(presetProfileForTier(RoadTier.Highway), { ...NO_EDITS, lanes: 4 });
    const [g] = computeSignPlacements([
      ...strip(4, 0, 60, 'ew', RoadTier.Highway).map((t) => ({
        ...t,
        flow: RoadFlow.East,
        profile: four,
      })),
      ...exitRamp(RoadFlow.East, 56, 3),
    ]).filter((s) => s.type === 'gantry');
    expect(g!.span).toBeGreaterThan(carriagewayHalfWidthMeters(RoadTier.Highway) + 1.2);
  });
});

describe('an undivided arterial laid across two tiles is furnished as the one road it is', () => {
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
  /** Six lanes along x, the near half on row 4 and the far half on row 5. */
  const corridor = (): FurnitureRoadTile[] =>
    (['left', 'right'] as const).flatMap((half, i) =>
      strip(4 + i, 0, 40, 'ew', RoadTier.Avenue).map((t) => ({
        ...t,
        flow: storedFlow(RoadFlow.East, half),
        profile: corridorHalfProfile(arterial, half),
      })),
    );

  it('stands a cabinet in the strip of its outer kerb, never on the middle of the road', () => {
    const boxes = computeBoxPlacements(corridor());
    expect(boxes.length).toBeGreaterThan(0);
    for (const b of boxes) {
      const half = corridorHalfProfile(arterial, b.z === 4 ? 'left' : 'right');
      expect(b.side).toBe(-half.seam!.side);
      // The outer kerb, measured from the tile's centre across the road.
      const kerb = carriagewayShiftOf(half) - half.seam!.side * carriagewayHalfWidthOf(half);
      const across = b.side * b.lateralOffset;
      const behind = (across - kerb) * b.side;
      // Behind the kerb face and inside the 0.6 m strip, the walk beyond it clear.
      expect(behind).toBeGreaterThan(0.1);
      expect(behind).toBeLessThan(0.6);
    }
  });

  it('signs its run from the outer kerbs, never the middle of the road', () => {
    const signs = computeSignPlacements(corridor());
    expect(signs.some((s) => s.type === 'speed')).toBe(true);
    for (const s of signs) {
      const half = corridorHalfProfile(arterial, s.z === 4 ? 'left' : 'right');
      expect(s.axis).toBe('z');
      expect(s.side).toBe(-half.seam!.side);
    }
  });

  it('lays each half’s covers over its own outer sewer, never on the edge they share', () => {
    const covers = computeManholePlacements(corridor());
    expect(covers.length).toBeGreaterThan(0);
    for (const c of covers) {
      const side = c.z === 4 ? 'left' : 'right';
      const half = corridorHalfProfile(arterial, side);
      const sewer = mainLinesOf(half, side).find((l) => l.flow === 'sewer')!.offset;
      expect(c.axis).toBe('z');
      expect(c.lateral).toBeCloseTo(sewer, 6);
      // Well clear of the shared edge: the low half's lies on the tile's high side, the high half's on its low.
      const shared = (side === 'left' ? 1 : -1) * (TILE_METERS / 2);
      expect(Math.abs(c.lateral - shared)).toBeGreaterThan(3);
    }
    for (const z of [4, 5]) {
      expect(new Set(covers.filter((c) => c.z === z).map((c) => c.lateral)).size).toBe(1);
    }
  });

  /** The corridor with a street crossing it on column 20, or meeting its near half alone. */
  const withStreet = (crossing: boolean, control: JunctionControl): FurnitureRoadTile[] => {
    const street = strip(20, 0, crossing ? 9 : 3, 'ns', RoadTier.TwoLane).filter(
      (t) => t.z !== 4 && t.z !== 5,
    );
    const road = corridor().map((t) =>
      t.x === 20 && (t.z === 4 || (crossing && t.z === 5)) ? { ...t, control } : t,
    );
    return [...road, ...street];
  };
  const boardAt = (signs: SignPlacement[], x: number, z: number) =>
    signs.find((s) => s.x === x && s.z === z && s.type === 'stop');

  it('stops the traffic arriving on each half where a street crosses, on its outer kerb', () => {
    const signs = computeSignPlacements(withStreet(true, 'allWayStop'));
    // The near half carries the lanes running west, the far half those running east.
    const westbound = boardAt(signs, 21, 4);
    const eastbound = boardAt(signs, 19, 5);
    expect(westbound).toBeDefined();
    expect(eastbound).toBeDefined();
    expect(westbound!.worldOffsetZ!).toBeLessThan(0);
    expect(eastbound!.worldOffsetZ!).toBeGreaterThan(0);
    // Nobody arrives on the lanes leaving the junction, so nothing holds them.
    expect(boardAt(signs, 19, 4)).toBeUndefined();
    expect(boardAt(signs, 21, 5)).toBeUndefined();
    expect(boardAt(signs, 20, 3)).toBeDefined();
    expect(boardAt(signs, 20, 6)).toBeDefined();
  });

  it('stands a board measured from where the carriageway is, at its outer kerb', () => {
    const signs = computeSignPlacements(withStreet(true, 'allWayStop'));
    const near = corridorHalfProfile(arterial, 'left');
    const board = boardAt(signs, 21, 4)!;
    const kerb = carriagewayShiftOf(near) - near.seam!.side * carriagewayHalfWidthOf(near);
    // Out beyond the kerb it stands at, by less than the footway is wide.
    expect(board.worldOffsetZ!).toBeLessThan(kerb);
    expect(board.worldOffsetZ!).toBeGreaterThan(kerb - walk.width - 1);
  });

  it('gives the far half nothing where a street meets the near half alone', () => {
    const signs = computeSignPlacements(withStreet(false, 'allWayStop'));
    expect(boardAt(signs, 21, 4)).toBeDefined();
    for (const x of [19, 20, 21]) expect(boardAt(signs, x, 5)).toBeUndefined();
  });
});

describe('a junction holds only the traffic arriving at it', () => {
  /** A street down column 10 with a one-way arm east of it along row 10, drawn `flow`. */
  const tee = (flow: RoadFlow): FurnitureRoadTile[] => [
    ...strip(10, 5, 15, 'ns', RoadTier.TwoLane).map((t) =>
      t.z === 10 ? { ...t, control: 'allWayStop' as const } : t,
    ),
    ...strip(10, 11, 16, 'ew', RoadTier.OneWay).map((t) => ({ ...t, flow })),
  ];
  const onArm = (flow: RoadFlow) =>
    computeSignPlacements(tee(flow)).filter((s) => s.x === 11 && s.z === 10);

  it('puts a stop board on a one-way street running into the junction', () => {
    expect(onArm(RoadFlow.West).map((s) => s.type)).toEqual(['stop']);
  });

  it('puts none on a one-way street running away from it', () => {
    expect(onArm(RoadFlow.East).filter((s) => s.type === 'stop')).toEqual([]);
  });
});

describe('a ramp that runs alongside the motorway before it joins', () => {
  const motorway = (): FurnitureRoadTile[] =>
    strip(1, 0, 40, 'ew', RoadTier.Highway).map((t) => ({ ...t, flow: RoadFlow.East }));
  const ramp = (x: number, z: number, flow: RoadFlow): FurnitureRoadTile => ({
    x,
    z,
    tier: RoadTier.Ramp,
    flow,
  });
  /** An off-ramp diverging at (20,1) from (20,2), running east, elbowing south at (24,2). */
  const offRamp = (): FurnitureRoadTile[] => [
    ...motorway(),
    ramp(20, 2, RoadFlow.East),
    ramp(21, 2, RoadFlow.East),
    ramp(22, 2, RoadFlow.East),
    ramp(23, 2, RoadFlow.East),
    ramp(24, 2, RoadFlow.South),
    ramp(24, 3, RoadFlow.South),
    ramp(24, 4, RoadFlow.South),
  ];
  /**
   * An on-ramp coming up column 22, elbowing east at (22,2), merging at
   * (26,2). Its stretch passes x = 24, where the motorway has a gantry.
   */
  const onRamp = (): FurnitureRoadTile[] => [
    ...motorway(),
    ramp(22, 4, RoadFlow.North),
    ramp(22, 3, RoadFlow.North),
    ramp(22, 2, RoadFlow.East),
    ramp(23, 2, RoadFlow.East),
    ramp(24, 2, RoadFlow.East),
    ramp(25, 2, RoadFlow.East),
    ramp(26, 2, RoadFlow.East),
  ];

  it('signs the exit once, on the motorway tile before the diverge', () => {
    const exits = computeSignPlacements(offRamp()).filter((s) => s.type === 'exit');
    expect(exits.map((s) => [s.x, s.z])).toEqual([[19, 1]]);
  });

  it('puts up no exit for a ramp that merges', () => {
    expect(computeSignPlacements(onRamp()).filter((s) => s.type === 'exit')).toEqual([]);
  });

  it('keeps the motorway’s gantries beside the stretch, which is a plain run', () => {
    // Counted as arms, the ramp alongside would make every motorway tile it
    // passes a junction, and no gantry could stand on any of them.
    // An exit further along gives the gantry at x = 23 something to announce.
    const exit = [30, 31, 32, 33].map((x) => ramp(x, 0, RoadFlow.East));
    const alone = computeSignPlacements([...motorway(), ...exit]).filter(
      (s) => s.type === 'gantry',
    );
    const withRamp = computeSignPlacements([...onRamp(), ...exit]).filter(
      (s) => s.type === 'gantry' && s.z === 1,
    );
    const nearRamp = (xs: readonly { x: number }[]): number[] =>
      xs.map((s) => s.x).filter((x) => x >= 22 && x < 26);
    expect(nearRamp(alone).length, 'there is a gantry to keep').toBeGreaterThan(0);
    expect(nearRamp(withRamp)).toEqual(nearRamp(alone));
  });

  it('stands no gantry on a motorway with no exit to announce', () => {
    expect(computeSignPlacements(motorway()).filter((s) => s.type === 'gantry')).toEqual([]);
    expect(computeSignPlacements(onRamp()).filter((s) => s.type === 'gantry')).toEqual([]);
  });

  it('stands a gantry only on the approach to an exit, upstream of the diverge', () => {
    const gantries = computeSignPlacements(offRamp()).filter((s) => s.type === 'gantry');
    expect(gantries.length).toBeGreaterThan(0);
    // Every one lies upstream of the diverge at x = 20 and within a gantry period of it.
    for (const g of gantries) {
      expect(g.x).toBeLessThan(20);
      expect(g.x).toBeGreaterThanOrEqual(20 - 12);
    }
  });
});

describe('a street tramway is hung from contact poles at the kerb', () => {
  const Z = 10;
  /** An east–west run of `length` tiles from x = 0 on row Z. */
  const run = (
    tier: RoadTier,
    length = 20,
    extra: Partial<FurnitureRoadTile> = {},
  ): FurnitureRoadTile[] => Array.from({ length }, (_, x) => ({ x, z: Z, tier, ...extra }));
  const mixed = composeProfile(presetProfileForTier(RoadTier.TwoLane), {
    ...NO_EDITS,
    tram: 'mixed',
  });

  it('stands one pair of kerb poles every 22 m of road, phase anchored at world-metre zero', () => {
    const poles = computeTramPolePlacements(run(RoadTier.Tram));
    // 20 tiles are 400 m of road: a pair at every multiple of 22 m below it.
    expect(poles.map((p) => p.x)).toEqual(
      Array.from({ length: 19 }, (_, k) => [k * 22, k * 22]).flat(),
    );
    const centre = tileToWorld(Z);
    // In the furnishing strip, 0.46 m behind the kerb face of the 3.75 m carriageway.
    for (const p of poles) expect(Math.abs(p.z - centre)).toBeCloseTo(3.75 + 0.46, 6);
    // One pole of each pair on either kerb.
    for (let k = 0; k < poles.length; k += 2) {
      expect(Math.sign(poles[k]!.z - centre)).toBe(-Math.sign(poles[k + 1]!.z - centre));
    }
    // Every arm reaches back over the road it stands beside.
    for (const p of poles) {
      expect(p.reachX).toBe(0);
      expect(p.reachZ).toBe(-Math.sign(p.z - centre));
    }
  });

  it('stands along a street composed with mixed running, and along no other street', () => {
    expect(computeTramPolePlacements(run(RoadTier.TwoLane, 20, { profile: mixed }))).toHaveLength(
      38,
    );
    expect(computeTramPolePlacements(run(RoadTier.TwoLane))).toEqual([]);
    // A reservation is the trams' own: it is not hung from the street's kerbs.
    const reserved = composeProfile(presetProfileForTier(RoadTier.Avenue), {
      ...NO_EDITS,
      tram: 'reserved',
    });
    expect(computeTramPolePlacements(run(RoadTier.Avenue, 20, { profile: reserved }))).toEqual([]);
  });

  it('never stands in a junction box or across a driveway', () => {
    // A street crossing the tramway at x = 11, whose tile a pole would take at 220 m.
    const crossing: FurnitureRoadTile[] = [
      ...run(RoadTier.Tram),
      ...[Z - 2, Z - 1, Z + 1, Z + 2].map((z) => ({ x: 11, z, tier: RoadTier.TwoLane })),
    ];
    const inTile = (tx: number) => (p: { x: number }) =>
      p.x >= tx * TILE_METERS && p.x < (tx + 1) * TILE_METERS;
    const open = computeTramPolePlacements(run(RoadTier.Tram));
    expect(open.filter(inTile(11)).length, 'a pole the junction would take').toBeGreaterThan(0);
    expect(computeTramPolePlacements(crossing).filter(inTile(11))).toEqual([]);
    // A driveway's mouth at x = 3.
    expect(open.filter(inTile(3)).length).toBeGreaterThan(0);
    expect(
      computeTramPolePlacements(run(RoadTier.Tram), new Set([3 * 100_000 + Z])).filter(inTile(3)),
    ).toEqual([]);
  });

  it('hangs a one-way tramway from a span between both kerbs, the arm being too short for either lane', () => {
    const preset = presetProfileForTier(RoadTier.OneWay);
    const oneWay: RoadProfile = {
      ...preset,
      pieces: preset.pieces.map((p) => (p.kind === 'travel' ? { ...p, tram: true } : p)),
    };
    const poles = computeTramPolePlacements(
      run(RoadTier.OneWay, 20, { profile: oneWay, flow: RoadFlow.East }),
    );
    expect(poles.length).toBeGreaterThan(0);
    const kerbs = new Set(poles.map((p) => Math.sign(p.z - tileToWorld(Z))));
    expect([...kerbs].sort()).toEqual([-1, 1]);
    for (const p of poles) expect(p.bracket).toBe(false);
  });

  it('draws one instanced pole per pole and one instanced arm per bracket pole, the arm 6 m up', () => {
    const scene = new THREE.Scene();
    const renderer = new RoadFurnitureRenderer(scene, flatHeightAt);
    // A bracket pole stands among the span poles: no preset's arm reaches its track.
    const bracket = {
      x: 3,
      z: tileToWorld(Z),
      reachX: 0,
      reachZ: -1,
      bracket: true,
      spanTo: null,
      hangs: [],
    };
    const poles = [...computeTramPolePlacements(run(RoadTier.Tram)), bracket];
    renderer.setTramPoles(poles);
    const meshes = scene.children.filter(
      (o): o is THREE.InstancedMesh =>
        o instanceof THREE.InstancedMesh &&
        (o.userData.furnitureKind === 'tramPole' || o.userData.furnitureKind === 'tramArm'),
    );
    expect(meshes).toHaveLength(2);
    for (const mesh of meshes) {
      expect(mesh.count).toBe(mesh.userData.furnitureKind === 'tramArm' ? 1 : poles.length);
      expect(mesh.castShadow).toBe(true);
    }
    const arm = meshes.find((m) => m.userData.furnitureKind === 'tramArm')!;
    arm.geometry.computeBoundingBox();
    const box = arm.geometry.boundingBox!;
    expect(box.max.x - box.min.x).toBeCloseTo(1.9, 6);
    expect((box.max.y + box.min.y) / 2).toBeCloseTo(6, 6);
    const pole = meshes.find((m) => m.userData.furnitureKind === 'tramPole')!;
    pole.geometry.computeBoundingBox();
    expect(pole.geometry.boundingBox!.max.y).toBeCloseTo(10.7, 6);
    expect(pole.geometry.boundingBox!.max.x * 2).toBeCloseTo(0.25, 6);
    // Standing them again replaces them rather than adding a second set.
    renderer.setTramPoles([]);
    expect(
      scene.children.filter((o) => o.userData.furnitureKind === 'tramPole' && o.visible),
    ).toEqual([]);
    expect(renderer.tramPoleStands()).toEqual([]);
    // Standing the same poles again keeps the meshes it already has.
    renderer.setTramPoles(poles);
    expect(scene.children.filter((o) => o.userData.furnitureKind === 'tramPole')).toEqual([
      meshes.find((m) => m.userData.furnitureKind === 'tramPole'),
    ]);
    expect(meshes.every((m) => m.visible && m.count > 0)).toBe(true);
  });
});

describe('a service access is not a leg of the road it meets', () => {
  it('a road that ends beside an alley gets no bend board and no junction control', () => {
    const tiles: FurnitureRoadTile[] = [
      ...Array.from({ length: 5 }, (_, k) => ({ x: 10, z: 2 + k, tier: RoadTier.TwoLane })),
      ...Array.from({ length: 8 }, (_, k) => ({ x: 2 + k, z: 6, tier: RoadTier.Alley })),
    ];
    const signs = computeSignPlacements(tiles);
    const atEnd = signs.filter((s) => s.x === 10 && s.z === 6);
    expect(atEnd.some((s) => s.type === 'bend')).toBe(false);
    // Whatever stands there stands behind the kerb of the 7.5 m carriageway, never in it.
    for (const s of atEnd) expect(Math.abs(s.lateralOffset)).toBeGreaterThan(3.75);
  });

  it('two streets that meet still bend and still take the board', () => {
    const tiles: FurnitureRoadTile[] = [
      ...Array.from({ length: 5 }, (_, k) => ({ x: 10, z: 2 + k, tier: RoadTier.TwoLane })),
      ...Array.from({ length: 8 }, (_, k) => ({ x: 2 + k, z: 6, tier: RoadTier.TwoLane })),
    ];
    const signs = computeSignPlacements(tiles);
    expect(signs.some((s) => s.x === 10 && s.z === 6 && s.type === 'bend')).toBe(true);
  });
});
