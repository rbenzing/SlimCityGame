/** What a frame costs while the sim runs: the page-side recorder and the analysis of what it records.
 *
 * `record` runs one timed window in a page that exposes the dev hooks `takeSimCost` and
 * `takeWorkerCost` (src/main.ts), optionally under a CPU profile or a browser trace. The rest are
 * pure functions over what it returns, so the maths is tested without a browser
 * (tests/tools/simcost.test.ts).
 */

/** A frame over these is "slow" and "stalled" in the tables. */
export const SLOW_MS = 33;
export const STALL_MS = 100;
/**
 * The user-timing measures React's dev build emits for work it does. Its "Blocked" bars are time
 * spent waiting, and the zero-width-space names are components inside a render, so neither counts.
 */
export const REACT_WORK = /^(Update|Render|Commit|Remaining Effects|Cascading Update|Action)$/;
/** A stretch under this does not count as a cause of a long frame. */
export const CAUSE_MIN_MS = 5;
/** Render pipelines made in a long frame's window from which they count as its cause. */
export const PIPELINES_MIN = 3;

export const mean = (list) => (list.length ? list.reduce((a, b) => a + b, 0) / list.length : 0);

/** The value below which `q` of the sorted list falls. */
export const percentile = (sorted, q) =>
  sorted.length ? sorted[Math.min(sorted.length - 1, Math.floor(sorted.length * q))] : 0;

/** Mean, sample standard deviation and range of one number per run. */
export function spread(values) {
  const m = mean(values);
  const sd =
    values.length > 1
      ? Math.sqrt(values.reduce((a, v) => a + (v - m) ** 2, 0) / (values.length - 1))
      : 0;
  return { mean: m, sd, min: Math.min(...values), max: Math.max(...values), runs: values.length };
}

/** Frame mean, p50, p95, max and the counts over the slow and stalled limits, from frame deltas in ms. */
export function frameStats(deltas) {
  const sorted = [...deltas].sort((a, b) => a - b);
  return {
    frames: deltas.length,
    mean: mean(deltas),
    p50: percentile(sorted, 0.5),
    p95: percentile(sorted, 0.95),
    max: sorted.length ? sorted[sorted.length - 1] : 0,
    over33: deltas.filter((d) => d > SLOW_MS).length,
    over100: deltas.filter((d) => d > STALL_MS).length,
  };
}

/** Which table row a named stretch belongs to. */
export function lapGroup(name) {
  if (name.startsWith('ui.') || name === 'autosave') return 'ui';
  if (name === 'bld.lots') return 'lots';
  if (name === 'bld.parkedCars') return 'parkedCars';
  if (name === 'bld.pedestrians' || name === 'pedestrians') return 'pedestrians';
  if (name === 'vehicles.setBuffer' || name === 'vehicles' || name === 'serviceVehiclesTransit')
    return 'vehicles';
  if (name === 'defer.trees') return 'trees';
  if (name.startsWith('roads.') || ['roadMirror', 'roadsOther', 'heightPatches'].includes(name))
    return 'roads';
  if (name === 'defer.roadDrain' || name === 'defer.controlsCuts') return 'roadChunks';
  if (name === 'relayBeside' || name === 'defer.relayBeside') return 'relayBeside';
  if (name.startsWith('bld.')) return 'buildings';
  if (name === 'render') return 'render';
  if (name === 'defer.lamps' || name === 'yards' || name === 'plat')
    return name.replace('defer.', '');
  return 'other';
}

/** Sums the laps of spans of one kind: ms per span, by lap name. */
export function lapTotals(spans, kind) {
  const of = spans.filter((s) => s.kind === kind);
  const totals = {};
  for (const s of of) for (const [k, v] of Object.entries(s.laps)) totals[k] = (totals[k] ?? 0) + v;
  return { spans: of.length, totalMs: of.reduce((a, s) => a + s.ms, 0), laps: totals };
}

/** Folds lap totals into groups. */
export function groupTotals(laps) {
  const groups = {};
  for (const [k, v] of Object.entries(laps)) groups[lapGroup(k)] = (groups[lapGroup(k)] ?? 0) + v;
  return groups;
}

/**
 * The split of an average frame: the frame callback and the snapshot handlers (both from the page's
 * spans) per frame, and what is left of the frame interval for everything the spans do not cover
 * (the browser's own work, waits on the GPU queue, React, idle).
 */
