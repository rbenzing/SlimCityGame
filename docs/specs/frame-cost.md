# Frame cost

- **Status:** Agreed

**Owns:** the frame-time target on the card the browser picks, what a frame may submit, and how a render cost is measured.

**Rules:**

- Hold 16.7 ms a frame, settled, with 5,000 buildings standing, on the integrated card, in the five probe views. Not yet met.
- Submit only what the view or the shadow square can show: a layer that spans the map is split by map cell `[R-render-057]`.
- An instanced pool draws its live instances; it never draws a full count with the unused slots hidden `[R-render-056]`.
- Instances that share a shape and a material share one pool `[R-render-060]`, and a mesh that stays in the scene holds more than 1,024 slots `[R-render-061]`.
- A frame-time figure names the buildings standing, the card and that the read was settled `[R-process-012]`.
- Rank a cost by frame ms above the display's cap and by GPU ms below it `[R-process-012]`.
- A cut merges with its gain measured by the probe on both cards; a cut the player can see is the user's choice.

**Numbers:**

| Constant               | Value  | Unit      | Source                                             |
| ---------------------- | ------ | --------- | -------------------------------------------------- |
| Frame target           | 16.7   | ms        | 60 frames a second                                 |
| City the target holds  | 5,000  | buildings | the user's goal; standing, not the probe's target  |
| `SHADOW_SPAN_METERS`   | 360    | m         | `src/render/scene.ts`; a 720 m square, 2% of a map |
| `MAX_VEHICLES`         | 1,024  | slots     | `src/shared/types.ts`; drawn in full for each kind |
| `INSTANCE_CELL_CHUNKS` | 2      | chunks    | a cell of 32 tiles, 640 m; lowest frame of 1, 2, 4 |
| `CELL_MESH_FLOOR`      | 1,025  | slots     | three's attribute path: one pipeline for a kind    |
| A draw on the page     | 11 to 19 | µs      | measured: building draws hidden, both cards        |

**Code:** `tools/probes/frame-budget.mjs` `--ablate --census --profile` — the cost mode; `src/render/framecostprobe.ts` — dev-only switches and the mesh census; `src/render/vehicles.ts` `VehicleRenderer`, `VehicleKitPool` — the pools the first cut changes.

**Tests:** `src/render/framecostprobe.test.ts` — the census counts triangles, live instances and instances in view; a switch hides its group only.

**Open:** slice 1 and two cuts of slice 2 are built and the target is not yet met; the two cuts left for building draws, slice 3 and the items under "Not known yet" are logged in [the roadmap](../ROADMAP.md). What a change costs the page is [change-cost.md](change-cost.md).

## What a city of 5,000 costs today

Settled, sim paused, 5,023 buildings standing, 1280 by 800. Frame ms is the mean; the findings and every other table are in `tools/probes/framecost/README.md`.

| View     | Integrated frame | Frames a second | Integrated GPU | Discrete frame | Discrete GPU |
| -------- | ---------------- | --------------- | -------------- | -------------- | ------------ |
| Street   | 23.2 ms          | 43              | 19.6 ms        | 11.6 ms        | 7.1 ms       |
| Oblique  | 21.9 ms          | 46              | 20.2 ms        | 11.8 ms        | 7.3 ms       |
| Overview | 34.9 ms          | 29              | 33.2 ms        | 15.7 ms        | 10.7 ms      |
| Night    | 22.1 ms          | 45              | 20.4 ms        | 11.7 ms        | 7.1 ms       |
| Water    | 20.1 ms          | 50              | 19.2 ms        | 12.0 ms        | 7.5 ms       |

The discrete card holds the target today, with 1 ms to spare in the overview. The integrated card, the one a browser picks on a laptop, misses it in every view.

## Where it goes

The scene submits 20.3 million triangles in one pass. In the street view 1.3 million of them are on screen; in the overview, 6.6 million. The shadow pass submits about 11.7 million more for a square covering 2% of the map.

Three tests each mesh once against the view. A mesh that spans the map always passes, so every instance in it is drawn. Terrain, roads and lot grounds are already cut into chunks; the layers below are not.

