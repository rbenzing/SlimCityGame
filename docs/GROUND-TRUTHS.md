# Ground truths

The always/never rules of SlimCity, one bullet and one id each, split by area.

How to use it:

- Follow every rule of the areas you touch. If code disagrees with a rule,
  stop and flag the rule by id.
- A truth is not tuning. Dials live in
  [balancing.md](game-design/balancing/README.md) and the code it names.
- Change a truth here and in its spec in the same commit.
- Each rule ends with where it is decided; it has no line numbers.

| Area                                   | File                                          | Rules | Ids                                  |
| -------------------------------------- | --------------------------------------------- | ----: | ------------------------------------ |
| Roads: network and profiles            | [roads-network.md](truths/roads-network.md)   | 42    | `R-roads-001–006, 009, 010, 015–028, 040–043, 051–055, 057–060, 076, 077, 080, 081, 092, 099, 102` |
| Roads: junctions, signs, ramps         | [roads-junctions.md](truths/roads-junctions.md) | 35  | `R-roads-029–036, 056, 061–067, 070–075, 078, 079, 083–086, 093–095, 097, 098, 100, 101` |
| Roads: markings and kerb parking       | [roads-markings.md](truths/roads-markings.md) | 13    | `R-roads-044–050, 068, 069, 087, 089–091` |
| Roads: rail, tram and transit          | [roads-transit.md](truths/roads-transit.md)   | 12    | `R-roads-007, 008, 011–014, 037–039, 082, 088, 096` |
| World: grid and simulation core        | [world-grid.md](truths/world-grid.md)         | 28    | `R-world-001–006, 019–024, 027, 030–035, 049–054, 069, 073, 075` |
| World: growth and population           | [world-growth.md](truths/world-growth.md)     | 36    | `R-world-007–018, 025, 026, 028, 029, 036, 043–048, 055–063, 065–068` |
| World: lots and parcels                | [world-lots.md](truths/world-lots.md)         | 11    | `R-world-037–042, 064, 070–072, 074` |
| Utilities and services                 | [services.md](truths/services.md)             | 46    | `R-services-001` to `R-services-046` |
| Saves and the data model               | [saves.md](truths/saves.md)                   | 14    | `R-saves-001` to `R-saves-014`       |
| Architecture and the thread boundary   | [architecture.md](truths/architecture.md)     | 18    | `R-architecture-001` to `R-architecture-018` |
| Rendering and art                      | [render.md](truths/render.md)                 | 54    | `R-render-001` to `R-render-054`     |
| Rendering: what a frame submits        | [render-frame.md](truths/render-frame.md)     | 11    | `R-render-055` to `R-render-065`     |
| Game design and interface              | [design.md](truths/design.md)                 | 23    | `R-design-001` to `R-design-023`     |
| Process                                | [process.md](truths/process.md)               | 14    | `R-process-001` to `R-process-014`   |

Read the file of every area a task touches, and nothing else of the truths.

Broken most often (their text is in `CLAUDE.md`): `R-roads-001`,
`R-roads-005`, `R-roads-021`, `R-roads-023`, `R-roads-044`, `R-services-001`,
`R-world-003`, `R-saves-002`, `R-architecture-004`, `R-architecture-008`,
`R-world-001`, `R-render-001`, `R-design-001`.
