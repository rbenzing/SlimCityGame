import * as THREE from 'three';
import { describe, expect, it } from 'vitest';
import type { TilePoint } from '../shared/types';
import { RoadTier } from '../shared/types';
import { TILE_METERS } from '../shared/constants';
import {
  carriagewayHalfWidthOf,
  kerbWidthOf,
  presetProfileForTier,
  sectionBands,
} from '../shared/roadprofile';
import {
  GhostRenderer,
  arrowYaw,
  bandCentre,
  baseColorFor,
  buildBandPositions,
  buildDiscPositions,
  buildFramePositions,
  buildConformingRoadBandPositions,
  buildConformingEdgePositions,
  buildConformingTilePositions,
  computeFootprintEdges,
  deckHeightSampler,
  fillColorFor,
  frameColorFor,
  hexToRgb01,
  isPathCorner,
  stripeAxisIsX,
  VERTS_PER_GHOST_CELL,
  VERTS_PER_GHOST_EDGE,
  volumeBoxTransform,
  volumeColorFor,
} from './ghosts';
import type { GhostEdgeSegment } from './ghosts';
import { ZoneType } from '../shared/types';
import { zoneTintColor } from './zonegrid';

const flatHeightAt = (): number => 0;

function colorAt(mesh: THREE.Mesh | THREE.InstancedMesh): THREE.Color {
  return (mesh.material as THREE.MeshBasicMaterial).color;
}

/** Vertex count currently live on a merged (base/fill/border/inner) layer. */
function vertCount(mesh: THREE.Mesh): number {
  return mesh.geometry.getAttribute('position').count;
}

/** Axis-aligned bounds of a merged layer's geometry (world space, post-yOffset). */
function boundingBoxOf(mesh: THREE.Mesh): THREE.Box3 {
  mesh.geometry.computeBoundingBox();
  return mesh.geometry.boundingBox!;
}

/** Same, but directly over a raw position array (for testing the pure builder
 * functions without going through a renderer/scene at all). */
function boundsOfPositions(positions: Float32Array) {
  let minX = Infinity;
  let maxX = -Infinity;
  let minY = Infinity;
  let maxY = -Infinity;
  let minZ = Infinity;
  let maxZ = -Infinity;
  for (let i = 0; i < positions.length; i += 3) {
    const x = positions[i]!;
    const y = positions[i + 1]!;
    const z = positions[i + 2]!;
    if (x < minX) minX = x;
    if (x > maxX) maxX = x;
    if (y < minY) minY = y;
    if (y > maxY) maxY = y;
    if (z < minZ) minZ = z;
    if (z > maxZ) maxZ = z;
  }
  return { minX, maxX, minY, maxY, minZ, maxZ };
}

const straightLine = (n: number): TilePoint[] =>
  Array.from({ length: n }, (_, i) => ({ x: i, z: 0 }));

describe('hexToRgb01', () => {
  it('converts a hex triple into 0..1 channel ratios', () => {
    expect(hexToRgb01(0xffffff)).toEqual([1, 1, 1]);
    expect(hexToRgb01(0x000000)).toEqual([0, 0, 0]);
    expect(hexToRgb01(0x38b6e3)[0]).toBeCloseTo(0x38 / 255, 6);
    expect(hexToRgb01(0x38b6e3)[1]).toBeCloseTo(0xb6 / 255, 6);
    expect(hexToRgb01(0x38b6e3)[2]).toBeCloseTo(0xe3 / 255, 6);
  });
});

describe('baseColorFor', () => {
  it('is blue-dominant (accent) for road/plop/bulldoze when valid', () => {
    for (const kind of ['road', 'plop', 'bulldoze'] as const) {
      const [r, g, b] = baseColorFor(kind, true);
      expect(b).toBeGreaterThan(r);
      expect(g).toBeGreaterThan(r);
    }
  });

  it('is green-dominant (darker border shade) for zone when valid', () => {
    const [r, g, b] = baseColorFor('zone', true);
    expect(g).toBeGreaterThan(r);
    expect(g).toBeGreaterThan(b);
  });

  it('is red-dominant (invalid) for every kind when valid is false', () => {
    for (const kind of ['road', 'zone', 'plop', 'bulldoze'] as const) {
      const [r, g, b] = baseColorFor(kind, false);
      expect(r).toBeGreaterThan(g);
      expect(r).toBeGreaterThan(b);
    }
  });

  it('invalid overrides to the exact same color regardless of kind', () => {
    const road = baseColorFor('road', false);
    const zone = baseColorFor('zone', false);
    expect(zone).toEqual(road);
  });
});

describe('stripeAxisIsX', () => {
  it('is X for every tile of a pure horizontal run', () => {
    const path = [
      { x: 0, z: 5 },
      { x: 1, z: 5 },
      { x: 2, z: 5 },
    ];
    for (let i = 0; i < path.length; i++) expect(stripeAxisIsX(path, i)).toBe(true);
  });

  it('is Z for every tile of a pure vertical run', () => {
    const path = [
      { x: 5, z: 0 },
      { x: 5, z: 1 },
      { x: 5, z: 2 },
    ];
    for (let i = 0; i < path.length; i++) expect(stripeAxisIsX(path, i)).toBe(false);
  });

  it('defaults to X for a single-tile path', () => {
    expect(stripeAxisIsX([{ x: 3, z: 4 }], 0)).toBe(true);
  });

  it('does not throw for an out-of-range index', () => {
    expect(() => stripeAxisIsX([{ x: 0, z: 0 }], 5)).not.toThrow();
  });

  it('ignores the jump between a corridor’s two runs, which is not a neighbour', () => {
    // A corridor arrives as two parallel runs in ONE list. Where the first
    // ends and the second begins, the neighbouring entries are a whole row
    // apart — evidence of nothing. Counted as a neighbour, every carriageway
    // is read as running the other way and the band is laid across the road.
    const twoRuns = [
      { x: 0, z: 5 },
      { x: 1, z: 5 },
      { x: 0, z: 6 },
      { x: 1, z: 6 },
    ];
    for (let i = 0; i < twoRuns.length; i++) expect(stripeAxisIsX(twoRuns, i)).toBe(true);
    for (let i = 0; i < twoRuns.length; i++) expect(isPathCorner(twoRuns, i)).toBe(false);
  });
});

describe('GhostRenderer construction', () => {
  it('adds exactly 7 layers to the scene (4 merged Mesh + stripe + volume box + flow arrows), all empty/hidden', () => {
    const scene = new THREE.Scene();
    const renderer = new GhostRenderer(scene, flatHeightAt);
    expect(scene.children.length).toBe(7);
    const { base, fill, stripe, border, inner } = renderer.layers();
    expect(vertCount(base)).toBe(0);
    expect(vertCount(fill)).toBe(0);
    expect(stripe.count).toBe(0);
    expect(vertCount(border)).toBe(0);
    expect(vertCount(inner)).toBe(0);
    expect(renderer.volumeBox().visible).toBe(false);
  });

  it('draws no layer while it has nothing to show: an empty mesh is hidden, not drawn with no vertices', () => {
    const renderer = new GhostRenderer(new THREE.Scene(), flatHeightAt);
    const meshes = (): THREE.Mesh[] => {
      const { base, fill, border, inner } = renderer.layers();
      return [base, fill, border, inner];
    };
    expect(meshes().map((m) => m.visible)).toEqual([false, false, false, false]);

    renderer.setPreview([{ x: 3, z: 3 }], true, 'road');
    const { base, fill } = renderer.layers();
    expect(base.visible).toBe(true);
    expect(fill.visible).toBe(false); // a road preview leaves the zone fill empty

    renderer.clear();
    expect(meshes().map((m) => m.visible)).toEqual([false, false, false, false]);
  });
});

