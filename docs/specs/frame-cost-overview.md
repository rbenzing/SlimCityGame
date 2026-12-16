# Frame cost: where the overview goes

- **Status:** Agreed

**Owns:** what the overview view costs on each card, family by family, and which cuts were measured, kept or dropped; the target and the rules are in [frame-cost.md](frame-cost.md).

**Rules:**

- Read a family's cost with the base and the hidden case alternating in one page (`--exact`); a launch moves more than a read inside it `[R-process-012]`.
- Never switch the sun's shadow in a probe: it demotes the post pass for the rest of the page.
- Keep a cut only if the integrated frame falls and the discrete frame does not rise, both measured.
- A cut the player can see is the user's choice; a pixel count names the views and the sun's hour it was read at.

**Numbers:**

| Constant | Value | Unit | Source |
| -------- | ----- | ---- | ------ |
| Overview, integrated, settled | 20.7 to 29.0 | ms | five quiet launches, 5,023 standing |
| Overview draws | 1,004 | draws | 822 main pass, 165 shadow pass |
| Overview triangles | 12.4 M | | the census |
| `CHUNK_TILES` | 16 | tiles | lots, roads and terrain chunks, `src/shared/constants.ts` |

**Code:** `tools/probes/frame-budget.mjs` `--ablate --exact --profile --cell` — the reads; `tools/probes/framecost/README.md` — every table and the command that re-runs it.

**Tests:** none of its own; the probe's switches are pinned by `src/render/framecostprobe.test.ts`.

**Open:** the overview is above the target on the integrated card; what is left is logged in [the roadmap](../ROADMAP.md).

## Where the overview goes

5,023 standing, settled, sim paused, integrated card, after house pools by shape. The overview is 32.1 ms a frame, 31.0 of it the page's render call and 23.1 GPU, at 1,004 draws: bound by the page, not the card. Tables and re-run: `tools/probes/framecost/README.md` "Slice 3".

| Hidden | Frame freed | GPU freed | Draws |
| ------ | ----------- | --------- | ----- |
| Lot surfaces | 7.6 ms | 7.5 ms | 107 |
| Roads | 5.8 | 5.8 | 107 |
| Building bodies, kit and house parts | 5.2 | 2.8 | 308 |
| The vehicles group (read again: 0.0 to 0.7) | 4.3 | 0 | 4 |
| Water | 4.0 | −2.3 | 2 |
| Cars on lots and drives | 3.2 | 3.5 | 65 |

- **Draws do not price the frame.** 185 body draws free 0.5 ms, where 107 lot-surface draws free 7.6.
- **The vehicles group's 4.3 ms does not reproduce.** Read with the base and the hidden case alternating (`--exact`), hiding it frees −0.2 to 0.7 ms, inside the spread, and no member alone moves the frame; the page's script outside the render call is 0.6 ms whatever is hidden. The first read shared a page with cases that demote the post pass (README "Slice 3b").
- **The render call.** Shadow pass 5.4 ms, `setPipeline` 4.9 ms (under 1% up close), projecting objects 2.7, `updateMatrixWorld` 1.9, `writeBuffer` 1.7, sorting under 1%.
- **What would show:** the post pass off frees 6.1 ms of the page and costs 1.8 ms of GPU, and water and night bloom lose their look; antialiasing off frees 4.0 ms.

## Page work that loses nothing

Measured on both cards, 3 runs; frame ms before and after (README "Slice 3a").

| Step | Integrated overview | Integrated oblique | Discrete overview | Discrete oblique | Kept |
| ---- | ------------------- | ------------------ | ----------------- | ---------------- | ---- |
| Vehicle meshes off the uniform path `[R-render-061]` | 32.0 to 31.8 | 16.7 to 16.5 | 15.0 to 14.3 | 9.8 to 9.3 | yes |
| Static meshes skip their world-matrix update | 31.8 to 31.5 | 16.5 to 16.6 | 14.3 to 15.1 | 9.3 to 9.5 | no |

- **Vehicle meshes.** The 3 traffic and 6 service-vehicle meshes held exactly 1,024 slots, so three rewrote them on every draw of every pass with the sim paused: 1.21 MB a frame, now 0.07.
- **Static meshes.** `updateMatrixWorld` did not fall (three still walks every object) and the discrete card rose.
- **Pipeline switches.** 295 `setPipeline` calls over 123 pipelines in the main pass, 107 over 79 in the shadow pass, under 0.3 ms in all since the vehicle meshes left the uniform path: a sort has nothing to win.

## Lot surfaces and roads

