import { TILE_METERS } from '../../src/shared/constants';
import type { BuildingCatalogEntry, BuildingInstance } from '../../src/shared/types';
import { footprintForRotation } from '../../src/shared/footprint';
import { frameCorners } from '../../src/shared/lotframe';
import { sampleCentreLine } from '../../src/shared/roadgeom';
import type { MPoint } from '../../src/shared/roadgeom';
import { segmentHalfWidthM } from '../../src/world/freeroads';
import { isFreeSegment, segmentGeom } from '../../src/world/roadnet';
import { lotPlanAt } from '../../src/render/lotplan';
import { lotToWorld, planHouseLot } from '../../src/render/houselot';
import { NO_STREETS, edgeFrameOfParcel, frameToWorld } from '../../src/render/frontage';
import { civicSiteFor } from '../../src/render/civiccrossing';
import { civicAccessFor } from '../../src/shared/civicaccess';
import type { Rig } from './angledrig';
import { entryOf } from './sim';

/** A road's centre line and the half width of its whole cross-section, footways included. */
export interface RoadLine {
  samples: MPoint[];
  half: number;
}

/** The roads off the grid the mirror holds, each as its centre line. */
export function freeRoadLines(rig: Rig): RoadLine[] {
  const net = rig.mirror.roads;
  const lines: RoadLine[] = [];
  if (!net) return lines;
  for (let s = 0; s < net.segSlots; s++) {
    if (net.segLive[s] !== 1 || !isFreeSegment(net, s)) continue;
    lines.push({
      samples: sampleCentreLine(segmentGeom(net, s)),
      half: segmentHalfWidthM(net, s, (id) => rig.mirror.profileById(id)),
    });
  }
  return lines;
}

/** Distance from a point to a polyline, with the polyline's tangent where it is nearest. */
export function nearest(
  p: MPoint,
  line: readonly MPoint[],
): { dist: number; tangent: number; arc: number } {
  let best = { dist: Infinity, tangent: 0, arc: 0 };
  let run = 0;
  for (let i = 1; i < line.length; i++) {
    const a = line[i - 1]!;
    const b = line[i]!;
    const dx = b.x - a.x;
    const dz = b.z - a.z;
    const len2 = dx * dx + dz * dz;
    const t =
      len2 === 0 ? 0 : Math.max(0, Math.min(1, ((p.x - a.x) * dx + (p.z - a.z) * dz) / len2));
    const d = Math.hypot(p.x - (a.x + dx * t), p.z - (a.z + dz * t));
    if (d < best.dist)
      best = { dist: d, tangent: Math.atan2(dz, dx), arc: run + Math.sqrt(len2) * t };
    run += Math.sqrt(len2);
  }
  return best;
}

/** The corners of a building's rectangle in world metres, front edge first, and its heading. */
export interface Footprint {
  corners: MPoint[];
  /** Direction along the front edge, radians; the front faces to its left or right as the corners run. */
  heading: number;
  framed: boolean;
}

export function footprintOf(b: BuildingInstance, entry: BuildingCatalogEntry): Footprint {
  const { w, d } = footprintForRotation(entry, b.rotation);
  if (b.frame) {
    const corners = frameCorners(
      b.frame,
      entry.footprint.w * TILE_METERS,
      entry.footprint.d * TILE_METERS,
    );
    return { corners, heading: b.frame.heading, framed: true };
  }
  const x0 = b.x * TILE_METERS;
  const z0 = b.z * TILE_METERS;
  const x1 = (b.x + w) * TILE_METERS;
  const z1 = (b.z + d) * TILE_METERS;
  return {
    corners: [
      { x: x0, z: z0 },
      { x: x1, z: z0 },
      { x: x1, z: z1 },
      { x: x0, z: z1 },
    ],
    heading: 0,
    framed: false,
  };
}

/** Every point of the rectangle on a metre grid, with its edges. */
function samplesOf(corners: readonly MPoint[]): MPoint[] {
  const [a, b, , d] = corners as [MPoint, MPoint, MPoint, MPoint];
  const lenU = Math.hypot(b.x - a.x, b.z - a.z);
  const lenV = Math.hypot(d.x - a.x, d.z - a.z);
  const out: MPoint[] = [];
  for (let i = 0; i <= lenU; i += 1) {
    for (let j = 0; j <= lenV; j += 1) {
      const u = i / lenU;
      const v = j / lenV;
      out.push({
        x: a.x + (b.x - a.x) * u + (d.x - a.x) * v,
        z: a.z + (b.z - a.z) * u + (d.z - a.z) * v,
      });
    }
  }
  return out;
}

/** The area two convex quadrilaterals share, by clipping one to the other. */
export function sharedArea(p: readonly MPoint[], q: readonly MPoint[]): number {
  const clip = (poly: MPoint[], a: MPoint, b: MPoint): MPoint[] => {
    const side = (r: MPoint): number => (b.x - a.x) * (r.z - a.z) - (b.z - a.z) * (r.x - a.x);
    const out: MPoint[] = [];
    for (let i = 0; i < poly.length; i++) {
      const cur = poly[i]!;
      const prev = poly[(i + poly.length - 1) % poly.length]!;
      const sc = side(cur);
      const sp = side(prev);
      if (sc >= 0) {
        if (sp < 0) out.push(cross(prev, cur, sp, sc));
        out.push(cur);
      } else if (sp >= 0) out.push(cross(prev, cur, sp, sc));
    }
    return out;
  };
  const cross = (a: MPoint, b: MPoint, sa: number, sb: number): MPoint => {
    const t = sa / (sa - sb);
    return { x: a.x + (b.x - a.x) * t, z: a.z + (b.z - a.z) * t };
  };
  const orient = (poly: readonly MPoint[]): MPoint[] => {
    let s = 0;
    for (let i = 0; i < poly.length; i++) {
      const a = poly[i]!;
      const b = poly[(i + 1) % poly.length]!;
      s += a.x * b.z - b.x * a.z;
    }
    return s < 0 ? [...poly].reverse() : [...poly];
  };
  let poly = orient(p);
  const clipper = orient(q);
  for (let i = 0; i < clipper.length && poly.length > 0; i++) {
    poly = clip(poly, clipper[i]!, clipper[(i + 1) % clipper.length]!);
  }
  let area = 0;
  for (let i = 0; i < poly.length; i++) {
    const a = poly[i]!;
    const b = poly[(i + 1) % poly.length]!;
    area += a.x * b.z - b.x * a.z;
  }
  return Math.abs(area) / 2;
}

