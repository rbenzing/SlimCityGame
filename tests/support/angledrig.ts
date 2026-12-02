import { TILE_METERS } from '../../src/shared/constants';
import { RoadTier } from '../../src/shared/types';
import type {
  BuildingCatalogEntry,
  BuildingInstance,
  Command,
  MapData,
  TilePoint,
} from '../../src/shared/types';
import { ClientGridMirror } from '../../src/app/clientgrid';
import { ToolManager, type ToolEnv, type ToolPreview } from '../../src/tools/tools';
import {
  catalog,
  feedMirror,
  flatMap,
  makeHarness,
  run,
  standingBuildings,
  type Harness,
} from './sim';

/**
 * A worker, the mirror the main thread keeps of it, and the tool manager the
 * main thread builds over both. A plop or a zone is sent by the tool's own
 * planning code; what the tool sends is run on the worker.
 */
export interface Rig {
  h: Harness;
  mirror: ClientGridMirror;
  tm: ToolManager;
  previews: (ToolPreview | null)[];
  sent: Command[][];
  acks: { ok: boolean; reason?: string; cost: number; inverse: Command[] }[];
  seq: number;
  /** Where the pointer is parked, world metres; null reads the centre of the tile it is on. */
  cursorM: { x: number; z: number } | null;
}

const byId = new Map(catalog.map((e) => [e.id, e] as const));

export function entryFor(id: string): BuildingCatalogEntry {
  const e = byId.get(id);
  if (!e) throw new Error(`no catalog entry ${id}`);
  return e;
}

export function makeRig(map: MapData = flatMap()): Rig {
  const mirror = new ClientGridMirror(map);
  const h = makeHarness(feedMirror(mirror));
  h.sim.handleMessage({ type: 'init', seed: 1337, map });
  const rig: Rig = {
    h,
    mirror,
    tm: undefined as unknown as ToolManager,
    previews: [],
    sent: [],
    acks: [],
    seq: 1,
    cursorM: null,
  };
  run(h, 0, [
    { kind: 'setSandbox', on: true },
    { kind: 'setUnlimitedMoney', on: true },
  ]);
  const entryOf = (id: string): BuildingCatalogEntry | undefined => byId.get(id);
  const plopEntry = (): BuildingCatalogEntry | undefined => {
    const tool = rig.tm.tool;
    return tool.startsWith('plop.') ? entryOf(tool.slice('plop.'.length)) : undefined;
  };
  const env: ToolEnv = {
    screenToTile: (sx, sy) => ({ x: sx, z: sy }),
    send: (_label, commands) => {
      rig.sent.push(commands);
      const ack = run(h, rig.seq++, commands);
      rig.acks.push(ack);
    },
    roadSpec: () => {
      throw new Error('no road spec');
    },
    entry: entryOf,
    onPreview: (p) => rig.previews.push(p),
    canPlace: (tiles, rotation = 0) => mirror.canPlop(plopEntry(), tiles, rotation),
    placeRefusal: (id, tiles, rotation) => mirror.plopRefusal(entryOf(id), tiles, rotation),
    frontingTurns: (id, x, z) => mirror.frontingTurns(entryOf(id), x, z),
    kerbFrameAt: (id, point) => {
      const entry = entryOf(id);
      return entry ? mirror.kerbFrameAt(entry, point) : null;
    },
    // The ground under the pointer: the exact point a test parked it at, else the tile's centre.
    worldPointAt: (sx, sy) =>
      rig.cursorM ?? { x: (sx + 0.5) * TILE_METERS, z: (sy + 0.5) * TILE_METERS },
  };
  rig.tm = new ToolManager(env);
  return rig;
}