export function frameSplit(spans) {
  const frames = lapTotals(spans, 'frame');
  const snaps = lapTotals(spans, 'snapshot');
  const n = Math.max(1, frames.spans);
  const deltas = spans.filter((s) => s.kind === 'frame' && s.info?.dt > 0).map((s) => s.info.dt);
  const interval = mean(deltas);
  const frameCallback = frames.totalMs / n;
  const snapshotHandlers = snaps.totalMs / n;
  return {
    frames: frames.spans,
    snapshots: snaps.spans,
    intervalMs: interval,
    frameCallbackMs: frameCallback,
    renderMs: (frames.laps.render ?? 0) / n,
    snapshotHandlersMs: snapshotHandlers,
    restMs: interval - frameCallback - snapshotHandlers,
    frameLapsMs: Object.fromEntries(Object.entries(frames.laps).map(([k, v]) => [k, v / n])),
    snapshotLapsMs: Object.fromEntries(Object.entries(snaps.laps).map(([k, v]) => [k, v / n])),
    snapshotMeanMs: snaps.spans ? snaps.totalMs / snaps.spans : 0,
  };
}

const overlap = (a0, a1, b0, b1) => Math.max(0, Math.min(a1, b1) - Math.max(a0, b0));

/**
 * What each frame over `limit` ms coincided with. A frame's window runs from the start of the
 * previous frame callback to the start of its own (the page's clock). Causes found in the window:
 * a snapshot arriving, a building added or changed in it, lot work, road chunk work, a garbage
 * collection, a React commit, a long render call, render pipelines being made (`pipelines` is the
 * page's log of them, `{ at }` on the same clock; the GPU process compiles each, and the frames
 * after wait on it, so those made in the window or one frame time before it count). `gc` is `{ t0, ms, major }` on the same clock; `entries` are the browser's
 * long-animation-frame and measure entries. A frame whose longest part is the render call, or
 * none, and in which `PIPELINES_MIN` or more pipelines were made, has them as its dominant cause.
 * Returns one row per long frame and the counts by cause, and by the cause with the most time.
 */
export function longFrames(spans, entries, gc, limit = STALL_MS, pipelines = []) {
  const frames = spans.filter((s) => s.kind === 'frame').sort((a, b) => a.t0 - b.t0);
  const snaps = spans.filter((s) => s.kind === 'snapshot');
  const rows = [];
  for (let k = 1; k < frames.length; k++) {
    const dt = frames[k].info?.dt ?? 0;
    if (dt <= limit) continue;
    const w0 = frames[k - 1].t0;
    const w1 = frames[k].t0;
    const here = snaps.filter((s) => s.t0 >= w0 && s.t0 < w1);
    const lapSum = (names) =>
      [frames[k - 1], ...here].reduce(
        (a, s) => a + names.reduce((b, n) => b + (s.laps[n] ?? 0), 0),
        0,
      );
    const lapStarts = (prefix) =>
      [frames[k - 1], ...here].reduce(
        (a, s) =>
          a +
          Object.entries(s.laps)
            .filter(([n]) => n.startsWith(prefix))
            .reduce((b, [, v]) => b + v, 0),
        0,
      );
    const snapshotMs = here.reduce((a, s) => a + s.ms, 0);
    const gcMs = gc.reduce((a, g) => a + overlap(w0, w1, g.t0, g.t0 + g.ms), 0);
    const majorMs = gc.reduce((a, g) => a + (g.major ? overlap(w0, w1, g.t0, g.t0 + g.ms) : 0), 0);
    const reactMs = entries
      .filter((e) => e.type === 'measure' && e.ms > 0 && REACT_WORK.test(e.name))
      .reduce((a, e) => a + overlap(w0, w1, e.t0, e.t0 + e.ms), 0);
    const added = here.reduce((a, s) => a + (s.info?.added ?? 0), 0);
    const updated = here.reduce((a, s) => a + (s.info?.updated ?? 0), 0);
    const buildingsMs = lapStarts('bld.') - lapSum(['bld.lots', 'bld.parkedCars']);
    const parts = {
      'snapshot: buildings': Math.max(0, buildingsMs),
      'snapshot: lots': lapSum(['bld.lots']),
      'snapshot: parked cars': lapSum(['bld.parkedCars']),
      'snapshot: roads':
        lapStarts('roads.') + lapSum(['roadMirror', 'roadsOther', 'heightPatches']),
      'snapshot: ui': lapStarts('ui.') + lapSum(['autosave']),
      'road chunk drain': lapSum(['defer.roadDrain', 'defer.controlsCuts']),
      'trees and lamps sweep': lapSum(['defer.lamps', 'defer.trees']),
      'render call': frames[k - 1].laps.render ?? 0,
      'garbage collection': gcMs,
      react: reactMs,
    };
    const flags = [];
    if (here.length > 0) flags.push('a snapshot arriving');
    if (added + updated > 0) flags.push('a building appearing or changing');
    if (parts['snapshot: lots'] >= CAUSE_MIN_MS) flags.push('a lot rebuild');
    if (parts['snapshot: roads'] + parts['road chunk drain'] >= CAUSE_MIN_MS)
      flags.push('a road chunk rebuild');
    if (gcMs >= CAUSE_MIN_MS)
      flags.push(majorMs >= CAUSE_MIN_MS ? 'a major collection' : 'a collection');
    if (reactMs >= CAUSE_MIN_MS) flags.push('a React commit');
    if (parts['render call'] >= CAUSE_MIN_MS * 2) flags.push('a long render call');
    // The GPU process compiles a pipeline after the page asks for it, and the next frames wait on
    // that, so the ones that hold this frame up were made in the window or in one frame time before it.
    const made = pipelines.filter((p) => p.at >= w0 - dt && p.at < w1).length;
    if (made >= PIPELINES_MIN) flags.push('render pipelines being made');
    const [top, topMs] = Object.entries(parts).sort((a, b) => b[1] - a[1])[0];
    let dominant = topMs >= CAUSE_MIN_MS ? top : 'none found';
    if (made >= PIPELINES_MIN && (dominant === 'render call' || dominant === 'none found'))
      dominant = 'render pipelines being made';
    rows.push({
      at: w1,
      dt,
      snapshots: here.length,
      snapshotMs,
      added,
      updated,
      pipelines: made,
      parts,
      flags,
      dominant,
      dominantMs: topMs,
    });
  }
  const byFlag = {};
  const byDominant = {};
  for (const r of rows) {
    for (const f of r.flags.length ? r.flags : ['nothing identified'])
      byFlag[f] = (byFlag[f] ?? 0) + 1;
    byDominant[r.dominant] = (byDominant[r.dominant] ?? 0) + 1;
  }
  return { count: rows.length, rows, byFlag, byDominant };
}

