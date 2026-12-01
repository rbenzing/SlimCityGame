/** Helpers for the probe's synthetic city: free sites beside a street, one placement checked, and
 * power and water given by command so the sim keeps the city instead of clearing it.
 *
 * Everything runs through the page's own hooks (`readGrid`, `readBuildings`, `cmd`, `getStats`),
 * so what is placed is what a player's command would place.
 */

/** The steepest step in metres between neighbouring tiles that a building may stand on (src/shared/constants.ts). */
const MAX_BUILD_SLOPE = 4;

/**
 * Whether the footprint at (x, z) is on bare dry land with a street tile along its south edge:
 * the side a building placed at rotation 0 fronts (its door, drive and car park open there).
 * Returns the index of that street tile, or -1.
 */
function southStreet(grid, streetTier, x, z, w, d) {
  const N = grid.size;
  if (x < 1 || z < 1 || x + w >= N - 1 || z + d >= N - 1) return -1;
  for (let dz = 0; dz < d; dz++) {
    for (let dx = 0; dx < w; dx++) {
      const i = (z + dz) * N + (x + dx);
      if (grid.roadTier[i] > 0 || grid.buildingId[i] > 0 || grid.water[i] > 0) return -1;
      // The sim refuses a tile whose height differs from a neighbour's by more than 4 m.
      for (const n of [i + 1, i - 1, i + N, i - N]) {
        if (Math.abs(grid.height[i] - grid.height[n]) > MAX_BUILD_SLOPE) return -1;
      }
    }
  }
  for (let dx = 0; dx < w; dx++) {
    const i = (z + d) * N + (x + dx);
    if (grid.roadTier[i] === streetTier) return i;
  }
  return -1;
}

const readTiles = (page) =>
  page.evaluate(() => {
    const g = window.__slimcity.readGrid();
    return {
      size: g.size,
      roadTier: g.roadTier,
      buildingId: g.buildingId,
      water: g.water,
      height: g.height,
    };
  });

/** Sites for a `w` x `d` footprint beside a street, spread over the map (every `stride`th found). */
export async function sitesBesideStreets(page, streetTier, w, d, { stride = 1, limit = 200 } = {}) {
  const grid = await readTiles(page);
  const sites = [];
  let seen = 0;
  for (let z = 1; z < grid.size - 1 && sites.length < limit; z++) {
    for (let x = 1; x < grid.size - 1 && sites.length < limit; x++) {
      if (southStreet(grid, streetTier, x, z, w, d) < 0) continue;
      if (seen++ % stride === 0) sites.push({ x, z });
    }
  }
  return sites;
}

/** Sends one placement and reports whether the building stands once the page has seen it. */
export async function placeChecked(page, catalogId, site, rotation = 0) {
  await page.evaluate(
    ([id, s, r]) =>
      window.__slimcity.cmd('Place', [
        { kind: 'placeBuilding', catalogId: id, x: s.x, z: s.z, rotation: r },
      ]),
    [catalogId, site, rotation],
  );
  for (let i = 0; i < 12; i++) {
    await page.waitForTimeout(150);
    const stands = await page.evaluate(
      ([id, s]) =>
        window.__slimcity
          .readBuildings()
          .some((b) => b.catalogId === id && b.x === s.x && b.z === s.z),
      [catalogId, site],
    );
    if (stands) return true;
  }
  return false;
}

/**
 * Runs of `length` free, dry, level tiles in a row (west to east) with no street on or beside them,
 * spread over the map (every `stride`th found, starting `length` apart so runs do not overlap).
 */
export async function freeRuns(page, length, { stride = 1, limit = 20 } = {}) {
  const grid = await readTiles(page);
  const N = grid.size;
  const runs = [];
  let seen = 0;
  const free = (x, z) => {
    if (x < 2 || z < 2 || x >= N - 2 || z >= N - 2) return false;
    for (const [dx, dz] of [
      [0, 0],
      [1, 0],
      [-1, 0],
      [0, 1],
      [0, -1],
    ]) {
      const i = (z + dz) * N + (x + dx);
      if (grid.roadTier[i] > 0 || grid.buildingId[i] > 0 || grid.water[i] > 0) return false;
    }
    return true;
  };
  for (let z = 2; z < N - 2 && runs.length < limit; z++) {
    for (let x = 2; x + length < N - 2 && runs.length < limit; x++) {
      let ok = true;
      for (let k = 0; k < length && ok; k++) {
        ok = free(x + k, z) && Math.abs(grid.height[z * N + x + k] - grid.height[z * N + x]) <= 1;
      }
      if (!ok) continue;
      if (seen++ % stride === 0) {
        runs.push(Array.from({ length }, (_, k) => ({ x: x + k, z })));
      }
      x += length;
    }
  }
  return runs;
}

