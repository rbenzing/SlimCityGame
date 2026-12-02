/**
 * The parking-to-code contract over the real catalog: every suburban
 * commercial and industrial lot laid out by the shared requirement, inside
 * its lot at every turn, with the body it is drawn with.
 */
import { describe, expect, it } from 'vitest';
import * as THREE from 'three';
import catalogData from '../data/catalog.json';
import {
  BuildingState,
  ZoneType,
  type BuildingCatalogEntry,
  type BuildingKind,
} from '../shared/types';
import { TILE_METERS } from '../shared/constants';
import { footprintForRotation } from '../shared/footprint';
import { bodyMetresFor, grossFloorSqFt } from '../shared/floorarea';
import {
  ACCESSIBLE_AISLE_M,
  ACCESSIBLE_CAR_WIDTH_M,
  adaAccessibleSpaces,
  adaVanSpaces,
  ISLAND_WIDTH_M,
  isDenseLotEntry,
  loadingBerths,
  lotParkingRequirement,
  SPACES_BETWEEN_ISLANDS,
  STALL_WIDTH_M,
  treesFor,
} from '../shared/parkingcode';
import {
  computeLotLayout,
  DRIVE_THROUGH_LANE_M,
  lotPaving,
  type LotLayout,
  type LotRect,
} from '../shared/lotlayout';
import { lotYardsFor } from '../shared/lotparking';
import { droppedTrees } from '../shared/lotgrounds';
import { garageFor } from '../shared/garage';
import { hasPart } from './archetypes';
import type { EdgeFrame } from './frontage';
import { framedLotPlanFor, lotLayoutFor, lotPlanAt, lotPlanFor, lotPointToWorld } from './lotplan';
import { toLocal } from '../shared/lotframe';
import { carParkShape } from '../shared/carparkshape';
import { roundedRect } from '../shared/roundedoutline';
import type { ParcelFrame } from '../shared/types';
import { DRIVE_Y_OFFSET, LANE_Y_OFFSET, LOT_Y_OFFSET, LotRenderer, WALK_Y_OFFSET } from './lots';
import { materialUnit } from './palette';
import { computeSetbacks } from './massing';
import { frontageSetbackFor } from './frontagesetback';
import { LOT_CAR_BODY, ParkedCarRenderer } from './parked';

const catalog = (catalogData as { buildings: BuildingCatalogEntry[] }).buildings;
const suburban = catalog.filter((e) => lotParkingRequirement(e) !== null && !isDenseLotEntry(e));
/** The level-1 dense kinds on the larger lots they park on. */
const denseLots = catalog.filter(isDenseLotEntry);

/** The kinds whose lots hold their code at every level, with their catalog width on the street. */
const FITTING: readonly BuildingKind[] = [
  'fuel',
  'workshop',
  'warehouse',
  'factory',
  'foodplant',
  'chemical',
  'metals',
  'paper',
];

/** Growth turns every unlotted kind so its catalog width lies along its street. */
const onStreet = (e: BuildingCatalogEntry): LotLayout => lotLayoutFor(e, 0, true)!;

const EPS = 1e-6;
const inside = (r: LotRect, lot: LotRect): boolean =>
  r.u0 >= lot.u0 - EPS && r.u1 <= lot.u1 + EPS && r.v0 >= lot.v0 - EPS && r.v1 <= lot.v1 + EPS;
const overlaps = (a: LotRect, b: LotRect): boolean =>
  a.u0 < b.u1 - 0.01 && b.u0 < a.u1 - 0.01 && a.v0 < b.v1 - 0.01 && b.v0 < a.v1 - 0.01;

/** A street along one side of a w×d lot at (10, 10). */
const roads: Record<
  'N' | 'E' | 'S' | 'W',
  (w: number, d: number) => (x: number, z: number) => boolean
> = {
  N: () => (x, z) => z === 9 && x >= 10,
  S: (_, d) => (x, z) => z === 10 + d && x >= 10,
  E: (w) => (x, z) => x === 10 + w && z >= 10,
  W: () => (x, z) => x === 9 && z >= 10,
};

