# Truths — World: grid and simulation core

Back to [the index](../GROUND-TRUTHS.md).

- [R-world-001] The map is `MAP_SIZE` (256) tiles a side at `TILE_METERS` (20 m) each; every
  allocation sized to the map reads those constants and never a literal. Lane,
  vehicle and person dimensions are absolute metres and never scale with the
  tile. — [world-model.md](../world-sim/world-model.md),
  [ADR-0010](../engineering/adr/0010-map-size-is-capped.md),
  [constraints.md](../engineering/constraints.md); `src/shared/constants.ts`

- [R-world-002] World state is one flat typed array per layer, indexed `z * size + x`. A new
  fact about a tile is a new layer wired into the tick, never a per-tile object
  or an entity-component system. —
  [ADR-0003](../engineering/adr/0003-world-state-is-layered-flat-typed-arrays.md);
  `src/world/grid.ts`

- [R-world-003] Nothing under `src/sim`, `src/world`, `src/core` or `src/render` calls
  `Math.random`, `Date.now` or `performance.now`. Randomness comes from the
  seeded RNG forked per system; "now" is the tick or the caller's elapsed time.
  Only `src/app` is exempt. —
  [ADR-0002](../engineering/adr/0002-sim-runs-deterministic-fixed-timestep-in-a-worker.md),
  [constraints.md](../engineering/constraints.md); `src/core/rng.ts`

- [R-world-004] The sim ticks at `TICK_RATE` (20) and `tickNo` advances by exactly one per
  `FixedTimestep` firing. Tick logic never reads the speed multiplier; at speed
  0 commands still drain and utilities recompute, but `tickNo` does not move. —
  [tick.md](../world-sim/tick.md), [time-system.md](../world-sim/time-system.md)

- [R-world-005] The tick order is fixed: commands, utilities, demand, growth, emission,
  services, garbage, traffic, transit, dispatch, trucks, traffic bake, fields,
  economy, deaths and re-lets (with the collection of the bodies they leave),
  snapshot. The uncollected-body penalty rides the services step, after
  coverage. A new system is slotted into that order explicitly. —
  [tick.md](../world-sim/tick.md); `tick()` in `src/sim/worker.entry.ts`

- [R-world-006] The calendar is 200 ticks a day and 30 days a month; dates, budgets and every
  monthly rule run on it. The day the player sees is `VISUAL_DAY_TICKS` from
  `CLOCK_START_OFFSET_TICKS`. Two sim rules read its hour and no third may: the rush
  curve and a line's service span, which the player watches against that clock. —
  [time-system.md](../world-sim/time-system.md); `dayHourFromTick` in `src/sim/traffic.ts`

- [R-world-019] Vehicles and pedestrians are cosmetic: they draw along a real route and
  simulate nothing, and a cosmetic route is computed once and never re-solved.
  A vehicle drives the line the road network traces — grid tile centres and
  the centre lines of roads off the grid — never a straight line between two
  tiles that are not neighbours. A walker walks the footway, which is on the
  ROAD tile where the street's own section puts it, never the lot's first row
  (the lawn, or the house), and goes in by the front door the house kit drew,
  along that kit's own path; a walker anchored a tile back from the street
  walked through the living room of any home that touched it. —
  [props-and-vehicles.md](../art/props-and-vehicles/README.md); `computeWalkPath` and
  `walkSample` in `src/render/pedestrians.ts`, `frontDoorOf` in
  `src/render/houselot.ts`
  Traffic is statistical assignment. —
  [ADR-0001](../engineering/adr/0001-traffic-is-statistical-assignment-with-cosmetic-agents.md),
  [agent-behavior.md](../world-sim/agent-behavior.md)

- [R-world-020] Simulation fidelity never varies with camera distance or visibility; the
  worker is never told where the camera is. —
  [lod-strategy.md](../world-sim/lod-strategy.md)

- [R-world-021] Weather, seasons and temperature do not exist in the sim. The season chip is
  display flavour. —
  [environmental-simulation.md](../world-sim/environmental-simulation.md)