| Layer                        | Instances | Triangles a pass | On screen, street | On screen, overview |
| ---------------------------- | --------- | ---------------- | ----------------- | ------------------- |
| Parked cars, 2 meshes        | 20,336    | 4.07 M           | 481 with the next | 6,071               |
| Traffic and service pools    | 9,723     | 1.92 M           | (counted above)   | 8                   |
| Trees, 4 meshes              | 42,889    | 2.78 M           | 1,366             | 7,077               |
| Building parts, 684 meshes   | 202,711   | 2.96 M           | 15,535            | 62,971              |

The traffic pools hold 1,024 slots for each kind of car and draw them all, parked off the map when unused; twelve of them are never tested against the view.

What moving one cost does to the integrated card's frame at 5,023 standing:

| Switched off                  | Street, from 23.2 ms | Overview, from 34.9 ms |
| ----------------------------- | -------------------- | ---------------------- |
| Parked cars and traffic slots | 17.5 (the cap)       | 25.3                   |
| Shadow pass                   | 20.7 (noisy)         | 21.4                   |
| Buildings                     | 17.8                 | 28.7                   |
| Lot grounds                   | 20.0                 | 27.4                   |
| Roads                         | 21.0                 | 28.8                   |
| Trees                         | 17.8                 | 32.8                   |
| Bloom                         | 21.9, inside spread  | 34.4, inside spread    |
| Antialiasing                  | 25.1, no gain        | 37.0, no gain          |

Resolution is not the cost: a canvas at half or double size reads the same GPU time. Antialiasing off lowers GPU time by 3.7 to 6.3 ms, yet the frame does not fall, because the page's own render call then holds it.

## The cuts, in order

Each slice re-runs the probe at 5,023 standing on both cards and reports its gain. The bounds below are what the switches measured, so they are ceilings.

| Slice | Cut | Ceiling on the integrated card | What the player loses |
| ----- | --- | ------------------------------ | --------------------- |
| 1 | Traffic pools draw their live cars only | part of the 5.7 ms street, 9.6 ms overview gain of "parked cars and traffic slots" | nothing |
| 1 | Parked cars and trees split by map cell, so cells outside the view and the shadow square are skipped | the rest of that gain, plus up to 5.4 ms street and 2.1 ms overview for trees | nothing |
| 1 | The shadow pass then draws its square, not the map | up to 13.5 ms in the overview | nothing |
| 2 | Building parts split by map cell, or merged into fewer draws | up to 5.4 ms street, 6.2 ms overview | nothing |
| 3 | Far detail: a simpler parked car and lot ground past a set distance | not measured; 3.3 M triangles of cars and lots stay on screen in the overview | detail too small to see at that distance, to be shown in frames first |
| 3 | Antialiasing by a post pass in place of the built-in kind | 3.7 to 6.3 ms of GPU time, none of the frame today | thin lines (wires, paint, poles) shimmer more in motion |

Slice 1 is built; its measured gain is under "After slice 1". The ceilings overlap, so they do not add. Slices 2 and 3 are there to close the rest, and slice 3 is put to the user with fresh numbers, since it is the first cut that can be seen.

Splitting a layer by cell adds draws, and each draw is a buffer write on the page. The cell size is therefore set by measurement. A slice that lowers GPU time but raises the frame is not merged.

## Slice 1: how it is built

**Traffic and service pools.** Each kind of vehicle keeps its mesh of `MAX_VEHICLES` slots. Every frame the live vehicles of a kind are packed to the front of its mesh, `count` is set to their number, and only that range is uploaded. Nothing picks a vehicle, so an instance's place in the mesh carries no meaning; its tint still comes from its sim slot. These meshes stay untested against the view: there are at most 1,024 live cars a map.

**Parked cars and trees.** A layer is one InstancedMesh for each kind in each occupied map cell. A cell is `INSTANCE_CELL_CHUNKS` chunks a side, on the grid the terrain, roads and lot grounds are already cut on. A caller names the tile when it takes a slot and keeps the handle it is given. A freed slot is hidden at its cell's centre, so the cell's bounds never reach the origin. A cell's bounds are recomputed when its instances change.

