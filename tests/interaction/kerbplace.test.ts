import { beforeAll, describe, expect, it } from 'vitest';
import { ClientGridMirror } from '../../src/app/clientgrid';
import { decodeSave, encodeSave } from '../../src/app/persist';
import { MAP_SIZE, TILE_METERS, tileIndex } from '../../src/shared/constants';
import { buildingCorners, toLocal, toWorld } from '../../src/shared/lotframe';
import { PLACEMENT_REFUSALS } from '../../src/shared/placement';
import { presetProfileForTier, profileWidth } from '../../src/shared/roadprofile';
import {
  FieldId,
  RoadTier,
  ZoneType,
  type BuildingInstance,
  type Command,
  type CommandAck,
  type MapData,
  type ParcelFrame,
  type TilePoint,
} from '../../src/shared/types';
import {
  gridFootprintOverlapsFramed,
  kerbFrameAt,
  type KerbFrame,
} from '../../src/world/kerbframe';
import { platSourceOf } from '../../src/world/plat';
import { entryFor } from '../support/angledrig';
import {
  feedMirror,
  flatMap,
  initialized,
  latestSaveData,
  latestSaveGrid,
  makeHarness,
  run,
  standingBuildings,
  type Harness,
} from '../support/sim';

/*
 * A building the player places beside a road off the grid goes to the worker
 * with the frame the ghost found (kerbFrameAt over the mirror). The worker
 * checks it by the same predicate and then the building is a building: it
 * serves, bulldozes, undoes, redoes and saves like any other.
 */

const DEG = Math.PI / 180;
const HALF_M = profileWidth(presetProfileForTier(RoadTier.TwoLane)) / 2;
const P0 = { x: 1003, z: 1007 };
const ANGLES = [30, 45] as const;

interface World {
  h: Harness;
  mirror: ClientGridMirror;
  seq: number;
}

function makeWorld(map: MapData = flatMap()): World {
  const mirror = new ClientGridMirror(map);
  const h = makeHarness(feedMirror(mirror));
  h.sim.handleMessage({ type: 'init', seed: 1337, map });
  const w = { h, mirror, seq: 1 };
  run(h, w.seq++, [
    { kind: 'setSandbox', on: true },
    { kind: 'setUnlimitedMoney', on: true },
  ]);
  return w;
}

const roadPoint = (heading: number, along: number, off = 0): { x: number; z: number } => ({
  x: P0.x + along * Math.cos(heading) - Math.sin(heading) * off,
  z: P0.z + along * Math.sin(heading) + Math.cos(heading) * off,
});

function layAt(w: World, angle: number, length = 700): boolean {
  const cm = (p: { x: number; z: number }): { x: number; z: number } => ({
    x: Math.round(p.x * 100),
    z: Math.round(p.z * 100),
  });
  return run(w.h, w.seq++, [
    {
      kind: 'buildSegment',
      tier: RoadTier.TwoLane,
      a: cm(P0),
      b: cm(roadPoint(angle * DEG, length)),
    },
  ]).ok;
}