describe('every suburban commercial and industrial lot, laid out to code', () => {
  it('covers the suburban kinds and only them', () => {
    const kinds = new Set(suburban.map((e) => e.kind));
    for (const k of [...FITTING, 'shop', 'restaurant', 'strip', 'supermarket', 'flex'] as const) {
      expect(kinds.has(k), k).toBe(true);
    }
    for (const k of ['office', 'hotel', 'mixed', 'crops'] as const)
      expect(kinds.has(k), k).toBe(false);
  });

  it.each(suburban.filter((e) => FITTING.includes(e.kind!)).map((e) => [e.id, e] as const))(
    '%s holds every space its floor asks for, its berths and its accessible spaces',
    (_, e) => {
      const req = lotParkingRequirement(e)!;
      const layout = onStreet(e);
      expect(layout.fits).toBe(true);
      expect(layout.provided).toBe(req.spaces);
      expect(layout.stalls).toHaveLength(req.spaces);
      expect(layout.shortfall).toBe(0);
      expect(layout.berths).toHaveLength(req.berths);
      expect(layout.accessible).toBe(adaAccessibleSpaces(layout.provided));
      expect(layout.vans).toBe(adaVanSpaces(layout.accessible));
    },
  );

  it('fits flex at its second level, long side on the street', () => {
    const flex2 = suburban.find((e) => e.kind === 'flex' && e.level === 2)!;
    expect(onStreet(flex2).fits).toBe(true);
  });

  const SHORT: readonly BuildingKind[] = ['shop', 'restaurant', 'strip', 'supermarket', 'flex'];
  /** A short kind's entry at each level, and the lots it may stand on there, smallest first. */
  const ladders = SHORT.flatMap((kind) =>
    suburban
      .filter((e) => e.kind === kind && e.bodyFootprint === undefined)
      .map((e) => {
        const lots = suburban
          .filter(
            (v) =>
              v === e || (v.bodyFootprint !== undefined && v.kind === kind && v.level === e.level),
          )
          .sort((a, b) => a.footprint.w * a.footprint.d - b.footprint.w * b.footprint.d);
        return [`${kind} L${e.level}`, e, lots] as const;
      }),
  );

  it.each(ladders)(
    '%s: its largest lot holds the whole code with no kerb credit, at every turn and frontage',
    (_, e, lots) => {
      // A lot four times as long as deep is only ever stood with its long side on the street.
      const largest = lots.filter((l) => l.footprint.w < 4 * l.footprint.d).at(-1)!;
      const req = lotParkingRequirement(e)!;
      expect(lotParkingRequirement(largest)).toEqual(req);
      for (const rotation of [0, 1, 2, 3] as const) {
        const lot = footprintForRotation(largest, rotation);
        for (const side of ['N', 'E', 'S', 'W'] as const) {
          const { layout } = lotPlanFor(largest, 10, 10, roads[side](lot.w, lot.d), rotation)!;
          expect(layout.fits, `${largest.id} turned ${rotation}, ${side}`).toBe(true);
          expect(layout.provided).toBe(req.spaces);
          expect(layout.berths).toHaveLength(req.berths);
        }
      }
    },
  );

  it.each(ladders)(
    '%s: each lot holds the code once the kerb credits what it cannot, larger lots needing less',
    (_, e, lots) => {
      const req = lotParkingRequirement(e)!;
      let previous = Infinity;
      for (const lot of lots) {
        // The least kerb credit that lets this lot, on the street as growth turns it, meet its code.
        let credit = 0;
        while (credit <= req.spaces && !lotLayoutFor(lot, 0, true, credit)!.fits) credit++;
        expect(credit, lot.id).toBeLessThanOrEqual(req.spaces);
        const layout = lotLayoutFor(lot, 0, true, credit)!;
        expect(layout.required).toBe(req.spaces - credit);
        expect(layout.provided).toBe(req.spaces - credit);
        expect(credit, lot.id).toBeLessThanOrEqual(previous);
        previous = credit;
      }
      // Only a kind's own lot may fall short of its code with no credit.
      expect(lotLayoutFor(lots[lots.length - 1]!, 0, true, 0)!.fits).toBe(true);
    },
  );

  it('lets the small-use exemption carry the corner shop: it holds nothing on site', () => {
    const corner = suburban.find((e) => e.id === 'com-low-1')!;
    const layout = onStreet(corner);
    expect(layout.required).toBe(0);
    expect(layout.fits).toBe(true);
    expect(layout.stalls).toHaveLength(0);
  });

  it('keeps the forecourt and the tank farm where the kit stands its canopy and tanks', () => {
    for (const e of suburban) {
      const yards = lotYardsFor(e);
      expect(yards.forecourtDepth !== undefined, e.id).toBe(hasPart(e, 'fuelCanopy'));
      expect(yards.rearYard !== undefined, e.id).toBe(hasPart(e, 'tanks'));
    }
  });

  it.each(suburban.map((e) => [e.id, e] as const))(
    '%s: a short lot draws what fits and says how short it is',
    (_, e) => {
      const layout = onStreet(e);
      expect(layout.provided).toBe(layout.stalls.length);
      expect(layout.shortfall).toBe(layout.required - layout.provided);
      // Never a space without the accessible spaces it owes.
      expect(layout.accessible).toBe(adaAccessibleSpaces(layout.provided));
    },
  );

  it('asks the code figure of every floor: spaces by kind, berths by the tables', () => {
    for (const e of suburban) {
      const req = lotParkingRequirement(e)!;
      const sqft = grossFloorSqFt(e);
      expect(req.grossSqFt).toBeCloseTo(sqft, 9);
      const table = e.category === 'ind' ? 'industrial' : 'retail';
      // Self-storage's customers load at their own unit's door and a car wash is served by van: neither owes a berth.
      expect(req.berths, e.id).toBe(
        e.kind === 'storage' || e.kind === 'carwash' ? 0 : loadingBerths(table, sqft),
      );
    }
  });

  it.each(suburban.map((e) => [e.id, e] as const))(
    '%s: an island at both ends of every row and after every ten spaces, and a tree per ten',
    (_, e) => {
      const layout = onStreet(e);
      // Group the row pieces by the band they share.
      const rows = new Map<string, { at: number; island: boolean }[]>();
      const add = (r: LotRect, alongU: boolean, island: boolean): void => {
        const key = alongU ? `u:${r.v0.toFixed(3)}` : `v:${r.u0.toFixed(3)}`;
        const list = rows.get(key) ?? [];
        list.push({ at: alongU ? r.u0 : r.v0, island });
        rows.set(key, list);
      };
      for (const s of layout.stalls) add(s.rect, s.nose[0] === 'v', false);
      for (const i of layout.islands) {
        const alongU = Math.abs(i.u1 - i.u0 - ISLAND_WIDTH_M) < 1e-6;
        add(i, alongU, true);
      }
      for (const [key, list] of rows) {
        list.sort((a, b) => a.at - b.at);
        expect(list[0]!.island, key).toBe(true);
        expect(list[list.length - 1]!.island, key).toBe(true);
        let run = 0;
        for (const item of list) {
          run = item.island ? 0 : run + 1;
          expect(run, key).toBeLessThanOrEqual(SPACES_BETWEEN_ISLANDS);
        }
      }
      expect(layout.trees).toHaveLength(treesFor(layout.provided));
      for (const t of layout.trees) {
        expect(
          layout.islands.some((i) => t.u >= i.u0 && t.u <= i.u1 && t.v >= i.v0 && t.v <= i.v1),
        ).toBe(true);
      }
    },
  );

  it.each(suburban.map((e) => [e.id, e] as const))(
    '%s: the accessible spaces are the ones nearest the entrance',
    (_, e) => {
      const layout = onStreet(e);
      // Stalls are ordered from the middle of the street face, which is the way in except for a face of bay doors.
      const door = layout.bayDoors
        ? { u: (layout.body.u0 + layout.body.u1) / 2, v: layout.entrance.v }
        : layout.entrance;
      const dist = (r: LotRect): number =>
        Math.hypot(
          Math.max(r.u0 - door.u, 0, door.u - r.u1),
          Math.max(r.v0 - door.v, 0, door.v - r.v1),
        );
      const accessible = layout.stalls.filter((s) => s.accessible).map((s) => dist(s.rect));
      if (accessible.length === 0) return;
      const nearest = Math.min(...accessible);
      // The row nearest the door is split at the door and laid outward both
      // ways, so a space across the split can be as near as the first
      // accessible one, give or take a stall and an island. Any space nearer
      // still stands between islands too close for an accessible space and
      // its aisle, so none could go there.
      const segment = (r: LotRect, alongU: boolean): number => {
        const band = layout.islands.filter((i) =>
          alongU ? Math.abs(i.v0 - r.v0) < 1e-6 : Math.abs(i.u0 - r.u0) < 1e-6,
        );
        const lo = Math.max(
          ...band.map((i) => (alongU ? i.u0 : i.v0)).filter((x) => x <= (alongU ? r.u0 : r.v0)),
        );
        const hi = Math.min(
          ...band.map((i) => (alongU ? i.u1 : i.v1)).filter((x) => x >= (alongU ? r.u1 : r.v1)),
        );
        return hi - lo;
      };
      const tightest = 2 * ISLAND_WIDTH_M + ACCESSIBLE_CAR_WIDTH_M + ACCESSIBLE_AISLE_M;
      const slack = STALL_WIDTH_M + ISLAND_WIDTH_M;
      for (const s of layout.stalls) {
        if (s.accessible || dist(s.rect) >= nearest - slack) continue;
        expect(segment(s.rect, s.nose[0] === 'v'), e.id).toBeLessThan(tightest);
      }
    },
  );
});

