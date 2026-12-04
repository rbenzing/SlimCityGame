# Truths — World: growth and population

Back to [the index](../GROUND-TRUTHS.md).

- [R-world-007] There are no citizen agents: no person, household, commute or age exists in
  the sim. Population is re-summed every tick from the occupied residents of
  `Active` buildings; `Constructing` and `Abandoned` contribute nothing; it is
  never incremented as an event and never persisted as authoritative. —
  [population-model.md](../world-sim/population-model.md),
  [agent-behavior.md](../world-sim/agent-behavior.md),
  [ADR-0001](../engineering/adr/0001-traffic-is-statistical-assignment-with-cosmetic-agents.md)

- [R-world-008] One helper decides who lives in a building: `occupiedResidents(spec, inst)`,
  0 unless the building is `Active`, else the catalog's residents less the
  building's vacancies. Population, rent, the tax correction, the capacity
  pooling, the inspector, ridership, garbage and the registry totals all ask
  it, and nothing else reads `spec.residents` to count people. —
  [population-model.md](../world-sim/population-model.md);
  `occupiedResidents` in `src/shared/occupancy.ts`

- [R-world-009] Population can fall, and the milestone level never does. Deaths and re-lets
  change who lives in a building and never whether it stands; a city that has
  shrunk below a threshold keeps the milestone's unlocks and reports 0
  progress toward the next. A shrinking city abandons nothing, since
  `LowDemand` stays toothless. —
  [population-model.md](../world-sim/population-model.md),
  [healthcare-and-death-care.md](../specs/healthcare-and-death-care.md);
  `EconomySystem.tick` in `src/sim/economy.ts`

- [R-world-010] Deaths are accrued, never rolled: a city counter advances by population
  times the death rate each tick and a death falls when it passes 1, at a
  resident chosen by a fixed stride over the occupied residents in building-id
  order, so a run is identical across a save and reload and no RNG is drawn.
  A vacancy is re-let by the same method, at a fixed 41 days, only while
  residential demand is above zero, and never faster for a larger demand. —
  [healthcare-and-death-care.md](../specs/healthcare-and-death-care.md);
  `src/sim/deathcare.ts`

- [R-world-011] Death care is collected along the road network, never by a straight-line
  radius: a cemetery reaches the buildings its streets connect to within its
  `collectionRange` by the road BFS garbage uses, one body is one interment, a
  full cemetery collects nothing, and bodies are taken in building-id order,
  each into the nearest facility with room, ties by facility id. A building cut off by road is not collected
  however near it stands. A crematorium never fills: it has a throughput credit
  that accrues per tick at its `rate` (`CREMATIONS_PER_YEAR ÷ TICKS_PER_YEAR`),
  capped at one working day (`CREMATION_CREDIT_CAP`, 8), it has room for its
  whole credit, and each cremation spends one; it competes with cemeteries in the
  same order and draws no random number. —
  [healthcare-and-death-care.md](../specs/healthcare-and-death-care.md),
  [services-model.md](../world-sim/services-model.md#death-care);
  `DeathCareSystem.collect` in `src/sim/deathcare.ts`

- [R-world-012] Demolishing a cemetery that holds interments charges the exhumation,
  `EXHUMATION_FEE_PER_INTERMENT` (¢14) a grave, in hand before anything comes
  down (short of funds, the whole bulldoze is refused and nothing changes), on
  top of the usual 50% refund of its build price. Its undo restores the cemetery
  with every interment and hands the charge back exactly; the bulldoze cursor
  quotes the charge before it is paid. An empty cemetery demolishes as before. —
  [healthcare-and-death-care.md](../specs/healthcare-and-death-care.md);
  `cmdBulldoze` and `cmdPlaceBuilding` in `src/sim/worker.entry.ts`

- [R-world-013] Death-care capital prices are read on one scale, about $200 to the ¢, set by
  the cemetery's own price (¢3,500 for 780 plots at Homer AK's $898 a plot). A
  crematorium costs about one cemetery; the trade is land and running cost, not
  the build price. A real nonzero emission registers as at least 1 on the
  pollution field, however small on the coal plant's scale. —
  [balancing.md](../game-design/balancing/death-care.md)