export interface Measure {
  id: number;
  kind: string;
  /** The front edge is nearer the road than the rear edge. */
  frontToRoad: boolean;
  /** Degrees between the building's front line and the road tangent where it is nearest: 0 is a front parallel to the road. */
  facingDeg: number;
  /** Front-corner distances from the kerb line (the right-of-way edge), metres. */
  setbackLeft: number;
  setbackRight: number;
  /** The least distance from any point of the footprint to the kerb line: negative means it stands on the road or its footway. */
  clearance: number;
  /** The least distance from the building's front mid to the carriageway-side kerb, as the drive reaches it; null when no drive. */
  driveKerbGap: number | null;
  /** The arc range along the road the front edge covers, metres. */
  arc: [number, number];
}

/**
 * How one building stands to the roads beside it. `lines` are the centre
 * lines it may front; the nearest of them to its front is the one measured.
 */
export function measure(
  b: BuildingInstance,
  lines: readonly RoadLine[],
  roadAt: (x: number, z: number) => boolean,
): Measure {
  const entry = entryOf(b);
  const fp = footprintOf(b, entry);
  // A framed building's front is its first edge; a grid building's is the edge nearest a road.
  let a = fp.corners[0]!;
  let c = fp.corners[1]!;
  let line = lines[0]!;
  let bestD = Infinity;
  for (let e = 0; e < (fp.framed ? 1 : 4); e++) {
    const p = fp.corners[e]!;
    const q = fp.corners[(e + 1) % 4]!;
    const m = { x: (p.x + q.x) / 2, z: (p.z + q.z) / 2 };
    for (const l of lines) {
      const d = nearest(m, l.samples).dist;
      if (d < bestD) {
        bestD = d;
        line = l;
        a = p;
        c = q;
      }
    }
  }
  const mid = { x: (a.x + c.x) / 2, z: (a.z + c.z) / 2 };
  const edgeHeading = fp.framed ? fp.heading : Math.atan2(c.z - a.z, c.x - a.x);
  const nm = nearest(mid, line.samples);
  const turn = (((edgeHeading - nm.tangent) * 180) / Math.PI) % 180;
  const facingDeg = Math.min(Math.abs(turn), 180 - Math.abs(turn));
  const nl = nearest(a, line.samples);
  const nr = nearest(c, line.samples);
  let clearance = Infinity;
  for (const p of samplesOf(fp.corners)) {
    clearance = Math.min(clearance, nearest(p, line.samples).dist - line.half);
  }
  // Where the drive's kerb end stands against the kerb line, by the kit's own lot plan.
  let driveKerbGap: number | null = null;
  const house = planHouseLot(b, entry, roadAt, () => null);
  if (house) {
    const drive = house.drives[0];
    if (drive) {
      const end = lotToWorld(house.frame, (drive.cut.u0 + drive.cut.u1) / 2, drive.rect.v0);
      driveKerbGap = nearest(end, line.samples).dist - line.half;
    }
  } else {
    const plan = lotPlanAt(entry, b, roadAt, null, null);
    if (plan) {
      const cut = plan.layout.curbCut;
      const end = frameToWorld(plan.frame, (cut.u0 + cut.u1) / 2, 0);
      driveKerbGap = nearest(end, line.samples).dist - line.half;
    }
  }
  // The rear edge is farther from the road than the front: the building does not turn its back to it.
  const rear = {
    x: (fp.corners[2]!.x + fp.corners[3]!.x) / 2,
    z: (fp.corners[2]!.z + fp.corners[3]!.z) / 2,
  };
  const frontToRoad = !fp.framed || nearest(rear, line.samples).dist > nm.dist;
  return {
    id: b.id,
    kind: b.catalogId,
    frontToRoad,
    facingDeg,
    setbackLeft: nl.dist - line.half,
    setbackRight: nr.dist - line.half,
    clearance,
    driveKerbGap,
    arc: [Math.min(nl.arc, nr.arc), Math.max(nl.arc, nr.arc)],
  };
}

/**
 * Where a placed civic kit's crossings meet the kerb line: each crossing's
 * middle on the front edge, as its distance from the nearest road's kerb
 * (metres, signed). Empty for a kind with no walk or drive by design.
 */
export function civicCrossingGaps(b: BuildingInstance, lines: readonly RoadLine[]): number[] {
  const entry = entryOf(b);
  const access = civicAccessFor(entry);
  if (!access || access.spans.length === 0 || !b.frame) return [];
  const site = civicSiteFor(entry, b, NO_STREETS);
  if (!site) return [];
  const front = edgeFrameOfParcel(b.frame);
  return site.crossings.map((crossing) => {
    const end = frameToWorld(front, (crossing.u0 + crossing.u1) / 2, 0);
    return Math.min(...lines.map((l) => nearest(end, l.samples).dist - l.half));
  });
}
