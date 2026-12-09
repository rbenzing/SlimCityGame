import { TILE_METERS, inBounds } from '../../src/shared/constants';
import { RoadTier, ZoneType } from '../../src/shared/types';
import type { BuildingInstance } from '../../src/shared/types';
import { footprintForRotation } from '../../src/shared/footprint';
import { buildingCorners } from '../../src/shared/lotframe';
import { platOf, platSourceOf } from '../../src/world/plat';
import { buildRoadCells } from '../../src/world/roadnet';
import { yardRowsBehind } from '../../src/world/yard';
import { freeRoadCover } from '../../src/world/freeroads';
import { FenceBook, fenceLotOf, fenceLotOfRect, trimFence } from '../../src/render/fencelines';
import { isHouseEntry } from '../../src/render/archetypes';
import { lotToWorld, planHouseLot } from '../../src/render/houselot';
import type { YardLookup } from '../../src/render/houselot';
import { streetLookupOf } from '../../src/render/frontage';
import { entryOf, standingBuildings } from './sim';
import { freeRoadLines, nearest, type RoadLine } from './angledmeasure';
import type { Rig } from './angledrig';

const STEP_M = 0.5;

/** How one home's lot, drawn yard ground and trimmed fence stand to the free roads, as the page draws them. */
export interface YardReading {
  id: number;
  kind: string;
  /** Whether the home stands in a frame turned to a road off the grid. */
  framed: boolean;
  /** Rows of yard behind the lot. */
  yardRows: number;
  x: number;
  z: number;
  /** Least gap from any point of the home's own tiles to a road's right-of-way edge, metres; negative is on the road. */
  bodyGap: number;
  /** The same for the tiles of the yard rows behind the lot. */
  yardTilesGap: number;
  /** The same for the drawn lot ground: the lot rectangle, yard included. */
  groundGap: number;
  /** The drawn lot ground's corners in world metres. */
  groundQuad: Pt[];
  /** The same for the trimmed fence panels' centre lines. */
  fenceGap: number;
  fenceRuns: number;
  /** The trimmed runs as world segments. */
  fenceWorld: { a: Pt; b: Pt }[];
  /** Runs the kit planned before any were cut back. */
  plannedRuns: number;
}

const gapOf = (p: { x: number; z: number }, lines: readonly RoadLine[]): number => {
  let g = Infinity;
  for (const l of lines) g = Math.min(g, nearest(p, l.samples).dist - l.half);
  return g;
};

type Pt = { x: number; z: number };

/** Distance from a point to a convex quad: zero inside it. */
function distToQuad(p: Pt, quad: readonly Pt[]): number {
  let inside = true;
  let best = Infinity;
  for (let i = 0; i < quad.length; i++) {
    const a = quad[i]!;
    const b = quad[(i + 1) % quad.length]!;
    const ex = b.x - a.x;
    const ez = b.z - a.z;
    const cross = ex * (p.z - a.z) - ez * (p.x - a.x);
    const turn =
      (quad[1]!.x - quad[0]!.x) * (quad[2]!.z - quad[0]!.z) -
      (quad[1]!.z - quad[0]!.z) * (quad[2]!.x - quad[0]!.x);
    if (cross * turn < 0) inside = false;
    const t = Math.max(0, Math.min(1, ((p.x - a.x) * ex + (p.z - a.z) * ez) / (ex * ex + ez * ez)));
    best = Math.min(best, Math.hypot(p.x - (a.x + ex * t), p.z - (a.z + ez * t)));
  }
  return inside ? 0 : best;
}

/** The least gap between a convex quad and the roads' right-of-way edges: negative where the road's centre line comes within its half width. */
function quadGap(corners: readonly Pt[], lines: readonly RoadLine[]): number {
  let g = Infinity;
  for (const l of lines)
    for (const p of l.samples) g = Math.min(g, distToQuad(p, corners) - l.half);
  return g;
}

/**
 * A road off the grid as drawn: its rounded end cap stands inside the road's
 * length, so each end's last `half` metres of centre line carry no cross-section
 * beyond the end point.
 */
function drawnLine(l: RoadLine): RoadLine {
  const s = l.samples;
  const cut = (pts: typeof s): typeof s => {
    let run = 0;
    for (let i = 1; i < pts.length; i++) {
      const seg = Math.hypot(pts[i]!.x - pts[i - 1]!.x, pts[i]!.z - pts[i - 1]!.z);
      if (run + seg >= l.half) {
        const t = (l.half - run) / seg;
        const a = pts[i - 1]!;
        const b = pts[i]!;
        return [{ x: a.x + (b.x - a.x) * t, z: a.z + (b.z - a.z) * t }, ...pts.slice(i)];
      }
      run += seg;
    }
    return [];
  };
  const head = cut(s);
  const tail = cut([...head].reverse()).reverse();
  return { samples: tail, half: l.half };
}