describe('GhostRenderer.setPreview — road kind', () => {
  it('populates the base + stripe layers, leaves fill empty', () => {
    const scene = new THREE.Scene();
    const renderer = new GhostRenderer(scene, flatHeightAt);
    renderer.setPreview(straightLine(4), true, 'road');

    const { base, fill, stripe } = renderer.layers();
    expect(vertCount(base)).toBe(4 * VERTS_PER_GHOST_CELL);
    expect(vertCount(fill)).toBe(0);
    expect(stripe.count).toBe(2); // every other tile: indices 0, 2

    const baseColor = colorAt(base);
    expect(baseColor.b).toBeGreaterThan(baseColor.r);
    const stripeColor = colorAt(stripe);
    expect(stripeColor.r).toBeCloseTo(1, 6);
    expect(stripeColor.g).toBeCloseTo(1, 6);
    expect(stripeColor.b).toBeCloseTo(1, 6);
  });

  it('positions the base quad at the tile center, offset above the ground height', () => {
    const heightAt = (): number => 12.5;
    const scene = new THREE.Scene();
    const renderer = new GhostRenderer(scene, heightAt);
    renderer.setPreview([{ x: 2, z: 3 }], true, 'road');

    const box = boundingBoxOf(renderer.layers().base);
    const center = box.getCenter(new THREE.Vector3());
    expect(center.x).toBeCloseTo((2 + 0.5) * TILE_METERS, 5);
    expect(center.z).toBeCloseTo((3 + 0.5) * TILE_METERS, 5);
    expect(box.min.y).toBeGreaterThan(12.5); // ground height + a small y-offset
    expect(box.max.x - box.min.x).toBeCloseTo(TILE_METERS, 5);
    expect(box.max.z - box.min.z).toBeCloseTo(TILE_METERS, 5);
  });

  it('turns off the stripe when a road preview goes invalid', () => {
    const scene = new THREE.Scene();
    const renderer = new GhostRenderer(scene, flatHeightAt);
    renderer.setPreview(straightLine(4), false, 'road');
    const { base, fill, stripe } = renderer.layers();
    expect(vertCount(base)).toBe(4 * VERTS_PER_GHOST_CELL);
    expect(vertCount(fill)).toBe(0);
    expect(stripe.count).toBe(0);
    const baseColor = colorAt(base);
    expect(baseColor.r).toBeGreaterThan(baseColor.b); // invalid orange-red
  });
});

describe('a road ghost is drawn at the road’s real width', () => {
  const widthAcross = (renderer: GhostRenderer, alongZ = false): number => {
    const box = boundingBoxOf(renderer.layers().base);
    return alongZ ? box.max.z - box.min.z : box.max.x - box.min.x;
  };

  it('draws a narrow street narrower than its tile, not filling it', () => {
    // A two-lane street is 11.25 m on a 20 m tile. Filling the tile tells the
    // player the road is 20 m across, which is the one thing the ghost is
    // there to answer.
    const scene = new THREE.Scene();
    const renderer = new GhostRenderer(scene, flatHeightAt);
    renderer.setPreview(straightLine(4), true, 'road', { roadWidthMeters: 11.25 });
    // The run goes along X, so the width is measured across Z.
    expect(widthAcross(renderer, true)).toBeCloseTo(11.25, 5);
    // ...and it still runs the full length of every tile it covers.
    expect(widthAcross(renderer)).toBeCloseTo(4 * TILE_METERS, 5);
  });

  it('lets a section too wide to lay overhang its tile, which is why it is refused', () => {
    // No road the game will lay overruns a tile — a section too wide becomes a
    // corridor whose carriageways each fit one. But a composition too wide for
    // either is previewed before it is refused, and the overhang is the
    // clearest statement of what is wrong with it.
    const scene = new THREE.Scene();
    const renderer = new GhostRenderer(scene, flatHeightAt);
    renderer.setPreview([{ x: 2, z: 3 }], true, 'road', { roadWidthMeters: 26 });
    expect(widthAcross(renderer, true)).toBeCloseTo(26, 5);
    expect(widthAcross(renderer, true)).toBeGreaterThan(TILE_METERS);
  });

  it('covers both legs of a turn, without stacking two quads over the corner', () => {
    // An L-path's corner tile carries road on both axes. Drawing one band
    // leaves a notch; drawing two whole bands doubles the translucent quad
    // over the overlap and the corner reads darker than the rest of the run.
    const scene = new THREE.Scene();
    const renderer = new GhostRenderer(scene, flatHeightAt);
    const lPath: TilePoint[] = [
      { x: 0, z: 0 },
      { x: 1, z: 0 },
      { x: 1, z: 1 },
    ];
    renderer.setPreview(lPath, true, 'road', { roadWidthMeters: 10 });
    const box = boundingBoxOf(renderer.layers().base);
    // The band reaches the far end of both legs.
    expect(box.max.x).toBeCloseTo(2 * TILE_METERS, 5);
    expect(box.max.z).toBeCloseTo(2 * TILE_METERS, 5);
    // The corner is covered by its own band plus two trims, never a second
    // full band: 2 straight tiles + 1 corner (1 band + 2 trims) = 5 rects.
    expect(vertCount(renderer.layers().base)).toBe(5 * VERTS_PER_GHOST_CELL);
  });

  it('falls back to the tile when no width is given, as every other kind does', () => {
    const scene = new THREE.Scene();
    const renderer = new GhostRenderer(scene, flatHeightAt);
    renderer.setPreview([{ x: 2, z: 3 }], true, 'road');
    expect(widthAcross(renderer, true)).toBeCloseTo(TILE_METERS, 5);
  });

  it('ignores a width on a kind that is not a road', () => {
    const scene = new THREE.Scene();
    const renderer = new GhostRenderer(scene, flatHeightAt);
    renderer.setPreview([{ x: 2, z: 3 }], true, 'zone', { roadWidthMeters: 6 });
    expect(widthAcross(renderer, true)).toBeCloseTo(TILE_METERS, 5);
  });
});

describe('a road ghost shows the parts of the road it previews', () => {
  const bandsOf = (tier: RoadTier, tiles: TilePoint[]) =>
    tiles.map(() => sectionBands(presetProfileForTier(tier)));
  const acrossZ = (mesh: THREE.Mesh): { min: number; max: number } => {
    const box = boundingBoxOf(mesh);
    return { min: box.min.z, max: box.max.z };
  };

  it.each(Object.entries(RoadTier).filter(([, tier]) => tier !== RoadTier.None))(
    'a %s ghost reaches the outer edges the built road does',
    (_name, tier) => {
      const profile = presetProfileForTier(tier);
      const builtHalf = carriagewayHalfWidthOf(profile) + kerbWidthOf(profile);
      const tiles = straightLine(3).map((t) => ({ x: t.x + 2, z: 5 }));
      const renderer = new GhostRenderer(new THREE.Scene(), flatHeightAt);
      renderer.setPreview(tiles, true, 'road', { roadBands: bandsOf(tier, tiles) });
      const centreZ = 5.5 * TILE_METERS;
      const layers = renderer.layers();
      const lo = Math.min(acrossZ(layers.base).min, acrossZ(layers.fill).min);
      const hi = Math.max(acrossZ(layers.base).max, acrossZ(layers.fill).max);
      expect(hi - centreZ).toBeCloseTo(builtHalf, 5);
      expect(centreZ - lo).toBeCloseTo(builtHalf, 5);
    },
  );

  it('leaves the median of an avenue as a gap in the carriageway, filled by a paler band', () => {
    const profile = presetProfileForTier(RoadTier.Avenue);
    const median = sectionBands(profile).find((b) => b.kind === 'reserve')!;
    expect(median).toBeDefined();
    const tiles = straightLine(2);
    const renderer = new GhostRenderer(new THREE.Scene(), flatHeightAt);
    renderer.setPreview(tiles, true, 'road', { roadBands: bandsOf(RoadTier.Avenue, tiles) });
    const centreZ = 0.5 * TILE_METERS;
    const zs = (mesh: THREE.Mesh): number[] => {
      const p = mesh.geometry.getAttribute('position');
      return Array.from({ length: p.count }, (_, i) => p.getZ(i));
    };
    // No carriageway vertex lies inside the median, and the fill layer holds exactly its edges.
    for (const z of zs(renderer.layers().base))
      expect(z - centreZ <= median.from + 1e-6 || z - centreZ >= median.to - 1e-6).toBe(true);
    const fill = zs(renderer.layers().fill).map((z) => z - centreZ);
    expect(fill.some((z) => Math.abs(z - median.from) < 1e-6)).toBe(true);
    expect(fill.some((z) => Math.abs(z - median.to) < 1e-6)).toBe(true);
  });

  it('draws footways in the fill layer, so a street is a carriageway with a paler edge each side', () => {
    const tiles = straightLine(2);
    const renderer = new GhostRenderer(new THREE.Scene(), flatHeightAt);
    renderer.setPreview(tiles, true, 'road', { roadBands: bandsOf(RoadTier.TwoLane, tiles) });
    const half = carriagewayHalfWidthOf(presetProfileForTier(RoadTier.TwoLane));
    const base = boundingBoxOf(renderer.layers().base);
    expect(base.max.z - 0.5 * TILE_METERS).toBeCloseTo(half, 5);
    expect(vertCount(renderer.layers().fill)).toBe(2 * 2 * VERTS_PER_GHOST_CELL);
  });

  it('tints the bands red when refused', () => {
    const tiles = straightLine(2);
    const renderer = new GhostRenderer(new THREE.Scene(), flatHeightAt);
    renderer.setPreview(tiles, false, 'road', { roadBands: bandsOf(RoadTier.Avenue, tiles) });
    expect(colorAt(renderer.layers().fill).r).toBeGreaterThan(colorAt(renderer.layers().fill).b);
    expect(colorAt(renderer.layers().base).r).toBeGreaterThan(colorAt(renderer.layers().base).b);
  });

  it('keeps the tile count of draw calls: bands are merged into the base and fill meshes', () => {
    const scene = new THREE.Scene();
    const renderer = new GhostRenderer(scene, flatHeightAt);
    const before = scene.children.length;
    const tiles = straightLine(30);
    renderer.setPreview(tiles, true, 'road', { roadBands: bandsOf(RoadTier.Avenue, tiles) });
    expect(scene.children.length).toBe(before);
  });

  it('covers a turn with one solid quad set, never stacked bands', () => {
    const lPath: TilePoint[] = [
      { x: 0, z: 0 },
      { x: 1, z: 0 },
      { x: 1, z: 1 },
    ];
    const renderer = new GhostRenderer(new THREE.Scene(), flatHeightAt);
    renderer.setPreview(lPath, true, 'road', { roadBands: bandsOf(RoadTier.Avenue, lPath) });
    const box = boundingBoxOf(renderer.layers().base);
    expect(box.max.x).toBeCloseTo(2 * TILE_METERS, 5);
    expect(box.max.z).toBeCloseTo(2 * TILE_METERS, 5);
    expect(vertCount(renderer.layers().fill)).toBeGreaterThan(0);
  });

  it('leaves the fill layer empty for a road drawn by width alone', () => {
    const renderer = new GhostRenderer(new THREE.Scene(), flatHeightAt);
    renderer.setPreview(straightLine(2), true, 'road', { roadWidthMeters: 11.25 });
    expect(vertCount(renderer.layers().fill)).toBe(0);
  });
});

