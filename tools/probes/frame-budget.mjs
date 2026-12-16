/** Frame budget: what a Metropolis costs a frame, by day and by night.
 *
 * Builds a SYNTHETIC city by command, not by growth: a grid of two-lane
 * streets over the dry ground of a generated map, then ~10,000 zoned buildings
 * at their catalog footprints in the catalog's real mix (the table below), and
 * one of every ploppable kit with a few of the biggest. The same camera views
 * are read over the empty map first, so the city's cost is a difference. Views
 * 1 to 4 look at the dry ground; 5-water is the default oblique centred on the
 * deepest tile of the largest body of water (found from the tile water mask),
 * so the water surface fills the frame.
 *
 * Frame time is read from requestAnimationFrame deltas with the browser's
 * frame cap off, and the draw calls and triangles of the last frame from the
 * renderer through the dev hook `renderInfo()`. Results land in the out
 * directory as result.json and result.md beside one PNG per view.
 *
 * Usage: node tools/probes/frame-budget.mjs [baseUrl] [--buildings N] [--out dir]
 *        [--seed N] [--frames N] [--generator N] [--webgpu]   (a dev server must be running;
 *        the terrain generator is the first unless one is named; --webgpu runs full Chromium on
 *        the WebGPU backend instead of the headless shell's WebGL2 fallback)
 *
 * Cost mode (dev server only, set SHOTS_DISCRETE_GPU=1 for the discrete card):
 *   --ablate       after the city is built, measure each view with one cost switched off at a
 *                  time, `--runs N` passes (default 3), every case interleaved with the baseline;
 *   --cases a,b    only these cases (see CASES); --views 1-street,3-overview only these views;
 *   --noaa         load the page with antialiasing off (a fresh renderer, so a separate run);
 *   --cell N       load the page with the parked-car and tree cells N chunks a side (dev only);
 *   --census       list the triangles each group submits, the draws each renderer file makes and how
 *                  many instances are in view; `--census-meshes` adds the largest meshes and a row
 *                  for every instanced mesh (thousands of lines);
 *   --ground-census  what the flat ground families (lots, roadsmesh) are made of: triangles and vertices, by facing and by colour, distinct planes, materials (ground-name.json);
 *                  cases `recv-off-<family>` (no shadow taken) and `scale-<r>-fam-<family>` (hidden at pixel ratio r) split a family's cost between pixels and vertices;
 *   --close-shots dir  PNGs of the cost views plus a close civic block and a close mid-rise street;
 *   --order-check family  with --close-shots: each frame again into dir-reversed with that renderer file's meshes drawn in reverse order;
 *   --house-order  with --close-shots: each frame again with the house pools' meshes made again in reverse (dir-houses-reverse) and in order (dir-houses-grown);
 *   --profile      a CPU profile of the main thread over the baseline oblique and street views
 *                  (`--profile-views 3-overview,2-oblique` names others); self and inclusive time;
 *   --profile-hide group:vehicles,fam:transit  hides those for the profile only;
 *   --drift view  the view read 16 times from the settled state, then after suncast-off, post-off, bloom-off and shadows-off are each put back, with whether the post pipelines still draw (drift-name.json);
 *   --drift-cases a,b  the switches `--drift` puts on and back (default the four above);
 *   --case-pixels dir  with `--ablate`: each `--cases` case's frame against base in each view (clouds out, wave clock held; base shot twice), PNGs in dir and pixels-name.json: pixels differing, differing by over 16, the largest 8-connected patch;
 *                  cases `cast-off-<props|roadfurniture|cars|houseparts|kitparts|trees|small>` (or `cast-off-fam+fam`) stop those meshes casting into the sun's shadow map;
 *   --close-pixels  with `--case-pixels`: also the close civic block and close mid-rise street (the `--close-shots` views; `--views` names them 6-close-civic, 7-close-midrise);
 *   --phase t      the day phase every daylight view is read at (default 0.5 noon; 0.3 morning and 0.7 evening put the sun 18 degrees up); use a separate out directory per phase;
 *   --sweep d1,d2  adds the default oblique at each camera distance in metres as a view named 8-sweep-<d> (read by `--views`);
 *   --no-timing    with `--ablate`: skip the timed table (the settle, `--case-pixels` and `--drift` still run);
 *   --exact        run `--cases` in the order given, base only where named; `--case-wait ms` waits that long after a case's switch (default 700; a shadow change recompiles for seconds);
 *   --tag name     names the files written to the out directory (ablate-name.json / .md);
 *   --traffic N    once the city has settled, stand N vehicles on its roads (dev hook fillTraffic).
 *
 * Sim mode (the frame while the sim runs; the browser keeps its own frame pacing; writes `<tag>.json`
 * and `<tag>.md` to the out directory):
 *   --sim          after the build: the 30 s paused settle, one house placed by command and its
 *                  5 s, power and water by command, a `--hold-seconds` (120) check at speed 4 that
 *                  the city stays, then `--sim-speeds` (0,1,2,4) `--sim-runs` (3) times
 *                  `--sim-seconds` (60) each, and a traced window at speed 1;
 *   --sim-profile  also a traced window paused and a 30 s CPU profile paused and running.
 *   --place        after the build, paused: a house, a shop, a five-tile street and a bulldozed
 *                  house by command, `--place-reps` (3) times each, 5 s of frames after each; the
 *                  report lists every frame over 33 ms with its stretches (`<tag>.json`);
 *                  with `--place-profile` each window also carries its CPU profile's functions;
 *                  with `--place-shots dir` a close frame of each placed thing is saved there.
 *   --after-load   after the build: power and water by command, a save, the page loading that save,
 *                  then `--load-seconds` (120) at speed 1; every frame over 100 ms is listed. */
import { mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { hooksReady, tileCamera } from '../shots/lib/camera.mjs';
import { launchBrowser } from '../shots/lib/session.mjs';
import {
  analyse,
  gpuHooks,
  record,
  runSuite,
  profileTotals,
  profileTree,
  slowFrames,
  speedTable,
  summariseProfile,
  waitSettled,
} from './lib/simcost.mjs';
import {
  buildingStands,
  freeRuns,
  giveUtilities,
  placeChecked,
  sendCommand,
  sitesBesideStreets,
  standingNow,
  streetStands,
} from './lib/simcity.mjs';

// --- the mix ----------------------------------------------------------------

/** Share of all buildings per group, and the weight of each kind within the whole
 * residential or commercial or industrial set: the catalog's own `share` figures. */
const MIX = {
  residential: {
    share: 62,
    kinds: {
      detached: 61.1,
      duplex: 1.6,
      fourplex: 1.2,
      townhouse: 1.6,
      multiplex: 0.63,
      garden: 0.3,
      midrise: 0.11,
      tower: 0.07,
      mixed: 1,
    },
  },
  commercial: {
    share: 25,
    kinds: {
      shop: 350,
      strip: 166,
      supermarket: 46,
      restaurant: 286,
      fuel: 123,
      office: 970,
      hotel: 107,
    },
  },
  industrial: {
    share: 13,
    kinds: {
      workshop: 22,
      warehouse: 55,
      factory: 8,
      flex: 9,
      foodplant: 43,
      chemical: 26,
      metals: 6,
      paper: 6,
    },
  },
};
/** Percent of buildings at level 1, 2 and 3. */
const LEVEL_SHARE = [70, 22, 8];
/** Percent of detached homes per lot size. */
const LOT_SHARE = { half: 30, normal: 40, double: 20, estate: 8, acre: 2 };
/** The residential kinds too big for a two-deep strip stand downtown with the commercial. */
const DOWNTOWN_RESIDENTIAL = ['midrise', 'tower', 'mixed'];
/** Extra copies of the biggest ploppables, on top of the one of every kit. */
const EXTRA_KITS = {
  school: 4,
  'middle-school': 2,
  'high-school': 2,
  college: 2,
  hospital: 2,
  'fire-station': 4,
  'police-station': 4,
  'fire-station-district': 2,
  'police-station-district': 2,
};
/** Rows of buildings either side of a street, per district. */
const STRIP_DEPTH = { residential: 2, downtown: 4, industrial: 4 };
/** Tiles left bare around the map edge, and the band along the south edge held back for the kits. */
const MARGIN = 3;
const KIT_ROWS = 14;

// --- arguments --------------------------------------------------------------

const args = process.argv.slice(2);
const flag = (name, fallback) => {
  const at = args.indexOf(`--${name}`);
  return at >= 0 ? args[at + 1] : fallback;
};
const flagValues = new Set([
  '--buildings',
  '--out',
  '--seed',
  '--frames',
  '--generator',
  '--cases',
  '--views',
  '--runs',
  '--tag',
  '--traffic',
  '--cell',
  '--sim-seconds',
  '--sim-speeds',
  '--sim-runs',
  '--hold-seconds',
  '--place-reps',
  '--load-seconds',
  '--place-shots',
  '--close-shots',
  '--order-check',
  '--profile-views',
  '--profile-hide',
  '--drift',
  '--drift-cases',
  '--case-pixels',
  '--bias-sweep',
  '--case-wait',
  '--phase',
  '--sweep',
]);
const base =
  args.find((a, i) => !a.startsWith('--') && !flagValues.has(args[i - 1] ?? '')) ??
  'http://localhost:5173';
const TARGET = Number(flag('buildings', 10000));
const out = flag('out', 'tools/probes/framecost/budget');
const SEED = Number(flag('seed', 7));
const FRAMES = Number(flag('frames', 240));
const GENERATOR = flag('generator', undefined);
const WEBGPU = args.includes('--webgpu');
const ABLATE = args.includes('--ablate');
const NOAA = args.includes('--noaa');
const CENSUS = args.includes('--census');
const CENSUS_MESHES = args.includes('--census-meshes');
/** What the flat ground families (`lots`, `roadsmesh`) are made of: triangles by facing, distinct planes, stacking, materials. */
const GROUND_CENSUS = args.includes('--ground-census');
const CLOSE_SHOTS = flag('close-shots', undefined);
const ORDER_CHECK = flag('order-check', undefined);
const DRIFT = flag('drift', undefined);
const EXACT = args.includes('--exact');
const CASE_WAIT = Number(flag('case-wait', 700));
const HOUSE_ORDER = args.includes('--house-order');
const PROFILE = args.includes('--profile');
/** Counts the render pipelines each pass of a frame sets, per view (the probe's own wrapper slows the frame: counts only). */
const PIPES = args.includes('--pipes');
const RUNS = Number(flag('runs', 3));
const TAG = flag('tag', 'run');
const TRAFFIC = Number(flag('traffic', 0));
const CELL = flag('cell', undefined);
const SIM = args.includes('--sim');
const SIM_PROFILE = args.includes('--sim-profile');
const PLACE = args.includes('--place');
const AFTER_LOAD = args.includes('--after-load');
const LOAD_SECONDS = Number(flag('load-seconds', 120));
const PLACE_REPS = Number(flag('place-reps', 3));
/** Under a CPU profile each window carries its functions by total and self time (the frames run slower). */
const PLACE_PROFILE = args.includes('--place-profile');
/** A folder for a close frame of each placed thing (the frames are for looking, not timing). */
const PLACE_SHOTS = flag('place-shots', undefined);
/** A paused frame under this is calm for the settle wait; a 5,023 city sits near 25 ms. */
const SETTLE_LIMIT_MS = 33;
const SIM_SECONDS = Number(flag('sim-seconds', 60));
const SIM_SPEEDS = flag('sim-speeds', '0,1,2,4').split(',').map(Number);
const SIM_RUNS = Number(flag('sim-runs', 3));
const HOLD_SECONDS = Number(flag('hold-seconds', 120));
const ONLY_CASES = flag('cases', undefined)?.split(',');
const ONLY_VIEWS = flag('views', undefined)?.split(',');
/** The day phase every daylight view is read at (0.5 noon; 0.3 and 0.7 a sun 18 degrees up in the morning and the evening). */
const CLOSE_PIXELS = args.includes('--close-pixels');
const DAY_PHASE = Number(flag('phase', 0.5));
const WARMUP = 30;
mkdirSync(out, { recursive: true });

const catalog = JSON.parse(
  readFileSync(new URL('../../src/data/catalog.json', import.meta.url), 'utf8'),
).buildings;
const byId = new Map(catalog.map((e) => [e.id, e]));
const grown = catalog.filter((e) => !e.id.includes('-lot'));

// --- a seeded stream --------------------------------------------------------

const lcg = (seed) => {
  let s = seed >>> 0;
  return () => {
    s = (Math.imul(s, 1664525) + 1013904223) >>> 0;
    return s / 4294967296;
  };
};
const pickWeighted = (rng, pairs) => {
  const total = pairs.reduce((a, [, w]) => a + w, 0);
  let r = rng() * total;
  for (const [item, w] of pairs) {
    r -= w;
    if (r < 0) return item;
  }
  return pairs[pairs.length - 1][0];
};

// --- choosing what stands in a strip ---------------------------------------

/** Every kind in the mix with its weight in percent of ALL buildings, by district. */
function districtKinds(district) {
  const out = [];
  const residentialTotal = Object.values(MIX.residential.kinds).reduce((a, b) => a + b, 0);
  const resWeight = (kind) =>
    (MIX.residential.share * MIX.residential.kinds[kind]) / residentialTotal;
  const groupOf = (group) => {
    const total = Object.values(MIX[group].kinds).reduce((a, b) => a + b, 0);
    return Object.entries(MIX[group].kinds).map(([kind, w]) => ({
      category: group === 'residential' ? 'res' : group === 'commercial' ? 'com' : 'ind',
      kind,
      weight: (MIX[group].share * w) / total,
    }));
  };
  if (district === 'residential') {
    for (const k of Object.keys(MIX.residential.kinds)) {
      if (!DOWNTOWN_RESIDENTIAL.includes(k))
        out.push({ category: 'res', kind: k, weight: resWeight(k) });
    }
  } else if (district === 'downtown') {
    out.push(...groupOf('commercial'));
    for (const k of DOWNTOWN_RESIDENTIAL)
      out.push({ category: 'res', kind: k, weight: resWeight(k) });
  } else {
    out.push(...groupOf('industrial'));
  }
  return out;
}

const districtShare = (district) => districtKinds(district).reduce((a, k) => a + k.weight, 0) / 100;

/** The catalog entry for one building: kind, level and, for a detached home, lot size, that fits a strip `depth` rows deep. */
function chooseEntry(rng, kinds, depth) {
  for (let attempt = 0; attempt < 40; attempt++) {
    const k = pickWeighted(
      rng,
      kinds.map((x) => [x, x.weight]),
    );
    const level = pickWeighted(rng, [
      [1, LEVEL_SHARE[0]],
      [2, LEVEL_SHARE[1]],
      [3, LEVEL_SHARE[2]],
    ]);
    const fits = grown.filter(
      (e) =>
        e.category === k.category &&
        e.kind === k.kind &&
        e.level === level &&
        e.footprint.d <= depth,
    );
    if (fits.length === 0) continue;
    if (k.kind !== 'detached') return fits[Math.floor(rng() * fits.length)];
    const lots = Object.entries(LOT_SHARE).filter(([lot]) => fits.some((e) => e.lot === lot));
    const lot = pickWeighted(rng, lots);
    const ofLot = fits.filter((e) => e.lot === lot);
    return ofLot[Math.floor(rng() * ofLot.length)];
  }
  return null;
}

// --- planning the city ------------------------------------------------------

/**
 * Packs one district's strips with buildings until `target` stand or the strips
 * run out. Streets run east-west every `2 * depth + 1` rows from `zTop`; a strip
 * is the `depth` rows beside one street, so every building touches a street.
 * `free(x, z)` is whether a tile is dry and unclaimed; the packer claims what it uses.
 */
function packDistrict(name, x0, x1, zTop, zBottom, target, seedSalt, free, claim) {
  const depth = STRIP_DEPTH[name];
  const rng = lcg(0x9e3779b9 + seedSalt);
  const kinds = districtKinds(name);
  const placements = [];
  const streets = [];
  const spacing = 2 * depth + 1;
  for (
    let street = zTop;
    street + spacing <= zBottom && placements.length < target;
    street += spacing
  ) {
    streets.push(street);
    const next = street + spacing;
    for (const north of [true, false]) {
      let x = x0 + 1;
      while (x < x1 - 1 && placements.length < target) {
        const entry = chooseEntry(rng, kinds, depth);
        if (!entry) break;
        const { w, d } = entry.footprint;
        if (x + w > x1 - 1) break;
        const z = north ? street + 1 : next - d;
        let open = true;
        for (let dz = 0; dz < d && open; dz++)
          for (let dx = 0; dx < w && open; dx++) if (!free(x + dx, z + dz)) open = false;
        if (!open) {
          x += 1;
          continue;
        }
        for (let dz = 0; dz < d; dz++) for (let dx = 0; dx < w; dx++) claim(x + dx, z + dz);
        placements.push({ catalogId: entry.id, x, z, rotation: 0, district: name });
        x += w;
      }
    }
    if (street + spacing > zBottom - 1) break;
  }
  return { placements, streets, spacing };
}

/** Which tiles are dry, in bounds and unclaimed, starting from the tiles `taken` already holds. */
function occupancy(water, N, taken) {
  const used = taken ? Uint8Array.from(taken) : new Uint8Array(N * N);
  return {
    free: (x, z) =>
      x >= MARGIN &&
      z >= MARGIN &&
      x < N - MARGIN &&
      z < N - MARGIN &&
      !water[z * N + x] &&
      !used[z * N + x],
    claim: (x, z) => {
      used[z * N + x] = 1;
    },
    used,
  };
}

/** Sites every kit before the districts claim the ground: shore kits on the first shore that fits, the rest in a band along the south edge, biggest first. A kit that stands only beside rail gets a run of track along its south edge, claimed with it. */
function planKits(water, N, ids) {
  const occ = occupancy(water, N);
  const area = (id) => byId.get(id).footprint.w * byId.get(id).footprint.d;
  const wetKit = (id) => byId.get(id).requiresAdjacent === 'water';
  const railKit = (id) => byId.get(id).requiresAdjacent === 'rail';
  const sorted = [...ids].sort(
    (a, b) => Number(wetKit(b)) - Number(wetKit(a)) || area(b) - area(a),
  );
  const placements = [];
  const misses = [];
  const rails = [];
  for (const id of sorted) {
    const { w, d } = byId.get(id).footprint;
    const shore = wetKit(id);
    const site = siteFor(occ, water, N, w, d, shore, shore ? MARGIN + 1 : N - MARGIN - KIT_ROWS);
    if (!site) {
      misses.push(id);
      continue;
    }
    if (railKit(id)) {
      const track = [site.z + d, site.z - 1].find((z) => {
        for (let dx = -1; dx <= w; dx++) if (!occ.free(site.x + dx, z)) return false;
        return true;
      });
      if (track === undefined) {
        misses.push(id);
        continue;
      }
      const tiles = [];
      for (let dx = -1; dx <= w; dx++) {
        occ.claim(site.x + dx, track);
        tiles.push({ x: site.x + dx, z: track });
      }
      rails.push(tiles);
    }
    for (let dz = 0; dz < d; dz++)
      for (let dx = 0; dx < w; dx++) occ.claim(site.x + dx, site.z + dz);
    placements.push({ catalogId: id, x: site.x, z: site.z, rotation: 0, district: 'kit' });
  }
  return { placements, misses, rails, used: occ.used };
}

/** Lays out all three districts side by side, each as narrow as it can be and still hold its share. */
function planCity(water, N, total, kitSites) {
  const zTop = MARGIN;
  const zBottom = N - MARGIN - KIT_ROWS;
  const make = () => occupancy(water, N, kitSites.used);
  const districts = [];
  const margin = MARGIN;
  let x0 = margin;
  const order = ['residential', 'downtown', 'industrial'];
  for (const [i, name] of order.entries()) {
    const target = Math.round(total * districtShare(name));
    const last = i === order.length - 1;
    const room = N - margin - x0;
    const remaining = order.slice(i).reduce((a, n) => a + districtShare(n), 0);
    let lo = 8;
    let hi = Math.min(room, Math.ceil((room * districtShare(name)) / remaining));
    if (!last) {
      while (lo < hi) {
        const mid = (lo + hi) >> 1;
        const probe = make();
        const got = packDistrict(
          name,
          x0,
          x0 + mid,
          zTop,
          zBottom,
          target,
          i,
          probe.free,
          probe.claim,
        );
        if (got.placements.length >= target) hi = mid;
        else lo = mid + 1;
      }
    } else lo = room;
    const x1 = x0 + lo;
    districts.push({ name, x0, x1, target });
    x0 = x1;
  }
  // Pack for real with the final widths, sharing one claim map so the kits can see what is left.
  const shared = make();
  const plan = { districts: [], placements: [], streets: [], shared, N, margin };
  for (const [i, d] of districts.entries()) {
    const got = packDistrict(
      d.name,
      d.x0,
      d.x1,
      zTop,
      zBottom,
      d.target,
      i,
      shared.free,
      shared.claim,
    );
    plan.districts.push({
      ...d,
      placed: got.placements.length,
      streets: got.streets,
      spacing: got.spacing,
    });
    plan.placements.push(...got.placements);
    for (const z of got.streets) plan.streets.push({ x0: d.x0, x1: d.x1, z });
  }
  return plan;
}

/** The wettest tile of the largest 4-connected body of water: the water tile farthest from any dry tile (by steps over the grid), so a view centred on it looks over open water. Null when the map has no water. */
function deepestWater(water, N) {
  const body = new Int32Array(N * N).fill(-1);
  const sizes = [];
  const stack = [];
  for (let start = 0; start < N * N; start++) {
    if (!water[start] || body[start] >= 0) continue;
    const id = sizes.length;
    let size = 0;
    body[start] = id;
    stack.push(start);
    while (stack.length) {
      const i = stack.pop();
      size++;
      const x = i % N;
      const z = (i - x) / N;
      for (const [nx, nz] of [
        [x + 1, z],
        [x - 1, z],
        [x, z + 1],
        [x, z - 1],
      ]) {
        if (nx < 0 || nz < 0 || nx >= N || nz >= N) continue;
        const n = nz * N + nx;
        if (water[n] && body[n] < 0) {
          body[n] = id;
          stack.push(n);
        }
      }
    }
    sizes.push(size);
  }
  if (sizes.length === 0) return null;
  const largest = sizes.indexOf(Math.max(...sizes));
  // Steps from the nearest dry tile, by breadth-first sweep; water meeting the map edge is open sea, not a shore.
  const dist = new Int32Array(N * N).fill(-1);
  let frontier = [];
  for (let i = 0; i < N * N; i++) {
    const x = i % N;
    const z = (i - x) / N;
    if (body[i] !== largest) continue;
    const inland = x > 0 && z > 0 && x < N - 1 && z < N - 1;
    if (inland && [i + 1, i - 1, i + N, i - N].some((n) => body[n] !== largest)) {
      dist[i] = 1;
      frontier.push(i);
    }
  }
  let best = frontier[0] ?? body.indexOf(largest);
  let depth = 1;
  while (frontier.length) {
    best = frontier[0];
    const next = [];
    for (const i of frontier) {
      const x = i % N;
      for (const n of [x < N - 1 ? i + 1 : -1, x > 0 ? i - 1 : -1, i + N, i - N]) {
        if (n >= 0 && n < N * N && body[n] === largest && dist[n] < 0) {
          dist[n] = depth + 1;
          next.push(n);
        }
      }
    }
    frontier = next;
    depth++;
  }
  return { x: best % N, z: (best - (best % N)) / N, tiles: sizes[largest] };
}

/** Runs of consecutive dry tiles along a row or column, cut to chunks short enough that one refusal costs little. */
function roadRuns(plan, water) {
  const { N } = plan;
  const runs = [];
  const CHUNK = 24;
  const dry = (x, z) => !water[z * N + x];
  const cut = (tiles) => {
    for (let i = 0; i < tiles.length; i += CHUNK) {
      const slice = tiles.slice(i, i + CHUNK + 1);
      if (slice.length >= 2) runs.push(slice);
    }
  };
  for (const s of plan.streets) {
    let run = [];
    for (let x = s.x0; x < s.x1; x++) {
      if (dry(x, s.z)) run.push({ x, z: s.z });
      else {
        cut(run);
        run = [];
      }
    }
    cut(run);
  }
  // A street down each district's west edge ties its rows together.
  for (const d of plan.districts) {
    if (d.streets.length === 0) continue;
    const zEnd = d.streets[d.streets.length - 1];
    let run = [];
    for (let z = d.streets[0]; z <= zEnd; z++) {
      if (dry(d.x0, z)) run.push({ x: d.x0, z });
      else {
        cut(run);
        run = [];
      }
    }
    cut(run);
  }
  return runs;
}

/** The first free rectangle with a one-tile apron, scanning rows from `zFrom`; a shore kit wants water orthogonally beside it and needs no apron. */
function siteFor(occ, water, N, w, d, shore, zFrom) {
  const clear = (x, z) => occ.free(x, z);
  const wet = (x, z) => x >= 0 && z >= 0 && x < N && z < N && water[z * N + x] === 1;
  for (let z = zFrom; z < N - MARGIN - d - 1; z++) {
    for (let x = MARGIN + 1; x < N - MARGIN - w - 1; x++) {
      let ok = true;
      for (let dz = -1; dz <= d && ok; dz++)
        for (let dx = -1; dx <= w && ok; dx++) {
          const inside = dx >= 0 && dz >= 0 && dx < w && dz < d;
          if ((inside || !shore) && !clear(x + dx, z + dz)) ok = false;
        }
      if (!ok) continue;
      if (shore) {
        let touches = false;
        for (let k = 0; k < w; k++) touches ||= wet(x + k, z - 1) || wet(x + k, z + d);
        for (let k = 0; k < d; k++) touches ||= wet(x - 1, z + k) || wet(x + w, z + k);
        if (!touches) continue;
      }
      return { x, z };
    }
  }
  return null;
}

// --- the page ---------------------------------------------------------------

const browser = await launchBrowser(WEBGPU, [
  // The sim mode measures the frame a player gets, so it keeps the browser's own frame pacing.
  ...(SIM || PLACE || AFTER_LOAD ? [] : ['--disable-gpu-vsync', '--disable-frame-rate-limit']),
  // Timestamp queries are an unsafe-API feature in Chromium; the cost mode reads GPU time from them.
  ...(ABLATE || CENSUS || PROFILE
    ? ['--enable-webgpu-developer-features', '--enable-dawn-features=allow_unsafe_apis']
    : []),
]);
const page = await browser.newPage({ viewport: { width: 1280, height: 800 } });
const errors = [];
page.on('pageerror', (e) => errors.push(e.message));
page.on('console', (m) => {
  if (m.type() === 'error') errors.push(m.text());
});
// The cost mode counts the buffer writes the page makes: calls, bytes and the time inside the call.
if (ABLATE || CENSUS || PROFILE)
  await page.addInitScript(() => {
    window.__upload = { calls: 0, bytes: 0, ms: 0 };
    if (typeof GPUQueue === 'undefined') return;
    const write = GPUQueue.prototype.writeBuffer;
    GPUQueue.prototype.writeBuffer = function (buffer, offset, data, ...rest) {
      const t = performance.now();
      const result = write.call(this, buffer, offset, data, ...rest);
      window.__upload.ms += performance.now() - t;
      window.__upload.calls++;
      window.__upload.bytes += data.byteLength ?? 0;
      return result;
    };
  });
if (SIM || PLACE || AFTER_LOAD) await page.addInitScript(gpuHooks);
// A pass is recorded when it ends: the draws it made, the pipeline sets, the distinct pipelines among them, and the order of the first 400 sets. `__pipes.last` holds the newest frame's passes.
if (PIPES)
  await page.addInitScript(() => {
    if (typeof GPUCommandEncoder === 'undefined') return;
    const live = new WeakMap();
    const ids = new WeakMap();
    let next = 1;
    window.__pipes = { frame: [], on: false };
    const begin = GPUCommandEncoder.prototype.beginRenderPass;
    GPUCommandEncoder.prototype.beginRenderPass = function (...a) {
      const pass = begin.apply(this, a);
      live.set(pass, {
        draws: 0,
        sets: 0,
        distinct: new Set(),
        order: [],
        label: a[0]?.label ?? '',
      });
      return pass;
    };
    const count = (name) => {
      const original = GPURenderPassEncoder.prototype[name];
      GPURenderPassEncoder.prototype[name] = function (...a) {
        const rec = live.get(this);
        if (rec) rec.draws++;
        return original.apply(this, a);
      };
    };
    for (const n of ['draw', 'drawIndexed', 'drawIndirect', 'drawIndexedIndirect']) count(n);
    const setPipeline = GPURenderPassEncoder.prototype.setPipeline;
    GPURenderPassEncoder.prototype.setPipeline = function (pipeline) {
      const rec = live.get(this);
      if (rec) {
        if (!ids.has(pipeline)) ids.set(pipeline, next++);
        const id = ids.get(pipeline);
        rec.sets++;
        rec.distinct.add(id);
        if (rec.order.length < 400) rec.order.push(id);
      }
      return setPipeline.call(this, pipeline);
    };
    const end = GPURenderPassEncoder.prototype.end;
    GPURenderPassEncoder.prototype.end = function () {
      const rec = live.get(this);
      if (rec && window.__pipes.on) {
        window.__pipes.frame.push({
          draws: rec.draws,
          sets: rec.sets,
          distinct: rec.distinct.size,
          order: rec.order,
        });
      }
      return end.call(this);
    };
    // The passes of one frame: those that end between two animation-frame callbacks (the game submits many times a frame).
    window.__pipes.capture = () =>
      new Promise((resolve) => {
        requestAnimationFrame(() => {
          window.__pipes.frame = [];
          window.__pipes.on = true;
          requestAnimationFrame(() => {
            window.__pipes.on = false;
            resolve(window.__pipes.frame);
          });
        });
      });
  });
await page.addInitScript(
  ([session]) => {
    try {
      sessionStorage.setItem('slimcity.session', JSON.stringify(session));
      localStorage.setItem(
        'slimcity.settings',
        JSON.stringify({ sandboxUnlockAll: true, unlimitedMoney: true }),
      );
    } catch (e) {
      void e;
    }
  },
  [
    {
      screen: 'playing',
      seed: SEED,
      mode: 'new',
      ...(GENERATOR === undefined ? {} : { generator: Number(GENERATOR) }),
    },
  ],
);

const result = { seed: SEED, target: TARGET, frames: FRAMES };
try {
  const query = [
    NOAA ? 'noaa' : '',
    ABLATE || CENSUS || PROFILE ? 'gputime' : '',
    CELL ? `cell=${CELL}` : '',
  ]
    .filter(Boolean)
    .join('&');
  await page.goto(query ? `${base.replace(/\/$/, '')}/?${query}` : base, {
    waitUntil: 'domcontentloaded',
  });
  await page.waitForSelector('#viewport canvas', { timeout: 60000 });
  await hooksReady(page);
  await page.evaluate(() => {
    window.__slimcity.cmd('Sandbox', [{ kind: 'setSandbox', on: true }]);
    window.__slimcity.cmd('Money', [{ kind: 'setUnlimitedMoney', on: true }]);
    window.__slimcity.setSpeed(0);
    window.__slimcity.setDayT(0.5);
  });
  await page.waitForTimeout(1500);

  result.machine = await page.evaluate(async () => {
    const info = { userAgent: navigator.userAgent, cores: navigator.hardwareConcurrency };
    try {
      const adapter = await navigator.gpu?.requestAdapter();
      const a = adapter?.info;
      info.webgpuAdapter = a
        ? {
            vendor: a.vendor,
            architecture: a.architecture,
            device: a.device,
            description: a.description,
          }
        : null;
    } catch (e) {
      info.webgpuAdapter = `unavailable: ${String(e)}`;
    }
    const gl = document.createElement('canvas').getContext('webgl2');
    const ext = gl?.getExtension('WEBGL_debug_renderer_info');
    info.webglRenderer = ext ? gl.getParameter(ext.UNMASKED_RENDERER_WEBGL) : null;
    info.webglVendor = ext ? gl.getParameter(ext.UNMASKED_VENDOR_WEBGL) : null;
    info.devicePixelRatio = window.devicePixelRatio;
    return info;
  });
  console.log('machine', JSON.stringify(result.machine));

  const grid = await page.evaluate(() => window.__slimcity.readGrid());
  const N = grid.size;
  const water = Uint8Array.from(grid.water);
  const tier = await page.evaluate(
    async () => (await import('/src/shared/types.ts')).RoadTier.TwoLane,
  );
  const railTier = await page.evaluate(
    async () => (await import('/src/shared/types.ts')).RoadTier.RailTrack,
  );
  const kitIds = await page.evaluate(
    async () => (await import('/src/render/utilitykits.ts')).UTILITY_KIT_CATALOG_IDS,
  );

  // --- plan, before anything is built, so the views can be fixed on it ---
  const kitOrder = [...kitIds];
  for (const [id, copies] of Object.entries(EXTRA_KITS))
    for (let i = 0; i < copies; i++) kitOrder.push(id);
  const kits = planKits(water, N, kitOrder);
  const kitPlacements = kits.placements;
  const kitMisses = kits.misses;
  const plan = planCity(water, N, TARGET, kits);
  const runs = roadRuns(plan, water);
  console.log(
    'plan',
    JSON.stringify(plan.districts.map((d) => [d.name, d.x0, d.x1, d.target, d.placed])),
    'road runs',
    runs.length,
    'kits',
    kitPlacements.length,
    'kit misses',
    JSON.stringify(kitMisses),
  );

  // --- the four views, fixed on the plan ---
  const res = plan.districts[0];
  const down = plan.districts[1];
  const zMid = Math.round(N / 2);
  const resStreet = res.streets.reduce((best, z) =>
    Math.abs(z - zMid) < Math.abs(best - zMid) ? z : best,
  );
  const bounds = plan.districts.reduce(
    (b, d) => ({ x0: Math.min(b.x0, d.x0), x1: Math.max(b.x1, d.x1) }),
    { x0: N, x1: 0 },
  );
  const usedRows = plan.districts.flatMap((d) => d.streets);
  const centre = {
    x: Math.round((bounds.x0 + bounds.x1) / 2),
    z: Math.round((Math.min(...usedRows) + Math.max(...usedRows)) / 2),
  };
  const lake = deepestWater(water, N);
  if (!lake) console.log('no water on this map: the 5-water view is skipped');
  const VIEWS = [
    {
      name: '1-street',
      label: 'street level, residential grid',
      tx: Math.round((res.x0 + res.x1) / 2),
      tz: resStreet,
      distance: 40,
      yaw: Math.PI / 2,
      pitch: 0.12,
      night: false,
    },
    {
      name: '2-oblique',
      label: 'default oblique, mixed block',
      tx: down.x0,
      tz: zMid,
      distance: 380,
      yaw: 0,
      pitch: 0.7,
      night: false,
    },
    {
      name: '3-overview',
      label: 'high overview, whole city',
      tx: centre.x,
      tz: centre.z,
      distance: 3000,
      yaw: 0,
      pitch: 1.1,
      night: false,
    },
    {
      name: '4-oblique-night',
      label: 'default oblique at night',
      tx: down.x0,
      tz: zMid,
      distance: 380,
      yaw: 0,
      pitch: 0.7,
      night: true,
    },
    ...(lake
      ? [
          {
            name: '5-water',
            label: 'default oblique over the largest body of water',
            tx: lake.x,
            tz: lake.z,
            distance: 380,
            yaw: 0,
            pitch: 0.7,
            night: false,
          },
        ]
      : []),
  ];
  // `--sweep d1,d2` adds the default oblique again at each of those camera distances (metres), named 8-sweep-<d>.
  for (const d of (flag('sweep', '') || '').split(',').filter(Boolean).map(Number))
    VIEWS.push({
      name: `8-sweep-${d}`,
      label: `default oblique at ${d} m`,
      tx: down.x0,
      tz: zMid,
      distance: d,
      yaw: 0,
      pitch: 0.7,
      night: false,
    });
  result.views = VIEWS.map(({ name, label, tx, tz, distance }) => ({
    name,
    label,
    tx,
    tz,
    distance,
  }));

  const camera = tileCamera(page);
  const measurePaced = (frames) =>
    page.evaluate(
      ([frames, warm]) =>
        new Promise((resolve) => {
          window.__slimcity.takeFrameJs();
          const dts = [];
          let last = performance.now();
          const tick = (now) => {
            dts.push(now - last);
            last = now;
            if (dts.length < frames + warm) requestAnimationFrame(tick);
            else {
              const timed = dts.slice(warm);
              const s = [...timed].sort((a, b) => a - b);
              const median = s[Math.floor(s.length * 0.5)];
              // Where in the run the frames over twice the median fell: a periodic stall and a slow start look different here.
              const slowAt = timed.flatMap((d, i) => (d > 2 * median ? [i] : []));
              // A GPU-bound run lets the CPU queue frames ahead and then stall, so single-frame deltas alternate fast and slow while their average is the true cost; the 95th percentile of eight-frame averages is the stall-free read of the slow end.
              const windows = [];
              for (let i = 0; i + 8 <= timed.length; i += 8) {
                windows.push(timed.slice(i, i + 8).reduce((a, b) => a + b, 0) / 8);
              }
              windows.sort((a, b) => a - b);
              const mean = s.reduce((a, b) => a + b, 0) / s.length;
              const info = window.__slimcity.renderInfo();
              // Main-thread time of the frame callback and of the render call inside it, over the frames just timed.
              const js = window.__slimcity.takeFrameJs();
              const meanOf = (list) =>
                list.length ? list.reduce((a, b) => a + b, 0) / list.length : 0;
              resolve({
                jsFrameMs: meanOf(js.frame.slice(-timed.length)),
                jsRenderMs: meanOf(js.render.slice(-timed.length)),
                meanMs: mean,
                p50Ms: s[Math.floor(s.length * 0.5)],
                p95Ms: s[Math.floor(s.length * 0.95)],
                frames: s.length,
                slowAt,
                p95Of8Ms: windows[Math.floor(windows.length * 0.95)],
                drawCalls: info.drawCalls,
                triangles: info.triangles,
              });
            }
          };
          requestAnimationFrame(tick);
        }),
      [frames, WARMUP],
    );

  // The page's own frame times, and the GPU's own time per frame from timestamp queries
  // (gpuMs is null where the card gives none).
  const measure = async (frames = FRAMES) => {
    await page.evaluate(() => {
      window.__upload = { calls: 0, bytes: 0, ms: 0 };
    });
    const paced = await measurePaced(frames);
    // Buffer writes the page made during those frames (warm-up included), per frame.
    const up = await page.evaluate(() => window.__upload);
    const drawn = frames + WARMUP;
    const samples = await page.evaluate(() => window.__slimcity.sampleGpuMs(12));
    const sorted = (samples ?? []).sort((a, b) => a - b);
    const post = await page.evaluate(() => window.__slimcity.postActive?.() ?? null);
    return {
      ...paced,
      post,
      gpuMs: sorted.length ? sorted[sorted.length >> 1] : null,
      uploadMs: up.ms / drawn,
      uploadMB: up.bytes / drawn / 1048576,
      uploadCalls: up.calls / drawn,
    };
  };

  // Every refused placement raises a toast, which would cover the shot.
  const dismissToasts = () =>
    page.evaluate(() => {
      for (let i = 0; i < 100; i++) {
        const buttons = document.querySelectorAll('[aria-label="Dismiss notification"]');
        if (buttons.length === 0) return;
        buttons.forEach((b) => b.click());
      }
    });

  // The pinned phase reaches the lighting with the next sim snapshot, and a paused sim
  // posts one only when a command lands. The sim itself never runs: over a city with no
  // power, water or zones it abandons and clears the buildings within a minute.
  let phase = null;
  const setPhase = async (t) => {
    if (phase === t) return;
    await page.evaluate((day) => {
      window.__slimcity.setDayT(day);
      window.__slimcity.cmd('Phase', [{ kind: 'setUnlimitedMoney', on: true }]);
    }, t);
    await page.waitForTimeout(2000);
    phase = t;
    // The snapshot that carried the phase also replaced the parked traffic.
    if (trafficOn) await page.evaluate((n) => window.__slimcity.fillTraffic(n), TRAFFIC);
  };
  let trafficOn = false;

  const readViews = async (tag) => {
    const rows = [];
    for (const v of VIEWS) {
      await setPhase(v.night ? 0.96 : DAY_PHASE);
      await camera(v.tx, v.tz, v.distance, v.yaw, v.pitch);
      await page.waitForTimeout(2500);
      await dismissToasts();
      await page.waitForTimeout(300);
      await page.screenshot({ path: `${out}/${tag}-${v.name}.png` });
      const m = await measure();
      rows.push({ view: v.name, label: v.label, ...m });
      console.log(tag, v.name, JSON.stringify(m));
    }
    return rows;
  };

  result.baseline = await readViews('baseline');

  // --- build ---
  const started = Date.now();
  const send = async (label, commands) => {
    const CHUNK = 200;
    for (let i = 0; i < commands.length; i += CHUNK) {
      await page.evaluate(
        ([l, list]) => {
          for (const c of list) window.__slimcity.cmd(l, [c]);
        },
        [label, commands.slice(i, i + CHUNK)],
      );
      await page.waitForTimeout(60);
    }
  };
  const settle = async (what, count) => {
    let last = -1;
    let stable = 0;
    const deadline = Date.now() + 15 * 60 * 1000;
    while (stable < 4 && Date.now() < deadline) {
      await page.waitForTimeout(500);
      const now = await count();
      stable = now === last ? stable + 1 : 0;
      last = now;
    }
    console.log('settled', what, last);
    return last;
  };
  const roadTiles = () =>
    page.evaluate(() => window.__slimcity.readGrid().roadTier.filter((t) => t > 0).length);
  const buildingCount = () => page.evaluate(() => window.__slimcity.readBuildings().length);

  await send(
    'Street',
    runs.map((tiles) => ({ kind: 'buildRoad', tier, tiles })),
  );
  // The track a rail station stands beside, laid with the streets so it is there when the station is placed.
  await send(
    'Rail',
    kits.rails.map((tiles) => ({ kind: 'buildRoad', tier: railTier, tiles })),
  );
  const roadCount = await settle('roads', roadTiles);
  const wanted = new Set();
  for (const run of [...runs, ...kits.rails]) for (const t of run) wanted.add(`${t.x},${t.z}`);
  result.roads = { tilesPlanned: wanted.size, tilesBuilt: roadCount };

  const all = [...plan.placements, ...kitPlacements];
  await send(
    'Place',
    all.map((p) => ({
      kind: 'placeBuilding',
      catalogId: p.catalogId,
      x: p.x,
      z: p.z,
      rotation: p.rotation,
    })),
  );
  await settle('buildings', buildingCount);
  result.buildMs = Date.now() - started;

  if (TRAFFIC > 0) {
    result.traffic = await page.evaluate((n) => window.__slimcity.fillTraffic(n), TRAFFIC);
    console.log('traffic', result.traffic, 'vehicles standing on the roads');
    trafficOn = result.traffic > 0;
  }

  const standing = await page.evaluate(() => window.__slimcity.readBuildings());
  if (args.includes('--build-only')) {
    console.log('standing', standing.length, 'of target', TARGET);
    await browser.close();
    process.exit(0);
  }
  if (AFTER_LOAD) {
    // After-load mode: the held city is saved, the page loads that save, and the sim then runs at
    // speed 1 for `--load-seconds`; every frame over 100 ms is listed with its stretches.
    const run = { tag: TAG, target: TARGET, standing: standing.length };
    await camera(VIEWS[1].tx, VIEWS[1].tz, VIEWS[1].distance, VIEWS[1].yaw, VIEWS[1].pitch);
    run.settleSeconds = await waitSettled(page, { maxMs: 120000, limitMs: SETTLE_LIMIT_MS });
    run.utilities = await giveUtilities(page, byId, tier);
    run.settleSeconds2 = await waitSettled(page, { maxMs: 120000, limitMs: SETTLE_LIMIT_MS });
    await page.keyboard.press('Control+s');
    await page.waitForTimeout(8000);
    const saveId = await page.evaluate(async () => {
      const saves = await (await import('/src/app/persist.ts')).listSaves();
      return saves[0]?.id ?? null;
    });
    if (saveId === null) throw new Error('the page stored no save');
    await page.addInitScript(
      ([record]) => {
        try {
          sessionStorage.setItem('slimcity.session', JSON.stringify(record));
        } catch (e) {
          void e;
        }
      },
      [{ screen: 'playing', seed: 0, mode: 'load', saveId }],
    );
    await page.goto(base, { waitUntil: 'domcontentloaded' });
    await page.waitForSelector('#viewport canvas', { timeout: 60000 });
    await hooksReady(page);
    await page.evaluate(() => window.__slimcity.setSpeed(0));
    await page.waitForFunction(() => window.__slimcity.readBuildings().length > 0, null, {
      timeout: 60000,
    });
    const centre = await page.evaluate(() => {
      const b = window.__slimcity.readBuildings();
      return {
        n: b.length,
        x: b.reduce((a, q) => a + q.x, 0) / Math.max(1, b.length),
        z: b.reduce((a, q) => a + q.z, 0) / Math.max(1, b.length),
      };
    });
    run.loaded = centre;
    await camera(Math.round(centre.x), Math.round(centre.z), 380, 0, 0.7);
    run.settleAfterLoad = await waitSettled(page, { maxMs: 120000, limitMs: SETTLE_LIMIT_MS });
    console.log('loaded', JSON.stringify(centre), 'settled in', run.settleAfterLoad);
    const rec = await record(page, { speed: 1, seconds: LOAD_SECONDS, warmMs: 0 });
    const a = analyse(rec);
    run.frame = a.frame;
    run.split = a.split;
    run.buildings = a.buildings;
    run.over100 = slowFrames(rec, 100);
    run.over33 = slowFrames(rec, 33).length;
    run.pipelines = a.gpu.perSecond;
    console.log('after load', JSON.stringify(run.frame), 'over 100 ms:', run.over100.length);
    writeFileSync(`${out}/${TAG}.json`, `${JSON.stringify(run, null, 2)}\n`);
    console.log('page errors', errors.length ? errors.slice(0, 5) : 'none');
    await browser.close();
    process.exit(0);
  }
  if (PLACE) {
    // Place mode: one action by command in the settled, paused city, then 5 s of frames, `--place-reps`
    // times for each of a house, a shop, a five-tile street and a bulldozed house.
    const place = {
      tag: TAG,
      target: TARGET,
      planned: all.length,
      standing: standing.length,
      actions: [],
    };
    const v = VIEWS[1];
    await camera(v.tx, v.tz, v.distance, v.yaw, v.pitch);
    place.settleSeconds = await waitSettled(page, { maxMs: 120000, limitMs: SETTLE_LIMIT_MS });
    console.log('settled after build', place.settleSeconds, 'standing', standing.length);
    const sites = await sitesBesideStreets(page, tier, 1, 2, { stride: 11, limit: 80 });
    const runs = await freeRuns(page, 5, { stride: 5, limit: 30 });
    place.sites = { buildings: sites.length, streets: runs.length };
    let nextSite = 0;
    let nextRun = 0;
    const standingHouses = [];
    // One window: the action runs at its start; `ok` reads the page after the window.
    let rep = 0;
    // With `--place-shots dir`, a close oblique frame of the spot, once the 5 s window has run.
    const shoot = async (name, focus) => {
      if (!PLACE_SHOTS) return;
      mkdirSync(PLACE_SHOTS, { recursive: true });
      // The build's refused placements leave toasts over the scene.
      await page.addStyleTag({ content: '[role=status]{display:none !important}' });
      await camera(focus.x, focus.z, 70, 0.5, 0.85);
      await page.waitForTimeout(2500);
      await page.screenshot({ path: `${PLACE_SHOTS}/${TAG}-${rep}-${name}.png` });
    };
    const window5 = async (name, act, ok, focus) => {
      const settled = await waitSettled(page, { maxMs: 60000, limitMs: SETTLE_LIMIT_MS });
      // The road chunk lays of the window (a dev build keeps them where the page sets this list).
      await page.evaluate(() => {
        globalThis.__roadLays = [];
      });
      const rec = await record(page, {
        speed: 0,
        seconds: 5,
        warmMs: 0,
        during: act,
        profile: PLACE_PROFILE,
      });
      const lays = await page.evaluate(() => globalThis.__roadLays ?? []);
      const stands = await ok();
      if (stands) await shoot(name, focus);
      const row = {
        action: name,
        applied: stands,
        settledBefore: settled !== null,
        frames: analyse(rec).frame,
        over33: slowFrames(rec),
        lays,
        // The snapshots that arrived in the window, on its clock, with their three largest stretches.
        snapshots: rec.cost.spans
          .filter((s) => s.kind === 'snapshot' && s.t0 >= rec.sync)
          .map((s) => ({
            at: Math.round(s.t0 - rec.sync),
            added: s.info?.added,
            updated: s.info?.updated,
            removed: s.info?.removed,
            ms: Math.round(s.ms),
            laps: Object.entries(s.laps)
              .sort((a, b) => b[1] - a[1])
              .slice(0, 3)
              .map(([k, v]) => [k, Math.round(v * 10) / 10]),
          })),
        gap: rec.worker.snaps,
        // The browser's own long-animation-frame entries: what ran, by script, when a frame took over 50 ms.
        loaf: rec.cost.entries
          .filter((e) => e.type === 'long-animation-frame' && e.t0 >= rec.sync)
          .map((e) => ({
            at: Math.round(e.t0 - rec.sync),
            ms: Math.round(e.ms),
            renderStart: Math.round((e.detail?.renderStart ?? 0) - rec.sync),
            blocking: Math.round(e.detail?.blockingDuration ?? 0),
            scripts: (e.detail?.scripts ?? [])
              .filter((s) => s.ms >= 5)
              .map((s) => `${s.invoker}|${s.fn}|${s.url}:${Math.round(s.ms)}`),
          })),
        ...(PLACE_PROFILE
          ? {
              profile: profileTotals(rec.cpuProfile, 120),
              tree: [
                ...profileTree(rec.cpuProfile, 'onSnapshot'),
                ...profileTree(rec.cpuProfile, 'flushDeferred'),
              ],
            }
          : {}),
      };
      place.actions.push(row);
      console.log(
        name,
        stands ? 'ok' : 'REFUSED',
        JSON.stringify({ n: row.frames.frames, max: row.frames.max, over33: row.frames.over33 }),
        JSON.stringify(row.over33.map((f) => f.dt)),
      );
      return stands;
    };
    const placeOne = async (name, catalogId) => {
      for (let tries = 0; tries < 8 && nextSite < sites.length; tries++) {
        const site = sites[nextSite++];
        const cmd = { kind: 'placeBuilding', catalogId, x: site.x, z: site.z, rotation: 0 };
        const stands = await window5(
          name,
          () => sendCommand(page, 'Place', cmd),
          () => buildingStands(page, catalogId, site),
          { x: site.x + 0.5, z: site.z + 1 },
        );
        if (stands) return site;
        place.actions.pop();
      }
      return null;
    };
    for (rep = 0; rep < PLACE_REPS; rep++) {
      const house = await placeOne('house', 'res-normal-1');
      if (house) standingHouses.push(house);
      await placeOne('shop', 'com-shop-2');
      const run = runs[nextRun++];
      if (run) {
        await window5(
          'street',
          () => sendCommand(page, 'Street', { kind: 'buildRoad', tier, tiles: run }),
          () => streetStands(page, run),
          { x: run[2].x + 0.5, z: run[2].z + 0.5 },
        );
      }
      const down = standingHouses.shift();
      if (down) {
        await window5(
          'bulldoze',
          () =>
            sendCommand(page, 'Bulldoze', {
              kind: 'bulldoze',
              tiles: [down, { x: down.x, z: down.z + 1 }],
            }),
          async () => !(await buildingStands(page, 'res-normal-1', down)),
          { x: down.x + 0.5, z: down.z + 1 },
        );
      }
    }
    if (PLACE_SHOTS) {
      // The zonable grid shows only with a zone tool in hand: it must carry the streets and
      // buildings placed while it was hidden.
      await page.evaluate(() => window.__slimcity.setTool('zone.resLow'));
      await camera(VIEWS[1].tx, VIEWS[1].tz, 140, 0.4, 0.9);
      await page.waitForTimeout(2500);
      await page.screenshot({ path: `${PLACE_SHOTS}/${TAG}-zonegrid.png` });
    }
    place.errors = errors.slice(0, 5);
    writeFileSync(`${out}/${TAG}.json`, `${JSON.stringify(place, null, 2)}\n`);
    console.log('page errors', errors.length ? errors.slice(0, 5) : 'none');
    await browser.close();
    process.exit(0);
  }
  if (SIM) {
    // Sim mode: the frame while the sim runs, on this city. The oblique view, the page's own pacing.
    const sim = { tag: TAG, target: TARGET, planned: all.length, standing: standing.length };
    const v = VIEWS[1];
    await camera(v.tx, v.tz, v.distance, v.yaw, v.pitch);
    const save = () => writeFileSync(`${out}/${TAG}.json`, `${JSON.stringify(sim, null, 2)}\n`);

    // 1. The 30 s after the build settles, paused: what the page does while the renderers catch up.
    sim.settleAfterBuild = analyse(await record(page, { speed: 0, seconds: 30, warmMs: 0 }));
    sim.settleSeconds = await waitSettled(page, { maxMs: 120000 });
    console.log(
      'settle after build',
      JSON.stringify(sim.settleAfterBuild.split),
      sim.settleSeconds,
    );

    // 2. One house placed by command in the settled, paused city: the next 5 s of frames.
    const sites = await sitesBesideStreets(page, tier, 1, 2, { stride: 11, limit: 60 });
    let houseAt = null;
    let site = 0;
    const rec = await record(page, {
      speed: 0,
      seconds: 5,
      warmMs: 0,
      during: async () => {
        while (site < sites.length) {
          const s = sites[site++];
          if (await placeChecked(page, 'res-normal-1', s)) {
            houseAt = s;
            return;
          }
        }
      },
    });
    sim.house = {
      placedAt: houseAt,
      ...analyse(rec),
      frameDeltas: rec.cost.spans
        .filter((s) => s.kind === 'frame' && s.t0 >= rec.sync && s.info?.dt > 0)
        .map((s) => Math.round(s.info.dt * 10) / 10),
    };
    console.log('house', JSON.stringify(sim.house.frame), houseAt);
    sim.settleSeconds2 = await waitSettled(page, { maxMs: 120000 });

    // 3. Power and water by command, then the city held at speed 4 for HOLD_SECONDS of wall time.
    sim.utilities = await giveUtilities(page, byId, tier);
    console.log('utilities', JSON.stringify(sim.utilities));
    sim.settleSeconds3 = await waitSettled(page, { maxMs: 120000 });
    sim.hold = { seconds: HOLD_SECONDS, speed: 4, samples: [await standingNow(page)] };
    await page.evaluate(() => window.__slimcity.setSpeed(4));
    for (let t = 10; t <= HOLD_SECONDS; t += 10) {
      await page.waitForTimeout(10000);
      const s = { t, ...(await standingNow(page)) };
      sim.hold.samples.push(s);
      console.log('hold', JSON.stringify(s));
    }
    const first = sim.hold.samples[0];
    const last = sim.hold.samples.at(-1);
    sim.hold.held =
      last.buildings >= 0.97 * first.buildings && last.abandoned <= 0.03 * last.buildings;
    save();
    if (!sim.hold.held) {
      console.log('the city did not hold; stopping', JSON.stringify(last));
      await browser.close();
      process.exit(0);
    }

    // 4. The speeds, interleaved, on the city as it stands; then a traced window at speed 1.
    sim.windows = await runSuite(page, {
      speeds: SIM_SPEEDS,
      runs: SIM_RUNS,
      seconds: SIM_SECONDS,
      onResult: (a) =>
        console.log(
          'window',
          a.run,
          a.speed,
          JSON.stringify({ ...a.frame, buildings: a.buildings }),
        ),
    });
    sim.afterWindows = await standingNow(page);
    save();
    const traced = await record(page, {
      speed: 1,
      seconds: SIM_SECONDS,
      trace: { browser },
    });
    sim.traced = analyse(traced);
    sim.afterTrace = await standingNow(page);
    if (SIM_PROFILE) {
      // The same city paused and running, traced and under a CPU profile: what the page does anyway.
      sim.tracedPaused = analyse(
        await record(page, { speed: 0, seconds: SIM_SECONDS, trace: { browser } }),
      );
      sim.profiles = {};
      for (const speed of [0, 1]) {
        const p = await record(page, { speed, seconds: 30, profile: true });
        sim.profiles[speed] = summariseProfile(p.cpuProfile);
      }
    }
    writeFileSync(`${out}/${TAG}.md`, `# ${TAG}\n\n${speedTable(sim.windows)}\n`);
    save();
    console.log(speedTable(sim.windows));
    console.log('page errors', errors.length ? errors.slice(0, 5) : 'none');
    await browser.close();
    process.exit(0);
  }
  const at = new Set(standing.map((b) => `${b.catalogId}@${b.x},${b.z}`));
  const missing = all.filter((p) => !at.has(`${p.catalogId}@${p.x},${p.z}`));
  const tally = (list) => {
    const t = {};
    for (const p of list) t[p.district] = (t[p.district] ?? 0) + 1;
    return t;
  };
  result.buildings = {
    planned: all.length,
    standing: standing.length,
    refused: missing.length,
    plannedByDistrict: tally(all),
    refusedByDistrict: tally(missing),
    refusedExamples: missing.slice(0, 8).map((p) => `${p.catalogId}@${p.x},${p.z}`),
    kitMisses,
    standingByCatalogId: standing.reduce(
      (m, b) => ((m[b.catalogId] = (m[b.catalogId] ?? 0) + 1), m),
      {},
    ),
  };

  // Whether a placed home got a lot plan (drive, yard, front door): proof the lots draw.
  result.lots = await page.evaluate(() => {
    const homes = window.__slimcity
      .readBuildings()
      .filter((b) => /^res-(half|normal|low|estate|acre)/.test(b.catalogId));
    const sample = homes.filter((_, i) => i % Math.max(1, Math.floor(homes.length / 300)) === 0);
    const planned = sample.filter((b) => window.__slimcity.readHousePlan(b.id) !== null).length;
    return { sampled: sample.length, withLotPlan: planned };
  });
  console.log('buildings', JSON.stringify({ ...result.buildings, standingByCatalogId: undefined }));
  console.log('lots', JSON.stringify(result.lots), 'build ms', result.buildMs);

  // Frame and render-call time every few seconds from the moment the build settles, in the oblique view: the work the renderers still owe a fresh city.
  if (ABLATE || CENSUS || PROFILE) {
    const v = VIEWS[1];
    await setPhase(DAY_PHASE);
    await camera(v.tx, v.tz, v.distance, v.yaw, v.pitch);
    result.settle = [];
    const t0 = Date.now();
    // Read every five seconds or so until the render-call time stops falling (the last three
    // readings within 1.5 ms of each other), at most 120 s.
    while (Date.now() - t0 < 120000) {
      const m = await measure(40);
      const row = {
        secondsAfterBuild: Math.round((Date.now() - t0) / 1000),
        meanMs: m.meanMs,
        jsRenderMs: m.jsRenderMs,
        gpuMs: m.gpuMs,
      };
      result.settle.push(row);
      console.log('settle', JSON.stringify(row));
      const last = result.settle.slice(-3).map((s) => s.jsRenderMs);
      if (last.length === 3 && Math.max(...last) - Math.min(...last) < 1.5) break;
      await page.waitForTimeout(2000);
    }
    result.settleSeconds = Math.round((Date.now() - t0) / 1000);
    console.log('settled flat after', result.settleSeconds, 's');
  }
  await page.waitForTimeout(3000);
  result.city = await readViews('city');
  result.errors = errors.slice(0, 20);
  result.errorCount = errors.length;

  // --- cost mode: one switch off at a time, census, profile ---
  const hook = (fn, ...a) =>
    page.evaluate(([name, params]) => window.__slimcity[name](...params), [fn, a]);
  const defaultRatio = await page.evaluate(() => Math.min(window.devicePixelRatio || 1, 2));
  const hide = (group) => ({
    on: () => hook('setGroupHidden', group, true),
    off: () => hook('setGroupHidden', group, false),
  });
  const GROUPS = [
    'terrain',
    'water',
    'sea',
    'trees',
    'roads',
    'furniture',
    'buildings',
    'lots',
    'vehicles',
    'power',
  ];
  const CASES = {
    base: { on: async () => {}, off: async () => {} },
    'shadows-off': { on: () => hook('setShadows', false), off: () => hook('setShadows', true) },
    'shadow-2048': {
      on: () => hook('setShadows', true, 2048),
      off: () => hook('setShadows', true, 4096),
    },
    'shadow-1024': {
      on: () => hook('setShadows', true, 1024),
      off: () => hook('setShadows', true, 4096),
    },
    'post-off': {
      on: () => hook('setDirectRender', true),
      off: () => hook('setDirectRender', false),
    },
    // The sun's light alone stops casting (the shadow map stays enabled). Any change to the shadow
    // demotes the post pipeline for good, so measure it drawn direct, with and without the shadow.
    'suncast-off': {
      on: () => hook('setSunCasts', false),
      off: () => hook('setSunCasts', true),
    },
    // Drawn direct with the water hidden: what the post pipeline costs once the water's screen read is out of it.
    'direct-nowater': {
      on: async () => {
        await hook('setDirectRender', true);
        await hook('setFamilyHidden', 'water', true);
      },
      off: async () => {
        await hook('setFamilyHidden', 'water', false);
        await hook('setDirectRender', false);
      },
    },
    'direct-shadow': { on: () => hook('setDirectRender', true), off: async () => {} },
    'direct-noshadow': {
      on: async () => {
        await hook('setDirectRender', true);
        await hook('setSunCasts', false);
      },
      off: () => hook('setSunCasts', true),
    },
    'bloom-off': { on: () => hook('setBloom', false), off: () => hook('setBloom', true) },
    'ratio-1': {
      on: () => hook('setPixelRatio', 1),
      off: () => hook('setPixelRatio', defaultRatio),
    },
    'ratio-2': {
      on: () => hook('setPixelRatio', 2),
      off: () => hook('setPixelRatio', defaultRatio),
    },
    'scale-0.75': {
      on: () => hook('setPixelRatio', 0.75 * defaultRatio),
      off: () => hook('setPixelRatio', defaultRatio),
    },
    'scale-0.5': {
      on: () => hook('setPixelRatio', 0.5 * defaultRatio),
      off: () => hook('setPixelRatio', defaultRatio),
    },
    ...Object.fromEntries(GROUPS.map((g) => [`hide-${g}`, hide(g)])),
    // Every group at once: the sky, the post pass and the page's own work are what is left.
    'hide-all': {
      on: async () => {
        for (const g of GROUPS) await hook('setGroupHidden', g, true);
      },
      off: () => hook('showAllGroups'),
    },
  };
  // `fam-a+b` hides every mesh the renderer files a and b added (family names are in the census).
  for (const name of ONLY_CASES ?? []) {
    if (!name.startsWith('fam-')) continue;
    const fams = name.slice(4).split('+');
    CASES[name] = {
      on: async () => {
        for (const f of fams) await hook('setFamilyHidden', f, true);
      },
      off: async () => {
        for (const f of fams) await hook('setFamilyHidden', f, false);
      },
    };
  }
  // The meshes one renderer file added, found by hiding the family and seeing which visible meshes turn off.
  const familyMeshesScript = `(fam) => {
    const h = window.__slimcity;
    const scene = h.sceneForProbe();
    const seen = [];
    scene.traverse((o) => { if (o.isMesh && o.visible) seen.push(o); });
    h.setFamilyHidden(fam, true);
    const mine = seen.filter((o) => !o.visible);
    h.setFamilyHidden(fam, false);
    return mine;
  }`;
  // `recv-off-<family>` stops a family's meshes taking the sun's shadow (a cost split, not a shipped state).
  // `scale-<r>-fam-<family>` is the family hidden at pixel ratio r times the default, to tell pixel cost from vertex cost.
  for (const name of ONLY_CASES ?? []) {
    const recv = /^recv-off-(.+)$/.exec(name);
    if (recv) {
      const set = (on) =>
        page.evaluate(
          ([script, fam, value]) => {
            // eslint-disable-next-line no-eval
            for (const m of (0, eval)(script)(fam)) {
              m.receiveShadow = value;
              m.material.needsUpdate = true;
            }
          },
          [familyMeshesScript, recv[1], on],
        );
      CASES[name] = { on: () => set(false), off: () => set(true) };
    }
    const scaled = /^scale-([0-9.]+)-fam-(.+)$/.exec(name);
    if (scaled) {
      CASES[name] = {
        on: async () => {
          await hook('setPixelRatio', Number(scaled[1]) * defaultRatio);
          await hook('setFamilyHidden', scaled[2], true);
        },
        off: async () => {
          await hook('setFamilyHidden', scaled[2], false);
          await hook('setPixelRatio', defaultRatio);
        },
      };
    }
  }
  // `cast-off-<set>` stops the small things' meshes casting into the sun's shadow map (the sun itself keeps casting, which would demote the post pass); the bodies keep casting.
  const CAST_SETS = {
    props: ['props'],
    roadfurniture: ['roadfurniture'],
    cars: ['parked:cells', 'houses:cells'],
    houseparts: ['houses'],
    kitparts: ['buildingkit'],
    trees: ['trees', 'trees:cells'],
  };
  CAST_SETS.small = Object.values(CAST_SETS).flat();
  for (const name of ONLY_CASES ?? []) {
    const cast = /^cast-off-(.+)$/.exec(name);
    if (!cast) continue;
    const fams = CAST_SETS[cast[1]] ?? cast[1].split('+');
    CASES[name] = {
      on: async () => {
        const n = await page.evaluate(
          ([script, list]) => {
            // eslint-disable-next-line no-eval
            const find = (0, eval)(script);
            window.__castSaved = [];
            for (const fam of list)
              for (const m of find(fam)) {
                window.__castSaved.push([m, m.castShadow]);
                m.castShadow = false;
              }
            return window.__castSaved.length;
          },
          [familyMeshesScript, fams],
        );
        console.log('cast off on', name, n, 'meshes');
      },
      off: () =>
        page.evaluate(() => {
          for (const [m, was] of window.__castSaved ?? []) m.castShadow = was;
          window.__castSaved = [];
        }),
    };
  }
  if (GROUND_CENSUS) {
    // The chunks are still being laid over the frames after a build.
    await page.waitForTimeout(20000);
    const ground = {};
    for (const fam of ['lots', 'roadsmesh']) {
      ground[fam] = await page.evaluate(
        ([script, family]) => {
          // eslint-disable-next-line no-eval
          const meshes = (0, eval)(script)(family);
          const planes = new Map();
          const materials = new Map();
          const cover = new Set();
          const colours = new Map();
          let triangles = 0;
          let up = 0;
          let vertical = 0;
          let planArea = 0;
          let vertices = 0;
          let drawnVertices = 0;
          let castShadow = 0;
          let receiveShadow = 0;
          let indexed = 0;
          let attributes = 0;
          for (const m of meshes) {
            const g = m.geometry;
            const p = g.getAttribute('position');
            vertices += p.count;
            attributes = Math.max(attributes, Object.keys(g.attributes).length);
            if (g.index) indexed++;
            if (m.castShadow) castShadow++;
            if (m.receiveShadow) receiveShadow++;
            const mat = m.material;
            materials.set(mat.id, {
              type: mat.type,
              transparent: mat.transparent,
              alphaTest: mat.alphaTest,
              depthWrite: mat.depthWrite,
              side: mat.side,
            });
            const a = [0, 0, 0];
            const b = [0, 0, 0];
            const c = [0, 0, 0];
            const ix = g.index;
            // The vertex a triangle's corner draws: through the index buffer when there is one.
            const corner = (i) => (ix ? ix.getX(i) : i);
            drawnVertices += ix ? ix.count : p.count;
            const n = (ix ? ix.count : p.count) / 3;
            for (let t = 0; t < n; t++) {
              for (let k = 0; k < 3; k++) {
                const v = [a, b, c][k];
                const at = corner(t * 3 + k);
                v[0] = p.getX(at);
                v[1] = p.getY(at);
                v[2] = p.getZ(at);
              }
              const e1 = [b[0] - a[0], b[1] - a[1], b[2] - a[2]];
              const e2 = [c[0] - a[0], c[1] - a[1], c[2] - a[2]];
              const nx = e1[1] * e2[2] - e1[2] * e2[1];
              const ny = e1[2] * e2[0] - e1[0] * e2[2];
              const nz = e1[0] * e2[1] - e1[1] * e2[0];
              const len = Math.hypot(nx, ny, nz) || 1;
              triangles++;
              if (Math.abs(ny / len) > 0.9) up++;
              else vertical++;
              const area = Math.abs(ny) / 2;
              planArea += area;
              const q = (x) => Math.round(x * 1e3);
              const key = `${q(nx / len)},${q(ny / len)},${q(nz / len)},${q((nx * a[0] + ny * a[1] + nz * a[2]) / len)}`;
              planes.set(key, (planes.get(key) ?? 0) + 1);
              const col = g.getAttribute('color');
              if (col) {
                const ck = [
                  col.getX(corner(t * 3)),
                  col.getY(corner(t * 3)),
                  col.getZ(corner(t * 3)),
                ]
                  .map((v) => v.toFixed(2))
                  .join(',');
                let row = colours.get(ck);
                if (!row) {
                  row = { triangles: 0, areaM2: 0 };
                  colours.set(ck, row);
                }
                row.triangles++;
                row.areaM2 += area;
              }
              // Plan coverage on a 1 m grid by the triangle's centroid cell: stacking is area drawn over area covered.
              if (Math.abs(ny / len) > 0.9)
                cover.add(
                  `${Math.floor((a[0] + b[0] + c[0]) / 3)},${Math.floor((a[2] + b[2] + c[2]) / 3)}`,
                );
            }
          }
          return {
            meshes: meshes.length,
            indexedMeshes: indexed,
            maxAttributes: attributes,
            vertices,
            drawnVertices,
            bufferMB:
              Math.round(
                (meshes.reduce(
                  (s, m) =>
                    s +
                    Object.values(m.geometry.attributes).reduce(
                      (t, a) => t + a.array.byteLength,
                      0,
                    ) +
                    (m.geometry.index ? m.geometry.index.array.byteLength : 0),
                  0,
                ) /
                  1048576) *
                  10,
              ) / 10,
            triangles,
            upFacing: up,
            otherFacing: vertical,
            distinctPlanes: planes.size,
            planAreaM2: Math.round(planArea),
            centroidCells1m: cover.size,
            castShadowMeshes: castShadow,
            receiveShadowMeshes: receiveShadow,
            materials: [...materials.values()],
            // Triangles and plan area by vertex colour (a layer's paint), the largest first.
            byColour: [...colours.entries()]
              .map(([colour, r]) => ({
                colour,
                triangles: r.triangles,
                areaM2: Math.round(r.areaM2),
              }))
              .sort((a, b) => b.triangles - a.triangles)
              .slice(0, 14),
          };
        },
        [familyMeshesScript, fam],
      );
      console.log('ground', fam, JSON.stringify(ground[fam]));
    }
    writeFileSync(`${out}/ground-${TAG}.json`, `${JSON.stringify(ground, null, 2)}\n`);
  }
  // Gives a family's meshes room for 1,025 instances, so their matrices are read as an attribute; cannot be undone, so run it as the only case.
  CASES['enlarge-buildings'] = {
    on: async () => {
      console.log('enlarged meshes', await hook('enlargeFamily', 'buildings', 1025));
      await page.waitForTimeout(5000);
    },
    off: async () => {},
  };
  // `thin-<family>-<n>` keeps every n-th mesh of a family: draws fall, its materials stay.
  for (const name of ONLY_CASES ?? []) {
    const m = /^thin-(.+)-(\d+)$/.exec(name);
    if (!m) continue;
    CASES[name] = {
      on: () => hook('setFamilyThinned', m[1], Number(m[2])),
      off: () => hook('setFamilyThinned', m[1], 1),
    };
  }
  const stat = (xs) => {
    const mean = xs.reduce((a, b) => a + b, 0) / xs.length;
    const sd = Math.sqrt(xs.reduce((a, b) => a + (b - mean) ** 2, 0) / Math.max(1, xs.length - 1));
    return { mean, sd, min: Math.min(...xs), max: Math.max(...xs), n: xs.length };
  };
  const costViews = VIEWS.filter((v) => !ONLY_VIEWS || ONLY_VIEWS.includes(v.name));
  // The renderers lay their chunks over the frames after a build; the first reads include that work, so the cost runs wait it out.
  // The renderers lay their chunks over the frames after a build; the cost runs wait it out.
  if (ABLATE || CENSUS || PROFILE || PIPES || CLOSE_SHOTS || flag('case-pixels', undefined))
    await page.waitForTimeout(20000);

  // The probe views plus a close frame of the kit-heavy civic block and of a mid-rise street, at fixed cameras, for a byte comparison between builds.
  const civic =
    all.find((p) => p.catalogId === 'hospital') ?? all.find((p) => p.district === 'kit');
  const midrise = standing.find((b) => byId.get(b.catalogId)?.kind === 'midrise');
  const closeViews = [
    ...VIEWS,
    ...(civic
      ? [{ name: '6-close-civic', tx: civic.x, tz: civic.z, distance: 110, yaw: 0.5, pitch: 0.6 }]
      : []),
    ...(midrise
      ? [
          {
            name: '7-close-midrise',
            tx: midrise.x,
            tz: midrise.z,
            distance: 70,
            yaw: 0.4,
            pitch: 0.35,
          },
        ]
      : []),
  ];

  if (CLOSE_SHOTS) {
    mkdirSync(CLOSE_SHOTS, { recursive: true });
    // Clouds drift and waves run on the wall clock: a frame is only repeatable with the clouds out and the wave clock held.
    await hook('setFamilyHidden', 'clouds', true);
    await hook('pinWaterClock', 1);
    for (const v of closeViews) {
      await setPhase(v.night ? 0.96 : DAY_PHASE);
      await camera(v.tx, v.tz, v.distance, v.yaw, v.pitch);
      await page.waitForTimeout(3000);
      await dismissToasts();
      await page.waitForTimeout(300);
      await page.screenshot({ path: `${CLOSE_SHOTS}/${v.name}.png` });
      if (ORDER_CHECK) {
        // The same frame with a family hidden and with its draw order reversed, to tell what each one alone is responsible for.
        const variant = async (name, on, off) => {
          await on();
          await page.waitForTimeout(700);
          mkdirSync(`${CLOSE_SHOTS}-${name}`, { recursive: true });
          await page.screenshot({ path: `${CLOSE_SHOTS}-${name}/${v.name}.png` });
          await off();
        };
        await variant(
          'hidden',
          () => hook('setFamilyHidden', ORDER_CHECK, true),
          () => hook('setFamilyHidden', ORDER_CHECK, false),
        );
        await variant(
          'reversed',
          () => hook('reverseFamilyOrder', ORDER_CHECK),
          () => hook('reverseFamilyOrder', ORDER_CHECK),
        );
      }
    }
    if (ORDER_CHECK) {
      // The family after every other mesh of the scene.
      await hook('moveFamilyLast', ORDER_CHECK, true);
      mkdirSync(`${CLOSE_SHOTS}-last`, { recursive: true });
      for (const v of closeViews) {
        await setPhase(v.night ? 0.96 : DAY_PHASE);
        await camera(v.tx, v.tz, v.distance, v.yaw, v.pitch);
        await page.waitForTimeout(3000);
        await dismissToasts();
        await page.screenshot({ path: `${CLOSE_SHOTS}-last/${v.name}.png` });
      }
    }
    if (HOUSE_ORDER) {
      // The house pools' meshes made again in reverse, then again in order: every id changes, the frames must not.
      for (const [name, reverse] of [
        ['houses-reverse', true],
        ['houses-grown', false],
      ]) {
        await hook('regrowHousePools', reverse);
        mkdirSync(`${CLOSE_SHOTS}-${name}`, { recursive: true });
        for (const v of closeViews) {
          await setPhase(v.night ? 0.96 : DAY_PHASE);
          await camera(v.tx, v.tz, v.distance, v.yaw, v.pitch);
          await page.waitForTimeout(3000);
          await dismissToasts();
          await page.screenshot({ path: `${CLOSE_SHOTS}-${name}/${v.name}.png` });
        }
      }
    }
    await hook('setFamilyHidden', 'clouds', false);
    await hook('pinWaterClock', null);
    console.log('close shots in', CLOSE_SHOTS, closeViews.map((v) => v.name).join(' '));
  }

  if (flag('case-pixels', undefined)) {
    // Each case's frame against base, per view, with the clouds out and the wave clock held: pixels that differ (any channel; and by more than 16 of 255) and the largest 8-connected patch of them.
    const dir = flag('case-pixels', undefined);
    mkdirSync(dir, { recursive: true });
    const compare = (a, b) =>
      page.evaluate(
        async ([x, y]) => {
          const load = async (b64) => {
            const bytes = Uint8Array.from(atob(b64), (c) => c.charCodeAt(0));
            const bmp = await createImageBitmap(new Blob([bytes], { type: 'image/png' }));
            const c = new OffscreenCanvas(bmp.width, bmp.height);
            const g = c.getContext('2d');
            g.drawImage(bmp, 0, 0);
            return g.getImageData(0, 0, bmp.width, bmp.height);
          };
          const A = await load(x);
          const B = await load(y);
          const w = A.width;
          const h = A.height;
          const mask = new Uint8Array(w * h);
          let differing = 0;
          let over16 = 0;
          for (let i = 0; i < w * h; i++) {
            let d = 0;
            for (let k = 0; k < 3; k++)
              d = Math.max(d, Math.abs(A.data[i * 4 + k] - B.data[i * 4 + k]));
            if (d > 0) {
              mask[i] = 1;
              differing++;
              if (d > 16) over16++;
            }
          }
          let largest = 0;
          let box = null;
          const stack = [];
          for (let s = 0; s < w * h; s++) {
            if (mask[s] !== 1) continue;
            mask[s] = 2;
            stack.push(s);
            let size = 0;
            let x0 = w;
            let x1 = 0;
            let y0 = h;
            let y1 = 0;
            while (stack.length) {
              const p = stack.pop();
              size++;
              const px = p % w;
              const py = (p - px) / w;
              if (px < x0) x0 = px;
              if (px > x1) x1 = px;
              if (py < y0) y0 = py;
              if (py > y1) y1 = py;
              for (let dy = -1; dy <= 1; dy++)
                for (let dx = -1; dx <= 1; dx++) {
                  const qx = px + dx;
                  const qy = py + dy;
                  if (qx < 0 || qy < 0 || qx >= w || qy >= h) continue;
                  const q = qy * w + qx;
                  if (mask[q] === 1) {
                    mask[q] = 2;
                    stack.push(q);
                  }
                }
            }
            if (size > largest) {
              largest = size;
              box = [x0, y0, x1, y1];
            }
          }
          return { pixels: w * h, differing, over16, largest, box };
        },
        [a, b],
      );
    const shot = async (file) => {
      const buf = await page.screenshot({ path: `${dir}/${file}.png` });
      return buf.toString('base64');
    };
    await hook('setFamilyHidden', 'clouds', true);
    await hook('pinWaterClock', 1);
    const pixels = {};
    // `--close-pixels` adds the close civic block and the close mid-rise street to the views read.
    const pixelViews = CLOSE_PIXELS
      ? closeViews.filter((v) => !ONLY_VIEWS || ONLY_VIEWS.includes(v.name))
      : costViews;
    for (const v of pixelViews) {
      await setPhase(v.night ? 0.96 : DAY_PHASE);
      await camera(v.tx, v.tz, v.distance, v.yaw, v.pitch);
      await page.waitForTimeout(3000);
      await dismissToasts();
      const baseShot = await shot(`${v.name}-base`);
      const again = await shot(`${v.name}-base2`);
      pixels[v.name] = { 'base-repeat': await compare(baseShot, again) };
      for (const name of (ONLY_CASES ?? []).filter((n) => n !== 'base' && n in CASES)) {
        await CASES[name].on();
        await page.waitForTimeout(Math.max(CASE_WAIT, 1500));
        const s = await shot(`${v.name}-${name}`);
        await CASES[name].off();
        await page.waitForTimeout(700);
        pixels[v.name][name] = await compare(baseShot, s);
        console.log('pixels', v.name, name, JSON.stringify(pixels[v.name][name]));
      }
      console.log('pixels', v.name, 'base-repeat', JSON.stringify(pixels[v.name]['base-repeat']));
    }
    await hook('setFamilyHidden', 'clouds', false);
    await hook('pinWaterClock', null);
    writeFileSync(`${out}/pixels-${TAG}.json`, `${JSON.stringify(pixels, null, 2)}\n`);
  }

  if (DRIFT) {
    // The overview read again and again from the settled state, then after each switch is put back: whether a read depends on what was done before it.
    const v = VIEWS.find((x) => x.name === DRIFT);
    await setPhase(v.night ? 0.96 : DAY_PHASE);
    await camera(v.tx, v.tz, v.distance, v.yaw, v.pitch);
    const reads = [];
    const read = async (label) => {
      const m = await measure(60);
      const row = {
        label,
        at: Math.round((Date.now() - t0) / 1000),
        meanMs: m.meanMs,
        jsRenderMs: m.jsRenderMs,
        gpuMs: m.gpuMs,
        draws: m.drawCalls,
        post: m.post,
      };
      reads.push(row);
      console.log('drift', JSON.stringify(row));
    };
    const t0 = Date.now();
    for (let i = 0; i < 16; i++) {
      await read('idle');
      await page.waitForTimeout(3000);
    }
    for (const name of flag('drift-cases', 'suncast-off,post-off,bloom-off,shadows-off').split(
      ',',
    )) {
      await CASES[name].on();
      await page.waitForTimeout(700);
      await read(`${name} on`);
      await CASES[name].off();
      for (let i = 0; i < 4; i++) {
        await page.waitForTimeout(i === 0 ? 700 : 4000);
        await read(`${name} restored ${i}`);
      }
    }
    writeFileSync(`${out}/drift-${TAG}.json`, `${JSON.stringify(reads, null, 2)}\n`);
  }

  if (ABLATE && !args.includes('--no-timing')) {
    const names = (ONLY_CASES ?? Object.keys(CASES)).filter((n) => n in CASES);
    const samples = {};
    const keep = (view, name, m) => {
      const s = (samples[`${view}|${name}`] ??= []);
      s.push(m);
    };
    let seenErrors = errors.length;
    for (let run = 0; run < RUNS; run++) {
      for (const v of costViews) {
        await setPhase(v.night ? 0.96 : DAY_PHASE);
        await camera(v.tx, v.tz, v.distance, v.yaw, v.pitch);
        await page.waitForTimeout(2500);
        await dismissToasts();
        // A `--cases` list that names base more than once, or `--exact`, is run in the order given.
        const order =
          EXACT || names.filter((n) => n === 'base').length > 1
            ? names
            : ['base', ...names.filter((n) => n !== 'base'), 'base'];
        for (const name of order) {
          await CASES[name].on();
          await page.waitForTimeout(CASE_WAIT);
          const m = await measure(Math.min(FRAMES, 120));
          // Draws by pass, after the view tests (the shadow pass counts only meshes still casting).
          const rows = await hook('familyCensus');
          m.mainDraws = rows.reduce((a, r) => a + r.drawnMain, 0);
          m.shadowDraws = rows.reduce((a, r) => a + r.drawnShadow, 0);
          await CASES[name].off();
          // A case that makes the page throw is not a read of the shipped frame: say so as it happens.
          if (errors.length > seenErrors) {
            console.log('page errors during', name, errors.slice(seenErrors, seenErrors + 3));
            seenErrors = errors.length;
          }
          keep(v.name, name, m);
          console.log(
            'run',
            run,
            v.name,
            name,
            JSON.stringify({ mean: m.meanMs, p95: m.p95Ms, post: m.post }),
          );
        }
      }
    }
    const table = {};
    for (const [key, list] of Object.entries(samples)) {
      const [view, name] = key.split('|');
      const last = list[list.length - 1];
      (table[view] ??= {})[name] = {
        meanMs: stat(list.map((m) => m.meanMs)),
        p95Ms: stat(list.map((m) => m.p95Ms)),
        jsFrameMs: stat(list.map((m) => m.jsFrameMs)),
        jsRenderMs: stat(list.map((m) => m.jsRenderMs)),
        gpuMs: stat(list.map((m) => m.gpuMs ?? NaN)),
        uploadMs: stat(list.map((m) => m.uploadMs)),
        uploadMB: stat(list.map((m) => m.uploadMB)),
        uploadCalls: stat(list.map((m) => m.uploadCalls)),
        drawCalls: last.drawCalls,
        mainDraws: last.mainDraws,
        shadowDraws: last.shadowDraws,
        triangles: last.triangles,
        post: last.post,
      };
    }
    result.ablate = {
      runs: RUNS,
      noaa: NOAA,
      defaultRatio,
      buildingsStanding: standing.length,
      settle: result.settle,
      settleSeconds: result.settleSeconds,
      table,
    };
    const lines = [
      `# Ablation (${TAG}, ${standing.length} buildings, ${RUNS} runs${NOAA ? ', no antialiasing' : ''})`,
      '',
      '| View | Case | GPU ms (sd) | js render ms | frame mean ms (sd) | frame p95 ms (sd) | upload ms | upload MB | draw calls | main / shadow draws | triangles | post |',
      '| ---- | ---- | ----------- | ------------ | ------------------ | ----------------- | --------- | --------- | ---------- | ------------------- | --------- | ---- |',
    ];
    for (const [view, cases] of Object.entries(table))
      for (const [name, r] of Object.entries(cases))
        lines.push(
          `| ${view} | ${name} | ${r.gpuMs.mean.toFixed(1)} (${r.gpuMs.sd.toFixed(1)}) | ${r.jsRenderMs.mean.toFixed(1)} | ${r.meanMs.mean.toFixed(1)} (${r.meanMs.sd.toFixed(1)}) | ${r.p95Ms.mean.toFixed(1)} (${r.p95Ms.sd.toFixed(1)}) | ${r.uploadMs.mean.toFixed(1)} | ${r.uploadMB.mean.toFixed(2)} | ${r.drawCalls} | ${r.mainDraws} / ${r.shadowDraws} | ${r.triangles} | ${r.post ? `${r.post.bloom}/${r.post.scene}` : ''} |`,
        );
    writeFileSync(`${out}/ablate-${TAG}.md`, `${lines.join('\n')}\n`);
    writeFileSync(`${out}/ablate-${TAG}.json`, `${JSON.stringify(result.ablate, null, 2)}\n`);
    console.log(lines.join('\n'));
  }

  if (CENSUS) {
    const census = {};
    for (const v of costViews) {
      await setPhase(v.night ? 0.96 : DAY_PHASE);
      await camera(v.tx, v.tz, v.distance, v.yaw, v.pitch);
      await page.waitForTimeout(2500);
      await dismissToasts();
      const rows = await hook('meshCensus');
      const familyRows = await hook('familyCensus');
      const projection = {};
      const OTHERS = [
        'builtins',
        'houses',
        'massing',
        'props',
        'garages',
        'lotgrounds',
        'utilitykits',
      ];
      for (const cell of [0, 320, 640, 1280])
        projection[cell] = {
          bodies: await hook('projectMerge', ['buildings'], cell, true),
          kit: await hook('projectMerge', ['buildingkit'], cell, false),
          others: await hook('projectMerge', OTHERS, cell, false),
        };
      const full = await measure(30);
      // Switching the sun's shadow off and on demotes the post pipeline for the rest of the page's life
      // (the frame is then drawn straight to the canvas), so the draws without the shadow pass are
      // read only on request, and last. The families' drawnMain and drawnShadow give the same split.
      let noShadow = { triangles: null, drawCalls: null };
      if (args.includes('--census-noshadow')) {
        await hook('setShadows', false);
        await page.waitForTimeout(700);
        noShadow = await measure(30);
        await hook('setShadows', true, 4096);
      }
      const byGroup = {};
      for (const r of rows) {
        const g = (byGroup[r.group] ??= {
          meshes: 0,
          instances: 0,
          inView: 0,
          trianglesSubmitted: 0,
          trianglesInView: 0,
          uncullable: 0,
          meshesDrawn: 0,
          instancesDrawn: 0,
          trianglesDrawn: 0,
        });
        g.meshes++;
        g.instances += r.instances;
        g.inView += r.inView;
        g.trianglesSubmitted += r.instances * r.trianglesEach;
        g.trianglesInView += r.inView * r.trianglesEach;
        // A mesh three drops whole is not drawn: only the others submit their instances.
        if (!r.culledWhole) {
          g.meshesDrawn++;
          g.instancesDrawn += r.instances;
          g.trianglesDrawn += r.instances * r.trianglesEach;
        }
        if (!r.frustumCulled) g.uncullable++;
      }
      const top = rows
        .map((r) => ({ ...r, submitted: r.instances * r.trianglesEach }))
        .sort((a, b) => b.submitted - a.submitted)
        .slice(0, 8);
      census[v.name] = {
        rendererTriangles: full.triangles,
        rendererTrianglesNoShadow: noShadow.triangles,
        drawCalls: full.drawCalls,
        drawCallsNoShadow: noShadow.drawCalls,
        families: familyRows,
        projection,
        sceneMeshes: rows.length,
        sceneTriangles: rows.reduce((a, r) => a + r.instances * r.trianglesEach, 0),
        sceneTrianglesInView: rows.reduce((a, r) => a + r.inView * r.trianglesEach, 0),
        byGroup,
        // The per-mesh lists run to thousands of lines: only on request.
        ...(CENSUS_MESHES && {
          top,
          instancedRows: rows
            .filter((r) => r.instanced && r.instances > 0)
            .map((r) => [
              r.group,
              r.instances,
              r.trianglesEach,
              r.inView,
              r.culledWhole ? 1 : 0,
              r.castsShadow ? 1 : 0,
              r.bufferBytes ?? 0,
            ]),
        }),
        instanceBufferMB: rows.reduce((a, r) => a + (r.bufferBytes ?? 0), 0) / 1048576,
      };
      console.log('census', v.name, JSON.stringify(census[v.name]));
    }
    result.census = census;
    writeFileSync(`${out}/census-${TAG}.json`, `${JSON.stringify(census, null, 2)}\n`);
  }

  if (PIPES) {
    const pipes = {};
    for (const v of costViews) {
      await setPhase(v.night ? 0.96 : DAY_PHASE);
      await camera(v.tx, v.tz, v.distance, v.yaw, v.pitch);
      await page.waitForTimeout(3000);
      await dismissToasts();
      const passes = await page.evaluate(() => window.__pipes.capture());
      pipes[v.name] = passes.map((p) => ({
        draws: p.draws,
        sets: p.sets,
        distinct: p.distinct,
        order: p.order,
      }));
      console.log(
        'pipes',
        v.name,
        JSON.stringify({
          passes: passes.length,
          draws: passes.reduce((a, p) => a + p.draws, 0),
          sets: passes.reduce((a, p) => a + p.sets, 0),
          big: passes.filter((p) => p.draws > 10).map((p) => [p.draws, p.sets, p.distinct]),
        }),
      );
    }
    result.pipes = pipes;
    writeFileSync(`${out}/pipes-${TAG}.json`, `${JSON.stringify(pipes)}\n`);
  }

  if (PROFILE) {
    const cdp = await page.context().newCDPSession(page);
    await cdp.send('Profiler.enable');
    await cdp.send('Profiler.setSamplingInterval', { interval: 500 });
    const profiles = {};
    const profileViews = flag('profile-views', '2-oblique,1-street').split(',');
    // Sets split by `;`, each a list of `group:vehicles` or `fam:pedestrians` hidden for that profile (no shadow switch, so the post pass stays); `none` hides nothing.
    for (const set of flag('profile-hide', 'none').split(';')) {
      const hides = set.split(',').filter((h) => h && h !== 'none');
      const hideHook = (h, off) => {
        const [kind, name] = h.split(':');
        return hook(kind === 'group' ? 'setGroupHidden' : 'setFamilyHidden', name, off);
      };
      for (const h of hides) await hideHook(h, true);
      for (const v of costViews.filter((x) => profileViews.includes(x.name))) {
        await setPhase(DAY_PHASE);
        await camera(v.tx, v.tz, v.distance, v.yaw, v.pitch);
        await page.waitForTimeout(2500);
        await cdp.send('Profiler.start');
        const m = await measure(Math.min(FRAMES, 150));
        const { profile } = await cdp.send('Profiler.stop');
        const self = new Map();
        const byId = new Map(profile.nodes.map((n) => [n.id, n]));
        const parentOf = new Map();
        for (const n of profile.nodes) for (const c of n.children ?? []) parentOf.set(c, n.id);
        const nameOf = (id) => {
          const fn = byId.get(id).callFrame;
          return `${fn.functionName || '(anonymous)'} ${fn.url.split('/').slice(-2).join('/')}:${fn.lineNumber}`;
        };
        // Self time of the busiest non-idle function, split by the three callers above it.
        const chains = new Map();
        profile.samples.forEach((id, i) => {
          const key = nameOf(id);
          self.set(key, (self.get(key) ?? 0) + (profile.timeDeltas[i] ?? 0));
          if (key.startsWith('writeBuffer')) {
            const up = [
              parentOf.get(id),
              parentOf.get(parentOf.get(id)),
              parentOf.get(parentOf.get(parentOf.get(id))),
            ];
            const chain = up
              .filter((x) => x !== undefined)
              .map(nameOf)
              .join(' < ');
            chains.set(chain, (chains.get(chain) ?? 0) + (profile.timeDeltas[i] ?? 0));
          }
        });
        // Inclusive time: each function counted once per sample however deep it sits in the stack.
        const inclusive = new Map();
        profile.samples.forEach((id, i) => {
          const seen = new Set();
          for (let at = id; at !== undefined; at = parentOf.get(at)) {
            const key = nameOf(at);
            if (seen.has(key)) continue;
            seen.add(key);
            inclusive.set(key, (inclusive.get(key) ?? 0) + (profile.timeDeltas[i] ?? 0));
          }
        });
        const total = [...self.values()].reduce((a, b) => a + b, 0);
        const idle = (self.get('(idle) :-1') ?? 0) + (self.get('(program) :-1') ?? 0);
        const key = `${v.name}|${set}`;
        profiles[key] = {
          frameMs: m.meanMs,
          jsFrameMs: m.jsFrameMs,
          jsRenderMs: m.jsRenderMs,
          sampledMs: total / 1000,
          idleOrProgramMs: idle / 1000,
          top: [...self.entries()]
            .sort((a, b) => b[1] - a[1])
            .slice(0, 25)
            .map(([k, us]) => [k, us / 1000]),
          inclusive: [...inclusive.entries()]
            .sort((a, b) => b[1] - a[1])
            .slice(0, 45)
            .map(([k, us]) => [k, us / 1000]),
          writeBufferCallers: [...chains.entries()]
            .sort((a, b) => b[1] - a[1])
            .slice(0, 5)
            .map(([k, us]) => [k, us / 1000]),
        };
        console.log('profile', key, JSON.stringify(profiles[key]));
      }
      for (const h of hides) await hideHook(h, false);
    }
    result.profile = profiles;
    writeFileSync(`${out}/profile-${TAG}.json`, `${JSON.stringify(profiles, null, 2)}\n`);
  }

  // --- report ---
  const f = (n) => n.toFixed(1);
  const lines = [
    `# Frame budget (seed ${SEED}, ${standing.length} buildings standing of ${all.length} planned)`,
    '',
    `Machine: ${result.machine.webglRenderer ?? 'unknown GPU'} / ${result.machine.userAgent}`,
    '',
    '| View | Case | mean ms | p50 ms | p95 ms | p95 of 8 ms | draw calls | triangles |',
    '| ---- | ---- | ------- | ------ | ------ | ----------- | ---------- | --------- |',
  ];
  for (const [i, v] of VIEWS.entries()) {
    const b = result.baseline[i];
    const c = result.city[i];
    const row = (tag, r) =>
      `| ${v.name} | ${tag} | ${f(r.meanMs)} | ${f(r.p50Ms)} | ${f(r.p95Ms)} | ${f(r.p95Of8Ms)} | ${r.drawCalls} | ${r.triangles} |`;
    lines.push(row('empty map', b), row('city', c));
    lines.push(
      `| ${v.name} | difference | ${f(c.meanMs - b.meanMs)} | ${f(c.p50Ms - b.p50Ms)} | ${f(c.p95Ms - b.p95Ms)} | ${f(c.p95Of8Ms - b.p95Of8Ms)} | ${c.drawCalls - b.drawCalls} | ${c.triangles - b.triangles} |`,
    );
  }
  const markdown = lines.join('\n');
  writeFileSync(`${out}/result.md`, `${markdown}\n`);
  writeFileSync(`${out}/result.json`, `${JSON.stringify(result, null, 2)}\n`);
  console.log(markdown);
  console.log('page errors', errors.length ? errors.slice(0, 5) : 'none');
} finally {
  await browser.close();
}
