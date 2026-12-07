/**
 * Terrain-conforming ground quads — the one way this city lays anything flat on
 * the ground: aprons, driveways, lot pads, parking bays.
 *
 * A ground surface drawn as a single four-corner quad is only correct where the
 * ground is flat. Over any slope the quad is a plane through its own corners
 * while the terrain between them curves, so a rise bulges straight through the
 * middle of it and a dip leaves it hanging in the air. The fix is to subdivide
 * to cells small enough that the terrain has no curve left to hide inside one,
 * sample the real surface at every cell corner, and split each cell on the SAME
 * diagonal the terrain mesh uses — a quad split the other way crosses the
 * terrain's own triangles and clips along the seam even when all four corners
 * are correct.
 *
 * Everything here is pure given `heightAt`, and takes world meters.
 */
import { TILE_METERS } from '../shared/constants';

/**
 * Max sub-cell size, in meters. The terrain carries a vertex every tile, so
 * cells this size sit well inside one and the sampled corners reproduce the
 * terrain's own interpolation rather than approximating it.
 */
export const CONFORM_MAX_CELL_M = 2;

/**
 * The fewest instances an InstancedMesh is ever allocated for.
 *
 * three compiles the instance matrices into the shader as a uniform array of
 * the mesh's capacity while 64 bytes a matrix fits the uniform block limit
 * (16 to 64 KB), so every doubling below that is a different program and a
 * pipeline compiled in the render loop. Past the limit the matrices are an
 * attribute and the program no longer depends on capacity. 2048 matrices
 * (128 KB) is over every limit, so growing from here changes no shader.
 */
export const MIN_INSTANCE_CAPACITY = 2048;

/**
 * Sets an instanced mesh's live count and hides it when that count is zero.
 *
 * An InstancedMesh with no instances is still submitted as a draw call with a
 * vertex count of zero — work for nothing, and the WebGPU backend warns about
 * each one. Pools are allocated up front all over this renderer, so a young
 * city otherwise issues dozens of them every frame.
 */
export function setInstanceCount(mesh: { count: number; visible: boolean }, count: number): void {
  mesh.count = count;
  mesh.visible = count > 0;
}

export function pushVertex(
  positions: number[],
  colors: number[],
  x: number,
  y: number,
  z: number,
  color: readonly [number, number, number],
): void {
  positions.push(x, y, z);
  colors.push(color[0], color[1], color[2]);
}

/**
 * One rectangle inside a terrain tile, laid on the terrain exactly: split on
 * the terrain mesh's own (x0,z1)-(x1,z0) anti-diagonal, CCW from +Y.
 *
 * A whole tile's anti-diagonal IS the terrain's fold wherever the fold crosses
 * it, so a whole tile is exact as two triangles. A rectangle cut short — at a
 * band's edge, a plate's edge, a kerb — is not: its own diagonal misses the
 * fold, and two layers laid over the same ground at a few millimetres apart then
 * disagree by more than that, so the lower pokes through the upper (asphalt
 * showing in a bike lane's green on a slope). Such a rectangle is cut along the
 * fold itself into two pieces, each lying in one terrain plane and so exact.
 */
