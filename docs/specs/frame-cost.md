# Frame cost

- **Status:** Agreed

**Owns:** the frame-time target on the card the browser picks, what a frame may submit, and how a render cost is measured.

**Rules:**

- Hold 16.7 ms a frame, settled, with 5,000 buildings standing, on the integrated card, in the five probe views. Not yet met.
- Submit only what the view or the shadow square can show: a layer that spans the map is split by map cell `[R-render-057]`.
- An instanced pool draws its live instances; it never draws a full count with the unused slots hidden `[R-render-056]`.
- A frame-time figure names the buildings standing, the card and that the read was settled `[R-process-012]`.
- Rank a cost by frame ms above the display's cap and by GPU ms below it `[R-process-012]`.
- A renderer keeps its meshes while what they are drawn from is unchanged `[R-render-058]`.
- A frame time for play is read with the sim running `[R-process-013]`.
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

**Code:** `tools/probes/frame-budget.mjs` `--ablate --census --profile` — the cost mode; `src/render/framecostprobe.ts` — dev-only switches and the mesh census; `src/render/vehicles.ts` `VehicleRenderer`, `VehicleKitPool` — the pools the first cut changes; `tools/probes/sim-cost.mjs` — the frame with the sim running; `src/render/transit.ts` `pictureKey` — what a kept picture is keyed on.

**Tests:** `src/render/framecostprobe.test.ts` — the census counts triangles, live instances and instances in view; a switch hides its group only. `src/render/transit.test.ts` — the same lines keep the same meshes.

**Open:** slice 1 and the snapshot fix are built and the target is not yet met; slices 2 and 3 and the items under "Not known yet" are logged in [the roadmap](../ROADMAP.md).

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

## What was measured wrong before

The figure of 29 to 47 ms for "a city of 3,000 buildings" was wrong twice. The probe's `--buildings` is a target: 3,000 stood 1,396, since the placement rules refuse more than half. And the frames were read within 30 seconds of the build, while the page's render call was still settling. Settled, the 1,396-building city holds 60 frames a second on the integrated card. Standing counts by target: 500 stood 198; 1,500 stood 681; 6,000 stood 2,812; 13,700 stood 5,023.

## With the sim running

A grown town of 983 people with bus lines, bus stops and a landfill, oblique view, 60 seconds at each speed. Mean frame ms, then frames over 100 ms in the minute, before and after the fix below.

| Speed  | Integrated frame | Integrated long frames | Discrete frame | Discrete long frames |
| ------ | ---------------- | ---------------------- | -------------- | -------------------- |
| Paused | 11.5 to 10.8     | 0                      | 8.7 to 8.4     | 0                    |
| 1      | 128.6 to 11.4    | 214 to 3               | 108.2 to 8.8   | 215 to 2             |
| 2      | 195.8 to 12.9    | 223 to 15              | 194.6 to 10.4  | 225 to 11            |
| 4      | 191.8 to 14.9    | 249 to 13              | 185.9 to 13.3  | 253 to 15            |

**The cause.** The transit, bus-stop and landfill renderers took their meshes down and laid them again on every snapshot, about three times a second. Three drops a disposed mesh's shader, builds it again with new ids in its source, and keys programs by source text. So each rebuilt mesh was a new program and a new render pipeline: 57 a second, about 14.5 ms each in the GPU process, the same 8 programs over and over. 120 ms of the 128.6 ms frame waited on them, on either card. It is older than slice 1: the release before it made 54 a second.

**The fix.** Each of the three keeps its meshes while what they are drawn from is unchanged `[R-render-058]`. Transit keys on its lines, stops, routes and vehicles; bus stops on where each stands; the landfill on its tiles and fill; all three on a stamp that moves when the ground or the roads under them change. Pipelines made fall to none at speed 1 and 0.1 a second at speeds 2 and 4, a new building's first draw. A bus no longer restarts its loop at each snapshot.

**The probe.** `tools/probes/sim-cost.mjs` runs the town at each speed and reports frames, long frames by cause, the split of the page's time and the pipelines made a second `[R-process-013]`. The probe's own city can now hold with the sim running, given power and water for each piece of street, but it has no people and so no traffic.

## Not known yet

- What makes the long frames that remain, 2 to 15 a minute and up to 200 ms: the sweep that clears trees and lamps beside new roads and buildings, and the snapshot that carries a new building.
- Placing one house in a settled city of 5,023 costs two frames of 359 and 325 ms: height patches, yards, then the tree sweep. At 1,396 they are 142 and 117 ms. This is the next cost to cut.
- The first minutes of a large city's sim carry road and junction work with frames of up to 6.5 s at 5,023 buildings, and a fresh city's first frame after the build takes 3.6 s.
- A city with people at 5,000 buildings. The town of 983 is the only one measured with traffic.
- Buffer uploads take 108 ms of every second at speed 1; the collector 18 ms; React 8.5 ms.
- Why the probe stands 37% to 47% of what it is asked for. It should take the count to stand.

## Decided

- The target city is 5,000 buildings standing, not 3,000: the user's goal, and the size the first measurement claimed but never built.
- The target card is the integrated one, since a browser picks it; the discrete card must not get slower.
- Cuts that lose nothing come first, over turning off shadows, bloom or antialiasing: the measured waste is larger than any of the three.
- A cell is 640 m, not 320 m: the smaller cell's extra draws made the discrete card slower than it was, and cost 115 MB against 65 MB.
- Layers are split by map cell rather than culled per instance on the page: 250,000 tests a frame would move the cost to the page, which already limits the discrete card.