**The shadow pass.** No code of its own. The sun's camera covers `SHADOW_SPAN_METERS` each side of the view's target, and three tests the same meshes against it, so cells outside the square drop out. The renderer's triangle count with shadows on and off proves it.

**A cell's mesh.** It starts at `CELL_MESH_FLOOR` slots and doubles. Three reads a smaller mesh's matrices as a uniform array whose length is compiled into the program, so every capacity below the floor would cost a pipeline of its own.

## After slice 1

5,023 standing, settled, sim paused, frame ms as the mean, before and after. The machine was busier than for the first tables, so read each row against itself; the other tables are in `tools/probes/framecost/README.md`.

| View     | Integrated frame | Integrated GPU | Discrete frame | Discrete GPU |
| -------- | ---------------- | -------------- | -------------- | ------------ |
| Street   | 34.0 to 19.4     | 19.3 to 9.3    | 13.5 to 11.7   | 8.3 to 3.3   |
| Oblique  | 33.2 to 21.8     | 17.9 to 10.4   | 14.9 to 13.5   | 8.5 to 4.1   |
| Overview | 53.3 to 42.3     | 37.3 to 31.1   | 19.0 to 17.8   | 12.9 to 9.7  |
| Night    | 33.1 to 19.7     | 17.9 to 9.3    | 14.2 to 13.2   | 8.5 to 3.5   |
| Water    | 31.3 to 17.7     | 16.8 to 8.2    | 14.4 to 10.3   | 8.9 to 4.0   |

- **The cell size.** Cells of 320 m cut the most triangles and add the most draws: 1,427 in the overview against 1,029. The discrete card then runs slower than before, 27.7 ms against 19.0. Cells of 640 m are faster than before in every view on both cards; cells of 1,280 m are no better.
- **Triangles.** A street-level frame submits 8.2 million, down from 24.3 million. Its shadow pass submits 3.5 million, down from 11.5 million, which is the proof that the pass now skips cells.
- **Memory.** Instance buffers take 65 MB, up from 48 MB; cells of 320 m would take 115 MB.
- **With traffic.** With all 1,024 vehicles standing on the roads, the integrated card's street frame falls from 31.9 to 19.6 ms and its overview from 47.7 to 39.2 ms.
- **The page now sets the frame up close.** On the integrated card the street view's GPU time is 9.3 ms and its frame 19.4 ms: the render call takes 18.7 ms of it. Slice 2, fewer draws, is therefore next.
- **The overview is still far over.** Most of the map is on screen there, so skipping cells gains little: 31.1 ms of GPU time remains.

## Where the draws go

Counted by renderer after slice 1: 5,023 standing, settled, sim paused, integrated card. A draw is a mesh that passed the view test (main pass) or the sun's (shadow pass). The other tables are in `tools/probes/framecost/README.md`.

| What draws | Meshes | Instances | What stands out |
| ---------- | ------ | --------- | --------------- |
| Building bodies | 117 | 5,365 | one box on 117 materials; 56 draws up close and 60 in the shadow pass |
| Kit parts | 95 | 27,896 | twelve shapes on two materials |
| House parts | 21 and more | 133,146 | span the map, never tested against the view |
| Lot furniture | 7 and more | 31,763 | the same |
| Trees | 300 | 63,476 | by map cell since slice 1 |
| Lot paint (first counted as parked cars) | 489 | 1,392 | one mesh a building |
| Lot grounds, roads, terrain | 742 | — | 68 draws up close, 327 in the overview |
| The whole frame | 1,852 | — | 483 draws up close, 1,181 in the overview |

- **A frame up close is 483 draws, and buildings are about 300 of them.** Hidden, they take 5.9 ms off the integrated card's street render call and 4.8 ms off the discrete card's: 11 to 19 µs a draw.
- **The cost is by draw, not by material.** Bodies on 117 materials and parts on 2 cost the same range a draw.
- **A third of the page's time is buffer writes:** 36% of the render call's sampled time is `writeBuffer`, from the uniforms every drawn object updates each pass.
- **Ninety-five part pools draw twelve shapes on two materials.** A pool was made for each part's name, most of them the same unit box.
- **Every body is the same box.** Its 117 materials are 16 graphs once the constants compiled into them (window grid, bands, tints) are taken out.
- **The first count named the wrong renderer.** It filed every pool that had grown under massing, 156,129 instances; they are house parts and lot furniture, and massing itself draws one mesh.