describe('the lot plan on the map', () => {
  it.each(suburban.map((e) => [e.id, e] as const))(
    '%s: everything stands inside its lot and clear of the body, at every turn and frontage',
    (_, e) => {
      for (const rotation of [0, 1, 2, 3] as const) {
        const lot = footprintForRotation(e, rotation);
        for (const side of ['N', 'E', 'S', 'W'] as const) {
          const plan = lotPlanFor(e, 10, 10, roads[side](lot.w, lot.d), rotation)!;
          expect(plan.edge.side).toBe(side);
          const { layout } = plan;
          const pieces = [
            ...layout.stalls.map((s) => s.rect),
            ...layout.accessAisles,
            ...layout.berths,
            ...layout.islands,
            ...layout.aisles,
            layout.body,
          ];
          for (const r of pieces) expect(inside(r, layout.lot)).toBe(true);
          for (const r of pieces.slice(0, -1)) expect(overlaps(r, layout.body)).toBe(false);
          // And on the map: the lot's corners are the footprint's.
          const a = lotPointToWorld(plan.frame, layout.lot.u0, layout.lot.v0);
          const b = lotPointToWorld(plan.frame, layout.lot.u1, layout.lot.v1);
          expect(Math.min(a.x, b.x)).toBeCloseTo(10 * TILE_METERS, 6);
          expect(Math.max(a.x, b.x)).toBeCloseTo((10 + lot.w) * TILE_METERS, 6);
          expect(Math.min(a.z, b.z)).toBeCloseTo(10 * TILE_METERS, 6);
          expect(Math.max(a.z, b.z)).toBeCloseTo((10 + lot.d) * TILE_METERS, 6);
        }
      }
    },
  );

  it.each(suburban.map((e) => [e.id, e] as const))(
    '%s: the drawn body is the plate its floor is counted on, at every turn',
    (_, e) => {
      const plate = bodyMetresFor(e);
      for (const rotation of [0, 1, 2, 3] as const) {
        const lot = footprintForRotation(e, rotation);
        const roadAt = roads.N(lot.w, lot.d);
        const { layout } = lotPlanFor(e, 10, 10, roadAt, rotation)!;
        const turned = rotation % 2 === 1 ? { w: plate.d, d: plate.w } : plate;
        expect(layout.body.u1 - layout.body.u0).toBeCloseTo(turned.w, 9);
        expect(layout.body.v1 - layout.body.v0).toBeCloseTo(turned.d, 9);
        const base = computeSetbacks(
          e,
          1,
          frontageSetbackFor(e, 10, 10, roadAt, undefined, rotation),
        ).boxes[0]!;
        expect(base.w).toBeCloseTo(plate.w, 9);
        expect(base.d).toBeCloseTo(plate.d, 9);
      }
    },
  );

  it('lays the same lot out the same way every time', () => {
    for (const e of suburban) {
      const req = lotParkingRequirement(e)!;
      const body = bodyMetresFor(e);
      const input = {
        along: e.footprint.w * TILE_METERS,
        depth: e.footprint.d * TILE_METERS,
        bodyAlong: body.w,
        bodyDepth: body.d,
        spaces: req.spaces,
        berths: req.berths,
      };
      expect(computeLotLayout(input)).toEqual(computeLotLayout({ ...input }));
    }
  });

  it('gives downtown kinds no lot plan: offices, hotels and mixed use park at the kerb', () => {
    const downtown = catalog.filter(
      (e) =>
        (e.zone === ZoneType.ComHigh || e.zone === ZoneType.Mixed) &&
        !isDenseLotEntry(e) &&
        e.stacked === undefined,
    );
    expect(downtown.length).toBeGreaterThan(0);
    for (const e of downtown) {
      expect(lotPlanFor(e, 10, 10, roads.N(e.footprint.w, e.footprint.d)), e.id).toBeNull();
      const setback = frontageSetbackFor(e, 10, 10, roads.N(e.footprint.w, e.footprint.d));
      const garage = garageFor(e);
      // A block that parks in a garage slides to its street, which is north here; the rest stand centred.
      expect(setback.centerXM, e.id).toBe(0);
      if (garage) {
        const bodyMid = (garage.body.v0 + garage.body.v1) / 2;
        expect(setback.centerZM, e.id).toBeCloseTo(bodyMid - garage.lotD / 2, 9);
        expect(setback.centerZM, e.id).toBeLessThan(0);
      } else {
        expect(setback.centerZM, e.id).toBe(0);
      }
      expect(setback.spanXM).toBe(0);
      expect(setback.spanZM).toBe(0);
    }
  });

  it('gives every built-in form a lot plan: one drive to its garage and no stalls', () => {
    const forms = catalog.filter((e) => e.stacked !== undefined);
    expect(forms.length).toBeGreaterThan(0);
    for (const e of forms) {
      const plan = lotPlanFor(e, 10, 10, roads.N(e.footprint.w, e.footprint.d));
      expect(plan, e.id).not.toBeNull();
      expect(plan!.layout.aisles, e.id).toHaveLength(1);
      expect(plan!.layout.stalls, e.id).toHaveLength(0);
    }
  });
});