/** A road off the grid, as the road tool's drag sends it: ends in world centimetres. */
export function layRoad(
  rig: Rig,
  tier: RoadTier,
  from: { x: number; z: number },
  to: { x: number; z: number },
  control?: { x: number; z: number },
): boolean {
  const cm = (p: { x: number; z: number }): { x: number; z: number } => ({
    x: Math.round(p.x * 100),
    z: Math.round(p.z * 100),
  });
  const ack = run(rig.h, rig.seq++, [
    {
      kind: 'buildSegment',
      tier,
      a: cm(from),
      b: cm(to),
      ...(control ? { control: cm(control) } : {}),
    },
  ]);
  return ack.ok;
}

/** What the ghost says with the pointer on `tile`, and what the worker did on the click. */
export interface Try {
  tile: TilePoint;
  valid: boolean;
  reason: string | undefined;
  preview: ToolPreview | null;
}

export function hover(rig: Rig, tile: TilePoint): Try {
  rig.tm.pointerMove(tile.x, tile.z, -1);
  const preview = rig.previews.at(-1) ?? null;
  return { tile, valid: preview?.valid === true, reason: preview?.invalidReason, preview };
}

/** What the ghost says with the pointer parked at the world point `p` (metres). */
export function hoverAtM(rig: Rig, p: { x: number; z: number }): Try {
  rig.cursorM = p;
  try {
    return hover(rig, { x: tileOfM(p.x), z: tileOfM(p.z) });
  } finally {
    rig.cursorM = null;
  }
}

/** Presses and releases on `tile`; the building the worker stood, if it did. */
export function click(
  rig: Rig,
  tile: TilePoint,
): { sent: boolean; building?: BuildingInstance; reason?: string } {
  const before = rig.sent.length;
  const known = new Set(standingBuildings(rig.h).keys());
  rig.tm.pointerDown(tile.x, tile.z, 0);
  rig.tm.pointerUp(tile.x, tile.z, 0);
  if (rig.sent.length === before) return { sent: false };
  const ack = rig.acks.at(-1)!;
  if (!ack.ok) return { sent: true, reason: ack.reason };
  rig.h.ticks(2);
  const now = standingBuildings(rig.h);
  const building = [...now.values()].find((b) => !known.has(b.id));
  return { sent: true, building };
}

/** `click` with the pointer parked at the world point `p` (metres). */
export function clickAtM(rig: Rig, p: { x: number; z: number }): ReturnType<typeof click> {
  rig.cursorM = p;
  try {
    return click(rig, { x: tileOfM(p.x), z: tileOfM(p.z) });
  } finally {
    rig.cursorM = null;
  }
}

export const tileOfM = (m: number): number => Math.floor(m / TILE_METERS);

/**
 * Paints a zone as a player brushes it: the zone tool in brush mode, the
 * pointer pressed on the first tile and walked tile by tile along `path`.
 */
export function brush(rig: Rig, tool: string, path: readonly TilePoint[]): void {
  rig.tm.setTool(tool as never);
  rig.tm.setZoneMode('brush');
  const first = path[0]!;
  rig.tm.pointerDown(first.x, first.z, 0);
  for (const t of path) rig.tm.pointerMove(t.x, t.z, 0);
  const last = path.at(-1)!;
  rig.tm.pointerUp(last.x, last.z, 0);
}

/** The tiles a brush stroke visits along a line, `off` metres out from its centre line on one side, a metre at a time. */
export function strokeAlong(
  from: { x: number; z: number },
  heading: number,
  fromS: number,
  toS: number,
  off: number,
): TilePoint[] {
  const nx = -Math.sin(heading);
  const nz = Math.cos(heading);
  const out: TilePoint[] = [];
  const seen = new Set<string>();
  for (let s = fromS; s <= toS; s += 2) {
    const x = tileOfM(from.x + s * Math.cos(heading) + nx * off);
    const z = tileOfM(from.z + s * Math.sin(heading) + nz * off);
    const key = `${x},${z}`;
    if (seen.has(key)) continue;
    seen.add(key);
    out.push({ x, z });
  }
  return out;
}