export function pushFoldedQuad(
  positions: number[],
  colors: number[],
  x0: number,
  z0: number,
  x1: number,
  z1: number,
  yOffset: number,
  color: readonly [number, number, number],
  hAt: (x: number, z: number) => number,
): void {
  // The terrain tile the rectangle lies in, and which side of its u + v = 1 fold
  // each corner is on. The caller never lets a rectangle straddle a tile edge.
  const tx = Math.floor((x0 + x1) / 2 / TILE_METERS) * TILE_METERS;
  const tz = Math.floor((z0 + z1) / 2 / TILE_METERS) * TILE_METERS;
  const fold = (x: number, z: number): number => (x - tx + (z - tz)) / TILE_METERS - 1;
  const corners: [number, number][] = [
    [x0, z0],
    [x0, z1],
    [x1, z1],
    [x1, z0],
  ];
  const side = corners.map(([x, z]) => fold(x, z));
  const EPS = 1e-9;
  const withinTile =
    x0 >= tx - EPS &&
    x1 <= tx + TILE_METERS + EPS &&
    z0 >= tz - EPS &&
    z1 <= tz + TILE_METERS + EPS;
  /** Whether the ground actually bends where the fold crosses the rectangle's edges. */
  const bends = (): boolean => {
    for (let i = 0; i < 4; i++) {
      const sa = side[i]!;
      const sb = side[(i + 1) % 4]!;
      if (!((sa > EPS && sb < -EPS) || (sa < -EPS && sb > EPS))) continue;
      const [ax, az] = corners[i]!;
      const [bx, bz] = corners[(i + 1) % 4]!;
      const t = sa / (sa - sb);
      const ha = hAt(ax, az);
      const along = ha + (hAt(bx, bz) - ha) * t;
      if (Math.abs(hAt(ax + (bx - ax) * t, az + (bz - az) * t) - along) > 1e-6) return true;
    }
    return false;
  };
  if (withinTile && side.some((s) => s > EPS) && side.some((s) => s < -EPS) && bends()) {
    for (const keep of [1, -1] as const) {
      const piece: [number, number][] = [];
      for (let i = 0; i < 4; i++) {
        const a = corners[i]!;
        const b = corners[(i + 1) % 4]!;
        const sa = side[i]! * keep;
        const sb = side[(i + 1) % 4]! * keep;
        if (sa >= -EPS) piece.push(a);
        if ((sa > EPS && sb < -EPS) || (sa < -EPS && sb > EPS)) {
          const t = sa / (sa - sb);
          piece.push([a[0] + (b[0] - a[0]) * t, a[1] + (b[1] - a[1]) * t]);
        }
      }
      for (let k = 1; k + 1 < piece.length; k++) {
        for (const [x, z] of [piece[0]!, piece[k]!, piece[k + 1]!]) {
          pushVertex(positions, colors, x, hAt(x, z) + yOffset, z, color);
        }
      }
    }
    return;
  }
  const y00 = hAt(x0, z0) + yOffset;
  const y10 = hAt(x1, z0) + yOffset;
  const y11 = hAt(x1, z1) + yOffset;
  const y01 = hAt(x0, z1) + yOffset;
  pushVertex(positions, colors, x0, y00, z0, color);
  pushVertex(positions, colors, x0, y01, z1, color);
  pushVertex(positions, colors, x1, y10, z0, color);
  pushVertex(positions, colors, x0, y01, z1, color);
  pushVertex(positions, colors, x1, y11, z1, color);
  pushVertex(positions, colors, x1, y10, z0, color);
}

/** `a`, `b` and every multiple of `step` strictly between them. */
export function breaksEvery(a: number, b: number, step: number): number[] {
  const out = [a];
  const first = Math.floor(a / step) * step;
  for (let v = first + step; v < b - 1e-6; v += step) {
    if (v > a + 1e-6) out.push(v);
  }
  out.push(b);
  return out;
}

/** Whether `v` lies on the CONFORM_MAX_CELL_M lattice, which the terrain's tile corners are on too. */
function onLattice(v: number): boolean {
  const k = v / CONFORM_MAX_CELL_M;
  return Math.abs(k - Math.round(k)) < 1e-6;
}

/**
 * Whether the ground over a rectangle inside one terrain tile is the terrain
 * mesh's own planes: every corner and every 2 m lattice point of the rectangle
 * lies on the plane of the terrain triangle it falls in. Where it does, one
 * piece lies on the ground exactly as the 2 m cells would.
 */
