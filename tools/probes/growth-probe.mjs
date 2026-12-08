/** Does the first town grow? Builds the first thing every player builds, in a new game with no
 * sandbox and no unlimited money, runs the sim at 4x and waits for a resident.
 *
 * The town is the first-town scenario of tests/interaction/firsttown.test.ts, laid on the first
 * flat dry ground of the map: a 32-tile street, two wind turbines and a water tower beside it, and
 * a strip each of low-density homes, industry and shops. It exits 1 when no resident arrives
 * within the timeout, or when the street, the plants or the zones were refused, so a town that
 * never grows is a failure and not a quiet zero.
 *
 * Usage: node tools/probes/growth-probe.mjs [url] [timeoutSeconds]
 */
import { openSession } from '../shots/lib/session.mjs';

const base = process.argv[2] ?? 'http://localhost:5174';
const timeoutMs = Number(process.argv[3] ?? 150) * 1000;
const SEED = 12345;
const SPEED = 4;
const POLL_MS = 1000;

const TWO_LANE = 1;
const ZONE = { resLow: 1, comLow: 3, industrial: 5 };
const ROAD_LENGTH = 32;
/** The tiles from the street's west end and the rows either side of it that the town covers. */
const REACH = { east: ROAD_LENGTH, north: 3, south: 3 };
/** Highest the ground may differ across the town; a street climbs only so much. */
const FLAT_M = 3;

const rowOf = (x0, z, count) => Array.from({ length: count }, (_, i) => ({ x: x0 + i, z }));
/** `w` by `d` tiles from (x0, z0), the way the first-town scenario lays its zone strips. */
const strip = (x0, z0, w, d) =>
  Array.from({ length: w * d }, (_, i) => ({ x: x0 + (i % w), z: z0 + Math.floor(i / w) }));

const session = await openSession(base, { fresh: true, seed: SEED, webgl2: true });
const { page, send } = session;
let exit = 0;
const fail = (why) => {
  console.log(`FAIL: ${why}`);
  exit = 1;
};
try {
  const g = await page.evaluate(() => {
    const r = window.__slimcity.readGrid();
    return { size: r.size, water: Array.from(r.water), height: Array.from(r.height) };
  });
  const N = g.size;
  const dry = (x, z, h0) => !g.water[z * N + x] && Math.abs(g.height[z * N + x] - h0) <= FLAT_M;
  let anchor = null;
  for (let z = REACH.north + 4; z < N - REACH.south - 4 && !anchor; z++)
    for (let x = 4; x < N - ROAD_LENGTH - 4 && !anchor; x++) {
      const h0 = g.height[z * N + x];
      let ok = true;
      for (let dz = -REACH.north; dz <= REACH.south && ok; dz++)
        for (let dx = 0; dx < ROAD_LENGTH && ok; dx++) if (!dry(x + dx, z + dz, h0)) ok = false;
      if (ok) anchor = { x, z };
    }
  if (!anchor) throw new Error('no flat dry ground for the first town');
  const { x: X, z: Z } = anchor;
  console.log('anchor', JSON.stringify(anchor));

  await send('Street', [{ kind: 'buildRoad', tier: TWO_LANE, tiles: rowOf(X, Z, ROAD_LENGTH) }]);
  await send('Power and water', [
    { kind: 'placeBuilding', catalogId: 'wind-turbine', x: X, z: Z - 1, rotation: 0 },
    { kind: 'placeBuilding', catalogId: 'wind-turbine', x: X + 4, z: Z - 1, rotation: 0 },
    { kind: 'placeBuilding', catalogId: 'water-tower', x: X + 6, z: Z - 1, rotation: 0 },
  ]);
  await send('Homes', [{ kind: 'paintZone', zone: ZONE.resLow, tiles: strip(X, Z + 1, 16, 2) }]);
  await send('Industry', [
    { kind: 'paintZone', zone: ZONE.industrial, tiles: strip(X + 16, Z + 1, 16, 2) },
  ]);
  await send('Shops', [
    { kind: 'paintZone', zone: ZONE.comLow, tiles: strip(X + 6, Z - 2, 26, 2) },
  ]);
  const refused = await session.refusals();
  for (const r of refused) fail(`the game refused the town: ${r}`);

  await page.evaluate((s) => window.__slimcity.setSpeed(s), SPEED);
  const started = performance.now();
  let stats = null;
  while (performance.now() - started < timeoutMs) {
    await page.waitForTimeout(POLL_MS);
    stats = await page.evaluate(() => window.__slimcity.getStats());
    if (stats.population > 0) break;
  }
  await page.evaluate(() => window.__slimcity.setSpeed(0));
  const seconds = ((performance.now() - started) / 1000).toFixed(0);
  const after = await page.evaluate(
    ([x0, z0, reach]) => {
      const r = window.__slimcity.readGrid();
      let roads = 0;
      let zoned = 0;
      let buildingTiles = 0;
      for (let x = x0; x < x0 + reach.east; x++)
        for (let z = z0 - reach.north; z <= z0 + reach.south; z++) {
          const i = z * r.size + x;
          if (r.roadTier[i]) roads++;
          if (r.zone[i]) zoned++;
          if (r.buildingId[i]) buildingTiles++;
        }
      return { roads, zoned, buildingTiles };
    },
    [X, Z, REACH],
  );
  console.log(JSON.stringify({ ...after, seconds, tick: stats?.tick }));
  console.log('stats', JSON.stringify(stats));
  if (!stats || stats.population <= 0) fail(`no resident arrived in ${seconds} s`);
  else console.log(`first resident after ${seconds} s: population ${stats.population}`);
  for (const e of session.errors) fail(`page error: ${e}`);
} catch (e) {
  fail(e instanceof Error ? e.message : String(e));
} finally {
  await session.close();
}
process.exit(exit);
