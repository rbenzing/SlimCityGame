import { describe, expect, it } from 'vitest';
import {
  corridorHalfOf,
  flowDirection,
  PowerLineKind,
  RoadFlow,
  RoadTier,
  ZoneType,
} from '../shared/types';
import type { BuildingCatalogEntry, Command, RoadSpec, TilePoint } from '../shared/types';
import { PLACEMENT_REFUSALS } from '../shared/placement';
import type { KerbFrameResult } from '../world/kerbframe';
import {
  BRIDGE_COST_PER_METER_TILE,
  EXHUMATION_FEE_PER_INTERMENT,
  POWER_CABLE_COST_PER_TILE,
  POWER_LINE_COST_PER_TILE,
  TERRAFORM_COST_PER_METER_TILE,
  TILE_METERS,
  WATER_PIPE_COST_PER_TILE,
} from '../shared/constants';
import {
  interchangeLayout,
  readInterchangeSite,
  type InterchangeGround,
} from '../shared/interchange';
import {
  carriagewayHalfWidthOf,
  composeProfile,
  kerbWidthOf,
  NO_EDITS,
  presetProfileForTier,
} from '../shared/roadprofile';
import { GUIDEWAY_UNDER_OVERPASS, OVERPASS_OVER_GUIDEWAY } from '../shared/overpass';
import { corridorRunsFor } from '../shared/corridor';
import {
  brushDiscTiles,
  brushRingTiles,
  buildGridPath,
  DEFAULT_BRUSH_SETTINGS,
  GRID_SPACING_TILES,
  GUIDE_SNAP_TILES,
  guidePoint,
  offersGrid,
  snapToGuide,
  ToolManager,
  type ToolEnv,
  type ToolPreview,
} from './tools';
import type { ToolId } from '../shared/types';
import { ZONE_DEPTH } from '../world/zonable';
import { createGrid } from '../world/grid';
import {
  deriveRoadFootprint,
  gridRunRefusalAfter,
  laySegment,
  nearestRoadEnd,
  planSegment,
  roadEndDirection,
  snapRoadEnd,
} from '../world/freeroads';
import { planFreeDrag, planGridDrag } from '../world/freejoin';
import { networkFromGrid, reconcileRoads } from '../world/roadnet';
import { applyRoad } from '../world/roads';
import { roundaboutGroundOf } from '../world/roundabouts';

const ROAD_SPECS: Partial<Record<RoadTier, RoadSpec>> = {
  [RoadTier.TwoLane]: {
    tier: RoadTier.TwoLane,
    name: 'Two-Lane Road',
    costPerTile: 20,
    upkeepPerTile: 0.4,
    speed: 14,
    capacity: 600,
    unlockMilestone: 0,
  },
  [RoadTier.Avenue]: {
    tier: RoadTier.Avenue,
    name: 'Avenue',
    costPerTile: 45,
    upkeepPerTile: 0.9,
    speed: 18,
    capacity: 1600,
    unlockMilestone: 1,
  },
  [RoadTier.Highway]: {
    tier: RoadTier.Highway,
    name: 'Highway',
    costPerTile: 90,
    upkeepPerTile: 1.8,
    speed: 28,
    capacity: 4000,
    unlockMilestone: 3,
  },
  // The slip road, which is the only way a motorway reaches the street grid.
  [RoadTier.Ramp]: {
    tier: RoadTier.Ramp,
    name: 'Ramp',
    costPerTile: 70,
    upkeepPerTile: 1.4,
    speed: 17,
    capacity: 850,
    unlockMilestone: 3,
  },
  // -- Roads catalog expansion (same numbers as roads.json) --
  [RoadTier.Gravel]: {
    tier: RoadTier.Gravel,
    name: 'Gravel Road',
    costPerTile: 8,
    upkeepPerTile: 0.15,
    speed: 8,
    capacity: 200,
    unlockMilestone: 0,
    noiseMult: 2,
    surface: 'gravel',
  },
  [RoadTier.Alley]: {
    tier: RoadTier.Alley,
    name: 'Alley',
    costPerTile: 14,
    upkeepPerTile: 0.3,
    speed: 10,
    capacity: 350,
    unlockMilestone: 1,
  },
  [RoadTier.OneWay]: {
    tier: RoadTier.OneWay,
    name: 'One-Way Road',
    costPerTile: 24,
    upkeepPerTile: 0.45,
    speed: 16,
    capacity: 1100,
    unlockMilestone: 1,
    oneWay: true,
  },
  [RoadTier.FourLane]: {
    tier: RoadTier.FourLane,
    name: 'Four-Lane Road',
    costPerTile: 32,
    upkeepPerTile: 0.7,
    speed: 17,
    capacity: 1200,
    unlockMilestone: 1,
  },
  // The transit tiers, so a sweep over every road tool has a spec to price.
  [RoadTier.BusLane]: {
    tier: RoadTier.BusLane,
    name: 'Bus Lane',
    costPerTile: 28,
    upkeepPerTile: 0.6,
    speed: 15,
    capacity: 900,
    unlockMilestone: 2,
  },
  [RoadTier.BikeLane]: {
    tier: RoadTier.BikeLane,
    name: 'Bike Lane',
    costPerTile: 10,
    upkeepPerTile: 0.2,
    speed: 8,
    capacity: 200,
    unlockMilestone: 2,
  },
  [RoadTier.Tram]: {
    tier: RoadTier.Tram,
    name: 'Tram Track',
    costPerTile: 40,
    upkeepPerTile: 0.8,
    speed: 14,
    capacity: 800,
    unlockMilestone: 3,
  },
  [RoadTier.RailTrack]: {
    tier: RoadTier.RailTrack,
    name: 'Rail Track',
    costPerTile: 50,
    upkeepPerTile: 1,
    speed: 25,
    capacity: 0,
    unlockMilestone: 3,
  },
};

const CATALOG: Record<string, BuildingCatalogEntry> = {
  'long-shed': {
    id: 'long-shed',
    name: 'Long Shed',
    category: 'ind',
    footprint: { w: 3, d: 1 },
    height: 5,
    color: 0x888888,
    powerUse: 0,
    waterUse: 0,
    cost: 500,
    upkeep: 10,
    unlockMilestone: 0,
  },
  'bus-stop': {
    id: 'bus-stop',
    name: 'Bus shelter',
    category: 'transit',
    footprint: { w: 1, d: 1 },
    height: 3,
    color: 0x2f6f8f,
    powerUse: 0,
    waterUse: 0,
    cost: 150,
    upkeep: 10,
    unlockMilestone: 1,
  },
  'bus-stop-sign': {
    id: 'bus-stop-sign',
    name: 'Bus stop sign',
    category: 'transit',
    footprint: { w: 1, d: 1 },
    height: 3,
    color: 0x2f6f8f,
    powerUse: 0,
    waterUse: 0,
    cost: 2,
    upkeep: 0,
    unlockMilestone: 1,
  },
  'police-station': {
    id: 'police-station',
    name: 'Police Station',
    category: 'service',
    footprint: { w: 2, d: 2 },
    height: 12,
    color: 0x223344,
    powerUse: 0.6,
    waterUse: 0.6,
    service: { kind: 'police', strength: 160, range: 48 },
    cost: 4000,
    upkeep: 300,
    unlockMilestone: 1,
  },
};

function makeEnv(): {
  env: ToolEnv;
  previews: Array<ToolPreview | null>;
  sent: Array<{ label: string; commands: Command[] }>;
} {
  const previews: Array<ToolPreview | null> = [];
  const sent: Array<{ label: string; commands: Command[] }> = [];
  const env: ToolEnv = {
    screenToTile: (sx, sy) => (sx < 0 || sy < 0 ? null : { x: sx, z: sy }),
    send: (label, commands) => {
      sent.push({ label, commands });
    },
    roadSpec: (tier) => {
      const spec = ROAD_SPECS[tier];
      if (!spec) throw new Error(`no fake road spec for tier ${tier}`);
      return spec;
    },
    entry: (catalogId) => CATALOG[catalogId],
    onPreview: (preview) => {
      previews.push(preview);
    },
  };
  return { env, previews, sent };
}

describe('ToolManager defaults', () => {
  it('starts on the select tool', () => {
    const { env } = makeEnv();
    const tm = new ToolManager(env);
    expect(tm.tool).toBe('select');
  });
});

describe('road L-path generation', () => {
  it('goes long-axis-first for a horizontal drag', () => {
    const { env, previews } = makeEnv();
    const tm = new ToolManager(env);
    tm.setTool('road.two');
    tm.pointerDown(0, 0, 0);
    tm.pointerMove(3, 0, 0);
    expect(previews.at(-1)?.tiles).toEqual([
      { x: 0, z: 0 },
      { x: 1, z: 0 },
      { x: 2, z: 0 },
      { x: 3, z: 0 },
    ]);
  });

  it('goes long-axis-first for a vertical drag', () => {
    const { env, previews } = makeEnv();
    const tm = new ToolManager(env);
    tm.setTool('road.two');
    tm.pointerDown(0, 0, 0);
    tm.pointerMove(0, 3, 0);
    expect(previews.at(-1)?.tiles).toEqual([
      { x: 0, z: 0 },
      { x: 0, z: 1 },
      { x: 0, z: 2 },
      { x: 0, z: 3 },
    ]);
  });

  it('takes the longer axis first, then the shorter axis, for a diagonal drag', () => {
    const { env, previews } = makeEnv();
    const tm = new ToolManager(env);
    tm.setTool('road.two');
    tm.pointerDown(0, 0, 0);
    tm.pointerMove(3, 2, 0);
    expect(previews.at(-1)?.tiles).toEqual([
      { x: 0, z: 0 },
      { x: 1, z: 0 },
      { x: 2, z: 0 },
      { x: 3, z: 0 },
      { x: 3, z: 1 },
      { x: 3, z: 2 },
    ]);
  });

  it('breaks ties between equal-length axes by going X first', () => {
    const { env, previews } = makeEnv();
    const tm = new ToolManager(env);
    tm.setTool('road.two');
    tm.pointerDown(0, 0, 0);
    tm.pointerMove(2, 2, 0);
    expect(previews.at(-1)?.tiles).toEqual([
      { x: 0, z: 0 },
      { x: 1, z: 0 },
      { x: 2, z: 0 },
      { x: 2, z: 1 },
      { x: 2, z: 2 },
    ]);
  });

  it('breaks a negative-direction tie by going X first too', () => {
    const { env, previews } = makeEnv();
    const tm = new ToolManager(env);
    tm.setTool('road.two');
    tm.pointerDown(5, 5, 0);
    tm.pointerMove(3, 3, 0);
    expect(previews.at(-1)?.tiles).toEqual([
      { x: 5, z: 5 },
      { x: 4, z: 5 },
      { x: 3, z: 5 },
      { x: 3, z: 4 },
      { x: 3, z: 3 },
    ]);
  });

  it('handles negative-direction drags', () => {
    const { env, previews } = makeEnv();
    const tm = new ToolManager(env);
    tm.setTool('road.two');
    tm.pointerDown(5, 5, 0);
    tm.pointerMove(2, 5, 0);
    expect(previews.at(-1)?.tiles).toEqual([
      { x: 5, z: 5 },
      { x: 4, z: 5 },
      { x: 3, z: 5 },
      { x: 2, z: 5 },
    ]);
  });

  it('collapses to a single tile when start and current coincide', () => {
    const { env, previews } = makeEnv();
    const tm = new ToolManager(env);
    tm.setTool('road.two');
    tm.pointerDown(4, 4, 0);
    expect(previews.at(-1)?.tiles).toEqual([{ x: 4, z: 4 }]);
  });
});

describe('road preview cost + commit', () => {
  it('prices the preview at tiles.length * costPerTile and commits buildRoad', () => {
    const { env, previews, sent } = makeEnv();
    const tm = new ToolManager(env);
    tm.setTool('road.two');
    tm.pointerDown(0, 0, 0);
    tm.pointerMove(3, 0, 0);
    expect(previews.at(-1)?.cost).toBe(4 * 20);
    expect(previews.at(-1)?.valid).toBe(true);
    tm.pointerUp(3, 0, 0);
    expect(sent).toEqual([
      {
        label: 'Two-Lane Road',
        commands: [
          {
            kind: 'buildRoad',
            tier: RoadTier.TwoLane,
            tiles: [
              { x: 0, z: 0 },
              { x: 1, z: 0 },
              { x: 2, z: 0 },
              { x: 3, z: 0 },
            ],
            elevation: 0,
          },
        ],
      },
    ]);
    expect(previews.at(-1)).toBeNull();
  });

  it('lays a composed profile as define + build in one batch, under the id the env resolves', () => {
    const { env, previews, sent } = makeEnv();
    env.profileIdFor = () => 12;
    const tm = new ToolManager(env);
    tm.setTool('road.two');
    tm.setProfileEdits({ ...NO_EDITS, parking: 'both', bike: null, footways: null });
    tm.pointerDown(0, 0, 0);
    tm.pointerMove(2, 0, 0);
    expect(previews.at(-1)?.valid).toBe(true);
    expect(previews.at(-1)?.cost).toBe(3 * 20); // priced as its nearest preset
    tm.pointerUp(2, 0, 0);
    expect(sent).toHaveLength(1);
    expect(sent[0]?.label).toBe('Two-Lane Road');
    const [define, build] = sent[0]!.commands;
    expect(define).toMatchObject({ kind: 'defineRoadProfile', id: 12 });
    expect(build).toMatchObject({
      kind: 'buildRoad',
      tier: RoadTier.TwoLane,
      profile: 12,
      elevation: 0,
    });
    if (define?.kind !== 'defineRoadProfile') throw new Error('expected a definition first');
    expect(define.profile.pieces.map((p) => p.kind)).toEqual([
      'sidewalk',
      'parking',
      'travel',
      'travel',
      'parking',
      'sidewalk',
    ]);
  });

  it('refuses a composition the tile cannot hold, and lays nothing', () => {
    const { env, previews, sent } = makeEnv();
    env.profileIdFor = () => 12;
    const tm = new ToolManager(env);
    tm.setTool('road.two');
    // A local street is two or three lanes. Three of them, with parking and a
    // bike lane at each kerb and a median down the middle, is more road than a
    // tile holds however big it is.
    tm.setProfileEdits({
      ...NO_EDITS,
      parking: 'both',
      bike: 'both',
      lanes: 3,
      middle: 'median',
      footways: null,
    });
    tm.pointerDown(0, 0, 0);
    tm.pointerMove(2, 0, 0);
    expect(previews.at(-1)?.valid).toBe(false);
    expect(previews.at(-1)?.invalidReason).not.toBeUndefined();
    tm.pointerUp(2, 0, 0);
    expect(sent).toEqual([]);
  });

  describe('a run may only touch roads its class may meet', () => {
    /** An env whose only existing road is one tier along z = 5, x = 0..9. */
    const withRoadAtZ5 = (tier: RoadTier): ReturnType<typeof makeEnv> => {
      const made = makeEnv();
      made.env.roadProfileAt = (t) =>
        t.z === 5 && t.x >= 0 && t.x < 10 ? presetProfileForTier(tier) : null;
      return made;
    };

    it('refuses a highway drawn up to a gravel road, says why, and lays nothing', () => {
      const { env, previews, sent } = withRoadAtZ5(RoadTier.Gravel);
      const tm = new ToolManager(env);
      tm.setTool('road.highway');
      tm.pointerDown(3, 0, 0);
      tm.pointerMove(3, 4, 0); // the last tile abuts the gravel road at (3,5)
      expect(previews.at(-1)?.valid).toBe(false);
      expect(previews.at(-1)?.invalidReason).toBe("A highway can't meet a dirt road");
      tm.pointerUp(3, 4, 0);
      expect(sent).toEqual([]);
    });

    it('lets the same highway stop one tile short', () => {
      const { env, previews, sent } = withRoadAtZ5(RoadTier.Gravel);
      const tm = new ToolManager(env);
      tm.setTool('road.highway');
      tm.pointerDown(3, 0, 0);
      tm.pointerMove(3, 3, 0);
      expect(previews.at(-1)?.valid).toBe(true);
      tm.pointerUp(3, 3, 0);
      expect(sent).toHaveLength(1);
    });

    it('refuses a highway drawn up to an ordinary street, and says to use a ramp', () => {
      const { env, previews, sent } = withRoadAtZ5(RoadTier.TwoLane);
      const tm = new ToolManager(env);
      tm.setTool('road.highway');
      tm.pointerDown(6, 0, 0);
      tm.pointerMove(6, 4, 0); // the last tile abuts the street at (6,5)
      expect(previews.at(-1)?.valid).toBe(false);
      expect(previews.at(-1)?.invalidReason).toContain('ramp');
      tm.pointerUp(6, 4, 0);
      expect(sent).toEqual([]);
    });

    it('lets a ramp reach that street, which is how a motorway gets to it', () => {
      const { env, previews, sent } = withRoadAtZ5(RoadTier.TwoLane);
      const tm = new ToolManager(env);
      tm.setTool('road.ramp');
      tm.pointerDown(6, 0, 0);
      tm.pointerMove(6, 4, 0);
      expect(previews.at(-1)?.valid).toBe(true);
      tm.pointerUp(6, 4, 0);
      expect(sent).toHaveLength(1);
    });

    it('does not count a road inside the run, which the run replaces', () => {
      const { env, previews } = withRoadAtZ5(RoadTier.Gravel);
      const tm = new ToolManager(env);
      tm.setTool('road.highway');
      tm.pointerDown(3, 5, 0);
      tm.pointerMove(5, 5, 0); // laid along the gravel itself, still touching (2,5) and (6,5)
      expect(previews.at(-1)?.valid).toBe(false);
      tm.pointerDown(0, 5, 0);
      tm.pointerMove(9, 5, 0); // the whole gravel road, nothing left outside the run to touch
      expect(previews.at(-1)?.valid).toBe(true);
    });

    it('lets every ordinary street meet every other, whatever the step in width', () => {
      const { env, previews } = withRoadAtZ5(RoadTier.TwoLane);
      const tm = new ToolManager(env);
      for (const tool of ['road.gravel', 'road.alley', 'road.four', 'road.avenue', 'road.oneway']) {
        tm.setTool(tool as Parameters<typeof tm.setTool>[0]);
        tm.pointerDown(2, 0, 0);
        tm.pointerMove(2, 4, 0);
        expect(previews.at(-1)?.valid, tool).toBe(true);
        tm.cancel();
      }
    });
  });

  it('edits that change nothing lay the plain preset, and so does an env with no profile ids', () => {
    const { env, sent } = makeEnv();
    const tm = new ToolManager(env);
    tm.setTool('road.two');
    tm.setProfileEdits({ ...NO_EDITS, parking: 'none', bike: 'none', footways: true }); // exactly the two-lane
    tm.pointerDown(0, 0, 0);
    tm.pointerUp(1, 0, 0);
    expect(sent[0]?.commands).toHaveLength(1);
    expect(sent[0]?.commands[0]).toMatchObject({ kind: 'buildRoad', tier: RoadTier.TwoLane });
    expect(sent[0]?.commands[0]).not.toHaveProperty('profile');

    tm.setProfileEdits({ ...NO_EDITS, parking: 'both', bike: null, footways: null });
    tm.pointerDown(0, 2, 0);
    tm.pointerUp(1, 2, 0);
    // No profileIdFor on this env: the edit cannot be stored, so the preset is laid.
    expect(sent[1]?.commands).toHaveLength(1);
    expect(sent[1]?.commands[0]).toMatchObject({ kind: 'buildRoad', tier: RoadTier.TwoLane });
  });

  it.each([
    ['road.avenue' as const, RoadTier.Avenue, 45],
    ['road.highway' as const, RoadTier.Highway, 90],
    // The four new catalog roads route through the exact same
    // preview/commit machinery as the original three.
    ['road.gravel' as const, RoadTier.Gravel, 8],
    ['road.alley' as const, RoadTier.Alley, 14],
    ['road.oneway' as const, RoadTier.OneWay, 24],
    ['road.four' as const, RoadTier.FourLane, 32],
  ])('uses the injected roadSpec for %s', (toolId, tier, costPerTile) => {
    const { env, previews, sent } = makeEnv();
    const tm = new ToolManager(env);
    tm.setTool(toolId);
    tm.pointerDown(0, 0, 0);
    tm.pointerMove(1, 0, 0);
    expect(previews.at(-1)?.cost).toBe(2 * costPerTile);
    tm.pointerUp(1, 0, 0);
    expect(sent[0]?.commands[0]).toMatchObject({ kind: 'buildRoad', tier });
  });

  it('carries the deck height on every road tool — bridging is not just for big roads', () => {
    const tools = [
      'road.two',
      'road.avenue',
      'road.highway',
      'road.gravel',
      'road.alley',
      'road.oneway',
      'road.four',
      'road.rail',
    ] as const;

    for (const toolId of tools) {
      const { env, sent } = makeEnv();
      const tm = new ToolManager(env);
      tm.setTool(toolId);
      tm.setRoadElevation(12);
      tm.pointerDown(0, 0, 0);
      tm.pointerMove(1, 0, 0);
      tm.pointerUp(1, 0, 0);
      expect(sent[0]?.commands[0]).toMatchObject({ kind: 'buildRoad', elevation: 12 });
    }
  });
});