function liesOnTerrainPlanes(
  x0: number,
  z0: number,
  x1: number,
  z1: number,
  hAt: (x: number, z: number) => number,
): boolean {
  const tx = Math.floor((x0 + x1) / 2 / TILE_METERS) * TILE_METERS;
  const tz = Math.floor((z0 + z1) / 2 / TILE_METERS) * TILE_METERS;
  const h00 = hAt(tx, tz);
  const h10 = hAt(tx + TILE_METERS, tz);
  const h01 = hAt(tx, tz + TILE_METERS);
  const h11 = hAt(tx + TILE_METERS, tz + TILE_METERS);
  const plane = (x: number, z: number): number => {
    const u = (x - tx) / TILE_METERS;
    const v = (z - tz) / TILE_METERS;
    return u + v <= 1
      ? h00 + u * (h10 - h00) + v * (h01 - h00)
      : h11 + (1 - u) * (h01 - h11) + (1 - v) * (h10 - h11);
  };
  for (const z of breaksEvery(z0, z1, CONFORM_MAX_CELL_M)) {
    for (const x of breaksEvery(x0, x1, CONFORM_MAX_CELL_M)) {
      if (Math.abs(hAt(x, z) - plane(x, z)) > 1e-6) return false;
    }
  }
  return true;
}

/**
 * An axis-aligned rectangle laid on the ground exactly, a piece a terrain tile
 * where the ground is the terrain's own planes and 2 m cells where it is not.
 * Each piece is {@link pushFoldedQuad}, so it never crosses a tile edge or the
 * fold of the tile it is in.
 */
export function pushGroundRect(
  positions: number[],
  colors: number[],
  x0: number,
  z0: number,
  x1: number,
  z1: number,
  yOffset: number,
  color: readonly [number, number, number],
  hAt: (x: number, z: number) => number,
): void {
  const cells = (ax0: number, az0: number, ax1: number, az1: number): void => {
    const xs = breaksEvery(ax0, ax1, CONFORM_MAX_CELL_M);
    const zs = breaksEvery(az0, az1, CONFORM_MAX_CELL_M);
    for (let iz = 0; iz < zs.length - 1; iz++) {
      for (let ix = 0; ix < xs.length - 1; ix++) {
        pushFoldedQuad(
          positions,
          colors,
          xs[ix]!,
          zs[iz]!,
          xs[ix + 1]!,
          zs[iz + 1]!,
          yOffset,
          color,
          hAt,
        );
      }
    }
  };
  const tileXs = breaksEvery(x0, x1, TILE_METERS);
  const tileZs = breaksEvery(z0, z1, TILE_METERS);
  const planar = tileZs
    .slice(1)
    .map((_, tz) =>
      tileXs
        .slice(1)
        .map((_, tx) =>
          liesOnTerrainPlanes(tileXs[tx]!, tileZs[tz]!, tileXs[tx + 1]!, tileZs[tz + 1]!, hAt),
        ),
    );
  // Nothing to join: the whole rectangle in 2 m cells, row by row.
  if (!planar.some((row) => row.some(Boolean))) {
    cells(x0, z0, x1, z1);
    return;
  }
  for (let tz = 0; tz < tileZs.length - 1; tz++) {
    for (let tx = 0; tx < tileXs.length - 1; tx++) {
      const [px0, px1, pz0, pz1] = [tileXs[tx]!, tileXs[tx + 1]!, tileZs[tz]!, tileZs[tz + 1]!];
      if (planar[tz]![tx])
        pushFoldedQuad(positions, colors, px0, pz0, px1, pz1, yOffset, color, hAt);
      else cells(px0, pz0, px1, pz1);
    }
  }
}

/** The terrain PlaneGeometry's diagonal runs (x0,z1)-(x1,z0); ours must match. */
function pushCell(
  positions: number[],
  colors: number[],
  x0: number,
  z0: number,
  x1: number,
  z1: number,
  yOffset: number,
  color: readonly [number, number, number],
  heightAt: (x: number, z: number) => number,
): void {
  const y00 = heightAt(x0, z0) + yOffset;
  const y10 = heightAt(x1, z0) + yOffset;
  const y11 = heightAt(x1, z1) + yOffset;
  const y01 = heightAt(x0, z1) + yOffset;
  positions.push(x0, y00, z0, x0, y01, z1, x1, y10, z0);
  positions.push(x0, y01, z1, x1, y11, z1, x1, y10, z0);
  for (let i = 0; i < 6; i++) colors.push(color[0], color[1], color[2]);
}

