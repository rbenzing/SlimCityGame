import { RoadTier } from '../../src/shared/types';
import type { BuildingInstance, MapData } from '../../src/shared/types';
import { presetProfileForTier, profileWidth } from '../../src/shared/roadprofile';
import { platOf, platSourceOf } from '../../src/world/plat';
import { buildRoadCells } from '../../src/world/roadnet';
import { entryOf, roadRow, run, standingBuildings } from './sim';
import { brush, layRoad, makeRig, strokeAlong, type Rig } from './angledrig';
import {
  footprintOf,
  freeRoadLines,
  measure,
  sharedArea,
  type Measure,
  type RoadLine,
} from './angledmeasure';

const DEG = Math.PI / 180;

/** Where every road in these runs begins: the east end of a grid street that carries the town's power and water. */
export const JOIN = { x: 1010, z: 810 };
/** The stretch of road, in metres from the join, a run is judged on. */
export const WINDOW: [number, number] = [20, 220];

export type RoadShape = number | 'curve' | 'grid';

export interface GrownSide {
  zone: string;
  /** Kerb length (m) of the window with a building's frontage on it. */
  builtM: number;
  unbuiltM: number;
  /** Parcels the plat cut, and their kerb frontage (m), before any growth. */
  parcels: number;
  parcelFrontageM: number;
  /** Metres of the window's kerb the plat left uncut. */
  uncutM: number;
  /** Zoned tile centres in the lot-deep band along the window, which bounds the parcels a half lot can claim by centre. */
  centres: number;
  tilesZoned: number;
  buildings: Measure[];
  levels: number[];
  kinds: string[];
}

export interface GrownRun {
  shape: RoadShape;
  tier: RoadTier;
  roadOk: boolean;
  plus: GrownSide;
  minus: GrownSide;
  overlaps: string[];
  rig: Rig;
}

const zoneIdOf = (tool: string): number =>
  ({
    'zone.resLow': 1,
    'zone.resHigh': 2,
    'zone.comLow': 3,
    'zone.comHigh': 4,
    'zone.industrial': 5,
    'zone.resMediumRow': 6,
    'zone.resMedium': 7,
    'zone.mixed': 8,
    'zone.agriculture': 9,
    'zone.indHeavy': 10,
  })[tool] ?? 0;

/** The road laid beside the town's street, ready for zones: returns the rig, the heading and the road lines. */
export function layTown(
  shape: RoadShape,
  tier: RoadTier,
  map?: MapData,
): { rig: Rig; heading: number; lines: RoadLine[]; roadOk: boolean; half: number } {
  const rig = makeRig(map);
  const stub = shape === 'grid' ? 36 : 21;
  run(rig.h, rig.seq++, [{ kind: 'buildRoad', tier, tiles: roadRow(30, 40, stub) }]);
  run(rig.h, rig.seq++, [
    { kind: 'placeBuilding', catalogId: 'wind-turbine', x: 30, z: 39, rotation: 0 },
    { kind: 'placeBuilding', catalogId: 'wind-turbine', x: 34, z: 39, rotation: 0 },
    { kind: 'placeBuilding', catalogId: 'water-tower', x: 38, z: 39, rotation: 0 },
  ]);
  let heading = 0;
  let roadOk = true;
  if (shape === 'curve') {
    // Bends away from the east, then straightens: an arc of about 20 degrees a hundred metres.
    roadOk = layRoad(
      rig,
      tier,
      JOIN,
      { x: JOIN.x + 236, z: JOIN.z + 84 },
      { x: JOIN.x + 150, z: JOIN.z + 15 },
    );
    heading = 0;
  } else if (shape !== 'grid') {
    heading = shape * DEG;
    roadOk = layRoad(rig, tier, JOIN, {
      x: JOIN.x + 240 * Math.cos(heading),
      z: JOIN.z + 240 * Math.sin(heading),
    });
  }
  rig.h.ticks(2);
  const half = profileWidth(presetProfileForTier(tier)) / 2;
  const lines: RoadLine[] =
    shape === 'grid'
      ? [
          {
            samples: [
              { x: JOIN.x, z: JOIN.z },
              { x: 1700, z: JOIN.z },
            ],
            half,
          },
        ]
      : freeRoadLines(rig).filter((l) =>
          l.samples.some((p) => Math.abs(p.x - JOIN.x) > 30 || Math.abs(p.z - JOIN.z) > 30),
        );
  return { rig, heading, lines, roadOk, half };
}

