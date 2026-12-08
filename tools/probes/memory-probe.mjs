/** Where the heap goes as a city grows.
 *
 * A screenshot run died with 314 "Array buffer allocation failed" the moment
 * its city passed 3,600 people, so something allocates faster than the city
 * grows. This samples the JS heap against population and building count at a
 * fixed interval and prints the three side by side, because "it runs out of
 * memory" is not a diagnosis — the shape of the curve is. Linear with buildings
 * is a budget; superlinear, or climbing while the city is static, is a leak.
 *
 * The city is laid in a sandbox with unlimited money on purpose: a 55-tile grid of streets, six
 * coal plants and four civic buildings cost far more than a new game's funds and sit behind
 * milestones, and the curve being measured is size against heap, not the economy. The probe exits
 * 1 when any command is refused, when the powered city never gains a resident, or when the heap
 * cannot be read, so a flat line at zero people is a failure and not a quiet table.
 *
 * Usage: node tools/probes/memory-probe.mjs [url] [seconds]
 */
import { openSession, settle } from '../shots/lib/session.mjs';

const base = process.argv[2] ?? 'http://localhost:5173';
const budget = Number(process.argv[3] ?? 240);

const TWO_LANE = 1;
const ZONES = { resLow: 1, resRow: 6, resMedium: 7, mixed: 8, resHigh: 2 };
const ZONE_COM = 3;
const ZONE_IND = 5;
/** A building's rotation by the side its front faces: the street must be on that side. */
const FACE_NORTH = 2;
const FACE_WEST = 3;

// The session sets the sandbox and unlimited money on and keeps the sim paused until told.
const session = await openSession(base, { seed: 12345, webgl2: true });
const { page } = session;
const b = session.browser;
let allocFailures = 0;
const problems = [];
const fail = (why) => {
  problems.push(why);
  console.log(`FAIL: ${why}`);
};
page.on('pageerror', (e) => {
  if (/allocation failed/i.test(e.message)) allocFailures += 1;
  else console.log('[pageerror]', e.message);
});

const call = (fn, ...a) => page.evaluate(fn, ...a);
const cmd = (l, c) => session.send(l, c);
const stats = () => call(() => window.__slimcity.getStats());

const g = await call(() => {
  const r = window.__slimcity.readGrid();
  // Summarise INSIDE the page: handing 10 full layers across the boundary is
  // itself tens of megabytes, and a probe that perturbs what it measures is
  // worse than no probe.
  return { size: r.size, water: Array.from(r.water), height: Array.from(r.height) };
});
const N = g.size;
const idx = (x, z) => z * N + x;
/**
 * Steepest step in metres between neighbouring tiles of a street. A street on steeper ground is
 * solved as a span that cannot land (BRIDGE_MAX_GRADE is 2 m a tile) and is refused.
 */
const MAX_STEP_M = 1.5;
const steep = (a, b) => Math.abs(g.height[a] - g.height[b]) > MAX_STEP_M;
let A = null;
for (let z = 12; z < N - 62 && !A; z++)
  for (let x = 12; x < N - 62 && !A; x++) {
    const h0 = g.height[idx(x, z)];
    let ok = true;
    for (let line = 0; line <= 54 && ok; line += 6)
      for (let k = 0; k < 54 && ok; k++)
        if (steep(idx(x + k, z + line), idx(x + k + 1, z + line))) ok = false;
        else if (steep(idx(x + line, z + k), idx(x + line, z + k + 1))) ok = false;
    for (let dz = 0; dz < 56 && ok; dz++)
      for (let dx = 0; dx < 56 && ok; dx++) {
        const i = idx(x + dx, z + dz);
        if (g.water[i] || Math.abs(g.height[i] - h0) > 8) ok = false;
      }
    if (ok) A = { x, z };
  }
if (!A) {
  console.log('FAIL: no flat dry ground for the city');
  await b.close();
  process.exit(1);
}
const X = A.x;
const Z = A.z;

const line = (fixed, vary, horiz) =>
  cmd('R', [
    {
      kind: 'buildRoad',
      tier: TWO_LANE,
      tiles: Array.from({ length: 55 }, (_, i) =>
        horiz ? { x: vary + i, z: fixed } : { x: fixed, z: vary + i },
      ),
    },
  ]);
