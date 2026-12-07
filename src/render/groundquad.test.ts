import { describe, expect, it } from 'vitest';
import { TILE_METERS } from '../shared/constants';
import {
  CONFORM_MAX_CELL_M,
  conformingQuadVertexCount,
  pushConformingPolygon,
  pushConformingQuad,
} from './groundquad';

const WHITE: readonly [number, number, number] = [1, 1, 1];

/** Every vertex of the emitted surface, as {x, y, z}. */
function build(
  x0: number,
  z0: number,
  x1: number,
  z1: number,
  yOffset: number,
  heightAt: (x: number, z: number) => number,
  maxCellM?: number,
): { x: number; y: number; z: number }[] {
  const positions: number[] = [];
  const colors: number[] = [];
  pushConformingQuad(positions, colors, x0, z0, x1, z1, yOffset, WHITE, heightAt, maxCellM);
  const out: { x: number; y: number; z: number }[] = [];
  for (let i = 0; i < positions.length; i += 3) {
    out.push({ x: positions[i]!, y: positions[i + 1]!, z: positions[i + 2]! });
  }
  return out;
}

describe('pushConformingQuad', () => {
  it('emits one colour per vertex', () => {
    const positions: number[] = [];
    const colors: number[] = [];
    pushConformingQuad(positions, colors, 0, 0, 8, 8, 0.1, [0.2, 0.3, 0.4], () => 0);
    expect(colors.length).toBe(positions.length);
  });

  it('subdivides to cells no larger than the limit where the ground is not flat', () => {
    // A ridge along x: not one of the terrain's planes, so every 2 m cell is sampled.
    const ridge = (_x: number, z: number): number => 4 - Math.abs(z - 4);
    const verts = build(0, 0, 8, 8, 0, ridge);
    // 8m at 2m cells -> 4x4 cells, 6 vertices each.
    expect(verts.length).toBe(4 * 4 * 6);
    expect(conformingQuadVertexCount(0, 0, 8, 8)).toBe(verts.length);
  });

  it('lays flat ground as one piece a terrain tile', () => {
    expect(build(0, 0, 16, 16, 0, () => 0).length).toBe(6);
    expect(build(0, 0, 40, 20, 0, () => 0).length).toBe(2 * 6);
    // A rectangle off the 2 m lattice keeps its own cells.
    expect(build(0, 0, 15, 15, 0, () => 0).length).toBe(8 * 8 * 6);
  });

  describe('on the terrain mesh planes', () => {
    // Random corner heights, split per tile on the (x0,z1)-(x1,z0) diagonal: terrain.heightAt.
    const corner = (cx: number, cz: number): number => {
      let h = (cx * 73856093) ^ (cz * 19349663);
      h = Math.imul(h ^ (h >>> 13), 0x85ebca6b);
      h = (h ^ (h >>> 16)) >>> 0;
      return (h / 0xffffffff) * 2.5;
    };
    const terrain = (x: number, z: number): number => {
      const tx = Math.floor(x / TILE_METERS);
      const tz = Math.floor(z / TILE_METERS);
      const u = x / TILE_METERS - tx;
      const v = z / TILE_METERS - tz;
      if (u + v <= 1) {
        return (
          corner(tx, tz) +
          u * (corner(tx + 1, tz) - corner(tx, tz)) +
          v * (corner(tx, tz + 1) - corner(tx, tz))
        );
      }
      return (
        corner(tx + 1, tz + 1) +
        (1 - u) * (corner(tx, tz + 1) - corner(tx + 1, tz + 1)) +
        (1 - v) * (corner(tx + 1, tz) - corner(tx + 1, tz + 1))
      );
    };
    /** The height of the emitted triangles over (x, z), or null where none covers it. */
    const surfaceAt = (verts: { x: number; y: number; z: number }[], x: number, z: number) => {
      for (let i = 0; i + 2 < verts.length; i += 3) {
        const [a, b, c] = [verts[i]!, verts[i + 1]!, verts[i + 2]!];
        const det = (b.z - c.z) * (a.x - c.x) + (c.x - b.x) * (a.z - c.z);
        if (Math.abs(det) < 1e-12) continue;
        const l1 = ((b.z - c.z) * (x - c.x) + (c.x - b.x) * (z - c.z)) / det;
        const l2 = ((c.z - a.z) * (x - c.x) + (a.x - c.x) * (z - c.z)) / det;
        const l3 = 1 - l1 - l2;
        if (l1 >= -1e-9 && l2 >= -1e-9 && l3 >= -1e-9) return l1 * a.y + l2 * b.y + l3 * c.y;
      }
      return null;
    };

    it('lays the ground a piece a tile, as exactly as 2 m cells do', () => {
      // 2.0000001 is not the lattice size, so this is the plain 2 m cell fan.
      const cells = build(0, 0, 40, 60, 0.1, terrain, CONFORM_MAX_CELL_M + 1e-7);
      const pieces = build(0, 0, 40, 60, 0.1, terrain);
      expect(pieces.length).toBe(2 * 3 * 6);
      expect(cells.length).toBeGreaterThan(40 * pieces.length);
      for (let x = 0.3; x < 40; x += 1.7) {
        for (let z = 0.4; z < 60; z += 1.3) {
          const want = surfaceAt(cells, x, z);
          const got = surfaceAt(pieces, x, z);
          expect(got, `no piece over ${x},${z}`).not.toBeNull();
          expect(got!).toBeCloseTo(want!, 4);
          expect(got!).toBeCloseTo(terrain(x, z) + 0.1, 4);
        }
      }
    });

    it('cuts a rectangle that ends inside a tile along the fold, each piece in one plane', () => {
      const pieces = build(4, 6, 34, 28, 0.1, terrain);
      for (let x = 4.2; x < 34; x += 1.9) {
        for (let z = 6.2; z < 28; z += 1.1) {
          const got = surfaceAt(pieces, x, z);
          expect(got, `no piece over ${x},${z}`).not.toBeNull();
          expect(got!).toBeCloseTo(terrain(x, z) + 0.1, 4);
        }
      }
    });

    it('keeps the 2 m cells over a tile whose ground is not those planes', () => {
      // The ground bulges inside the tile at (10, 10), which no corner sees.
      const bump = (x: number, z: number): number =>
        terrain(x, z) + Math.max(0, 1 - Math.hypot(x - 10, z - 10) / 3);
      const verts = build(0, 0, 20, 20, 0, bump);
      expect(verts.length).toBe(10 * 10 * 6);
      const peak = verts.find((v) => v.x === 10 && v.z === 10);
      expect(peak?.y).toBeCloseTo(bump(10, 10), 6);
    });
  });

  it('honours a caller-supplied cell size', () => {
    expect(conformingQuadVertexCount(0, 0, 16, 16, 4)).toBe(4 * 4 * 6);
  });

  it('rides a constant offset above flat ground', () => {
    for (const v of build(0, 0, 8, 8, 0.25, () => 3)) {
      expect(v.y).toBeCloseTo(3.25, 6);
    }
  });

  // The defect this whole module exists for: a single four-corner quad over a
  // hill is a plane through its corners, and the ground rises through it.
  it('does not let a hill push through the middle of the surface', () => {
    // A ridge running along x, peaking at z = 8, invisible from the corners of
    // a single 16x16 quad because both z edges sit at the same height.
    const ridge = (_x: number, z: number): number => 8 - Math.abs(z - 8);
    const yOffset = 0.1;
    const verts = build(0, 0, 16, 16, yOffset, ridge);

    for (const v of verts) {
      expect(v.y, `surface at z=${v.z} sits below the ground it covers`).toBeGreaterThanOrEqual(
        ridge(v.x, v.z) + yOffset - 1e-9,
      );
    }
    // And it actually followed the ridge rather than flattening it.
    const peak = Math.max(...verts.map((v) => v.y));
    const edge = Math.min(...verts.map((v) => v.y));
    expect(peak - edge).toBeCloseTo(8, 6);
  });

  it('splits each cell on the terrain mesh diagonal, not the opposite one', () => {
    // One cell, four distinct corner heights. The shared edge of the two
    // triangles must be (x0,z1)-(x1,z0); the other diagonal crosses the
    // terrain's own triangles and clips along the seam.
    const h = (x: number, z: number): number => (x > 0 ? 1 : 0) + (z > 0 ? 2 : 0);
    const verts = build(0, 0, CONFORM_MAX_CELL_M, CONFORM_MAX_CELL_M, 0, h);
    expect(verts.length).toBe(6);

    const key = (v: { x: number; z: number }): string => `${v.x},${v.z}`;
    const triA = verts.slice(0, 3).map(key);
    const triB = verts.slice(3, 6).map(key);
    const shared = triA.filter((k) => triB.includes(k));
    expect(shared.sort()).toEqual([`0,${CONFORM_MAX_CELL_M}`, `${CONFORM_MAX_CELL_M},0`].sort());
  });

  it('samples the real surface at every cell corner, not just the rect corners', () => {
    const calls: string[] = [];
    const h = (x: number, z: number): number => {
      calls.push(`${x},${z}`);
      return 0;
    };
    build(0, 0, 16, 16, 0, h);
    expect(calls).toContain('8,8'); // an interior sample the rect corners never see
  });
});