/**
 * Appends an axis-aligned world-space rect to `positions`/`colors` as a fan of
 * terrain-conforming cells. `x0`/`z0` must be the low corner.
 */
export function pushConformingQuad(
  positions: number[],
  colors: number[],
  x0: number,
  z0: number,
  x1: number,
  z1: number,
  yOffset: number,
  color: readonly [number, number, number],
  heightAt: (x: number, z: number) => number,
  maxCellM: number = CONFORM_MAX_CELL_M,
): void {
  // A rectangle whose edges all lie on the 2 m lattice is cut into the same 2 m cells every time,
  // each in one terrain tile; where the ground over a tile is the terrain's own planes they are
  // one piece a tile, so a lot's pad is two triangles a tile instead of two hundred.
  if (
    maxCellM === CONFORM_MAX_CELL_M &&
    x1 > x0 &&
    z1 > z0 &&
    onLattice(x0) &&
    onLattice(z0) &&
    onLattice(x1) &&
    onLattice(z1)
  ) {
    pushGroundRect(positions, colors, x0, z0, x1, z1, yOffset, color, heightAt);
    return;
  }
  const nx = Math.max(1, Math.ceil((x1 - x0) / maxCellM));
  const nz = Math.max(1, Math.ceil((z1 - z0) / maxCellM));
  const stepX = (x1 - x0) / nx;
  const stepZ = (z1 - z0) / nz;
  for (let iz = 0; iz < nz; iz++) {
    for (let ix = 0; ix < nx; ix++) {
      const cx0 = x0 + ix * stepX;
      const cz0 = z0 + iz * stepZ;
      pushCell(positions, colors, cx0, cz0, cx0 + stepX, cz0 + stepZ, yOffset, color, heightAt);
    }
  }
}

/**
 * Appends a rectangle laid in a turned frame — `toWorld` maps its local
 * (u, v) metres onto the map — as terrain-conforming cells. The cells are
 * cut in the rectangle's own axes, so they cannot follow the terrain's
 * diagonal; at CONFORM_MAX_CELL_M they sit well inside a tile, where the
 * surface has no curve left to cut under them.
 */
export function pushConformingTurnedQuad(
  positions: number[],
  colors: number[],
  toWorld: (u: number, v: number) => { x: number; z: number },
  u0: number,
  v0: number,
  u1: number,
  v1: number,
  yOffset: number,
  color: readonly [number, number, number],
  heightAt: (x: number, z: number) => number,
  maxCellM: number = CONFORM_MAX_CELL_M,
): void {
  const nu = Math.max(1, Math.ceil((u1 - u0) / maxCellM));
  const nv = Math.max(1, Math.ceil((v1 - v0) / maxCellM));
  const stepU = (u1 - u0) / nu;
  const stepV = (v1 - v0) / nv;
  const corner = (u: number, v: number): [number, number, number] => {
    const p = toWorld(u, v);
    return [p.x, heightAt(p.x, p.z) + yOffset, p.z];
  };
  for (let iv = 0; iv < nv; iv++) {
    for (let iu = 0; iu < nu; iu++) {
      const cu0 = u0 + iu * stepU;
      const cv0 = v0 + iv * stepV;
      const a = corner(cu0, cv0);
      const b = corner(cu0, cv0 + stepV);
      const c = corner(cu0 + stepU, cv0);
      const d = corner(cu0 + stepU, cv0 + stepV);
      // The same winding as pushCell: (u0,v0) (u0,v1) (u1,v0), then (u0,v1) (u1,v1) (u1,v0).
      positions.push(...a, ...b, ...c);
      positions.push(...b, ...d, ...c);
      for (let i = 0; i < 6; i++) colors.push(color[0], color[1], color[2]);
    }
  }
}

