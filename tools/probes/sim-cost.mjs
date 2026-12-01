/** What a frame costs while the sim runs, in a grown town.
 *
 * Grows the town of tests/support/town.ts in the page, stores it as a save, then for each run and
 * each speed reloads that save, frames the oblique view over the town and records a window of
 * frames with the page's cost spans and the worker's log (tools/probes/lib/simcost.mjs). Also
 * takes a CPU-profile window and trace windows (garbage collection) at the speeds named.
 *
 * Usage: node tools/probes/sim-cost.mjs [baseUrl] --tag name [--out dir] [--runs 3] [--seconds 60]
 *        [--speeds 0,1,2,4] [--profile-speed 1 --profile-seconds 30] [--trace-speeds 1,4]
 *        [--settle]   (also records the 30 s after the town loads, paused, with the same split)
 *        [--only-trace]   (only the traced windows: skips the speed table, profile and Dawn runs)
 *        [--churn]        (the speed table and the churn check alone; the churn check, render
 *                         pipelines made a second after 20 s at speeds 1, 2 and 4, runs in every
 *                         mode but --only-trace and should read near zero)
 * A dev server must be running; set SHOTS_DISCRETE_GPU=1 for the discrete card. WebGPU only.
 */
import { mkdirSync, writeFileSync } from 'node:fs';
import { tileCamera } from '../shots/lib/camera.mjs';
import { openSession } from '../shots/lib/session.mjs';
import { growInPage, loadSave } from '../shots/lib/town.mjs';
import {
  analyse,
  countsVersusPipelines,
  gpuHooks,
  record,
  runSuite,
  speedTable,
  summariseProfile,
  waitSettled,
} from './lib/simcost.mjs';

const args = process.argv.slice(2);
const flag = (name, fallback) => {
  const at = args.indexOf(`--${name}`);
  return at >= 0 ? args[at + 1] : fallback;
};
const flagNames = new Set([
  '--tag',
  '--out',
  '--runs',
  '--seconds',
  '--speeds',
  '--profile-speed',
  '--profile-seconds',
  '--trace-speeds',
]);
const base =
  args.find((a, i) => !a.startsWith('--') && !flagNames.has(args[i - 1] ?? '')) ??
  'http://localhost:5271';
const TAG = flag('tag', 'sim-town');
const OUT = flag('out', 'tools/probes/framecost');
const RUNS = Number(flag('runs', 3));
const SECONDS = Number(flag('seconds', 60));
const SPEEDS = flag('speeds', '0,1,2,4').split(',').map(Number);
const PROFILE_SPEED = flag('profile-speed', '1');
const PROFILE_SECONDS = Number(flag('profile-seconds', 30));
const TRACE_SPEEDS = flag('trace-speeds', '1,4').split(',').filter(Boolean).map(Number);
const SETTLE = args.includes('--settle');
const ONLY_TRACE = args.includes('--only-trace');
/** The speed table and the churn check alone: no profile, trace, Dawn or count runs. */
const CHURN = args.includes('--churn');
mkdirSync(OUT, { recursive: true });