describe('pushConformingPolygon', () => {
  const square = [
    { x: 0, z: 0 },
    { x: 7, z: 0 },
    { x: 7, z: 7 },
    { x: 0, z: 7 },
  ];
  const lay = (
    poly: { x: number; z: number }[],
    toWorld: (u: number, v: number) => { x: number; z: number },
  ) => {
    const positions: number[] = [];
    const colors: number[] = [];
    pushConformingPolygon(positions, colors, poly, toWorld, 0.1, [1, 1, 1], () => 0);
    return { positions, colors };
  };
  const triangles = (positions: number[]): number[][] => {
    const out: number[][] = [];
    for (let i = 0; i < positions.length; i += 9) out.push(positions.slice(i, i + 9));
    return out;
  };

  it('covers the polygon exactly, every triangle facing up, in either winding of the frame', () => {
    for (const flip of [1, -1]) {
      const { positions, colors } = lay(square, (u, v) => ({ x: u * flip, z: v }));
      let area = 0;
      for (const t of triangles(positions)) {
        const facing = (t[5]! - t[2]!) * (t[6]! - t[0]!) - (t[3]! - t[0]!) * (t[8]! - t[2]!);
        expect(facing).toBeGreaterThan(0);
        area += facing / 2;
      }
      expect(area).toBeCloseTo(49, 6);
      expect(colors).toHaveLength(positions.length);
    }
  });

  it('cuts a polygon to the same grid as a quad, so heights are sampled inside it', () => {
    const calls: string[] = [];
    pushConformingPolygon(
      [],
      [],
      square,
      (u, v) => ({ x: u, z: v }),
      0,
      [0, 0, 0],
      (x, z) => {
        calls.push(`${x},${z}`);
        return 0;
      },
    );
    expect(calls).toContain('3.5,3.5');
  });

  it('keeps a cut corner out of the ground', () => {
    const cut = [
      { x: 0, z: 0 },
      { x: 7, z: 0 },
      { x: 7, z: 5 },
      { x: 5, z: 7 },
      { x: 0, z: 7 },
    ];
    const { positions } = lay(cut, (u, v) => ({ x: u, z: v }));
    for (let i = 0; i < positions.length; i += 3) {
      expect(positions[i]! + positions[i + 2]!).toBeLessThanOrEqual(12 + 1e-9);
    }
  });
});