/** The worker's figures over a window: the log it returned, per speed. */
export function workerSummary(log, seconds) {
  const ms = (list) => {
    const s = [...list].sort((a, b) => a - b);
    return { mean: mean(list), p95: percentile(s, 0.95), max: s.length ? s[s.length - 1] : 0 };
  };
  const snaps = log.snaps;
  return {
    ticks: log.ticks.length,
    ticksPerSecond: log.ticks.length / seconds,
    tickMs: ms(log.ticks.map((t) => t.ms)),
    pumpMs: ms(log.pumps.map((p) => p.ms)),
    pumpsOverBudget: log.pumps.filter((p) => p.ms > 50).length,
    snapshots: snaps.length,
    snapshotsPerSecond: snaps.length / seconds,
    buildMs: ms(snaps.map((s) => s.buildMs)),
    postMs: ms(snaps.map((s) => s.postMs)),
    kB: ms(snaps.map((s) => s.bytes / 1024)),
    transferredKB: ms(snaps.map((s) => s.transferred / 1024)),
    withBuildings: snaps.filter((s) => s.fields.buildings).length,
    withRoads: snaps.filter((s) => s.fields.roads || s.fields.roadNet).length,
    withPower: snaps.filter((s) => s.fields.power || s.fields.watered || s.fields.sewered).length,
    fieldShare: Object.fromEntries(
      Object.entries(
        snaps.reduce((acc, s) => {
          for (const k of Object.keys(s.fields)) acc[k] = (acc[k] ?? 0) + 1;
          return acc;
        }, {}),
      ).map(([k, v]) => [k, v / Math.max(1, snaps.length)]),
    ),
  };
}

/** GC events of a trace as `{ t0, ms, major }` on the page's performance.now() clock. */
export function gcFromTrace(events, syncName, pageNowAtSync) {
  const sync = events.find((e) => e.name === syncName);
  if (!sync) return [];
  const offsetUs = sync.ts - pageNowAtSync * 1000;
  return events
    .filter(
      (e) =>
        e.ph === 'X' &&
        e.pid === sync.pid &&
        e.tid === sync.tid &&
        (e.name === 'MinorGC' ||
          e.name === 'MajorGC' ||
          /^V8\.GC(Scavenger|FinalizeMC|Compactor)$/.test(e.name)),
    )
    .map((e) => ({
      t0: (e.ts - offsetUs) / 1000,
      ms: (e.dur ?? 0) / 1000,
      major: e.name === 'MajorGC' || /Finalize|Compactor/.test(e.name),
      name: e.name,
    }));
}

const keyOf = (node) => {
  const f = node.callFrame;
  return `${f.functionName || '(anonymous)'} ${f.url.split('/').slice(-2).join('/')}:${f.lineNumber}`;
};

/**
 * A CPU profile as top functions by self time, and by total time under the snapshot handler
 * (`rootName`), in ms. A function that appears twice on one stack counts once.
 */
