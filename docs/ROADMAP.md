# SlimCity — Design & Technical Roadmap

**SlimCity** is a small-form-factor **city builder** for the browser: a
familiar city-builder play grammar and UI layout at reduced scale, built on
**Three.js** as a deliberate engine showcase — proof that a web engine can
deliver a living, data-rich city sim. Maps and texture sets are
**AI-generated raster assets** (terrain heightmaps + satellite-style
colormaps, facade/ground atlases).

Two identities, one build:

- **The game**: paint zones, grow a city, read it through infoviews — the
  genre's feel, browser-sized.
- **The demo**: instancing at scale, day/night, GPU-friendly sim fields,
  buttery RTS camera — Three.js flexing.

_Design rationale and scope guards (deferred / rejected directions) live in
[DESIGN.md](DESIGN.md). The specs themselves are organised by discipline —
start at the [documentation map](README.md); the player-facing how-to-play is
[USERGUIDE.md](userguide/README.md). This roadmap
is the single place delivery status and dates live — the specs and DESIGN describe
current behavior only and carry no dates of their own._

---

## Status (2026-09-29)

**Test suite:** 12,670 tests passing across 366 test files, run 2026-12-09.
This is the only test count in the documentation set. When the suite changes
again, update the figure here and nowhere else.

**Shipped:** the narrative of everything built, epic by epic, is in
[roadmap/0-what-is-shipped.md](roadmap/0-what-is-shipped.md); the
[history](history/README.md) holds each delivery and its date.

**Open:**

- What a review of every shot the tools write found wrong in the game is
  ranked in [open-visual-defects.md](roadmap/open-visual-defects.md).
- The happiness average demand reads is refreshed once a pump, so a run's
  result depends on how its ticks are batched into pumps (never on the
  page, `[R-architecture-018]`). No CI step runs the stall probe.
- A road off the grid laid beside a powered street carried no power in a
  test rig; whether a player's does is not checked.
- Water and sewage never cross between a corridor's two halves: a pipe to
  one half leaves the other, and the homes along it, dry and unsewered
  (`isSeparateRoad` in `src/world/roads.ts`). Underground, the mains of two
  roads off the grid end at the node where they meet, unjoined.
- The slow test files build one world a case; the land-value and
  scatter-clearance files could share one a `describe`.
- Growth, measured in a scripted town: a works levels only where it has
  free ground beside it, so on a built-up block two works in three stay at
  level 1, and chemical, paper and food plants never reach the levels that
  need a lot four rows deep in a zone three deep; a new home's lot size is
  still read at its back corner on the north and west sides of a street.
  Only low-density homes have yards: the back rows behind row houses,
  medium-density and curved lots stay bare. Homes now follow work, so a
  town reaches Grand City 1.5 times later than it did; level 3 homes
  stopped rising late in the measured run, not yet traced. The numbers are
  in the [history](history/2026-11.md).
- [The water surface](specs/water-surface.md) is built; what it leaves: a
  wind wave never moves the mesh, so close water is flat between swells; a
  strait flows out of both ends; the wind never turns; a dug canal's banks
  draw grey; from straight above, a faint change of texture shows where the
  far sea joins the map's; its cost is measured on one machine only. Behind it, at the player's
  request:
  harbours and boats (marinas, docks, shipyards), deferred in
  [DESIGN.md](DESIGN.md).
- On a laptop's integrated card, the one Chrome picks, a city of 5,000
  standing buildings draws at 60 to 66 frames a second up close and 45 in
  the overview, against a 60 fps target; slices 1 to 3c are built
  ([spec](specs/frame-cost.md)). The overview is bound by the page's walk
  over about 1,000 draws; no cut that loses nothing is measured yet.
  One placement there costs a frame of
  92 to 375 ms against 33: height patches, lamps and road chunks
  ([spec](specs/change-cost.md)); none has been measured with traffic.
  A building's
  material uses all 8 vertex buffers WebGPU allows `[R-render-055]`: one
  more instance attribute and buildings stop drawing.
- A street laid in two drags down a hill can still be split by its own
  levelling where a deck lifted under 0.5 m lands: the network reads two
  roads, the grid one `[R-roads-099]`. On hills seed 7: row 78, x 3 to 27,
  then 27 to 36.
- [A coast and a river on every new map](specs/map-generation.md) are built.
  What they leave: no choice of map kinds at New Game; one river, no island
  and no harbour bay; the land's other three edges still end at the map's
  edge; the highest camera view shows under half the map (2.4 km of 5.1), so
  a player never sees the coast and the river whole.
- [Centred circles](specs/centred-circles.md) are built. What they leave: a
  circle with two arms on a plain road waits for a source; the placing
  preview of either roundabout is its tiles and a label, not the ring; a
  centred ring on a
  one-way or bus-lane street was never drawn in a frame.
- A bend turns at its kerb return's radius, not its class's minimum curve
  radius `[R-roads-081]`: the wider sweep leaves the tiles the road holds, so
  lots, traffic and saves would have to follow it. Not yet bends: a one-way
  grid street meeting a free run, and rail, which turns as tight as its
  corridor. A custom-profile road is driven on its preset's arc; a bend
  carries no lamp.
