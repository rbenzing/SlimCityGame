import * as THREE from 'three';
import { describe, expect, it } from 'vitest';
import {
  LEAD_INTO_LOT_M,
  PIPE_STRIP_OFFSET_M,
  PIPE_STRIP_WIDTH_M,
  PipeOverlayRenderer,
  leadStrip,
  pipeStrips,
  type PipeConnection,
  type MainTile,
  type PipeLead,
  type PipeSystemView,
} from './pipes';
import type { TilePoint } from '../shared/types';
import { TILE_METERS } from '../shared/constants';
import type { MainRun } from '../world/mains';
import { mainLinesOf } from '../shared/mainlines';
import { presetProfileForTier } from '../shared/roadprofile';
import { RoadTier } from '../shared/types';

const none = { east: false, west: false, south: false, north: false };

describe('pipeStrips', () => {
  it('draws a hub both ways at a lone tile, so it still shows', () => {
    const strips = pipeStrips(none);
    expect(strips).toHaveLength(2);
    // One hub strip runs across the centre along X, the other along Z.
    const [alongX, alongZ] = strips;
    expect(alongX![0]).toBeLessThan(TILE_METERS / 2);
    expect(alongX![2]).toBeGreaterThan(TILE_METERS / 2);
    expect(alongZ![1]).toBeLessThan(TILE_METERS / 2);
    expect(alongZ![3]).toBeGreaterThan(TILE_METERS / 2);
  });

  it('runs an arm out to each edge whose neighbour carries water: a bend is two strips that meet at their corner, a straight run a hub and two arms', () => {
    const [east, north, ...rest] = pipeStrips({ ...none, east: true, north: true });
    expect(rest).toEqual([]);
    expect(east![2]).toBe(TILE_METERS);
    expect(north![1]).toBe(0);
    // The east arm runs in to the north arm's line and the north arm down to the east arm's, so they overlap there.
    expect(east![0]).toBeLessThanOrEqual(north![2]!);
    expect(north![3]).toBeGreaterThanOrEqual(east![1]!);
    // A straight run east–west is one hub along X and two arms: no cross tick.
    const straight = pipeStrips({ ...none, east: true, west: true });
    expect(straight).toHaveLength(3);
    expect(straight.every(([x0, , x1]) => x1 - x0 > PIPE_STRIP_WIDTH_M)).toBe(true);
  });

  it('keeps the blue run its width, off the centre line, so the brown run fits beside it', () => {
    const [hub] = pipeStrips(none);
    const [, z0, , z1] = hub!;
    expect(z1 - z0).toBeCloseTo(PIPE_STRIP_WIDTH_M, 9);
    expect((z0 + z1) / 2).toBeCloseTo(TILE_METERS / 2 - PIPE_STRIP_OFFSET_M, 9);
    expect(PIPE_STRIP_OFFSET_M).toBeGreaterThan(PIPE_STRIP_WIDTH_M / 2);
  });
});

describe('leadStrip', () => {
  it('runs from the road tile centre past its edge into the lot, one way per side', () => {
    const east = leadStrip(1, 0);
    expect(east[0]).toBe(TILE_METERS / 2);
    expect(east[2]).toBe(TILE_METERS + LEAD_INTO_LOT_M);
    const north = leadStrip(0, -1);
    expect(north[1]).toBe(-LEAD_INTO_LOT_M);
    expect(north[3]).toBe(TILE_METERS / 2);
  });

  it('runs as far into the lot as it is told, in every direction', () => {
    expect(leadStrip(1, 0, 6)[2]).toBe(TILE_METERS + 6);
    expect(leadStrip(-1, 0, 6)[0]).toBe(-6);
    expect(leadStrip(0, 1, 6)[3]).toBe(TILE_METERS + 6);
    expect(leadStrip(0, -1, 6)[1]).toBe(-6);
  });
});