describe('isPathCorner', () => {
  it('is true only where the path changes axis', () => {
    const lPath: TilePoint[] = [
      { x: 0, z: 0 },
      { x: 1, z: 0 },
      { x: 1, z: 1 },
    ];
    expect(isPathCorner(lPath, 0)).toBe(false); // no tile before it
    expect(isPathCorner(lPath, 1)).toBe(true);
    expect(isPathCorner(lPath, 2)).toBe(false); // no tile after it
    expect(straightLine(4).every((_, i) => !isPathCorner(straightLine(4), i))).toBe(true);
  });
});

describe('zone ghost color matches the painted zone (RCI), not a generic green', () => {
  it('commercial ghost is the commercial blue tint, not green', () => {
    const com = zoneTintColor(ZoneType.ComLow)!;
    // Fill takes the zone tint verbatim; base is a darkened version of it.
    expect(fillColorFor(ZoneType.ComLow)).toEqual(com);
    const base = baseColorFor('zone', true, ZoneType.ComLow);
    expect(base[2]).toBeGreaterThan(base[1]); // blue-dominant (commercial), not green-dominant
    // and it is a scaled-down commercial tint (same hue family)
    expect(base[2] / base[0]).toBeCloseTo(com[2] / com[0], 5);
  });

  it('each RCI zone yields a distinct ghost tint', () => {
    const res = fillColorFor(ZoneType.ResLow);
    const com = fillColorFor(ZoneType.ComLow);
    const ind = fillColorFor(ZoneType.Industrial);
    expect(res).not.toEqual(com);
    expect(com).not.toEqual(ind);
    expect(res[1]).toBeGreaterThan(res[2]); // residential green-dominant
    expect(ind[0]).toBeGreaterThan(ind[2]); // industrial warm (orange), red > blue
  });

  it('an unspecified zone falls back to the generic zone green (dezone / no zone)', () => {
    expect(fillColorFor(undefined)).toEqual(fillColorFor(ZoneType.None));
    expect(baseColorFor('zone', true, ZoneType.None)).toEqual(baseColorFor('zone', true));
  });
});

describe('GhostRenderer.setPreview — zone kind', () => {
  it('populates the base (border) + fill layers, leaves stripe empty', () => {
    const scene = new THREE.Scene();
    const renderer = new GhostRenderer(scene, flatHeightAt);
    const tiles: TilePoint[] = [
      { x: 0, z: 0 },
      { x: 1, z: 0 },
      { x: 0, z: 1 },
    ];
    renderer.setPreview(tiles, true, 'zone');

    const { base, fill, stripe } = renderer.layers();
    expect(vertCount(base)).toBe(3 * VERTS_PER_GHOST_CELL);
    expect(vertCount(fill)).toBe(3 * VERTS_PER_GHOST_CELL);
    expect(stripe.count).toBe(0);
  });

  it('the fill quad is smaller than and brighter than the base border quad', () => {
    const scene = new THREE.Scene();
    const renderer = new GhostRenderer(scene, flatHeightAt);
    renderer.setPreview([{ x: 0, z: 0 }], true, 'zone');

    const { base, fill } = renderer.layers();
    const baseColor = colorAt(base);
    const fillColor = colorAt(fill);
    expect(fillColor.r).toBeGreaterThan(baseColor.r);
    expect(fillColor.g).toBeGreaterThan(baseColor.g);
    expect(fillColor.b).toBeGreaterThan(baseColor.b);

    const baseBox = boundingBoxOf(base);
    const fillBox = boundingBoxOf(fill);
    expect(fillBox.max.x - fillBox.min.x).toBeLessThan(baseBox.max.x - baseBox.min.x);
    expect(fillBox.max.z - fillBox.min.z).toBeLessThan(baseBox.max.z - baseBox.min.z);
  });

  it('turns off the fill layer entirely when the zone preview is invalid', () => {
    const scene = new THREE.Scene();
    const renderer = new GhostRenderer(scene, flatHeightAt);
    renderer.setPreview([{ x: 0, z: 0 }], false, 'zone');
    const { base, fill, stripe } = renderer.layers();
    expect(vertCount(base)).toBe(1 * VERTS_PER_GHOST_CELL);
    expect(vertCount(fill)).toBe(0);
    expect(stripe.count).toBe(0);
  });
});

describe('GhostRenderer.setPreview — plop/bulldoze kinds', () => {
  it('plop: only the base (accent) layer is populated', () => {
    const scene = new THREE.Scene();
    const renderer = new GhostRenderer(scene, flatHeightAt);
    renderer.setPreview(
      [
        { x: 0, z: 0 },
        { x: 1, z: 0 },
      ],
      true,
      'plop',
    );
    const { base, fill, stripe } = renderer.layers();
    expect(vertCount(base)).toBe(2 * VERTS_PER_GHOST_CELL);
    expect(vertCount(fill)).toBe(0);
    expect(stripe.count).toBe(0);
  });

  it('bulldoze: only the base (accent) layer is populated', () => {
    const scene = new THREE.Scene();
    const renderer = new GhostRenderer(scene, flatHeightAt);
    renderer.setPreview([{ x: 0, z: 0 }], true, 'bulldoze');
    const { base, fill, stripe } = renderer.layers();
    expect(vertCount(base)).toBe(1 * VERTS_PER_GHOST_CELL);
    expect(vertCount(fill)).toBe(0);
    expect(stripe.count).toBe(0);
  });
});

describe('GhostRenderer.clear / empty preview', () => {
  it('clear() empties every layer', () => {
    const scene = new THREE.Scene();
    const renderer = new GhostRenderer(scene, flatHeightAt);
    renderer.setPreview(straightLine(4), true, 'road');
    renderer.clear();
    const { base, fill, stripe } = renderer.layers();
    expect(vertCount(base)).toBe(0);
    expect(vertCount(fill)).toBe(0);
    expect(stripe.count).toBe(0);
  });

  it('setPreview([]) behaves the same as clear()', () => {
    const scene = new THREE.Scene();
    const renderer = new GhostRenderer(scene, flatHeightAt);
    renderer.setPreview(straightLine(4), true, 'road');
    renderer.setPreview([], true, 'road');
    const { base, fill, stripe } = renderer.layers();
    expect(vertCount(base)).toBe(0);
    expect(vertCount(fill)).toBe(0);
    expect(stripe.count).toBe(0);
  });
});