- [R-world-022] A tile is water iff its height is strictly below `SEA_LEVEL` (0). Water is
  derived from terrain, never authored; it has no flow and no fresh/salt
  distinction, and terraforming re-derives the mask. —
  [world-model.md](../world-sim/world-model.md); `SEA_LEVEL` in
  `src/shared/constants.ts`

- [R-world-023] Field diffusion is integer fixed-point, `(154·self + 102·nbrAvg) >> 8` over
  four von Neumann neighbours, never float. Each field runs only on its
  `(period, offset)` slot. —
  [environmental-simulation.md](../world-sim/environmental-simulation.md);
  `src/sim/fields.ts`

- [R-world-024] A field fed a gain every pass has an equilibrium only through its decay,
  and the decay is set for the thresholds that read the field. Land value's
  (243/256) settles bare clean ground at 119, under the level-2 line, and a
  river bank at 181, over it: a level-up is earned by water, trees, a park or
  a clean quiet street, never by waiting. At 255/256 the field saturated the
  whole map within thirty seconds of a new game and every reader of it —
  level-ups, spawn desirability, the tax factor — read a constant. —
  [environmental-simulation.md](../world-sim/environmental-simulation.md);
  `LAND_VALUE_DECAY_NUM`, `LAND_VALUE_BASE` and `LAND_VALUE_BANK` in
  `src/sim/fields.ts`

- [R-world-027] Building ids are monotonic from 1 and never reused in a session. The
  `buildingId` layer is the only spatial index. —
  [entities.md](../world-sim/entities.md)