describe('zone rectangle preview + commit', () => {
  const cases: Array<[string, TilePoint, TilePoint]> = [
    ['top-left -> bottom-right', { x: 1, z: 1 }, { x: 3, z: 3 }],
    ['bottom-right -> top-left', { x: 3, z: 3 }, { x: 1, z: 1 }],
    ['top-right -> bottom-left', { x: 3, z: 1 }, { x: 1, z: 3 }],
    ['bottom-left -> top-right', { x: 1, z: 3 }, { x: 3, z: 1 }],
  ];

  it.each(cases)(
    '%s yields the same 3x3 tile set regardless of drag direction',
    (_label, start, end) => {
      const { env, previews } = makeEnv();
      const tm = new ToolManager(env);
      tm.setTool('zone.resLow');
      tm.pointerDown(start.x, start.z, 0);
      tm.pointerMove(end.x, end.z, 0);
      const got = new Set((previews.at(-1)?.tiles ?? []).map((t) => `${t.x},${t.z}`));
      const want = new Set<string>();
      for (let z = 1; z <= 3; z++) {
        for (let x = 1; x <= 3; x++) want.add(`${x},${z}`);
      }
      expect(got).toEqual(want);
      expect(previews.at(-1)?.cost).toBe(0);
    },
  );

  it('maps zone.dezone to ZoneType.None on commit', () => {
    const { env, sent } = makeEnv();
    const tm = new ToolManager(env);
    tm.setTool('zone.dezone');
    tm.pointerDown(0, 0, 0);
    tm.pointerUp(1, 0, 0);
    expect(sent[0]?.commands[0]).toEqual({
      kind: 'paintZone',
      zone: ZoneType.None,
      tiles: [
        { x: 0, z: 0 },
        { x: 1, z: 0 },
      ],
    });
  });

  it('lays a run of water pipe along the drag, quoting only the fresh tiles', () => {
    const { env, previews, sent } = makeEnv();
    env.waterPipeAt = (x, z) => x === 1 && z === 0;
    const tm = new ToolManager(env);
    tm.setTool('water.pipe');
    tm.pointerDown(0, 0, 0);
    tm.pointerMove(3, 0, 0);
    const preview = previews.at(-1)!;
    expect(preview.label).toBe('Water pipe');
    expect(preview.tiles).toHaveLength(4);
    // One of the four is laid already, so three tiles' worth is quoted.
    expect(preview.cost).toBe(3 * WATER_PIPE_COST_PER_TILE);
    tm.pointerUp(3, 0, 0);
    expect(sent[0]?.label).toBe('Water pipe');
    expect(sent[0]?.commands[0]).toMatchObject({ kind: 'layWaterPipe', on: true });
    expect((sent[0]?.commands[0] as { tiles: unknown[] }).tiles).toHaveLength(4);
  });

  it('buries a cable along the drag at 96 a tile, quoting the tiles a cable does not already cover', () => {
    const { env, previews, sent } = makeEnv();
    // A cable lies on (1, 0); a line, which the cable replaces, on (2, 0).
    env.cableAt = (x, z) => x === 1 && z === 0;
    env.powerLineAt = (x, z) => (x === 1 || x === 2) && z === 0;
    const tm = new ToolManager(env);
    tm.setTool('power.cable');
    tm.pointerDown(0, 0, 0);
    tm.pointerMove(3, 0, 0);
    const preview = previews.at(-1)!;
    expect(preview.label).toBe('Buried cable');
    expect(preview.tiles).toHaveLength(4);
    expect(preview.cost).toBe(3 * POWER_CABLE_COST_PER_TILE);
    expect(POWER_CABLE_COST_PER_TILE).toBe(96);
    tm.pointerUp(3, 0, 0);
    expect(sent[0]?.label).toBe('Buried cable');
    expect(sent[0]?.commands[0]).toMatchObject({
      kind: 'stringPowerLine',
      on: true,
      lineKind: PowerLineKind.Cable,
    });
  });

  it('asks the world for the cable sentence, and the line tool for the line sentence', () => {
    const { env, previews } = makeEnv();
    env.powerLineRefusal = (_tiles, cable) => (cable ? 'cable refusal' : 'line refusal');
    const tm = new ToolManager(env);
    tm.setTool('power.cable');
    tm.pointerDown(0, 0, 0);
    tm.pointerMove(2, 0, 0);
    expect(previews.at(-1)?.valid).toBe(false);
    expect(previews.at(-1)?.invalidReason).toBe('cable refusal');
    tm.cancel();
    tm.setTool('power.line');
    tm.pointerDown(0, 0, 0);
    tm.pointerMove(2, 0, 0);
    expect(previews.at(-1)?.invalidReason).toBe('line refusal');
  });

  it('a line quotes the cable tiles it would replace, and sends no kind', () => {
    const { env, previews, sent } = makeEnv();
    env.powerLineAt = (x, z) => x <= 1 && z === 0;
    env.cableAt = (x, z) => x === 1 && z === 0;
    const tm = new ToolManager(env);
    tm.setTool('power.line');
    tm.pointerDown(0, 0, 0);
    tm.pointerMove(2, 0, 0);
    // (0,0) holds a line already; (1,0) a cable, which is replaced; (2,0) is bare.
    expect(previews.at(-1)?.cost).toBe(2 * POWER_LINE_COST_PER_TILE);
    tm.pointerUp(2, 0, 0);
    expect(sent[0]?.commands[0]).toEqual({
      kind: 'stringPowerLine',
      tiles: expect.any(Array),
      on: true,
    });
  });

  it('underground, snaps a pipe drag onto the system, lays nothing under a street, and says what it joins', () => {
    const { env, previews, sent } = makeEnv();
    // A street main along z = 12 from x = 0 to 5; the Water Tower on (3, 6).
    env.pipeWorld = {
      mainAt: (x, z) => z === 12 && x >= 0 && x <= 5,
      pipeAt: () => false,
      buildingNameAt: (x, z) => (x === 3 && z === 6 ? 'Water Tower' : null),
    };
    const tm = new ToolManager(env);
    tm.setTool('water.pipe');
    // The straight drag starts a tile short of the main and ends beside the tower.
    tm.pointerDown(3, 11, 0);
    tm.pointerMove(3, 7, 0);
    const preview = previews.at(-1)!;
    // The main lies south of (3, 11), so the run begins on it.
    expect(preview.tiles[0]).toEqual({ x: 3, z: 12 });
    expect(preview.note).toBe('Joins a street main · reaches the Water Tower');
    // The tile on the main is not laid or charged; the rest is.
    const laidInPreview = preview.tiles.filter((t) => t.z !== 12);
    expect(preview.cost).toBe(laidInPreview.length * WATER_PIPE_COST_PER_TILE);
    tm.pointerUp(3, 7, 0);
    const tiles = (sent[0]?.commands[0] as { tiles: { x: number; z: number }[] }).tiles;
    expect(tiles.some((t) => t.z === 12)).toBe(false);
    expect(tiles.length).toBe(laidInPreview.length);
  });

  it('underground, a tower diagonal from a main is joined by two straight drags', () => {
    const { env, previews } = makeEnv();
    // The main runs along z = 12; the tower stands on (6, 7), diagonal from the main.
    const laidPipe = new Set<string>();
    env.pipeWorld = {
      mainAt: (x, z) => z === 12 && x >= 0 && x <= 5,
      pipeAt: (x, z) => laidPipe.has(`${x},${z}`),
      buildingNameAt: (x, z) => (x === 6 && z === 7 ? 'Water Tower' : null),
    };
    const tm = new ToolManager(env);
    tm.setTool('water.pipe');
    tm.pointerDown(3, 12, 0);
    tm.pointerMove(3, 7, 0);
    expect(previews.at(-1)?.note).toBe('Joins a street main · reaches nothing');
    tm.pointerUp(3, 7, 0);
    for (let z = 7; z < 12; z++) laidPipe.add(`3,${z}`);
    // The second drag starts on the first run's end and reaches the tower.
    tm.pointerDown(3, 7, 0);
    tm.pointerMove(5, 7, 0);
    expect(previews.at(-1)?.tiles[0]).toEqual({ x: 3, z: 7 });
    expect(previews.at(-1)?.note).toBe('Joins your pipe · reaches the Water Tower');
  });

  it('underground, a drag wholly along a street sends nothing', () => {
    const { env, previews, sent } = makeEnv();
    env.pipeWorld = {
      mainAt: (_x, z) => z === 0,
      pipeAt: () => false,
      buildingNameAt: () => null,
    };
    const tm = new ToolManager(env);
    tm.setTool('water.pipe');
    tm.pointerDown(0, 0, 0);
    tm.pointerMove(4, 0, 0);
    expect(previews.at(-1)?.cost).toBe(0);
    expect(previews.at(-1)?.note).toBe('The street carries a main');
    tm.pointerUp(4, 0, 0);
    expect(sent).toHaveLength(0);
  });

  it('maps each zone tool id to its ZoneType', () => {
    const table: Array<[string, ZoneType]> = [
      ['zone.resLow', ZoneType.ResLow],
      ['zone.resHigh', ZoneType.ResHigh],
      ['zone.comLow', ZoneType.ComLow],
      ['zone.comHigh', ZoneType.ComHigh],
      ['zone.industrial', ZoneType.Industrial],
      // Zoning types expansion — the three appended zones.
      ['zone.resMediumRow', ZoneType.ResMediumRow],
      ['zone.resMedium', ZoneType.ResMedium],
      ['zone.mixed', ZoneType.Mixed],
      ['zone.indHeavy', ZoneType.IndHeavy],
    ];
    for (const [toolId, zone] of table) {
      const { env, sent } = makeEnv();
      const tm = new ToolManager(env);
      tm.setTool(toolId as Parameters<ToolManager['setTool']>[0]);
      tm.pointerDown(0, 0, 0);
      tm.pointerUp(0, 0, 0);
      expect(sent[0]?.commands[0]).toMatchObject({ kind: 'paintZone', zone });
    }
  });

  it('§6.21: the three new zone tools carry their display labels in the send/preview label', () => {
    const table: Array<[string, string]> = [
      ['zone.resMediumRow', 'Residential (Medium Row)'],
      ['zone.resMedium', 'Residential (Medium)'],
      ['zone.mixed', 'Mixed-Use'],
    ];
    for (const [toolId, label] of table) {
      const { env, sent, previews } = makeEnv();
      const tm = new ToolManager(env);
      tm.setTool(toolId as Parameters<ToolManager['setTool']>[0]);
      tm.pointerDown(0, 0, 0);
      expect(previews.at(-1)?.label).toBe(label);
      tm.pointerUp(0, 0, 0);
      expect(sent[0]?.label).toBe(label);
    }
  });
});

describe('bulldoze tool', () => {
  it('drags a rectangle at zero cost and commits a bulldoze command', () => {
    const { env, previews, sent } = makeEnv();
    const tm = new ToolManager(env);
    tm.setTool('bulldoze');
    tm.pointerDown(0, 0, 0);
    tm.pointerMove(1, 1, 0);
    const preview = previews.at(-1);
    expect(preview?.cost).toBe(0);
    expect(preview?.tiles).toHaveLength(4);
    tm.pointerUp(1, 1, 0);
    expect(sent).toEqual([
      { label: expect.any(String), commands: [{ kind: 'bulldoze', tiles: preview?.tiles }] },
    ]);
  });

  describe('over a cemetery holding graves', () => {
    it('quotes the exhumation at ¢14 a grave before it is paid, and says how many', () => {
      const { env, previews } = makeEnv();
      env.gravesUnder = () => 780;
      env.funds = () => 100_000;
      const tm = new ToolManager(env);
      tm.setTool('bulldoze');
      tm.pointerDown(0, 0, 0);
      tm.pointerMove(2, 2, 0);
      expect(previews.at(-1)).toMatchObject({
        cost: 780 * EXHUMATION_FEE_PER_INTERMENT,
        valid: true,
        note: 'Exhumes 780 graves',
      });
    });

    it('is invalid for want of funds when the charge is more than the town holds', () => {
      const { env, previews } = makeEnv();
      env.gravesUnder = () => 780;
      env.funds = () => 10_919;
      const tm = new ToolManager(env);
      tm.setTool('bulldoze');
      tm.pointerDown(0, 0, 0);
      tm.pointerMove(2, 2, 0);
      expect(previews.at(-1)).toMatchObject({ valid: false, invalidReason: 'Insufficient funds' });
    });

    it('quotes nothing over an empty cemetery or any other ground', () => {
      const { env, previews } = makeEnv();
      env.gravesUnder = () => 0;
      const tm = new ToolManager(env);
      tm.setTool('bulldoze');
      tm.pointerDown(0, 0, 0);
      tm.pointerMove(2, 2, 0);
      expect(previews.at(-1)?.cost).toBe(0);
      expect(previews.at(-1)?.note).toBeUndefined();
    });
  });

  describe('over a corridor', () => {
    /** An env holding a corridor laid east along rows 1 and 2, columns 0 to 4. */
    function withCorridor() {
      const made = makeEnv();
      const runs = corridorRunsFor(Array.from({ length: 5 }, (_, x) => ({ x, z: 1 })))!;
      const flows = new Map<string, number>();
      for (const t of runs.near) flows.set(`${t.x},${t.z}`, runs.nearFlow);
      for (const t of runs.far) flows.set(`${t.x},${t.z}`, runs.farFlow);
      const key = (t: TilePoint): string => `${t.x},${t.z}`;
      made.env.roadFlowAt = (t) => flows.get(key(t)) ?? 0;
      made.env.roadProfileIdAt = (t) => (flows.has(key(t)) ? 12 : 0);
      const tm = new ToolManager(made.env);
      tm.setTool('bulldoze');
      return { ...made, tm };
    }

    it('outlines the other row too, since it goes with the row dragged over', () => {
      const { tm, previews, sent } = withCorridor();
      tm.pointerDown(1, 1, 0);
      tm.pointerMove(3, 1, 0);
      const preview = previews.at(-1)!;
      expect(preview.valid).toBe(true);
      expect(preview.tiles).toEqual([
        { x: 1, z: 1 },
        { x: 2, z: 1 },
        { x: 3, z: 1 },
        { x: 1, z: 2 },
        { x: 2, z: 2 },
        { x: 3, z: 2 },
      ]);
      tm.pointerUp(3, 1, 0);
      expect(sent).toHaveLength(1);
    });

    it('refuses, and sends nothing, where the other row has a road passing over it', () => {
      const { env, tm, previews, sent } = withCorridor();
      env.overRoadAt = (t) => (t.x === 2 && t.z === 2 ? { flow: 3, profile: 1 } : null);
      tm.pointerDown(2, 1, 0);
      tm.pointerMove(2, 1, 0);
      expect(previews.at(-1)?.valid).toBe(false);
      expect(previews.at(-1)?.invalidReason).toBe('That would split a corridor');
      tm.pointerUp(2, 1, 0);
      expect(sent).toHaveLength(0);
    });
  });
});

describe('plop tool beside a road off the grid', () => {
  const FRAME = { x: 410, z: 215, heading: 0.5 };
  const framed = (): KerbFrameResult => ({
    ok: true,
    frame: FRAME,
    w: 40,
    d: 40,
    tiles: [
      { x: 21, z: 11 },
      { x: 22, z: 11 },
    ],
    seg: 0,
    side: 1,
  });
  /** An env where no grid street is in reach, and `kerb` is what the kerb predicate answers. */
  function kerbEnv(kerb: KerbFrameResult | null): ReturnType<typeof makeEnv> & { asked: string[] } {
    const made = makeEnv();
    const asked: string[] = [];
    made.env.frontingTurns = () => [];
    made.env.kerbFrameAt = (id) => {
      asked.push(id);
      return kerb;
    };
    return { ...made, asked };
  }

  it('shows the frame the predicate found, on the tiles it claims', () => {
    const { env, previews } = kerbEnv(framed());
    const tm = new ToolManager(env);
    tm.setTool('plop.police-station');
    tm.pointerMove(20, 10, -1);
    const p = previews.at(-1)!;
    expect(p.valid).toBe(true);
    expect(p.tiles).toEqual([
      { x: 21, z: 11 },
      { x: 22, z: 11 },
    ]);
    expect(p.frame).toEqual({ ...FRAME, w: 40, d: 40 });
  });

  it('sends the frame with its first tile, upright', () => {
    const { env, sent } = kerbEnv(framed());
    const tm = new ToolManager(env);
    tm.setTool('plop.police-station');
    tm.pointerDown(20, 10, 0);
    tm.pointerUp(20, 10, 0);
    expect(sent.at(-1)?.commands).toEqual([
      {
        kind: 'placeBuilding',
        catalogId: 'police-station',
        x: 21,
        z: 11,
        rotation: 0,
        frame: FRAME,
      },
    ]);
  });

  it.each([
    'kerbTooShort',
    'roadBends',
    'occupied',
    'water',
    'steep',
    'offMap',
    'blocked',
  ] as const)('says the predicate\'s sentence for %s, never "Overlapping items"', (refusal) => {
    const { env, previews } = kerbEnv({ ok: false, refusal });
    const tm = new ToolManager(env);
    tm.setTool('plop.police-station');
    tm.pointerMove(20, 10, -1);
    const p = previews.at(-1)!;
    expect(p.valid).toBe(false);
    expect(p.frame).toBeUndefined();
    expect(p.invalidReason).toBe(PLACEMENT_REFUSALS[refusal]);
  });

  it('leaves the grid answer where no kerb is in reach', () => {
    const { env, previews } = kerbEnv({ ok: false, refusal: 'needsStreet' });
    env.canPlace = () => false;
    env.placeRefusal = () => PLACEMENT_REFUSALS.needsStreet;
    const tm = new ToolManager(env);
    tm.setTool('plop.police-station');
    tm.pointerMove(20, 10, -1);
    expect(previews.at(-1)?.invalidReason).toBe(PLACEMENT_REFUSALS.needsStreet);
  });

  it('never asks the kerb where a grid street is fronted', () => {
    const { env, previews, asked } = kerbEnv(framed());
    env.frontingTurns = () => [{ rotation: 0, side: 'N' }];
    const tm = new ToolManager(env);
    tm.setTool('plop.police-station');
    tm.pointerMove(20, 10, -1);
    expect(asked).toEqual([]);
    expect(previews.at(-1)?.frame).toBeUndefined();
  });

  it('never asks the kerb for a kind that needs track or a shore, or goes off-street', () => {
    for (const extra of [{ requiresAdjacent: 'water' as const }, { offStreet: true as const }]) {
      const { env, asked } = kerbEnv(framed());
      env.entry = (id) => ({ ...CATALOG[id]!, ...extra });
      const tm = new ToolManager(env);
      tm.setTool('plop.police-station');
      tm.pointerMove(20, 10, -1);
      expect(asked).toEqual([]);
    }
  });

  it('keeps Locked first and funds after the frame is found', () => {
    const { env, previews } = kerbEnv(framed());
    env.funds = () => 0;
    const tm = new ToolManager(env);
    tm.setTool('plop.police-station');
    tm.pointerMove(20, 10, -1);
    expect(previews.at(-1)?.valid).toBe(false);
    expect(previews.at(-1)?.invalidReason).toBe('Insufficient funds');
    expect(previews.at(-1)?.frame).toBeDefined();
  });
});

describe('plop tool', () => {
  it('shows a hover preview at the current rotation before any click', () => {
    const { env, previews } = makeEnv();
    const tm = new ToolManager(env);
    tm.setTool('plop.long-shed');
    tm.pointerMove(10, 10, -1);
    const preview = previews.at(-1);
    expect(preview?.tiles).toEqual([
      { x: 10, z: 10 },
      { x: 11, z: 10 },
      { x: 12, z: 10 },
    ]);
    expect(preview?.cost).toBe(500);
    expect(preview?.valid).toBe(true);
    expect(preview?.label).toBe('Long Shed');
  });

  it('rotatePlop swaps footprint width/depth', () => {
    const { env, previews } = makeEnv();
    const tm = new ToolManager(env);
    tm.setTool('plop.long-shed');
    tm.pointerMove(10, 10, -1);
    tm.rotatePlop();
    expect(previews.at(-1)?.tiles).toEqual([
      { x: 10, z: 10 },
      { x: 10, z: 11 },
      { x: 10, z: 12 },
    ]);
  });

  it('rotating a second time returns to the unswapped footprint', () => {
    const { env, previews } = makeEnv();
    const tm = new ToolManager(env);
    tm.setTool('plop.long-shed');
    tm.pointerMove(10, 10, -1);
    tm.rotatePlop();
    tm.rotatePlop();
    expect(previews.at(-1)?.tiles).toEqual([
      { x: 10, z: 10 },
      { x: 11, z: 10 },
      { x: 12, z: 10 },
    ]);
  });

  it('commits placeBuilding at the hovered tile with the current rotation', () => {
    const { env, sent } = makeEnv();
    const tm = new ToolManager(env);
    tm.setTool('plop.long-shed');
    tm.rotatePlop();
    tm.pointerDown(4, 4, 0);
    tm.pointerUp(4, 4, 0);
    expect(sent).toEqual([
      {
        label: 'Long Shed',
        commands: [{ kind: 'placeBuilding', catalogId: 'long-shed', x: 4, z: 4, rotation: 1 }],
      },
    ]);
  });

  it('does not send a command for an unknown catalog id', () => {
    const { env, sent } = makeEnv();
    const tm = new ToolManager(env);
    tm.setTool('plop.nonexistent');
    tm.pointerDown(4, 4, 0);
    tm.pointerUp(4, 4, 0);
    expect(sent).toHaveLength(0);
  });

  it('marks the preview invalid when the footprint runs off the map', () => {
    const { env, previews } = makeEnv();
    const tm = new ToolManager(env);
    tm.setTool('plop.long-shed');
    tm.pointerMove(255, 0, -1);
    expect(previews.at(-1)?.valid).toBe(false);
  });
});

describe('pointer consumption + cancel semantics', () => {
  it('the select tool never consumes and never previews', () => {
    const { env, previews, sent } = makeEnv();
    const tm = new ToolManager(env);
    tm.setTool('select');
    expect(tm.pointerDown(1, 1, 0)).toBe(false);
    expect(tm.pointerMove(2, 2, 0)).toBe(false);
    expect(tm.pointerUp(2, 2, 0)).toBe(false);
    expect(previews.every((p) => p === null)).toBe(true);
    expect(sent).toHaveLength(0);
  });

  it('consumes left-button events for an active non-select tool', () => {
    const { env } = makeEnv();
    const tm = new ToolManager(env);
    tm.setTool('bulldoze');
    expect(tm.pointerDown(1, 1, 0)).toBe(true);
    expect(tm.pointerMove(2, 2, 0)).toBe(true);
    expect(tm.pointerUp(2, 2, 0)).toBe(true);
  });

  it('still consumes an off-grid press for a non-select tool, without emitting a new preview', () => {
    const { env, previews } = makeEnv();
    const tm = new ToolManager(env);
    tm.setTool('bulldoze');
    const countAfterSetTool = previews.length;
    expect(tm.pointerDown(-1, -1, 0)).toBe(true);
    expect(previews).toHaveLength(countAfterSetTool);
  });

  it('does not consume a hover move with no button held', () => {
    const { env } = makeEnv();
    const tm = new ToolManager(env);
    tm.setTool('bulldoze');
    expect(tm.pointerMove(2, 2, -1)).toBe(false);
  });

  it('right button cancels the tool, does not consume, and blocks the pending commit', () => {
    const { env, previews, sent } = makeEnv();
    const tm = new ToolManager(env);
    tm.setTool('bulldoze');
    tm.pointerDown(1, 1, 0);
    tm.pointerMove(3, 3, 0);
    expect(tm.pointerDown(3, 3, 2)).toBe(false);
    expect(previews.at(-1)).toBeNull();
    tm.pointerUp(3, 3, 0);
    expect(sent).toHaveLength(0);
  });

  it('cancel() clears the preview and aborts an in-progress drag', () => {
    const { env, previews, sent } = makeEnv();
    const tm = new ToolManager(env);
    tm.setTool('road.two');
    tm.pointerDown(0, 0, 0);
    tm.pointerMove(2, 0, 0);
    tm.cancel();
    expect(previews.at(-1)).toBeNull();
    tm.pointerUp(2, 0, 0);
    expect(sent).toHaveLength(0);
  });

  it('setTool switches tools, clears the preview, and starts a clean gesture', () => {
    const { env, previews, sent } = makeEnv();
    const tm = new ToolManager(env);
    tm.setTool('road.two');
    tm.pointerDown(0, 0, 0);
    tm.pointerMove(2, 0, 0);
    tm.setTool('zone.resLow');
    expect(tm.tool).toBe('zone.resLow');
    expect(previews.at(-1)).toBeNull();
    tm.pointerDown(0, 0, 0);
    tm.pointerUp(1, 0, 0);
    expect(sent).toEqual([
      {
        label: expect.any(String),
        commands: [
          {
            kind: 'paintZone',
            zone: ZoneType.ResLow,
            tiles: [
              { x: 0, z: 0 },
              { x: 1, z: 0 },
            ],
          },
        ],
      },
    ]);
  });

  it('falls back to the last known hover tile when the pointer releases off-grid', () => {
    const { env, sent } = makeEnv();
    const tm = new ToolManager(env);
    tm.setTool('road.two');
    tm.pointerDown(1, 1, 0);
    tm.pointerMove(4, 1, 0);
    tm.pointerUp(-1, -1, 0);
    expect(sent).toEqual([
      {
        label: 'Two-Lane Road',
        commands: [
          {
            kind: 'buildRoad',
            tier: RoadTier.TwoLane,
            tiles: [
              { x: 1, z: 1 },
              { x: 2, z: 1 },
              { x: 3, z: 1 },
              { x: 4, z: 1 },
            ],
            elevation: 0,
          },
        ],
      },
    ]);
  });
});