const session = await openSession(base, { bloom: true });
const { page } = session;
try {
  await page.addInitScript(gpuHooks);
  const grown = await page.evaluate(growInPage, { interactionTown: true });
  console.log('grown', JSON.stringify(grown));
  const machine = await page.evaluate(async () => {
    const a = (await navigator.gpu.requestAdapter())?.info;
    return {
      adapter: a ? `${a.vendor} ${a.architecture} ${a.description}` : null,
      ua: navigator.userAgent,
    };
  });
  console.log('machine', JSON.stringify(machine));

  const camera = tileCamera(page);
  // Puts the grown town back as saved, frames it, and waits for the page to settle (paused).
  // `settle: false` leaves the load's own work to be recorded.
  const reload = async ({ settle = true } = {}) => {
    await loadSave(session, base, grown.saveId, '');
    const centre = await page.evaluate(() => {
      const b = window.__slimcity.readBuildings();
      return {
        n: b.length,
        x: b.reduce((a, q) => a + q.x, 0) / Math.max(1, b.length),
        z: b.reduce((a, q) => a + q.z, 0) / Math.max(1, b.length),
      };
    });
    await camera(Math.round(centre.x), Math.round(centre.z), 380, 0, 0.7);
    const settleSeconds = settle ? await waitSettled(page) : null;
    if (settle && settleSeconds === null) console.log('WARNING: the page did not settle in 90 s');
    return { ...centre, settleSeconds };
  };

  const result = { tag: TAG, machine, grown, seconds: SECONDS, runs: RUNS, speeds: SPEEDS };
  if (SETTLE) {
    // The 30 s after a load, paused: what the page does while the loaded town settles.
    await reload({ settle: false });
    const rec = await record(page, { speed: 0, seconds: 30, warmMs: 0 });
    result.settleAfterLoad = analyse(rec);
    console.log('settle', JSON.stringify(result.settleAfterLoad.split));
  }
  const first = await reload();
  result.townBuildings = first.n;
  result.settleSeconds = first.settleSeconds;
  console.log('town', JSON.stringify(first));

  result.windows = await runSuite(page, {
    speeds: ONLY_TRACE ? [] : SPEEDS,
    runs: RUNS,
    seconds: SECONDS,
    reload,
    onResult: (a) =>
      console.log(
        'window',
        a.run,
        a.speed,
        JSON.stringify({ ...a.frame, buildings: a.buildings, snaps: a.worker.snapshots }),
      ),
  });

  // The churn check: render pipelines made a second once the page has run 20 s at the speed. A
  // quiet page makes next to none; a mesh laid again every snapshot makes dozens.
  result.churn = [];
  for (const speed of ONLY_TRACE ? [] : [1, 2, 4]) {
    await reload();
    const c = analyse(await record(page, { speed, seconds: 20, warmMs: 20000 }));
    result.churn.push({
      speed,
      pipelinesPerSecond: c.gpu.perSecond,
      topMaterials: c.gpu.topMaterials,
    });
    console.log('churn', speed, c.gpu.perSecond.toFixed(2), 'pipelines/s');
  }

  if (!ONLY_TRACE && !CHURN) {
    await reload();
    const rec = await record(page, {
      speed: Number(PROFILE_SPEED),
      seconds: PROFILE_SECONDS,
      profile: true,
    });
    result.profile = {
      speed: Number(PROFILE_SPEED),
      seconds: PROFILE_SECONDS,
      ...summariseProfile(rec.cpuProfile),
    };
    console.log('profile', JSON.stringify(result.profile.topSelf.slice(0, 5)));
  }

  result.traced = [];
  for (const speed of CHURN ? [] : TRACE_SPEEDS) {
    await reload();
    const traced = await record(page, {
      speed,
      seconds: SECONDS,
      trace: { browser: session.browser },
    });
    const a = analyse(traced);
    result.traced.push(a);
    console.log('traced', speed, JSON.stringify({ ...a.frame, gc: a.gc, long: a.long.byFlag }));
  }

  // The GPU process under a Dawn trace, paused and running, and the frame-by-frame link between a
  // mesh's instance count moving and a render pipeline being made.
  result.dawn = [];
  for (const speed of ONLY_TRACE || CHURN ? [] : [0, 1]) {
    await reload();
    const traced = await record(page, {
      speed,
      seconds: 10,
      trace: { browser: session.browser, categories: ['disabled-by-default-gpu.dawn'] },
    });
    result.dawn.push({ speed, threads: traced.threads, gpu: analyse(traced).gpu });
    console.log('dawn', speed, JSON.stringify(traced.threads.dawn.slice(0, 3)));
  }
  if (!ONLY_TRACE && !CHURN) {
    await reload();
    await page.evaluate(() => window.__slimcity.setSpeed(1));
    await page.waitForTimeout(4000);
    result.countsVersusPipelines = await countsVersusPipelines(page, 60);
    console.log('counts', JSON.stringify(result.countsVersusPipelines));
  }

  writeFileSync(`${OUT}/${TAG}.json`, `${JSON.stringify(result, null, 2)}\n`);
  writeFileSync(
    `${OUT}/${TAG}.md`,
    `# ${TAG}\n\n${machine.adapter}\n\n${speedTable(result.windows)}\n`,
  );
  console.log(speedTable(result.windows));
  console.log('page errors', session.errors.length ? session.errors.slice(0, 5) : 'none');
} finally {
  await session.close();
}
