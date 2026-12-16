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

| Card       | View     | GPU ms     | render call ms | frame ms | draw calls | triangles |
| ---------- | -------- | ---------- | -------------- | -------- | ---------- | --------- |
| integrated | street   | 12.8 (3.4) | 9.9            | 17.9     | 378        | 15.1M     |
| integrated | oblique  | 14.1 (0.3) | 5.9            | 17.4     | 513        | 15.6M     |
| integrated | overview | 14.3 (0.2) | 6.8            | 17.4     | 633        | 15.8M     |
| integrated | night    | 13.8 (0.4) | 5.9            | 17.4     | 514        | 15.7M     |
| integrated | water    | 11.4 (0.1) | 2.8            | 17.4     | 214        | 13.6M     |
| discrete   | street   | 4.9 (0.4)  | 4.8            | 17.5     | 378        | 15.1M     |
| discrete   | oblique  | 5.6 (0.1)  | 5.8            | 17.5     | 513        | 15.6M     |
| discrete   | overview | 5.9 (0.1)  | 7.6            | 17.5     | 633        | 15.8M     |
| discrete   | night    | 5.7 (0.1)  | 5.9            | 17.5     | 514        | 15.7M     |
| discrete   | water    | 5.1 (0.1)  | 3.0            | 17.5     | 214        | 13.6M     |

Change in GPU ms from the baseline, oblique and overview (mean change, sd of the case). The other views and the render-call tables are in `ablate-*.md` and `ablate-*.json`.

| Case                                                    | integrated oblique  | integrated overview | discrete oblique                   | discrete overview |
| ------------------------------------------------------- | ------------------- | ------------------- | ---------------------------------- | ----------------- |
| shadows off                                             | -4.1 (1.8)          | n.m. (-1.1, sd 2.5) | -2.0                               | -1.9              |
| shadow map 2048 / 1024                                  | n.m.                | n.m.                | n.m.                               | n.m.              |
| post pass off (direct render)                           | n.m.                | n.m.                | n.m.                               | n.m.              |
| bloom off                                               | -2.5                | -2.6                | -1.7                               | -1.8              |
| antialiasing off (page reload)                          | -4.9                | -4.5                | -1.2                               | -1.6              |
| pixel ratio 1 / 2, canvas 0.75 / 0.5                    | n.m.                | n.m.                | n.m.                               | n.m.              |
| hide terrain, water, sea, roads, furniture, lots, power | n.m.                | n.m.                | n.m. (terrain, lots -0.4 overview) | n.m.              |
| hide trees                                              | n.m. (-1.5, sd 1.6) | n.m. (-1.6, sd 1.6) | -1.5                               | -1.6              |
| hide buildings                                          | n.m. (-1.2, sd 1.9) | n.m. (-0.8, sd 2.1) | -1.0                               | -1.1              |
| hide vehicles                                           | -2.9                | -2.7                | -2.5                               | -2.7              |
| hide everything (sky and post only)                     | -13.9               | -14.2               | -5.2                               | -5.5              |

Groups hidden: terrain = terrain chunks; water = the lake/river surface; sea = the far sea mesh alone; trees = tree meshes; roads = road mesh, free roads, bridges, guideway, tram stations; furniture = road furniture, lamps, sound walls, bus stops; buildings = building instancer, massing, utility kits, landmarks, farms, landfill; lots = lot grounds and parked cars; vehicles = traffic, service vehicles, transit, pedestrians; power = pole lines and cables. Groups are identified by the renderer file that added each object to the scene.

Shadow-map size, bloom-off and shadows-off re-allocate or compile on the switch: their first frames cost 20 to 45 ms on the page side (the integrated 2048 and 1024 shadow rows carry that, hence the large spread); their GPU figures are read after the 0.7 s wait.

## Is it the GPU or the page?

- Integrated, steady state (after ~30 s): GPU 14.1 ms and render call 5.9 ms in the oblique view; the GPU is the larger share and sets the frame once it passes 17 ms (the 6,000 target: GPU 23.0 ms, frame 35.7 ms in the overview). Discrete: GPU 5.6 ms, main thread 5.8 to 7.6 ms; the page is the larger share and the frame sits at the cap.
- Right after a build the page is the cost: render-call ms on the integrated card reads 40.6 at 14 s, 27.4 at 22 s, 17.8 at 27 s and holds near 17 to 18 for the next minute (paced frame 43.5, 29.2, 19.7 ms); on the discrete card it is 7 ms from the first read. This is the 29 to 47 ms a fresh city shows. The first city read in `result-integrated.json` (33 ms street) is this tail.
- Main-thread top functions, discrete card (a clean profile, per frame): `updateAttribute`, `_update`, `_projectObject` (three.js renderer internals, about 0.5 ms each), then `updateMatrixWorld`. The integrated profile is distorted by the profiler (frame 21.7 against 17.4) and is dominated by native waits: `writeBuffer` 12.1 ms, `createCommandEncoder` 7.3, `setVertexBuffer` 5.8 per frame (oblique); `writeBuffer` is called from three's `updateBinding` (per-object uniform writes), about 179 calls and 1.95 MB per frame.
- The page writes the same 1.9 MB in 179 `writeBuffer` calls each frame on both cards; with all building meshes hidden it is 46 calls and 1.4 MB.

## Triangles (oblique view, 3,000 target)

The renderer reports 15.6M triangles a frame: 7.35M in the shadow pass and 8.28M in the scene pass (shadows off). The scene holds 10.68M triangles submitted in one pass across 1,423 meshes; **0.83M are in view** (0.26M street, 2.06M overview).

| Group      | meshes | instances | triangles submitted | instances in view | triangles in view |
| ---------- | ------ | --------- | ------------------- | ----------------- | ----------------- |
| vehicles   | 17     | 18,940    | 3.77M               | 422               | 0.084M            |
| trees      | 4      | 42,889    | 2.78M               | 500               | 0.040M            |
| lots       | 344    | 344       | 1.65M               | 25                | 0.300M            |
| roads      | 103    | 109       | 1.17M               | 20                | 0.262M            |
| buildings  | 681    | 66,474    | 0.94M               | 3,390             | 0.061M            |
| terrain    | 260    | 260       | 0.14M               | 26                | 0.016M            |
| furniture  | 5      | 741       | 0.16M               | 38                | 0.009M            |
| sea, water | 2      | 2         | 0.06M               | 2                 | 0.061M            |

Five largest instanced meshes: trees 23,314 x 92 = 2.14M (408 in view); vehicles 8,363 x 200 = 1.67M (344 in view); trees 13,037 x 30 = 0.39M (92 in view); vehicles 1,024 x 300 = 0.31M (0 in view); vehicles 1,024 x 288 = 0.29M (0 in view). Meshes are named `BufferGeometry` in the scene (no names set), so they are given by group, instances and triangles each.

Culling: three tests each mesh once against its bounding sphere, not each instance. Terrain, road and lot chunks are separate meshes, so whole chunks outside the view are skipped. Instanced meshes spanning the map (trees, vehicles, buildings) always pass, so every instance is submitted and vertex-shaded, and the shadow pass submits them again. Twelve of the vehicle meshes have frustum culling off; the vehicle pools submit all 18,940 slots, active or parked off-map.

## Antialiasing

Built without antialiasing on a fresh page load (GPU ms, with / without): integrated street 12.8 / 7.2, oblique 14.1 / 9.2, overview 14.3 / 9.8, night 13.8 / 9.4, water 11.4 / 7.4. Discrete: 4.9 / 3.8, 5.6 / 4.4, 5.9 / 4.3, 5.7 / 4.3, 5.1 / 4.1.

## Scale (integrated, baseline GPU ms and render-call ms)

| Target | Standing | Street GPU | Street render call | Overview GPU | Overview render call | Overview triangles |
| ------ | -------- | ---------- | ------------------ | ------------ | -------------------- | ------------------ |
| 500    | 198      | 4.4        | 11.9               | 4.6          | 11.6                 | 9.75M              |
| 1,500  | 681      | 6.6        | 15.2               | 7.3          | 15.7                 | 12.4M              |
| 3,000  | 1,396    | 12.8       | 9.9                | 14.3         | 6.8                  | 15.8M              |
| 6,000  | 2,812    | 12.9       | 23.8               | 23.0         | 34.9                 | 24.4M              |

GPU ms grows with the buildings and the triangle count; at 6,000 the overview frame is 35.7 ms. The render-call column for 500 and 1,500 is higher than at 3,000 because those runs read earlier in the post-build tail (the 20 s wait was inside it); the GPU column is not affected.

## Where the time goes, ranked (GPU ms in the oblique view; share of the baseline GPU ms)

| Rank | Cost                                                                                        | integrated               | share  | discrete             | share  |
| ---- | ------------------------------------------------------------------------------------------- | ------------------------ | ------ | -------------------- | ------ |
| 1    | Vehicle pools (18,940 instances submitted, 422 in view)                                     | 2.9                      | 21%    | 2.5                  | 45%    |
| 2    | Shadow pass (7.35M of 15.6M triangles)                                                      | 4.1                      | 29%    | 2.0                  | 36%    |
| 3    | Antialiasing                                                                                | 4.9                      | 35%    | 1.2                  | 21%    |
| 4    | Bloom                                                                                       | 2.5                      | 18%    | 1.7                  | 30%    |
| 5    | Trees (42,889 instances, 500 in view)                                                       | 1.5 (inside spread)      | 11%    | 1.5                  | 27%    |
| 6    | Buildings                                                                                   | 1.2 (inside spread)      | 9%     | 1.0                  | 18%    |
| 7    | Lots and parked cars, roads                                                                 | 0.8, 0.6 (inside spread) | 6%, 4% | 0.2, 0.2             | 4%, 4% |
| -    | Terrain, water, sea, furniture, power, post pass, pixel ratio, canvas size, shadow-map size | no measurable change     |        | no measurable change |        |

The shares overlap (the shadow pass and the vehicles and trees it draws are counted in each) and do not sum to 100%. The integrated card shows no sensitivity to pixel count (0.5 to 2 ratio all inside the spread), so its time is per-triangle and per-sample work, not fill.

## At 5,023 standing (target 13,700)

Target found by `--build-only`: 8,000 stood 3,739; 10,700 stood 4,499; 12,000 stood 4,670; 13,700 stood 5,023 (10,716 planned). Each run below waits for the render-call time to stop falling (read every ~5 s, at most 120 s) before it reads; the 5,023 city settled flat after 32 s on the integrated card and 21 s on the discrete card, the 2,812 city after 33 s. Frames here are above the 17.4 ms cap, so frame ms ranks directly. Spread is the sd over six readings in brackets.

Baseline, integrated:

| View     | GPU ms     | render call ms | upload ms | upload calls | frame mean ms | frame p95 ms | draw calls | triangles |
| -------- | ---------- | -------------- | --------- | ------------ | ------------- | ------------ | ---------- | --------- |
| street   | 19.6 (2.5) | 22.4 (3.5)     | 9.4       | 163          | 23.2 (3.2)    | 34.7         | 434        | 24.28M    |
| oblique  | 20.2 (1.3) | 20.7 (2.1)     | 7.8       | 223          | 21.9 (1.6)    | 35.3         | 615        | 24.59M    |
| overview | 33.2 (2.4) | 34.2 (2.4)     | 10.5      | 232          | 34.9 (2.3)    | 41.9         | 1016       | 27.70M    |
| night    | 20.4 (1.4) | 21.0 (2.4)     | 8.2       | 224          | 22.1 (1.8)    | 35.4         | 615        | 24.59M    |
| water    | 19.2 (1.5) | 16.7 (6.3)     | 0.5       | 151          | 20.1 (2.3)    | 29.6         | 444        | 24.01M    |

Baseline, discrete:

| View     | GPU ms     | render call ms | upload ms | upload calls | frame mean ms | frame p95 ms | draw calls | triangles |
| -------- | ---------- | -------------- | --------- | ------------ | ------------- | ------------ | ---------- | --------- |
| street   | 7.1 (0.2)  | 11.1 (0.4)     | 2.9       | 183          | 11.6 (0.4)    | 13.3         | 447        | 24.28M    |
| oblique  | 7.3 (0.2)  | 11.3 (0.4)     | 2.7       | 248          | 11.8 (0.3)    | 14.2         | 628        | 24.59M    |
| overview | 10.7 (0.4) | 15.1 (0.6)     | 1.5       | 256          | 15.7 (0.7)    | 25.1         | 1029       | 27.70M    |
| night    | 7.1 (0.1)  | 11.1 (0.3)     | 2.6       | 248          | 11.7 (0.3)    | 14.1         | 628        | 24.59M    |
| water    | 7.5 (0.2)  | 11.4 (0.3)     | 3.7       | 175          | 12.0 (0.3)    | 13.8         | 457        | 24.01M    |

On the discrete card the frame is below the cap in every view and the render call (11 to 15 ms) is larger than the GPU (7 to 11 ms): the page is the limit there.

Integrated, every case, street and overview:

| Case            | street GPU    | street render call | street upload ms / calls | street frame (p95) | overview GPU | overview render call | overview upload ms / calls | overview frame (p95) |
| --------------- | ------------- | ------------------ | ------------------------ | ------------------ | ------------ | -------------------- | -------------------------- | -------------------- |
| base            | 19.6          | 22.4               | 9.4 / 163                | 23.2 (34.7)        | 33.2         | 34.2                 | 10.5 / 232                 | 34.9 (41.9)          |
| shadows off     | 10.0 (sd 8.2) | 11.5 (sd 13.0)     | 18.2 / 94                | 20.7 (22.0)        | 26.4         | 15.1                 | 26.3 / 139                 | 21.4 (35.4)          |
| bloom off       | 18.7          | 18.2               | 15.7 / 160               | 21.9 (34.9)        | 32.8         | 33.5                 | 10.0 / 233                 | 34.4 (41.5)          |
| hide vehicles   | 11.8          | 6.2                | 0.2 / 131                | 17.5 (18.3)        | 24.0         | 24.7                 | 13.4 / 203                 | 25.3 (35.7)          |
| hide trees      | 18.2          | 8.2                | 0.4 / 155                | 17.8 (23.8)        | 31.0         | 31.8                 | 19.8 / 231                 | 32.8 (42.2)          |
| hide buildings  | 16.2          | 6.9 (sd 7.1)       | 0.2 / 41                 | 17.8 (18.5)        | 27.6         | 28.1                 | 4.3 / 45                   | 28.7 (36.1)          |
| hide lots       | 19.5          | 15.5 (sd 8.1)      | 7.8 / 159                | 20.0 (29.5)        | 24.8         | 26.7                 | 6.0 / 233                  | 27.4 (35.7)          |
| hide roads      | 19.6          | 20.5               | 13.8 / 156               | 21.0 (35.5)        | 27.0         | 28.1                 | 0.5 / 229                  | 28.8 (35.9)          |
| hide everything | 0.2           | 0.9                | 0.0 / 6                  | 17.8 (18.6)        | 0.2          | 0.9                  | 0.0 / 6                    | 18.0 (18.7)          |

Antialiasing off (separate page load, integrated, 5,023 standing; GPU / render call / frame ms): street 15.9 / 24.5 / 25.1, oblique 15.5 / 24.9 / 25.5, overview 26.9 / 36.3 / 37.0, night 15.2 / 24.7 / 25.3, water 14.7 / 23.6 / 24.2. GPU falls 3.7 to 6.3 ms; the render call and the frame do not fall (they read higher).

Census at this size, integrated (submitted in one pass against in view). The renderer reports 24.3M triangles in the street view (12.8M with shadows off) and 27.7M in the overview (16.0M); the scene submits 20.29M and has 1.31M in view in the street, 6.55M in the overview.

| Group               | instances | triangles submitted | street: instances in view | street: triangles in view | overview: instances in view | overview: triangles in view |
| ------------------- | --------- | ------------------- | ------------------------- | ------------------------- | --------------------------- | --------------------------- |
| vehicles            | 30,059    | 5.99M               | 481                       | 0.096M                    | 6,079                       | 1.216M                      |
| lots                | 728       | 4.60M               | 26                        | 0.411M                    | 245                         | 2.088M                      |
| roads               | 254       | 3.29M               | 23                        | 0.370M                    | 111                         | 1.544M                      |
| buildings           | 202,711   | 2.96M               | 15,535                    | 0.229M                    | 62,971                      | 0.987M                      |
| trees               | 42,889    | 2.78M               | 1,366                     | 0.089M                    | 7,077                       | 0.437M                      |
| furniture           | 2,077     | 0.47M               | 160                       | 0.036M                    | 695                         | 0.157M                      |
| terrain, water, sea | 262       | 0.20M               | 27                        | 0.075M                    | 115                         | 0.123M                      |

## At 2,812 standing (target 6,000)

Settled flat after 33 s (render call by reading: 16, 26, 27, 26 ms; the earlier scale row for this size read in the tail and is superseded by this one). Integrated.

| Case            | street GPU | street render call | street upload ms / calls | street frame (p95) | overview GPU | overview render call | overview upload ms / calls | overview frame (p95) |
| --------------- | ---------- | ------------------ | ------------------------ | ------------------ | ------------ | -------------------- | -------------------------- | -------------------- |
| base            | 15.4 (1.3) | 9.0 (7.3)          | 0.3 / 177                | 18.7 (19.7)        | 26.9 (0.4)   | 28.1 (0.1)           | 15.8 / 232                 | 28.8 (36.0)          |
| shadows off     | 7.9 (6.3)  | 8.0                | 15.0 / 101               | 17.8 (23.9)        | 21.7         | 6.8                  | 37.1 / 137                 | 17.6 (18.4)          |
| bloom off       | 14.0 (2.6) | 10.5               | 15.8 / 175               | 18.5 (23.8)        | 28.6 (2.5)   | 27.5                 | 27.3 / 233                 | 28.7 (35.8)          |
| hide vehicles   | 9.2        | 5.1                | 0.2 / 147                | 17.5 (18.1)        | 18.5         | 19.6                 | 8.9 / 203                  | 20.3 (35.0)          |
| hide trees      | 13.8       | 6.1                | 0.3 / 171                | 17.5 (18.3)        | 24.8         | 26.5                 | 15.5 / 231                 | 27.2 (35.8)          |
| hide buildings  | 12.9       | 2.0                | 0.1 / 41                 | 17.5 (18.2)        | 23.9         | 23.4                 | 1.6 / 45                   | 24.0 (35.5)          |
| hide lots       | 15.4       | 5.5                | 0.3 / 173                | 17.5 (18.4)        | 19.5         | 20.7                 | 1.3 / 233                  | 21.2 (35.3)          |
| hide roads      | 15.3       | 5.5                | 0.3 / 169                | 17.4 (18.2)        | 23.3         | 24.8                 | 12.4 / 229                 | 25.4 (35.7)          |
| hide everything | 0.2        | 0.8                | 0.0 / 6                  | 17.9 (18.6)        | 0.2          | 0.8                  | 0.0 / 6                    | 18.0 (18.6)          |

Draw calls (street / overview): base 426 / 1,107; hide buildings 83 / 612. Triangles: base 21.10M / 24.38M. Antialiasing off (GPU / frame ms): street 12.2 / 20.9, overview 23.0 / 32.0.

In the overview the render call equals the GPU time plus about 1 ms (28.1 against 26.9), so the call is waiting on the GPU there and the GPU sets the frame; in the street view the GPU (15.4) is under the cap and the frame is at it. The street render-call baseline of 23.8 ms in the scale table above is a read taken inside the post-build tail.

## After slice 1 (5,023 standing, target 13,700)