export function summariseProfile(profile, rootName = 'onSnapshot', topSelf = 15, topTotal = 10) {
  const byId = new Map(profile.nodes.map((n) => [n.id, n]));
  const parent = new Map();
  for (const n of profile.nodes) for (const c of n.children ?? []) parent.set(c, n.id);
  const self = new Map();
  const total = new Map();
  let sampled = 0;
  let idle = 0;
  let underRoot = 0;
  let gcMs = 0;
  profile.samples.forEach((id, i) => {
    const us = profile.timeDeltas[i] ?? 0;
    const node = byId.get(id);
    const key = keyOf(node);
    sampled += us;
    if (key.startsWith('(idle)')) idle += us;
    if (key.startsWith('(garbage collector)')) gcMs += us / 1000;
    if (!key.startsWith('(idle)') && !key.startsWith('(program)'))
      self.set(key, (self.get(key) ?? 0) + us);
    const path = [];
    let cur = id;
    let found = false;
    while (cur !== undefined) {
      const n = byId.get(cur);
      if (n.callFrame.functionName === rootName) {
        found = true;
        break;
      }
      path.push(keyOf(n));
      cur = parent.get(cur);
    }
    if (!found) return;
    underRoot += us;
    for (const k of new Set(path)) total.set(k, (total.get(k) ?? 0) + us);
  });
  const top = (map, n) =>
    [...map.entries()]
      .sort((a, b) => b[1] - a[1])
      .slice(0, n)
      .map(([k, us]) => [k, us / 1000]);
  return {
    sampledMs: sampled / 1000,
    idleMs: idle / 1000,
    busyMs: (sampled - idle) / 1000,
    gcMs,
    underSnapshotMs: underRoot / 1000,
    topSelf: top(self, topSelf),
    topTotalUnderSnapshot: top(total, topTotal),
  };
}

/**
 * A CPU profile as the functions with the most total (inclusive) time and the most self time, in
 * ms, over every sample that is not idle; a function twice on one stack counts once.
 */
export function profileTotals(profile, top = 25) {
  const byId = new Map(profile.nodes.map((n) => [n.id, n]));
  const parent = new Map();
  for (const n of profile.nodes) for (const c of n.children ?? []) parent.set(c, n.id);
  const self = new Map();
  const total = new Map();
  profile.samples.forEach((id, i) => {
    const us = profile.timeDeltas[i] ?? 0;
    const key = keyOf(byId.get(id));
    if (key.startsWith('(idle)') || key.startsWith('(program)')) return;
    self.set(key, (self.get(key) ?? 0) + us);
    const path = new Set();
    for (let cur = id; cur !== undefined; cur = parent.get(cur)) path.add(keyOf(byId.get(cur)));
    for (const k of path) total.set(k, (total.get(k) ?? 0) + us);
  });
  const rank = (map) =>
    [...map.entries()]
      .sort((a, b) => b[1] - a[1])
      .slice(0, top)
      .map(([k, us]) => [k, Math.round(us / 100) / 10]);
  return { total: rank(total), self: rank(self) };
}

/**
 * The call tree under every call of `rootName` in a CPU profile, merged by function: each node is
 * `[function, ms, children]`, children with at least `minMs` kept, to `depth` levels. Shows which
 * caller a hot function's time belongs to, which the flat totals of `profileTotals` cannot.
 */
export function profileTree(profile, rootName = 'onSnapshot', depth = 6, minMs = 15) {
  const byId = new Map(profile.nodes.map((n) => [n.id, n]));
  const own = new Map();
  profile.samples.forEach((id, i) =>
    own.set(id, (own.get(id) ?? 0) + (profile.timeDeltas[i] ?? 0)),
  );
  const total = (id) =>
    (own.get(id) ?? 0) + (byId.get(id).children ?? []).reduce((a, c) => a + total(c), 0);
  const fold = (ids, level) => {
    const by = new Map();
    for (const id of ids) {
      const key = keyOf(byId.get(id));
      const entry = by.get(key) ?? { us: 0, kids: [] };
      entry.us += total(id);
      entry.kids.push(...(byId.get(id).children ?? []));
      by.set(key, entry);
    }
    return [...by.entries()]
      .filter(([, e]) => e.us / 1000 >= minMs)
      .sort((a, b) => b[1].us - a[1].us)
      .map(([key, e]) => [
        key,
        Math.round(e.us / 100) / 10,
        level < depth ? fold(e.kids, level + 1) : [],
      ]);
  };
  const roots = profile.nodes.filter((n) => n.callFrame.functionName === rootName).map((n) => n.id);
  return fold(roots, 1);
}

/**
 * Counts what the page asks the GPU for: render pipelines made (with the material label three.js
 * gives each, and a signature of the descriptor), shader modules made, and buffer writes. Runs in
 * the page before the game loads (`page.addInitScript`); read and reset with `takeGpuLog`.
 */
