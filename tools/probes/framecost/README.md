# Frame cost: where a frame goes on the card Chrome picks

Measured with `tools/probes/frame-budget.mjs` in its cost mode, on WebGPU, against a dev server. Nothing here changes what a player sees; the dev switches live under `import.meta.env.DEV` (`src/main.ts`, `src/render/framecostprobe.ts`, `?noaa` and `?gputime` in `src/render/scene.ts`).

## Method

- The city is built by command (the probe's synthetic grid of streets and zoned buildings, seed 7, first terrain generator, sim paused, noon). The ticket asked for 3,000 buildings: the probe was asked for a target of 3,000 and **1,396 stood** (3,061 planned, 1,665 refused by the placement rules; the refusal rate falls as the target rises, so a small target stands far fewer than it plans). Standing counts per target: 500 -> 198, 1,500 -> 681, 3,000 -> 1,396, 6,000 -> 2,812. Every table says which it used. The 6,000 target is the nearest to "a city of 3,000 buildings" as standing.
- Each case switches one cost off, waits 0.7 s, then reads 90 frames (30 warm-up). Each pass runs base, every case, base again, per view; three passes. The base spread therefore covers six readings.
- **GPU ms** is from timestamp queries (`?gputime`, median of 12 single-frame reads). **Render-call ms** is main-thread time inside the render call: it includes any wait the call makes on the GPU queue, so it is not pure CPU. **Frame ms** is the page's own `requestAnimationFrame` delta.
- **The frame columns sit at the display cap.** `--disable-frame-rate-limit` does not lift the cap in headless Chromium: frames read 17.4 ms (p95 18.2) in every case once the city has settled, even with every group hidden (GPU 0.2 ms, render call 0.4 ms). Frame ms therefore cannot rank costs under 17.4 ms; **the ranking below is by GPU ms**, with render-call ms for the page side. A cost is "no measurable change" (n.m.) when its change is inside the summed run-to-run spread of the base and the case (and under 0.3 ms GPU, 0.5 ms render call).
- Views: 1-street, 2-oblique, 3-overview, 4-oblique-night, 5-water (the probe's). Frame cap flag off, nothing else of ours running; the user's own Chrome and other agents' tools were open on the machine, which the spread includes.
- Pixel ratio: the probe's page has devicePixelRatio 1, so "ratio-1" is the default. The hook was checked to change the canvas (1280x800 -> 640x400 at 0.5, 2560x1600 at 2).

## Machine

Intel Core Ultra 7 265H, 16 logical cores; Windows 11. Adapters: integrated Intel Arc Pro 140T (xe-lpg; the one Chrome picks) and discrete NVIDIA RTX PRO 500 Blackwell Laptop GPU (`SHOTS_DISCRETE_GPU=1`, `--force_high_performance_gpu`). Chromium 149.0 (Playwright full Chromium, WebGPU on D3D). Viewport 1280x800 at DPR 1. Both adapter names are read back in `result-*.json`.

## Results (3,000 target, 1,396 standing)

Baseline per view (mean, sd over six readings):

| Card | View | GPU ms | render call ms | frame ms | draw calls | triangles |
| ---- | ---- | ---- | ---- | ---- | ---- | ---- |
| integrated | street | 12.8 (3.4) | 9.9 | 17.9 | 378 | 15.1M |
| integrated | oblique | 14.1 (0.3) | 5.9 | 17.4 | 513 | 15.6M |
| integrated | overview | 14.3 (0.2) | 6.8 | 17.4 | 633 | 15.8M |
| integrated | night | 13.8 (0.4) | 5.9 | 17.4 | 514 | 15.7M |
| integrated | water | 11.4 (0.1) | 2.8 | 17.4 | 214 | 13.6M |
| discrete | street | 4.9 (0.4) | 4.8 | 17.5 | 378 | 15.1M |
| discrete | oblique | 5.6 (0.1) | 5.8 | 17.5 | 513 | 15.6M |
| discrete | overview | 5.9 (0.1) | 7.6 | 17.5 | 633 | 15.8M |
| discrete | night | 5.7 (0.1) | 5.9 | 17.5 | 514 | 15.7M |
| discrete | water | 5.1 (0.1) | 3.0 | 17.5 | 214 | 13.6M |

Change in GPU ms from the baseline, oblique and overview (mean change, sd of the case). The other views and the render-call tables are in `ablate-*.md` and `ablate-*.json`.

| Case | integrated oblique | integrated overview | discrete oblique | discrete overview |
| ---- | ---- | ---- | ---- | ---- |
| shadows off | -4.1 (1.8) | n.m. (-1.1, sd 2.5) | -2.0 | -1.9 |
| shadow map 2048 / 1024 | n.m. | n.m. | n.m. | n.m. |
| post pass off (direct render) | n.m. | n.m. | n.m. | n.m. |
| bloom off | -2.5 | -2.6 | -1.7 | -1.8 |
| antialiasing off (page reload) | -4.9 | -4.5 | -1.2 | -1.6 |
| pixel ratio 1 / 2, canvas 0.75 / 0.5 | n.m. | n.m. | n.m. | n.m. |
| hide terrain, water, sea, roads, furniture, lots, power | n.m. | n.m. | n.m. (terrain, lots -0.4 overview) | n.m. |
| hide trees | n.m. (-1.5, sd 1.6) | n.m. (-1.6, sd 1.6) | -1.5 | -1.6 |
| hide buildings | n.m. (-1.2, sd 1.9) | n.m. (-0.8, sd 2.1) | -1.0 | -1.1 |
| hide vehicles | -2.9 | -2.7 | -2.5 | -2.7 |
| hide everything (sky and post only) | -13.9 | -14.2 | -5.2 | -5.5 |

Groups hidden: terrain = terrain chunks; water = the lake/river surface; sea = the far sea mesh alone; trees = tree meshes; roads = road mesh, free roads, bridges, guideway, tram stations; furniture = road furniture, lamps, sound walls, bus stops; buildings = building instancer, massing, utility kits, landmarks, farms, landfill; lots = lot grounds and parked cars; vehicles = traffic, service vehicles, transit, pedestrians; power = pole lines and cables. Groups are identified by the renderer file that added each object to the scene.

Shadow-map size, bloom-off and shadows-off re-allocate or compile on the switch: their first frames cost 20 to 45 ms on the page side (the integrated 2048 and 1024 shadow rows carry that, hence the large spread); their GPU figures are read after the 0.7 s wait.

## Is it the GPU or the page?

- Integrated, steady state (after ~30 s): GPU 14.1 ms and render call 5.9 ms in the oblique view; the GPU is the larger share and sets the frame once it passes 17 ms (the 6,000 target: GPU 23.0 ms, frame 35.7 ms in the overview). Discrete: GPU 5.6 ms, main thread 5.8 to 7.6 ms; the page is the larger share and the frame sits at the cap.
- Right after a build the page is the cost: render-call ms on the integrated card reads 40.6 at 14 s, 27.4 at 22 s, 17.8 at 27 s and holds near 17 to 18 for the next minute (paced frame 43.5, 29.2, 19.7 ms); on the discrete card it is 7 ms from the first read. This is the 29 to 47 ms a fresh city shows. The first city read in `result-integrated.json` (33 ms street) is this tail.
- Main-thread top functions, discrete card (a clean profile, per frame): `updateAttribute`, `_update`, `_projectObject` (three.js renderer internals, about 0.5 ms each), then `updateMatrixWorld`. The integrated profile is distorted by the profiler (frame 21.7 against 17.4) and is dominated by native waits: `writeBuffer` 12.1 ms, `createCommandEncoder` 7.3, `setVertexBuffer` 5.8 per frame (oblique); `writeBuffer` is called from three's `updateBinding` (per-object uniform writes), about 179 calls and 1.95 MB per frame.
- The page writes the same 1.9 MB in 179 `writeBuffer` calls each frame on both cards; with all building meshes hidden it is 46 calls and 1.4 MB.

## Triangles (oblique view, 3,000 target)

The renderer reports 15.6M triangles a frame: 7.35M in the shadow pass and 8.28M in the scene pass (shadows off). The scene holds 10.68M triangles submitted in one pass across 1,423 meshes; **0.83M are in view** (0.26M street, 2.06M overview).

| Group | meshes | instances | triangles submitted | instances in view | triangles in view |
| ---- | ---- | ---- | ---- | ---- | ---- |
| vehicles | 17 | 18,940 | 3.77M | 422 | 0.084M |
| trees | 4 | 42,889 | 2.78M | 500 | 0.040M |
| lots | 344 | 344 | 1.65M | 25 | 0.300M |
| roads | 103 | 109 | 1.17M | 20 | 0.262M |
| buildings | 681 | 66,474 | 0.94M | 3,390 | 0.061M |
| terrain | 260 | 260 | 0.14M | 26 | 0.016M |
| furniture | 5 | 741 | 0.16M | 38 | 0.009M |
| sea, water | 2 | 2 | 0.06M | 2 | 0.061M |

Five largest instanced meshes: trees 23,314 x 92 = 2.14M (408 in view); vehicles 8,363 x 200 = 1.67M (344 in view); trees 13,037 x 30 = 0.39M (92 in view); vehicles 1,024 x 300 = 0.31M (0 in view); vehicles 1,024 x 288 = 0.29M (0 in view). Meshes are named `BufferGeometry` in the scene (no names set), so they are given by group, instances and triangles each.

Culling: three tests each mesh once against its bounding sphere, not each instance. Terrain, road and lot chunks are separate meshes, so whole chunks outside the view are skipped. Instanced meshes spanning the map (trees, vehicles, buildings) always pass, so every instance is submitted and vertex-shaded, and the shadow pass submits them again. Twelve of the vehicle meshes have frustum culling off; the vehicle pools submit all 18,940 slots, active or parked off-map.

## Antialiasing

Built without antialiasing on a fresh page load (GPU ms, with / without): integrated street 12.8 / 7.2, oblique 14.1 / 9.2, overview 14.3 / 9.8, night 13.8 / 9.4, water 11.4 / 7.4. Discrete: 4.9 / 3.8, 5.6 / 4.4, 5.9 / 4.3, 5.7 / 4.3, 5.1 / 4.1.

## Scale (integrated, baseline GPU ms and render-call ms)

| Target | Standing | Street GPU | Street render call | Overview GPU | Overview render call | Overview triangles |
| ---- | ---- | ---- | ---- | ---- | ---- | ---- |
| 500 | 198 | 4.4 | 11.9 | 4.6 | 11.6 | 9.75M |
| 1,500 | 681 | 6.6 | 15.2 | 7.3 | 15.7 | 12.4M |
| 3,000 | 1,396 | 12.8 | 9.9 | 14.3 | 6.8 | 15.8M |
| 6,000 | 2,812 | 12.9 | 23.8 | 23.0 | 34.9 | 24.4M |

GPU ms grows with the buildings and the triangle count; at 6,000 the overview frame is 35.7 ms. The render-call column for 500 and 1,500 is higher than at 3,000 because those runs read earlier in the post-build tail (the 20 s wait was inside it); the GPU column is not affected.

## Where the time goes, ranked (GPU ms in the oblique view; share of the baseline GPU ms)

| Rank | Cost | integrated | share | discrete | share |
| ---- | ---- | ---- | ---- | ---- | ---- |
| 1 | Vehicle pools (18,940 instances submitted, 422 in view) | 2.9 | 21% | 2.5 | 45% |
| 2 | Shadow pass (7.35M of 15.6M triangles) | 4.1 | 29% | 2.0 | 36% |
| 3 | Antialiasing | 4.9 | 35% | 1.2 | 21% |
| 4 | Bloom | 2.5 | 18% | 1.7 | 30% |
| 5 | Trees (42,889 instances, 500 in view) | 1.5 (inside spread) | 11% | 1.5 | 27% |
| 6 | Buildings | 1.2 (inside spread) | 9% | 1.0 | 18% |
| 7 | Lots and parked cars, roads | 0.8, 0.6 (inside spread) | 6%, 4% | 0.2, 0.2 | 4%, 4% |
| - | Terrain, water, sea, furniture, power, post pass, pixel ratio, canvas size, shadow-map size | no measurable change | | no measurable change | |

The shares overlap (the shadow pass and the vehicles and trees it draws are counted in each) and do not sum to 100%. The integrated card shows no sensitivity to pixel count (0.5 to 2 ratio all inside the spread), so its time is per-triangle and per-sample work, not fill.

## At 5,023 standing (target 13,700)

Target found by `--build-only`: 8,000 stood 3,739; 10,700 stood 4,499; 12,000 stood 4,670; 13,700 stood 5,023 (10,716 planned). Each run below waits for the render-call time to stop falling (read every ~5 s, at most 120 s) before it reads; the 5,023 city settled flat after 32 s on the integrated card and 21 s on the discrete card, the 2,812 city after 33 s. Frames here are above the 17.4 ms cap, so frame ms ranks directly. Spread is the sd over six readings in brackets.

Baseline, integrated:

| View | GPU ms | render call ms | upload ms | upload calls | frame mean ms | frame p95 ms | draw calls | triangles |
| ---- | ---- | ---- | ---- | ---- | ---- | ---- | ---- | ---- |
| street | 19.6 (2.5) | 22.4 (3.5) | 9.4 | 163 | 23.2 (3.2) | 34.7 | 434 | 24.28M |
| oblique | 20.2 (1.3) | 20.7 (2.1) | 7.8 | 223 | 21.9 (1.6) | 35.3 | 615 | 24.59M |
| overview | 33.2 (2.4) | 34.2 (2.4) | 10.5 | 232 | 34.9 (2.3) | 41.9 | 1016 | 27.70M |
| night | 20.4 (1.4) | 21.0 (2.4) | 8.2 | 224 | 22.1 (1.8) | 35.4 | 615 | 24.59M |
| water | 19.2 (1.5) | 16.7 (6.3) | 0.5 | 151 | 20.1 (2.3) | 29.6 | 444 | 24.01M |

Baseline, discrete:

| View | GPU ms | render call ms | upload ms | upload calls | frame mean ms | frame p95 ms | draw calls | triangles |
| ---- | ---- | ---- | ---- | ---- | ---- | ---- | ---- | ---- |
| street | 7.1 (0.2) | 11.1 (0.4) | 2.9 | 183 | 11.6 (0.4) | 13.3 | 447 | 24.28M |
| oblique | 7.3 (0.2) | 11.3 (0.4) | 2.7 | 248 | 11.8 (0.3) | 14.2 | 628 | 24.59M |
| overview | 10.7 (0.4) | 15.1 (0.6) | 1.5 | 256 | 15.7 (0.7) | 25.1 | 1029 | 27.70M |
| night | 7.1 (0.1) | 11.1 (0.3) | 2.6 | 248 | 11.7 (0.3) | 14.1 | 628 | 24.59M |
| water | 7.5 (0.2) | 11.4 (0.3) | 3.7 | 175 | 12.0 (0.3) | 13.8 | 457 | 24.01M |

On the discrete card the frame is below the cap in every view and the render call (11 to 15 ms) is larger than the GPU (7 to 11 ms): the page is the limit there.

Integrated, every case, street and overview:

| Case | street GPU | street render call | street upload ms / calls | street frame (p95) | overview GPU | overview render call | overview upload ms / calls | overview frame (p95) |
| ---- | ---- | ---- | ---- | ---- | ---- | ---- | ---- | ---- |
| base | 19.6 | 22.4 | 9.4 / 163 | 23.2 (34.7) | 33.2 | 34.2 | 10.5 / 232 | 34.9 (41.9) |
| shadows off | 10.0 (sd 8.2) | 11.5 (sd 13.0) | 18.2 / 94 | 20.7 (22.0) | 26.4 | 15.1 | 26.3 / 139 | 21.4 (35.4) |
| bloom off | 18.7 | 18.2 | 15.7 / 160 | 21.9 (34.9) | 32.8 | 33.5 | 10.0 / 233 | 34.4 (41.5) |
| hide vehicles | 11.8 | 6.2 | 0.2 / 131 | 17.5 (18.3) | 24.0 | 24.7 | 13.4 / 203 | 25.3 (35.7) |
| hide trees | 18.2 | 8.2 | 0.4 / 155 | 17.8 (23.8) | 31.0 | 31.8 | 19.8 / 231 | 32.8 (42.2) |
| hide buildings | 16.2 | 6.9 (sd 7.1) | 0.2 / 41 | 17.8 (18.5) | 27.6 | 28.1 | 4.3 / 45 | 28.7 (36.1) |
| hide lots | 19.5 | 15.5 (sd 8.1) | 7.8 / 159 | 20.0 (29.5) | 24.8 | 26.7 | 6.0 / 233 | 27.4 (35.7) |
| hide roads | 19.6 | 20.5 | 13.8 / 156 | 21.0 (35.5) | 27.0 | 28.1 | 0.5 / 229 | 28.8 (35.9) |
| hide everything | 0.2 | 0.9 | 0.0 / 6 | 17.8 (18.6) | 0.2 | 0.9 | 0.0 / 6 | 18.0 (18.7) |

Antialiasing off (separate page load, integrated, 5,023 standing; GPU / render call / frame ms): street 15.9 / 24.5 / 25.1, oblique 15.5 / 24.9 / 25.5, overview 26.9 / 36.3 / 37.0, night 15.2 / 24.7 / 25.3, water 14.7 / 23.6 / 24.2. GPU falls 3.7 to 6.3 ms; the render call and the frame do not fall (they read higher).

Census at this size, integrated (submitted in one pass against in view). The renderer reports 24.3M triangles in the street view (12.8M with shadows off) and 27.7M in the overview (16.0M); the scene submits 20.29M and has 1.31M in view in the street, 6.55M in the overview.

| Group | instances | triangles submitted | street: instances in view | street: triangles in view | overview: instances in view | overview: triangles in view |
| ---- | ---- | ---- | ---- | ---- | ---- | ---- |
| vehicles | 30,059 | 5.99M | 481 | 0.096M | 6,079 | 1.216M |
| lots | 728 | 4.60M | 26 | 0.411M | 245 | 2.088M |
| roads | 254 | 3.29M | 23 | 0.370M | 111 | 1.544M |
| buildings | 202,711 | 2.96M | 15,535 | 0.229M | 62,971 | 0.987M |
| trees | 42,889 | 2.78M | 1,366 | 0.089M | 7,077 | 0.437M |
| furniture | 2,077 | 0.47M | 160 | 0.036M | 695 | 0.157M |
| terrain, water, sea | 262 | 0.20M | 27 | 0.075M | 115 | 0.123M |

## At 2,812 standing (target 6,000)

Settled flat after 33 s (render call by reading: 16, 26, 27, 26 ms; the earlier scale row for this size read in the tail and is superseded by this one). Integrated.

| Case | street GPU | street render call | street upload ms / calls | street frame (p95) | overview GPU | overview render call | overview upload ms / calls | overview frame (p95) |
| ---- | ---- | ---- | ---- | ---- | ---- | ---- | ---- | ---- |
| base | 15.4 (1.3) | 9.0 (7.3) | 0.3 / 177 | 18.7 (19.7) | 26.9 (0.4) | 28.1 (0.1) | 15.8 / 232 | 28.8 (36.0) |
| shadows off | 7.9 (6.3) | 8.0 | 15.0 / 101 | 17.8 (23.9) | 21.7 | 6.8 | 37.1 / 137 | 17.6 (18.4) |
| bloom off | 14.0 (2.6) | 10.5 | 15.8 / 175 | 18.5 (23.8) | 28.6 (2.5) | 27.5 | 27.3 / 233 | 28.7 (35.8) |
| hide vehicles | 9.2 | 5.1 | 0.2 / 147 | 17.5 (18.1) | 18.5 | 19.6 | 8.9 / 203 | 20.3 (35.0) |
| hide trees | 13.8 | 6.1 | 0.3 / 171 | 17.5 (18.3) | 24.8 | 26.5 | 15.5 / 231 | 27.2 (35.8) |
| hide buildings | 12.9 | 2.0 | 0.1 / 41 | 17.5 (18.2) | 23.9 | 23.4 | 1.6 / 45 | 24.0 (35.5) |
| hide lots | 15.4 | 5.5 | 0.3 / 173 | 17.5 (18.4) | 19.5 | 20.7 | 1.3 / 233 | 21.2 (35.3) |
| hide roads | 15.3 | 5.5 | 0.3 / 169 | 17.4 (18.2) | 23.3 | 24.8 | 12.4 / 229 | 25.4 (35.7) |
| hide everything | 0.2 | 0.8 | 0.0 / 6 | 17.9 (18.6) | 0.2 | 0.8 | 0.0 / 6 | 18.0 (18.6) |

Draw calls (street / overview): base 426 / 1,107; hide buildings 83 / 612. Triangles: base 21.10M / 24.38M. Antialiasing off (GPU / frame ms): street 12.2 / 20.9, overview 23.0 / 32.0.

In the overview the render call equals the GPU time plus about 1 ms (28.1 against 26.9), so the call is waiting on the GPU there and the GPU sets the frame; in the street view the GPU (15.4) is under the cap and the frame is at it. The street render-call baseline of 23.8 ms in the scale table above is a read taken inside the post-build tail.

## After slice 1 (5,023 standing, target 13,700)

Slice 1: parked cars and trees one InstancedMesh a kind a map cell (`src/render/cellpool.ts`), moving-vehicle pools drawing live vehicles only. "main" is the tree before slice 1 plus the dev hooks of the probe (`fillTraffic`, the census columns). "cell N" is `?cell=N`, a cell N chunks (16 tiles) a side. Each run: `node tools/probes/frame-budget.mjs <url> --webgpu --buildings 13700 --ablate --cases base --runs 3 --census --out tools/probes/framecost --tag s1-<build>-<card>` (`--cell N`, `--traffic 1024`, `--views` as stated); files are `ablate-s1-*`, `census-s1-*`. Mean and (sd) are over six readings. The machine was busier than for the tables above (main reads 34 ms in the street where it read 23 ms then; another user's browser tests ran in the background), so compare rows within these tables, not with the tables above. Cell meshes start at 1,025 slots: three reads a mesh's matrices as a uniform array while 64 bytes a slot fits the device's 64 KB uniform block (`Instance.js` line 43, `WebGPUCapabilities.js` line 42), and a program is compiled for each array length; one slot more than 1,024 reads them as an attribute, which does not depend on capacity.

Integrated, base, three passes:

| View | Build | GPU ms | render call ms | upload ms | upload MB | frame mean ms | frame p95 ms | draw calls | triangles |
| ---- | ---- | ---- | ---- | ---- | ---- | ---- | ---- | ---- | ---- |
| 1-street | main | 19.3 (0.5) | 33.3 (0.7) | 14.9 (1.3) | 2.39 | 34.0 (0.8) | 51.0 (1.0) | 447 | 24.28M |
| 1-street | cell 1 | 9.0 (0.3) | 18.3 (0.9) | 5.6 (2.3) | 2.23 | 19.1 (1.1) | 35.8 (2.1) | 542 | 7.57M |
| 1-street | cell 2 | 9.3 (0.2) | 18.7 (0.5) | 5.9 (1.1) | 2.23 | 19.4 (0.5) | 37.2 (2.1) | 483 | 8.18M |
| 1-street | cell 4 | 9.4 (0.7) | 18.9 (0.4) | 1.2 (0.1) | 2.23 | 19.7 (0.4) | 38.6 (1.5) | 457 | 9.43M |
| 2-oblique | main | 17.9 (0.5) | 32.6 (1.0) | 18.5 (0.5) | 2.66 | 33.2 (1.0) | 49.9 (1.5) | 628 | 24.59M |
| 2-oblique | cell 1 | 8.4 (0.3) | 24.1 (10.0) | 11.8 (10.1) | 2.49 | 24.5 (9.9) | 40.4 (8.6) | 708 | 7.97M |
| 2-oblique | cell 2 | 10.4 (0.6) | 21.1 (0.9) | 4.7 (1.7) | 2.49 | 21.8 (1.0) | 39.2 (5.3) | 681 | 9.70M |
| 2-oblique | cell 4 | 12.6 (1.2) | 23.1 (1.6) | 0.7 (0.1) | 2.49 | 23.9 (1.6) | 45.9 (1.5) | 652 | 13.41M |
| 3-overview | main | 37.3 (1.0) | 52.6 (1.1) | 8.3 (0.5) | 2.69 | 53.3 (1.2) | 69.1 (0.5) | 1029 | 27.70M |
| 3-overview | cell 1 | 30.1 (6.8) | 46.4 (15.5) | 28.7 (15.3) | 2.52 | 47.0 (15.6) | 63.1 (17.1) | 1427 | 13.71M |
| 3-overview | cell 2 | 31.1 (0.4) | 41.6 (1.1) | 23.1 (1.2) | 2.52 | 42.3 (1.1) | 50.4 (7.0) | 1181 | 15.13M |
| 3-overview | cell 4 | 32.1 (1.6) | 42.7 (1.6) | 25.2 (1.6) | 2.52 | 43.4 (1.6) | 58.0 (5.9) | 1085 | 17.89M |
| 4-oblique-night | main | 17.9 (0.7) | 32.3 (1.2) | 17.4 (1.7) | 2.66 | 33.1 (1.3) | 45.6 (8.3) | 628 | 24.59M |
| 4-oblique-night | cell 1 | 8.5 (0.3) | 24.1 (9.1) | 10.5 (10.3) | 2.49 | 24.6 (9.0) | 40.4 (8.7) | 697 | 7.75M |
| 4-oblique-night | cell 2 | 9.3 (0.6) | 18.9 (1.0) | 3.5 (1.8) | 2.49 | 19.7 (1.0) | 37.8 (2.3) | 671 | 8.40M |
| 4-oblique-night | cell 4 | 12.9 (0.2) | 23.1 (0.4) | 0.7 (0.0) | 2.49 | 23.9 (0.4) | 46.1 (1.0) | 651 | 12.96M |
| 5-water | main | 16.8 (0.8) | 30.7 (0.9) | 14.9 (0.5) | 2.36 | 31.3 (0.9) | 39.1 (7.3) | 457 | 24.01M |
| 5-water | cell 1 | 6.8 (0.6) | 20.4 (8.5) | 9.5 (10.2) | 2.19 | 21.0 (8.5) | 33.3 (15.1) | 461 | 6.98M |
| 5-water | cell 2 | 8.2 (0.1) | 17.0 (0.4) | 4.8 (0.5) | 2.19 | 17.7 (0.4) | 34.3 (1.4) | 446 | 7.45M |
| 5-water | cell 4 | 8.7 (0.8) | 16.9 (1.6) | 6.2 (2.6) | 2.19 | 17.7 (1.6) | 31.3 (9.2) | 446 | 8.99M |

Discrete, base, three passes:

| View | Build | GPU ms | render call ms | upload ms | upload MB | frame mean ms | frame p95 ms | draw calls | triangles |
| ---- | ---- | ---- | ---- | ---- | ---- | ---- | ---- | ---- | ---- |
| 1-street | main | 8.3 (0.1) | 12.8 (0.2) | 1.9 (0.6) | 2.39 | 13.5 (0.1) | 15.9 (0.4) | 447 | 24.28M |
| 1-street | cell 1 | 3.1 (0.1) | 13.7 (1.2) | 0.6 (0.1) | 2.23 | 14.5 (1.2) | 21.6 (6.9) | 542 | 7.57M |
| 1-street | cell 2 | 3.3 (0.1) | 11.2 (2.6) | 0.5 (0.1) | 2.23 | 11.7 (2.7) | 18.0 (8.1) | 483 | 8.18M |
| 1-street | cell 4 | 3.6 (0.1) | 10.7 (0.3) | 0.5 (0.0) | 2.23 | 11.2 (0.4) | 15.2 (0.6) | 457 | 9.43M |
| 2-oblique | main | 8.5 (0.1) | 14.1 (0.8) | 1.1 (0.5) | 2.66 | 14.9 (0.9) | 18.2 (1.7) | 628 | 24.59M |
| 2-oblique | cell 1 | 3.4 (0.1) | 19.7 (4.5) | 0.8 (0.1) | 2.49 | 20.5 (4.6) | 37.7 (9.4) | 708 | 7.97M |
| 2-oblique | cell 2 | 4.1 (0.2) | 13.0 (1.6) | 0.6 (0.1) | 2.49 | 13.5 (1.6) | 23.9 (9.6) | 681 | 9.70M |
| 2-oblique | cell 4 | 5.3 (0.3) | 15.1 (1.6) | 0.7 (0.1) | 2.49 | 15.8 (1.6) | 32.9 (2.4) | 652 | 13.41M |
| 3-overview | main | 12.9 (0.1) | 18.4 (0.2) | 1.0 (0.1) | 2.69 | 19.0 (0.3) | 38.2 (0.9) | 1029 | 27.70M |
| 3-overview | cell 1 | 7.9 (0.2) | 26.9 (4.3) | 0.8 (0.1) | 2.52 | 27.7 (4.3) | 46.7 (0.2) | 1427 | 13.71M |
| 3-overview | cell 2 | 9.7 (0.8) | 17.2 (2.0) | 0.7 (0.0) | 2.52 | 17.8 (2.0) | 33.1 (1.5) | 1181 | 15.13M |
| 3-overview | cell 4 | 10.5 (0.6) | 17.1 (1.5) | 0.7 (0.1) | 2.52 | 17.7 (1.5) | 33.5 (0.7) | 1085 | 17.89M |
| 4-oblique-night | main | 8.5 (0.1) | 13.5 (0.5) | 1.5 (0.3) | 2.66 | 14.2 (0.5) | 17.9 (1.3) | 628 | 24.59M |
| 4-oblique-night | cell 1 | 3.3 (0.2) | 17.0 (1.2) | 0.7 (0.0) | 2.49 | 17.6 (1.2) | 33.5 (6.6) | 697 | 7.75M |
| 4-oblique-night | cell 2 | 3.5 (0.1) | 12.6 (2.0) | 0.6 (0.1) | 2.49 | 13.2 (1.9) | 24.6 (6.8) | 671 | 8.40M |
| 4-oblique-night | cell 4 | 5.3 (0.1) | 12.9 (1.5) | 0.7 (0.1) | 2.49 | 13.4 (1.5) | 28.9 (6.0) | 651 | 12.96M |
| 5-water | main | 8.9 (0.0) | 13.6 (0.0) | 2.7 (0.5) | 2.36 | 14.4 (0.0) | 16.7 (0.4) | 457 | 24.01M |
| 5-water | cell 1 | 3.5 (0.1) | 12.4 (1.6) | 0.5 (0.1) | 2.19 | 13.0 (1.7) | 16.2 (1.7) | 461 | 6.98M |
| 5-water | cell 2 | 4.0 (0.2) | 9.8 (1.0) | 0.5 (0.0) | 2.19 | 10.3 (1.1) | 15.0 (1.3) | 446 | 7.45M |
| 5-water | cell 4 | 4.6 (0.3) | 10.0 (1.0) | 0.5 (0.0) | 2.19 | 10.6 (1.0) | 14.7 (0.6) | 446 | 8.99M |

Instance buffers (matrix and colour of every instanced mesh) and the renderer's triangles with shadows on and off, street view, integrated:

| Build | instance buffers MB | triangles on | triangles off | draw calls on / off |
| ---- | ---- | ---- | ---- | ---- |
| main | 48.0 | 24.28M | 12.76M | 447 / 268 |
| cell 1 | 114.8 | 7.57M | 4.48M | 542 / 333 |
| cell 2 | 65.3 | 8.18M | 4.73M | 483 / 289 |
| cell 4 | 52.1 | 9.43M | 5.45M | 457 / 274 |

With 1,024 vehicles standing on the roads (integrated, base, three passes):

| View | Build | GPU ms | render call ms | upload ms | frame mean ms | frame p95 ms | draw calls | triangles |
| ---- | ---- | ---- | ---- | ---- | ---- | ---- | ---- | ---- |
| 1-street | main | 17.7 (0.2) | 30.6 (0.5) | 12.5 (0.5) | 31.9 (0.5) | 39.5 (6.0) | 447 | 24.28M |
| 1-street | cell 2 | 9.5 (0.1) | 18.4 (0.2) | 6.5 (0.8) | 19.6 (0.3) | 34.9 (0.4) | 489 | 8.59M |
| 3-overview | main | 32.0 (0.2) | 46.5 (1.0) | 7.0 (0.3) | 47.7 (0.9) | 59.7 (3.3) | 1029 | 27.70M |
| 3-overview | cell 2 | 28.2 (0.3) | 38.0 (1.0) | 19.0 (0.9) | 39.2 (0.9) | 50.7 (2.1) | 1187 | 15.54M |
| 4-oblique-night | main | 17.2 (0.2) | 31.0 (1.0) | 15.6 (0.3) | 32.2 (1.0) | 46.0 (1.1) | 628 | 24.59M |
| 4-oblique-night | cell 2 | 9.1 (0.1) | 18.9 (0.6) | 2.0 (0.2) | 20.1 (0.6) | 34.6 (0.7) | 677 | 8.81M |

Census, integrated, main against cell 2 (meshes drawn / in the scene; triangles drawn / in view):

| Group | Build | street meshes | street triangles drawn | street triangles in view | overview meshes | overview triangles drawn | overview triangles in view |
| ---- | ---- | ---- | ---- | ---- | ---- | ---- | ---- |
| vehicles | main | 13/16 | 5.93M | 0.10M | 16/16 | 5.99M | 1.22M |
| vehicles | cell 2 | 11/13 | 0.02M | 0.00M | 13/13 | 0.03M | 0.00M |
| lots | main | 26/728 | 0.41M | 0.41M | 245/728 | 2.09M | 2.09M |
| lots | cell 2 | 30/799 | 0.43M | 0.42M | 281/799 | 4.34M | 3.16M |
| roads | main | 25/246 | 0.37M | 0.37M | 111/246 | 1.54M | 1.54M |
| roads | cell 2 | 25/246 | 0.37M | 0.37M | 111/246 | 1.54M | 1.54M |
| buildings | main | 147/292 | 2.73M | 0.23M | 263/292 | 2.95M | 0.99M |
| buildings | cell 2 | 147/292 | 2.73M | 0.23M | 263/292 | 2.95M | 0.99M |
| trees | main | 4/4 | 2.78M | 0.09M | 4/4 | 2.78M | 0.44M |
| trees | cell 2 | 23/189 | 0.41M | 0.19M | 107/189 | 1.77M | 0.89M |
| other:cellpool | cell 2 | 9/40 | 0.23M | 0.09M | 23/40 | 0.54M | 0.31M |
| furniture | main | 5/5 | 0.47M | 0.04M | 5/5 | 0.47M | 0.16M |
| furniture | cell 2 | 5/5 | 0.47M | 0.04M | 5/5 | 0.47M | 0.16M |

Notes on the census table: on main the parked cars and home cars count under `vehicles` (the pool class lives in `vehicles.ts`); on this branch the parked cars count under `lots` and the home cars under `other:cellpool`. "Meshes" is drawn / in the scene; a mesh three drops whole is not drawn.

Sun shadow (grown town, WebGPU, `__slimcity.setShadows`): shadows draw. At mid-morning a water tower throws a dark soft-edged shadow across the grass and its pad, and poles lay thin shadows on the road; at noon the tower's shadow is a short dark patch on its pad. Parked cars, trees and low walls show no shadow of their own in the frames taken (the sun is behind them from that camera). With `setShadows(false)` all of it is gone. `setShadows(false)` followed by `setShadows(true, 4096)` does not bring the shadow back and logs `Cannot read properties of null (reading 'depthTexture')` once (`src/main.ts` hook `setShadows`).

Grown town, sim at speed 1, oblique view (600 frames after 12 s): main 55 and 64 ms mean (p95 217 and 233), this branch 45 and 47 ms (p95 208 and 208). Both have a p95 near 200 ms from the sim's snapshot work. Frames a second apart show cars moving on the street, parked cars and trees in place, no flicker.

Tint: on the WebGL2 fallback a parked car, a bus body and building walls show a high-frequency speckle; on WebGPU the same crops are flat, on main and on this branch.

## Not measured

- A live simulation: the sim is paused, so traffic and walkers do not move and no snapshots arrive. The 29 to 47 ms of a played city may include per-frame buffer updates from motion that this run does not have.
- Pure CPU time on the integrated card: the render call waits on the GPU queue there, and its profile is distorted by the profiler.
- True frame time above 17.4 ms below the cap (the cap hides it); GPU ms stands in for it.
- 3,000 buildings standing on the discrete card and 1,500 or 6,000 on it; the scale runs are integrated only.
- WebGL2 fallback.

## Files

`ablate-<tag>.json` and `.md` (all cases, per view, with spreads), `census-<tag>.json` (triangles by group and mesh, all views), `profile-<tag>.json` (main-thread profile), `result-<tag>.json` and `.md` (the probe's standard report for the run, including the empty-map baseline and the first city read). Tags: `integrated`, `discrete`, `noaa-integrated`, `noaa-discrete`, `scale-500`, `scale-1500`, `scale-6000`. Re-run: `node tools/probes/frame-budget.mjs http://localhost:5173 --webgpu --buildings 3000 --out tools/probes/framecost --ablate --census --profile --tag <name>`.