Slice 1: parked cars and trees one InstancedMesh a kind a map cell (`src/render/cellpool.ts`), moving-vehicle pools drawing live vehicles only. "main" is the tree before slice 1 plus the dev hooks of the probe (`fillTraffic`, the census columns). "cell N" is `?cell=N`, a cell N chunks (16 tiles) a side. Each run: `node tools/probes/frame-budget.mjs <url> --webgpu --buildings 13700 --ablate --cases base --runs 3 --census --out tools/probes/framecost --tag s1-<build>-<card>` (`--cell N`, `--traffic 1024`, `--views` as stated); files are `ablate-s1-*`, `census-s1-*`. Mean and (sd) are over six readings. The machine was busier than for the tables above (main reads 34 ms in the street where it read 23 ms then; another user's browser tests ran in the background), so compare rows within these tables, not with the tables above. Cell meshes start at 1,025 slots: three reads a mesh's matrices as a uniform array while 64 bytes a slot fits the device's 64 KB uniform block (`Instance.js` line 43, `WebGPUCapabilities.js` line 42), and a program is compiled for each array length; one slot more than 1,024 reads them as an attribute, which does not depend on capacity.

Integrated, base, three passes:

| View            | Build  | GPU ms     | render call ms | upload ms   | upload MB | frame mean ms | frame p95 ms | draw calls | triangles |
| --------------- | ------ | ---------- | -------------- | ----------- | --------- | ------------- | ------------ | ---------- | --------- |
| 1-street        | main   | 19.3 (0.5) | 33.3 (0.7)     | 14.9 (1.3)  | 2.39      | 34.0 (0.8)    | 51.0 (1.0)   | 447        | 24.28M    |
| 1-street        | cell 1 | 9.0 (0.3)  | 18.3 (0.9)     | 5.6 (2.3)   | 2.23      | 19.1 (1.1)    | 35.8 (2.1)   | 542        | 7.57M     |
| 1-street        | cell 2 | 9.3 (0.2)  | 18.7 (0.5)     | 5.9 (1.1)   | 2.23      | 19.4 (0.5)    | 37.2 (2.1)   | 483        | 8.18M     |
| 1-street        | cell 4 | 9.4 (0.7)  | 18.9 (0.4)     | 1.2 (0.1)   | 2.23      | 19.7 (0.4)    | 38.6 (1.5)   | 457        | 9.43M     |
| 2-oblique       | main   | 17.9 (0.5) | 32.6 (1.0)     | 18.5 (0.5)  | 2.66      | 33.2 (1.0)    | 49.9 (1.5)   | 628        | 24.59M    |
| 2-oblique       | cell 1 | 8.4 (0.3)  | 24.1 (10.0)    | 11.8 (10.1) | 2.49      | 24.5 (9.9)    | 40.4 (8.6)   | 708        | 7.97M     |
| 2-oblique       | cell 2 | 10.4 (0.6) | 21.1 (0.9)     | 4.7 (1.7)   | 2.49      | 21.8 (1.0)    | 39.2 (5.3)   | 681        | 9.70M     |
| 2-oblique       | cell 4 | 12.6 (1.2) | 23.1 (1.6)     | 0.7 (0.1)   | 2.49      | 23.9 (1.6)    | 45.9 (1.5)   | 652        | 13.41M    |
| 3-overview      | main   | 37.3 (1.0) | 52.6 (1.1)     | 8.3 (0.5)   | 2.69      | 53.3 (1.2)    | 69.1 (0.5)   | 1029       | 27.70M    |
| 3-overview      | cell 1 | 30.1 (6.8) | 46.4 (15.5)    | 28.7 (15.3) | 2.52      | 47.0 (15.6)   | 63.1 (17.1)  | 1427       | 13.71M    |
| 3-overview      | cell 2 | 31.1 (0.4) | 41.6 (1.1)     | 23.1 (1.2)  | 2.52      | 42.3 (1.1)    | 50.4 (7.0)   | 1181       | 15.13M    |
| 3-overview      | cell 4 | 32.1 (1.6) | 42.7 (1.6)     | 25.2 (1.6)  | 2.52      | 43.4 (1.6)    | 58.0 (5.9)   | 1085       | 17.89M    |
| 4-oblique-night | main   | 17.9 (0.7) | 32.3 (1.2)     | 17.4 (1.7)  | 2.66      | 33.1 (1.3)    | 45.6 (8.3)   | 628        | 24.59M    |
| 4-oblique-night | cell 1 | 8.5 (0.3)  | 24.1 (9.1)     | 10.5 (10.3) | 2.49      | 24.6 (9.0)    | 40.4 (8.7)   | 697        | 7.75M     |
| 4-oblique-night | cell 2 | 9.3 (0.6)  | 18.9 (1.0)     | 3.5 (1.8)   | 2.49      | 19.7 (1.0)    | 37.8 (2.3)   | 671        | 8.40M     |
| 4-oblique-night | cell 4 | 12.9 (0.2) | 23.1 (0.4)     | 0.7 (0.0)   | 2.49      | 23.9 (0.4)    | 46.1 (1.0)   | 651        | 12.96M    |
| 5-water         | main   | 16.8 (0.8) | 30.7 (0.9)     | 14.9 (0.5)  | 2.36      | 31.3 (0.9)    | 39.1 (7.3)   | 457        | 24.01M    |
| 5-water         | cell 1 | 6.8 (0.6)  | 20.4 (8.5)     | 9.5 (10.2)  | 2.19      | 21.0 (8.5)    | 33.3 (15.1)  | 461        | 6.98M     |
| 5-water         | cell 2 | 8.2 (0.1)  | 17.0 (0.4)     | 4.8 (0.5)   | 2.19      | 17.7 (0.4)    | 34.3 (1.4)   | 446        | 7.45M     |
| 5-water         | cell 4 | 8.7 (0.8)  | 16.9 (1.6)     | 6.2 (2.6)   | 2.19      | 17.7 (1.6)    | 31.3 (9.2)   | 446        | 8.99M     |

Discrete, base, three passes:

| View            | Build  | GPU ms     | render call ms | upload ms | upload MB | frame mean ms | frame p95 ms | draw calls | triangles |
| --------------- | ------ | ---------- | -------------- | --------- | --------- | ------------- | ------------ | ---------- | --------- |
| 1-street        | main   | 8.3 (0.1)  | 12.8 (0.2)     | 1.9 (0.6) | 2.39      | 13.5 (0.1)    | 15.9 (0.4)   | 447        | 24.28M    |
| 1-street        | cell 1 | 3.1 (0.1)  | 13.7 (1.2)     | 0.6 (0.1) | 2.23      | 14.5 (1.2)    | 21.6 (6.9)   | 542        | 7.57M     |
| 1-street        | cell 2 | 3.3 (0.1)  | 11.2 (2.6)     | 0.5 (0.1) | 2.23      | 11.7 (2.7)    | 18.0 (8.1)   | 483        | 8.18M     |
| 1-street        | cell 4 | 3.6 (0.1)  | 10.7 (0.3)     | 0.5 (0.0) | 2.23      | 11.2 (0.4)    | 15.2 (0.6)   | 457        | 9.43M     |
| 2-oblique       | main   | 8.5 (0.1)  | 14.1 (0.8)     | 1.1 (0.5) | 2.66      | 14.9 (0.9)    | 18.2 (1.7)   | 628        | 24.59M    |
| 2-oblique       | cell 1 | 3.4 (0.1)  | 19.7 (4.5)     | 0.8 (0.1) | 2.49      | 20.5 (4.6)    | 37.7 (9.4)   | 708        | 7.97M     |
| 2-oblique       | cell 2 | 4.1 (0.2)  | 13.0 (1.6)     | 0.6 (0.1) | 2.49      | 13.5 (1.6)    | 23.9 (9.6)   | 681        | 9.70M     |
| 2-oblique       | cell 4 | 5.3 (0.3)  | 15.1 (1.6)     | 0.7 (0.1) | 2.49      | 15.8 (1.6)    | 32.9 (2.4)   | 652        | 13.41M    |
| 3-overview      | main   | 12.9 (0.1) | 18.4 (0.2)     | 1.0 (0.1) | 2.69      | 19.0 (0.3)    | 38.2 (0.9)   | 1029       | 27.70M    |
| 3-overview      | cell 1 | 7.9 (0.2)  | 26.9 (4.3)     | 0.8 (0.1) | 2.52      | 27.7 (4.3)    | 46.7 (0.2)   | 1427       | 13.71M    |
| 3-overview      | cell 2 | 9.7 (0.8)  | 17.2 (2.0)     | 0.7 (0.0) | 2.52      | 17.8 (2.0)    | 33.1 (1.5)   | 1181       | 15.13M    |
| 3-overview      | cell 4 | 10.5 (0.6) | 17.1 (1.5)     | 0.7 (0.1) | 2.52      | 17.7 (1.5)    | 33.5 (0.7)   | 1085       | 17.89M    |
| 4-oblique-night | main   | 8.5 (0.1)  | 13.5 (0.5)     | 1.5 (0.3) | 2.66      | 14.2 (0.5)    | 17.9 (1.3)   | 628        | 24.59M    |
| 4-oblique-night | cell 1 | 3.3 (0.2)  | 17.0 (1.2)     | 0.7 (0.0) | 2.49      | 17.6 (1.2)    | 33.5 (6.6)   | 697        | 7.75M     |
| 4-oblique-night | cell 2 | 3.5 (0.1)  | 12.6 (2.0)     | 0.6 (0.1) | 2.49      | 13.2 (1.9)    | 24.6 (6.8)   | 671        | 8.40M     |
| 4-oblique-night | cell 4 | 5.3 (0.1)  | 12.9 (1.5)     | 0.7 (0.1) | 2.49      | 13.4 (1.5)    | 28.9 (6.0)   | 651        | 12.96M    |
| 5-water         | main   | 8.9 (0.0)  | 13.6 (0.0)     | 2.7 (0.5) | 2.36      | 14.4 (0.0)    | 16.7 (0.4)   | 457        | 24.01M    |
| 5-water         | cell 1 | 3.5 (0.1)  | 12.4 (1.6)     | 0.5 (0.1) | 2.19      | 13.0 (1.7)    | 16.2 (1.7)   | 461        | 6.98M     |
| 5-water         | cell 2 | 4.0 (0.2)  | 9.8 (1.0)      | 0.5 (0.0) | 2.19      | 10.3 (1.1)    | 15.0 (1.3)   | 446        | 7.45M     |
| 5-water         | cell 4 | 4.6 (0.3)  | 10.0 (1.0)     | 0.5 (0.0) | 2.19      | 10.6 (1.0)    | 14.7 (0.6)   | 446        | 8.99M     |

Instance buffers (matrix and colour of every instanced mesh) and the renderer's triangles with shadows on and off, street view, integrated:

| Build  | instance buffers MB | triangles on | triangles off | draw calls on / off |
| ------ | ------------------- | ------------ | ------------- | ------------------- |
| main   | 48.0                | 24.28M       | 12.76M        | 447 / 268           |
| cell 1 | 114.8               | 7.57M        | 4.48M         | 542 / 333           |
| cell 2 | 65.3                | 8.18M        | 4.73M         | 483 / 289           |
| cell 4 | 52.1                | 9.43M        | 5.45M         | 457 / 274           |

With 1,024 vehicles standing on the roads (integrated, base, three passes):

| View            | Build  | GPU ms     | render call ms | upload ms  | frame mean ms | frame p95 ms | draw calls | triangles |
| --------------- | ------ | ---------- | -------------- | ---------- | ------------- | ------------ | ---------- | --------- |
| 1-street        | main   | 17.7 (0.2) | 30.6 (0.5)     | 12.5 (0.5) | 31.9 (0.5)    | 39.5 (6.0)   | 447        | 24.28M    |
| 1-street        | cell 2 | 9.5 (0.1)  | 18.4 (0.2)     | 6.5 (0.8)  | 19.6 (0.3)    | 34.9 (0.4)   | 489        | 8.59M     |
| 3-overview      | main   | 32.0 (0.2) | 46.5 (1.0)     | 7.0 (0.3)  | 47.7 (0.9)    | 59.7 (3.3)   | 1029       | 27.70M    |
| 3-overview      | cell 2 | 28.2 (0.3) | 38.0 (1.0)     | 19.0 (0.9) | 39.2 (0.9)    | 50.7 (2.1)   | 1187       | 15.54M    |
| 4-oblique-night | main   | 17.2 (0.2) | 31.0 (1.0)     | 15.6 (0.3) | 32.2 (1.0)    | 46.0 (1.1)   | 628        | 24.59M    |
| 4-oblique-night | cell 2 | 9.1 (0.1)  | 18.9 (0.6)     | 2.0 (0.2)  | 20.1 (0.6)    | 34.6 (0.7)   | 677        | 8.81M     |

Census, integrated, main against cell 2 (meshes drawn / in the scene; triangles drawn / in view):

| Group          | Build  | street meshes | street triangles drawn | street triangles in view | overview meshes | overview triangles drawn | overview triangles in view |
| -------------- | ------ | ------------- | ---------------------- | ------------------------ | --------------- | ------------------------ | -------------------------- |
| vehicles       | main   | 13/16         | 5.93M                  | 0.10M                    | 16/16           | 5.99M                    | 1.22M                      |
| vehicles       | cell 2 | 11/13         | 0.02M                  | 0.00M                    | 13/13           | 0.03M                    | 0.00M                      |
| lots           | main   | 26/728        | 0.41M                  | 0.41M                    | 245/728         | 2.09M                    | 2.09M                      |
| lots           | cell 2 | 30/799        | 0.43M                  | 0.42M                    | 281/799         | 4.34M                    | 3.16M                      |
| roads          | main   | 25/246        | 0.37M                  | 0.37M                    | 111/246         | 1.54M                    | 1.54M                      |
| roads          | cell 2 | 25/246        | 0.37M                  | 0.37M                    | 111/246         | 1.54M                    | 1.54M                      |
| buildings      | main   | 147/292       | 2.73M                  | 0.23M                    | 263/292         | 2.95M                    | 0.99M                      |
| buildings      | cell 2 | 147/292       | 2.73M                  | 0.23M                    | 263/292         | 2.95M                    | 0.99M                      |
| trees          | main   | 4/4           | 2.78M                  | 0.09M                    | 4/4             | 2.78M                    | 0.44M                      |
| trees          | cell 2 | 23/189        | 0.41M                  | 0.19M                    | 107/189         | 1.77M                    | 0.89M                      |
| other:cellpool | cell 2 | 9/40          | 0.23M                  | 0.09M                    | 23/40           | 0.54M                    | 0.31M                      |
| furniture      | main   | 5/5           | 0.47M                  | 0.04M                    | 5/5             | 0.47M                    | 0.16M                      |
| furniture      | cell 2 | 5/5           | 0.47M                  | 0.04M                    | 5/5             | 0.47M                    | 0.16M                      |

Notes on the census table: on main the parked cars and home cars count under `vehicles` (the pool class lives in `vehicles.ts`); on this branch the parked cars count under `lots` and the home cars under `other:cellpool`. "Meshes" is drawn / in the scene; a mesh three drops whole is not drawn.

Sun shadow (grown town, WebGPU, `__slimcity.setShadows`): shadows draw. At mid-morning a water tower throws a dark soft-edged shadow across the grass and its pad, and poles lay thin shadows on the road; at noon the tower's shadow is a short dark patch on its pad. Parked cars, trees and low walls show no shadow of their own in the frames taken (the sun is behind them from that camera). With `setShadows(false)` all of it is gone. `setShadows(false)` followed by `setShadows(true, 4096)` does not bring the shadow back and logs `Cannot read properties of null (reading 'depthTexture')` once (`src/main.ts` hook `setShadows`).

Grown town, sim at speed 1, oblique view (600 frames after 12 s): main 55 and 64 ms mean (p95 217 and 233), this branch 45 and 47 ms (p95 208 and 208). Both have a p95 near 200 ms from the sim's snapshot work. Frames a second apart show cars moving on the street, parked cars and trees in place, no flicker.

Tint: on the WebGL2 fallback a parked car, a bus body and building walls show a high-frequency speckle; on WebGPU the same crops are flat, on main and on this branch.

## Not measured

- A live simulation, in the runs above: the sim is paused there. "With the sim running" below measures it.
- Pure CPU time on the integrated card: the render call waits on the GPU queue there, and its profile is distorted by the profiler.
- True frame time above 17.4 ms below the cap (the cap hides it); GPU ms stands in for it.
- 3,000 buildings standing on the discrete card and 1,500 or 6,000 on it; the scale runs are integrated only.
- WebGL2 fallback.

## With the sim running

The runs above are paused. These run the sim at speed 0, 1, 2 and 4 and record the page's frame, the main thread's time by stretch, and what the worker and the GPU process do. WebGPU, bloom on (the player's default), 1280x800 at DPR 1, the oblique view (distance 380, pitch 0.7), noon pinned, the browser's own frame pacing (no `--disable-frame-rate-limit`; this headless Chromium paces at the display rate, 8.3 ms on an empty map). Against the dev server, so JS is unminified and React emits its dev timing bars.

### Method

- **Cities.** The grown town of `tests/support/town.ts` (983 people, 133 buildings at load, 136 to 181 as it grows), by `tools/probes/sim-cost.mjs`; and the probe's synthetic city at 1,396 and 5,023 standing (targets 3,000 and 13,700), by `frame-budget.mjs --sim`. The town is saved once and reloaded before every window, then left paused until 40 frames in a row were under 25 ms (2.6 to 3.3 s). The sim is seeded, so repeat runs agree; the spread is machine noise, not different towns.
- **Windows.** Set the speed, 4 s warm-up, 60 s recorded; speeds interleaved (0, 1, 2, 4), three runs. A cell is mean ± sd (min-max) over runs. A difference inside the summed spread is "no measurable change". Windows that carry a CPU profile or a Chrome trace ran differently (speed 1, integrated: 73 ms mean traced against 128 ms in the table), so they are used for causes and never put in a table.
- **Stretches.** Dev-only timers (`src/main.ts`, `src/render/snapcostprobe.ts`, `src/sim/simcostprobe.ts`; absent from `npm run build`, checked by grepping `dist` for their strings) split every snapshot handler into one stretch per renderer apply and every frame callback into its stretches. The worker logs tick, pump, snapshot build, structured-clone time and an estimate of the payload. The page-side hooks count render pipelines and shader modules made and `writeBuffer` calls. React's dev timing bars, the browser's long-animation-frame entries, a CDP CPU profile and a Chrome trace (garbage collection, thread busy time, Dawn calls) come from the run.
- **Long frames.** A frame over 100 ms, with its window from the start of the previous frame callback to its own. Flags, each independent: a snapshot arriving; a building added or changed in it; a lot rebuild (5 ms or more in `lots`); a road chunk rebuild (5 ms in road stretches or the chunk drain); a garbage collection (5 ms of overlap, from the trace); a React commit (5 ms of React's Update/Render/Commit bars, not its "Blocked" waits); a long render call (10 ms in the previous callback); render pipelines being made (3 or more in the window or one frame time before it, because the GPU process compiles after the page asks and the frames after wait). The dominant cause is the part with the most milliseconds, or the pipelines when that part is the render call or none.

### The grown town, both cards

Frame ms by speed (frames over 33 / 100 ms are counts in 60 s; about 470 frames at speed 1, 310 at speeds 2 and 4):

| card       | speed | frame mean                 | p95          | max                         | > 33 ms   | > 100 ms    | snapshots/s |
| ---------- | ----- | -------------------------- | ------------ | --------------------------- | --------- | ----------- | ----------- |
| integrated | 0     | 11.5 ± 0.1                 | 16.7 ± 0.0   | 36.1 ± 4.7 (33.4-41.6)      | 1.7 ± 0.6 | 0           | 0           |
| integrated | 1     | 128.6 ± 21.6 (107.1-150.3) | 288.9 ± 26.6 | 369.5 ± 33.8 (333.3-400.1)  | 318 ± 38  | 213.7 ± 2.5 | 3.4         |
| integrated | 2     | 195.8 ± 4.5 (192.5-200.9)  | 369.4 ± 4.8  | 458.6 ± 25.0 (433.7-483.6)  | 272 ± 5   | 222.7 ± 1.2 | 3.3         |
| integrated | 4     | 191.8 ± 3.2 (188.3-194.6)  | 286.3 ± 9.5  | 433.3 ± 44.3 (399.9-483.6)  | 315 ± 6   | 249.3 ± 2.3 | 2.7         |
| discrete   | 0     | 8.7 ± 0.3                  | 11.3 ± 4.6   | 25.1 ± 14.3                 | 0.3 ± 0.6 | 0           | 0           |
| discrete   | 1     | 108.2 ± 2.0 (105.9-109.6)  | 261.3 ± 4.7  | 322.3 ± 45.9 (291.5-375.1)  | 365 ± 6   | 214.7 ± 4.5 | 3.4         |
| discrete   | 2     | 194.6 ± 0.4                | 363.7 ± 4.8  | 530.5 ± 104.8 (433.3-641.6) | 271 ± 6   | 225.0 ± 0.0 | 3.3         |
| discrete   | 4     | 185.9 ± 2.2 (183.4-187.3)  | 275.0 ± 0.1  | 450.0 ± 49.9 (400.1-499.9)  | 325 ± 3   | 253.3 ± 1.2 | 2.8         |

The two cards agree at speeds 1, 2 and 4: the speed 1 gap of 20 ms is inside the integrated card's spread, and the other two are inside the summed spread, so no measurable change. Paused, the cards differ (11.5 against 8.7 ms, outside the spread). The town grows by 9, 41 and 33 buildings in a 60 s window at speeds 1, 2 and 4.

Split of the mean frame (integrated; the discrete card's intervals are 8.7, 108.2, 194.6 and 185.9 ms, its render calls 7.9, 30.5, 113.5 and 148.2, its rest 0.7, 69.9, 43.1 and 3.6):

| speed | frame interval | frame callback | of it, render call | snapshot handlers | rest: not in our code |
| ----- | -------------- | -------------- | ------------------ | ----------------- | --------------------- |
| 0     | 11.5           | 9.9            | 9.7                | 0.0               | 1.6                   |
| 1     | 128.6          | 41.4           | 36.0               | 3.8               | 83.5                  |
| 2     | 195.8          | 141.2          | 114.7              | 11.9              | 42.7                  |
| 4     | 191.8          | 174.2          | 153.0              | 13.8              | 3.8                   |

At speed 1 the page's own JS outside the render call is 9.2 ms of the 128.6 ms frame (5.4 ms of frame callback and 3.8 of snapshot handlers). The render call is the page waiting on the GPU queue, and the rest is the browser waiting on the GPU process.

Main-thread ms per second of play, by renderer or stretch (integrated town, mean of three runs; the stretches are the dev timers):

| stretch                                                                                           | speed 0 | speed 1 | speed 2 | speed 4 |
| ------------------------------------------------------------------------------------------------- | ------- | ------- | ------- | ------- |
| render call                                                                                       | 847     | 281     | 588     | 805     |
| trees and lamps sweep (per frame)                                                                 | 0.2     | 28.1    | 91.0    | 82.9    |
| stops, transit lines, rail cars (snapshot)                                                        | 0       | 15.7    | 15.3    | 13.4    |
| road chunk drain and relay (per frame)                                                            | 1.4     | 11.1    | 42.7    | 26.5    |
| garbage (landfill), incidents (snapshot)                                                          | 0       | 4.8     | 15.9    | 18.3    |
| yards and plat (snapshot)                                                                         | 0       | 1.7     | 8.0     | 14.6    |
| lots (snapshot)                                                                                   | 0       | 1.3     | 5.7     | 10.5    |
| buildings: instancer, massing, sites, roof props, kit, roofs, garages, built-ins, landmarks, kits | 0       | 2.4     | 8.4     | 8.4     |
| roads (snapshot)                                                                                  | 0       | 0.9     | 2.8     | 0.6     |
| driveways and kerb cuts (snapshot)                                                                | 0       | 0.6     | 1.9     | 2.8     |
| parked cars (snapshot)                                                                            | 0       | 0.3     | 1.0     | 1.9     |
| vehicles: buffer, update, service vehicles, buses                                                 | 3.2     | 1.7     | 1.1     | 1.0     |
| pedestrians: apply and per-frame update                                                           | 3.5     | 0.3     | 0.4     | 0.5     |
| UI store: stats, history, service, selection, advisor (snapshot)                                  | 0       | 0.7     | 0.8     | 0.7     |
| overlays, coverage, pipes, power lines                                                            | 0.2     | 0.1     | 0.1     | 0.1     |
| camera, terrain, water, signals, poles, the rest                                                  | 7.1     | 1.5     | 1.7     | 1.4     |

Stretches are per second of wall time, and a window has fewer frames at the slower speeds, so the render call's row is not a cost per frame. A snapshot handler takes 8.8 ms at speed 1, 19.0 at 2, 26.9 at 4, of which stops, transit and rail cars is 4.7, 4.8, 5.0 ms.

Worker (integrated; the discrete card is within 1 of every cell):

| speed | ticks/s | tick ms mean (max) | pump ms mean | snapshots/s | build ms | clone ms | KB per snapshot (estimate) | KB transferred | with buildings |
| ----- | ------- | ------------------ | ------------ | ----------- | -------- | -------- | -------------------------- | -------------- | -------------- |
| 1     | 6.7     | 4.7 (42.8)         | 1.7          | 3.4         | 0.8      | 0.1      | 41.9                       | 20.0           | 29%            |
| 2     | 27.1    | 4.1 (40.6)         | 5.6          | 3.3         | 0.9      | 0.1      | 77.6                       | 20.0           | 81%            |
| 4     | 110.2   | 3.7 (40.2)         | 20.0         | 2.7         | 0.9      | 0.1      | 93.9                       | 20.0           | 99.6%          |

The vehicle buffer (20 KB) is transferred; the rest is structured-cloned. The estimate counts typed-array bytes, 8 a number, 2 a character and 2 a key. A snapshot is sent only once the page has drawn the last, so the rate falls as frames lengthen (3.4 to 2.7 a second), not with the sim.

What the page asks of the GPU (integrated, mean of three runs):

| speed | render pipelines made /s | writeBuffer MB/s | writeBuffer ms/s |
| ----- | ------------------------ | ---------------- | ---------------- |
| 0     | 0                        | 149.8            | 42.1             |
| 1     | 57.3                     | 28.2             | 107.7            |
| 2     | 55.6                     | 53.4             | 428.8            |
| 4     | 46.8                     | 69.6             | 651.9            |

### What makes the long frame

Traced windows, 60 s each, frames over 100 ms (flags overlap, so a row sums to more than its count):

| card       | speed | frames / over 100 ms | pipelines | snapshot arriving | building added or changed | road chunk rebuild | lot rebuild | collection    | React commit | long render call |
| ---------- | ----- | -------------------- | --------- | ----------------- | ------------------------- | ------------------ | ----------- | ------------- | ------------ | ---------------- |
| integrated | 1     | 823 / 206            | 203       | 101               | 18                        | 13                 | 0           | 51 (4 major)  | 1            | 42               |
| integrated | 4     | 362 / 278            | 278       | 180               | 179                       | 56                 | 32          | 116 (3 major) | 0            | 278              |
| discrete   | 1     | 1,346 / 204          | 202       | 74                | 25                        | 12                 | 2           | 60 (3 major)  | 3            | 79               |
| discrete   | 4     | 438 / 261            | 261       | 214               | 196                       | 53                 | 18          | 126 (2 major) | 0            | 252              |

By dominant cause (integrated, speed 1): render pipelines 184, garbage collection 9, trees and lamps sweep 7, road chunk drain 4, snapshot buildings 1, render call 1. Speed 4: pipelines 191, trees and lamps sweep 86, road chunk drain 1. Discrete: speed 1 pipelines 185, sweep 10, collection 5, snapshot buildings 2; speed 4 pipelines 220, sweep 40. Three of 206 and two of 204 long frames at speed 1 had no pipelines near them; at speed 4 none.

The pipelines are the cause, not a coincidence of timing. (The reading that follows, that a mesh's instance count moving makes a pipeline, was wrong: the counts moved in step with meshes that were laid again each snapshot. See "The pipeline churn".) Over 60 frames at speed 1, 38 frames (integrated; 34 discrete) saw a visible mesh's instance count change and each made 16.6 pipelines (17.0), and the 21 frames (25) with no change made none. The meshes whose counts moved most are four the probe files under `vehicles` (three materials) and `buildings` (one). Each pipeline is a new WGSL module, compiled in the GPU process by DXC: a 10 s Dawn trace paused against running shows `DeviceBase::APICreateRenderPipeline` 582 calls, 8.5 s of the 10 s, at speed 1, and none paused. The GPU main thread is 97% busy at speed 1 against 68% paused. In an early look (kept out of the result files) 80 of the shader modules made in 8 s were 8 distinct programs once node ids were taken out of the source, so the same program was compiled again and again. This is the speed 1, 2 and 4 frame on both cards, which is why the card does not change it.

GC and React: the traced windows hold 494 to 506 collections at speed 1 (1.1 s, 18 to 19 ms/s) with 74 to 95 ms of it major, and 1,056 to 1,164 at speed 4 (1.6 to 1.8 s, 27 to 30 ms/s, 114 to 157 ms major). React's Update bars total 6.5 to 8.5 ms/s at speed 1 and none at speed 4, where its "Update Blocked" bars total 4.6 to 4.7 s of 60 (1.1 to 1.2 s at speed 1): the UI is not repainted while frames last 190 ms.

CPU profile, integrated, speed 1, 30 s (31 s sampled, 17.7 s idle, 13.2 s busy; the discrete card's list holds the same functions in a slightly different order, `writeBuffer` 3,010 ms):

| #   | top 15 by self time                     | ms    |
| --- | --------------------------------------- | ----- |
| 1   | `writeBuffer` (native)                  | 3,094 |
| 2   | `build` three_webgpu.js:1428            | 595   |
| 3   | `(garbage collector)`                   | 344   |
| 4   | `renderObject` three_webgpu.js:43199    | 246   |
| 5   | `_projectObject` three_webgpu.js:42992  | 227   |
| 6   | `ownProfileAt` app/clientgrid.ts:381    | 199   |
| 7   | `jsxDEV` react_jsx-dev-runtime.js:189   | 198   |
| 8   | `setVertexBuffer` (native)              | 196   |
| 9   | `updateMatrixWorld` three.core.js:9908  | 195   |
| 10  | `get` three_webgpu.js:20744             | 177   |
| 11  | `build` three_webgpu.js:5746            | 163   |
| 12  | `update` three_webgpu.js:43804          | 145   |
| 13  | `updateForRender` three_webgpu.js:38854 | 143   |
| 14  | `updateAttribute` three_webgpu.js:21139 | 139   |
| 15  | `_update` three_webgpu.js:22245         | 138   |

Under the snapshot handler (`onSnapshot`) the profile holds 953 ms of the 30 s; the top 10 by total time:

| #   | function                              | ms  |
| --- | ------------------------------------- | --- |
| 1   | `applyTransit` src/main.ts:1208       | 449 |
| 2   | `apply` render/transit.ts:423         | 449 |
| 3   | `buildBuses` render/transit.ts:679    | 335 |
| 4   | `railGeometry` render/transit.ts:770  | 318 |
| 5   | `buildCar` render/railcars.ts:202     | 273 |
| 6   | `rebuild` render/landfill.ts:399      | 143 |
| 7   | `apply` render/landfill.ts:319        | 143 |
| 8   | `rebuildMound` render/landfill.ts:456 | 128 |
| 9   | `axle` render/railcars.ts:137         | 126 |
| 10  | `bogie` render/railcars.ts:144        | 118 |

### At size

The probe's city clears itself when the sim runs: no power or water. It was held by command: each connected piece of street got power and water sized from the catalog demand of the buildings against it (coal plants, or wind turbines for a small piece; water towers), on sites that front the piece and pass the sim's slope rule. That took about an hour of work. The street pieces are few (7 and 6), so a piece the sites could not serve lost a few buildings: 17 of 1,493 abandoned (1.1%) at 1,396 standing, 22 of 5,237 (0.4%) at 5,023, with no power. Both held 120 s at speed 4 with the count unchanged (1,493; 5,237). Supply against demand: 154 and 77 MW, 47,691 and 31,967 kL at 1,396; 205 and 140 MW, 87,812 and 60,072 kL at 5,023.

The held city has no people: no cars, no walkers, no buses. The sim posts a snapshot only when something changed, so what it does is settle its junction controls and road chunks, and then it sends nothing. Frame mean by run (ms; max in brackets), 60 s each:

| standing | speed | run 1           | run 2         | run 3      |
| -------- | ----- | --------------- | ------------- | ---------- |
| 1,396    | 0     | 18.5 (58)       | 21.3 (250)    | 17.1 (75)  |
| 1,396    | 1     | 21.9 (1,525)    | 18.3 (67)     | 16.2 (75)  |
| 1,396    | 2     | 60.3 (1,542)    | 72.2 (1,267)  | 16.2 (75)  |
| 1,396    | 4     | 397.6 (1,801)   | 16.9 (75)     | 17.4 (41)  |
| 5,023    | 0     | 32.9 (225)      | 49.0 (367)    | 21.6 (75)  |
| 5,023    | 1     | 30.0 (3,050)    | 102.5 (3,600) | 25.5 (67)  |
| 5,023    | 2     | 63.0 (3,550)    | 586.2 (3,750) | 26.3 (92)  |
| 5,023    | 4     | 1,867.9 (6,508) | 24.4 (292)    | 30.8 (100) |

The spread across runs is as large as the means. Runs 1 and 2 (about ten minutes of running) carry snapshots (up to 5.6 a second) with junction and road work; run 3 carries none (0 snapshots a second at every speed) and is the quiet city: 16 to 17 ms at 1,396 and 22 to 31 ms at 5,023, the paused frame at the same figure. Where it is not quiet, the long frames are the road chunk drain (63 of 151 at 1,396, speed 4, run 1), the render call, the trees and lamps sweep, and road work in the snapshot; the drain ran 21 to 248 ms/s at 1,396 and 32 to 179 ms/s at 5,023. The mean snapshot handler at 5,023, speed 4, took 660 ms (averaged over the windows, per frame: roads 182 ms, driveways 98, yards 25, height patches 14). No render pipeline was made in any window of either city (0 a second) because nothing moves. The 5,023 paused frame is 22 to 49 ms against 17 to 21 at 1,396.

Garbage collection of the held 1,396 city, in a fresh page: 1.7 s of 60 s running and 0.5 s paused in the trace, 406 against 114 ms in a 30 s profile. The final traced window of the long-lived pages (the windows before it ran about 15 minutes) held 956 collections and 9.7 s of 60 s at 1,396, and 1,012 and 10.2 s at 5,023, all of them major. That is a sixth of the window and I did not find why.

### After a build

One house (`res-normal-1`, 1x2, at a free site fronting a street) placed by command in the settled, paused city, then 5 s of frames:

| standing | frames | mean | frames > 100 ms | snapshot handler                                | the next frames                                                                  |
| -------- | ------ | ---- | --------------- | ----------------------------------------------- | -------------------------------------------------------------------------------- |
| 1,396    | 289    | 17.4 | 2 (142, 117)    | 1 snapshot: height patches 76 ms, yards 39 ms   | trees and lamps sweep 105 ms in one frame; render call 23 ms in the 142 ms frame |
| 5,023    | 199    | 25.1 | 2 (359, 325)    | 1 snapshot: height patches 111 ms, yards 185 ms | trees and lamps sweep 310 ms in one frame; render call 44 ms in the 359 ms frame |

The other frames stayed at the paused figure (17 and 25 ms).

The 30 s after the probe's build finishes, paused: at 1,396 the page has nothing left to settle (mean 16.9 ms, 2 frames over 33 ms, none over 100, 9.7 ms render call). At 5,023 the mean is 28.2 ms against 25 at rest, with 84 frames over 33 ms and a first frame of 3.6 s; the road chunk drain took 2.2 s and the relay of buildings beside it 0.8 s of the 30 s. The settle time by the calm-frames rule is 3.1, 3.6 and 7.8 s at 1,396 across the three stages and not measurable at 5,023 (its paused frame sits at the rule's 25 ms limit). The grown town after a load, paused, 30 s: 12.5 ms mean, 2,419 frames, one of 1.7 s (the first); the discrete card 9.2 ms, one of 2.5 s.

### Where the time goes, ranked

Town, speed 1, integrated; a 128.6 ms frame, per second of play where a figure has a unit of seconds.

1. **GPU process compiling render pipelines**: 57 a second, each a DXC compile of about 14.5 ms; its main thread is 97% busy and 8.5 of 10 s in `APICreateRenderPipeline`. The render call (36 ms) and the rest (83.5 ms) wait on it: 119.5 of 128.6 ms. 203 of 206 long frames. The same on both cards.
2. **`writeBuffer`**: 108 ms/s at speed 1, 652 ms/s at speed 4, 42 ms/s paused; 10% of the profile's 30 s.
3. **Trees and lamps sweep**: 28 ms/s at speed 1, 91 at speed 2; one frame of 105 to 310 ms after a house.
4. **Snapshot handlers**: 8.8 ms each, about 30 ms/s; a fifth to a half of it is stops, transit and rail cars (`applyTransit` rebuilds bus and rail-car geometry on every snapshot: 449 of 953 ms in the profile), then landfill.
5. **Garbage collection**: 19 ms/s at speed 1, 27 to 30 at speed 4.
6. **Road chunk drain**: 11 ms/s at speed 1; the dominant cost of a held city that is still settling.
7. **React**: 8.5 ms/s at speed 1; none at speed 4.
8. **The worker**: tick 4.7 ms at 6.7 a second (32 ms/s, 3% of its thread); snapshot build 0.8 ms and clone 0.1 ms each, under 0.1% of anything.

### Not measured

- A city with people at 1,396 or 5,023: the probe's city holds but has no cars, walkers or buses, so the pipeline churn that fills the town's frame cannot appear in it. The town (983 people) is the only city measured with moving things.
- WebGL2; a 60 Hz display (the headless browser paced at 8.3 ms on an empty map).
- The production bundle: the JS here is the dev server's, unminified, with React's dev bars; the GPU process's compile cost does not depend on it.
- The discrete card at size, and the CPU profile at size.
- Why the long-lived pages spent a sixth of a window in major collections.
- The town and the probe city were each measured with one machine and one browser; the town's runs agree to a few percent because it is seeded, which says nothing about other towns.

## The pipeline churn

**What it was.** With the sim running, the transit, bus stop and landfill renderers took their meshes down and stood them up again on every snapshot (about every 0.3 s), though nothing they draw from had changed. A new mesh is a new three.js render object. When the old one is disposed and nothing else uses its node build, `NodeManager` drops the cached node build (`node_modules/three/src/renderers/common/nodes/NodeManager.js:429-433`); the next object builds the shader again with fresh node ids in the WGSL (`NodeBuffer_<id>`); `Pipelines.getForRender` keys programs by that source text (`renderers/common/Pipelines.js:186-195`) so it is a new program and a new render pipeline. The GPU process compiles each with DXC, about 14.5 ms. The instance count is not in any of three's keys (`RenderObject.getCacheKey`, `getGeometryCacheKey`; the matrix buffer's size comes from the attribute's capacity, `nodes/accessors/Instance.js:31`): freezing every churning mesh's `count` at its capacity left the rate at 56.8 a second, and the earlier link between moving counts and pipelines was the two moving together.

**Which calls.** Disposals counted at `Material.dispose` and `BufferGeometry.dispose` over 5 s at speed 1: 6,752 geometry disposals, nearly all `TransitRenderer.apply` (`src/render/transit.ts:548`, called from `applyTransit`, `src/main.ts`, on every snapshot because every snapshot carries the lines) through `disposeMeshes`, `buildRibbon` and the rail-car geometry. After that was fixed 26.8 pipelines a second remained, in two programs (a shadow and a `MeshLambertNodeMaterial`) in bursts of 8 every snapshot: `BusStopRenderer.apply` (`src/render/busstops.ts`, run on every snapshot because every snapshot carries the stops) rebuilt its four meshes (pad, pole, shelter, bin; the four with a count of 2 that the census showed). The garbage layer's `LandfillRenderer.apply` (`src/render/landfill.ts`) rebuilt its mound, tint and office meshes on every garbage snapshot. The four furniture meshes of count 2 that the census listed (material 485) are the bus stop's; the moving vehicle pools (`publishLivePrefix`) are not involved.

**Older than slice 1.** Yes. `f12cf385` (before slice 1), town loaded from the same save, speed 1, 20 s warm-up then 30 s, integrated, one run: 54.4 pipelines a second, 95 of 117 frames over 100 ms (mean 257 ms). The same script on this branch before the fix: 56.7 a second, 105 of 709 frames over 100 ms (mean 42 ms). The pipeline rate is the same (inside the noise of a single run); slice 1 did not make the churn worse and its frames were not worse in that run.

**The fix.** Each renderer keeps what it drew while what it draws from is unchanged: `TransitRenderer.apply` compares a key of the lines, colours, modes, stop positions, whether each stop has a building or is a station, the served counts, the routes, and a ground stamp (`src/render/transit.ts`, `pictureKey`); `BusStopRenderer.apply` compares each stop's position and placement, not its riders; `LandfillRenderer.apply` lays again only when a membership patch came, the fill moved, or the stamp did (`src/render/landfill.ts`). The ground stamp (`groundStamp`, `src/main.ts`) moves when a snapshot carries height patches, roads, the road network, profiles, junctions, roundabouts or cul-de-sacs. One look change follows: transit buses used to start again from their first position on every snapshot; they now run on. Tests: `src/render/transit.test.ts` (same lines keep the same meshes, buses run on, a change of lines, served count, stop building or stamp draws again); one existing test applied identical lines twice and expected new meshes, and now changes the served count between the two.

**Before and after** (the grown town, 60 s windows, three runs, mean ± sd; frames over 100 ms in 60 s; pipelines made a second). Before is `sim-town-*`, after is `pipe-town-*`:

| card       | speed | frame mean before | after      | p95 before | after | > 100 ms before | after | pipelines/s before | after |
| ---------- | ----- | ----------------- | ---------- | ---------- | ----- | --------------- | ----- | ------------------ | ----- |
| integrated | 0     | 11.5              | 10.8       | 16.7       | 16.7  | 0               | 0     | 0                  | 0     |
| integrated | 1     | 128.6 ± 21.6      | 11.4 ± 0.1 | 288.9      | 16.7  | 213.7           | 3.0   | 57.3               | 0.0   |
| integrated | 2     | 195.8 ± 4.5       | 12.9 ± 0.1 | 369.4      | 25.0  | 222.7           | 15.0  | 55.6               | 0.1   |
| integrated | 4     | 191.8 ± 3.2       | 14.9 ± 0.2 | 286.3      | 33.5  | 249.3           | 13.0  | 46.8               | 0.1   |
| discrete   | 0     | 8.7               | 8.4        | 11.3       | 8.5   | 0               | 0     | 0                  | 0     |
| discrete   | 1     | 108.2 ± 2.0       | 8.8 ± 0.0  | 261.3      | 8.5   | 214.7           | 2.3   | 57.3               | 0.0   |
| discrete   | 2     | 194.6 ± 0.4       | 10.4 ± 0.2 | 363.7      | 16.7  | 225.0           | 11.3  | 55.4               | 0.1   |
| discrete   | 4     | 185.9 ± 2.2       | 13.3 ± 1.2 | 275.0      | 30.7  | 253.3           | 15.3  | 48.3               | 0.1   |

The pipelines column of the "after" rows comes from the speed windows (4 s warm-up). The churn check, which the probe now runs in every mode but `--only-trace`, reads pipelines made a second after 20 s at speeds 1, 2 and 4: 0.00, 0.15, 0.00 on both cards (`churn` in `pipe-town-*.json`). A later change that brings the churn back shows as a figure well above 1 there and in the table's new "pipelines made/s" column. The snapshot rate rises with the frame rate (3.4 to 14.3 and 21.2 a second at speeds 2 and 4), because the worker sends the next snapshot once the page has drawn the last.

**Still making pipelines.** About 0.1 to 0.15 a second at speeds 2 and 4: a new building's first draw makes its materials' pipelines once. **Still long frames.** 2 to 15 a minute, up to 122 to 200 ms (the tree and lamp sweep after a building lands, and the snapshot handler: not measured again here).

**Looked at.** WebGPU, speed 1, a minute into the run: six frames a second apart over the highway (`.scratch/frames/after-0.png` to `after-5.png`: cars move, parked cars stand at the depot, trees all there) and two close frames at the west bus stop (`afterBus-1.png`, `afterBus-4.png`) against the pre-slice 1 build (`beforeBus-1.png`): a bus, a truck and cars run, the picture matches, nothing flickers, console and page errors none.

## One placement

**What it measures.** `frame-budget.mjs --place` (3 reps, `--place-reps`): in the settled, paused synthetic city, one house (`res-normal-1`), one shop (`com-shop-2`), a five-tile street and the bulldozing of the house placed in that rep, each by command, then 5 s of frames; every frame over 33 ms is listed with the stretches that ran in its interval (the snapshot handler's and the previous frame callback's) and the pipelines made. The report carries "frames over 33 ms after one placement" per action at the city size it ran (`frames.over33` and `over33[]`). `--place-profile` adds a CPU profile per window (`profile`, and `tree`, the call tree under `onSnapshot` and `flushDeferred`); `--place-shots dir` saves a close frame of each placed thing and of the zone grid. Integrated card, WebGPU, 1280 by 800, the oblique view, the sim paused.

**Method notes.** A frame's interval is stamped from vsync, so it can begin before the previous callback did: a snapshot is attributed to the frame whose interval covers it, not only to the window between callbacks. The frames over 33 ms that read 33.3 to 33.5 are the 30 Hz frame of a city this size (paused mean 23 to 26 ms at 5,023, 17 to 19 at 1,396), not stalls. The synthetic city has no zones painted, so the yard walk (`refreshYards`) reads no yard rows here; a painted city does more work there than this probe shows. The probe's own build raises two `road network (command): 2 tile(s) derived differently` dev checks (tiles (30, 78) and (54, 198)); they come from the build, before any placement.

**Split before the fixes** (5,023 standing, three reps; ms; `file:line` are the dev timers' stretches in `src/main.ts`):

| Action                                           | Stretch                                      | Size                            | Sized by                                                                                                                                                                                 |
| ------------------------------------------------ | -------------------------------------------- | ------------------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| house, shop                                      | snapshot `yards` (`refreshYards`)            | 174 to 200                      | the city: `homeLotOf` for every house, each walking the road round its frontage                                                                                                          |
| house, shop                                      | snapshot `heightPatches`                     | 118 to 159                      | the change (a flatten) plus the whole map: `zoneGrid.rebuild` 64, `roadsMesh.invalidateHeights` one chunk 31                                                                             |
| all four                                         | frame `defer.trees` (`keepTreesOffOccupied`) | 300 to 334                      | the city: it rebuilt every road tile with its drawn section for the dead ends                                                                                                            |
| shop, bulldoze                                   | frame `defer.lamps` (`rebuildLamps`)         | 635 to 874                      | the city: `keepClearOf.blocks` scanned every drive disc for every place a lamp, sign or pole tried (531 of 594)                                                                          |
| street                                           | snapshot `roads.lamps`                       | 750 to 960                      | the same sweep                                                                                                                                                                           |
| street                                           | snapshot `roads.tilesStops`                  | 280 to 344                      | the city: `clientGrid.roadTiles()` worked out every road tile's drawn section again                                                                                                      |
| bulldoze (next building snapshot after a street) | snapshot `bld.driveways`                     | 1,030 to 1,116                  | the city: the road change marked every building's drive stale; each is laid again, three times over (`clearDiscs`, `curbCutsFor`, `curbCutTileFor` each ask `lotPlanFor`/`drivePlanFor`) |
| street                                           | snapshot `roads.mesh`, `relayBeside`         | 120 to 190                      | the change: the chunks the street touches and the buildings beside them                                                                                                                  |
| shop, house                                      | frame `defer.roadDrain`                      | 35 to 45 a frame, 2 to 4 frames | the change: one road chunk rebuild is 35 to 45 ms, and a drive cut re-lays every chunk along its block                                                                                   |

**Fixes**, one commit each, with the worst frame of the three reps before and after (ms; spread across reps is large, see the tables below):

| Commit                                                                                | Stretch                                  | 5,023 before -> after                                                                                                     | 1,396 before -> after                              |
| ------------------------------------------------------------------------------------- | ---------------------------------------- | ------------------------------------------------------------------------------------------------------------------------- | -------------------------------------------------- |
| tree sweep reads the kept road tiles                                                  | `defer.trees`                            | 300 to 334 -> 10 to 15                                                                                                    | 85 to 128 -> 6 to 9                                |
| kept drawn sections (`ClientGrid.drawnProfileAt`)                                     | `yards`                                  | 174 to 200 -> 2 to 4                                                                                                      | 40 -> 1 to 2                                       |
| the same                                                                              | `bld.driveways` (the stale re-lay)       | 1,030 to 1,116 -> 290 to 370                                                                                              | 320 -> 150 to 205                                  |
| sections dropped within reach of a change, not all; and not by the roads off the grid | `roads.tilesStops` (`roadTiles`)         | 280 to 344 -> under 89 (no longer one of the street snapshot's three largest); `roadTiles` 296 -> under 20 in the profile | 85 to 107 -> under 53; `roadTiles` 111 -> under 20 |
| held-clear discs indexed by tile                                                      | `defer.lamps`, `roads.lamps`             | 635 to 874 -> 75 to 97 (street `roads.lamps` 750 to 960 -> 89 to 93)                                                      | 105 to 183 -> 38 to 45                             |
| zonable grid laid again only while it shows                                           | `heightPatches` (`zoneGrid.rebuild`, 64) | 118 to 159 -> 55 to 121                                                                                                   | 70 to 100 -> 35 to 90                              |

The kept sections are dropped by `ClientGrid.dropDrawnAround` over `SECTION_REACH_TILES + 1` tiles round a changed tile or junction (the reach `src/shared/approachzone.ts` documents as the farthest a tile's section is read from); a change of more than 64 tiles, the profile table, a roundabout or a cul-de-sac drops them all. Tests: `src/app/clientgrid.test.ts` (a mirror that kept its answers draws every tile as a fresh one does after each kind of change, and a wide-map case where a second crossroads re-draws the tiles between two, which fails if the reach is cut to 2), `src/render/roadside.test.ts` (the indexed discs answer as a scan of every disc does, tile edges included), `tests/tools/simcost.test.ts` (the probe's `slowFrames`, `profileTotals`, `profileTree`).

**Tried and taken out.** Cutting a height patch to the tiles that moved: the trees beside a changed tile stayed at their old height (a tree in the house and bulldoze frames differed from main's by 170 pixels), and the stretch did not measure shorter, since a flatten under a building nearly always moves ground. The patches go whole again.

**Worst frame of each rep, frames over 33 ms and over 100 ms** (before = `place-*-base.json`, after = `place-*-after.json`; reps 1 to 3):

| size  | action   | max before (ms)     | max after     | > 33 ms before | after    | > 100 ms before | after   |
| ----- | -------- | ------------------- | ------------- | -------------- | -------- | --------------- | ------- |
| 5,023 | house    | 359, 1,250, 1,133   | 133, 183, 225 | 3, 7, 12       | 4, 7, 8  | 2, 2, 2         | 1, 2, 2 |
| 5,023 | shop     | 1,025, 1,250, 1,184 | 217, 175, 167 | 6, 9, 14       | 7, 9, 7  | 2, 3, 2         | 2, 2, 2 |
| 5,023 | street   | 2,617, 2,442, 2,109 | 575, 534, 517 | 16, 7, 2       | 3, 15, 9 | 2, 1, 1         | 1, 1, 1 |
| 5,023 | bulldoze | 1,692, 2,558, 2,400 | 425, 459, 484 | 2, 6, 6        | 2, 6, 16 | 1, 1, 1         | 1, 2, 2 |
| 1,396 | house    | 142, 250, 283       | 92, 133, 167  | 2, 4, 5        | 1, 4, 5  | 2, 2, 2         | 0, 1, 1 |
| 1,396 | shop     | 292, 284, 317       | 175, 134, 100 | 4, 6, 9        | 5, 7, 4  | 2, 2, 2         | 1, 1, 0 |
| 1,396 | street   | 742, 833, 1,042     | 392, 450, 517 | 3, 2, 3        | 3, 3, 2  | 1, 1, 1         | 2, 1, 1 |
| 1,396 | bulldoze | 384, 817, 475       | 192, 283, 275 | 2, 22, 4       | 1, 4, 4  | 2, 1, 2         | 1, 1, 1 |

The paused frame mean at 5,023 fell from 26 to 35 ms (the later reps of the base ran slower as the city aged) to 23 to 26 ms; the mean over the street window from 38 to 53 ms to 26 to 27 ms. The count of frames over 33 ms is not a good figure here: every action leaves 3 to 4 frames of 40 to 60 ms (a road chunk drain frame is 35 to 45 ms plus the 12 to 25 ms draw), and they are in the count before and after.

**Not met: no frame over 33 ms.** What is left at 5,023 after the fixes, worst frame by action and why:

- _house, shop_ (133 to 225 ms): the snapshot's `heightPatches` stretch, 55 to 121 ms. One road chunk rebuilt by `roadsMesh.invalidateHeights` is 30 to 40 ms, and the rest is the terrain, trees and water for the patch. It is sized by the change, not the city; going lower needs a chunk rebuild that is not one 30 ms task (or a rebuild of only the tiles beside the flatten, whose equality with the whole-chunk rebuild this lane did not prove). Then `defer.roadDrain` runs 3 to 4 frames of 35 to 45 ms each: one chunk each, a drive cut re-laying every chunk along its block.
- _street_ (517 to 575 ms): `roads.mesh` 130 to 170 (the chunks the street touches, 36 to 45 ms each), `heightPatches` 93 to 108, `roads.lamps` 89 to 93, `relayBeside` 47 to 99, then 4 pipelines made for the new geometry's materials (a 60 to 75 ms render frame after it).
- _bulldoze_ (425 to 484 ms): `bld.driveways` 367 ms. It is the stale drive marking left by the street of the same rep, laid again at the next building snapshot, so a bulldoze with no road edit before it does not pay it. It is sized by the city (every building's plan, three times). Cutting it needs one plan per building shared by the three callers, and a stated reach for what a road change does to a building's kerb credit (a block face runs junction to junction, longer than the section reach); the second is a rule this lane did not have a source for.

**After a load** (`--after-load`; the 5,023 city given power and water, saved, loaded, paused until 40 calm frames in 32.6 s, then speed 1 for 120 s; `place-5023-afterload.json`). 4,365 frames, mean 27.6 ms, p95 33.4, 537 over 33 ms, 28 over 100 ms, pipelines 0.02 a second; the city went 5,255 -> 5,236 buildings. The largest: **5,175 ms at 6.7 s** (render call 608 ms; 4.5 s outside any span of ours: the browser and the GPU process, the first frames of the loaded city), then 242 ms at 7 s (`bld.roadGround` 101, lots 24). Twelve frames of 225 to 467 ms between 19.8 and 37.8 s are the draw (`render` 136 to 268 ms, no snapshot): the loaded town's traffic in the first half minute. One is a lamp sweep (350 ms at 20.3 s, `defer.lamps` 257: a snapshot that moved a drive, so the same code as the fix above, sized by the city, and 257 here against 635 to 874 before the disc index). The rest, 108 to 158 ms, are render frames at 40 to 63 s, and one 458 ms frame at 120.5 s (`roadDrain` 40, `relayBeside` 14, the rest outside our spans). No frame in these two minutes is road chunk or junction work over 100 ms apart from `defer.roadDrain` at 40 ms, so the 6.5 s frames of the first minutes of a held city's sim did not recur after a load; the first-frame stall (5.2 s) is the one a player meets, once, on loading a city of this size. Not fixed (not the code of the fixes above).

**Looked at.** WebGPU, the 1,396 city (`--place-shots`, one rep): a close oblique frame after each action on this branch and on the base commit's `src` (`1cf891a1`), compared pixel by pixel in a browser canvas: house, shop, street, bulldoze and the zone grid with `zone.resLow` in hand after all four, **0 pixels differ** in each (after the patch cut above was taken out; with it, house and bulldoze differed by 170 pixels round one tree). The house stands with its path and the lot's ground, a tree beside it and none on its footprint; the shop with its drive, car park, lamp and a tree beside the drive kept clear; the street with a rounded end and a lamp at each end, the manhole and the trees off it; after the bulldoze the lot is bare ground again and nothing beside it moved. The six frames named for looking, in `.scratch/frames/`: `shots-branch-0-house.png` (and `shots-main-0-house.png`, the same), `shots-branch-0-shop.png`, `shots-branch-0-street.png`, `shots-branch-0-bulldoze.png`, `shots-branch-zonegrid.png`, `shots-main-zonegrid.png`.

**After the chunk and drive cuts** (`place2-13700-*` and `place2-3000-*`: `--buildings 13700` stands 5,023 and `--buildings 3000` stands 1,396; `-main` is `origin/main`, `-branch` the merged `change-cost-2`; integrated card, WebGPU, three reps each; worst frame in ms, frames over 33 ms):

| size  | action   | main worst    | main > 33 | branch worst  | branch > 33 |
| ----- | -------- | ------------- | --------- | ------------- | ----------- |
| 5,023 | house    | 133, 175, 167 | 3, 8, 7   | 92, 100, 125  | 4, 3, 2     |
| 5,023 | shop     | 217, 125, 133 | 9, 8, 7   | 125, 108, 100 | 2, 2, 2     |
| 5,023 | street   | 508, 500, 458 | 2, 5, 3   | 375, 242, 258 | 2, 2, 2     |
| 5,023 | bulldoze | 400, 400, 384 | 1, 7, 6   | 150, 150, 158 | 1, 2, 2     |
| 1,396 | house    | 75, 100, 125  | 1, 4, 5   | 83, 67, 83    | 9, 2, 2     |
| 1,396 | shop     | 125, 100, 108 | 4, 6, 5   | 83, 67, 50    | 2, 2, 2     |
| 1,396 | street   | 308, 375, 492 | 2, 3, 2   | 167, 183, 217 | 2, 3, 2     |
| 1,396 | bulldoze | 175, 192, 275 | 1, 4, 4   | 108, 75, 92   | 1, 2, 2     |

Stretches at 5,023, largest of the three reps, main -> branch (ms): `bld.driveways` bulldoze 353 -> 126 (house and shop 4 -> 4); `heightPatches` house 87 -> 70, shop 105 -> 63, street 100 -> 63; `roads.mesh` street 158 -> 98; `roads.lamps` street 90 -> 77; `defer.roadDrain` house 45 -> 0, shop 56 -> 0, bulldoze 51 -> 0; `defer.lamps` house, shop, bulldoze 87 to 100 -> 80 to 86; `defer.trees` 10 to 15 -> 11 to 14. At 1,396: `bld.driveways` bulldoze 199 -> 81, `roads.mesh` street 157 -> 38, `defer.roadDrain` 40 -> 0.

The five largest stretches left in the worst frame of the branch at 5,023 (ms): house, 125 ms: `heightPatches` 70, render 39, `defer.controlsCuts` 6, `yards` 2, `bld.driveways` 2 (a 100 ms frame of another rep is `defer.lamps` 80 with `heightPatches` 41, `defer.trees` 11). Shop, 125: `heightPatches` 63, render 34, `defer.controlsCuts` 5, `bld.driveways` 4; `defer.lamps` 80 to 86 in the other two reps. Street, 375: `roads.mesh` 98, `roads.lamps` 77, `heightPatches` 63, render 54 (the 242 and 258 ms reps: `roads.lamps` 74, `heightPatches` 44 to 54, render 42 to 43). Bulldoze, 158: `bld.driveways` 120, render 32, `defer.controlsCuts` 5, `yards` 2, `flushPoles` 1. The next cuts by size: `bld.driveways` after a street (116 to 126 ms, still the whole frame of a bulldoze that follows a street), `heightPatches` (40 to 70 in house, shop and street), `defer.lamps` (80 to 86), `roads.lamps` (74 to 77), `roads.mesh` (23 to 98).

Looked at, WebGPU (Intel Xe-LPG), the 1,396 city, one rep: the house, shop, street, bulldoze and zone-grid frames of the branch and of main are byte-identical PNGs (0 pixels differ); the `lots` series ran 40 frames, 0 failed, and its sheets show homes with drives and walks, the cul-de-sac, curved streets and shops with car parks.

**Pipelines.** `sim-cost.mjs --churn`, the grown town: 0 a second paused and at speeds 1 and 4, 0.15 at speed 2 (the numbers in the section above; nothing returned).

## One road chunk

**What it measures.** The rebuild of one 16 by 16 tile road chunk (`RoadMeshRenderer.rebuildChunk`, reached from `defer.roadDrain` and `roads.mesh`). A dev-only list, `globalThis.__roadLays`, which `--place` sets before each action and reads after, records every lay: chunk, its own ms, whether its position and colour buffers came out as they were, and which method asked. It is compiled out of the production build (`import.meta.env.DEV`; no `__roadLays` in `dist`). `src/render/roadchunkhash.test.ts` hashes every buffer of nine worlds (grid, curves and a free-road junction, six classes of junction with controls, roundabouts, cul-de-sac, bridge, overpass, tram and rail and bus and bike lanes and a ramp, painted lanes and kerb parking); every change below left all nine as they were.

**Where one lay goes** (a dense chunk in a scratch test, 30 lays under the inspector's profiler, before the cuts; inclusive): `roadTileVertices` 58% (`addKerbFaces` 24%, `roadTileSurfaces` 22%, `cutKerbRamps` 10%), reading the roads round each tile 36% (`drawnSectionAt` 20%, `roadDegree` and `isSeparateRoad` 14%), `computeVertexNormals` 6.5%, handing the buffers to three (dispose, attributes, scene add) under 1%, the whole-city median-tree and warning-pad pass 0.3 ms. Allocations a tile: a string key per footway edge, a new profile object per section question, an array per triangle per ramp. In the 5,023 city's place profile (`chunk-5023-prof-after.json`, after the cuts) a lay is `roadTileVertices` 39%, normals 6%, the rest (reading the roads round the tile) 55%.

**Cuts**, each with the hashes unchanged; ms per lay of the dense scratch chunk, median of three runs (it reads 80 to 120 ms here against 29 to 41 in the city; the ratios carry):

| cut                                                                 | before | after |
| ------------------------------------------------------------------- | ------ | ----- |
| kerb-face edges keyed by number, not by string (`addKerbFaces`)     | 121    | 108   |
| a tile's own and drawn section answered once a rebuild (`lay` memo) | 108    | 93    |
| each footway corner numbered once in the kerb-face pass             | 93     | 87    |
| triangles clear of a kerb ramp passed over unread (`cutOne`)        | 87     | 80    |

**Lays counted**, 5,023 city, three reps (`chunk-5023-base.json` to `chunk-5023-after.json`), lays a rep:

| action   | before  | after   | which, and why                                                                                                                                                                                                                                                  |
| -------- | ------- | ------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| house    | 1, 7, 8 | 1, 1, 2 | `invalidateHeights`: the flatten under the building moves ground, so the chunk or two the patch and its halo touch (needed). Before: also `drainQueued` x6, a drive cut re-laying every chunk along its block.                                                  |
| shop     | 8, 7, 7 | 2, 1, 1 | the same; before, `drainQueued` x6                                                                                                                                                                                                                              |
| street   | 6, 6, 7 | 6, 3, 4 | `invalidateHeights` x2 (ground under the new road) and `apply` for the chunks of the changed tiles, which the new tiles read (needed). Before: `apply` also laid the chunks along each run for stalls, and the neighbouring chunks the reach rectangles overlap |
| bulldoze | 0, 6, 6 | 0, 0, 0 | before, `drainQueued` x6: the drive's cut removed                                                                                                                                                                                                               |

Identical lays found and stopped (output compared before the stop, `chunk-lays.json`: shop 6 of 8, street 2 of 6): (1) a drive cut laid every chunk along its block although a street that paints no parking lane draws the same with it (a cut moves only stalls): `dirtyDriveFace` now adds a tile's chunk only where it paints a parking lane on a side; (2) `apply` laid every chunk along a straight run for the stalls of its block face: `dirtyRuns(…, stallsOnly)` now adds a chunk only if its last lay drew stalls or its tile paints parking now; (3) `dirtyReaders` took every chunk the reach rectangles overlapped that held any road: `chunksReading(x, z, hasRoad)` now takes only chunks with a road tile inside the reach. Tests: `src/render/chunklays.test.ts` (each fails on the old code).

**Before and after**, integrated card, WebGPU, three reps, worst frame (ms), frames over 33 ms, and the lays' own time (ms) a rep:

| size  | action   | worst frame before | after         | > 33 ms before | after     | lay ms before | after       |
| ----- | -------- | ------------------ | ------------- | -------------- | --------- | ------------- | ----------- |
| 5,023 | house    | 125, 208, 208      | 100, 158, 150 | 2, 13, 13      | 10, 5, 3  | 50, 324, 318  | 31, 43, 66  |
| 5,023 | shop     | 242, 183, 158      | 142, 108, 133 | 9, 14, 7       | 2, 16, 11 | 358, 326, 287 | 53, 33, 30  |
| 5,023 | street   | 575, 533, 483      | 500, 300, 358 | 16, 4, 10      | 6, 8, 3   | 278, 220, 174 | 192, 77, 92 |
| 5,023 | bulldoze | 483, 483, 500      | 442, 408, 358 | 6, 6, 13       | 1, 19, 13 | 0, 253, 249   | 0, 0, 0     |
| 1,396 | house    | 83, 158, 158       | 83, 100, 117  | 1, 4, 5        | 1, 2, 2   | 45, 199, 199  | 41, 44, 65  |
| 1,396 | shop     | 183, 125, 92       | 158, 83, 83   | 5, 7, 5        | 2, 2, 2   | 232, 244, 136 | 87, 35, 28  |
| 1,396 | street   | 417, 475, 442      | 250, 258, 300 | 4, 4, 2        | 2, 3, 3   | 223, 204, 189 | 80, 87, 113 |
| 1,396 | bulldoze | 242, 292, 242      | 267, 258, 358 | 1, 4, 5        | 1, 2, 2   | 0, 153, 113   | 0, 0, 0     |

Mean lay at 5,023: 41.1 ms (69 lays) before, 29.3 ms (21 lays) after. One lay is not under 10 ms: the target was missed. The worst frames and the count over 33 ms move little (the frame readings are machine noise of the order of the differences, and the other stretches of a placement are not this ticket's); the lays' own time falls by 80% on a house, 90% on a shop, 100% on a bulldoze, 40 to 60% on a street.

**What a lay still costs, and three bigger options.** About 30 ms of a lay at 5,023: 55% reading the roads round each tile (the approach-zone walks `roadDegree`, `isSeparateRoad`, `narrowingAhead`, `sharedTurnLaneAt`, run for each neighbour of each tile), 39% building each tile's triangles, 6% normals. (a) Chunks of 8 tiles: `CHUNK_TILES` is shared with terrain, lots and power poles, so a road-only constant is about 60 lines (`chunkKeyOf`, `localTileKeyOf`, `chunksOver`, `invalidateHeights`) and a lay costs about a quarter, but a changed tile's reach (`SECTION_REACH_TILES` is more than 8) then touches up to four times as many chunks, so a street lays about as many tiles' worth as now, and road draw calls rise up to fourfold. (b) Laying only the changed tiles' part of a chunk: a per-tile vertex cache keyed by everything the tile reads (its own delta, the neighbours' within reach, controls, plans, drive cuts, heights), about 250 lines in `layChunk`; the chunk's buffers are then joined from cached pieces, so a lay would cost the changed tiles plus a copy; the risk is a missing input in the key, which draws stale paint (the hash test would catch only the worlds it has). (c) Building the buffers in a worker: the renderer's state (`ground`, controls, plans, heights) would be copied or shared into the worker and the buffers sent back as transferables, about 400 lines and a second copy of the surroundings; no draw-call cost, one frame of latency, and the risk of two copies of the road state drifting.

**Looked at.** WebGPU, the 1,396 city (`--place-shots`, one rep): the four actions and the zone grid on this branch and on the base commit's `roadsmesh.ts` and `kerbrampmesh.ts`, compared pixel by pixel in a browser canvas: **0 pixels differ** in each of the five. The house stands with its path, a tree beside it, on a rounded end of the street; after the bulldoze the lot is bare and the kerb, paint and end are as before; the shop with its drive and car park beside a street with its centre line and manhole; the street with rounded ends. `npm run shots -- <url> roads`: 435 frames, 0 failed. The six frames named, in `.scratch/frames/`: `shots-branch-0-house.png` (and `shots-main-0-house.png`), `shots-branch-0-shop.png`, `shots-branch-0-street.png`, `shots-branch-0-bulldoze.png`, `shots-branch-zonegrid.png`.

Results: `chunk-5023-base.json` and `chunk-5023-after.json`, `chunk-1396-base.json` and `chunk-1396-after.json` (per action and rep: frames, `lays`), `chunk-5023-prof.json` and `chunk-5023-prof-after.json` (CPU profiles per window). Re-run: `node tools/probes/frame-budget.mjs http://localhost:5274 --webgpu --buildings 13700 --place --tag chunk-5023-after --out tools/probes/framecost` (`--buildings 3000` for 1,396).

## Slice 2

Every figure: 5,023 buildings standing (`--buildings 13700`), settled (20 s after the build, sim paused), WebGPU, 1280x800, `--ablate --cases base --runs 3`. Frame ms is the mean (sd) over the runs; draws are the renderer's count in both passes. Integrated is the Intel Arc card, discrete the NVIDIA one (`SHOTS_DISCRETE_GPU=1`). Another user's dev servers and browsers were running on the machine throughout; a discrete read of step 2 was taken twice for that reason (10.2 ms in the street the first time, 6.9 the second: the first is not used). Result files are `.scratch`-only; the tables below are the record.

**The census was wrong about what "massing" is.** The probe filed every mesh made by a grown `InstancedSlotPool` under `massing`, because the pool's `grow` is a `massing.ts` frame. The 17 meshes and 156,129 instances listed as "Massing" are the grown pools of every renderer. With the owner named by the first file that is not `massing.ts` (and a stack limit of 60): houses 21 meshes / 133,146 instances (14.7 MB of buffers), lot grounds 7 / 31,763, kit parts 14 / 27,896 (after step 1), `MassingRenderer` itself 1 mesh / 7 instances. Fixed in `framecostprobe.ts`; the table in the spec for these rows is not the one above.

### Step 1: kit parts by shape and material

Pools by `PART_SHAPE` and lit or body material: 95 meshes become 14 (12 shapes after the grown ones are counted). Whole-map pools against cells of 640 m and 1,280 m (`--cell 4`, which also moves trees and parked cars to 1,280 m cells), integrated:

| View       | Build         | frame ms   | render call ms | GPU ms | draws |
| ---------- | ------------- | ---------- | -------------- | ------ | ----- |
| 1-street   | before        | 18.6 (0.1) | 18.1           | 9.0    | 483   |
| 1-street   | whole         | 17.8 (0.3) | 17.4           | 8.7    | 389   |
| 1-street   | cells 640 m   | 18.0 (0.1) | 17.6           | 8.6    | 391   |
| 1-street   | cells 1,280 m | 18.6 (0.1) | 18.1           | 9.1    | 365   |
| 3-overview | before        | 35.6 (1.4) | 35.1           | 25.0   | 1181  |
| 3-overview | whole         | 33.9 (0.1) | 33.4           | 24.0   | 1022  |
| 3-overview | cells 640 m   | 35.4 (0.9) | 34.9           | 25.5   | 1114  |
| 3-overview | cells 1,280 m | 36.8 (0.6) | 36.4           | 26.2   | 974   |

Whole is lowest on every view; cells were only read on the integrated card. Whole on the discrete card: street 8.6 -> 7.0 ms (render call 8.1 -> 6.4, GPU 3.6 -> 3.8), oblique 10.5 -> 8.6, overview 14.1 -> 14.0, night 10.1 -> 8.5, water 8.0 -> 7.4. Kept: whole pools. `writeBuffer` calls and MB a frame did not move (174 and 2.23 in the street).

### Step 2: bodies off the uniform path

Cause, proven three ways. (1) In three 0.185.1 a mesh of 1,024 slots or fewer reads its matrices from a uniform buffer (`Instance.js`); the buffer's group updates per object (`UniformGroupNode`, `objectGroup`) and `Buffer.update()` returns true, so it is written on every draw of every pass. (2) The bodies' 56 main and 60 shadow draws in the street are the 116 of the 117 `writeBuffer` calls. (3) The change below takes 117 calls off exactly (174 -> 57; 239 -> 60). `enlargeFamily` did not engage because a render object's cache key is the material's properties plus the mesh uuid: a cloned material on the same mesh finds the old compiled state.

A body mesh on the attribute path had 9 vertex buffers (position, normal, uv, `aBuildingId`, `aActive`, `aTier`, `aBays`, matrix, colour) against WebGPU's 8, so the id, active flag and bays are one `aBody` vec4 (7 buffers); the shader reads the same numbers.

| Card       | View       | Build  | frame ms   | render call ms | GPU ms | draws | writeBuffer calls | MB a frame |
| ---------- | ---------- | ------ | ---------- | -------------- | ------ | ----- | ----------------- | ---------- |
| integrated | 1-street   | step 1 | 17.8 (0.3) | 17.4           | 8.7    | 389   | 174               | 2.23       |
| integrated | 1-street   | step 2 | 17.4 (0.1) | 16.9           | 8.6    | 389   | 57                | 1.19       |
| integrated | 3-overview | step 1 | 33.9 (0.1) | 33.4           | 24.0   | 1022  | 247               | 2.52       |
| integrated | 3-overview | step 2 | 33.2 (0.8) | 32.7           | 23.7   | 1022  | 60                | 1.21       |
| discrete   | 1-street   | step 1 | 7.0 (0.1)  | 6.4            | 3.8    | 389   | 174               | 2.23       |
| discrete   | 1-street   | step 2 | 6.9 (0.3)  | 6.4            | 3.3    | 389   | 57                | 1.19       |
| discrete   | 3-overview | step 1 | 14.0 (0.2) | 13.4           | 10.5   | 1022  | 247               | 2.52       |
| discrete   | 3-overview | step 2 | 12.3 (0.5) | 11.7           | 8.8    | 1022  | 60                | 1.21       |

Instance buffers 54.7 -> 62.5 MB (the 1,025-slot floor for every catalog entry's body mesh). Kept.

### Step 3: the grown pools by map cell

The ticket named `massing.ts`; the 156k instances are houses (133,146) and lot grounds. The house parts were put on cells (`CellInstancePool` behind the integer slots the renderer keeps), 640 m and 1,280 m:

| Card       | View                           | step 2             | cells 640 m        | cells 1,280 m      |
| ---------- | ------------------------------ | ------------------ | ------------------ | ------------------ |
| integrated | 1-street frame / GPU / draws   | 17.4 / 8.6 / 389   | 14.4 / 6.5 / 681   | 15.4 / 7.4 / 499   |
| integrated | 3-overview frame / GPU / draws | 33.2 / 23.7 / 1022 | 30.2 / 22.5 / 1522 | 32.6 / 24.0 / 1189 |
| discrete   | 1-street frame / GPU / draws   | 6.9 / 3.3 / 389    | 11.1 / 2.3 / 681   | 8.0 / 3.3 / 499    |
| discrete   | 3-overview frame / GPU / draws | 12.3 / 8.8 / 1022  | 19.0 / 7.4 / 1522  | 14.9 / 11.5 / 1189 |

The integrated card falls 3 ms; the discrete card, which is bound by the page's work a draw (about 14 us), rises 4 ms at 640 m and 1.1 ms at 1,280 m. Neither wins on both cards: **reverted, nothing kept.** The 1,280 m column was read with `--cell 4`, which also moves trees and parked cars. A way through is fewer draws a cell (merge the 21 house pools by shape and material, as in step 1) before cutting by cell; not tried.

### Step 4: the body graphs

117 standing catalog entries (the 5,023 city). Structure = which branches the graph has once every constant that could be instance data (grid size, margins, band heights, palette entries, colours, storefront bays) is taken out; the glass tint, palettes and shares are tables of constants.

| Graph (branches)                                                   | Entries | Examples                                                          |
| ------------------------------------------------------------------ | ------- | ----------------------------------------------------------------- |
| punched, house panes, residential, share-table wall, rotating roof | 32      | res-low-1, res-normal-1, res-duplex-1, res-half-1, res-estate-t-1 |
| punched, industrial, palette wall and roof                         | 11      | ind-warehouse-1, heavy-metals-2, heavy-chem-1                     |
| punched, storefront, commercial, lit storefront, spandrel          | 24      | com-low-1, com-restaurant-1, com-market-1, com-strip-1            |
| punched, industrial, accent stripe                                 | 8       | ind-1, ind-flex-1, ind-workshop-2                                 |
| punched, block-pane (sash), residential, spandrel                  | 5       | res-multiplex-1, res-medium-1, res-high-1                         |
| curtain wall, storefront, commercial, office glass                 | 5       | com-high-2, com-office-2                                          |
| curtain wall, residential, catalog colour                          | 5       | mixed-2, mixed-3                                                  |
| punched, house panes, residential, spandrel                        | 4       | res-medium-row-1, res-medium-row-2                                |
| punched, storefront, commercial (hotel), no lit storefront         | 4       | com-hotel-1, com-hotel-2                                          |
| curtain wall, residential, share-table wall                        | 4       | res-tower-2, res-high-3-up2x2                                     |
| plain slab (no facade graph)                                       | 4       | water-pump, water-drain, solar-farm, wind-turbine                 |
| curtain wall, storefront, commercial (hotel)                       | 3       | com-hotel-3                                                       |
| punched, windowless, industrial                                    | 3       | heavy-food-1, -2, -3                                              |
| punched, block-pane (sash), residential                            | 2       | res-multiplex-3, res-medium-3                                     |
| punched, storefront, commercial, office glass                      | 2       | com-high-1, com-office-2-up4x4                                    |
| punched, residential, spandrel, catalog colour wall                | 1       | mixed-1                                                           |

**16 structural graphs** (15 facade graphs and the plain slab) for 117 entries; 22 when the lengths of the palette and share tables are counted as structure (they are select cascades). The compile-time constants make 97 distinct tuples (grid, panes, storefront, bands, curtain cut, colour, level) for the same 117. Merging by structure needs those constants in instance data, and the three graph families that carry the most draws are residential house (32), commercial storefront (24+) and industrial (22).

### What the frames show

`--close-shots` writes the five probe views and a close civic block and mid-rise street, with clouds hidden and the wave clock held (without both, no two runs match). Step 1 against the tree before it: 1-street, 5-water, 6-close-civic identical; 2-oblique 21,562 px, 3-overview 24,106 px, 4-oblique-night 25,925 px and 7-close-midrise 144 px differ (max channel delta 53 to 117); the differences are the roofs and walls of the downtown commercial bodies (a 2% to 3% shade) and the interface's blurred backdrop over them. Cause, proven (below). Step 2 against step 1: 1, 19 and 1 px in three views, the rest identical. Step 3 (reverted): 107, 26, 895, 26 and 2 px.

**The step 1 pixels: cause.** Two surfaces in one plane are drawn in the order three.js sorts the meshes: `renderOrder`, then the depth of the geometry's bounding-sphere centre (the same for every unit-box mesh, since an instanced mesh is not sorted by its instances), then the mesh's `id`, which is its creation order and changes when a pool grows (`Renderer.js` project step, `painterSortStable`). The scene's child order is not read, which is why reversing it (`--order-check`) and moving a family last moved no pixel. The two surfaces are the top face of the ribbon band at a tier's top (`ribbonBand`, `src/render/buildingkit.ts`, offset `box.yOffset + rows * pitch - height / 2`, so its top is the tier roof's plane to the float; 1.2 m precast, 1.0 m dark spandrel on a tower; 0.1 m wider than the tier all round, so it covers the roof) and the body's roof. Evidence, 2-oblique, one downtown roof (1055,126): kit family hidden 137/142/147 (the body roof, the old picture); shared box pool hidden 137/142/147; pool drawn first (`renderOrder` -1) 137/142/147; pool drawn last (`renderOrder` 1) 157/157/151 (the precast band, today's picture, the same as the build without either). The shared pool (23,062 boxes in 32,768 slots, mesh id 3,316) was made after every body bucket (ids 288 on), so it draws after them and the band wins; before step 1 the ribbon pool was one of 95 meshes, and where its id fell among the body meshes that had grown decided each roof: the old frame shows the body on some roofs and the band on others (at 1080,340 the old frame shows the band's grey, 142/148/152, and the fix shows the roof, 136/142/147). An instance colour, a shadow flag or a pool bound is ruled out: `renderOrder` alone moves the roof between the two values. Not run: the bulldoze-and-regrow check; the order follows mesh ids, so a pool that grows (a new mesh, a higher id) moves it.

What a player should see: the roof. A ribbon band is a ring round the tier (test "keeps every part against the street wall or on the roof"), so its top face inside the wall is never meant to show. Today's picture was not stable: with the pool drawn first or last the 2-oblique frame changes by 12,474 px or 29, the 3-overview by 26,516 or 207 (scene area, above the toolbar). The old build changes by 12,983 and 27,435 the same way. At 3,000 m a 24-bit depth step is about 0.27 m by calculation (near plane 2 m; not measured), more than any detail the kit draws, so the overview's picture is a draw-order accident in every build; no offset the kit can use settles it.

Fix: the ribbon band at each tier's top stands `RIBBON_BAND_HIDDEN_M` (0.02 m, the offset the kit already uses to hide a band's face inside a wall) under the roof, `buildingkit.ts` in the `ribbonBand` case. A guard test lays out every catalog entry at four turns and fails on any part whose top is within half of that of a tier roof it covers (180 ribbon bands failed before the fix; self-storage's rows are skipped because its body is only a slab). With the fix the pool drawn first or last moves 191 and 29 px in 2-oblique and 69 and 0 in 7-close-midrise: the roofs no longer depend on order. Against the tree before step 1 the frames are not byte-identical, because that tree showed the band on some roofs: scene pixels above the toolbar, 1-street 0, 2-oblique 8,648 (12,442 before the fix), 3-overview 20,247, 4-oblique-night 19,934, 5-water 0, 6-close-civic 0, 7-close-midrise 1,101. What remains in 2-oblique and 7-close-midrise is roofs and upper tiers that the old frame showed as the band's grey. The 3-overview and 4-oblique-night remainder is the depth-step ties of the paragraph above, unchanged by any offset. The toolbar's blurred backdrop differs by itself (5-water: 13,160 px, all under the toolbar, none in the scene).

**Order made explicit.** Beyond about 380 m the 0.02 m sink is inside the depth step, so a tie went to the higher mesh id and a body bucket made after the shared pool (a catalog entry that first appears later, a pool that grows) flipped its roofs. The depth function is less-or-equal (`Material.js:210`, `LessEqualDepth`; no material of ours sets another), so the mesh drawn last wins a tie. The kit's pools now carry a render order that every mesh a pool makes keeps, growth included (`InstancedSlotPool`'s `renderOrder`, `massing.ts`): `BODY_PART_RENDER_ORDER` = -1 (`buildingkit.ts`) for parts on the body material, drawn before the bodies (order 0), so a body's roof or wall wins a tie, which is many pixels at 3 km where a band's lip is under one; `LIT_PART_RENDER_ORDER` = 1 for the lit parts, drawn after, so a window or sign is never lost in a wall at night. Transparent and water materials sort in the transparent list and are not moved; the sky dome (-10) and stars (-1) stay first or equal and are far behind. Same frames four ways (2-oblique, 3-overview, 4-oblique-night; scene pixels above the toolbar, vehicles are not held still and the toolbar's glints move): the shared kit pools made older than every body bucket and massing box (the bodies' meshes made again) against newer than every body (the pools' meshes made again): 0, 0 and 0 px differ. A banded block (`com-high-1`) bulldozed and put back, against those two: 2-oblique 5,639 px (all parked cars on the street and lot and the toolbar's icons; no building pixel), 3-overview 31, 4-oblique-night 0. The regrown block is not the same as the original (a new id picks another precast grey or buff): 6,460 px in 2-oblique inside that block and its cars, 331 in 3-overview, within 266 to 481 px of it. The night frame after the bulldoze differs from before it all over (a global lighting contour; the same in all three later builds, so not order). Against the tree before step 1 (a0), scene pixels: 2-oblique 8,561, 3-overview 11,249 (19,680 before the order), 4-oblique-night 12,303, 7-close-midrise 1,164, 1-street 0, 6-close-civic 0; against the sunk-band frames (`b-fix`): 192, 27,767, 8,699, 69. The far frames show every banded block's roof as its roof colour, the bands on the walls up close, and the lit parts lit at night (looked at: `keep/c-order/3-overview.png`, `4-oblique-night.png`).

Churn (`sim-cost.mjs --churn --runs 1 --speeds 1 --seconds 10`, the grown town of 133 buildings, 20 s warm at each speed): 0.00, 0.15, 0.00 pipelines a second at speed 1, 2, 4. The earlier run timed out because `--churn` also runs the whole speed table first (four speeds, three runs, 64 s each: about 13 minutes) before the three 40 s churn windows; with one run at one speed the whole probe takes about 5 minutes.

Re-run: `node tools/probes/frame-budget.mjs <url> --webgpu --buildings 13700 --ablate --cases base --runs 3 --tag <t> --out <dir> --close-shots <dir>/shots` (`--cell 4`, `--census --census-meshes`, `--order-check buildingkit`).

## Slice 3: where the overview goes

Measure only, no game code changed. Every figure: 5,023 buildings standing (`--buildings 13700`), settled (about 42 s flat after the build, then 20 s more, sim paused), WebGPU, 1280x800, mean over 3 runs, bases interleaved. Only the integrated card (Intel Arc) was read; the discrete card, the one-pool-per-kind car switch (`--cell 16`) and the water/post split (`--cases base,fam-water,post-off,direct-nowater`) were not, because a full test run started in another worktree during the work. Another user's vitest runs (about 30 workers), dev servers and browsers loaded the machine throughout (CPU 43 to 46% between runs); the shadow figures below moved with it.

**The probe polluted its own state, so the earlier "shadows-off" reads were not the shipped path.** Any change to the sun's shadow (`setShadows`, or only `castShadow`) makes the bloom pipeline throw while it renders; `createBloomPipeline` then demotes itself for good and every later frame is `renderer.render` straight to the canvas (`postActive()` shows `bloom:false`). That path is 6 ms cheaper on the CPU and 2 to 5 ms dearer on the GPU than the shipped one, and the water then reads no screen. Slice 2's tables were taken before any shadow toggle, in the shipped state; a base read after `shadows-off` was not (overview 24.6 ms against 30.5 ms, 991 draws against 1,004). `--census` no longer toggles shadows (`--census-noshadow` does, last).

### Overview base (integrated, shipped path)

| View       | frame ms (sd) | render call ms | GPU ms | draws | triangles |
| ---------- | ------------- | -------------- | ------ | ----- | --------- |
| 3-overview | 32.1 (0.7)    | 31.0           | 23.1   | 1,004 | 15.1 M    |
| 2-oblique  | 17.0 (0.5)    | 16.0           | 8.2    | 504   | 9.7 M     |

The overview is CPU-bound (render call 31.0 of 32.1). The shadow pass adds 165 draws (826 main-pass plus the post pass's 13).

### Draws by family (settled; main / shadow pass; draws, instances, triangles)

| Family (renderer file)                         | Overview main      | Overview shadow    | Oblique main | Oblique shadow |
| ---------------------------------------------- | ------------------ | ------------------ | ------------ | -------------- |
| Bodies (buildings, builtins, garages, massing) | 132, 5.5k, 224k    | 101, 5.4k, 217k    | 115          | 109            |
| Kit parts (buildingkit)                        | 14, 27.9k, 370k    | 13, 27.9k, 369k    | 14           | 13             |
| House parts (houses)                           | 12, 133.1k, 1.99 M | 12, 133.1k, 1.99 M | 12           | 12             |
| Lot furniture (props)                          | 6, 3.4k, 83k       | 6                  | 6            | 6              |
| Road furniture, bridges                        | 9, 2.1k, 473k      | 7                  | 8            | 7              |
| Trees (trees cells)                            | 107, 26.8k, 1.77 M | 12, 2.7k, 174k     | 36           | 18             |
| Parked cars (parked and houses cells)          | 59, 14.0k, 2.79 M  | 6, 0.9k, 177k      | 22           | 9              |
| Lot grounds (lotgrounds)                       | 7, 31.8k, 200k     | 7                  | 7            | 7              |
| Lot surfaces (lots, 240 chunk meshes)          | 107, 107, 2.03 M   | 0                  | 17           | 0              |
| Car-park paint (parked, one mesh a building)   | 139, 1.0k, 139k    | 1                  | 13           | 1              |
| Roads (roadsmesh)                              | 107, 1.54 M        | 0                  | 17           | 0              |
| Terrain                                        | 113, 62k           | 0                  | 28           | 0              |
| Water and sea                                  | 2, 61k             | 0                  | 2            | 0              |
| Other (clouds, pedestrians, service vehicles)  | 8                  | 0                  | 8            | 0              |

**Parked cars: the 489 meshes are not cars.** The "parked" family's 489 meshes are per-building car-park paint (one mesh a building, 1,392 instances in all); the cars are 111 cell-pool meshes (71 parked, 40 house; kinds by 640 m cells) holding 20.6k instances at 200 triangles. The family census now names cell-pool meshes `<owner>:cells`. All cars in one pool a kind would be about 3 draws instead of 59 (overview) but 4.2 M triangles instead of 2.8 M (every car drawn, none culled by cell); the ceiling for both is below.

### Ceiling per family (integrated, hidden; what it frees: frame / render call / GPU ms; draws)

| Family hidden                                                        | Overview             | Oblique              |
| -------------------------------------------------------------------- | -------------------- | -------------------- |
| Lot surfaces (lots)                                                  | 7.6 / 7.5 / 7.5; 107 | 1.2 / 1.2 / 1.1; 17  |
| Roads (roadsmesh)                                                    | 5.8 / 5.6 / 5.8; 107 | 1.0 / 1.0 / 1.0; 17  |
| Vehicles group (4 draws)                                             | 4.3 / 4.4 / 0.0; 4   | 4.6 / 4.7 / 0.4; 4   |
| Water and sea (2 draws)                                              | 4.0 / 3.9 / -2.3; 2  | 3.0 / 2.9 / -3.3; 2  |
| House parts (houses)                                                 | 2.9 / 2.9 / 1.5; 24  | 3.1 / 3.1 / 1.6; 24  |
| Parked cars (both cell families)                                     | 3.2 / 3.2 / 3.5; 65  | 2.2 / 2.1 / 1.6; 31  |
| All building shells (bodies, kit, houses, garages, props, grounds)   | 5.2 / 5.3 / 2.8; 308 | 5.2 / 5.1 / 2.5; 299 |
| Trees                                                                | 1.0 / 0.9 / 1.1; 119 | 0.5 / 0.6 / 0.3; 54  |
| Terrain                                                              | 0.5 / 0.3 / 0.3; 113 | 0.4 / 0.4 / 0.0; 28  |
| Bodies alone                                                         | 0.5 / 0.5 / 0.0; 185 | 0.9 / 1.5 / 0.2; 177 |
| Kit parts alone                                                      | 0.5 / 0.5 / 0.3; 27  | 0.8 / 0.8 / 0.3; 27  |
| Road furniture, lot grounds, props, garages, builtins, clouds, power | 0.0 to 0.5 each      | 0.0 to 0.4 each      |

Two results stand out. The vehicles group frees 4.4 ms of render call for 4 draws, and the water 3.9 ms for 2: that is page work in the frame, not draws (the vehicle and pedestrian updates; the water's screen read, which splits the scene pass). A family's draws are not its cost: 185 body draws free 0.5 ms; 107 lot-surface draws free 7.5 ms (2 M triangles, GPU 7.5 ms).

### Where the render call goes (CPU profile, fresh shipped state, per frame)

| Part                                              | Overview ms (share of render call) | Oblique ms (share) |
| ------------------------------------------------- | ---------------------------------- | ------------------ |
| Shadow pass (`updateShadow`, all inside the call) | 5.4 (18%)                          | 5.9 (34%)          |
| `setPipeline`                                     | 4.9 (16%)                          | under 1%           |
| `setVertexBuffer`, `setBindGroup`                 | 1.7 and 1.6 (6%, 5%)               | 0.9 and 0.4        |
| `writeBuffer` (all from `updateBinding`)          | 1.7 (6%)                           | 0.5 (3%)           |
| `_projectObject` (view test, sort inputs)         | 2.7 (9%)                           | 2.7 (15%)          |
| `updateMatrixWorld`                               | 1.9 (6%)                           | 1.7 (10%)          |

The draw step (`draw`) is 33% of the overview call. Sorting (`painterSort`) is under 1%. `setPipeline` is the one new finding: 4.9 ms a frame in the overview and almost none in the oblique, so the overview switches pipeline far more often (cell-pool meshes by kind, chunk meshes by layer) than it has draws to explain.

### Post pipeline, antialiasing, shadow

| Switch                                            | Overview frame / render / GPU ms                  | Oblique                |
| ------------------------------------------------- | ------------------------------------------------- | ---------------------- |
| Shipped                                           | 32.1 / 31.0 / 23.1                                | 17.0 / 16.0 / 8.2      |
| Bloom node off (scene pass only)                  | 30.7 / 29.5 / 22.0                                | 15.6 / 14.5 / 7.8      |
| Post pipeline off (direct, water not screen-read) | 25.9 / 24.9 / 24.9                                | 14.5 / 13.0 / 11.9     |
| Antialiasing off (`--noaa`, own run)              | 27.8 / 27.0 / 22.8                                | 13.3 / 12.5 / 8.0      |
| Shadow pass, direct, with against without         | GPU 4.5 (min 2.4) less; render call about 17 less | GPU 2.1 (min 2.8) less |

The shadow reads ran while another test run loaded the machine (direct with shadow 36 to 59 ms, without 23 ms) and are an upper bound for the CPU; the profile's 5.4 and 5.9 ms is the better CPU figure. Antialiasing off is a ceiling only (4.3 ms frame, 4.0 ms render call in the overview; GPU 0.3).

### Ranked cuts

Nothing the player sees is lost:

1. Fewer pipeline switches in the overview (`setPipeline` 4.9 ms): order draws by pipeline, which the families' mesh counts do not do now. Ceiling not measured; the profile bounds it at 4.9 ms.
2. Skip `updateMatrixWorld` for static pools (`matrixAutoUpdate = false` on every pool mesh, chunk mesh): 1.9 ms overview, 1.7 oblique.
3. The vehicles group page work (4.4 ms of render call for 4 draws): find what it does each frame.
4. Parked cars as one pool a kind: 59 draws to about 3 in the overview, ceiling for all car draws 3.2 ms frame, 3.5 GPU; the car pools' triangles rise by 1.4 M, so less than the ceiling.
5. Lot surfaces and roads, 2 M and 1.5 M triangles at 3 km in 107 chunk draws each: ceilings 7.5 and 5.6 ms. A coarser mesh of the same ground for the overview shows less only if the chunk's paint is simplified.

Things that show: 6. Post pipeline off: 6.1 ms render call, but the water is then a blended sheet and no night bloom; GPU rises 1.8 ms. 7. Bloom node off: 1.5 ms, no night glow. 8. Antialiasing off: 4.0 ms render call, edges alias. 9. Hide cars past a distance: up to 3.2 ms.

Not done: the discrete card, `--cell 16` (cars one pool, measured), `--cases base,fam-water,post-off,direct-nowater,bloom-off,base` (what the water's screen read costs on its own).

Re-run: `node tools/probes/frame-budget.mjs <url> --webgpu --buildings 13700 --ablate --census --profile --profile-views 3-overview,2-oblique --cases <list> --runs 3 --tag <t> --out <dir>`; `--drift 3-overview` shows the demotion; `--exact` and `--case-wait ms` order a case list; dev hooks added: `setSunCasts`, `postActive` (`src/main.ts`), `<owner>:cells` families and shadow-pass instance and triangle counts in `framecostprobe.ts`.

## Slice 3a: page work that loses nothing

5,023 standing (`--buildings 13700`), settled, sim paused, WebGPU, 1280x800, overview and oblique, mean of 3 runs (6 reads), `--profile` in the same page. States: A before (68789571), B step 1 (0200311a), C steps 1 and 2 (7f5fa383). Another project's vitest was still running (CPU 28 to 38% at the start), and the profile columns are inclusive time per frame from one 150-frame profile, so read them as relative only.

| Card       | State | View       | frame ms (sd) | render call ms | GPU ms | draws | upload MB | setPipeline ms | updateMatrixWorld ms |
| ---------- | ----- | ---------- | ------------- | -------------- | ------ | ----- | --------- | -------------- | -------------------- |
| integrated | A     | 3-overview | 32.0 (0.1)    | 31.2           | 23.1   | 1,004 | 1.21      | 9.3            | 1.6                  |
| integrated | A     | 2-oblique  | 16.7 (0.2)    | 15.7           | 8.3    | 504   | 1.21      | 1.3            | 1.4                  |
| integrated | B     | 3-overview | 31.8 (0.1)    | 30.6           | 22.9   | 1,004 | 0.07      | 0.3            | 1.4                  |
| integrated | B     | 2-oblique  | 16.5 (0.1)    | 15.2           | 7.9    | 504   | 0.07      | 0.5            | 1.3                  |
| integrated | C     | 3-overview | 31.5 (0.9)    | 29.2           | 22.9   | 1,004 | 0.07      | 0.3            | 1.6                  |
| integrated | C     | 2-oblique  | 16.6 (0.1)    | 15.4           | 7.9    | 504   | 0.07      | 0.5            | 1.3                  |
| discrete   | A     | 3-overview | 15.0 (1.2)    | 14.3           | 9.5    | 1,004 | 1.21      | 0.0            | 1.3                  |
| discrete   | A     | 2-oblique  | 9.8 (0.9)     | 9.2            | 4.4    | 504   | 1.21      | 0.0            | 1.1                  |
| discrete   | B     | 3-overview | 14.3 (0.8)    | 13.6           | 9.0    | 1,004 | 0.07      | 0.0            | 1.2                  |
| discrete   | B     | 2-oblique  | 9.3 (0.7)     | 8.7            | 4.2    | 504   | 0.07      | 0.0            | 1.1                  |
| discrete   | C     | 3-overview | 15.1 (1.4)    | 14.1           | 8.3    | 1,004 | 0.07      | 0.0            | 1.3                  |
| discrete   | C     | 2-oblique  | 9.5 (0.4)     | 8.9            | 4.0    | 504   | 0.07      | 0.0            | 1.3                  |

**Step 1, kept: moving vehicle meshes hold 1,025 slots.** The 3 vehicle and 6 service-vehicle meshes held 1,024, so three read their matrices as a uniform array and wrote it for every draw of every pass: 1.21 MB a frame with the sim paused (6 x 64 KB x 2 passes = 0.79 MB service, 3 x 64 KB x 2 = 0.39 MB vehicles; hiding each family freed 0.77 and 0.38 MB). Now 0.07 MB. The frame falls on both cards (integrated 0.2 ms in each view, discrete 0.7 and 0.5 ms), but far short of the 4.3 ms ceiling of the vehicles group: most of that ceiling is not the uploads.

**Step 2, reverted: `matrixAutoUpdate = false` on static meshes.** `updateMatrixWorld` did not fall (1.4 to 1.6 ms overview): three still walks every object, and composing the matrices was the small part. The integrated frame moved 0.3 ms down in the overview (inside its sd of 0.9) and 0.1 ms up in the oblique; the discrete frame rose in both views (14.3 to 15.1 and 9.3 to 9.5). Under the rule (falls on integrated, does not rise on discrete) it is reverted by a new commit.

**Step 3, not built: pipeline switches** (`--pipes`, one frame, integrated; the probe's wrapper slows the frame, so counts only):

| View       | Pass   | draws | setPipeline | distinct pipelines |
| ---------- | ------ | ----- | ----------- | ------------------ |
| 3-overview | shadow | 165   | 107         | 79                 |
| 3-overview | main   | 825   | 295         | 123                |
| 2-oblique  | shadow | 182   | 112         | 83                 |
| 2-oblique  | main   | 308   | 166         | 111                |
| 1-street   | shadow | 137   | 86          | 58                 |
| 1-street   | main   | 220   | 128         | 75                 |

Three sorts opaque draws by renderOrder, material id, then depth. The extra switches are the same material over different vertex layouts, interleaved by depth. Grouping by layout would change the draw order among meshes of one renderOrder, which settles coplanar ties, so it needs its own frame comparison; the ceiling is under 200 sets of about 12 µs. Not tried.

**Running sim:** at 7f5fa383, `sim-cost.mjs --churn --runs 1 --speeds 1 --seconds 10`, integrated: 0.0 pipelines made a second (one window read 0.15), 14.1 ms mean frame, no page errors. The 7 close-shot frames of the overview, oblique, street, night, water and two close views were byte-identical between A and C.

Re-run: `node tools/probes/frame-budget.mjs <url> --webgpu --buildings 13700 --ablate --views 3-overview,2-oblique --cases base --runs 3 --profile --profile-views 3-overview,2-oblique --tag <t> --out <dir>` at each state, `--pipes` for the counts.

## Slice 3b: the vehicles group's page work, not reproduced

No game code changed. 5,023 standing (`--buildings 13700`), settled (91 s after the build, then 20 s), sim paused, integrated card, WebGPU, 1280x800, 3-overview. The machine was loaded by another project's vitest and vite processes during every run, so read the spreads as wide.

**The 4.3 ms ceiling of "Slice 3" does not reproduce.** Hiding the vehicles group (`hide-vehicles`, 4 draws, the traffic, service, transit and pedestrian meshes) with the bases interleaved, 3 runs each, after Slice 3a:

| Read                                              | base ms (n) | hide-vehicles ms (n) | freed ms |
| ------------------------------------------------- | ----------- | -------------------- | -------- |
| `--exact`, base and hide alternating              | 31.85 (9)   | 32.06 (6)            | -0.2     |
| default order after hide-roads, -lots, -buildings | 32.41 (6)   | 31.73 (3)            | 0.7      |

Spreads (sd) are 0.3 to 0.7 ms, so the group frees 0.0 to 0.7 ms at most, not 4.3. Each member alone (`--exact`, 3 runs, base 31.85): traffic and service vehicles together 31.91, transit 31.92, pedestrians 31.74 ms: none moves the frame. The same run read hide-roads 26.15, hide-lots 21.14, hide-buildings 26.60, hide-water 28.33 ms, so the probe still sees real ceilings.

**CPU profile (150 frames, one profile a state, `--profile-hide`):** frame ms, JS ms outside the render call (frame minus render call), with the set hidden.

| Hidden             | frame ms | render call ms | JS outside the render call ms |
| ------------------ | -------- | -------------- | ----------------------------- |
| nothing            | 29.8     | 28.3           | 0.6                           |
| the vehicles group | 29.4     | 28.0           | 0.6                           |
| vehicles           | 29.6     | 28.1           | 0.6                           |
| service vehicles   | 29.3     | 27.9           | 0.6                           |
| transit            | 30.7     | 29.3           | 0.6                           |
| pedestrians        | 28.8     | 27.5           | 0.6                           |

All of the frame loop's JS outside the render call (camera, terrain, water, vehicles, service vehicles, transit, pedestrians, signals, selection) is 0.6 ms, so no vehicle interpolation, buffer copy or bounding-sphere work can hold more than that. In the profile, hiding the group moved time between `setBindGroup` (22.3 to 11.5 ms over 150 frames of samples) and `setPipeline` (0.0 to 23.8): the same wait on the card appearing under another call, not a function that disappeared. No function differs by more than 0.7 ms per frame.

**Reading:** the 4.3 ms in Slice 3 was most likely the uniform-array writes and drift of that run (the same page's earlier shadow and post cases, which demote the post pass), not work the vehicles do each frame. Nothing is left here to cut without a visible change, so no step was built and the discrete card was not read. The vehicles group leaves the "next, losing nothing" list.

Re-run: `node tools/probes/frame-budget.mjs <url> --webgpu --buildings 13700 --ablate --exact --views 3-overview --cases base,hide-vehicles,base,hide-vehicles,fam-vehicles+servicevehicles,fam-transit,fam-pedestrians,base --runs 3 --tag <t> --out <dir>`; for the profiles add `--profile --profile-views 3-overview --profile-hide "none;group:vehicles;fam:transit"` (sets split by `;`, entries `group:<name>` or `fam:<renderer file>`).

## Slice 3c: lot surfaces and roads, 2 m cells over flat planes

5,023 standing (`--buildings 13700`), settled, sim paused, WebGPU, 1280x800. Another project's vitest workers (33 node processes, CPU 9 to 57% between runs) shared the machine; spreads are wide.

**Split (integrated, overview, bases alternating with `--exact`, 3 runs):**

| Family hidden | frame ms freed | GPU ms freed | Main pass draws, triangles, vertices                     | Shadow pass                            |
| ------------- | -------------- | ------------ | -------------------------------------------------------- | -------------------------------------- |
| Lot surfaces  | 4.1 and 5.9    | 8.0 and 8.0  | 107, 2.03 M, 6.1 M (240 meshes, 4.38 M triangles in all) | 0 draws, `castShadow` false on all 240 |
| Roads         | 2.6 and 4.0    | 5.6 and 5.7  | 107, 1.54 M, 4.6 M (242 meshes, 3.28 M triangles in all) | 0 draws, `castShadow` false on all 242 |

Both families are one opaque `MeshLambertNodeMaterial` (`alphaTest` 0, `depthWrite` true, front side), geometry not indexed (position, colour, normal: 36 bytes a vertex).

| Switch (overview, GPU ms, base 23.8) | Lot surfaces            | Roads                   |
| ------------------------------------ | ----------------------- | ----------------------- |
| `recv-off` (no shadow taken)         | 23.9                    | 24.1                    |
| Hidden at 0.25 of the pixels         | frees 8.1 (8.0 at full) | frees 5.8 (5.6 at full) |

**Cause: triangles, not the shadow pass, pixels or blending.** The shadow pass never draws either family and receiving the shadow costs 0.1 to 0.3 ms; a quarter of the pixels frees the same GPU time; nothing is blended. The cost follows the triangles. `groundquad.ts` `pushConformingQuad` cuts every lot rectangle in 2 m cells (`CONFORM_MAX_CELL_M`), and `roadsmesh.ts` `pushQuad` does the same on its 2 m lattice (`ROAD_QUAD_MAX_CELL_M`), but the terrain is flat inside each half tile: `terrain.heightAt` is two planes a tile. Lots are 4.38 M triangles, 72% of them the lawn pad (3.18 M, 6.16 M m2); a straight two-lane road tile is 330 triangles where 44 lie on the same ground.

**The cut (kept, after the depth bias below):** a piece a terrain tile wherever every 2 m lattice sample over the piece lies on the terrain's plane (`pushGroundRect`, `liesOnTerrainPlanes`), 2 m cells where one does not, and `pushFoldedQuad` (moved out of `roadsmesh.ts`) cutting a part-tile piece along the fold. The covered plan area is unchanged (lots 8,186,931 m2, roads 2,296,265 m2); triangles in all: lots 4.38 M to 1.34 M, roads 3.28 M to 0.58 M; drawn in the overview 15.13 M to 12.39 M.

| Card       | View       | frame ms, A then B (2 launches, 3 runs each) | GPU ms, A then B           | churn                                   |
| ---------- | ---------- | -------------------------------------------- | -------------------------- | --------------------------------------- |
| integrated | 3-overview | 31.5, 31.4 then 24.5, 20.9                   | 22.5, 22.7 then 13.5, 12.3 | 13.3 to 13.5 ms, 0.0 pipelines a second |
| integrated | 2-oblique  | 16.7, 16.6 then 17.5, 14.8                   | 8.2, 7.9 then 7.2, 6.3     |                                         |
| discrete   | 3-overview | 19.5 then 18.0 (1 launch each)               | 8.0 then 5.8               |                                         |
| discrete   | 2-oblique  | 14.2 then 12.8                               | 3.8 then 3.6               |                                         |

The frame falls on both cards and the churn does not move.

**First try: not kept.** Without a bias the 7 `--close-shots` frames differed from the base by 34 to 405 px each and 125,484 px (12%) in the overview: the lawn pad lies 0.08 m over the terrain, the depth buffer cannot tell them apart at 3 km (about 0.5 m a step), so the base overview striped lot against terrain and the stripes followed the triangulation. The cut was reverted and then reapplied on the bias.

**Depth bias (the fix, `GROUND_DEPTH_BIAS` in `nightlook.ts`, `groundBodyMaterial` for the lot and road ground).** Three maps `polygonOffset` to the WebGPU pipeline's `depthBias`; its pipeline key only reads it as on or off, so a value cannot be switched in the page and each value is a run. factor -4 and units -64 drowned the houses (a slope term grows at grazing angles; 282,804 px differ in the overview, 12,681 in the street); units -1 left faint stripes; **units -3, factor 0** removes them. Base against bias, 7 frames: 1-street 3 px, 2-oblique 551, 3-overview 181,934 (the stripes gone, houses intact), 4-night 488, 5-water 242, 6-civic 13, 7-midrise 2. The bias costs no time (overview 31.0 against 31.4 ms). postActive stayed bloom:true; the only page errors are the probe build's own roadMask derive warnings, also in the base.

**Bias against bias and cut:** 1-street 112 px (max delta 45), 2-oblique 415, 3-overview 12,494 (1.2%, max 73), 4-night 302, 5-water 60, 6-civic 36, 7-midrise 154. They are single pixels on road and kerb edges and on car-park paint and building bases; side by side crops of the overview houses look the same.

| Card       | View     | frame ms base / bias / cut (launches)                  | GPU ms base / bias / cut                      |
| ---------- | -------- | ------------------------------------------------------ | --------------------------------------------- |
| integrated | overview | 32.3, 32.3 / 32.8, 32.5 / 22.3, 22.3                   | 23.8, 22.9 / 23.2, 23.7 / 12.4, 12.6          |
| integrated | oblique  | 17.3, 16.5 / 17.6, 17.0 / 14.5, 15.7                   | 8.0, 8.0 / 8.2, 7.9 / 6.3, 6.8                |
| discrete   | overview | 17.6, 16.7, 17.9 / 17.4, 17.2, 12.6 / 18.8, 16.5, 16.9 | 8.4, 8.3, 8.1 / 8.5, 8.3, 9.2 / 5.7, 5.6, 5.5 |
| discrete   | oblique  | 12.1, 10.2, 11.4 / 10.6, 12.7, 8.9 / 11.8, 12.5, 11.6  | 4.0, 4.0, 4.0 / 4.3, 4.0, 4.1 / 3.8, 3.6, 3.5 |

The discrete frame is bound by the page and does not move; its GPU time falls 2.7 ms in the overview and does not rise anywhere.

**Not built:** vertex sharing (the same triangles drawn from an indexed mesh: 13.15 M vertices to 3.47 M for the lots) would not change a pixel; a probe switch that swapped the geometry in the page threw in three's attribute upload and demoted the post pass, so it was dropped and no number is claimed.

## Slice 3d: shared vertices for the lot and road ground (not kept)

Built at mesh build, not as a page switch: each chunk is a soup of position, colour and normal, then welded (a vertex equal in all nine floats, negative zero taken as zero, stored once and indexed; 16-bit index under 65,536 stored vertices, else 32-bit). 5,023 standing (`--buildings 13700`), overview; the census (`--ground-census`) now reads through the index and reports `drawnVertices` and `bufferMB`. The page built it without a throw and `post` stayed bloom:true, so the earlier switch's throw was the live swap of an existing mesh's geometry, not the indexed geometry.

| Family | Triangles | Vertices stored, base to welded | Vertices drawn | Geometry buffers MB, base to welded |
| ------ | --------- | ------------------------------- | -------------- | ----------------------------------- |
| Lots   | 1,340,369 | 4,021,107 to 2,227,209 (-45%)   | 4,021,107      | 138.1 to 87.8                       |
| Roads  | 577,752   | 1,733,256 to 1,154,197 (-33%)   | 1,733,256      | 59.5 to 44.7                        |

The 13.15 M to 3.47 M figure above is the lots before slice 3c's cut; after it, 4.02 M stored vertices can only fall to 2.23 M.

**Frames (7 `--close-shots`, base against welded):** 1-street, 5-water, 6-civic, 7-midrise byte-identical; 2-oblique 23 px (max delta 32), 3-overview 2,011 px (0.2%, max delta 100), 4-night 24 px (max delta 20). Base against a second base run is 0 px on all, so the differences are the weld's. The oblique ones are single pixels along a thin driveway strip across a lawn, where the base shows a lawn-coloured seam inside the strip and the welded mesh does not; the overview ones lie along the bottom rows and the top right edge.

**Time (3 launches each state, one 240-frame run a launch, alternating; another project's vitest workers held the machine near 50% CPU, 38 node workers, so spreads are wide):**

| Card       | View     | GPU ms base      | GPU ms welded    | frame ms base    | frame ms welded  |
| ---------- | -------- | ---------------- | ---------------- | ---------------- | ---------------- |
| integrated | overview | 21.8, 46.5, 21.0 | 26.7, 20.1, 22.5 | 35.1, 71.6, 27.0 | 46.7, 34.4, 35.4 |
| integrated | oblique  | 18.6, 32.1, 16.3 | 18.8, 15.7, 15.4 | 34.2, 50.1, 34.5 | 35.1, 31.7, 32.5 |
| discrete   | overview | 16.9, 17.8, 15.1 | 17.7, 15.9, 16.7 | 33.7, 34.8, 31.6 | 34.4, 32.6, 33.7 |
| discrete   | oblique  | 11.3, 11.9, 10.1 | 12.5, 10.4, 10.3 | 17.1, 17.3, 16.0 | 17.3, 12.8, 12.9 |

**Not kept.** The integrated overview frame does not fall (medians 35.1 against 35.4 ms; GPU 21.8 against 22.5 ms), so the rule to keep a change that frees the integrated card is not met: the vertex shader was not what the 4 M ground vertices cost, because the index changes what is stored, not how many vertices the draw runs. It also moved pixels, and 105 tests in 8 files (`kerbramps`, `lanepaint`, `lotgrounds`, `lotplan`, `parkingstyles`, `roadchunkhash`, `roadsmesh`, `roadstandards`) read a chunk's triangles as consecutive position triples; `roadchunkhash` hashes the buffers, so its goldens would change. The memory fall (-65 MB of geometry) is real but is not the frame. Reverted in the next commit; the code is `8bab284c`. Churn was not run after the frame result.

Re-run: `node tools/probes/frame-budget.mjs <url> --webgpu --buildings 13700 --close-shots <dir> --ground-census --ablate --exact --cases base --views 3-overview,2-oblique --runs 3 --tag <t> --out <dir>` at each state; the split: `--cases base,fam-lots,base,recv-off-lots,base,scale-0.5,scale-0.5-fam-lots,base --case-wait 2500`; the frame comparison: `.scratch`-style PNG diff of the two `--close-shots` folders.

## Slice 4: where 22 ms goes

Measure only, no game code changed (main a2a1c852). 5,023 standing (`--buildings 13700`), settled, sim paused, WebGPU, 1280x800, shipped post pass (the sun's shadow never toggled). **The machine was too loaded for a spread under 1 ms**: another project's vitest (about 55 node processes, CPU 42 to 57% between and during runs) shared it, so the integrated overview base reads 20.9 to 25.9 ms between launches (sd 0.5 to 4.4 a launch) against 22.3 in Slice 3c. Read the frame columns as bands; draws, triangles and counts are exact.

### Base (frame ms mean, sd in brackets; render call ms; GPU ms; two launches each, 3 runs x 3 reads a launch)

| Card       | View       | frame ms (sd)          | render call ms | GPU ms     | draws | triangles |
| ---------- | ---------- | ---------------------- | -------------- | ---------- | ----- | --------- |
| integrated | 3-overview | 24.3 (2.1), 20.9 (2.0) | 23.2, 19.8     | 13.7, 12.8 | 1,004 | 12.40 M   |
| integrated | 2-oblique  | 15.8 (1.2), 15.8 (0.9) | 14.7, 14.6     | 7.0, 6.6   | 504   | 9.28 M    |
| discrete   | 3-overview | 15.4 (1.3), 18.7 (0.7) | 14.7, 17.9     | 5.5, 5.8   | 1,004 | 12.40 M   |
| discrete   | 2-oblique  | 11.0 (1.9), 13.2 (0.7) | 10.3, 12.4     | 3.6, 3.7   | 504   | 9.28 M    |

The integrated overview is bound by the page (render call 20 to 23 of 21 to 24 ms), the GPU is 13 to 14 ms of it. The discrete card is page-bound too (GPU 5.5).

### Where the render call goes (CPU profile, integrated overview, 245 frames, profiled frame 27.0 ms; ms a frame)

Self time, top ten (program is the idle and native wait): program 3.1, `setVertexBuffer` 1.6, `_projectObject` 1.6, `intersectsObject` 1.45, `get` (three_webgpu 20744) 1.4, `updateMatrixWorld` 1.4, `_update` 1.3, `updateAttribute` 1.25, `updateForRender` 1.2, `_renderObjectDirect` 1.1. Next: `setBindGroup` 0.7, `_draw` 0.7.

Inclusive: `updateShadow` (whole shadow pass) 5.55, `draw` 4.2, `_projectObject` 3.4, `getForRender` 3.2, `updateForRender` 2.6, `renderObjectFunction` 2.8. `writeBuffer` totals 0.1 (0.02 of it for attributes). `setPipeline` is not among the 27 largest entries (under 0.27). The frame holds three's own per-object bookkeeping, not one hot function.

Pipelines (`--pipes`, counts only): overview shadow pass 165 draws, 107 `setPipeline`, 79 distinct; main pass 825 draws, 295 sets, 123 distinct. Oblique: shadow 182, 112, 83; main 308, 166, 111. Same as Slice 3a.

### Ceiling per family (integrated overview, base interleaved, 3 runs; base n=30)

Base in this launch read 25.9 ms mean (sd 4.4), min 18.6; each case n=3. Freed by hiding (mean, then min against base min; GPU mean; draws):

| Family hidden                | frame freed ms (by min) | GPU freed ms | draws freed |
| ---------------------------- | ----------------------- | ------------ | ----------- |
| Buildings group              | 7.9 (5.9)               | 3.6          | 310         |
| Water and sea                | 4.1 (1.6)               | -4.6         | 1           |
| Trees                        | 3.0 (-2.2)              | 1.7          | 119         |
| Roads (roadsmesh)            | 2.7 (-0.7)              | 0.3          | 107         |
| Lots                         | 2.5 (-1.3)              | 1.6          | 107         |
| Terrain                      | 2.1 (-2.0)              | 0.4          | 113         |
| Vehicles group               | 1.4 (-5.5)              | 1.3          | 4           |
| Parked (both cars and paint) | 0.2 (-2.5)              | 0.3          | 140         |
| House parts                  | -1.1 (-2.6)             | 0.3          | 24          |

Only the buildings group and the water stand clear of the noise. The oblique reads the same way (buildings 6.8 ms, the rest within 2.2 ms and inside the sd). The shadow pass is counted through its draws only.

### The two leads

- **Fewer pipeline switches: dropped.** `setPipeline` is under 0.27 ms a frame in the profile (4.9 ms in Slice 3, 0.3 after Slice 3a); 402 sets at about 12 microseconds is 4.8 ms only if each cost that, and the profile shows it does not.
- **Parked cars one pool a kind (`--cell 16`, which pools the trees too): dropped, it is slower.** Draws 1,004 to 834 (overview), 504 to 433 (oblique), triangles 12.40 M to 21.28 M and 9.28 M to 20.49 M. Integrated frame 20.9 and 24.3 to 25.8 and 26.3 ms overview, 15.8 to 22.3 and 23.1 ms oblique, GPU 13.2 to 14.5, 6.8 to 10.8. Discrete frame 15.4 and 18.7 to 18.3 and 16.7 ms overview (inside the spread), GPU 5.6 to 7.2; oblique 11.0 and 13.2 to 12.3 and 12.1, GPU 3.6 to 6.6. Oblique frames are byte-identical, the overview differs between two base launches too (clouds and water move), so only the oblique is a like-for-like check.

Re-run: `node tools/probes/frame-budget.mjs <url> --webgpu --buildings 13700 --ablate --exact --census --profile --profile-views 3-overview --views 3-overview,2-oblique --cases base,hide-buildings,base,fam-lots,base,fam-roadsmesh,base,hide-trees,base,hide-water,base,hide-terrain,base,fam-houses,base,fam-parked,base,hide-vehicles,base --runs 3 --tag <t> --out <dir>`; `--pipes` for the counts; the base and cell comparison `--cases base,base,base --runs 3` with and without `--cell 16`, two launches each; `SHOTS_DISCRETE_GPU=1` for the discrete card.

## Slice 5: a quiet machine

Measure only, no game code changed (main 4b63d489); the probe gained `cast-off-<set>` cases, `--case-pixels`, `--drift-cases`, `--no-timing` and main/shadow draws per case. 5,023 standing (`--buildings 13700`), settled, sim paused, WebGPU, 1280x800, shipped post pass (the sun's shadow never toggled). Each launch is 3 runs of 3 reads; frame ms is the mean of the launch's reads, sd across them.

**Launch against launch moves more than a launch moves inside itself.** The integrated overview base read 29.0 (sd 1.5), 25.2 (3.2), 23.6 (1.2), 23.6 (0.3) and 20.7 (0.1) ms in five launches (GPU 17.6 to 12.4), the oblique 21.1, 17.8, 17.5, 16.9 and 14.5. Only a case read between bases of its own launch is a difference. Machine load at launch (node processes, CPU of four 2 s samples; the earliest are single samples): ceilings 10 / 25%, pixels 23 / 22%, switch A 30 / 18%, cells 10 / 3 to 24%, small-caster repeat 10 / 15%. Another project's node processes (23 to 30) were up during the pixels and switch A launches, which is where the wide sd's are.

### Base (integrated; frame ms mean (sd); render call ms; GPU ms; draws; triangles)

| View       | ceilings launch (n=30) | cell-2 launches a, b   | small repeat (n=12)    | discrete a, b                                           | draws | triangles |
| ---------- | ---------------------- | ---------------------- | ---------------------- | ------------------------------------------------------- | ----- | --------- |
| 3-overview | 29.0 (1.5); 28.2; 17.6 | 23.6 (1.2), 20.7 (0.1) | 23.6 (0.3); 22.6; 14.3 | 11.0 (0.8), 11.5 (0.7); render 10.4, 10.9; GPU 5.9, 5.6 | 1,004 | 12.40 M   |
| 2-oblique  | 21.1 (1.2); 20.3; 9.8  | 17.5 (2.0), 14.5 (1.1) | 16.9 (0.2); 15.9; 7.4  | 7.4 (0.4), 7.9 (0.6); render 6.8, 7.3; GPU 3.9, 3.8     | 504   | 9.28 M    |

The integrated overview is page-bound (render call 22.6 of 23.6 ms, GPU 14.3); the discrete card too (render call 10.4 of 11.0, GPU 5.9). Draws split 822 main / 165 shadow (overview), 305 / 182 (oblique).

### Ceiling per family (integrated, hidden, base interleaved, 3 runs; frame / render call / GPU ms freed; draws freed)

| Family hidden           | Overview             | Oblique               |
| ----------------------- | -------------------- | --------------------- |
| Buildings group         | 9.6 / 9.8 / 5.8; 310 | 9.0 / 15.3 / 5.1; 301 |
| House parts             | 6.9 / 6.9 / 3.7; 24  | 4.3 / 4.4 / 3.5; 24   |
| Water and sea           | 4.2 / 4.3 / -3.7; 1  | 4.2 / 4.1 / -4.3; 1   |
| Lots                    | 3.6 / 3.6 / 2.8; 107 | 0.8 / 0.7 / 0.3; 17   |
| Parked (cars and paint) | 1.9 / 1.9 / 0.8; 140 | 0.5 / 0.4 / 0.1; 14   |
| Terrain                 | 1.6 / 1.6 / 0.3; 113 | 0.4 / 0.5 / 0.5; 28   |
| Roads (roadsmesh)       | 1.6 / 1.5 / 1.5; 107 | 0.6 / 0.6 / 0.3; 17   |
| Trees                   | 1.2 / 1.2 / 0.2; 119 | 1.5 / 1.5 / 0.5; 54   |
| Vehicles group          | 0.3 / 0.3 / 0.6; 4   | -2.8 / 0.1 / 0.1; 4   |

Base sd 1.5 (overview) and 1.2 (oblique), case sd 0.1 to 1.0: everything from the water up stands clear of the noise; trees, roads, terrain and parked are 1.2 to 1.9 ms (overview) and inside the spread in the oblique. House parts are the new finding: 24 draws, 133 k instances, 2 M triangles, in the main and the shadow pass, free 6.9 ms of the overview (Slice 4 read -1.1 under load). The water frees page time (4.2) and costs GPU (-3.7 to -4.3: the screen read it skips is what hiding the water removes).

### Switch A: small casters out of the shadow pass (`castShadow = false` on the family's meshes; bodies keep casting)

Meshes switched: props 6, road furniture 5, parked cars 111 (the `parked:cells` and `houses:cells` pools), house parts 12, kit parts 14, trees 189 (`trees` and `trees:cells`); all together 337. **The post pass is not demoted**: `--drift 3-overview --drift-cases cast-off-small` read `bloom: true` on every read (16 idle, on, four after), 22.6 to 24.2 ms, one 29.5 outlier after.

Timing, switch A launch (loaded, base n=24: overview 25.2 (3.2), oblique 17.8 (3.1)). Frame / render call / GPU ms freed; shadow-pass draws (base 165 overview, 182 oblique):

| Set            | Overview                | Oblique                 |
| -------------- | ----------------------- | ----------------------- |
| props          | -2.2 / -2.4 / -1.7; 159 | 0.7 / 0.8 / -0.7; 176   |
| road furniture | 0.4 / 0.2 / 0.1; 162    | 1.5 / 1.5 / 0.1; 179    |
| parked cars    | 2.5 / 2.2 / 1.3; 159    | -0.2 / -0.1 / 0.0; 173  |
| house parts    | 2.0 / 1.7 / -0.3; 153   | 0.8 / 0.8 / -0.9; 170   |
| kit parts      | 2.0 / 1.7 / 0.8; 152    | 0.8 / 0.7 / -0.3; 169   |
| trees          | 0.7 / 0.4 / 0.9; 153    | -1.9 / -1.9 / -1.0; 164 |
| all together   | 2.7 / 2.4 / 0.7; 113    | 1.4 / 1.4 / -1.1; 121   |

Every row is inside the base sd (3.2 and 3.1): no single family is measurable. Repeated on the quiet machine, all together against base (4 runs, base n=12): overview **1.8 ms frame (23.6 to 21.7, sd 0.3 and 0.2), render call 1.7, GPU -0.4**; oblique **2.9 ms frame (16.9 to 14.0, sd 0.2 and 1.6), render call 2.9, GPU -0.2**. The saving is page work (52 and 61 fewer shadow draws), not GPU.

Pixels against base (clouds out, wave clock pinned, base shot twice: 0 differing pixels in all three views, so the frames repeat byte for byte). Differing pixels (of 1,024,000; by more than 16 of 255; largest 8-connected patch) in 1-street / 2-oblique / 3-overview:

| Set                                                           | 1-street | 2-oblique                              | 3-overview | Reading                   |
| ------------------------------------------------------------- | -------- | -------------------------------------- | ---------- | ------------------------- |
| props, road furniture, parked cars, house parts, trees (each) | 0        | 0                                      | 0          | nothing changes on screen |
| kit parts, all together                                       | 0        | 3,848; 804; 739 (x 688-750, y 747-799) | 9; 7; 4    | edge pixels only          |

The oblique patch is one kit's shadow under the blurred bottom HUD bar; a player sees a slightly lighter blur. **The pixel test is weak, and a control says why**: with the bodies (buildings, builtins, garages: 146 meshes) not casting either, the frames differ by 0 (street), 469 (oblique; 53 over 16; patch 129) and 6 (overview) pixels. At the probe's sun (day phase 0.5) the sun's shadow is almost invisible in all three views, so "nothing changes" holds for any caster; it does not show the small casters cost nothing at another hour of the day (not measured).

### Switch B: fewer, larger static chunks (`--cell N`: the parked-car and tree pool cells, shipped N = 2 chunks of 16 tiles = 640 m)

| Card       | View       | N = 2 (a, b)                            | N = 4             | N = 8             |
| ---------- | ---------- | --------------------------------------- | ----------------- | ----------------- |
| integrated | 3-overview | 23.6 (1.2) / 14.2 and 20.7 (0.1) / 12.4 | 23.8 (0.4) / 14.4 | 26.7 (0.5) / 14.7 |
| integrated | 2-oblique  | 17.5 (2.0) / 7.3 and 14.5 (1.1) / 6.4   | 18.6 (0.5) / 9.3  | 23.6 (0.1) / 11.7 |
| discrete   | 3-overview | 11.0 (0.8) / 5.9 and 11.5 (0.7) / 5.6   | 10.3 (0.5) / 6.4  | 10.8 (0.4) / 6.9  |
| discrete   | 2-oblique  | 7.4 (0.4) / 3.9 and 7.9 (0.6) / 3.8     | 7.4 (0.5) / 4.6   | 9.8 (0.1) / 5.7   |

Cells are frame ms (sd) / GPU ms. Draws and triangles (the same on both cards): overview 1,004 and 12.40 M, 908 and 15.16 M, 869 and 21.23 M; oblique 504 and 9.28 M, 475 and 12.99 M, 464 and 20.26 M. Integrated launches ran in the order 2a, 4, 2b, 8. The overview at 4 (23.8) is inside the spread of the two 2 launches (20.7 to 23.6); the oblique rise (18.6 against 14.5 and 17.5) and its GPU rise (9.3 against 6.4 and 7.3) are outside it. **Drop**: 4 and 8 save 96 and 135 draws for 2.8 M and 8.8 M more triangles, which every view pays for on the GPU (the cars and trees are drawn whole, none culled by cell); the discrete overview is the one read that is lower (10.3 against 11.0 and 11.5, GPU 0.5 to 1.0 higher).

**Lots and roads are not on this switch.** Their chunk is `CHUNK_TILES` = 16 tiles (320 m), the same constant as terrain (`src/shared/constants.ts`, used by `lots.ts` and `roadsmesh.ts`); `?cell=N` reads only `cellpool.ts`. The probe cannot vary it without a src change, so it was not changed or read.

### Reading

- The largest saving that loses nothing a player sees: small casters out of the shadow pass, **1.8 ms on the integrated overview** (2.9 oblique), about 8% of the frame, which leaves 21.7 ms. In src it is `castShadow = false` on the meshes of props, road furniture, car pools, house parts and trees (and kit parts, for 739 px under the HUD) where they are made; no other change.
- Visible, ceiling only: house parts hidden free 6.9 ms (overview); lots 3.6; water 4.2 page ms for a GPU rise; a coarser overview of the lot ground would be seen. The whole shadow pass is 5.4 ms of the overview's render call (Slice 3 profile) and the control above shows the bodies' shadows are 6 pixels of the overview and 469 of the oblique at this sun: skipping it above a camera distance is the largest lead, and needs a src change that does not toggle the sun's shadow (it demotes the post pass); not measured here.
- No family reaches 16.7 ms: the quiet integrated overview is 20.7 to 23.6 ms.

Re-run: `node tools/probes/frame-budget.mjs <url> --webgpu --buildings 13700 --ablate --exact --census --views 3-overview,2-oblique --cases base,hide-buildings,base,fam-lots,base,fam-roadsmesh,base,hide-trees,base,hide-water,base,hide-terrain,base,fam-houses,base,fam-parked,base,hide-vehicles,base --runs 3 --tag <t> --out <dir>` (ceilings); the same with `--cases base,cast-off-props,base,cast-off-roadfurniture,base,cast-off-cars,base,cast-off-houseparts,base,cast-off-kitparts,base,cast-off-trees,base,cast-off-small,base` (switch A; `base,cast-off-small,base,cast-off-small,base --runs 4` for the repeat); pixels `--ablate --no-timing --views 1-street,2-oblique,3-overview --cases <cast-off cases> --case-pixels <dir>` (control `--cases cast-off-buildings+builtins+garages`); drift `--drift 3-overview --drift-cases cast-off-small --cases cast-off-small`; cells `--cases base,base,base --runs 3` with and without `--cell 4` and `--cell 8`, `SHOTS_DISCRETE_GPU=1` for the discrete card.

## Slice 6: small casters at every hour

Measure only, no game code changed (branch from PR #433, lane/frame5). The probe gained `--phase t` (the day phase every daylight view is read at, default 0.5), `--close-pixels` (`--case-pixels` also reads `6-close-civic` and `7-close-midrise`) and `--sweep d1,d2` (the default oblique again at each camera distance, view `8-sweep-<d>`). The case is Slice 5's `cast-off-small` (337 meshes: props, road furniture, parked cars, house parts, kit parts, trees stop casting into the sun's shadow map; the sun's shadow never toggled). 5,023 standing (`--buildings 13700`), settled, sim paused, WebGPU, 1280x800, clouds out and wave clock pinned for pixels; base shot twice in every view and every launch: 0 differing pixels.

### The phases (sun elevation from `sunDirection`, `src/render/sun.ts`: `-cos(2 pi t)` over a fixed 0.15 tilt)

| Phase | Clock | Sun elevation | Shadow length per metre of height | Why                                                                                                  |
| ----- | ----- | ------------- | --------------------------------- | ---------------------------------------------------------------------------------------------------- |
| 0.30  | 07:12 | 17.8 degrees  | 3.1 m                             | morning: low sun, between the golden-hour and day keyframes (shadow intensity 0.80), scene still lit |
| 0.50  | 12:00 | 81.5 degrees  | 0.15 m                            | Slice 5's phase: shadows are stubs under every caster                                                |
| 0.70  | 16:48 | 17.8 degrees  | 3.1 m                             | evening, the mirror of the morning (the sun in the other half of the sky)                            |

The camera's vertical field is 45 degrees: one pixel of 800 covers `d x 0.00104` m on the ground at the target (0.39 m at the default oblique, 380 m; 2.5 m at 2,400 m, the game's `CAMERA_MAX_DISTANCE`; the probe's overview at 3,000 m is beyond it). The shadow map covers only 360 m each side of the camera target (`SHADOW_SPAN_METERS`), so a far view holds shadows only in its middle.

### Pixels against base: differing; differing by over 16 of 255; largest 8-connected patch (of 1,024,000)

Morning (0.30):

| Set            | 1-street      | 6-close-civic     | 7-close-midrise        | 2-oblique            | 3-overview     |
| -------------- | ------------- | ----------------- | ---------------------- | -------------------- | -------------- |
| props          | 0; 0; 0       | 0; 0; 0           | 0; 0; 0                | 9; 0; 5              | 5; 0; 1        |
| road furniture | 0; 0; 0       | 0; 0; 0           | 0; 0; 0                | 0; 0; 0              | 0; 0; 0        |
| parked cars    | 0; 0; 0       | 0; 0; 0           | 0; 0; 0                | 0; 0; 0              | 0; 0; 0        |
| house parts    | 509; 166; 122 | 2,026; 1,202; 650 | 0; 0; 0                | 3,947; 1,843; 487    | 1,741; 23; 27  |
| kit parts      | 0; 0; 0       | 0; 0; 0           | 39,045; 11,343; 15,268 | 18,499; 3,425; 4,453 | 1,382; 109; 53 |
| trees          | 35; 4; 4      | 307; 41; 40       | 235; 66; 22            | 1,329; 493; 55       | 187; 34; 3     |
| all small      | 544; 170; 122 | 2,333; 1,243; 650 | 39,280; 11,409; 15,268 | 23,794; 5,761; 4,463 | 3,315; 166; 53 |

Noon (0.50), the same as Slice 5 for its three views, plus the close ones: everything is 0 except kit parts (and all small) 2,468; 1,991; 615 in the close mid-rise, 3,848; 804; 739 in the oblique and 9; 7; 4 in the overview, and parked cars 8; 4; 6 in the close mid-rise.

Evening (0.70):

| Set            | 1-street        | 6-close-civic     | 7-close-midrise        | 2-oblique            | 3-overview     |
| -------------- | --------------- | ----------------- | ---------------------- | -------------------- | -------------- |
| props          | 0; 0; 0         | 0; 0; 0           | 0; 0; 0                | 39; 6; 17            | 2; 0; 1        |
| road furniture | 0; 0; 0         | 0; 0; 0           | 0; 0; 0                | 0; 0; 0              | 0; 0; 0        |
| parked cars    | 0; 0; 0         | 0; 0; 0           | 17; 0; 7               | 0; 0; 0              | 2; 0; 1        |
| house parts    | 1,232; 571; 596 | 2,416; 1,266; 909 | 0; 0; 0                | 3,887; 2,002; 458    | 1,709; 60; 32  |
| kit parts      | 7; 0; 5         | 0; 0; 0           | 33,144; 12,377; 13,136 | 6,331; 1,726; 1,219  | 566; 41; 30    |
| trees          | 54; 26; 9       | 556; 46; 57       | 333; 112; 37           | 1,084; 360; 54       | 246; 47; 5     |
| all small      | 1,293; 597; 596 | 2,972; 1,312; 909 | 33,494; 12,489; 13,136 | 11,343; 4,098; 1,219 | 2,525; 149; 32 |

**Slice 5's "changed no pixel" was a noon reading.** At a low sun a player sees the change in every view but the overview. Frames opened (worst pair per member, `.scratch/frames/worst/`, base / case / diff; the sun's elevation 17.8 degrees):

- Kit parts, close mid-rise, evening (`kitparts-evening-7-close-midrise-*`): the rooftop plant boxes on the shop roof stop throwing their long diagonal shadow bars across the roof, the awnings stop shadowing the pavement strip under them, the fuel canopy at the left stops shading its forecourt, and the long shadow bands across the lawn to the lower right fade. The roof reads as one flat colour.
- House parts, oblique, evening (`houseparts-evening-2-oblique-*`): each house's roof-peak and gable throw a pointed tip on the lawn; with them off the house shadow ends in a squared-off block. A shadow of a dozen pixels per house, on every house.
- Trees, oblique, morning (`trees-morning-2-oblique-*`): the faint dark blob on the lawn beside each tree is gone (up to 55 px each); the trees themselves are unchanged.
- Props (39 px at most) and parked cars (17 px at most): not seen. Road furniture: 0 in every view and every phase (the cause was not read: its five meshes have `castShadow` set, so their shadows are under what a pixel shows).

### Timing, morning phase (frame ms mean (sd); render call; GPU; base interleaved with the case, 3 runs, base n=9, case n=6; shadow draws 217 to 130 in the oblique, 217 to 129 in the overview)

| Card       | View       | Base frame / render / GPU | Case frame / render / GPU | Freed frame / render / GPU |
| ---------- | ---------- | ------------------------- | ------------------------- | -------------------------- |
| discrete   | 2-oblique  | 9.4 (0.6) / 8.8 / 3.0     | 8.6 (0.8) / 8.1 / 2.9     | 0.8 / 0.7 / 0.1            |
| discrete   | 3-overview | 14.6 (0.9) / 14.0 / 5.2   | 14.3 (0.5) / 13.6 / 5.2   | 0.3 / 0.4 / 0.0            |
| integrated | 2-oblique  | 16.3 (1.8) / 15.3 / 6.1   | 14.0 (3.3) / 13.0 / 7.3   | 2.3 / 2.3 / -1.2           |
| integrated | 3-overview | 23.8 (1.1) / 22.8 / 14.9  | 23.6 (2.3) / 22.0 / 14.5  | 0.2 / 0.8 / 0.4            |

Machine load at launch: CPU 10 to 17% (three 2 s samples), other lanes' browsers up (23 processes); the integrated reads are wider than Slice 5's quiet-machine reads (1.8 overview, 2.9 oblique at noon). **The keep rule holds in time**: the integrated frame falls in the oblique (2.3) and holds in the overview (0.2, inside the sd), the discrete frame does not rise (0.8 and 0.3 lower, GPU unchanged). The saving is page work (87 and 88 fewer shadow draws), not GPU, on both cards.

### Distance sweep (integrated, morning, the default oblique at each camera distance; 4 runs, base n=8, case n=4)

| Camera distance (m) | m per pixel | Differing; over 16; largest patch | Frame ms base -> case (freed)               | Render call freed | GPU freed |
| ------------------- | ----------- | --------------------------------- | ------------------------------------------- | ----------------- | --------- |
| 380 (2-oblique)     | 0.39        | 23,794; 5,761; 4,463              | 16.5 -> 13.9 (2.6)                          | 2.6               | -0.1      |
| 600                 | 0.62        | 18,306; 8,375; 933                | 16.5 -> 14.6 (1.9)                          | 2.0               | 0.1       |
| 900                 | 0.93        | 22,444; 5,915; 1,769              | 19.9 -> 17.1 (2.7)                          | 2.8               | 0.1       |
| 1,300               | 1.35        | 8,991; 4,537; 213                 | 23.0 -> 21.1 (1.9)                          | 1.9               | -0.1      |
| 1,800               | 1.87        | 4,873; 2,282; 90                  | 26.5 -> 23.9 (2.6)                          | 2.1               | 0.6       |
| 2,400 (game max)    | 2.49        | 2,874; 295; 44                    | 29.2 -> 26.3 (2.9)                          | 2.9               | 0.8       |
| 3,000 (3-overview)  | 3.1         | 3,315; 166; 53                    | 23.6 -> 21.5 (2.1; 0.2 in the launch above) | 2.6               | -1.0      |

The saving is the same 2 to 3 ms at every distance (the shadow draws are the same 87 fewer wherever the camera is; the frame rises with distance because more of the city is drawn), and the pixels it changes fall by an order of magnitude only between 1,800 m (2,282 over 16) and 2,400 m (295, the largest patch 44 px: dashes of rooftop shadow along the building rows, seen in the diff). A shadow of a 3 m rooftop unit is under a pixel only above 2,900 m; a tree's (5 m) above 4,800 m. So **a distance gate buys nothing in the range a player zooms**: the cut that is invisible is invisible only at the very top of the zoom. The gated variant itself (members off above a distance, on below) is the overview and oblique read with the members off and the street views read with them on, which are the rows above; no src or probe switch was needed.

### Reading

- Verdict: **a player would see it** in the default oblique, the close views and the street at any low sun: rooftop-unit and awning shadows on roofs and pavement, the pointed shadow tips of house roofs, the faint ground blob beside each tree (11,343 to 23,794 differing pixels in the oblique, 4,098 to 5,761 over 16 of 255, for 2.3 to 2.6 ms integrated and 0.8 discrete). It loses nothing only at the top of the zoom: at 2,400 m and the 3,000 m overview under 300 pixels move by more than 16, for about 2 to 3 ms integrated and 0.3 discrete.
- Within the set: kit parts are the visible one in the close mid-rise (39,045 px) and the oblique; house parts are visible beside every house (1,843 to 2,002 over 16 in the oblique, 1,202 to 1,266 in the civic close); trees are faint ground blobs (360 to 493 over 16 in the oblique); props, road furniture and parked cars change under 40 pixels at any hour and are the free part of the cut (the saving of each alone is inside the noise, Slice 5).
- The probe's noon sun made every view look shadowless; read a shadow cost at a phase of 0.3 or 0.7.

### The three kept off, timed before the change (case `cast-off-props+roadfurniture+parked:cells+houses:cells`, 122 meshes; phase 0.3, 3 runs, base n=9, case n=6; shadow draws 217 to 193 oblique, 217 to 194 overview)

| Card       | View       | Base frame / render / GPU | Case frame / render / GPU | Freed frame / render / GPU |
| ---------- | ---------- | ------------------------- | ------------------------- | -------------------------- |
| integrated | 2-oblique  | 17.6 / 16.7 / 6.9         | 17.1 / 16.3 / 6.9         | 0.5 / 0.4 / 0.0            |
| integrated | 3-overview | 26.2 / 25.4 / 15.4        | 26.1 / 24.6 / 16.1        | 0.1 / 0.8 / -0.7           |
| discrete   | 2-oblique  | 10.1 / 9.5 / 3.1          | 9.3 / 8.7 / 3.1           | 0.8 / 0.8 / 0.0            |
| discrete   | 3-overview | 13.6 / 13.0 / 5.3         | 12.6 / 12.0 / 5.4         | 1.0 / 1.0 / -0.1           |

The keep rule holds: the integrated frame falls, the discrete frame does not rise. The machine was loaded (integrated base 26 ms against 23.8 in the table above), the integrated overview GPU 15.4 to 16.1 is inside its spread (sd 0.6 and 1.2), and the saving is page work. Built in `src/render` (props `InstancedSlotPool` castsShadow flag, `kitCellPool`, `KeptInstances`). Re-run the timing line below with `--cases base,cast-off-props+roadfurniture+parked:cells+houses:cells,base,cast-off-props+roadfurniture+parked:cells+houses:cells,base` once per card.

Re-run: pixels `node tools/probes/frame-budget.mjs <url> --webgpu --buildings 13700 --ablate --no-timing --close-pixels --views 1-street,6-close-civic,7-close-midrise,2-oblique,3-overview --cases cast-off-small,cast-off-props,cast-off-roadfurniture,cast-off-cars,cast-off-houseparts,cast-off-kitparts,cast-off-trees --case-pixels <dir> --phase <0.3|0.5|0.7> --tag <t> --out <dir>` (one launch and one `--case-pixels` directory per phase); timing `node tools/probes/frame-budget.mjs <url> --webgpu --buildings 13700 --ablate --exact --views 3-overview,2-oblique --cases base,cast-off-small,base,cast-off-small,base --runs 3 --phase 0.3 --tag <t> --out <dir>` with `SHOTS_DISCRETE_GPU=1` for the discrete card; sweep `--sweep 600,900,1300,1800,2400 --views 2-oblique,8-sweep-600,8-sweep-900,8-sweep-1300,8-sweep-1800,8-sweep-2400,3-overview --cases base,cast-off-small,base --runs 4 --case-pixels <dir> --phase 0.3`.

## Files

`ablate-<tag>.json` and `.md` (all cases, per view, with spreads), `census-<tag>.json` (triangles by group and mesh, all views), `profile-<tag>.json` (main-thread profile), `result-<tag>.json` and `.md` (the probe's standard report for the run, including the empty-map baseline and the first city read). Tags: `integrated`, `discrete`, `noaa-integrated`, `noaa-discrete`, `scale-500`, `scale-1500`, `scale-6000`. Re-run: `node tools/probes/frame-budget.mjs http://localhost:5173 --webgpu --buildings 3000 --out tools/probes/framecost --ablate --census --profile --tag <name>`.

Sim runs (`sim-*`): `sim-town-integrated.json` and `sim-town-discrete.json` (every window with its split, worker log summary, GPU asks, long frames, the profile, Dawn traces and the count-against-pipeline check; `.md` has the speed table), `sim-town-integrated-trace.json` and `sim-town-discrete-trace.json` (the traced windows used for the long-frame causes), `sim-size-1396-integrated.json` and `sim-size-5023-integrated.json` (settle, house, utilities, hold, windows, a traced window; `.md` the speed table), `sim-size-1396-integrated-gc.json` (the held 1,396 city traced paused and running, and profiled). Re-run: `node tools/probes/sim-cost.mjs http://localhost:5271 --tag sim-town-integrated --settle` (set `SHOTS_DISCRETE_GPU=1` for the discrete card; `--only-trace` for the traced windows alone) and `node tools/probes/frame-budget.mjs http://localhost:5271 --webgpu --buildings 13700 --sim --tag sim-size-5023-integrated --out tools/probes/framecost` (`--sim-profile` adds the paused trace and the profiles).

Placement runs (`place-*`): `place-1396-base.json` and `place-5023-base.json` (before the fixes) and `place-1396-after.json` and `place-5023-after.json` (after): per action and rep, the frame statistics, every frame over 33 ms with its stretches, the snapshots and the long-animation-frame entries; `place-5023-prof-first-fix.json` and `place-5023-prof4.json` (CPU profiles per action: functions by total and self time, and the call tree under `onSnapshot` and `flushDeferred`; the first after the tree sweep fix, the second after the kept sections and the disc index); `place-5023-afterload.json` (the 120 s after a load). Re-run: `node tools/probes/frame-budget.mjs http://localhost:5271 --webgpu --buildings 13700 --place --tag place-5023-after --out tools/probes/framecost` (`--buildings 3000` for the 1,396 city; `--place-profile`, `--place-shots dir`; `--after-load` for the load run).