describe('road tool mode/flags (UI-SPEC §5)', () => {
  it('angleLock (90° lock) restricts the road drag to a single, straight, dominant-axis leg', () => {
    const { env, previews } = makeEnv();
    const tm = new ToolManager(env);
    tm.setFlags({ angleLock: true, straightMode: false, replaceRoad: false });
    tm.setTool('road.two');
    tm.pointerDown(0, 0, 0);
    tm.pointerMove(3, 2, 0);
    expect(previews.at(-1)?.tiles).toEqual([
      { x: 0, z: 0 },
      { x: 1, z: 0 },
      { x: 2, z: 0 },
      { x: 3, z: 0 },
    ]);
  });

  it('straightMode also restricts the road drag to a single axis-locked leg', () => {
    const { env, previews } = makeEnv();
    const tm = new ToolManager(env);
    tm.setFlags({ angleLock: false, straightMode: true, replaceRoad: false });
    tm.setTool('road.two');
    tm.pointerDown(0, 0, 0);
    tm.pointerMove(2, 3, 0);
    expect(previews.at(-1)?.tiles).toEqual([
      { x: 0, z: 0 },
      { x: 0, z: 1 },
      { x: 0, z: 2 },
      { x: 0, z: 3 },
    ]);
  });

  it('commits the flag-restricted path, not the full L-path', () => {
    const { env, sent } = makeEnv();
    const tm = new ToolManager(env);
    tm.setFlags({ angleLock: true, straightMode: false, replaceRoad: false });
    tm.setTool('road.two');
    tm.pointerDown(0, 0, 0);
    tm.pointerUp(3, 2, 0);
    expect(sent[0]?.commands[0]).toMatchObject({
      kind: 'buildRoad',
      tiles: [
        { x: 0, z: 0 },
        { x: 1, z: 0 },
        { x: 2, z: 0 },
        { x: 3, z: 0 },
      ],
    });
  });

  it('does not affect zone/plop/bulldoze tools', () => {
    const { env, previews } = makeEnv();
    const tm = new ToolManager(env);
    tm.setFlags({ angleLock: true, straightMode: true, replaceRoad: false });
    tm.setTool('zone.resLow');
    tm.pointerDown(1, 1, 0);
    tm.pointerMove(3, 3, 0);
    const got = new Set((previews.at(-1)?.tiles ?? []).map((t) => `${t.x},${t.z}`));
    expect(got.size).toBe(9); // still the full 3x3 rect, unaffected by road-only flags
  });

  it('refreshes an already-hovered preview immediately when flags change', () => {
    const { env, previews } = makeEnv();
    const tm = new ToolManager(env);
    tm.setTool('road.two');
    tm.pointerDown(0, 0, 0);
    tm.pointerMove(3, 2, 0);
    expect(previews.at(-1)?.tiles).toHaveLength(6); // full L-path (existing default behavior)

    tm.setFlags({ angleLock: true, straightMode: false, replaceRoad: false });
    expect(previews.at(-1)?.tiles).toEqual([
      { x: 0, z: 0 },
      { x: 1, z: 0 },
      { x: 2, z: 0 },
      { x: 3, z: 0 },
    ]);
  });

  it('does not refresh anything when there is no current hover tile', () => {
    const { env, previews } = makeEnv();
    const tm = new ToolManager(env);
    const countBefore = previews.length;
    tm.setFlags({ angleLock: true, straightMode: true, replaceRoad: false });
    expect(previews).toHaveLength(countBefore);
  });
});

describe('zone brush vs rect mode (UI-SPEC §5)', () => {
  it('brush mode paints only the tiles actually traversed by the drag, not the enclosing rect', () => {
    const { env, previews } = makeEnv();
    const tm = new ToolManager(env);
    tm.setZoneMode('brush');
    tm.setTool('zone.resLow');
    tm.pointerDown(0, 0, 0);
    tm.pointerMove(1, 0, 0);
    tm.pointerMove(1, 1, 0);
    // An L-shaped path: {0,1} (part of the enclosing rect) was never visited.
    expect(previews.at(-1)?.tiles).toEqual([
      { x: 0, z: 0 },
      { x: 1, z: 0 },
      { x: 1, z: 1 },
    ]);
  });

  it('de-duplicates a tile revisited mid-drag', () => {
    const { env, previews } = makeEnv();
    const tm = new ToolManager(env);
    tm.setZoneMode('brush');
    tm.setTool('zone.resLow');
    tm.pointerDown(0, 0, 0);
    tm.pointerMove(1, 0, 0);
    tm.pointerMove(0, 0, 0); // back to the start tile
    expect(previews.at(-1)?.tiles).toEqual([
      { x: 0, z: 0 },
      { x: 1, z: 0 },
    ]);
  });

  it('commits exactly the accumulated brush path', () => {
    const { env, sent } = makeEnv();
    const tm = new ToolManager(env);
    tm.setZoneMode('brush');
    tm.setTool('zone.resLow');
    tm.pointerDown(0, 0, 0);
    tm.pointerMove(1, 0, 0);
    tm.pointerMove(1, 1, 0);
    tm.pointerUp(1, 1, 0);
    expect(sent[0]?.commands[0]).toEqual({
      kind: 'paintZone',
      zone: ZoneType.ResLow,
      tiles: [
        { x: 0, z: 0 },
        { x: 1, z: 0 },
        { x: 1, z: 1 },
      ],
    });
  });

  it('hovering before any press shows a single-tile preview, matching rect mode', () => {
    const { env, previews } = makeEnv();
    const tm = new ToolManager(env);
    tm.setZoneMode('brush');
    tm.setTool('zone.resLow');
    tm.pointerMove(5, 5, -1);
    expect(previews.at(-1)?.tiles).toEqual([{ x: 5, z: 5 }]);
  });

  it('a fresh drag after a commit starts a clean path with no leftover tiles', () => {
    const { env, previews } = makeEnv();
    const tm = new ToolManager(env);
    tm.setZoneMode('brush');
    tm.setTool('zone.resLow');
    tm.pointerDown(0, 0, 0);
    tm.pointerMove(1, 0, 0);
    tm.pointerUp(1, 0, 0);
    tm.pointerDown(9, 9, 0);
    expect(previews.at(-1)?.tiles).toEqual([{ x: 9, z: 9 }]);
  });

  it('a fresh drag after cancel() also starts a clean path', () => {
    const { env, previews } = makeEnv();
    const tm = new ToolManager(env);
    tm.setZoneMode('brush');
    tm.setTool('zone.resLow');
    tm.pointerDown(0, 0, 0);
    tm.pointerMove(1, 0, 0);
    tm.cancel();
    tm.pointerDown(2, 2, 0);
    expect(previews.at(-1)?.tiles).toEqual([{ x: 2, z: 2 }]);
  });

  it('switching back to rect mode restores enclosing-rectangle painting', () => {
    const { env, previews } = makeEnv();
    const tm = new ToolManager(env);
    tm.setZoneMode('brush');
    tm.setTool('zone.resLow');
    tm.setZoneMode('rect');
    tm.pointerDown(0, 0, 0);
    tm.pointerMove(1, 1, 0);
    const got = new Set((previews.at(-1)?.tiles ?? []).map((t) => `${t.x},${t.z}`));
    expect(got).toEqual(new Set(['0,0', '1,0', '0,1', '1,1']));
  });

  it('defaults to rect mode when setZoneMode is never called', () => {
    const { env, previews } = makeEnv();
    const tm = new ToolManager(env);
    tm.setTool('zone.comLow');
    tm.pointerDown(0, 0, 0);
    tm.pointerMove(1, 1, 0);
    expect(previews.at(-1)?.tiles).toHaveLength(4);
  });
});

describe('CursorChip payload (UI-SPEC §6)', () => {
  it('road previews carry lengthMeters = tiles.length * TILE_METERS', () => {
    const { env, previews } = makeEnv();
    const tm = new ToolManager(env);
    tm.setTool('road.two');
    tm.pointerDown(0, 0, 0);
    tm.pointerMove(3, 0, 0);
    expect(previews.at(-1)?.lengthMeters).toBe(4 * TILE_METERS);
  });

  it('prices a street with a bus lane as that street plus the lane', () => {
    // A bus lane does not turn a small street into some other road that also
    // has one. It stays the ¢20 street it is and pays ¢5 a tile for the lane —
    // which is what the bus road charged for each of the two it carried.
    const { env, previews } = makeEnv();
    env.profileIdFor = () => 12;
    const tm = new ToolManager(env);
    tm.setTool('road.two');
    tm.pointerDown(0, 0, 0);
    tm.pointerMove(3, 0, 0);
    expect(previews.at(-1)?.cost).toBe(4 * 20);

    tm.setProfileEdits({ ...NO_EDITS, bus: 'right' });
    tm.pointerDown(0, 0, 0);
    tm.pointerMove(3, 0, 0);
    expect(previews.at(-1)?.cost).toBe(4 * 25);
    // And it is still a two-lane street, not the road the bus lane came from.
    expect(previews.at(-1)?.label).toBe('Two-Lane Road');
  });

  it('road previews carry the section width, so the ghost is drawn at the road’s real size', () => {
    const { env, previews } = makeEnv();
    const tm = new ToolManager(env);
    tm.setTool('road.two');
    tm.pointerDown(0, 0, 0);
    tm.pointerMove(3, 0, 0);
    // A two-lane street: two 3.75 m lanes and two 1.875 m footways.
    expect(previews.at(-1)?.widthMeters).toBeCloseTo(11.25, 6);

    // A wider road reads wider BEFORE it is laid — which is the only warning
    // a player gets that replacing what is there will reach past it.
    tm.setTool('road.avenue');
    tm.pointerDown(0, 0, 0);
    tm.pointerMove(3, 0, 0);
    const avenue = previews.at(-1)?.widthMeters ?? 0;
    expect(avenue).toBeGreaterThan(11.25);
  });

  it('an avenue preview is 19.95 m wide: four 3.6 m lanes, a 1.2 m median, two footways with their kerbs', () => {
    const { env, previews } = makeEnv();
    const tm = new ToolManager(env);
    tm.setTool('road.avenue');
    tm.pointerDown(0, 0, 0);
    tm.pointerMove(3, 0, 0);
    const width = previews.at(-1)?.widthMeters ?? 0;
    expect(width).toBeCloseTo(19.95, 6);
    // Inside the 20 m tile, so one row of tiles carries it.
    expect(width).toBeLessThan(20);
  });

  it('road previews carry the road’s cross-section for every tile, read from its profile', () => {
    const { env, previews } = makeEnv();
    const tm = new ToolManager(env);
    tm.setTool('road.avenue');
    tm.pointerDown(0, 0, 0);
    tm.pointerMove(3, 0, 0);
    const preview = previews.at(-1)!;
    expect(preview.bands).toHaveLength(preview.tiles.length);
    const avenue = presetProfileForTier(RoadTier.Avenue);
    const bands = preview.bands![0]!;
    expect(bands.some((b) => b.kind === 'reserve')).toBe(true);
    expect(bands.at(-1)!.to).toBeCloseTo(carriagewayHalfWidthOf(avenue) + kerbWidthOf(avenue), 6);
    expect(bands[0]!.from).toBeCloseTo(-(carriagewayHalfWidthOf(avenue) + kerbWidthOf(avenue)), 6);
  });

  it('gives each half of a corridor its own half of the section, median share included', () => {
    const { env, previews } = makeEnv();
    env.profileIdFor = () => 12;
    const tm = new ToolManager(env);
    tm.setTool('road.avenue');
    tm.setProfileEdits({ ...NO_EDITS, lanes: 3 });
    tm.pointerDown(0, 0, 0);
    tm.pointerMove(0, 4, 0);
    const preview = previews.at(-1)!;
    expect(preview.bands).toHaveLength(10);
    // Every tile of both halves carries a footway on its outer side and a share of the median on its inner.
    for (const bands of [preview.bands![0]!, preview.bands![9]!]) {
      expect(bands.filter((b) => b.kind === 'footway')).toHaveLength(2);
      expect(bands.filter((b) => b.kind === 'reserve')).toHaveLength(1);
    }
  });

  it('halves the width across a corridor, since each row carries one carriageway', () => {
    const { env, previews } = makeEnv();
    env.profileIdFor = () => 12;
    const tm = new ToolManager(env);
    tm.setTool('road.avenue');
    // Six 3.6 m lanes, a 1.2 m median and two 1.875 m footways: 26.55 m, too
    // wide for a 20 m tile, so it is laid as two carriageways on two rows —
    // and the ghost on each row is one of them, not the pair added together.
    tm.setProfileEdits({ ...NO_EDITS, lanes: 3 });
    tm.pointerDown(0, 0, 0);
    tm.pointerMove(0, 4, 0);
    const preview = previews.at(-1)!;
    expect(preview.tiles).toHaveLength(10); // five a side, two sides
    expect(preview.widthMeters).toBeCloseTo(26.55 / 2, 5);
  });

  it('non-road previews never carry lengthMeters', () => {
    const { env, previews } = makeEnv();
    const tm = new ToolManager(env);
    tm.setTool('zone.resLow');
    tm.pointerDown(0, 0, 0);
    tm.pointerMove(1, 1, 0);
    expect(previews.at(-1)?.lengthMeters).toBeUndefined();

    tm.setTool('bulldoze');
    tm.pointerDown(0, 0, 0);
    tm.pointerMove(1, 1, 0);
    expect(previews.at(-1)?.lengthMeters).toBeUndefined();
  });

  it('omits invalidReason and stays valid when the env implements none of funds/milestoneLevel/canPlace', () => {
    const { env, previews } = makeEnv();
    const tm = new ToolManager(env);
    tm.setTool('road.two');
    tm.pointerDown(0, 0, 0);
    tm.pointerMove(3, 0, 0);
    expect(previews.at(-1)?.valid).toBe(true);
    expect(previews.at(-1)?.invalidReason).toBeUndefined();
  });

  it('reports "Insufficient funds" when the previewed cost exceeds injected funds', () => {
    const { env, previews } = makeEnv();
    env.funds = () => 10; // a 4-tile two-lane road costs 4 * 20 = 80
    const tm = new ToolManager(env);
    tm.setTool('road.two');
    tm.pointerDown(0, 0, 0);
    tm.pointerMove(3, 0, 0);
    expect(previews.at(-1)?.valid).toBe(false);
    expect(previews.at(-1)?.invalidReason).toBe('Insufficient funds');
  });

  it('does not flag insufficient funds when the cost is affordable', () => {
    const { env, previews } = makeEnv();
    env.funds = () => 1_000_000;
    const tm = new ToolManager(env);
    tm.setTool('road.two');
    tm.pointerDown(0, 0, 0);
    tm.pointerMove(3, 0, 0);
    expect(previews.at(-1)?.valid).toBe(true);
    expect(previews.at(-1)?.invalidReason).toBeUndefined();
  });

  it('reports "Locked" when the tool\'s unlockMilestone is beyond the injected milestone level', () => {
    const { env, previews } = makeEnv();
    env.milestoneLevel = () => 0;
    const tm = new ToolManager(env);
    tm.setTool('road.avenue'); // fake ROAD_SPECS: unlockMilestone 1
    tm.pointerDown(0, 0, 0);
    tm.pointerMove(1, 0, 0);
    expect(previews.at(-1)?.valid).toBe(false);
    expect(previews.at(-1)?.invalidReason).toBe('Locked');
  });

  it('does not lock a tool whose unlockMilestone is already reached', () => {
    const { env, previews } = makeEnv();
    env.milestoneLevel = () => 1;
    const tm = new ToolManager(env);
    tm.setTool('road.avenue');
    tm.pointerDown(0, 0, 0);
    tm.pointerMove(1, 0, 0);
    expect(previews.at(-1)?.valid).toBe(true);
    expect(previews.at(-1)?.invalidReason).toBeUndefined();
  });

  it('locked takes priority over insufficient funds', () => {
    const { env, previews } = makeEnv();
    env.milestoneLevel = () => 0;
    env.funds = () => 0;
    const tm = new ToolManager(env);
    tm.setTool('road.avenue');
    tm.pointerDown(0, 0, 0);
    tm.pointerMove(1, 0, 0);
    expect(previews.at(-1)?.invalidReason).toBe('Locked');
  });

  it('reports "Overlapping items" when the injected canPlace check fails', () => {
    const { env, previews } = makeEnv();
    env.canPlace = () => false;
    const tm = new ToolManager(env);
    tm.setTool('bulldoze');
    tm.pointerDown(0, 0, 0);
    tm.pointerMove(1, 1, 0);
    expect(previews.at(-1)?.valid).toBe(false);
    expect(previews.at(-1)?.invalidReason).toBe('Overlapping items');
  });

  it('overlap invalidity takes priority over insufficient funds', () => {
    const { env, previews } = makeEnv();
    env.canPlace = () => false;
    env.funds = () => 0;
    const tm = new ToolManager(env);
    tm.setTool('road.two');
    tm.pointerDown(0, 0, 0);
    tm.pointerMove(1, 0, 0);
    expect(previews.at(-1)?.invalidReason).toBe('Overlapping items');
  });

  it('an off-map plop footprint says it would stand off the map', () => {
    const { env, previews } = makeEnv();
    const tm = new ToolManager(env);
    tm.setTool('plop.long-shed');
    tm.pointerMove(255, 0, -1);
    expect(previews.at(-1)?.valid).toBe(false);
    expect(previews.at(-1)?.invalidReason).toBe(PLACEMENT_REFUSALS.offMap);
  });

  it('zone and bulldoze tools are never locked or over-budget (zero cost, no unlockMilestone)', () => {
    const { env, previews } = makeEnv();
    env.funds = () => 0;
    env.milestoneLevel = () => 0;
    const tm = new ToolManager(env);
    tm.setTool('bulldoze');
    tm.pointerDown(0, 0, 0);
    tm.pointerMove(1, 1, 0);
    expect(previews.at(-1)?.valid).toBe(true);
    expect(previews.at(-1)?.invalidReason).toBeUndefined();

    tm.setTool('zone.industrial');
    tm.pointerDown(0, 0, 0);
    tm.pointerMove(1, 1, 0);
    expect(previews.at(-1)?.valid).toBe(true);
    expect(previews.at(-1)?.invalidReason).toBeUndefined();
  });
});

// ---------------------------------------------------------------------------
// Landscaping & water — terraform tool family
// ---------------------------------------------------------------------------

describe('brushRingTiles / brushDiscTiles (UI-SPEC §6.11 brush geometry)', () => {
  it('brushRingTiles(radius 2) is exactly the 12-tile circle outline, not the filled disc', () => {
    const ring = brushRingTiles({ x: 5, z: 5 }, 2);
    const got = new Set(ring.map((t) => `${t.x},${t.z}`));
    expect(got).toEqual(
      new Set(['4,3', '5,3', '6,3', '3,4', '7,4', '3,5', '7,5', '3,6', '7,6', '4,7', '5,7', '6,7']),
    );
    expect(ring).toHaveLength(12);
  });

  it('brushDiscTiles(radius 2) is the 13-tile filled circle', () => {
    const disc = brushDiscTiles({ x: 5, z: 5 }, 2);
    const got = new Set(disc.map((t) => `${t.x},${t.z}`));
    expect(got).toEqual(
      new Set([
        '5,3',
        '4,4',
        '5,4',
        '6,4',
        '3,5',
        '4,5',
        '5,5',
        '6,5',
        '7,5',
        '4,6',
        '5,6',
        '6,6',
        '5,7',
      ]),
    );
    expect(disc).toHaveLength(13);
  });

  it('clips both shapes to the map bounds near a corner', () => {
    const ring = brushRingTiles({ x: 0, z: 0 }, 2);
    expect(new Set(ring.map((t) => `${t.x},${t.z}`))).toEqual(
      new Set(['2,0', '2,1', '0,2', '1,2']),
    );

    const disc = brushDiscTiles({ x: 0, z: 0 }, 2);
    expect(new Set(disc.map((t) => `${t.x},${t.z}`))).toEqual(
      new Set(['0,0', '1,0', '2,0', '0,1', '1,1', '0,2']),
    );
  });

  it('the disc always contains strictly more tiles than the ring, for the same radius', () => {
    expect(brushDiscTiles({ x: 50, z: 50 }, 5).length).toBeGreaterThan(
      brushRingTiles({ x: 50, z: 50 }, 5).length,
    );
  });
});

describe('terraform hover preview (ghost ring, UI-SPEC §6.11)', () => {
  it('previews the brush ring (not the filled disc) at the hovered tile', () => {
    const { env, previews } = makeEnv();
    const tm = new ToolManager(env);
    tm.setBrush({ radius: 2, strength: 1 });
    tm.setTool('terraform.raise');
    tm.pointerMove(5, 5, -1, 0);
    expect(previews.at(-1)?.tiles).toHaveLength(12);
    expect(new Set(previews.at(-1)?.tiles.map((t) => `${t.x},${t.z}`))).toEqual(
      new Set(brushRingTiles({ x: 5, z: 5 }, 2).map((t) => `${t.x},${t.z}`)),
    );
  });

  it('follows the hovered tile, not any fixed drag-start point', () => {
    const { env, previews } = makeEnv();
    const tm = new ToolManager(env);
    tm.setBrush({ radius: 2, strength: 1 });
    tm.setTool('terraform.raise');
    tm.pointerMove(20, 20, -1, 0);
    const first = new Set(previews.at(-1)?.tiles.map((t) => `${t.x},${t.z}`));
    tm.pointerMove(40, 40, -1, 0);
    const second = new Set(previews.at(-1)?.tiles.map((t) => `${t.x},${t.z}`));
    expect(first).not.toEqual(second);
    expect(second).toEqual(
      new Set(brushRingTiles({ x: 40, z: 40 }, 2).map((t) => `${t.x},${t.z}`)),
    );
  });
});