/** Sends one command and returns at once: the page reads nothing, so a timed window stays clean. */
export const sendCommand = (page, label, command) =>
  page.evaluate(([l, c]) => window.__slimcity.cmd(l, [c]), [label, command]);

/** Whether a building of this kind stands at the site now. */
export const buildingStands = (page, catalogId, site) =>
  page.evaluate(
    ([id, s]) =>
      window.__slimcity
        .readBuildings()
        .some((b) => b.catalogId === id && b.x === s.x && b.z === s.z),
    [catalogId, site],
  );

/** Whether every tile of the run is a street now. */
export const streetStands = (page, tiles) =>
  page.evaluate((list) => {
    const g = window.__slimcity.readGrid();
    return list.every((t) => g.roadTier[t.z * g.size + t.x] > 0);
  }, tiles);

/** Forces a snapshot (a no-op command) and reads the city's stats from it. */
export async function freshStats(page) {
  const before = await page.evaluate(() => window.__slimcity.snapshotCounts().snapshots);
  await page.evaluate(() =>
    window.__slimcity.cmd('Stats', [{ kind: 'setUnlimitedMoney', on: true }]),
  );
  await page.waitForFunction((n) => window.__slimcity.snapshotCounts().snapshots > n, before, {
    timeout: 10000,
  });
  return page.evaluate(() => window.__slimcity.getStats());
}

/** Labels the street tiles by connected piece (0 for none): power and water travel one piece at a time. */
function streetPieces(grid, streetTier) {
  const N = grid.size;
  const piece = new Int32Array(N * N);
  let count = 0;
  const stack = [];
  for (let start = 0; start < N * N; start++) {
    if (grid.roadTier[start] !== streetTier || piece[start]) continue;
    piece[start] = ++count;
    stack.push(start);
    while (stack.length) {
      const i = stack.pop();
      const x = i % N;
      for (const n of [x < N - 1 ? i + 1 : -1, x > 0 ? i - 1 : -1, i + N, i - N]) {
        if (n >= 0 && n < N * N && grid.roadTier[n] === streetTier && !piece[n]) {
          piece[n] = count;
          stack.push(n);
        }
      }
    }
  }
  return { piece, count };
}

/**
 * Gives every connected piece of street its own power and water, sized from the catalog demand of
 * the buildings standing against it, times `margin`: a coal plant (average output its MW times its
 * capacity factor) where the piece needs more than a turbine's worth, wind turbines otherwise, and
 * water towers by their kL. The stats' own demand reads zero until a source reaches a street, so
 * the need is worked out from the catalog. Sites are free footprints with a street of the piece on
 * their south edge; a few spare are sent per piece, and what stands is counted after.
 */