describe('GhostRenderer — switching kind between calls', () => {
  it("turns off the previous kind's exclusive layer (zone fill -> road stripe)", () => {
    const scene = new THREE.Scene();
    const renderer = new GhostRenderer(scene, flatHeightAt);
    const tiles = straightLine(4);

    renderer.setPreview(tiles, true, 'zone');
    expect(vertCount(renderer.layers().fill)).toBe(4 * VERTS_PER_GHOST_CELL);
    expect(renderer.layers().stripe.count).toBe(0);

    renderer.setPreview(tiles, true, 'road');
    expect(vertCount(renderer.layers().fill)).toBe(0);
    expect(renderer.layers().stripe.count).toBe(2);
  });
});

// base/fill/border/inner are merged, exactly-sized-on-every-call geometry with
// no instance "capacity" to grow, so only the stripe layer (still instanced)
// has a capacity growth story to test.
describe('GhostRenderer — stripe instanced-capacity growth beyond the initial 64', () => {
  it('grows stripe capacity to fit a 150-tile preview and keeps exactly 6 scene children', () => {
    const scene = new THREE.Scene();
    const renderer = new GhostRenderer(scene, flatHeightAt);
    const tiles = straightLine(150);
    renderer.setPreview(tiles, true, 'road');

    expect(scene.children.length).toBe(7); // a grown stripe mesh replaces, never accumulates
    const { base, stripe } = renderer.layers();
    expect(vertCount(base)).toBe(150 * VERTS_PER_GHOST_CELL);
    expect(stripe.count).toBe(75); // ceil(150 / 2)

    // Spot-check the merged base geometry reaches the expected far extent.
    const box = boundingBoxOf(base);
    expect(box.max.x).toBeCloseTo(150 * TILE_METERS, 5);
  });

  it('a second, smaller preview after growth still works correctly (merged layers rebuild exact-sized; stripe capacity never shrinks back)', () => {
    const scene = new THREE.Scene();
    const renderer = new GhostRenderer(scene, flatHeightAt);
    renderer.setPreview(straightLine(150), true, 'road');
    renderer.setPreview(straightLine(3), true, 'road');

    expect(scene.children.length).toBe(7);
    const { base, stripe } = renderer.layers();
    expect(vertCount(base)).toBe(3 * VERTS_PER_GHOST_CELL);
    expect(stripe.count).toBe(2); // indices 0, 2
  });
});

// ---------------------------------------------------------------------------
// Placement footprint feedback: border frame, inner grid, volume ghost
// ---------------------------------------------------------------------------

/** Sorts a segment list into a stable, comparable order regardless of input tile order. */
function sortEdges(edges: readonly GhostEdgeSegment[]): GhostEdgeSegment[] {
  return [...edges].sort(
    (a, b) => a.cx - b.cx || a.cz - b.cz || Number(a.alongX) - Number(b.alongX),
  );
}

describe('flow arrows on a directional road preview', () => {
  const path = (n: number): TilePoint[] => Array.from({ length: n }, (_, i) => ({ x: i, z: 0 }));

  it('draws none unless the preview asks for them', () => {
    const scene = new THREE.Scene();
    const renderer = new GhostRenderer(scene, flatHeightAt);
    renderer.setPreview(path(8), true, 'road');
    expect(renderer.layers().arrows.count).toBe(0);
  });

  it('draws them along the path when the tier has a direction', () => {
    const scene = new THREE.Scene();
    const renderer = new GhostRenderer(scene, flatHeightAt);
    renderer.setPreview(path(8), true, 'road', { flowArrows: true });
    expect(renderer.layers().arrows.count).toBeGreaterThan(0);
  });

  it('drops them again as soon as the preview clears — placement is over', () => {
    const scene = new THREE.Scene();
    const renderer = new GhostRenderer(scene, flatHeightAt);
    renderer.setPreview(path(8), true, 'road', { flowArrows: true });
    renderer.setPreview([], true, 'road', { flowArrows: true });
    expect(renderer.layers().arrows.count).toBe(0);
  });

  it('drops them on an invalid preview, which is never going to be placed', () => {
    const scene = new THREE.Scene();
    const renderer = new GhostRenderer(scene, flatHeightAt);
    renderer.setPreview(path(8), false, 'road', { flowArrows: true });
    expect(renderer.layers().arrows.count).toBe(0);
  });

  it('grows its instance capacity for a drag longer than the initial 64', () => {
    const scene = new THREE.Scene();
    const renderer = new GhostRenderer(scene, flatHeightAt);
    renderer.setPreview(path(400), true, 'road', { flowArrows: true });
    expect(renderer.layers().arrows.count).toBe(200); // every other tile
  });
});

describe('arrowYaw', () => {
  it('points along the drag, not against it', () => {
    const east: TilePoint[] = [
      { x: 0, z: 0 },
      { x: 1, z: 0 },
    ];
    const west: TilePoint[] = [
      { x: 1, z: 0 },
      { x: 0, z: 0 },
    ];
    // A rotation of θ about Y sends local +X to (cos θ, 0, −sin θ).
    expect(Math.cos(arrowYaw(east, 0))).toBeCloseTo(1, 6);
    expect(Math.cos(arrowYaw(west, 0))).toBeCloseTo(-1, 6);
  });

  it('turns with an L-path rather than holding the first heading', () => {
    const bend: TilePoint[] = [
      { x: 0, z: 0 },
      { x: 1, z: 0 },
      { x: 1, z: 1 },
    ];
    expect(Math.cos(arrowYaw(bend, 0))).toBeCloseTo(1, 6); // east
    expect(-Math.sin(arrowYaw(bend, 1))).toBeCloseTo(1, 6); // then south
  });

  it('carries the last heading through the final tile', () => {
    const run: TilePoint[] = [
      { x: 0, z: 0 },
      { x: 1, z: 0 },
      { x: 2, z: 0 },
    ];
    expect(arrowYaw(run, 2)).toBeCloseTo(arrowYaw(run, 1), 6);
  });

  it('is stable for a single-tile preview with no direction at all', () => {
    expect(arrowYaw([{ x: 3, z: 3 }], 0)).toBe(0);
  });

  it('points the end of a corridor’s first run along it, not at the start of the second', () => {
    // Two runs east in one list: row 0, then row 1.
    const corridor: TilePoint[] = [
      ...straightLine(3),
      ...straightLine(3).map((t) => ({ ...t, z: 1 })),
    ];
    expect(Math.cos(arrowYaw(corridor, 2))).toBeCloseTo(1, 6);
  });
});

describe('a corridor ghosted as one road', () => {
  // A motorway east along rows 0 and 1, each half pushed 3 m toward the other.
  const near = straightLine(3);
  const far = near.map((t) => ({ ...t, z: 1 }));
  const tiles = [...near, ...far];
  const shifts = [...near.map(() => 3), ...far.map(() => -3)];

  it('moves each tile’s band across its run, and never along it', () => {
    expect(bandCentre(tiles, 0, shifts)).toEqual({ x: TILE_METERS / 2, z: TILE_METERS / 2 + 3 });
    expect(bandCentre(tiles, 3, shifts)).toEqual({
      x: TILE_METERS / 2,
      z: (3 * TILE_METERS) / 2 - 3,
    });
    expect(bandCentre(tiles, 0)).toEqual({ x: TILE_METERS / 2, z: TILE_METERS / 2 });
  });

  it('meets the two bands on the edge they share, with no gap between', () => {
    const band = (run: TilePoint[], shift: number) =>
      boundsOfPositions(
        buildConformingRoadBandPositions(
          run,
          flatHeightAt,
          14,
          0,
          run.map(() => shift),
        ),
      );
    expect(band(near, 3).maxZ).toBeCloseTo(TILE_METERS, 5);
    expect(band(far, -3).minZ).toBeCloseTo(TILE_METERS, 5);
  });

  it('draws the two halves as one unbroken band across the edge they share', () => {
    const scene = new THREE.Scene();
    const renderer = new GhostRenderer(scene, flatHeightAt);
    // 14 m halves: 3 m in from each tile centre puts their inner edges on z = 20.
    renderer.setPreview(tiles, true, 'road', {
      roadWidthMeters: 14,
      roadBandShifts: shifts,
      flowArrows: true,
    });
    const box = boundingBoxOf(renderer.layers().base);
    expect(box.min.z).toBeCloseTo(TILE_METERS / 2 + 3 - 7, 5);
    expect(box.max.z).toBeCloseTo((3 * TILE_METERS) / 2 - 3 + 7, 5);
    // The first arrow stands in its band, off the tile centre.
    const m = new THREE.Matrix4();
    renderer.layers().arrows.getMatrixAt(0, m);
    expect(new THREE.Vector3().setFromMatrixPosition(m).z).toBeCloseTo(TILE_METERS / 2 + 3, 5);
  });
});

