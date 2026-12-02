import { beforeAll, describe, expect, it } from 'vitest';
import { ClientGridMirror } from '../../src/app/clientgrid';
import { civicSiteFor } from '../../src/render/civiccrossing';
import { NO_STREETS, frameToWorld, edgeFrameOfParcel } from '../../src/render/frontage';
import { civicAccessFor } from '../../src/shared/civicaccess';
import { buildingCorners } from '../../src/shared/lotframe';
import { PLACEMENT_REFUSALS } from '../../src/shared/placement';
import { presetProfileForTier, profileWidth } from '../../src/shared/roadprofile';
import { RoadTier, type BuildingInstance, type Command } from '../../src/shared/types';
import { kerbFrameAt, type KerbFrame } from '../../src/world/kerbframe';
import { platSourceOf } from '../../src/world/plat';
import { entryFor, type Rig } from '../support/angledrig';
import { freeRoadLines, measure, nearest, type RoadLine } from '../support/angledmeasure';
import {
  feedMirror,
  flatMap,
  makeHarness,
  run,
  standingBuildings,
  type Harness,
} from '../support/sim';

/*
 * The "drive joined to the road" expectation of angledlots.test.ts, driven from
 * the world command a placed building is sent by (placeBuilding with the frame
 * kerbFrameAt finds) instead of the tool's ghost: the same measure, the same
 * bounds. The measure's own drive end reads a commercial lot plan, which a
 * civic kit has none of, so a civic kit's drive is also read from its crossing
 * (civicSiteFor), the strip the lot pad and the kit's apron meet the kerb on.
 */

const DEG = Math.PI / 180;
const ANGLES = [30, 45] as const;
const HALF_M = profileWidth(presetProfileForTier(RoadTier.TwoLane)) / 2;
const P0 = { x: 1003, z: 1007 };
/** The drive's kerb end may stand this far off the kerb line. */
const DRIVE_REACH_M = 1.3;
/** A front within this many degrees of the road's heading faces it. */
const FACING_DEG = 5;

const CIVIC = [
  'police-station',
  'fire-station',
  'clinic',
  'school',
  'water-tower',
  'small-park',
  'bus-depot',
  'substation',
] as const;

interface World {
  h: Harness;
  mirror: ClientGridMirror;
  seq: number;
}

const roadPoint = (heading: number, along: number, off = 0): { x: number; z: number } => ({
  x: P0.x + along * Math.cos(heading) - Math.sin(heading) * off,
  z: P0.z + along * Math.sin(heading) + Math.cos(heading) * off,
});

function makeWorld(angle: number): World {
  const map = flatMap();
  const mirror = new ClientGridMirror(map);
  const h = makeHarness(feedMirror(mirror));
  h.sim.handleMessage({ type: 'init', seed: 1337, map });
  const w = { h, mirror, seq: 1 };
  run(h, w.seq++, [
    { kind: 'setSandbox', on: true },
    { kind: 'setUnlimitedMoney', on: true },
  ]);
  const cm = (p: { x: number; z: number }): { x: number; z: number } => ({
    x: Math.round(p.x * 100),
    z: Math.round(p.z * 100),
  });
  const laid = run(h, w.seq++, [
    {
      kind: 'buildSegment',
      tier: RoadTier.TwoLane,
      a: cm(P0),
      b: cm(roadPoint(angle * DEG, 700)),
    },
  ]);
  expect(laid.ok).toBe(true);
  return w;
}

/** The frame the ghost finds with the pointer `off` metres out from the road, `along` metres along it, walking on along the kerb as a player's pointer does where a spot refuses. */
function frameFor(w: World, id: string, angle: number, along: number, off: number): KerbFrame {
  const kerbs = platSourceOf(w.mirror, null, undefined, (p) => w.mirror.profileById(p)).kerbs!;
  const standing = [...standingBuildings(w.h).values()].map((b) => {
    const e = entryFor(b.catalogId);
    return buildingCorners({ x: b.x, z: b.z, w: e.footprint.w, d: e.footprint.d, frame: b.frame });
  });
  let refusal = '';
  for (let step = 0; step < 12; step++) {
    const r = kerbFrameAt(
      { grid: w.mirror, kerbs },
      entryFor(id),
      roadPoint(angle * DEG, along + step * 3, off),
      standing,
    );
    if (r.ok) return r;
    refusal = PLACEMENT_REFUSALS[r.refusal];
  }
  throw new Error(`${id}: ${refusal}`);
}

function place(w: World, id: string, angle: number, along: number, off: number): BuildingInstance {
  const f = frameFor(w, id, angle, along, off);
  const command: Command = {
    kind: 'placeBuilding',
    catalogId: id,
    x: f.tiles[0]!.x,
    z: f.tiles[0]!.z,
    rotation: 0,
    frame: f.frame,
  };
  const ack = run(w.h, w.seq++, [command]);
  expect(ack.ok, `${id}: ${ack.reason}`).toBe(true);
  w.h.ticks(2);
  const b = [...standingBuildings(w.h).values()].find((x) => x.catalogId === id);
  expect(b, id).toBeDefined();
  return b!;
}

describe.each(ANGLES)('a civic building placed in a frame beside a road at %i degrees', (angle) => {
  let w: World;
  let lines: RoadLine[];
  const placed = new Map<string, BuildingInstance>();

  beforeAll(() => {
    w = makeWorld(angle);
    CIVIC.forEach((id, i) => {
      const side = i % 2 === 0 ? 1 : -1;
      placed.set(id, place(w, id, angle, 70 + i * 60, side * (HALF_M + 6)));
    });
    lines = freeRoadLines({ mirror: w.mirror } as Rig);
  });

  const roadAt = (tx: number, tz: number): boolean =>
    w.mirror.roadTier[tz * w.mirror.size + tx] !== RoadTier.None;

  it.each(CIVIC)('the %s faces the road, stands clear of its footway and joins its drive', (id) => {
    const m = measure(placed.get(id)!, lines, roadAt);
    expect(m.facingDeg).toBeLessThanOrEqual(FACING_DEG);
    expect(m.frontToRoad).toBe(true);
    expect(m.clearance).toBeGreaterThanOrEqual(-0.05);
    expect(m.driveKerbGap === null || Math.abs(m.driveKerbGap) <= DRIVE_REACH_M).toBe(true);
  });

  it.each(CIVIC)('the %s meets the kerb line where its civic crossing is', (id) => {
    const building = placed.get(id)!;
    const entry = entryFor(id);
    if (!civicAccessFor(entry) || civicAccessFor(entry)!.spans.length === 0) return;
    const site = civicSiteFor(entry, building, NO_STREETS)!;
    expect(site, id).not.toBeNull();
    const front = edgeFrameOfParcel(building.frame!);
    for (const crossing of site.crossings) {
      const end = frameToWorld(front, (crossing.u0 + crossing.u1) / 2, 0);
      const line = lines.reduce((best, l) =>
        nearest(end, l.samples).dist - l.half < nearest(end, best.samples).dist - best.half
          ? l
          : best,
      );
      const gap = nearest(end, line.samples).dist - line.half;
      expect(Math.abs(gap), `${id} ${crossing.kind}`).toBeLessThanOrEqual(DRIVE_REACH_M);
    }
  });
});
