import { describe, expect, it } from 'vitest';
import catalogData from '../data/catalog.json';
import { TILE_METERS, tileIndex } from '../shared/constants';
import {
  buildingCorners,
  claimedTiles,
  frameCorners,
  toLocal,
  toWorld,
  type WorldPoint,
} from '../shared/lotframe';
import { presetProfileForTier } from '../shared/roadprofile';
import { kerbLine, pointAt, tightestRadiusM } from '../shared/roadgeom';
import { RoadTier, type BuildingCatalogEntry, type GridState } from '../shared/types';
import { PLACEMENT_REFUSALS } from '../shared/placement';
import { deriveRoadFootprint, halfWidthOf } from './freeroads';
import { createGrid } from './grid';
import { MAX_FRONT_GAP_M, kerbFrameAt, kerbFrameRefusal, plopKerbReachM } from './kerbframe';
import type { KerbFrameSource } from './kerbframe';
import { platSourceOf } from './plat';
import { addNode, addSegment, createRoadNetwork } from './roadnet';

const catalog = (catalogData as { buildings: BuildingCatalogEntry[] }).buildings;
const entryOf = (id: string): BuildingCatalogEntry => {
  const e = catalog.find((c) => c.id === id);
  if (!e) throw new Error(`no catalog entry ${id}`);
  return e;
};

const cm = (metres: number): number => Math.round(metres * 100);
const HALF = halfWidthOf(presetProfileForTier(RoadTier.TwoLane));
const CLEARANCE = HALF + 6;

interface Pt {
  x: number;
  z: number;
}

interface Laid {
  g: GridState;
  source: KerbFrameSource;
  seg: number;
}

/** Roads off the grid laid on flat ground, each as `[from, to, control?]`. */
function lay(
  roads: readonly [Pt, Pt, Pt?][],
  tier: RoadTier = RoadTier.TwoLane,
  mutate?: (g: GridState) => void,
): Laid {
  const g = createGrid();
  mutate?.(g);
  const net = createRoadNetwork();
  const facts = { tier, profile: tier, flow: 0 };
  let seg = -1;
  for (const [a, b, control] of roads) {
    const na = addNode(net, { ...facts, x: cm(a.x), z: cm(a.z), height: 0 });
    const nb = addNode(net, { ...facts, x: cm(b.x), z: cm(b.z), height: 0 });
    seg = addSegment(net, {
      ...facts,
      a: na,
      b: nb,
      h0: 0,
      h1: 0,
      control: control ? { x: cm(control.x), z: cm(control.z) } : null,
    });
  }
  g.roads = net;
  deriveRoadFootprint(g, net, () => null);
  return { g, source: { grid: g, kerbs: platSourceOf(g, null, undefined).kerbs! }, seg };
}

const along = (a: Pt, deg: number, m: number): Pt => ({
  x: a.x + m * Math.cos((deg * Math.PI) / 180),
  z: a.z + m * Math.sin((deg * Math.PI) / 180),
});
const beside = (p: Pt, deg: number, m: number): Pt => ({
  x: p.x - m * Math.sin((deg * Math.PI) / 180),
  z: p.z + m * Math.cos((deg * Math.PI) / 180),
});

const station = entryOf('police-station');
const FRONT_M = station.footprint.w * TILE_METERS;
const DEPTH_M = station.footprint.d * TILE_METERS;

