# What a change costs the page

- **Status:** Agreed

**Owns:** what the page may do when the world changes: a snapshot arriving, one thing placed, the sim running. What a still frame submits is [frame-cost.md](frame-cost.md).

**Rules:**

- A renderer keeps its meshes while what they are drawn from is unchanged `[R-render-058]`.
- The work for one change is sized by the change, never by the city: walk the tiles, the chunk or the map cell it touches `[R-render-059]`.
- A value kept for each tile is dropped within its stated reach of a change; a layer that is hidden is marked stale and laid when it shows `[R-render-059]`.
- Hold every frame under 33 ms after one placement in a city of 5,000 buildings on the integrated card. Not yet met.
- A frame time for play is read with the sim running `[R-process-013]`.

**Numbers:**

| Constant              | Value        | Unit  | Source                                                  |
| --------------------- | ------------ | ----- | ------------------------------------------------------- |
| Frame after a change  | 33           | ms    | two frames of the 16.7 ms target; the game's own figure |
| `SECTION_REACH_TILES` | 13 at least  | tiles | `src/shared/approachzone.ts`: the longest zone plus one |
| One render pipeline   | about 14.5   | ms    | measured, the GPU process's compile                     |
| One road chunk laid   | 35 to 45     | ms    | measured at 5,023 buildings; the largest cost left      |

**Code:** `src/app/clientgrid.ts` `drawnProfileAt`, `dropDrawnAround` — a tile's drawn cross-section, kept; `src/render/roadsidespace.ts` `keepClearOf` — held-clear discs by tile; `src/main.ts` `rebuildZoneGrid`, `refreshYards`, `keepTreesOffOccupied`; `src/render/transit.ts` `pictureKey`; `tools/probes/sim-cost.mjs`, `tools/probes/frame-budget.mjs --place` — the probes.

**Tests:** `src/app/clientgrid.test.ts` — kept sections equal a fresh mirror after every kind of change; `src/render/roadside.test.ts` — the disc index equals the scan; `src/render/transit.test.ts`, `busstops.test.ts` — the same source keeps the same meshes.

**Open:** the 33 ms target is not met; the costs left are under "What is left" and logged in [the roadmap](../ROADMAP.md).

## With the sim running

A grown town of 983 people with bus lines, bus stops and a landfill, oblique view, 60 seconds at each speed. Mean frame ms, then frames over 100 ms in the minute, before and after the fix below.

| Speed  | Integrated frame | Integrated long frames | Discrete frame | Discrete long frames |
| ------ | ---------------- | ---------------------- | -------------- | -------------------- |
| Paused | 11.5 to 10.8     | 0                      | 8.7 to 8.4     | 0                    |
| 1      | 128.6 to 11.4    | 214 to 3               | 108.2 to 8.8   | 215 to 2             |
| 2      | 195.8 to 12.9    | 223 to 15              | 194.6 to 10.4  | 225 to 11            |
| 4      | 191.8 to 14.9    | 249 to 13              | 185.9 to 13.3  | 253 to 15            |

**The cause.** The transit, bus-stop and landfill renderers took their meshes down and laid them again on every snapshot, about three times a second. Three drops a disposed mesh's shader, builds it again with new ids in its source, and keys programs by source text. So each rebuilt mesh was a new program and a new render pipeline: 57 a second, the same 8 programs over and over. 120 ms of the 128.6 ms frame waited on them, on either card. It is older than the first frame-cost cut: the release before it made 54 a second.

**The fix.** Each of the three keeps its meshes while what they are drawn from is unchanged. Transit keys on its lines, stops, routes and vehicles; bus stops on where each stands; the landfill on its tiles and fill; all three on a stamp that moves when the ground or the roads under them change. Pipelines made fall to none at speed 1 and 0.1 a second at speeds 2 and 4, a new building's first draw. A bus no longer restarts its loop at each snapshot.

**The probe.** `tools/probes/sim-cost.mjs` runs the town at each speed and reports frames, long frames by cause, the split of the page's time and the pipelines made a second. The frame probe's own city can hold with the sim running, given power and water for each piece of street, but it has no people and so no traffic.

## One placement