/** The side of the road a point is on: 1 where the normal (-sin, cos) of the road at its nearest point points. */
function sideOf(m: Measure, b: BuildingInstance, line: RoadLine): 1 | -1 {
  void m;
  const e = entryOf(b);
  const fp = footprintOf(b, e);
  const c = fp.corners;
  const mid = { x: (c[0]!.x + c[2]!.x) / 2, z: (c[0]!.z + c[2]!.z) / 2 };
  let best = Infinity;
  let sign: 1 | -1 = 1;
  for (let i = 1; i < line.samples.length; i++) {
    const a = line.samples[i - 1]!;
    const q = line.samples[i]!;
    const d = Math.hypot(mid.x - (a.x + q.x) / 2, mid.z - (a.z + q.z) / 2);
    if (d < best) {
      best = d;
      sign = (q.x - a.x) * (mid.z - a.z) - (q.z - a.z) * (mid.x - a.x) > 0 ? 1 : -1;
    }
  }
  return sign;
}

function builtLength(arcs: [number, number][]): number {
  const clipped = arcs
    .map(([a, b]) => [Math.max(WINDOW[0], a), Math.min(WINDOW[1], b)] as [number, number])
    .filter(([a, b]) => b > a)
    .sort((p, q) => p[0] - q[0]);
  let total = 0;
  let reach = WINDOW[0];
  for (const [a, b] of clipped) {
    if (b <= reach) continue;
    total += b - Math.max(a, reach);
    reach = b;
  }
  return total;
}

/** What the plat cut along one side of a run's road, before any growth. */
export interface PlatSide {
  /** Parcels whose kerb start falls in the window, and their frontage (m). */
  parcels: number;
  frontage: number;
  /** Metres of the window's kerb no parcel covers. */
  uncutM: number;
  /** Zoned tile centres in the half-lot-deep band along the window: the most parcels a half lot can claim. */
  centres: number;
  tiles: number;
}

/**
 * A road laid and the two zones painted along its sides the way a player
 * brushes them, with what the plat cuts there read before anything grows.
 */
export function platRun(
  shape: RoadShape,
  tier: RoadTier,
  plusTool: string,
  minusTool: string,
): {
  rig: Rig;
  heading: number;
  lines: RoadLine[];
  roadOk: boolean;
  half: number;
  platSides: Map<number, PlatSide>;
} {
  const { rig, heading, lines, roadOk, half } = layTown(shape, tier);
  // Work for the new town: industrial ground beside its own street.
  brush(rig, 'zone.industrial', strokeAlong({ x: 610, z: 810 }, 0, 0, 380, 28));
  const sides = [
    { side: 1 as const, tool: plusTool },
    { side: -1 as const, tool: minusTool },
  ];
  for (const { side, tool } of sides) {
    for (const off of [half + 6, half + 26, half + 46]) {
      const path =
        shape === 'curve'
          ? curveStroke(side * off)
          : strokeAlong(JOIN, heading, 10, 230, side * off);
      brush(rig, tool, path);
    }
  }
  rig.h.ticks(2);
  const m = rig.mirror;
  const platSides = new Map<number, PlatSide>();
  for (const { side, tool } of sides) {
    const zone = zoneIdOf(tool);
    const source = platSourceOf(
      m,
      m.roads ? buildRoadCells(m.roads, m.size) : null,
      undefined,
      (id) => m.profileById(id),
    );
    const plat = platOf(source, zone as never);
    // Only the parcels whose kerb falls on this side of the road, within the window.
    let parcels = 0;
    let frontage = 0;
    const arcs: [number, number][] = [];
    for (const f of plat.framed) {
      if (f.side !== side || f.s < WINDOW[0] || f.s > WINDOW[1]) continue;
      parcels++;
      frontage += f.w;
      arcs.push([f.s, f.s + f.w]);
    }
    for (const p of plat.parcels) {
      const cz = (p.z + p.d / 2) * 20;
      const px = p.x * 20 - JOIN.x;
      if (
        shape === 'grid' &&
        (cz > JOIN.z ? 1 : -1) === side &&
        px >= WINDOW[0] &&
        px <= WINDOW[1]
      ) {
        const along = (p.front === 'N' || p.front === 'S' ? p.w : p.d) * 20;
        parcels++;
        frontage += along;
        arcs.push([px, px + along]);
      }
    }
    let tiles = 0;
    for (let i = 0; i < m.zone.length; i++) if (m.zone[i] === zone) tiles++;
    // A parcel claims the tiles whose centres it holds, so a band one tile deep
    // holds the parcels it can cut as many as it holds zoned centres.
    let centres = 0;
    if (typeof shape === 'number') {
      for (let tz = 0; tz < m.size; tz++) {
        for (let tx = 0; tx < m.size; tx++) {
          const px = (tx + 0.5) * 20 - JOIN.x;
          const pz = (tz + 0.5) * 20 - JOIN.z;
          const along = px * Math.cos(heading) + pz * Math.sin(heading);
          const off = (-px * Math.sin(heading) + pz * Math.cos(heading)) * side;
          if (
            along >= WINDOW[0] &&
            along < WINDOW[1] + 20 &&
            off >= half &&
            off < half + 20 &&
            m.zone[tz * m.size + tx] === zone
          ) {
            centres++;
          }
        }
      }
    }
    platSides.set(side, {
      parcels,
      frontage,
      uncutM: WINDOW[1] - WINDOW[0] - builtLength(arcs),
      centres,
      tiles,
    });
  }
  return { rig, heading, lines, roadOk, half, platSides };
}