/** The frame the ghost finds for `id` with the pointer `off` metres out from a road laid at `angle`, `along` metres along it. */
function ghost(w: World, id: string, angle: number, along: number, off: number): KerbFrame {
  const kerbs = platSourceOf(w.mirror, null, undefined, (p) => w.mirror.profileById(p)).kerbs!;
  const standing = [...standingBuildings(w.h).values()].map((b) => {
    const e = entryFor(b.catalogId);
    return buildingCorners({ x: b.x, z: b.z, w: e.footprint.w, d: e.footprint.d, frame: b.frame });
  });
  // A pointer that finds no frame moves on along the kerb, as a player's does: a
  // one-tile kind turned off the grid holds no tile centre at some spots.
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

const placeCommand = (id: string, f: KerbFrame): Extract<Command, { kind: 'placeBuilding' }> => ({
  kind: 'placeBuilding',
  catalogId: id,
  x: f.tiles[0]!.x,
  z: f.tiles[0]!.z,
  rotation: 0,
  frame: f.frame,
});

interface Placed {
  id: string;
  frame: KerbFrame;
  ack: CommandAck;
  building: BuildingInstance | undefined;
}

function place(w: World, id: string, angle: number, along: number, off: number): Placed {
  const frame = ghost(w, id, angle, along, off);
  const ack = run(w.h, w.seq++, [placeCommand(id, frame)]);
  const building = [...standingBuildings(w.h).values()].find((b) => b.catalogId === id);
  return { id, frame, ack, building };
}

/** The grid as the worker would save it now. */
function savedGrid(w: World): ReturnType<typeof latestSaveGrid> {
  w.h.sim.handleMessage({ type: 'requestSave' });
  return latestSaveGrid(w.h);
}

const stampedOn = (g: ReturnType<typeof latestSaveGrid>, tiles: readonly TilePoint[]): number[] =>
  tiles.map((t) => g.buildingId[tileIndex(t.x, t.z)]!);

const KINDS = [
  'coal-plant',
  'water-tower',
  'police-station',
  'fire-station',
  'clinic',
  'school',
  'small-park',
  'bus-depot',
] as const;

describe.each(ANGLES)('a framed building beside a road laid at %i degrees', (angle) => {
  let w: World;
  const placed = new Map<string, Placed>();

  beforeAll(() => {
    w = makeWorld();
    expect(layAt(w, angle)).toBe(true);
    // Alternate sides along the road, a hundred metres apart.
    KINDS.forEach((id, i) => {
      const side = i % 2 === 0 ? 1 : -1;
      placed.set(id, place(w, id, angle, 70 + i * 60, side * (HALF_M + 6)));
    });
    w.h.ticks(60);
  });

  it.each(KINDS)('accepts the %s', (id) => {
    const p = placed.get(id)!;
    expect(p.ack.ok, p.ack.reason).toBe(true);
    expect(p.building).toBeDefined();
    expect(p.building!.rotation).toBe(0);
    expect(p.building!.frame).toEqual(p.frame.frame);
  });

  it.each(KINDS)('stamps every tile the %s claims', (id) => {
    const p = placed.get(id)!;
    expect(new Set(stampedOn(savedGrid(w), p.frame.tiles))).toEqual(new Set([p.building!.id]));
  });

  it('powers and waters the buildings on the same road', () => {
    const g = savedGrid(w);
    for (const id of ['police-station', 'fire-station', 'clinic', 'school'] as const) {
      const tiles = placed.get(id)!.frame.tiles;
      expect(
        tiles.some((t) => g.power[tileIndex(t.x, t.z)] === 1),
        `${id} power`,
      ).toBe(true);
      expect(
        tiles.some((t) => g.watered[tileIndex(t.x, t.z)] === 1),
        `${id} water`,
      ).toBe(true);
    }
  });

  it('raises no abandonment flag on the plant and the tower the road carries', () => {
    for (const id of ['coal-plant', 'water-tower'] as const) {
      const b = standingBuildings(w.h).get(placed.get(id)!.building!.id)!;
      expect(b.problems, id).toBe(0);
    }
  });

  it('fields the buses of a bus depot beside it', () => {
    const snap = [...w.h.messages]
      .reverse()
      .find((m) => m.type === 'snapshot' && m.snap.transit?.depots);
    const depots = snap && snap.type === 'snapshot' ? snap.snap.transit?.depots : undefined;
    const id = placed.get('bus-depot')!.building!.id;
    expect(depots?.find((d) => d.id === id)).toMatchObject({ holds: 10 });
  });

  it('refuses a frame moved 5 m off the kerb and a frame turned 10 degrees', () => {
    const f = ghost(w, 'police-station', angle, 560, HALF_M + 6);
    const away = toWorld(f.frame, 0, 5);
    const off: ParcelFrame = { ...f.frame, x: away.x, z: away.z };
    const turned: ParcelFrame = { ...f.frame, heading: f.frame.heading + 10 * DEG };
    for (const bad of [off, turned]) {
      const ack = run(w.h, w.seq++, [{ ...placeCommand('police-station', f), frame: bad }]);
      expect(ack.ok).toBe(false);
      expect(ack.reason).toBe(PLACEMENT_REFUSALS.needsStreet);
    }
    // The frame the ghost found is still accepted: nothing above stood it.
    expect(run(w.h, w.seq++, [placeCommand('fire-station', f)]).ok).toBe(true);
  });

  it('refuses a second building on the rectangle of the first, though the tiles are the first one’s', () => {
    const f = placed.get('fire-station')!.frame;
    const ack = run(w.h, w.seq++, [placeCommand('police-station', f)]);
    expect(ack.ok).toBe(false);
    expect(ack.reason).toBe(PLACEMENT_REFUSALS.occupied);
  });

  it('refuses the kinds that are never framed, with the sentence for it', () => {
    const f = ghost(w, 'police-station', angle, 620, -(HALF_M + 6));
    for (const id of ['wind-turbine', 'water-pump']) {
      const ack = run(w.h, w.seq++, [placeCommand(id, f)]);
      expect(ack.ok, id).toBe(false);
      expect(ack.reason, id).toBe(PLACEMENT_REFUSALS.blocked);
    }
  });

  it('is freed by a bulldoze, put back by its undo, and gone again by the undo of that', () => {
    const p = placed.get('small-park')!;
    const before = p.building!;
    const razed = run(w.h, w.seq++, [{ kind: 'bulldoze', tiles: p.frame.tiles }]);
    expect(razed.ok).toBe(true);
    expect(stampedOn(savedGrid(w), p.frame.tiles).every((id) => id === 0)).toBe(true);

    const back = run(w.h, w.seq++, razed.inverse);
    expect(back.ok).toBe(true);
    const returned = [...standingBuildings(w.h).values()].find(
      (b) => b.catalogId === 'small-park',
    )!;
    expect(returned.frame).toEqual(before.frame);
    expect(new Set(stampedOn(savedGrid(w), p.frame.tiles))).toEqual(new Set([returned.id]));

    const gone = run(w.h, w.seq++, back.inverse);
    expect(gone.ok).toBe(true);
    expect(stampedOn(savedGrid(w), p.frame.tiles).every((id) => id === 0)).toBe(true);
  });

  it('is undone by the inverse of its placing and stands again when placed again', () => {
    const second = makeWorld();
    expect(layAt(second, angle)).toBe(true);
    const f = ghost(second, 'police-station', angle, 120, HALF_M + 6);
    const cmd = placeCommand('police-station', f);
    const ack = run(second.h, second.seq++, [cmd]);
    expect(ack.ok).toBe(true);
    const undone = run(second.h, second.seq++, ack.inverse);
    expect(undone.ok).toBe(true);
    expect([...standingBuildings(second.h).values()]).toEqual([]);
    const redone = run(second.h, second.seq++, [cmd]);
    expect(redone.ok).toBe(true);
    const again = [...standingBuildings(second.h).values()][0]!;
    expect(again.frame).toEqual(f.frame);
  });

  it('survives a save and a load, its tiles still its own', () => {
    w.h.sim.handleMessage({ type: 'requestSave' });
    const payload = decodeSave(latestSaveData(w.h));
    const loaded = initialized();
    loaded.sim.handleMessage({ type: 'loadSave', data: encodeSave(payload) });
    loaded.ticks(2);
    loaded.sim.handleMessage({ type: 'requestSave' });
    const grid = latestSaveGrid(loaded);
    const standing = standingBuildings(loaded);
    for (const id of KINDS) {
      const p = placed.get(id)!;
      if (id === 'small-park') continue;
      const now = standing.get(p.building!.id)!;
      expect(now.catalogId).toBe(id);
      expect(now.frame, id).toEqual(p.frame.frame);
      expect(new Set(stampedOn(grid, p.frame.tiles)), id).toEqual(new Set([now.id]));
    }
  });

  it('keeps its tiles when a save holds a larger footprint than the catalog now draws', () => {
    w.h.sim.handleMessage({ type: 'requestSave' });
    const payload = decodeSave(latestSaveData(w.h));
    const school = placed.get('school')!;
    const saved = payload.meta.registry.buildings.find((b) => b.id === school.building!.id)!;
    saved.w += 1;
    saved.d += 1;
    const loaded = initialized();
    loaded.sim.handleMessage({ type: 'loadSave', data: encodeSave(payload) });
    loaded.ticks(2);
    loaded.sim.handleMessage({ type: 'requestSave' });
    const grid = latestSaveGrid(loaded);
    const id = school.building!.id;
    expect(new Set(stampedOn(grid, school.frame.tiles))).toEqual(new Set([id]));
    const stamped = grid.buildingId.reduce((n, other) => n + (other === id ? 1 : 0), 0);
    expect(stamped).toBe(school.frame.tiles.length);
  });
});

describe.each(ANGLES)('what a framed building does for the street at %i degrees', (angle) => {
  const tileAt = (along: number, off: number): TilePoint => {
    const at = roadPoint(angle * DEG, along, off);
    return { x: Math.floor(at.x / TILE_METERS), z: Math.floor(at.z / TILE_METERS) };
  };
  /** Where a house on the same road would stand: a tile beside it, 80 m from the building under test. */
  const probeTile = (): TilePoint => tileAt(300, HALF_M + 14);

  /**
   * A road with a coal plant and a water tower on it, then one more building,
   * then homes zoned at the probe, read a few ticks later (before a house
   * grows on them, which would change what it is compared with).
   */
  function street(id: string | null): World {
    const w = makeWorld();
    expect(layAt(w, angle)).toBe(true);
    place(w, 'coal-plant', angle, 90, HALF_M + 6);
    place(w, 'water-tower', angle, 160, HALF_M + 6);
    if (id !== null) {
      const p = place(w, id, angle, 220, -(HALF_M + 6));
      expect(p.ack.ok, p.ack.reason).toBe(true);
    }
    w.h.ticks(20);
    const probe = probeTile();
    const zoned = run(w.h, w.seq++, [{ kind: 'paintZone', zone: ZoneType.ResLow, tiles: [probe] }]);
    expect(zoned.ok).toBe(true);
    return w;
  }
  const control = (() => {
    let cached: World | null = null;
    return (): World => (cached ??= street(null));
  })();
  const fieldAt = (w: World, field: FieldId, t: TilePoint): number =>
    savedGrid(w).fields[field]![tileIndex(t.x, t.z)]!;
  const towerTile = (): TilePoint => tileAt(160, HALF_M + 6);

  it.each([
    ['police-station', FieldId.Crime, probeTile, 'lower'],
    ['fire-station', FieldId.FireRisk, towerTile, 'lower'],
    ['clinic', FieldId.Health, probeTile, 'higher'],
    ['school', FieldId.Education, probeTile, 'higher'],
  ] as const)('the %s covers a house on the same road', (id, field, at, dir) => {
    const withIt = fieldAt(street(id), field, at());
    const without = fieldAt(control(), field, at());
    if (dir === 'lower') expect(withIt, `${id} ${withIt} against ${without}`).toBeLessThan(without);
    else expect(withIt, `${id} ${withIt} against ${without}`).toBeGreaterThan(without);
  });

  it('the small park lifts the land value of the road', () => {
    const withIt = fieldAt(street('small-park'), FieldId.LandValue, probeTile());
    const without = fieldAt(control(), FieldId.LandValue, probeTile());
    expect(withIt).toBeGreaterThan(without);
  });

  it('the plant powers and the tower waters a lot on the same road', () => {
    const g = savedGrid(control());
    const at = roadPoint(angle * DEG, 300, HALF_M + 6);
    const tile = tileIndex(Math.floor(at.x / TILE_METERS), Math.floor(at.z / TILE_METERS));
    expect(g.power[tile]).toBe(1);
    expect(g.watered[tile]).toBe(1);
  });
});

describe('the ground under a framed building', () => {
  it('is levelled to the road beside it, and the road keeps its own', () => {
    // A ground that falls 0.3 m a tile eastward, so a lot spans several heights.
    const map = flatMap();
    for (let z = 0; z < MAP_SIZE; z++) {
      for (let x = 0; x < MAP_SIZE; x++)
        map.height[z * MAP_SIZE + x] = 5 + 0.3 * (MAP_SIZE - x) * 0.1;
    }
    const w = makeWorld(map);
    expect(layAt(w, 30)).toBe(true);
    const before = Float32Array.from(w.mirror.height);
    const f = ghost(w, 'police-station', 30, 200, HALF_M + 6);
    expect(run(w.h, w.seq++, [placeCommand('police-station', f)]).ok).toBe(true);
    const after = savedGrid(w);

    const roadAt = (i: number): boolean => w.mirror.roadFootprint[i] === 1;
    const lot = f.tiles.filter((t) => !roadAt(tileIndex(t.x, t.z)));
    expect(lot.length).toBeGreaterThan(0);
    const heights = new Set(lot.map((t) => after.height[tileIndex(t.x, t.z)]));
    expect(heights.size).toBe(1);
    // The lot stands at the highest ground the road covers in or beside it.
    const beside = new Set<number>();
    for (const t of f.tiles) {
      for (const [dx, dz] of [
        [0, 0],
        [1, 0],
        [-1, 0],
        [0, 1],
        [0, -1],
      ] as const) {
        const i = tileIndex(t.x + dx, t.z + dz);
        if (roadAt(i)) beside.add(i);
      }
    }
    expect(beside.size).toBeGreaterThan(0);
    const want = Math.max(...[...beside].map((i) => before[i]!));
    expect([...heights][0]).toBeCloseTo(want, 5);
    for (const i of beside) {
      if (f.tiles.some((t) => tileIndex(t.x, t.z) === i)) expect(after.height[i]).toBe(before[i]);
    }
    expect(toLocal(f.frame, f.frame.x, f.frame.z)).toEqual({ u: 0, v: 0 });
  });
});

describe('a grid building beside a framed one', () => {
  it('is refused where its tile overlaps the framed rectangle without sharing a tile, and accepted clear of it', () => {
    const w = makeWorld();
    expect(layAt(w, 45)).toBe(true);
    const f = ghost(w, 'water-tower', 45, 200, HALF_M + 6);
    expect(run(w.h, w.seq++, [placeCommand('water-tower', f)]).ok).toBe(true);
    const rect = buildingCorners({ x: 0, z: 0, w: 1, d: 1, frame: f.frame });
    const mine = new Set(f.tiles.map((t) => `${t.x},${t.z}`));
    const around: TilePoint[] = [];
    for (let dz = -2; dz <= 2; dz++) {
      for (let dx = -2; dx <= 2; dx++)
        around.push({ x: f.tiles[0]!.x + dx, z: f.tiles[0]!.z + dz });
    }
    const overhung = around.find(
      (t) =>
        !mine.has(`${t.x},${t.z}`) &&
        w.mirror.roadFootprint[tileIndex(t.x, t.z)] === 0 &&
        gridFootprintOverlapsFramed(t.x, t.z, 1, 1, [rect]),
    )!;
    expect(overhung).toBeDefined();
    const clear = around.find(
      (t) =>
        !mine.has(`${t.x},${t.z}`) &&
        w.mirror.roadFootprint[tileIndex(t.x, t.z)] === 0 &&
        !gridFootprintOverlapsFramed(t.x, t.z, 1, 1, [rect]),
    )!;
    const turbine = (t: TilePoint, restore = false): Command => ({
      kind: 'placeBuilding',
      catalogId: 'wind-turbine',
      x: t.x,
      z: t.z,
      rotation: 0,
      ...(restore ? { restore: true } : {}),
    });
    const refused = run(w.h, w.seq++, [turbine(overhung)]);
    expect(refused.ok).toBe(false);
    expect(refused.reason).toBe(PLACEMENT_REFUSALS.occupied);
    const placed = run(w.h, w.seq++, [turbine(clear)]);
    expect(placed.ok, placed.reason).toBe(true);
    // Taken down again, so a turbine's spacing does not stand in the restore's way.
    expect(run(w.h, w.seq++, placed.inverse).ok).toBe(true);
    const restored = run(w.h, w.seq++, [turbine(overhung, true)]);
    expect(restored.ok, restored.reason).toBe(true);
  });
});