A settled, paused city of 5,023 buildings on the integrated card. One house, one shop, a five-tile street, and the bulldozing of that house, each by command, three times. The worst frame of each try, in ms, before and after:

| Action   | Before              | After         | At 1,396 buildings, after |
| -------- | ------------------- | ------------- | ------------------------- |
| House    | 359, 1,250, 1,133   | 133, 183, 225 | 92, 133, 167              |
| Shop     | 1,025, 1,250, 1,184 | 217, 175, 167 | 175, 134, 100             |
| Street   | 2,617, 2,442, 2,109 | 575, 534, 517 | 392, 450, 517             |
| Bulldoze | 1,692, 2,558, 2,400 | 425, 459, 484 | 192, 283, 275             |

The tries differ widely, so the table gives each. What was sized by the city, and what it is sized by now:

| Work | Was | Before | After |
| ---- | --- | ------ | ----- |
| Trees swept off new roads and buildings | every road tile's cross-section worked out again | 300 to 334 | 10 to 15 |
| Yards | every house walking the road round its frontage | 174 to 200 | 2 to 4 |
| Lamps, signs and poles kept clear of drives | every drive disc scanned for every candidate | 635 to 874 | 75 to 97 |
| A street's tiles and stops | every tile's cross-section again | 280 to 344 | under 89 |
| Drives after a road change | every building's drive laid again, three times | 1,030 to 1,116 | 290 to 370 |
| The zonable grid | laid again over the whole map while hidden | 64 | 0 while hidden |

**How.** A tile's drawn cross-section is worked out once and kept. A change drops the kept ones within `SECTION_REACH_TILES` plus one of the changed tile or junction, the furthest a tile's section is read from; a change of more than 64 tiles, or of the profile table, a roundabout or a cul-de-sac, drops them all. Held-clear discs are found by tile. The tree sweep reads the road tiles the page already keeps.

**Tried and taken out.** Cutting a height patch down to the tiles that moved: a tree beside a flattened tile stayed at its old height, and the work measured no shorter.

## After a load

The 5,023-building city saved, loaded, and run at speed 1 for two minutes: mean frame 27.6 ms, 28 frames over 100 ms. One first frame of 5.2 seconds, 4.5 of them outside the page's own code; a player meets it once for each load. The frames of 6.5 seconds seen in the city built by the probe did not come back.

## What is left

- **A road chunk.** Laying one again takes 35 to 45 ms, over the target by itself, and a drive cut lays every chunk along its block. A house or shop still costs 55 to 121 ms of height patches and three or four such frames. First the lay itself is profiled and cut with its output unchanged, byte for byte; only if that falls short is the chunk made smaller, laid in part, or laid off the main thread, each of which costs draws or a redesign.
- **A street.** 517 to 575 ms: its chunks 130 to 170, height patches 93 to 108, lamps 89 to 93, the buildings beside it 47 to 99, and four new pipelines.
- **Drives after a road change.** 367 ms: a road change marks every building's drive stale. The reach is now stated, from what a drive's plan reads: a road change makes stale the drives of the buildings beside any block face, end to end, that has a tile within `DRIVE_READ_REACH_TILES` of a changed tile or a junction whose control moved. That is `SECTION_REACH_TILES` plus 3, 16 tiles: a plan reads each frontage tile's drawn section, and a face's kerb credit reads the junction arms up to three tiles past its ends. A change of the profile table, a road off the grid, a roundabout, a cul-de-sac, or more than 64 tiles marks them all; a framed building and a tram depot are always laid again. The result equals laying them all, and a test holds it to that.
- **Zoned ground.** The probe's city has no zones painted, so the yard rows of a painted city are not in these figures.
- **With the sim running,** 2 to 15 frames a minute still pass 100 ms; buffer uploads take 108 ms of every second at speed 1, the collector 18 ms.
- **A city of 5,000 with people.** The town of 983 is the only one measured with traffic.

## Decided

- The 33 ms figure is the game's own: two frames at the target rate, the most a click may cost without being felt as a hitch.
- Kept values are dropped by reach, not by a full reset on every road change: the reset was the cost.
- A hidden layer is marked stale rather than kept current: nobody sees it, and it is laid when shown.