export function gpuHooks() {
  const log = { pipelines: [], modules: [], sources: [], writes: { calls: 0, bytes: 0, ms: 0 } };
  window.__gpuLog = log;
  if (typeof GPUDevice === 'undefined') return;
  const hashOf = (text) => {
    let h = 5381;
    for (let i = 0; i < text.length; i++) h = ((h << 5) + h + text.charCodeAt(i)) | 0;
    return (h >>> 0).toString(36);
  };
  const codeOf = new WeakMap();
  const createModule = GPUDevice.prototype.createShaderModule;
  GPUDevice.prototype.createShaderModule = function (d) {
    const module = createModule.call(this, d);
    const code = hashOf(d.code ?? '');
    codeOf.set(module, code);
    log.modules.push({ at: performance.now(), code, length: (d.code ?? '').length });
    if (log.sources.length < 80)
      log.sources.push({ code, text: d.code ?? '', label: d.label ?? '' });
    return module;
  };
  const note = (kind, d) => {
    const buffers = (d.vertex?.buffers ?? []).length;
    const signature = hashOf(
      JSON.stringify({
        v: codeOf.get(d.vertex?.module),
        f: codeOf.get(d.fragment?.module),
        t: d.fragment?.targets,
        p: d.primitive,
        d: d.depthStencil,
        m: d.multisample,
        b: d.vertex?.buffers,
      }),
    );
    log.pipelines.push({ at: performance.now(), kind, label: d.label ?? '', buffers, signature });
  };
  for (const kind of ['createRenderPipeline', 'createRenderPipelineAsync']) {
    const original = GPUDevice.prototype[kind];
    GPUDevice.prototype[kind] = function (d) {
      note(kind, d);
      return original.call(this, d);
    };
  }
  if (typeof GPUQueue !== 'undefined') {
    const write = GPUQueue.prototype.writeBuffer;
    GPUQueue.prototype.writeBuffer = function (buffer, offset, data, ...rest) {
      const t = performance.now();
      const result = write.call(this, buffer, offset, data, ...rest);
      log.writes.ms += performance.now() - t;
      log.writes.calls++;
      log.writes.bytes += data.byteLength ?? 0;
      return result;
    };
  }
}

/** Reads and clears the GPU log. */
export const takeGpuLog = (page) =>
  page.evaluate(() => {
    const log = window.__gpuLog;
    const out = {
      pipelines: log.pipelines.slice(),
      modules: log.modules.slice(),
      sources: log.sources.slice(),
      writes: { ...log.writes },
    };
    log.pipelines.length = 0;
    log.modules.length = 0;
    log.sources.length = 0;
    log.writes = { calls: 0, bytes: 0, ms: 0 };
    return out;
  });

/** The material a pipeline label names, with the id taken off. */
export const labelStem = (label) => label.replace(/_\d+$/, '').replace(/^renderPipeline_/, '');

/** What a window asked of the GPU: pipelines made, how many were repeats, by material, and buffer writes. */
export function gpuSummary(log, seconds, spans = []) {
  const seen = new Map();
  let repeats = 0;
  const stems = new Map();
  for (const p of log.pipelines) {
    const key = `${p.label}|${p.signature}`;
    seen.set(key, (seen.get(key) ?? 0) + 1);
    if (seen.get(key) > 1) repeats += 1;
    const stem = labelStem(p.label);
    stems.set(stem, (stems.get(stem) ?? 0) + 1);
  }
  const labels = new Set(log.pipelines.map((p) => p.label));
  const snaps = spans.filter((s) => s.kind === 'snapshot');
  const near = (p) => snaps.some((s) => p.at >= s.t0 - 5 && p.at <= s.t0 + s.ms + 500);
  return {
    pipelines: log.pipelines.length,
    perSecond: log.pipelines.length / seconds,
    asyncShare:
      log.pipelines.filter((p) => p.kind === 'createRenderPipelineAsync').length /
      Math.max(1, log.pipelines.length),
    uniqueLabels: labels.size,
    uniqueSignatures: new Set(log.pipelines.map((p) => p.signature)).size,
    repeatsOfSameLabelAndSignature: repeats,
    withinHalfSecondOfASnapshot: log.pipelines.filter(near).length,
    shaderModules: log.modules.length,
    uniqueShaderCode: new Set(log.modules.map((m) => m.code)).size,
    topMaterials: [...stems.entries()].sort((a, b) => b[1] - a[1]).slice(0, 10),
    writes: {
      callsPerSecond: log.writes.calls / seconds,
      MBPerSecond: log.writes.bytes / 1048576 / seconds,
      msPerSecond: log.writes.ms / seconds,
    },
  };
}