/** Reads every standing home against the free roads, the way main.ts builds the lot, the yard rows and the fences. */
export function readYards(rig: Rig): { readings: YardReading[]; lines: RoadLine[] } {
  const m = rig.mirror;
  const lines = freeRoadLines(rig)
    .map(drawnLine)
    .filter((l) => l.samples.length > 1);
  const net = m.roads;
  const all = [...standingBuildings(rig.h).values()];
  const rects = all.map((b) => {
    const { w, d } = footprintForRotation(entryOf(b), b.rotation);
    return buildingCorners({ x: b.x, z: b.z, w, d, frame: b.frame });
  });
  const src = platSourceOf(
    m,
    net ? buildRoadCells(net, m.size) : null,
    undefined,
    (id) => m.profileById(id),
    rects,
    all.flatMap((b, i) => (b.frame ? [rects[i]!] : [])),
  );
  const plat = platOf(src, ZoneType.ResLow);
  const yardRows: YardLookup = (lot) => yardRowsBehind(src, plat, lot);
  const street = streetLookupOf(
    (x, z) => (m.roadTier[z * m.size + x] ?? 0) as RoadTier,
    (x, z) => m.drawnProfileAt(x, z),
  );
  // The page's own predicate: a tile on the map holding a road of the grid.
  const roadAt = (x: number, z: number): boolean =>
    inBounds(x, z) && m.roadTier[z * m.size + x] !== RoadTier.None;
  // The page's metre test: a grid road's tile, or a road off the grid's right of way.
  const covers = net ? freeRoadCover(net, (id) => m.profileById(id)) : () => false;
  const roadUnderM = (x: number, z: number): boolean =>
    roadAt(Math.floor(x / TILE_METERS), Math.floor(z / TILE_METERS)) || covers(x, z);
  const book = new FenceBook();
  const homes: { b: BuildingInstance; plan: NonNullable<ReturnType<typeof planHouseLot>> }[] = [];
  all.forEach((b, i) => {
    if (!isHouseEntry(entryOf(b))) book.set(fenceLotOfRect(b.id, rects[i]!));
  });
  for (const b of all) {
    const entry = entryOf(b);
    if (!isHouseEntry(entry)) continue;
    const plan = planHouseLot(b, entry, roadAt, street, yardRows);
    if (!plan) continue;
    homes.push({ b, plan });
    book.set(fenceLotOf(b.id, plan, true));
  }
  const readings: YardReading[] = [];
  for (const { b, plan } of homes) {
    const entry = entryOf(b);
    const { w, d } = footprintForRotation(entry, b.rotation);
    const body = quadGap(buildingCorners({ x: b.x, z: b.z, w, d, frame: b.frame }), lines);
    let yardTiles = Infinity;
    const rows = plan.yardDepthM / TILE_METERS;
    if (rows > 0) {
      const lot = plan.edge ? plan.edge.side : 'N';
      const x0 = lot === 'E' ? b.x - rows : b.x;
      const z0 = lot === 'S' ? b.z - rows : b.z;
      const yw = lot === 'E' || lot === 'W' ? rows : w;
      const yd = lot === 'N' || lot === 'S' ? rows : d;
      yardTiles = quadGap(
        buildingCorners({
          x: lot === 'W' ? b.x + w : x0,
          z: lot === 'N' ? b.z + d : z0,
          w: yw,
          d: yd,
        }),
        lines,
      );
    }
    const groundQuad = [
      lotToWorld(plan.frame, 0, 0),
      lotToWorld(plan.frame, plan.edgeLenM, 0),
      lotToWorld(plan.frame, plan.edgeLenM, plan.lotDepthM),
      lotToWorld(plan.frame, 0, plan.lotDepthM),
    ];
    const ground = quadGap(groundQuad, lines);
    const lot = book.get(b.id)!;
    const runs = trimFence(lot, book.neighboursOf(lot), roadUnderM);
    let fence = Infinity;
    for (const r of runs) {
      const len = Math.hypot(r.u1 - r.u0, r.v1 - r.v0);
      for (let t = 0; t <= len; t += STEP_M) {
        const k = len === 0 ? 0 : t / len;
        fence = Math.min(
          fence,
          gapOf(lotToWorld(plan.frame, r.u0 + (r.u1 - r.u0) * k, r.v0 + (r.v1 - r.v0) * k), lines),
        );
      }
    }
    readings.push({
      id: b.id,
      kind: b.catalogId,
      framed: b.frame !== undefined,
      yardRows: plan.yardDepthM / TILE_METERS,
      x: b.x,
      z: b.z,
      bodyGap: body,
      yardTilesGap: yardTiles,
      groundGap: ground,
      groundQuad,
      fenceGap: fence,
      fenceRuns: runs.length,
      fenceWorld: runs.map((r) => ({
        a: lotToWorld(plan.frame, r.u0, r.v0),
        b: lotToWorld(plan.frame, r.u1, r.v1),
      })),
      plannedRuns: plan.yard.fence.length,
    });
  }
  return { readings, lines };
}
