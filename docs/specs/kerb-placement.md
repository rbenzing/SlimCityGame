# A placed building follows the street

- **Status:** Built

**Owns:** how a building the player places stands beside a road off the grid: the kerb frame under the cursor, where it fits, what the worker checks and what each refusal says. A zoned parcel's frame is [curved-parcels.md](curved-parcels.md); a placed building beside a grid street is [municipal-services.md](municipal-services.md).

**Rules:**

- Beside a road off the grid a placed building stands in a kerb frame: its front line on the right-of-way edge, turned to the road's heading at the middle of its frontage. `[R-world-070]`
- The ghost takes the nearest kerb within reach of the cursor, centres the frontage on the cursor and slides it along the kerb to clear a junction. A grid street it can front wins. `[R-world-070]`
- The worker checks the frame by the predicate the ghost asks, and refuses with the same sentence. It never trusts a frame it is sent. `[R-world-070]`
- The frame claims the tiles whose centres lie in its rectangle, and every reader of a framed building reads it as it reads a framed parcel. `[R-world-040]`
- The front line never lies inside the right of way and never more than 1 m from it: a bend sharper than that refuses the building, with its reason. `[R-world-070]`
- No building's rectangle overlaps another's, placed or grown, framed or on the grid. `[R-world-071]`
- A kind that needs track or a shore, and the four off-street kinds, are never framed.

**Numbers:**

| Constant | Value | Unit | Source |
| -------- | ----- | ---- | ------ |
| `MAX_FRONT_GAP_M` | 1 | m | dial: the gap the 8° run bend was set from ([curved-parcels.md](curved-parcels.md)); under the 1.3 m drive bound |
| `plopKerbReachM` | the building's depth plus 20 (`PLOP_KERB_REACH_BEYOND_DEPTH_M`) | m | dial: one tile, the distance a grid ghost slides to its street |
| Junction clearance | 6 plus the junction's half width | m | `DRIVE_CORNER_CLEARANCE_M`, [Minneapolis](../sources/curved-parcels.md) |
| Slide to claim a tile | 2 a step, up to 20 either way | m | `KERB_CUT_STEP_M`, the plat's cut step; one tile |
| Heading a sent frame may be off the road's | 3 | degrees | dial: one kerb sample's bend on the tightest kerb |
| Slack on a sent frame's kerb and clearances | 1 | m | `SAMPLE_STEP_M`, the kerb's sampling |
| One cursor move with 5,000 buildings standing | 0.86 | ms | measured, unit timing, one 400 m road: the kerb's sampling, not the buildings |
| Tightest kerb radius a 20 m front takes | 50 | m | geometry: `w² / 8R ≤ 1` |
| The same for a 40 m front | 200 | m | geometry |
| The same for a 60 m front | 450 | m | geometry |
| Roads a frame fronts | every class but a motorway, a ramp, rail and a tram guideway, at grade | — | `[R-world-049]` |

**Refusals** (`PLACEMENT_REFUSALS`, one table for the ghost and the worker):

| Code | Sentence | When |
| ---- | -------- | ---- |
| `needsStreet` | It needs a street beside it. | No grid street fronts it and no kerb is in reach |
| `kerbTooShort` | There is not enough kerb here between the junctions. | The frontage does not fit between the two clearances of one segment |
| `roadBends` | The road bends too sharply for it here. | The front line would leave the kerb by more than 1 m |
| `occupied` | Something already stands here. | A claimed tile or the rectangle meets a building or another road |
| `water`, `steep`, `offMap` | as on the grid | A claimed tile is wet, too steep or off the map |
| `blocked` | It cannot be placed there. | A kind that is never framed, or no position within the slide claims a tile |

A frame sent to the worker that fronts no kerb, or is turned off the road, is `needsStreet`.

**Code:**