/**
 * Appends a convex polygon laid in a turned frame (`poly` in local x = u, z = v) as
 * terrain-conforming pieces: the polygon is cut on the same (u, v) grid a conforming
 * quad uses, and each piece is fanned into upward-facing triangles whose corners ride the
 * ground. A polygon that is a whole number of cells gives exactly the quad's cells.
 */
export function pushConformingPolygon(
  positions: number[],
  colors: number[],
  poly: readonly { x: number; z: number }[],
  toWorld: (u: number, v: number) => { x: number; z: number },
  yOffset: number,
  color: readonly [number, number, number],
  heightAt: (x: number, z: number) => number,
  maxCellM: number = CONFORM_MAX_CELL_M,
): void {
  let u0 = Infinity;
  let u1 = -Infinity;
  let v0 = Infinity;
  let v1 = -Infinity;
  for (const p of poly) {
    u0 = Math.min(u0, p.x);
    u1 = Math.max(u1, p.x);
    v0 = Math.min(v0, p.z);
    v1 = Math.max(v1, p.z);
  }
  const nu = Math.max(1, Math.ceil((u1 - u0) / maxCellM));
  const nv = Math.max(1, Math.ceil((v1 - v0) / maxCellM));
  const stepU = (u1 - u0) / nu;
  const stepV = (v1 - v0) / nv;
  const vertex = (p: { x: number; z: number }): [number, number, number] => {
    const w = toWorld(p.x, p.z);
    return [w.x, heightAt(w.x, w.z) + yOffset, w.z];
  };
  for (let iv = 0; iv < nv; iv++) {
    for (let iu = 0; iu < nu; iu++) {
      let piece = [...poly];
      piece = clipAxis(piece, 'x', u0 + iu * stepU, 1);
      piece = clipAxis(piece, 'x', u0 + (iu + 1) * stepU, -1);
      piece = clipAxis(piece, 'z', v0 + iv * stepV, 1);
      piece = clipAxis(piece, 'z', v0 + (iv + 1) * stepV, -1);
      if (piece.length < 3) continue;
      const corners = piece.map(vertex);
      for (let i = 1; i + 1 < corners.length; i++) {
        const a = corners[0]!;
        let b = corners[i]!;
        let c = corners[i + 1]!;
        // The ground's winding: normal up, which is a positive (z, x) cross of the two edges.
        const facing = (b[2] - a[2]) * (c[0] - a[0]) - (b[0] - a[0]) * (c[2] - a[2]);
        if (Math.abs(facing) < 1e-9) continue;
        if (facing < 0) [b, c] = [c, b];
        positions.push(...a, ...b, ...c);
        for (let k = 0; k < 3; k++) colors.push(color[0], color[1], color[2]);
      }
    }
  }
}

/** Keeps the part of a convex polygon on the `keep` side of the line at `axis` = `at`. */
function clipAxis(
  poly: { x: number; z: number }[],
  axis: 'x' | 'z',
  at: number,
  keep: 1 | -1,
): { x: number; z: number }[] {
  const out: { x: number; z: number }[] = [];
  const side = (p: { x: number; z: number }): number => (p[axis] - at) * keep;
  for (let i = 0; i < poly.length; i++) {
    const p = poly[i]!;
    const q = poly[(i + 1) % poly.length]!;
    const sp = side(p);
    const sq = side(q);
    if (sp >= 0) out.push(p);
    if ((sp > 0 && sq < 0) || (sp < 0 && sq > 0)) {
      const t = sp / (sp - sq);
      out.push({ x: p.x + (q.x - p.x) * t, z: p.z + (q.z - p.z) * t });
    }
  }
  return out;
}

/** Vertices a conforming quad of this size will produce — for budgeting a merged mesh. */
export function conformingQuadVertexCount(
  x0: number,
  z0: number,
  x1: number,
  z1: number,
  maxCellM: number = CONFORM_MAX_CELL_M,
): number {
  const nx = Math.max(1, Math.ceil((x1 - x0) / maxCellM));
  const nz = Math.max(1, Math.ceil((z1 - z0) / maxCellM));
  return nx * nz * 6;
}