describe('a level-1 dense kind on its larger lot', () => {
  it.each(denseLots.map((e) => [e.id, e] as const))(
    '%s: lays a car park to code on every street side, its body behind its street face',
    (_, e) => {
      for (const side of ['N', 'E', 'S', 'W'] as const) {
        const roadAt = roads[side](e.footprint.w, e.footprint.d);
        const plan = lotPlanFor(e, 10, 10, roadAt)!;
        expect(plan, `${e.id} ${side}`).not.toBeNull();
        expect(plan.layout.fits, `${e.id} ${side}`).toBe(true);
        expect(plan.layout.provided, `${e.id} ${side}`).toBe(lotParkingRequirement(e)!.spaces);
        const setback = frontageSetbackFor(e, 10, 10, roadAt);
        const { body } = plan.layout;
        const bodyCentre = lotPointToWorld(
          plan.frame,
          (body.u0 + body.u1) / 2,
          (body.v0 + body.v1) / 2,
        );
        expect(
          setback.centerXM + (10 + e.footprint.w / 2) * TILE_METERS,
          `${e.id} ${side}`,
        ).toBeCloseTo(bodyCentre.x, 6);
        expect(
          setback.centerZM + (10 + e.footprint.d / 2) * TILE_METERS,
          `${e.id} ${side}`,
        ).toBeCloseTo(bodyCentre.z, 6);
      }
    },
  );

  it.each(denseLots.map((e) => [e.id, e] as const))(
    '%s: keeps its body on its own plate and every stall, aisle and walk inside the lot',
    (_, e) => {
      const plan = lotPlanFor(e, 10, 10, roads.N(e.footprint.w, e.footprint.d))!;
      const lot: LotRect = {
        u0: 0,
        u1: e.footprint.w * TILE_METERS,
        v0: 0,
        v1: e.footprint.d * TILE_METERS,
      };
      const inside = (r: LotRect): boolean =>
        r.u0 >= lot.u0 - 1e-6 &&
        r.u1 <= lot.u1 + 1e-6 &&
        r.v0 >= lot.v0 - 1e-6 &&
        r.v1 <= lot.v1 + 1e-6;
      const { body } = plan.layout;
      expect(body.u1 - body.u0, e.id).toBeCloseTo(bodyMetresFor(e).w, 9);
      expect(body.v1 - body.v0, e.id).toBeCloseTo(bodyMetresFor(e).d, 9);
      for (const r of [
        body,
        ...plan.layout.stalls.map((s) => s.rect),
        ...plan.layout.aisles,
        ...plan.layout.accessAisles,
      ]) {
        expect(inside(r), e.id).toBe(true);
      }
      for (const s of plan.layout.stalls) {
        expect(overlaps(s.rect, body), e.id).toBe(false);
      }
    },
  );
});

describe('the car park as drawn', () => {
  const instance = (catalogId: string) => ({
    id: 1,
    catalogId,
    x: 10,
    z: 10,
    rotation: 0 as const,
    level: 1,
    state: BuildingState.Active,
    problems: 0,
  });
  const north = (x: number, z: number): boolean => z === 9 && x >= 10 && x < 20;

  it('stands one car in each stall, inside it, and a tree in each planted island the rule asks for', () => {
    for (const id of ['ind-warehouse-3', 'com-strip-2', 'com-fuel-1']) {
      const e = catalog.find((c) => c.id === id)!;
      const renderer = new ParkedCarRenderer(new THREE.Scene(), () => 0, catalog, north);
      renderer.apply({ added: [instance(id)], removed: [], updated: [] });
      const plan = lotPlanFor(e, 10, 10, north)!;
      const cars = renderer.stallWorldPositions(1);
      expect(cars, id).toHaveLength(plan.layout.stalls.length);
      plan.layout.stalls.forEach((stall, i) => {
        const a = lotPointToWorld(plan.frame, stall.rect.u0, stall.rect.v0);
        const b = lotPointToWorld(plan.frame, stall.rect.u1, stall.rect.v1);
        const car = cars[i]!;
        const alongNose = stall.nose[0] === 'u' ? 'x' : 'z';
        const across = alongNose === 'x' ? 'z' : 'x';
        // Square in the stall across it; along it a long truck may stand out over the aisle.
        expect(car[across]).toBeGreaterThan(Math.min(a[across], b[across]));
        expect(car[across]).toBeLessThan(Math.max(a[across], b[across]));
      });
      // An island a walk runs through is paved, and its tree is not planted.
      expect(renderer.treePositionsFor(1), id).toHaveLength(
        plan.layout.trees.length - droppedTrees(plan.layout).length,
      );
    }
  });

  it('reaches every berth from a drawn aisle, and meets the street at the curb cut, however credited', () => {
    const touchesAlong = (a: LotRect, b: LotRect): boolean => {
      if (Math.abs(a.u0 - b.u1) < 0.01 || Math.abs(a.u1 - b.u0) < 0.01)
        return a.v0 <= b.v0 + 0.01 && a.v1 >= b.v1 - 0.01;
      if (Math.abs(a.v0 - b.v1) < 0.01 || Math.abs(a.v1 - b.v0) < 0.01)
        return a.u0 <= b.u0 + 0.01 && a.u1 >= b.u1 - 0.01;
      return false;
    };
    for (const e of suburban) {
      const req = lotParkingRequirement(e)!;
      for (const rotation of [0, 1] as const) {
        for (const alongX of [true, false]) {
          for (const credit of [0, Math.floor(req.spaces / 2), req.spaces]) {
            const layout = lotLayoutFor(e, rotation, alongX, credit)!;
            const id = `${e.id} turned ${rotation}, credit ${credit}`;
            for (const b of layout.berths) {
              expect(
                layout.aisles.some((a) => touchesAlong(a, b)),
                id,
              ).toBe(true);
            }
            if (layout.aisles.length === 0) continue;
            const cut = layout.curbCut;
            const atStreet = [...layout.aisles, ...(layout.throat ? [layout.throat] : [])].some(
              (a) => a.v0 < 0.01 && a.u0 < cut.u1 - 0.01 && a.u1 > cut.u0 + 0.01,
            );
            expect(atStreet, id).toBe(true);
          }
        }
      }
    }
  });

  it('draws no car park for a downtown office: its cars stand at the kerb', () => {
    const office = catalog.find((c) => c.kind === 'office')!;
    const renderer = new ParkedCarRenderer(new THREE.Scene(), () => 0, catalog, north);
    renderer.apply({ added: [instance(office.id)], removed: [], updated: [] });
    expect(renderer.hasStripeMesh(1)).toBe(false);
    expect(renderer.treePositionsFor(1)).toHaveLength(0);
    for (const car of renderer.stallWorldPositions(1)) {
      expect(car.z).toBeLessThan(10 * TILE_METERS); // in the street, not on the lot
    }
  });
});