describe('the kerb frame beside a straight road', () => {
  const a = { x: 800, z: 800 };
  describe.each([10, 20, 30, 45, 60, 75])('laid at %i degrees', (deg) => {
    const b = along(a, deg, 220);
    const { source } = lay([[a, b]]);
    const mid = along(a, deg, 110);

    it.each([1, -1] as const)(
      'stands on side %i with its front on the right-of-way edge',
      (side) => {
        const r = kerbFrameAt(source, station, beside(mid, deg, side * (HALF + 8)), []);
        expect(r.ok).toBe(true);
        if (!r.ok) return;
        expect(r.w).toBe(FRONT_M);
        expect(r.d).toBe(DEPTH_M);
        // Both front corners lie HALF from the centre line, on the cursor's side.
        const [fl, fr] = frameCorners(r.frame, r.w, r.d);
        for (const p of [fl!, fr!]) {
          const lateral =
            (p.x - a.x) * -Math.sin((deg * Math.PI) / 180) +
            (p.z - a.z) * Math.cos((deg * Math.PI) / 180);
          // The road's ends are whole centimetres, so its line is a few millimetres off the ideal.
          expect(lateral * side).toBeCloseTo(HALF, 1);
        }
        expect(r.side).toBe(side);
      },
    );

    it.each([1, -1] as const)('turns to the road and faces away from it on side %i', (side) => {
      const r = kerbFrameAt(source, station, beside(mid, deg, side * (HALF + 8)), []);
      if (!r.ok) throw new Error(r.refusal);
      const road = (deg * Math.PI) / 180;
      const want = side === 1 ? road : road + Math.PI;
      expect(Math.cos(r.frame.heading - want)).toBeCloseTo(1, 6);
      // The lot's middle is further from the centre line than the front.
      const centre = toWorld(r.frame, r.w / 2, r.d / 2);
      const lateral = (centre.x - a.x) * -Math.sin(road) + (centre.z - a.z) * Math.cos(road);
      expect(lateral * side).toBeCloseTo(HALF + r.d / 2, 1);
    });

    it('claims the tiles whose centres lie in its rectangle', () => {
      const r = kerbFrameAt(source, station, beside(mid, deg, HALF + 8), []);
      if (!r.ok) throw new Error(r.refusal);
      expect(r.tiles.length).toBeGreaterThan(0);
      for (const t of r.tiles) {
        const l = toLocal(r.frame, (t.x + 0.5) * TILE_METERS, (t.z + 0.5) * TILE_METERS);
        expect(l.u).toBeGreaterThanOrEqual(0);
        expect(l.u).toBeLessThan(r.w);
        expect(l.v).toBeGreaterThanOrEqual(0);
        expect(l.v).toBeLessThan(r.d);
      }
    });

    it('is accepted by the predicate the worker asks', () => {
      for (const side of [1, -1]) {
        const r = kerbFrameAt(source, station, beside(mid, deg, side * (HALF + 8)), []);
        if (!r.ok) throw new Error(r.refusal);
        expect(kerbFrameRefusal(source, station, r.frame, [])).toBeNull();
      }
    });
  });
});

describe('the frame slides clear of a junction', () => {
  const a = { x: 800, z: 800 };
  const b = along(a, 30, 200);
  const { source } = lay([[a, b]]);

  it('stands where the cursor is when the frontage fits', () => {
    const at = beside(along(a, 30, 100), 30, HALF + 5);
    const r = kerbFrameAt(source, station, at, []);
    if (!r.ok) throw new Error(r.refusal);
    const centre = toWorld(r.frame, r.w / 2, 0);
    expect(Math.hypot(centre.x - at.x, centre.z - at.z)).toBeLessThan(HALF + 5 + 1.5);
  });

  it('slides along the kerb to stand beyond the junction clearance at the near end', () => {
    const r = kerbFrameAt(source, station, beside(along(a, 30, 2), 30, HALF + 5), []);
    if (!r.ok) throw new Error(r.refusal);
    const [fl, fr] = frameCorners(r.frame, r.w, r.d);
    const s = (p: WorldPoint): number =>
      (p.x - a.x) * Math.cos(Math.PI / 6) + (p.z - a.z) * Math.sin(Math.PI / 6);
    expect(Math.min(s(fl!), s(fr!))).toBeGreaterThanOrEqual(CLEARANCE - 0.01);
    expect(Math.min(s(fl!), s(fr!))).toBeLessThan(CLEARANCE + 1);
  });

  it('slides along the kerb to stand short of the junction clearance at the far end', () => {
    const r = kerbFrameAt(source, station, beside(along(a, 30, 198), 30, HALF + 5), []);
    if (!r.ok) throw new Error(r.refusal);
    const [fl, fr] = frameCorners(r.frame, r.w, r.d);
    const s = (p: WorldPoint): number =>
      (p.x - a.x) * Math.cos(Math.PI / 6) + (p.z - a.z) * Math.sin(Math.PI / 6);
    expect(Math.max(s(fl!), s(fr!))).toBeLessThanOrEqual(200 - CLEARANCE + 0.01);
  });
});

describe('a one-tile kind slides to a spot that holds a tile', () => {
  const a = { x: 800, z: 800 };
  describe.each([10, 20, 30, 45, 60, 75])('on a road laid at %i degrees', (deg) => {
    const { source } = lay([[a, along(a, deg, 220)]]);
    it.each(['water-tower', 'small-park'])(
      'gives the %s a frame at every pointer position, both sides',
      (id) => {
        const entry = entryOf(id);
        for (const side of [1, -1]) {
          for (let s = CLEARANCE; s <= 220 - CLEARANCE; s += 5) {
            const at = beside(along(a, deg, s), deg, side * (HALF + 8));
            const r = kerbFrameAt(source, entry, at, []);
            expect(r.ok, `${id} ${deg} deg side ${side} at ${s} m`).toBe(true);
            if (r.ok) {
              expect(r.tiles.length).toBeGreaterThan(0);
              expect(kerbFrameRefusal(source, entry, r.frame, [])).toBeNull();
            }
          }
        }
      },
    );
  });
});