describe('terraform structure-exclusion validity (UI-SPEC §6.11)', () => {
  it('is valid when the env omits hasStructure entirely', () => {
    const { env, previews } = makeEnv();
    const tm = new ToolManager(env);
    tm.setBrush({ radius: 2, strength: 1 });
    tm.setTool('terraform.raise');
    tm.pointerMove(5, 5, -1, 0);
    expect(previews.at(-1)?.valid).toBe(true);
    expect(previews.at(-1)?.invalidReason).toBeUndefined();
  });

  it('stays valid when only part of the brush disc is structure-excluded', () => {
    const { env, previews } = makeEnv();
    env.hasStructure = (tile) => tile.x === 5 && tile.z === 5; // just the center tile
    const tm = new ToolManager(env);
    tm.setBrush({ radius: 2, strength: 1 });
    tm.setTool('terraform.raise');
    tm.pointerMove(5, 5, -1, 0);
    expect(previews.at(-1)?.valid).toBe(true);
    expect(previews.at(-1)?.invalidReason).toBeUndefined();
  });

  it('goes invalid ("Overlapping items") only when the whole brush disc is structure-excluded', () => {
    const { env, previews } = makeEnv();
    env.hasStructure = () => true;
    const tm = new ToolManager(env);
    tm.setBrush({ radius: 2, strength: 1 });
    tm.setTool('terraform.raise');
    tm.pointerMove(5, 5, -1, 0);
    expect(previews.at(-1)?.valid).toBe(false);
    expect(previews.at(-1)?.invalidReason).toBe('Overlapping items');
  });

  it('the ghost preview keeps showing the ring even when the brush is fully excluded', () => {
    const { env, previews } = makeEnv();
    env.hasStructure = () => true;
    const tm = new ToolManager(env);
    tm.setBrush({ radius: 2, strength: 1 });
    tm.setTool('terraform.raise');
    tm.pointerMove(5, 5, -1, 0);
    expect(previews.at(-1)?.tiles).toHaveLength(12);
  });
});

describe('terraform cost estimate + running total (cursor chip, UI-SPEC §6.11)', () => {
  it('a hover-only preview shows the single-dab estimate: editable tiles * strength * ¢/m/tile', () => {
    const { env, previews } = makeEnv();
    const tm = new ToolManager(env);
    tm.setBrush({ radius: 2, strength: 3 });
    tm.setTool('terraform.raise');
    tm.pointerMove(5, 5, -1, 0);
    expect(previews.at(-1)?.cost).toBeCloseTo(13 * 3 * TERRAFORM_COST_PER_METER_TILE);
  });

  it('excludes structure-covered tiles from the cost estimate', () => {
    const { env, previews } = makeEnv();
    env.hasStructure = (tile) => tile.x === 5 && tile.z === 5; // 1 of the 13 disc tiles
    const tm = new ToolManager(env);
    tm.setBrush({ radius: 2, strength: 3 });
    tm.setTool('terraform.raise');
    tm.pointerMove(5, 5, -1, 0);
    expect(previews.at(-1)?.cost).toBeCloseTo(12 * 3 * TERRAFORM_COST_PER_METER_TILE);
  });

  it('accumulates a running total across every dab sent so far during a drag', () => {
    const { env, previews } = makeEnv();
    const tm = new ToolManager(env);
    tm.setBrush({ radius: 2, strength: 3 });
    tm.setTool('terraform.raise');
    const perDab = 13 * 3 * TERRAFORM_COST_PER_METER_TILE;

    tm.pointerDown(5, 5, 0, 0);
    expect(previews.at(-1)?.cost).toBeCloseTo(perDab);

    tm.pointerMove(6, 5, 0, 6); // >= 6 ticks since the down-dab -> dab #2
    expect(previews.at(-1)?.cost).toBeCloseTo(perDab * 2);

    tm.pointerMove(7, 5, 0, 8); // < 6 ticks since dab #2 -> no dab #3, total unchanged
    expect(previews.at(-1)?.cost).toBeCloseTo(perDab * 2);
  });

  it('a fresh drag starts the running total over from zero', () => {
    const { env, previews } = makeEnv();
    const tm = new ToolManager(env);
    tm.setBrush({ radius: 2, strength: 3 });
    tm.setTool('terraform.raise');
    const perDab = 13 * 3 * TERRAFORM_COST_PER_METER_TILE;

    tm.pointerDown(5, 5, 0, 0);
    tm.pointerUp(5, 5, 0);
    tm.pointerDown(6, 6, 0, 100);
    expect(previews.at(-1)?.cost).toBeCloseTo(perDab);
  });

  it('leftover terraform running cost never bleeds into a subsequently selected tool', () => {
    const { env, previews } = makeEnv();
    const tm = new ToolManager(env);
    tm.setTool('terraform.raise');
    tm.pointerDown(5, 5, 0, 0);
    tm.setTool('bulldoze');
    tm.pointerDown(0, 0, 0);
    tm.pointerMove(1, 1, 0);
    expect(previews.at(-1)?.cost).toBe(0);
  });
});

describe('terraform level target sampling (UI-SPEC §6.11)', () => {
  it('samples heightAt(tile) at drag start and embeds it as the command targetHeight', () => {
    const { env, sent } = makeEnv();
    env.heightAt = (tile) => (tile.x === 10 && tile.z === 10 ? 42.34 : 0);
    const tm = new ToolManager(env);
    tm.setTool('terraform.level');
    tm.pointerDown(10, 10, 0, 0);
    expect(sent[0]?.commands[0]).toMatchObject({
      kind: 'terraform',
      mode: 'level',
      targetHeight: 42.34,
    });
  });

  it('keeps the drag-start target for every dab in the stroke, even as the hovered tile changes', () => {
    const { env, sent } = makeEnv();
    env.heightAt = (tile) => (tile.x === 10 ? 42.34 : 7);
    const tm = new ToolManager(env);
    tm.setTool('terraform.level');
    tm.pointerDown(10, 10, 0, 0); // samples 42.34 at (10,10)
    tm.pointerMove(20, 10, 0, 6); // would sample 7 here, but must not re-sample
    expect(sent).toHaveLength(2);
    expect(sent[1]?.commands[0]).toMatchObject({
      kind: 'terraform',
      mode: 'level',
      targetHeight: 42.34,
      center: { x: 20, z: 10 },
    });
  });

  it('defaults the sampled target to 0 when the env omits heightAt', () => {
    const { env, sent } = makeEnv();
    const tm = new ToolManager(env);
    tm.setTool('terraform.level');
    tm.pointerDown(3, 3, 0, 0);
    expect(sent[0]?.commands[0]).toMatchObject({ targetHeight: 0 });
  });

  it('re-samples a fresh target on a new drag', () => {
    const { env, sent } = makeEnv();
    let sample = 10;
    env.heightAt = () => sample;
    const tm = new ToolManager(env);
    tm.setTool('terraform.level');
    tm.pointerDown(3, 3, 0, 0);
    tm.pointerUp(3, 3, 0);
    sample = 25;
    tm.pointerDown(4, 4, 0, 0);
    expect(sent[0]?.commands[0]).toMatchObject({ targetHeight: 10 });
    expect(sent[1]?.commands[0]).toMatchObject({ targetHeight: 25 });
  });

  it('non-level terraform commands never carry a targetHeight key', () => {
    const { env, sent } = makeEnv();
    env.heightAt = () => 99;
    const tm = new ToolManager(env);
    tm.setTool('terraform.raise');
    tm.pointerDown(3, 3, 0, 0);
    expect(sent[0]?.commands[0]).not.toHaveProperty('targetHeight');
  });
});

describe('terraform preview label (Level sampled-height readout, UI-SPEC §5/§6.11)', () => {
  it('shows the plain tool name while only hovering, before any drag', () => {
    const { env, previews } = makeEnv();
    const tm = new ToolManager(env);
    tm.setTool('terraform.level');
    tm.pointerMove(5, 5, -1, 0);
    expect(previews.at(-1)?.label).toBe('Level');
  });

  it('embeds the sampled target height in the label once a drag starts', () => {
    const { env, previews } = makeEnv();
    env.heightAt = () => 12.34;
    const tm = new ToolManager(env);
    tm.setTool('terraform.level');
    tm.pointerDown(5, 5, 0, 0);
    expect(previews.at(-1)?.label).toBe('Level → 12.3m');
  });

  it('reverts to the plain name once the drag ends', () => {
    const { env, previews } = makeEnv();
    env.heightAt = () => 12.34;
    const tm = new ToolManager(env);
    tm.setTool('terraform.level');
    tm.pointerDown(5, 5, 0, 0);
    tm.pointerUp(5, 5, 0);
    tm.pointerMove(6, 6, -1, 0);
    expect(previews.at(-1)?.label).toBe('Level');
  });

  it.each([
    ['terraform.raise', 'Raise'],
    ['terraform.lower', 'Lower'],
    ['terraform.smooth', 'Smooth'],
  ] as const)('%s always shows its plain name, never a sampled readout', (toolId, label) => {
    const { env, previews } = makeEnv();
    const tm = new ToolManager(env);
    tm.setTool(toolId);
    tm.pointerDown(5, 5, 0, 0);
    expect(previews.at(-1)?.label).toBe(label);
  });
});

describe('terraform continuous brushing: throttled command emission (UI-SPEC §6.11)', () => {
  it('sends the first dab immediately on pointerDown, at the down tile with the current brush settings', () => {
    const { env, sent } = makeEnv();
    const tm = new ToolManager(env);
    tm.setBrush({ radius: 3, strength: 2 });
    tm.setTool('terraform.raise');
    tm.pointerDown(10, 10, 0, 0);
    expect(sent).toEqual([
      {
        label: 'Raise',
        commands: [
          { kind: 'terraform', mode: 'raise', center: { x: 10, z: 10 }, radius: 3, strength: 2 },
        ],
      },
    ]);
  });

  it('does not send again before TERRAFORM_EMIT_INTERVAL_TICKS (6) have elapsed', () => {
    const { env, sent } = makeEnv();
    const tm = new ToolManager(env);
    tm.setTool('terraform.raise');
    tm.pointerDown(10, 10, 0, 0);
    tm.pointerMove(11, 10, 0, 5);
    expect(sent).toHaveLength(1);
  });

  it('sends a second dab once 6 ticks have elapsed, at the newly hovered tile', () => {
    const { env, sent } = makeEnv();
    const tm = new ToolManager(env);
    tm.setBrush({ radius: 3, strength: 2 });
    tm.setTool('terraform.raise');
    tm.pointerDown(10, 10, 0, 0);
    tm.pointerMove(12, 10, 0, 6);
    expect(sent).toHaveLength(2);
    expect(sent[1]?.commands[0]).toMatchObject({
      kind: 'terraform',
      mode: 'raise',
      center: { x: 12, z: 10 },
      radius: 3,
      strength: 2,
    });
  });

  it('throttles again after the second emission, only firing once another 6 ticks pass', () => {
    const { env, sent } = makeEnv();
    const tm = new ToolManager(env);
    tm.setTool('terraform.raise');
    tm.pointerDown(10, 10, 0, 0);
    tm.pointerMove(11, 10, 0, 6); // dab #2 (tick 6)
    tm.pointerMove(12, 10, 0, 8); // only 2 ticks since dab #2 -> no dab #3
    expect(sent).toHaveLength(2);
    tm.pointerMove(13, 10, 0, 12); // 6 ticks since dab #2 -> dab #3
    expect(sent).toHaveLength(3);
  });

  it('never emits while hovering without the button ever having been held', () => {
    const { env, sent } = makeEnv();
    const tm = new ToolManager(env);
    tm.setTool('terraform.raise');
    tm.pointerMove(10, 10, -1, 100);
    expect(sent).toHaveLength(0);
  });

  it('stops emitting once the button is released; pointerUp sends no extra "commit"', () => {
    const { env, sent, previews } = makeEnv();
    const tm = new ToolManager(env);
    tm.setTool('terraform.raise');
    tm.pointerDown(10, 10, 0, 0);
    tm.pointerUp(10, 10, 0);
    expect(sent).toHaveLength(1);
    expect(previews.at(-1)).toBeNull();
    tm.pointerMove(10, 10, -1, 1000);
    expect(sent).toHaveLength(1);
  });

  it('switching tools mid-drag aborts further emission', () => {
    const { env, sent } = makeEnv();
    const tm = new ToolManager(env);
    tm.setTool('terraform.raise');
    tm.pointerDown(10, 10, 0, 0);
    tm.setTool('terraform.lower');
    tm.pointerMove(11, 10, 0, 100);
    expect(sent).toHaveLength(1);
  });

  it('cancel() mid-drag stops further emission', () => {
    const { env, sent } = makeEnv();
    const tm = new ToolManager(env);
    tm.setTool('terraform.raise');
    tm.pointerDown(10, 10, 0, 0);
    tm.cancel();
    tm.pointerMove(11, 10, 0, 100);
    expect(sent).toHaveLength(1);
  });

  it.each(['terraform.lower', 'terraform.level', 'terraform.smooth'] as const)(
    'routes %s to its own terraform mode',
    (toolId) => {
      const { env, sent } = makeEnv();
      const tm = new ToolManager(env);
      tm.setTool(toolId);
      tm.pointerDown(4, 4, 0, 0);
      const expectedMode = toolId.slice('terraform.'.length);
      expect(sent[0]?.commands[0]).toMatchObject({
        kind: 'terraform',
        mode: expectedMode,
        center: { x: 4, z: 4 },
      });
    },
  );

  it('an off-grid pointerDown consumes but sends nothing', () => {
    const { env, sent } = makeEnv();
    const tm = new ToolManager(env);
    tm.setTool('terraform.raise');
    expect(tm.pointerDown(-1, -1, 0, 0)).toBe(true);
    expect(sent).toHaveLength(0);
  });
});

describe('ToolManager.setBrush (UI-SPEC §6.11 tool-options plumbing)', () => {
  it('starts from DEFAULT_BRUSH_SETTINGS before setBrush is ever called', () => {
    const { env, sent } = makeEnv();
    const tm = new ToolManager(env);
    tm.setTool('terraform.raise');
    tm.pointerDown(50, 50, 0, 0);
    expect(sent[0]?.commands[0]).toMatchObject({
      radius: DEFAULT_BRUSH_SETTINGS.radius,
      strength: DEFAULT_BRUSH_SETTINGS.strength,
    });
  });

  it('changes the radius/strength used by subsequent dabs', () => {
    const { env, sent } = makeEnv();
    const tm = new ToolManager(env);
    tm.setBrush({ radius: 6, strength: 4 });
    tm.setTool('terraform.raise');
    tm.pointerDown(50, 50, 0, 0);
    expect(sent[0]?.commands[0]).toMatchObject({ radius: 6, strength: 4 });
  });

  it('refreshes an already-hovered preview immediately (the ring resizes live)', () => {
    const { env, previews } = makeEnv();
    const tm = new ToolManager(env);
    tm.setBrush({ radius: 2, strength: 1 });
    tm.setTool('terraform.raise');
    tm.pointerMove(50, 50, -1, 0);
    expect(previews.at(-1)?.tiles).toHaveLength(12);

    tm.setBrush({ radius: 3, strength: 1 });
    expect(previews.at(-1)?.tiles.length).toBeGreaterThan(12);
  });

  it('does not emit a spurious preview when there is no current hover tile', () => {
    const { env, previews } = makeEnv();
    const tm = new ToolManager(env);
    const countBefore = previews.length;
    tm.setBrush({ radius: 5, strength: 2 });
    expect(previews).toHaveLength(countBefore);
  });

  it('a mid-drag brush change is reflected by the very next dab', () => {
    const { env, sent } = makeEnv();
    const tm = new ToolManager(env);
    tm.setTool('terraform.raise');
    tm.pointerDown(50, 50, 0, 0);
    tm.setBrush({ radius: 10, strength: 5 });
    tm.pointerMove(51, 50, 0, 6);
    expect(sent[1]?.commands[0]).toMatchObject({ radius: 10, strength: 5 });
  });
});

describe('ToolManager.dragActive (UI-SPEC §4 staged ESC, stage 1)', () => {
  it('is false initially and during a plain hover', () => {
    const { env } = makeEnv();
    const tm = new ToolManager(env);
    tm.setTool('road.two');
    expect(tm.dragActive).toBe(false);
    tm.pointerMove(3, 3, -1);
    expect(tm.dragActive).toBe(false);
  });

  it('is true while a primary-button drag is armed and false again after pointerUp', () => {
    const { env } = makeEnv();
    const tm = new ToolManager(env);
    tm.setTool('road.two');
    tm.pointerDown(2, 2, 0);
    expect(tm.dragActive).toBe(true);
    tm.pointerMove(5, 2, 0);
    expect(tm.dragActive).toBe(true);
    tm.pointerUp(5, 2, 0);
    expect(tm.dragActive).toBe(false);
  });

  it('is cleared by cancel()', () => {
    const { env } = makeEnv();
    const tm = new ToolManager(env);
    tm.setTool('zone.resLow');
    tm.pointerDown(4, 4, 0);
    expect(tm.dragActive).toBe(true);
    tm.cancel();
    expect(tm.dragActive).toBe(false);
  });

  it('never arms for the select tool or an off-grid pointerDown', () => {
    const { env } = makeEnv();
    const tm = new ToolManager(env);
    tm.pointerDown(2, 2, 0); // select tool: not consumed
    expect(tm.dragActive).toBe(false);
    tm.setTool('road.two');
    tm.pointerDown(-1, -1, 0); // off-grid: null tile, not armed
    expect(tm.dragActive).toBe(false);
  });
});

describe('transit line tools', () => {
  /** Clicks a run of stops, then right-clicks to commit. */
  function drawLine(tm: ToolManager, stops: [number, number][]): void {
    for (const [x, z] of stops) tm.pointerDown(x, z, 0);
    tm.pointerDown(0, 0, 2);
  }

  it('commits a bus line with no explicit mode, as it always did', () => {
    const { env, sent } = makeEnv();
    const tm = new ToolManager(env);
    tm.setTool('transit.line');
    drawLine(tm, [
      [0, 0],
      [3, 0],
    ]);

    expect(sent[0]?.label).toBe('Bus line');
    expect(sent[0]?.commands[0]).toMatchObject({ kind: 'createTransitLine' });
    const line = (sent[0]!.commands[0] as { line: { mode?: string; stops: unknown[] } }).line;
    expect(line.mode).toBe('bus');
    expect(line.stops).toHaveLength(2);
  });

  it('commits a rail line the worker will route over the track', () => {
    const { env, sent } = makeEnv();
    const tm = new ToolManager(env);
    tm.setTool('transit.rail');
    drawLine(tm, [
      [0, 0],
      [3, 0],
    ]);

    expect(sent[0]?.label).toBe('Rail line');
    const line = (sent[0]!.commands[0] as { line: { mode?: string } }).line;
    expect(line.mode).toBe('rail');
  });

  it('commits a tram line the worker will route over the tram track', () => {
    const { env, sent } = makeEnv();
    const tm = new ToolManager(env);
    tm.setTool('transit.tram');
    drawLine(tm, [
      [0, 0],
      [3, 0],
    ]);

    expect(sent[0]?.label).toBe('Tram line');
    const line = (sent[0]!.commands[0] as { line: { mode?: string } }).line;
    expect(line.mode).toBe('tram');
  });

  it('commits nothing from a single stop, whichever mode', () => {
    for (const tool of ['transit.line', 'transit.rail', 'transit.tram'] as const) {
      const { env, sent } = makeEnv();
      const tm = new ToolManager(env);
      tm.setTool(tool);
      drawLine(tm, [[0, 0]]);
      expect(sent).toEqual([]);
    }
  });

  it('names the pending line by its mode while drawing', () => {
    const { env, previews } = makeEnv();
    const tm = new ToolManager(env);
    tm.setTool('transit.rail');
    tm.pointerDown(0, 0, 0);
    expect(previews.at(-1)?.label).toContain('Rail line');
  });
});

describe('bus stop tools', () => {
  /** East-west two-lane street along tile row 5 from x 0 to 10; pointer pixels are world metres. */
  const STREET_Z = 5;
  const EW = 2 | 8;
  const NS = 1 | 4;
  function stopEnv(
    opts: {
      mask?: (t: TilePoint) => number;
      tier?: RoadTier;
      held?: Record<string, 'sign' | 'shelter'>;
    } = {},
  ): ReturnType<typeof makeEnv> {
    const made = makeEnv();
    const tier = opts.tier ?? RoadTier.TwoLane;
    const isRoad = (t: TilePoint): boolean => t.z === STREET_Z && t.x >= 0 && t.x <= 10;
    Object.assign(made.env, {
      screenToTile: (sx: number, sy: number) => ({
        x: Math.floor(sx / TILE_METERS),
        z: Math.floor(sy / TILE_METERS),
      }),
      worldPointAt: (sx: number, sy: number) => ({ x: sx, z: sy }),
      roadProfileAt: (t: TilePoint) => (isRoad(t) ? presetProfileForTier(tier) : null),
      roadMaskAt: (t: TilePoint) => (isRoad(t) ? (opts.mask?.(t) ?? EW) : 0),
      stopAt: (x: number, z: number, side: 0 | 1) => opts.held?.[`${x},${z},${side}`] ?? null,
    } satisfies Partial<ToolEnv>);
    return made;
  }
  /** Metres to the centre of tile `t`. */
  const centre = (t: number): number => (t + 0.5) * TILE_METERS;
  const SOUTH_OF_AXIS = centre(STREET_Z) + 4;
  const NORTH_OF_AXIS = centre(STREET_Z) - 4;

  it('snaps to the street tile beside the pointer and the side the pointer is on', () => {
    const { env, previews } = stopEnv();
    const tm = new ToolManager(env);
    tm.setTool('plop.bus-stop');
    // The pointer stands on the verge tile above the street: the street's tile is within one.
    tm.pointerMove(centre(4), centre(STREET_Z) - TILE_METERS * 0.9, -1);
    expect(previews.at(-1)?.stop).toEqual({
      stop: { x: 4, z: STREET_Z, side: 0, kind: 'shelter' },
      lateral: 'z',
    });
    expect(previews.at(-1)?.valid).toBe(true);
    tm.pointerMove(centre(4), SOUTH_OF_AXIS, -1);
    expect(previews.at(-1)?.stop?.stop.side).toBe(1);
    tm.pointerMove(centre(4), NORTH_OF_AXIS, -1);
    expect(previews.at(-1)?.stop?.stop.side).toBe(0);
  });

  it('is red with no street within a tile of the pointer', () => {
    const { env, previews } = stopEnv();
    const tm = new ToolManager(env);
    tm.setTool('plop.bus-stop-sign');
    tm.pointerMove(centre(4), centre(STREET_Z + 4), -1);
    expect(previews.at(-1)?.valid).toBe(false);
    expect(previews.at(-1)?.stop).toBeUndefined();
    expect(previews.at(-1)?.invalidReason).toMatch(/street/i);
  });

  it('refuses a junction tile', () => {
    // Tiles 3 to 5 all meet a side street, so nothing within a tile of tile 4 can take a stop.
    const { env, previews, sent } = stopEnv({
      mask: (t) => (t.x >= 3 && t.x <= 5 ? EW | NS : EW),
    });
    const tm = new ToolManager(env);
    tm.setTool('plop.bus-stop-sign');
    tm.pointerMove(centre(4), SOUTH_OF_AXIS, -1);
    expect(previews.at(-1)?.stop).toBeUndefined();
    tm.pointerDown(centre(4), SOUTH_OF_AXIS, 0);
    tm.pointerUp(centre(4), SOUTH_OF_AXIS, 0);
    expect(sent).toEqual([]);
  });

  it('refuses a motorway and a rail track', () => {
    for (const tier of [RoadTier.Highway, RoadTier.RailTrack]) {
      const { env, previews } = stopEnv({ tier });
      const tm = new ToolManager(env);
      tm.setTool('plop.bus-stop');
      tm.pointerMove(centre(4), SOUTH_OF_AXIS, -1);
      expect(previews.at(-1)?.stop).toBeUndefined();
    }
  });

  it('commits placeStop for the snapped side on click', () => {
    const { env, sent } = stopEnv();
    const tm = new ToolManager(env);
    tm.setTool('plop.bus-stop-sign');
    tm.pointerMove(centre(6), SOUTH_OF_AXIS, -1);
    tm.pointerDown(centre(6), SOUTH_OF_AXIS, 0);
    tm.pointerUp(centre(6), SOUTH_OF_AXIS, 0);
    expect(sent).toEqual([
      {
        label: 'Bus stop sign',
        commands: [{ kind: 'placeStop', stop: { x: 6, z: STREET_Z, side: 1, kind: 'sign' } }],
      },
    ]);
  });

  it('refuses a side that already holds that kind, and a sign under a shelter', () => {
    const held = { [`6,${STREET_Z},1`]: 'shelter' as const };
    for (const tool of ['plop.bus-stop', 'plop.bus-stop-sign'] as const) {
      const { env, previews, sent } = stopEnv({ held });
      const tm = new ToolManager(env);
      tm.setTool(tool);
      tm.pointerMove(centre(6), SOUTH_OF_AXIS, -1);
      expect(previews.at(-1)?.valid).toBe(false);
      tm.pointerDown(centre(6), SOUTH_OF_AXIS, 0);
      tm.pointerUp(centre(6), SOUTH_OF_AXIS, 0);
      expect(sent).toEqual([]);
    }
  });

  it('lets a shelter go over a sign for the price difference', () => {
    const { env, previews, sent } = stopEnv({ held: { [`6,${STREET_Z},1`]: 'sign' } });
    const tm = new ToolManager(env);
    tm.setTool('plop.bus-stop');
    tm.pointerMove(centre(6), SOUTH_OF_AXIS, -1);
    expect(previews.at(-1)?.valid).toBe(true);
    expect(previews.at(-1)?.cost).toBe(148);
    tm.pointerDown(centre(6), SOUTH_OF_AXIS, 0);
    tm.pointerUp(centre(6), SOUTH_OF_AXIS, 0);
    expect(sent[0]?.commands[0]).toMatchObject({ kind: 'placeStop', stop: { kind: 'shelter' } });
  });

  it('puts the other side of the same tile in play', () => {
    const { env, previews } = stopEnv({ held: { [`6,${STREET_Z},1`]: 'shelter' } });
    const tm = new ToolManager(env);
    tm.setTool('plop.bus-stop');
    tm.pointerMove(centre(6), NORTH_OF_AXIS, -1);
    expect(previews.at(-1)?.valid).toBe(true);
    expect(previews.at(-1)?.stop?.stop.side).toBe(0);
  });

  it('has a bus line call only where a stop stands', () => {
    const { env, sent } = stopEnv({
      held: { [`2,${STREET_Z},0`]: 'sign', [`8,${STREET_Z},1`]: 'shelter' },
    });
    const tm = new ToolManager(env);
    tm.setTool('transit.line');
    tm.pointerDown(centre(2), NORTH_OF_AXIS, 0);
    tm.pointerDown(centre(5), NORTH_OF_AXIS, 0);
    tm.pointerDown(centre(8), SOUTH_OF_AXIS, 0);
    tm.pointerDown(0, 0, 2);
    const line = (sent[0]!.commands[0] as { line: { stops: TilePoint[] } }).line;
    expect(line.stops).toEqual([
      { x: 2, z: STREET_Z },
      { x: 8, z: STREET_Z },
    ]);
  });
});