- [R-world-014] The regional funeral service ends at Big Town, and it is the one rung, like
  septic: below `DEATH_CARE_MILESTONE` (the same `BIG_TOWN_MILESTONE` as
  `SEWER_MILESTONE`) every body no cemetery collected is taken off the map the
  tick it falls, with no penalty, and billed at the sourced `REGIONAL_FUNERAL_FEE`
  in the month's expenses; from Big Town it stops and a body stays where it
  fell. Never add a second rung or a prerequisite to first-town growth. —
  [healthcare-and-death-care.md](../specs/healthcare-and-death-care.md);
  `src/shared/constants.ts`

- [R-world-015] Coverage precedes the penalty: the uncollected-body penalty is subtracted
  from the Health field after every kind's coverage has been written, in the
  same services pass, so a clinic placed on a penalised tile never erases it,
  in any placement order. —
  [healthcare-and-death-care.md](../specs/healthcare-and-death-care.md);
  `ServiceSim.tick` in `src/sim/services.ts`

- [R-world-016] The body penalty never feeds the death rate. Deaths accrue from population
  alone; no field, backlog or health reading changes the rate, since a death
  spiral is a trap and not a lesson. The 32 points a body a month is a dial. —
  [healthcare-and-death-care.md](../specs/healthcare-and-death-care.md);
  `src/sim/deathcare.ts`

