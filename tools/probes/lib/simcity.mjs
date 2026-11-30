/** Helpers for the probe's synthetic city: free sites beside a street, one placement checked, and
 * power and water given by command so the sim keeps the city instead of clearing it.
 *
 * Everything runs through the page's own hooks (`readGrid`, `readBuildings`, `cmd`, `getStats`),
 * so what is placed is what a player's command would place.
 */

/** Whether the footprint at (x, z) is on bare dry land with a street tile along one edge. */
function fits(grid, streetTier, x, z, w, d) {
  const N = grid.size;
  if (x < 1 || z < 1 || x + w >= N - 1 || z + d >= N - 1) return false;
  let beside = false;
  for (let dz = -1; dz <= d; dz++) {
    for (let dx = -1; dx <= w; dx++) {
      const i = (z + dz) * N + (x + dx);
      const inside = dx >= 0 && dx < w && dz >= 0 && dz < d;
      if (inside) {
        if (grid.roadTier[i] > 0 || grid.buildingId[i] > 0 || grid.water[i] > 0) return false;
      } else if ((dx < 0 || dx >= w) !== (dz < 0 || dz >= d) && grid.roadTier[i] === streetTier) {
        beside = true;
      }
    }
  }
  return beside;
}

/** Sites for a `w` x `d` footprint beside a street, spread over the map (every `stride`th found). */
export async function sitesBesideStreets(page, streetTier, w, d, { stride = 1, limit = 200 } = {}) {
  const grid = await page.evaluate(() => {
    const g = window.__slimcity.readGrid();
    return { size: g.size, roadTier: g.roadTier, buildingId: g.buildingId, water: g.water };
  });
  const sites = [];
  let seen = 0;
  for (let z = 1; z < grid.size - 1 && sites.length < limit; z++) {
    for (let x = 1; x < grid.size - 1 && sites.length < limit; x++) {
      if (!fits(grid, streetTier, x, z, w, d)) continue;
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

/**
 * Puts power plants and water towers beside the streets until the city's supply passes its demand
 * (with `margin`), one placement at a time, and returns what stood and the last stats read.
 */
export async function giveUtilities(page, streetTier, { margin = 1.25, maxEach = 120 } = {}) {
  const placed = { 'coal-plant': 0, 'water-tower': 0, refused: 0 };
  const supply = async (id, w, d, short, rotate = 0) => {
    const sites = await sitesBesideStreets(page, streetTier, w, d, {
      stride: 7,
      limit: maxEach * 2,
    });
    let at = 0;
    for (let stats = await freshStats(page); short(stats); stats = await freshStats(page)) {
      if (placed[id] >= maxEach || at >= sites.length) break;
      // Several at once, then a fresh read: a plant is worth tens of megawatts, a tower a few hundred kL.
      for (let k = 0; k < 4 && at < sites.length; k++) {
        const ok = await placeChecked(page, id, sites[at++], rotate);
        if (ok) placed[id] += 1;
        else placed.refused += 1;
      }
    }
  };
  await supply('coal-plant', 4, 4, (s) => s.powerSupply < s.powerDemand * margin);
  await supply('water-tower', 1, 1, (s) => s.waterSupply < s.waterDemand * margin);
  const stats = await freshStats(page);
  return {
    placed,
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