export async function giveUtilities(page, byId, streetTier, { margin = 1.4, spare = 1.5 } = {}) {
  const grid = await readTiles(page);
  const standing = await page.evaluate(() => window.__slimcity.readBuildings());
  const { piece, count: pieces } = streetPieces(grid, streetTier);
  const N = grid.size;
  const need = Array.from({ length: pieces + 1 }, () => ({ mw: 0, kl: 0 }));
  for (const b of standing) {
    const e = byId.get(b.catalogId);
    if (!e) continue;
    const odd = b.rotation % 2 === 1;
    const w = odd ? e.footprint.d : e.footprint.w;
    const d = odd ? e.footprint.w : e.footprint.d;
    let found = 0;
    for (let dz = -1; dz <= d && !found; dz++) {
      for (let dx = -1; dx <= w && !found; dx++) {
        const x = b.x + dx;
        const z = b.z + dz;
        if (x < 0 || z < 0 || x >= N || z >= N) continue;
        found = piece[z * N + x];
      }
    }
    need[found].mw += e.powerUse ?? 0;
    need[found].kl += e.waterUse ?? 0;
  }
  const plant = byId.get('coal-plant').utility;
  const turbine = byId.get('wind-turbine').utility;
  const tower = byId.get('water-tower').utility;
  const plantMW = plant.powerMW * plant.capacityFactor;
  const turbineMW = turbine.powerMW * turbine.capacityFactor;
  const used = new Set();
  const free = (x, z, w, d) => {
    for (let dz = 0; dz < d; dz++)
      for (let dx = 0; dx < w; dx++) if (used.has((z + dz) * N + (x + dx))) return false;
    return true;
  };
  const claim = (x, z, w, d) => {
    for (let dz = 0; dz < d; dz++) for (let dx = 0; dx < w; dx++) used.add((z + dz) * N + (x + dx));
  };
  // Every free site for a footprint, listed by the piece of street on its south edge.
  const sitesByPiece = (w, d) => {
    const by = new Map();
    for (let z = 1; z < N - 1; z++) {
      for (let x = 1; x < N - 1; x++) {
        const street = southStreet(grid, streetTier, x, z, w, d);
        if (street < 0) continue;
        const p = piece[street];
        if (!by.has(p)) by.set(p, []);
        by.get(p).push({ x, z });
      }
    }
    return by;
  };
  const plantSites = sitesByPiece(4, 4);
  const smallSites = sitesByPiece(1, 1);
  const orders = [];
  const wanted = { 'coal-plant': 0, 'wind-turbine': 0, 'water-tower': 0 };
  const short = [];
  const take = (id, p, n, w, d, from) => {
    let got = 0;
    for (const s of from.get(p) ?? []) {
      if (got >= n) break;
      if (!free(s.x, s.z, w, d)) continue;
      claim(s.x, s.z, w, d);
      orders.push({ id, ...s });
      got += 1;
    }
    wanted[id] += n;
    if (got < n) short.push({ piece: p, id, wanted: n, found: got });
  };
  for (let p = 1; p <= pieces; p++) {
    const { mw, kl } = need[p];
    if (mw <= 0 && kl <= 0) continue;
    const needMW = mw * margin;
    if (needMW > turbineMW * 4) {
      take('coal-plant', p, Math.ceil(needMW / plantMW), 4, 4, plantSites);
    } else if (needMW > 0) {
      take('wind-turbine', p, Math.ceil((needMW * spare) / turbineMW), 1, 1, smallSites);
    }
    if (kl > 0) take('water-tower', p, Math.ceil((kl * margin) / tower.waterKL), 1, 1, smallSites);
  }
  const placedBefore = await page.evaluate(
    () =>
      window.__slimcity
        .readBuildings()
        .filter((b) => /^(coal-plant|wind-turbine|water-tower)$/.test(b.catalogId)).length,
  );
  for (let i = 0; i < orders.length; i += 200) {
    await page.evaluate(
      (list) => {
        for (const o of list)
          window.__slimcity.cmd('Place', [
            { kind: 'placeBuilding', catalogId: o.id, x: o.x, z: o.z, rotation: 0 },
          ]);
      },
      orders.slice(i, i + 200),
    );
    await page.waitForTimeout(1500);
  }
  await page.waitForTimeout(2000);
  const stands = await page.evaluate(() => {
    const out = { 'coal-plant': 0, 'wind-turbine': 0, 'water-tower': 0 };
    for (const b of window.__slimcity.readBuildings())
      if (b.catalogId in out) out[b.catalogId] += 1;
    return out;
  });
  const stats = await freshStats(page);
  return {
    pieces,
    piecesWithDemand: need.filter((n) => n.mw > 0 || n.kl > 0).length,
    needMW: need.reduce((a, n) => a + n.mw, 0),
    needKL: need.reduce((a, n) => a + n.kl, 0),
    wanted,
    ordered: orders.length,
    standing: stands,
    standingBefore: placedBefore,
    piecesShort: short.length,
    shortExamples: short.slice(0, 5),
    powerSupply: stats.powerSupply,
    powerDemand: stats.powerDemand,
    waterSupply: stats.waterSupply,
    waterDemand: stats.waterDemand,
  };
}

/** The standing building count by state, the buildings flagged without power or water, and the tiles power reaches. */
export const standingNow = (page) =>
  page.evaluate(() => {
    const b = window.__slimcity.readBuildings();
    const g = window.__slimcity.readGrid();
    const reached = g.power.filter((p) => p > 0).length;
    return {
      buildings: b.length,
      active: b.filter((x) => x.state === 1).length,
      abandoned: b.filter((x) => x.state === 2).length,
      noPower: b.filter((x) => x.problems & 1).length,
      noWater: b.filter((x) => x.problems & 2).length,
      powerTiles: reached,
    };
  });