## Slice 2: how it is built

Each step is kept only if the probe shows the frame fall on both cards at 5,023 standing.

1. **Part pools by what they draw** `[R-render-060]`, kept. A pool is keyed by shape and material, never by the part's name: 95 pools become 14. They stay whole: a part layer is 0.28 million triangles, and cut by map cell the frame rose, 17.8 to 18.0 ms up close and 33.9 to 35.4 in the overview.
2. **Bodies off the uniform path** `[R-render-061]`, kept. Three reads a mesh of 1,024 slots or fewer as a uniform array and writes it on every draw of every pass: the bodies' 56 and 60 draws were 117 buffer writes and 1 MB a frame. A body mesh starts at `CELL_MESH_FLOOR`, and its id, active flag and bays are one attribute so it stays within eight vertex buffers `[R-render-055]`.
3. **House parts by map cell**, measured and not kept. The integrated card falls 3 ms and the discrete card rises: cells trade triangles for draws, and the discrete card is bound by draws.

| Cells for house parts | Integrated street | Integrated overview | Discrete street | Discrete overview | Draws up close |
| --------------------- | ----------------- | ------------------- | --------------- | ----------------- | -------------- |
| None (kept) | 17.4 ms | 33.2 ms | 6.9 ms | 12.3 ms | 389 |
| 640 m | 14.4 | 30.2 | 11.1 | 19.0 | 681 |
| 1,280 m | 15.4 | 32.6 | 8.0 | 14.9 | 499 |

4. **House pools by what they draw** `[R-render-060]`, kept. 21 house pools become 12: up close 389 draws to 371, overview 1,022 to 1,004. The 0.3 ms that 18 draws cost is inside the spread of a loaded machine; no view rose past it.
5. **House parts by map cell, again**, measured on the 12 pools and not kept: fewer pools did not save the cut on the discrete card.

| Cells for house parts, 12 pools | Draws up close | Integrated street / oblique / overview | Discrete street / oblique / overview |
| ------------------------------- | -------------- | -------------------------------------- | ------------------------------------ |
| None (kept) | 371 | 16.0 / 17.8 / 32.8 ms | 9.9 / 11.8 / 17.0 ms |
| 640 m | 544 | 14.5 / 15.4 / 30.8 | 12.1 / 13.3 / 23.1 |
| 1,280 m | 452 | 15.4 / 15.6 / 32.3 | 10.8 / 13.1 / 18.2 |

One cut is left for building draws: the 117 bodies fall into 16 graphs, and one mesh a graph is 56 draws to about 16 up close, about 0.6 ms. It is not taken: a graph reads about 35 constants (window grid, panes, bands, storefront, tints, flags; `createMaterial` in `src/render/buildings.ts`), 9 `vec4`s an instance, and a body already uses 7 of its 8 vertex buffers `[R-render-055]`. Only a storage buffer would hold them, which nothing here uses yet and the WebGL2 fallback cannot read.

BatchedMesh is ruled out: on WebGPU it issues one draw for each instance.

**A tie the pools exposed** `[R-render-062]`. The band round a tier's top had its top face in the roof's plane, and three settles equal depths by which mesh was made later. Ninety-five pools hid that in a mix of roofs; fourteen turned every banded roof to the band's grey. The band's top is sunk 0.02 m, which the depth buffer resolves out to about 380 m, and past that a set draw order gives the roof to the body. Far frames are now the same whichever mesh is made first, and banded roofs are the roof's colour at every distance, where some once showed the band's. House parts tied the same way across their pools, by mesh id, which moves when a pool grows. Each house pool now has a set order between the kit's body-material parts and the bodies (`houseRenderOrderOf`, `src/render/houses.ts`); the 7 frames are 0 px apart with the pools made in reverse or grown.

## After slice 2

5,023 standing, settled, sim paused, frame ms as the mean, before and after steps 1 and 2. Another user's work loaded the machine, so read each row against itself.

