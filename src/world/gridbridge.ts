import type { TilePoint } from '../shared/types';

/**
 * The tiles a grid drag lays once water is taken into account.
 *
 * `streets` are the grid's straight runs, each in order along the street. A
 * water body is the water inside the drag's rectangle joined edge to edge. Of the streets
 * that reach dry land on both banks of a body, the one with the shortest run
 * over it keeps its water tiles (a tie goes to the run nearest the middle of
 * the drag); every other street drops its water tiles and so stops at the
 * shore. A street lying along the water, or with no dry tile past it, drops
 * its water tiles too. The result lists each kept tile once, in street order.
 */
export function gridBridgeTiles(
  streets: readonly (readonly TilePoint[])[],
  isWater: (x: number, z: number) => boolean,
): TilePoint[] {
  interface Run {
    from: number;
    to: number;
    street: number;
    body: number;
    bridges: boolean;
  }

  const key = (t: TilePoint): string => `${t.x},${t.z}`;
  const waterTiles = new Map<string, TilePoint>();
  let minX = Infinity;
  let maxX = -Infinity;
  let minZ = Infinity;
  let maxZ = -Infinity;
  for (const street of streets)
    for (const t of street) {
      minX = Math.min(minX, t.x);
      maxX = Math.max(maxX, t.x);
      minZ = Math.min(minZ, t.z);
      maxZ = Math.max(maxZ, t.z);
      if (isWater(t.x, t.z)) waterTiles.set(key(t), t);
    }
  const midX = (minX + maxX) / 2;
  const midZ = (minZ + maxZ) / 2;

  // Label each street water tile with its body: the water inside the drag's
  // rectangle, joined edge to edge, so rows either side of a stretch of river
  // that no street lies along still share one body.
  const bodyOf = new Map<string, number>();
  let bodies = 0;
  for (const [k, t] of waterTiles) {
    if (bodyOf.has(k)) continue;
    const stack = [t];
    bodyOf.set(k, bodies);
    while (stack.length > 0) {
      const at = stack.pop()!;
      for (const [dx, dz] of [
        [1, 0],
        [-1, 0],
        [0, 1],
        [0, -1],
      ] as const) {
        const n = { x: at.x + dx, z: at.z + dz };
        const nk = key(n);
        if (n.x < minX || n.x > maxX || n.z < minZ || n.z > maxZ) continue;
        if (!isWater(n.x, n.z) || bodyOf.has(nk)) continue;
        bodyOf.set(nk, bodies);
        stack.push(n);
      }
    }
    bodies++;
  }

  // The water runs of every street; one with dry land on both sides can bridge.
  const runs: Run[] = [];
  streets.forEach((street, s) => {
    let i = 0;
    while (i < street.length) {
      if (!waterTiles.has(key(street[i]!))) {
        i++;
        continue;
      }
      let j = i;
      while (j + 1 < street.length && waterTiles.has(key(street[j + 1]!))) j++;
      runs.push({
        from: i,
        to: j,
        street: s,
        body: bodyOf.get(key(street[i]!))!,
        bridges: i > 0 && j < street.length - 1,
      });
      i = j + 1;
    }
  });

  // One run per body keeps its water: shortest, then nearest the middle.
  const distance = (r: Run): number => {
    const a = streets[r.street]![r.from]!;
    const b = streets[r.street]![r.to]!;
    return Math.hypot((a.x + b.x) / 2 - midX, (a.z + b.z) / 2 - midZ);
  };
  const best = new Map<number, Run>();
  for (const r of runs) {
    if (!r.bridges) continue;
    const held = best.get(r.body);
    const len = r.to - r.from;
    if (
      held === undefined ||
      len < held.to - held.from ||
      (len === held.to - held.from && distance(r) < distance(held))
    )
      best.set(r.body, r);
  }

  const kept = new Set<string>();
  for (const street of streets)
    for (const t of street) if (!waterTiles.has(key(t))) kept.add(key(t));
  for (const r of best.values())
    for (let i = r.from; i <= r.to; i++) kept.add(key(streets[r.street]![i]!));

  const seen = new Set<string>();
  const out: TilePoint[] = [];
  for (const street of streets)
    for (const t of street) {
      const k = key(t);
      if (!kept.has(k) || seen.has(k)) continue;
      seen.add(k);
      out.push(t);
    }
  return out;
}