- A raised road on a steep fall can log "derived differently" for the road
  mask of tiles lifted about 0.4 to 0.5 m: the incremental and the derived
  masks disagree at `GROUND_HUGGING_LIFT_M`. Seen with a two-lane road at
  elevation 6 on a 1.9 m a tile slope; not yet traced.
- [Power distribution](specs/power-distribution.md) is built
  `[R-services-039]`; what it leaves is in its Open line: a line whose
  source is removed stays and delivers nothing, and at a junction the cable
  underground lies on the sewer's strip.
- [Structured parking](specs/structured-parking.md) is built
  `[R-services-040]`; what it leaves is in its Open line: a mid-rise or a
  mixed-use block on open ground takes a 2 × 2 lot for its car park, so a
  block holds half the level-1 buildings it did; a podium's faces are not
  opened as parking tiers.
- [Street furniture](specs/street-furniture.md) is built `[R-render-036]`;
  what it leaves is in its Open line: a power pole stands outside the
  footway and not in the strip, and a cleared tree is not put back.
- The shipped industrial lots are too shallow for the yard the second pass
  gives the heavy kinds: a body fills 13.6 m of each 20 m lot tile, so no
  warehouse lot has the 18.7 m a 16 m van needs behind a dock door, and no
  4×3 heavy lot has room for a 20 × 12 m scrap yard or a 24 m chip pile.
  The kit omits what does not fit and parks the vans in the lot's trailer
  stalls. The real fix is deeper lots for the heavy kinds in the lot layout
  (truck courts run 120–135 ft), a lots-and-land change.
- The college declares no drive (its kit has no car park).
- A yard's or a depot's lead ends at a buffer stop inside its fence where the
  line gives its curve no run, track only along the lot's own edge
  `[R-roads-082]`; a tram depot's apron lies over a kerb that is not dropped;
  the lead's fit to sloped ground is tested and not yet shot.
- A bus stop stands on grid street tiles only: its furniture frame reads a
  grid road axis, so a curve takes no stop yet. The lamp renderer
  lays furniture along a curve and is the frame to reuse.
- A `Grid` rectangle, corridor or raised deck over a road off the
  grid is refused, not joined `[R-roads-100]`.
- [Curved parcels](specs/curved-parcels.md) and
  [kerb placement](specs/kerb-placement.md) `[R-world-070]` leave what their
  Open lines say: seven one-tile lots in 200 m at 45°, no framed level-up,
  and a station, a tram depot or a shore kind beside a grid street only.
- The split-level's two-storey block is a wall-colour box: the facade's
  window grid covers the house body only, so the block's upper storey has no
  panes and reads blank up close and dark at night. Panes drawn by the house
  kit on the block are the follow-up.
- The incinerator's pollution of 120, now what it emits at its burn ceiling,
  and its 2 kL of water are dials: municipal waste-to-energy plants do not
  report to the Toxics Release Inventory, so there is no like-for-like
  figure, and no water figure was found. The pocket park's 0.2 kL is a dial
  too.
- The sim's kerb credit holds only the cut of the lot it is crediting: a
  home's drive is planned in the renderer and a neighbour's cut is not
  passed in, so a credit can still count a stall one of them blocks
  `[R-roads-050]`. Moving the home ground plan into `src/shared` closes it.
- A corner apron tile beside a road on a slope can keep a stale run-out
  height up to 0.4 m above the deck beside it (seen on a synthetic slope
  while tracing the junction step, not in the clipping sweep); the apron
  cap would read edge-adjacent roads first to close it.
- A kerb-credited lot's customers are drawn parked on the lot, not in the
  kerb stalls its credit counts.
- The district fire station's second company rolls as a second engine: there
  is no ladder-truck vehicle kind yet (an aerial is 51 ft and up, 13 ft high,
  per one feasibility study). The engines parked on station aprons are
  decoration and stay put when the station dispatches.
- A fire's on-scene time of 10–30 ticks (1.2–3.6 game hours) is a dial: no
  US figure for an engine's time on scene was found (NIST's fireground
  experiments give crew-size ratios, NFPA 1710 gives arrival targets).
- After the performance slice (2026-10-15) the Metropolis is triangle-bound
  on the measured laptop GPU: the city still adds 19–26 M triangles over the
  empty map's 8.4 M, and the overview still draws three times the oblique's
  calls (1,125 against 389). The next performance gain is triangles, in the
  roads' and lots' merged geometry and the wild trees, not calls.
- The frame tool reads frame time from animation-loop deltas, so a build
  that submits fewer calls shows alternating fast and slow frames (the
  browser queueing ahead of the GPU); the tool reports an eight-frame
  windowed 95th percentile for that reason. A GPU timestamp query would read
  the frame itself.
- Placing a district-edge column of road across the street rows in
  `tools/probes/frame-budget.mjs` logs about 27 "road network (command): tile(s)
  derived differently … roadMask" errors at the junctions; the city stands,
  but the conversion disagrees with itself there. The `grade` shot series
  logs the same error at a crossroads on a slope of 1.9 m a tile.