describe('computeFootprintEdges', () => {
  it('a single tile produces its 4 edges as outer, none inner', () => {
    const { outer, inner } = computeFootprintEdges([{ x: 0, z: 0 }]);
    expect(inner).toEqual([]);
    expect(outer).toHaveLength(4);
    expect(sortEdges(outer)).toEqual(
      sortEdges([
        { cx: TILE_METERS / 2, cz: 0, alongX: true }, // north
        { cx: TILE_METERS / 2, cz: TILE_METERS, alongX: true }, // south
        { cx: 0, cz: TILE_METERS / 2, alongX: false }, // west
        { cx: TILE_METERS, cz: TILE_METERS / 2, alongX: false }, // east
      ]),
    );
  });

  it('a single tile away from the origin offsets every edge by its tile position', () => {
    const { outer } = computeFootprintEdges([{ x: 3, z: 4 }]);
    expect(sortEdges(outer)).toEqual(
      sortEdges([
        { cx: 3.5 * TILE_METERS, cz: 4 * TILE_METERS, alongX: true },
        { cx: 3.5 * TILE_METERS, cz: 5 * TILE_METERS, alongX: true },
        { cx: 3 * TILE_METERS, cz: 4.5 * TILE_METERS, alongX: false },
        { cx: 4 * TILE_METERS, cz: 4.5 * TILE_METERS, alongX: false },
      ]),
    );
  });

  it('a solid 2x2 block reads as one bordered square with a 4-segment inner cross', () => {
    const tiles: TilePoint[] = [
      { x: 0, z: 0 },
      { x: 1, z: 0 },
      { x: 0, z: 1 },
      { x: 1, z: 1 },
    ];
    const { outer, inner } = computeFootprintEdges(tiles);
    expect(outer).toHaveLength(8); // perimeter: 2 segments/side x 4 sides
    expect(inner).toHaveLength(4); // the internal cross: 2 + 2
  });

  it('a 1-wide N-tile ribbon (road drag) has 2 end caps + 2N side segments outer, N-1 inner dividers', () => {
    const tiles = straightLine(4);
    const { outer, inner } = computeFootprintEdges(tiles);
    expect(outer).toHaveLength(2 * 4 + 2); // 10
    expect(inner).toHaveLength(3);
  });

  it('an L-shaped path reads as one connected outline (no double-counted corner edge)', () => {
    const tiles: TilePoint[] = [
      { x: 0, z: 0 },
      { x: 1, z: 0 },
      { x: 1, z: 1 },
    ];
    const { outer, inner } = computeFootprintEdges(tiles);
    expect(outer).toHaveLength(8);
    expect(inner).toHaveLength(2);
  });

  it('a scattered (non-adjacent) tile set outlines every tile independently', () => {
    const tiles: TilePoint[] = [
      { x: 0, z: 0 },
      { x: 10, z: 10 },
    ];
    const { outer, inner } = computeFootprintEdges(tiles);
    expect(outer).toHaveLength(8); // 4 each, nothing shared
    expect(inner).toHaveLength(0);
  });

  it('a ring shape (terraform brush) borders BOTH its outer edge and its inner hole', () => {
    // 3x3 minus the center tile (1,1) — an annulus.
    const tiles: TilePoint[] = [];
    for (let z = 0; z <= 2; z++) {
      for (let x = 0; x <= 2; x++) {
        if (x === 1 && z === 1) continue;
        tiles.push({ x, z });
      }
    }
    const { outer, inner } = computeFootprintEdges(tiles);
    expect(outer).toHaveLength(16);
    expect(inner).toHaveLength(8);

    // The hole's own edges must be bordered too (e.g. tile (1,0)'s south edge,
    // which faces straight into the empty center tile).
    expect(outer).toContainEqual({
      cx: 1.5 * TILE_METERS,
      cz: TILE_METERS,
      alongX: true,
    });
  });

  it('invariant: every tile edge is either outer (counted once) or inner (counted once, shared by 2 tiles)', () => {
    const shapes: TilePoint[][] = [
      [{ x: 0, z: 0 }],
      [
        { x: 0, z: 0 },
        { x: 1, z: 0 },
        { x: 0, z: 1 },
        { x: 1, z: 1 },
      ],
      straightLine(6),
      [
        { x: 0, z: 0 },
        { x: 1, z: 0 },
        { x: 1, z: 1 },
      ],
      [
        { x: 0, z: 0 },
        { x: 5, z: 9 },
        { x: -3, z: 2 },
      ],
    ];
    for (const tiles of shapes) {
      const { outer, inner } = computeFootprintEdges(tiles);
      expect(outer.length + 2 * inner.length).toBe(tiles.length * 4);
    }
  });

  it('result is independent of input tile array order', () => {
    const tiles: TilePoint[] = [
      { x: 0, z: 0 },
      { x: 1, z: 0 },
      { x: 0, z: 1 },
      { x: 1, z: 1 },
    ];
    const shuffled = [tiles[2]!, tiles[0]!, tiles[3]!, tiles[1]!];
    const a = computeFootprintEdges(tiles);
    const b = computeFootprintEdges(shuffled);
    expect(sortEdges(a.outer)).toEqual(sortEdges(b.outer));
    expect(sortEdges(a.inner)).toEqual(sortEdges(b.inner));
  });
});

describe('frameColorFor', () => {
  it('is white when valid', () => {
    expect(frameColorFor(true)).toEqual([1, 1, 1]);
  });

  it('is the same §8 danger red as baseColorFor when invalid', () => {
    expect(frameColorFor(false)).toEqual(baseColorFor('road', false));
  });
});

describe('volumeColorFor', () => {
  it('is blue-dominant (accent) when valid', () => {
    const [r, g, b] = volumeColorFor(true);
    expect(b).toBeGreaterThan(r);
    expect(g).toBeGreaterThan(r);
  });

  it('is the same §8 danger red as baseColorFor when invalid', () => {
    expect(volumeColorFor(false)).toEqual(baseColorFor('plop', false));
  });
});

describe('volumeBoxTransform', () => {
  it('centers a 1x1 footprint at the origin tile and scales to TILE_METERS x heightMeters', () => {
    const t = volumeBoxTransform({ w: 1, d: 1, heightMeters: 10, originTile: { x: 0, z: 0 } });
    expect(t.centerX).toBeCloseTo(TILE_METERS / 2, 6);
    expect(t.centerZ).toBeCloseTo(TILE_METERS / 2, 6);
    expect(t.scaleX).toBeCloseTo(TILE_METERS, 6);
    expect(t.scaleY).toBeCloseTo(10, 6);
    expect(t.scaleZ).toBeCloseTo(TILE_METERS, 6);
  });

  it('centers a larger, offset footprint correctly', () => {
    const t = volumeBoxTransform({ w: 4, d: 4, heightMeters: 40, originTile: { x: 10, z: 20 } });
    expect(t.centerX).toBeCloseTo((10 + 2) * TILE_METERS, 6);
    expect(t.centerZ).toBeCloseTo((20 + 2) * TILE_METERS, 6);
    expect(t.scaleX).toBeCloseTo(4 * TILE_METERS, 6);
    expect(t.scaleZ).toBeCloseTo(4 * TILE_METERS, 6);
  });

  it('handles a non-square footprint (w != d)', () => {
    const t = volumeBoxTransform({ w: 3, d: 2, heightMeters: 12, originTile: { x: 5, z: 7 } });
    expect(t.centerX).toBeCloseTo((5 + 1.5) * TILE_METERS, 6);
    expect(t.centerZ).toBeCloseTo((7 + 1) * TILE_METERS, 6);
    expect(t.scaleX).toBeCloseTo(3 * TILE_METERS, 6);
    expect(t.scaleZ).toBeCloseTo(2 * TILE_METERS, 6);
  });

  it('clamps negative w/d/heightMeters to zero, never producing an inverted box', () => {
    const t = volumeBoxTransform({ w: -1, d: -2, heightMeters: -5, originTile: { x: 0, z: 0 } });
    expect(t.scaleX).toBe(0);
    expect(t.scaleZ).toBe(0);
    expect(t.scaleY).toBe(0);
  });
});