describe('the lot’s paved ground', () => {
  /** A lot rectangle on the map. */
  const onMap = (
    frame: EdgeFrame,
    r: LotRect,
  ): { x0: number; x1: number; z0: number; z1: number } => {
    const a = lotPointToWorld(frame, r.u0, r.v0);
    const b = lotPointToWorld(frame, r.u1, r.v1);
    return {
      x0: Math.min(a.x, b.x),
      x1: Math.max(a.x, b.x),
      z0: Math.min(a.z, b.z),
      z1: Math.max(a.z, b.z),
    };
  };
  const within = (
    p: { x: number; z: number },
    r: { x0: number; x1: number; z0: number; z1: number },
  ): boolean => p.x > r.x0 - 1e-6 && p.x < r.x1 + 1e-6 && p.z > r.z0 - 1e-6 && p.z < r.z1 + 1e-6;

  interface Tri {
    x: number;
    z: number;
    y: number;
    area: number;
  }
  /** The lot renderer's ground for one building on flat land: each triangle's middle, its height and its area. */
  function groundOf(
    e: BuildingCatalogEntry,
    rotation: 0 | 1 | 2 | 3,
    roadAt: (x: number, z: number) => boolean,
  ): { tris: Tri[]; positions: number[]; colors: number[] } {
    const scene = new THREE.Scene();
    new LotRenderer(scene, () => 0, [e], roadAt).apply({
      added: [
        {
          id: 1,
          catalogId: e.id,
          x: 10,
          z: 10,
          rotation,
          level: e.level ?? 1,
          state: BuildingState.Active,
          problems: 0,
        },
      ],
      removed: [],
      updated: [],
    });
    const geometry = (scene.children[0] as THREE.Mesh).geometry;
    const positions = Array.from(geometry.getAttribute('position').array as Float32Array);
    const colors = Array.from(geometry.getAttribute('color').array as Float32Array);
    const tris: Tri[] = [];
    for (let i = 0; i < positions.length; i += 9) {
      const p = (k: number): number => positions[i + k]!;
      const [ax, ay, az, bx, bz, cx, cz] = [p(0), p(1), p(2), p(3), p(5), p(6), p(8)];
      tris.push({
        x: (ax + bx + cx) / 3,
        z: (az + bz + cz) / 3,
        y: ay,
        area: Math.abs((bx - ax) * (cz - az) - (cx - ax) * (bz - az)) / 2,
      });
    }
    return { tris, positions, colors };
  }
  const at = (t: Tri, y: number): boolean => Math.abs(t.y - y) < 1e-4;

  /** The share of a laid-out lot left planted: everything its paving does not cover. */
  function plantedShare(layout: LotLayout): number {
    const { yard, concrete } = lotPaving(layout);
    const rects = [...yard, ...concrete];
    const us = [...new Set(rects.flatMap((r) => [r.u0, r.u1]))].sort((a, b) => a - b);
    const vs = [...new Set(rects.flatMap((r) => [r.v0, r.v1]))].sort((a, b) => a - b);
    let paved = 0;
    for (let i = 0; i + 1 < us.length; i++) {
      for (let j = 0; j + 1 < vs.length; j++) {
        const u = (us[i]! + us[i + 1]!) / 2;
        const v = (vs[j]! + vs[j + 1]!) / 2;
        if (rects.some((r) => u > r.u0 && u < r.u1 && v > r.v0 && v < r.v1)) {
          paved += (us[i + 1]! - us[i]!) * (vs[j + 1]! - vs[j]!);
        }
      }
    }
    const { lot } = layout;
    return 1 - paved / ((lot.u1 - lot.u0) * (lot.v1 - lot.v0));
  }

  it.each(suburban.map((e) => [e.id, e] as const))(
    '%s: credited its whole code, it paves its body, its walks and only what its berths and yards need',
    (_, e) => {
      const req = lotParkingRequirement(e)!;
      for (const rotation of [0, 1, 2, 3] as const) {
        for (const alongX of [true, false]) {
          // A repair shop owes by the street face it stands on, so it is credited what this turn owes.
          const owed = lotLayoutFor(e, rotation, alongX)!.required;
          const layout = lotLayoutFor(e, rotation, alongX, owed)!;
          expect(layout.stalls).toHaveLength(0);
          const { yard, concrete } = lotPaving(layout);
          const walks = [layout.frontWalk, layout.entranceWalk].filter((w) => w !== null);
          // A bank's island between its lanes is concrete too.
          const island = layout.driveThrough?.island ? [layout.driveThrough.island] : [];
          expect(concrete).toEqual([layout.body, ...walks, ...island]);
          const { body, frontWalk, entranceWalk } = layout;
          if (frontWalk) {
            // Along the body's street face, the body's width.
            expect(frontWalk.v1).toBeCloseTo(body.v0, 9);
            expect([frontWalk.u0, frontWalk.u1]).toEqual([body.u0, body.u1]);
          }
          if (entranceWalk) {
            // In from the street to the door.
            expect(entranceWalk.v0).toBe(0);
            expect(entranceWalk.v1).toBeCloseTo(frontWalk ? frontWalk.v0 : body.v0, 9);
            expect(layout.entrance.u).toBeGreaterThanOrEqual(entranceWalk.u0);
            expect(layout.entrance.u).toBeLessThanOrEqual(entranceWalk.u1);
          }
          // A service bay's apron and court are its yard.
          const lube = layout.lube ? [layout.lube.apron, layout.lube.court] : [];
          const yards = [layout.forecourt, layout.rearYard, ...lube].filter((r) => r !== null);
          if (req.berths === 0) {
            // No berth, so no drive: the curb cut is never cut.
            expect(layout.aisles).toHaveLength(0);
            expect(layout.throat).toBeNull();
            expect(yard).toEqual(yards);
          } else {
            const throat = layout.throat ? [layout.throat] : [];
            // The trailer stalls striped in the truck court are the yard's paving too.
            expect(yard).toEqual([
              ...layout.aisles,
              ...throat,
              ...layout.berths,
              ...layout.trailerStalls,
              ...yards,
            ]);
          }
        }
      }
    },
  );

  it('draws a lot that holds nothing on site as lawn, the body’s slab and its walks, with no yard paving', () => {
    const corner = suburban.find((e) => e.id === 'com-low-1')!;
    for (const rotation of [0, 1, 2, 3] as const) {
      const lot = footprintForRotation(corner, rotation);
      const roadAt = roads.N(lot.w, lot.d);
      const { tris } = groundOf(corner, rotation, roadAt);
      const { frame, layout } = lotPlanFor(corner, 10, 10, roadAt, rotation)!;
      const slab = [layout.body, layout.frontWalk, layout.entranceWalk]
        .filter((r) => r !== null)
        .map((r) => onMap(frame, r));
      expect(tris.some((t) => at(t, DRIVE_Y_OFFSET))).toBe(false);
      const offSlab = tris.filter((t) => at(t, WALK_Y_OFFSET) && !slab.some((r) => within(t, r)));
      expect(offSlab).toEqual([]);
      expect(layout.frontWalk).not.toBeNull();
      // A shop at the street line has its front walk on the footway, so it needs no walk in from it.
      if (layout.frontWalk!.v0 > 1e-9) expect(layout.entranceWalk).not.toBeNull();
    }
  });

  const markets = suburban.filter((e) => e.kind === 'supermarket');
  it.each(markets.map((e) => [e.id, e] as const))(
    '%s: paves only what its layout lays, and grass covers the rest of the lot, at every turn and frontage',
    (_, e) => {
      for (const rotation of [0, 1, 2, 3] as const) {
        const lot = footprintForRotation(e, rotation);
        const bounds = {
          x0: 10 * TILE_METERS,
          x1: (10 + lot.w) * TILE_METERS,
          z0: 10 * TILE_METERS,
          z1: (10 + lot.d) * TILE_METERS,
        };
        for (const side of ['N', 'E', 'S', 'W'] as const) {
          const roadAt = roads[side](lot.w, lot.d);
          const { frame, layout } = lotPlanFor(e, 10, 10, roadAt, rotation)!;
          const { yard, concrete } = lotPaving(layout);
          const yardOnMap = yard.map((r) => onMap(frame, r));
          const concreteOnMap = concrete.map((r) => onMap(frame, r));
          const islands = layout.islands.map((r) => onMap(frame, r));
          const shape = carParkShape(layout, true, LOT_CAR_BODY);
          // The paving turned round a planted corner: pieces of fill, on the planted ground.
          const fillsOnMap = shape.fills.map((tri) =>
            onMap(frame, {
              u0: Math.min(...tri.map((p) => p.x)),
              u1: Math.max(...tri.map((p) => p.x)),
              v0: Math.min(...tri.map((p) => p.z)),
              v1: Math.max(...tri.map((p) => p.z)),
            }),
          );
          const { tris } = groundOf(e, rotation, roadAt);
          const id = `${e.id} turned ${rotation}, ${side}`;
          let lawn = 0;
          let paved = 0;
          const stray: Tri[] = [];
          for (const t of tris) {
            if (!within(t, bounds)) stray.push(t);
            if (at(t, LOT_Y_OFFSET)) {
              lawn += t.area;
            } else if (at(t, DRIVE_Y_OFFSET)) {
              paved += t.area;
              // Paving lies on a piece of the yard or a corner fill, and over a planted island only as a fill.
              const onYard = yardOnMap.some((r) => within(t, r));
              const onFill = fillsOnMap.some((r) => within(t, r));
              if ((!onYard && !onFill) || (!onFill && islands.some((r) => within(t, r)))) {
                stray.push(t);
              }
            } else if (!at(t, WALK_Y_OFFSET) || !concreteOnMap.some((r) => within(t, r))) {
              stray.push(t);
            }
          }
          expect(stray, id).toEqual([]);
          const polygonArea = (pts: readonly { x: number; z: number }[]): number =>
            Math.abs(
              pts.reduce((s, p, i) => {
                const q = pts[(i + 1) % pts.length]!;
                return s + p.x * q.z - q.x * p.z;
              }, 0) / 2,
            );
          const area = (r: LotRect): number => {
            const radii = shape.rounded.get(r);
            const outline = { x: r.u0, z: r.v0, w: r.u1 - r.u0, d: r.v1 - r.v0 };
            return radii ? polygonArea(roundedRect(outline, radii)) : outline.w * outline.d;
          };
          expect(lawn).toBeCloseTo((bounds.x1 - bounds.x0) * (bounds.z1 - bounds.z0), 0);
          // Every piece of the yard is laid, each once, with its rounded corners cut and the fills added.
          expect(paved).toBeCloseTo(
            yard.reduce((s, r) => s + area(r), 0) +
              shape.fills.reduce((s, tri) => s + polygonArea(tri), 0),
            0,
          );
          expect(plantedShare(layout)).toBeGreaterThan(0);
        }
      }
    },
  );

  it.each(suburban.map((e) => [e.id, e] as const))(
    '%s: lays the same ground every time, at every turn, and the same planted share either way up',
    (_, e) => {
      for (const rotation of [0, 1, 2, 3] as const) {
        const lot = footprintForRotation(e, rotation);
        const roadAt = roads.N(lot.w, lot.d);
        const first = groundOf(e, rotation, roadAt);
        const again = groundOf(e, rotation, roadAt);
        expect(again.positions).toEqual(first.positions);
        expect(again.colors).toEqual(first.colors);
        if (rotation >= 2) {
          const turned = (r: 0 | 1 | 2 | 3): LotLayout => lotPlanFor(e, 10, 10, roadAt, r)!.layout;
          expect(plantedShare(turned(rotation))).toBeCloseTo(
            plantedShare(turned((rotation - 2) as 0 | 1)),
            9,
          );
        }
      }
    },
  );
});