/**
 * Runs one timed window and returns what the page and the worker recorded in it. `speed` is set,
 * the page given `warmMs` to settle on it, then `seconds` recorded. With `profile` a CPU profile
 * of the main thread covers the window; with `browser` and `trace` a trace of the renderer
 * (garbage collection) does.
 */
export async function record(
  page,
  { speed, seconds, warmMs = 4000, profile = false, trace = null, during = null },
) {
  await page.evaluate((s) => window.__slimcity.setSpeed(s), speed);
  await page.waitForTimeout(warmMs);
  const cdp = profile ? await page.context().newCDPSession(page) : null;
  if (cdp) {
    await cdp.send('Profiler.enable');
    await cdp.send('Profiler.setSamplingInterval', { interval: 500 });
  }
  await page.evaluate(() => {
    window.__slimcity.takeSimCost();
  });
  await page.evaluate(() => window.__slimcity.takeWorkerCost());
  const hooked = await page.evaluate(() => Boolean(window.__gpuLog));
  if (hooked) await takeGpuLog(page);
  if (trace) {
    await trace.browser.startTracing(page, {
      categories: ['v8', 'blink.user_timing', 'toplevel', ...(trace.categories ?? [])],
    });
  }
  const sync = await page.evaluate(() => {
    performance.mark('simcost-sync');
    return performance.now();
  });
  if (cdp) await cdp.send('Profiler.start');
  const before = await page.evaluate(() => window.__slimcity.readBuildings().length);
  const startedAt = Date.now();
  // `during` runs at the start of the window (a command to give the page work), alongside the wait.
  const doing = during ? during() : null;
  await page.waitForTimeout(seconds * 1000);
  const duringResult = await doing;
  const wall = (Date.now() - startedAt) / 1000;
  const after = await page.evaluate(() => window.__slimcity.readBuildings().length);
  const cost = await page.evaluate(() => window.__slimcity.takeSimCost());
  const worker = await page.evaluate(() => window.__slimcity.takeWorkerCost());
  const gpu = hooked
    ? await takeGpuLog(page)
    : { pipelines: [], modules: [], writes: { calls: 0, bytes: 0, ms: 0 } };
  let cpuProfile = null;
  if (cdp) cpuProfile = (await cdp.send('Profiler.stop')).profile;
  let gc = [];
  let threads = null;
  if (trace) {
    const buffer = await trace.browser.stopTracing();
    const events = JSON.parse(buffer.toString('utf8')).traceEvents;
    gc = gcFromTrace(events, 'simcost-sync', sync);
    threads = traceSummary(events, wall);
  }
  if (cdp) await cdp.detach();
  return {
    speed,
    seconds,
    wall,
    buildingsBefore: before,
    buildingsAfter: after,
    cost,
    worker,
    gc,
    gpu,
    threads,
    cpuProfile,
    sync,
    duringResult,
  };
}

/**
 * How busy each thread of a trace was: top-level task time per process and thread, as a share of
 * the window, and (when the trace carries Dawn events) the GPU process's time in each Dawn call.
 */
export function traceSummary(events, seconds) {
  const names = new Map();
  for (const e of events) {
    if (e.ph !== 'M') continue;
    if (e.name === 'process_name') names.set(`${e.pid}:p`, e.args.name);
    if (e.name === 'thread_name') names.set(`${e.pid}:${e.tid}`, e.args.name);
  }
  const busy = new Map();
  const dawn = new Map();
  for (const e of events) {
    if (e.ph !== 'X' || !e.dur) continue;
    const who = `${names.get(`${e.pid}:p`) ?? e.pid}/${names.get(`${e.pid}:${e.tid}`) ?? e.tid}`;
    if (e.name === 'ThreadControllerImpl::RunTask')
      busy.set(who, (busy.get(who) ?? 0) + e.dur / 1000);
    if (e.cat?.includes('gpu.dawn')) {
      const cur = dawn.get(e.name) ?? { n: 0, ms: 0, max: 0 };
      cur.n += 1;
      cur.ms += e.dur / 1000;
      cur.max = Math.max(cur.max, e.dur / 1000);
      dawn.set(e.name, cur);
    }
  }
  return {
    busyShare: Object.fromEntries(
      [...busy.entries()]
        .filter(([, ms]) => ms / 1000 / seconds > 0.01)
        .sort((a, b) => b[1] - a[1])
        .map(([who, ms]) => [who, ms / 1000 / seconds]),
    ),
    dawn: [...dawn.entries()]
      .sort((a, b) => b[1].ms - a[1].ms)
      .slice(0, 8)
      .map(([name, v]) => ({ name, ...v })),
  };
}

/**
 * Over `frames` frames, whether any visible mesh's instance count changed since the frame before,
 * and how many render pipelines were made in that frame. Needs `gpuHooks` and the dev hook
 * `meshCensus`. Also which meshes' counts moved most (by material and group).
 */