describe('GhostRenderer — §6.16 border + inner grid', () => {
  it('a single-tile preview (any kind) gets a 4-segment border and no inner grid', () => {
    const scene = new THREE.Scene();
    const renderer = new GhostRenderer(scene, flatHeightAt);
    renderer.setPreview([{ x: 0, z: 0 }], true, 'bulldoze');
    const { border, inner } = renderer.layers();
    expect(vertCount(border)).toBe(4 * VERTS_PER_GHOST_EDGE);
    expect(vertCount(inner)).toBe(0);
  });

  it('a 2x2 zone preview gets border=8, inner=4 segments (on top of the existing base+fill layers)', () => {
    const scene = new THREE.Scene();
    const renderer = new GhostRenderer(scene, flatHeightAt);
    const tiles: TilePoint[] = [
      { x: 0, z: 0 },
      { x: 1, z: 0 },
      { x: 0, z: 1 },
      { x: 1, z: 1 },
    ];
    renderer.setPreview(tiles, true, 'zone');
    const { base, fill, border, inner } = renderer.layers();
    expect(vertCount(base)).toBe(4 * VERTS_PER_GHOST_CELL);
    expect(vertCount(fill)).toBe(4 * VERTS_PER_GHOST_CELL);
    expect(vertCount(border)).toBe(8 * VERTS_PER_GHOST_EDGE);
    expect(vertCount(inner)).toBe(4 * VERTS_PER_GHOST_EDGE);
  });

  it('border is white ~90% opacity and inner grid is white ~25% opacity when valid', () => {
    const scene = new THREE.Scene();
    const renderer = new GhostRenderer(scene, flatHeightAt);
    renderer.setPreview(straightLine(3), true, 'road');
    const { border, inner } = renderer.layers();

    const borderMat = border.material as THREE.MeshBasicMaterial;
    const innerMat = inner.material as THREE.MeshBasicMaterial;
    expect(borderMat.color.r).toBeCloseTo(1, 6);
    expect(borderMat.color.g).toBeCloseTo(1, 6);
    expect(borderMat.color.b).toBeCloseTo(1, 6);
    expect(borderMat.opacity).toBeCloseTo(0.9, 6);
    expect(innerMat.color.r).toBeCloseTo(1, 6);
    expect(innerMat.opacity).toBeCloseTo(0.25, 6);
  });

  it('border AND inner grid switch to danger red when the preview is invalid, on every kind', () => {
    const scene = new THREE.Scene();
    const renderer = new GhostRenderer(scene, flatHeightAt);
    renderer.setPreview(straightLine(3), false, 'road');
    const { border, inner } = renderer.layers();

    const borderMat = border.material as THREE.MeshBasicMaterial;
    const innerMat = inner.material as THREE.MeshBasicMaterial;
    expect(borderMat.color.r).toBeGreaterThan(borderMat.color.b);
    expect(innerMat.color.r).toBeGreaterThan(innerMat.color.b);
    // Border/inner still populate at the usual counts even though invalid —
    // only color changes, unlike fill/stripe which hide entirely.
    expect(vertCount(border)).toBeGreaterThan(0);
  });

  it('border/inner quads sit above the base/fill/stripe layers', () => {
    const heightAt = (): number => 5;
    const scene = new THREE.Scene();
    const renderer = new GhostRenderer(scene, heightAt);
    renderer.setPreview([{ x: 0, z: 0 }], true, 'plop');
    const { border } = renderer.layers();

    const box = boundingBoxOf(border);
    expect(box.min.y).toBeGreaterThan(5.22); // above GHOST/ZONE_FILL/STRIPE y-offsets (0.2/0.21/0.22)
  });

  it('a border/inner edge strip (buildConformingEdgePositions) is 0.18m wide across the tile edge and TILE_METERS long', () => {
    const heightAt = (): number => 5;
    // North edge of tile (0,0): cx=8 (tile-center x), cz=0.
    const positions = buildConformingEdgePositions(
      [{ cx: 8, cz: 0, alongX: true }],
      heightAt,
      0.23,
    );
    const b = boundsOfPositions(positions);
    expect(b.minY).toBeCloseTo(5.23, 6);
    expect(b.maxY).toBeCloseTo(5.23, 6);
    const sizeX = b.maxX - b.minX;
    const sizeZ = b.maxZ - b.minZ;
    const sizes = [sizeX, sizeZ].sort((a, c) => a - c);
    expect(sizes[0]).toBeCloseTo(0.18, 5);
    expect(sizes[1]).toBeCloseTo(TILE_METERS, 5);
  });

  it('clear() empties the border and inner layers along with everything else', () => {
    const scene = new THREE.Scene();
    const renderer = new GhostRenderer(scene, flatHeightAt);
    renderer.setPreview(straightLine(4), true, 'road');
    renderer.clear();
    const { border, inner } = renderer.layers();
    expect(vertCount(border)).toBe(0);
    expect(vertCount(inner)).toBe(0);
  });

  it('setPreview([]) clears border/inner exactly like clear()', () => {
    const scene = new THREE.Scene();
    const renderer = new GhostRenderer(scene, flatHeightAt);
    renderer.setPreview(straightLine(4), true, 'road');
    renderer.setPreview([], true, 'road');
    const { border, inner } = renderer.layers();
    expect(vertCount(border)).toBe(0);
    expect(vertCount(inner)).toBe(0);
  });

  it('a 150-tile preview rebuilds border/inner geometry to the expected exact size and keeps exactly 6 scene children', () => {
    const scene = new THREE.Scene();
    const renderer = new GhostRenderer(scene, flatHeightAt);
    renderer.setPreview(straightLine(150), true, 'road');

    expect(scene.children.length).toBe(7); // merged layers are never re-added, only re-geometried
    const { border, inner } = renderer.layers();
    expect(vertCount(border)).toBe((2 * 150 + 2) * VERTS_PER_GHOST_EDGE); // 302 segments
    expect(vertCount(inner)).toBe(149 * VERTS_PER_GHOST_EDGE);
  });

  it('a second, smaller preview after a large one still works correctly for border/inner too', () => {
    const scene = new THREE.Scene();
    const renderer = new GhostRenderer(scene, flatHeightAt);
    renderer.setPreview(straightLine(150), true, 'road');
    renderer.setPreview(straightLine(3), true, 'road');

    expect(scene.children.length).toBe(7);
    const { border, inner } = renderer.layers();
    expect(vertCount(border)).toBe(8 * VERTS_PER_GHOST_EDGE); // 2*3+2 side/end segments (ribbon formula above)
    expect(vertCount(inner)).toBe(2 * VERTS_PER_GHOST_EDGE);
  });
});

describe('GhostRenderer — §6.16 plop volume ghost', () => {
  it('is hidden when setPreview is called without opts (roads/zones/bulldoze unchanged)', () => {
    const scene = new THREE.Scene();
    const renderer = new GhostRenderer(scene, flatHeightAt);
    renderer.setPreview(straightLine(4), true, 'road');
    expect(renderer.volumeBox().visible).toBe(false);
  });

  it('is hidden when opts is passed but opts.volume is undefined', () => {
    const scene = new THREE.Scene();
    const renderer = new GhostRenderer(scene, flatHeightAt);
    renderer.setPreview([{ x: 0, z: 0 }], true, 'plop', {});
    expect(renderer.volumeBox().visible).toBe(false);
  });

  it('shows one translucent box sized/positioned to the volume opts when present', () => {
    const heightAt = (): number => 3;
    const scene = new THREE.Scene();
    const renderer = new GhostRenderer(scene, heightAt);
    renderer.setPreview([{ x: 2, z: 2 }], true, 'plop', {
      volume: { w: 2, d: 2, heightMeters: 24, originTile: { x: 2, z: 2 } },
    });

    const box = renderer.volumeBox();
    expect(box.visible).toBe(true);
    expect(box.position.x).toBeCloseTo((2 + 1) * TILE_METERS, 5);
    expect(box.position.z).toBeCloseTo((2 + 1) * TILE_METERS, 5);
    expect(box.position.y).toBeGreaterThan(3); // ground height + a small y-offset
    expect(box.scale.x).toBeCloseTo(2 * TILE_METERS, 5);
    expect(box.scale.y).toBeCloseTo(24, 5);
    expect(box.scale.z).toBeCloseTo(2 * TILE_METERS, 5);
  });

  it('is accent-blue-ish when valid and danger-red-tinted when invalid', () => {
    const scene = new THREE.Scene();
    const renderer = new GhostRenderer(scene, flatHeightAt);
    const opts = { volume: { w: 1, d: 1, heightMeters: 10, originTile: { x: 0, z: 0 } } };

    renderer.setPreview([{ x: 0, z: 0 }], true, 'plop', opts);
    const validColor = (renderer.volumeBox().material as THREE.MeshBasicMaterial).color;
    expect(validColor.b).toBeGreaterThan(validColor.r);

    renderer.setPreview([{ x: 0, z: 0 }], false, 'plop', opts);
    const invalidColor = (renderer.volumeBox().material as THREE.MeshBasicMaterial).color;
    expect(invalidColor.r).toBeGreaterThan(invalidColor.b);
  });

  it('the volume box material is translucent (~22% opacity) with depthWrite off', () => {
    const scene = new THREE.Scene();
    const renderer = new GhostRenderer(scene, flatHeightAt);
    renderer.setPreview([{ x: 0, z: 0 }], true, 'plop', {
      volume: { w: 1, d: 1, heightMeters: 10, originTile: { x: 0, z: 0 } },
    });
    const mat = renderer.volumeBox().material as THREE.MeshBasicMaterial;
    expect(mat.transparent).toBe(true);
    expect(mat.opacity).toBeCloseTo(0.22, 6);
    expect(mat.depthWrite).toBe(false);
  });

  it('hides again on a later setPreview call that omits opts', () => {
    const scene = new THREE.Scene();
    const renderer = new GhostRenderer(scene, flatHeightAt);
    renderer.setPreview([{ x: 0, z: 0 }], true, 'plop', {
      volume: { w: 1, d: 1, heightMeters: 10, originTile: { x: 0, z: 0 } },
    });
    expect(renderer.volumeBox().visible).toBe(true);

    renderer.setPreview([{ x: 1, z: 1 }], true, 'plop');
    expect(renderer.volumeBox().visible).toBe(false);
  });

  it('hides on clear()', () => {
    const scene = new THREE.Scene();
    const renderer = new GhostRenderer(scene, flatHeightAt);
    renderer.setPreview([{ x: 0, z: 0 }], true, 'plop', {
      volume: { w: 1, d: 1, heightMeters: 10, originTile: { x: 0, z: 0 } },
    });
    renderer.clear();
    expect(renderer.volumeBox().visible).toBe(false);
  });

  it('does not grow the scene child count regardless of how many times it toggles', () => {
    const scene = new THREE.Scene();
    const renderer = new GhostRenderer(scene, flatHeightAt);
    for (let i = 0; i < 5; i++) {
      renderer.setPreview([{ x: 0, z: 0 }], true, 'plop', {
        volume: { w: 1, d: 1, heightMeters: 10, originTile: { x: 0, z: 0 } },
      });
      renderer.setPreview([{ x: 0, z: 0 }], true, 'plop');
    }
    expect(scene.children.length).toBe(7);
  });
});