describe('a restaurant’s drive-through lane', () => {
  const restaurants = suburban.filter((e) => e.kind === 'restaurant');
  const layouts = restaurants.flatMap((e) =>
    ([0, 1, 2, 3] as const).flatMap((rotation) =>
      [true, false].map((alongX) => ({
        e,
        label: `${e.id} turned ${rotation}${alongX ? ' along x' : ''}`,
        layout: lotLayoutFor(e, rotation, alongX)!,
      })),
    ),
  );
  const laned = layouts.filter((l) => l.layout.driveThrough !== null);

  it('is laid on a lot that has room for it, and on none that has not', () => {
    expect(laned.length).toBeGreaterThan(0);
    expect(layouts.length - laned.length).toBeGreaterThan(0);
    const laneKinds = ['restaurant', 'pharmacy', 'bank'];
    for (const e of suburban.filter((c) => !laneKinds.includes(c.kind ?? ''))) {
      expect(onStreet(e).driveThrough, e.id).toBeNull();
    }
  });

  it('runs 3.66 m wide, inside the lot, on ground no stall, berth, island, walk, yard or the body stands on', () => {
    for (const { label, layout } of laned) {
      const lane = layout.driveThrough!;
      const taken = [
        layout.body,
        ...layout.stalls.map((s) => s.rect),
        ...layout.accessAisles,
        ...layout.islands,
        ...layout.berths,
        ...[layout.forecourt, layout.rearYard, layout.frontWalk, layout.entranceWalk].filter(
          (r) => r !== null,
        ),
      ];
      expect(lane.rects.length, label).toBeGreaterThan(0);
      expect(lane.rects.length, label).toBeLessThanOrEqual(2);
      for (const r of lane.rects) {
        expect(inside(r, layout.lot), label).toBe(true);
        expect(Math.min(r.u1 - r.u0, r.v1 - r.v0), label).toBeCloseTo(DRIVE_THROUGH_LANE_M, 9);
        for (const t of taken) expect(overlaps(r, t), label).toBe(false);
      }
    }
  });

  it('leaves from the drive, runs beside the body, and is long enough for three cars', () => {
    for (const { label, layout } of laned) {
      const lane = layout.driveThrough!;
      const drive = [...layout.aisles, ...(layout.throat ? [layout.throat] : [])];
      const [first] = lane.rects;
      const touches = drive.some(
        (a) =>
          a.u0 <= first!.u1 + 0.01 &&
          first!.u0 <= a.u1 + 0.01 &&
          a.v0 <= first!.v1 + 0.01 &&
          first!.v0 <= a.v1 + 0.01,
      );
      expect(touches, label).toBe(true);
      expect(lane.length, label).toBeGreaterThanOrEqual(18.3 - 1e-9);
      const { body } = layout;
      const beside = (r: LotRect): boolean =>
        Math.abs(r.u0 - body.u1) < 0.01 ||
        Math.abs(r.u1 - body.u0) < 0.01 ||
        Math.abs(r.v0 - body.v1) < 0.01;
      expect(lane.rects.every(beside), label).toBe(true);
    }
  });

  it('opens its pickup window in the body’s wall beside the lane’s last stretch', () => {
    for (const { label, layout } of laned) {
      const { pickup } = layout.driveThrough!;
      const { body } = layout;
      if (pickup.face === 'v+') {
        expect(pickup.at.v, label).toBeCloseTo(body.v1, 9);
        expect(pickup.at.u, label).toBeGreaterThan(body.u0);
        expect(pickup.at.u, label).toBeLessThan(body.u1);
      } else {
        expect(pickup.at.u, label).toBeCloseTo(pickup.face === 'u+' ? body.u1 : body.u0, 9);
        expect(pickup.at.v, label).toBeGreaterThan(body.v0);
        expect(pickup.at.v, label).toBeLessThan(body.v1);
      }
    }
  });

  it('is laid after the car park, so the code’s count and every stall are the same with or without it', () => {
    for (const e of restaurants) {
      const req = lotParkingRequirement(e)!;
      const body = bodyMetresFor(e);
      const input = {
        along: e.footprint.w * TILE_METERS,
        depth: e.footprint.d * TILE_METERS,
        bodyAlong: body.w,
        bodyDepth: body.d,
        spaces: req.spaces,
        berths: req.berths,
      };
      const without = computeLotLayout(input);
      const withLane = computeLotLayout({ ...input, driveThrough: true });
      expect(withLane, e.id).toEqual({ ...without, driveThrough: withLane.driveThrough });
      expect(without.driveThrough).toBeNull();
    }
  });

  it('is paved in the darker drive colour, over the yard, in the chunk’s own mesh', () => {
    const found = restaurants
      .flatMap((e) =>
        ([0, 1, 2, 3] as const).map((rotation) => {
          const lot = footprintForRotation(e, rotation);
          const roadAt = roads.N(lot.w, lot.d);
          return { e, rotation, roadAt, plan: lotPlanFor(e, 10, 10, roadAt, rotation)! };
        }),
      )
      .find((c) => c.plan.layout.driveThrough !== null)!;
    expect(lotPaving(found.plan.layout).lane).toEqual(found.plan.layout.driveThrough!.rects);

    const scene = new THREE.Scene();
    const renderer = new LotRenderer(scene, () => 0, [found.e], found.roadAt);
    renderer.apply({
      added: [
        {
          id: 1,
          catalogId: found.e.id,
          x: 10,
          z: 10,
          rotation: found.rotation,
          level: found.e.level ?? 1,
          state: BuildingState.Active,
          problems: 0,
        },
      ],
      removed: [],
      updated: [],
    });
    expect(scene.children.filter((c) => (c as THREE.Mesh).isMesh)).toHaveLength(1);
    const geometry = (scene.children[0] as THREE.Mesh).geometry;
    const positions = geometry.getAttribute('position').array as Float32Array;
    const colors = geometry.getAttribute('color').array as Float32Array;
    const dark = materialUnit('darkAsphalt');
    let laneVertices = 0;
    for (let i = 0; i < positions.length; i += 3) {
      if (Math.abs(positions[i + 1]! - LANE_Y_OFFSET) > 1e-4) continue;
      laneVertices += 1;
      for (let k = 0; k < 3; k += 1) expect(colors[i + k]).toBeCloseTo(dark[k]!, 5);
    }
    expect(laneVertices).toBeGreaterThan(0);
  });
});