Their cost was their triangles `[R-render-063]`: every lot and road surface was cut in 2 m cells (`CONFORM_MAX_CELL_M`) on ground that is two planes a tile. Laid one piece a terrain tile where the ground is flat, lots fall from 4.38 to 1.34 million triangles and roads from 3.28 to 0.58. A depth bias of 3 units, no slope term (`GROUND_DEPTH_BIAS`, `src/render/nightlook.ts`), ended the lawn stripes of the overview, where a pad 0.08 m over the terrain tied with it; a slope term buried the houses.

| View | Integrated frame | Integrated GPU | Discrete frame | Discrete GPU |
| ---- | ---------------- | -------------- | -------------- | ------------ |
| Overview | 32.3 to 22.3 | 23.8 to 12.4 | 17.4 to 17.4 | 8.3 to 5.6 |
| Oblique | 16.9 to 15.1 | 8.0 to 6.3 | 11.2 to 12.0 | 4.0 to 3.6 |

The discrete card is bound by the page and moves within its spread of about 1 ms. Against the bias alone the close frames differ by 36 to 415 edge pixels and the overview by 1.2%, none of it visible. Drawing that ground from shared vertices stores 45% fewer lot and 33% fewer road vertices, 65 MB less, but draws as many, and the integrated frame did not fall: not kept (README "Slice 3d").

## On a quiet machine

README "Slices 4 and 5". The overview is bound by the page: about 1,000 draws, no hot function, 5.6 ms of it the shadow pass. Launches differ more than the reads inside one, so only cases read alternating with the base count.

| Hidden, integrated | Overview freed | Oblique freed |
| ------------------ | -------------- | ------------- |
| Buildings group | 9.6 ms | 9.0 ms |
| House parts (24 draws, 2 M triangles in each pass) | 6.9 | 4.3 |
| Water (page work: its GPU rises 3.7) | 4.2 | 4.2 |
| Lots | 3.6 | 0.8 |
| Parked cars | 1.9 | 0.5 |
| Terrain | 1.6 | 0.4 |
| Roads | 1.6 | 0.6 |
| Trees | 1.2 | 1.5 |

- **Small things out of the shadow pass:** read at every hour under [Small casters](#small-casters).
- **Trees and cars in larger cells are slower** (`--cell` 4 and 8 against the shipped 2): fewer draws, up to 21.2 M triangles for 12.4 M, GPU up on both cards. Cars and trees in one pool a kind was slower too (834 draws, 21.3 M triangles). Dropped.
- **Lots and roads share terrain's 16-tile chunk;** the probe cannot vary it without a source change.

## Small casters

A set stops casting into the sun's map (`castShadow` off, the sun untouched). Pixels differing by over 16 in the worst of the street, close, oblique and overview views, at morning and evening (phase 0.3 and 0.7, the sun 18° up); README "Slice 6". At noon the six together change 804 in the oblique and 1,999 in the close mid-rise, which is why noon alone read as lossless.

| Stops casting | Worst view | Morning | Evening | Kept off |
| ------------- | ---------- | ------- | ------- | -------- |
| Building kit parts | close mid-rise | 39,045 | 33,144 | no |
| House parts | oblique | 3,947 | 3,887 | no |
| Trees | oblique | 1,329 | 1,084 | no |
| Roof props | any | 39 or fewer | 39 or fewer | yes, but stacks and silos |
| Parked cars | any | 17 or fewer | 17 or fewer | yes |
| Road furniture | any | 0 | 0 | yes |

- **All six off** free 2.3 to 2.6 ms of the integrated oblique and 0.8 discrete at a low sun, page work (87 fewer shadow draws), not GPU. Rooftop plant and awning shadows go, a house's pointed roof shadow turns square, a tree's ground blob goes: the player's choice was to keep them `[R-render-065]`.
- **A camera-height gate wins nothing:** the saving is a flat 2 to 3 ms at every distance, and the pixels fall tenfold only above 2,400 m, the zoom limit.
- **The three kept off, built:** roof props, parked cars and road furniture out of the pass (24 fewer shadow draws), phase 0.3, 3 runs: frame freed 0.5 integrated oblique, 0.1 overview, 0.8 discrete oblique, 1.0 overview; render call 0.4, 0.8, 0.8, 1.0; GPU 0.0, -0.7, 0.0, -0.1 (inside the spread). Read with signal masts and tram poles off too, which now cast, so the shipped saving is at most this. README "Slice 6".
- **Tall things keep casting:** stacks and silos stand up to tens of metres, a tram pole 10.7 m, a signal's mast several; no view read held a heavy works or a tramway.