// ---------------------------------------------------------------------------
// Terrain-conforming ghost: the base/fill/border/inner layers must hug a
// sloped heightAt instead of clipping through it, and the plop volume box must
// clear the highest point under its footprint rather than just its center.
// ---------------------------------------------------------------------------

describe('GhostRenderer — terrain-conforming ghost (slope, no clipping)', () => {
  const slope = (x: number, z: number): number => x * 0.5 + z * 0.3;

  it('buildConformingTilePositions: every vertex sits its own heightAt(x,z)+yOffset, never below its own terrain height', () => {
    const tiles: TilePoint[] = [
      { x: 0, z: 0 },
      { x: 1, z: 0 },
      { x: 2, z: 1 },
      { x: 5, z: 4 },
    ];
    const yOffset = 0.2;
    const positions = buildConformingTilePositions(tiles, slope, TILE_METERS, yOffset);
    expect(positions.length).toBeGreaterThan(0);
    for (let i = 0; i < positions.length; i += 3) {
      const x = positions[i]!;
      const y = positions[i + 1]!;
      const z = positions[i + 2]!;
      const groundHeight = slope(x, z);
      expect(y).toBeCloseTo(groundHeight + yOffset, 5);
      expect(y).toBeGreaterThanOrEqual(groundHeight); // never below its own terrain height
      expect(y - groundHeight).toBeLessThan(1); // within a small band above it
    }
  });

  it('buildConformingEdgePositions: the same guarantee holds for the border/inner-grid strips', () => {
    const edges = computeFootprintEdges([
      { x: 2, z: 2 },
      { x: 3, z: 2 },
    ]).outer;
    const yOffset = 0.23;
    const positions = buildConformingEdgePositions(edges, slope, yOffset);
    expect(positions.length).toBeGreaterThan(0);
    for (let i = 0; i < positions.length; i += 3) {
      const x = positions[i]!;
      const y = positions[i + 1]!;
      const z = positions[i + 2]!;
      const groundHeight = slope(x, z);
      expect(y).toBeCloseTo(groundHeight + yOffset, 5);
      expect(y).toBeGreaterThanOrEqual(groundHeight);
      expect(y - groundHeight).toBeLessThan(1);
    }
  });

  it('GhostRenderer.setPreview on a sloped heightAt: every emitted base/fill/border/inner vertex hugs its own terrain height', () => {
    const scene = new THREE.Scene();
    const renderer = new GhostRenderer(scene, slope);
    const tiles: TilePoint[] = [
      { x: 0, z: 0 },
      { x: 1, z: 0 },
      { x: 0, z: 1 },
      { x: 1, z: 1 },
    ];
    renderer.setPreview(tiles, true, 'zone');

    const { base, fill, border, inner } = renderer.layers();
    for (const mesh of [base, fill, border, inner]) {
      const attr = mesh.geometry.getAttribute('position');
      expect(attr.count).toBeGreaterThan(0);
      for (let i = 0; i < attr.count; i++) {
        const x = attr.getX(i);
        const y = attr.getY(i);
        const z = attr.getZ(i);
        const groundHeight = slope(x, z);
        expect(y).toBeGreaterThanOrEqual(groundHeight - 1e-5); // never clips below its own terrain height
        expect(y - groundHeight).toBeLessThan(1); // hugs it — not floating far above either
      }
    }
  });

  it('the plop volume box clears the highest terrain corner under its footprint, not just its center', () => {
    const scene = new THREE.Scene();
    // Height rises sharply toward high x/z — the worst case for a center-only sample.
    const risingCorner = (x: number, z: number): number => (x > 20 && z > 20 ? 50 : 0);
    const renderer = new GhostRenderer(scene, risingCorner);
    renderer.setPreview([{ x: 1, z: 1 }], true, 'plop', {
      volume: { w: 2, d: 2, heightMeters: 10, originTile: { x: 1, z: 1 } },
    });
    const box = renderer.volumeBox();
    // Footprint spans x:[16,48], z:[16,48] — the (48,48) corner hits the risen plateau (50),
    // even though the footprint's center (32,32) does not.
    expect(box.position.y).toBeGreaterThan(50);
  });
});

describe('GhostRenderer frustum-culling regression (wave 6)', () => {
  it('setPreview() gives the merged layers fresh geometry (no stale bounding sphere) and nulls the stripe InstancedMesh bounding sphere', () => {
    const scene = new THREE.Scene();
    const renderer = new GhostRenderer(scene, flatHeightAt);
    // Simulate the renderer's first cull pass over the still-empty layers.
    const before = renderer.layers();
    for (const mesh of [before.base, before.fill, before.border, before.inner]) {
      mesh.geometry.computeBoundingSphere();
      expect(mesh.geometry.boundingSphere).not.toBeNull();
    }
    before.stripe.computeBoundingSphere();
    expect(before.stripe.boundingSphere).not.toBeNull();

    renderer.setPreview([{ x: 120, z: 120 }], true, 'plop');
    const { base, border, inner } = renderer.layers();
    // A fresh BufferGeometry object (not a mutated one) backs each merged
    // layer post-setPreview, so there's nothing stale to null explicitly —
    // its boundingSphere starts life unset.
    expect(base.geometry.boundingSphere).toBeNull();
    expect(border.geometry.boundingSphere).toBeNull();
    expect(inner.geometry.boundingSphere).toBeNull();
  });
});