describe('each refusal says its own sentence', () => {
  const a = { x: 800, z: 800 };
  const b = along(a, 30, 200);

  it('needsStreet beyond reach of any kerb', () => {
    const { source } = lay([[a, b]]);
    const far = beside(along(a, 30, 100), 30, HALF + plopKerbReachM(DEPTH_M) + 4);
    const r = kerbFrameAt(source, station, far, []);
    expect(r).toEqual({ ok: false, refusal: 'needsStreet' });
    expect(PLACEMENT_REFUSALS[r.ok ? 'blocked' : r.refusal]).toBe(PLACEMENT_REFUSALS.needsStreet);
  });

  it('needsStreet beside a motorway', () => {
    const { source } = lay([[a, b]], RoadTier.Highway);
    const r = kerbFrameAt(source, station, beside(along(a, 30, 100), 30, 12), []);
    expect(r).toEqual({ ok: false, refusal: 'needsStreet' });
  });

  it('kerbTooShort where the frontage does not fit between the junctions', () => {
    const short = along(a, 30, 40);
    const { source } = lay([[a, short]]);
    const r = kerbFrameAt(source, station, beside(along(a, 30, 20), 30, HALF + 5), []);
    expect(r).toEqual({ ok: false, refusal: 'kerbTooShort' });
  });

  it('occupied for a tile a building stands on', () => {
    const { source, g } = lay([[a, b]]);
    const free = kerbFrameAt(source, station, beside(along(a, 30, 100), 30, HALF + 5), []);
    if (!free.ok) throw new Error(free.refusal);
    const t = free.tiles[0]!;
    g.buildingId[tileIndex(t.x, t.z)] = 7;
    const r = kerbFrameAt(source, station, beside(along(a, 30, 100), 30, HALF + 5), []);
    expect(r).toEqual({ ok: false, refusal: 'occupied' });
  });

  it('occupied for a rectangle that shares no tile centre with the building it overlaps', () => {
    const { source } = lay([[a, b]]);
    const at = beside(along(a, 30, 100), 30, HALF + 5);
    const free = kerbFrameAt(source, station, at, []);
    if (!free.ok) throw new Error(free.refusal);
    // A neighbour standing beside this frame, its near edge a sliver inside it:
    // tiles go to the rectangle that holds their centre, so no tile is shared.
    const start = toWorld(free.frame, FRONT_M - 0.3, 0);
    const neighbourFrame = { ...free.frame, x: start.x, z: start.z };
    const neighbour = buildingCorners({
      x: 0,
      z: 0,
      w: station.footprint.w,
      d: station.footprint.d,
      frame: neighbourFrame,
    });
    const claimedByNeighbour = claimedTiles(neighbourFrame, FRONT_M, DEPTH_M, source.grid.size);
    const mine = new Set(free.tiles.map((t) => `${t.x},${t.z}`));
    expect(claimedByNeighbour.filter((t) => mine.has(`${t.x},${t.z}`))).toEqual([]);
    expect(kerbFrameAt(source, station, at, [neighbour])).toEqual({
      ok: false,
      refusal: 'occupied',
    });
  });

  it('water where a claimed tile is wet', () => {
    const { source, g } = lay([[a, b]]);
    const free = kerbFrameAt(source, station, beside(along(a, 30, 100), 30, HALF + 5), []);
    if (!free.ok) throw new Error(free.refusal);
    const t = free.tiles.at(-1)!;
    g.water[tileIndex(t.x, t.z)] = 1;
    const r = kerbFrameAt(source, station, beside(along(a, 30, 100), 30, HALF + 5), []);
    expect(r).toEqual({ ok: false, refusal: 'water' });
  });

  it('occupied where another road off the grid runs through the lot', () => {
    const behind = beside(a, 30, HALF + DEPTH_M / 2);
    const { source } = lay([
      [a, b],
      [behind, along(behind, 30, 200)],
    ]);
    const r = kerbFrameAt(source, station, beside(along(a, 30, 100), 30, HALF + 5), []);
    expect(r).toEqual({ ok: false, refusal: 'occupied' });
  });

  it('a kind that needs a shore, a kind off the street and a depot at a track are never framed', () => {
    const { source } = lay([[a, b]]);
    const at = beside(along(a, 30, 100), 30, HALF + 5);
    for (const id of ['water-pump', 'wind-turbine', 'rail-station']) {
      expect(kerbFrameAt(source, entryOf(id), at, []), id).toEqual({
        ok: false,
        refusal: 'blocked',
      });
      expect(kerbFrameRefusal(source, entryOf(id), { x: at.x, z: at.z, heading: 0 }, []), id).toBe(
        'blocked',
      );
    }
  });
});