describe('ToolManager — replace mode', () => {
  it('asks the worker to replace what is there only while the flag is set', () => {
    const { env, sent } = makeEnv();
    const tm = new ToolManager(env);
    tm.setTool('road.two');
    tm.pointerDown(0, 0, 0);
    tm.pointerUp(2, 0, 0);
    expect(sent[0]?.commands[0]).not.toHaveProperty('replace');

    tm.setFlags({ angleLock: false, straightMode: false, replaceRoad: true });
    tm.pointerDown(0, 2, 0);
    tm.pointerUp(2, 2, 0);
    expect(sent[1]?.commands[0]).toMatchObject({ kind: 'buildRoad', replace: true });
  });

  it('carries the flag on a composed profile too, alongside its definition', () => {
    const { env, sent } = makeEnv();
    env.profileIdFor = () => 12;
    const tm = new ToolManager(env);
    tm.setTool('road.two');
    tm.setFlags({ angleLock: false, straightMode: false, replaceRoad: true });
    tm.setProfileEdits({ ...NO_EDITS, parking: 'both' });
    tm.pointerDown(0, 0, 0);
    tm.pointerUp(2, 0, 0);
    expect(sent[0]?.commands[0]).toMatchObject({ kind: 'defineRoadProfile', id: 12 });
    expect(sent[0]?.commands[1]).toMatchObject({ kind: 'buildRoad', profile: 12, replace: true });
  });
});

describe('ToolManager — a grid drag into a road off the grid is refused before release', () => {
  const REASON = 'It runs into a road off the grid';
  /** A road off the grid covering tile (3, 5), and every tile the world was asked about. */
  const withCurveAt3x5 = (): ReturnType<typeof makeEnv> & { asked: string[][] } => {
    const made = makeEnv();
    const asked: string[][] = [];
    made.env.gridRunRefusal = (tiles) => {
      asked.push(tiles.map((t) => `${t.x},${t.z}`));
      return tiles.some((t) => t.x === 3 && t.z === 5) ? REASON : null;
    };
    return { ...made, asked };
  };

  it('shows the drag refused, with the world’s own reason, and lays nothing on release', () => {
    const { env, previews, sent, asked } = withCurveAt3x5();
    const tm = new ToolManager(env);
    tm.setTool('road.two');
    tm.pointerDown(3, 0, 0);
    tm.pointerMove(3, 9, 0);
    expect(previews.at(-1)).toMatchObject({ valid: false, invalidReason: REASON });
    // The world is asked about the whole run the command would carry.
    expect(asked.at(-1)).toHaveLength(10);
    tm.pointerUp(3, 9, 0);
    expect(sent).toEqual([]);
  });

  it('lets a drag that stops short of the road off the grid through', () => {
    const { env, previews, sent } = withCurveAt3x5();
    const tm = new ToolManager(env);
    tm.setTool('road.two');
    tm.pointerDown(3, 0, 0);
    tm.pointerMove(3, 4, 0);
    expect(previews.at(-1)?.valid).toBe(true);
    tm.pointerUp(3, 4, 0);
    expect(sent).toHaveLength(1);
  });
});