for (let i = 0; i <= 54; i += 6) await line(Z + i, X, true);
for (let i = 0; i <= 54; i += 6) await line(X + i, Z, false);
const ladder = [ZONES.resLow, ZONES.resRow, ZONES.resMedium, ZONES.mixed, ZONES.resHigh];
let block = 0;
for (let bz = 0; bz < 54; bz += 6)
  for (let bx = 0; bx < 54; bx += 6) {
    const ring = Math.min(bx, bz, 48 - bx, 48 - bz) / 6;
    const zone =
      ring >= 2 && block % 3 === 1
        ? ZONE_COM
        : ring >= 2 && block % 3 === 2
          ? ZONE_IND
          : ladder[Math.min(ring, ladder.length - 1)];
    await cmd('Z', [
      {
        kind: 'paintZone',
        zone,
        tiles: Array.from({ length: 25 }, (_, i) => ({
          x: X + bx + 1 + (i % 5),
          z: Z + bz + 1 + Math.floor(i / 5),
        })),
      },
    ]);
    block += 1;
  }
await cmd('U', [
  ...Array.from({ length: 6 }, (_, i) => ({
    kind: 'placeBuilding',
    catalogId: 'coal-plant',
    x: X + 55,
    z: Z + 1 + i * 6,
    rotation: FACE_WEST,
  })),
  // X+55 touches the last road column at X+54, front to the street. At X+60 the tower
  // supplies the city on paper and reaches none of it: powerSupply/waterSupply count every
  // generator whether or not it is connected, so the stats read healthy while
  // nothing is watered and nothing grows.
  ...Array.from({ length: 4 }, (_, i) => ({
    kind: 'placeBuilding',
    catalogId: 'water-tower',
    x: X + 55,
    z: Z + 37 + i * 4,
    rotation: FACE_WEST,
  })),
]);
await cmd('S', [
  { kind: 'placeBuilding', catalogId: 'clinic', x: X + 1, z: Z + 7, rotation: FACE_NORTH },
  { kind: 'placeBuilding', catalogId: 'school', x: X + 13, z: Z + 7, rotation: FACE_NORTH },
  { kind: 'placeBuilding', catalogId: 'police-station', x: X + 7, z: Z + 13, rotation: FACE_NORTH },
  { kind: 'placeBuilding', catalogId: 'fire-station', x: X + 19, z: Z + 13, rotation: FACE_NORTH },
]);
await settle(page);
for (const r of await session.refusals()) fail(`the game refused the city: ${r}`);

const sample = () =>
  call(() => {
    const m = performance.memory;
    const s = window.__slimcity.getStats();
    return {
      heapMB: m ? Math.round(m.usedJSHeapSize / 1048576) : -1,
      limitMB: m ? Math.round(m.jsHeapSizeLimit / 1048576) : -1,
      pop: s.population,
      pwr: Math.round(s.powerDemand) + '/' + Math.round(s.powerSupply),
      wtr: Math.round(s.waterDemand) + '/' + Math.round(s.waterSupply),
    };
  });

await call((x) => window.__slimcity.setSpeed(x), 4);
console.log(' t(s)  pop     heapMB  power MW d/s   water kL d/s  allocFail');
for (let t = 0; t <= budget; t += 10) {
  await page.waitForTimeout(10000);
  const s = await sample();
  console.log(
    `${String(t + 10).padStart(5)}  ${String(s.pop).padStart(6)}  ${String(s.heapMB).padStart(6)}  ${s.pwr.padStart(13)}  ${s.wtr.padStart(13)}  ${String(allocFailures).padStart(9)}`,
  );
  if (allocFailures > 50) {
    console.log('--- allocation failures running away, stopping ---');
    break;
  }
}
const final = await stats().catch(() => null);
console.log('final pop', final ? final.population : 'unreadable');
if (!final) fail('the final stats could not be read');
else if (final.population <= 0) fail('the powered, watered city never gained a resident');
for (const e of session.errors) fail(`page error: ${e}`);
await b.close();
process.exit(problems.length > 0 ? 1 : 0);