- [R-world-017] The workforce is `floor(population × EMPLOYMENT_RATE)`, one constant in
  `src/shared/constants.ts`. Employment, demand and the Advisor's labour
  checks all measure against the workforce, never against every resident. —
  [population-model.md](../world-sim/population-model.md),
  [progression.md](../game-design/progression.md#the-advisor-detecting-and-ranking-problems)

- [R-world-018] Demand is economic base theory. Industry is the basic sector a town lives
  by; commercial demand is only ever the local jobs its industrial jobs
  support (`BASE_MULTIPLIER` 1.81, from published multipliers), so a town
  with no industry supports no shops; and residents follow work, so a
  workforce with no jobs turns households away. Every demand figure cites
  its source. — [simulation-rules.md](../game-design/simulation-rules/demand-the-rci-model.md);
  `computeDemand` in `src/sim/demand.ts`

- [R-world-025] Happiness is rewritten wholesale by `computeHappiness` every pass. No feature
  writes to it, diffuses it or emits into it; services and recreation reach it
  only through the fields it reads. —
  [environmental-simulation.md](../world-sim/environmental-simulation.md),
  [parks-and-recreation.md](../specs/parks-and-recreation.md)

- [R-world-026] Only `NoRoad`, `NoPower` or `NoWater` for three consecutive growth passes
  abandon an `Active` building. `LowDemand` is display-only and stays
  toothless, and `NoSewer` stops growth and dirties the ground but never
  abandons. — [population-model.md](../world-sim/population-model.md);
  `ABANDON_BLOCKER_STREAK` in `src/sim/growth.ts`

- [R-world-028] **A street with power and water on it is all a new town needs to grow.**
  Those are the only utilities growth waits for from the opening, and no
  system may add a prerequisite to them: a new utility or service may flag,
  foul, cut, slow or cost, and may gate growth only from a milestone the
  player is warned of one rung before, never the first town. The frozen
  scenario in `tests/interaction/firsttown.test.ts` is the guard; a change
  that needs a step added to it has changed this rule and stops here first.
  — [simulation-rules.md](../game-design/simulation-rules/README.md),
  [water-and-sewage.md](../specs/water-and-sewage.md)

- [R-world-029] A zoned tile develops only when it is zoned, served with power and water
  on its footprint (and, from `SEWER_MILESTONE`, a drain), and within
  Manhattan distance 3 of a street, on
  the grid or off it, and a building stands only on tiles zoned the same, at spawn and at
  every level-up: it never spills onto the ground beside its zone. One
  zonability predicate decides; the zoning grid visual and the
  `paintZone` command both defer to it and may never disagree, so the render
  thread reads roads off the grid from the network the worker sends, never
  from its road tiles. A road off the grid fronts lots square to its centre
  line from its kerb, out to the zoning depth, and nothing is zoned or built on
  a tile whose centre lies inside its right of way (a tile its footprint
  band only touches, centred on the lot side of the kerb, is lot). The
  zoning depth IS that distance (`ZONE_DEPTH` =
  `ROAD_CHECK_RADIUS` = 3): the brush never paints land no lot can stand on.
  Beside a road off the grid that depth is measured square to the road, from
  the tile's centre to the kerb line, never marched tile by tile from the
  cells the road crosses: a diagonal street zones a band three tiles deep
  along its whole length, not a staircase, which is what a framed parcel
  forty metres deep needs under it. —
  `zonableTiles` in `src/world/zonable.ts`
  The utilities reach one tile off the road and a lot grows when they reach
  any tile of it, so a lot's first row touches the row beside the street and
  the deepest lot in the catalogue, three, reaches the depth; a fourth row
  was a third of a grown town's zoning that could never grow. A zone changes
  only empty land: a building keeps the zone it grew on for life, a denser
  zone painted over a built block takes only the gaps, and a stroke that
  falls wholly on buildings is refused with a reason naming the bulldozer,
  never silently as `invalid`. Clearing a zone is
  exempt from the frontage check so a zone can always be removed. A farm
  departs from this twice: its lot needs a dirt road within 3 tiles, and
  it needs no water or drain, since a building whose entry draws none never
  waits for it. A low-density house is on a private well and a septic tank,
  and needs no water or drain either, when a dirt road lies within 3 tiles
  of its lot and no main — a road that carries water, or a pipe — lies
  beside any tile of it. — [simulation-rules.md](../game-design/simulation-rules/README.md)

- [R-world-036] A zoned building has a `kind`, drawn when its lot grows: among the zone's
  level-1 catalog entries that are unlocked and whose footprint fits the lot,
  one roll of the growth rng against their `share` weights, in catalog
  order. A commercial kind is drawn for the lot, not for the room: among
  the kinds that fit and whose jobs are within all the local jobs commerce
  supports, by a roll seeded by the lot's tile, so the lot keeps its draw
  from pass to pass; it grows only once the room — the jobs the economy
  still supports, counted down as the pass builds — holds that kind's jobs.
  An industrial kind is a candidate only if its jobs fit industry's room,
  except the smallest kind that fits the lot, which always is. For shops
  that exception gave the car wash, a 1.5% share, 69% of the draws made
  with under 4 jobs of room. A business levels up only with room for the jobs it adds, but for
  the one step a pass of `[R-world-061]`. The kind is
  kept through every level-up; a level-up looks for the same zone and kind at
  the next level. The player never picks a kind. —
  [building-types.md](../specs/building-types.md),
  [simulation-rules.md](../game-design/simulation-rules/the-spawner-how-a-lot-is-chosen.md);
  `spawnCandidates`, `drawKind` in `src/sim/growth.ts`; `jobRoom` in
  `src/sim/demand.ts`

- [R-world-043] Every zoned catalog figure is derived from a published source by the rules
  in [balancing.md](../game-design/balancing/residential-kinds.md): residents are
  `round(units × household)`, a building's households are its `units`, and
  power and water are per-home survey figures. A number in `catalog.json`
  with no derivation is a bug. — [building-types.md](../specs/building-types.md)

- [R-world-044] A block's homes are the floor it is drawn with: a mid-rise, tower or
  mixed-use block holds its drawn floor area (its body plate over its
  storeys, each tier above the first at the mean setback, a tower's podium
  and a mixed block's shop floor left out) × 85% ÷ a 93 m² apartment,
  rounded. Never count every storey at the ground plate. —
  [building-types.md](../specs/building-types.md#the-residential-kinds);
  `bodyMetresFor` in `src/shared/floorarea.ts`, `computeSetbacks` in
  `src/render/massing.ts`

- [R-world-045] Industry grows on its order book, never its neighbourhood: a works, a
  heavy plant or a farm levels up while industrial demand is above zero and
  the town has room for the jobs it adds, and never reads land value, which
  pushes real industry out of town. Homes and shops keep the land-value
  gate. — [simulation-rules.md](../game-design/simulation-rules/levels-construction-and-abandonment.md);
  `tryLevelUp` in `src/sim/growth.ts`

- [R-world-046] Farmland is painted only where a dirt road's frontage reaches, up to
  `FARM_DEPTH`, and only on soil a farm can work. A paved road fronts no
  farmland, though a field may run up to it. A farm's jobs are industrial
  jobs, and its residents are population. The soil under the lot decides a
  farm's kind; a level-up keeps the kind, needs the kind's own grade and
  industrial demand, and never reads land value. —
  [simulation-rules.md](../game-design/simulation-rules/frontage-and-zonability.md);
  `computeFarmableMask` in `src/world/zonable.ts`, `trySpawnFarm` in
  `src/sim/growth.ts`

- [R-world-047] Growth never builds into a shortage: a building spawns, or levels up, only
  when the grid has spare power and water for what it will draw, counted down
  as the pass builds. A lot or building held back only by that is waiting for
  supply and is counted for the Advisor. A shortage never refuses the player's
  own tools. — [simulation-rules.md](../game-design/simulation-rules/README.md);
  `runSpawnScan` and `tryLevelUp` in `src/sim/growth.ts`

- [R-world-048] The player paints zones and never places a zoned building; growth runs on the
  sim clock as demand × desirability. Civic and utility buildings are plopped;
  zones, districts, landfill and power lines are painted. —
  [gdd.md](../game-design/gdd.md), [gameplay-loop.md](../game-design/gameplay-loop.md)
- [R-world-055] Below Grand City a commercial or industrial kind grows on the first lot of
  its ladder that holds its building, its code car park and its grounds.
  From Grand City a dense kind, and any kind on land of the best standing,
  takes its compact lot; a standing building keeps its lot. Where the roomy
  lot does not fit, the compact one grows: grounds are never a
  prerequisite for growth. —
  [commercial-industrial-grounds.md](../specs/commercial-industrial-grounds.md)
- [R-world-056] Where a commercial lot's layout fits both with its building at the street
  and with it behind its car park, the lot's place picks one, by one
  shared function the simulation and the renderer both call. The pick
  never changes whether the lot fits or how many spaces it holds, and
  nothing of it is saved. —
  [purpose-built-kinds.md](../specs/purpose-built-kinds.md)
- [R-world-057] No zoned building grows taller than its town's size allows: the storey
  ceiling rises with each milestone, and a works' hall is exempt. A
  building already standing above a ceiling is kept; a ceiling never
  tears one down. — [redevelopment.md](../specs/redevelopment.md);
  `unlockMilestone` in `src/data/catalog.json`
- [R-world-058] A standing building is rebuilt at its next level first on the lot it
  has, where the larger building and its code car park fit; then on a
  larger lot, where the ground beside it is free; and last on the lot it
  has with its parking built in. It never moves to a smaller lot, is never
  refused for want of grounds, and is never asked of a first town. —
  [redevelopment.md](../specs/redevelopment.md); `tryLevelUp` in
  `src/sim/growth.ts`
- [R-world-059] An abandoned building stands, boarded, until demand for its zone is high
  enough, and is then demolished so its lot can regrow; no clock removes
  it. The player's bulldozer clears it at any time, and it reopens the
  moment its power, water and road return. —
  [redevelopment.md](../specs/redevelopment.md);
  `ABANDONED_CLEAR_DEMAND` in `src/sim/growth.ts`
- [R-world-060] A building's road is judged from its whole footprint, as its power and
  water are: never from one corner. Growth never builds, levels up or
  moves a building onto a lot the next pass would flag `NoRoad`. —
  [population-model.md](../world-sim/population-model.md)
- [R-world-061] A level-up is held to job room as a new business is. Where the jobs
  do not fit, one commercial level-up a pass still goes ahead while
  commerce's demand is above the middle: of the businesses that pass
  every other test, the one adding the fewest jobs, and never more than
  `LEVEL_UP_FLOOR_JOBS` (34, a level-3 shop; a dial). Commerce never
  stalls at a gap smaller than a step, and never jumps the cap by a tower.
  A works never levels past industry's room: with no workforce yet, that
  allowance took a new town's works to level 3 before a worker arrived. —
  [building-types.md](../specs/building-types.md); `runLevelUps` in
  `src/sim/growth.ts`
- [R-world-062] A mixed-use block is a business as well as homes. It is built, and it
  levels up, only where a shop adding its jobs would be: its jobs fit
  commerce's room, or commerce's demand is above the middle and it takes
  the allowance a new shop or a level-up has. Its homes still answer to
  demand for homes. Unchecked, mixed blocks filled commerce's room and no
  shop or office opened after Big Town. —
  [demand-the-rci-model.md](../game-design/simulation-rules/demand-the-rci-model.md);
  `spawnCandidates`, `tryLevelUp` in `src/sim/growth.ts`
- [R-world-063] An elementary school in reach and a police station in reach each add one
  point of gain to land value, and nothing else a service does adds any:
  no fire station, no clinic. Both together lift an ordinary street over
  the level-2 line and never to the double lot's 160 or level 3's 190;
  one alone lifts it to neither. A town too small for either is exactly as
  it was. —
  [environmental-simulation.md](../world-sim/environmental-simulation.md#landvalue-fieldidlandvalue--0);
  `applyLandValueDecay` in `src/sim/fields.ts`
- [R-world-065] A level-up and a conversion read land value and schooling at the lot's
  street-row tile on every side of its street, never at the building's
  corner: read there, a deep lot on the north or west side was judged by
  its back row and one on the south or east by its front. —
  [environmental-simulation.md](../world-sim/environmental-simulation.md#landvalue-fieldidlandvalue--0);
  `levelReadTile` in `src/sim/growth.ts`
- [R-world-066] Homes are held to housing room as businesses are to job room. The room
  is the people residential demand still calls for, the people of homes
  going up counted as housed. A home, a mixed block, a level-up or a
  conversion that adds people goes ahead only where they fit, and takes
  them from the room at once. With room left and no kind small enough, the
  lot's smallest home still opens; a step that adds nobody is never held. —
  [demand-the-rci-model.md](../game-design/simulation-rules/demand-the-rci-model.md);
  `housingRoom` in `src/sim/demand.ts`
- [R-world-067] The founders who come before there is work are a fixed 60 workers
  (`FOUNDER_WORKERS`), never a share of the town. As a share (the old 0.3)
  it let 30 workers in 100 stand idle at any size. A town under 400 people
  reads exactly as it did. —
  [demand-the-rci-model.md](../game-design/simulation-rules/demand-the-rci-model.md);
  `computeDemand` in `src/sim/demand.ts`
- [R-world-068] A demand value is its sector's shortfall over a tenth of its target
  (`DEMAND_FULL_SHARE`), never over the whole target, and never under the
  sector's floor. The scale never moves a value's zero, a room, or the
  jobs a tax point shifts: the rooms bound what is built, the value only
  sets how readily. Over the whole target a balanced town read 0.01 to
  0.05 and grew 3.2 times slower. —
  [demand-the-rci-model.md](../game-design/simulation-rules/demand-the-rci-model.md);
  `fullScale` in `src/sim/demand.ts`