describe('PipeOverlayRenderer', () => {
  const flat = (): number => 0;
  const key = (x: number, z: number): string => `${x},${z}`;
  const view = (opts: {
    pipes?: TilePoint[];
    mains?: MainTile[];
    freeMains?: MainRun[];
    freeTiles?: TilePoint[];
    leads?: PipeLead[];
    risers?: TilePoint[];
    connections?: PipeConnection[];
    wet?: TilePoint[];
    drained?: TilePoint[];
  }): PipeSystemView => {
    const pipes = opts.pipes ?? [];
    const mains = opts.mains ?? [];
    const freeTiles = opts.freeTiles ?? [];
    const carriers = new Set([...pipes, ...mains, ...freeTiles].map((t) => key(t.x, t.z)));
    const free = new Set(freeTiles.map((t) => key(t.x, t.z)));
    const wet = new Set((opts.wet ?? []).map((t) => key(t.x, t.z)));
    const drained = new Set((opts.drained ?? []).map((t) => key(t.x, t.z)));
    return {
      pipes,
      mains,
      freeMains: opts.freeMains ?? [],
      onFreeRoad: (x, z) => free.has(key(x, z)),
      leads: opts.leads ?? [],
      risers: opts.risers ?? [],
      connections: opts.connections ?? [],
      carriesWater: (x, z) => carriers.has(key(x, z)),
      wet: (x, z) => wet.has(key(x, z)),
      drained: (x, z) => drained.has(key(x, z)),
    };
  };

  it('draws a blue and a brown run for every strip of every pipe tile', () => {
    const renderer = new PipeOverlayRenderer(new THREE.Scene(), flat);
    renderer.rebuild(
      view({
        pipes: [
          { x: 3, z: 3 },
          { x: 4, z: 3 },
        ],
      }),
    );
    // Each tile: a hub along X and one arm toward the other; two triangles a strip.
    const { water, sewer, mainWater } = renderer.triangleCount();
    expect(water).toBe(2 * 2 * 2);
    expect(sewer).toBe(water);
    expect(mainWater).toBe(0);
  });

  it('draws the mains apart from the pipes, and joins a pipe to the main beside it', () => {
    const renderer = new PipeOverlayRenderer(new THREE.Scene(), flat);
    renderer.rebuild(view({ pipes: [{ x: 3, z: 3 }], mains: [{ x: 3, z: 2 }] }));
    const { water, mainWater } = renderer.triangleCount();
    // The pipe: a hub along Z and an arm north; the main: the same, south.
    expect(water).toBe(2 * 2);
    expect(mainWater).toBe(2 * 2);
  });

  it('draws a lead for every served building, in the pipes’ own run', () => {
    const renderer = new PipeOverlayRenderer(new THREE.Scene(), flat);
    renderer.rebuild(view({ leads: [{ x: 5, z: 5, dx: 0, dz: 1 }] }));
    expect(renderer.triangleCount().water).toBe(2);
    expect(renderer.triangleCount().sewer).toBe(2);
  });

  it('runs a lead on to its building’s wall when the lead is given the wall’s setback, and a default stub otherwise', () => {
    const farEdge = (lead: PipeLead): number => {
      const scene = new THREE.Scene();
      new PipeOverlayRenderer(scene, flat).rebuild(view({ leads: [lead] }));
      let far = -Infinity;
      scene.traverse((o) => {
        if (!(o instanceof THREE.Mesh)) return;
        const position = o.geometry.getAttribute('position');
        for (let i = 0; i < (position?.count ?? 0); i++) far = Math.max(far, position!.getX(i));
      });
      return far;
    };
    const lotStart = 6 * TILE_METERS;
    expect(farEdge({ x: 5, z: 5, dx: 1, dz: 0, intoLotM: 7.5 })).toBeCloseTo(lotStart + 7.5, 4);
    expect(farEdge({ x: 5, z: 5, dx: 1, dz: 0 })).toBeCloseTo(lotStart + LEAD_INTO_LOT_M, 4);
  });

  it('colours a run blue where the water reaches it and grey where it does not', () => {
    const renderer = new PipeOverlayRenderer(new THREE.Scene(), flat);
    renderer.rebuild(
      view({
        pipes: [
          { x: 1, z: 1 },
          { x: 2, z: 1 },
        ],
        wet: [{ x: 1, z: 1 }],
      }),
    );
    const wet = renderer.waterColorAt(1, 1)!;
    const dry = renderer.waterColorAt(2, 1)!;
    expect(wet[2]).toBeGreaterThan(wet[0]); // blue
    expect(Math.abs(dry[0] - dry[2])).toBeLessThan(0.05); // grey
    expect(renderer.waterColorAt(7, 7)).toBeNull();
  });

  it('runs a connection from the riser out past its footprint’s edge, tile to tile', () => {
    const renderer = new PipeOverlayRenderer(new THREE.Scene(), flat);
    renderer.rebuild(
      view({
        connections: [
          {
            run: [
              { x: 5, z: 5 },
              { x: 6, z: 5 },
            ],
            dx: 1,
            dz: 0,
          },
        ],
      }),
    );
    // The riser tile: a hub along X and an arm east; the edge tile: a hub, an arm west and an arm on east.
    expect(renderer.triangleCount().water).toBe((2 + 3) * 2);
  });

  describe('the lines of a wide road', () => {
    const AVENUE = mainLinesOf(presetProfileForTier(RoadTier.Avenue));
    const vertexZ = (mains: MainTile[]): number[] => {
      const scene = new THREE.Scene();
      new PipeOverlayRenderer(scene, flat).rebuild(view({ mains }));
      const out = new Set<number>();
      scene.traverse((o) => {
        if (!(o instanceof THREE.Mesh) || !o.geometry.getAttribute('color')) return;
        const p = o.geometry.getAttribute('position');
        for (let i = 0; i < (p?.count ?? 0); i++) out.add(Math.round(p!.getZ(i) * 1000) / 1000);
      });
      return [...out].sort((a, b) => a - b);
    };

    it('draws a pair under each side of a wide road’s tile and none under its middle', () => {
      const zs = vertexZ([
        { x: 3, z: 3, lines: AVENUE },
        { x: 4, z: 3, lines: AVENUE },
      ]);
      const centre = 3.5 * TILE_METERS;
      const across = zs.map((z) => z - centre);
      for (const line of AVENUE) {
        expect(
          across.some((z) => Math.abs(z - (line.offset + PIPE_STRIP_WIDTH_M / 2)) < 1e-3),
        ).toBe(true);
      }
      expect(across.some((z) => Math.abs(z) < 3)).toBe(false);
    });

    it('steps the lines across the edge where a narrow street meets a wide road, and nowhere else', () => {
      const count = (mains: MainTile[]): { water: number; sewer: number } => {
        const r = new PipeOverlayRenderer(new THREE.Scene(), flat);
        r.rebuild(view({ mains }));
        const { mainWater, mainSewer } = r.triangleCount();
        return { water: mainWater, sewer: mainSewer };
      };
      const wide = { x: 3, z: 3, lines: AVENUE };
      const sameNeighbour = count([wide, { x: 4, z: 3, lines: AVENUE }]);
      const narrowNeighbour = count([wide, { x: 4, z: 3 }]);
      // Each side's hub and arm: two strips a line. The step: one strip a flow.
      expect(sameNeighbour.water).toBe(2 * (2 * 2 + 2 * 2));
      expect(narrowNeighbour.water).toBe(2 * (2 * 2) + 1 * (2 * 2) + 2);
      expect(narrowNeighbour.sewer).toBe(narrowNeighbour.water);
    });

    it('does not join the two halves of a corridor across the edge they share', () => {
      const low = mainLinesOf(presetProfileForTier(RoadTier.Avenue), 'left');
      const high = mainLinesOf(presetProfileForTier(RoadTier.Avenue), 'right');
      const nearEdge = (mains: MainTile[]): boolean => {
        const scene = new THREE.Scene();
        new PipeOverlayRenderer(scene, flat).rebuild(view({ mains }));
        let near = false;
        scene.traverse((o) => {
          if (!(o instanceof THREE.Mesh) || !o.geometry.getAttribute('color')) return;
          const p = o.geometry.getAttribute('position');
          for (let i = 0; i < (p?.count ?? 0); i++) {
            if (Math.abs(p!.getZ(i) - 4 * TILE_METERS) < 5) near = true;
          }
        });
        return near;
      };
      const joined: MainTile[] = [
        { x: 3, z: 3, lines: low },
        { x: 3, z: 4, lines: high },
      ];
      expect(nearEdge(joined)).toBe(true);
      expect(
        nearEdge([
          { ...joined[0]!, partner: { dx: 0, dz: 1 } },
          { ...joined[1]!, partner: { dx: 0, dz: -1 } },
        ]),
      ).toBe(false);
    });

    it('leaves a service lead from the nearer side’s pair', () => {
      const start = leadStrip(1, 0, 2, 6.225);
      expect(start[0]).toBeCloseTo(TILE_METERS / 2 + 6.225, 9);
      const low = leadStrip(-1, 0, 2, -6.225);
      expect(low[2]).toBeCloseTo(TILE_METERS / 2 - 6.225, 9);
    });
  });

  describe('the mains under a road off the grid', () => {
    const along = (flow: 'water' | 'sewer', z: number): MainRun => ({
      flow,
      pair: 0,
      points: [
        { x: 100, z },
        { x: 110, z: z + 5 },
        { x: 120, z: z + 5 },
      ],
    });
    /** The x, z of every vertex of the meshes holding mains. */
    const vertices = (view: PipeSystemView): Array<[number, number]> => {
      const scene = new THREE.Scene();
      new PipeOverlayRenderer(scene, flat).rebuild(view);
      const out: Array<[number, number]> = [];
      scene.traverse((o) => {
        // The risers' boxes carry no vertex colour; the strips and ribbons do.
        if (!(o instanceof THREE.Mesh) || !o.geometry.getAttribute('color')) return;
        const p = o.geometry.getAttribute('position');
        for (let i = 0; i < (p?.count ?? 0); i++) out.push([p!.getX(i), p!.getZ(i)]);
      });
      return out;
    };

    it('draws a ribbon along each line, a quad to a stretch, in the main meshes', () => {
      const renderer = new PipeOverlayRenderer(new THREE.Scene(), flat);
      renderer.rebuild(view({ freeMains: [along('water', 90), along('sewer', 92)] }));
      const counts = renderer.triangleCount();
      expect(counts.mainWater).toBe(2 * 2);
      expect(counts.mainSewer).toBe(2 * 2);
      expect(counts.water + counts.sewer).toBe(0);
    });

    it('keeps the ribbon to the road’s own course, a strip’s width across', () => {
      const run = along('water', 90);
      const v = vertices(view({ freeMains: [run] }));
      expect(v.length).toBe(12);
      for (const [x, z] of v) {
        const nearest = Math.min(
          ...run.points.map((p) => Math.hypot(p.x - x, p.z - z)),
          // The stretch between two points: sample it.
          ...Array.from({ length: 99 }, (_, i) => {
            const k = i < 50 ? 0 : 1;
            const t = (i % 50) / 49;
            const a = run.points[k]!;
            const b = run.points[k + 1]!;
            return Math.hypot(a.x + (b.x - a.x) * t - x, a.z + (b.z - a.z) * t - z);
          }),
        );
        expect(nearest).toBeLessThan(PIPE_STRIP_WIDTH_M / 2 + 0.3);
      }
    });

    it('colours each stretch by the tile under it: blue where water reaches, grey where it does not', () => {
      const renderer = new PipeOverlayRenderer(new THREE.Scene(), flat);
      // The run lies over tiles (5, 4) at its start and (5, 5) near its end.
      const run: MainRun = {
        flow: 'water',
        pair: 0,
        points: [
          { x: 100, z: 70 },
          { x: 108, z: 78 },
          { x: 112, z: 110 },
        ],
      };
      renderer.rebuild(view({ freeMains: [run], wet: [{ x: 5, z: 5 }] }));
      expect(renderer.waterColorAt(5, 5)![2]).toBeGreaterThan(renderer.waterColorAt(5, 5)![0]);
      const dry = renderer.waterColorAt(5, 3)!;
      expect(Math.abs(dry[0] - dry[2])).toBeLessThan(0.05);
    });

    it('runs a laid pipe’s arm on to the middle of a road off the grid beside it', () => {
      const farEast = (free: TilePoint[]): number =>
        Math.max(...vertices(view({ pipes: [{ x: 3, z: 3 }], freeTiles: free })).map(([x]) => x));
      expect(farEast([])).toBeLessThan(4 * TILE_METERS);
      expect(farEast([{ x: 4, z: 3 }])).toBeCloseTo(4.5 * TILE_METERS, 4);
    });

    it('leaves a service lead from the point of the main it is given, not the tile’s middle', () => {
      const lead: PipeLead = { x: 5, z: 5, dx: 1, dz: 0, from: { x: 104, z: 112 } };
      const xs = vertices(view({ leads: [lead] })).map(([x]) => x);
      expect(Math.min(...xs)).toBeCloseTo(104, 4);
      expect(Math.max(...xs)).toBeCloseTo(6 * TILE_METERS + LEAD_INTO_LOT_M, 4);
    });
  });

  it('stands a riser on every water building, and grows its pool by doubling', () => {
    const renderer = new PipeOverlayRenderer(new THREE.Scene(), flat);
    renderer.rebuild(view({ risers: [{ x: 1, z: 1 }] }));
    expect(renderer.riserCount()).toBe(1);
    renderer.rebuild(
      view({
        risers: [
          { x: 1, z: 1 },
          { x: 2, z: 2 },
          { x: 3, z: 3 },
        ],
      }),
    );
    expect(renderer.riserCount()).toBe(3);
  });

  it('is hidden until shown, and a rebuild never changes that', () => {
    const renderer = new PipeOverlayRenderer(new THREE.Scene(), flat);
    expect(renderer.isVisible()).toBe(false);
    renderer.rebuild(view({ pipes: [{ x: 1, z: 1 }] }));
    expect(renderer.isVisible()).toBe(false);
    renderer.setVisible(true);
    renderer.rebuild(view({ pipes: [{ x: 1, z: 1 }], risers: [{ x: 2, z: 2 }] }));
    expect(renderer.isVisible()).toBe(true);
  });

  it('stays solid underground: its meshes are tagged to keep', () => {
    const scene = new THREE.Scene();
    new PipeOverlayRenderer(scene, flat);
    const tagged = scene.children.filter((o) => o.userData['underground'] === 'keep');
    expect(tagged.length).toBe(scene.children.length);
    expect(tagged.length).toBeGreaterThan(0);
  });
});