- A multiplex's stoop step stands 0.6 m into its car park's aisle and its
  mail kiosk on the front walk the aisle overlaps by 1.2 m; the lot layout
  should hold the aisle off the entrance walk. The courtyard apartments have
  no walk from the sidewalk to their street breezeway. The mid-rise and the
  tower now draw one body at the catalog height, which holds more floor than
  their `units` were counted on when they stepped; the unit counts were left
  as they were. `window.__slimcity.readKit()` reports only the kit's first
  six part kinds.
- The crematorium's upkeep of ¢600 is the design's dial: no US operating
  cost for a crematory was found (gas is 12.5–28.5 therms a cremation by one
  maker's metering, staff unpublished).
- A one-vehicle bus or tram line shorter than about four tiles has a round
  trip, and so a headway, under a minute; the panel reads "under 1 min".
  Street-running service holds about a minute between buses and two
  between trams at best. A stop dwell and a terminal layover in
  `cycleSeconds` (`src/shared/transitfleet.ts`) is the fix; it moves
  ridership, so it needs its own sourced change.

Before writing "not built" anywhere in this document, check the code.

**Next:** garbage recovery
([garbage-recovery.md](specs/garbage-recovery.md)), the
municipal-services epic the player chose, is complete: the garbage chain on
one real unit, the kerbside recycling depot, the materials recovery facility
and the transfer station. So is healthcare and death care
([healthcare-and-death-care.md](specs/healthcare-and-death-care.md)):
the clinic and hospital ladder, deaths that empty homes, a regional funeral
service until Big Town, the cemetery, the hearse and the crematorium. So is
emergency services
([emergency-services.md](specs/emergency-services.md)): road
reach, crews, real call rates and a two-rung station ladder. So is the
education ladder
([education-ladder.md](specs/education-ladder.md)): elementary,
middle and high schools, a college and a library, each gating level 3 for the
zones that need it and drawn as a campus. So is power generation
([power-generation.md](specs/power-generation.md)): a solar
farm, a gas turbine, a combined-cycle station and a reactor, each a real small
unit sized to the game's cities. So is building detail, at the player's
request (2026-10-14, complete 2026-10-16;
[building-detail.md](specs/building-detail.md)): every
zoned building and ploppable drawn as the US type it is, to the water tower's
standard, from a sourced reference library and inside a measured triangle
budget; eight slices, the budget measured first, then the performance
slice, houses, storefronts, industry and farms, blocks and towers, the
kitless ploppables, and the earliest kits redone. So is transport depots,
at the player's choice (complete 2026-10-16;
[transport-depots.md](specs/transport-depots.md)): a depot
fields a line's vehicles over its own network, a mode with no depot runs
nothing, every vehicle in service is charged its operating cost, buses
pull out at dawn and home at night, and the fleet at home stands on the
apron. **In progress, at the player's request (2026-10-16): tramways**
([tramways.md](specs/tramways.md)) — a street tramway drawn
as a street cars share, a tram reservation lifted onto an elevated guideway
in the Disney World monorail's form with raised stations, and every tram
lane routable; complete 2026-10-23 with the raised stations. **The
programme's last epic, parks and recreation, is complete (2026-10-23;
[parks-and-recreation.md](specs/parks-and-recreation.md))** —
parks at the real sizes of the US park types, planned to a provision
standard, capped like every other service, drawn as five kits that read
apart and worn when full. **The municipal services programme is complete.**
Next, the [DESIGN.md](DESIGN.md) deferred backlog (weather, deeper industry,
more transit modes) and AI raster map packs, facade-atlas stage 2 and
screen-space AO/reflections are the shelf to pick from. **In progress, at
the player's request: commercial and industrial grounds**
([commercial-industrial-grounds.md](specs/commercial-industrial-grounds.md)),
its lot furniture and roomy lots built, with nine of ten
[purpose-built kinds](specs/purpose-built-kinds.md) and two lot plans.

---

## The numbered sections

| Section | Size |
| --- | --- |
| [1. Current state audit (what exists today)](roadmap/1-current-state-audit-what-exists-today.md) | 2,226 B |
| [2. Design pillars (what "feels like a city builder" actually means)](roadmap/2-design-pillars-what-feels-like-a-city-builder-actually-means.md) | 1,031 B |
| [3. Architecture decisions](roadmap/3-architecture-decisions.md) | 395 B |
| [4. Interface](roadmap/4-interface.md) | 281 B |
| [5. AI raster asset pipeline](roadmap/5-ai-raster-asset-pipeline.md) | 1,872 B |
| [6. Module structure](roadmap/6-module-structure.md) | 256 B |
| [7. Milestones (each ends playable)](roadmap/7-milestones-each-ends-playable.md) | 4,049 B |
| [8. Performance budgets](roadmap/8-performance-budgets.md) | 396 B |
| [9. Risks & scope guards](roadmap/9-risks--scope-guards.md) | 769 B |

## 10. History

Delivered work, newest first, one file a month, lives in
[history/README.md](history/README.md); this roadmap keeps only status and what is open.