| View     | Integrated frame | Integrated GPU | Discrete frame | Discrete GPU | Draws        |
| -------- | ---------------- | -------------- | -------------- | ------------ | ------------ |
| Street   | 18.6 to 17.4     | 9.0 to 8.6     | 8.6 to 6.9     | 3.6 to 3.3   | 483 to 389   |
| Oblique  | 20.2 to 18.4     | 10.0 to 9.7    | 10.5 to 8.2    | 4.4 to 3.9   | 681 to 522   |
| Overview | 35.6 to 33.2     | 25.0 to 23.7   | 14.1 to 12.3   | 10.6 to 8.8  | 1,181 to 1,022 |
| Night    | 18.0 to 16.5     | 8.4 to 7.9     | 10.1 to 8.1    | 3.6 to 3.3   | 671 to 512   |
| Water    | 16.1 to 15.1     | 7.3 to 7.2     | 8.0 to 6.5     | 4.4 to 3.9   | 446 to 303   |

- **Buffer writes.** 174 calls and 2.23 MB a frame up close fall to 57 and 1.19 MB.
- **Memory.** Instance buffers take 62.5 MB, up from 54.7 MB: every body mesh holds 1,025 slots.
- **Two views of five now hold the target on the integrated card,** night and water; the street view is 0.7 ms over and the overview is twice it.

## Where the overview goes

5,023 standing, settled, sim paused, integrated card, after house pools by shape. The overview is 32.1 ms a frame, 31.0 of it the page's render call and 23.1 GPU, at 1,004 draws: bound by the page, not the card. Discrete-card ceilings are not measured yet. Tables and re-run: `tools/probes/framecost/README.md` "Slice 3".

| Hidden | Frame freed | GPU freed | Draws |
| ------ | ----------- | --------- | ----- |
| Lot surfaces | 7.6 ms | 7.5 ms | 107 |
| Roads | 5.8 | 5.8 | 107 |
| Building bodies, kit and house parts | 5.2 | 2.8 | 308 |
| The vehicles group (read again: 0.0 to 0.7) | 4.3 | 0 | 4 |
| Water | 4.0 | −2.3 | 2 |
| Cars on lots and drives | 3.2 | 3.5 | 65 |

- **Draws do not price the frame.** 185 body draws free 0.5 ms, where 107 lot-surface draws free 7.6.
- **The vehicles group's 4.3 ms does not reproduce.** Read with the base and the hidden case alternating (`--exact`), hiding it frees −0.2 to 0.7 ms, inside the spread, and no member alone moves the frame; the page's script outside the render call is 0.6 ms whatever is hidden. The first read shared a page with cases that demote the post pass. Pairs of cases are read alternating from now on (`tools/probes/framecost/README.md` "Slice 3b").
- **The render call.** Shadow pass 5.4 ms, `setPipeline` 4.9 ms (under 1% up close), projecting objects 2.7, `updateMatrixWorld` 1.9, `writeBuffer` 1.7, sorting under 1%.

Slice 3a, measured on both cards, 3 runs; frame ms before and after. Re-run and tables: `tools/probes/framecost/README.md` "Slice 3a".

| Step | Integrated overview | Integrated oblique | Discrete overview | Discrete oblique | Kept |
| ---- | ------------------- | ------------------ | ----------------- | ---------------- | ---- |
| Vehicle meshes off the uniform path `[R-render-061]` | 32.0 to 31.8 | 16.7 to 16.5 | 15.0 to 14.3 | 9.8 to 9.3 | yes |
| Static meshes skip their world-matrix update | 31.8 to 31.5 | 16.5 to 16.6 | 14.3 to 15.1 | 9.3 to 9.5 | no |

- **Vehicle meshes.** The 3 traffic and 6 service-vehicle meshes held exactly 1,024 slots, so three rewrote them on every draw of every pass with the sim paused: 1.21 MB a frame, now 0.07.
- **Static meshes.** `updateMatrixWorld` did not fall (three still walks every object) and the discrete card rose.
- **Pipeline switches.** 295 `setPipeline` calls over 123 pipelines in the overview's main pass, 107 over 79 in its shadow pass, under 0.3 ms in all since the vehicle meshes left the uniform path: a sort has nothing to win.