describe('ToolManager — a road cannot be drawn through one it does not outrank', () => {
  const withAvenueAtZ5 = (): ReturnType<typeof makeEnv> => {
    const made = makeEnv();
    made.env.roadProfileAt = (t) =>
      t.z === 5 && t.x >= 0 && t.x < 10 ? presetProfileForTier(RoadTier.Avenue) : null;
    return made;
  };

  it('refuses a gravel road drawn across an avenue, and says why', () => {
    const { env, previews, sent } = withAvenueAtZ5();
    const tm = new ToolManager(env);
    tm.setTool('road.gravel');
    tm.pointerDown(3, 0, 0);
    tm.pointerMove(3, 9, 0); // straight through the avenue at (3,5)
    expect(previews.at(-1)?.valid).toBe(false);
    expect(previews.at(-1)?.invalidReason).toBe("A gravel road can't cross an avenue");
    tm.pointerUp(3, 9, 0);
    expect(sent).toEqual([]);
  });

  it('lets the same road stop at the avenue rather than crossing it', () => {
    const { env, previews, sent } = withAvenueAtZ5();
    const tm = new ToolManager(env);
    tm.setTool('road.gravel');
    tm.pointerDown(3, 0, 0);
    tm.pointerMove(3, 4, 0);
    expect(previews.at(-1)?.valid).toBe(true);
    tm.pointerUp(3, 4, 0);
    expect(sent).toHaveLength(1);
  });

  it('still lets a bigger road cross, and lets Replace mode through', () => {
    // An avenue across a street. Neither a motorway nor a ramp would do: a
    // motorway is limited access and refuses the avenue outright, and a ramp
    // ends against a street rather than taking its tiles, so either would
    // prove a refusal rather than the rank.
    const bigger = makeEnv();
    bigger.env.roadProfileAt = (t) =>
      t.z === 5 && t.x >= 0 && t.x < 10 ? presetProfileForTier(RoadTier.TwoLane) : null;
    const over = new ToolManager(bigger.env);
    over.setTool('road.avenue');
    over.pointerDown(3, 0, 0);
    over.pointerMove(3, 9, 0);
    expect(bigger.previews.at(-1)?.valid).toBe(true);
    over.cancel();

    const { env, previews } = withAvenueAtZ5();
    const tm = new ToolManager(env);
    tm.setTool('road.gravel');
    tm.setFlags({ angleLock: false, straightMode: false, replaceRoad: true });
    tm.pointerDown(6, 0, 0);
    tm.pointerMove(6, 9, 0);
    expect(previews.at(-1)?.valid).toBe(true);
  });

  it('refuses rail drawn across a street, since rail sits outside the ranking', () => {
    const { env, previews, sent } = withAvenueAtZ5();
    const tm = new ToolManager(env);
    tm.setTool('road.rail');
    tm.pointerDown(3, 0, 0);
    tm.pointerMove(3, 9, 0);
    expect(previews.at(-1)?.valid).toBe(false);
    expect(previews.at(-1)?.invalidReason).toMatch(/can't cross an avenue/);
    tm.pointerUp(3, 9, 0);
    expect(sent).toEqual([]);
  });

  it('lets Replace mode lay rail through a street', () => {
    const { env, previews } = withAvenueAtZ5();
    const tm = new ToolManager(env);
    tm.setTool('road.rail');
    tm.setFlags({ angleLock: false, straightMode: false, replaceRoad: true });
    tm.pointerDown(3, 0, 0);
    tm.pointerMove(3, 9, 0);
    expect(previews.at(-1)?.valid).toBe(true);
  });
});

describe('ToolManager — a road crossing over another', () => {
  /**
   * Roads already down, each a north-south run over z 0..20 at the given x,
   * joined only along its own line — a motorway pair is two such runs.
   * `endAt` stops a run short, at that z.
   */
  const withRoads = (
    runs: { x: number; tier: RoadTier; endAt?: number }[],
  ): ReturnType<typeof makeEnv> => {
    const made = makeEnv();
    const runAt = (t: TilePoint) =>
      runs.find((r) => r.x === t.x && t.z >= 0 && t.z <= (r.endAt ?? 20));
    made.env.roadProfileAt = (t) => {
      const run = runAt(t);
      return run ? presetProfileForTier(run.tier) : null;
    };
    made.env.roadMaskAt = (t) => {
      const run = runAt(t);
      if (!run) return 0;
      const north = t.z > 0 ? 1 : 0;
      const south = t.z < (run.endAt ?? 20) ? 4 : 0;
      return north | south;
    };
    return made;
  };
  const drag = (tm: ToolManager, from: number, to: number): void => {
    tm.pointerDown(from, 10, 0);
    tm.pointerMove(to, 10, 0);
  };
  const laid = (sent: Array<{ commands: Command[] }>) =>
    sent.flatMap((s) => s.commands).find((c) => c.kind === 'buildRoad') as
      Extract<Command, { kind: 'buildRoad' }> | undefined;

  it('offers a street across a motorway as an overpass, raised to clear it', () => {
    const { env, previews, sent } = withRoads([{ x: 10, tier: RoadTier.Highway }]);
    const tm = new ToolManager(env);
    tm.setTool('road.two');
    drag(tm, 0, 20);
    expect(previews.at(-1)?.valid).toBe(true);
    expect(previews.at(-1)?.label).toMatch(/overpass/i);
    tm.pointerUp(20, 10, 0);
    // A beam girder is 0.75 m: 5.75 m to clear, in the control's 2 m steps.
    expect(laid(sent)?.elevation).toBe(6);
  });

  it('refuses one too short to climb over before it gets there', () => {
    const { env, previews, sent } = withRoads([{ x: 10, tier: RoadTier.Highway }]);
    const tm = new ToolManager(env);
    tm.setTool('road.two');
    drag(tm, 8, 14);
    expect(previews.at(-1)?.valid).toBe(false);
    expect(previews.at(-1)?.invalidReason).toMatch(/too short/i);
    tm.pointerUp(14, 10, 0);
    expect(sent).toEqual([]);
  });

  it('crosses a pair of carriageways as two crossings, not a junction', () => {
    const { env, previews } = withRoads([
      { x: 10, tier: RoadTier.Highway },
      { x: 11, tier: RoadTier.Highway },
    ]);
    const tm = new ToolManager(env);
    tm.setTool('road.two');
    drag(tm, 0, 21);
    expect(previews.at(-1)?.valid).toBe(true);
  });

  it('refuses to cross over the end of a road', () => {
    const { env, previews } = withRoads([{ x: 10, tier: RoadTier.Highway, endAt: 10 }]);
    const tm = new ToolManager(env);
    tm.setTool('road.two');
    drag(tm, 0, 20);
    expect(previews.at(-1)?.valid).toBe(false);
    expect(previews.at(-1)?.invalidReason).toMatch(/straight over/);
  });

  it('crosses over a street when the player raises the deck, at the height asked if it clears', () => {
    const { env, previews, sent } = withRoads([{ x: 10, tier: RoadTier.TwoLane }]);
    const tm = new ToolManager(env);
    tm.setTool('road.two');
    tm.setRoadElevation(8);
    drag(tm, 0, 20);
    expect(previews.at(-1)?.valid).toBe(true);
    tm.pointerUp(20, 10, 0);
    expect(laid(sent)?.elevation).toBe(8);
  });

  it('still meets a street it crosses at grade, the way roads always have', () => {
    const { env, previews } = withRoads([{ x: 10, tier: RoadTier.TwoLane }]);
    const tm = new ToolManager(env);
    tm.setTool('road.two');
    drag(tm, 0, 20);
    expect(previews.at(-1)?.valid).toBe(true);
    expect(previews.at(-1)?.label ?? '').not.toMatch(/overpass/i);
  });

  it('passes a street under a raised motorway at ground level, which it could never meet', () => {
    const { env, previews, sent } = withRoads([{ x: 10, tier: RoadTier.Highway }]);
    env.roadElevationAt = (t) => (t.x === 10 ? 8 : 0);
    const tm = new ToolManager(env);
    tm.setTool('road.two');
    drag(tm, 0, 20);
    expect(previews.at(-1)?.valid).toBe(true);
    expect(previews.at(-1)?.label).toMatch(/passing under/);
    tm.pointerUp(20, 10, 0);
    // On the ground: the worker moves the motorway up onto the over layer.
    expect(laid(sent)?.elevation).toBe(0);
  });

  it('refuses to pass under a raised road too low to clear it', () => {
    const { env, previews, sent } = withRoads([{ x: 10, tier: RoadTier.TwoLane }]);
    env.roadElevationAt = (t) => (t.x === 10 ? 4 : 0);
    const tm = new ToolManager(env);
    tm.setTool('road.two');
    drag(tm, 0, 20);
    expect(previews.at(-1)?.valid).toBe(false);
    expect(previews.at(-1)?.invalidReason).toMatch(/clear this one by 5\.8 m/);
    tm.pointerUp(20, 10, 0);
    expect(sent).toEqual([]);
  });

  it('previews an overpass at the deck it will be laid at, solved at the height it sends', () => {
    const { env, previews } = withRoads([{ x: 10, tier: RoadTier.Highway }]);
    const asked: number[] = [];
    env.deckLifts = (tiles, elevation) => {
      asked.push(elevation);
      return tiles.map((t) => Math.max(0, elevation - 2 * Math.abs(t.x - 10)));
    };
    const tm = new ToolManager(env);
    tm.setTool('road.two');
    drag(tm, 0, 20);
    const preview = previews.at(-1)!;
    expect(asked.at(-1)).toBe(6);
    expect(preview.deckLifts).toHaveLength(preview.tiles.length);
    const middle = preview.tiles.findIndex((t) => t.x === 10);
    expect(preview.deckLifts![middle]).toBe(6);
    expect(preview.deckLifts![0]).toBe(0);
  });

  it('previews a road on the ground with no deck heights at all', () => {
    const { env, previews } = withRoads([]);
    env.deckLifts = (tiles) => tiles.map(() => 0);
    const tm = new ToolManager(env);
    tm.setTool('road.two');
    drag(tm, 0, 20);
    expect(previews.at(-1)?.deckLifts).toBeUndefined();
  });

  it('previews a refused deck invalid, with the sentence the world refuses it with', () => {
    const { env, previews } = withRoads([]);
    env.deckRefusal = () => 'Nothing to land on: extend the span onto the bank.';
    const tm = new ToolManager(env);
    tm.setTool('road.two');
    drag(tm, 0, 20);
    const preview = previews.at(-1)!;
    expect(preview.valid).toBe(false);
    expect(preview.invalidReason).toBe('Nothing to land on: extend the span onto the bank.');
  });

  it('previews a deck the world accepts as valid', () => {
    const { env, previews } = withRoads([]);
    env.deckRefusal = () => null;
    const tm = new ToolManager(env);
    tm.setTool('road.two');
    drag(tm, 0, 20);
    expect(previews.at(-1)?.valid).toBe(true);
  });

  it('previews a deck the world cannot solve on the ground', () => {
    const { env, previews } = withRoads([]);
    env.deckLifts = () => null;
    const tm = new ToolManager(env);
    tm.setTool('road.two');
    tm.setRoadElevation(8);
    drag(tm, 0, 20);
    expect(previews.at(-1)?.deckLifts).toBeUndefined();
  });

  it('refuses to pass under the end of a raised road', () => {
    const { env, previews } = withRoads([{ x: 10, tier: RoadTier.TwoLane, endAt: 10 }]);
    env.roadElevationAt = (t) => (t.x === 10 ? 8 : 0);
    const tm = new ToolManager(env);
    tm.setTool('road.two');
    drag(tm, 0, 20);
    expect(previews.at(-1)?.valid).toBe(false);
    expect(previews.at(-1)?.invalidReason).toMatch(/straight across/);
  });

  describe('a guideway and an overpass never share a tile', () => {
    const RESERVED = { ...NO_EDITS, tram: 'reserved' } as const;
    const guidewayStreet = composeProfile(presetProfileForTier(RoadTier.TwoLane), RESERVED);

    it('refuses an overpass across a guideway', () => {
      const { env, previews, sent } = withRoads([{ x: 10, tier: RoadTier.TwoLane }]);
      const plain = env.roadProfileAt!;
      env.roadProfileAt = (t) => (plain(t) ? guidewayStreet : null);
      const tm = new ToolManager(env);
      tm.setTool('road.two');
      tm.setRoadElevation(8);
      drag(tm, 0, 20);
      expect(previews.at(-1)?.valid).toBe(false);
      expect(previews.at(-1)?.invalidReason).toBe(OVERPASS_OVER_GUIDEWAY);
      tm.pointerUp(20, 10, 0);
      expect(sent).toEqual([]);
    });

    it('refuses a guideway passing under a raised road', () => {
      const { env, previews, sent } = withRoads([{ x: 10, tier: RoadTier.TwoLane }]);
      env.roadElevationAt = (t) => (t.x === 10 ? 8 : 0);
      env.profileIdFor = () => 13;
      const tm = new ToolManager(env);
      tm.setTool('road.two');
      tm.setProfileEdits(RESERVED);
      drag(tm, 0, 20);
      expect(previews.at(-1)?.valid).toBe(false);
      expect(previews.at(-1)?.invalidReason).toBe(GUIDEWAY_UNDER_OVERPASS);
      tm.pointerUp(20, 10, 0);
      expect(sent).toEqual([]);
    });

    it('refuses a reservation composed onto a street with an overpass above it', () => {
      const { env, previews, sent } = withRoads([]);
      env.roadProfileAt = (t) => (t.z === 10 ? presetProfileForTier(RoadTier.TwoLane) : null);
      env.roadMaskAt = (t) => (t.z === 10 ? 2 | 8 : 0);
      env.overRoadAt = (t) =>
        t.x === 10 && t.z === 10 ? { flow: RoadFlow.South, profile: RoadTier.TwoLane } : null;
      env.profileIdFor = () => 13;
      const tm = new ToolManager(env);
      tm.setTool('road.two');
      tm.setProfileEdits(RESERVED);
      drag(tm, 0, 20);
      expect(previews.at(-1)?.valid).toBe(false);
      expect(previews.at(-1)?.invalidReason).toBe(GUIDEWAY_UNDER_OVERPASS);
      tm.pointerUp(20, 10, 0);
      expect(sent).toEqual([]);
    });

    it('still lays the same reservation where nothing passes over', () => {
      const { env, previews } = withRoads([]);
      env.profileIdFor = () => 13;
      const tm = new ToolManager(env);
      tm.setTool('road.two');
      tm.setProfileEdits(RESERVED);
      drag(tm, 0, 20);
      expect(previews.at(-1)?.valid).toBe(true);
    });
  });
});

describe('a road too wide for its tile is laid as two carriageways', () => {
  /** An avenue with three lanes a side: the six-lane divided road, 21.6 m. */
  const SIX_LANE = { ...NO_EDITS, lanes: 3 } as const;

  it('previews both carriageways and prices both', () => {
    const { env, previews } = makeEnv();
    env.profileIdFor = () => 12;
    const tm = new ToolManager(env);
    tm.setTool('road.avenue');
    tm.setProfileEdits(SIX_LANE);
    tm.pointerDown(0, 0, 0);
    tm.pointerMove(0, 4, 0); // five tiles north-south
    const preview = previews.at(-1)!;
    expect(preview.valid).toBe(true);
    expect(preview.tiles).toHaveLength(10); // five a side, two sides
    // The road is five tiles LONG even though it occupies ten.
    expect(preview.lengthMeters).toBe(5 * TILE_METERS);
  });

  it('lays two runs in one command, each flagged as its own half', () => {
    const { env, sent } = makeEnv();
    env.profileIdFor = () => 12;
    const tm = new ToolManager(env);
    tm.setTool('road.avenue');
    tm.setProfileEdits(SIX_LANE);
    tm.pointerDown(0, 0, 0);
    tm.pointerMove(0, 4, 0);
    tm.pointerUp(0, 4, 0);
    expect(sent).toHaveLength(1);
    const [define, road, extra] = sent[0]!.commands;
    expect(define).toMatchObject({ kind: 'defineRoadProfile', id: 12 });
    if (road?.kind !== 'buildRoad') throw new Error('expected a buildRoad after the definition');
    // One command carries both runs, so the world solves their grades
    // together and neither half climbs onto a deck without the other.
    expect(extra).toBeUndefined();
    const key = (t: { x: number; z: number }): string => `${t.x},${t.z}`;
    // Two contiguous runs one tile apart across the way they run.
    expect(road.tiles.slice(0, 5).map(key)).toEqual(['0,0', '0,1', '0,2', '0,3', '0,4']);
    expect(road.tiles.slice(5).map(key)).toEqual(['1,0', '1,1', '1,2', '1,3', '1,4']);
    // Same road, same direction, opposite halves — which is what stops the
    // two of them reading as a junction the whole length of the road.
    expect(road.profile).toBe(12);
    for (const f of road.flows!.slice(0, 5)) expect(corridorHalfOf(f)).toBe('left');
    for (const f of road.flows!.slice(5)) expect(corridorHalfOf(f)).toBe('right');
    expect(flowDirection(road.flows![0]!)).toBe(flowDirection(road.flows![5]!));
  });

  it('refuses a corridor round a corner, and says why before the money is spent', () => {
    // The two halves have to lie beside each other across the run. Round a
    // bend they are diagonal neighbours, which is not a pair.
    const { env, previews, sent } = makeEnv();
    env.profileIdFor = () => 12;
    const tm = new ToolManager(env);
    tm.setTool('road.avenue');
    tm.setProfileEdits(SIX_LANE);
    tm.setFlags({ angleLock: false, straightMode: false, replaceRoad: false });
    tm.pointerDown(0, 0, 0);
    tm.pointerMove(4, 4, 0); // an L, not a straight run
    expect(previews.at(-1)?.valid).toBe(false);
    expect(previews.at(-1)?.invalidReason).toBe('A corridor is laid in a straight run');
    tm.pointerUp(4, 4, 0);
    expect(sent).toHaveLength(0);
  });

  const SIX_LANE_MOTORWAY = { ...NO_EDITS, lanes: 6 } as const;

  it('ghosts a motorway across two tiles as one road, each half against the edge they share', () => {
    const { env, previews } = makeEnv();
    env.profileIdFor = () => 12;
    const tm = new ToolManager(env);
    tm.setTool('road.highway');
    tm.setProfileEdits(SIX_LANE_MOTORWAY);
    tm.pointerDown(0, 0, 0);
    tm.pointerMove(4, 0, 0); // five tiles east, so the far half is on row 1
    const preview = previews.at(-1)!;
    const shifts = preview.bandShifts!;
    expect(shifts).toHaveLength(10);
    const near = shifts[0]!;
    expect(near).toBeGreaterThan(0);
    // The near band's inner edge on the shared tile edge, and the far's too.
    expect(near + preview.widthMeters! / 2).toBeCloseTo(TILE_METERS / 2, 6);
    for (const s of shifts.slice(0, 5)) expect(s).toBe(near);
    for (const s of shifts.slice(5)) expect(s).toBeCloseTo(-near, 6);
  });

  it('ghosts a divided road as two carriageways, centred either side of the median', () => {
    const { env, previews } = makeEnv();
    env.profileIdFor = () => 12;
    const tm = new ToolManager(env);
    tm.setTool('road.avenue');
    tm.setProfileEdits(SIX_LANE);
    tm.pointerDown(0, 0, 0);
    tm.pointerMove(0, 4, 0);
    expect(previews.at(-1)!.bandShifts).toBeUndefined();
  });

  describe('over a corridor already there', () => {
    const ID = 12;
    const motorway = composeProfile(presetProfileForTier(RoadTier.Highway), SIX_LANE_MOTORWAY);
    /** An env holding a six-lane motorway laid east along rows 1 and 2. */
    function withMotorway() {
      const made = makeEnv();
      const runs = corridorRunsFor(Array.from({ length: 5 }, (_, x) => ({ x, z: 1 })))!;
      const flows = new Map<string, number>();
      for (const t of runs.near) flows.set(`${t.x},${t.z}`, runs.nearFlow);
      for (const t of runs.far) flows.set(`${t.x},${t.z}`, runs.farFlow);
      const key = (t: TilePoint): string => `${t.x},${t.z}`;
      made.env.profileIdFor = () => ID;
      made.env.roadProfileAt = (t) => (flows.has(key(t)) ? motorway : null);
      made.env.roadFlowAt = (t) => flows.get(key(t)) ?? 0;
      made.env.roadProfileIdAt = (t) => (flows.has(key(t)) ? ID : 0);
      const tm = new ToolManager(made.env);
      tm.setTool('road.highway');
      tm.setProfileEdits(SIX_LANE_MOTORWAY);
      return { ...made, tm };
    }

    it('refuses one dragged a row off it, which would leave half a road behind', () => {
      for (const z of [0, 2]) {
        const { tm, previews, sent } = withMotorway();
        tm.pointerDown(0, z, 0);
        tm.pointerMove(4, z, 0);
        expect(previews.at(-1)?.valid).toBe(false);
        expect(previews.at(-1)?.invalidReason).toBe('That would split a corridor');
        tm.pointerUp(4, z, 0);
        expect(sent).toHaveLength(0);
      }
    });

    it('lets it be drawn again over itself, or back the other way', () => {
      for (const [from, to] of [
        [0, 4],
        [4, 0],
      ] as const) {
        const { tm, previews } = withMotorway();
        tm.pointerDown(from, 1, 0);
        tm.pointerMove(to, 1, 0);
        expect(previews.at(-1)?.invalidReason).toBeUndefined();
      }
    });
  });
});

describe('a dual carriageway is two runs laid side by side', () => {
  /** An env whose only existing road is one carriageway along z = 5, x = 0..9. */
  const withRoadAtZ5 = (tier: RoadTier): ReturnType<typeof makeEnv> => {
    const made = makeEnv();
    made.env.roadProfileAt = (t) =>
      t.z === 5 && t.x >= 0 && t.x < 10 ? presetProfileForTier(tier) : null;
    return made;
  };

  it('lays a second carriageway on the tiles beside the first', () => {
    const { env, previews, sent } = withRoadAtZ5(RoadTier.Highway);
    const tm = new ToolManager(env);
    tm.setTool('road.highway');
    tm.pointerDown(2, 6, 0);
    tm.pointerMove(7, 6, 0); // parallel to the carriageway at z = 5, touching it its whole length
    expect(previews.at(-1)?.invalidReason).toBeUndefined();
    expect(previews.at(-1)?.valid).toBe(true);
    tm.pointerUp(7, 6, 0);
    expect(sent).toHaveLength(1);
  });

  it('lets a separate drag continue a carriageway end to end', () => {
    const { env, previews, sent } = withRoadAtZ5(RoadTier.Highway);
    const tm = new ToolManager(env);
    tm.setTool('road.highway');
    tm.pointerDown(10, 5, 0);
    tm.pointerMove(14, 5, 0); // straight on from the carriageway's far end at (9,5)
    expect(previews.at(-1)?.valid).toBe(true);
    tm.pointerUp(14, 5, 0);
    expect(sent).toHaveLength(1);
  });

  it('lets a five-lane carriageway take its two tiles, which are one road', () => {
    const { env, previews } = withRoadAtZ5(RoadTier.Highway);
    env.profileIdFor = () => 12;
    const tm = new ToolManager(env);
    tm.setTool('road.highway');
    tm.setProfileEdits({ ...NO_EDITS, lanes: 5 });
    tm.pointerDown(2, 10, 0);
    tm.pointerMove(2, 14, 0); // clear of the carriageway at z = 5
    const preview = previews.at(-1)!;
    expect(preview.tiles).toHaveLength(10); // five tiles long, two carriageway halves wide
    expect(preview.invalidReason).toBeUndefined();
    expect(preview.valid).toBe(true);
  });

  it('lets a ramp run alongside a motorway, which is how an interchange is built', () => {
    const beside = (made: ReturnType<typeof makeEnv>, tool: 'road.ramp' | 'road.highway'): void => {
      const tm = new ToolManager(made.env);
      tm.setTool(tool);
      tm.pointerDown(2, 6, 0);
      tm.pointerMove(7, 6, 0);
      expect(made.previews.at(-1)?.invalidReason, tool).toBeUndefined();
      expect(made.previews.at(-1)?.valid, tool).toBe(true);
    };
    beside(withRoadAtZ5(RoadTier.Highway), 'road.ramp');
    beside(withRoadAtZ5(RoadTier.Ramp), 'road.highway');
  });
});

describe('a ramp meets a motorway alongside it, never head-on', () => {
  const HEAD_ON =
    'A ramp meets a highway alongside it: bend it to run beside the highway before it joins';
  const AGAINST = 'A ramp joins a highway running the same way, not against it';

  /**
   * An eastbound motorway along z = 5, x = 0..11, and optionally the lead-in
   * of a ramp already laid up column 4 from z = 9 to z = 7, drawn northward.
   */
  const interchange = (withLeadIn: boolean): ReturnType<typeof makeEnv> => {
    const made = makeEnv();
    const leadIn = (t: TilePoint): boolean => withLeadIn && t.x === 4 && t.z >= 7 && t.z <= 9;
    made.env.roadProfileAt = (t) => {
      if (t.z === 5 && t.x >= 0 && t.x <= 11) return presetProfileForTier(RoadTier.Highway);
      if (leadIn(t)) return presetProfileForTier(RoadTier.Ramp);
      return null;
    };
    made.env.roadFlowAt = (t) => {
      if (t.z === 5 && t.x >= 0 && t.x <= 11) return RoadFlow.East;
      if (leadIn(t)) return RoadFlow.North;
      return RoadFlow.None;
    };
    return made;
  };

  it('refuses a ramp drawn straight into the motorway, and says what to do instead', () => {
    const { env, previews, sent } = interchange(false);
    const tm = new ToolManager(env);
    tm.setTool('road.ramp');
    tm.pointerDown(4, 9, 0);
    tm.pointerMove(4, 6, 0); // northward, ending against the motorway
    expect(previews.at(-1)?.valid).toBe(false);
    expect(previews.at(-1)?.invalidReason).toBe(HEAD_ON);
    tm.pointerUp(4, 6, 0);
    expect(sent).toEqual([]);
  });

  it('refuses a ramp alongside that runs against the motorway', () => {
    const { env, previews, sent } = interchange(false);
    const tm = new ToolManager(env);
    tm.setTool('road.ramp');
    tm.pointerDown(8, 6, 0);
    tm.pointerMove(2, 6, 0); // westward, beside an eastbound motorway
    expect(previews.at(-1)?.invalidReason).toBe(AGAINST);
    tm.pointerUp(2, 6, 0);
    expect(sent).toEqual([]);
  });

  it('lays a ramp that elbows round to run beside the motorway and merge', () => {
    const { env, previews, sent } = interchange(true);
    const tm = new ToolManager(env);
    tm.setTool('road.ramp');
    tm.pointerDown(4, 6, 0);
    tm.pointerMove(8, 6, 0); // from the elbow, east along the motorway
    expect(previews.at(-1)?.invalidReason).toBeUndefined();
    expect(previews.at(-1)?.valid).toBe(true);
    tm.pointerUp(8, 6, 0);
    expect(sent).toHaveLength(1);
  });

  it('lays an off-ramp that peels off alongside and elbows away, in one drag', () => {
    // East along the motorway from (3,6), then south away from it at x = 7.
    // The corner tile beside the motorway turns away with a ramp both sides of
    // it: it joins nothing, and must not read as a head-on start.
    const { env, previews, sent } = interchange(false);
    const tm = new ToolManager(env);
    tm.setTool('road.ramp');
    tm.pointerDown(3, 6, 0);
    tm.pointerMove(7, 9, 0);
    const preview = previews.at(-1)!;
    expect(
      preview.tiles.some((t) => t.x === 7 && t.z === 6),
      'the elbow is beside the motorway',
    ).toBe(true);
    expect(preview.invalidReason).toBeUndefined();
    expect(preview.valid).toBe(true);
    tm.pointerUp(7, 9, 0);
    expect(sent).toHaveLength(1);
  });
});

describe('the road tool bends a ramp to meet the motorway, and says why when it cannot', () => {
  const HEAD_ON =
    'A ramp meets a highway alongside it: bend it to run beside the highway before it joins';
  const TAKES_STREET = 'A ramp joins a street at its side, it does not take its tiles';
  const NEEDS_ROOM = 'A ramp needs room to meet the street';

  /** An eastbound motorway along z = 5 and a street along z = 10, both x = 0..11. */
  const town = (): ReturnType<typeof makeEnv> & { refused: [string, string][] } => {
    const made = makeEnv();
    const refused: [string, string][] = [];
    const onRow = (t: TilePoint, z: number): boolean => t.z === z && t.x >= 0 && t.x <= 11;
    made.env.roadProfileAt = (t) =>
      onRow(t, 5)
        ? presetProfileForTier(RoadTier.Highway)
        : onRow(t, 10)
          ? presetProfileForTier(RoadTier.TwoLane)
          : null;
    made.env.roadFlowAt = (t) => (onRow(t, 5) ? RoadFlow.East : RoadFlow.None);
    made.env.onRefused = (label, reason) => {
      refused.push([label, reason]);
    };
    return { ...made, refused };
  };
  const has = (tiles: readonly TilePoint[] | undefined, x: number, z: number): boolean =>
    tiles?.some((t) => t.x === x && t.z === z) ?? false;
  const laidTiles = (sent: ReturnType<typeof makeEnv>['sent']): TilePoint[] => {
    const road = sent[0]?.commands.find((c) => c.kind === 'buildRoad');
    return road?.kind === 'buildRoad' ? road.tiles : [];
  };

  it('lays an on-ramp dragged the long way along the motorway with its elbow beside it', () => {
    const { env, previews, sent, refused } = town();
    const tm = new ToolManager(env);
    tm.setTool('road.ramp');
    tm.pointerDown(4, 9, 0);
    tm.pointerMove(9, 6, 0); // |dx| = 5 > |dz| = 3: drawn, the elbow would sit at (9,9)
    const preview = previews.at(-1)!;
    expect(preview.invalidReason).toBeUndefined();
    expect(preview.valid).toBe(true);
    expect(has(preview.tiles, 4, 6), 'the elbow is beside the motorway').toBe(true);
    expect(has(preview.tiles, 9, 9), 'not beside the street').toBe(false);
    tm.pointerUp(9, 6, 0);
    expect(sent).toHaveLength(1);
    expect(laidTiles(sent)).toEqual(preview.tiles);
    expect(laidTiles(sent)[0]).toEqual({ x: 4, z: 9 });
    expect(laidTiles(sent).at(-1)).toEqual({ x: 9, z: 6 });
    expect(refused).toEqual([]);
  });

  it('lays an off-ramp dragged from the motorway end the short way along it, bent the same', () => {
    const { env, previews, sent } = town();
    const tm = new ToolManager(env);
    tm.setTool('road.ramp');
    tm.pointerDown(4, 6, 0);
    tm.pointerMove(6, 9, 0); // |dz| = 3 > |dx| = 2: drawn, it would leave the motorway head-on
    const preview = previews.at(-1)!;
    expect(preview.invalidReason).toBeUndefined();
    expect(preview.valid).toBe(true);
    expect(has(preview.tiles, 6, 6)).toBe(true);
    expect(has(preview.tiles, 4, 9)).toBe(false);
    tm.pointerUp(6, 9, 0);
    expect(laidTiles(sent)).toEqual(preview.tiles);
  });

  it('bends a drag as long one way as the other, which is drawn along X first', () => {
    const { env, previews, sent } = town();
    const tm = new ToolManager(env);
    tm.setTool('road.ramp');
    tm.pointerDown(4, 9, 0);
    tm.pointerMove(7, 6, 0);
    expect(previews.at(-1)?.valid).toBe(true);
    expect(has(previews.at(-1)?.tiles, 4, 6)).toBe(true);
    tm.pointerUp(7, 6, 0);
    expect(sent).toHaveLength(1);
  });

  it('still refuses a ramp drawn straight into the motorway, and says so when it is let go', () => {
    const { env, previews, sent, refused } = town();
    const tm = new ToolManager(env);
    tm.setTool('road.ramp');
    tm.pointerDown(4, 9, 0);
    tm.pointerMove(4, 6, 0); // one leg: there is no other way to bend it
    expect(previews.at(-1)?.valid).toBe(false);
    expect(previews.at(-1)?.invalidReason).toBe(HEAD_ON);
    tm.pointerUp(4, 6, 0);
    expect(sent).toEqual([]);
    expect(refused).toEqual([['Ramp', HEAD_ON]]);
  });

  it('gives a street its tile back: a ramp ended on the street meets it from the tile before', () => {
    const { env, previews, sent } = town();
    const tm = new ToolManager(env);
    tm.setTool('road.ramp');
    tm.pointerDown(4, 6, 0);
    tm.pointerMove(6, 10, 0); // let go on the street itself
    const preview = previews.at(-1)!;
    expect(preview.invalidReason).toBeUndefined();
    expect(preview.valid).toBe(true);
    expect(preview.tiles.some((t) => t.z === 10)).toBe(false);
    expect(preview.tiles.at(-1)).toEqual({ x: 6, z: 9 });
    expect(preview.lengthMeters).toBe(preview.tiles.length * TILE_METERS);
    tm.pointerUp(6, 10, 0);
    expect(laidTiles(sent)).toEqual(preview.tiles);
  });

  it('refuses a ramp with nothing left once the street has its tile back', () => {
    const { env, previews, sent, refused } = town();
    const tm = new ToolManager(env);
    tm.setTool('road.ramp');
    tm.pointerDown(4, 10, 0);
    tm.pointerMove(4, 10, 0);
    expect(previews.at(-1)?.invalidReason).toBe(NEEDS_ROOM);
    tm.pointerUp(4, 10, 0);
    expect(sent).toEqual([]);
    expect(refused).toEqual([['Ramp', NEEDS_ROOM]]);
  });

  it('refuses a ramp run over a street, which it meets at its side instead', () => {
    const { env, previews, sent } = town();
    const tm = new ToolManager(env);
    tm.setTool('road.ramp');
    tm.pointerDown(4, 10, 0); // started on the street
    tm.pointerMove(4, 7, 0);
    expect(previews.at(-1)?.invalidReason).toBe(TAKES_STREET);
    tm.pointerUp(4, 7, 0);
    expect(sent).toEqual([]);
  });
});

describe('Grid mode lays the street grid a drag encloses', () => {
  const at = (tiles: TilePoint[], x: number, z: number): boolean =>
    tiles.some((t) => t.x === x && t.z === z);

  it('spaces its streets at the zoning depth, so a block has no dead ground', () => {
    // The pitch is not a taste: a road zones ZONE_DEPTH cells out from each of
    // its sides, so two parallel streets cover everything between them when
    // the gap is twice that. Anything wider leaves a strip in the middle of
    // the block that can never be built on.
    expect(GRID_SPACING_TILES).toBe(2 * ZONE_DEPTH + 1);
  });

  it('lays the four sides and nothing loose inside a block too narrow to divide', () => {
    const tiles = buildGridPath({ x: 0, z: 0 }, { x: 4, z: 3 });
    // Every perimeter tile, and only those: 5×4 minus the 3×2 interior.
    expect(tiles).toHaveLength(5 * 4 - 3 * 2);
    for (let x = 0; x <= 4; x++) {
      expect(at(tiles, x, 0)).toBe(true);
      expect(at(tiles, x, 3)).toBe(true);
    }
    for (let z = 0; z <= 3; z++) {
      expect(at(tiles, 0, z)).toBe(true);
      expect(at(tiles, 4, z)).toBe(true);
    }
    expect(at(tiles, 2, 1)).toBe(false);
  });

  it('divides a rectangle wide enough to hold an internal street', () => {
    // Two pitches across and one down: a street at x = 9 and none at 18,
    // because the far edge is already a street at 19.
    const tiles = buildGridPath({ x: 0, z: 0 }, { x: 19, z: 9 });
    for (let z = 0; z <= 9; z++) expect(at(tiles, GRID_SPACING_TILES, z)).toBe(true);
    expect(at(tiles, 2 * GRID_SPACING_TILES, 4)).toBe(false);
    // The interior either side of that street stays open for building.
    expect(at(tiles, 4, 4)).toBe(false);
    expect(at(tiles, 14, 4)).toBe(false);
  });

  it('never repeats a tile where an internal street meets the perimeter', () => {
    const tiles = buildGridPath({ x: 0, z: 0 }, { x: 19, z: 19 });
    const keys = new Set(tiles.map((t) => `${t.x},${t.z}`));
    expect(keys.size).toBe(tiles.length);
  });

  it('reads the same however the rectangle was dragged', () => {
    // A drag from the far corner back encloses the same rectangle, so it has
    // to lay the same grid — otherwise the streets shift under the player
    // depending on which way they happened to drag.
    const forward = buildGridPath({ x: 2, z: 3 }, { x: 21, z: 16 });
    const backward = buildGridPath({ x: 21, z: 16 }, { x: 2, z: 3 });
    const sort = (t: TilePoint[]): string[] => t.map((p) => `${p.x},${p.z}`).sort();
    expect(sort(backward)).toEqual(sort(forward));
  });

  it('is the straight run it looks like when the drag encloses nothing', () => {
    // A drag down one row is not a rectangle; laying a "grid" there would mean
    // laying the same line twice over.
    const line = buildGridPath({ x: 0, z: 5 }, { x: 4, z: 5 });
    expect(line).toEqual([
      { x: 0, z: 5 },
      { x: 1, z: 5 },
      { x: 2, z: 5 },
      { x: 3, z: 5 },
      { x: 4, z: 5 },
    ]);
  });

  it('previews and prices every tile of the grid as one gesture', () => {
    const { env, previews, sent } = makeEnv();
    const tm = new ToolManager(env);
    tm.setTool('road.two');
    tm.setFlags({ gridMode: true });
    tm.pointerDown(0, 0, 0);
    tm.pointerMove(9, 9, 0);
    const preview = previews.at(-1)!;
    // A 10×10 rectangle: its perimeter, with no room for an internal street
    // (the first would fall at 9, which is already the far edge).
    expect(preview.tiles).toHaveLength(10 * 10 - 8 * 8);
    expect(preview.cost).toBe(preview.tiles.length * 20);
    tm.pointerUp(9, 9, 0);
    // One gesture, one command batch, so one undo puts the block back.
    expect(sent).toHaveLength(1);
    const build = sent[0]!.commands.find((c) => c.kind === 'buildRoad');
    expect(build).toMatchObject({ kind: 'buildRoad' });
  });
});

describe('Only a road tool reads the road path mode', () => {
  const MODES = {
    grid: { gridMode: true },
    lPath: { straightMode: false, gridMode: false },
    curve: { curveMode: true },
    ninetyLock: { angleLock: true },
  } as const;
  const straightRun = [0, 1, 2, 3, 4, 5].map((x) => ({ x, z: 0 }));

  const dragTiles = (tool: 'water.pipe' | 'power.line' | 'power.cable', flags: object) => {
    const { env, sent } = makeEnv();
    const tm = new ToolManager(env);
    tm.setFlags(flags);
    tm.setTool(tool);
    tm.pointerDown(0, 0, 0);
    tm.pointerMove(5, 3, 0);
    tm.pointerUp(5, 3, 0);
    return (sent[0]!.commands[0] as { tiles: { x: number; z: number }[] }).tiles;
  };

  it.each(Object.entries(MODES))(
    'a water pipe drag is one straight run with the %s flags set',
    (_name, flags) => {
      expect(dragTiles('water.pipe', flags)).toEqual(straightRun);
    },
  );

  it.each(Object.entries(MODES))(
    'a power line and a cable are one straight run with the %s flags set',
    (_name, flags) => {
      expect(dragTiles('power.line', flags)).toEqual(straightRun);
      expect(dragTiles('power.cable', flags)).toEqual(straightRun);
    },
  );

  it('offers Grid to every road but the motorway and ramp, and to nothing else', () => {
    expect(offersGrid('road.two')).toBe(true);
    expect(offersGrid('road.rail')).toBe(true);
    expect(offersGrid('road.highway')).toBe(false);
    expect(offersGrid('road.ramp')).toBe(false);
    expect(offersGrid('water.pipe')).toBe(false);
    expect(offersGrid('power.line')).toBe(false);
  });

  it('a road tool still lays a grid in Grid mode and an L in L-path', () => {
    const lay = (flags: object) => {
      const { env, previews } = makeEnv();
      const tm = new ToolManager(env);
      tm.setTool('road.two');
      tm.setFlags(flags);
      tm.pointerDown(0, 0, 0);
      tm.pointerMove(5, 3, 0);
      return previews.at(-1)!.tiles;
    };
    expect(lay({ gridMode: true })).toHaveLength(6 * 4 - 4 * 2);
    // 6 + 3 tiles: the L shares its corner.
    expect(lay({ straightMode: false, gridMode: false })).toHaveLength(9);
  });
});

describe('Road guide snapping pulls a near-miss into line', () => {
  /** A road running along X at row z, from x0 to x1. */
  const rowOfRoad = (z: number, x0: number, x1: number) => (x: number, zz: number) =>
    zz === z && x >= x0 && x <= x1;

  it('reaches half the zoning depth, and no further', () => {
    // Far enough to correct a stagger nobody chose; short enough that it can
    // never pull a road across ground an existing road already serves.
    expect(GUIDE_SNAP_TILES).toBe(Math.ceil(ZONE_DEPTH / 2));
  });

  it('pulls a drag onto the row of a road it nearly continues', () => {
    const isRoad = rowOfRoad(10, 0, 20);
    expect(snapToGuide({ x: 25, z: 12 }, isRoad)).toEqual({ x: 25, z: 10 });
    expect(snapToGuide({ x: 25, z: 8 }, isRoad)).toEqual({ x: 25, z: 10 });
  });

  it('leaves a drag alone once the offset is a block the player meant', () => {
    const isRoad = rowOfRoad(10, 0, 20);
    expect(snapToGuide({ x: 25, z: 13 }, isRoad)).toEqual({ x: 25, z: 13 });
  });

  it('will not take a lone tile for a guide, since one tile has no direction', () => {
    // A perpendicular road's single crossing tile would otherwise drag a new
    // street sideways onto it.
    const oneTile = (x: number, z: number): boolean => x === 25 && z === 11;
    expect(snapToGuide({ x: 25, z: 12 }, oneTile)).toEqual({ x: 25, z: 12 });
  });

  it('snaps each axis on its own, so a drag can meet a crossing square', () => {
    // A road running along X at z=10 and one running along Z at x=30.
    const isRoad = (x: number, z: number): boolean =>
      (z === 10 && x >= 0 && x <= 40) || (x === 30 && z >= 0 && z <= 40);
    expect(snapToGuide({ x: 29, z: 11 }, isRoad)).toEqual({ x: 30, z: 10 });
  });

  it('stays put when a guide is equally close on both sides', () => {
    const isRoad = (x: number, z: number): boolean => (z === 8 || z === 12) && x >= 0 && x <= 20;
    expect(snapToGuide({ x: 5, z: 10 }, isRoad)).toEqual({ x: 5, z: 10 });
  });

  it('is off unless asked for: a drag goes where it is pointed', () => {
    const { env, previews } = makeEnv();
    env.roadProfileAt = (t) =>
      t.z === 10 && t.x >= 0 && t.x <= 20 ? presetProfileForTier(RoadTier.TwoLane) : null;
    const tm = new ToolManager(env);
    tm.setTool('road.two');
    tm.setFlags({ straightMode: true });
    tm.pointerDown(25, 12, 0);
    tm.pointerMove(30, 12, 0);
    expect(previews.at(-1)?.tiles.every((t) => t.z === 12)).toBe(true);

    tm.setFlags({ guideSnap: true });
    tm.pointerDown(25, 12, 0);
    tm.pointerMove(30, 12, 0);
    // Now the run continues the road at z = 10 instead of shadowing it.
    expect(previews.at(-1)?.tiles.every((t) => t.z === 10)).toBe(true);
  });
});

/** Lays a free two-lane road in a tool's world directly, as a save would hold it. */
function layRoad(
  world: ReturnType<typeof createGrid>,
  a: { x: number; z: number },
  b: { x: number; z: number },
): void {
  const req = {
    tier: RoadTier.TwoLane,
    profileId: RoadTier.TwoLane,
    a,
    b,
    control: null,
    flow: 0,
  };
  const plan = planSegment(world, world.roads!, req, () => null);
  if (!plan.ok) throw new Error(plan.reason);
  laySegment(world, world.roads!, plan, req);
}

describe('Curve mode lays a road off the grid in three clicks', () => {
  /**
   * A tool whose screen pixels are world metres, judging curves by the world's
   * own rules against an empty 48-tile world.
   */
  function curveTool(tool: ToolId = 'road.two') {
    const world = createGrid(48);
    world.roads = networkFromGrid(world);
    const { env, previews, sent } = makeEnv();
    env.worldPointAt = (sx, sy) => ({ x: sx, z: sy });
    env.snapRoadEnd = (p) => snapRoadEnd(world, p);
    env.roadEndDirection = (p) => roadEndDirection(world, world.roads!, p, () => null);
    env.roadProfileAt = (t) =>
      t.x >= 0 && t.z >= 0 && t.x < 48 && t.z < 48 && world.roadTier[t.z * 48 + t.x]
        ? presetProfileForTier(world.roadTier[t.z * 48 + t.x] as RoadTier)
        : null;
    env.planFreeRoad = (ask, profile) => {
      return planFreeDrag(
        world,
        world.roads!,
        ask,
        (id) => (id === ask.profileId ? profile : null),
        ask.roadSnap,
      );
    };
    const tm = new ToolManager(env);
    tm.setTool(tool);
    tm.setFlags({ curveMode: true });
    return { tm, previews, sent, world };
  }
  const cm = (x: number, z: number) => ({ x: x * 100, z: z * 100 });

  it('draws a straight from the start, a curve once bent, and lays it on the third click', () => {
    const { tm, previews, sent } = curveTool();
    tm.pointerDown(200, 200, 0);
    tm.pointerMove(200, 500, 0);
    const straight = previews.at(-1)!;
    expect(straight.curve!.centre.length).toBeGreaterThan(2);
    expect(straight.radiusMeters).toBeUndefined();
    expect(straight.lengthMeters).toBeCloseTo(300, 3);

    tm.pointerDown(200, 500, 0);
    tm.pointerMove(500, 500, 0);
    const bent = previews.at(-1)!;
    expect(bent.valid).toBe(true);
    expect(bent.radiusMeters).toBeGreaterThan(40);
    expect(bent.curve!.clicks).toEqual([
      { x: 200, z: 200 },
      { x: 200, z: 500 },
    ]);
    // Priced along its centre line, the way the world charges it.
    expect(bent.cost).toBe(Math.round((bent.lengthMeters! / TILE_METERS) * 20));
    expect(sent).toHaveLength(0);

    tm.pointerDown(500, 500, 0);
    expect(sent).toHaveLength(1);
    expect(sent[0]!.commands).toEqual([
      {
        kind: 'buildSegment',
        tier: RoadTier.TwoLane,
        a: cm(200, 200),
        b: cm(500, 500),
        control: cm(200, 500),
        flow: 0,
      },
    ]);
    expect(tm.dragActive).toBe(false);
  });

  it('refuses a curve too tight for its class with the radius it needs, and lays nothing', () => {
    const { tm, previews, sent } = curveTool();
    tm.pointerDown(200, 200, 0);
    tm.pointerDown(230, 200, 0);
    tm.pointerMove(230, 230, 0);
    const refused = previews.at(-1)!;
    expect(refused.valid).toBe(false);
    expect(refused.invalidReason).toMatch(/40 m radius/);
    tm.pointerDown(230, 230, 0);
    expect(sent).toHaveLength(0);
    // The curve is still there to be fixed.
    expect(tm.dragActive).toBe(true);
  });

  it('takes back a click, and drops the whole curve on cancel; releasing never lays', () => {
    const { tm, previews, sent } = curveTool();
    tm.pointerDown(200, 200, 0);
    tm.pointerUp(200, 200, 0);
    tm.pointerDown(200, 500, 0);
    tm.pointerMove(500, 500, 0);
    expect(previews.at(-1)!.radiusMeters).toBeDefined();
    expect(tm.takeBackClick()).toBe(true);
    // Back to a straight from the start to the cursor.
    expect(previews.at(-1)!.radiusMeters).toBeUndefined();
    tm.cancel();
    expect(tm.dragActive).toBe(false);
    expect(tm.takeBackClick()).toBe(false);
    expect(sent).toHaveLength(0);
  });

  it('keeps the curve while the right button turns the camera between clicks', () => {
    const { tm } = curveTool();
    tm.pointerDown(200, 200, 0);
    expect(tm.pointerDown(300, 300, 2)).toBe(false);
    tm.pointerUp(300, 300, 2);
    expect(tm.dragActive).toBe(true);
  });

  it('runs a one-way road from its first click to its last', () => {
    const { tm, sent } = curveTool('road.oneway');
    tm.pointerDown(200, 200, 0);
    tm.pointerDown(200, 500, 0);
    tm.pointerDown(500, 500, 0);
    const segment = sent[0]!.commands[0] as Extract<Command, { kind: 'buildSegment' }>;
    expect(segment.flow).toBe(1);
    expect(segment.a).toEqual(cm(200, 200));
  });

  it('starts on a grid road at the centre of its tile', () => {
    const { tm, sent, world } = curveTool();
    applyRoad(
      world,
      Array.from({ length: 10 }, (_, i) => ({ x: 5 + i, z: 10 })),
      RoadTier.TwoLane,
    );
    reconcileRoads(world.roads!, world);
    tm.pointerDown(203, 207, 0); // inside tile (10, 10), off its centre
    tm.pointerDown(210, 500, 0);
    tm.pointerDown(500, 500, 0);
    const segment = sent[0]!.commands[0] as Extract<Command, { kind: 'buildSegment' }>;
    expect(segment.a).toEqual(cm(210, 210));
  });

  it('refuses a curve while the road is set to be raised, rather than laying it on the ground', () => {
    const { tm, previews, sent } = curveTool();
    tm.setRoadElevation(5);
    tm.pointerDown(200, 200, 0);
    tm.pointerDown(200, 500, 0);
    tm.pointerMove(500, 500, 0);
    expect(previews.at(-1)!.invalidReason).toMatch(/on the ground/);
    tm.pointerDown(500, 500, 0);
    expect(sent).toHaveLength(0);
  });

  it('ends a road partway along a free road by splitting it there, in the same undo step', () => {
    const { tm, sent, world } = curveTool();
    layRoad(world, cm(200, 600), cm(700, 600));
    tm.pointerDown(300, 300, 0);
    tm.pointerDown(450, 400, 0);
    tm.pointerDown(452, 602, 0); // two metres off the road's line: onto it
    expect(sent).toHaveLength(1);
    const [split, build] = sent[0]!.commands;
    expect(split).toEqual({ kind: 'splitSegment', at: cm(452, 600) });
    expect(build).toMatchObject({ kind: 'buildSegment', b: cm(452, 600) });
  });

  it('pulls a bend near the line of the road it starts from onto it, and leaves one far off alone', () => {
    const { tm, sent, world } = curveTool();
    layRoad(world, cm(200, 200), cm(200, 400));
    tm.pointerDown(201, 401, 0); // onto the road's end
    tm.pointerDown(203, 520, 0); // three metres off its line: onto it
    tm.pointerDown(360, 600, 0);
    expect(sent[0]!.commands.at(-1)).toMatchObject({
      a: cm(200, 400),
      control: cm(200, 520),
    });

    const off = curveTool();
    layRoad(off.world, cm(200, 200), cm(200, 400));
    off.tm.pointerDown(201, 401, 0);
    off.tm.pointerDown(230, 520, 0); // thirty metres off: a kink the player asked for
    off.tm.pointerDown(360, 600, 0);
    expect(off.sent[0]!.commands.at(-1)).toMatchObject({ control: cm(230, 520) });
  });

  it('pulls a curve’s start into line with a street nearby only while guide snapping is on', () => {
    const start = (guide: boolean) => {
      const { tm, sent, world } = curveTool();
      applyRoad(
        world,
        Array.from({ length: 10 }, (_, i) => ({ x: 5 + i, z: 10 })),
        RoadTier.TwoLane,
      );
      reconcileRoads(world.roads!, world);
      tm.setFlags({ guideSnap: guide });
      tm.pointerDown(310, 214, 0); // just past the street's end, four metres off its line
      tm.pointerDown(420, 214, 0);
      tm.pointerDown(460, 330, 0);
      return (sent[0]!.commands.at(-1) as Extract<Command, { kind: 'buildSegment' }>).a;
    };
    expect(start(false)).toEqual(cm(310, 214));
    expect(start(true)).toEqual(cm(310, 210));
  });

  it('runs a Straight drag at any angle off the grid, and one along a row as a grid street', () => {
    const { tm, sent } = curveTool();
    tm.setFlags({ curveMode: false, straightMode: true });
    tm.pointerDown(250, 300, 0);
    tm.pointerMove(400, 520, 0);
    tm.pointerUp(400, 520, 0);
    expect(sent[0]!.commands).toEqual([
      { kind: 'buildSegment', tier: RoadTier.TwoLane, a: cm(250, 300), b: cm(400, 520), flow: 0 },
    ]);
    tm.pointerDown(5, 7, 0);
    tm.pointerMove(12, 7, 0);
    tm.pointerUp(12, 7, 0);
    expect(sent[1]!.commands[0]!.kind).toBe('buildRoad');
    // With the 90° lock on, the drag snaps to a row or column as it always has.
    tm.setFlags({ angleLock: true });
    tm.pointerDown(5, 7, 0);
    tm.pointerMove(12, 9, 0);
    tm.pointerUp(12, 9, 0);
    expect(sent[2]!.commands[0]!.kind).toBe('buildRoad');
  });
});

describe('Snapping to roads', () => {
  /**
   * A tool whose screen pixels are world metres over tiles of the real size,
   * snapping and judging by the world's own rules on an empty 48-tile world.
   */
  function snapTool() {
    const world = createGrid(48);
    world.roads = networkFromGrid(world);
    const { env, previews, sent } = makeEnv();
    env.screenToTile = (sx, sy) => ({
      x: Math.floor(sx / TILE_METERS),
      z: Math.floor(sy / TILE_METERS),
    });
    env.worldPointAt = (sx, sy) => ({ x: sx, z: sy });
    env.snapRoadEnd = (p) => snapRoadEnd(world, p);
    env.roadEndNear = (p) => nearestRoadEnd(world.roads!, p);
    env.roadEndDirection = (p) => roadEndDirection(world, world.roads!, p, () => null);
    env.planFreeRoad = (ask, profile) => {
      return planFreeDrag(
        world,
        world.roads!,
        ask,
        (id) => (id === ask.profileId ? profile : null),
        ask.roadSnap,
      );
    };
    const tm = new ToolManager(env);
    tm.setTool('road.two');
    return { tm, env, previews, sent, world };
  }
  const cm = (x: number, z: number) => ({ x: x * 100, z: z * 100 });
  const roadsLaid = (sent: ReturnType<typeof makeEnv>['sent']) =>
    sent
      .flatMap((s) => s.commands)
      .filter((c): c is Extract<Command, { kind: 'buildRoad' }> => c.kind === 'buildRoad');

  it('starts a grid drag on the tile a road end near the cursor is on, and carries on from it', () => {
    const { tm, previews, sent, world } = snapTool();
    layRoad(world, cm(400, 400), cm(560, 520));
    // Five metres from the road's end, on the tile beside the one it ends on.
    tm.pointerMove(396, 397, 0);
    expect(previews.at(-1)!.tiles).toEqual([{ x: 20, z: 20 }]);
    tm.pointerDown(396, 397, 0);
    tm.pointerMove(396, 700, 0);
    expect(previews.at(-1)!.tiles[0]).toEqual({ x: 20, z: 20 });
    tm.pointerUp(396, 700, 0);
    const [road] = roadsLaid(sent);
    expect(road!.tiles[0]).toEqual({ x: 20, z: 20 });
    expect('join' in road!).toBe(false);
  });

  it('with snapping to roads off, starts where the cursor is and lays a road of its own', () => {
    const { tm, previews, sent, world } = snapTool();
    layRoad(world, cm(400, 400), cm(560, 520));
    tm.setFlags({ roadSnap: false });
    tm.pointerMove(396, 397, 0);
    expect(previews.at(-1)!.tiles).toEqual([{ x: 19, z: 19 }]);
    tm.pointerDown(396, 397, 0);
    tm.pointerMove(396, 700, 0);
    tm.pointerUp(396, 700, 0);
    const [road] = roadsLaid(sent);
    expect(road).toMatchObject({ join: false });
    expect(road!.tiles[0]).toEqual({ x: 19, z: 19 });
  });

  it('lays both carriageways of a corridor as a road of its own with snapping to roads off', () => {
    const { env, sent } = makeEnv();
    env.profileIdFor = () => 12;
    const tm = new ToolManager(env);
    tm.setTool('road.avenue');
    tm.setProfileEdits({ ...NO_EDITS, lanes: 3 });
    tm.setFlags({ roadSnap: false });
    tm.pointerDown(0, 0, 0);
    tm.pointerMove(0, 4, 0);
    tm.pointerUp(0, 4, 0);
    const laid = roadsLaid(sent);
    expect(laid).toHaveLength(1);
    expect(laid[0]!.tiles).toHaveLength(10);
    for (const road of laid) expect(road).toMatchObject({ join: false });
  });

  it('starts a curve on a road end within half a tile, rather than splitting the road short of it', () => {
    const { tm, previews, sent, world } = snapTool();
    tm.setFlags({ curveMode: true });
    layRoad(world, cm(200, 600), cm(700, 600));
    // Before the click, the mark is already where it will land.
    tm.pointerMove(208, 601, 0);
    expect(previews.at(-1)!.curve!.clicks).toEqual([{ x: 200, z: 600 }]);
    tm.pointerDown(208, 601, 0);
    tm.pointerDown(100, 602, 0);
    tm.pointerDown(100, 800, 0);
    expect(sent).toHaveLength(1);
    expect(sent[0]!.commands.map((c) => c.kind)).toEqual(['buildSegment']);
    expect(sent[0]!.commands[0]).toMatchObject({ a: cm(200, 600), control: cm(100, 600) });
  });

  it('moves a curve’s end onto the tile centre a grid drag starts on, ahead of the road', () => {
    const { tm, env, previews, sent, world } = snapTool();
    tm.setFlags({ straightMode: true, angleLock: true });
    layRoad(world, cm(400, 400), cm(560, 520));
    deriveRoadFootprint(world, world.roads!, () => null);
    env.gridRunRefusal = (tiles, moves) =>
      gridRunRefusalAfter(world, world.roads!, tiles, moves, () => null);
    // The curve's end is on the corner of tile (20, 20); the street runs north.
    tm.pointerMove(396, 397, 0);
    expect(previews.at(-1)).toMatchObject({ tiles: [{ x: 20, z: 20 }], valid: true });
    tm.pointerDown(396, 397, 0);
    tm.pointerMove(405, 105, 0);
    expect(previews.at(-1)!.valid).toBe(true);
    tm.pointerUp(405, 105, 0);
    const [move, road] = sent[0]!.commands;
    expect(move).toEqual({ kind: 'moveSegmentEnd', from: cm(400, 400), to: cm(410, 410) });
    expect(road).toMatchObject({ kind: 'buildRoad' });
    expect((road as Extract<Command, { kind: 'buildRoad' }>).tiles[0]).toEqual({ x: 20, z: 20 });
  });

  it('shows a drag refused, with the reason, where moving the curve’s end is', () => {
    const { tm, env, previews, sent, world } = snapTool();
    tm.setFlags({ straightMode: true, angleLock: true });
    layRoad(world, cm(400, 400), cm(560, 520));
    env.gridRunRefusal = (_tiles, moves) => (moves.length > 0 ? 'Too close to another road' : null);
    tm.pointerDown(396, 397, 0);
    tm.pointerMove(405, 105, 0);
    expect(previews.at(-1)).toMatchObject({
      valid: false,
      invalidReason: 'Too close to another road',
    });
    tm.pointerUp(405, 105, 0);
    expect(sent).toEqual([]);
  });

  it('moves no end a drag does not start or stop on, and none that is on its tile centre', () => {
    const { tm, env, sent, world } = snapTool();
    tm.setFlags({ straightMode: true, angleLock: true });
    layRoad(world, cm(410, 410), cm(560, 520));
    const moves: number[] = [];
    env.gridRunRefusal = (_tiles, m) => {
      moves.push(m.length);
      return null;
    };
    // Started on the curve's end, which is on its tile's centre already.
    tm.pointerDown(405, 405, 0);
    tm.pointerMove(405, 105, 0);
    tm.pointerUp(405, 105, 0);
    // Nowhere near it.
    tm.pointerDown(100, 100, 0);
    tm.pointerUp(100, 300, 0);
    expect(moves.every((n) => n === 0)).toBe(true);
    expect(sent.flatMap((s) => s.commands).some((c) => c.kind === 'moveSegmentEnd')).toBe(false);
  });

  it('with snapping to roads off, lands a curve’s clicks exactly where they are made', () => {
    const { tm, previews, world } = snapTool();
    tm.setFlags({ curveMode: true, roadSnap: false });
    layRoad(world, cm(200, 200), cm(200, 400));
    tm.pointerMove(206, 404, 0);
    expect(previews.at(-1)!.curve!.clicks).toEqual([{ x: 206, z: 404 }]);
    // Started exactly on the road's end, the bend is still left where it is put.
    tm.pointerDown(200, 400, 0);
    tm.pointerDown(203, 520, 0);
    expect(previews.at(-1)!.curve!.clicks).toEqual([
      { x: 200, z: 400 },
      { x: 203, z: 520 },
    ]);
    // An end dropped beside a road stays beside it, splitting nothing.
    tm.pointerMove(202, 602, 0);
    expect(previews.at(-1)!.curve!.centre.at(-1)).toEqual({ x: 202, z: 602 });
  });
});

describe('a motorway has no Grid mode', () => {
  it('offers Grid to every road but the motorway and its ramps', () => {
    expect(offersGrid('road.two')).toBe(true);
    expect(offersGrid('road.highway')).toBe(false);
    expect(offersGrid('road.ramp')).toBe(false);
  });

  it('runs a motorway straight while Grid is selected, where a street lays the grid', () => {
    const lay = (tool: ToolId): number => {
      const { env, previews } = makeEnv();
      const tm = new ToolManager(env);
      tm.setTool(tool);
      tm.setFlags({ gridMode: true });
      tm.pointerDown(2, 2, 0);
      tm.pointerMove(12, 12, 0);
      return previews.at(-1)!.tiles.length;
    };
    expect(lay('road.two')).toBeGreaterThan(30);
    expect(lay('road.highway')).toBe(11);
  });
});

describe('guide snapping pulls a road end off the grid into line', () => {
  // A street running along row 10, from tile 5 to tile 9.
  const street = (x: number, z: number): boolean => z === 10 && x >= 5 && x <= 9;

  it('moves a nearby end onto the centre line of the row a road runs along', () => {
    // Tile (7, 11): fifteen metres below the street's centre line at z = 210 m.
    expect(guidePoint({ x: 15000, z: 22500 }, street)).toEqual({ x: 15000, z: 21000 });
    // Just past the street's end, in line with it: still pulled onto the line.
    expect(guidePoint({ x: 21000, z: 21400 }, street)).toEqual({ x: 21000, z: 21000 });
  });

  it('leaves an end too far off, or with no road running near it, where it is', () => {
    expect(guidePoint({ x: 15000, z: 27000 }, street)).toEqual({ x: 15000, z: 27000 });
    expect(guidePoint({ x: 50000, z: 50000 }, street)).toEqual({ x: 50000, z: 50000 });
  });
});

describe('the Interchange tool', () => {
  // Two carriageways down columns 40 (southbound) and 41 (northbound).
  const ground = (blocked: TilePoint[] = []): InterchangeGround => {
    const flowAt = (x: number): RoadFlow =>
      x === 40 ? RoadFlow.South : x === 41 ? RoadFlow.North : RoadFlow.None;
    const no = new Set(blocked.map((t) => `${t.x},${t.z}`));
    return {
      motorwayFlowAt: (x) => flowAt(x),
      maskAt: (x) => (flowAt(x) !== RoadFlow.None ? 0b0101 : 0),
      roadAt: (x) => flowAt(x) !== RoadFlow.None,
      overRoadAt: () => false,
      buildableAt: (x, z) => !no.has(`${x},${z}`),
      heightAt: () => 0,
    };
  };
  const withMotorway = (blocked: TilePoint[] = []) => {
    const made = makeEnv();
    made.env.interchangeGround = () => ground(blocked);
    const tm = new ToolManager(made.env);
    tm.setTool('interchange');
    return { ...made, tm };
  };

  it('previews the whole interchange on a motorway, priced as the roads it lays', () => {
    const { tm, previews } = withMotorway();
    tm.pointerMove(40, 50, 0);
    const preview = previews.at(-1)!;
    expect(preview.valid).toBe(true);
    expect(preview.label).toBe('Diamond interchange');
    const site = readInterchangeSite({ x: 40, z: 50 }, ground());
    if ('refusal' in site) throw new Error(site.refusal);
    const layout = interchangeLayout('diamond', site, RoadTier.TwoLane);
    const rampTiles = layout.ramps.reduce((n, r) => n + r.tiles.length, 0);
    expect(preview.tiles).toHaveLength(layout.street.tiles.length + rampTiles);
    const lifted = layout.street.elevations.reduce((s, e) => s + e, 0);
    expect(preview.cost).toBe(
      layout.street.tiles.length * ROAD_SPECS[RoadTier.TwoLane]!.costPerTile +
        lifted * BRIDGE_COST_PER_METER_TILE +
        rampTiles * ROAD_SPECS[RoadTier.Ramp]!.costPerTile,
    );
    expect(preview.deckLifts).toBeDefined();
  });

  it('lays it as one batch with one undo, street first', () => {
    const { tm, sent } = withMotorway();
    tm.setInterchange({ form: 'cloverleaf', streetTier: RoadTier.TwoLane });
    tm.pointerDown(40, 50, 0);
    tm.pointerUp(40, 50, 0);
    expect(sent).toHaveLength(1);
    expect(sent[0]!.label).toBe('Cloverleaf');
    const [street, ...ramps] = sent[0]!.commands;
    expect(street).toMatchObject({ kind: 'buildRoad', tier: RoadTier.TwoLane });
    expect(ramps).toHaveLength(8);
    for (const r of ramps) expect(r).toMatchObject({ kind: 'buildRoad', tier: RoadTier.Ramp });
  });

  it('says why off a motorway, and lays nothing', () => {
    const { tm, previews, sent } = withMotorway();
    tm.pointerMove(10, 50, 0);
    expect(previews.at(-1)).toMatchObject({
      valid: false,
      invalidReason: 'An interchange goes on a motorway',
    });
    tm.pointerDown(10, 50, 0);
    tm.pointerUp(10, 50, 0);
    expect(sent).toHaveLength(0);
  });

  it('refuses what is in the way before anything is sent', () => {
    const { tm, previews, sent } = withMotorway([{ x: 37, z: 49 }]);
    tm.pointerMove(40, 50, 0);
    expect(previews.at(-1)?.invalidReason).toBe('A building, water or steep ground is in the way');
    tm.pointerDown(40, 50, 0);
    tm.pointerUp(40, 50, 0);
    expect(sent).toHaveLength(0);
  });

  it('sends nothing it cannot pay for, rather than half an interchange', () => {
    const { tm, previews, sent, env } = withMotorway();
    env.funds = () => 10;
    tm.pointerMove(40, 50, 0);
    expect(previews.at(-1)?.invalidReason).toBe('Insufficient funds');
    tm.pointerDown(40, 50, 0);
    tm.pointerUp(40, 50, 0);
    expect(sent).toHaveLength(0);
  });
});

describe('the Roundabout tool', () => {
  // A street along row 20 and one down column 20, crossing at (20, 20).
  const crossing = () => {
    const world = createGrid(48);
    applyRoad(
      world,
      Array.from({ length: 21 }, (_, i) => ({ x: 10 + i, z: 20 })),
      RoadTier.TwoLane,
    );
    applyRoad(
      world,
      Array.from({ length: 21 }, (_, i) => ({ x: 20, z: 10 + i })),
      RoadTier.TwoLane,
    );
    return world;
  };
  /** The tool over `world`, with the pointer `dx`, `dz` metres into whichever tile it is over. */
  const withRoundabout = (world = crossing(), dx = 15, dz = 15) => {
    const made = makeEnv();
    made.env.roundaboutGround = () =>
      roundaboutGroundOf(
        world,
        () => 0,
        () => null,
      );
    made.env.worldPointAt = (sx, sy) => ({ x: sx * TILE_METERS + dx, z: sy * TILE_METERS + dz });
    const tm = new ToolManager(made.env);
    tm.setTool('roundabout');
    return { ...made, tm };
  };

  it('previews the block on the quarter of the junction under the pointer, priced as the road it lays', () => {
    const { tm, previews } = withRoundabout();
    tm.pointerMove(20, 20, 0);
    const preview = previews.at(-1)!;
    expect(preview).toMatchObject({ valid: true, label: 'Compact roundabout' });
    expect(preview.tiles).toEqual([
      { x: 20, z: 20 },
      { x: 21, z: 20 },
      { x: 20, z: 21 },
      { x: 21, z: 21 },
    ]);
    expect(preview.cost).toBe(ROAD_SPECS[RoadTier.TwoLane]!.costPerTile);
    const other = withRoundabout(crossing(), 5, 5);
    other.tm.pointerMove(20, 20, 0);
    expect(other.previews.at(-1)!.tiles[0]).toEqual({ x: 19, z: 19 });
  });

  it('lays the corner it is missing and the roundabout, as one batch', () => {
    const { tm, sent } = withRoundabout();
    tm.pointerMove(20, 20, 0);
    tm.pointerDown(20, 20, 0);
    tm.pointerUp(20, 20, 0);
    expect(sent).toEqual([
      {
        label: 'Compact roundabout',
        commands: [
          { kind: 'buildRoad', tier: RoadTier.TwoLane, tiles: [{ x: 21, z: 21 }], elevations: [0] },
          { kind: 'buildRoundabout', x: 20, z: 20 },
        ],
      },
    ]);
  });

  it('says why off a junction, and lays nothing', () => {
    const { tm, previews, sent } = withRoundabout();
    tm.pointerMove(15, 20, 0);
    expect(previews.at(-1)).toMatchObject({
      valid: false,
      invalidReason: 'A roundabout goes on a junction',
    });
    tm.pointerDown(15, 20, 0);
    tm.pointerUp(15, 20, 0);
    expect(sent).toHaveLength(0);
  });

  it('sends nothing it cannot pay for', () => {
    const { tm, previews, sent, env } = withRoundabout();
    env.funds = () => 1;
    tm.pointerMove(20, 20, 0);
    expect(previews.at(-1)?.invalidReason).toBe('Insufficient funds');
    tm.pointerDown(20, 20, 0);
    tm.pointerUp(20, 20, 0);
    expect(sent).toHaveLength(0);
  });

  describe('over the middle of the junction tile', () => {
    it('previews the nine tiles, priced as the four corners laid, labelled so', () => {
      const { tm, previews } = withRoundabout(crossing(), 10, 10);
      tm.pointerMove(20, 20, 0);
      const preview = previews.at(-1)!;
      expect(preview).toMatchObject({ valid: true, label: 'Centred roundabout' });
      expect(preview.tiles).toHaveLength(9);
      expect(preview.tiles[0]).toEqual({ x: 19, z: 19 });
      expect(preview.tiles[8]).toEqual({ x: 21, z: 21 });
      expect(preview.cost).toBe(4 * ROAD_SPECS[RoadTier.TwoLane]!.costPerTile);
    });

    it('lays the four corners and the centred roundabout, as one batch', () => {
      const { tm, sent } = withRoundabout(crossing(), 10, 10);
      tm.pointerMove(20, 20, 0);
      tm.pointerDown(20, 20, 0);
      tm.pointerUp(20, 20, 0);
      expect(sent).toHaveLength(1);
      expect(sent[0]!.label).toBe('Centred roundabout');
      expect(sent[0]!.commands[0]).toMatchObject({ kind: 'buildRoad', tier: RoadTier.TwoLane });
      expect((sent[0]!.commands[0] as { tiles: unknown[] }).tiles).toHaveLength(4);
      expect(sent[0]!.commands[1]).toEqual({
        kind: 'buildRoundabout',
        x: 19,
        z: 19,
        centred: true,
      });
    });

    it('picks the form by the pointer: inside 5 m of the centre on both axes is centred, else a quarter', () => {
      const label = (dx: number, dz: number): string | undefined => {
        const { tm, previews } = withRoundabout(crossing(), dx, dz);
        tm.pointerMove(20, 20, 0);
        return previews.at(-1)!.label;
      };
      expect(label(10, 10)).toBe('Centred roundabout');
      expect(label(5.5, 14.5)).toBe('Centred roundabout');
      expect(label(5, 10)).toBe('Compact roundabout');
      expect(label(10, 15)).toBe('Compact roundabout');
      expect(label(2, 10)).toBe('Compact roundabout');
    });

    it('shows red with its reason where the ground refuses it, and never falls back to a quarter', () => {
      const world = crossing();
      applyRoad(world, [{ x: 19, z: 19 }], RoadTier.TwoLane);
      const { tm, previews, sent } = withRoundabout(world, 10, 10);
      tm.pointerMove(20, 20, 0);
      expect(previews.at(-1)).toMatchObject({
        valid: false,
        label: 'Centred roundabout',
        invalidReason: expect.stringContaining('open ground'),
      });
      tm.pointerDown(20, 20, 0);
      tm.pointerUp(20, 20, 0);
      expect(sent).toHaveLength(0);
    });

    it('sends nothing it cannot pay for', () => {
      const { tm, previews, sent, env } = withRoundabout(crossing(), 10, 10);
      env.funds = () => 1;
      tm.pointerMove(20, 20, 0);
      expect(previews.at(-1)?.invalidReason).toBe('Insufficient funds');
      tm.pointerDown(20, 20, 0);
      tm.pointerUp(20, 20, 0);
      expect(sent).toHaveLength(0);
    });
  });
});

describe('the Cul-de-sac tool', () => {
  // A street down column 20 from row 10 that ends at (20, 20).
  const dead = () => {
    const world = createGrid(48);
    applyRoad(
      world,
      Array.from({ length: 11 }, (_, i) => ({ x: 20, z: 10 + i })),
      RoadTier.TwoLane,
    );
    return world;
  };
  /** The tool over `world`, with the pointer `dx`, `dz` metres into whichever tile it is over. */
  const withCulDeSac = (world = dead(), dx = 15, dz = 15) => {
    const made = makeEnv();
    made.env.roundaboutGround = () =>
      roundaboutGroundOf(
        world,
        () => 0,
        () => null,
      );
    made.env.worldPointAt = (sx, sy) => ({ x: sx * TILE_METERS + dx, z: sy * TILE_METERS + dz });
    const tm = new ToolManager(made.env);
    tm.setTool('culdesac');
    return { ...made, tm };
  };

  it('previews the block beyond the end, on the side the pointer is on, priced as four tiles of street', () => {
    const { tm, previews } = withCulDeSac();
    tm.pointerMove(20, 20, 0);
    const preview = previews.at(-1)!;
    expect(preview).toMatchObject({ valid: true, label: 'Cul-de-sac' });
    expect(preview.tiles).toEqual([
      { x: 20, z: 21 },
      { x: 21, z: 21 },
      { x: 20, z: 22 },
      { x: 21, z: 22 },
    ]);
    expect(preview.cost).toBe(4 * ROAD_SPECS[RoadTier.TwoLane]!.costPerTile);
    const west = withCulDeSac(dead(), 5, 5);
    west.tm.pointerMove(20, 20, 0);
    expect(west.previews.at(-1)!.tiles[0]).toEqual({ x: 19, z: 21 });
  });

  it('previews the turning circle on the block, centred on the corner its four tiles share', () => {
    const { tm, previews } = withCulDeSac();
    tm.pointerMove(20, 20, 0);
    expect(previews.at(-1)!.disc).toEqual({
      x: 21 * TILE_METERS,
      z: 22 * TILE_METERS,
      radiusM: 14.6,
    });
  });

  it('lays the four tiles of street and then the cul-de-sac, as one batch', () => {
    const { tm, sent } = withCulDeSac();
    tm.pointerMove(20, 20, 0);
    tm.pointerDown(20, 20, 0);
    tm.pointerUp(20, 20, 0);
    expect(sent).toHaveLength(1);
    expect(sent[0]!.label).toBe('Cul-de-sac');
    expect(sent[0]!.commands).toHaveLength(2);
    expect(sent[0]!.commands[0]).toMatchObject({ kind: 'buildRoad', tier: RoadTier.TwoLane });
    expect(sent[0]!.commands[1]).toEqual({ kind: 'buildCulDeSac', x: 20, z: 21 });
  });

  it('says why mid-street, and sends nothing', () => {
    const { tm, previews, sent } = withCulDeSac();
    tm.pointerMove(20, 15, 0);
    expect(previews.at(-1)).toMatchObject({
      valid: false,
      invalidReason: 'A cul-de-sac goes on the end of a street: point at a dead end',
    });
    tm.pointerDown(20, 15, 0);
    tm.pointerUp(20, 15, 0);
    expect(sent).toHaveLength(0);
  });

  it('sends nothing it cannot pay for', () => {
    const { tm, previews, sent, env } = withCulDeSac();
    env.funds = () => 1;
    tm.pointerMove(20, 20, 0);
    expect(previews.at(-1)?.invalidReason).toBe('Insufficient funds');
    tm.pointerDown(20, 20, 0);
    tm.pointerUp(20, 20, 0);
    expect(sent).toHaveLength(0);
  });

  describe('over the middle of the street', () => {
    // The street's centre line is 10 m into its tile.
    it('previews the centred block, six tiles priced as six of street, labelled so', () => {
      const { tm, previews } = withCulDeSac(dead(), 10, 15);
      tm.pointerMove(20, 20, 0);
      const preview = previews.at(-1)!;
      expect(preview).toMatchObject({ valid: true, label: 'Centred cul-de-sac' });
      expect(preview.tiles).toEqual([
        { x: 19, z: 21 },
        { x: 20, z: 21 },
        { x: 21, z: 21 },
        { x: 19, z: 22 },
        { x: 20, z: 22 },
        { x: 21, z: 22 },
      ]);
      expect(preview.cost).toBe(6 * ROAD_SPECS[RoadTier.TwoLane]!.costPerTile);
    });

    it('previews the circle on the street centre line, 20 m beyond the end tile', () => {
      const { tm, previews } = withCulDeSac(dead(), 10, 15);
      tm.pointerMove(20, 20, 0);
      expect(previews.at(-1)!.disc).toEqual({
        x: 20 * TILE_METERS + 10,
        z: 22 * TILE_METERS,
        radiusM: 14.6,
      });
    });

    it('lays the six tiles of street and then the centred cul-de-sac, as one batch', () => {
      const { tm, sent } = withCulDeSac(dead(), 10, 15);
      tm.pointerMove(20, 20, 0);
      tm.pointerDown(20, 20, 0);
      tm.pointerUp(20, 20, 0);
      expect(sent).toHaveLength(1);
      expect(sent[0]!.label).toBe('Centred cul-de-sac');
      expect(sent[0]!.commands).toHaveLength(2);
      expect(sent[0]!.commands[0]).toMatchObject({ kind: 'buildRoad', tier: RoadTier.TwoLane });
      expect((sent[0]!.commands[0] as { tiles: unknown[] }).tiles).toHaveLength(6);
      expect(sent[0]!.commands[1]).toEqual({
        kind: 'buildCulDeSac',
        x: 19,
        z: 21,
        centred: 'x',
      });
    });

    it('picks the form by the pointer: inside 5 m of the line is centred, 5 m or more is a side', () => {
      const label = (dx: number): string | undefined => {
        const { tm, previews } = withCulDeSac(dead(), dx, 15);
        tm.pointerMove(20, 20, 0);
        return previews.at(-1)!.label;
      };
      expect(label(10)).toBe('Centred cul-de-sac');
      expect(label(5.5)).toBe('Centred cul-de-sac');
      expect(label(14.5)).toBe('Centred cul-de-sac');
      expect(label(5)).toBe('Cul-de-sac');
      expect(label(15)).toBe('Cul-de-sac');
      expect(label(19)).toBe('Cul-de-sac');
    });

    it('shows red with its reason where the ground refuses it, and never falls back to a side', () => {
      const world = dead();
      applyRoad(world, [{ x: 22, z: 21 }], RoadTier.TwoLane);
      const { tm, previews, sent } = withCulDeSac(world, 10, 15);
      tm.pointerMove(20, 20, 0);
      expect(previews.at(-1)).toMatchObject({
        valid: false,
        label: 'Centred cul-de-sac',
        invalidReason: expect.stringContaining('would touch the centred cul-de-sac'),
      });
      tm.pointerDown(20, 20, 0);
      tm.pointerUp(20, 20, 0);
      expect(sent).toHaveLength(0);
      // The same ground takes the side form with the pointer to one side.
      const side = withCulDeSac(world, 5, 15);
      side.tm.pointerMove(20, 20, 0);
      expect(side.previews.at(-1)).toMatchObject({ label: 'Cul-de-sac' });
    });

    it('sends nothing it cannot pay for', () => {
      const { tm, previews, sent, env } = withCulDeSac(dead(), 10, 15);
      env.funds = () => 1;
      tm.pointerMove(20, 20, 0);
      expect(previews.at(-1)?.invalidReason).toBe('Insufficient funds');
      tm.pointerDown(20, 20, 0);
      tm.pointerUp(20, 20, 0);
      expect(sent).toHaveLength(0);
    });
  });
});

describe('the Interchange tool, before its roads are unlocked', () => {
  it('lays nothing while any road it would lay is still locked', () => {
    const made = makeEnv();
    made.env.interchangeGround = () => ({
      motorwayFlowAt: (x) =>
        x === 40 ? RoadFlow.South : x === 41 ? RoadFlow.North : RoadFlow.None,
      maskAt: (x) => (x === 40 || x === 41 ? 0b0101 : 0),
      roadAt: (x) => x === 40 || x === 41,
      overRoadAt: () => false,
      buildableAt: () => true,
      heightAt: () => 0,
    });
    // The motorway and its ramps are open; the four-lane road is not, yet.
    const opened = ROAD_SPECS[RoadTier.Ramp]!.unlockMilestone;
    const specOf = made.env.roadSpec;
    made.env.roadSpec = (tier) =>
      tier === RoadTier.FourLane
        ? { ...ROAD_SPECS[RoadTier.TwoLane]!, tier, unlockMilestone: opened + 1 }
        : specOf(tier);
    made.env.milestoneLevel = () => opened;
    const tm = new ToolManager(made.env);
    tm.setTool('interchange');
    tm.setInterchange({ form: 'diamond', streetTier: RoadTier.FourLane });
    tm.pointerMove(40, 50, 0);
    expect(made.previews.at(-1)?.invalidReason).toBe('Locked');
    tm.pointerDown(40, 50, 0);
    tm.pointerUp(40, 50, 0);
    expect(made.sent).toHaveLength(0);
  });
});

describe('ToolManager — a grid drag that reaches a road off the grid is laid across it', () => {
  const cm = (x: number, z: number) => ({ x: x * 100, z: z * 100 });
  /** A tool over a 48-tile world holding one road off the grid, 4.9 degrees off the rows. */
  function crossingTool() {
    const world = createGrid(48);
    world.roads = networkFromGrid(world);
    layRoad(world, cm(100, 400), cm(800, 460));
    deriveRoadFootprint(world, world.roads!, () => null);
    const { env, previews, sent } = makeEnv();
    env.gridRunRefusal = (tiles, moves) =>
      gridRunRefusalAfter(world, world.roads!, tiles, moves, () => null);
    env.planGridDrag = (tiles, road) => planGridDrag(world, world.roads!, tiles, road, () => null);
    const tm = new ToolManager(env);
    tm.setTool('road.two');
    return { tm, previews, sent };
  }

  it('shows the plan, charges the runs and the pieces, and sends one batch on release', () => {
    const { tm, previews, sent } = crossingTool();
    tm.pointerDown(20, 10, 0);
    tm.pointerMove(20, 30, 0);
    const shown = previews.at(-1)!;
    expect(shown.invalidReason).toBeUndefined();
    expect(shown.valid).toBe(true);
    expect(shown.curve!.centre.length).toBeGreaterThan(0);
    expect(shown.cost).toBeGreaterThan(shown.tiles.length * 20);
    tm.pointerUp(20, 30, 0);
    expect(sent).toHaveLength(1);
    expect(sent[0]!.commands.map((c) => c.kind)).toEqual([
      'splitSegment',
      'buildSegment',
      'buildSegment',
      'buildRoad',
      'buildRoad',
    ]);
  });

  it('lays a drag that stops on the road as one run and one piece to a node on it', () => {
    const { tm, sent } = crossingTool();
    tm.pointerDown(20, 10, 0);
    tm.pointerMove(20, 21, 0);
    tm.pointerUp(20, 21, 0);
    expect(sent[0]!.commands.map((c) => c.kind)).toEqual([
      'splitSegment',
      'buildSegment',
      'buildRoad',
    ]);
  });

  it('still refuses a Grid rectangle over it, with the world’s reason, and lays nothing', () => {
    const { tm, previews, sent } = crossingTool();
    tm.setFlags({ gridMode: true });
    tm.pointerDown(18, 10, 0);
    tm.pointerMove(22, 30, 0);
    expect(previews.at(-1)).toMatchObject({
      valid: false,
      invalidReason: 'It runs into a road off the grid',
    });
    tm.pointerUp(22, 30, 0);
    expect(sent).toEqual([]);
  });
});