export function countsVersusPipelines(page, frames = 60) {
  return page.evaluate(
    (n) =>
      new Promise((done) => {
        const log = window.__gpuLog;
        log.pipelines.length = 0;
        const seen = [];
        const tick = () => {
          const rows = window.__slimcity.meshCensus();
          seen.push({
            counts: rows.map((r) => r.instances),
            names: rows.map((r) => `${r.group}:${r.material}`),
            made: log.pipelines.length,
          });
          if (seen.length < n) requestAnimationFrame(tick);
          else done(seen);
        };
        requestAnimationFrame(tick);
      }).then((seen) => {
        const moved = {};
        const rows = [];
        for (let i = 1; i < seen.length; i++) {
          const a = seen[i];
          const b = seen[i - 1];
          const same = a.names.join() === b.names.join();
          const changed = !same || a.counts.some((c, k) => c !== b.counts[k]);
          if (same) {
            a.counts.forEach((c, k) => {
              if (c !== b.counts[k]) moved[a.names[k]] = (moved[a.names[k]] ?? 0) + 1;
            });
          }
          rows.push({ changed, made: a.made - b.made });
        }
        const changedRows = rows.filter((r) => r.changed);
        const quietRows = rows.filter((r) => !r.changed);
        const per = (list) =>
          list.length ? list.reduce((s, r) => s + r.made, 0) / list.length : 0;
        return {
          frames: rows.length,
          framesWithCountChange: changedRows.length,
          pipelinesPerFrameWithChange: per(changedRows),
          framesWithoutChange: quietRows.length,
          pipelinesPerFrameWithout: per(quietRows),
          countsMovedByMesh: Object.entries(moved)
            .sort((x, y) => y[1] - x[1])
            .slice(0, 8),
        };
      }),
    frames,
  );
}

/**
 * Waits, with the sim as it is, until `calm` frames in a row take under `limitMs`, and returns the
 * seconds it took (null when `maxMs` ran out first). What the page does before this is the settle.
 */
export async function waitSettled(page, { maxMs = 90000, calm = 40, limitMs = 25 } = {}) {
  const start = Date.now();
  let run = 0;
  while (Date.now() - start < maxMs) {
    await page.waitForTimeout(500);
    const taken = await page.evaluate(() => window.__slimcity.takeSimCost());
    for (const s of taken.spans) {
      if (s.kind !== 'frame' || !(s.info?.dt > 0)) continue;
      run = s.info.dt < limitMs ? run + 1 : 0;
    }
    if (run >= calm) return (Date.now() - start) / 1000;
  }
  return null;
}

/** The browser's user-timing measures in a window, by name: count and total ms, largest first. */
export function measureNames(entries, top = 12) {
  const by = new Map();
  for (const e of entries.filter((x) => x.type === 'measure')) {
    const cur = by.get(e.name) ?? { count: 0, ms: 0 };
    cur.count += 1;
    cur.ms += e.ms;
    by.set(e.name, cur);
  }
  return [...by.entries()]
    .sort((a, b) => b[1].ms - a[1].ms)
    .slice(0, top)
    .map(([name, v]) => ({ name, ...v }));
}

/** The analysed figures of one recorded window (nothing bulky). */
export function analyse(rec) {
  const spans = rec.cost.spans.filter((s) => s.t0 >= rec.sync);
  const deltas = spans
    .filter((s) => s.kind === 'frame' && (s.info?.dt ?? 0) > 0)
    .map((s) => s.info.dt);
  return {
    speed: rec.speed,
    wallSeconds: rec.wall,
    buildings: [rec.buildingsBefore, rec.buildingsAfter],
    frame: frameStats(deltas),
    split: frameSplit(spans),
    worker: workerSummary(
      {
        ticks: rec.worker.ticks,
        pumps: rec.worker.pumps,
        snaps: rec.worker.snaps,
      },
      rec.wall,
    ),
    long: longFrames(spans, rec.cost.entries, rec.gc, STALL_MS, rec.gpu.pipelines),
    reactMsPerSecond:
      rec.cost.entries
        .filter((e) => e.type === 'measure' && e.t0 >= rec.sync && REACT_WORK.test(e.name))
        .reduce((a, e) => a + e.ms, 0) / rec.wall,
    gpu: gpuSummary(rec.gpu, rec.wall, spans),
    threads: rec.threads,
    measures: measureNames(rec.cost.entries.filter((e) => e.t0 >= rec.sync)),
    longAnimationFrames: rec.cost.entries.filter(
      (e) => e.type === 'long-animation-frame' && e.t0 >= rec.sync,
    ).length,
    gc: {
      events: rec.gc.length,
      ms: rec.gc.reduce((a, g) => a + g.ms, 0),
      majorMs: rec.gc.filter((g) => g.major).reduce((a, g) => a + g.ms, 0),
      maxMs: Math.max(0, ...rec.gc.map((g) => g.ms)),
    },
  };
}