/**
 * A road laid, the same two zones painted along its sides the way a player
 * brushes them, the town grown until its building count stops changing, and
 * every building measured against the road it fronts.
 */
export function growRun(
  shape: RoadShape,
  tier: RoadTier,
  plusTool: string,
  minusTool: string,
  maxTicks = 9000,
): GrownRun {
  const { rig, lines, roadOk, platSides } = platRun(shape, tier, plusTool, minusTool);
  const m = rig.mirror;
  const parcelsOf = new Map<number, PlatSide>();
  for (const [side, cut] of platSides) parcelsOf.set(side, cut);
  let last = -1;
  let stable = 0;
  for (let t = 0; t < maxTicks; t += 500) {
    rig.h.ticks(500);
    const n = standingBuildings(rig.h).size;
    stable = n === last ? stable + 1 : 0;
    last = n;
    if (stable >= 3) break;
  }
  const roadAt = (x: number, z: number): boolean => m.roadTier[z * 256 + x] !== 0;
  const all = [...standingBuildings(rig.h).values()].filter(
    (b) => b.catalogId !== 'wind-turbine' && b.catalogId !== 'water-tower',
  );
  // Only what stands beside the road, not the industrial ground on the town street.
  const beside = all.filter((b) => {
    const fp = footprintOf(b, entryOf(b));
    const c = fp.corners;
    const mx = (c[0]!.x + c[2]!.x) / 2;
    const mz = (c[0]!.z + c[2]!.z) / 2;
    void mz;
    return mx > JOIN.x - 10;
  });
  const line = lines[0]!;
  const grown = (side: 1 | -1, tool: string): GrownSide => {
    const mine = beside.filter((b) => sideOf(undefined as never, b, line) === side);
    const ms = mine.map((b) => measure(b, lines, roadAt));
    const sent = parcelsOf.get(side)!;
    const built = builtLength(ms.map((x) => x.arc));
    return {
      zone: tool,
      builtM: built,
      unbuiltM: WINDOW[1] - WINDOW[0] - built,
      parcels: sent.parcels,
      parcelFrontageM: sent.frontage,
      uncutM: sent.uncutM,
      centres: sent.centres,
      tilesZoned: sent.tiles,
      buildings: ms,
      levels: mine.map((b) => b.level),
      kinds: mine.map((b) => b.catalogId),
    };
  };
  const plus = grown(1, plusTool);
  const minus = grown(-1, minusTool);
  const overlaps: string[] = [];
  const fps = beside.map((b) => footprintOf(b, entryOf(b)).corners);
  for (let i = 0; i < fps.length; i++)
    for (let j = i + 1; j < fps.length; j++) {
      const area = sharedArea(fps[i]!, fps[j]!);
      if (area > 0.5)
        overlaps.push(`${beside[i]!.catalogId}/${beside[j]!.catalogId} ${area.toFixed(1)} m2`);
    }
  return { shape, tier, roadOk, plus, minus, overlaps, rig };
}

/** The tiles a brush walks beside the curve, `off` metres out from the arc's centre line. */
function curveStroke(off: number): { x: number; z: number }[] {
  // The arc is a quadratic Bezier from the join through its control to the far end.
  const p0 = JOIN;
  const p1 = { x: JOIN.x + 150, z: JOIN.z + 15 };
  const p2 = { x: JOIN.x + 236, z: JOIN.z + 84 };
  const out: { x: number; z: number }[] = [];
  const seen = new Set<string>();
  for (let t = 0.04; t <= 0.96; t += 0.004) {
    const x = (1 - t) * (1 - t) * p0.x + 2 * (1 - t) * t * p1.x + t * t * p2.x;
    const z = (1 - t) * (1 - t) * p0.z + 2 * (1 - t) * t * p1.z + t * t * p2.z;
    const dx = 2 * (1 - t) * (p1.x - p0.x) + 2 * t * (p2.x - p1.x);
    const dz = 2 * (1 - t) * (p1.z - p0.z) + 2 * t * (p2.z - p1.z);
    const len = Math.hypot(dx, dz);
    const tx = Math.floor((x + (-dz / len) * off) / 20);
    const tz = Math.floor((z + (dx / len) * off) / 20);
    const key = `${tx},${tz}`;
    if (seen.has(key)) continue;
    seen.add(key);
    out.push({ x: tx, z: tz });
  }
  return out;
}