describe('a lot plan on a framed parcel', () => {
  const parcel: ParcelFrame = { x: 212.5, z: 340.25, heading: 0.6 };
  const shop = suburban.find(
    (e) =>
      e.category === 'com' &&
      e.footprint.w === 2 &&
      e.footprint.d === 2 &&
      onStreet(e).provided > 0,
  )!;
  const W = 2 * TILE_METERS;
  const D = 2 * TILE_METERS;
  /** A lot point as the parcel measures it: u along the kerb, v in from the kerb line. */
  const inParcel = (frame: EdgeFrame, u: number, v: number): { u: number; v: number } => {
    const p = lotPointToWorld(frame, u, v);
    return toLocal(parcel, p.x, p.z);
  };

  it('lays the north-fronting layout in the parcel’s frame, its curb cut on the kerb line inside the frontage', () => {
    expect(shop).toBeDefined();
    const plan = framedLotPlanFor(shop, parcel, null)!;
    expect(plan).not.toBeNull();
    expect(plan.kerbCredit).toBe(0);
    expect(plan.layout).toEqual(onStreet(shop));
    const cut = plan.layout.curbCut;
    const centre = inParcel(plan.frame, (cut.u0 + cut.u1) / 2, 0);
    expect(Math.abs(centre.v)).toBeLessThan(1.3);
    expect(centre.u).toBeGreaterThan(0);
    expect(centre.u).toBeLessThan(W);
    const rects: LotRect[] = [
      plan.layout.lot,
      plan.layout.body,
      ...plan.layout.stalls.map((s) => s.rect),
      ...plan.layout.aisles,
    ];
    for (const r of rects) {
      for (const [u, v] of [
        [r.u0, r.v0],
        [r.u1, r.v1],
      ]) {
        const p = inParcel(plan.frame, u!, v!);
        expect(p.u).toBeGreaterThanOrEqual(-EPS);
        expect(p.u).toBeLessThanOrEqual(W + EPS);
        expect(p.v).toBeGreaterThanOrEqual(-EPS);
        expect(p.v).toBeLessThanOrEqual(D + EPS);
      }
    }
  });

  it('credits the stalls its free road gives the frontage, and lays the rest on site', () => {
    const asked: [ParcelFrame, number][] = [];
    const credited = framedLotPlanFor(shop, parcel, (f, wM) => {
      asked.push([f, wM]);
      return 2;
    })!;
    expect(asked).toEqual([[parcel, W]]);
    expect(credited.kerbCredit).toBe(2);
    expect(credited.layout).toEqual(lotLayoutFor(shop, 0, true, 2));
  });

  it('names the road tile across the middle of its frontage', () => {
    const plan = framedLotPlanFor(shop, parcel, null)!;
    const out = lotPointToWorld(plan.frame, W / 2, -TILE_METERS / 2);
    expect(plan.edge).toEqual({
      side: 'N',
      edgeTiles: 2,
      roadTileX: Math.floor(out.x / TILE_METERS),
      roadTileZ: Math.floor(out.z / TILE_METERS),
    });
  });

  it('is null for a kind that parks no lot to code', () => {
    const tower = catalog.find((e) => lotParkingRequirement(e) === null && e.category === 'com')!;
    expect(framedLotPlanFor(tower, parcel, null)).toBeNull();
  });

  it('is the plan every site reads: the parcel’s frame on a curve, the grid’s elsewhere', () => {
    const framed = lotPlanAt(
      shop,
      { x: 10, z: 17, rotation: 0, frame: parcel },
      () => false,
      null,
      null,
    )!;
    expect(framed.frame).toEqual({ x: parcel.x, z: parcel.z, heading: 0.6, mirror: 1 });
    const roadAt = (x: number, z: number): boolean => z === 9 && x >= 10 && x < 12;
    expect(lotPlanAt(shop, { x: 10, z: 10, rotation: 0 }, roadAt, null, null)).toEqual(
      lotPlanFor(shop, 10, 10, roadAt, 0, null),
    );
  });
});