describe('a bend', () => {
  /** A 120 m chord bent to a curve whose tightest centre-line radius is `radius`, by bisecting the control point's height. */
  function curveOfRadius(radius: number): [Pt, Pt, Pt] {
    const a = { x: 800, z: 800 };
    const b = { x: a.x + 120, z: a.z };
    const at = (h: number): Pt => ({ x: a.x + 60, z: a.z + h });
    let lo = 0.5;
    let hi = 200;
    for (let i = 0; i < 60; i++) {
      const h = (lo + hi) / 2;
      const r = tightestRadiusM({
        a: { x: cm(a.x), z: cm(a.z) },
        b: { x: cm(b.x), z: cm(b.z) },
        control: { x: cm(at(h).x), z: cm(at(h).z) },
      });
      if (r > radius) lo = h;
      else hi = h;
    }
    return [a, b, at((lo + hi) / 2)];
  }
  /** The middle of the curve, where it is tightest and runs along x, and the cursor `off` metres from it. */
  const apexCursor = (a: Pt, b: Pt, c: Pt, off: number): Pt => {
    const p = pointAt({ a: toCm(a), b: toCm(b), control: toCm(c) }, 0.5);
    return { x: p.x, z: p.z + off };
  };
  const toCm = (p: Pt): { x: number; z: number } => ({ x: cm(p.x), z: cm(p.z) });

  it('refuses a 40 m front on a 40 m radius as roadBends, on either side', () => {
    const [a, b, c] = curveOfRadius(40);
    const { source } = lay([[a, b, c]]);
    for (const side of [1, -1]) {
      const r = kerbFrameAt(source, station, apexCursor(a, b, c, side * (HALF + 6)), []);
      expect(r, `side ${side}`).toEqual({ ok: false, refusal: 'roadBends' });
    }
  });

  it('takes a 20 m front on a 60 m radius, on either side', () => {
    const [a, b, c] = curveOfRadius(60);
    const small = entryOf('small-park');
    const { source } = lay([[a, b, c]]);
    for (const side of [1, -1]) {
      const r = kerbFrameAt(source, small, apexCursor(a, b, c, side * (HALF + 6)), []);
      expect(r.ok, `side ${side}`).toBe(true);
      if (r.ok) expect(kerbFrameRefusal(source, small, r.frame, [])).toBeNull();
    }
  });

  it('never leaves its front line more than the gap from the kerb on a bend it takes', () => {
    const [a, b, c] = curveOfRadius(60);
    const small = entryOf('small-park');
    const { source } = lay([[a, b, c]]);
    const r = kerbFrameAt(source, small, apexCursor(a, b, c, HALF + 6), []);
    if (!r.ok) throw new Error(r.refusal);
    const kerb = kerbLine({ a: toCm(a), b: toCm(b), control: toCm(c) }, r.side, HALF);
    const mid = toWorld(r.frame, r.w / 2, 0);
    const nearest = Math.min(...kerb.map((k) => Math.hypot(k.x - mid.x, k.z - mid.z)));
    expect(nearest).toBeLessThanOrEqual(MAX_FRONT_GAP_M + 1e-3);
  });
});

describe('a frame the tool would never send', () => {
  const a = { x: 800, z: 800 };
  const b = along(a, 30, 200);
  const { source } = lay([[a, b]]);
  const free = kerbFrameAt(source, station, beside(along(a, 30, 100), 30, HALF + 5), []);
  if (!free.ok) throw new Error(free.refusal);

  it('is refused when moved 5 m off the kerb', () => {
    const away = toWorld(free.frame, 0, 5);
    expect(kerbFrameRefusal(source, station, { ...free.frame, x: away.x, z: away.z }, [])).toBe(
      'needsStreet',
    );
  });

  it('is refused when turned 10 degrees', () => {
    const turned = { ...free.frame, heading: free.frame.heading + (10 * Math.PI) / 180 };
    expect(kerbFrameRefusal(source, station, turned, [])).toBe('needsStreet');
  });

  it('is refused when turned to face the road', () => {
    const about = { ...free.frame, heading: free.frame.heading + Math.PI };
    expect(kerbFrameRefusal(source, station, about, [])).not.toBeNull();
  });

  it('is refused when its front line lies inside the right of way', () => {
    const into = toWorld(free.frame, 0, -0.5);
    expect(kerbFrameRefusal(source, station, { ...free.frame, x: into.x, z: into.z }, [])).toBe(
      'roadBends',
    );
  });

  it('is refused where it overlaps a standing building', () => {
    const rect = frameCorners(free.frame, free.w, free.d);
    expect(kerbFrameRefusal(source, station, free.frame, [rect])).toBe('occupied');
  });
});