Slice 3c, lot surfaces and roads `[R-render-063]`. Their cost was their triangles: every lot and road surface was cut in 2 m cells (`CONFORM_MAX_CELL_M`) on ground that is two planes a tile. Laid one piece a terrain tile where the ground is flat, lots fall from 4.38 to 1.34 million triangles and roads from 3.28 to 0.58. A depth bias of 3 units, no slope term (`GROUND_DEPTH_BIAS`, `src/render/nightlook.ts`), first ended the lawn stripes of the overview, where a pad 0.08 m over the terrain tied with it; a slope term buried the houses.

| View | Integrated frame | Integrated GPU | Discrete frame | Discrete GPU |
| ---- | ---------------- | -------------- | -------------- | ------------ |
| Overview | 32.3 to 22.3 | 23.8 to 12.4 | 17.4 to 17.4 | 8.3 to 5.6 |
| Oblique | 16.9 to 15.1 | 8.0 to 6.3 | 11.2 to 12.0 | 4.0 to 3.6 |

The discrete card is bound by the page and moves within its spread of about 1 ms. Against the bias alone the close frames differ by 36 to 415 edge pixels and the overview by 1.2%, none of it visible.

Slice 4, measured only on a loaded machine: frames spread 2 ms or more, counts exact (the same README, "Slice 4").

- **Bound by the page:** integrated overview 21 to 24 ms, 13 of it GPU. No function is hot: three walks about 1,000 draws, 5.6 ms of it the shadow pass.- **Cars and trees in one pool a kind is slower:** 834 draws for 1,004 but 21.3 M triangles for 12.4 M; the oblique rises 15.8 to 22.7 ms.
- **Not measured:** fewer, larger static meshes; small casters out of the shadow pass.

Slice 3d, measured and not kept: drawing that ground from shared vertices stores 45% fewer lot and 33% fewer road vertices, 65 MB less, but draws as many, and the integrated frame did not fall (`tools/probes/framecost/README.md` "Slice 3d").
- **What would show:** the post pass off frees 6.1 ms of the page and costs 1.8 ms of GPU, and water and night bloom lose their look; antialiasing off frees 4.0 ms.

## What was measured wrong before

- **A shadow switch demotes the post pass.** Turning the sun's shadow off or on in the page makes the bloom pipeline throw, and the page draws straight to the canvas from then on, 6 ms cheaper on the page at 991 draws. A read taken after a shadow switch in the same page is not the game's frame, so the shadow ceilings in "The cuts, in order" are not to be trusted until read again. No control in the game switches shadows.
- **The 489 "parked car" meshes** are lot paint, one mesh a building. The cars are 111 pools by map cell, 20,600 instances.

The figure of 29 to 47 ms for "a city of 3,000 buildings" was wrong twice. The probe's `--buildings` is a target: 3,000 stood 1,396, since the placement rules refuse more than half. And the frames were read within 30 seconds of the build, while the page's render call was still settling. Settled, the 1,396-building city holds 60 frames a second on the integrated card. Standing counts by target: 500 stood 198; 1,500 stood 681; 6,000 stood 2,812; 13,700 stood 5,023.

## Not known yet

- A city with people at 5,000 buildings. Every table here is read paused; the frame with the sim running, and what one placement costs, are in [change-cost.md](change-cost.md).
- Why the probe stands 37% to 47% of what it is asked for. It should take the count to stand.

## Decided

- The target city is 5,000 buildings standing, not 3,000: the user's goal, and the size the first measurement claimed but never built.
- The target card is the integrated one, since a browser picks it; the discrete card must not get slower.
- Cuts that lose nothing come first, over turning off shadows, bloom or antialiasing: the measured waste is larger than any of the three.
- A cell is 640 m, not 320 m: the smaller cell's extra draws made the discrete card slower than it was, and cost 115 MB against 65 MB.
- Layers are split by map cell rather than culled per instance on the page: 250,000 tests a frame would move the cost to the page, which already limits the discrete card.