describe('the ghost of a road off the grid', () => {
  // A quarter circle of radius 50 m, sampled every 5°.
  const arc = Array.from({ length: 19 }, (_, i) => {
    const t = (i / 18) * (Math.PI / 2);
    return { x: 100 + 50 * Math.cos(t), z: 100 + 50 * Math.sin(t) };
  });

  it('covers the road at its width either side of the centre line, on the ground, facing up', () => {
    const positions = buildBandPositions(arc, -6, 6, () => 3, 0.2);
    expect(positions.length).toBe((arc.length - 1) * 6 * 3);
    for (let i = 0; i < positions.length; i += 3) {
      const r = Math.hypot(positions[i]! - 100, positions[i + 2]! - 100);
      // Positions are single precision: a millimetre is what they carry here.
      expect(r).toBeGreaterThan(44 - 1e-3);
      expect(r).toBeLessThan(56 + 1e-3);
      expect(positions[i + 1]).toBeCloseTo(3.2, 3);
    }
    for (let t = 0; t < positions.length; t += 9) {
      const a = new THREE.Vector3(positions[t], positions[t + 1], positions[t + 2]);
      const b = new THREE.Vector3(positions[t + 3], positions[t + 4], positions[t + 5]);
      const c = new THREE.Vector3(positions[t + 6], positions[t + 7], positions[t + 8]);
      const normal = b.sub(a).cross(c.sub(a));
      expect(normal.y).toBeGreaterThan(0);
    }
  });

  it('draws the band, its edges and the clicks, and nothing of the tile ghost', () => {
    const scene = new THREE.Scene();
    const ghosts = new GhostRenderer(scene, () => 0);
    ghosts.setCurve(arc, 11.3, false, [arc[0]!]);
    const { base, border, inner, stripe } = ghosts.layers();
    expect(base.geometry.getAttribute('position').count).toBe((arc.length - 1) * 6);
    expect(border.geometry.getAttribute('position').count).toBe((arc.length - 1) * 12);
    expect(inner.geometry.getAttribute('position').count).toBe(6);
    expect(stripe.count).toBe(0);
    expect(ghosts.volumeBox().visible).toBe(false);
  });
});

describe('the ghost of a turning circle', () => {
  const disc = { x: 220, z: 220, radiusM: 14.6 };
  const tiles = [
    { x: 10, z: 10 },
    { x: 11, z: 10 },
    { x: 10, z: 11 },
    { x: 11, z: 11 },
  ];

  it('covers the circle and no more, on the ground, facing up', () => {
    const positions = buildDiscPositions(disc.x, disc.z, disc.radiusM, () => 3, 0.21);
    expect(positions.length).toBeGreaterThan(0);
    let far = 0;
    for (let i = 0; i < positions.length; i += 3) {
      const r = Math.hypot(positions[i]! - disc.x, positions[i + 2]! - disc.z);
      far = Math.max(far, r);
      expect(r).toBeLessThan(disc.radiusM + 1e-3);
      expect(positions[i + 1]).toBeCloseTo(3.21, 3);
    }
    expect(far).toBeGreaterThan(disc.radiusM - 0.1);
  });

  it('is drawn on the block with its rim, and gone on the next preview', () => {
    const scene = new THREE.Scene();
    const ghosts = new GhostRenderer(scene, () => 0);
    ghosts.setPreview(tiles, true, 'road', { disc });
    const { fill, inner } = ghosts.layers();
    expect(fill.geometry.getAttribute('position').count).toBeGreaterThan(100);
    // The block's inner grid is still there, with the rim added to it.
    expect(inner.geometry.getAttribute('position').count).toBeGreaterThan(6 * 4);
    ghosts.setPreview(tiles, true, 'road');
    expect(ghosts.layers().fill.geometry.getAttribute('position').count).toBe(0);
  });
});

describe('the ghost of a building in a kerb frame', () => {
  const frame = { x: 300, z: 400, heading: 30 * (Math.PI / 180), w: 40, d: 20 };
  const tiles = [
    { x: 15, z: 20 },
    { x: 16, z: 20 },
  ];

  /** The area the triangles cover, seen from above. */
  function area(positions: Float32Array): number {
    let sum = 0;
    for (let i = 0; i < positions.length; i += 9) {
      const ax = positions[i + 3]! - positions[i]!;
      const az = positions[i + 5]! - positions[i + 2]!;
      const bx = positions[i + 6]! - positions[i]!;
      const bz = positions[i + 8]! - positions[i + 2]!;
      sum += Math.abs(ax * bz - az * bx) / 2;
    }
    return sum;
  }

  it('covers its turned rectangle exactly, on the ground', () => {
    const positions = buildFramePositions(frame, () => 3, 0.2);
    expect(area(positions)).toBeCloseTo(frame.w * frame.d, 3);
    for (let i = 1; i < positions.length; i += 3) expect(positions[i]).toBeCloseTo(3.2, 4);
  });

  it('is drawn as the rectangle with its turned outline, the box turned to its heading, and gone on the next preview', () => {
    const scene = new THREE.Scene();
    const ghosts = new GhostRenderer(scene, () => 0);
    const volume = { w: 2, d: 1, heightMeters: 6, originTile: { x: 15, z: 20 } };
    ghosts.setPreview(tiles, true, 'plop', { frame, volume });
    const { base, border, inner } = ghosts.layers();
    expect(area(base.geometry.getAttribute('position').array as Float32Array)).toBeCloseTo(
      frame.w * frame.d,
      3,
    );
    expect(border.geometry.getAttribute('position').count).toBeGreaterThan(0);
    expect(inner.geometry.getAttribute('position').count).toBe(0);
    const box = ghosts.volumeBox();
    expect(box.visible).toBe(true);
    expect(box.rotation.y).toBeCloseTo(-frame.heading, 6);
    expect(box.scale.x).toBe(frame.w);
    expect(box.scale.z).toBe(frame.d);
    // The box's middle is the rectangle's middle.
    const c = Math.cos(frame.heading);
    const s = Math.sin(frame.heading);
    expect(box.position.x).toBeCloseTo(frame.x + (frame.w / 2) * c - (frame.d / 2) * s, 4);
    expect(box.position.z).toBeCloseTo(frame.z + (frame.w / 2) * s + (frame.d / 2) * c, 4);
    // A grid ghost after it is square again.
    ghosts.setPreview(tiles, true, 'plop', { volume });
    expect(ghosts.volumeBox().rotation.y).toBe(0);
  });
});

describe('deckHeightSampler — a road preview standing at its deck', () => {
  const T = TILE_METERS;
  const centre = (x: number): number => (x + 0.5) * T;
  /** Five tiles east along z = 0, ramping 0, 2, 4, 2, 0 m off flat ground at 1 m. */
  const ramp = (): ReturnType<typeof deckHeightSampler> =>
    deckHeightSampler(straightLine(5), [0, 2, 4, 2, 0], () => 1);

  it('stands each tile at its ground plus its lift at the centre', () => {
    const at = ramp();
    expect(at(centre(1), centre(0))).toBe(3);
    expect(at(centre(2), centre(0))).toBe(5);
  });

  it('meets the next tile at one height on the edge they share, climbing smoothly', () => {
    const at = ramp();
    for (const edge of [1, 2, 3, 4]) {
      const x = edge * T;
      expect(at(x - 1e-6, centre(0))).toBeCloseTo(at(x + 1e-6, centre(0)), 4);
    }
    expect(at(2 * T, centre(0))).toBeCloseTo(4, 4);
  });

  it('is level across the run', () => {
    const at = ramp();
    expect(at(centre(2), 1)).toBe(at(centre(2), T - 1));
  });

  it('follows the ground off the lifted part of the run and off the run itself', () => {
    const at = deckHeightSampler(straightLine(6), [0, 0, 2, 0, 0, 0], (x) => x / 100);
    expect(at(centre(5), centre(0))).toBe(centre(5) / 100);
    expect(at(centre(2), centre(3))).toBe(centre(2) / 100);
  });

  it('holds the frame straddling the run edge up at the deck, not down on the ground', () => {
    const at = ramp();
    expect(at(centre(2), -0.1)).toBe(at(centre(2), 0.1));
    expect(at(centre(2), T + 0.1)).toBe(5);
    expect(at(5 * T + 0.1, centre(0))).toBe(at(5 * T - 0.1, centre(0)));
  });

  it('keeps no part of a raised preview frame down on the ground', () => {
    const renderer = new GhostRenderer(new THREE.Scene(), flatHeightAt);
    const lifts = [2, 4, 4, 4, 2];
    renderer.setPreview(straightLine(5), true, 'road', { roadWidthMeters: 10, deckLifts: lifts });
    expect(boundingBoxOf(renderer.layers().border).min.y).toBeGreaterThan(1);
  });

  it('draws every layer of a road preview at the deck', () => {
    const renderer = new GhostRenderer(new THREE.Scene(), flatHeightAt);
    renderer.setPreview(straightLine(7), true, 'road', {
      roadWidthMeters: 10,
      deckLifts: [0, 2, 4, 4, 4, 2, 0],
    });
    const { base, border } = renderer.layers();
    expect(boundingBoxOf(base).max.y).toBeCloseTo(4.2, 4);
    expect(boundingBoxOf(border).max.y).toBeGreaterThan(4);
    // Back on the terrain for the next preview that carries no deck.
    renderer.setPreview(straightLine(5), true, 'road', { roadWidthMeters: 10 });
    expect(boundingBoxOf(renderer.layers().base).max.y).toBeCloseTo(0.2, 4);
  });
});