- `src/world/kerbframe.ts` `kerbFrameAt`, `kerbFrameRefusal`: the frame under a point for an entry, and why a frame cannot stand; the one predicate the ghost and the worker ask.
- `src/world/plat.ts` `frameOnKerb`, `kerbChordM`, `polygonsOverlap`: the kerb frame and the rectangle test, shared with the plat.
- `src/shared/lotframe.ts` `frameCorners`, `claimedTiles`: the rectangle and the tiles it claims.
- `src/tools/tools.ts` `plopPose`, `gridPose`, `ToolPreview.frame`: tries the grid pose first, then the kerb frame; the command carries the frame and rotation 0.
- `src/render/ghosts.ts` `setPreview` (`opts.frame`): the ghost's ground is the turned rectangle and its box is turned to the frame.
- `src/sim/worker.entry.ts` `cmdPlaceBuilding`: a placed building with a frame is checked by `kerbFrameRefusal` in place of `touchesStreet` and `frontTouchesStreet`.
- `src/app/clientgrid.ts` `kerbFrameAt`, `canPlop`, `plopRefusal`, `rectanglesNear`: the mirror answers the same predicate for the ghost, its kerb source kept per road network and its rectangles in 100 m cells.
- `src/shared/placement.ts` `PLACEMENT_REFUSALS`: the sentences.
- `src/render/placedpose.ts` `placedPoseOf`, `placedYawIn`: the one pose every placed kit is drawn by: the frame's middle, turned so the kit's street side lies on the frame's street edge. A kit's turn is a real number of quarter turns.
- `src/render/utilitykits.ts`, `landmarks.ts`, `airportkit.ts`, `houselot.ts` `framedBodyPlacement`, `buildingkit.ts` `framedKitSite`, `parked.ts`, `pedestrians.ts`, `outline.ts`: the kits, plates, kerbside cars, walkers and the selection outline in the frame.
- `src/shared/lotframe.ts` `buildingCorners`; `src/sim/buildings.ts` `standingRectangles`, `rectanglesNear`: a standing building's own rectangle, kept until a building changes.
- `src/world/kerbframe.ts` `gridFootprintOverlapsFramed`; `src/world/plat.ts` `overlapsFramedBuilding`, `RectIndex`: a grid footprint or parcel against the turned buildings near it, found by cell.
- `src/sim/worker.entry.ts` `highestRoadBandHeight`: the plot is levelled to the road it fronts; the road's own tiles keep their height.
- `src/sim/depots.ts` `connectedDepots`, `src/sim/growth.ts` `flagUnservedUtilities`, `src/sim/buildings.ts` `restampShrunkPloppables`: a framed building is read by its claimed tiles and is never restamped.

**Tests:**

- `tests/interaction/angledlots.test.ts` — beside roads at 30° and 45°: a building of every civic family is accepted where the ghost shows it valid, faces the road, stands clear of the footway, and its drive joins the carriageway; the ghost never asks for a street with one a few metres away.
- `src/world/kerbframe.test.ts` — the frame at 10° to 75° on either side; the junction slide; each refusal by its code; a frame the tool would never send is refused by the worker.
- `tests/interaction/kerbplace.test.ts` — at 30° and 45° a framed plant, tower, police and fire station, clinic, school, park and bus depot stand and serve the road; bulldoze, undo, redo and a save keep the frame; the plot is levelled to the road on a slope.
- `tests/interaction/angledtown.test.ts` — one road at 20°, 45° or 60° and no grid street anywhere: a plant and a tower placed by the tool, low residential painted, and the houses grow in frames facing the road, powered and watered.
- `tests/interaction/plopleveling.test.ts` — on a 30° road climbing 1 m in 20 m a station, a school and a park seat their body on their pad, and the pad never lies below the footway's highest front point.
- `tests/interaction/plopghost.test.ts` — the ghost on both sides of a 30° road; a click stands what the ghost showed and undo clears it; the junction slide; the grid street winning; each refusal's sentence at the cursor.
- `src/render/placedframe.test.ts` — thirty kits at 20°, 30°, 45° and 60°: every part inside the frame's rectangle, the front parts on the street half, the civic crossing, the airport's plate and terminal, the walker's band, the outline.
- `tests/interaction/plopdraw.test.ts` — eight civic kinds at 30° and 45° face the road within 5°, stand clear of the footway, and their crossing meets the kerb within 1.3 m.
- The `lots` shot series — nine placed kinds on both sides of roads at 20°, 45° and 60°, from above and oblique.

**Open:**