- [R-world-030] Who draws city water is one predicate, `cityWaterUse`, read by growth and
  the water line alike. It looks only at the roads and pipes, never at the
  supply, so a shortage never moves a house onto a well. A house on a well
  draws nothing: it is never refused, held back or flagged for water, and
  takes no place in the water line. A building's sewage is `sewageOf`, the
  return-to-sewer share of that same figure, so a house on a well makes
  none and a farm makes none; and below `SEWER_MILESTONE` (Big Town, 3,500
  people) the whole town is on septic tanks and makes none, so a new town
  never sees a sewer. That one predicate is the only place the milestone is
  read; growth, the sewer line, the flag, the stink and the Advisor's counts
  all follow from it. —
  [simulation-rules.md](../game-design/simulation-rules/the-spawner-how-a-lot-is-chosen.md#a-house-on-a-well);
  `src/sim/network.ts`

- [R-world-031] Sewage is the third utility and runs on the water's own network: a drain
  reaches along every road that carries water and every pipe, the buildings
  it reaches line up by steps from the nearest drain, and the far end is cut
  when the drains run out, exactly as the water is. From Big Town a lot grows
  and a building levels up only where a drain reaches it with room for its
  sewage; the drain and the works unlock the rung before, at Busy Township,
  and the Advisor warns there that the town is outgrowing its septic tanks.
  A standing building nothing drains carries `NoSewer`, fouls the ground
  around it in proportion to its sewage, and is **never abandoned for it**,
  so a city saved before there were drains loads standing. —
  [water-and-sewage.md](../specs/water-and-sewage.md),
  [utilities-model.md](../world-sim/utilities-model.md#sewage); `recomputeUtilities`
  in `src/sim/network.ts`, `tryLevelUp` and `runSpawnScan` in `src/sim/growth.ts`

- [R-world-032] A water pipe is to water and sewage what the power line is to power: a
  painted layer, not a road, that conducts between its own tiles and into
  any road or building it touches. It stands on no water and no footprint,
  and laying over a laid tile changes and charges nothing. A pumping station
  and a drain pipe stand only where their footprint touches water
  (`requiresAdjacent: 'water'`), as a station stands only on the rails. —
  [utilities-model.md](../world-sim/utilities-model.md#conducting-roads-power-lines-and-pipes);
  `src/world/waterpipe.ts`, `hasAdjacentWater` in `src/world/grid.ts`

- [R-world-033] A pipe is buried: nothing on the surface ever shows it. The water system —
  the mains under the streets, the laid pipes, the risers of the water
  buildings — is seen only underground, which the city goes to while a
  water tool, a water building or a water lens is in hand and leaves when
  none is. The underground is a view: it changes nothing about what carries
  water or where a pipe may go; the surface goes to glass by material
  opacity, never a shader, and comes back exactly as it was. A pipe drag's
  ends snap onto the system a tile away, a run along a street lays nothing,
  and the cursor says what the run joins. —
  [underground-view.md](../specs/underground-view.md);
  `UndergroundView` in `src/render/underground.ts`, `PipeOverlayRenderer` in
  `src/render/pipes.ts`, `planPipeRun` in `src/tools/pipe.ts`

- [R-world-034] The water's fouling (`g.waterFoul`) spreads only over connected water,
  from each drain's and works' discharge, fading to nothing at
  `WATER_FOUL_REACH_TILES`; it is the worst of what reaches a tile, never
  the sum; it is derived every utility pass and never saved. A drain that
  takes no sewage fouls nothing, and a works fouls at its `effluent` share.
  An intake yields its rating scaled by the worst fouling beside it; the
  tower is never scaled; the sewer pass runs before the water pass so the
  yield is known when the water is cut. There is no current and no
  downstream. — [water-and-sewage.md](../specs/water-and-sewage.md),
  [utilities-model.md](../world-sim/utilities-model.md#the-fouled-water);
  `spreadFouling` and `recomputeUtilities` in `src/sim/network.ts`

- [R-world-035] A tile's soil grade is derived from its height, the water beside it and the
  map seed, and never saved. It is graded by one function, `soilGradeAt`,
  for the worker, the render mirror, the Soil lens, farmland painting and
  farm growth alike, and it is regraded wherever heights change. Beach sand
  (under `SAND_BAND_METERS` above sea level), the water's edge, rock (over
  `MAX_BUILD_SLOPE`) and stony ground better than pasture are never
  cropland. The sand and the rock are the same bands the terrain draws, read
  from the same constants, so the ground's colour and its soil cannot
  disagree. — [world-model.md](../world-sim/world-model.md#soil);
  `src/shared/soil.ts`

- [R-world-049] A placed building stands beside a street. At least one tile on its
  footprint's edge is orthogonally adjacent to a road that carries general
  traffic at grade: any tier but a motorway, a ramp, rail track and a tram
  guideway. A kind that needs rail, tram track or a shore
  (`requiresAdjacent`) needs it as well as the street, never instead. Four
  kinds are exempt, marked in the catalog: the wind turbine, the solar farm,
  the pumping station and the drain stand off the street, where a power line
  or a pipe reaches them. The worker refuses the placement with a worded
  reason, the ghost refuses it through the same predicate, and a building an
  older save holds off the street stays where it is; undoing its demolition
  puts it back. A zoned lot is grown, not placed, and keeps its own frontage
  rule. A road off the grid writes no road tile: beside one a placed building
  stands in a kerb frame instead `[R-world-070]`. — [municipal-services.md](../specs/municipal-services.md);
  `touchesStreet` in `src/world/grid.ts`, `PLACEMENT_REFUSALS` in
  `src/shared/placement.ts`, `cmdPlaceBuilding` in `src/sim/worker.entry.ts`
- [R-world-050] A placed building fronts its street: the edge its door, drive and car
  park open on is the edge that touches the street. The ghost turns its front
  to the street it touches and slides up to a street one tile away; the
  player's turn chooses between the streets of a corner, never away from all
  of them. The worker refuses a building whose front touches no street, with
  a worded reason, by the predicate the ghost uses. A kind that also needs
  track or a shore keeps that on the side its kit draws it. The four kinds
  exempt from the street front nothing, nor does a tram depot, whose gate
  faces its track. A building an older save holds turned away stays as it is.
  A building a zone grew keeps the turn growth gave it, and its door is drawn
  on the side its street is on. A library and a school once stood with their
  doors and drives to open grass, the street at their backs. The ghost
  chooses only among turns whose footprint stands on free ground, at the
  cursor as at a slide: 10 kinds that are not square once placed on two
  sides of a grid road only, the turn picked having its footprint on the
  road. —
  [municipal-services.md](../specs/municipal-services.md);
  `frontSideOf` in `src/shared/kitfront.ts`, `frontTouchesStreet` in
  `src/world/grid.ts`, `plopPose` in `src/tools/tools.ts`, `faceStreet` in
  `src/render/frontfacing.ts`
- [R-world-051] A placed building's ground is levelled to its street, not to itself: the
  footprint takes the height of the highest street edge it touches, so the
  plot meets the footway there without a step and stands above it elsewhere
  only by the street's own fall. The open ground one tile round it is
  levelled with it: a rendered corner is the mean of the four cells meeting
  there, so a footprint levelled alone still tilts at its edges. A building
  that touches no street is levelled to the mean of its own ground; a draped
  park is not levelled; a lot a zone grows on keeps the mean of its own
  ground and levels its ring to it. A fire station
  on a lot that rose behind it stood a metre above its own drive. —
  [municipal-services.md](../specs/municipal-services.md);
  `computeFlattenPatch` in `src/sim/worker.entry.ts`
- [R-world-052] An airport's plot holds its runway, its runway safety area and its object
  free area, each sized from its FAA design group and none shrunk to fit.
  Nothing above ground stands in the two clear areas, though a taxiway's
  pavement may lie in the object free area (the player's rule: real sizing
  and structure). The far side's fence alone stands on that area's edge,
  one post's width inside it, since the plot ends there. — [airports.md](../specs/airports.md);
  `src/shared/airportlayout.ts`
- [R-world-053] A fence closes an airport's airside on every side, with a gate at each
  road through it; buildings on its line are part of it. Every support
  building fits the plot its rung shipped with, off the clear areas and
  under the 7 to 1 surface from the runway's primary surface; the tower
  alone rises above it. — [airport-facilities.md](../specs/airport-facilities.md);
  `src/shared/airportlayout.ts`
- [R-world-054] A vehicle whose road is removed leaves the world on the next tick: none
  drives or stands on a tile with no road. Vehicles kept the route baked at
  spawn and drove on over bare grass. —
  [traffic](../engineering/systems/traffic/the-model.md);
  `dropVehiclesOffRoad` in `src/sim/traffic.ts`
- [R-world-069] A terrain generator, once shipped, gives the same heights for a seed for
  ever: a saved city is rebuilt on them. New terrain is a new generator with
  its own id, appended. The newest one promises every new game a sea coast, a
  river running to it, lakes, a start point on dry ground and room for a town
  on that point's own bank; no first-town step depends on the coast or the
  river. — [map-generation.md](../specs/map-generation.md)
- [R-world-073] Traffic comes from the people who live in the town. The trips a tick
  starts scale with its population, with no floor for a town with no one in
  it, and a car starts only while fewer than `PEAK_DRIVING_SHARE` (16%) of
  its people are on the road, so a congested road is one many residents use. A
  town of 300 once started 57% of the trips of one of 2,000, and a town of
  48 showed 24 cars, half its people. —
  [traffic-model.md](../world-sim/traffic-model.md); `tripsForTick` and
  `vehicleDensityCap` in `src/sim/traffic.ts`
- [R-world-075] Every road that carries water `[R-services-006]` shows its mains
  underground, on the grid or off it, straight or curved, and the pipe tool
  joins a main under a road off the grid as it joins one under a grid
  street. A road of four or more travel lanes runs a water main and a sewer
  along each side, under its outermost lanes; a narrower one runs one pair
  down its middle. The underground once drew no main under any road off the
  grid, and a pipe drawn to one read "Reaches nothing". —
  [underground-view.md](../specs/underground-view.md#what-the-underground-shows);
  `src/render/pipes.ts`, `src/tools/pipe.ts`