/**
 * Every frame over `limit` ms in a recorded window, each with the stretches that ran in its window
 * (the previous frame callback and the snapshot handlers that arrived in it), largest first, the
 * ones under `minMs` dropped. The page's clock is the spans' own, so a stretch is one named lap.
 */
export function slowFrames(rec, limit = SLOW_MS, minMs = 2) {
  const spans = rec.cost.spans.filter((s) => s.t0 >= rec.sync);
  const frames = spans.filter((s) => s.kind === 'frame').sort((a, b) => a.t0 - b.t0);
  const snaps = spans.filter((s) => s.kind === 'snapshot');
  const rows = [];
  for (let k = 1; k < frames.length; k++) {
    const dt = frames[k].info?.dt ?? 0;
    if (dt <= limit) continue;
    const w0 = frames[k - 1].t0;
    const w1 = frames[k].t0;
    const laps = {};
    // The frame's interval is timed from vsync stamps, so it can begin before the previous callback did.
    const from = Math.min(w0, w1 - dt);
    const here = snaps.filter((q) => q.t0 >= from && q.t0 < w1);
    const owned = frames[k - 1].ms + here.reduce((a, s) => a + s.ms, 0);
    for (const s of [frames[k - 1], ...here]) {
      const prefix = s.kind === 'snapshot' ? 'snap:' : 'frame:';
      for (const [name, ms] of Object.entries(s.laps))
        laps[prefix + name] = (laps[prefix + name] ?? 0) + ms;
    }
    // A pipeline the page asks for is compiled by the GPU process, and the frames after wait on it.
    const made = rec.gpu.pipelines.filter((p) => p.at >= w0 - dt && p.at < w1);
    rows.push({
      dt: Math.round(dt * 10) / 10,
      snapshots: here.length,
      /** The part of the interval no span of ours covers: the browser, the GPU queue, React. */
      restMs: Math.round((dt - owned) * 10) / 10,
      /** The frame's callback start, ms after the window's start. */
      at: Math.round(w1 - rec.sync),
      pipelines: made.length,
      pipelineLabels: [...new Set(made.map((p) => labelStem(p.label)))].slice(0, 6),
      laps: Object.entries(laps)
        .filter(([, ms]) => ms >= minMs)
        .sort((a, b) => b[1] - a[1])
        .map(([name, ms]) => [name, Math.round(ms * 10) / 10]),
    });
  }
  return rows;
}

const f1 = (n) => (Number.isFinite(n) ? n.toFixed(1) : 'n/a');
const pm = (s) => `${f1(s.mean)} ± ${f1(s.sd)} (${f1(s.min)}-${f1(s.max)})`;

/** Per-speed table: each cell is the mean over runs ± sd (min-max). */
export function speedTable(results) {
  const speeds = [...new Set(results.map((r) => r.speed))];
  const lines = [
    '| speed | runs | frame mean ms | p95 ms | max ms | frames > 33 ms | frames > 100 ms | snapshots/s | pipelines made/s | buildings start -> end |',
    '| ----- | ---- | ------------- | ------ | ------ | -------------- | --------------- | ----------- | ---------------- | ---------------------- |',
  ];
  for (const speed of speeds) {
    const rs = results.filter((r) => r.speed === speed);
    const col = (pick) => pm(spread(rs.map(pick)));
    lines.push(
      `| ${speed} | ${rs.length} | ${col((r) => r.frame.mean)} | ${col((r) => r.frame.p95)} | ${col((r) => r.frame.max)} | ${col((r) => r.frame.over33)} | ${col((r) => r.frame.over100)} | ${col((r) => r.worker.snapshotsPerSecond)} | ${col((r) => r.gpu.perSecond)} | ${rs.map((r) => r.buildings.join('->')).join(', ')} |`,
    );
  }
  return lines.join('\n');
}

/**
 * Runs every speed `runs` times (the speeds interleaved within a run), calling `reload` before each
 * window when the starting city must be put back, and returns the analysed windows.
 */
export async function runSuite(page, { speeds, runs, seconds, reload, onResult }) {
  const results = [];
  for (let run = 1; run <= runs; run++) {
    for (const speed of speeds) {
      const loaded = reload ? await reload() : null;
      const rec = await record(page, { speed, seconds });
      const a = { run, settleSeconds: loaded?.settleSeconds ?? null, ...analyse(rec) };
      results.push(a);
      if (onResult) onResult(a);
    }
  }
  return results;
}