- A station, a tram depot and a shore kind stand beside a grid street only: track and shore are read from grid tiles.
- A frontage never spans a node, so a road drawn in short pieces holds only what fits one piece.
- On a bend the front line may stand up to 1 m off the kerb; the drive and footway are not stretched to close it.
- On a road climbing 1 m in 20 m the flat plot stands 0.01 to 0.32 m above the footway at its highest front corner and 1.3 to 2.9 m above it at the lowest, as a grid plot does by `[R-world-051]`; the drive meets the footway at the high corner only.
- A farm's field and a level-up that grows its footprint are not tested against a turned neighbour's rectangle `[R-world-071]`.

## Why the rules are what they are

### What the player gets

Lay a road at any angle, pick a police station, and move the cursor to either side of the road. The ghost turns square to the road, sits with its front on the back of the footway, and follows the cursor along the kerb. Click and it stands there, its door, drive and car-park entry on the road.

Before this a placed building was a rectangle of whole tiles that needed a grid road tile beside it. A road off the grid writes no road tile `[R-roads-017]`, so every such building was refused at every angle, 10° as surely as 75°. The tiles under the road refused it as occupied and the tiles beyond said it had no street, with the street a few metres away.

### The frame is the parcel's frame

A zoned parcel beside such a road already stands in a frame, and placing, bulldozing, undo, saves, levelling, the service network and the kit renderers already read one. A placed building takes the same frame, so nothing downstream learns a second shape. Its width and depth are the catalog footprint with the front on the frame's street edge.

A frame's street edge is its local north, and a placed kit's street side at rotation 0 is its local south. One pose turns the kit to the frame, so no renderer works the half turn out for itself.

### Where the frame goes

1. **The kerb.** Of the roads off the grid that carry general traffic at grade, take the kerb whose line is nearest the cursor, on the cursor's side of the centre line, within the building's depth plus one tile.
2. **Along it.** The frontage is centred on the cursor's foot on the kerb, then slid along the kerb until it lies between the two junction clearances. A frontage longer than that stretch is `kerbTooShort`.
3. **Square to it.** The heading is the road's at the frontage's middle. The frame is then moved back until no kerb sample along the frontage lies inside the rectangle; if any sample is then more than 1 m in front of it, the road `roadBends`.
4. **On a tile.** A rectangle one tile wide, turned, can hold no tile centre, and a building with no tile cannot be stamped. The frontage then slides along the kerb, 2 m at a time and nearest first, up to one tile either way, to the first position that claims a tile and stands.
5. **Clear.** Every claimed tile is on the map, dry, buildable, and free of buildings, grid roads and any other road's footprint; the rectangle overlaps no standing building's rectangle. The fronted road's own band always holds the kerb tile, as it does for a parcel.

A grid street wins where both are in reach, as the grid plat runs before the kerb plat: a town laid on the grid places exactly as it did.

### The worker decides

Commands are the only way the world changes, so the worker runs the same predicate on the frame it is sent and refuses a frame that fronts no kerb, whatever sent it. A demolition's undo stands a building back in its frame unchecked, as it stands a grid building back off the street.

The kerb is sampled a metre apart, so a sent frame is allowed a metre on its kerb and its clearances and 3° on its heading; a frame moved 5 m or turned 10° is refused.

### The ground

The plot is levelled to the highest tile of the road it fronts, in or beside its claim, so it meets the footway without a step `[R-world-051]`. The kerb tile it claims is the road's ground and keeps its height: levelling it to the plot's mean tilted the road.

### Bends

A rectangle against a curve either pokes into the road or leaves a gap. The frame is moved back out of the right of way first, and the gap that leaves is capped at 1 m, which is the figure the plat's 8° run bend was set from and is inside the bound a drive's kerb end is tested to. A 20 m front therefore stands on a bend down to a 50 m radius and a 60 m front needs 450 m. Past that the building is refused with the reason, and a straight road at any angle takes every building.

### Rectangles, not only tiles

Two turned rectangles can overlap in area and share no tile centre, so the tile test alone lets a building stand on its neighbour's ground. Every placement and every plat cut tests rectangles against the buildings standing: a framed building's frame rectangle and a grid building's tiles `[R-world-071]`.

## Decided

- The frame under the cursor, over a lattice of civic plots drawn along the kerb: the player places anywhere the kerb allows, and no civic frontage standard is needed.
- The frame, over counting a road off the grid as a street for a grid rectangle: that building would stand up to 45° off its road.
- Refuse on a sharp bend with a reason, over bending the plot: every kit is a rectangle.
- A grid street wins over a kerb in reach, so nothing on a grid town moves.
